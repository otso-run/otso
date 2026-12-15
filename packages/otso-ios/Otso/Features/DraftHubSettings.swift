import SwiftUI
import OtsoKit

/// The address of the person's own drafts hub, and how syncing with it is going.
struct DraftHubSettingsView: View {
    @Environment(AppStore.self) private var store
    @State private var address = ""
    @State private var loaded = false

    /// The address as shown: without its scheme.
    static func host(_ url: String) -> String {
        url.replacingOccurrences(of: "https://", with: "").replacingOccurrences(of: "http://", with: "")
    }

    var body: some View {
        let hub = store.hub
        Form {
            Section {
                TextField("drafts.example.com", text: $address)
                    .keyboardType(.URL)
                    .textContentType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.done)
                    .onSubmit { hub.setURL(address) }
                    .accessibilityIdentifier("draftHub.address")
            } header: {
                Text("Address")
            } footer: {
                Text("Your own drafts hub, deployed from Otso to your Cloudflare account. Drafts merge across your devices instead of making copies, a draft open on two devices updates as either one types, and the hub saves each draft’s history to GitHub. It uses your site sign-in. While it’s on, this \(Device.name)’s own GitHub sync rests.")
            }
            if hub.url != nil {
                Section {
                    Button("Sync Now") { hub.schedule(after: .zero) }
                        .disabled(hub.syncing || !hub.isOn)
                } footer: {
                    if store.account == nil { Text("Sign in to your site to sync drafts.") }
                    else if hub.syncing { Text("Syncing") }
                    else if let problem = hub.problem { Text(problem).foregroundStyle(.red) }
                    else if let synced = hub.synced { Text("Updated " + synced.formatted(.relative(presentation: .named))) }
                }
                Section {
                    Button("Turn Off", role: .destructive) { address = ""; hub.setURL(nil) }
                }
            } else if let problem = hub.problem {
                Section { } footer: { Text(problem).foregroundStyle(.red) }
            }
        }
        .navigationTitle("Drafts Hub")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            guard !loaded else { return }
            loaded = true
            address = hub.url.map(Self.host) ?? ""
        }
        // Applied when typing pauses.
        .task(id: address) {
            guard loaded else { return }
            try? await Task.sleep(for: .milliseconds(1200))
            if !Task.isCancelled { hub.setURL(address) }
        }
    }
}
