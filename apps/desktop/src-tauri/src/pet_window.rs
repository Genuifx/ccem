use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, OnceLock,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, Webview, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const PET_WINDOW_LABEL: &str = "desktop-pet";

const PET_WINDOW_INITIAL_WIDTH: f64 = 72.0;
const PET_WINDOW_INITIAL_HEIGHT: f64 = 72.0;
const PET_WINDOW_MAX_WIDTH: f64 = 520.0;
const PET_WINDOW_MAX_HEIGHT: f64 = 360.0;
const PET_WINDOW_MARGIN: f64 = 28.0;

const PET_RECOVERY_WINDOW: Duration = Duration::from_secs(600);
const PET_RECOVERY_DELAYS: [Duration; 3] = [
    Duration::from_secs(1),
    Duration::from_secs(3),
    Duration::from_secs(10),
];

static PET_ENABLED: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Default)]
struct PetRecoveryPolicy {
    attempts: VecDeque<Instant>,
    needs_reload: bool,
    reload_in_flight: bool,
}

impl PetRecoveryPolicy {
    fn on_terminated(&mut self, enabled: bool, now: Instant) -> Option<Duration> {
        self.needs_reload = true;
        if !enabled || self.reload_in_flight {
            return None;
        }
        while self
            .attempts
            .front()
            .is_some_and(|previous| now.saturating_duration_since(*previous) >= PET_RECOVERY_WINDOW)
        {
            self.attempts.pop_front();
        }
        let delay = *PET_RECOVERY_DELAYS.get(self.attempts.len())?;
        self.attempts.push_back(now);
        self.reload_in_flight = true;
        Some(delay)
    }

    fn finish_reload(&mut self, succeeded: bool) {
        self.reload_in_flight = false;
        if succeeded {
            self.needs_reload = false;
        }
    }

    fn take_manual_reload(&mut self) -> bool {
        if !self.needs_reload || self.reload_in_flight {
            return false;
        }
        self.attempts.clear();
        self.needs_reload = false;
        true
    }
}

fn recovery_policy() -> &'static Mutex<PetRecoveryPolicy> {
    static POLICY: OnceLock<Mutex<PetRecoveryPolicy>> = OnceLock::new();
    POLICY.get_or_init(|| Mutex::new(PetRecoveryPolicy::default()))
}

fn is_pet_enabled() -> bool {
    PET_ENABLED.load(Ordering::SeqCst)
}

pub fn sync_pet_window_visibility(app: &AppHandle, enabled: bool) -> Result<(), String> {
    PET_ENABLED.store(enabled, Ordering::SeqCst);
    let _ = app.emit("pet-window-enabled-changed", enabled);
    if enabled {
        show_pet_window(app)
    } else {
        hide_pet_window(app)
    }
}

pub fn show_pet_window(app: &AppHandle) -> Result<(), String> {
    PET_ENABLED.store(true, Ordering::SeqCst);
    let (window, created) = match app.get_webview_window(PET_WINDOW_LABEL) {
        Some(window) => (window, false),
        None => (build_pet_window(app)?, true),
    };

    let should_reload = !created
        && recovery_policy()
            .lock()
            .map(|mut policy| policy.take_manual_reload())
            .unwrap_or(false);

    configure_pet_window(&window)?;
    if created {
        position_pet_window(app, &window)?;
    } else if let Some(size) = current_pet_window_logical_size(&window) {
        #[cfg(target_os = "macos")]
        sync_pet_window_macos_frame(&window, size)?;
        position_pet_window_for_size(app, &window, size.width, size.height)?;
    } else {
        position_pet_window(app, &window)?;
    }

    if should_reload {
        let _ = window.reload();
    }

    window
        .set_ignore_cursor_events(false)
        .map_err(|e| format!("pet window cursor events: {e}"))?;
    window.show().map_err(|e| format!("show pet window: {e}"))?;
    apply_pet_window_after_show(&window)?;
    Ok(())
}

pub fn hide_pet_window(app: &AppHandle) -> Result<(), String> {
    PET_ENABLED.store(false, Ordering::SeqCst);
    if let Some(window) = app.get_webview_window(PET_WINDOW_LABEL) {
        let _ = window.set_ignore_cursor_events(true);
        window.hide().map_err(|e| format!("hide pet window: {e}"))?;
    }
    Ok(())
}

