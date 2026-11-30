import SwiftUI

/// The menu bar on the Mac, and the shortcuts a keyboard shows on iPad: new post, capture, and the tabs.
struct AppCommands: Commands {
    let store: AppStore

    var body: some Commands {
        CommandGroup(replacing: .newItem) {
            Button("New Post") { store.tab = .publish; store.compose(store.preferences.visibleKinds.first ?? .note) }
                .keyboardShortcut("n")
                .disabled(store.account == nil)
            Button("Capture a Thought") { store.tab = .vault; store.capturing = true }
                .keyboardShortcut("n", modifiers: [.command, .shift])
                .disabled(!store.otso.canCapture)
        }
        CommandMenu("Go") {
            Button("Vault") { store.tab = .vault }.keyboardShortcut("1")
            Button("Publish") { store.tab = .publish }.keyboardShortcut("2")
            Button("Search") { store.tab = .search; store.searchFocused = true }.keyboardShortcut("f")
        }
    }
}
