import AppKit

/// Everything about the cat that can move. Each part is a spring: behavior sets
/// targets, and whatever was going on before bends into the new motion.
enum Part: Int, CaseIterable {
    /// Rotation around the grip, for swinging while carried.
    case lean
    /// 0 is at rest, positive is flattened, negative is stretched.
    case squash
    case headX, headY, tilt
    /// Where the face points and where the eyes look, -1 to 1.
    case lookX, lookY, gazeX, gazeY
    /// 1 is the usual half-lidded look, 2 is wide awake.
    case lids
    case shut, joy, brow, gasp
    case fur
    case earLeft, earRight, fold
    case raiseLeft, raiseRight, chin, waveLeft
    /// The tip follows the middle a little later, like a whip.
    case tail, tailTip
}

struct Spring {
    var value: CGFloat = 0
    var velocity: CGFloat = 0
    var target: CGFloat = 0
    /// Undamped frequency, radians a second.
    var speed: CGFloat = 18
    /// 1 settles without passing the target.
    var damping: CGFloat = 0.8

    var settled: Bool { abs(target - value) < 0.002 && abs(velocity) < 0.02 }

    mutating func advance(_ dt: CGFloat) {
        if settled {
            value = target
            velocity = 0
            return
        }
        let steps = max(1, Int((dt * 240).rounded(.up)))
        let h = dt / CGFloat(steps)
        for _ in 0..<steps {
            velocity += (speed * speed * (target - value) - 2 * damping * speed * velocity) * h
            value += velocity * h
        }
    }
}

enum Ink {
    static let line = CGColor(srgbRed: 0.278, green: 0.114, blue: 0.031, alpha: 1)
    static let eye = CGColor(srgbRed: 0.180, green: 0.078, blue: 0.020, alpha: 1)
    static let coat = CGColor(srgbRed: 0.992, green: 0.749, blue: 0.271, alpha: 1)
    static let cream = CGColor(srgbRed: 0.992, green: 0.851, blue: 0.643, alpha: 1)
    static let orange = CGColor(srgbRed: 0.949, green: 0.518, blue: 0.192, alpha: 1)
    static let spark = CGColor(srgbRed: 0.988, green: 0.784, blue: 0.180, alpha: 1)
    static let heart = CGColor(srgbRed: 0.960, green: 0.420, blue: 0.360, alpha: 1)
    static let white = CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1)
}

/// Draws one pose of the cat. The origin is between the feet, y up.
final class Rig {
    let root = CALayer()
    private(set) var springs = [Spring](repeating: Spring(), count: Part.allCases.count)
    private var drawn: [CGFloat] = []
    /// Arms currently drawn over the head.
    private var raisedArms: Set<Int> = []

    private let head = CALayer(), tail = CALayer(), leftArm = CALayer(), rightArm = CALayer()
    private let tailFill = Rig.shape(Ink.coat), tailBand = Rig.shape(Ink.orange), tailLine = Rig.stroke(Art.line)
    private let bodyCoat = Rig.shape(Ink.coat), bodyLine = Rig.stroke(Art.line)
    private let arms = [ArmLayers(), ArmLayers()]
    private let earLines = [Rig.stroke(Art.line * 2, fill: Ink.line), Rig.stroke(Art.line * 2, fill: Ink.line)]
    private let ears = [Rig.shape(Ink.coat), Rig.shape(Ink.coat)]
    private let innerEars = [Rig.shape(Ink.orange), Rig.shape(Ink.orange)]
    private let headLine = Rig.stroke(Art.line * 2, fill: Ink.line), headFill = Rig.shape(Ink.coat)
    private let muzzle = Rig.shape(Ink.cream), chin = Rig.stroke(Art.line)
    private let whiskers = Rig.stroke(5.6), nose = Rig.shape(Ink.line), mouth = Rig.stroke(5.6)
    private let gasp = Rig.shape(Ink.eye)
    private let pupils = Rig.shape(Ink.eye), glints = Rig.shape(Ink.white)
    private let lidSkin = Rig.shape(Ink.coat), lids = Rig.stroke(6, color: Ink.eye)

    private struct ArmLayers {
        let fill = Rig.shape(Ink.coat), paw = Rig.shape(Ink.orange), line = Rig.stroke(Art.line)
    }

