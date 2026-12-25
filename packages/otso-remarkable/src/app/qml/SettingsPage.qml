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
    actions: [ Btn { text: "Switch to reMarkable"; outlined: true; small: true; onClicked: root.nav.leave() } ]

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
    Text { text: "Drafts hub"; font.family: Theme.sans; font.pixelSize: Theme.large; font.bold: true }
    readonly property var hub: App.hub
    Text {
        width: parent.width; wrapMode: Text.Wrap
        text: root.hub.isOn
              ? "Drafts sync with " + root.hub.url.replace("https://", "") + ", signed in with your site. A draft changed on two devices keeps both changes, and the draft you have open updates as others type. Drafts on GitHub are paused."
              : "Your own drafts hub keeps drafts in step on every device, merges changes made in two places, and shares the open draft live. Enter its address (for example drafts.example.com). It takes over from drafts on GitHub, and the tablet's drafts go to it on the first sync."
        font.family: Theme.sans; font.pixelSize: Theme.small
    }
    Field { width: 600; label: "Hub address"; text: root.hub.url.replace("https://", ""); onAccepted: root.hub.setUrl(input.text) }
    Column {
        visible: root.hub.isOn
        width: parent.width; spacing: 10
        Text { visible: text !== ""; text: root.hub.status; font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint }
        Row {
            spacing: Theme.gap
            Btn { small: true; icon: "refresh"; text: root.hub.busy ? "Syncing…" : "Sync now"; enabled: !root.hub.busy; onClicked: root.hub.syncNow() }
            Btn { small: true; property bool sure: false; text: sure ? "Turn off? Tap again" : "Turn off"; outlined: sure
                  onClicked: { if (sure) root.hub.turnOff(); else sure = true } }
        }
    }
    Text { visible: root.hub.problem !== ""; width: parent.width; wrapMode: Text.Wrap; text: root.hub.problem; font.family: Theme.sans; font.pixelSize: Theme.small; font.bold: true }

    Rectangle { width: parent.width; height: 1; color: Theme.rule }
    Text { text: "Drafts on GitHub"; font.family: Theme.sans; font.pixelSize: Theme.large; font.bold: true }
    readonly property var gh: App.github
    property bool pickingRepo: false
    Text {
        width: parent.width; wrapMode: Text.Wrap
        visible: root.gh.state === "off"
        text: "Keep every draft in a GitHub repository, as Markdown files, and continue drafts started on your phone or computer. The same files as the iPhone app."
        font.family: Theme.sans; font.pixelSize: Theme.small
    }
    Btn { visible: root.gh.state === "off"; icon: "git"; text: root.gh.busy ? "Asking GitHub…" : "Connect GitHub"; outlined: true; enabled: !root.gh.busy; onClicked: root.gh.startSignIn() }
    Column {
        visible: root.gh.state === "code"
        width: parent.width; spacing: 10
        Text { width: parent.width; wrapMode: Text.Wrap; text: "On your phone or computer, go to " + root.gh.verificationUrl.replace("https://", "") + " and enter this code:"; font.family: Theme.sans; font.pixelSize: Theme.body }
        Text { text: root.gh.userCode; font.family: Theme.mono; font.pixelSize: 72; font.bold: true }
        Text { text: "Waiting for GitHub…"; font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint }
        Btn { small: true; text: "Cancel"; onClicked: root.gh.cancelSignIn() }
    }
    Column {
        visible: root.gh.state === "choosing" || (root.gh.state === "on" && root.pickingRepo)
        width: parent.width; spacing: 10
        Text { width: parent.width; wrapMode: Text.Wrap; text: "Signed in to GitHub as " + root.gh.login + ". Pick the repository for your drafts (use the same one as on your iPhone):"; font.family: Theme.sans; font.pixelSize: Theme.body }
        Btn { small: true; outlined: true; text: "Create a private repository, otso-drafts"; enabled: !root.gh.busy; onClicked: { root.pickingRepo = false; root.gh.createRepository("otso-drafts") } }
        Text { visible: root.gh.busy; text: "Loading…"; font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint }
        Flow {
            width: parent.width; spacing: 12
            Repeater {
                model: root.gh.repositories
                Btn { small: true; text: modelData.name + (modelData.private ? "" : " (public)"); checked: modelData.name === root.gh.repository
                      onClicked: { root.pickingRepo = false; root.gh.chooseRepository(modelData.name) } }
            }
        }
    }
    Column {
        visible: root.gh.state === "on" && !root.pickingRepo
        width: parent.width; spacing: 10
        Text { width: parent.width; wrapMode: Text.Wrap; text: "Drafts sync with " + root.gh.repository + (root.gh.folder ? ", in " + root.gh.folder + "/" : "") + " (signed in as " + root.gh.login + ")."; font.family: Theme.sans; font.pixelSize: Theme.body }
        Text { visible: text !== ""; text: root.gh.status; font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint }
        Field { width: 500; label: "Folder"; text: root.gh.folder; onAccepted: root.gh.setFolder(input.text) }
        Row {
            spacing: Theme.gap
            Btn { small: true; icon: "refresh"; text: root.gh.busy ? "Syncing…" : "Sync now"; enabled: !root.gh.busy; onClicked: root.gh.syncNow() }
            Btn { small: true; text: "Change repository"; onClicked: { root.pickingRepo = true; root.gh.loadRepositories() } }
            Btn { small: true; property bool sure: false; text: sure ? "Disconnect? Tap again" : "Disconnect"; outlined: sure
                  onClicked: { if (sure) root.gh.disconnect(); else sure = true } }
        }
    }
    Text { visible: root.gh.problem !== ""; width: parent.width; wrapMode: Text.Wrap; text: root.gh.problem; font.family: Theme.sans; font.pixelSize: Theme.small; font.bold: true }

    Rectangle { width: parent.width; height: 1; color: Theme.rule }
    Text { text: "Post types"; font.family: Theme.sans; font.pixelSize: Theme.large; font.bold: true }
    Text { text: "Shown when you start a new post. The format is what each type starts in."; font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint }
    Repeater {
        model: App.allKinds
        Row {
            spacing: Theme.gap
            Toggle { width: 360; text: modelData.title; checked: !modelData.hidden; onToggled: (c) => App.setKindHidden(modelData.key, !c) }
            Choice { width: root.flick.width - 360 - 2 * Theme.gap; visible: modelData.formats.length > 1; options: modelData.formats; current: modelData.format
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
        label: "Orientation (automatic is landscape with the Type Folio, and portrait with an on-screen keyboard without it)"
        options: [{ key: "auto", title: "Automatic" }, { key: "portrait", title: "Portrait" }, { key: "landscape", title: "Landscape" }]
        current: root.pr.orientation
        onChosen: (key) => App.setPref("orientation", key)
    }
    Choice {
        width: parent.width
        label: "Sleep when Otso isn't used for this many minutes (it stays awake on its charging cable)"
        options: ["5", "10", "20", "60", { key: "0", title: "Never" }]
        current: String(root.pr.sleepAfter)
        onChosen: (key) => App.setPref("sleepAfter", Number(key))
    }
    Toggle { visible: App.tablet.hasCover; text: "Sleep when the cover closes"; checked: root.pr.coverSleep; onToggled: (c) => App.setPref("coverSleep", c) }
    Choice {
        width: parent.width
        label: "Refresh while drawing (Pen is fastest)"
        options: ["Pen", "Mono", "Animation", "UI", "default"]
        current: root.pr.drawingMode
        onChosen: (key) => App.setPref("drawingMode", key)
    }
    Choice {
        width: parent.width
        label: "Drawings in posts (white on gray reads on light and dark pages)"
        options: ["White on gray", "Black on clear"]
        current: root.pr.drawingStyle
        onChosen: (key) => App.setPref("drawingStyle", key)
    }
    Choice {
        width: parent.width
        label: "Refresh everywhere else: menus, lists, moving between screens (faster modes may leave ghosting; Alt+Shift+R clears it)"
        options: ["default", "UI", "Mono", "Animation", "Pen"]
        current: root.pr.uiMode
        onChosen: (key) => App.setPref("uiMode", key)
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
        text: Theme.keys("Ctrl+N new note · Ctrl+Enter publish · Ctrl+S save draft · Ctrl+D details · Ctrl+P draw · Ctrl+F search · Ctrl+R refresh · Esc or Ctrl+W back · Ctrl+H home · Page Up/Down · Ctrl+Q reload · Ctrl+Shift+Q back to reMarkable")
        font.family: Theme.sans; font.pixelSize: Theme.small
    }

    Rectangle { width: parent.width; height: 1; color: Theme.rule }
    Btn { small: true; text: "What's new"; onClicked: root.nav.whatsNew() }
    Text { text: "Otso for reMarkable " + App.version + "\nBuilt " + App.builtAt; font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint }
}
