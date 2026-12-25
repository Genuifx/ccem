//! Grow the main window when the workspace side panel opens, so the panel adds
//! width instead of taking it from the conversation, and give the width back
//! when it closes.
//!
//! The growth is remembered here rather than in the page: a reloaded page can
//! still return the window to its original size.
use serde::Serialize;
use std::{sync::Mutex, time::Instant};
use tauri::{Manager, State};

/// `minWidth` in tauri.conf.json, in logical pixels.
const MIN_WINDOW_WIDTH: f64 = 880.0;
#[cfg(target_os = "macos")]
const ANIMATION_SECONDS: f64 = 0.42;
/// Frames can come back rounded to device pixels.
const EPSILON: f64 = 2.0;

/// A horizontal extent. Heights never change here.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Span {
    x: f64,
    width: f64,
}

impl Span {
    fn right(self) -> f64 {
        self.x + self.width
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Growth {
    /// Width added in total.
    grown: f64,
    /// How far the left edge had to move because the right side was full.
    shifted: f64,
    /// Where the window ended up, to tell whether the user moved it since.
    expanded: Span,
}

#[derive(Default)]
struct WindowMemory {
    growth: Option<Growth>,
    /// Where a running animation will end. Planning from a frame in between
    /// would add the missing pixels to the window for good.
    moving: Option<(Span, Instant)>,
}

impl WindowMemory {
    #[cfg(any(target_os = "macos", test))]
    fn settled_frame(&self, frame: Span, now: Instant) -> Span {
        match self.moving {
            Some((target, until)) if now < until => target,
            _ => frame,
        }
    }
}

#[derive(Default)]
pub struct SidePanelWindowState(Mutex<WindowMemory>);

#[derive(Debug, Serialize)]
pub struct SidePanelWindowLayout {
    /// Logical pixels currently added for the panel (0: the panel shares the window).
    grown: f64,
    /// 0 when the frame is already final.
    duration_ms: u32,
    /// The frame cannot change now; ask again after leaving full screen.
    fullscreen: bool,
}

/// Prefer the free space on the right, then move the window left for the rest.
/// A window partly off the screen still never becomes wider than the screen.
fn expand(frame: Span, screen: Span, wanted: f64) -> Growth {
    let wanted = wanted.min((screen.width - frame.width).max(0.0));
    let right = wanted.min((screen.right() - frame.right()).max(0.0));
    let shifted = (wanted - right).min((frame.x - screen.x).max(0.0));
    let grown = right + shifted;
    Growth {
        grown,
        shifted,
        expanded: Span {
            x: frame.x - shifted,
            width: frame.width + grown,
        },
    }
}

/// `None` keeps the frame: the user has filled the screen since, and closing a
/// panel must not undo that.
fn collapse(frame: Span, screen: Span, growth: Growth, min_width: f64) -> Option<Span> {
    let fills =
        |span: Span| span.x <= screen.x + EPSILON && span.right() >= screen.right() - EPSILON;
    if fills(frame) && !fills(growth.expanded) {
        return None;
    }
    let unmoved = (frame.x - growth.expanded.x).abs() <= EPSILON;
    Some(Span {
        x: if unmoved {
            frame.x + growth.shifted
        } else {
            frame.x
        },
        width: (frame.width - growth.grown).max(min_width.min(frame.width)),
    })
}

/// The next frame, and the growth to remember with it.
fn plan(
    current: Option<Growth>,
    open: bool,
    wanted: f64,
    frame: Span,
    screen: Span,
    min_width: f64,
) -> (Option<Span>, Option<Growth>) {
    match (current, open) {
        // Already grown: switching sessions must not grow the window twice.
        (Some(growth), true) => (None, Some(growth)),
        (None, true) => {
            let growth = expand(frame, screen, wanted.max(0.0));
            if growth.grown < 1.0 {
                (None, None)
            } else {
                (Some(growth.expanded), Some(growth))
            }
        }
        (Some(growth), false) => (collapse(frame, screen, growth, min_width), None),
        (None, false) => (None, None),
    }
}

#[tauri::command]
pub fn set_side_panel_window(
    app: tauri::AppHandle,
    state: State<'_, SidePanelWindowState>,
    open: bool,
    width: f64,
    animate: bool,
) -> Result<SidePanelWindowLayout, String> {
    if !width.is_finite() {
        return Err("Side panel width must be finite".to_string());
    }
    let window = app
        .get_window("main")
        .ok_or_else(|| "Main window not available".to_string())?;
    let mut memory = state.0.lock().map_err(|error| error.to_string())?;
    platform::apply(&window, &mut memory, open, width, animate)
}

#[cfg(target_os = "macos")]
mod platform {
    use super::{
        plan, Growth, SidePanelWindowLayout, Span, WindowMemory, ANIMATION_SECONDS,
        MIN_WINDOW_WIDTH,
    };
    use cef_objc2::{
        class, msg_send,
        rc::Retained,
        runtime::{AnyObject, MessageReceiver},
        sel, MainThreadMarker,
    };
    use cef_objc2_app_kit::{NSWindow, NSWindowStyleMask};
    use cef_objc2_foundation::NSRect;
    use std::time::{Duration, Instant};

    pub(super) fn apply(
        window: &tauri::Window,
        memory: &mut WindowMemory,
        open: bool,
        width: f64,
        animate: bool,
    ) -> Result<SidePanelWindowLayout, String> {
        MainThreadMarker::new().ok_or("Side panel window must change on the main thread")?;
        let handle = window.ns_window().map_err(|error| error.to_string())?;
        // SAFETY: tauri owns this NSWindow for the life of `window`, and we are on the main thread.
        let ns_window: &NSWindow = unsafe { handle.cast::<NSWindow>().as_ref() }
            .ok_or("Main window has no native handle")?;
        let grown = |growth: &Option<Growth>| growth.map_or(0.0, |growth| growth.grown);

        if ns_window
            .styleMask()
            .contains(NSWindowStyleMask::FullScreen)
        {
            return Ok(SidePanelWindowLayout {
                grown: grown(&memory.growth),
                duration_ms: 0,
                fullscreen: true,
            });
        }
        // SAFETY: `screen` returns a nullable NSScreen.
        let screen: Option<Retained<AnyObject>> = unsafe { msg_send![ns_window, screen] };
        let screen = screen.ok_or("Main window is not on a screen")?;
        // SAFETY: NSScreen implements visibleFrame, which excludes the Dock and menu bar.
        let visible: NSRect = unsafe { msg_send![&*screen, visibleFrame] };

        let mut frame = ns_window.frame();
        let now = Instant::now();
        let settled = memory.settled_frame(
            Span {
                x: frame.origin.x,
                width: frame.size.width,
            },
            now,
        );
        let (target, next) = plan(
            memory.growth,
            open,
            width,
            settled,
            Span {
                x: visible.origin.x,
                width: visible.size.width,
            },
            MIN_WINDOW_WIDTH,
        );
        memory.growth = next;
        if let Some(target) = target {
            frame.origin.x = target.x.round();
            frame.size.width = target.width.round();
            set_frame(ns_window, frame, animate);
            memory.moving = animate.then(|| {
                let target = Span {
                    x: frame.origin.x,
                    width: frame.size.width,
                };
                (
                    target,
                    now + Duration::from_secs_f64(ANIMATION_SECONDS + 0.05),
                )
            });
        }
        Ok(SidePanelWindowLayout {
            grown: grown(&memory.growth),
            duration_ms: if target.is_some() && animate {
                (ANIMATION_SECONDS * 1000.0) as u32
            } else {
                0
            },
            fullscreen: false,
        })
    }

    /// The animator proxy keeps the run loop free. `setFrame:display:animate:`
    /// would block the main thread, and with it every web view, until it ends.
    fn set_frame(window: &NSWindow, frame: NSRect, animate: bool) {
        if !animate {
            window.setFrame_display(frame, true);
            return;
        }
        // SAFETY: documented AppKit/QuartzCore selectors with matching argument
        // types, called on the main thread inside one balanced animation group.
        unsafe {
            let context = class!(NSAnimationContext);
            let _: () = msg_send![context, beginGrouping];
            let current: Retained<AnyObject> = msg_send![context, currentContext];
            let _: () = msg_send![&*current, setDuration: ANIMATION_SECONDS];
            // msg_send! has no syntax for unnamed selector parts.
            let timing: *mut AnyObject = class!(CAMediaTimingFunction).send_message(
                sel!(functionWithControlPoints::::),
                (0.32f32, 0.72f32, 0.0f32, 1.0f32),
            );
            let _: () = msg_send![&*current, setTimingFunction: timing];
            let animator: Retained<AnyObject> = msg_send![window, animator];
            let _: () = msg_send![&*animator, setFrame: frame, display: true];
            let _: () = msg_send![context, endGrouping];
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use super::{plan, Growth, SidePanelWindowLayout, Span, WindowMemory, MIN_WINDOW_WIDTH};
    use tauri::{PhysicalPosition, PhysicalSize};

    pub(super) fn apply(
        window: &tauri::Window,
        memory: &mut WindowMemory,
        open: bool,
        width: f64,
        _animate: bool,
    ) -> Result<SidePanelWindowLayout, String> {
        let text = |error: tauri::Error| error.to_string();
        let scale = window.scale_factor().map_err(text)?;
        let grown = |growth: &Option<Growth>| growth.map_or(0.0, |growth| growth.grown / scale);
        if window.is_fullscreen().map_err(text)? || window.is_maximized().map_err(text)? {
            return Ok(SidePanelWindowLayout {
                grown: grown(&memory.growth),
                duration_ms: 0,
                fullscreen: true,
            });
        }
        let monitor = window
            .current_monitor()
            .map_err(text)?
            .ok_or("Main window is not on a screen")?;
        let area = monitor.work_area();
        let position = window.outer_position().map_err(text)?;
        let outer = window.outer_size().map_err(text)?;
        let inner = window.inner_size().map_err(text)?;
        let (target, next) = plan(
            memory.growth,
            open,
            width * scale,
            Span {
                x: position.x.into(),
                width: outer.width.into(),
            },
            Span {
                x: area.position.x.into(),
                width: area.size.width.into(),
            },
            MIN_WINDOW_WIDTH * scale,
        );
        if let Some(target) = target {
            // set_size takes the inner size; keep the frame borders out of it.
            let borders = outer.width.saturating_sub(inner.width);
            window
                .set_position(PhysicalPosition::new(target.x.round() as i32, position.y))
                .map_err(text)?;
            window
                .set_size(PhysicalSize::new(
                    (target.width.round() as u32).saturating_sub(borders),
                    inner.height,
                ))
                .map_err(text)?;
        }
        memory.growth = next;
        Ok(SidePanelWindowLayout {
            grown: grown(&memory.growth),
            duration_ms: 0,
            fullscreen: false,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::{plan, Growth, Span, WindowMemory};
    use std::time::{Duration, Instant};

    const SCREEN: Span = Span {
        x: 0.0,
        width: 1728.0,
    };
    const MIN: f64 = 880.0;

    fn open(frame: Span) -> (Option<Span>, Option<Growth>) {
        plan(None, true, 440.0, frame, SCREEN, MIN)
    }

    fn close(frame: Span, growth: Option<Growth>) -> (Option<Span>, Option<Growth>) {
        plan(growth, false, 440.0, frame, SCREEN, MIN)
    }

    #[test]
    fn grows_to_the_right_and_returns_to_the_same_frame() {
        let start = Span {
            x: 100.0,
            width: 900.0,
        };
        let (target, growth) = open(start);
        assert_eq!(
            target,
            Some(Span {
                x: 100.0,
                width: 1340.0
            })
        );
        assert_eq!(close(target.unwrap(), growth), (Some(start), None));
    }

    #[test]
    fn moves_left_only_for_what_does_not_fit_on_the_right() {
        let start = Span {
            x: 700.0,
            width: 900.0,
        };
        let (target, growth) = open(start);
        assert_eq!(
            target,
            Some(Span {
                x: 388.0,
                width: 1340.0
            })
        );
        assert_eq!(close(target.unwrap(), growth), (Some(start), None));
    }

    #[test]
    fn grows_by_what_the_screen_has_left() {
        let start = Span {
            x: 100.0,
            width: 1500.0,
        };
        let (target, growth) = open(start);
        assert_eq!(target, Some(SCREEN));
        assert_eq!(growth.unwrap().grown, 228.0);
        assert_eq!(close(target.unwrap(), growth), (Some(start), None));
    }

    #[test]
    fn a_window_partly_off_the_screen_never_gets_wider_than_it() {
        let screen = Span {
            x: 0.0,
            width: 1920.0,
        };
        let frame = Span {
            x: 510.0,
            width: 1700.0,
        };
        let growth = super::expand(frame, screen, 460.0);
        assert_eq!(growth.grown, 220.0);
        assert_eq!(growth.expanded.width, 1920.0);
        let too_wide = Span {
            x: 510.0,
            width: 2300.0,
        };
        assert_eq!(super::expand(too_wide, screen, 460.0).grown, 0.0);
    }

    #[test]
    fn a_window_that_fills_the_screen_keeps_its_frame() {
        assert_eq!(open(SCREEN), (None, None));
        assert_eq!(close(SCREEN, None), (None, None));
    }

    #[test]
    fn works_on_a_screen_left_of_the_main_one() {
        let screen = Span {
            x: -1920.0,
            width: 1920.0,
        };
        let (target, _) = plan(
            None,
            true,
            440.0,
            Span {
                x: -900.0,
                width: 900.0,
            },
            screen,
            MIN,
        );
        assert_eq!(
            target,
            Some(Span {
                x: -1340.0,
                width: 1340.0
            })
        );
    }

    #[test]
    fn opening_again_does_not_grow_twice() {
        let (target, growth) = open(Span {
            x: 100.0,
            width: 900.0,
        });
        assert_eq!(
            plan(growth, true, 440.0, target.unwrap(), SCREEN, MIN),
            (None, growth)
        );
    }

    #[test]
    fn a_window_the_user_moved_shrinks_in_place() {
        let (_, growth) = open(Span {
            x: 700.0,
            width: 900.0,
        });
        let moved = Span {
            x: 50.0,
            width: 1340.0,
        };
        assert_eq!(
            close(moved, growth).0,
            Some(Span {
                x: 50.0,
                width: 900.0
            })
        );
    }

    #[test]
    fn a_window_the_user_narrowed_never_goes_below_the_minimum() {
        let (_, growth) = open(Span {
            x: 100.0,
            width: 900.0,
        });
        let narrowed = Span {
            x: 100.0,
            width: 1000.0,
        };
        assert_eq!(
            close(narrowed, growth).0,
            Some(Span {
                x: 100.0,
                width: 880.0
            })
        );
    }

    #[test]
    fn closing_does_not_undo_a_window_the_user_maximized() {
        let (_, growth) = open(Span {
            x: 100.0,
            width: 900.0,
        });
        assert_eq!(close(SCREEN, growth), (None, None));
    }

    #[test]
    fn a_running_animation_counts_as_finished() {
        let now = Instant::now();
        let target = Span {
            x: 100.0,
            width: 900.0,
        };
        let between = Span {
            x: 100.0,
            width: 901.0,
        };
        let memory = WindowMemory {
            growth: None,
            moving: Some((target, now + Duration::from_millis(100))),
        };
        assert_eq!(memory.settled_frame(between, now), target);
        let later = now + Duration::from_millis(200);
        assert_eq!(memory.settled_frame(between, later), between);
    }
}
