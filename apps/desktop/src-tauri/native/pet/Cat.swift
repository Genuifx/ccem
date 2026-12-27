import AppKit

/// What the sessions ask of the cat, sent by pet_native.rs.
enum Mood: String, Decodable { case idle, thinking, working, attention, failed }

/// The cat's behavior: turns moods, the pointer and the passing of time into
/// targets for the rig. Between gestures nothing runs in this process; breathing
/// belongs to the window server.
final class Cat {
    let layer = CALayer()
    /// Asked for a frame clock when something starts to move.
    var needsFrames: () -> Void = {}
    /// Told when the cat falls asleep or wakes, since only an awake cat looks around.
    var sleepChanged: () -> Void = {}

    private var rig = Rig()
    private let ground = CALayer(), breath = CALayer(), effects = CALayer()
    private(set) var mood = Mood.idle
    private var still = false
    private var paused = true

    private enum Hold { case none, pressed, carried }
    private var hold = Hold.none
    private var grip = CGPoint.zero
    /// Height above the ground, and how fast it changes.
    private var height: CGFloat = 0, climb: CGFloat = 0
    private var hovered = false, bristled = false, petted = false
    private(set) var asleep = false
    private var glance: CGPoint?
    /// Lids and tilt of the current pose, which following the pointer adds to.
    private var restingLids: CGFloat = 1, restingTilt: CGFloat = 0
    /// In the middle of a routine that the pointer must not interrupt.
    private var performing = false

    private var script: [DispatchWorkItem] = []
    private var life: Timer?, doze: Timer?, purr: Timer?

    static let headCenter = CGPoint(x: 0, y: 62)

    init() {
        layer.addSublayer(ground)
        ground.addSublayer(breath)
        breath.addSublayer(rig.root)
        layer.addSublayer(effects)
        tune()
    }

    var look: Look { rig.look }

    /// Turns into another character with a hop and a puff.
    func become(_ look: Look) {
        guard look.id != rig.look.id else { return }
        let before = rig
        rig = Rig(look, after: before)
        rig.setScale(effects.contentsScale)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        breath.replaceSublayer(before.root, with: rig.root)
        CATransaction.commit()
        stayAwake()
        guard hold == .none, !still, !paused else { return }
        rig.kick(.squash, -5)
        rig.kick(.earLeft, 5)
        rig.kick(.earRight, -5)
        rig.kick(.tailTip, -3)
        climb = 130
        burst()
        move()
    }

    private func tune() {
        func set(_ parts: [Part], _ speed: CGFloat, _ damping: CGFloat) {
            for part in parts { rig.tune(part, speed: speed, damping: damping) }
        }
        set([.lean], 11, 0.28)
        set([.squash], 26, 0.36)
        set([.headX, .headY, .tilt], 15, 0.62)
        set([.lookX, .lookY], 13, 0.85)
        set([.gazeX, .gazeY], 24, 0.9)
        set([.lids, .brow, .gasp], 24, 0.75)
        set([.shut], 46, 0.95)
        set([.joy], 26, 0.8)
        set([.fur], 30, 0.42)
        set([.earLeft, .earRight], 32, 0.4)
        set([.fold], 14, 0.6)
        set([.raiseLeft, .raiseRight, .chin], 17, 0.62)
        set([.waveLeft], 22, 0.6)
        set([.tail], 10, 0.55)
        set([.tailTip], 7.5, 0.4)
    }

    func setScale(_ scale: CGFloat) {
        rig.setScale(scale)
        effects.contentsScale = scale
    }

    func setStill(_ value: Bool) {
        guard still != value else { return }
        still = value
        pose()
        breathe()
        live()
    }

    /// Nobody can see the cat: hidden, covered or on a sleeping screen.
    func setPaused(_ value: Bool) {
        guard paused != value else { return }
        paused = value
        if value {
            stopScript()
            life?.invalidate()
            doze?.invalidate()
            rig.snap()
            breath.removeAllAnimations()
        } else {
            pose()
            breathe()
            live()
            stayAwake()
        }
    }

