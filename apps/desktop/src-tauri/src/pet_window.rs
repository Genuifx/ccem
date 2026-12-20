use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::{Duration, Instant},
};
use tauri::{
    AppHandle, Emitter, Manager, Webview, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};

pub const PET_WINDOW_LABEL: &str = "desktop-pet";

const PET_WINDOW_INITIAL_WIDTH: f64 = 72.0;
const PET_WINDOW_INITIAL_HEIGHT: f64 = 72.0;
const PET_WINDOW_MAX_WIDTH: f64 = 520.0;
const PET_WINDOW_MAX_HEIGHT: f64 = 360.0;
const PET_WINDOW_MARGIN: f64 = 28.0;
const PET_DRAG_MOVE_THRESHOLD_PT: f64 = 2.0;
const PET_PROGRAMMATIC_MOVE_SUPPRESSION: Duration = Duration::from_millis(600);

const PET_RECOVERY_WINDOW: Duration = Duration::from_secs(600);
const PET_RECOVERY_DELAYS: [Duration; 3] = [
    Duration::from_secs(1),
    Duration::from_secs(3),
    Duration::from_secs(10),
];

static PET_ENABLED: AtomicBool = AtomicBool::new(false);
static PET_VISIBILITY_EPOCH: AtomicU64 = AtomicU64::new(0);
static PET_USER_MOVED: AtomicBool = AtomicBool::new(false);
static PET_DRAGGING: AtomicBool = AtomicBool::new(false);
static PET_DOCUMENT_HIDDEN: AtomicBool = AtomicBool::new(false);
static PET_IGNORE_CURSOR_EVENTS: AtomicBool = AtomicBool::new(true);
static PET_HIT_GEOMETRY_VERSION: AtomicU64 = AtomicU64::new(0);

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

#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetCursorLocalPosition {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetHitRect {
    pub left: f64,
    pub right: f64,
    pub top: f64,
    pub bottom: f64,
}

impl PetHitRect {
    fn contains_point(&self, point: PetCursorLocalPosition) -> bool {
        point.x >= self.left
            && point.x <= self.right
            && point.y >= self.top
            && point.y <= self.bottom
    }

    fn contains_point_in_ellipse(&self, point: PetCursorLocalPosition) -> bool {
        let width = self.right - self.left;
        let height = self.bottom - self.top;
        if width <= 0.0 || height <= 0.0 {
            return false;
        }
        let rx = width * 0.5;
        let ry = height * 0.5;
        let cx = self.left + rx;
        let cy = self.top + ry;
        let dx = (point.x - cx) / rx;
        let dy = (point.y - cy) / ry;
        dx * dx + dy * dy <= 1.0
    }
}

#[derive(Debug, Clone, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetHitRegions {
    pub cat_rect: Option<PetHitRect>,
    pub bubble_rects: Vec<PetHitRect>,
    pub dismiss_rects: Vec<PetHitRect>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct PetHitTestOutcome {
    hovering_cat: bool,
    hovering_interactive: bool,
}