pub fn handle_webcontent_terminated(webview: &Webview) {
    let app = webview.app_handle().clone();
    let enabled = is_pet_enabled();
    let delay = recovery_policy()
        .lock()
        .ok()
        .and_then(|mut policy| policy.on_terminated(enabled, Instant::now()));

    let Some(delay) = delay else {
        if !enabled {
            let _ = hide_pet_window(&app);
        }
        return;
    };

    let _ = std::thread::Builder::new()
        .name("ccem-pet-recovery".into())
        .spawn(move || {
            std::thread::sleep(delay);
            if !is_pet_enabled() {
                if let Ok(mut policy) = recovery_policy().lock() {
                    policy.finish_reload(false);
                }
                return;
            }
            let reload_result = (|| -> Result<(), String> {
                let Some(window) = app.get_webview_window(PET_WINDOW_LABEL) else {
                    return Ok(());
                };
                configure_pet_window(&window)?;
                window
                    .reload()
                    .map_err(|e| format!("reload pet window: {e}"))?;
                if let Some(size) = current_pet_window_logical_size(&window) {
                    #[cfg(target_os = "macos")]
                    sync_pet_window_macos_frame(&window, size)?;
                }
                window
                    .show()
                    .map_err(|e| format!("show recovered pet window: {e}"))?;
                apply_pet_window_after_show(&window)?;
                Ok(())
            })();
            if let Err(error) = &reload_result {
                eprintln!("Desktop pet recovery warning: {error}");
            }
            if let Ok(mut policy) = recovery_policy().lock() {
                policy.finish_reload(reload_result.is_ok());
            }
        });
}

#[tauri::command]
pub fn resize_pet_window(
    app: AppHandle,
    width: f64,
    height: f64,
    preserve_position: Option<bool>,
) -> Result<(), String> {
    let Some(window) = app.get_webview_window(PET_WINDOW_LABEL) else {
        return Ok(());
    };

    resize_and_position_pet_window(
        &app,
        &window,
        width,
        height,
        preserve_position.unwrap_or(false),
    )
}

fn build_pet_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    let builder = WebviewWindowBuilder::new(
        app,
        PET_WINDOW_LABEL,
        WebviewUrl::App("index.html?window=desktop-pet".into()),
    )
    .title("CCEM Desktop Pet")
    // On macOS, create decorated while hidden so transparent webview setup has a normal window.
    // Create decorated while hidden, then remove decorations before showing.
    .decorations(cfg!(target_os = "macos"))
    .resizable(false)
    .shadow(false)
    .always_on_top(!cfg!(target_os = "macos"))
    .visible_on_all_workspaces(!cfg!(target_os = "macos"))
    .skip_taskbar(true)
    .inner_size(PET_WINDOW_INITIAL_WIDTH, PET_WINDOW_INITIAL_HEIGHT)
    .visible(false);

    #[cfg(not(target_os = "macos"))]
    let builder = builder.transparent(true);

    let window = builder
        .build()
        .map_err(|e| format!("build pet window: {e}"))?;
    window
        .set_ignore_cursor_events(true)
        .map_err(|e| format!("pet window initial cursor passthrough: {e}"))?;

    #[cfg(target_os = "macos")]
    {
        use tauri_plugin_decorum::WebviewWindowExt;

        window
            .make_transparent()
            .map_err(|e| format!("make pet window transparent: {e}"))?;
    }

    Ok(window)
}

#[tauri::command]
pub fn set_pet_window_content_visible(app: AppHandle, visible: bool) -> Result<(), String> {
    let effective_visible = visible && is_pet_enabled();
    if let Some(window) = app.get_webview_window(PET_WINDOW_LABEL) {
        window
            .set_ignore_cursor_events(!effective_visible)
            .map_err(|e| format!("pet window cursor passthrough: {e}"))?;
        if effective_visible {
            window
                .show()
                .map_err(|e| format!("show pet window content: {e}"))?;
            apply_pet_window_after_show(&window)?;
        } else {
            window
                .hide()
                .map_err(|e| format!("hide pet window content: {e}"))?;
        }
    }
    Ok(())
}

