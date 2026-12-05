import QtQuick

// Posts, edits and deletions waiting to reach your site.
Page {
    id: root
    property var nav
    property var arg
    title: "Waiting to send"
    onBackTapped: nav.back()
    actions: [ Btn { text: "Send now"; small: true; primary: true; enabled: App.outbox.length > 0; onClicked: App.sendNow() } ]

    Text {
        visible: App.outbox.length === 0
        text: "Nothing waiting. Everything has reached your site."
        font.family: Theme.sans; font.pixelSize: Theme.body
    }
    Text {
        visible: !App.online && App.outbox.length > 0
        width: parent.width; wrapMode: Text.Wrap
        text: "The tablet can't reach your site right now. These will send by themselves once it can."
        font.family: Theme.sans; font.pixelSize: Theme.body
    }
    Repeater {
        model: App.outbox
        Column {
            width: parent.width
            spacing: 10
            Text { width: parent.width; elide: Text.ElideRight; text: modelData.title; font.family: Theme.sans; font.pixelSize: Theme.body; font.bold: true }
            Text { width: parent.width; wrapMode: Text.Wrap; text: modelData.state; font.family: Theme.sans; font.pixelSize: Theme.small }
            Text { visible: modelData.error !== ""; width: parent.width; wrapMode: Text.Wrap; text: modelData.error; font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint }
            Row {
                spacing: Theme.gap
                visible: modelData.status === "held" || modelData.status === "failed"
                Btn { small: true; text: modelData.status === "held" ? "Send again anyway" : "Try again"; onClicked: App.retry(modelData.id) }
                Btn { small: true; text: modelData.action === "delete" ? "Don't delete" : "Back to drafts"; onClicked: App.returnToDrafts(modelData.id) }
            }
            Rectangle { width: parent.width; height: 1; color: Theme.rule }
        }
    }

    Text { visible: App.receipts.length > 0; text: "Recently sent"; font.family: Theme.sans; font.pixelSize: Theme.large; font.bold: true }
    Repeater {
        model: App.receipts
        Text {
            width: parent.width; elide: Text.ElideRight
            text: modelData.status + " · " + modelData.title + " · " + modelData.date
            font.family: Theme.sans; font.pixelSize: Theme.small
        }
    }
}
