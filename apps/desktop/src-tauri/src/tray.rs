use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent, TrayIconId},
    AppHandle, Emitter, Manager,
};

use crate::config;
use crate::native_runtime::NativeSessionSummary;
use crate::session::SessionManager;
use crate::{terminal, tray_panel, tray_window};

/// Event payload for environment changes
#[derive(Clone, Serialize)]
pub struct EnvChangedPayload {
    pub env: String,
}

/// Event payload for permission changes
#[derive(Clone, Serialize)]
pub struct PermChangedPayload {
    pub perm: String,
}

/// Event payload for session focus
#[derive(Clone, Serialize)]
pub struct SessionFocusPayload {
    pub session_id: String,
}

const TRAY_SESSION_TITLE_MAX_CHARS: usize = 80;
/// Idle (waiting / interrupted) sessions drop out of the tray after this long;
/// working or attention-needing ones always show.
const TRAY_IDLE_SESSION_MAX_AGE_HOURS: i64 = 12;

pub(crate) fn tray_session_title(summary: &NativeSessionSummary) -> Option<String> {
    summary
        .display_title
        .as_deref()
        .or(summary.initial_user_prompt.as_deref())
        .and_then(clean_tray_session_title)
}

/// First meaningful line, without leading attachment placeholders such as
/// "[Image #1]" that prompts often start with.
fn clean_tray_session_title(text: &str) -> Option<String> {
    let line = text
        .lines()
        .map(|line| {
            let mut rest = line.trim();
            while let Some(stripped) = rest.strip_prefix("[Image #") {
                match stripped.find(']') {
                    Some(end) => rest = stripped[end + 1..].trim_start(),
                    None => break,
                }
            }
            rest
        })
        .find(|line| !line.is_empty())?;
    Some(line.chars().take(TRAY_SESSION_TITLE_MAX_CHARS).collect())
}

pub(crate) fn tray_session_is_relevant(summary: &NativeSessionSummary, now: chrono::DateTime<chrono::Utc>) -> bool {
    if !summary.is_active || summary.status == "stopped" {
        return false;
    }
    let busy = matches!(
        summary.status.as_str(),
        "processing" | "initializing" | "permission_quarantined"
    );
    busy || now - summary.updated_at < chrono::Duration::hours(TRAY_IDLE_SESSION_MAX_AGE_HOURS)
}

/// Read environments and current permission mode from config
fn read_config_state() -> (String, Vec<String>, String) {
    let cfg = match config::read_config() {
        Ok(c) => c,
        Err(_) => {
            return (
                "official".to_string(),
                vec!["official".to_string()],
                "dev".to_string(),
            )
        }
    };

    let current_env = cfg.current.unwrap_or_else(|| "official".to_string());
    let current_perm = cfg.default_mode.unwrap_or_else(|| "dev".to_string());

    // Build environment list, always include "official" first
    let mut envs: Vec<String> = vec!["official".to_string()];
    for name in cfg.registries.keys() {
        if name != "official" {
            envs.push(name.clone());
        }
    }
    envs.sort_by(|a, b| {
        if a == "official" {
            std::cmp::Ordering::Less
        } else if b == "official" {
            std::cmp::Ordering::Greater
        } else {
            a.cmp(b)
        }
    });

    (current_env, envs, current_perm)
}

/// Build the environment submenu dynamically
fn build_env_menu(
    app: &AppHandle,
    current: &str,
    envs: Vec<String>,
) -> Result<Submenu<tauri::Wry>, tauri::Error> {
    let mut items: Vec<MenuItem<tauri::Wry>> = Vec::new();

    for env_name in &envs {
        let marker = if env_name == current { "●" } else { "○" };
        let label = format!("{} {}", marker, env_name);
        let id = format!("env:{}", env_name);
        items.push(MenuItem::with_id(app, &id, &label, true, None::<&str>)?);
    }

    let title = format!("Environment: {}", current);

    // Convert Vec<MenuItem> to Vec<&dyn IsMenuItem>
    let item_refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> = items
        .iter()
        .map(|i| i as &dyn tauri::menu::IsMenuItem<tauri::Wry>)
        .collect();

    Submenu::with_items(app, &title, true, &item_refs)
}

