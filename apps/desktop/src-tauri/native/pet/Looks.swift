import QuartzCore

/// One of the characters the user can pick. They share the skeleton, so each
/// does everything the others do; a look is colors, markings and, for the
/// whale girl, a head of her own.
struct Look {
    struct Iris {
        var color: CGColor
        var radius: CGSize
        var pupil: CGFloat
        /// How far below the lid it sits, and how much of the gaze it follows.
        var drop: CGFloat
        var follow: CGFloat
    }

    struct Mark {
        var path: CGPath
        var color: CGColor
        var line: CGColor?
    }

    var id: String
    var chinese: String
    var english: String

    var line = ink(0x471d08)
    var eye = ink(0x2e1405)
    var nose: CGColor?
    var coat: CGColor
    /// Around the eyes, which is what the lids are made of.
    var skin: CGColor?
    var arm: CGColor?
    var ear: CGColor?
    var innerEar: CGColor?
    var muzzle: CGColor?
    var belly: CGColor?
    var paw: CGColor
    var foot: CGColor?
    var tail: CGColor?
    var band: CGColor
    /// Where the bands are, 0 at the base of the tail and 1 at its tip.
    var bands: [ClosedRange<CGFloat>] = []
    var iris: Iris?
    /// Across the arms.
    var stripe: CGColor?
    var face: [Mark] = []
    var body: [Mark] = []
    var confetti: [CGColor]
    var whale = false

    /// How far the bubbles keep away, and the room needed overhead, in points.
    var girth: CGFloat { whale ? 54 : 48 }
    var height: CGFloat { whale ? 126 : 104 }

    func name(english: Bool) -> String { english ? self.english : chinese }

    static let all = [golden, ragdoll, black, tabby, whale]
    static func named(_ id: String?) -> Look { all.first { $0.id == id } ?? golden }

    static let golden = Look(
        id: "golden", chinese: "小橘", english: "Marmalade",
        coat: ink(0xfdbf45), innerEar: ink(0xf28431), muzzle: ink(0xfdd9a4), belly: ink(0xfdd9a4),
        paw: ink(0xf28431), band: ink(0xf28431), bands: [0...0.56],
        confetti: [Ink.spark, ink(0xf28431), Ink.heart]
    )

    static let ragdoll = Look(
        id: "ragdoll", chinese: "布偶猫", english: "Ragdoll",
        line: ink(0x471501), nose: ink(0xff8a8e),
        coat: ink(0xffefd8), skin: ink(0xb59588), ear: ink(0x734330),
        paw: Ink.white, tail: ink(0x734330), band: ink(0x734330),
        iris: Iris(color: ink(0x1561c0), radius: CGSize(width: 11.6, height: 11.8), pupil: 5.2, drop: 8.2, follow: 1),
        face: [
            // The mask reaches past the head, which cuts it off.
            Mark(path: Art.trace(Art.symmetric([
                p(305.5, 340), p(240, 340), p(150, 330), p(140, 260),
                p(150, 235), p(152, 232), p(161.8, 219),
                p(168, 202), p(182, 191), p(203, 184),
                p(220, 178), p(228, 164), p(251, 160.5),
                p(270, 160), p(281, 168), p(289.5, 176.5),
                p(297, 174), p(302, 168), p(305.5, 161),
            ])), color: ink(0xb59588)),
            Mark(path: Art.trace(Art.symmetric([
                p(305.5, 340), p(270, 340), p(230, 330), p(203, 312),
                p(201, 300), p(206, 292), p(210, 279),
                p(219, 258), p(240, 254), p(258, 248),
                p(284, 238), p(292, 202), p(305.5, 168),
            ])), color: Ink.white),
        ],
        body: [Mark(path: Art.ruff, color: Ink.white, line: ink(0xaf8e80))],
        confetti: [ink(0x8fc1f5), Ink.white, Ink.heart]
    )

    static let black = Look(
        id: "black", chinese: "小黑猫", english: "Black Cat",
        line: ink(0x050609), eye: ink(0x050609),
        coat: ink(0x363a41), innerEar: ink(0x8499af), muzzle: ink(0x8ea0b5),
        paw: ink(0x566172), band: ink(0x363a41),
        iris: Iris(color: ink(0xffca18), radius: CGSize(width: 21.4, height: 21), pupil: 9.8, drop: 2, follow: 0.12),
        body: [Mark(path: Art.star(at: p(305.5, 366), radius: 22), color: Ink.white)],
        confetti: [ink(0xffca18), Ink.white, ink(0x8ea0b5)]
    )

