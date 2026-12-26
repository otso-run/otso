import QtQuick

// One screen: a bar with Back, a title and actions, then content that pages up and down.
// Paging instead of smooth scrolling suits e-ink: each page is one clean redraw.
Item {
    id: root
    property string title
    property bool back: true
    property alias actions: actionRow.data
    property alias leading: lead.data   // more on the left of the bar, after Back
    default property alias content: body.data
    property alias flick: flick
    property int bodySpacing: Theme.gap
    property bool chrome: true          // false hides the bar and the page buttons (the editor's focus mode)
    property alias scrubFinger: pager.fingerY   // screenshots only: where a finger rests on the scrubber
    // Or, for a list longer than what's loaded: [{ f, label }] with f from 0 to 1 down the whole list,
    // scrubView the [top, bottom] fractions on screen, and scrubbed(i) when a mark is chosen.
    property var scrubMarks: []
    property var scrubView: [0, 1]
    signal scrubbed(int i)
    property var marks: []              // [{ y, label }] in content coordinates: the scrubber's months
    readonly property alias footerItem: footerLoader.item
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
            anchors.right: syncBtn.visible ? syncBtn.left : battery.visible ? battery.left : parent.right; anchors.rightMargin: syncBtn.visible || battery.visible ? 14 : Theme.pad
            anchors.verticalCenter: parent.verticalCenter
            spacing: 14
        }
        // Posts waiting to send: a sync icon (crossed out while offline) that opens the outbox.
        Btn {
            id: syncBtn
            visible: App.pendingCount > 0
            icon: App.online ? "upload" : "sync-off"; name: "Waiting to send"; small: true
            anchors.right: battery.visible ? battery.left : parent.right; anchors.rightMargin: battery.visible ? 14 : Theme.pad
            anchors.verticalCenter: parent.verticalCenter
            onClicked: nav.show("Outbox")
        }
        Battery { id: battery; anchors.right: parent.right; anchors.rightMargin: Theme.pad; anchors.verticalCenter: parent.verticalCenter }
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
        // A slow drag follows the finger. A quick swipe turns a page from where it began, in one redraw: the finger's
        // own distance would take many swipes down a long page, each a run of slow e-ink frames.
        property real swipeFrom: 0
        property double swipeAt: 0
        onMovementStarted: { swipeFrom = contentY; swipeAt = Date.now() }
        onFlickStarted: {
            cancelFlick()
            const moved = contentY - swipeFrom
            if (moved === 0 || Date.now() - swipeAt > 400) return
            contentY = Math.max(0, Math.min(contentHeight - height, swipeFrom + (moved > 0 ? 1 : -1) * (height - 120)))
        }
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

    // The scrubber: a rail of ticks down the right edge, one per month when the page gives marks
    // (Home's lists), otherwise one per screenful. Ticks near what's on screen are long and black.
    // Drag or tap to choose; the list jumps once, on release, so the e-ink redraws once.
    Item {
        id: pager
        visible: root.chrome && (flick.contentHeight > flick.height + 4 || root.scrubMarks.length > 1)
        width: 56
        anchors.right: parent.right; anchors.rightMargin: 8
        anchors.top: flick.top; anchors.topMargin: Theme.pad
        anchors.bottom: flick.bottom; anchors.bottomMargin: Theme.pad

        readonly property real total: Math.max(1, flick.contentHeight)
        readonly property real viewTop: (root.scrubMarks.length > 0 ? root.scrubView[0] : flick.contentY / total) * height
        readonly property real viewBottom: (root.scrubMarks.length > 0 ? root.scrubView[1] : (flick.contentY + flick.height) / total) * height
        // Built once the page is complete: while a page's items are being created its height grows
        // with each one, and recounting the ticks every time made long pages (Settings) take seconds.
        property bool ready: false
        Component.onCompleted: Qt.callLater(function () { pager.ready = true })
        readonly property var ticks: {
            if (!ready) return []
            if (root.scrubMarks.length > 0)   // the page's own scale: the whole list, not just what's loaded
                return root.scrubMarks.map((m, i) => ({ y: m.f * height, label: m.label, at: -1,
                    year: i === 0 || m.label.slice(-4) !== root.scrubMarks[i - 1].label.slice(-4) }))
            if (root.marks.length > 0)
                return root.marks.map((m, i) => ({ y: m.y / total * height, label: m.label, at: m.y,
                    year: i === 0 || m.label.slice(-4) !== root.marks[i - 1].label.slice(-4) }))
            const step = Math.max(1, flick.height - 120), out = []
            for (let at = 0, n = 1; at < flick.contentHeight - flick.height + step; at += step, n++)
                out.push({ y: at / total * height, label: n + " of " + Math.ceil((flick.contentHeight - 120) / step), at: at, year: false })
            return out
        }
        property real fingerY: -1
        readonly property int nearest: {
            if (fingerY < 0 || ticks.length === 0) return -1
            let best = 0
            for (let i = 1; i < ticks.length; i++)
                if (Math.abs(ticks[i].y - fingerY) < Math.abs(ticks[best].y - fingerY)) best = i
            return best
        }

        Repeater {
            model: pager.ticks
            Rectangle {
                readonly property bool near: modelData.y >= pager.viewTop - 24 && modelData.y <= pager.viewBottom + 24
                readonly property bool chosen: index === pager.nearest
                anchors.right: parent.right
                y: Math.min(pager.height - height, modelData.y)
                width: chosen ? 48 : near ? 36 : modelData.year ? 22 : 12
                height: chosen || near ? 3 : 2
                color: chosen || near ? Theme.ink : Theme.faint
            }
        }
        MouseArea {
            anchors.fill: parent
            anchors.leftMargin: -16   // a little wider than the ticks, for a finger
            preventStealing: true
            onPressed: (m) => pager.fingerY = Math.max(0, Math.min(pager.height, m.y))
            onPositionChanged: (m) => pager.fingerY = Math.max(0, Math.min(pager.height, m.y))
            onReleased: {
                const t = pager.ticks[pager.nearest]
                if (t && t.at < 0) root.scrubbed(pager.nearest)
                else if (t) flick.contentY = Math.max(0, Math.min(flick.contentHeight - flick.height, t.at - (root.marks.length > 0 ? 8 : 0)))
                pager.fingerY = -1
            }
            onCanceled: pager.fingerY = -1
        }
        // The label beside the finger.
        Rectangle {
            visible: pager.nearest >= 0
            anchors.right: parent.left; anchors.rightMargin: 8
            y: Math.max(0, Math.min(pager.height - height, pager.fingerY - height / 2))
            width: popLabel.implicitWidth + 32; height: popLabel.implicitHeight + 20
            color: Theme.paper; border.color: Theme.ink; border.width: 2; radius: 6
            Text {
                id: popLabel
                anchors.centerIn: parent
                text: pager.nearest >= 0 ? pager.ticks[pager.nearest].label : ""
                font.family: Theme.sans; font.pixelSize: Theme.body; font.bold: true
            }
        }
    }

    Keys.onPressed: (event) => {
        if (event.key === Qt.Key_PageDown) { flick.page(1); event.accepted = true }
        else if (event.key === Qt.Key_PageUp) { flick.page(-1); event.accepted = true }
    }
}