fn configure_pet_window(window: &WebviewWindow) -> Result<(), String> {
    window
        .set_decorations(false)
        .map_err(|e| format!("pet window decorations: {e}"))?;

    #[cfg(target_os = "macos")]
    {
        apply_pet_window_macos_behavior(window)
    }

    #[cfg(not(target_os = "macos"))]
    {
        window
            .set_visible_on_all_workspaces(true)
            .map_err(|e| format!("pet window all workspaces: {e}"))?;
        window
            .set_always_on_top(true)
            .map_err(|e| format!("pet window always on top: {e}"))?;
        Ok(())
    }
}

fn current_pet_window_logical_size(window: &WebviewWindow) -> Option<tauri::LogicalSize<f64>> {
    let scale = window.scale_factor().ok().filter(|s| s.is_finite() && *s > 0.0)?;
    let size = window.outer_size().ok()?;
    Some(pet_window_size(
        size.width as f64 / scale,
        size.height as f64 / scale,
    ))
}

fn resize_and_position_pet_window(
    app: &AppHandle,
    window: &WebviewWindow,
    width: f64,
    height: f64,
    preserve_position: bool,
) -> Result<(), String> {
    let size = pet_window_size(width, height);
    let next_position = if preserve_position {
        let scale = window
            .scale_factor()
            .map_err(|e| format!("pet window scale factor: {e}"))?;
        let current_position = window
            .outer_position()
            .map_err(|e| format!("pet window position: {e}"))?;
        let current_size = window
            .outer_size()
            .map_err(|e| format!("pet window size: {e}"))?;

        let anchored = pet_window_position_preserving_anchor(
            current_position.x as f64 / scale,
            current_position.y as f64 / scale,
            current_size.width as f64 / scale,
            current_size.height as f64 / scale,
            size.width,
            size.height,
        );
        Some(match window.current_monitor().ok().flatten() {
            Some(monitor) => clamp_position_to_monitor(
                anchored,
                size,
                *monitor.position(),
                *monitor.size(),
                monitor.scale_factor(),
            ),
            None => anchored,
        })
    } else {
        None
    };

    window
        .set_size(tauri::Size::Logical(size))
        .map_err(|e| format!("resize pet window: {e}"))?;

    #[cfg(target_os = "macos")]
    sync_pet_window_macos_frame(window, size)?;

    if let Some(position) = next_position {
        window
            .set_position(tauri::Position::Logical(position))
            .map_err(|e| format!("position moved pet window: {e}"))?;
        Ok(())
    } else {
        position_pet_window_for_size(app, window, size.width, size.height)
    }
}

#[cfg(target_os = "macos")]
fn sync_pet_window_macos_frame(
    window: &WebviewWindow,
    size: tauri::LogicalSize<f64>,
) -> Result<(), String> {
    use cef_objc2_app_kit::{NSView, NSWindow};
    use cef_objc2_foundation::{NSPoint, NSRect, NSSize};

    run_on_pet_window_main_thread(window, move |window| {
        let ns_window = window
            .ns_window()
            .map_err(|e| format!("pet window nswindow for frame sync: {e}"))?;
        let ns_window: &NSWindow = unsafe { &*ns_window.cast() };
        let logical_size = NSSize::new(size.width, size.height);
        let content_rect = NSRect::new(NSPoint::new(0.0, 0.0), logical_size);
        ns_window.setOpaque(false);
        ns_window.setContentSize(logical_size);
        if let Some(content_view) = ns_window.contentView() {
            content_view.setFrame(content_rect);
            content_view.setNeedsLayout(true);
            content_view.layoutSubtreeIfNeeded();
        }
        window
            .with_webview(move |platform| {
                let webview: &NSView = unsafe { &*platform.inner().cast() };
                webview.setFrame(content_rect);
                webview.setNeedsLayout(true);
                webview.layoutSubtreeIfNeeded();
            })
            .map_err(|e| format!("pet window webview frame sync: {e}"))?;
        Ok(())
    })
}

fn apply_pet_window_after_show(window: &WebviewWindow) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        apply_pet_window_macos_behavior(window)
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        Ok(())
    }
}

