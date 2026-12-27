import AppKit

// Construct a fresh set. An inherited moveToActiveSpace flag conflicts with
// canJoinAllSpaces, even if the inherited flags work on a single desktop.
func petWindowBehavior() -> NSWindow.CollectionBehavior {
    var behavior: NSWindow.CollectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle, .fullScreenAuxiliary]
    if #available(macOS 13.0, *) { behavior.insert(.canJoinAllApplications) }
    return behavior
}
