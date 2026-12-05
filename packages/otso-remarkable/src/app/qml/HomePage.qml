import QtQuick

// Posts on the site (searchable), drafts on the tablet, and buttons to write something new.
Page {
    id: root
    property var nav
    property var arg
    title: "Otso"
    back: false
    onBackTapped: {}
    property bool choosing: false

    actions: [
        Btn { text: "Settings"; small: true; onClicked: root.nav.show("Settings") },
        Btn { text: "Quit"; small: true; onClicked: App.quit() }
    ]

    Shortcut { sequence: "Ctrl+F"; onActivated: search.input.forceActiveFocus() }
    Shortcut { sequence: "Ctrl+R"; onActivated: App.sync() }

    Column {
        width: parent.width
        spacing: Theme.gap
        visible: !App.signedIn
        Text { text: "Sign in to your website to see your posts and publish."; font.family: Theme.sans; font.pixelSize: Theme.body }
        Btn { text: "Sign in"; primary: true; onClicked: root.nav.show("SignIn") }
    }

    // New post: the common types up front, the rest one tap away.
    Flow {
        width: parent.width
        spacing: 14
        visible: App.signedIn
        Btn { text: "New note"; primary: true; key: "Ctrl+N"; onClicked: { App.newDraft("note"); root.nav.show("Composer") } }
        Btn { text: "New drawing"; onClicked: { App.newDraft("photo"); root.nav.show("Composer"); root.nav.show("Drawing") } }
        Repeater {
            model: root.choosing ? App.kinds : []
            Btn {
                visible: modelData.key !== "note"
                text: modelData.title; small: true
                onClicked: { root.choosing = false; App.newDraft(modelData.key); root.nav.show("Composer") }
            }
        }
        Btn { text: root.choosing ? "Fewer" : "More types…"; small: true; onClicked: root.choosing = !root.choosing }
    }

    // Drafts kept on the tablet, and posts waiting in the queue.
    Column {
        width: parent.width
        spacing: 10
        visible: App.signedIn && (App.drafts.length > 0 || App.pendingCount > 0)
        Row {
            spacing: Theme.gap
            Text { text: "Drafts"; font.family: Theme.sans; font.pixelSize: Theme.large; font.bold: true; anchors.verticalCenter: parent.verticalCenter }
            Btn { visible: App.pendingCount > 0; small: true; text: App.pendingCount + " waiting to send"; onClicked: root.nav.show("Outbox") }
        }
        Repeater {
            model: App.drafts
            Row {
                width: parent.width
                spacing: Theme.gap
                Rectangle {
                    width: parent.width - del.width - Theme.gap
                    height: Theme.tap
                    border.width: Theme.border; radius: 8
                    Text {
                        x: 18; anchors.verticalCenter: parent.verticalCenter
                        width: parent.width - 36
                        elide: Text.ElideRight
                        text: (modelData.editing ? "Editing · " : modelData.kindTitle + " · ") + modelData.title + "   " + modelData.date
                        font.family: Theme.sans; font.pixelSize: Theme.body
                    }
                    MouseArea { anchors.fill: parent; onClicked: { App.openDraft(modelData.id); root.nav.show("Composer") } }
                }
                Btn {
                    id: del
                    property bool sure: false
                    text: sure ? "Delete?" : "Delete"; small: true; primary: sure
                    anchors.verticalCenter: parent.verticalCenter
                    onClicked: { if (sure) App.deleteDraft(modelData.id); else sure = true }
                }
            }
        }
    }

    // Posts on the site.
    Row {
        width: parent.width
        spacing: Theme.gap
        visible: App.signedIn
        Text { text: "Posts"; font.family: Theme.sans; font.pixelSize: Theme.large; font.bold: true; anchors.verticalCenter: parent.verticalCenter }
        Field {
            id: search
            width: parent.width - 480
            placeholder: "Search posts (Ctrl+F)"
            anchors.verticalCenter: parent.verticalCenter
            onEdited: (t) => App.query = t
        }
        Btn { text: App.syncing ? "Loading…" : "Refresh"; small: true; enabled: !App.syncing; anchors.verticalCenter: parent.verticalCenter; onClicked: App.sync() }
    }
    // While posts load: a plain count, and an outlined bar filled in black when the total can be estimated.
    Column {
        width: parent.width
        spacing: 10
        visible: App.signedIn && App.syncing
        Text { text: App.syncText; font.family: Theme.sans; font.pixelSize: Theme.body }
        Rectangle {
            visible: App.syncExpected > 0
            width: parent.width; height: 20
            border.width: Theme.border; border.color: Theme.ink
            Rectangle {
                x: 4; y: 4; height: parent.height - 8
                width: (parent.width - 8) * Math.min(1, App.syncLoaded / Math.max(1, App.syncExpected))
                color: Theme.ink
            }
        }
    }
    Text {
        visible: App.signedIn && !App.syncing
        text: App.libraryNote + (App.query ? " · " + App.posts.length + " match" : "")
        font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
    }

    Repeater {
        // Long lists are cut to keep the screen quick; search finds the rest.
        model: App.signedIn ? App.posts.slice(0, 200) : []
        Rectangle {
            width: parent.width
            height: col.implicitHeight + 28
            border.width: 0
            Rectangle { anchors.bottom: parent.bottom; width: parent.width; height: 1; color: Theme.rule }
            Column {
                id: col
                y: 14
                width: parent.width
                spacing: 4
                Text {
                    width: parent.width
                    text: modelData.title
                    elide: Text.ElideRight
                    font.family: Theme.sans; font.pixelSize: Theme.body; font.bold: modelData.name !== ""
                }
                Text {
                    width: parent.width
                    elide: Text.ElideRight
                    text: [modelData.kindTitle, modelData.date, modelData.isDraft ? "Draft" : "", modelData.copies].filter(function (s) { return s }).join(" · ")
                    font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
                }
            }
            MouseArea { anchors.fill: parent; onClicked: root.nav.show("Post", modelData.url) }
        }
    }
    Text {
        visible: App.signedIn && App.posts.length > 200
        text: "Showing the newest 200. Search to find older posts."
        font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
    }
}