#[cfg(target_os = "macos")]
fn apply_pet_window_macos_behavior(window: &WebviewWindow) -> Result<(), String> {
    use objc2_app_kit::{NSStatusWindowLevel, NSWindow};

    run_on_pet_window_main_thread(window, move |window| {
        let ns_window = window
            .ns_window()
            .map_err(|e| format!("pet window nswindow: {e}"))?;
        let ns_window: &NSWindow = unsafe { &*ns_window.cast() };
        let behavior = pet_macos_collection_behavior(unsafe { ns_window.collectionBehavior() });
        unsafe {
            ns_window.setCollectionBehavior(behavior);
            ns_window.setHidesOnDeactivate(false);
            ns_window.setCanHide(false);
            ns_window.setOpaque(false);
        }
        ns_window.setAcceptsMouseMovedEvents(true);
        ns_window.setDelegate(None);
        ns_window.setLevel(NSStatusWindowLevel);
        unsafe {
            ns_window.orderFrontRegardless();
        }
        Ok(())
    })
}

#[cfg(target_os = "macos")]
fn pet_macos_collection_behavior(
    mut behavior: objc2_app_kit::NSWindowCollectionBehavior,
) -> objc2_app_kit::NSWindowCollectionBehavior {
    use objc2_app_kit::NSWindowCollectionBehavior;

    behavior.remove(NSWindowCollectionBehavior::MoveToActiveSpace);
    behavior.remove(NSWindowCollectionBehavior::Managed);
    behavior.remove(NSWindowCollectionBehavior::Transient);
    behavior.remove(NSWindowCollectionBehavior::ParticipatesInCycle);
    behavior.remove(NSWindowCollectionBehavior::FullScreenPrimary);
    behavior.remove(NSWindowCollectionBehavior::FullScreenNone);
    behavior.remove(NSWindowCollectionBehavior::Primary);
    behavior.remove(NSWindowCollectionBehavior::Auxiliary);

    behavior.insert(NSWindowCollectionBehavior::CanJoinAllSpaces);
    behavior.insert(NSWindowCollectionBehavior::CanJoinAllApplications);
    behavior.insert(NSWindowCollectionBehavior::Stationary);
    behavior.insert(NSWindowCollectionBehavior::IgnoresCycle);
    behavior.insert(NSWindowCollectionBehavior::FullScreenAuxiliary);
    behavior
}

#[cfg(target_os = "macos")]
fn run_on_pet_window_main_thread<F>(window: &WebviewWindow, action: F) -> Result<(), String>
where
    F: FnOnce(&WebviewWindow) -> Result<(), String> + Send + 'static,
{
    if std::thread::current().name() == Some("main") {
        return action(window);
    }

    let (tx, rx) = std::sync::mpsc::channel();
    let window_for_main_thread = window.clone();
    window
        .run_on_main_thread(move || {
            let _ = tx.send(action(&window_for_main_thread));
        })
        .map_err(|e| format!("pet window macos main thread: {e}"))?;
    rx.recv_timeout(std::time::Duration::from_secs(2))
        .map_err(|e| format!("pet window macos main thread response: {e}"))?
}

fn position_pet_window(app: &AppHandle, window: &WebviewWindow) -> Result<(), String> {
    position_pet_window_for_size(
        app,
        window,
        PET_WINDOW_INITIAL_WIDTH,
        PET_WINDOW_INITIAL_HEIGHT,
    )
}

fn pet_window_size(width: f64, height: f64) -> tauri::LogicalSize<f64> {
    tauri::LogicalSize {
        width: clamp_pet_window_dimension(width, PET_WINDOW_INITIAL_WIDTH, PET_WINDOW_MAX_WIDTH),
        height: clamp_pet_window_dimension(
            height,
            PET_WINDOW_INITIAL_HEIGHT,
            PET_WINDOW_MAX_HEIGHT,
        ),
    }
}

fn clamp_pet_window_dimension(value: f64, min: f64, max: f64) -> f64 {
    if !value.is_finite() {
        return min;
    }
    value.ceil().clamp(min, max)
}

fn pet_window_position_preserving_anchor(
    current_x: f64,
    current_y: f64,
    current_width: f64,
    current_height: f64,
    next_width: f64,
    next_height: f64,
) -> tauri::LogicalPosition<f64> {
    tauri::LogicalPosition {
        x: current_x + current_width - next_width,
        y: current_y + current_height - next_height,
    }
}

