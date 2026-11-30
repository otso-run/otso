import SwiftUI
import AVFoundation
#if !targetEnvironment(macCatalyst)
import VisionKit
#endif

/// Pair with otso: run `otso pair` on the Mac, then scan its code or paste the link it prints.
/// A scanned or pasted link still goes through the pairing sheet, so nothing connects silently.
struct PairView: View {
    @Environment(AppStore.self) private var store
    @State private var typed = ""
    @State private var camera = AVCaptureDevice.authorizationStatus(for: .video)

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Pair with otso").font(.largeTitle.bold())
                    Text("otso keeps your Vault on your Mac. Pairing lets this \(Device.name) search it, show On This Day and send it captures.")
                        .foregroundStyle(.secondary)
                }

                VStack(alignment: .leading, spacing: 0) {
                    Step(number: 1) {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("On your Mac, run")
                            Text(Device.isMac ? "otso pair --open" : "otso pair")
                                .font(.body.monospaced())
                                .padding(.horizontal, 10).padding(.vertical, 4)
                                .background(Color(uiColor: .tertiarySystemFill), in: .rect(cornerRadius: 8))
                                .textSelection(.enabled)
                        }
                    }
                    Divider().padding(.leading, 56)
                    Step(number: 2) {
                        Text(canScan ? "Point the camera at the code it shows." : Device.isMac
                             ? "It opens Otso here. On another Mac, paste the link it prints."
                             : "Paste the link it prints.")
                    }
                }
                .background(Color(uiColor: .secondarySystemGroupedBackground), in: .rect(cornerRadius: 18))

                scanner

                VStack(spacing: 10) {
                    PasteButton(payloadType: String.self) { strings in
                        guard let text = strings.first else { return }
                        Task { @MainActor in pair(text) }
                    }
                    .buttonBorderShape(.capsule)
                    .controlSize(.large)
                    .frame(maxWidth: .infinity)

                    HStack {
                        TextField("otso://pair?…", text: $typed)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                            .submitLabel(.go)
                            .onSubmit { pair(typed) }
                            .accessibilityIdentifier("otso.pairLink")
                        Button("Connect") { pair(typed) }
                            .disabled(typed.isEmpty)
                            .accessibilityIdentifier("otso.pairConnect")
                    }
                    .padding(.horizontal, 16)
                    .frame(minHeight: 48)
                    .background(Color(uiColor: .secondarySystemGroupedBackground), in: .rect(cornerRadius: 14))

                    Link("Don’t have otso yet? Get it at otso.run", destination: URL(string: "https://otso.run")!)
                        .font(.subheadline)
                        .padding(.top, 4)
                }
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 24)
            .frame(maxWidth: 520)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Color(uiColor: .systemGroupedBackground))
        .navigationBarTitleDisplayMode(.inline)
    }

    private func pair(_ text: String) {
        do { try store.otso.receive(text: text); typed = "" } catch { store.error = error.localizedDescription }
    }

    private var canScan: Bool {
        #if targetEnvironment(macCatalyst)
        return false
        #else
        return DataScannerViewController.isSupported && camera != .denied && camera != .restricted
        #endif
    }

    @ViewBuilder private var scanner: some View {
        #if !targetEnvironment(macCatalyst)
        if canScan {
            Group {
                if camera == .authorized {
                    PairingScanner { found in
                        // Only otso's own links, and only one at a time.
                        guard store.otso.pending == nil, let url = URL(string: found), url.scheme == "otso", url.host == "pair" else { return }
                        store.otso.receive(url)
                    }
                    .overlay(alignment: .bottom) {
                        Text("Looking for a pairing code")
                            .font(.footnote)
                            .padding(.horizontal, 12).padding(.vertical, 6)
                            .background(.ultraThinMaterial, in: .capsule)
                            .padding(12)
                    }
                } else {
                    Button("Scan the Code", systemImage: "qrcode.viewfinder") {
                        Task {
                            _ = await AVCaptureDevice.requestAccess(for: .video)
                            camera = AVCaptureDevice.authorizationStatus(for: .video)
                        }
                    }
                    .secondaryAction()
                    .controlSize(.large)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Color(uiColor: .secondarySystemGroupedBackground))
                }
            }
            .frame(height: 250)
            .clipShape(.rect(cornerRadius: 22))
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Camera viewfinder")
        }
        #endif
    }
}

private struct Step<Content: View>: View {
    let number: Int
    @ViewBuilder var content: Content

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 14) {
            Text("\(number)")
                .font(.subheadline.bold())
                .foregroundStyle(.white)
                .frame(width: 26, height: 26)
                .background(.tint, in: .circle)
                .accessibilityHidden(true)
            content.frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
    }
}

#if !targetEnvironment(macCatalyst)
/// The camera, looking for a QR code.
private struct PairingScanner: UIViewControllerRepresentable {
    let found: (String) -> Void

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], qualityLevel: .balanced, isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {
        context.coordinator.found = found
        if !scanner.isScanning { try? scanner.startScanning() }
    }

    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) {
        scanner.stopScanning()
    }

    func makeCoordinator() -> Coordinator { Coordinator(found: found) }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        var found: (String) -> Void
        init(found: @escaping (String) -> Void) { self.found = found }

        func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            for item in addedItems {
                if case .barcode(let code) = item, let text = code.payloadStringValue { found(text) }
            }
        }
    }
}
#endif
