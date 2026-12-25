import QtQuick

// The release notes, over whatever screen is open: once when a new version is first opened, and from Settings.
Rectangle {
    id: root
    property var notes: []
    signal closed()
    function open(list) { notes = list; visible = list.length > 0; if (visible) forceActiveFocus() }
    function close() { if (!visible) return; visible = false; App.releaseNotesSeen(); closed() }
    visible: false
    color: "transparent"

    // Taps outside the card do nothing, so the notes aren't lost to a stray touch.
    MouseArea { anchors.fill: parent }
    Rectangle {
        anchors.centerIn: parent
        width: Math.min(parent.width - 2 * Theme.pad, 1100)
        height: Math.min(parent.height - 4 * Theme.pad, title.height + list.contentHeight + ok.height + 4 * Theme.pad)
        color: Theme.paper
        radius: 10
        border.width: 3; border.color: Theme.ink
        Text {
            id: title
            x: Theme.pad; y: Theme.pad
            text: root.notes.length === 1 ? "What's new in " + root.notes[0].version : "What's new"
            font.family: Theme.sans; font.pixelSize: Theme.large; font.bold: true
        }
        Flickable {
            id: list
            anchors { left: parent.left; right: parent.right; top: title.bottom; bottom: ok.top; margins: Theme.pad }
            contentHeight: lines.height
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            Column {
                id: lines
                width: list.width
                spacing: 14
                Repeater {
                    model: root.notes
                    Column {
                        width: lines.width
                        spacing: 14
                        Text { visible: root.notes.length > 1; text: modelData.version; font.family: Theme.sans; font.pixelSize: Theme.body; font.bold: true }
                        Repeater {
                            model: modelData.items
                            Row {
                                spacing: 14
                                Text { text: "•"; font.family: Theme.sans; font.pixelSize: Theme.body }
                                Text { width: lines.width - 40; wrapMode: Text.Wrap; text: modelData; font.family: Theme.sans; font.pixelSize: Theme.body }
                            }
                        }
                    }
                }
            }
        }
        Btn {
            id: ok
            anchors { right: parent.right; bottom: parent.bottom; margins: Theme.pad }
            text: "OK"; primary: true
            onClicked: root.close()
        }
    }
    Keys.onPressed: (event) => {
        if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter || event.key === Qt.Key_Space) root.close()
        event.accepted = true
    }
}
