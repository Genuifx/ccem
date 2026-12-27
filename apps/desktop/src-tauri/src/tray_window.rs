//! The web tray panel, for Windows and for macOS 13 and older.
//!
//! The system draws the window itself (acrylic or menu material, corners,
//! shadow) and React draws what is on it (`TrayPanel.tsx`), so the window is
//! exactly as large as the panel. tray_panel.rs supplies the content.
use crate::tray_panel::{self, Event};
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Mutex,
};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{
    window::{Effect, EffectsBuilder},
    AppHandle, Emitter, Listener, Manager, PhysicalPosition, Rect, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

pub const TRAY_COCKPIT_LABEL: &str = "tray-cockpit";
/// Emitted by the panel once its first frame with real content is painted.
const READY_EVENT: &str = "tray-cockpit-ready";
/// Bounded so a broken frontend still shows something.
const READY_TIMEOUT: Duration = Duration::from_millis(1_500);
/// Tells the panel to play its entrance (true) or exit (false).
const PRESENTED_EVENT: &str = "tray-presented";
/// How long the exit takes; TrayPanel's CSS uses the same time.
const EXIT: Duration = Duration::from_millis(110);
/// A click on the icon first takes the focus away, which closes the panel.
/// The click itself, arriving a moment later, must not open it again.
const REOPEN_GUARD_MS: u64 = 300;

// Logical pixels.
const WIDTH: f64 = 360.0;
const MIN_HEIGHT: f64 = 120.0;
const MAX_HEIGHT: f64 = 720.0;
/// Between the panel and the edges of the work area.
const MARGIN: f64 = 12.0;

static BUILDING: AtomicBool = AtomicBool::new(false);
static OPEN: AtomicBool = AtomicBool::new(false);
static BLUR_CLOSED_AT: AtomicU64 = AtomicU64::new(0);
static LAYOUT: Mutex<Layout> = Mutex::new(Layout {
    anchor: PhysicalPosition { x: 0.0, y: 0.0 },
    height: 420.0,
    lift: 0.0,
});

#[derive(Clone, Copy)]
struct Layout {
    /// The middle of the tray icon.
    anchor: PhysicalPosition<f64>,
    /// Of the panel's content, as the frontend measured it.
    height: f64,
    /// How far the panel still has to slide to its place.
    lift: f64,
}

/// In physical pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Area {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

fn layout() -> std::sync::MutexGuard<'static, Layout> {
    LAYOUT.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Centred on the icon as far as the work area allows, at its bottom edge when
/// the icon is in the lower half (a Windows taskbar), else at the top.
fn panel_area(layout: Layout, work: Area, scale: f64) -> Area {
    let margin = MARGIN * scale;
    let width = WIDTH * scale;
    let height = (layout.height * scale).min(work.height - 2.0 * margin);
    let left = work.x + margin;
    let right = work.x + work.width - margin - width;
    let lift = layout.lift * scale;
    Area {
        x: (layout.anchor.x - width / 2.0).clamp(left, right.max(left)).round(),
        y: if layout.anchor.y < work.y + work.height / 2.0 {
            work.y + margin - lift
        } else {
            work.y + work.height - margin - height + lift
        }
        .round(),
        width: width.round(),
        height: height.round(),
    }
}

fn place(window: &WebviewWindow) -> Result<(), String> {
    let layout = *layout();
    let monitor = window
        .monitor_from_point(layout.anchor.x, layout.anchor.y)
        .ok()
        .flatten()
        .or(window.primary_monitor().map_err(|error| error.to_string())?)
        .ok_or("no monitor")?;
    let work = monitor.work_area();
    let scale = monitor.scale_factor();
    let area = panel_area(
        layout,
        Area {
            x: work.position.x.into(),
            y: work.position.y.into(),
            width: work.size.width.into(),
            height: work.size.height.into(),
        },
        scale,
    );
    move_to(window, area, scale)
}

#[cfg(windows)]
fn move_to(window: &WebviewWindow, area: Area, _scale: f64) -> Result<(), String> {
    use windows::Win32::{
        Foundation::{POINT, RECT},
        Graphics::Gdi::ClientToScreen,
        UI::WindowsAndMessaging::{
            GetClientRect, GetWindowRect, SetWindowPos, SWP_ASYNCWINDOWPOS, SWP_NOACTIVATE, SWP_NOZORDER,
        },
    };
    let hwnd = window.hwnd().map_err(|error| error.to_string())?;
    let (mut outer, mut inner, mut origin) = (RECT::default(), RECT::default(), POINT::default());
    // One call moves and resizes together, so a panel standing on the taskbar
    // does not jump. The window has an invisible frame around the panel.
    // SAFETY: plain out-parameters and a window this process owns.
    unsafe {
        GetWindowRect(hwnd, &mut outer).map_err(|error| error.to_string())?;
        GetClientRect(hwnd, &mut inner).map_err(|error| error.to_string())?;
        let _ = ClientToScreen(hwnd, &mut origin);
        SetWindowPos(
            hwnd,
            None,
            area.x as i32 - (origin.x - outer.left),
            area.y as i32 - (origin.y - outer.top),
            area.width as i32 + (outer.right - outer.left) - inner.right,
            area.height as i32 + (outer.bottom - outer.top) - inner.bottom,
            SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS,
        )
        .map_err(|error| error.to_string())
    }
}

#[cfg(not(windows))]
fn move_to(window: &WebviewWindow, area: Area, scale: f64) -> Result<(), String> {
    // Logical: physical values would use the scale of the monitor it is leaving.
    window
        .set_size(tauri::LogicalSize::new(area.width / scale, area.height / scale))
        .and_then(|()| window.set_position(tauri::LogicalPosition::new(area.x / scale, area.y / scale)))
        .map_err(|error| error.to_string())
}

/// Rises from the taskbar like the system's own flyouts.
#[cfg(windows)]
fn slide_in(window: WebviewWindow) {
    const DISTANCE: f64 = 28.0;
    const DURATION: f64 = 0.22;
    layout().lift = DISTANCE;
    std::thread::spawn(move || {
        let start = std::time::Instant::now();
        loop {
            let left = 1.0 - (start.elapsed().as_secs_f64() / DURATION).min(1.0);
            layout().lift = DISTANCE * left.powi(3);
            if !OPEN.load(Ordering::SeqCst) || place(&window).is_err() || left == 0.0 {
                break;
            }
            std::thread::sleep(Duration::from_millis(8));
        }
        layout().lift = 0.0;
    });
}

#[cfg(windows)]
fn animations_enabled() -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{
        SystemParametersInfoW, SPI_GETCLIENTAREAANIMATION, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
    };
    let mut enabled = windows::core::BOOL(1);
    // SAFETY: this query writes one BOOL.
    let _ = unsafe {
        SystemParametersInfoW(
            SPI_GETCLIENTAREAANIMATION,
            0,
            Some((&mut enabled as *mut windows::core::BOOL).cast()),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
    };
    enabled.as_bool()
}

fn show(window: &WebviewWindow) -> Result<(), String> {
    OPEN.store(true, Ordering::SeqCst);
    // The acrylic is tinted light or dark by the window's theme.
    #[cfg(windows)]
    {
        let theme = match crate::config::read_settings().unwrap_or_default().theme.as_str() {
            "dark" => Some(tauri::Theme::Dark),
            "light" => Some(tauri::Theme::Light),
            _ => None,
        };
        let _ = window.set_theme(theme);
        if animations_enabled() {
            slide_in(window.clone());
        }
    }
    place(window)?;
    window.show().map_err(|error| error.to_string())?;
    // Arriving on a monitor with another scale resizes the window once more.
    place(window)?;
    let _ = window.set_focus();
    let _ = window.emit(PRESENTED_EVENT, true);
    tray_panel::notify(Event::Opened);
    Ok(())
}

pub(crate) fn close(app: &AppHandle) {
    if !OPEN.swap(false, Ordering::SeqCst) {
        return;
    }
    tray_panel::notify(Event::Closed);
    let Some(window) = app.get_webview_window(TRAY_COCKPIT_LABEL) else {
        return;
    };
    let _ = window.emit(PRESENTED_EVENT, false);
    std::thread::spawn(move || {
        std::thread::sleep(EXIT);
        if !OPEN.load(Ordering::SeqCst) {
            let _ = window.hide();
        }
    });
}

fn now_millis() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |elapsed| elapsed.as_millis() as u64)
}

