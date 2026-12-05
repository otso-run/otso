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
    // No box: text on a line. Focus thickens the line, so only that strip redraws.
    Item {
        width: root.width
        height: Theme.tap - 16
        Rectangle { anchors.bottom: parent.bottom; width: parent.width; height: input.activeFocus ? 4 : 2; color: Theme.ink }
        TextInput {
            id: input
            anchors.fill: parent
            anchors.bottomMargin: 6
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
            color: Theme.faint
            elide: Text.ElideRight
        }
        MouseArea { anchors.fill: parent; enabled: !input.activeFocus; onClicked: input.forceActiveFocus() }
    }
    Text { visible: root.hint !== ""; width: root.width; text: root.hint; wrapMode: Text.Wrap; font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint }
}
