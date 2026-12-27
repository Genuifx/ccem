use std::{
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Mutex, OnceLock,
    },
    time::{Duration, Instant},
};
use tauri::{
    AppHandle, Emitter, Manager, Webview, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};

#[path = "pet_window_state.rs"]
mod pet_window_state;

pub use pet_window_state::{PetCursorLocalPosition, PetHitRect, PetHitRegions};
use pet_window_state::*;

pub const PET_WINDOW_LABEL: &str = "desktop-pet";

static PET_ENABLED: AtomicBool = AtomicBool::new(false);
static PET_VISIBILITY_EPOCH: AtomicU64 = AtomicU64::new(0);
static PET_RESIZE_SEQ: AtomicU64 = AtomicU64::new(0);
static PET_USER_MOVED: AtomicBool = AtomicBool::new(false);
static PET_DOCUMENT_HIDDEN: AtomicBool = AtomicBool::new(false);
static PET_IGNORE_CURSOR_EVENTS: AtomicBool = AtomicBool::new(true);
static PET_HIT_GEOMETRY_VERSION: AtomicU64 = AtomicU64::new(0);

fn recovery_policy() -> &'static Mutex<PetRecoveryPolicy> {
    static POLICY: OnceLock<Mutex<PetRecoveryPolicy>> = OnceLock::new();
    POLICY.get_or_init(|| Mutex::new(PetRecoveryPolicy::default()))
}

fn anchored_monitor_slot() -> &'static Mutex<Option<MonitorSignature>> {
    static MONITOR: OnceLock<Mutex<Option<MonitorSignature>>> = OnceLock::new();
    MONITOR.get_or_init(|| Mutex::new(None))
}

fn pet_hit_regions_slot() -> &'static Mutex<PetHitRegions> {
    static REGIONS: OnceLock<Mutex<PetHitRegions>> = OnceLock::new();
    REGIONS.get_or_init(|| Mutex::new(PetHitRegions::default()))
}

fn pet_window_logical_frame_slot() -> &'static Mutex<Option<PetHitRect>> {
    static FRAME: OnceLock<Mutex<Option<PetHitRect>>> = OnceLock::new();
    FRAME.get_or_init(|| Mutex::new(None))
}

fn drag_coordinator_slot() -> &'static Mutex<PetDragCoordinator> {
    static COORDINATOR: OnceLock<Mutex<PetDragCoordinator>> = OnceLock::new();
    COORDINATOR.get_or_init(|| Mutex::new(PetDragCoordinator::default()))
}

fn pet_window_moved_event_count() -> &'static AtomicU64 {
    static COUNT: AtomicU64 = AtomicU64::new(0);
    &COUNT
}

fn programmatic_move_slot() -> &'static Mutex<Option<ProgrammaticMoveWindow>> {
    static MOVE_GUARD: OnceLock<Mutex<Option<ProgrammaticMoveWindow>>> = OnceLock::new();
    MOVE_GUARD.get_or_init(|| Mutex::new(None))
}

fn hit_test_monitor_state() -> &'static Mutex<bool> {
    static RUNNING: OnceLock<Mutex<bool>> = OnceLock::new();
    RUNNING.get_or_init(|| Mutex::new(false))
}

fn is_pet_dragging() -> bool {
    drag_coordinator_slot()
        .lock()
        .map(|guard| guard.is_dragging())
        .unwrap_or(false)
}

fn mark_programmatic_move_in_progress() {
    if let Ok(mut slot) = programmatic_move_slot().lock() {
        *slot = Some(ProgrammaticMoveWindow {
            expires_at: Instant::now() + PET_PROGRAMMATIC_MOVE_SUPPRESSION,
        });
    }
}

fn set_cached_pet_window_logical_frame(rect: PetHitRect) {
    if let Ok(mut slot) = pet_window_logical_frame_slot().lock() {
        *slot = Some(rect);
    }
    PET_HIT_GEOMETRY_VERSION.fetch_add(1, Ordering::SeqCst);
}

