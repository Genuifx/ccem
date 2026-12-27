import AppKit

/// One of the characters the user can pick. The ginger cat is drawn by `Rig`;
/// the others are pictures, found in resources/pets under their id.
struct Look {
    var id: String
    var chinese: String
    var english: String
    /// Around the effects, to go with the character's outlines.
    var line: CGColor
    var confetti: [CGColor]
    /// How far the bubbles keep away, and the room needed overhead, in points.
    var girth: CGFloat
    var height: CGFloat
    /// What the pointer is looked at from.
    var face: CGPoint
    /// Where sparks fly off the head, and where snores leave it.
    var spark: CGPoint
    var snore: CGPoint
    var build: Puppet.Build?

    func name(english: Bool) -> String { english ? self.english : chinese }

    /// Where the pictures are; told by pet_native.rs.
    static var folder: URL?
    var sheet: URL? { Look.folder?.appendingPathComponent(id + ".heic") }

    /// Falls back to the ginger cat when the pictures are missing.
    func figure(after other: Figure?) -> Figure {
        guard let build else { return Rig(after: other) }
        if let sheet, let puppet = Puppet(sheet: sheet, build: build, after: other) { return puppet }
        NSLog("CCEM pet pictures missing: \(sheet?.path ?? id)")
        return Rig(after: other)
    }

    static let all = [golden, ragdoll, black, tabby, whale]
    static func named(_ id: String?) -> Look { all.first { $0.id == id } ?? golden }

    static let golden = Look(
        id: "golden", chinese: "小橘", english: "Marmalade",
        line: Ink.line, confetti: [Ink.spark, Ink.orange, Ink.heart],
        girth: 48, height: 104, face: CGPoint(x: 0, y: 62), spark: CGPoint(x: 34, y: 97), snore: CGPoint(x: 30, y: 86)
    )

    static let ragdoll = Look(
        id: "ragdoll", chinese: "布偶猫", english: "Ragdoll",
        line: ink(0x5a4038), confetti: [ink(0x8fb0f0), Ink.white, Ink.heart],
        girth: 62, height: 122, face: p(4, 90), spark: p(35, 112), snore: p(2, 76),
        build: Puppet.Build(eye: CGSize(width: 5.6, height: 5), joints: {
            func ears(_ a: CGPoint, _ b: CGPoint, _ c: CGPoint, _ d: CGPoint) -> [Puppet.Limb] {
                [.init(part: .earLeft, base: a, tip: b, width: 15), .init(part: .earRight, base: c, tip: d, width: 15)]
            }
            let tail = Puppet.Limb(part: .tail, base: p(14, 9), tip: p(-20, 9), width: 9, gain: -0.35)
            let ribbon = Puppet.Limb(part: .sway, base: p(8, 68), tip: p(10, 48), width: 17, gain: 0.2)
            let rest = Puppet.Joints(
                neck: p(4, 74), face: p(4, 90), eyes: [p(-6.4, 91), p(13.4, 92.5)],
                limbs: ears(p(-16, 104), p(-24, 119), p(21, 106), p(24, 121)) + [tail, ribbon], hair: 1.2
            )
            return standing(rest, think: [p(-2, 89), p(17, 94)], sad: [p(-6, 83), p(14, 83.5)], angry: [p(-7, 83), p(13, 83)],
                wave: .init(part: .waveLeft, base: p(26, 56), tip: p(28, 80), width: 10, gain: 0.2, fade: 1.04...1.3), more: [
                .held: Puppet.Joints(
                    neck: p(-6, 91), face: p(-5, 109), eyes: [p(-15, 108), p(4.5, 110)],
                    limbs: ears(p(-29, 120), p(-33, 133), p(8, 124), p(9, 138)) + [
                        .init(part: .tail, base: p(22, 56), tip: p(27, 8), width: 17, gain: 0.35),
                        .init(part: .sway, base: p(-3, 88), tip: p(-4, 66), width: 17, gain: 0.2),
                    ]
                ),
                .work: Puppet.Joints(
                    neck: p(4, 51), face: p(6, 64), eyes: [p(-4, 63), p(15, 63)],
                    limbs: ears(p(-16, 83), p(-21, 98.6), p(22, 85), p(27, 97)) + [
                        .init(part: .tail, base: p(-14, 10), tip: p(-50, 10), width: 10, gain: -0.35),
                    ],
                    hands: [p(1.6, 17.6), p(14, 22)]
                ),
                .asleep: Puppet.Joints(limbs: ears(p(-42, 46), p(-50, 57), p(-10, 56), p(-9, 73))),
            ])
        }())
    )