    private static func shape(_ fill: CGColor) -> CAShapeLayer {
        let layer = CAShapeLayer()
        layer.fillColor = fill
        return layer
    }

    private static func stroke(_ width: CGFloat, color: CGColor = Ink.line, fill: CGColor? = nil) -> CAShapeLayer {
        let layer = CAShapeLayer()
        layer.fillColor = fill
        layer.strokeColor = color
        layer.lineWidth = width * artScale
        layer.lineCap = .round
        layer.lineJoin = .round
        return layer
    }

    init() {
        let belly = Rig.shape(Ink.cream), feet = Rig.shape(Ink.orange)
        let corner = point(Art.belly.minX, Art.belly.maxY), far = point(Art.belly.maxX, Art.belly.minY)
        belly.path = CGPath(
            ellipseIn: CGRect(x: corner.x, y: corner.y, width: far.x - corner.x, height: far.y - corner.y),
            transform: nil
        )
        let both = CGMutablePath()
        both.addPath(Art.foot(right: false))
        both.addPath(Art.foot(right: true))
        feet.path = both

        for layer in [tailFill, tailBand, tailLine] { tail.addSublayer(layer) }
        for (arm, layers) in zip([leftArm, rightArm], arms) {
            for layer in [layers.fill, layers.paw, layers.line] { arm.addSublayer(layer) }
        }
        for layer in earLines + [headLine, headFill] + ears + innerEars + [
            muzzle, chin, whiskers, mouth, gasp, nose, pupils, glints, lidSkin, lids,
        ] { head.addSublayer(layer) }
        for layer in [tail, bodyCoat, belly, feet, bodyLine, rightArm, leftArm, head] { root.addSublayer(layer) }

        self[.lids] = 1
        self[.gazeX] = Rig.sideEye
        snap()
    }

    /// The cat's resting expression looks off to the side.
    static let sideEye: CGFloat = 0.85

    /// The target of a part. Reading it gives where the part is heading.
    subscript(part: Part) -> CGFloat {
        get { springs[part.rawValue].target }
        set { springs[part.rawValue].target = newValue }
    }

    func value(_ part: Part) -> CGFloat { springs[part.rawValue].value }
    func kick(_ part: Part, _ velocity: CGFloat) { springs[part.rawValue].velocity += velocity }

    func tune(_ part: Part, speed: CGFloat, damping: CGFloat) {
        springs[part.rawValue].speed = speed
        springs[part.rawValue].damping = damping
    }

    var settled: Bool { springs.allSatisfy(\.settled) }

    func advance(_ dt: CGFloat) {
        for index in springs.indices { springs[index].advance(dt) }
        draw()
    }

    /// Jumps to the targets, for reduced motion.
    func snap() {
        for index in springs.indices {
            springs[index].value = springs[index].target
            springs[index].velocity = 0
        }
        draw()
    }

    func setScale(_ scale: CGFloat) {
        func visit(_ layer: CALayer) {
            layer.contentsScale = scale
            layer.sublayers?.forEach(visit)
        }
        visit(root)
    }

    // ------------------------------------------------------------- drawing

    private func draw() {
        let now = springs.map(\.value)
        let first = drawn.isEmpty
        func moved(_ parts: Part...) -> Bool {
            first || parts.contains { abs(now[$0.rawValue] - drawn[$0.rawValue]) > 0.0004 }
        }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        if moved(.fur) { drawBody() }
        if moved(.fur, .tail, .tailTip) { drawTail() }
        if moved(.raiseLeft, .waveLeft, .chin, .fur) {
            drawArm(0, raise: value(.raiseLeft), wave: value(.waveLeft), chin: value(.chin), layer: leftArm)
        }
        if moved(.raiseRight, .fur) { drawArm(1, raise: value(.raiseRight), wave: 0, chin: 0, layer: rightArm) }
        if moved(.fur, .fold, .earLeft, .earRight, .lookX, .lookY) { drawEars() }
        if moved(.fur) { drawHead() }
        if moved(.lookX, .lookY, .gasp, .brow) { drawFace() }
        if moved(.lookX, .lookY, .gazeX, .gazeY, .lids, .shut, .joy, .brow) { drawEyes() }
        if moved(.headX, .headY, .tilt) {
            // Around the neck.
            let neck = point(305.5, 318)
            var transform = CATransform3DMakeTranslation(value(.headX) + neck.x, value(.headY) + neck.y, 0)
            transform = CATransform3DRotate(transform, value(.tilt), 0, 0, 1)
            head.transform = CATransform3DTranslate(transform, -neck.x, -neck.y, 0)
        }
        CATransaction.commit()
        drawn = now
    }

