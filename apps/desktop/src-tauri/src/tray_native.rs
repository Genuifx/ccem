//! The macOS 14+ menu bar panel: SwiftUI in `native/tray`, driven by
//! tray_panel.rs in JSON over the few C functions below. On macOS 13 and older
//! it is unavailable and tray_window.rs shows the web panel instead.
use crate::tray_panel::{self, Action};
use serde_json::json;
use std::{
    collections::HashMap,
    ffi::{c_char, c_void, CStr, CString},
    sync::{
        atomic::{AtomicBool, Ordering},
        OnceLock,
    },
};
use tauri::{tray::TrayIcon, AppHandle};

extern "C" {
    fn ccem_tray_install(status_item: *mut c_void, callback: extern "C" fn(*const c_char)) -> bool;
    fn ccem_tray_toggle();
    fn ccem_tray_sync_highlight();
    fn ccem_tray_close();
    fn ccem_tray_apply(json: *const c_char);
}

static ACTIVE: AtomicBool = AtomicBool::new(false);
static APP: OnceLock<AppHandle> = OnceLock::new();

pub(crate) fn apply(message: &serde_json::Value) {
    // JSON escapes NUL, so this cannot fail on real data.
    if let Ok(text) = CString::new(message.to_string()) {
        // SAFETY: Swift copies the string before returning.
        unsafe { ccem_tray_apply(text.as_ptr()) };
    }
}

/// Takes over left clicks on the icon. Returns false where the native panel
/// cannot run. Must be called on the main thread.
pub(crate) fn install(app: &AppHandle, tray: &TrayIcon) -> bool {
    // The web panel is otherwise out of reach on a current Mac.
    if cfg!(debug_assertions) && std::env::var_os("CCEM_DESKTOP_DEV_WEB_TRAY").is_some() {
        return false;
    }
    let status_item = tray
        .with_inner_tray_icon(|tray| {
            tray.ns_status_item()
                .map(|item| (&*item) as *const _ as *const c_void as usize)
        })
        .ok()
        .flatten();
    let Some(status_item) = status_item else {
        return false;
    };
    let _ = APP.set(app.clone());
    // SAFETY: a live NSStatusItem, on the main thread; Swift retains it.
    if !unsafe { ccem_tray_install(status_item as *mut c_void, on_action) } {
        return false;
    }
    ACTIVE.store(true, Ordering::SeqCst);

    let art: HashMap<&str, &str> = tray_panel::avatars()
        .iter()
        .map(|(key, art)| (key.as_str(), art.svg.as_str()))
        .collect();
    apply(&json!({ "avatars": art }));
    true
}

pub(crate) fn is_active() -> bool {
    ACTIVE.load(Ordering::SeqCst)
}

pub(crate) fn toggle() {
    // SAFETY: no arguments; Swift hops to the main thread itself.
    unsafe { ccem_tray_toggle() }
}

pub(crate) fn sync_highlight() {
    // SAFETY: as above.
    unsafe { ccem_tray_sync_highlight() }
}

pub(crate) fn close() {
    // SAFETY: as above.
    unsafe { ccem_tray_close() }
}

extern "C" fn on_action(json: *const c_char) {
    // SAFETY: Swift passes a NUL-terminated string that outlives this call.
    let text = unsafe { CStr::from_ptr(json) }.to_string_lossy();
    match (serde_json::from_str::<Action>(&text), APP.get()) {
        (Ok(action), Some(app)) => tray_panel::handle(app, action),
        (Err(error), _) => eprintln!("Tray action rejected: {error}"),
        _ => {}
    }
}
