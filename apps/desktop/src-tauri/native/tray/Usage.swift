import SwiftUI

@available(macOS 14.0, *)
struct UsageView: View {
    @ObservedObject var model: TrayModel
    var usage: TrayUsage
    @State private var byDay = false
    @State private var hovered: Int?
    @Namespace private var segment

    private var buckets: [UsageBucket] { byDay ? usage.days : usage.hours }
    private var bucket: UsageBucket? { hovered.flatMap { buckets.indices.contains($0) ? buckets[$0] : nil } }
    private var cost: Double { bucket?.cost ?? usage.cost }
    private var tokens: Double { bucket?.tokens ?? usage.tokens }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHeader(
                title: model.text("用量", "Usage"),
                link: model.text("详情", "Details"),
                action: { model.openTab("analytics") }
            ) { EmptyView() }

            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text((usage.incomplete && bucket == nil ? "≥" : "") + String(format: "$%.2f", cost))
                        .font(.system(size: 22, weight: .semibold))
                        .monospacedDigit()
                        .contentTransition(.numericText(value: cost))
                    Text(Self.compact(tokens))
                        .font(.system(size: 12))
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                        .contentTransition(.numericText(value: tokens))
                    Spacer(minLength: 0)
                    Text(caption)
                        .font(.system(size: 11))
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                }
                bars
                HStack {
                    Text(model.text("本月 ", "This month ") + String(format: "$%.0f", usage.monthCost))
                        .font(.system(size: 11))
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                    Spacer()
                    HStack(spacing: 0) {
                        range(false, model.text("24 小时", "24h"))
                        range(true, model.text("14 天", "14d"))
                    }
                }
            }
            .padding(.horizontal, 8)
            .animation(Motion.snappy, value: hovered)
        }
    }

    private var caption: String { bucket?.label ?? model.text("今天", "Today") }

    private var bars: some View {
        let peak = max(buckets.map(\.tokens).max() ?? 0, 1)
        return GeometryReader { geometry in
            let step = geometry.size.width / CGFloat(max(buckets.count, 1))
            HStack(alignment: .bottom, spacing: 0) {
                ForEach(buckets.indices, id: \.self) { index in
                    let share = buckets[index].tokens / peak
                    let height = share > 0 ? max(3, 36 * CGFloat(share)) : 2
                    Capsule()
                        .fill(share > 0 ? AnyShapeStyle(.tint) : AnyShapeStyle(.primary.opacity(0.15)))
                        .opacity(hovered == nil || hovered == index ? 1 : 0.35)
                        .frame(width: min(step - 3, 9), height: model.presented ? height : 2)
                        // The bars rise one after another as the panel opens.
                        .animation(Motion.open.delay(0.06 + Double(index) * 0.008), value: model.presented)
                        .animation(Motion.layout, value: height)
                        .frame(width: step)
                }
            }
            .frame(maxHeight: .infinity, alignment: .bottom)
            .contentShape(Rectangle())
            .onContinuousHover { phase in
                switch phase {
                case .active(let point): hovered = min(max(Int(point.x / step), 0), buckets.count - 1)
                case .ended: hovered = nil
                }
            }
        }
        .frame(height: 36)
        .accessibilityHidden(true)
    }

    private func range(_ value: Bool, _ title: String) -> some View {
        Button { withAnimation(Motion.snappy) { byDay = value } } label: {
            Text(title)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(byDay == value ? .primary : .secondary)
                .padding(.horizontal, 9)
                .frame(height: 20)
                .background {
                    if byDay == value {
                        Capsule().fill(.primary.opacity(0.09)).matchedGeometryEffect(id: "range", in: segment)
                    }
                }
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
    }

    static func compact(_ tokens: Double) -> String {
        switch tokens {
        case 1e9...: return String(format: "%.2fB", tokens / 1e9)
        case 1e6...: return String(format: "%.1fM", tokens / 1e6)
        case 1e3...: return String(format: "%.1fK", tokens / 1e3)
        default: return String(format: "%.0f", tokens)
        }
    }
}
