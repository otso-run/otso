import QtQuick

// A labelled one-line text field. With `path` set, it writes into the draft as you type.
Column {
    id: root
    property string label
    property alias text: input.text
    property string placeholder
    property string path
    property string hint
    property bool mono: false
    property bool secret: false
    property alias input: input
    signal edited(string text)
    signal accepted()
    spacing: 6
    Text { visible: root.label !== ""; text: root.label; font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint }
    Rectangle {
        width: root.width
        height: Theme.tap - 8
        border.width: input.activeFocus ? 3 : Theme.border
        border.color: Theme.ink
        radius: 8
        TextInput {
            id: input
            anchors.fill: parent
            anchors.leftMargin: 16; anchors.rightMargin: 16
            verticalAlignment: TextInput.AlignVCenter
            font.family: root.mono ? Theme.mono : Theme.sans
            font.pixelSize: Theme.body
            clip: true
            selectByMouse: true
            activeFocusOnTab: true
            echoMode: root.secret ? TextInput.Password : TextInput.Normal
            cursorDelegate: Cursor {}
            onTextEdited: { if (root.path) App.setField(root.path, text); root.edited(text) }
            onAccepted: root.accepted()
        }
        Text {
            anchors.fill: input
            verticalAlignment: Text.AlignVCenter
            visible: input.text === ""
            text: root.placeholder
            font: input.font
            color: Theme.rule
            elide: Text.ElideRight
        }
        MouseArea { anchors.fill: parent; enabled: !input.activeFocus; onClicked: input.forceActiveFocus() }
    }
    Text { visible: root.hint !== ""; width: root.width; text: root.hint; wrapMode: Text.Wrap; font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint }
}
