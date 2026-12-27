import AppKit
import SwiftUI

enum Metrics {
    static let width: CGFloat = 348
    static let sideMargin: CGFloat = 36
    static let topMargin: CGFloat = 8
    static let bottomMargin: CGFloat = 52
    static let gap: CGFloat = 5
    static var radius: CGFloat {
        if #available(macOS 26.0, *) { return 24 }
        return 14
    }
}

/// Takes the keyboard without bringing the app to the front, like Spotlight.
@available(macOS 14.0, *)
final class TrayPanel: NSPanel {
    var onKey: (NSEvent) -> Bool = { _ in false }

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    override func sendEvent(_ event: NSEvent) {
        if event.type == .keyDown, onKey(event) { return }
        super.sendEvent(event)
    }
}

/// The clear margin around the glass is not part of the panel.
@available(macOS 14.0, *)
final class TrayHostingView<Content: View>: NSHostingView<Content> {
    var isOutside: (NSPoint) -> Bool = { _ in false }
    var onOutsideClick: () -> Void = {}

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func mouseDown(with event: NSEvent) {
        if isOutside(convert(event.locationInWindow, from: nil)) {
            onOutsideClick()
        } else {
            super.mouseDown(with: event)
        }
    }
}

@available(macOS 14.0, *)
final class TrayController: NSObject, NSWindowDelegate {
    static let shared = TrayController()

    let model = TrayModel()
    private var statusItem: NSStatusItem?
    private var panel: TrayPanel?
    private var outsideMonitor: Any?
    private var closing = false

