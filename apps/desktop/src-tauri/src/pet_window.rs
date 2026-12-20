use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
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
static PET_VISIBILITY_EPOCH: AtomicU64 = AtomicU64::new(0);
static PET_USER_MOVED: AtomicBool = AtomicBool::new(false);
static PET_IGNORE_CURSOR_EVENTS: AtomicBool = AtomicBool::new(true);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct MonitorSignature {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale_bits: u64,
}

impl MonitorSignature {
    fn from_monitor(monitor: &tauri::Monitor) -> Self {
        let pos = monitor.position();
        let size = monitor.size();
        Self {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
            scale_bits: monitor.scale_factor().to_bits(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetCursorLocalPosition {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Default)]
struct PetRecoveryPolicy {
    attempts: VecDeque<Instant>,
    needs_reload: bool,
    reload_in_flight: bool,
    awaiting_page_load: bool,
}

impl PetRecoveryPolicy {
    fn on_terminated(&mut self, enabled: bool, now: Instant) -> Option<Duration> {
        self.needs_reload = true;
        if !enabled {
            self.reload_in_flight = false;
            self.awaiting_page_load = false;
            return None;
        }
        if self.reload_in_flight {
            return None;
        }
        // A crash while waiting for the previous reload to finish means that
        // reload failed; advance to the next bounded retry slot.
        self.awaiting_page_load = false;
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

    fn mark_reload_dispatched(&mut self, succeeded: bool) {
        self.reload_in_flight = false;
        self.awaiting_page_load = succeeded;
        // Keep `needs_reload = true` until `on_page_loaded()` confirms the page
        // actually rendered/loaded cleanly.
    }

    fn on_page_loaded(&mut self) {
        self.needs_reload = false;
        self.reload_in_flight = false;
        self.awaiting_page_load = false;
    }

    fn take_manual_reload(&mut self) -> bool {
        if !self.needs_reload || self.reload_in_flight {
            return false;
        }
        self.attempts.clear();
        self.awaiting_page_load = true;
        true
    }
}

fn recovery_policy() -> &'static Mutex<PetRecoveryPolicy> {
    static POLICY: OnceLock<Mutex<PetRecoveryPolicy>> = OnceLock::new();
    POLICY.get_or_init(|| Mutex::new(PetRecoveryPolicy::default()))
}

fn anchored_monitor_slot() -> &'static Mutex<Option<MonitorSignature>> {
    static MONITOR: OnceLock<Mutex<Option<MonitorSignature>>> = OnceLock::new();
    MONITOR.get_or_init(|| Mutex::new(None))
}

fn is_pet_enabled() -> bool {
    PET_ENABLED.load(Ordering::SeqCst)
}

fn current_pet_epoch() -> u64 {
    PET_VISIBILITY_EPOCH.load(Ordering::SeqCst)
}

fn is_pet_epoch_active(expected_epoch: Option<u64>) -> bool {
    if !is_pet_enabled() {
        return false;
    }
    match expected_epoch {
        Some(epoch) => current_pet_epoch() == epoch,
        None => true,
    }
}

fn is_pet_user_moved() -> bool {
    PET_USER_MOVED.load(Ordering::SeqCst)
}

fn apply_pet_ignore_cursor_events(
    window: &WebviewWindow,
    ignore: bool,
    force: bool,
) -> Result<(), String> {
    let effective_ignore = ignore || !is_pet_enabled();
    let previous = PET_IGNORE_CURSOR_EVENTS.swap(effective_ignore, Ordering::SeqCst);
    if !force && previous == effective_ignore {
        return Ok(());
    }
    window
        .set_ignore_cursor_events(effective_ignore)
        .map_err(|e| format!("pet window cursor passthrough: {e}"))
}

#[tauri::command]
pub fn get_pet_window_enabled() -> bool {
    is_pet_enabled()
}

#[tauri::command]
pub fn set_pet_window_user_moved(moved: bool) {
    PET_USER_MOVED.store(moved, Ordering::SeqCst);
}

#[tauri::command]
pub fn notify_pet_window_ready() {
    if let Ok(mut policy) = recovery_policy().lock() {
        policy.on_page_loaded();
    }
}

#[tauri::command]
pub fn set_pet_window_ignore_cursor_events(app: AppHandle, ignore: bool) -> Result<(), String> {
    let Some(window) = app.get_webview_window(PET_WINDOW_LABEL) else {
        return Ok(());
    };
    apply_pet_ignore_cursor_events(&window, ignore, false)
}

#[tauri::command]
pub fn get_pet_window_ignore_cursor_events(app: AppHandle) -> Result<bool, String> {
    let Some(window) = app.get_webview_window(PET_WINDOW_LABEL) else {
        return Ok(true);
    };

    #[cfg(target_os = "macos")]
    {
        use cef_objc2_app_kit::NSWindow;

        run_on_pet_window_main_thread(&window, move |window| {
            let ns_window = window
                .ns_window()
                .map_err(|e| format!("pet window nswindow for cursor state: {e}"))?;
            let ns_window: &NSWindow = unsafe { &*ns_window.cast() };
            Ok(ns_window.ignoresMouseEvents())
        })
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        Ok(PET_IGNORE_CURSOR_EVENTS.load(Ordering::SeqCst))
    }
}

#[tauri::command]
pub fn get_pet_window_cursor_position(
    app: AppHandle,
) -> Result<Option<PetCursorLocalPosition>, String> {
    if !is_pet_enabled() {
        return Ok(None);
    }
    let Some(window) = app.get_webview_window(PET_WINDOW_LABEL) else {
        return Ok(None);
    };

    #[cfg(target_os = "macos")]
    {
        use cef_objc2_app_kit::{NSEvent, NSWindow};

        run_on_pet_window_main_thread(&window, move |window| {
            let ns_window = window
                .ns_window()
                .map_err(|e| format!("pet window nswindow for cursor position: {e}"))?;
            let ns_window: &NSWindow = unsafe { &*ns_window.cast() };
            let mouse = NSEvent::mouseLocation();
            let frame = ns_window.frame();
            let content_rect = ns_window.contentRectForFrameRect(frame);
            Ok(Some(appkit_cursor_to_window_local(
                mouse.x,
                mouse.y,
                content_rect.origin.x,
                content_rect.origin.y,
                content_rect.size.height,
            )))
        })
    }

    #[cfg(not(target_os = "macos"))]
    {
        let cursor = window
            .cursor_position()
            .map_err(|e| format!("pet window cursor position: {e}"))?;
        let window_pos = window
            .inner_position()
            .map_err(|e| format!("pet window inner position: {e}"))?;
        let window_scale = window
            .scale_factor()
            .map_err(|e| format!("pet window scale factor: {e}"))?;
        let primary_scale = window
            .primary_monitor()
            .ok()
            .flatten()
            .map(|monitor| monitor.scale_factor())
            .unwrap_or(window_scale);
        Ok(Some(non_macos_cursor_to_window_local(
            cursor.x,
            cursor.y,
            primary_scale,
            window_pos.x as f64,
            window_pos.y as f64,
            window_scale,
        )))
    }
}

pub fn sync_pet_window_visibility(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let was_enabled = PET_ENABLED.swap(enabled, Ordering::SeqCst);
    if !enabled {
        PET_VISIBILITY_EPOCH.fetch_add(1, Ordering::SeqCst);
        let _ = app.emit("pet-window-enabled-changed", false);
        return hide_pet_window(app);
    }

    if !was_enabled {
        PET_VISIBILITY_EPOCH.fetch_add(1, Ordering::SeqCst);
        let _ = app.emit("pet-window-enabled-changed", true);
        return show_pet_window(app);
    }

    // `enabled` was already true (e.g. user saved an unrelated setting).
    // Preserve any existing window position instead of snapping it back.
    if let Some(window) = app.get_webview_window(PET_WINDOW_LABEL) {
        let should_reload = recovery_policy()
            .lock()
            .map(|mut policy| policy.take_manual_reload())
            .unwrap_or(false);
        if should_reload {
            let _ = window.reload();
        }
        if !window.is_visible().unwrap_or(false) {
            let epoch = current_pet_epoch();
            configure_pet_window(&window, Some(epoch))?;
            if let Some(size) = current_pet_window_logical_size(&window) {
                #[cfg(target_os = "macos")]
                sync_pet_window_macos_frame(&window, size)?;
                if is_pet_user_moved() {
                    clamp_existing_pet_window_to_monitor(&window, size)?;
                } else {
                    position_pet_window_for_size(app, &window, size.width, size.height)?;
                }
            }
            apply_pet_ignore_cursor_events(&window, true, true)?;
            if is_pet_epoch_active(Some(epoch)) {
                window.show().map_err(|e| format!("show pet window: {e}"))?;
                apply_pet_window_after_show(&window, Some(epoch))?;
            }
        }
        return Ok(());
    }

    show_pet_window(app)
}

pub fn show_pet_window(app: &AppHandle) -> Result<(), String> {
    PET_ENABLED.store(true, Ordering::SeqCst);
    let epoch = current_pet_epoch();
    let (window, created) = match app.get_webview_window(PET_WINDOW_LABEL) {
        Some(window) => (window, false),
        None => {
            PET_USER_MOVED.store(false, Ordering::SeqCst);
            (build_pet_window(app)?, true)
        }
    };

    let should_reload = !created
        && recovery_policy()
            .lock()
            .map(|mut policy| policy.take_manual_reload())
            .unwrap_or(false);

    configure_pet_window(&window, Some(epoch))?;
    if created {
        position_pet_window(app, &window)?;
    } else if let Some(size) = current_pet_window_logical_size(&window) {
        #[cfg(target_os = "macos")]
        sync_pet_window_macos_frame(&window, size)?;
        if is_pet_user_moved() {
            clamp_existing_pet_window_to_monitor(&window, size)?;
        } else {
            position_pet_window_for_size(app, &window, size.width, size.height)?;
        }
    } else if !is_pet_user_moved() {
        position_pet_window(app, &window)?;
    }

    if should_reload {
        let _ = window.reload();
    }

    // Default to native click-through so transparent areas never block desktop
    // clicks; PetOverlay dynamically enables cursor capture only over interactive
    // hit regions (cat body / bubbles).
    apply_pet_ignore_cursor_events(&window, true, true)?;
    if !is_pet_epoch_active(Some(epoch)) {
        return Ok(());
    }
    window.show().map_err(|e| format!("show pet window: {e}"))?;
    apply_pet_window_after_show(&window, Some(epoch))?;
    Ok(())
}

pub fn hide_pet_window(app: &AppHandle) -> Result<(), String> {
    PET_ENABLED.store(false, Ordering::SeqCst);
    PET_VISIBILITY_EPOCH.fetch_add(1, Ordering::SeqCst);
    if let Some(window) = app.get_webview_window(PET_WINDOW_LABEL) {
        let _ = apply_pet_ignore_cursor_events(&window, true, true);
        window.hide().map_err(|e| format!("hide pet window: {e}"))?;
    }
    Ok(())
}

pub fn handle_main_window_moved(app: &AppHandle) {
    if !is_pet_enabled() || is_pet_user_moved() {
        return;
    }
    let Some(main_window) = app.get_webview_window("main") else {
        return;
    };
    let Ok(Some(main_monitor)) = main_window.current_monitor() else {
        return;
    };
    let next_sig = MonitorSignature::from_monitor(&main_monitor);
    let monitor_changed = anchored_monitor_slot()
        .lock()
        .map(|mut slot| {
            if *slot == Some(next_sig) {
                false
            } else {
                *slot = Some(next_sig);
                true
            }
        })
        .unwrap_or(false);
    if !monitor_changed {
        return;
    }
    let Some(pet_window) = app.get_webview_window(PET_WINDOW_LABEL) else {
        return;
    };
    let Some(size) = current_pet_window_logical_size(&pet_window) else {
        return;
    };
    let _ = position_pet_window_on_monitor(&pet_window, &main_monitor, size.width, size.height);
    #[cfg(target_os = "macos")]
    let _ = sync_pet_window_macos_frame(&pet_window, size);
}

pub fn handle_page_load(webview: &Webview, event: tauri::webview::PageLoadEvent) {
    if matches!(event, tauri::webview::PageLoadEvent::Finished) {
        if let Ok(mut policy) = recovery_policy().lock() {
            policy.on_page_loaded();
        }
        if is_pet_enabled() {
            if let Some(window) = webview.app_handle().get_webview_window(PET_WINDOW_LABEL) {
                if let Some(size) = current_pet_window_logical_size(&window) {
                    #[cfg(target_os = "macos")]
                    let _ = sync_pet_window_macos_frame(&window, size);
                }
            }
        }
    }
}

pub fn handle_webcontent_terminated(webview: &Webview) {
    let app = webview.app_handle().clone();
    let enabled = is_pet_enabled();
    let epoch = current_pet_epoch();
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
            if !is_pet_epoch_active(Some(epoch)) {
                if let Ok(mut policy) = recovery_policy().lock() {
                    policy.mark_reload_dispatched(false);
                }
                return;
            }
            let reload_result = (|| -> Result<bool, String> {
                let Some(window) = app.get_webview_window(PET_WINDOW_LABEL) else {
                    return Ok(false);
                };
                if !is_pet_epoch_active(Some(epoch)) {
                    return Ok(false);
                }
                configure_pet_window(&window, Some(epoch))?;
                if !is_pet_epoch_active(Some(epoch)) {
                    return Ok(false);
                }
                window
                    .reload()
                    .map_err(|e| format!("reload pet window: {e}"))?;
                if let Some(size) = current_pet_window_logical_size(&window) {
                    #[cfg(target_os = "macos")]
                    sync_pet_window_macos_frame(&window, size)?;
                }
                if !is_pet_epoch_active(Some(epoch)) {
                    let _ = window.hide();
                    return Ok(false);
                }
                apply_pet_ignore_cursor_events(&window, true, true)?;
                window
                    .show()
                    .map_err(|e| format!("show recovered pet window: {e}"))?;
                apply_pet_window_after_show(&window, Some(epoch))?;
                Ok(true)
            })();
            match &reload_result {
                Ok(dispatched) => {
                    if let Ok(mut policy) = recovery_policy().lock() {
                        policy.mark_reload_dispatched(*dispatched);
                    }
                }
                Err(error) => {
                    eprintln!("Desktop pet recovery warning: {error}");
                    if let Ok(mut policy) = recovery_policy().lock() {
                        policy.mark_reload_dispatched(false);
                    }
                }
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
    let preserve = preserve_position.unwrap_or(false) || is_pet_user_moved();
    if preserve_position == Some(true) {
        PET_USER_MOVED.store(true, Ordering::SeqCst);
    }

    resize_and_position_pet_window(&app, &window, width, height, preserve)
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
    apply_pet_ignore_cursor_events(&window, true, true)?;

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
    let epoch = current_pet_epoch();
    let effective_visible = visible && is_pet_enabled();
    if let Some(window) = app.get_webview_window(PET_WINDOW_LABEL) {
        if effective_visible {
            // Keep click-through by default; hover hit-test enables capture only over interactive regions.
            apply_pet_ignore_cursor_events(&window, true, false)?;
            window
                .show()
                .map_err(|e| format!("show pet window content: {e}"))?;
            apply_pet_window_after_show(&window, Some(epoch))?;
        } else {
            apply_pet_ignore_cursor_events(&window, true, true)?;
            window
                .hide()
                .map_err(|e| format!("hide pet window content: {e}"))?;
        }
    }
    Ok(())
}

fn configure_pet_window(
    window: &WebviewWindow,
    expected_epoch: Option<u64>,
) -> Result<(), String> {
    window
        .set_decorations(false)
        .map_err(|e| format!("pet window decorations: {e}"))?;

    #[cfg(target_os = "macos")]
    {
        apply_pet_window_macos_behavior(window, expected_epoch, false)
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = expected_epoch;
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

fn clamp_existing_pet_window_to_monitor(
    window: &WebviewWindow,
    size: tauri::LogicalSize<f64>,
) -> Result<(), String> {
    let Ok(scale) = window.scale_factor() else {
        return Ok(());
    };
    if !scale.is_finite() || scale <= 0.0 {
        return Ok(());
    }
    let Ok(current_position) = window.outer_position() else {
        return Ok(());
    };
    let logical_position = tauri::LogicalPosition {
        x: current_position.x as f64 / scale,
        y: current_position.y as f64 / scale,
    };
    if let Some(monitor) = window.current_monitor().ok().flatten() {
        let clamped = clamp_position_to_monitor(
            logical_position,
            size,
            *monitor.position(),
            *monitor.size(),
            monitor.scale_factor(),
        );
        if (clamped.x - logical_position.x).abs() > 0.5
            || (clamped.y - logical_position.y).abs() > 0.5
        {
            window
                .set_position(tauri::Position::Logical(clamped))
                .map_err(|e| format!("clamp moved pet window: {e}"))?;
        }
    }
    Ok(())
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

fn apply_pet_window_after_show(
    window: &WebviewWindow,
    expected_epoch: Option<u64>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        apply_pet_window_macos_behavior(window, expected_epoch, true)
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, expected_epoch);
        Ok(())
    }
}

#[cfg(target_os = "macos")]
fn apply_pet_window_macos_behavior(
    window: &WebviewWindow,
    expected_epoch: Option<u64>,
    order_front: bool,
) -> Result<(), String> {
    use objc2_app_kit::{NSStatusWindowLevel, NSWindow};

    run_on_pet_window_main_thread(window, move |window| {
        if !is_pet_epoch_active(expected_epoch) {
            let _ = window.hide();
            return Ok(());
        }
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
        if order_front && is_pet_epoch_active(expected_epoch) {
            unsafe {
                ns_window.orderFrontRegardless();
            }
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
fn run_on_pet_window_main_thread<T, F>(window: &WebviewWindow, action: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&WebviewWindow) -> Result<T, String> + Send + 'static,
{
    if cef_objc2::MainThreadMarker::new().is_some() {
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

fn appkit_cursor_to_window_local(
    mouse_x: f64,
    mouse_y: f64,
    content_x: f64,
    content_y: f64,
    content_height: f64,
) -> PetCursorLocalPosition {
    PetCursorLocalPosition {
        x: mouse_x - content_x,
        y: content_height - (mouse_y - content_y),
    }
}

#[cfg_attr(target_os = "macos", allow(dead_code))]
fn non_macos_cursor_to_window_local(
    cursor_x: f64,
    cursor_y: f64,
    primary_scale: f64,
    window_x: f64,
    window_y: f64,
    window_scale: f64,
) -> PetCursorLocalPosition {
    let p_scale = if primary_scale.is_finite() && primary_scale > 0.0 {
        primary_scale
    } else {
        1.0
    };
    let w_scale = if window_scale.is_finite() && window_scale > 0.0 {
        window_scale
    } else {
        1.0
    };
    PetCursorLocalPosition {
        x: (cursor_x / p_scale) - (window_x / w_scale),
        y: (cursor_y / p_scale) - (window_y / w_scale),
    }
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

fn position_pet_window_on_monitor(
    window: &WebviewWindow,
    monitor: &tauri::Monitor,
    window_width: f64,
    window_height: f64,
) -> Result<(), String> {
    if let Ok(mut slot) = anchored_monitor_slot().lock() {
        *slot = Some(MonitorSignature::from_monitor(monitor));
    }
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

fn position_pet_window_for_size(
    app: &AppHandle,
    window: &WebviewWindow,
    window_width: f64,
    window_height: f64,
) -> Result<(), String> {
    let Some(monitor) = resolve_target_monitor(app, window)? else {
        return Ok(());
    };
    position_pet_window_on_monitor(window, &monitor, window_width, window_height)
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
    fn appkit_cursor_to_window_local_is_exact_across_mixed_dpi_displays() {
        // Primary 2x display: window at AppKit logical (1504, 28), height 276.
        // Cursor at AppKit logical (1620, 120) -> local x = 116, y = 276 - 92 = 184.
        let primary = appkit_cursor_to_window_local(1620.0, 120.0, 1504.0, 28.0, 276.0);
        assert_eq!(primary.x, 116.0);
        assert_eq!(primary.y, 184.0);

        // Secondary 1x display below primary (negative AppKit Y & X):
        // Window at AppKit logical (-200, -1100), height 276.
        // Cursor at AppKit logical (-100, -1000) -> local x = 100, y = 276 - 100 = 176.
        let secondary = appkit_cursor_to_window_local(-100.0, -1000.0, -200.0, -1100.0, 276.0);
        assert_eq!(secondary.x, 100.0);
        assert_eq!(secondary.y, 176.0);
    }

    #[test]
    fn non_macos_cursor_to_window_local_normalizes_primary_and_window_scales() {
        // Primary 2x (cursor physical 2000, 2400 -> logical 1000, 1200);
        // window on 1x secondary at logical (900, 1000) -> local (100, 200).
        let local = non_macos_cursor_to_window_local(2000.0, 2400.0, 2.0, 900.0, 1000.0, 1.0);
        assert_eq!(local.x, 100.0);
        assert_eq!(local.y, 200.0);
    }

    #[test]
    fn pet_recovery_policy_waits_for_page_load_and_retries_on_repeated_crash() {
        let mut policy = PetRecoveryPolicy::default();
        let t0 = Instant::now();

        // First crash schedules 1s retry.
        assert_eq!(policy.on_terminated(true, t0), Some(Duration::from_secs(1)));
        // Duplicate termination while sleeping in-flight does not double-schedule.
        assert_eq!(policy.on_terminated(true, t0), None);
        // Dispatching reload does NOT clear needs_reload yet (waits for page load).
        policy.mark_reload_dispatched(true);
        assert!(policy.needs_reload);
        assert!(policy.awaiting_page_load);

        // Crashing again before page load finishes advances to 2nd delay (3s).
        assert_eq!(
            policy.on_terminated(true, t0 + Duration::from_secs(2)),
            Some(Duration::from_secs(3))
        );
        policy.mark_reload_dispatched(true);
        // Page load completion clears recovery flags.
        policy.on_page_loaded();
        assert!(!policy.needs_reload);
        assert!(!policy.awaiting_page_load);

        // 3rd crash within window uses 10s delay.
        assert_eq!(
            policy.on_terminated(true, t0 + Duration::from_secs(6)),
            Some(Duration::from_secs(10))
        );
        policy.mark_reload_dispatched(false);
        assert!(policy.needs_reload);

        // 4th crash within 10min window hits cap -> manual reload stays available.
        assert_eq!(
            policy.on_terminated(true, t0 + Duration::from_secs(20)),
            None
        );
        assert!(policy.take_manual_reload());
        // Needs page load confirmation to clear; manual reload remains true until loaded.
        policy.on_page_loaded();
        assert!(!policy.take_manual_reload());

        // Crash while disabled marks needs_reload for re-enable.
        assert_eq!(
            policy.on_terminated(false, t0 + Duration::from_secs(25)),
            None
        );
        assert!(policy.take_manual_reload());
    }

    #[test]
    fn pet_visibility_epoch_invalidates_stale_recovery_guard() {
        PET_ENABLED.store(true, Ordering::SeqCst);
        let epoch = PET_VISIBILITY_EPOCH.fetch_add(1, Ordering::SeqCst) + 1;
        assert!(is_pet_epoch_active(Some(epoch)));

        // Disabling bumps epoch and turns off enabled flag.
        PET_ENABLED.store(false, Ordering::SeqCst);
        PET_VISIBILITY_EPOCH.fetch_add(1, Ordering::SeqCst);
        assert!(!is_pet_epoch_active(Some(epoch)));

        // Re-enabling does NOT resurrect an older recovery thread's epoch.
        PET_ENABLED.store(true, Ordering::SeqCst);
        PET_VISIBILITY_EPOCH.fetch_add(1, Ordering::SeqCst);
        assert!(!is_pet_epoch_active(Some(epoch)));

        // Reset test global state cleanly.
        PET_ENABLED.store(false, Ordering::SeqCst);
    }
}