    static let tabby = Look(
        id: "tabby", chinese: "狸花猫", english: "Dragon Li",
        line: ink(0x431905), nose: ink(0x99301f),
        coat: ink(0xa98a6e), innerEar: ink(0xe9a078), muzzle: ink(0xffe8c9), belly: ink(0xffe8c9),
        paw: ink(0xa98a6e), band: ink(0x4a2916), bands: [0.12...0.22, 0.36...0.46, 0.6...0.7, 0.86...1],
        iris: Iris(color: ink(0x6c9a1f), radius: CGSize(width: 12.4, height: 12.6), pupil: 5.6, drop: 8.4, follow: 1),
        stripe: ink(0x4a2916),
        face: [Mark(path: Art.tabbyHead, color: ink(0x4a2916))],
        body: [Mark(path: Art.tabbyBody, color: ink(0x4a2916))],
        confetti: [ink(0x9cc13f), ink(0xe9a078), ink(0xffe8c9)]
    )

    static let whale = Look(
        id: "whale", chinese: "鲸鱼娘", english: "Whale Girl",
        line: ink(0x021d5a), eye: ink(0x022967),
        coat: ink(0x62a7ff), skin: ink(0xffead4), arm: ink(0x2c55bc), innerEar: ink(0xf8ffff),
        belly: Ink.white, paw: ink(0xffead5), foot: ink(0x79b7ff), tail: ink(0x3a79dc), band: ink(0x3a79dc),
        body: [Mark(path: Art.grooves, color: ink(0x73b1ff))],
        confetti: [ink(0x9fd0ff), Ink.white, ink(0x62a7ff)],
        whale: true
    )
}

func ink(_ hex: Int) -> CGColor {
    CGColor(
        srgbRed: CGFloat(hex >> 16 & 255) / 255, green: CGFloat(hex >> 8 & 255) / 255,
        blue: CGFloat(hex & 255) / 255, alpha: 1
    )
}

private func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }

/// Markings and the whale girl's outlines, traced from the design sheets that
/// Codex drew over the cat's proportions.
extension Art {
    /// A closed shape out of cubic segments.
    static func trace(_ curves: [CGPoint], closed: Bool = true) -> CGPath {
        let path = CGMutablePath()
        path.move(to: point(curves[0].x, curves[0].y))
        for step in stride(from: 1, to: curves.count - 2, by: 3) {
            path.addCurve(
                to: point(curves[step + 2].x, curves[step + 2].y),
                control1: point(curves[step].x, curves[step].y),
                control2: point(curves[step + 1].x, curves[step + 1].y)
            )
        }
        if closed { path.closeSubpath() }
        return path
    }

    /// Stripes that taper to a tip, each with its twin on the other side.
    private static func blades(_ blades: [[CGPoint]]) -> CGPath {
        let path = CGMutablePath()
        for blade in blades {
            for mirror in [false, true] {
                let q = blade.map { point(mirror ? 611 - $0.x : $0.x, $0.y) }
                path.move(to: q[0])
                path.addQuadCurve(to: q[2], control: q[1])
                path.addQuadCurve(to: q[4], control: q[3])
                path.closeSubpath()
            }
        }
        return path
    }

    static let tabbyHead: CGPath = {
        let path = CGMutablePath()
        path.addPath(blades([
            // Down from the crown.
            [p(257, 84), p(259, 116), p(270, 132), p(279, 116), p(279, 84)],
            [p(295, 80), p(295, 120), p(305.5, 147), p(305.5, 120), p(305.5, 80)],
            // Across the cheeks.
            [p(150, 178), p(196, 152), p(227.5, 181.5), p(196, 172), p(150, 196)],
            [p(148, 216), p(182, 186), p(216.5, 198.5), p(186, 200), p(148, 234)],
            [p(148, 243), p(178, 228), p(199, 233.5), p(176, 238), p(148, 252)],
        ]))
        // The M that every tabby wears.
        path.addPath(trace(symmetric([
            p(305.5, 182), p(299, 166), p(290, 150), p(280, 149),
            p(270, 149), p(261, 163), p(255.8, 178.5),
            p(255, 158), p(264, 134), p(281, 132.8),
            p(292, 132.5), p(299, 152), p(305.5, 167),
        ])))
        return path
    }()

    static let tabbyBody = blades([
        [p(222, 357), p(242, 356), p(255, 362.5), p(242, 368), p(222, 368)],
        [p(222, 379), p(246, 378), p(259, 384), p(244, 391), p(222, 391)],
        [p(222, 400), p(246, 399), p(259, 403.5), p(244, 413), p(222, 414)],
    ])

    static let ruff: CGPath = {
        let half: [CGPoint] = [
            p(305.5, 300), p(290, 300), p(268, 300), p(254, 316),
            p(246, 326), p(246, 347), p(261, 348),
            p(258, 362), p(270, 374), p(283.5, 368),
            p(287, 380), p(297, 388), p(305.5, 390),
        ]
        return trace(symmetric(half))
    }()

    static func star(at center: CGPoint, radius: CGFloat) -> CGPath {
        let path = CGMutablePath()
        for step in 0..<10 {
            let angle = CGFloat(step) * .pi / 5, reach = step % 2 == 0 ? radius : radius * 0.43
            let corner = point(center.x + sin(angle) * reach, center.y - cos(angle) * reach)
            step == 0 ? path.move(to: corner) : path.addLine(to: corner)
        }
        path.closeSubpath()
        return path
    }