/// A click outside puts the panel away.
pub(crate) fn close_on_blur(app: &AppHandle) {
    if OPEN.load(Ordering::SeqCst) {
        BLUR_CLOSED_AT.store(now_millis(), Ordering::SeqCst);
        close(app);
    }
}

pub(crate) fn icon_center(cursor: PhysicalPosition<f64>, icon: Rect) -> PhysicalPosition<f64> {
    let (position, size) = (icon.position.to_physical::<f64>(1.0), icon.size.to_physical::<f64>(1.0));
    if size.width <= 0.0 || size.height <= 0.0 {
        return cursor;
    }
    PhysicalPosition { x: position.x + size.width / 2.0, y: position.y + size.height / 2.0 }
}

pub(crate) fn toggle(app: &AppHandle, anchor: PhysicalPosition<f64>) {
    if OPEN.load(Ordering::SeqCst) {
        return close(app);
    }
    if now_millis().saturating_sub(BLUR_CLOSED_AT.load(Ordering::SeqCst)) < REOPEN_GUARD_MS {
        return;
    }
    open(app, anchor);
}

fn open(app: &AppHandle, anchor: PhysicalPosition<f64>) {
    if BUILDING.swap(true, Ordering::SeqCst) {
        return;
    }
    layout().anchor = anchor;
    if let Some(window) = app.get_webview_window(TRAY_COCKPIT_LABEL) {
        BUILDING.store(false, Ordering::SeqCst);
        report(show(&window));
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (sender, ready) = std::sync::mpsc::channel::<()>();
        let listener = app.once(READY_EVENT, move |_| {
            let _ = sender.send(());
        });
        report(build(&app).and_then(|window| {
            if ready.recv_timeout(READY_TIMEOUT).is_err() {
                eprintln!("Tray panel was not ready in time; showing it anyway");
            }
            show(&window)
        }));
        app.unlisten(listener);
        BUILDING.store(false, Ordering::SeqCst);
    });
}

