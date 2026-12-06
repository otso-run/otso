import QtQuick

// Wi-Fi: the network the tablet is on, the ones in range, and joining one (with a password if it
// needs one). Uses the same Wi-Fi service as the reMarkable interface, so networks saved here are
// the tablet's saved networks.
Page {
    id: root
    property var nav
    property var arg
    property string picked: ""   // the network whose password field or Forget is showing
    title: "Wi-Fi"
    onBackTapped: nav.back()
    actions: [ Btn { visible: Wifi.available; text: Wifi.scanning ? "Scanning…" : "Scan"; small: true; enabled: !Wifi.scanning; onClicked: Wifi.scan() } ]
    Component.onCompleted: Wifi.scan()

    Text {
        width: parent.width; wrapMode: Text.Wrap
        font.family: Theme.sans; font.pixelSize: Theme.body
        text: !Wifi.available ? "Wi-Fi isn't available here."
            : Wifi.state === "connected" ? "Connected to " + Wifi.ssid + (App.online ? "" : ", but your site can't be reached.")
            : Wifi.state === "connecting" ? "Joining " + (Wifi.ssid || "a network") + "…"
            : Wifi.state === "off" ? "Wi-Fi is off. Turn it on in the reMarkable settings."
            : "Not connected."
    }
    Text {
        visible: Wifi.message !== "" && Wifi.state !== "connected"
        width: parent.width; wrapMode: Text.Wrap
        text: Wifi.message
        font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
    }

    Repeater {
        model: Wifi.networks
        Column {
            id: row
            width: parent.width
            readonly property bool open: root.picked === modelData.ssid
            Item {
                width: parent.width
                height: Theme.tap + 16
                // Signal: four bars, filled up to the strength.
                Row {
                    id: bars
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: 4
                    Repeater {
                        model: 4
                        Rectangle {
                            anchors.bottom: parent.bottom
                            width: 10; height: 10 + index * 8
                            color: index < modelData.bars ? Theme.ink : "transparent"
                            border.width: 2; border.color: Theme.ink
                        }
                    }
                }
                Text {
                    x: bars.width + 28
                    anchors.verticalCenter: parent.verticalCenter
                    width: parent.width - x - status.width - 24
                    elide: Text.ElideRight
                    text: modelData.ssid
                    font.family: Theme.sans; font.pixelSize: Theme.body; font.bold: modelData.current
                }
                Row {
                    id: status
                    anchors.right: parent.right; anchors.verticalCenter: parent.verticalCenter
                    spacing: 14
                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        text: modelData.current ? "Connected" : modelData.saved ? "Saved" : ""
                        font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
                    }
                    Image { visible: modelData.secure; source: "qrc:/icons/lock.png"; width: 36; height: 36; anchors.verticalCenter: parent.verticalCenter }
                }
                Rectangle { anchors.bottom: parent.bottom; width: parent.width; height: 1; color: Theme.rule }
                MouseArea {
                    anchors.fill: parent
                    onClicked: {
                        if (!modelData.current && (modelData.saved || !modelData.secure)) { Wifi.join(modelData.ssid, ""); root.picked = ""; return }
                        root.picked = row.open ? "" : modelData.ssid
                        if (root.picked !== "" && !modelData.current) Qt.callLater(function () { pw.input.forceActiveFocus() })
                    }
                }
            }
            // A secure network not saved yet: its password. The current one: Forget.
            Column {
                visible: row.open
                width: parent.width
                spacing: Theme.gap
                topPadding: Theme.gap; bottomPadding: Theme.gap
                Field {
                    id: pw
                    visible: !modelData.current
                    width: Math.min(parent.width, 700)
                    label: "Password"
                    secret: true
                    onAccepted: { Wifi.join(modelData.ssid, text); root.picked = "" }
                }
                Row {
                    spacing: Theme.gap
                    Btn { visible: !modelData.current; text: "Join"; outlined: true; enabled: pw.text.length > 0; onClicked: { Wifi.join(modelData.ssid, pw.text); root.picked = "" } }
                    Btn { visible: modelData.saved; text: "Forget this network"; small: true; onClicked: { Wifi.forget(modelData.ssid); root.picked = "" } }
                    Btn { text: "Cancel"; small: true; onClicked: root.picked = "" }
                }
            }
        }
    }
}
