import QtQuick

// A tag: black when the post has it, outlined when it's offered. The tap target is taller than the pill.
Item {
    id: root
    property string text
    property bool own: false
    signal clicked()
    width: Math.min(pill.width, parent ? parent.width : pill.width); height: 72
    Rectangle {
        id: pill
        anchors.verticalCenter: parent.verticalCenter
        width: Math.min(label.implicitWidth + 44, 900); height: 56; radius: height / 2
        readonly property bool dark: root.own !== area.pressed
        color: dark ? Theme.ink : Theme.paper
        border.color: Theme.ink; border.width: Theme.border
        Text {
            id: label
            anchors.centerIn: parent
            width: Math.min(implicitWidth, pill.width - 44)
            text: root.own ? root.text + "  ✕" : root.text
            textFormat: Text.PlainText; elide: Text.ElideRight
            font.family: Theme.sans; font.pixelSize: Theme.small + 4
            color: pill.dark ? Theme.paper : Theme.ink
        }
    }
    MouseArea { id: area; anchors.fill: parent; onClicked: { App.log("tap " + (root.own ? "Remove tag" : "Add tag")); root.clicked() } }
}