/// Build the permission mode submenu dynamically
fn build_perm_menu(app: &AppHandle, current: &str) -> Result<Submenu<tauri::Wry>, tauri::Error> {
    let modes = vec!["yolo", "auto", "dev", "readonly", "safe"];
    let mut items: Vec<MenuItem<tauri::Wry>> = Vec::new();

    for mode in &modes {
        let marker = if mode == &current { "●" } else { "○" };
        let label = format!("{} {}", marker, mode);
        let id = format!("perm:{}", mode);
        items.push(MenuItem::with_id(app, &id, &label, true, None::<&str>)?);
    }

    let title = format!("Permission: {}", current);

    // Convert Vec<MenuItem> to Vec<&dyn IsMenuItem>
    let item_refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> = items
        .iter()
        .map(|i| i as &dyn tauri::menu::IsMenuItem<tauri::Wry>)
        .collect();

    Submenu::with_items(app, &title, true, &item_refs)
}

/// Build the active sessions submenu dynamically
fn build_sessions_menu(app: &AppHandle) -> Result<Submenu<tauri::Wry>, tauri::Error> {
    // Get the SessionManager from app state
    let manager = match app.try_state::<Arc<SessionManager>>() {
        Some(m) => m,
        None => {
            // Return empty submenu if no manager
            let title = "Sessions (0)";
            let no_sessions = MenuItem::with_id(
                app,
                "no_sessions",
                "No active sessions",
                false,
                None::<&str>,
            )?;
            return Submenu::with_items(app, title, true, &[&no_sessions]);
        }
    };

    let sessions = manager.list_sessions();
    let running_count = sessions.iter().filter(|s| s.status == "running").count();

    let title = format!("Sessions ({})", running_count);

    if sessions.is_empty() {
        let no_sessions = MenuItem::with_id(
            app,
            "no_sessions",
            "No active sessions",
            false,
            None::<&str>,
        )?;
        return Submenu::with_items(app, &title, true, &[&no_sessions]);
    }

    let mut items: Vec<MenuItem<tauri::Wry>> = Vec::new();

    // Show up to 5 most recent sessions
    for session in sessions.iter().take(5) {
        // Extract project name from working directory
        let project_name = session
            .working_dir
            .split('/')
            .next_back()
            .unwrap_or(&session.working_dir);

        let label = format!(
            "{} ({} + {})",
            project_name, session.env_name, session.perm_mode
        );
        let id = format!("session:{}", session.id);
        items.push(MenuItem::with_id(app, &id, &label, true, None::<&str>)?);
    }

    // Convert Vec<MenuItem> to Vec<&dyn IsMenuItem>
    let item_refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> = items
        .iter()
        .map(|i| i as &dyn tauri::menu::IsMenuItem<tauri::Wry>)
        .collect();

    Submenu::with_items(app, &title, true, &item_refs)
}

