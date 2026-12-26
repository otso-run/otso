import QtQuick
import Otso

// Draw with the Marker or a finger. The canvas uses the tablet's fast "Pen" refresh, so lines appear as you draw.
// The eraser end of the Marker erases. Add puts the drawing, cropped to what you drew, in the post.
Item {
    id: root
    property var nav
    property var arg
    property string error: ""
    property alias pen: pen

    Rectangle {
        id: bar
        width: parent.width
        height: Theme.tap + 32
        Row {
            x: Theme.pad
            anchors.verticalCenter: parent.verticalCenter
            spacing: Theme.gap
            Btn { text: "Cancel"; onClicked: root.nav.back() }
            Btn { text: "Clear"; onClicked: pen.clear() }
            Field { id: alt; width: 760; placeholder: "Describe the drawing (alt text)"; anchors.verticalCenter: parent.verticalCenter }
        }
        Btn {
            anchors.right: parent.right; anchors.rightMargin: Theme.pad
            anchors.verticalCenter: parent.verticalCenter
            text: "Add to post"; primary: true
            enabled: pen.strokes > 0
            onClicked: {
                const path = App.drawingPath()
                if (!pen.savePng(path, App.prefs.drawingStyle)) { root.error = "Couldn't save the drawing."; return }
                App.addDrawing(path, alt.text, root.arg && root.arg.at !== undefined ? root.arg.at : -1)
                root.nav.back()
            }
        }
        Rectangle { anchors.bottom: parent.bottom; width: parent.width; height: Theme.border; color: Theme.ink }
    }

    Item {
        anchors { top: bar.bottom; left: parent.left; right: parent.right; bottom: parent.bottom }
        PenCanvas { id: pen; anchors.fill: parent; onStatusChanged: App.used() }   // it reads the Marker itself, so say it's in use
        FastMode { id: fast; anchors.fill: parent; mode: App.prefs.drawingMode }
        Text {
            anchors.centerIn: parent
            visible: pen.strokes === 0
            text: root.error || (App.onTablet ? "Draw here with the Marker or a finger." : pen.status)
            font.family: Theme.sans; font.pixelSize: Theme.body; color: Theme.rule
        }
    }
    Component.onCompleted: App.log("drawing: " + pen.status + " · " + fast.status)
}