fn monitor_bottom_right_position(
    monitor_position: tauri::PhysicalPosition<i32>,
    monitor_size: tauri::PhysicalSize<u32>,
    scale_factor: f64,
    window_width: f64,
    window_height: f64,
) -> tauri::LogicalPosition<f64> {
    let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    let origin_x = monitor_position.x as f64 / scale;
    let origin_y = monitor_position.y as f64 / scale;
    let monitor_width = monitor_size.width as f64 / scale;
    let monitor_height = monitor_size.height as f64 / scale;
    tauri::LogicalPosition {
        x: origin_x + monitor_width - window_width - PET_WINDOW_MARGIN,
        y: origin_y + monitor_height - window_height - PET_WINDOW_MARGIN,
    }
}

fn clamp_position_to_monitor(
    position: tauri::LogicalPosition<f64>,
    window_size: tauri::LogicalSize<f64>,
    monitor_position: tauri::PhysicalPosition<i32>,
    monitor_size: tauri::PhysicalSize<u32>,
    scale_factor: f64,
) -> tauri::LogicalPosition<f64> {
    let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    let min_x = monitor_position.x as f64 / scale;
    let min_y = monitor_position.y as f64 / scale;
    let max_x = (min_x + (monitor_size.width as f64 / scale) - window_size.width).max(min_x);
    let max_y = (min_y + (monitor_size.height as f64 / scale) - window_size.height).max(min_y);
    tauri::LogicalPosition {
        x: position.x.clamp(min_x, max_x),
        y: position.y.clamp(min_y, max_y),
    }
}

fn resolve_target_monitor(
    app: &AppHandle,
    window: &WebviewWindow,
) -> Result<Option<tauri::Monitor>, String> {
    if let Some(main_window) = app.get_webview_window("main") {
        if let Ok(Some(monitor)) = main_window.current_monitor() {
            return Ok(Some(monitor));
        }
    }
    if let Ok(Some(monitor)) = window.current_monitor() {
        return Ok(Some(monitor));
    }
    window
        .primary_monitor()
        .map_err(|e| format!("pet window monitor: {e}"))
}

fn position_pet_window_for_size(
    app: &AppHandle,
    window: &WebviewWindow,
    window_width: f64,
    window_height: f64,
) -> Result<(), String> {
    let Some(monitor) = resolve_target_monitor(app, window)? else {
        return Ok(());
    };

    let next_position = monitor_bottom_right_position(
        *monitor.position(),
        *monitor.size(),
        monitor.scale_factor(),
        window_width,
        window_height,
    );

    window
        .set_position(tauri::Position::Logical(next_position))
        .map_err(|e| format!("position pet window: {e}"))?;
    Ok(())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use objc2_app_kit::NSWindowCollectionBehavior;

    #[test]
    fn pet_macos_collection_behavior_replaces_conflicting_defaults() {
        let behavior = pet_macos_collection_behavior(
            NSWindowCollectionBehavior::MoveToActiveSpace
                | NSWindowCollectionBehavior::Managed
                | NSWindowCollectionBehavior::Transient
                | NSWindowCollectionBehavior::ParticipatesInCycle
                | NSWindowCollectionBehavior::FullScreenPrimary
                | NSWindowCollectionBehavior::FullScreenNone
                | NSWindowCollectionBehavior::Primary
                | NSWindowCollectionBehavior::Auxiliary,
        );

        assert!(behavior.contains(NSWindowCollectionBehavior::CanJoinAllSpaces));
        assert!(behavior.contains(NSWindowCollectionBehavior::CanJoinAllApplications));
        assert!(behavior.contains(NSWindowCollectionBehavior::Stationary));
        assert!(behavior.contains(NSWindowCollectionBehavior::IgnoresCycle));
        assert!(behavior.contains(NSWindowCollectionBehavior::FullScreenAuxiliary));
        assert!(!behavior.contains(NSWindowCollectionBehavior::MoveToActiveSpace));
        assert!(!behavior.contains(NSWindowCollectionBehavior::Managed));
        assert!(!behavior.contains(NSWindowCollectionBehavior::Transient));
        assert!(!behavior.contains(NSWindowCollectionBehavior::ParticipatesInCycle));
        assert!(!behavior.contains(NSWindowCollectionBehavior::FullScreenPrimary));
        assert!(!behavior.contains(NSWindowCollectionBehavior::FullScreenNone));
        assert!(!behavior.contains(NSWindowCollectionBehavior::Primary));
        assert!(!behavior.contains(NSWindowCollectionBehavior::Auxiliary));
    }
}