    // ---------------------------------------------------------- whale girl

    static let grooves: CGPath = {
        let path = CGMutablePath()
        for side: CGFloat in [-1, 1] {
            for (top, bend, bottom) in [(CGFloat(26), CGFloat(38), CGFloat(34)), (9, 14, 11)] {
                func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint { point(305.5 + side * x, y) }
                path.move(to: at(top, top > 20 ? 338 : 336))
                path.addQuadCurve(to: at(bottom, top > 20 ? 388 : 398), control: at(bend, 362))
            }
        }
        return path.copy(strokingWithWidth: 4.6 * artScale, lineCap: .round, lineJoin: .round, miterLimit: 4)
    }()

    /// The bob, from the middle of the nape around the left side.
    static let hair = Contour(symmetric([
        p(305.5, 316), p(280, 318), p(262, 318), p(240, 318),
        p(214, 321), p(196, 317), p(184, 305),
        p(164, 304), p(144, 280), p(144.5, 246),
        p(145, 200), p(168, 156), p(200, 128),
        p(230, 100), p(266, 86), p(305.5, 86),
    ]), samples: 116, fur: { point in
        clamp((point.y - 190) / 30, 0, 1) * clamp((abs(point.x - 305.5) - 74) / 30, 0, 1)
    })
    static let hairFill = hair.offset(-line / 2)

    /// The face inside the hair, down one side and up the other.
    static let faceLine = trace([p(204, 200)] + [
        p(200, 212), p(197, 228), p(196, 243),
        p(195, 292), p(232, 327), p(305.5, 327),
        p(379, 327), p(416, 292), p(415, 243),
        p(414, 228), p(411, 212), p(407, 200),
    ], closed: false)

    /// And up behind the fringe.
    static let face: CGPath = {
        let path = CGMutablePath()
        path.addPath(faceLine)
        path.addLine(to: point(384, 156))
        path.addLine(to: point(227, 156))
        path.closeSubpath()
        return path
    }()

    /// The lower edge of the fringe, left to right.
    static let fringe: [CGPoint] = [
        p(198, 230), p(238, 226), p(260, 200), p(262.5, 162),
        p(262, 196), p(264, 228), p(290, 229),
        p(300, 229), p(307, 219), p(306.5, 204),
        p(309, 214), p(316, 224), p(327, 224),
        p(343, 224), p(351, 196), p(350.5, 165),
        p(357, 202), p(376, 226), p(413, 230),
    ]

    static let strands: CGPath = {
        let path = CGMutablePath()
        for side: CGFloat in [-1, 1] {
            func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint { point(305.5 + side * x, y) }
            path.move(to: at(102.5, 206))
            path.addQuadCurve(to: at(109, 243), control: at(108, 224))
            path.move(to: at(131, 270))
            path.addQuadCurve(to: at(121, 304), control: at(133, 291))
        }
        return path
    }()

    static let finRoot = p(208, 132)
    static let fin = Contour([
        p(202, 152), p(199, 168), p(194, 177), p(187, 181),
        p(174, 188), p(148, 187), p(134.5, 181),
        p(126, 177), p(120, 170), p(121, 162),
        p(122, 153), p(131, 153), p(140, 148),
        p(150, 141), p(158, 124), p(176, 116),
        p(190, 110), p(206, 113), p(217, 120),
        p(222, 128), p(216, 144), p(202, 152),
    ], samples: 44)
    /// Without the root, where the fin grows out of the hair.
    static let finEdge = 0..<38
    static let finBelly = Contour([
        p(202, 152), p(199, 168), p(194, 177), p(187, 181),
        p(174, 188), p(148, 187), p(134.5, 181),
        p(126, 177), p(120, 170), p(121, 160),
        p(150, 171), p(180, 169), p(202, 152),
    ], samples: 26)

    static let spoutRoot = p(305.5, 98)
    static let spout = Contour(symmetric([
        p(305.5, 98), p(300, 98), p(295, 97), p(293, 92),
        p(294, 74), p(289, 62), p(277, 61),
        p(269, 61), p(266, 70.5), p(256, 70.5),
        p(247, 70), p(241, 62), p(241, 52),
        p(241, 38), p(252, 28.5), p(266, 28.5),
        p(280, 28.5), p(289, 37), p(295, 50),
        p(288, 38), p(285, 30), p(285, 25),
        p(285, 16), p(294, 9.5), p(305.5, 9.5),
    ]), samples: 92)

    /// Tail flukes: along the tail, and to its left.
    static let flukes: [CGPoint] = [
        p(-10, 0), p(-2, 9), p(-7, 22), p(3, 35),
        p(9, 42), p(18, 42), p(21, 34),
        p(26, 20), p(21, 8), p(10, 0),
        p(21, -8), p(26, -20), p(21, -34),
        p(18, -42), p(9, -42), p(3, -35),
        p(-7, -22), p(-2, -9), p(-10, 0),
    ]
}
