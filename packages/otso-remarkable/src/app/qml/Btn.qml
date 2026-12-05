import QtQuick

// A plain button. Pressed, it inverts at once (no animation, so the screen only redraws once).
Rectangle {
    id: root
    property string text
    property bool primary: false
    property bool checked: false
    property bool small: false
    property string key: ""      // shortcut hint shown after the label, such as "Ctrl+Enter"
    signal clicked()
    readonly property bool dark: (primary || checked) !== area.pressed
    implicitHeight: small ? Theme.tap - 16 : Theme.tap
    implicitWidth: Math.max(implicitHeight, label.implicitWidth + 2 * Theme.pad)
    radius: 10
    color: !enabled ? Theme.paper : dark ? Theme.ink : Theme.paper
    border.width: Theme.border
    border.color: enabled ? Theme.ink : Theme.rule
    Text {
        id: label
        anchors.centerIn: parent
        text: root.text + (root.key ? "  " + Theme.keys(root.key) : "")
        font.family: Theme.sans
        font.pixelSize: root.small ? Theme.small : Theme.body
        font.bold: root.primary
        color: !root.enabled ? Theme.rule : root.dark ? Theme.paper : Theme.ink
    }
    MouseArea {
        id: area
        anchors.fill: parent
        anchors.margins: -6
        onClicked: { App.log("tapped " + root.text); root.clicked() }
    }
}
