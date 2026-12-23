//! Give plain mouse-wheel scrolling the begin/end phases a trackpad has.
//!
//! WebKit retains a scrolled node (and its layers, tens of MB per session) for
//! good when it receives wheel events without a phase: the `scrollend` timer it
//! schedules for them and the scrolling node own each other. Phased events never
//! take that path. The bug is in WebKit, so tag the events before it sees them.
use cef_block2::RcBlock;
use cef_objc2::{class, msg_send, rc::Retained, MainThreadMarker};
use cef_objc2_app_kit::{NSEvent, NSEventMask, NSEventPhase, NSView};
use cef_objc2_foundation::{NSRunLoop, NSRunLoopCommonModes, NSTimer};
use objc2_core_graphics::{CGEvent, CGEventField};
use std::{cell::RefCell, ptr::NonNull};

/// A wheel has no "finger lifted" signal; this much silence ends the gesture.
const IDLE_SECONDS: f64 = 0.1;

/// Values of `kCGScrollWheelEventScrollPhase`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Began = 1,
    Changed = 2,
    Ended = 4,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Input {
    /// A wheel notch without any phase, over this web view.
    Notch { view: usize },
    /// Anything we must not touch: trackpad events, or no web view underneath.
    Foreign,
    /// No notch for `IDLE_SECONDS`.
    Idle,
}

/// Given the view with an open gesture, decide whether that gesture ends now and
/// which phase the incoming event gets (`None`: leave the event alone).
fn transition(open: Option<usize>, input: Input) -> (bool, Option<Phase>) {
    match (open, input) {
        (Some(open), Input::Notch { view }) if open == view => (false, Some(Phase::Changed)),
        (open, Input::Notch { .. }) => (open.is_some(), Some(Phase::Began)),
        (open, Input::Foreign | Input::Idle) => (open.is_some(), None),
    }
}

struct Gesture {
    view: Retained<NSView>,
    last: Retained<NSEvent>,
    idle_timer: Retained<NSTimer>,
}

thread_local! {
    // AppKit delivers events and run-loop timers on the main thread only.
    static OPEN: RefCell<Option<Gesture>> = const { RefCell::new(None) };
}

fn view_id(view: &NSView) -> usize {
    view as *const NSView as usize
}

fn open_view() -> Option<usize> {
    OPEN.with_borrow(|open| open.as_ref().map(|gesture| view_id(&gesture.view)))
}

/// The WKWebView that would receive this event. Embedded Chromium is not one.
fn web_view_under(event: &NSEvent, mtm: MainThreadMarker) -> Option<Retained<NSView>> {
    let content = event.window(mtm)?.contentView()?;
    // SAFETY: `content` is a live view of the event's window on the main thread.
    let frame = unsafe { content.superview() }?;
    let mut view = content.hitTest(frame.convertPoint_fromView(event.locationInWindow(), None))?;
    loop {
        // SAFETY: isKindOfClass: is implemented by every NSObject.
        if unsafe { msg_send![&view, isKindOfClass: class!(WKWebView)] } {
            return Some(view);
        }
        view = unsafe { view.superview() }?;
    }
}

/// Copy `event` with another phase. `None` if AppKit does not map the copy back
/// to the same place, in which case the original must be used unchanged.
fn with_phase(event: &NSEvent, phase: Phase, mtm: MainThreadMarker) -> Option<Retained<NSEvent>> {
    let copy = CGEvent::new_copy(event.CGEvent().as_deref())?;
    let set = |field, value| CGEvent::set_integer_value_field(Some(&copy), field, value);
    set(CGEventField::ScrollWheelEventScrollPhase, phase as i64);
    if phase == Phase::Ended {
        for field in [
            CGEventField::ScrollWheelEventDeltaAxis1,
            CGEventField::ScrollWheelEventDeltaAxis2,
            CGEventField::ScrollWheelEventFixedPtDeltaAxis1,
            CGEventField::ScrollWheelEventFixedPtDeltaAxis2,
            CGEventField::ScrollWheelEventPointDeltaAxis1,
            CGEventField::ScrollWheelEventPointDeltaAxis2,
        ] {
            set(field, 0);
        }
    }
    let tagged = NSEvent::eventWithCGEvent(&copy)?;
    let (from, to) = (event.locationInWindow(), tagged.locationInWindow());
    let same_place = event.window(mtm) == tagged.window(mtm)
        && (from.x - to.x).abs() < 1.0
        && (from.y - to.y).abs() < 1.0;
    same_place.then_some(tagged)
}