fn adjust_active_drag_start_for_programmatic_rect(previous: Option<PetHitRect>, next: PetHitRect) {
    let Some(prev) = previous else {
        return;
    };
    let dx = next.left - prev.left;
    let dy = next.top - prev.top;
    if let Ok(mut coordinator) = drag_coordinator_slot().lock() {
        coordinator.adjust_start_for_programmatic_shift(dx, dy);
    }
}

fn mark_pet_user_moved_and_notify(app: &AppHandle) {
    PET_USER_MOVED.store(true, Ordering::SeqCst);
    let _ = app.emit_to(PET_WINDOW_LABEL, "pet-window-user-moved", true);
}

fn emit_pet_layout_changed(app: &AppHandle) {
    let _ = app.emit_to(PET_WINDOW_LABEL, "pet-window-layout-changed", ());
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

fn next_pet_resize_seq() -> u64 {
    PET_RESIZE_SEQ.fetch_add(1, Ordering::SeqCst) + 1
}

fn is_pet_resize_current(expected_epoch: u64, resize_seq: u64) -> bool {
    should_apply_pet_resize(
        is_pet_enabled(),
        current_pet_epoch(),
        expected_epoch,
        PET_RESIZE_SEQ.load(Ordering::SeqCst),
        resize_seq,
    )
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

/// Completes a drag atomically: reads the post-drag window frame while drag
/// protection is still active (so any concurrent resize queues into
/// `pending_resize`), then exits drag protection and takes any same-epoch
/// `pending_resize` under a single lock acquisition.
///
/// When `expected_session_id` is `Some(id)`, an in-flight monitor release
/// callback for an earlier drag becomes a strict no-op if a newer drag session
/// has already started before the lock was acquired.
fn finish_pet_drag(app: &AppHandle, expected_session_id: Option<u64>) -> bool {
    let after_frame = app
        .get_webview_window(PET_WINDOW_LABEL)
        .and_then(|window| read_pet_window_logical_frame_sync(&window));

    let outcome = drag_coordinator_slot()
        .lock()
        .map(|mut coordinator| {
            coordinator.complete_drag(
                expected_session_id,
                after_frame,
                current_pet_epoch(),
                is_pet_enabled(),
            )
        })
        .unwrap_or(DragCompletionOutcome {
            completed: false,
            user_moved: false,
            flush_resize: None,
        });

    if !outcome.completed {
        return false;
    }

    if let Some(frame) = after_frame {
        set_cached_pet_window_logical_frame(frame);
    } else {
        PET_HIT_GEOMETRY_VERSION.fetch_add(1, Ordering::SeqCst);
    }

    if outcome.user_moved {
        mark_pet_user_moved_and_notify(app);
    }

    if let Some(pending) = outcome.flush_resize {
        if is_pet_resize_current(pending.epoch, pending.seq) {
            if let Some(window) = app.get_webview_window(PET_WINDOW_LABEL) {
                let preserve = pending.preserve_position.unwrap_or(false) || is_pet_user_moved();
                if resize_and_position_pet_window(
                    app,
                    &window,
                    pending.width,
                    pending.height,
                    preserve,
                    pending.epoch,
                    pending.seq,
                    true,
                )
                .is_ok()
                {
                    emit_pet_layout_changed(app);
                }
            }
        }
    }
    true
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
pub fn set_pet_window_document_hidden(app: AppHandle, hidden: bool) -> Result<(), String> {
    PET_DOCUMENT_HIDDEN.store(hidden, Ordering::SeqCst);
    PET_HIT_GEOMETRY_VERSION.fetch_add(1, Ordering::SeqCst);
    if hidden && !is_pet_dragging() {
        if let Some(window) = app.get_webview_window(PET_WINDOW_LABEL) {
            apply_pet_ignore_cursor_events(&window, true, false)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn set_pet_window_hit_regions(app: AppHandle, regions: PetHitRegions) {
    if let Ok(mut slot) = pet_hit_regions_slot().lock() {
        *slot = regions;
    }
    if let Some(window) = app.get_webview_window(PET_WINDOW_LABEL) {
        schedule_pet_window_logical_frame_refresh(&window, false);
    }
    PET_HIT_GEOMETRY_VERSION.fetch_add(1, Ordering::SeqCst);
}

#[tauri::command]
pub fn set_pet_window_dragging(app: AppHandle, dragging: bool) -> Result<(), String> {
    if dragging {
        if !is_pet_enabled() {
            return Ok(());
        }
        let epoch = current_pet_epoch();
        let start_frame = app
            .get_webview_window(PET_WINDOW_LABEL)
            .and_then(|window| read_pet_window_logical_frame_sync(&window));
        if let Some(frame) = start_frame {
            set_cached_pet_window_logical_frame(frame);
        }
        let prior_user_moved = drag_coordinator_slot()
            .lock()
            .map(|mut coordinator| coordinator.start_drag(start_frame, epoch, Instant::now()))
            .unwrap_or(false);
        if prior_user_moved {
            mark_pet_user_moved_and_notify(&app);
        }
        PET_HIT_GEOMETRY_VERSION.fetch_add(1, Ordering::SeqCst);
        if let Some(window) = app.get_webview_window(PET_WINDOW_LABEL) {
            apply_pet_ignore_cursor_events(&window, false, false)?;
        }
        ensure_pet_hit_test_monitor(&app);
    } else {
        let _ = finish_pet_drag(&app, None);
    }
    Ok(())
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

    let _ = window;
    Ok(PET_IGNORE_CURSOR_EVENTS.load(Ordering::SeqCst))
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

    let cursor = window
        .cursor_position()
        .map_err(|e| format!("pet window cursor position: {e}"))?;
    let window_pos = window
        .inner_position()
        .map_err(|e| format!("pet window inner position: {e}"))?;
    let window_scale = window
        .scale_factor()
        .map_err(|e| format!("pet window scale factor: {e}"))?;
    Ok(Some(non_macos_cursor_to_window_local(
        cursor.x,
        cursor.y,
        window_pos.x as f64,
        window_pos.y as f64,
        window_scale,
    )))
}

pub fn sync_pet_window_visibility(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let was_enabled = PET_ENABLED.swap(enabled, Ordering::SeqCst);
    if !enabled {
        PET_VISIBILITY_EPOCH.fetch_add(1, Ordering::SeqCst);
        if let Ok(mut policy) = recovery_policy().lock() {
            policy.cancel_in_flight();
        }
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
        let epoch = current_pet_epoch();
        let should_reload = recovery_policy()
            .lock()
            .map(|mut policy| policy.take_manual_reload(epoch))
            .unwrap_or(false);
        if should_reload {
            let _ = window.reload();
        }
        if !window.is_visible().unwrap_or(false) {
            configure_pet_window(&window, Some(epoch))?;
            if let Some(size) = current_pet_window_logical_size(&window) {
                if is_pet_user_moved() {
                    clamp_existing_pet_window_to_monitor(&window, size, epoch)?;
                } else {
                    position_pet_window_for_size(app, &window, size.width, size.height, epoch)?;
                }
            }
            apply_pet_ignore_cursor_events(&window, true, true)?;
            show_pet_window_atomically(&window, Some(epoch))?;
            schedule_pet_window_logical_frame_refresh(&window, false);
            ensure_pet_hit_test_monitor(app);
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
            .map(|mut policy| policy.take_manual_reload(epoch))
            .unwrap_or(false);

    configure_pet_window(&window, Some(epoch))?;
    if created {
        position_pet_window(app, &window, epoch)?;
    } else if let Some(size) = current_pet_window_logical_size(&window) {
        if is_pet_user_moved() {
            clamp_existing_pet_window_to_monitor(&window, size, epoch)?;
        } else {
            position_pet_window_for_size(app, &window, size.width, size.height, epoch)?;
        }
    } else if !is_pet_user_moved() {
        position_pet_window(app, &window, epoch)?;
    }

    if should_reload {
        let _ = window.reload();
    }

    apply_pet_ignore_cursor_events(&window, true, true)?;
    show_pet_window_atomically(&window, Some(epoch))?;
    schedule_pet_window_logical_frame_refresh(&window, false);
    ensure_pet_hit_test_monitor(app);
    Ok(())
}

pub fn hide_pet_window(app: &AppHandle) -> Result<(), String> {
    PET_ENABLED.store(false, Ordering::SeqCst);
    if let Ok(mut coordinator) = drag_coordinator_slot().lock() {
        coordinator.cancel_all();
    }
    PET_VISIBILITY_EPOCH.fetch_add(1, Ordering::SeqCst);
    PET_RESIZE_SEQ.fetch_add(1, Ordering::SeqCst);
    PET_HIT_GEOMETRY_VERSION.fetch_add(1, Ordering::SeqCst);
    if let Ok(mut policy) = recovery_policy().lock() {
        policy.cancel_in_flight();
    }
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
    let epoch = current_pet_epoch();
    let _ =
        position_pet_window_on_monitor(&pet_window, &main_monitor, size.width, size.height, epoch);
}

pub fn handle_pet_window_event(window: &tauri::Window, event: &WindowEvent) {
    let app = window.app_handle();
    let Some(pet_window) = app.get_webview_window(PET_WINDOW_LABEL) else {
        return;
    };

    match event {
        WindowEvent::Moved(_) => {
            let count = pet_window_moved_event_count().fetch_add(1, Ordering::SeqCst) + 1;
            let previous = pet_window_logical_frame_slot()
                .lock()
                .ok()
                .and_then(|guard| *guard);
            let programmatic = programmatic_move_slot()
                .lock()
                .ok()
                .and_then(|guard| *guard);
            let current = read_pet_window_logical_frame_sync(&pet_window);
            if let Some(frame) = current {
                set_cached_pet_window_logical_frame(frame);
            } else {
                schedule_pet_window_logical_frame_refresh(&pet_window, false);
            }
            let dragging = is_pet_dragging();
            if !dragging
                && classify_pet_window_moved(previous, current, programmatic, Instant::now())
            {
                mark_pet_user_moved_and_notify(app);
            }
            if std::env::var_os("CCEM_PET_DEBUG_EVENTS").is_some() {
                eprintln!(
                    "[pet-window] moved event #{count} frame={current:?} dragging={dragging} user_moved={}",
                    is_pet_user_moved()
                );
            }
        }
        WindowEvent::Resized(_) => {
            schedule_pet_window_logical_frame_refresh(&pet_window, true);
        }
        WindowEvent::ScaleFactorChanged { .. } => {
            schedule_pet_window_logical_frame_refresh(&pet_window, true);
        }
        _ => {}
    }
}

pub fn handle_page_load(webview: &Webview, event: tauri::webview::PageLoadEvent) {
    if matches!(event, tauri::webview::PageLoadEvent::Finished) {
        if let Ok(mut policy) = recovery_policy().lock() {
            policy.on_page_loaded();
        }
        if is_pet_enabled() {
            if let Some(window) = webview.app_handle().get_webview_window(PET_WINDOW_LABEL) {
                schedule_pet_window_logical_frame_refresh(&window, false);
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
        .and_then(|mut policy| policy.on_terminated(enabled, epoch, Instant::now()));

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
                    policy.mark_reload_dispatched(epoch, false);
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
                if !is_pet_epoch_active(Some(epoch)) {
                    return Ok(false);
                }
                apply_pet_ignore_cursor_events(&window, true, true)?;
                show_pet_window_atomically(&window, Some(epoch))?;
                schedule_pet_window_logical_frame_refresh(&window, false);
                ensure_pet_hit_test_monitor(&app);
                Ok(is_pet_epoch_active(Some(epoch)))
            })();
            match &reload_result {
                Ok(dispatched) => {
                    if let Ok(mut policy) = recovery_policy().lock() {
                        policy.mark_reload_dispatched(epoch, *dispatched);
                    }
                }
                Err(error) => {
                    eprintln!("Desktop pet recovery warning: {error}");
                    if let Ok(mut policy) = recovery_policy().lock() {
                        policy.mark_reload_dispatched(epoch, false);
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
    if !is_pet_enabled() {
        return Ok(());
    }
    let epoch = current_pet_epoch();
    let resize_seq = next_pet_resize_seq();
    let deferred = drag_coordinator_slot()
        .lock()
        .map(|mut coordinator| {
            coordinator.defer_resize_if_dragging(width, height, preserve_position, epoch, resize_seq)
        })
        .unwrap_or(false);
    if deferred {
        return Ok(());
    }
    let Some(window) = app.get_webview_window(PET_WINDOW_LABEL) else {
        return Ok(());
    };
    let preserve = preserve_position.unwrap_or(false) || is_pet_user_moved();
    resize_and_position_pet_window(
        &app,
        &window,
        width,
        height,
        preserve,
        epoch,
        resize_seq,
        false,
    )
}

fn build_pet_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    let builder = WebviewWindowBuilder::new(
        app,
        PET_WINDOW_LABEL,
        WebviewUrl::App("index.html?window=desktop-pet".into()),
    )
    .title("CCEM Desktop Pet")
    .decorations(false)
    .resizable(false)
    .shadow(false)
    .always_on_top(true)
    .visible_on_all_workspaces(true)
    .skip_taskbar(true)
    .inner_size(PET_WINDOW_INITIAL_WIDTH, PET_WINDOW_INITIAL_HEIGHT)
    .visible(false);

    // Needs a private API on macOS, which has the native cat instead.
    #[cfg(not(target_os = "macos"))]
    let builder = builder.transparent(true);

    let window = builder
        .build()
        .map_err(|e| format!("build pet window: {e}"))?;
    apply_pet_ignore_cursor_events(&window, true, true)?;

    Ok(window)
}

#[tauri::command]
pub fn set_pet_window_content_visible(app: AppHandle, visible: bool) -> Result<(), String> {
    let epoch = current_pet_epoch();
    let effective_visible = visible && is_pet_enabled();
    if let Some(window) = app.get_webview_window(PET_WINDOW_LABEL) {
        if effective_visible {
            apply_pet_ignore_cursor_events(&window, true, false)?;
            show_pet_window_atomically(&window, Some(epoch))?;
            schedule_pet_window_logical_frame_refresh(&window, false);
            ensure_pet_hit_test_monitor(&app);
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
    if !is_pet_epoch_active(expected_epoch) {
        return Ok(());
    }
    window
        .set_decorations(false)
        .map_err(|e| format!("pet window decorations: {e}"))?;

    window
        .set_visible_on_all_workspaces(true)
        .map_err(|e| format!("pet window all workspaces: {e}"))?;
    window
        .set_always_on_top(true)
        .map_err(|e| format!("pet window always on top: {e}"))?;
    Ok(())
}

fn show_pet_window_atomically(
    window: &WebviewWindow,
    expected_epoch: Option<u64>,
) -> Result<(), String> {
    if !is_pet_epoch_active(expected_epoch) {
        return Ok(());
    }
    window.show().map_err(|e| format!("show pet window: {e}"))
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
    expected_epoch: u64,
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
    let Some(monitor) = window.current_monitor().ok().flatten() else {
        return Ok(());
    };

    if !is_pet_epoch_active(Some(expected_epoch)) {
        return Ok(());
    }
    let clamped = clamp_physical_position_to_monitor(
        current_position,
        size,
        *monitor.position(),
        *monitor.size(),
        monitor.scale_factor(),
    );
    if (clamped.x - current_position.x).abs() > 1 || (clamped.y - current_position.y).abs() > 1
    {
        mark_programmatic_move_in_progress();
        window
            .set_position(tauri::Position::Physical(clamped))
            .map_err(|e| format!("clamp moved pet window: {e}"))?;
        schedule_pet_window_logical_frame_refresh(window, false);
    }
    Ok(())
}

/// Performs resize and positioning on the main thread under `expected_epoch`
/// protection so background callers (such as `finish_pet_drag`) enqueue
/// `setFrameTopLeftPoint` and the FIFO GCD frame readback in a single main-thread
/// hop with zero event-loop proxy reordering.
fn resize_and_position_pet_window(
    app: &AppHandle,
    window: &WebviewWindow,
    width: f64,
    height: f64,
    preserve_position: bool,
    expected_epoch: u64,
    resize_seq: u64,
    notify_layout_after_readback: bool,
) -> Result<(), String> {
    let size = pet_window_size(width, height);

    if !is_pet_resize_current(expected_epoch, resize_seq) {
        return Ok(());
    }
    let next_physical_position = if preserve_position {
        let current_position = window
            .outer_position()
            .map_err(|e| format!("pet window position: {e}"))?;
        let current_size = window
            .outer_size()
            .map_err(|e| format!("pet window size: {e}"))?;
        let scale = window
            .scale_factor()
            .map_err(|e| format!("pet window scale factor: {e}"))?;
        let anchored = tauri::PhysicalPosition::new(
            current_position.x + current_size.width as i32
                - (size.width * scale).round() as i32,
            current_position.y + current_size.height as i32
                - (size.height * scale).round() as i32,
        );
        Some(match window.current_monitor().ok().flatten() {
            Some(monitor) => clamp_physical_position_to_monitor(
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

    if !is_pet_resize_current(expected_epoch, resize_seq) {
        return Ok(());
    }

    window
        .set_size(tauri::Size::Logical(size))
        .map_err(|e| format!("resize pet window: {e}"))?;

    if let Some(position) = next_physical_position {
        mark_programmatic_move_in_progress();
        window
            .set_position(tauri::Position::Physical(position))
            .map_err(|e| format!("position moved pet window: {e}"))?;
        schedule_pet_window_logical_frame_refresh(window, notify_layout_after_readback);
        return Ok(());
    }

    position_pet_window_for_size(app, window, size.width, size.height, expected_epoch)?;
    if notify_layout_after_readback {
        emit_pet_layout_changed(app);
    }
    Ok(())
}

fn read_pet_window_logical_frame_sync(window: &WebviewWindow) -> Option<PetHitRect> {
    let (Ok(pos), Ok(size), Ok(scale)) = (
        window.inner_position(),
        window.inner_size(),
        window.scale_factor(),
    ) else {
        return None;
    };
    if !scale.is_finite() || scale <= 0.0 {
        return None;
    }
    let left = pos.x as f64 / scale;
    let top = pos.y as f64 / scale;
    Some(PetHitRect {
        left,
        right: left + (size.width as f64 / scale),
        top,
        bottom: top + (size.height as f64 / scale),
    })
}

fn schedule_pet_window_logical_frame_refresh(
    window: &WebviewWindow,
    notify_layout_changed: bool,
) {
    if let Some(rect) = read_pet_window_logical_frame_sync(window) {
        set_cached_pet_window_logical_frame(rect);
    }
    if notify_layout_changed {
        emit_pet_layout_changed(window.app_handle());
    }
}

fn ensure_pet_hit_test_monitor(app: &AppHandle) {
    {
        let mut running = hit_test_monitor_state()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if !is_pet_enabled() || *running {
            return;
        }
        *running = true;
    }

    let app_handle = app.clone();
    let spawn_result = std::thread::Builder::new()
        .name("ccem-pet-hittest".into())
        .spawn(move || {
            let mut last_cursor: Option<(i64, i64)> = None;
            let mut last_geom_version: u64 = u64::MAX;
            let mut last_hovering_cat = false;

            loop {
                if !is_pet_enabled() {
                    let should_exit = {
                        let mut running = hit_test_monitor_state()
                            .lock()
                            .unwrap_or_else(|e| e.into_inner());
                        try_exit_hit_test_monitor(&mut running, is_pet_enabled())
                    };
                    if should_exit {
                        break;
                    }
                }

                std::thread::sleep(Duration::from_millis(80));
                if !is_pet_enabled() {
                    continue;
                }

                let dragging = is_pet_dragging();

                if PET_DOCUMENT_HIDDEN.load(Ordering::SeqCst) && !dragging {
                    if !PET_IGNORE_CURSOR_EVENTS.load(Ordering::SeqCst) {
                        if let Some(window) = app_handle.get_webview_window(PET_WINDOW_LABEL) {
                            let _ = apply_pet_ignore_cursor_events(&window, true, false);
                        }
                    }
                    if last_hovering_cat {
                        last_hovering_cat = false;
                        let _ =
                            app_handle.emit_to(PET_WINDOW_LABEL, "pet-cat-hover-changed", false);
                    }
                    last_cursor = None;
                    continue;
                }

                let geom_version = PET_HIT_GEOMETRY_VERSION.load(Ordering::SeqCst);

                let local_cursor = app_handle
                    .get_webview_window(PET_WINDOW_LABEL)
                    .and_then(|window| {
                        let cursor = window.cursor_position().ok()?;
                        let pos = window.inner_position().ok()?;
                        let scale = window.scale_factor().ok()?;
                        Some(non_macos_cursor_to_window_local(
                            cursor.x,
                            cursor.y,
                            pos.x as f64,
                            pos.y as f64,
                            scale,
                        ))
                    });

                let quantized = local_cursor
                    .map(|p| ((p.x * 2.0).round() as i64, (p.y * 2.0).round() as i64));
                if !dragging && quantized == last_cursor && geom_version == last_geom_version {
                    continue;
                }
                last_cursor = quantized;
                last_geom_version = geom_version;

                let outcome = {
                    let regions = pet_hit_regions_slot()
                        .lock()
                        .map(|guard| guard.clone())
                        .unwrap_or_default();
                    hit_test_pet_overlay_regions(local_cursor, &regions, dragging)
                };

                if !is_pet_enabled() {
                    continue;
                }

                let desired_ignore = !outcome.hovering_interactive;
                if PET_IGNORE_CURSOR_EVENTS.load(Ordering::SeqCst) != desired_ignore {
                    if let Some(window) = app_handle.get_webview_window(PET_WINDOW_LABEL) {
                        let _ = apply_pet_ignore_cursor_events(&window, desired_ignore, false);
                    }
                }

                if outcome.hovering_cat != last_hovering_cat {
                    last_hovering_cat = outcome.hovering_cat;
                    let _ = app_handle.emit_to(
                        PET_WINDOW_LABEL,
                        "pet-cat-hover-changed",
                        outcome.hovering_cat,
                    );
                }
            }

            if last_hovering_cat {
                let _ = app_handle.emit_to(PET_WINDOW_LABEL, "pet-cat-hover-changed", false);
            }
        });

    if spawn_result.is_err() {
        if let Ok(mut running) = hit_test_monitor_state().lock() {
            *running = false;
        }
    }
}

fn position_pet_window(
    app: &AppHandle,
    window: &WebviewWindow,
    expected_epoch: u64,
) -> Result<(), String> {
    position_pet_window_for_size(
        app,
        window,
        PET_WINDOW_INITIAL_WIDTH,
        PET_WINDOW_INITIAL_HEIGHT,
        expected_epoch,
    )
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
    expected_epoch: u64,
) -> Result<(), String> {
    if !is_pet_epoch_active(Some(expected_epoch)) {
        return Ok(());
    }
    if let Ok(mut slot) = anchored_monitor_slot().lock() {
        *slot = Some(MonitorSignature::from_monitor(monitor));
    }
    mark_programmatic_move_in_progress();
    let next_position = monitor_bottom_right_physical_position(
        *monitor.position(),
        *monitor.size(),
        monitor.scale_factor(),
        window_width,
        window_height,
    );
    window
        .set_position(tauri::Position::Physical(next_position))
        .map_err(|e| format!("position pet window: {e}"))?;
    schedule_pet_window_logical_frame_refresh(window, false);
    Ok(())
}

fn position_pet_window_for_size(
    app: &AppHandle,
    window: &WebviewWindow,
    window_width: f64,
    window_height: f64,
    expected_epoch: u64,
) -> Result<(), String> {
    let Some(monitor) = resolve_target_monitor(app, window)? else {
        return Ok(());
    };
    position_pet_window_on_monitor(window, &monitor, window_width, window_height, expected_epoch)
}

#[cfg(test)]
#[path = "pet_window_tests.rs"]
mod pet_window_tests;