#[cfg(test)]
mod size_tests {
    use super::*;

    #[test]
    fn pet_window_size_clamps_to_visible_content_bounds() {
        let tiny = pet_window_size(1.2, 2.8);
        assert_eq!(tiny.width, PET_WINDOW_INITIAL_WIDTH);
        assert_eq!(tiny.height, PET_WINDOW_INITIAL_HEIGHT);

        let content = pet_window_size(486.2, 351.1);
        assert_eq!(content.width, 487.0);
        assert_eq!(content.height, 352.0);

        let huge = pet_window_size(9999.0, f64::INFINITY);
        assert_eq!(huge.width, PET_WINDOW_MAX_WIDTH);
        assert_eq!(huge.height, PET_WINDOW_INITIAL_HEIGHT);
    }

    #[test]
    fn pet_window_position_preserves_bottom_right_anchor_after_manual_move() {
        let position =
            pet_window_position_preserving_anchor(100.0, 200.0, 486.0, 144.0, 520.0, 180.0);

        assert_eq!(position.x, 66.0);
        assert_eq!(position.y, 164.0);
    }

    #[test]
    fn monitor_bottom_right_position_uses_logical_coordinates_across_mixed_dpi() {
        let primary = monitor_bottom_right_position(
            tauri::PhysicalPosition::new(0, 0),
            tauri::PhysicalSize::new(3840, 2160),
            2.0,
            388.0,
            276.0,
        );
        assert_eq!(primary.x, 1504.0);
        assert_eq!(primary.y, 776.0);

        let secondary_1x = monitor_bottom_right_position(
            tauri::PhysicalPosition::new(-387, 1080),
            tauri::PhysicalSize::new(2560, 1440),
            1.0,
            388.0,
            276.0,
        );
        assert_eq!(secondary_1x.x, -387.0 + 2560.0 - 388.0 - 28.0);
        assert_eq!(secondary_1x.y, 1080.0 + 1440.0 - 276.0 - 28.0);

        let secondary_2x = monitor_bottom_right_position(
            tauri::PhysicalPosition::new(3840, 0),
            tauri::PhysicalSize::new(5120, 2880),
            2.0,
            276.0,
            276.0,
        );
        assert_eq!(secondary_2x.x, 1920.0 + 2560.0 - 276.0 - 28.0);
        assert_eq!(secondary_2x.y, 1440.0 - 276.0 - 28.0);
    }

    #[test]
    fn clamp_position_to_monitor_keeps_resized_window_on_secondary_display() {
        let clamped = clamp_position_to_monitor(
            tauri::LogicalPosition::new(-500.0, 2400.0),
            tauri::LogicalSize::new(388.0, 276.0),
            tauri::PhysicalPosition::new(-387, 1080),
            tauri::PhysicalSize::new(2560, 1440),
            1.0,
        );
        assert_eq!(clamped.x, -387.0);
        assert_eq!(clamped.y, 1080.0 + 1440.0 - 276.0);
    }

    #[test]
    fn pet_recovery_policy_bounds_retries_and_supports_manual_reenable_reload() {
        let mut policy = PetRecoveryPolicy::default();
        let t0 = Instant::now();

        assert_eq!(policy.on_terminated(true, t0), Some(Duration::from_secs(1)));
        assert_eq!(policy.on_terminated(true, t0), None);
        policy.finish_reload(true);

        assert_eq!(
            policy.on_terminated(true, t0 + Duration::from_secs(2)),
            Some(Duration::from_secs(3))
        );
        policy.finish_reload(true);

        assert_eq!(
            policy.on_terminated(true, t0 + Duration::from_secs(6)),
            Some(Duration::from_secs(10))
        );
        policy.finish_reload(true);

        assert_eq!(
            policy.on_terminated(true, t0 + Duration::from_secs(20)),
            None
        );
        assert!(policy.take_manual_reload());
        assert!(!policy.take_manual_reload());

        assert_eq!(
            policy.on_terminated(false, t0 + Duration::from_secs(25)),
            None
        );
        assert!(policy.take_manual_reload());
    }
}
