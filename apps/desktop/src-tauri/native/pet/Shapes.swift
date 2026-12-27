import QuartzCore

// The cat is described in the pixels of the sprite it was traced from, y down.
// `point` turns that into points on screen, y up, with the origin between the
// feet, which is also where the cat squashes and hops.

let artScale: CGFloat = 0.264
private let feet = CGPoint(x: 305.5, y: 445)

func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
    CGPoint(x: (x - feet.x) * artScale, y: (feet.y - y) * artScale)
}

func mix(_ a: CGFloat, _ b: CGFloat, _ t: CGFloat) -> CGFloat { a + (b - a) * t }
func mix(_ a: CGPoint, _ b: CGPoint, _ t: CGFloat) -> CGPoint {
    CGPoint(x: mix(a.x, b.x, t), y: mix(a.y, b.y, t))
}

func clamp(_ value: CGFloat, _ low: CGFloat, _ high: CGFloat) -> CGFloat { min(max(value, low), high) }

extension CGPoint {
    static func + (a: CGPoint, b: CGPoint) -> CGPoint { CGPoint(x: a.x + b.x, y: a.y + b.y) }
    static func - (a: CGPoint, b: CGPoint) -> CGPoint { CGPoint(x: a.x - b.x, y: a.y - b.y) }
    static func * (a: CGPoint, k: CGFloat) -> CGPoint { CGPoint(x: a.x * k, y: a.y * k) }
    var length: CGFloat { hypot(x, y) }
    var unit: CGPoint { length > 0 ? self * (1 / length) : .zero }

    func rotated(_ angle: CGFloat, around center: CGPoint) -> CGPoint {
        let d = self - center
        return center + CGPoint(x: d.x * cos(angle) - d.y * sin(angle), y: d.x * sin(angle) + d.y * cos(angle))
    }
}

/// A line through evenly spaced points. Bristling moves every third point out
/// along its normal and straightens the curve in between, so the same outline
/// goes from smooth to spiky without a cut.
struct Contour {
    var points: [CGPoint]
    var closed = true
    /// How much each point takes part in the bristling, 0 to 1.
    var fur: [CGFloat] = []

    /// `curves` are cubic segments: a start point, then control, control, end.
    init(_ curves: [CGPoint], samples: Int, closed: Bool = true, fur: (CGPoint) -> CGFloat = { _ in 0 }) {
        var fine: [CGPoint] = [curves[0]]
        for start in stride(from: 0, to: curves.count - 1, by: 3) {
            let (a, b, c, d) = (curves[start], curves[start + 1], curves[start + 2], curves[start + 3])
            for step in 1...40 {
                let t = CGFloat(step) / 40, u = 1 - t
                fine.append(a * (u * u * u) + b * (3 * u * u * t) + c * (3 * u * t * t) + d * (t * t * t))
            }
        }
        var lengths: [CGFloat] = [0]
        for index in 1..<fine.count { lengths.append(lengths[index - 1] + (fine[index] - fine[index - 1]).length) }
        let total = lengths.last!
        var cursor = 0
        points = (0..<samples).map { index in
            let goal = total * CGFloat(index) / CGFloat(closed ? samples : samples - 1)
            while cursor < fine.count - 2, lengths[cursor + 1] < goal { cursor += 1 }
            let span = max(lengths[cursor + 1] - lengths[cursor], 0.0001)
            return mix(fine[cursor], fine[cursor + 1], clamp((goal - lengths[cursor]) / span, 0, 1))
        }
        self.closed = closed
        self.fur = points.map(fur)
    }

    init(points: [CGPoint], closed: Bool, fur: [CGFloat] = []) {
        self.points = points
        self.closed = closed
        self.fur = fur
    }

    private func at(_ index: Int) -> CGPoint {
        closed ? points[(index + points.count) % points.count] : points[min(max(index, 0), points.count - 1)]
    }

    /// Points left of the direction of travel.
    private func normal(_ index: Int) -> CGPoint {
        let along = (at(index + 1) - at(index - 1)).unit
        return CGPoint(x: along.y, y: -along.x)
    }

    func offset(_ distance: CGFloat) -> Contour {
        var copy = self
        copy.points = points.indices.map { points[$0] + normal($0) * distance }
        return copy
    }

    func mapped(_ transform: (CGPoint) -> CGPoint) -> Contour {
        var copy = self
        copy.points = points.map(transform)
        return copy
    }

