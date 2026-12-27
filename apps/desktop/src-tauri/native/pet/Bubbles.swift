import AppKit

enum Tone: String, Decodable { case running, done, attention, failed, interrupted }

struct Notice: Decodable, Equatable {
    var id: String
    var title: String
    var message: String
    var tone: Tone
}

/// The bubbles float over any wallpaper, so they are opaque with a drawn edge.
private struct BubbleColors {
    let fill, hover, edge, control: NSColor
    let title, message: NSColor

    static func hex(_ value: Int, _ alpha: CGFloat = 1) -> NSColor {
        NSColor(
            srgbRed: CGFloat(value >> 16 & 255) / 255, green: CGFloat(value >> 8 & 255) / 255,
            blue: CGFloat(value & 255) / 255, alpha: alpha
        )
    }

    static let dark = BubbleColors(
        fill: hex(0x1D1D20), hover: hex(0x27272B), edge: hex(0xFFFFFF, 0.16), control: hex(0xFFFFFF, 0.12),
        title: hex(0xFFFFFF, 0.94), message: hex(0xFFFFFF, 0.64)
    )
    static let light = BubbleColors(
        fill: hex(0xFFFFFF), hover: hex(0xF5F5F4), edge: hex(0x1C1917, 0.16), control: hex(0x1C1917, 0.08),
        title: hex(0x1C1917), message: hex(0x57534E)
    )

    static func tone(_ tone: Tone, dark: Bool) -> NSColor {
        switch tone {
        case .running: return hex(dark ? 0x60A5FA : 0x2563EB)
        case .attention: return hex(dark ? 0xFBBF24 : 0xB45309)
        case .failed: return hex(dark ? 0xF87171 : 0xDC2626)
        case .interrupted: return hex(dark ? 0xA1A1AA : 0x71717A)
        case .done: return hex(dark ? 0x34D399 : 0x047857)
        }
    }
}

/// A 14 pt status mark drawn with strokes, so a tick can draw itself.
private final class StatusMark: CALayer {
    private let ring = CAShapeLayer(), sign = CAShapeLayer()

    override init() {
        super.init()
        bounds = CGRect(x: 0, y: 0, width: 14, height: 14)
        for shape in [ring, sign] {
            shape.frame = bounds
            shape.fillColor = nil
            shape.lineWidth = 1.5
            shape.lineCap = .round
            shape.lineJoin = .round
            addSublayer(shape)
        }
    }

    override init(layer: Any) { super.init(layer: layer) }
    required init?(coder: NSCoder) { nil }

    func show(_ tone: Tone, color: CGColor, scale: CGFloat, animated: Bool) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        ring.removeAllAnimations()
        sign.removeAllAnimations()
        for shape in [ring, sign] {
            shape.contentsScale = scale
            shape.strokeColor = color
        }
        ring.fillColor = nil
        ring.path = CGPath(ellipseIn: CGRect(x: 1.25, y: 1.25, width: 11.5, height: 11.5), transform: nil)
        let path = CGMutablePath()
        func line(_ points: (CGFloat, CGFloat)...) {
            path.move(to: CGPoint(x: points[0].0, y: points[0].1))
            for p in points.dropFirst() { path.addLine(to: CGPoint(x: p.0, y: p.1)) }
        }
        switch tone {
        case .running:
            ring.path = CGPath(ellipseIn: CGRect(x: 3, y: 3, width: 8, height: 8), transform: nil)
            ring.fillColor = color
            ring.strokeColor = nil
            if animated {
                let pulse = CABasicAnimation(keyPath: "opacity")
                pulse.fromValue = 1
                pulse.toValue = 0.4
                pulse.duration = 1
                pulse.autoreverses = true
                pulse.repeatCount = .infinity
                pulse.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
                if #available(macOS 12.0, *) {
                    pulse.preferredFrameRateRange = CAFrameRateRange(minimum: 8, maximum: 20, preferred: 15)
                }
                ring.add(pulse, forKey: "pulse")
            }
        case .done: line((4.3, 7), (6.3, 5), (9.8, 9))
        case .attention: line((7, 9.9), (7, 6.6)); line((7, 4.2), (7, 4.15))
        case .failed: line((5, 5), (9, 9)); line((5, 9), (9, 5))
        case .interrupted: line((5.6, 5), (5.6, 9)); line((8.4, 5), (8.4, 9))
        }
        sign.path = path
        if animated, tone != .running {
            let write = CABasicAnimation(keyPath: "strokeEnd")
            write.fromValue = 0
            write.duration = 0.32
            write.beginTime = CACurrentMediaTime() + 0.12
            write.fillMode = .backwards
            write.timingFunction = CAMediaTimingFunction(name: .easeOut)
            sign.add(write, forKey: "write")
        }
        CATransaction.commit()
    }
}

