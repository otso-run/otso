import QtQuick

// Post types as a row of icons with their names under them, like the tool palette in the
// reMarkable interface. Note and Article come first; `except` leaves some out.
Flow {
    id: root
    property var kinds: App.kinds
    property var except: []
    property string current: ""
    signal chosen(string key)
    spacing: 8
    readonly property var ordered: {
        const first = ["note", "article"]
        const all = (kinds || []).filter(function (k) { return root.except.indexOf(k.key) < 0 })
        return all.filter(function (k) { return first.indexOf(k.key) >= 0 })
                  .sort(function (a, b) { return first.indexOf(a.key) - first.indexOf(b.key) })
                  .concat(all.filter(function (k) { return first.indexOf(k.key) < 0 }))
    }
    Repeater {
        model: root.ordered
        Rectangle {
            readonly property bool on: root.current === modelData.key
            width: 150; height: 132
            radius: 8
            color: Theme.paper
            border.width: m.pressed ? Theme.border : 0
            border.color: Theme.ink
            Image {
                anchors.horizontalCenter: parent.horizontalCenter
                y: 14
                width: 56; height: 56
                source: "qrc:/icons/" + modelData.key + ".png"
                sourceSize: Qt.size(96, 96)
                smooth: true; mipmap: true
            }
            Text {
                anchors.horizontalCenter: parent.horizontalCenter
                y: 82
                text: modelData.title
                font.family: Theme.sans; font.pixelSize: Theme.small; font.bold: parent.on
            }
            Rectangle { visible: parent.on; anchors.horizontalCenter: parent.horizontalCenter; anchors.bottom: parent.bottom; anchors.bottomMargin: 6; width: 48; height: 4; color: Theme.ink }
            MouseArea { id: m; anchors.fill: parent; onClicked: { App.log("kind " + modelData.key); root.chosen(modelData.key) } }
        }
    }
}
