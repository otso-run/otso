import SwiftUI
import PhotosUI
import OtsoKit

/// Keeps a note, a link, a photo or a voice note in the archive without publishing it.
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
    /// One photo or one recording, when the server takes them.
    @State private var media: Attachment?
    @State private var picked: PhotosPickerItem?
    @State private var recording = false
    /// A picked photo is still loading (it can come down from iCloud), so Save waits for it.
    @State private var importing = false
    @FocusState private var focused: Bool

    private var canAttach: Bool { store.otso.info?.canCaptureMedia == true }

    private var url: URL? { try? WebURL.parse(link.trimmingCharacters(in: .whitespacesAndNewlines)) }
    private var linkIsBad: Bool { !link.trimmingCharacters(in: .whitespaces).isEmpty && url == nil }
    private var canSave: Bool {
        !saving && !saved && !importing && !linkIsBad && (url != nil || media != nil || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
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
                if canAttach { mediaSection }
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
            .onChange(of: picked) { _, item in Task { await importPhoto(item) } }
            .sheet(isPresented: $recording) {
                VoiceNoteSheet(keepsRecording: true) { words, audio in
                    if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { text = words }
                    else if !words.isEmpty { text += "\n\n" + words }
                    if let audio { media = audio }
                }
                .presentationDetents([.medium])
            }
        }
    }

    @ViewBuilder
    private var mediaSection: some View {
        Section {
            if let media {
                HStack(spacing: 12) {
                    if media.isAudio {
                        Image(systemName: "waveform").font(.title2).foregroundStyle(.tint).frame(width: 56, height: 56)
                            .background(Color(uiColor: .tertiarySystemFill), in: .rect(cornerRadius: 10))
                        Text("Voice note")
                    } else if let image = UIImage(data: media.data) {
                        Image(uiImage: image).resizable().scaledToFill().frame(width: 56, height: 56).clipShape(.rect(cornerRadius: 10))
                        Text("Photo")
                    }
                    Spacer()
                    Text(Int64(media.data.count), format: .byteCount(style: .file)).font(.caption).foregroundStyle(.secondary)
                    Button("Remove", systemImage: "xmark.circle.fill") { self.media = nil; picked = nil }
                        .labelStyle(.iconOnly).foregroundStyle(.secondary).buttonStyle(.plain)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("capture.media")
            } else if importing {
                HStack { ProgressView(); Text("Loading photo…").foregroundStyle(.secondary) }
            } else {
                PhotosPicker(selection: $picked, matching: .images) { Label("Add Photo", systemImage: "photo") }
                    .accessibilityIdentifier("capture.photo")
                Button("Record Voice Note", systemImage: "mic") { focused = false; recording = true }
                    .accessibilityIdentifier("capture.voice")
            }
        }
    }

    private func importPhoto(_ item: PhotosPickerItem?) async {
        guard let item else { return }
        importing = true; defer { importing = false }
        guard let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data), let jpeg = image.jpegData(compressionQuality: 0.85) else {
            problem = "That photo couldn’t be read."
            return
        }
        media = Attachment(data: jpeg, filename: "photo-\(UUID().uuidString.prefix(8)).jpg", mimeType: "image/jpeg")
    }

    private func save() async {
        guard let client = store.otso.client else { problem = "Pair with your Mac in Settings → Otso Server first."; return }
        saving = true; defer { saving = false }
        do {
            let payload = [text, url?.absoluteString ?? "", url == nil ? "" : title, media.map { $0.id.uuidString } ?? ""]
            if let sent, sent != payload { id = UUID() }
            sent = payload
            _ = try await client.capture(id: id, text: text, url: url, title: url == nil ? nil : title, media: media)
            problem = nil
            saved = true
            try? await Task.sleep(for: .milliseconds(600))
            dismiss()
        } catch {
            problem = error.localizedDescription
        }
    }
}