final class BubbleView: NSView {
    static let size = NSSize(width: 212, height: 44)

    private(set) var notice: Notice
    var still = false
    private let onOpen: () -> Void, onDismiss: () -> Void
    private let surface = CALayer(), mark = StatusMark(), closer = CAShapeLayer(), closerBack = CALayer()
    private let title = NSTextField(labelWithString: ""), message = NSTextField(labelWithString: "")
    private var hovered = false, overCloser = false, pressed = false
    var leaving = false

    init(_ notice: Notice, dismissLabel: String, still: Bool, onOpen: @escaping () -> Void, onDismiss: @escaping () -> Void) {
        self.notice = notice
        self.still = still
        self.onOpen = onOpen
        self.onDismiss = onDismiss
        super.init(frame: NSRect(origin: .zero, size: BubbleView.size))
        wantsLayer = true
        surface.frame = bounds
        surface.cornerRadius = 13
        surface.borderWidth = 1
        if #available(macOS 10.15, *) { surface.cornerCurve = .continuous }
        layer?.addSublayer(surface)
        mark.position = CGPoint(x: 18, y: 22)
        surface.addSublayer(mark)
        closerBack.frame = CGRect(x: 184, y: 12, width: 20, height: 20)
        closerBack.cornerRadius = 10
        closerBack.opacity = 0
        let cross = CGMutablePath()
        cross.move(to: CGPoint(x: 7, y: 7)); cross.addLine(to: CGPoint(x: 13, y: 13))
        cross.move(to: CGPoint(x: 7, y: 13)); cross.addLine(to: CGPoint(x: 13, y: 7))
        closer.path = cross
        closer.lineWidth = 1.5
        closer.lineCap = .round
        closerBack.addSublayer(closer)
        surface.addSublayer(closerBack)
        title.font = .systemFont(ofSize: 12, weight: .semibold)
        message.font = .systemFont(ofSize: 11)
        for label in [title, message] {
            label.lineBreakMode = .byTruncatingTail
            label.cell?.truncatesLastVisibleLine = true
            label.wantsLayer = true
            addSubview(label)
        }
        setAccessibilityElement(true)
        setAccessibilityRole(.button)
        setAccessibilityCustomActions([NSAccessibilityCustomAction(name: dismissLabel) { [weak self] in
            self?.onDismiss()
            return true
        }])
        layoutLabels()
        fill()
        colorize(animated: true)
    }

    required init?(coder: NSCoder) { nil }

    func update(_ next: Notice) {
        guard next != notice else { return }
        let toneChanged = next.tone != notice.tone
        if !still, next.message != notice.message, let layer = message.layer {
            // New words fade in over the old ones.
            let fade = CATransition()
            fade.duration = 0.22
            layer.add(fade, forKey: "words")
        }
        notice = next
        fill()
        if toneChanged { colorize(animated: true) }
    }

    private func fill() {
        title.stringValue = notice.title
        message.stringValue = notice.message
        setAccessibilityLabel("\(notice.title), \(notice.message)")
    }

    private func layoutLabels() {
        let width = bounds.width - 34 - (hovered ? 32 : 12)
        title.frame = NSRect(x: 32, y: 21, width: width, height: 16)
        message.frame = NSRect(x: 32, y: 6, width: width, height: 15)
    }