    /// `bristle` 0 is smooth; `outward` is 1 or -1, whichever leaves the shape.
    func path(bristle: CGFloat = 0, outward: CGFloat = 1, height: CGFloat = 11, range: Range<Int>? = nil) -> CGPath {
        let path = CGMutablePath()
        var tips = points
        var soft = [CGFloat](repeating: 1, count: points.count)
        if bristle != 0, !fur.isEmpty {
            for index in points.indices {
                let amount = bristle * fur[index]
                // Tufts of uneven length look like fur, even ones like a saw.
                let tuft = height * (0.72 + 0.28 * sin(CGFloat(index / 3) * 2.4))
                let reach: [CGFloat] = [-0.1, 0.18, 1]
                tips[index] = points[index] + normal(index) * (outward * amount * tuft * reach[index % 3])
                soft[index] = 1 - clamp(amount * 1.6, 0, 1)
            }
        }
        let count = points.count
        let span = range ?? 0..<(closed ? count : count - 1)
        path.move(to: screen(tips[(span.lowerBound + count) % count]))
        for step in span {
            let index = (step + count) % count
            let next = closed ? (index + 1) % count : min(index + 1, count - 1)
            // A handle of no length has no direction, which makes Core Animation
            // draw stray lines at the join; a straight edge still gets handles.
            let chord = (tips[next] - tips[index]) * (1 / 3)
            let leave = mix(chord, (at(index + 1) - at(index - 1)) * (1 / 6), soft[index])
            let arrive = mix(chord, (at(index + 2) - at(index)) * (1 / 6), soft[next])
            path.addCurve(
                to: screen(tips[next]),
                control1: screen(tips[index] + leave),
                control2: screen(tips[next] - arrive)
            )
        }
        if closed, range == nil { path.closeSubpath() }
        return path
    }

    private func screen(_ p: CGPoint) -> CGPoint { point(p.x, p.y) }
}

/// A limb: a round-ended tube around a curve. Travels up the left side of the
/// curve, around the tip and back down the right side.
struct Tube {
    static let side = 13, cap = 7
    let contour: Contour

    init(_ curve: (CGFloat) -> CGPoint, radius: (CGFloat) -> CGFloat, roundness: CGFloat = 1, fur: CGFloat = 0) {
        var left: [CGPoint] = [], right: [CGPoint] = []
        var tip = CGPoint.zero, along = CGPoint.zero
        for step in 0..<Tube.side {
            let t = CGFloat(step) / CGFloat(Tube.side - 1)
            let here = curve(t)
            along = (curve(t + 0.01) - curve(t - 0.01)).unit
            let across = CGPoint(x: along.y, y: -along.x) * radius(t)
            left.append(here + across)
            right.append(here - across)
            tip = here
        }
        let across = CGPoint(x: along.y, y: -along.x)
        let end = radius(1)
        let cap: [CGPoint] = (1...Tube.cap).map { step in
            let angle = CGFloat.pi * CGFloat(step) / CGFloat(Tube.cap + 1)
            return tip + across * (cos(angle) * end) + along * (sin(angle) * end * roundness)
        }
        let points = left + cap + right.reversed()
        contour = Contour(points: points, closed: false, fur: points.indices.map { index in
            // The base sits behind the body.
            index < 2 || index > points.count - 3 ? 0 : fur
        })
    }
}

func quadratic(_ a: CGPoint, _ b: CGPoint, _ c: CGPoint) -> (CGFloat) -> CGPoint {
    { t in a * ((1 - t) * (1 - t)) + b * (2 * (1 - t) * t) + c * (t * t) }
}

func cubic(_ a: CGPoint, _ b: CGPoint, _ c: CGPoint, _ d: CGPoint) -> (CGFloat) -> CGPoint {
    { t in
        let u = 1 - t
        return a * (u * u * u) + b * (3 * u * u * t) + c * (3 * u * t * t) + d * (t * t * t)
    }
}

/// The fixed outlines, traced from the original art.
enum Art {
    static let line: CGFloat = 7.6
    private static let middle: CGFloat = 305.5

    /// Adds the right half of a shape whose left half ends on the middle line.
    private static func mirrored(_ left: [CGPoint]) -> [CGPoint] {
        left + left.dropLast().reversed().map { CGPoint(x: 2 * middle - $0.x, y: $0.y) }
    }

