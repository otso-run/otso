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
    property string icon: ""         // a line icon from icons/, such as "trash"; with no text, a square icon button
    property string name: text       // what the log calls it, for icon buttons with no text
    property bool holds: false       // a long press does something else: held(), and no clicked()
    signal clicked()
    signal held()
    // Icons are black lines, so a pressed icon button shows a box instead of turning black.
    readonly property bool dark: icon !== "" ? primary : primary !== area.pressed
    implicitHeight: Theme.tap
    readonly property int glyph: small ? 44 : 52
    implicitWidth: Math.max(implicitHeight, (icon !== "" ? glyph + (text !== "" ? 14 : 0) : 0) + label.implicitWidth
                            + 2 * (primary || outlined || icon !== "" ? (text !== "" ? Theme.pad - 6 : 0) : 14))
    radius: 8
    // A plain text button has no background to draw: Settings has a hundred of them, redrawn at every step of a scroll.
    color: enabled && dark ? Theme.ink : outlined ? Theme.paper : "transparent"
    border.width: (primary || outlined || (icon !== "" && area.pressed)) && enabled ? Theme.border : 0
    border.color: Theme.ink
    Image {
        id: glyphImage
        visible: root.icon !== ""
        width: root.glyph; height: root.glyph
        anchors.verticalCenter: parent.verticalCenter
        x: root.text === "" ? (parent.width - width) / 2 : (parent.width - width - 14 - label.implicitWidth) / 2
        source: root.icon !== "" ? "qrc:/icons/" + root.icon + ".png" : ""
        sourceSize: Qt.size(96, 96)
        smooth: true; mipmap: true
        opacity: root.enabled ? 1 : 0.4
    }
    Text {
        id: label
        // Boxed buttons centre their label; plain text actions line up with the text around them.
        anchors.verticalCenter: parent.verticalCenter
        x: root.icon !== "" ? glyphImage.x + glyphImage.width + 14
           : root.primary || root.outlined || root.text.length <= 2 ? (parent.width - width) / 2 : 0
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
        onClicked: { App.log("tapped " + (root.name || root.icon)); root.clicked() }
        onPressAndHold: (m) => { if (root.holds) { App.log("held " + (root.name || root.icon)); root.held() } else m.accepted = false }
    }
}
