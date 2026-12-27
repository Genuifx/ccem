import SwiftUI

/// Say something to a lead, or start a session in a project.
@available(macOS 14.0, *)
struct Composer: View {
    @ObservedObject var model: TrayModel
    @FocusState private var focused: Bool

    private var hasText: Bool { !model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            TextField(placeholder, text: $model.draft, axis: .vertical)
                .textFieldStyle(.plain)
                .font(.system(size: 14))
                .lineLimit(1...5)
                .focused($focused)
                .onSubmit { model.send() }
                .padding(.horizontal, 2)

            HStack(spacing: 8) {
                TargetMenu(model: model)
                status
                Spacer(minLength: 0)
                sendButton
            }
            .frame(height: 24)
        }
        .padding(.horizontal, 11)
        .padding(.top, 11)
        .padding(.bottom, 8)
        .background(.primary.opacity(0.055), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .onChange(of: model.focusRequest, initial: true) { focused = true }
        .onChange(of: model.draft) {
            if !model.draft.isEmpty { model.selection = nil }
        }
    }

    private var placeholder: String {
        switch model.currentTarget {
        case .lead(let id):
            let name = model.snapshot.leads.first { $0.id == id }?.name ?? ""
            return model.text("跟\(name)说点什么", "Message \(name)")
        case .project:
            return model.text("开个新会话，做点什么", "Start a session: what to do?")
        case nil:
            return ""
        }
    }

    @ViewBuilder private var status: some View {
        switch model.phase {
        case .failed(let message):
            Text(message)
                .font(.system(size: 11))
                .foregroundStyle(.red)
                .lineLimit(1)
                .help(message)
                .transition(.blurReplace)
        case .sent:
            Text(sentText)
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
                .transition(.blurReplace)
        default:
            EmptyView()
        }
    }

    private var sentText: String {
        if case .project = model.currentTarget { return model.text("已开始", "Started") }
        return model.text("已送达", "Delivered")
    }

    private var sendButton: some View {
        Button { model.send() } label: {
            ZStack {
                Circle().fill(hasText || model.phase != .idle ? AnyShapeStyle(.tint) : AnyShapeStyle(.primary.opacity(0.08)))
                switch model.phase {
                case .sending:
                    ProgressView().controlSize(.mini).environment(\.colorScheme, .dark).transition(.blurReplace)
                case .sent:
                    Image(systemName: "checkmark").transition(.blurReplace)
                default:
                    Image(systemName: "arrow.up")
                        .foregroundStyle(hasText ? .white : .secondary)
                        .transition(.blurReplace)
                }
            }
            .font(.system(size: 11, weight: .bold))
            .foregroundStyle(.white)
            .frame(width: 24, height: 24)
        }
        .buttonStyle(PressStyle())
        .disabled(!hasText || model.phase == .sending)
        .animation(Motion.snappy, value: hasText)
        .accessibilityLabel(model.text("发送", "Send"))
    }
}

@available(macOS 14.0, *)
struct TargetMenu: View {
    @ObservedObject var model: TrayModel
    @State private var hovering = false

    var body: some View {
        Menu {
            Section(model.text("主理人", "Leads")) {
                ForEach(model.snapshot.leads) { lead in
                    Button { model.pick(.lead(lead.id)) } label: {
                        if let avatar = menuAvatar(lead.avatar) { Image(nsImage: avatar) }
                        Text(lead.name)
                    }
                }
            }
            Section(model.text("在项目里开新会话", "New session in")) {
                ForEach(model.snapshot.projects) { project in
                    Button { model.pick(.project(project.path)) } label: {
                        Image(systemName: "folder")
                        Text(project.name)
                    }
                }
            }
        } label: {
            HStack(spacing: 5) {
                icon
                Text(name).font(.system(size: 12, weight: .medium)).lineLimit(1)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.system(size: 8, weight: .semibold))
                    .foregroundStyle(.secondary)
            }
            .padding(.leading, 3)
            .padding(.trailing, 7)
            .frame(height: 24)
            .background(.primary.opacity(hovering ? 0.1 : 0.05), in: Capsule())
            .contentShape(Capsule())
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize()
        .onHover { inside in withAnimation(Motion.hover) { hovering = inside } }
    }

    private var name: String {
        switch model.currentTarget {
        case .lead(let id): return model.snapshot.leads.first { $0.id == id }?.name ?? ""
        case .project(let path): return model.snapshot.projects.first { $0.path == path }?.name ?? ""
        case nil: return ""
        }
    }

    @ViewBuilder private var icon: some View {
        if case .lead(let id) = model.currentTarget, let lead = model.snapshot.leads.first(where: { $0.id == id }) {
            Avatar(image: model.avatars[lead.avatar], size: 18).id(id).transition(.blurReplace)
        } else {
            Image(systemName: "folder.fill")
                .font(.system(size: 10))
                .foregroundStyle(.tint)
                .frame(width: 18, height: 18)
                .transition(.blurReplace)
        }
    }

    private func menuAvatar(_ key: String) -> NSImage? {
        guard let copy = model.avatars[key]?.copy() as? NSImage else { return nil }
        copy.size = NSSize(width: 18, height: 18)
        return copy
    }
}

@available(macOS 14.0, *)
struct Avatar: View {
    var image: NSImage?
    var size: CGFloat

    var body: some View {
        Group {
            if let image {
                Image(nsImage: image).resizable().interpolation(.high)
            } else {
                Circle().fill(.secondary)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

@available(macOS 14.0, *)
struct PressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.92 : 1)
            .animation(Motion.hover, value: configuration.isPressed)
    }
}