    static let black = Look(
        id: "black", chinese: "小黑猫", english: "Black Cat",
        line: ink(0x141216), confetti: [ink(0xffc62e), Ink.white, Ink.heart],
        girth: 64, height: 130, face: p(-12, 83), spark: p(25, 125), snore: p(16, 82),
        build: Puppet.Build(eye: CGSize(width: 9.6, height: 9.4), joints: {
            func ears(_ a: CGPoint, _ b: CGPoint, _ c: CGPoint, _ d: CGPoint) -> [Puppet.Limb] {
                [.init(part: .earLeft, base: a, tip: b, width: 17), .init(part: .earRight, base: c, tip: d, width: 17)]
            }
            /// The one hair that never lies down.
            func hair(_ base: CGPoint) -> Puppet.Limb {
                .init(part: .sway, base: base, tip: base + p(5, 11), width: 10, gain: 0.6)
            }
            func tail(_ base: CGPoint, _ tip: CGPoint) -> Puppet.Limb {
                .init(part: .tail, base: base, tip: tip, width: 18, gain: -0.4)
            }
            let rest = Puppet.Joints(
                neck: p(-8, 56), face: p(-12, 83), eyes: [p(-27.5, 85), p(3.8, 85)],
                limbs: ears(p(-34, 109), p(-38, 126), p(13, 109), p(17.6, 126)) + [tail(p(37, 53), p(49, 102)), hair(p(-13, 117))]
            )
            return standing(rest, think: [p(-30, 87), p(0, 84)], sad: [p(-29.5, 74), p(2, 74)], angry: [p(-30, 73), p(2, 73.5)],
                wave: .init(part: .waveLeft, base: p(-27, 42), tip: p(-46, 62), width: 13, gain: -0.28, fade: 1.1...1.4), more: [
                .held: Puppet.Joints(
                    neck: p(-16, 56), face: p(-16, 83), eyes: [p(-32, 82), p(-2, 81.6)],
                    limbs: ears(p(-37, 104), p(-41, 121.6), p(8, 104), p(14, 120.6)) + [tail(p(29, 50), p(44, 102)), hair(p(-17, 113))]
                ),
                .work: Puppet.Joints(
                    neck: p(-6, 40), face: p(-7, 64), eyes: [p(-26, 56.6), p(2, 56.6)],
                    limbs: ears(p(-32, 88), p(-35, 103), p(17.6, 88), p(21, 103)) + [tail(p(38, 30), p(50, 83)), hair(p(-12, 92))],
                    hands: [p(-17.6, 21), p(0.6, 19)]
                ),
                .cheer: Puppet.Joints(
                    neck: p(-8, 46), face: p(-12, 73.6), eyes: [p(-26, 80.6), p(4, 79)],
                    limbs: [tail(p(26, 30), p(48, 90)), hair(p(-13, 108))]
                ),
                .asleep: Puppet.Joints(limbs: ears(p(-46, 56), p(-46, 73.6), p(9.6, 57.6), p(11, 75)) + [hair(p(-21, 66))]),
            ])
        }())
    )

    static let tabby = Look(
        id: "tabby", chinese: "狸花猫", english: "Dragon Li",
        line: ink(0x3a1d0c), confetti: [ink(0xd42a20), Ink.spark, ink(0x8fae3c)],
        girth: 62, height: 122, face: p(4, 83), spark: p(37, 112), snore: p(12, 74),
        build: Puppet.Build(eye: CGSize(width: 6.2, height: 5.6), joints: {
            func ears(_ a: CGPoint, _ b: CGPoint, _ c: CGPoint, _ d: CGPoint) -> [Puppet.Limb] {
                [.init(part: .earLeft, base: a, tip: b, width: 15), .init(part: .earRight, base: c, tip: d, width: 15)]
            }
            let up = ears(p(-16, 107), p(-21, 121), p(22, 107), p(26.6, 121))
            let tail = Puppet.Limb(part: .tail, base: p(-30, 22), tip: p(-52, 62), width: 18, gain: 0.5)
            let scarf = Puppet.Limb(part: .sway, base: p(24, 66), tip: p(54, 57), width: 17, gain: 0.5)
            let rest = Puppet.Joints(
                neck: p(4, 68), face: p(4, 83), eyes: [p(-7, 88.6), p(15.4, 89)], limbs: up + [tail, scarf]
            )
            return standing(rest, think: [p(-4, 87), p(20, 94)], sad: [p(-8, 83), p(15.4, 84)], angry: [p(-6, 84), p(15, 84)],
                wave: .init(part: .waveLeft, base: p(28, 51), tip: p(35, 77), width: 11, gain: 0.2, fade: 1.04...1.3), more: [
                .held: Puppet.Joints(
                    neck: p(4, 71), face: p(4, 88), eyes: [p(-8, 92), p(14, 93)], limbs: up + [tail, scarf]
                ),
                .work: Puppet.Joints(
                    neck: p(4, 46), face: p(13, 59), eyes: [p(3.8, 59), p(24, 59)],
                    limbs: ears(p(-5, 83), p(-12, 104), p(29, 83), p(34.6, 100)) + [
                        .init(part: .tail, base: p(-42, 12), tip: p(-42, 58), width: 20, gain: 0.4),
                    ],
                    hands: [p(5, 14), p(17.6, 22)]
                ),
                .asleep: Puppet.Joints(limbs: ears(p(-38, 46), p(-48, 65), p(0, 53), p(4, 71)) + [
                    .init(part: .sway, base: p(16, 42), tip: p(45, 49), width: 14, gain: 0.3),
                ]),
            ])
        }())
    )

