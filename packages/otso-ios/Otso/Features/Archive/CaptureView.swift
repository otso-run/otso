import SwiftUI
import OtsoKit

/// Keeps a note or a link in the archive without publishing it.
struct CaptureView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var link = ""
    @State private var title = ""
    @State private var saving = false
    @State private var saved = false
    @State private var problem: String?
    /// One id per capture, so tapping Save again after a dropped connection never saves twice.
    /// Edited after a failed try, it gets a new id: the server keeps the first version of an id, and the edits would be lost.
    @State private var id = UUID()
    @State private var sent: [String]?
    @FocusState private var focused: Bool

    private var url: URL? { try? WebURL.parse(link.trimmingCharacters(in: .whitespacesAndNewlines)) }
    private var linkIsBad: Bool { !link.trimmingCharacters(in: .whitespaces).isEmpty && url == nil }
    private var canSave: Bool {
        !saving && !saved && !linkIsBad && (url != nil || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    var body: some View {
        NavigationStack {
            Form {
                if let problem {
                    Section { Label(problem, systemImage: "exclamationmark.circle.fill").font(.footnote).foregroundStyle(.red) }
                }
                Section {
                    TextField("A thought, a quote, anything", text: $text, axis: .vertical)
                        .lineLimit(5...)
                        .focused($focused)
                        .accessibilityIdentifier("capture.text")
                }
                Section {
                    TextField("Link", text: $link)
                        .keyboardType(.URL)
                        .textContentType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityIdentifier("capture.link")
                    if url != nil {
                        TextField("Title", text: $title)
                    }
                } footer: {
                    if linkIsBad { Text("Use a web address that starts with https://.").foregroundStyle(.red) }
                    else { Text("Saved to the Capture source on your Mac. It isn’t posted anywhere.") }
                }
            }
            .navigationTitle("Capture")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if saving { ProgressView() }
                    else if saved { Image(systemName: "checkmark").foregroundStyle(.green).accessibilityLabel("Saved") }
                    else {
                        Button("Save") { Task { await save() } }
                            .disabled(!canSave)
                            .accessibilityIdentifier("capture.save")
                    }
                }
            }
            .onAppear { focused = true }
            .sensoryFeedback(.success, trigger: saved) { _, new in new }
        }
    }

    private func save() async {
        guard let client = store.otso.client else { problem = "Pair with your Mac in Settings → Otso Server first."; return }
        saving = true; defer { saving = false }
        do {
            let payload = [text, url?.absoluteString ?? "", url == nil ? "" : title]
            if let sent, sent != payload { id = UUID() }
            sent = payload
            _ = try await client.capture(id: id, text: text, url: url, title: url == nil ? nil : title)
            problem = nil
            saved = true
            try? await Task.sleep(for: .milliseconds(600))
            dismiss()
        } catch {
            problem = error.localizedDescription
        }
    }
}
