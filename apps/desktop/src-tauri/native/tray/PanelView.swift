import SwiftUI

@available(macOS 14.0, *)
struct PanelView: View {
    @ObservedObject var model: TrayModel

    private var openHeight: CGFloat { min(max(model.contentHeight, 80), model.maxHeight) }

    var body: some View {
        // Closed, the glass is a pill right under the icon; opening grows it into
        // the panel. Only its frame changes, so its edge stays true every frame.
        let open = model.presented
        let width = open ? Metrics.width : 72
        let height = open ? openHeight : 30
        let x = open ? 0 : model.anchorX - 36

        ZStack(alignment: .topLeading) {
            GlassSurface(radius: Metrics.radius)
                .frame(width: width, height: height)
                .background(PanelShadow(radius: Metrics.radius))
                .offset(x: x)

            content
                .frame(width: Metrics.width)
                .fixedSize(horizontal: false, vertical: true)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in
                    if model.presented {
                        withAnimation(Motion.layout) { model.contentHeight = height }
                    } else {
                        model.contentHeight = height
                    }
                }
                .opacity(open ? 1 : 0)
                .blur(radius: open ? 0 : 10)
                .scaleEffect(open ? 1 : 0.9, anchor: UnitPoint(x: model.anchorX / Metrics.width, y: 0))
                .frame(width: Metrics.width, height: openHeight, alignment: .top)
                .mask(alignment: .topLeading) {
                    RoundedRectangle(cornerRadius: Metrics.radius, style: .continuous)
                        .frame(width: width, height: height)
                        .offset(x: x)
                }
        }
        .padding(.horizontal, Metrics.sideMargin)
        .padding(.top, Metrics.topMargin)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 12) {
            Composer(model: model)
            if !model.asks.isEmpty {
                AskList(model: model)
                    .transition(.blurReplace)
            }
            SessionList(model: model)
            if let usage = model.usage {
                UsageView(model: model, usage: usage)
                    .transition(.blurReplace)
            }
        }
        .padding(12)
    }
}

/// System glass on macOS 26; the menu material before it.
@available(macOS 14.0, *)
struct GlassSurface: NSViewRepresentable {
    var radius: CGFloat

    func makeNSView(context: Context) -> NSView {
        #if compiler(>=6.2)
        if #available(macOS 26.0, *) {
            let glass = NSGlassEffectView()
            glass.cornerRadius = radius
            glass.style = .regular
            glass.contentView = NSView()
            return glass
        }
        #endif
        let view = NSVisualEffectView()
        view.material = .popover
        view.blendingMode = .behindWindow
        view.state = .active
        view.maskImage = Self.cornerMask(radius)
        return view
    }

    func updateNSView(_ view: NSView, context: Context) {}

    private static func cornerMask(_ radius: CGFloat) -> NSImage {
        let side = radius * 2 + 1
        let image = NSImage(size: NSSize(width: side, height: side), flipped: false) { rect in
            NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius).fill()
            return true
        }
        image.capInsets = NSEdgeInsets(top: radius, left: radius, bottom: radius, right: radius)
        image.resizingMode = .stretch
        return image
    }
}

/// Drawn around the glass only: a shadow under it would show through.
struct PanelShadow: View {
    var radius: CGFloat

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        shape
            .fill(.black)
            .shadow(color: .black.opacity(0.22), radius: 16, y: 9)
            .shadow(color: .black.opacity(0.10), radius: 2, y: 1)
            .overlay(shape.fill(.black).blendMode(.destinationOut))
            .compositingGroup()
            .allowsHitTesting(false)
    }
}

@available(macOS 14.0, *)
struct SectionHeader<Detail: View>: View {
    var title: String
    var link: String
    var action: () -> Void
    @ViewBuilder var detail: Detail
    @State private var hovering = false

    var body: some View {
        HStack(spacing: 6) {
            Text(title).fontWeight(.semibold).foregroundStyle(.secondary)
            detail
            Spacer(minLength: 0)
            Button(action: action) {
                HStack(spacing: 2) {
                    Text(link)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 8, weight: .bold))
                        .offset(x: hovering ? 2 : 0)
                }
                .foregroundStyle(hovering ? .primary : .secondary)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover { inside in withAnimation(Motion.hover) { hovering = inside } }
        }
        .font(.system(size: 11))
        .padding(.horizontal, 8)
    }
}
