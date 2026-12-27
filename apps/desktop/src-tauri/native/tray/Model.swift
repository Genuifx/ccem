import SwiftUI

// Everything shown comes from Rust as JSON (see tray_native.rs); the panel only
// draws it and reports what the user did.

struct TrayAsk: Codable, Equatable, Identifiable {
    var id: String
    var title: String
    var body: String
    var options: [String]
    var source: String?
    var runtimeId: String
}

struct TrayLead: Codable, Equatable, Identifiable {
    var id: String
    var name: String
    var avatar: String
    var running: Bool
    var asks: [TrayAsk]
}

enum SessionState: String, Codable {
    case needsYou, starting, running, waiting, interrupted, failed, ended
}

struct TraySession: Codable, Equatable, Identifiable {
    var id: String
    var title: String
    var project: String
    var state: SessionState
    /// Why it needs the user: permission_required | plan_review | input_required.
    var need: String?
    var updatedAt: Double
}

struct TrayProject: Codable, Equatable, Identifiable {
    var path: String
    var name: String
    var id: String { path }
}

struct TraySnapshot: Codable, Equatable {
    var theme: String
    var english: Bool
    var leads: [TrayLead]
    var sessions: [TraySession]
    var projects: [TrayProject]
}

struct UsageBucket: Codable, Equatable {
    var label: String
    var cost: Double
    var tokens: Double
}

struct TrayUsage: Codable, Equatable {
    var cost: Double
    var tokens: Double
    var monthCost: Double
    /// Some tokens have no known price, so the real cost is higher.
    var incomplete: Bool
    var hours: [UsageBucket]
    var days: [UsageBucket]
}

struct ActionResult: Codable {
    var token: String
    var error: String?
}

/// One message from Rust carries any subset of these.
struct TrayMessage: Codable {
    var snapshot: TraySnapshot?
    var usage: TrayUsage?
    var badge: Int?
    var result: ActionResult?
    var avatars: [String: String]?
}

struct TrayAction: Codable {
    var type: String
    var id: String?
    var text: String?
    var token: String?
}

enum Target: Hashable {
    case lead(String)
    case project(String)
}

enum SendPhase: Equatable {
    case idle, sending, sent
    case failed(String)
}

@available(macOS 14.0, *)
final class TrayModel: ObservableObject {
    @Published var snapshot = TraySnapshot(theme: "system", english: false, leads: [], sessions: [], projects: [])
    @Published var usage: TrayUsage?
    @Published var presented = false
    @Published var contentHeight: CGFloat = 0
    /// Where the menu bar icon sits, measured from the panel's left edge.
    @Published var anchorX: CGFloat = 0
    @Published var maxHeight: CGFloat = 700

    @Published var draft = ""
    @Published var phase: SendPhase = .idle
    @Published var expanded = false
    /// The row under the pointer or picked with the arrow keys.
    @Published var selection: String?
    @Published var answering: [String: String] = [:]
    @Published var askError: String?
    @Published private(set) var target: Target?
    /// Bumped on every open so the text field takes the focus again.
    @Published var focusRequest = 0

    var avatars: [String: NSImage] = [:]
    var perform: (TrayAction) -> Void = { _ in }

    static let collapsedCount = 5
    private static let targetKey = "CCEMTrayTarget"
    private var sendToken: String?
    private var sentDraft = ""
    private var askTokens: [String: String] = [:]

    init() {
        if let saved = UserDefaults.standard.string(forKey: Self.targetKey) {
            if saved.hasPrefix("lead:") { target = .lead(String(saved.dropFirst(5))) }
            if saved.hasPrefix("project:") { target = .project(String(saved.dropFirst(8))) }
        }
    }

    func text(_ zh: String, _ en: String) -> String { snapshot.english ? en : zh }

    var asks: [(lead: TrayLead, ask: TrayAsk)] {
        snapshot.leads.flatMap { lead in lead.asks.map { (lead, $0) } }
    }

    var visibleSessions: [TraySession] {
        expanded ? snapshot.sessions : Array(snapshot.sessions.prefix(Self.collapsedCount))
    }

