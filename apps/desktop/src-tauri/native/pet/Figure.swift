import QuartzCore

/// Everything about a pet that can move. Each part is a spring: behavior sets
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
    /// Long hair and loose cloth, trailing behind everything else.
    case sway
}

/// What the pet is doing, for those that have a picture of it.
enum Stance: Int, CaseIterable {
    case rest, blink, happy, wave
    case think, sad, held, angry
    case asleep, work, cheer, yawn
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

/// A body on springs. The origin is between the feet, y up.
class Figure {
    let root = CALayer()
    final private(set) var springs = [Spring](repeating: Spring(), count: Part.allCases.count)
    var stance = Stance.rest

    /// Takes over the movement of `other`, for changing pets in mid-air.
    init(after other: Figure? = nil) {
        self[.lids] = 1
        self[.gazeX] = Figure.sideEye
        for index in springs.indices { springs[index].value = springs[index].target }
        if let other {
            springs = other.springs
            stance = other.stance
        }
    }

    /// The ginger cat's resting expression looks off to the side.
    static let sideEye: CGFloat = 0.85

    /// The target of a part. Reading it gives where the part is heading.
    final subscript(part: Part) -> CGFloat {
        get { springs[part.rawValue].target }
        set { springs[part.rawValue].target = newValue }
    }

    final func value(_ part: Part) -> CGFloat { springs[part.rawValue].value }
    final func kick(_ part: Part, _ velocity: CGFloat) { springs[part.rawValue].velocity += velocity }

    final func tune(_ part: Part, speed: CGFloat, damping: CGFloat) {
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

    func draw() {}

    /// Whether the stance already shows the expression, which leaves only the
    /// liveliness to the springs.
    var painted: Bool { false }

    /// Whether the pet is at a point.
    func covers(_ place: CGPoint) -> Bool {
        func inside(_ y: CGFloat, _ rx: CGFloat, _ ry: CGFloat) -> Bool {
            pow(place.x / rx, 2) + pow((place.y - y) / ry, 2) <= 1
        }
        return inside(64, 42, 38) || inside(20, 27, 24)
    }
}
