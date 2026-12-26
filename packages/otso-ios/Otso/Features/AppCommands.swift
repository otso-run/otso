import SwiftUI

/// The menu bar on the Mac, and the shortcuts a keyboard shows on iPad: new post, capture, and the tabs.
struct AppCommands: Commands {
    let store: AppStore

    var body: some Commands {
        CommandGroup(replacing: .newItem) {
            Button("New Post") { if store.tab != .posts { store.tab = .drafts }; store.compose(store.preferences.newKind) }
                .keyboardShortcut("n")
                .disabled(store.account == nil)
            Button("Capture a Thought") { store.tab = .vault; store.capturing = true }
                .keyboardShortcut("n", modifiers: [.command, .shift])
                .disabled(!store.otso.canCapture)
        }
        CommandMenu("Go") {
            Button("Drafts") { store.tab = .drafts }.keyboardShortcut("1").disabled(store.account == nil)
            Button("Posts") { store.tab = .posts }.keyboardShortcut("2")
            Button("Vault") { store.tab = .vault }.keyboardShortcut("3")
            Button("Search") {
                // Before iOS 18 there is no Search tab, and the Vault has the field.
                if #available(iOS 18.0, *) { store.tab = .search } else { store.tab = .vault }
                store.searchFocused = true
            }
            .keyboardShortcut("f")
            .disabled(!store.otso.isConnected)
        }
    }
}