    // -------------------------------------------------------------- frames

    /// Returns false once everything has come to rest.
    func advance(_ dt: CGFloat) -> Bool {
        if hold == .carried {
            let lift = 5 - height
            climb = lift * 14
            height += climb * dt
        } else if height > 0 || climb > 0 {
            climb -= 1500 * dt
            height += climb * dt
            if height <= 0 {
                height = 0
                rig.kick(.squash, min(4.6, -climb * 0.021))
                rig.kick(.tailTip, climb * 0.02)
                climb = 0
            }
        }
        rig.advance(dt)
        place()
        return !rig.settled || height > 0 || hold == .carried
    }

    private func place() {
        let squash = clamp(rig.value(.squash), -0.35, 0.35), lean = rig.value(.lean)
        var transform = CATransform3DMakeTranslation(0, height, 0)
        if abs(lean) > 0.0005 {
            transform = CATransform3DTranslate(transform, grip.x, grip.y, 0)
            transform = CATransform3DRotate(transform, lean, 0, 0, 1)
            transform = CATransform3DTranslate(transform, -grip.x, -grip.y, 0)
        }
        // Keeps its volume, more or less.
        transform = CATransform3DScale(transform, 1 + squash * 0.7, 1 - squash, 1)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        ground.transform = transform
        CATransaction.commit()
    }

    private func move() {
        if still || paused {
            rig.snap()
            height = 0
            climb = 0
            place()
        } else {
            needsFrames()
        }
    }

    private func breathe() {
        breath.removeAllAnimations()
        guard !still, !paused, hold != .carried else { return }
        let scale = CAKeyframeAnimation(keyPath: "transform")
        let deep: CGFloat = asleep ? 0.022 : 0.012
        scale.values = [
            CATransform3DIdentity,
            CATransform3DMakeScale(1 - deep * 0.35, 1 + deep, 1),
            CATransform3DIdentity,
        ]
        scale.keyTimes = [0, 0.45, 1]
        let ease = CAMediaTimingFunction(name: .easeInEaseOut)
        scale.timingFunctions = [ease, ease]
        scale.duration = asleep ? 4.6 : 3.2
        scale.repeatCount = .infinity
        slow(scale, 24)
        breath.add(scale, forKey: "breath")
    }

    // ---------------------------------------------------------------- moods

    func setMood(_ next: Mood) {
        guard mood != next else { return }
        let before = mood
        mood = next
        stayAwake()
        guard hold == .none, !bristled, !petted else { return }
        stopScript()
        pose()
        live()
        switch next {
        case .attention:
            perk()
            wave()
        case .failed:
            rig.kick(.squash, 2.2)
            rig.kick(.tilt, 1.2)
        case .thinking where before == .idle, .working where before == .idle:
            perk()
        default:
            break
        }
        move()
    }

    /// A session just finished.
    func celebrate() {
        stayAwake()
        guard hold == .none, !still, !paused else { return }
        stopScript()
        pose()
        performing = true
        rig[.squash] = 0.11
        rig[.lookX] = 0
        rig[.gazeX] = 0
        move()
        after(0.13) {
            self.rig[.squash] = 0
            self.rig.kick(.squash, -4)
            self.climb = 205
            self.rig[.joy] = 1
            self.rig[.raiseLeft] = 1
            self.rig[.raiseRight] = 1
            self.rig[.tail] = -0.25
            self.rig[.tailTip] = -0.4
            self.burst()
        }
        after(0.62) { self.climb = 120 }
        after(1.7) {
            self.rig[.raiseLeft] = 0
            self.rig[.raiseRight] = 0
        }
        after(2.4) {
            self.performing = false
            self.pose()
            self.live()
        }
    }

    /// Drops in from above.
    func arrive() {
        guard !still, !paused else { return }
        height = 34
        rig.kick(.squash, -1.5)
        rig.kick(.earLeft, 3)
        rig.kick(.earRight, -3)
        move()
    }