fn close_gesture(mtm: MainThreadMarker) {
    // Take it out first: scrollWheel: may re-enter the monitor.
    let Some(gesture) = OPEN.take() else { return };
    gesture.idle_timer.invalidate();
    if let Some(ended) = with_phase(&gesture.last, Phase::Ended, mtm) {
        gesture.view.scrollWheel(&ended);
    }
}

fn start_idle_timer(mtm: MainThreadMarker) -> Retained<NSTimer> {
    let block = RcBlock::new(move |_: NonNull<NSTimer>| {
        if transition(open_view(), Input::Idle).0 {
            close_gesture(mtm);
        }
    });
    // SAFETY: the timer is created, fired and invalidated on the main run loop.
    unsafe {
        let timer = NSTimer::timerWithTimeInterval_repeats_block(IDLE_SECONDS, false, &block);
        NSRunLoop::currentRunLoop().addTimer_forMode(&timer, NSRunLoopCommonModes);
        timer
    }
}

/// Returns true when the event was delivered here and AppKit must drop it.
fn handle(event: &NSEvent, mtm: MainThreadMarker) -> bool {
    let unphased =
        event.phase() == NSEventPhase::None && event.momentumPhase() == NSEventPhase::None;
    let target = unphased.then(|| web_view_under(event, mtm)).flatten();
    let input = target
        .as_deref()
        .map_or(Input::Foreign, |view| Input::Notch { view: view_id(view) });

    let (end_open, phase) = transition(open_view(), input);
    if end_open {
        close_gesture(mtm);
    }
    let (Some(view), Some(phase)) = (target, phase) else {
        return false;
    };
    let Some(tagged) = with_phase(event, phase, mtm) else {
        close_gesture(mtm);
        return false;
    };
    let previous = OPEN.replace(Some(Gesture {
        view: view.clone(),
        last: tagged.clone(),
        idle_timer: start_idle_timer(mtm),
    }));
    if let Some(previous) = previous {
        previous.idle_timer.invalidate();
    }
    // Deliver to the view directly, so AppKit never sees a gesture begin and
    // cannot latch later events (for embedded Chromium, say) onto this view.
    view.scrollWheel(&tagged);
    true
}

/// Install once, for the lifetime of the app.
pub fn install() {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let block = RcBlock::new(move |event: NonNull<NSEvent>| {
        // SAFETY: AppKit passes a live event for the duration of this call.
        if handle(unsafe { event.as_ref() }, mtm) {
            std::ptr::null_mut()
        } else {
            event.as_ptr()
        }
    });
    // SAFETY: the block returns either the event it was given or null.
    let monitor = unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::ScrollWheel, &block)
    };
    // AppKit keeps the monitor until removal; we never remove it.
    std::mem::forget(monitor);
}

#[cfg(test)]
mod tests {
    use super::{transition, Input::*, Phase::*};

    /// Replay inputs; collect what each view receives.
    fn replay(inputs: &[super::Input]) -> Vec<(usize, super::Phase)> {
        let (mut open, mut sent) = (None, vec![]);
        for input in inputs {
            let (end_open, phase) = transition(open, *input);
            if end_open {
                sent.push((open.take().unwrap(), Ended));
            }
            if let (Some(phase), Notch { view }) = (phase, *input) {
                sent.push((view, phase));
                open = Some(view);
            }
        }
        sent
    }

    #[test]
    fn notches_become_one_gesture_that_ends_when_idle() {
        assert_eq!(
            replay(&[Notch { view: 1 }, Notch { view: 1 }, Notch { view: 1 }, Idle]),
            [(1, Began), (1, Changed), (1, Changed), (1, Ended)]
        );
        assert_eq!(
            replay(&[Notch { view: 1 }, Idle, Idle, Notch { view: 1 }, Idle]),
            [(1, Began), (1, Ended), (1, Began), (1, Ended)]
        );
    }

    #[test]
    fn moving_to_another_view_ends_the_first_gesture() {
        assert_eq!(
            replay(&[Notch { view: 1 }, Notch { view: 2 }, Idle]),
            [(1, Began), (1, Ended), (2, Began), (2, Ended)]
        );
    }

    #[test]
    fn foreign_events_are_never_tagged_and_close_an_open_gesture() {
        assert_eq!(transition(None, Foreign), (false, None));
        assert_eq!(transition(Some(1), Foreign), (true, None));
        assert_eq!(transition(None, Idle), (false, None));
    }
}