    private var fur: CGFloat { max(0, value(.fur)) }

    private func drawBody() {
        bodyCoat.path = Art.body.path(bristle: fur, outward: Rig.bodyOutward, height: 12)
        bodyLine.path = Art.body.path(bristle: fur, outward: Rig.bodyOutward, height: 12, range: Art.bodyRange)
    }

    private func drawTail() {
        let base = CGPoint(x: 372, y: 404)
        let puff = 1 + fur * 0.55
        let middle = value(.tail), tip = value(.tailTip)
        let curve = cubic(
            base,
            CGPoint(x: 402, y: 421).rotated(middle * 0.4, around: base),
            CGPoint(x: 441, y: 412).rotated(middle, around: base),
            CGPoint(x: 443, y: 377).rotated(tip, around: base)
        )
        func radius(_ t: CGFloat) -> CGFloat { mix(15.5, 14, t) * mix(1, puff, min(1, t * 2.2)) }
        let tube = Tube(curve, radius: radius, fur: 0.9)
        let path = tube.contour.path(bristle: fur, outward: 1, height: 17)
        tailFill.path = path
        tailLine.path = path
        tailBand.path = Tube({ curve($0 * 0.56) }, radius: { radius($0 * 0.56) }, roundness: 0.5).contour.path()
    }

    private func drawArm(_ side: Int, raise: CGFloat, wave: CGFloat, chin: CGFloat, layer: CALayer) {
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }
        // Down, up beside the cheek, and up to the chin.
        var shoulder = mix(p(239, 322), p(240, 340), raise)
        var elbow = mix(p(214, 338), p(207, 342), raise)
        var hand = mix(p(212.5, 365), p(214, 303), raise)
        shoulder = mix(shoulder, p(238, 336), chin)
        elbow = mix(elbow, p(263, 342), chin)
        hand = mix(hand, p(287, 299), chin)
        // The way up goes around the outside, not through the body.
        let swing = sin(.pi * clamp(raise, 0, 1)) * (1 - chin)
        hand = hand + CGPoint(x: -26, y: 0) * swing
        elbow = elbow + CGPoint(x: -12, y: 0) * swing
        hand = hand.rotated(wave * 0.42, around: elbow)

        let curve = quadratic(shoulder, elbow, hand)
        let tube = Tube(curve, radius: { _ in 16 }, fur: 0.25)
        let mirror: (CGPoint) -> CGPoint = side == 0 ? { $0 } : { CGPoint(x: 611 - $0.x, y: $0.y) }
        let contour = tube.contour.mapped(mirror)
        let outward: CGFloat = side == 0 ? 1 : -1
        arms[side].fill.path = contour.path(bristle: fur, outward: outward, height: 8)

        // No line where the arm joins the body: it ends at the armpit.
        let count = contour.points.count
        // The side that faces the body changes on the way up.
        let gap = Int(mix(mix(8, 1, clamp(raise, 0, 1)), 3, clamp(chin, 0, 1)).rounded())
        let start = Int(mix(mix(1, 8, clamp(raise, 0, 1)), 3, clamp(chin, 0, 1)).rounded())
        arms[side].line.path = contour.path(bristle: fur, outward: outward, height: 8, range: gap..<(count - 1 - start))