    /// The saved target, or the first lead when it no longer exists.
    var currentTarget: Target? {
        switch target {
        case .lead(let id) where snapshot.leads.contains { $0.id == id }: return target
        case .project(let path) where snapshot.projects.contains { $0.path == path }: return target
        default: break
        }
        return snapshot.leads.first.map { .lead($0.id) } ?? snapshot.projects.first.map { .project($0.path) }
    }

    func pick(_ next: Target) {
        withAnimation(Motion.snappy) { target = next }
        if case .failed = phase { phase = .idle }
        switch next {
        case .lead(let id): UserDefaults.standard.set("lead:" + id, forKey: Self.targetKey)
        case .project(let path): UserDefaults.standard.set("project:" + path, forKey: Self.targetKey)
        }
        focusRequest += 1
    }

    func apply(_ message: TrayMessage) {
        if let avatars = message.avatars {
            self.avatars = avatars.compactMapValues { NSImage(data: Data($0.utf8)) }
        }
        let animation: Animation? = presented ? Motion.layout : nil
        if let next = message.snapshot, next != snapshot {
            withAnimation(animation) {
                snapshot = next
                if next.sessions.count <= Self.collapsedCount { expanded = false }
            }
        }
        if let next = message.usage, next != usage {
            withAnimation(animation) { usage = next }
        }
        if let result = message.result { settle(result) }
    }

    // MARK: sending

    func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, phase != .sending, let target = currentTarget else { return }
        let token = UUID().uuidString
        sendToken = token
        // The field stays usable for the next message while this one is sent.
        sentDraft = draft
        withAnimation(Motion.snappy) {
            draft = ""
            phase = .sending
        }
        switch target {
        case .lead(let id): perform(TrayAction(type: "sendLead", id: id, text: text, token: token))
        case .project(let path): perform(TrayAction(type: "startSession", id: path, text: text, token: token))
        }
    }

    func answer(_ ask: TrayAsk, with option: String) {
        guard answering[ask.id] == nil else { return }
        let token = UUID().uuidString
        askTokens[token] = ask.id
        askError = nil
        withAnimation(Motion.snappy) { answering[ask.id] = option }
        perform(TrayAction(type: "answerAsk", id: ask.id, text: option, token: token))
    }

    private func settle(_ result: ActionResult) {
        if let askId = askTokens.removeValue(forKey: result.token) {
            withAnimation(Motion.snappy) {
                answering[askId] = nil
                askError = result.error
            }
            return
        }
        guard result.token == sendToken else { return }
        sendToken = nil
        if let error = result.error {
            withAnimation(Motion.snappy) {
                draft = draft.isEmpty ? sentDraft : sentDraft + "\n" + draft
                phase = .failed(error)
            }
            return
        }
        withAnimation(Motion.snappy) { phase = .sent }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.6) { [weak self] in
            guard let self, self.phase == .sent else { return }
            withAnimation(Motion.snappy) { self.phase = .idle }
        }
    }

    // MARK: rows

    func openSession(_ id: String) { perform(TrayAction(type: "openSession", id: id)) }
    func openTab(_ tab: String) { perform(TrayAction(type: "openTab", id: tab)) }

    func moveSelection(_ step: Int) {
        let ids = visibleSessions.map(\.id)
        guard !ids.isEmpty else { return }
        guard let current = selection, let index = ids.firstIndex(of: current) else {
            if step > 0 { withAnimation(Motion.hover) { selection = ids[0] } }
            return
        }
        // Going up from the first row returns to the text field.
        let next = index + step
        withAnimation(Motion.hover) { selection = next < 0 ? nil : ids[min(next, ids.count - 1)] }
    }
}

enum Motion {
    static let open = Animation.spring(response: 0.36, dampingFraction: 0.8)
    static let layout = Animation.spring(response: 0.38, dampingFraction: 0.86)
    static let snappy = Animation.spring(response: 0.28, dampingFraction: 0.84)
    static let hover = Animation.spring(response: 0.2, dampingFraction: 0.9)
}
