import SwiftUI
import OtsoKit

/// Settings → Otso Server: connect with a pairing link, see what the server offers, or disconnect.
struct OtsoServerSettingsView: View {
    @Environment(AppStore.self) private var store
    @State private var pasted = ""
    @State private var confirmingDisconnect = false

    var body: some View {
        Form {
            if let host = store.otso.host {
                Section {
                    LabeledContent("Server", value: host).textSelection(.enabled)
                    if let info = store.otso.info {
                        LabeledContent("Paired As", value: info.token.name)
                        LabeledContent("Allowed", value: info.token.scopes.joined(separator: ", "))
                    }
                } footer: {
                    if store.otso.link?.server.scheme == "http" { Text("This connection isn’t encrypted. Use the server’s https address, such as its Tailscale name, if it has one.").foregroundStyle(.orange) }
                }
                Section {
                    Button("Disconnect", role: .destructive) { confirmingDisconnect = true }
                        .frame(maxWidth: .infinity)
                        .confirmationDialog("Disconnect from Otso?", isPresented: $confirmingDisconnect, titleVisibility: .visible) {
                            Button("Disconnect", role: .destructive) { store.otso.disconnect() }
                        } message: {
                            Text("To remove this \(Device.name) from the server too, run otso tokens revoke.")
                        }
                }
            } else {
                Section {
                    TextField("otso://pair?…", text: $pasted, axis: .vertical)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityIdentifier("otso.pairLink")
                    Button("Connect") {
                        do { try store.otso.receive(text: pasted); pasted = "" } catch { store.error = error.localizedDescription }
                    }
                    .disabled(pasted.isEmpty)
                } header: {
                    Text("Pairing Link")
                } footer: {
                    Text(Device.isMac
                         ? "If Otso Search runs on this Mac, run otso pair --open in Terminal. Otherwise run otso pair on the Mac that runs it and paste the link it prints here."
                         : "Run otso pair on the Mac that runs Otso Search, then scan its code with the Camera, or paste the link it prints here.")
                }
            }
            // Without a website, this is all there is of Settings.
            if store.account == nil { AboutThisBuild() }
        }
        .navigationTitle("Otso Server")
        .navigationBarTitleDisplayMode(.inline)
        .task { await store.otso.refresh() }
    }
}

/// Asks before connecting to a server from a pairing link.
struct PairingSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let pairing: OtsoPairing

    var body: some View {
        VStack(spacing: 18) {
            Image(systemName: "externaldrive.connected.to.line.below").font(.system(size: 44)).foregroundStyle(.tint)
            Text("Connect to Otso?").font(.title2.weight(.semibold))
            Text("This \(Device.name) will be able to search your archive on \(pairing.server.host ?? pairing.server.absoluteString).")
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)
            if pairing.isInsecure {
                Text("This address isn’t encrypted, so anyone on the same network could read what the app loads.")
                    .font(.footnote).foregroundStyle(.orange).multilineTextAlignment(.center)
            }
            Button {
                Task { await store.otso.confirm(); if store.otso.isConnected && store.otso.pending == nil { dismiss() } }
            } label: {
                if store.otso.connecting { ProgressView().frame(maxWidth: .infinity) } else { Text("Connect").frame(maxWidth: .infinity) }
            }
            .prominentAction()
            .disabled(store.otso.connecting)
            .accessibilityIdentifier("otso.connect")
            Button("Cancel", role: .cancel) { store.otso.pending = nil; dismiss() }
        }
        .padding(24)
        .presentationDetents([.medium])
        .alert(store.otso.problem ?? "", isPresented: Binding(get: { store.otso.problem != nil }, set: { if !$0 { store.otso.problem = nil } })) {
            Button("OK", role: .cancel) {}
        }
    }
}
