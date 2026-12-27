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

/// Colors that are the same for every look.
enum Ink {
    static let spark = ink(0xfcc82e)
    static let heart = ink(0xf56b5c)
    static let white = ink(0xffffff)
}

/// Draws one pose of a look. The origin is between the feet, y up.
final class Rig {
    let look: Look
    let root = CALayer()
    private(set) var springs = [Spring](repeating: Spring(), count: Part.allCases.count)
    private var drawn: [CGFloat] = []
    /// Arms currently drawn over the head.
    private var raisedArms: Set<Int> = []

    private let head = CALayer(), tail = CALayer(), leftArm = CALayer(), rightArm = CALayer()
    private let tailFill: CAShapeLayer, tailBand: CAShapeLayer, tailLine: CAShapeLayer
    private let bodyCoat: CAShapeLayer, bodyLine: CAShapeLayer
    private let bodyMask = CAShapeLayer(), headMask = CAShapeLayer()
    private let arms: [ArmLayers]
    private let earLines: [CAShapeLayer], ears: [CAShapeLayer], innerEars: [CAShapeLayer]
    private let headLine: CAShapeLayer, headFill: CAShapeLayer, faceMarks = CALayer()
    private let muzzle: CAShapeLayer, chin: CAShapeLayer
    private let whiskers: CAShapeLayer, nose: CAShapeLayer, mouth: CAShapeLayer, gasp: CAShapeLayer
    private let irises: CAShapeLayer, pupils: CAShapeLayer, glints = Rig.shape(Ink.white)
    private let lidSkin: CAShapeLayer, lids: CAShapeLayer
    /// The whale girl's fringe, its edge, her cheeks and what she spouts.
    private let fringe: CAShapeLayer, fringeLine: CAShapeLayer, blush = Rig.shape(ink(0xffada9))
    private let spout: CAShapeLayer

    private struct ArmLayers {
        let fill: CAShapeLayer, stripes: CAShapeLayer, paw: CAShapeLayer, line: CAShapeLayer
    }

    private static func shape(_ fill: CGColor?) -> CAShapeLayer {
        let layer = CAShapeLayer()
        layer.fillColor = fill
        return layer
    }

    private static func stroke(_ width: CGFloat, _ color: CGColor, fill: CGColor? = nil) -> CAShapeLayer {
        let layer = CAShapeLayer()
        layer.fillColor = fill
        layer.strokeColor = color
        layer.lineWidth = width * artScale
        layer.lineCap = .round
        layer.lineJoin = .round
        return layer
    }

    /// Markings, cut off at the edge of what they are on.
    private static func add(_ marks: [Look.Mark], to layer: CALayer, mask: CAShapeLayer) {
        guard !marks.isEmpty else { return }
        for mark in marks {
            let shape = mark.line.map { Rig.stroke(5, $0, fill: mark.color) } ?? Rig.shape(mark.color)
            shape.path = mark.path
            layer.addSublayer(shape)
        }
        layer.mask = mask
    }

