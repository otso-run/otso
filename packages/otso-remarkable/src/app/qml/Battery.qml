import QtQuick

// The tablet's battery, at the right end of the top bar: an outline filled to its level, the percentage,
// and a bolt while it charges. Hidden when there is no battery to read (on a computer).
Row {
    id: root
    readonly property int level: App.tablet.battery
    visible: level >= 0
    spacing: 8
    Image {
        visible: App.tablet.charging
        anchors.verticalCenter: parent.verticalCenter
        source: "qrc:/icons/charging.png"
        width: 32; height: 32; sourceSize: Qt.size(96, 96); smooth: true; mipmap: true
    }
    Item {
        anchors.verticalCenter: parent.verticalCenter
        width: 50; height: 26
        Rectangle { id: shell; width: 45; height: 26; radius: 5; color: Theme.paper; border.color: Theme.ink; border.width: 3 }
        Rectangle { x: 46; y: 8; width: 4; height: 10; color: Theme.ink }
        Rectangle { x: 6; y: 6; height: 14; width: Math.max(2, Math.round(33 * root.level / 100)); color: Theme.ink }
    }
    Text {
        anchors.verticalCenter: parent.verticalCenter
        text: root.level + "%"
        font.family: Theme.sans; font.pixelSize: Theme.small; font.bold: root.level <= 10
    }
}
