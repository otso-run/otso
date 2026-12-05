import QtQuick

// A labelled on/off box.
Item {
    id: root
    property string text
    property bool checked
    signal toggled(bool checked)
    implicitWidth: row.implicitWidth
    implicitHeight: Theme.tap - 10
    Row {
        id: row
        anchors.verticalCenter: parent.verticalCenter
        spacing: 16
        Rectangle {
            width: 40; height: 40
            border.width: 2; border.color: Theme.ink; radius: 4
            Text { anchors.centerIn: parent; text: root.checked ? "✓" : ""; font.pixelSize: 32 }
        }
        Text { anchors.verticalCenter: parent.verticalCenter; text: root.text; font.family: Theme.sans; font.pixelSize: Theme.body }
    }
    MouseArea {
        anchors.fill: parent
        anchors.margins: -6
        onClicked: { App.log("toggled " + root.text); root.toggled(!root.checked) }
    }
}
