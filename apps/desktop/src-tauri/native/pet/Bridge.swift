import AppKit

// C entry points for pet_native.rs. Every call may come from any thread.

public typealias PetCallback = @convention(c) (UnsafePointer<CChar>) -> Void

/// `host` is the main window, whose screen the cat keeps to. `pictures` is the
/// folder with the painted pets.
@_cdecl("ccem_pet_show")
public func ccemPetShow(_ host: UnsafeMutableRawPointer?, _ pictures: UnsafePointer<CChar>, _ callback: @escaping PetCallback) {
    let window = host.map { Unmanaged<NSWindow>.fromOpaque($0).takeUnretainedValue() }
    let folder = URL(fileURLWithPath: String(cString: pictures), isDirectory: true)
    DispatchQueue.main.async {
        Pet.shared.act = { action in
            guard let data = try? JSONEncoder().encode(action), let json = String(data: data, encoding: .utf8) else { return }
            json.withCString(callback)
        }
        Pet.shared.show(host: window, pictures: folder)
    }
}

@_cdecl("ccem_pet_hide")
public func ccemPetHide() {
    DispatchQueue.main.async { Pet.shared.hide() }
}

@_cdecl("ccem_pet_apply")
public func ccemPetApply(_ json: UnsafePointer<CChar>) {
    let data = Data(String(cString: json).utf8)
    DispatchQueue.main.async {
        do {
            Pet.shared.apply(try JSONDecoder().decode(PetState.self, from: data))
        } catch {
            NSLog("CCEM pet message rejected: \(error)")
        }
    }
}
