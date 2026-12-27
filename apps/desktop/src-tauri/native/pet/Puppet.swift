import AppKit
import IOSurface
import simd

/// A painted pet. There is one picture for every stance, and the springs bend
/// the pixels of whichever is showing: heads turn, ears twitch and tails swing
/// although nothing was cut into pieces.
final class Puppet: Figure {
    /// Bends from `base` towards `tip`, and everything within `width` of that
    /// line along with it. Points from between the feet, y up.
    struct Limb {
        var part: Part
        var base: CGPoint
        var tip: CGPoint
        var width: CGFloat
        var gain: CGFloat = 1
        /// How far past the tip, in lengths, the pull fades away.
        var fade: ClosedRange<CGFloat> = 1.2...1.6
    }

    /// Where a picture can move.
    struct Joints {
        /// The head turns around this and its face is here, unless it is lying down.
        var neck: CGPoint?
        var face = CGPoint.zero
        var eyes: [CGPoint] = []
        var limbs: [Limb] = []
        /// Hands on a keyboard.
        var hands: [CGPoint] = []
        /// How far hair at the sides swings.
        var hair: CGFloat = 0
    }

    struct Build {
        /// Half the size of an open eye.
        var eye: CGSize
        var joints: [Stance: Joints]
    }

    /// Side of a picture in points and pixels, and where the feet are in it.
    static let side: CGFloat = 160, pixels = 320
    static let feet = CGPoint(x: 80, y: 8)
    private static let cell = 8, span = pixels / cell, nodes = span + 1
    private static let columns = 4, rows = 3, stride = pixels * columns

    private let build: Build
    private let sheet: [UInt32]
    /// Which cells of the sheet have anything in them.
    private let inked: [Bool]
    private let surfaces: [IOSurface]
    private var front = 0
    private var drawn: [CGFloat] = []
    private var mesh = [SIMD2<Float>](repeating: .zero, count: nodes * nodes)

    /// The window server takes a picture for solid all over, which would swallow
    /// clicks beside the pet, but it does heed the shape of a mask. This one
    /// covers the cells of the mesh that have anything in them.
    private let shape = CAShapeLayer()
    private var filled = [Bool](repeating: false, count: span * span)

    /// The stance on its way out, and how much of the new one shows.
    private var before = Stance.rest, shown = Stance.rest, arrived: CGFloat = 1

    init?(sheet file: URL, build: Build, after other: Figure?) {
        guard let sheet = Puppet.load(file) else { return nil }
        self.build = build
        self.sheet = sheet
        inked = (0..<Puppet.rows * Puppet.span * Puppet.columns * Puppet.span).map { index in
            let across = Puppet.columns * Puppet.span
            let start = index / across * Puppet.cell * Puppet.stride + index % across * Puppet.cell
            return (0..<Puppet.cell).contains { y in
                (0..<Puppet.cell).contains { x in sheet[start + y * Puppet.stride + x] != 0 }
            }
        }
        let colors = CGColorSpace(name: CGColorSpace.sRGB)?.copyPropertyList()
        surfaces = (0..<3).compactMap { _ in
            let surface = IOSurface(properties: [
                .width: Puppet.pixels, .height: Puppet.pixels, .bytesPerElement: 4,
                .pixelFormat: UInt32(0x4247_5241), // BGRA
            ])
            if let surface, let colors { IOSurfaceSetValue(surface, kIOSurfaceColorSpace, colors) }
            return surface
        }
        guard surfaces.count == 3 else { return nil }
        super.init(after: other)
        shown = stance
        before = stance
        root.bounds = CGRect(x: 0, y: 0, width: Puppet.side, height: Puppet.side)
        root.anchorPoint = CGPoint(x: Puppet.feet.x / Puppet.side, y: Puppet.feet.y / Puppet.side)
        root.position = .zero
        shape.frame = root.bounds
        root.mask = shape
        draw()
    }