fn report(result: Result<(), String>) {
    if let Err(error) = result {
        eprintln!("Tray panel could not open: {error}");
    }
}

fn build(app: &AppHandle) -> Result<WebviewWindow, String> {
    let builder = WebviewWindowBuilder::new(
        app,
        TRAY_COCKPIT_LABEL,
        WebviewUrl::App("index.html?window=tray-cockpit".into()),
    )
    .title("CCEM Tray")
    // make_transparent below needs a decorated window to start from.
    .decorations(cfg!(target_os = "macos"))
    .resizable(false)
    // On Windows 11 this also rounds the corners.
    .shadow(true)
    .always_on_top(true)
    .visible_on_all_workspaces(true)
    .skip_taskbar(true)
    // Each system applies the one it knows.
    .effects(EffectsBuilder::new().effects([Effect::Acrylic, Effect::Popover]).radius(14.0).build())
    .inner_size(WIDTH, layout().height)
    .visible(false);
    #[cfg(not(target_os = "macos"))]
    let builder = builder.transparent(true);
    let window = builder.build().map_err(|error| error.to_string())?;
    #[cfg(target_os = "macos")]
    {
        use tauri_plugin_decorum::WebviewWindowExt;
        window.make_transparent().map_err(|error| error.to_string())?;
        window.set_decorations(false).map_err(|error| error.to_string())?;
    }
    Ok(window)
}

#[tauri::command]
pub fn open_tray_cockpit(app: AppHandle, x: Option<f64>, y: Option<f64>) {
    #[cfg(target_os = "macos")]
    if crate::tray_native::is_active() {
        return crate::tray_native::toggle();
    }
    let anchor = match (x, y) {
        (Some(x), Some(y)) => PhysicalPosition { x, y },
        _ => app.cursor_position().unwrap_or_default(),
    };
    open(&app, anchor);
}

/// The panel reports its content's height whenever that changes.
#[tauri::command]
pub fn resize_tray_cockpit(app: AppHandle, panel_height: f64) -> Result<(), String> {
    if !panel_height.is_finite() {
        return Err("panel height is not a number".into());
    }
    layout().height = panel_height.ceil().clamp(MIN_HEIGHT, MAX_HEIGHT);
    match app.get_webview_window(TRAY_COCKPIT_LABEL) {
        Some(window) => place(&window),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(x: f64, y: f64, height: f64, lift: f64) -> Layout {
        Layout { anchor: PhysicalPosition { x, y }, height, lift }
    }

    // A 1920x1080 screen with a 48 px taskbar at the bottom.
    const WORK: Area = Area { x: 0.0, y: 0.0, width: 1920.0, height: 1032.0 };

    #[test]
    fn stands_on_the_taskbar_and_grows_upwards() {
        let short = panel_area(at(1700.0, 1056.0, 300.0, 0.0), WORK, 1.0);
        assert_eq!(short, Area { x: 1520.0, y: 720.0, width: 360.0, height: 300.0 });
        let tall = panel_area(at(1700.0, 1056.0, 500.0, 0.0), WORK, 1.0);
        assert_eq!(tall.y + tall.height, short.y + short.height);
    }

    #[test]
    fn hangs_from_a_menu_bar_or_a_taskbar_at_the_top() {
        let work = Area { y: 48.0, ..WORK };
        assert_eq!(panel_area(at(900.0, 20.0, 300.0, 0.0), work, 1.0).y, 60.0);
        // It slides away from the edge it hangs from.
        assert_eq!(panel_area(at(900.0, 20.0, 300.0, 10.0), work, 1.0).y, 50.0);
        assert_eq!(panel_area(at(900.0, 1056.0, 300.0, 10.0), WORK, 1.0).y, 730.0);
    }

    #[test]
    fn stays_inside_the_work_area_of_any_screen() {
        let corner = panel_area(at(1910.0, 1056.0, 300.0, 0.0), WORK, 1.0);
        assert_eq!(corner.x + corner.width, 1908.0);
        // A small, scaled screen left of the main one.
        let left = Area { x: -1366.0, y: 0.0, width: 1366.0, height: 720.0 };
        let area = panel_area(at(-5.0, 740.0, 700.0, 0.0), left, 1.5);
        assert_eq!((area.width, area.height), (540.0, 684.0));
        assert_eq!((area.x, area.y), (-558.0, 18.0));
    }
}