    /// Takes over the movement of `other`, for changing looks in mid-air.
    init(_ look: Look = .golden, after other: Rig? = nil) {
        self.look = look
        let line = look.line, arm = look.arm ?? look.coat, ear = look.ear ?? look.coat
        tailFill = Rig.shape(look.tail ?? look.coat)
        tailBand = Rig.shape(look.band)
        tailLine = Rig.stroke(look.whale ? Art.line * 2 : Art.line, line)
        bodyCoat = Rig.shape(arm)
        bodyLine = Rig.stroke(Art.line, line)
        arms = (0..<2).map { _ in
            ArmLayers(fill: Rig.shape(arm), stripes: Rig.shape(look.stripe), paw: Rig.shape(look.paw), line: Rig.stroke(Art.line, line))
        }
        earLines = (0..<2).map { _ in
            look.whale ? Rig.stroke(Art.line, line) : Rig.stroke(Art.line * 2, line, fill: line)
        }
        ears = (0..<2).map { _ in Rig.shape(ear) }
        innerEars = (0..<2).map { _ in Rig.shape(look.innerEar) }
        headLine = Rig.stroke(Art.line * 2, line, fill: line)
        headFill = Rig.shape(look.coat)
        muzzle = Rig.shape(look.whale ? look.skin : look.muzzle)
        chin = Rig.stroke(Art.line, line)
        whiskers = Rig.stroke(5.6, line)
        nose = Rig.shape(look.nose ?? line)
        mouth = Rig.stroke(5.6, line)
        gasp = Rig.shape(look.eye)
        irises = Rig.shape(look.iris?.color)
        pupils = Rig.shape(look.eye)
        lidSkin = Rig.shape(look.skin ?? look.coat)
        lids = Rig.stroke(6, look.eye)
        fringe = Rig.shape(look.coat)
        fringeLine = Rig.stroke(6.4, line)
        spout = Rig.stroke(Art.line, line, fill: ink(0xe6f5ff))

        let belly = Rig.shape(look.belly), feet = Rig.shape(look.foot ?? look.paw), marks = CALayer()
        let corner = point(Art.belly.minX, Art.belly.maxY), far = point(Art.belly.maxX, Art.belly.minY)
        belly.path = CGPath(
            ellipseIn: CGRect(x: corner.x, y: corner.y, width: far.x - corner.x, height: far.y - corner.y),
            transform: nil
        )
        // Fills the armpits, which show when the arms go up.
        let shoulders = Rig.shape(arm), pads = CGMutablePath()
        for side: CGFloat in [-1, 1] { pads.addEllipse(in: Rig.box(point(305.5 + side * 64.5, 326), 7.8, 10.5)) }
        shoulders.path = pads
        let both = CGMutablePath()
        both.addPath(Art.foot(right: false))
        both.addPath(Art.foot(right: true))
        feet.path = both
        Rig.add(look.body, to: marks, mask: bodyMask)
        let patches = CALayer()
        Rig.add(look.face, to: patches, mask: headMask)
        // The mask stays on the head while the markings slide with the face.
        patches.sublayers?.forEach(faceMarks.addSublayer)
        patches.addSublayer(faceMarks)

        for layer in look.whale ? [tailLine, tailFill] : [tailFill, tailBand, tailLine] { tail.addSublayer(layer) }
        for (arm, layers) in zip([leftArm, rightArm], arms) {
            for layer in [layers.fill, layers.stripes, layers.paw, layers.line] { arm.addSublayer(layer) }
        }
        let eyes: [CALayer] = [irises, pupils, glints, lidSkin, lids]
        let face: [CALayer] = look.whale
            ? [spout, headLine, headFill, muzzle, blush, mouth, gasp] + eyes + [chin, fringe, fringeLine] + ears + innerEars + earLines
            : earLines + [headLine, headFill, patches] + ears + innerEars + [muzzle, chin, whiskers, mouth, gasp, nose] + eyes
        face.forEach(head.addSublayer)
        for layer in [tail, bodyCoat, shoulders, belly, marks, feet, bodyLine, rightArm, leftArm, head] { root.addSublayer(layer) }

        self[.lids] = 1
        self[.gazeX] = Rig.sideEye
        if let other {
            springs = other.springs
            draw()
        } else {
            snap()
        }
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
        if moved(.lookX, .lookY, .gasp, .brow, .fold) { drawFace() }
        if moved(.lookX, .lookY, .gazeX, .gazeY, .lids, .shut, .joy, .brow, .fold) { drawEyes() }
        if look.whale, moved(.tailTip, .lookX, .squash, .joy) { drawSpout() }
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
        let path = Art.body.path(bristle: fur, outward: Rig.bodyOutward, height: 12)
        bodyCoat.path = path
        bodyMask.path = path
        bodyLine.path = Art.body.path(bristle: fur, outward: Rig.bodyOutward, height: 12, range: Art.bodyRange)
    }

    private func drawTail() {
        let base = CGPoint(x: 372, y: 404), out: CGFloat = look.whale ? 1 : 0
        let puff = 1 + fur * 0.55
        let middle = value(.tail), tip = value(.tailTip)
        let curve = cubic(
            base,
            CGPoint(x: 402 + out * 6, y: 421 + out * 4).rotated(middle * 0.4, around: base),
            CGPoint(x: 441 - out * 2, y: 412 + out * 8).rotated(middle, around: base),
            CGPoint(x: 443 + out * 9, y: 377 + out * 11).rotated(tip, around: base)
        )
        func radius(_ t: CGFloat) -> CGFloat { mix(15.5, 14, t) * mix(1, puff, min(1, t * 2.2)) }
        if look.whale { return drawFlukes(curve) }
        let tube = Tube(curve, radius: radius, fur: 0.9)
        let path = tube.contour.path(bristle: fur, outward: 1, height: 17)
        tailFill.path = path
        tailLine.path = path
        let bands = CGMutablePath()
        for band in look.bands {
            func along(_ t: CGFloat) -> CGFloat { mix(band.lowerBound, band.upperBound, t) }
            let end: CGFloat = band.upperBound == 1 ? 1 : 0.5
            bands.addPath(Tube({ curve(along($0)) }, radius: { radius(along($0)) }, roundness: end).contour.path())
        }
        tailBand.path = bands
    }

