import QtQuick

// Tags as pills (a tap takes one off), a field for new ones, and tags used before to add with a tap: the ones that match
// while typing. A comma or Return adds what's typed, and Tab the first match.
Column {
    id: root
    property string label
    property var own: []
    property var known: []      // every tag used before, most used first
    signal added(string tags)
    signal removed(string tag)
    readonly property var offered: {
        const has = root.own.map(function (t) { return t.toLowerCase() })
        const typed = field.text.replace(/#/g, "").trim().toLowerCase()
        const left = root.known.filter(function (t) { return has.indexOf(t.toLowerCase()) < 0 })
        if (typed === "") return left.slice(0, 40)
        const starts = left.filter(function (t) { return t.toLowerCase().indexOf(typed) === 0 })
        return starts.concat(left.filter(function (t) { return t.toLowerCase().indexOf(typed) > 0 })).slice(0, 12)
    }
    // Adds what's in the field. Pages call it as they're left (leaving()), so a tag typed and not added still counts.
    function add() { const t = field.text; field.text = ""; if (t.trim() !== "") root.added(t) }
    function pick(tag) { field.text = ""; root.added(tag) }
    spacing: 18

    Text { visible: root.label !== ""; text: root.label; font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint }
    Flow {
        visible: root.own.length > 0
        width: parent.width; spacing: 16
        Repeater {
            model: root.own
            TagPill { text: modelData; own: true; onClicked: root.removed(modelData) }
        }
    }
    Item {
        width: parent.width; height: field.height
        Field {
            id: field
            width: parent.width - addBtn.width - Theme.gap
            placeholder: "New tag, or several with commas between"
            onAccepted: root.add()
            onEdited: (t) => { if (t.indexOf(",") >= 0) root.add() }
            input.Keys.onTabPressed: (e) => { e.accepted = field.text.trim() !== "" && root.offered.length > 0; if (e.accepted) root.pick(root.offered[0]) }
        }
        Btn { id: addBtn; anchors.right: parent.right; anchors.verticalCenter: parent.verticalCenter; text: "Add"; outlined: true; small: true; onClicked: root.add() }
    }
    Flow {
        visible: root.offered.length > 0
        width: parent.width; spacing: 16
        Repeater {
            model: root.offered
            TagPill { text: modelData; onClicked: root.pick(modelData) }
        }
    }
}
