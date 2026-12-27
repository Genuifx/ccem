import AppKit

struct PetState: Decodable {
    var theme: String
    var english: Bool
    var mood: Mood
    var notices: [Notice]
}

struct PetAction: Encodable {
    var type: String
    var id: String?
}

/// Click-through needs no work here: the window server hands a click on a clear
/// pixel to whatever is below, also while the cat moves. That only lasts as long
/// as nothing ever sets `ignoresMouseEvents`, not even to false.
private final class FloatingPanel: NSPanel {
    init(size: NSSize) {
        super.init(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        isOpaque = false
        backgroundColor = .clear
        hasShadow = false
        level = .statusBar
        var behavior: NSWindow.CollectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle, .fullScreenAuxiliary]
        if #available(macOS 13.0, *) { behavior.insert(.canJoinAllApplications) }
        collectionBehavior = behavior
        hidesOnDeactivate = false
        canHide = false
        isReleasedWhenClosed = false
        animationBehavior = .none
    }

    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
    /// Part of the clear margin may lie past the edge of the screen.
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

private final class CatView: NSView {
    static let size = NSSize(width: 204, height: 216)
    static let feet = CGPoint(x: 102, y: 24)

    unowned let pet: Pet

    init(_ pet: Pet) {
        self.pet = pet
        super.init(frame: NSRect(origin: .zero, size: CatView.size))
        wantsLayer = true
        layer?.addSublayer(pet.cat.layer)
        pet.cat.layer.position = CatView.feet
        setAccessibilityElement(true)
        setAccessibilityRole(.button)
    }

    required init?(coder: NSCoder) { nil }

    func place(_ event: NSEvent) -> CGPoint { convert(event.locationInWindow, from: nil) - CatView.feet }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        trackingAreas.forEach(removeTrackingArea)
        addTrackingArea(NSTrackingArea(
            rect: .zero, options: [.mouseEnteredAndExited, .mouseMoved, .activeAlways, .inVisibleRect], owner: self
        ))
    }

    override func mouseEntered(with event: NSEvent) { pet.cat.hover(pet.cat.covers(place(event))) }
    override func mouseExited(with event: NSEvent) { pet.cat.hover(false) }

    override func mouseMoved(with event: NSEvent) {
        let place = place(event)
        pet.cat.hover(pet.cat.covers(place))
        pet.cat.stroke(event.deltaX, at: place)
    }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) { pet.press(at: place(event)) }
    override func mouseDragged(with event: NSEvent) { pet.drag() }
    override func mouseUp(with event: NSEvent) { pet.release(clicks: event.clickCount) }
    override func rightMouseDown(with event: NSEvent) { pet.showMenu(event, in: self) }
    override func accessibilityPerformPress() -> Bool {
        pet.act(PetAction(type: "app"))
        return true
    }

    override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        pet.cat.setScale(window?.backingScaleFactor ?? 2)
    }
}

final class Pet: NSObject, NSWindowDelegate {
    static let shared = Pet()

    let cat = Cat()
    var act: (PetAction) -> Void = { _ in }

    private weak var host: NSWindow?
    private lazy var panel = FloatingPanel(size: CatView.size)
    private lazy var bubblePanel = FloatingPanel(size: BubbleStack.size)
    private lazy var catView = CatView(self)
    private lazy var stack = BubbleStack(frame: NSRect(origin: .zero, size: BubbleStack.size))
    private var state: PetState?
    private var shown = false, prepared = false

    // -------------------------------------------------------------- window

    func show(host: NSWindow?, pictures: URL?) {
        Look.folder = pictures
        self.host = host
        cat.become(Look.named(UserDefaults.standard.string(forKey: Pet.lookKey)))
        prepare()
        guard !shown else { return }
        shown = true
        moveHome()
        panel.alphaValue = 1
        panel.orderFrontRegardless()
        layoutBubbles()
        refreshVisibility()
        // Falls in as soon as the screen really shows the window.
        arriving = true
        welcome()
    }

    private var arriving = false

    private func welcome() {
        guard arriving, visible else { return }
        arriving = false
        cat.arrive()
    }

    func hide() {
        guard shown else { return }
        shown = false
        refreshVisibility()
        NSAnimationContext.runAnimationGroup({ context in
            context.duration = 0.16
            panel.animator().alphaValue = 0
            bubblePanel.animator().alphaValue = 0
        }, completionHandler: {
            guard !self.shown else { return }
            self.stack.show([], dismissLabel: "", act: { _ in })
            self.bubblePanel.orderOut(nil)
            self.panel.orderOut(nil)
            self.state = nil
        })
    }