    private func drawFlukes(_ curve: @escaping (CGFloat) -> CGPoint) {
        let path = CGMutablePath()
        path.addPath(Tube({ curve($0 * 0.96) }, radius: { mix(15, 7, $0) }).contour.path())
        let end = curve(0.96), along = (curve(0.96) - curve(0.88)).unit
        let across = CGPoint(x: along.y, y: -along.x)
        path.addPath(Art.trace(Art.flukes.map { end + along * $0.x + across * $0.y }))
        // One line around both: twice as wide, behind the fill.
        tailLine.path = path
        tailFill.path = path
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

        if look.stripe != nil {
            let stripes = CGMutablePath()
            for t: CGFloat in [0.4, 0.68] {
                let along = (curve(t + 0.02) - curve(t - 0.02)).unit
                let out = CGPoint(x: -along.y, y: along.x)
                func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
                    let q = mirror(curve(t) + out * x + along * y)
                    return point(q.x, q.y)
                }
                stripes.move(to: at(15, -7))
                stripes.addQuadCurve(to: at(-9, 2), control: at(2, -8))
                stripes.addQuadCurve(to: at(15, 5), control: at(2, 2))
                stripes.closeSubpath()
            }
            arms[side].stripes.path = stripes
        }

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
        if look.whale { return drawFins() }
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

    private func drawFins() {
        // They droop rather than fold.
        let droop = value(.fold) * 0.62, slide = value(.lookX) * 2.4
        for side in 0..<2 {
            let turn = value(side == 0 ? .earLeft : .earRight) + droop
            func place(_ contour: Contour) -> Contour {
                contour.mapped { p in
                    let p = p.rotated(-turn, around: Art.finRoot)
                    return CGPoint(x: (side == 0 ? p.x : 611 - p.x) - slide, y: p.y + self.value(.lookY) * 1.6)
                }
            }
            let fin = place(Art.fin)
            ears[side].path = fin.path()
            earLines[side].path = fin.path(range: Art.finEdge)
            innerEars[side].path = place(Art.finBelly).path()
        }
    }

    /// Water leans back when something jolts her.
    private func drawSpout() {
        let sway = value(.tailTip) * 0.22 - value(.lookX) * 0.05
        let tall = 1 + clamp(value(.squash), -0.3, 0.3) * 1.2 + max(0, value(.joy)) * 0.12
        spout.path = Art.spout.mapped { p in
            let d = p - Art.spoutRoot
            // The top gives way more than the root.
            let bend = sway * clamp(-d.y / 88, 0, 1)
            return (Art.spoutRoot + CGPoint(x: d.x * (2 - tall), y: d.y * tall)).rotated(bend, around: Art.spoutRoot)
        }.path()
    }

    private static func outward(_ contour: Contour) -> CGFloat {
        // The sign that makes a shape larger.
        let grown = contour.offset(1).points.map(\.x), plain = contour.points.map(\.x)
        return (grown.max()! - grown.min()!) > (plain.max()! - plain.min()!) ? 1 : -1
    }

    private static let headOutward = outward(Art.head), bodyOutward = outward(Art.body)
    private static let hairOutward = outward(Art.hairFill)

    private func drawHead() {
        if look.whale {
            let path = Art.hairFill.path(bristle: fur, outward: Rig.hairOutward, height: 20)
            headLine.path = path
            headFill.path = path
            chin.path = Art.faceLine
            muzzle.path = Art.face
            return
        }
        let path = Art.head.path(bristle: fur, outward: Rig.headOutward, height: 17)
        headLine.path = path
        headFill.path = path
        headMask.path = path
        chin.path = Art.headLine.path(range: Art.chinRange)
    }

    /// The face slides over the head a little, near parts more than far ones,
    /// which reads as the head turning.
    private var faceShift: CGPoint { CGPoint(x: value(.lookX) * 7, y: -value(.lookY) * 5) }

