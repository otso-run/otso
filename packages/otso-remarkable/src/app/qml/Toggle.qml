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
            width: 52; height: 52
            border.width: 3; border.color: Theme.ink; radius: 6
            Text { anchors.centerIn: parent; text: root.checked ? "✓" : ""; font.pixelSize: 40; font.bold: true }
        }
        Text { anchors.verticalCenter: parent.verticalCenter; text: root.text; font.family: Theme.sans; font.pixelSize: Theme.body }
    }
    MouseArea {
        anchors.fill: parent
        anchors.margins: -6
        onClicked: { App.log("toggled " + root.text); root.toggled(!root.checked) }
    }
}
