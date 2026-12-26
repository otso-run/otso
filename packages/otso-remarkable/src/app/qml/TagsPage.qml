import QtQuick

// One draft's tags, from a long press in the drafts list: the ones it has, others to add with a tap, and new ones.
Page {
    id: root
    property var nav
    property var arg            // the draft's id
    property var tagging: ({ title: "", own: [] })
    property var known: App.knownTags()
    title: "Tags"
    onBackTapped: nav.back()
    function leaving() { tags.add() }
    function load() { const t = App.draftTagging(root.arg); if (t.own) root.tagging = t }
    onArgChanged: root.load()
    Component.onCompleted: root.load()
    Connections { target: App; function onDraftsChanged() { root.load() } }

    Text {
        width: parent.width
        text: root.tagging.title; elide: Text.ElideRight
        font.family: Theme.sans; font.pixelSize: Theme.body; font.bold: true
    }
    TagField {
        id: tags
        width: parent.width
        own: root.tagging.own
        known: root.known
        onAdded: (t) => App.addDraftTags(root.arg, t)
        onRemoved: (t) => App.removeDraftTag(root.arg, t)
    }
}