#[derive(Debug, Clone, Copy)]
struct PetDragSession {
    start_frame: Option<PetHitRect>,
    started_at: Instant,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct PendingPetResize {
    width: f64,
    height: f64,
    preserve_position: Option<bool>,
}

#[derive(Debug, Clone, Copy)]
struct ProgrammaticMoveWindow {
    expires_at: Instant,
}

fn adjust_drag_start_for_programmatic_shift(
    session: &mut PetDragSession,
    dx: f64,
    dy: f64,
) {
    if let Some(frame) = session.start_frame.as_mut() {
        frame.left += dx;
        frame.right += dx;
        frame.top += dy;
        frame.bottom += dy;
    }
}

fn did_frame_move(
    before: Option<PetHitRect>,
    after: Option<PetHitRect>,
    threshold_pt: f64,
) -> bool {
    let (Some(before), Some(after)) = (before, after) else {
        return false;
    };
    (after.left - before.left).hypot(after.top - before.top) >= threshold_pt
}

fn classify_pet_window_moved(
    previous: Option<PetHitRect>,
    current: Option<PetHitRect>,
    programmatic: Option<ProgrammaticMoveWindow>,
    now: Instant,
) -> bool {
    if programmatic.is_some_and(|window| now <= window.expires_at) {
        return false;
    }
    did_frame_move(previous, current, PET_DRAG_MOVE_THRESHOLD_PT)
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn should_finish_macos_drag(left_button_down: bool, elapsed: Duration) -> bool {
    !left_button_down || elapsed >= Duration::from_secs(60)
}

fn try_exit_hit_test_monitor(running: &mut bool, enabled: bool) -> bool {
    if enabled {
        false
    } else {
        *running = false;
        true
    }
}

fn hit_test_pet_overlay_regions(
    point: Option<PetCursorLocalPosition>,
    regions: &PetHitRegions,
    is_dragging: bool,
) -> PetHitTestOutcome {
    let Some(point) = point else {
        return PetHitTestOutcome {
            hovering_cat: false,
            hovering_interactive: is_dragging,
        };
    };

    let hovering_cat = regions
        .cat_rect
        .is_some_and(|rect| rect.contains_point_in_ellipse(point));
    if hovering_cat || is_dragging {
        return PetHitTestOutcome {
            hovering_cat,
            hovering_interactive: true,
        };
    }

    if regions
        .bubble_rects
        .iter()
        .any(|rect| rect.contains_point(point))
        || regions
            .dismiss_rects
            .iter()
            .any(|rect| rect.contains_point(point))
    {
        return PetHitTestOutcome {
            hovering_cat: false,
            hovering_interactive: true,
        };
    }

    PetHitTestOutcome {
        hovering_cat: false,
        hovering_interactive: false,
    }
}

#[derive(Debug, Default)]
struct PetRecoveryPolicy {
    attempts: VecDeque<Instant>,
    needs_reload: bool,
    in_flight_epoch: Option<u64>,
    awaiting_page_load: bool,
}

impl PetRecoveryPolicy {
    fn on_terminated(&mut self, enabled: bool, epoch: u64, now: Instant) -> Option<Duration> {
        self.needs_reload = true;
        if !enabled {
            self.in_flight_epoch = None;
            self.awaiting_page_load = false;
            return None;
        }
        if self.in_flight_epoch == Some(epoch) {
            return None;
        }
        // A crash while waiting for the previous reload to finish (or from a
        // newer visibility epoch) advances to the next bounded retry slot.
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
        self.in_flight_epoch = Some(epoch);
        Some(delay)
    }

    /// Release any in-flight recovery lock when disabling the pet so a fast
    /// disable -> re-enable cycle can immediately trigger a fresh manual reload
    /// without being blocked by an old sleeping thread.
    fn cancel_in_flight(&mut self) {
        self.in_flight_epoch = None;
        self.awaiting_page_load = false;
    }

    /// Only the currently active in-flight epoch may update dispatch state;
    /// stale threads from superseded epochs become strict no-ops.
    fn mark_reload_dispatched(&mut self, epoch: u64, succeeded: bool) {
        if self.in_flight_epoch != Some(epoch) {
            return;
        }
        self.in_flight_epoch = None;
        self.awaiting_page_load = succeeded;
        // Keep `needs_reload = true` until `on_page_loaded()` confirms the page
        // actually rendered/loaded cleanly.
    }

    fn on_page_loaded(&mut self) {
        self.needs_reload = false;
        self.in_flight_epoch = None;
        self.awaiting_page_load = false;
    }

    fn take_manual_reload(&mut self, current_epoch: u64) -> bool {
        if !self.needs_reload || self.in_flight_epoch == Some(current_epoch) {
            return false;
        }
        self.attempts.clear();
        self.in_flight_epoch = None;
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

fn pet_hit_regions_slot() -> &'static Mutex<PetHitRegions> {
    static REGIONS: OnceLock<Mutex<PetHitRegions>> = OnceLock::new();
    REGIONS.get_or_init(|| Mutex::new(PetHitRegions::default()))
}

fn pet_window_logical_frame_slot() -> &'static Mutex<Option<PetHitRect>> {
    static FRAME: OnceLock<Mutex<Option<PetHitRect>>> = OnceLock::new();
    FRAME.get_or_init(|| Mutex::new(None))
}

fn pet_drag_session_slot() -> &'static Mutex<Option<PetDragSession>> {
    static DRAG: OnceLock<Mutex<Option<PetDragSession>>> = OnceLock::new();
    DRAG.get_or_init(|| Mutex::new(None))
}

fn pending_pet_resize_slot() -> &'static Mutex<Option<PendingPetResize>> {
    static PENDING_RESIZE: OnceLock<Mutex<Option<PendingPetResize>>> = OnceLock::new();
    PENDING_RESIZE.get_or_init(|| Mutex::new(None))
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

fn adjust_active_drag_start_for_programmatic_rect(
    previous: Option<PetHitRect>,
    next: PetHitRect,
) {
    if !PET_DRAGGING.load(Ordering::SeqCst) {
        return;
    }
    let Some(prev) = previous else {
        return;
    };
    let dx = next.left - prev.left;
    let dy = next.top - prev.top;
    if let Ok(mut slot) = pet_drag_session_slot().lock() {
        if let Some(session) = slot.as_mut() {
            adjust_drag_start_for_programmatic_shift(session, dx, dy);
        }
    }
}

fn mark_pet_user_moved_and_notify(app: &AppHandle) {
    PET_USER_MOVED.store(true, Ordering::SeqCst);
    let _ = app.emit_to(PET_WINDOW_LABEL, "pet-window-user-moved", true);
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

fn finish_pet_drag(app: &AppHandle) {
    let session = pet_drag_session_slot()
        .lock()
        .ok()
        .and_then(|mut guard| guard.take());
    PET_DRAGGING.store(false, Ordering::SeqCst);

    let after_frame = app
        .get_webview_window(PET_WINDOW_LABEL)
        .and_then(|window| read_pet_window_logical_frame_sync(&window));
    if let Some(frame) = after_frame {
        set_cached_pet_window_logical_frame(frame);
    } else {
        PET_HIT_GEOMETRY_VERSION.fetch_add(1, Ordering::SeqCst);
    }

    if let Some(session) = session {
        if did_frame_move(session.start_frame, after_frame, PET_DRAG_MOVE_THRESHOLD_PT) {
            mark_pet_user_moved_and_notify(app);
        }
    }

    // Flush any programmatic bubble resize that arrived while the user was
    // holding/dragging the cat, using the finalized `is_pet_user_moved()` state.
    let pending_resize = pending_pet_resize_slot()
        .lock()
        .ok()
        .and_then(|mut guard| guard.take());
    if let Some(pending) = pending_resize {
        if is_pet_enabled() {
            if let Some(window) = app.get_webview_window(PET_WINDOW_LABEL) {
                let preserve = pending.preserve_position.unwrap_or(false) || is_pet_user_moved();
                let _ = resize_and_position_pet_window(
                    app,
                    &window,
                    pending.width,
                    pending.height,
                    preserve,
                );
            }
        }
    }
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
    if hidden && !PET_DRAGGING.load(Ordering::SeqCst) {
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
        schedule_pet_window_logical_frame_refresh(&window);
    }
    PET_HIT_GEOMETRY_VERSION.fetch_add(1, Ordering::SeqCst);
}

#[tauri::command]
pub fn set_pet_window_dragging(app: AppHandle, dragging: bool) -> Result<(), String> {
    if dragging {
        let start_frame = app
            .get_webview_window(PET_WINDOW_LABEL)
            .and_then(|window| read_pet_window_logical_frame_sync(&window));
        if let Some(frame) = start_frame {
            set_cached_pet_window_logical_frame(frame);
        }
        if let Ok(mut slot) = pet_drag_session_slot().lock() {
            *slot = Some(PetDragSession {
                start_frame,
                started_at: Instant::now(),
            });
        }
        PET_DRAGGING.store(true, Ordering::SeqCst);
        PET_HIT_GEOMETRY_VERSION.fetch_add(1, Ordering::SeqCst);
        if let Some(window) = app.get_webview_window(PET_WINDOW_LABEL) {
            apply_pet_ignore_cursor_events(&window, false, false)?;
        }
        ensure_pet_hit_test_monitor(&app);
    } else {
        finish_pet_drag(&app);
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
        Ok(Some(non_macos_cursor_to_window_local(
            cursor.x,
            cursor.y,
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
                #[cfg(target_os = "macos")]
                sync_pet_window_macos_frame(&window, size, Some(epoch))?;
                if is_pet_user_moved() {
                    clamp_existing_pet_window_to_monitor(&window, size)?;
                } else {
                    position_pet_window_for_size(app, &window, size.width, size.height)?;
                }
            }
            apply_pet_ignore_cursor_events(&window, true, true)?;
            show_pet_window_atomically(&window, Some(epoch))?;
            schedule_pet_window_logical_frame_refresh(&window);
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
        position_pet_window(app, &window)?;
    } else if let Some(size) = current_pet_window_logical_size(&window) {
        #[cfg(target_os = "macos")]
        sync_pet_window_macos_frame(&window, size, Some(epoch))?;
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
    // clicks; native hit-test monitor enables capture only over interactive regions.
    apply_pet_ignore_cursor_events(&window, true, true)?;
    show_pet_window_atomically(&window, Some(epoch))?;
    schedule_pet_window_logical_frame_refresh(&window);
    ensure_pet_hit_test_monitor(app);
    Ok(())
}

pub fn hide_pet_window(app: &AppHandle) -> Result<(), String> {
    PET_ENABLED.store(false, Ordering::SeqCst);
    PET_DRAGGING.store(false, Ordering::SeqCst);
    if let Ok(mut slot) = pet_drag_session_slot().lock() {
        *slot = None;
    }
    if let Ok(mut slot) = pending_pet_resize_slot().lock() {
        *slot = None;
    }
    PET_VISIBILITY_EPOCH.fetch_add(1, Ordering::SeqCst);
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
    let _ = position_pet_window_on_monitor(&pet_window, &main_monitor, size.width, size.height);
    #[cfg(target_os = "macos")]
    let _ = sync_pet_window_macos_frame(&pet_window, size, Some(epoch));
    // Always schedule an async main-queue refresh so it runs strictly FIFO
    // after tao's async setFrameTopLeftPoint commits the new monitor frame.
    schedule_pet_window_logical_frame_refresh(&pet_window);
}

/// Routed from `lib.rs` `.on_window_event(...)` for `desktop-pet` so native
/// moves, resizes, and DPI transitions keep the Quartz/logical hit-test frame
/// fresh and detect real user drags without misclassifying programmatic moves.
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
                schedule_pet_window_logical_frame_refresh(&pet_window);
            }
            if !PET_DRAGGING.load(Ordering::SeqCst)
                && classify_pet_window_moved(previous, current, programmatic, Instant::now())
            {
                mark_pet_user_moved_and_notify(app);
            }
            if std::env::var_os("CCEM_PET_DEBUG_EVENTS").is_some() {
                eprintln!(
                    "[pet-window] moved event #{count} frame={current:?} dragging={} user_moved={}",
                    PET_DRAGGING.load(Ordering::SeqCst),
                    is_pet_user_moved()
                );
            }
        }
        WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
            schedule_pet_window_logical_frame_refresh(&pet_window);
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
            let epoch = current_pet_epoch();
            if let Some(window) = webview.app_handle().get_webview_window(PET_WINDOW_LABEL) {
                if let Some(size) = current_pet_window_logical_size(&window) {
                    #[cfg(target_os = "macos")]
                    let _ = sync_pet_window_macos_frame(&window, size, Some(epoch));
                }
                schedule_pet_window_logical_frame_refresh(&window);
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
                if let Some(size) = current_pet_window_logical_size(&window) {
                    #[cfg(target_os = "macos")]
                    sync_pet_window_macos_frame(&window, size, Some(epoch))?;
                }
                // Stale epoch exits cleanly without calling `window.hide()`,
                // so a quick disable -> re-enable can never have its new window
                // hidden by an older recovery thread.
                if !is_pet_epoch_active(Some(epoch)) {
                    return Ok(false);
                }
                apply_pet_ignore_cursor_events(&window, true, true)?;
                show_pet_window_atomically(&window, Some(epoch))?;
                schedule_pet_window_logical_frame_refresh(&window);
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
    if PET_DRAGGING.load(Ordering::SeqCst) {
        // Defer bubble resize while the user is holding/dragging the cat so
        // programmatic left-edge expansion cannot contaminate drag displacement.
        if let Ok(mut slot) = pending_pet_resize_slot().lock() {
            *slot = Some(PendingPetResize {
                width,
                height,
                preserve_position,
            });
        }
        return Ok(());
    }
    let Some(window) = app.get_webview_window(PET_WINDOW_LABEL) else {
        return Ok(());
    };
    let preserve = preserve_position.unwrap_or(false) || is_pet_user_moved();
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
            // Keep click-through by default; native hit-test monitor enables capture only over interactive regions.
            apply_pet_ignore_cursor_events(&window, true, false)?;
            show_pet_window_atomically(&window, Some(epoch))?;
            schedule_pet_window_logical_frame_refresh(&window);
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

    #[cfg(target_os = "macos")]
    {
        apply_pet_window_macos_behavior(window, expected_epoch, false)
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

/// Show and order the pet window inside a single epoch- & cancellation-guarded
/// main-thread step on macOS so there is no TOCTOU gap between `window.show()`
/// and `orderFrontRegardless()`.
fn show_pet_window_atomically(
    window: &WebviewWindow,
    expected_epoch: Option<u64>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        apply_pet_window_macos_behavior(window, expected_epoch, true)
    }

    #[cfg(not(target_os = "macos"))]
    {
        if !is_pet_epoch_active(expected_epoch) {
            return Ok(());
        }
        window.show().map_err(|e| format!("show pet window: {e}"))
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
    let Some(monitor) = window.current_monitor().ok().flatten() else {
        return Ok(());
    };

    #[cfg(target_os = "macos")]
    {
        let logical_position = tauri::LogicalPosition {
            x: current_position.x as f64 / scale,
            y: current_position.y as f64 / scale,
        };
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
            mark_programmatic_move_in_progress();
            window
                .set_position(tauri::Position::Logical(clamped))
                .map_err(|e| format!("clamp moved pet window: {e}"))?;
            set_cached_pet_window_logical_frame(PetHitRect {
                left: clamped.x,
                right: clamped.x + size.width,
                top: clamped.y,
                bottom: clamped.y + size.height,
            });
            schedule_pet_window_logical_frame_refresh(window);
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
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
            schedule_pet_window_logical_frame_refresh(window);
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
    let epoch = current_pet_epoch();
    let size = pet_window_size(width, height);

    #[cfg(target_os = "macos")]
    let next_logical_position = if preserve_position {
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

    #[cfg(not(target_os = "macos"))]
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
            current_position.x + current_size.width as i32 - (size.width * scale).round() as i32,
            current_position.y + current_size.height as i32 - (size.height * scale).round() as i32,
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

    window
        .set_size(tauri::Size::Logical(size))
        .map_err(|e| format!("resize pet window: {e}"))?;

    #[cfg(target_os = "macos")]
    sync_pet_window_macos_frame(window, size, Some(epoch))?;

    #[cfg(target_os = "macos")]
    if let Some(position) = next_logical_position {
        mark_programmatic_move_in_progress();
        window
            .set_position(tauri::Position::Logical(position))
            .map_err(|e| format!("position moved pet window: {e}"))?;
        set_cached_pet_window_logical_frame(PetHitRect {
            left: position.x,
            right: position.x + size.width,
            top: position.y,
            bottom: position.y + size.height,
        });
        schedule_pet_window_logical_frame_refresh(window);
        return Ok(());
    }

    #[cfg(not(target_os = "macos"))]
    if let Some(position) = next_physical_position {
        mark_programmatic_move_in_progress();
        window
            .set_position(tauri::Position::Physical(position))
            .map_err(|e| format!("position moved pet window: {e}"))?;
        schedule_pet_window_logical_frame_refresh(window);
        return Ok(());
    }

    position_pet_window_for_size(app, window, size.width, size.height)?;
    schedule_pet_window_logical_frame_refresh(window);
    Ok(())
}

#[cfg(target_os = "macos")]
fn sync_pet_window_macos_frame(
    window: &WebviewWindow,
    size: tauri::LogicalSize<f64>,
    expected_epoch: Option<u64>,
) -> Result<(), String> {
    use cef_objc2_app_kit::{NSView, NSWindow};
    use cef_objc2_foundation::{NSPoint, NSRect, NSSize};

    run_on_pet_window_main_thread(window, move |window| {
        if !is_pet_epoch_active(expected_epoch) {
            return Ok(());
        }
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

#[cfg(target_os = "macos")]
fn apply_pet_window_macos_behavior(
    window: &WebviewWindow,
    expected_epoch: Option<u64>,
    order_front: bool,
) -> Result<(), String> {
    use objc2_app_kit::{NSStatusWindowLevel, NSWindow};

    run_on_pet_window_main_thread(window, move |window| {
        // Never hide on stale epoch: a quick disable -> re-enable spawns a newer
        // epoch that owns the window, while a real disable already called hide().
        if !is_pet_epoch_active(expected_epoch) {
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
        // Preserve tao's native NSWindowDelegate so macOS delivers
        // WindowEvent::Moved / Resized / ScaleFactorChanged to handle_pet_window_event.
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

fn run_cancellable_main_action<T, F>(cancelled: &AtomicBool, action: F) -> Option<Result<T, String>>
where
    F: FnOnce() -> Result<T, String>,
{
    if cancelled.load(Ordering::SeqCst) {
        return None;
    }
    Some(action())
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

    let cancelled = Arc::new(AtomicBool::new(false));
    let cancelled_for_main_thread = Arc::clone(&cancelled);
    let (tx, rx) = std::sync::mpsc::channel();
    let window_for_main_thread = window.clone();
    window
        .run_on_main_thread(move || {
            if let Some(result) =
                run_cancellable_main_action(&cancelled_for_main_thread, || {
                    action(&window_for_main_thread)
                })
            {
                let _ = tx.send(result);
            }
        })
        .map_err(|e| format!("pet window macos main thread: {e}"))?;
    match rx.recv_timeout(std::time::Duration::from_secs(2)) {
        Ok(result) => result,
        Err(error) => {
            cancelled.store(true, Ordering::SeqCst);
            Err(format!("pet window macos main thread response: {error}"))
        }
    }
}

fn appkit_content_rect_to_quartz(
    content_x: f64,
    content_y: f64,
    width: f64,
    height: f64,
    primary_screen_height: f64,
) -> PetHitRect {
    let top = primary_screen_height - (content_y + height);
    PetHitRect {
        left: content_x,
        right: content_x + width,
        top,
        bottom: top + height,
    }
}

#[cfg(target_os = "macos")]
fn macos_global_cursor_quartz_location() -> Option<PetCursorLocalPosition> {
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGPoint {
        x: f64,
        y: f64,
    }
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventCreate(source: *const std::ffi::c_void) -> *mut std::ffi::c_void;
        fn CGEventGetLocation(event: *const std::ffi::c_void) -> CGPoint;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(cf: *const std::ffi::c_void);
    }

    unsafe {
        let event = CGEventCreate(std::ptr::null());
        if event.is_null() {
            return None;
        }
        let loc = CGEventGetLocation(event);
        CFRelease(event);
        if loc.x.is_finite() && loc.y.is_finite() {
            Some(PetCursorLocalPosition { x: loc.x, y: loc.y })
        } else {
            None
        }
    }
}

#[cfg(target_os = "macos")]
fn macos_is_left_mouse_button_down() -> bool {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        // kCGEventSourceStateCombinedSessionState = 0, kCGMouseButtonLeft = 0
        fn CGEventSourceButtonState(state_id: i32, button: u32) -> bool;
    }
    unsafe { CGEventSourceButtonState(0, 0) }
}

#[cfg(target_os = "macos")]
fn read_pet_window_quartz_frame_on_main_thread(window: &WebviewWindow) -> Result<PetHitRect, String> {
    use cef_objc2_app_kit::{NSScreen, NSWindow};

    let ns_window = window
        .ns_window()
        .map_err(|e| format!("pet window nswindow for frame cache: {e}"))?;
    let ns_window: &NSWindow = unsafe { &*ns_window.cast() };
    let frame = ns_window.frame();
    let content_rect = ns_window.contentRectForFrameRect(frame);
    let mtm = cef_objc2::MainThreadMarker::new()
        .ok_or_else(|| "missing main thread marker".to_string())?;
    let screens = NSScreen::screens(mtm);
    let primary_height = screens
        .firstObject()
        .map(|screen| screen.frame().size.height)
        .unwrap_or(content_rect.origin.y + content_rect.size.height);
    Ok(appkit_content_rect_to_quartz(
        content_rect.origin.x,
        content_rect.origin.y,
        content_rect.size.width,
        content_rect.size.height,
        primary_height,
    ))
}

fn read_pet_window_logical_frame_sync(window: &WebviewWindow) -> Option<PetHitRect> {
    #[cfg(target_os = "macos")]
    {
        run_on_pet_window_main_thread(window, read_pet_window_quartz_frame_on_main_thread).ok()
    }

    #[cfg(not(target_os = "macos"))]
    {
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
}

/// Always enqueues `task` onto the tail of macOS's FIFO GCD main queue — even
/// when already executing on the main thread — unlike `run_on_main_thread`,
/// which runs synchronously on the main thread and would race ahead of tao's
/// `DispatchQueue::main().exec_async(setFrameTopLeftPoint)`.
#[cfg(target_os = "macos")]
fn dispatch_async_on_macos_main_queue<F>(task: F)
where
    F: FnOnce() + Send + 'static,
{
    #[repr(C)]
    struct DispatchQueue {
        _private: [u8; 0],
    }
    extern "C" {
        static _dispatch_main_q: DispatchQueue;
        fn dispatch_async_f(
            queue: *const DispatchQueue,
            context: *mut std::ffi::c_void,
            work: extern "C" fn(*mut std::ffi::c_void),
        );
    }
    extern "C" fn trampoline<F: FnOnce()>(ctx: *mut std::ffi::c_void) {
        let boxed = unsafe { Box::from_raw(ctx.cast::<F>()) };
        boxed();
    }
    let ctx = Box::into_raw(Box::new(task)).cast::<std::ffi::c_void>();
    unsafe {
        dispatch_async_f(&_dispatch_main_q, ctx, trampoline::<F>);
    }
}

/// Queue a strictly asynchronous FIFO main-queue refresh AFTER any `tao`
/// `set_position` (`DispatchQueue::main().exec_async(setFrameTopLeftPoint)`) so
/// the cached Quartz frame always reflects the committed post-move window bounds.
fn schedule_pet_window_logical_frame_refresh(window: &WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        let window_for_main = window.clone();
        dispatch_async_on_macos_main_queue(move || {
            if let Ok(rect) = read_pet_window_quartz_frame_on_main_thread(&window_for_main) {
                set_cached_pet_window_logical_frame(rect);
            }
        });
    }

    #[cfg(not(target_os = "macos"))]
    {
        if let Some(rect) = read_pet_window_logical_frame_sync(window) {
            set_cached_pet_window_logical_frame(rect);
        }
    }
}

/// Lightweight native hit-test monitor running off the main thread while the
/// pet is enabled. Uses CoreGraphics `CGEventGetLocation` and
/// `CGEventSourceButtonState` on macOS so idle cursor polling performs zero
/// WebKit IPCs and zero main-thread wakeups, while accurately tracking macOS
/// native drags past `performWindowDragWithEvent:`'s immediate return.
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

                let mut dragging = PET_DRAGGING.load(Ordering::SeqCst);
                #[cfg(target_os = "macos")]
                if dragging {
                    let elapsed = pet_drag_session_slot()
                        .lock()
                        .ok()
                        .and_then(|guard| guard.map(|session| session.started_at.elapsed()))
                        .unwrap_or(Duration::ZERO);
                    if should_finish_macos_drag(macos_is_left_mouse_button_down(), elapsed) {
                        finish_pet_drag(&app_handle);
                        dragging = false;
                        last_cursor = None;
                    }
                }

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

                #[cfg(target_os = "macos")]
                let global_cursor = macos_global_cursor_quartz_location();

                #[cfg(not(target_os = "macos"))]
                let global_cursor = app_handle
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

                let quantized = global_cursor
                    .map(|p| ((p.x * 2.0).round() as i64, (p.y * 2.0).round() as i64));
                if !dragging && quantized == last_cursor && geom_version == last_geom_version {
                    continue;
                }
                last_cursor = quantized;
                last_geom_version = geom_version;

                let local_cursor = {
                    #[cfg(target_os = "macos")]
                    {
                        let frame = pet_window_logical_frame_slot()
                            .lock()
                            .ok()
                            .and_then(|guard| *guard);
                        match (global_cursor, frame) {
                            (Some(cursor), Some(frame)) if frame.contains_point(cursor) => {
                                Some(PetCursorLocalPosition {
                                    x: cursor.x - frame.left,
                                    y: cursor.y - frame.top,
                                })
                            }
                            _ => None,
                        }
                    }
                    #[cfg(not(target_os = "macos"))]
                    {
                        global_cursor
                    }
                };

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

/// On Windows and Linux, tao's `cursor_position()` and `inner_position()` share
/// the same virtual-screen physical pixel coordinate space, so local CSS
/// logical coordinates are `(cursor - window) / window_scale`.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn non_macos_cursor_to_window_local(
    cursor_x: f64,
    cursor_y: f64,
    window_x: f64,
    window_y: f64,
    window_scale: f64,
) -> PetCursorLocalPosition {
    let scale = if window_scale.is_finite() && window_scale > 0.0 {
        window_scale
    } else {
        1.0
    };
    PetCursorLocalPosition {
        x: (cursor_x - window_x) / scale,
        y: (cursor_y - window_y) / scale,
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

/// On Windows/Linux, `set_position(Logical)` multiplies by the window's OLD
/// screen scale factor instead of the target monitor's scale factor. Computing
/// the target monitor's exact physical pixels avoids off-screen jumps across
/// mixed-DPI monitors.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn monitor_bottom_right_physical_position(
    monitor_position: tauri::PhysicalPosition<i32>,
    monitor_size: tauri::PhysicalSize<u32>,
    scale_factor: f64,
    window_width: f64,
    window_height: f64,
) -> tauri::PhysicalPosition<i32> {
    let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    let window_phys_w = (window_width * scale).round();
    let window_phys_h = (window_height * scale).round();
    let margin_phys = (PET_WINDOW_MARGIN * scale).round();
    let x = monitor_position.x as f64 + monitor_size.width as f64 - window_phys_w - margin_phys;
    let y = monitor_position.y as f64 + monitor_size.height as f64 - window_phys_h - margin_phys;
    tauri::PhysicalPosition::new(x.round() as i32, y.round() as i32)
}

#[cfg_attr(target_os = "macos", allow(dead_code))]
fn clamp_physical_position_to_monitor(
    position: tauri::PhysicalPosition<i32>,
    window_size: tauri::LogicalSize<f64>,
    monitor_position: tauri::PhysicalPosition<i32>,
    monitor_size: tauri::PhysicalSize<u32>,
    scale_factor: f64,
) -> tauri::PhysicalPosition<i32> {
    let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    let win_w = (window_size.width * scale).round() as i32;
    let win_h = (window_size.height * scale).round() as i32;
    let min_x = monitor_position.x;
    let min_y = monitor_position.y;
    let max_x = (min_x + monitor_size.width as i32 - win_w).max(min_x);
    let max_y = (min_y + monitor_size.height as i32 - win_h).max(min_y);
    tauri::PhysicalPosition::new(position.x.clamp(min_x, max_x), position.y.clamp(min_y, max_y))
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
    mark_programmatic_move_in_progress();

    #[cfg(target_os = "macos")]
    {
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
        let previous = pet_window_logical_frame_slot()
            .lock()
            .ok()
            .and_then(|guard| *guard);
        let next_rect = PetHitRect {
            left: next_position.x,
            right: next_position.x + window_width,
            top: next_position.y,
            bottom: next_position.y + window_height,
        };
        adjust_active_drag_start_for_programmatic_rect(previous, next_rect);
        // Pre-populate expected Quartz target rect and follow up with a true
        // async GCD main-queue readback strictly FIFO after tao's setFrameTopLeftPoint.
        set_cached_pet_window_logical_frame(next_rect);
        schedule_pet_window_logical_frame_refresh(window);
    }

    #[cfg(not(target_os = "macos"))]
    {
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
        schedule_pet_window_logical_frame_refresh(window);
    }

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

#[cfg(test)]
#[path = "pet_window_tests.rs"]
mod pet_window_tests;
