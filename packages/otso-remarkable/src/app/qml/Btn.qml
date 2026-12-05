import QtQuick

// Two kinds of control. Primary: one per screen, solid black. Everything else is a plain text action
// with no box. Pressed, either inverts at once (no animation, so the screen redraws once).
Rectangle {
    id: root
    property string text
    property bool primary: false
    property bool checked: false     // a selected option: bold with a thick underline
    property bool small: false
    property bool outlined: false    // a box, for the rare action that needs one
    property string key: ""          // shortcut hint, shown on primary buttons only, such as "Ctrl+Enter"
    signal clicked()
    readonly property bool dark: primary !== area.pressed
    implicitHeight: Theme.tap
    implicitWidth: Math.max(implicitHeight, label.implicitWidth + 2 * (primary || outlined ? Theme.pad : 14))
    radius: 8
    color: !enabled ? Theme.paper : dark ? Theme.ink : Theme.paper
    border.width: (primary || outlined) && enabled ? Theme.border : 0
    border.color: Theme.ink
    Text {
        id: label
        // Boxed buttons centre their label; plain text actions line up with the text around them.
        anchors.verticalCenter: parent.verticalCenter
        x: root.primary || root.outlined || root.text.length <= 2 ? (parent.width - width) / 2 : 0
        text: root.text + (root.key && root.primary ? "   " + Theme.keys(root.key) : "")
        font.family: Theme.sans
        font.pixelSize: root.small ? Theme.small + 4 : Theme.body
        font.bold: root.primary || root.checked
        color: !root.enabled ? Theme.rule : root.dark ? Theme.paper : Theme.ink
    }
    Rectangle {
        visible: root.checked && !root.primary
        anchors.bottom: parent.bottom; anchors.bottomMargin: 10
        x: label.x
        width: label.implicitWidth; height: 4; color: Theme.ink
    }
    MouseArea {
        id: area
        anchors.fill: parent
        anchors.margins: -6
        onClicked: { App.log("tapped " + root.text); root.clicked() }
    }
}