/// Build the full tray menu
fn build_tray_menu(app: &AppHandle) -> Result<Menu<tauri::Wry>, tauri::Error> {
    // Read configuration state
    let (current_env, envs, current_perm) = read_config_state();

    // Status header (non-clickable)
    let status_header = MenuItem::with_id(
        app,
        "status",
        format!("CCEM · {} · {}", current_env, current_perm),
        false,
        None::<&str>,
    )?;

    // Environment submenu (dynamic)
    let env_submenu = build_env_menu(app, &current_env, envs)?;

    // Permission mode submenu (dynamic)
    let perm_submenu = build_perm_menu(app, &current_perm)?;

    // Active sessions submenu (dynamic)
    let sessions_submenu = build_sessions_menu(app)?;

    // Main action items
    let launch_item = MenuItem::with_id(app, "launch", "启动 Claude Code", true, None::<&str>)?;
    let open_window_item =
        MenuItem::with_id(app, "open_window", "打开主窗口", true, None::<&str>)?;
    let settings_item = MenuItem::with_id(app, "settings", "设置", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;

    // Build complete menu
    Menu::with_items(
        app,
        &[
            &status_header,
            &PredefinedMenuItem::separator(app)?,
            &env_submenu,
            &perm_submenu,
            &sessions_submenu,
            &PredefinedMenuItem::separator(app)?,
            &launch_item,
            &open_window_item,
            &settings_item,
            &PredefinedMenuItem::separator(app)?,
            &quit_item,
        ],
    )
}

/// Tray icon ID constant for rebuilding
const TRAY_ID: &str = "main_tray";

pub(crate) fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub fn create_tray(app: &AppHandle) -> Result<TrayIcon, tauri::Error> {
    let menu = build_tray_menu(app)?;

    let tray = TrayIconBuilder::with_id(TRAY_ID)
        .icon(app.default_window_icon().unwrap().clone())
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            #[cfg(target_os = "macos")]
            if crate::tray_native::is_active() {
                if let TrayIconEvent::Click { button: MouseButton::Left, button_state, .. } = event {
                    // Like every menu bar item, open on mouse down.
                    match button_state {
                        MouseButtonState::Down => crate::tray_native::toggle(),
                        MouseButtonState::Up => crate::tray_native::sync_highlight(),
                    }
                }
                return;
            }
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                position,
                rect,
                ..
            } = event
            {
                tray_window::toggle(tray.app_handle(), tray_window::icon_center(position, rect));
            }
        })
        .on_menu_event(|app, event| match event.id.as_ref() {
            "launch" => {
                println!("Launch Claude from tray");
                // Emit event to frontend to show launch dialog
                let _ = app.emit("tray-launch-claude", ());
            }
            "open_window" => {
                show_main_window(app);
            }
            "settings" => {
                show_main_window(app);
                let _ = app.emit("navigate-to-settings", ());
            }
            "quit" => {
                let can_exit = app
                    .try_state::<std::sync::Arc<crate::native_runtime::NativeRuntimeManager>>()
                    .is_some_and(|manager| manager.prepare_app_termination(false).is_ok());
                if can_exit {
                    crate::FORCE_QUIT.store(true, Ordering::SeqCst);
                    app.exit(0);
                } else {
                    show_main_window(app);
                    let _ = app.emit("native-background-task-app-action", "quit");
                }
            }
            id if id.starts_with("session:") => {
                let session_id = id.strip_prefix("session:").unwrap();
                handle_session_focus(app, session_id);
            }
            id if id.starts_with("env:") => {
                let env_name = id.strip_prefix("env:").unwrap();
                handle_env_switch(app, env_name);
            }
            id if id.starts_with("perm:") => {
                let perm_mode = id.strip_prefix("perm:").unwrap();
                handle_perm_switch(app, perm_mode);
            }
            _ => {}
        })
        .build(app)?;
    #[cfg(target_os = "macos")]
    if !crate::tray_native::install(app, &tray) {
        eprintln!("Native tray panel unavailable; using the web panel");
    }
    tray_panel::start(app);
    Ok(tray)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_dot_covers_one_corner_and_leaves_the_rest_of_the_icon() {
        let mut rgba = [9, 9, 9, 255].repeat(32 * 32);
        draw_dot(&mut rgba, 32, 32);
        let pixel = |x: usize, y: usize| &rgba[(y * 32 + x) * 4..][..4];
        assert_eq!(pixel(25, 25), [255, 140, 0, 255]);
        assert_eq!(pixel(17, 25)[3], 0);
        assert_eq!(pixel(4, 4), [9, 9, 9, 255]);
    }

    #[test]
    fn tray_session_title_skips_image_placeholders_and_blank_lines() {
        assert_eq!(
            clean_tray_session_title("[Image #1] [Image #2] 序号问题没有解决").as_deref(),
            Some("序号问题没有解决")
        );
        assert_eq!(
            clean_tray_session_title("[Image #1]\n\n  fix tray  \nmore").as_deref(),
            Some("fix tray")
        );
        assert_eq!(clean_tray_session_title("[Image #3"), Some("[Image #3".to_string()));
        assert_eq!(clean_tray_session_title("  \n "), None);
        assert_eq!(
            clean_tray_session_title(&"x".repeat(200)).map(|title| title.chars().count()),
            Some(TRAY_SESSION_TITLE_MAX_CHARS)
        );
    }
}