    /// Something new happened in a session.
    func perk() {
        stayAwake()
        guard hold == .none, !still, !paused else { return }
        rig.kick(.earLeft, 5)
        rig.kick(.earRight, -5)
        rig.kick(.headY, 26)
        rig.kick(.tailTip, -2.5)
        spark()
        move()
    }

    /// The posture for whatever is going on now.
    private func pose() {
        for part in Part.allCases { rig[part] = 0 }
        rig[.lids] = 1
        rig[.gazeX] = Rig.sideEye
        defer {
            restingLids = rig[.lids]
            restingTilt = rig[.tilt]
            follow()
            move()
        }

        if hold == .carried {
            rig[.lids] = 2
            rig[.gasp] = 1
            rig[.gazeX] = 0
            rig[.gazeY] = -0.6
            rig[.squash] = -0.1
            rig[.raiseLeft] = 0.42
            rig[.raiseRight] = 0.42
            rig[.earLeft] = 0.16
            rig[.earRight] = 0.16
            rig[.tail] = 0.35
            rig[.tailTip] = 0.8
            return
        }
        if petted {
            rig[.joy] = 1
            rig[.headY] = -1
            rig[.earLeft] = 0.14
            rig[.earRight] = 0.14
            rig[.tailTip] = -0.35
            return
        }
        if bristled {
            rig[.fur] = 1
            rig[.brow] = 1
            rig[.lids] = 1.15
            rig[.gazeX] = 0
            rig[.headY] = 1
            rig[.squash] = -0.03
            rig[.tail] = -0.22
            rig[.tailTip] = -0.5
            return
        }
        if asleep {
            rig[.shut] = 1
            rig[.headY] = -2.6
            rig[.tilt] = -0.07
            rig[.squash] = 0.05
            rig[.earLeft] = 0.1
            rig[.earRight] = 0.1
            rig[.tail] = 0.08
            rig[.tailTip] = 0.25
            return
        }
        switch mood {
        case .idle:
            break
        case .thinking:
            rig[.chin] = 1
            rig[.tilt] = 0.05
            rig[.gazeX] = 0.4
            rig[.gazeY] = 1
            rig[.lids] = 1.2
        case .working:
            rig[.lids] = 1.15
        case .attention:
            rig[.raiseLeft] = 1
            rig[.lids] = 1.6
            rig[.gazeX] = 0
            rig[.tilt] = -0.05
        case .failed:
            rig[.fold] = 1
            rig[.tail] = 0.12
            rig[.tailTip] = 0.42
            rig[.headY] = -1.6
            rig[.gazeY] = -0.8
        }
    }

    // ------------------------------------------------------- signs of life

