import QtQuick

// One draft's tags, from a long press in the drafts list: the ones it has, others to add with a tap, and new ones.
Page {
    id: root
    property var nav
    property var arg            // the draft's id
    property var tagging: ({ title: "", own: [], offered: [] })
    title: "Tags"
    onBackTapped: { root.add(); nav.back() }
    function load() { const t = App.draftTagging(root.arg); if (t.own) root.tagging = t }
    function add() { if (field.text.trim() !== "") App.addDraftTags(root.arg, field.text); field.text = "" }
    onArgChanged: root.load()
    Component.onCompleted: root.load()
    Connections { target: App; function onDraftsChanged() { root.load() } }

    Text {
        width: parent.width
        text: root.tagging.title; elide: Text.ElideRight
        font.family: Theme.sans; font.pixelSize: Theme.body; font.bold: true
    }
    Item {
        width: parent.width; height: field.height
        Field {
            id: field
            width: parent.width - addBtn.width - Theme.gap
            placeholder: "New tag, or several with commas between"
            onAccepted: root.add()
        }
        Btn { id: addBtn; anchors.right: parent.right; anchors.verticalCenter: parent.verticalCenter; text: "Add"; outlined: true; small: true; onClicked: root.add() }
    }
    // Tapping a tag it has takes it off.
    Flow {
        visible: root.tagging.own.length > 0
        width: parent.width; spacing: 24
        Repeater {
            model: root.tagging.own
            Btn { text: modelData + "  ✕"; name: "Remove tag"; checked: true; onClicked: App.removeDraftTag(root.arg, modelData) }
        }
    }
    Text {
        visible: root.tagging.offered.length > 0
        text: "Add a tag you've used"
        font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
    }
    Flow {
        width: parent.width; spacing: 24
        Repeater {
            model: root.tagging.offered
            Btn { text: modelData; small: true; name: "Add tag"; onClicked: App.addDraftTags(root.arg, modelData) }
        }
    }
}