    private static func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }

    /// Head without ears, from the middle of the chin up the left cheek.
    static let headLine = Contour(mirrored([
        p(305.5, 324), p(268, 324), p(232, 316), p(205, 301),
        p(176, 284), p(158.5, 256), p(158.5, 222),
        p(158.5, 198), p(166, 175), p(181, 154),
        p(198, 126), p(224, 104), p(254, 97),
        p(270, 91), p(287, 88.5), p(305.5, 88.5),
    ]), samples: 116, fur: { point in
        let cheek = clamp((point.y - 120) / 40, 0, 1) * clamp((300 - point.y) / 25, 0, 1)
        return cheek
    })
    static let head = headLine.offset(-line / 2)
    /// The lower edge is drawn again over the muzzle.
    static let chinRange = -17..<17

    static let earRoot = CGPoint(x: 220, y: 130)
    private static func ear(_ curves: [CGPoint]) -> Contour {
        Contour(curves, samples: 34, fur: { point in
            // Not at the root, which is inside the head, nor at the very tip.
            guard point.y < 150, point.x + point.y < 330 || point.x > 216 && point.y < 92 else { return 0 }
            return 0.75 * clamp((hypot(point.x - 203, point.y - 68) - 14) / 16, 0, 1)
        }).offset(-line / 2)
    }
    static let earUp = ear([
        p(181, 158), p(177, 128), p(181, 92), p(190, 76),
        p(196, 65), p(208, 66), p(217, 69),
        p(232, 75), p(243, 85), p(254, 98),
        p(262, 122), p(232, 160), p(181, 158),
    ])
    static let earDown = ear([
        p(181, 167), p(174, 155), p(163, 143), p(166, 132),
        p(168, 122), p(182, 116), p(192, 112),
        p(214, 104), p(233, 99), p(254, 98),
        p(262, 122), p(232, 160), p(181, 167),
    ])
    static let innerEarUp = Contour([
        p(196, 139), p(193, 120), p(195, 98), p(203, 87),
        p(210, 84), p(222, 96), p(234, 108),
        p(220, 114), p(208, 126), p(196, 139),
    ], samples: 20)
    static let innerEarDown = Contour([
        p(193, 156), p(188, 150), p(179, 142), p(181, 138),
        p(186, 131), p(204, 126), p(222, 123),
        p(212, 131), p(202, 143), p(193, 156),
    ], samples: 20)

    /// Torso and legs. The corners by the feet need close samples.
    static let body = Contour(mirrored([
        p(305.5, 421.5), p(301, 421.5), p(296, 421.5), p(291.5, 421.5),
        p(290.5, 434), p(282, 441), p(262, 441),
        p(244, 441), p(233, 438), p(232.5, 424),
        p(232.5, 420), p(234.5, 418), p(234, 413),
        p(229, 396), p(228, 378), p(231, 356),
        p(233, 340), p(237, 325), p(242, 310),
        p(262, 306), p(284, 306), p(305.5, 306),
    ]), samples: 120, fur: { point in
        abs(point.x - middle) > 68 && point.y > 372 && point.y < 408 ? 0.6 : 0
    })
    /// The torso has no line above the armpits, where the arms join it.
    static let bodyRange: Range<Int> = {
        let side = body.points.firstIndex { $0.y < 356 }!
        return -side..<side
    }()
    static let belly = CGRect(x: 252, y: 306, width: 107, height: 106)

    static func foot(right: Bool) -> CGPath {
        let x: CGFloat = right ? 354 : 257
        let path = CGMutablePath()
        path.move(to: point(x - 18.5, 438.5))
        path.addCurve(to: point(x, 419.5), control1: point(x - 18, 427), control2: point(x - 11, 419.5))
        path.addCurve(to: point(x + 18.5, 438.5), control1: point(x + 11, 419.5), control2: point(x + 18, 427))
        path.closeSubpath()
        return path
    }

    static let heart: CGPath = {
        let path = CGMutablePath()
        path.move(to: CGPoint(x: 0, y: -4))
        path.addCurve(to: CGPoint(x: 0, y: 2.6), control1: CGPoint(x: -8, y: 1.5), control2: CGPoint(x: -3.5, y: 7))
        path.addCurve(to: CGPoint(x: 0, y: -4), control1: CGPoint(x: 3.5, y: 7), control2: CGPoint(x: 8, y: 1.5))
        path.closeSubpath()
        return path
    }()

    static let snore: CGPath = {
        let path = CGMutablePath()
        path.move(to: CGPoint(x: -3, y: 3))
        path.addLine(to: CGPoint(x: 3, y: 3))
        path.addLine(to: CGPoint(x: -3, y: -3))
        path.addLine(to: CGPoint(x: 3, y: -3))
        return path
    }()
}