    private func colorize(animated: Bool = false) {
        let dark = effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
        let colors = dark ? BubbleColors.dark : .light
        let tone = BubbleColors.tone(notice.tone, dark: dark)
        title.textColor = colors.title
        message.textColor = colors.message
        CATransaction.begin()
        CATransaction.setAnimationDuration(0.15)
        surface.backgroundColor = (hovered ? colors.hover : colors.fill).cgColor
        // Only a bubble that waits for the user gets a colored edge.
        surface.borderColor = (notice.tone == .attention ? tone : colors.edge).cgColor
        closerBack.opacity = hovered ? 1 : 0
        closerBack.backgroundColor = overCloser ? colors.control.cgColor : nil
        closer.strokeColor = (overCloser ? colors.title : colors.message).cgColor
        CATransaction.commit()
        if animated { mark.show(notice.tone, color: tone.cgColor, scale: scale, animated: !still) }
    }

    private var scale: CGFloat { window?.backingScaleFactor ?? 2 }

    override func viewDidChangeEffectiveAppearance() { colorize(animated: true) }

    override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        for layer in [surface, closerBack, closer] { layer.contentsScale = scale }
        colorize(animated: true)
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        trackingAreas.forEach(removeTrackingArea)
        addTrackingArea(NSTrackingArea(
            rect: .zero, options: [.mouseEnteredAndExited, .mouseMoved, .activeAlways, .inVisibleRect], owner: self
        ))
    }

    private func setHover(_ inside: Bool, closer over: Bool) {
        guard inside != hovered || over != overCloser else { return }
        hovered = inside
        overCloser = over
        layoutLabels()
        colorize()
    }

    private func overCloser(_ event: NSEvent) -> Bool {
        closerBack.frame.insetBy(dx: -4, dy: -8).contains(convert(event.locationInWindow, from: nil))
    }

    override func mouseEntered(with event: NSEvent) { setHover(!leaving, closer: overCloser(event)) }
    override func mouseMoved(with event: NSEvent) { setHover(!leaving, closer: overCloser(event)) }
    override func mouseExited(with event: NSEvent) { setHover(false, closer: false) }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { !leaving && frame.contains(point) ? self : nil }

    override func mouseDown(with event: NSEvent) { press(true) }

    override func mouseDragged(with event: NSEvent) {
        press(bounds.contains(convert(event.locationInWindow, from: nil)))
    }

    override func mouseUp(with event: NSEvent) {
        press(false)
        guard bounds.contains(convert(event.locationInWindow, from: nil)) else { return }
        overCloser(event) ? onDismiss() : onOpen()
    }

    override func accessibilityPerformPress() -> Bool {
        onOpen()
        return true
    }

    private func press(_ down: Bool) {
        guard pressed != down else { return }
        pressed = down
        CATransaction.begin()
        CATransaction.setAnimationDuration(0.12)
        surface.transform = down ? CATransform3DMakeScale(0.975, 0.975, 1) : CATransform3DIdentity
        CATransaction.commit()
    }
}

/// Up to three bubbles beside the cat's head.
final class BubbleStack: NSView {
    static let margin: CGFloat = 14, gap: CGFloat = 6
    static let limit = 3
    static let size = NSSize(
        width: BubbleView.size.width + margin * 2,
        height: CGFloat(limit) * BubbleView.size.height + CGFloat(limit - 1) * gap + margin * 2
    )

    private var bubbles: [BubbleView] = []
    var still = false
    /// Which way the cat is: bubbles come out of it and go back to it.
    var catOnRight = true
    var onEmpty: () -> Void = {}

