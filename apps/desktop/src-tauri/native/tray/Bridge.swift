import AppKit

// C entry points for tray_native.rs. Every call may come from any thread.

public typealias TrayCallback = @convention(c) (UnsafePointer<CChar>) -> Void

/// False before macOS 14, where the web panel stays in charge.
@_cdecl("ccem_tray_install")
public func ccemTrayInstall(_ statusItem: UnsafeMutableRawPointer, _ callback: @escaping TrayCallback) -> Bool {
    guard #available(macOS 14.0, *) else { return false }
    let item = Unmanaged<NSStatusItem>.fromOpaque(statusItem).takeUnretainedValue()
    TrayController.shared.model.perform = { action in
        guard let data = try? JSONEncoder().encode(action), let json = String(data: data, encoding: .utf8) else { return }
        json.withCString(callback)
    }
    TrayController.shared.install(statusItem: item)
    return true
}

@_cdecl("ccem_tray_toggle")
public func ccemTrayToggle() {
    guard #available(macOS 14.0, *) else { return }
    DispatchQueue.main.async { TrayController.shared.toggle() }
}

@_cdecl("ccem_tray_sync_highlight")
public func ccemTraySyncHighlight() {
    guard #available(macOS 14.0, *) else { return }
    DispatchQueue.main.async { TrayController.shared.syncHighlight() }
}

@_cdecl("ccem_tray_close")
public func ccemTrayClose() {
    guard #available(macOS 14.0, *) else { return }
    DispatchQueue.main.async { TrayController.shared.close() }
}

@_cdecl("ccem_tray_apply")
public func ccemTrayApply(_ json: UnsafePointer<CChar>) {
    guard #available(macOS 14.0, *) else { return }
    let data = Data(String(cString: json).utf8)
    DispatchQueue.main.async {
        do {
            let message = try JSONDecoder().decode(TrayMessage.self, from: data)
            TrayController.shared.model.apply(message)
            if let badge = message.badge { TrayController.shared.setBadge(badge) }
        } catch {
            NSLog("CCEM tray message rejected: \(error)")
        }
    }
}
