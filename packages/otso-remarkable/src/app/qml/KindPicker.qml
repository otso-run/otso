import QtQuick

// Post types as a row of icons with their names under them, like the tool palette in the
// reMarkable interface. Article, Note and Photo come first; `except` leaves some out. In a menu the other
// types are behind More, except the current one.
Flow {
    id: root
    property var kinds: App.kinds
    property var except: []
    property string current: ""
    property bool menu: false        // one type per line, icon beside the name: the composer's dropdown
    property bool more: false        // a menu's other types are showing
    signal chosen(string key)
    spacing: 8
    readonly property var ordered: {
        const first = ["article", "note", "photo"]
        const all = (kinds || []).filter(function (k) { return root.except.indexOf(k.key) < 0 })
        const top = all.filter(function (k) { return first.indexOf(k.key) >= 0 })
                       .sort(function (a, b) { return first.indexOf(a.key) - first.indexOf(b.key) })
        const rest = all.filter(function (k) { return first.indexOf(k.key) < 0 })
        if (!root.menu || root.more || top.length === 0 || rest.length === 0) return top.concat(rest)
        return top.concat(rest.filter(function (k) { return k.key === root.current }), [{ key: "more", title: "More" }])
    }
    Repeater {
        model: root.ordered
        Rectangle {
            readonly property bool on: root.current === modelData.key
            width: root.menu ? root.width : 150; height: root.menu ? 84 : 132
            radius: 8
            color: Theme.paper
            border.width: m.pressed ? Theme.border : 0
            border.color: Theme.ink
            Image {
                x: root.menu ? 20 : (parent.width - width) / 2
                y: root.menu ? (parent.height - height) / 2 : 14
                width: root.menu ? 44 : 56; height: width
                source: "qrc:/icons/" + modelData.key + ".png"
                sourceSize: Qt.size(96, 96)
                smooth: true; mipmap: true
            }
            Text {
                x: root.menu ? 88 : (parent.width - implicitWidth) / 2
                y: root.menu ? (parent.height - implicitHeight) / 2 : 82
                text: modelData.title
                font.family: Theme.sans; font.pixelSize: Theme.small; font.bold: parent.on
            }
            Rectangle { visible: parent.on && root.menu; x: 0; width: 6; height: parent.height - 24; anchors.verticalCenter: parent.verticalCenter; color: Theme.ink }
            Rectangle { visible: parent.on && !root.menu; anchors.horizontalCenter: parent.horizontalCenter; anchors.bottom: parent.bottom; anchors.bottomMargin: 6; width: 48; height: 4; color: Theme.ink }
            MouseArea { id: m; anchors.fill: parent; onClicked: {
                App.log("kind " + modelData.key)
                if (modelData.key === "more") root.more = true; else root.chosen(modelData.key)
            } }
        }
    }
}