    func show(_ notices: [Notice], dismissLabel: String, act: @escaping (PetAction) -> Void) {
        for bubble in bubbles where !notices.contains(where: { $0.id == bubble.notice.id }) { leave(bubble) }
        let shown = Dictionary(bubbles.map { ($0.notice.id, $0) }, uniquingKeysWith: { first, _ in first })
        let height = CGFloat(notices.count) * (BubbleView.size.height + BubbleStack.gap) - BubbleStack.gap
        // One bubble is level with the face; more grow around it, never below the feet.
        var top = BubbleStack.margin + max(height, 74 + height / 2)
        top = min(top, bounds.height - BubbleStack.margin)
        bubbles = notices.enumerated().map { index, notice in
            let y = top - CGFloat(index + 1) * BubbleView.size.height - CGFloat(index) * BubbleStack.gap
            let origin = NSPoint(x: BubbleStack.margin, y: y)
            if let bubble = shown[notice.id] {
                bubble.update(notice)
                slide(bubble, to: origin)
                return bubble
            }
            let bubble = BubbleView(
                notice, dismissLabel: dismissLabel, still: still,
                onOpen: { act(PetAction(type: "open", id: notice.id)) },
                onDismiss: { act(PetAction(type: "dismiss", id: notice.id)) }
            )
            bubble.setFrameOrigin(origin)
            addSubview(bubble)
            enter(bubble, delay: Double(index) * 0.05)
            return bubble
        }
        if notices.isEmpty, subviews.isEmpty { onEmpty() }
    }

    func replayEntrance() {
        for (index, bubble) in bubbles.enumerated() { enter(bubble, delay: Double(index) * 0.03) }
    }

    /// Small and close to the cat.
    private var tucked: CATransform3D {
        let size = BubbleView.size, edge = catOnRight ? size.width : 0
        var transform = CATransform3DMakeTranslation(edge, size.height / 2, 0)
        transform = CATransform3DScale(transform, 0.72, 0.72, 1)
        return CATransform3DTranslate(transform, -edge + (catOnRight ? 14 : -14), -size.height / 2, 0)
    }

    private func spring(_ key: String, from: Any?, to: Any?) -> CASpringAnimation {
        let animation = CASpringAnimation(keyPath: key)
        animation.mass = 1
        animation.stiffness = 340
        animation.damping = 25
        animation.fromValue = from
        animation.toValue = to
        animation.duration = animation.settlingDuration
        return animation
    }

    private func enter(_ bubble: BubbleView, delay: TimeInterval) {
        guard !still, let layer = bubble.layer else { return }
        let start = layer.convertTime(CACurrentMediaTime(), from: nil) + delay
        let grow = spring("transform", from: tucked, to: CATransform3DIdentity)
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = 0
        fade.toValue = 1
        fade.duration = 0.14
        for animation in [grow, fade] {
            animation.beginTime = start
            animation.fillMode = .backwards
            layer.add(animation, forKey: animation.keyPath)
        }
    }

    private func slide(_ bubble: BubbleView, to origin: NSPoint) {
        let offset = bubble.frame.minY - origin.y
        guard offset != 0 else { return }
        bubble.setFrameOrigin(origin)
        guard !still, let layer = bubble.layer else { return }
        let move = spring("position.y", from: offset, to: 0)
        move.isAdditive = true
        layer.add(move, forKey: nil)
    }

    private func leave(_ bubble: BubbleView) {
        bubble.leaving = true
        let gone = { [weak self, weak bubble] in
            bubble?.removeFromSuperview()
            if let self, self.subviews.isEmpty { self.onEmpty() }
        }
        guard !still, let layer = bubble.layer else { return gone() }
        CATransaction.begin()
        CATransaction.setCompletionBlock(gone)
        let shrink = CABasicAnimation(keyPath: "transform"), fade = CABasicAnimation(keyPath: "opacity")
        shrink.toValue = tucked
        fade.toValue = 0
        for animation in [shrink, fade] {
            animation.duration = 0.18
            animation.timingFunction = CAMediaTimingFunction(name: .easeIn)
            animation.fillMode = .forwards
            animation.isRemovedOnCompletion = false
            layer.add(animation, forKey: animation.keyPath)
        }
        CATransaction.commit()
    }
}