    private func after(_ delay: TimeInterval, _ action: @escaping () -> Void) {
        let item = DispatchWorkItem { [weak self] in
            action()
            self?.move()
        }
        script.append(item)
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: item)
    }

    private func stopScript() {
        script.forEach { $0.cancel() }
        script = []
        performing = false
    }

    private func live() {
        life?.invalidate()
        guard !still, !paused else { return }
        let wait: TimeInterval
        switch mood {
        case _ where asleep: wait = .random(in: 5...8)
        case .attention: wait = .random(in: 3.5...5)
        case .thinking, .working: wait = .random(in: 1.8...4)
        default: wait = .random(in: 2.4...6)
        }
        let timer = Timer(timeInterval: wait, repeats: false) { [weak self] _ in
            self?.fidget()
            self?.live()
        }
        // Lets the system fold this into a wake-up it makes anyway.
        timer.tolerance = wait * 0.3
        RunLoop.main.add(timer, forMode: .common)
        life = timer
    }

    private func fidget() {
        guard hold == .none, !petted else { return }
        script.removeAll(where: \.isCancelled)
        if asleep {
            snore()
            if Int.random(in: 0..<4) == 0 {
                rig.kick(.earRight, 4)
                move()
            }
            return
        }
        guard !bristled else { return blink() }
        switch (mood, Int.random(in: 0..<10)) {
        case (.attention, 0..<7): wave()
        case (.thinking, 0..<3):
            // A new idea, or not.
            let side: CGFloat = Bool.random() ? 1 : -1
            if glance == nil { rig[.gazeX] = 0.7 * side }
            rig[.tilt] = 0.05 * side
            swish()
        case (.working, 0..<4): swish()
        case (.failed, 0..<2): rig.kick(.headY, -14)
        case (_, 7):
            rig.kick(.earLeft, 6)
        case (_, 8):
            rig.kick(.earRight, -6)
            after(0.16) { self.rig.kick(.earRight, -5) }
        case (_, 9): swish()
        default: blink()
        }
        move()
    }

    private func blink() {
        rig[.shut] = 1
        after(0.11) { self.rig[.shut] = 0 }
        if Int.random(in: 0..<5) == 0 {
            after(0.28) { self.rig[.shut] = 1 }
            after(0.39) { self.rig[.shut] = 0 }
        }
        move()
    }

    private func swish() {
        let rest = rig[.tail], tip = rig[.tailTip]
        rig[.tail] = rest - 0.2
        rig[.tailTip] = tip - 0.45
        after(0.42) {
            self.rig[.tail] = rest + 0.1
            self.rig[.tailTip] = tip + 0.25
        }
        after(0.9) {
            self.rig[.tail] = rest
            self.rig[.tailTip] = tip
        }
    }

    private func wave() {
        for step in 0..<3 {
            after(0.24 + Double(step) * 0.34) { self.rig[.waveLeft] = -1 }
            after(0.41 + Double(step) * 0.34) { self.rig[.waveLeft] = 0.55 }
        }
        after(1.3) { self.rig[.waveLeft] = 0 }
    }

    // --------------------------------------------------------------- sleep

    private static let dozesAfter: TimeInterval = 180

    /// Anything that concerns the cat puts off its nap.
    private func stayAwake() {
        doze?.invalidate()
        if asleep {
            asleep = false
            sleepChanged()
            life?.invalidate()
            pose()
            breathe()
            // Wakes with a stretch.
            rig.kick(.squash, -2.4)
            blink()
            live()
        }
        guard !paused else { return }
        let timer = Timer(timeInterval: Cat.dozesAfter, repeats: false) { [weak self] _ in self?.sleep() }
        timer.tolerance = 20
        RunLoop.main.add(timer, forMode: .common)
        doze = timer
    }

    func sleep() {
        guard mood == .idle, hold == .none, !hovered, !paused, !still else { return stayAwake() }
        asleep = true
        sleepChanged()
        stopScript()
        pose()
        breathe()
        live()
    }

    // ------------------------------------------------------------- pointer

    /// Where the pointer is relative to the feet, or nil when it is far away.
    func look(at place: CGPoint?) {
        glance = place
        guard !asleep, !petted, !performing, hold == .none else { return }
        if place == nil {
            rig[.lookX] = 0
            rig[.lookY] = 0
            rig[.gazeX] = mood == .idle || mood == .working ? Rig.sideEye : 0
            rig[.gazeY] = mood == .thinking ? 1 : 0
            rig[.lids] = restingLids
            rig[.tilt] = restingTilt
        }
        follow()
        move()
    }

    private func follow() {
        guard !asleep, !petted, hold != .carried, let place = glance else { return }
        let d = place - Cat.headCenter
        let x = CGFloat(tanh(Double(d.x / 130))), y = CGFloat(tanh(Double(d.y / 130)))
        rig[.gazeX] = x
        rig[.gazeY] = y
        rig[.lookX] = x * 0.9
        rig[.lookY] = y * 0.9
        rig[.lids] = restingLids + 0.12 + max(0, y) * 0.35
        rig[.tilt] = restingTilt - x * 0.03
    }

    func hover(_ inside: Bool) {
        guard hovered != inside else { return }
        hovered = inside
        guard hold == .none else { return }
        if inside {
            stayAwake()
            guard !petted else { return }
            bristled = true
            stopScript()
            pose()
            rig.kick(.squash, -1.6)
        } else {
            strokes = 0
            bristled = false
            // A petted cat stays blissful for a moment.
            if !petted { pose() }
        }
    }

    private var strokes: CGFloat = 0, heading: CGFloat = 0, lastStroke = Date.distantPast

    /// Moving back and forth over the head is petting, and wins the cat over.
    func stroke(_ dx: CGFloat, at place: CGPoint) {
        guard hovered, hold == .none, place.y > 34 else { return }
        let now = Date()
        if now.timeIntervalSince(lastStroke) > 0.7 { strokes = 0 }
        lastStroke = now
        if dx * heading < 0 { strokes += 1 }
        if abs(dx) > 0.5 { heading = dx }
        if !petted, strokes >= 3 {
            petted = true
            bristled = false
            stopScript()
            pose()
            love()
            purr?.invalidate()
            let timer = Timer(timeInterval: 0.75, repeats: true) { [weak self] _ in self?.keepPurring() }
            RunLoop.main.add(timer, forMode: .common)
            purr = timer
        }
        if petted {
            // Pushes its head into the hand.
            rig[.headX] = clamp(place.x / 12, -2.6, 2.6)
            rig[.tilt] = clamp(-place.x / 260, -0.13, 0.13)
            move()
        }
    }

    private func keepPurring() {
        if Date().timeIntervalSince(lastStroke) < 0.9 {
            rig.kick(.squash, 0.5)
            love()
            move()
        } else {
            calmDown()
        }
    }

    private func calmDown() {
        purr?.invalidate()
        purr = nil
        petted = false
        strokes = 0
        if hold == .none { pose() }
    }

    func press(at place: CGPoint) {
        stayAwake()
        stopScript()
        hold = .pressed
        grip = place
        rig[.squash] = 0.1
        move()
    }

    /// `velocity` is the hand's, in points a second.
    func carry(velocity: CGFloat) {
        if hold != .carried {
            hold = .carried
            bristled = false
            if petted { calmDown() }
            breathe()
            pose()
            rig.kick(.squash, -2)
        }
        // Trails behind the hand like a pendulum.
        rig[.lean] = clamp(-velocity / 1500, -0.5, 0.5)
        rig[.tail] = 0.35 + clamp(velocity / 2200, -0.3, 0.3)
        move()
    }

    /// Returns true when it was a click rather than a carry.
    @discardableResult func release() -> Bool {
        let clicked = hold == .pressed
        hold = .none
        bristled = hovered && !petted && clicked
        pose()
        if clicked {
            rig.kick(.squash, -3.4)
            rig.kick(.tailTip, -3)
        } else {
            breathe()
            live()
        }
        return clicked
    }

    // ------------------------------------------------------------- effects

    private func slow(_ animation: CAAnimation, _ rate: Float) {
        if #available(macOS 12.0, *) {
            animation.preferredFrameRateRange = CAFrameRateRange(minimum: 8, maximum: 30, preferred: rate)
        }
    }

    /// A one-shot layer that removes itself.
    private func emit(_ shape: CAShapeLayer, at place: CGPoint, for duration: TimeInterval, _ animations: [CAAnimation]) {
        guard !still, !paused else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        CATransaction.setCompletionBlock { shape.removeFromSuperlayer() }
        shape.contentsScale = effects.contentsScale
        shape.position = place
        shape.opacity = 0
        let group = CAAnimationGroup()
        group.animations = animations
        group.duration = duration
        group.timingFunction = CAMediaTimingFunction(name: .easeOut)
        effects.addSublayer(shape)
        shape.add(group, forKey: "life")
        CATransaction.commit()
    }

    private func track(_ key: String, _ values: [Any], _ times: [NSNumber]? = nil) -> CAKeyframeAnimation {
        let animation = CAKeyframeAnimation(keyPath: key)
        animation.values = values
        animation.keyTimes = times
        return animation
    }

    /// Three strokes beside the ear.
    private func spark() {
        for (angle, x, y) in [(CGFloat(1.0), CGFloat(34), CGFloat(97)), (0.5, 39, 92), (-0.05, 41, 85)] {
            let along = CGPoint(x: cos(angle), y: sin(angle))
            let path = CGMutablePath()
            path.move(to: .zero)
            path.addLine(to: along * 6.5)
            for (color, width) in [(rig.look.line, CGFloat(4.6)), (Ink.spark, 2.8)] {
                let shape = CAShapeLayer()
                shape.path = path
                shape.strokeColor = color
                shape.lineWidth = width
                shape.lineCap = .round
                shape.fillColor = nil
                let start = CGPoint(x: x, y: y)
                emit(shape, at: start, for: 0.7, [
                    track("strokeEnd", [0, 1, 1], [0, 0.3, 1]),
                    track("strokeStart", [0, 0, 1], [0, 0.45, 1]),
                    track("opacity", [1, 1, 0], [0, 0.8, 1]),
                    track("position", [start, start + along * 5]),
                ])
            }
        }
    }

    private func burst() {
        for index in 0..<8 {
            let angle = CGFloat(index) / 8 * 2 * .pi + .random(in: -0.2...0.2)
            let shape = CAShapeLayer()
            shape.path = CGPath(ellipseIn: CGRect(x: -2.6, y: -2.6, width: 5.2, height: 5.2), transform: nil)
            shape.fillColor = rig.look.confetti[index % 3]
            shape.strokeColor = rig.look.line
            shape.lineWidth = 1.1
            let start = CGPoint(x: cos(angle) * 30, y: 72 + sin(angle) * 26)
            let end = CGPoint(x: cos(angle) * 58, y: 76 + sin(angle) * 48)
            emit(shape, at: start, for: 0.75, [
                track("position", [start, end, end + CGPoint(x: 0, y: -7)], [0, 0.6, 1]),
                track("transform.scale", [0.2, 1.1, 0], [0, 0.35, 1]),
                track("opacity", [0, 1, 1, 0], [0, 0.12, 0.7, 1]),
            ])
        }
    }

    private func love() {
        let shape = CAShapeLayer()
        shape.path = Art.heart
        shape.fillColor = Ink.heart
        shape.strokeColor = rig.look.line
        shape.lineWidth = 1.4
        shape.lineJoin = .round
        let start = CGPoint(x: .random(in: -26...26), y: 100), drift = CGFloat.random(in: -7...7)
        emit(shape, at: start, for: 1.2, [
            track("position", [start, start + CGPoint(x: drift, y: 16), start + CGPoint(x: drift * 0.4, y: 32)]),
            track("transform.scale", [0.2, 1.15, 0.95, 0.8], [0, 0.22, 0.5, 1]),
            track("opacity", [0, 1, 1, 0], [0, 0.15, 0.6, 1]),
        ])
    }

    private func snore() {
        for index in 0..<2 {
            for (color, width) in [(Ink.white, CGFloat(4.4)), (rig.look.line, 2)] {
                let shape = CAShapeLayer()
                shape.path = Art.snore
                shape.strokeColor = color
                shape.lineWidth = width
                shape.lineCap = .round
                shape.lineJoin = .round
                shape.fillColor = nil
                let start = CGPoint(x: 30 + CGFloat(index) * 5, y: 86 + CGFloat(index) * 8)
                let drift = track("position", [start, start + CGPoint(x: 9, y: 12), start + CGPoint(x: 6, y: 25)])
                let grow = track("transform.scale", [0.4, 0.9 + CGFloat(index) * 0.25])
                let fade = track("opacity", [0, 0, 1, 1, 0], [0, NSNumber(value: Double(index) * 0.2), 0.45, 0.7, 1])
                emit(shape, at: start, for: 2.6, [drift, grow, fade])
            }
        }
    }
}