    private func drawFace() {
        let shift = faceShift, near = shift * 1.35
        func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint { point(x + shift.x, y + shift.y) }
        func front(_ x: CGFloat, _ y: CGFloat) -> CGPoint { point(x + near.x, y + near.y) }

        faceMarks.transform = CATransform3DMakeTranslation(shift.x * 0.8 * artScale, -shift.y * 0.8 * artScale, 0)
        if look.whale { return drawGirl() }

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

    /// Fringe, cheeks and mouth.
    private func drawGirl() {
        let shift = faceShift
        func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint { point(x + shift.x, y + shift.y) }
        let hair = Art.fringe.map { $0 + shift * 0.45 }
        let edge = Art.trace(hair, closed: false), cover = CGMutablePath()
        cover.addPath(edge)
        cover.addLine(to: point(414, 146))
        cover.addLine(to: point(197, 146))
        cover.closeSubpath()
        fringe.path = cover
        let lines = CGMutablePath()
        lines.addPath(edge)
        lines.addPath(Art.strands)
        fringeLine.path = lines

        let cheeks = CGMutablePath()
        for side: CGFloat in [-1, 1] { cheeks.addEllipse(in: Rig.box(at(305.5 + side * 76, 273), 15.5, 9.6)) }
        blush.path = cheeks

        let cross = clamp(max(value(.brow), value(.fold) * 0.85), 0, 1), open = max(0, value(.gasp))
        let lips = CGMutablePath()
        lips.move(to: at(291, mix(268, 276, cross)))
        lips.addCurve(
            to: at(320, mix(268, 276, cross)),
            control1: at(295, mix(280, 266, cross)), control2: at(316, mix(280, 266, cross))
        )
        mouth.path = lips
        mouth.opacity = open > 0.35 ? 0 : 1
        gasp.path = CGPath(ellipseIn: Rig.box(at(305.5, 274), 7 * open, 9 * open), transform: nil)
    }

    /// Open eyes that close into a curve.
    private func drawGirlEyes() {
        let shift = faceShift
        let closed = clamp(value(.shut), 0, 1.15), joy = clamp(value(.joy), 0, 1.15)
        // Cross slants them in, sad slants them out.
        let brow = value(.brow) - value(.fold) * 0.9
        let hidden = clamp(max(closed, joy), 0, 1), wide = clamp(value(.lids) - 1, -0.5, 1)
        let eyes = CGMutablePath(), shine = CGMutablePath(), lines = CGMutablePath()
        for side: CGFloat in [-1, 1] {
            let x = 305.5 + side * 52.5 + shift.x, y = 246 + shift.y
            let tall = (20 + wide * 2) * (1 - hidden)
            if hidden < 0.85 {
                let center = CGPoint(x: x + value(.gazeX) * 4.5, y: y - value(.gazeY) * 2.5 + hidden * 6)
                eyes.addEllipse(in: Rig.box(point(center.x, center.y), 15.5 + wide, max(tall, 3)))
                let gleam = 1 - hidden
                shine.addEllipse(in: Rig.box(
                    point(center.x + 2 + value(.gazeX) * 2, center.y - 8.5 * gleam - value(.gazeY)), 4.8 * gleam, 4.8 * gleam
                ))
            }
            if hidden > 0.6 {
                let bend = joy > closed ? -CGFloat(20) : 14, level = joy > closed ? y + 9 : y + 4
                lines.move(to: point(x - 16, level))
                lines.addCurve(
                    to: point(x + 16, level),
                    control1: point(x - 7, level + bend), control2: point(x + 7, level + bend)
                )
            }
            if abs(brow) > 0.15 {
                lines.move(to: point(x - side * 16, y - 24 + brow * 6))
                lines.addLine(to: point(x + side * 14, y - 24 - brow * 5))
            }
        }
        pupils.path = eyes
        glints.path = shine
        lids.path = lines
    }

    private func drawEyes() {
        if look.whale { return drawGirlEyes() }
        let shift = faceShift
        let closed = clamp(value(.shut), 0, 1.15), joy = clamp(value(.joy), 0, 1.15)
        let wide = value(.lids) - 1, brow = value(.brow)
        let hidden = clamp(max(closed, joy) * 1.7, 0, 1)
        let eyes = CGMutablePath(), color = CGMutablePath(), shine = CGMutablePath(), skin = CGMutablePath(), lines = CGMutablePath()
        for sign: CGFloat in [-1, 1] {
            let x = 306.5 + sign * 62.3 + shift.x, y = 222 + shift.y
            func place(_ px: CGFloat, _ py: CGFloat) -> CGPoint { point(px, py) }

            let size = (1 - hidden) * (1 + max(0, wide) * 0.12 + max(0, brow) * 0.12)
            let pupilX = x + value(.gazeX) * 12.5, pupilY = y + 8.6 - value(.gazeY) * 3.5 - max(0, wide) * 3
            if size > 0.05 {
                if let iris = look.iris {
                    let center = CGPoint(x: x + value(.gazeX) * 12.5 * iris.follow, y: y + iris.drop - value(.gazeY) * 3.5 * iris.follow - max(0, wide) * 3)
                    color.addEllipse(in: Rig.box(
                        place(center.x, center.y), iris.radius.width * size, iris.radius.height * size
                    ))
                    // A small pupil sits where a colored eye looks.
                    let lean = (1 - iris.pupil / 10.8) * 5
                    eyes.addEllipse(in: Rig.box(
                        place(pupilX + value(.gazeX) * lean, pupilY - value(.gazeY) * lean * 0.6),
                        iris.pupil * size, iris.pupil * 1.08 * size
                    ))
                } else {
                    eyes.addEllipse(in: Rig.box(place(pupilX, pupilY), 10.8 * size, 11.8 * size))
                }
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
        irises.path = color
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