    private static func image(_ file: URL) -> CGImage? {
        guard let source = CGImageSourceCreateWithURL(file as CFURL, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
              image.width == stride, image.height == pixels * rows
        else { return nil }
        return image
    }

    private static func load(_ file: URL) -> [UInt32]? {
        guard let image = image(file) else { return nil }
        var sheet = [UInt32](repeating: 0, count: image.width * image.height)
        let done = sheet.withUnsafeMutableBytes { bytes -> Bool in
            guard let context = CGContext(
                data: bytes.baseAddress, width: image.width, height: image.height, bitsPerComponent: 8,
                bytesPerRow: image.width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
            ) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
            return true
        }
        return done ? sheet : nil
    }

    /// The head of the resting picture, for the menu.
    static func portrait(_ file: URL, face: CGPoint, height: CGFloat) -> CGImage? {
        let width: CGFloat = 100
        return image(file)?.cropping(to: CGRect(
            x: (face.x + feet.x - width / 2) * 2, y: (side - feet.y - height - 1) * 2, width: width * 2, height: width * 2
        ))
    }

    private static func origin(_ stance: Stance) -> Int {
        stance.rawValue / columns * pixels * stride + stance.rawValue % columns * pixels
    }

    /// Whether the pet is at a point, or so near that a pointer there means it.
    override func covers(_ place: CGPoint) -> Bool {
        let x = Int((place.x + Puppet.feet.x) * 2), y = Int((Puppet.side - place.y - Puppet.feet.y) * 2)
        let start = Puppet.origin(stance)
        return [(0, 0), (-8, 0), (8, 0), (0, -8), (0, 8)].contains { dx, dy in
            let x = x + dx, y = y + dy
            guard (0..<Puppet.pixels).contains(x), (0..<Puppet.pixels).contains(y) else { return false }
            return sheet[start + y * Puppet.stride + x] >> 24 > 40
        }
    }

    override var painted: Bool { true }
    override var settled: Bool { super.settled && arrived >= 1 && shown == stance }

    override func advance(_ dt: CGFloat) {
        if shown != stance {
            before = shown
            shown = stance
            arrived = 0
        }
        arrived = min(1, arrived + dt / 0.08)
        super.advance(dt)
    }

    override func snap() {
        shown = stance
        before = stance
        arrived = 1
        super.snap()
    }

    // ------------------------------------------------------------- drawing

    override func draw() {
        let now = springs.map(\.value) + [CGFloat(shown.rawValue), arrived]
        guard drawn.isEmpty || zip(now, drawn).contains(where: { abs($0 - $1) > 0.0004 }) else { return }
        drawn = now

        let joints = build.joints[shown] ?? Joints()
        bend(joints)
        // At rest there is a picture with closed eyes; elsewhere the lids are pulled down.
        let shut = clamp((value(.shut) - 0.15) / 0.6, 0, 1), blinks = shown == .rest && arrived >= 1
        let lids = blinks ? 0 : shut
        let eyes = joints.eyes.map { eye in
            Eye(
                x: Float((eye.x + Puppet.feet.x) * 2), y: Float((Puppet.side - eye.y - Puppet.feet.y) * 2),
                rx: Float(build.eye.width * 2), ry: Float(build.eye.height * 2),
                dx: Float(value(.gazeX) * build.eye.width * 0.62), dy: Float(-value(.gazeY) * build.eye.height * 0.42),
                shut: Float(lids)
            )
        }
        let from = arrived < 1 ? before : shown, to = blinks ? Stance.blink : shown
        front = (front + 1) % surfaces.count
        let surface = surfaces[front]
        surface.lock(options: [], seed: nil)
        let cells = warp(from, to, mix: arrived < 1 ? arrived : blinks ? shut : 0, eyes: eyes, into: surface)
        surface.unlock(options: [], seed: nil)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        root.contents = surface
        if cells != filled {
            filled = cells
            shape.path = Puppet.outline(cells)
        }
        CATransaction.commit()
    }

    private static func outline(_ cells: [Bool]) -> CGPath {
        let path = CGMutablePath(), size = CGFloat(cell) / 2, count = span
        for row in 0..<count {
            var column = 0
            while column < count {
                guard cells[row * count + column] else { column += 1; continue }
                let start = column
                while column < count, cells[row * count + column] { column += 1 }
                // Overlaps its neighbours, to leave no seams.
                path.addRect(CGRect(
                    x: CGFloat(start) * size, y: side - CGFloat(row + 1) * size, width: CGFloat(column - start) * size, height: size
                ).insetBy(dx: -0.5, dy: -0.5))
            }
        }
        return path
    }

    private static func smooth(_ low: CGFloat, _ high: CGFloat, _ x: CGFloat) -> CGFloat {
        let t = clamp((x - low) / (high - low), 0, 1)
        return t * t * (3 - 2 * t)
    }

    /// Fills the mesh with how far away each point's color comes from, in pixels.
    private func bend(_ joints: Joints) {
        let smooth = Puppet.smooth
        let turn = CGPoint(x: value(.lookX) * 4.4, y: value(.lookY) * 3.2)
        let tilt = value(.tilt), nod = CGPoint(x: value(.headX), y: value(.headY))
        let sway = value(.sway), tap = value(.waveLeft)
        struct Bend { let base, along: CGPoint; let length, width, angle, whip: CGFloat; let fade: ClosedRange<CGFloat> }
        let bends = joints.limbs.map { limb -> Bend in
            let line = limb.tip - limb.base
            return Bend(
                base: limb.base, along: line.unit, length: line.length, width: limb.width,
                angle: value(limb.part) * limb.gain, whip: limb.part == .tail ? value(.tailTip) * limb.gain * 0.6 : 0,
                fade: limb.fade
            )
        }.filter { abs($0.angle) + abs($0.whip) > 0.0005 }

        for row in 0..<Puppet.nodes {
            for column in 0..<Puppet.nodes {
                let start = CGPoint(
                    x: CGFloat(column * Puppet.cell) / 2 - Puppet.feet.x,
                    y: Puppet.side - CGFloat(row * Puppet.cell) / 2 - Puppet.feet.y
                )
                var p = start
                // Going backwards from the screen to the picture: the head first,
                // since ears and eyes ride on it.
                if let neck = joints.neck {
                    let up = smooth(neck.y - 12, neck.y + 8, p.y)
                    if up > 0 { p = mix(p, (p - nod).rotated(-tilt, around: neck), up) }
                    // Near parts of the face slide further than its edge, which
                    // reads as the head turning.
                    p = p - turn * (1 - smooth(0.1, 1, (p - joints.face).length / 38))
                    if joints.hair != 0 {
                        // More the lower it hangs.
                        p.x -= sway * joints.hair * smooth(neck.y + 10, 12, p.y) * smooth(16, 40, abs(p.x))
                    }
                }
                for bend in bends {
                    let q = p - bend.base
                    let along = q.x * bend.along.x + q.y * bend.along.y
                    guard along > 0 else { continue }
                    let across = abs(q.x * bend.along.y - q.y * bend.along.x)
                    guard across < bend.width else { continue }
                    let s = smooth(0, 1, along / bend.length)
                    // What lies beyond the tip stays where it is.
                    let weight = (1 - smooth(bend.width * 0.6, bend.width, across)) * (1 - smooth(bend.fade.lowerBound, bend.fade.upperBound, along / bend.length))
                    p = p.rotated(-clamp(bend.angle * s + bend.whip * s * s, -0.4, 0.4) * weight, around: bend.base)
                }
                for (index, hand) in joints.hands.enumerated() {
                    p.y -= (index == 0 ? tap : -tap) * 2.6 * (1 - smooth(0.2, 1, (p - hand).length / 9))
                }
                let d = p - start
                mesh[row * Puppet.nodes + column] = SIMD2(Float(d.x * 2), Float(-d.y * 2))
            }
        }
    }

    private struct Eye { var x, y, rx, ry, dx, dy, shut: Float }

    /// Eyes are finer than the mesh, so what happens in them is worked out for
    /// each pixel: the iris slides, and the lid comes down over it.
    @inline(__always) private static func look(_ x: inout Float, _ y: inout Float, _ eye: Eye) {
        let u = (x - eye.x) / eye.rx, v = (y - eye.y) / eye.ry
        guard abs(u) < 1.5, abs(v) < 2.2 else { return }
        if eye.shut > 0 {
            let floor = eye.y + eye.ry * 0.6, tall = eye.ry * 1.7, reach = tall * 1.6
            let up = floor - y
            if up > 0, up < reach {
                let low = tall * (1 - 0.86 * eye.shut)
                let from = up < low ? up / low * tall : tall + (up - low) / (reach - low) * (reach - tall)
                let side = min(max((1.5 - abs(u)) / 0.4, 0), 1)
                y -= (from - up) * side
            }
        } else {
            let near = 1 - (u * u + v * v)
            guard near > 0 else { return }
            let pull = min(near * 1.5, 1)
            x -= eye.dx * pull
            y -= eye.dy * pull
        }
    }

    /// Two lanes of two channels at a time; `t` is 0 to 256.
    @inline(__always) private static func blend(_ a: UInt32, _ b: UInt32, _ t: UInt32) -> UInt32 {
        let even: UInt32 = 0x00FF_00FF
        let low = ((a & even) &* (256 - t) &+ (b & even) &* t) >> 8 & even
        let high = ((a >> 8 & even) &* (256 - t) &+ (b >> 8 & even) &* t) & ~even
        return low | high
    }

    @inline(__always) private static func sample(_ picture: UnsafePointer<UInt32>, _ x: Float, _ y: Float) -> UInt32 {
        let limit = Float(pixels - 2)
        guard x >= 0, y >= 0, x <= limit, y <= limit else { return 0 }
        let left = Int(x), top = Int(y)
        let spot = picture + top * stride + left
        let a = spot[0], b = spot[1], c = spot[stride], d = spot[stride + 1]
        if a | b | c | d == 0 { return 0 }
        let fx = UInt32((x - Float(left)) * 256), fy = UInt32((y - Float(top)) * 256)
        return blend(blend(a, b, fx), blend(c, d, fx), fy)
    }

    private func warp(_ from: Stance, _ to: Stance, mix: CGFloat, eyes: [Eye], into surface: IOSurface) -> [Bool] {
        let target = surface.baseAddress.assumingMemoryBound(to: UInt32.self), width = surface.bytesPerRow / 4
        let part = UInt32(clamp(mix, 0, 1) * 256), size = Float(Puppet.cell)
        // Lids belong to the picture they were measured on.
        var cells = [Bool](repeating: false, count: Puppet.span * Puppet.span)
        let marks = eyes.filter { $0.shut > 0 || $0.dx != 0 || $0.dy != 0 }
        sheet.withUnsafeBufferPointer { sheet in
            mesh.withUnsafeBufferPointer { mesh in
                let first = sheet.baseAddress! + Puppet.origin(from), second = sheet.baseAddress! + Puppet.origin(to)
                for row in 0..<Puppet.span {
                    for column in 0..<Puppet.span {
                        let node = row * Puppet.nodes + column
                        let corners = (mesh[node], mesh[node + 1], mesh[node + Puppet.nodes], mesh[node + 1 + Puppet.nodes])
                        let corner = target + row * Puppet.cell * width + column * Puppet.cell
                        // Where the cell's colors come from.
                        let place = SIMD2(Float(column), Float(row)) * size
                        let low = place + simd_min(simd_min(corners.0, corners.1), simd_min(corners.2, corners.3))
                        let high = place + size + simd_max(simd_max(corners.0, corners.1), simd_max(corners.2, corners.3))
                        let near = marks.filter { eye in
                            low.x < eye.x + eye.rx * 1.5 && high.x > eye.x - eye.rx * 1.5
                                && low.y < eye.y + eye.ry * 2.2 && high.y > eye.y - eye.ry * 2.2
                        }
                        guard !near.isEmpty || holds(from, low, high) || (part > 0 && holds(to, low, high)) else {
                            for y in 0..<Puppet.cell { (corner + y * width).update(repeating: 0, count: Puppet.cell) }
                            continue
                        }
                        var any: UInt32 = 0
                        for y in 0..<Puppet.cell {
                            let down = Float(y) / size
                            var shift = corners.0 + (corners.2 - corners.0) * down
                            let step = (corners.1 + (corners.3 - corners.1) * down - shift) / size
                            for x in 0..<Puppet.cell {
                                var sx = place.x + Float(x) + shift.x, sy = place.y + Float(y) + shift.y
                                for eye in near { Puppet.look(&sx, &sy, eye) }
                                var color = part < 256 ? Puppet.sample(first, sx, sy) : 0
                                if part > 0 { color = Puppet.blend(color, Puppet.sample(second, sx, sy), part) }
                                corner[y * width + x] = color
                                any |= color
                                shift += step
                            }
                        }
                        if any >> 24 > 7 { cells[row * Puppet.span + column] = true }
                    }
                }
            }
        }
        return cells
    }

    /// Whether a picture has anything between two of its pixels.
    private func holds(_ stance: Stance, _ low: SIMD2<Float>, _ high: SIMD2<Float>) -> Bool {
        let last = Puppet.span - 1
        let left = max(0, Int(low.x) / Puppet.cell), right = min(last, Int(high.x + 1) / Puppet.cell)
        let top = max(0, Int(low.y) / Puppet.cell), bottom = min(last, Int(high.y + 1) / Puppet.cell)
        guard left <= right, top <= bottom, high.x >= 0, high.y >= 0 else { return false }
        let across = Puppet.columns * Puppet.span
        let start = stance.rawValue / Puppet.columns * Puppet.span * across + stance.rawValue % Puppet.columns * Puppet.span
        for row in top...bottom {
            for column in left...right where inked[start + row * across + column] { return true }
        }
        return false
    }
}