        let reach = (curve(1) - curve(0.94)).unit
        let paw = mirror(curve(1) + reach * 3)
        let center = point(paw.x, paw.y), size = 13.4 * artScale
        arms[side].paw.path = CGPath(
            ellipseIn: CGRect(x: center.x - size, y: center.y - size, width: size * 2, height: size * 2),
            transform: nil
        )
        let over = hand.y < 335
        if over != raisedArms.contains(side) {
            if over { raisedArms.insert(side) } else { raisedArms.remove(side) }
            over ? root.insertSublayer(layer, above: head) : root.insertSublayer(layer, below: head)
        }
    }

    private func drawEars() {
        let fold = value(.fold)
        let shift = CGPoint(x: -value(.lookX) * 2.4, y: value(.lookY) * 1.6)
        for side in 0..<2 {
            let turn = value(side == 0 ? .earLeft : .earRight)
            func place(_ up: Contour, _ down: Contour) -> Contour {
                var contour = up
                contour.points = up.points.indices.map { index in
                    let p = mix(up.points[index], down.points[index], fold)
                        .rotated(-turn, around: Art.earRoot) + shift
                    return side == 0 ? p : CGPoint(x: 611 - p.x + shift.x * 2, y: p.y)
                }
                return contour
            }
            let outline = place(Art.earUp, Art.earDown)
            let path = outline.path(bristle: fur, outward: side == 0 ? 1 : -1, height: 15)
            earLines[side].path = path
            ears[side].path = path
            innerEars[side].path = place(Art.innerEarUp, Art.innerEarDown).path()
        }
    }

    private static func outward(_ contour: Contour) -> CGFloat {
        // The sign that makes a shape larger.
        let grown = contour.offset(1).points.map(\.x), plain = contour.points.map(\.x)
        return (grown.max()! - grown.min()!) > (plain.max()! - plain.min()!) ? 1 : -1
    }

    private static let headOutward = outward(Art.head), bodyOutward = outward(Art.body)

    private func drawHead() {
        let path = Art.head.path(bristle: fur, outward: Rig.headOutward, height: 17)
        headLine.path = path
        headFill.path = path
        chin.path = Art.headLine.path(range: Art.chinRange)
    }

    /// The face slides over the head a little, near parts more than far ones,
    /// which reads as the head turning.
    private var faceShift: CGPoint { CGPoint(x: value(.lookX) * 7, y: -value(.lookY) * 5) }

    private func drawFace() {
        let shift = faceShift, near = shift * 1.35
        func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint { point(x + shift.x, y + shift.y) }
        func front(_ x: CGFloat, _ y: CGFloat) -> CGPoint { point(x + near.x, y + near.y) }

        let patch = CGMutablePath()
        patch.move(to: at(305.5, 230))
        patch.addCurve(to: at(275, 246), control1: at(290, 230), control2: at(284, 238))
        patch.addCurve(to: at(212, 284), control1: at(238, 249), control2: at(212, 262))
        // The lower edge stays on the chin line whichever way the face points.
        patch.addCurve(to: point(224 + shift.x * 0.3, 309), control1: at(212, 294), control2: at(215, 302))
        patch.addCurve(to: point(305.5, 323), control1: point(250, 319), control2: point(278, 323))
        patch.addCurve(to: point(387 + shift.x * 0.3, 309), control1: point(333, 323), control2: point(361, 319))
        patch.addCurve(to: at(399, 284), control1: at(396, 302), control2: at(399, 294))
        patch.addCurve(to: at(336, 246), control1: at(399, 262), control2: at(373, 249))
        patch.addCurve(to: at(305.5, 230), control1: at(327, 238), control2: at(321, 230))
        patch.closeSubpath()
        muzzle.path = patch

        let hairs = CGMutablePath()
        for sign: CGFloat in [-1, 1] {
            func hair(_ x: CGFloat, _ y: CGFloat) -> CGPoint { at(305.5 + sign * x, y) }
            hairs.move(to: hair(119, 247.5))
            hairs.addQuadCurve(to: hair(97.5, 248.2), control: hair(108, 244.5))
            hairs.move(to: hair(114.5, 264))
            hairs.addQuadCurve(to: hair(95.5, 259.6), control: hair(106, 260.5))
        }
        whiskers.path = hairs

        let button = CGMutablePath()
        button.move(to: front(298, 237))
        button.addCurve(to: front(313, 237), control1: front(302, 236), control2: front(309, 236))
        button.addCurve(to: front(314.5, 243), control1: front(317, 238), control2: front(316.5, 241))
        button.addCurve(to: front(296.5, 243), control1: front(309, 252), control2: front(302, 252))
        button.addCurve(to: front(298, 237), control1: front(294.5, 241), control2: front(294, 238))
        nose.path = button

        // From the smile to the pout, point by point.
        let cross = clamp(value(.brow), 0, 1), open = max(0, value(.gasp))
        let lips = CGMutablePath()
        lips.move(to: front(305.5, 247))
        let split = front(305.5, mix(253, 262, cross))
        lips.addLine(to: split)
        for sign: CGFloat in [-1, 1] {
            func lip(_ smile: CGPoint, _ pout: CGPoint) -> CGPoint {
                let p = mix(smile, pout, cross)
                return front(305.5 + sign * p.x, p.y)
            }
            lips.move(to: split)
            lips.addCurve(
                to: lip(CGPoint(x: 18.5, y: 257), CGPoint(x: 13, y: 269)),
                control1: lip(CGPoint(x: 3, y: 265), CGPoint(x: 4, y: 264)),
                control2: lip(CGPoint(x: 16, y: 267), CGPoint(x: 9, y: 266.5))
            )
        }
        mouth.path = lips
        mouth.opacity = open > 0.35 ? 0 : 1
        let center = front(305.5, 263), size = CGSize(width: 6.5 * artScale * open, height: 9 * artScale * open)
        gasp.path = CGPath(
            ellipseIn: CGRect(x: center.x - size.width, y: center.y - size.height, width: size.width * 2, height: size.height * 2),
            transform: nil
        )
    }

    private func drawEyes() {
        let shift = faceShift
        let closed = clamp(value(.shut), 0, 1.15), joy = clamp(value(.joy), 0, 1.15)
        let wide = value(.lids) - 1, brow = value(.brow)
        let hidden = clamp(max(closed, joy) * 1.7, 0, 1)
        let eyes = CGMutablePath(), shine = CGMutablePath(), skin = CGMutablePath(), lines = CGMutablePath()
        for sign: CGFloat in [-1, 1] {
            let x = 306.5 + sign * 62.3 + shift.x, y = 222 + shift.y
            func place(_ px: CGFloat, _ py: CGFloat) -> CGPoint { point(px, py) }

            let size = (1 - hidden) * (1 + max(0, wide) * 0.12 + max(0, brow) * 0.12)
            let pupilX = x + value(.gazeX) * 12.5, pupilY = y + 8.6 - value(.gazeY) * 3.5 - max(0, wide) * 3
            if size > 0.05 {
                eyes.addEllipse(in: Rig.box(place(pupilX, pupilY), 10.8 * size, 11.8 * size))
                let gleam = clamp((wide - 0.25) * 2, 0, 1)
                if gleam > 0 { shine.addEllipse(in: Rig.box(place(pupilX - 3.6, pupilY - 4), 3.4 * gleam, 3.4 * gleam)) }
            }

            // One curve does it all: level when half-lidded, sagging when shut,
            // arched when happy, slanted when cross.
            let level = y - wide * 13 * (1 - hidden) + joy * 13
            let bend = closed * (1 - clamp(joy, 0, 1)) * 32 - joy * 27 - max(0, wide) * 8 * (1 - hidden)
            let outer = level - brow * 8, inner = level + brow * 9
            let half: CGFloat = 25 - 5 * max(closed, joy)
            let left = place(x - half, sign < 0 ? outer : inner), right = place(x + half, sign < 0 ? inner : outer)
            let round = half * 0.42, middle = (outer + inner) / 2 + bend * 0.68
            let slant = (sign < 0 ? inner - outer : outer - inner) * 0.21
            let near = place(x - round, middle - slant), far = place(x + round, middle + slant)
            lines.move(to: left)
            lines.addCurve(to: right, control1: near, control2: far)

            // Skin above the lid covers the top of the eye.
            if hidden < 1 {
                skin.move(to: left)
                skin.addCurve(to: right, control1: near, control2: far)
                skin.addLine(to: place(x + half, min(outer, inner) - 22))
                skin.addLine(to: place(x - half, min(outer, inner) - 22))
                skin.closeSubpath()
            }
        }
        pupils.path = eyes
        glints.path = shine
        lidSkin.path = skin
        lids.path = lines
    }

    private static func box(_ center: CGPoint, _ rx: CGFloat, _ ry: CGFloat) -> CGRect {
        let w = rx * artScale, h = ry * artScale
        return CGRect(x: center.x - w, y: center.y - h, width: w * 2, height: h * 2)
    }
}
