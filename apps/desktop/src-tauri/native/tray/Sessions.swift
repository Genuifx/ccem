import SwiftUI

/// Questions the leads and their workers are waiting on.
@available(macOS 14.0, *)
struct AskList: View {
    @ObservedObject var model: TrayModel

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(model.asks.prefix(3), id: \.ask.id) { entry in
                AskCard(model: model, lead: entry.lead, ask: entry.ask)
                    .transition(.blurReplace)
            }
            if let error = model.askError {
                Text(error).font(.system(size: 11)).foregroundStyle(.red).lineLimit(2).padding(.horizontal, 8)
            }
        }
    }
}

@available(macOS 14.0, *)
struct AskCard: View {
    @ObservedObject var model: TrayModel
    var lead: TrayLead
    var ask: TrayAsk

    var body: some View {
        HStack(alignment: .top, spacing: 9) {
            Avatar(image: model.avatars[lead.avatar], size: 26)
            VStack(alignment: .leading, spacing: 3) {
                Button { model.openSession(ask.runtimeId) } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(ask.title).font(.system(size: 13, weight: .semibold)).lineLimit(2)
                        if !ask.body.isEmpty {
                            Text(ask.body).font(.system(size: 12)).foregroundStyle(.secondary).lineLimit(3)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                FlowLayout(spacing: 6) {
                    ForEach(ask.options, id: \.self) { option in
                        choice(option)
                    }
                    if ask.options.isEmpty {
                        pill(model.text("去回复", "Reply"), busy: false) { model.openSession(ask.runtimeId) }
                    }
                }
                .padding(.top, 5)
            }
        }
        .padding(11)
        .background(.primary.opacity(0.055), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private func choice(_ option: String) -> some View {
        let picked = model.answering[ask.id]
        return pill(option, busy: picked == option) { model.answer(ask, with: option) }
            .disabled(picked != nil)
            .opacity(picked == nil || picked == option ? 1 : 0.4)
    }

    private func pill(_ title: String, busy: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 5) {
                if busy { ProgressView().controlSize(.mini).transition(.blurReplace) }
                Text(title).lineLimit(1)
            }
            .font(.system(size: 12, weight: .medium))
            .padding(.horizontal, 10)
            .frame(height: 24)
            .background(.tint.opacity(0.16), in: Capsule())
            .foregroundStyle(.tint)
        }
        .buttonStyle(PressStyle())
        .help(title)
    }
}

@available(macOS 14.0, *)
struct SessionList: View {
    @ObservedObject var model: TrayModel
    @Namespace private var highlight