    static let whale = Look(
        id: "whale", chinese: "鲸鱼娘", english: "Whale Girl",
        line: ink(0x1c2350), confetti: [ink(0x4aa8f0), Ink.white, ink(0x9fd4ff)],
        girth: 68, height: 144, face: p(0, 88), spark: p(38, 122), snore: p(0, 86),
        build: Puppet.Build(eye: CGSize(width: 5.6, height: 6.6), joints: {
            func fins(_ a: CGPoint, _ b: CGPoint, _ c: CGPoint, _ d: CGPoint) -> [Puppet.Limb] {
                [.init(part: .earLeft, base: a, tip: b, width: 15), .init(part: .earRight, base: c, tip: d, width: 15)]
            }
            func curl(_ base: CGPoint) -> Puppet.Limb {
                .init(part: .sway, base: base, tip: base + p(-16, 10), width: 18, gain: 0.35)
            }
            let tail = Puppet.Limb(part: .tail, base: p(24, 12), tip: p(56, 50), width: 19, gain: -0.6)
            let rest = Puppet.Joints(
                neck: p(0, 72), face: p(0, 88), eyes: [p(-11.5, 87), p(10, 88)],
                limbs: fins(p(-31, 95), p(-50, 90), p(30, 95), p(49, 91)) + [tail, curl(p(3, 130))], hair: 5
            )
            return standing(rest, think: [p(-9, 89), p(11.5, 93.4)], sad: [p(-12.5, 81), p(9, 81.6)], angry: [p(-11, 85), p(9, 86)],
                wave: .init(part: .waveLeft, base: p(-21, 58), tip: p(-28, 78), width: 11, gain: -0.22, fade: 1.04...1.3), more: [
                .held: Puppet.Joints(
                    neck: p(0, 70), face: p(-1, 87), eyes: [p(-11, 86), p(7.5, 88.5)],
                    limbs: fins(p(-33, 92), p(-49, 80), p(28, 92), p(44, 84)) + [tail, curl(p(0, 127))], hair: 6
                ),
                .cheer: Puppet.Joints(
                    neck: p(0, 60), face: p(0, 80), eyes: [p(-12, 79), p(9, 82)], limbs: [tail, curl(p(-3, 122))], hair: 5
                ),
                .work: Puppet.Joints(
                    neck: p(-3, 49), face: p(-5, 61), eyes: [p(-16.6, 61), p(4, 61.5)],
                    limbs: fins(p(-36, 73), p(-54, 66), p(27, 76), p(46, 71)) + [
                        .init(part: .tail, base: p(46, 11), tip: p(58, 48), width: 17, gain: -0.5), curl(p(-9, 113)),
                    ],
                    hands: [p(-18.5, 21), p(-5, 15)]
                ),
                .asleep: Puppet.Joints(limbs: [
                    .init(part: .earRight, base: p(5, 57), tip: p(25, 56), width: 13),
                    .init(part: .tail, base: p(44, 11), tip: p(58, 48), width: 17, gain: -0.5), curl(p(-26, 76)),
                ]),
            ])
        }())
    )

    /// The standing pictures share their joints, apart from the eyes.
    private static func standing(
        _ rest: Puppet.Joints, think: [CGPoint], sad: [CGPoint], angry: [CGPoint],
        wave: Puppet.Limb, more: [Stance: Puppet.Joints]
    ) -> [Stance: Puppet.Joints] {
        func with(_ eyes: [CGPoint], ears: Bool = true) -> Puppet.Joints {
            var joints = rest
            joints.eyes = eyes
            if !ears { joints.limbs.removeAll { $0.part == .earLeft || $0.part == .earRight } }
            return joints
        }
        var waving = rest
        waving.limbs.append(wave)
        let all: [Stance: Puppet.Joints] = [
            .rest: rest, .wave: waving, .happy: with([]), .yawn: with([]),
            .think: with(think), .sad: with(sad, ears: false), .angry: with(angry),
        ]
        return all.merging(more) { $1 }
    }
}

private func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }

func ink(_ hex: Int) -> CGColor {
    CGColor(
        srgbRed: CGFloat(hex >> 16 & 255) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1
    )
}