    func install(statusItem: NSStatusItem) {
        self.statusItem = statusItem
        setBadge(0)
        // Built ahead of the first click, off the launch path, so that click
        // pays for nothing but the animation.
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
            self.makePanel().contentView?.layoutSubtreeIfNeeded()
        }
    }

    func setBadge(_ count: Int) {
        guard let button = statusItem?.button else { return }
        button.image = StatusIcon.image(needsYou: count > 0)
        button.setAccessibilityLabel(count > 0 ? "CCEM, \(count)" : "CCEM")
    }

    var isOpen: Bool { panel?.isVisible == true && !closing }

    func toggle() { isOpen ? close() : open() }

    /// tray-icon clears the highlight on mouse up; an open panel keeps it.
    func syncHighlight() { statusItem?.button?.highlight(isOpen) }

    func open() {
        guard let button = statusItem?.button, let anchorWindow = button.window else { return }
        let panel = makePanel()
        let icon = anchorWindow.convertToScreen(button.convert(button.bounds, to: nil))
        open(panel, below: icon, on: anchorWindow.screen ?? NSScreen.main)
    }

    func open(_ panel: TrayPanel, below icon: NSRect, on screen: NSScreen?) {
        guard let screen else { return }
        closing = false
        let area = screen.visibleFrame
        let top = min(icon.minY, area.maxY) - Metrics.gap
        let left = min(max(icon.midX - Metrics.width / 2, area.minX + 8), area.maxX - Metrics.width - 8)
        let height = min(760, top - area.minY - 8)
        panel.setFrame(
            NSRect(
                x: left - Metrics.sideMargin,
                y: top - height - Metrics.bottomMargin,
                width: Metrics.width + Metrics.sideMargin * 2,
                height: height + Metrics.topMargin + Metrics.bottomMargin
            ),
            display: false
        )
        model.maxHeight = height
        model.anchorX = icon.midX - left
        model.selection = nil
        model.askError = nil
        if model.phase == .sent { model.phase = .idle }
        applyTheme(to: panel)
        model.perform(TrayAction(type: "opened"))

        panel.alphaValue = 0
        panel.makeKeyAndOrderFront(nil)
        model.focusRequest += 1
        NSAnimationContext.runAnimationGroup { context in
            context.duration = 0.1
            panel.animator().alphaValue = 1
        }
        // SwiftUI's animation clock only starts once the window server reports
        // the window as visible; an animation begun earlier can stay on its
        // first frame. Normally that report comes within a frame or two.
        if panel.occlusionState.contains(.visible) {
            DispatchQueue.main.async { self.present() }
        } else {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { self.present() }
        }
        syncHighlight()

        // The panel does not activate the app, so a click on the desktop or the
        // menu bar may leave it key: watch clicks in other apps as well.
        outsideMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
            self?.close()
        }
    }

    private func present() {
        guard isOpen, !model.presented else { return }
        let reduced = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        withAnimation(reduced ? nil : Motion.open) { model.presented = true }
    }

    func windowDidChangeOcclusionState(_ notification: Notification) {
        guard panel?.occlusionState.contains(.visible) == true else { return }
        DispatchQueue.main.async { self.present() }
    }

    func close() {
        guard let panel, panel.isVisible, !closing else { return }
        closing = true
        if let outsideMonitor { NSEvent.removeMonitor(outsideMonitor) }
        outsideMonitor = nil
        syncHighlight()
        model.perform(TrayAction(type: "closed"))
        NSAnimationContext.runAnimationGroup({ context in
            context.duration = 0.16
            context.timingFunction = CAMediaTimingFunction(name: .easeOut)
            panel.animator().alphaValue = 0
        }, completionHandler: {
            // Reopened while fading out.
            guard self.closing else { return }
            self.closing = false
            panel.orderOut(nil)
            self.model.presented = false
            self.model.expanded = false
        })
    }

    func windowDidResignKey(_ notification: Notification) { close() }

    func applyTheme(to panel: NSPanel) {
        switch model.snapshot.theme {
        case "dark": panel.appearance = NSAppearance(named: .darkAqua)
        case "light": panel.appearance = NSAppearance(named: .aqua)
        default: panel.appearance = nil
        }
    }

    func makePanel() -> TrayPanel {
        if let panel { return panel }
        let panel = TrayPanel(
            contentRect: NSRect(x: 0, y: 0, width: 420, height: 700),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: true
        )
        panel.isOpaque = false
        panel.backgroundColor = .clear
        // The window shadow is only recomputed on demand and would trail the
        // moving glass; PanelView draws its own.
        panel.hasShadow = false
        panel.level = .statusBar
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle, .stationary]
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.animationBehavior = .none
        panel.delegate = self
        panel.setAccessibilityLabel("CCEM")

        let host = TrayHostingView(rootView: PanelView(model: model))
        host.sizingOptions = []
        host.isOutside = { [weak self] point in
            guard let self else { return false }
            let y = host.isFlipped ? point.y : host.bounds.height - point.y
            return !CGRect(
                x: Metrics.sideMargin, y: Metrics.topMargin,
                width: Metrics.width, height: min(self.model.contentHeight, self.model.maxHeight)
            ).contains(CGPoint(x: point.x, y: y))
        }
        host.onOutsideClick = { [weak self] in self?.close() }
        panel.contentView = host
        panel.onKey = { [weak self, weak panel] event in
            guard let self, let panel else { return false }
            return self.handleKey(event, in: panel)
        }
        self.panel = panel
        return panel
    }

    private func handleKey(_ event: NSEvent, in panel: NSPanel) -> Bool {
        // An input method owns every key while it composes.
        if let editor = panel.firstResponder as? NSTextView, editor.hasMarkedText() { return false }
        let modifiers = event.modifierFlags.intersection([.command, .option, .control, .shift])
        if modifiers == .command, event.charactersIgnoringModifiers == "," {
            model.openTab("settings")
            return true
        }
        guard modifiers.isEmpty else { return false }
        switch event.keyCode {
        case 53: // esc
            close()
            return true
        case 125 where !model.draft.contains("\n"): // down
            model.moveSelection(1)
            return true
        case 126 where !model.draft.contains("\n"): // up
            model.moveSelection(-1)
            return true
        case 36, 76: // return
            guard model.draft.isEmpty, let id = model.selection else { return false }
            model.openSession(id)
            return true
        default:
            return false
        }
    }
}

/// The logo's burst of rays, as a template image the menu bar can tint.
enum StatusIcon {
    static func image(needsYou: Bool) -> NSImage {
        let image = NSImage(size: NSSize(width: 18, height: 18), flipped: false) { _ in
            let center = NSPoint(x: 9, y: 9)
            NSColor.black.setStroke()
            for index in 0..<12 {
                let angle = CGFloat(index) * .pi / 6 + .pi / 12
                let long = index % 3 != 1
                let path = NSBezierPath()
                path.lineWidth = long ? 1.6 : 1.3
                path.lineCapStyle = .round
                path.move(to: point(from: center, angle: angle, distance: 3.1))
                path.line(to: point(from: center, angle: angle, distance: long ? 7.6 : 5.6))
                path.stroke()
            }
            if needsYou {
                let dot = NSRect(x: 11.4, y: 0.4, width: 6.2, height: 6.2)
                NSGraphicsContext.current?.compositingOperation = .clear
                NSBezierPath(ovalIn: dot.insetBy(dx: -1.5, dy: -1.5)).fill()
                NSGraphicsContext.current?.compositingOperation = .sourceOver
                NSColor.black.setFill()
                NSBezierPath(ovalIn: dot).fill()
            }
            return true
        }
        image.isTemplate = true
        return image
    }

    private static func point(from center: NSPoint, angle: CGFloat, distance: CGFloat) -> NSPoint {
        NSPoint(x: center.x + cos(angle) * distance, y: center.y + sin(angle) * distance)
    }
}