    private func prepare() {
        guard !prepared else { return }
        prepared = true
        panel.contentView = catView
        panel.delegate = self
        bubblePanel.contentView = stack
        stack.onEmpty = { [weak self] in self?.bubblePanel.orderOut(nil) }
        cat.needsFrames = { [weak self] in self?.startClock() }
        cat.sleepChanged = { [weak self] in self?.watchPointer() }

        let center = NotificationCenter.default, workspace = NSWorkspace.shared.notificationCenter
        center.addObserver(self, selector: #selector(screensChanged), name: NSApplication.didChangeScreenParametersNotification, object: nil)
        center.addObserver(self, selector: #selector(hostMoved), name: NSWindow.didChangeScreenNotification, object: nil)
        workspace.addObserver(self, selector: #selector(motionChanged), name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil)
        workspace.addObserver(self, selector: #selector(screenSlept), name: NSWorkspace.screensDidSleepNotification, object: nil)
        workspace.addObserver(self, selector: #selector(screenWoke), name: NSWorkspace.screensDidWakeNotification, object: nil)
        motionChanged()
    }

    private var screenAsleep = false
    private var visible: Bool { shown && !screenAsleep && panel.occlusionState.contains(.visible) }

    private func refreshVisibility() {
        cat.setPaused(!visible)
        watchPointer()
        if !visible { stopClock() }
    }

    func windowDidChangeOcclusionState(_ notification: Notification) {
        refreshVisibility()
        welcome()
    }

    @objc private func screenSlept() { screenAsleep = true; refreshVisibility() }
    @objc private func screenWoke() { screenAsleep = false; refreshVisibility() }

    private var still = false

    @objc private func motionChanged() {
        still = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        stack.still = still
        cat.setStill(still)
        watchPointer()
    }

    // --------------------------------------------------------------- state

    func apply(_ next: PetState) {
        guard shown else { return }
        let before = state
        state = next
        let appearance = next.theme == "dark" ? NSAppearance(named: .darkAqua)
            : next.theme == "light" ? NSAppearance(named: .aqua) : nil
        bubblePanel.appearance = appearance

        stack.show(next.notices, dismissLabel: next.english ? "Dismiss" : "关闭") { [weak self] in self?.act($0) }
        layoutBubbles()
        catView.setAccessibilityLabel(cat.look.name(english: next.english))

        cat.setMood(next.mood)
        guard let before else { return }
        // A session keeps one bubble while its state changes, so news is a new tone too.
        let known = Dictionary(before.notices.map { ($0.id, $0.tone) }, uniquingKeysWith: { first, _ in first })
        let news = next.notices.filter { known[$0.id] != $0.tone }
        if news.contains(where: { $0.tone == .done }) {
            cat.celebrate()
        } else if before.mood == next.mood, news.contains(where: { known[$0.id] == nil || $0.tone == .attention }) {
            cat.perk()
        }
    }

    // --------------------------------------------------------------- clock

    private var link: AnyObject?
    private var lastFrame: CFTimeInterval = 0

    private func startClock() {
        guard link == nil else { return }
        lastFrame = CACurrentMediaTime()
        if #available(macOS 14.0, *) {
            let display = catView.displayLink(target: self, selector: #selector(frame))
            display.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: cat.pace, preferred: cat.pace)
            display.add(to: .main, forMode: .common)
            link = display
        } else {
            let timer = Timer(timeInterval: 1 / 60, target: self, selector: #selector(frame), userInfo: nil, repeats: true)
            RunLoop.main.add(timer, forMode: .common)
            link = timer
        }
    }

    private func stopClock() {
        if #available(macOS 14.0, *) { (link as? CADisplayLink)?.invalidate() }
        (link as? Timer)?.invalidate()
        link = nil
    }

    @objc private func frame() {
        let now = CACurrentMediaTime()
        let dt = CGFloat(min(now - lastFrame, 1 / 30))
        lastFrame = now
        if carrying, dt > 0 {
            let x = panel.frame.minX
            speed += ((x - lastX) / dt - speed) * min(1, dt * 14)
            lastX = x
            cat.carry(velocity: speed)
        }
        if !cat.advance(dt) { stopClock() }
    }

    // ------------------------------------------------------------- pointer

    private var monitors: [Any] = []
    private var lastLook: CFTimeInterval = 0, looking = false

    /// Follows the pointer only while there is someone awake to look at it.
    private func watchPointer() {
        let wanted = visible && !still && !cat.asleep
        guard wanted == monitors.isEmpty else { return }
        guard wanted else {
            monitors.forEach(NSEvent.removeMonitor)
            monitors = []
            return
        }
        if let monitor = NSEvent.addGlobalMonitorForEvents(matching: .mouseMoved, handler: { [weak self] _ in self?.look() }) {
            monitors.append(monitor)
        }
        if let monitor = NSEvent.addLocalMonitorForEvents(matching: .mouseMoved, handler: { [weak self] event in
            self?.look()
            return event
        }) { monitors.append(monitor) }
    }

    private func look() {
        let now = CACurrentMediaTime()
        guard now - lastLook > 1 / 30 else { return }
        lastLook = now
        let mouse = NSEvent.mouseLocation, origin = panel.frame.origin
        let place = CGPoint(x: mouse.x - origin.x, y: mouse.y - origin.y) - CatView.feet
        if (place - cat.look.face).length < 420 {
            looking = true
            cat.look(at: place)
        } else if looking {
            looking = false
            cat.look(at: nil)
        }
    }

    private var grab = CGPoint.zero, pressedAt = CGPoint.zero
    private var pressing = false, carrying = false
    private var lastX: CGFloat = 0, speed: CGFloat = 0

    func press(at place: CGPoint) {
        pressing = true
        pressedAt = NSEvent.mouseLocation
        grab = pressedAt - panel.frame.origin
        cat.press(at: place)
    }

    func drag() {
        guard pressing else { return }
        let mouse = NSEvent.mouseLocation
        if !carrying {
            guard (mouse - pressedAt).length > 3 else { return }
            carrying = true
            lastX = panel.frame.minX
            speed = 0
            cat.carry(velocity: 0)
        }
        panel.setFrameOrigin(mouse - grab)
        layoutBubbles()
    }

    func release(clicks: Int) {
        guard pressing else { return }
        pressing = false
        cat.release()
        if carrying {
            carrying = false
            settle()
        } else if clicks == 2 {
            act(PetAction(type: "app"))
        } else if clicks == 1, let waiting = state?.notices.first(where: { $0.tone == .attention }) {
            // It is waving about this one.
            act(PetAction(type: "open", id: waiting.id))
        }
    }

    // --------------------------------------------------------------- place

    private static let placeKey = "CCEMPetPlace"

    private var feet: CGPoint {
        get { panel.frame.origin + CatView.feet }
        set {
            panel.setFrameOrigin(newValue - CatView.feet)
            layoutBubbles()
        }
    }

    private static func number(_ screen: NSScreen) -> Int {
        (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.intValue ?? 0
    }

    private func clamped(_ feet: CGPoint, to screen: NSScreen) -> CGPoint {
        let area = screen.frame, top = screen.visibleFrame.maxY
        return CGPoint(x: clamp(feet.x, area.minX + cat.look.girth - 4, area.maxX - cat.look.girth), y: clamp(feet.y, area.minY + 4, top - cat.look.height))
    }

    /// Where the user put the cat, or the bottom right corner above the Dock on
    /// the screen that has the main window.
    private func moveHome() {
        if let place = UserDefaults.standard.dictionary(forKey: Pet.placeKey) as? [String: Double],
           let screen = NSScreen.screens.first(where: { Double(Pet.number($0)) == place["screen"] }),
           let right = place["right"], let bottom = place["bottom"] {
            feet = clamped(CGPoint(x: screen.frame.maxX - right, y: screen.frame.minY + bottom), to: screen)
            return
        }
        guard let screen = host?.screen ?? NSScreen.main else { return }
        let area = screen.visibleFrame
        feet = CGPoint(x: area.maxX - 104, y: area.minY + 14)
    }

    private var placed: Bool { UserDefaults.standard.object(forKey: Pet.placeKey) != nil }

    /// Back onto the screen if it was dropped over the edge, then remembered.
    private func settle() {
        let dropped = feet
        guard let screen = NSScreen.screens.first(where: { $0.frame.contains(dropped) }) ?? panel.screen ?? NSScreen.main
        else { return }
        let rest = clamped(dropped, to: screen)
        UserDefaults.standard.set([
            "screen": Double(Pet.number(screen)),
            "right": Double(screen.frame.maxX - rest.x),
            "bottom": Double(rest.y - screen.frame.minY),
        ], forKey: Pet.placeKey)
        glide(to: rest)
    }

    private func glide(to rest: CGPoint) {
        guard (rest - feet).length > 0.5, !still else {
            feet = rest
            return
        }
        NSAnimationContext.runAnimationGroup({ context in
            context.duration = 0.34
            context.timingFunction = CAMediaTimingFunction(controlPoints: 0.2, 0.9, 0.25, 1)
            let origin = rest - CatView.feet
            panel.animator().setFrame(NSRect(origin: origin, size: CatView.size), display: false)
        }, completionHandler: { self.layoutBubbles() })
    }

    @objc private func screensChanged() {
        guard shown, !carrying else { return }
        moveHome()
    }

    @objc private func hostMoved(_ notification: Notification) {
        guard shown, !carrying, !placed, let host, notification.object as? NSWindow === host else { return }
        moveHome()
    }

    private func layoutBubbles() {
        guard shown, let state, !state.notices.isEmpty else { return }
        let feet = feet
        let area = (panel.screen ?? NSScreen.main)?.frame ?? .zero
        let gap = cat.look.girth, reach = gap + BubbleView.size.width
        let left = feet.x - reach - 6 >= area.minX
        let edge = left ? feet.x - reach : feet.x + gap + 4
        let origin = CGPoint(
            x: edge - BubbleStack.margin,
            y: clamp(feet.y - BubbleStack.margin, area.minY - BubbleStack.margin, area.maxY - BubbleStack.size.height)
        )
        let flipped = stack.catOnRight != left
        stack.catOnRight = left
        bubblePanel.setFrameOrigin(origin)
        if !bubblePanel.isVisible {
            bubblePanel.alphaValue = 1
            bubblePanel.orderFrontRegardless()
            panel.addChildWindow(bubblePanel, ordered: .below)
        } else if flipped {
            stack.replayEntrance()
        }
    }

    // ---------------------------------------------------------------- menu

    func showMenu(_ event: NSEvent, in view: NSView) {
        NSMenu.popUpContextMenu(menu(), with: event, for: view)
    }

    func menu() -> NSMenu {
        let english = state?.english == true
        let menu = NSMenu()
        menu.autoenablesItems = false
        func add(_ title: String, _ action: Selector, enabled: Bool = true) {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
            item.target = self
            item.isEnabled = enabled
            menu.addItem(item)
        }
        add(english ? "Open CCEM" : "打开 CCEM", #selector(openApp))
        add(english ? "Back to the Corner" : "回到右下角", #selector(goHome), enabled: placed)
        menu.addItem(.separator())
        let looks = NSMenu()
        for look in Look.all {
            let item = NSMenuItem(title: look.name(english: english), action: #selector(pickLook), keyEquivalent: "")
            item.target = self
            item.representedObject = look.id
            item.state = look.id == cat.look.id ? .on : .off
            item.image = Pet.portrait(look)
            looks.addItem(item)
        }
        let change = NSMenuItem(title: english ? "Change Pet" : "换个宠物", action: nil, keyEquivalent: "")
        change.submenu = looks
        menu.addItem(change)
        menu.addItem(.separator())
        add(english ? "Hide Desktop Pet" : "隐藏桌面宠物", #selector(dismissCat))
        return menu
    }

    @objc private func openApp() { act(PetAction(type: "app")) }
    @objc private func dismissCat() { act(PetAction(type: "hide")) }

    private static let lookKey = "CCEMPetLook"

    @objc private func pickLook(_ item: NSMenuItem) {
        guard let id = item.representedObject as? String else { return }
        UserDefaults.standard.set(id, forKey: Pet.lookKey)
        cat.become(Look.named(id))
        layoutBubbles()
        catView.setAccessibilityLabel(cat.look.name(english: state?.english == true))
    }

    /// Head and shoulders for the menu, drawn when the menu asks for it.
    private static func portrait(_ look: Look) -> NSImage {
        let size = NSSize(width: 30, height: 30)
        return NSImage(size: size, flipped: false) { _ in
            guard let context = NSGraphicsContext.current?.cgContext else { return false }
            if look.build != nil {
                guard let sheet = look.sheet, let head = Puppet.portrait(sheet, face: look.face, height: look.height)
                else { return false }
                context.interpolationQuality = .high
                context.draw(head, in: CGRect(origin: .zero, size: size))
                return true
            }
            let tall: CGFloat = 98, scale = size.height / tall
            context.translateBy(x: size.width / 2, y: 1)
            context.scaleBy(x: scale, y: scale)
            Rig().root.render(in: context)
            return true
        }
    }

    @objc private func goHome() {
        UserDefaults.standard.removeObject(forKey: Pet.placeKey)
        let from = feet
        moveHome()
        let home = feet
        feet = from
        glide(to: home)
    }
}