/// The icon's dot: something is waiting for the user. The native panel draws
/// its own icon.
pub(crate) fn show_badge(app: &AppHandle, badge: bool) {
    static SHOWN: AtomicBool = AtomicBool::new(false);
    if SHOWN.swap(badge, Ordering::SeqCst) == badge {
        return;
    }
    let (Some(tray), Some(icon)) = (app.tray_by_id(&TrayIconId::new(TRAY_ID)), app.default_window_icon()) else {
        return;
    };
    let (width, height) = (icon.width(), icon.height());
    let mut rgba = icon.rgba().to_vec();
    if badge {
        draw_dot(&mut rgba, width, height);
    }
    if let Err(error) = tray.set_icon(Some(tauri::image::Image::new_owned(rgba, width, height))) {
        eprintln!("Tray icon was not updated: {error}");
    }
}

/// An orange dot in the bottom right corner, set off by a clear ring.
fn draw_dot(rgba: &mut [u8], width: u32, height: u32) {
    let radius = width.min(height) as f32 * 0.21;
    let ring = radius * 1.35;
    let (center_x, center_y) = (width as f32 - radius, height as f32 - radius);
    for index in 0..(width * height) as usize {
        let x = (index as u32 % width) as f32 + 0.5;
        let y = (index as u32 / width) as f32 + 0.5;
        let distance = (x - center_x).hypot(y - center_y);
        let pixel = &mut rgba[index * 4..][..4];
        if distance <= radius {
            pixel.copy_from_slice(&[255, 140, 0, 255]);
        } else if distance <= ring {
            pixel[3] = 0;
        }
    }
}

/// Rebuild the tray menu to reflect updated configuration
/// Call this after environments are added, deleted, or switched
pub fn rebuild_tray_menu(app: &AppHandle) -> Result<(), tauri::Error> {
    let tray_id = TrayIconId::new(TRAY_ID);

    if let Some(tray) = app.tray_by_id(&tray_id) {
        let menu = build_tray_menu(app)?;
        tray.set_menu(Some(menu))?;
    }

    Ok(())
}

/// Update tray icon based on session state
/// Call this when sessions are added/removed or when errors occur
pub fn update_tray_icon(app: &AppHandle, has_error: bool) -> Result<(), tauri::Error> {
    let tray_id = TrayIconId::new(TRAY_ID);

    if let Some(tray) = app.tray_by_id(&tray_id) {
        let manager = app.try_state::<Arc<SessionManager>>();
        let has_running_sessions = manager
            .map(|m| m.list_sessions().iter().any(|s| s.status == "running"))
            .unwrap_or(false);

        // Icon state logic:
        // - Red: has_error = true
        // - Green: has running sessions
        // - White/Default: no sessions

        // TODO: Implement icon switching when we have multiple icon assets
        // For now, use tooltip to indicate state
        let tooltip = if has_error {
            "CCEM - ⚠️ Error"
        } else if has_running_sessions {
            "CCEM - 🟢 Running"
        } else {
            "CCEM"
        };
        tray.set_tooltip(Some(tooltip))?;
    }

    Ok(())
}

