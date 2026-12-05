import QtQuick

// The same settings as the iOS app's (except the archive), plus the tablet's screen refresh.
Page {
    id: root
    property var nav
    property var arg
    readonly property var pr: App.prefs
    property bool confirmSignOut: false
    title: "Settings"
    onBackTapped: nav.back()

    Text { text: "Account"; font.family: Theme.sans; font.pixelSize: Theme.large; font.bold: true }
    Text { text: App.signedIn ? "Signed in to " + App.site : "Not signed in"; font.family: Theme.sans; font.pixelSize: Theme.body }
    Row {
        spacing: Theme.gap
        Btn { small: true; text: App.signedIn ? "Sign in again" : "Sign in"; onClicked: root.nav.show("SignIn") }
        Btn { small: true; visible: App.signedIn; text: root.confirmSignOut ? "Sign out? Tap again" : "Sign out"; primary: root.confirmSignOut
              onClicked: { if (root.confirmSignOut) { App.signOut(); root.confirmSignOut = false } else root.confirmSignOut = true } }
        Btn { small: true; visible: App.signedIn; text: "Reload posts and settings from the site"; onClicked: App.sync() }
    }
    Text {
        visible: root.confirmSignOut
        width: parent.width; wrapMode: Text.Wrap
        text: "Signing out removes the token and the post list from the tablet. Drafts stay."
        font.family: Theme.sans; font.pixelSize: Theme.small
    }

    Rectangle { width: parent.width; height: 1; color: Theme.rule }
    Text { text: "Post types"; font.family: Theme.sans; font.pixelSize: Theme.large; font.bold: true }
    Text { text: "Shown when you start a new post. The format is what each type starts in."; font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint }
    Repeater {
        model: App.allKinds
        Row {
            spacing: Theme.gap
            Toggle { width: 360; text: modelData.title; checked: !modelData.hidden; onToggled: (c) => App.setKindHidden(modelData.key, !c) }
            Choice { width: 900; visible: modelData.formats.length > 1; options: modelData.formats; current: modelData.format
                     onChosen: (key) => App.setKindFormat(modelData.key, key) }
        }
    }
    Choice {
        width: parent.width
        label: "Default text format"
        options: [{ key: "plain", title: "Plain text" }, { key: "markdown", title: "Markdown" }, { key: "html", title: "HTML" }]
        current: root.pr.format
        onChosen: (key) => App.setPref("format", key)
    }
    Toggle { text: "Send HTML as HTML content (turn off if your site wants plain text)"; checked: root.pr.htmlContent; onToggled: (c) => App.setPref("htmlContent", c) }
    Choice { width: parent.width; label: "Weight unit"; options: ["lb", "kg"]; current: root.pr.weightUnit; onChosen: (key) => App.setPref("weightUnit", key) }

    Rectangle { width: parent.width; height: 1; color: Theme.rule }
    Text { text: "Your site's Micropub fields"; font.family: Theme.sans; font.pixelSize: Theme.large; font.bold: true }
    Row {
        width: parent.width; spacing: Theme.gap
        Field { width: (parent.width - Theme.gap) / 2; label: "Slug property"; text: root.pr.slugField; onEdited: (t) => App.setPref("slugField", t) }
        Field { width: (parent.width - Theme.gap) / 2; label: "Syndication property"; text: root.pr.syndicationField; onEdited: (t) => App.setPref("syndicationField", t) }
    }

    Rectangle { width: parent.width; height: 1; color: Theme.rule }
    Text { text: "Time zone"; font.family: Theme.sans; font.pixelSize: Theme.large; font.bold: true }
    Choice {
        width: parent.width
        label: "Times are shown in " + root.pr.timeZoneName + ". The tablet's own clock is UTC, so Automatic uses the offset on your newest post."
        options: App.timeZones()
        current: root.pr.timeZone
        onChosen: (key) => App.setPref("timeZone", key)
    }

    Rectangle { width: parent.width; height: 1; color: Theme.rule }
    Text { text: "Screen"; font.family: Theme.sans; font.pixelSize: Theme.large; font.bold: true }
    Choice {
        width: parent.width
        label: "Refresh while drawing (Pen is fastest)"
        options: ["Pen", "Mono", "Animation", "UI", "default"]
        current: root.pr.drawingMode
        onChosen: (key) => App.setPref("drawingMode", key)
    }
    Toggle { text: "Full refresh when changing screens (clears ghosting)"; checked: root.pr.fullRefresh; onToggled: (c) => App.setPref("fullRefresh", c) }
    Choice {
        width: parent.width
        label: "Refresh while scrolling (faster modes leave some ghosting until it stops)"
        options: ["Animation", "Pen", "Mono", "UI", "default"]
        current: root.pr.scrollMode
        onChosen: (key) => App.setPref("scrollMode", key)
    }
    Choice {
        width: parent.width
        label: "Refresh while typing (fast while keys are coming, a clean redraw when you pause; \"default\" turns it off)"
        options: ["Pen", "Mono", "Animation", "UI", "default"]
        current: root.pr.typingMode
        onChosen: (key) => App.setPref("typingMode", key)
    }

    Rectangle { width: parent.width; height: 1; color: Theme.rule }
    Text { text: "Keyboard"; font.family: Theme.sans; font.pixelSize: Theme.large; font.bold: true }
    Text {
        width: parent.width; wrapMode: Text.Wrap
        text: Theme.keys("Ctrl+N new note · Ctrl+Enter publish · Ctrl+S save draft · Ctrl+D details · Ctrl+P draw · Ctrl+F search · Ctrl+R refresh · Esc or Ctrl+W back · Ctrl+H home · Page Up/Down · Ctrl+Q quit")
        font.family: Theme.sans; font.pixelSize: Theme.small
    }
    Text { text: "Otso for reMarkable " + App.version; font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint }

    Rectangle { width: parent.width; height: 1; color: Theme.rule }
    Btn { text: "Quit Otso and return to reMarkable"; outlined: true; onClicked: App.quit() }
}