    private var running: Int {
        model.snapshot.sessions.filter { $0.state == .running || $0.state == .starting }.count
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            SectionHeader(
                title: model.text("会话", "Sessions"),
                link: model.text("工作间", "Workspace"),
                action: { model.openTab("workspace") }
            ) {
                if running > 0 {
                    Text(model.text("\(running) 个在跑", "\(running) running"))
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                        .contentTransition(.numericText(value: Double(running)))
                }
            }
            if model.snapshot.sessions.isEmpty {
                Text(model.text("最近没有会话", "No recent sessions"))
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 6)
            } else if model.expanded {
                ScrollView(.vertical) { rows }
                    .scrollBounceBehavior(.basedOnSize)
                    .frame(height: min(CGFloat(model.snapshot.sessions.count) * SessionRow.height, 300))
            } else {
                rows
            }
            if model.snapshot.sessions.count > TrayModel.collapsedCount {
                more
            }
        }
        .onHover { inside in
            if !inside { withAnimation(Motion.hover) { model.selection = nil } }
        }
    }

    private var rows: some View {
        VStack(spacing: 0) {
            ForEach(model.visibleSessions) { session in
                SessionRow(model: model, session: session, highlight: highlight)
                    .transition(.blurReplace)
            }
        }
    }

    private var more: some View {
        let hidden = model.snapshot.sessions.count - TrayModel.collapsedCount
        return Button {
            withAnimation(Motion.layout) { model.expanded.toggle() }
        } label: {
            HStack(spacing: 5) {
                Text(model.expanded ? model.text("收起", "Show less") : model.text("还有 \(hidden) 个", "\(hidden) more"))
                Image(systemName: "chevron.down")
                    .font(.system(size: 8, weight: .bold))
                    .rotationEffect(.degrees(model.expanded ? 180 : 0))
            }
            .font(.system(size: 11))
            .foregroundStyle(.secondary)
            .padding(.leading, 32)
            .frame(height: 22)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

@available(macOS 14.0, *)
struct SessionRow: View {
    static let height: CGFloat = 42

    @ObservedObject var model: TrayModel
    var session: TraySession
    var highlight: Namespace.ID

    private var selected: Bool { model.selection == session.id }

    var body: some View {
        Button { model.openSession(session.id) } label: {
            HStack(spacing: 10) {
                StateGlyph(state: session.state, animating: model.presented)
                VStack(alignment: .leading, spacing: 1) {
                    Text(session.title)
                        .font(.system(size: 13))
                        .lineLimit(1)
                    HStack(spacing: 4) {
                        Text(session.project).lineLimit(1)
                        if let note {
                            Text(verbatim: "·")
                            Text(note).foregroundStyle(noteColor).lineLimit(1).layoutPriority(1)
                        }
                    }
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                }
                Spacer(minLength: 6)
                Text(age)
                    .font(.system(size: 11))
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
            }
            .padding(.horizontal, 8)
            .frame(height: Self.height)
            .background {
                // One shared highlight glides from row to row.
                if selected {
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(.primary.opacity(0.08))
                        .matchedGeometryEffect(id: "highlight", in: highlight)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { inside in
            if inside { withAnimation(Motion.hover) { model.selection = session.id } }
        }
        .accessibilityLabel("\(session.title), \(session.project), \(note ?? "")")
    }

    private var note: String? {
        switch session.state {
        case .needsYou:
            switch session.need {
            case "plan_review": return model.text("等你看计划", "Plan to review")
            case "input_required": return model.text("在问你", "Has a question")
            default: return model.text("等你批准", "Needs approval")
            }
        case .starting: return model.text("启动中", "Starting")
        case .interrupted: return model.text("已中断", "Interrupted")
        case .failed: return model.text("出错了", "Failed")
        case .running, .waiting, .ended: return nil
        }
    }

    private var noteColor: AnyShapeStyle {
        switch session.state {
        case .needsYou: return AnyShapeStyle(.orange)
        case .failed: return AnyShapeStyle(.red)
        default: return AnyShapeStyle(.secondary)
        }
    }

    private var age: String {
        let minutes = Int(max(0, Date().timeIntervalSince1970 - session.updatedAt / 1000) / 60)
        if minutes < 1 { return model.text("刚刚", "now") }
        if minutes < 60 { return model.text("\(minutes) 分钟", "\(minutes)m") }
        let hours = minutes / 60
        return hours < 24 ? model.text("\(hours) 小时", "\(hours)h") : model.text("\(hours / 24) 天", "\(hours / 24)d")
    }
}

/// State as a shape first, colour second: dashed ring, turning arc, tick.
@available(macOS 14.0, *)
struct StateGlyph: View {
    var state: SessionState
    var animating: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            switch state {
            case .running:
                ZStack {
                    Circle().stroke(.primary.opacity(0.12), lineWidth: 2)
                    TimelineView(.animation(minimumInterval: 1 / 60, paused: !animating || reduceMotion)) { context in
                        let turn = context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.1) / 1.1
                        Circle()
                            .trim(from: 0, to: 0.3)
                            .stroke(.tint, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                            .rotationEffect(.degrees(turn * 360))
                    }
                }
                .transition(.blurReplace)
            case .starting:
                Circle()
                    .stroke(.secondary, style: StrokeStyle(lineWidth: 1.6, dash: [2.4, 2.4]))
                    .transition(.blurReplace)
            case .needsYou:
                ZStack {
                    Circle().fill(.orange.opacity(0.25))
                    Circle().fill(.orange).padding(3)
                }
                .transition(.blurReplace)
            case .waiting:
                symbol("checkmark", .secondary)
            case .ended:
                Circle().fill(.primary.opacity(0.22)).padding(3.5).transition(.blurReplace)
            case .interrupted:
                symbol("pause.fill", .secondary)
            case .failed:
                symbol("xmark", .red)
            }
        }
        .frame(width: 13, height: 13)
        .accessibilityHidden(true)
    }

    private func symbol(_ name: String, _ color: some ShapeStyle) -> some View {
        Image(systemName: name)
            .font(.system(size: 10, weight: .bold))
            .foregroundStyle(color)
            .transition(.blurReplace)
    }
}


@available(macOS 14.0, *)
struct FlowLayout: Layout {
    var spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        arrange(subviews, width: proposal.width ?? .infinity).size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let frames = arrange(subviews, width: bounds.width).frames
        for (view, frame) in zip(subviews, frames) {
            view.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY), proposal: ProposedViewSize(frame.size))
        }
    }

    private func arrange(_ subviews: Subviews, width: CGFloat) -> (size: CGSize, frames: [CGRect]) {
        var frames: [CGRect] = []
        var x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0, widest: CGFloat = 0
        for view in subviews {
            var size = view.sizeThatFits(.unspecified)
            size.width = min(size.width, width)
            if x > 0, x + size.width > width {
                x = 0
                y += line + spacing
                line = 0
            }
            frames.append(CGRect(origin: CGPoint(x: x, y: y), size: size))
            x += size.width + spacing
            line = max(line, size.height)
            widest = max(widest, x - spacing)
        }
        return (CGSize(width: widest, height: y + line), frames)
    }
}
