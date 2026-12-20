use std::{
    collections::VecDeque,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

pub(super) const PET_WINDOW_INITIAL_WIDTH: f64 = 72.0;
pub(super) const PET_WINDOW_INITIAL_HEIGHT: f64 = 72.0;
pub(super) const PET_WINDOW_MAX_WIDTH: f64 = 520.0;
pub(super) const PET_WINDOW_MAX_HEIGHT: f64 = 360.0;
pub(super) const PET_WINDOW_MARGIN: f64 = 28.0;
pub(super) const PET_DRAG_MOVE_THRESHOLD_PT: f64 = 2.0;
pub(super) const PET_PROGRAMMATIC_MOVE_SUPPRESSION: Duration = Duration::from_millis(600);

const PET_RECOVERY_WINDOW: Duration = Duration::from_secs(600);
const PET_RECOVERY_DELAYS: [Duration; 3] = [
    Duration::from_secs(1),
    Duration::from_secs(3),
    Duration::from_secs(10),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct MonitorSignature {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale_bits: u64,
}

impl MonitorSignature {
    pub(super) fn from_monitor(monitor: &tauri::Monitor) -> Self {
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
    pub(super) fn contains_point(&self, point: PetCursorLocalPosition) -> bool {
        point.x >= self.left
            && point.x <= self.right
            && point.y >= self.top
            && point.y <= self.bottom
    }

    pub(super) fn contains_point_in_ellipse(&self, point: PetCursorLocalPosition) -> bool {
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
pub(super) struct PetHitTestOutcome {
    pub hovering_cat: bool,
    pub hovering_interactive: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct PendingPetResize {
    pub width: f64,
    pub height: f64,
    pub preserve_position: Option<bool>,
    pub epoch: u64,
    pub seq: u64,
}

#[derive(Debug, Clone, Copy)]
pub(super) struct PetDragSession {
    pub session_id: u64,
    pub start_frame: Option<PetHitRect>,
    pub started_at: Instant,
    pub epoch: u64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct DragCompletionOutcome {
    pub completed: bool,
    pub user_moved: bool,
    pub flush_resize: Option<PendingPetResize>,
}

/// Coordinates active drag protection, drag baseline frame, and deferred
/// bubble resize under a single lock so resize requests arriving while the
/// user holds/drags the cat can never race ahead of `complete_drag()` or
/// leak across visibility epochs.
#[derive(Debug, Default)]
pub(super) struct PetDragCoordinator {
    next_session_id: u64,
    active: Option<PetDragSession>,
    pending_resize: Option<PendingPetResize>,
}

impl PetDragCoordinator {
    pub(super) fn is_dragging(&self) -> bool {
        self.active.is_some()
    }

    pub(super) fn active_session_info(&self) -> Option<(u64, Duration)> {
        self.active
            .map(|session| (session.session_id, session.started_at.elapsed()))
    }

    /// Starts a drag session. If an earlier drag session has not yet been
    /// settled by the monitor thread (e.g. a second click within <80ms of
    /// releasing the first drag), settles the earlier session's displacement
    /// against the live `start_frame` and returns `true` if that prior drag
    /// moved the window past `PET_DRAG_MOVE_THRESHOLD_PT`.
    pub(super) fn start_drag(
        &mut self,
        start_frame: Option<PetHitRect>,
        epoch: u64,
        now: Instant,
    ) -> bool {
        let prior_user_moved = self.active.is_some_and(|prev| {
            prev.epoch == epoch
                && did_frame_move(prev.start_frame, start_frame, PET_DRAG_MOVE_THRESHOLD_PT)
        });
        let effective_start_frame = start_frame.or_else(|| {
            self.active
                .filter(|prev| prev.epoch == epoch)
                .and_then(|prev| prev.start_frame)
        });
        self.next_session_id = self.next_session_id.saturating_add(1);
        self.active = Some(PetDragSession {
            session_id: self.next_session_id,
            start_frame: effective_start_frame,
            started_at: now,
            epoch,
        });
        if self
            .pending_resize
            .is_some_and(|pending| pending.epoch != epoch)
        {
            self.pending_resize = None;
        }
        prior_user_moved
    }

    pub(super) fn defer_resize_if_dragging(
        &mut self,
        width: f64,
        height: f64,
        preserve_position: Option<bool>,
        epoch: u64,
        seq: u64,
    ) -> bool {
        if self.active.is_none() {
            return false;
        }
        if self
            .pending_resize
            .is_some_and(|existing| existing.epoch == epoch && existing.seq > seq)
        {
            return true;
        }
        self.pending_resize = Some(PendingPetResize {
            width,
            height,
            preserve_position,
            epoch,
            seq,
        });
        true
    }

    pub(super) fn adjust_start_for_programmatic_shift(&mut self, dx: f64, dy: f64) {
        if let Some(session) = self.active.as_mut() {
            adjust_drag_start_for_programmatic_shift(session, dx, dy);
        }
    }

    pub(super) fn cancel_all(&mut self) {
        self.active = None;
        self.pending_resize = None;
    }

    /// Atomically exits drag protection, determines pure user displacement,
    /// and returns any same-epoch pending resize to flush.
    ///
    /// When `expected_session_id` is `Some(id)`, the completion is fenced to
    /// that exact drag session: if a newer drag has already started (or the
    /// session was already completed/cancelled), this is a complete no-op that
    /// leaves the active drag and its pending resize untouched.
    pub(super) fn complete_drag(
        &mut self,
        expected_session_id: Option<u64>,
        after_frame: Option<PetHitRect>,
        current_epoch: u64,
        enabled: bool,
    ) -> DragCompletionOutcome {
        if let Some(expected_id) = expected_session_id {
            if self
                .active
                .is_none_or(|session| session.session_id != expected_id)
            {
                return DragCompletionOutcome {
                    completed: false,
                    user_moved: false,
                    flush_resize: None,
                };
            }
        } else if self.active.is_none() && self.pending_resize.is_none() {
            return DragCompletionOutcome {
                completed: false,
                user_moved: false,
                flush_resize: None,
            };
        }

        let session = self.active.take();
        let pending = self.pending_resize.take();
        let session_matches_epoch = enabled && session.is_some_and(|s| s.epoch == current_epoch);
        let user_moved = session_matches_epoch
            && did_frame_move(
                session.and_then(|s| s.start_frame),
                after_frame,
                PET_DRAG_MOVE_THRESHOLD_PT,
            );
        let flush_resize = if enabled {
            pending.filter(|item| item.epoch == current_epoch)
        } else {
            None
        };
        DragCompletionOutcome {
            completed: true,
            user_moved,
            flush_resize,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub(super) struct ProgrammaticMoveWindow {
    pub expires_at: Instant,
}

pub(super) fn adjust_drag_start_for_programmatic_shift(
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

pub(super) fn did_frame_move(
    before: Option<PetHitRect>,
    after: Option<PetHitRect>,
    threshold_pt: f64,
) -> bool {
    let (Some(before), Some(after)) = (before, after) else {
        return false;
    };
    (after.left - before.left).hypot(after.top - before.top) >= threshold_pt
}

pub(super) fn classify_pet_window_moved(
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
pub(super) fn should_finish_macos_drag(left_button_down: bool, elapsed: Duration) -> bool {
    !left_button_down || elapsed >= Duration::from_secs(60)
}

pub(super) fn should_apply_pet_resize(
    enabled: bool,
    current_epoch: u64,
    expected_epoch: u64,
    latest_seq: u64,
    request_seq: u64,
) -> bool {
    enabled && current_epoch == expected_epoch && latest_seq == request_seq
}

pub(super) fn try_exit_hit_test_monitor(running: &mut bool, enabled: bool) -> bool {
    if enabled {
        false
    } else {
        *running = false;
        true
    }
}

pub(super) fn hit_test_pet_overlay_regions(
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
pub(super) struct PetRecoveryPolicy {
    pub attempts: VecDeque<Instant>,
    pub needs_reload: bool,
    pub in_flight_epoch: Option<u64>,
    pub awaiting_page_load: bool,
}

impl PetRecoveryPolicy {
    pub(super) fn on_terminated(
        &mut self,
        enabled: bool,
        epoch: u64,
        now: Instant,
    ) -> Option<Duration> {
        self.needs_reload = true;
        if !enabled {
            self.in_flight_epoch = None;
            self.awaiting_page_load = false;
            return None;
        }
        if self.in_flight_epoch == Some(epoch) {
            return None;
        }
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

    pub(super) fn cancel_in_flight(&mut self) {
        self.in_flight_epoch = None;
        self.awaiting_page_load = false;
    }

    pub(super) fn mark_reload_dispatched(&mut self, epoch: u64, succeeded: bool) {
        if self.in_flight_epoch != Some(epoch) {
            return;
        }
        self.in_flight_epoch = None;
        self.awaiting_page_load = succeeded;
    }

    pub(super) fn on_page_loaded(&mut self) {
        self.needs_reload = false;
        self.in_flight_epoch = None;
        self.awaiting_page_load = false;
    }

    pub(super) fn take_manual_reload(&mut self, current_epoch: u64) -> bool {
        if !self.needs_reload || self.in_flight_epoch == Some(current_epoch) {
            return false;
        }
        self.attempts.clear();
        self.in_flight_epoch = None;
        self.awaiting_page_load = true;
        true
    }
}

pub(super) fn run_cancellable_main_action<T, F>(
    cancelled: &AtomicBool,
    action: F,
) -> Option<Result<T, String>>
where
    F: FnOnce() -> Result<T, String>,
{
    if cancelled.load(Ordering::SeqCst) {
        return None;
    }
    Some(action())
}

pub(super) fn appkit_content_rect_to_quartz(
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

pub(super) fn appkit_cursor_to_window_local(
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
pub(super) fn non_macos_cursor_to_window_local(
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

pub(super) fn pet_window_size(width: f64, height: f64) -> tauri::LogicalSize<f64> {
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

pub(super) fn pet_window_position_preserving_anchor(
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

pub(super) fn monitor_bottom_right_position(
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

#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(super) fn monitor_bottom_right_physical_position(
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
pub(super) fn clamp_physical_position_to_monitor(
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

pub(super) fn clamp_position_to_monitor(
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