/// Update tray stats display
/// Call this periodically or when usage data changes
pub fn update_tray_stats(app: &AppHandle, tokens: u64, cost: f64) -> Result<(), tauri::Error> {
    // TODO: Update the stats menu item text
    // This requires rebuilding the menu with updated stats
    // For now, just log the stats
    println!("Tray stats update: {} tokens, ${:.2}", tokens, cost);

    // We could rebuild the entire menu here, but that's expensive
    // A better approach would be to use a mutable menu item if Tauri supports it
    // For now, we'll rebuild on demand
    let _ = rebuild_tray_menu(app);

    Ok(())
}

/// Set the current environment and update config file
fn set_current_env_internal(env_name: &str) -> Result<(), String> {
    let mut cfg = config::read_config()?;
    cfg.current = Some(env_name.to_string());
    config::write_config(&cfg)
}

/// Set the current permission mode and update config file
fn set_current_perm_internal(perm_mode: &str) -> Result<(), String> {
    let mut cfg = config::read_config()?;
    cfg.default_mode = Some(perm_mode.to_string());
    config::write_config(&cfg)
}

/// Handle environment switch from tray menu
fn handle_env_switch(app: &AppHandle, env_name: &str) {
    // Update the config file
    match set_current_env_internal(env_name) {
        Ok(_) => {
            println!("Switched to environment: {}", env_name);

            // Emit event to frontend
            let _ = app.emit(
                "env-changed",
                EnvChangedPayload {
                    env: env_name.to_string(),
                },
            );

            // Rebuild tray menu to show updated selection
            if let Err(e) = rebuild_tray_menu(app) {
                eprintln!("Failed to rebuild tray menu: {}", e);
            }
        }
        Err(e) => {
            eprintln!("Failed to switch environment: {}", e);
        }
    }
}

/// Handle permission mode switch from tray menu
fn handle_perm_switch(app: &AppHandle, perm_mode: &str) {
    // Update the config file
    match set_current_perm_internal(perm_mode) {
        Ok(_) => {
            println!("Switched to permission mode: {}", perm_mode);

            // Emit event to frontend
            let _ = app.emit(
                "perm-changed",
                PermChangedPayload {
                    perm: perm_mode.to_string(),
                },
            );

            // Rebuild tray menu to show updated selection
            if let Err(e) = rebuild_tray_menu(app) {
                eprintln!("Failed to rebuild tray menu: {}", e);
            }
        }
        Err(e) => {
            eprintln!("Failed to switch permission mode: {}", e);
        }
    }
}

/// Handle session focus from tray menu
fn handle_session_focus(app: &AppHandle, session_id: &str) {
    // Get the SessionManager from app state
    let manager = match app.try_state::<Arc<SessionManager>>() {
        Some(m) => m,
        None => {
            eprintln!("SessionManager not found in app state");
            return;
        }
    };

    // Find the session
    let session = match manager.get_session(session_id) {
        Some(s) => s,
        None => {
            eprintln!("Session not found: {}", session_id);
            return;
        }
    };

    // Get terminal info from session
    let terminal_type = match session.terminal_type.as_ref() {
        Some(t) => match t.as_str() {
            "iterm2" => terminal::TerminalType::ITerm2,
            "terminalapp" => terminal::TerminalType::TerminalApp,
            _ => {
                eprintln!("Unknown terminal type: {}", t);
                return;
            }
        },
        None => {
            eprintln!("Session has no terminal type");
            return;
        }
    };

    let window_id = match session.window_id.as_ref() {
        Some(id) => id,
        None => {
            eprintln!("Session has no window ID");
            return;
        }
    };

    // Focus the terminal window
    if let Err(e) = terminal::focus_terminal_window(terminal_type, window_id) {
        eprintln!("Failed to focus terminal window: {}", e);
    } else {
        println!("Focused session: {}", session_id);
    }
}
