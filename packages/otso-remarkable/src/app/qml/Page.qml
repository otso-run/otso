import QtQuick

// One screen: a bar with Back, a title and actions, then content that pages up and down.
// Paging instead of smooth scrolling suits e-ink: each page is one clean redraw.
Item {
    id: root
    property string title
    property bool back: true
    property alias actions: actionRow.data
    default property alias content: body.data
    property alias flick: flick
    property int bodySpacing: Theme.gap
    property bool chrome: true          // false hides the bar and the page buttons (the editor's focus mode)
    property Component footer: null     // a bar fixed along the bottom, such as the formatting bar
    signal backTapped()
    // Opens the shortcuts cheatsheet in Main (pages are loaded inside it, so its `shortcuts` is in scope).
    function showShortcuts() { shortcuts.toggle() }

    Rectangle {
        id: bar
        width: parent.width
        height: root.chrome ? Theme.tap + 2 * 16 : 0
        visible: root.chrome
        color: Theme.paper
        Row {
            id: lead
            x: Theme.pad
            anchors.verticalCenter: parent.verticalCenter
            spacing: Theme.gap
            Btn { visible: root.back; icon: "back"; name: "Back"; onClicked: root.backTapped() }
            Text {
                anchors.verticalCenter: parent.verticalCenter
                text: root.title
                font.family: Theme.sans; font.pixelSize: Theme.body; font.bold: true
                elide: Text.ElideRight
                width: Math.min(implicitWidth, root.width - actionRow.width - 3 * Theme.pad - (root.back ? 200 : 0))
            }
        }
        Row {
            id: actionRow
            anchors.right: helpBtn.left; anchors.rightMargin: 14
            anchors.verticalCenter: parent.verticalCenter
            spacing: 14
        }
        Btn {
            id: helpBtn
            icon: "help"; name: "Shortcuts"; small: true
            anchors.right: parent.right; anchors.rightMargin: Theme.pad
            anchors.verticalCenter: parent.verticalCenter
            onClicked: root.showShortcuts()
        }
        Rectangle { anchors.bottom: parent.bottom; width: parent.width; height: 1; color: Theme.ink }
    }

    Flickable {
        id: flick
        anchors { top: bar.bottom; left: parent.left; right: parent.right; bottom: footerLoader.top }
        anchors.leftMargin: Theme.pad; anchors.rightMargin: Theme.pad + (pager.visible ? pager.width + 12 : 0)
        contentWidth: width
        contentHeight: body.implicitHeight + body.y + Theme.pad
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        flickDeceleration: 100000
        function page(dir) {
            contentY = Math.max(0, Math.min(contentHeight - height, contentY + dir * (height - 120)))
        }
        Column {
            id: body
            y: root.chrome ? Theme.pad : 3 * Theme.pad   // focus mode: a quiet margin above the words
            // One reading column in the middle of the page, not text running edge to edge.
            width: Math.min(flick.width, Theme.column)
            x: (flick.width - width) / 2
            spacing: root.bodySpacing
        }
    }

    // While the list moves, a fast black-and-white refresh (some ghosting); the normal mode returns
    // a moment after it stops, which redraws the area cleanly.
    Loader {
        anchors.fill: flick
        active: App.prefs.scrollMode !== "default" && (flick.moving || settle.running)
        sourceComponent: Component { FastMode { mode: App.prefs.scrollMode } }
    }
    Timer { id: settle; interval: 400 }
    Connections { target: flick; function onMovementEnded() { settle.restart() } }

    Loader {
        id: footerLoader
        anchors { left: parent.left; right: parent.right; bottom: parent.bottom }
        height: item && item.visible ? item.implicitHeight : 0
        sourceComponent: root.footer
    }

    Column {
        id: pager
        visible: root.chrome && flick.contentHeight > flick.height + 4
        anchors.right: parent.right; anchors.rightMargin: 12
        anchors.top: flick.top; anchors.topMargin: Theme.pad
        spacing: 12
        Btn { text: "▲"; name: "Page up"; enabled: flick.contentY > 0; onClicked: flick.page(-1) }
        Text {
            anchors.horizontalCenter: parent.horizontalCenter
            text: Math.floor(flick.contentY / Math.max(1, flick.height - 120)) + 1 + "/" + Math.ceil((flick.contentHeight - 120) / Math.max(1, flick.height - 120))
            font.family: Theme.sans; font.pixelSize: Theme.small
        }
        Btn { text: "▼"; enabled: flick.contentY < flick.contentHeight - flick.height - 1; onClicked: flick.page(1) }
    }

    Keys.onPressed: (event) => {
        if (event.key === Qt.Key_PageDown) { flick.page(1); event.accepted = true }
        else if (event.key === Qt.Key_PageUp) { flick.page(-1); event.accepted = true }
    }
}
