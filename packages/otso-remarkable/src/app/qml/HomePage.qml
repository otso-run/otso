import QtQuick

// Posts on the site (searchable), drafts on the tablet, and buttons to write something new.
Page {
    id: root
    property var nav
    property var arg
    title: ""
    back: false
    onBackTapped: {}
    property bool choosing: false

    // The scrubber's months: where each month starts in the list that's showing.
    // Posts: months across every match, so one drag down the rail spans the whole site.
    scrubMarks: root.showingPosts && App.matchCount > 0
        ? App.postMonths.map(m => ({ f: m.index / App.matchCount, label: m.label, index: m.index })) : []
    scrubView: {
        const n = Math.max(1, App.posts.length), total = Math.max(1, App.matchCount), h = Math.max(1, root.flick.contentHeight)
        return [(App.listStart + root.flick.contentY / h * n) / total, (App.listStart + (root.flick.contentY + root.flick.height) / h * n) / total]
    }
    onScrubbed: (i) => root.jumpToPost(root.scrubMarks[i].index)
    // Shows the post at this place among the matches: scrolls to it if it's loaded, otherwise loads
    // the 200 from there.
    function jumpToPost(index) {
        if (index < App.listStart || index >= App.listStart + App.posts.length) App.showFrom(index)
        Qt.callLater(function () {
            const it = postRows.itemAt(index - App.listStart)
            if (!it) return
            const y = it.mapToItem(root.flick.contentItem, 0, 0).y - 8
            root.flick.contentY = Math.max(0, Math.min(root.flick.contentHeight - root.flick.height, y))
        })
    }
    function updateMarks() {
        const rows = root.showingPosts ? postRows : draftRows
        const out = []
        let last = ""
        for (let i = 0; i < rows.count; i++) {
            const it = rows.itemAt(i)
            if (!it || !it.month || it.month === last) continue
            last = it.month
            out.push({ y: it.mapToItem(root.flick.contentItem, 0, 0).y, label: it.month })
        }
        root.marks = out
    }
    // Keyboard: Up and Down choose a row (marked with a bar at its left), Return opens it.
    property int selected: -1
    readonly property var rows: root.showingPosts ? postRows : draftRows
    Connections { target: App; function onDraftsChanged() { if (root.selected >= draftRows.count) root.selected = draftRows.count - 1 } }
    function select(i) {
        if (rows.count === 0) return
        root.selected = Math.max(0, Math.min(rows.count - 1, i))
        const it = rows.itemAt(root.selected)
        if (!it) return
        // Keep the row in view, jumping a third of a screen rather than a row at a time (each scroll redraws the page).
        const y = it.mapToItem(root.flick.contentItem, 0, 0).y, f = root.flick
        if (y < f.contentY) f.contentY = Math.max(0, y + it.height - f.height * 2 / 3)
        else if (y + it.height > f.contentY + f.height) f.contentY = Math.min(Math.max(0, f.contentHeight - f.height), y - f.height / 3)
    }
    function openDraft(id) { App.openDraft(id); root.nav.show("Composer") }
    function openPost(url) {
        const p = App.post(url)
        if (p.editable === true && App.canUpdate) { App.editPost(url); root.nav.show("Composer") }
        else root.nav.show("Post", url)
    }
    function openSelected() {
        if (root.selected < 0) return false
        if (root.showingPosts) { const m = App.posts[root.selected]; if (m) root.openPost(m.url) }
        else { const d = App.drafts[root.selected]; if (d) root.openDraft(d.id) }
        return true
    }
    Keys.onUpPressed: (e) => { root.select(root.selected < 0 ? 0 : root.selected - 1); e.accepted = true }
    Keys.onDownPressed: (e) => { root.select(root.selected + 1); e.accepted = true }
    Keys.onReturnPressed: (e) => { e.accepted = root.openSelected() }
    Keys.onEnterPressed: (e) => { e.accepted = root.openSelected() }

    Timer { id: marksLater; interval: 50; onTriggered: root.updateMarks() }
    Connections { target: App; function onLibraryChanged() { marksLater.restart() } function onDraftsChanged() { marksLater.restart() } }
    Component.onCompleted: marksLater.restart()

    actions: [
        Btn { visible: root.showingPosts; icon: "refresh"; name: "Refresh posts"; small: true; enabled: !App.syncing; onClicked: App.sync() },
        Btn { visible: Wifi.available; icon: Wifi.state === "connected" ? "wifi" : "wifi-off"; name: "Wi-Fi"; small: true; onClicked: root.nav.show("Wifi") },
        Btn { icon: "settings"; name: "Settings"; small: true; onClicked: root.nav.show("Settings") }
    ]

    // Search: a magnifier at the right end of the tabs, which opens into a field. It searches the view
    // that's showing: drafts on the tablet, or posts on the site.
    property bool searching: App.query !== "" || App.draftQuery !== ""
    function openSearch() { root.searching = true; Qt.callLater(function () { search.input.forceActiveFocus() }) }
    function runSearch(t) {
        if (root.showingPosts) { App.draftQuery = ""; App.query = t } else { App.query = ""; App.draftQuery = t }
    }
    function searchFor(t) { root.searching = true; search.text = t; root.runSearch(t) }
    function closeSearch() { searchDelay.stop(); search.text = ""; App.query = ""; App.draftQuery = ""; root.searching = false }
    onShowingPostsChanged: { actionsFor = ""; selected = -1; if (search.text !== "") runSearch(search.text); marksLater.restart() }
    Shortcut { sequences: ["Ctrl+F", "Alt+F"]; onActivated: root.openSearch() }
    Shortcut { sequences: ["Ctrl+R", "Alt+R"]; onActivated: App.sync() }
    Timer { id: searchDelay; interval: 350; property string text; onTriggered: root.runSearch(text) }

    Column {
        width: parent.width
        spacing: Theme.gap
        visible: !App.signedIn
        Text { text: "Sign in to your website to see your posts and publish."; font.family: Theme.sans; font.pixelSize: Theme.body }
        Btn { text: "Sign in"; primary: true; onClicked: root.nav.show("SignIn") }
    }

    // New post: Note and Article up front, a drawing, and the other types behind the ⋯ icon.
    Row {
        spacing: 14
        visible: App.signedIn
        Btn { icon: "note"; text: "Note"; outlined: true; onClicked: { App.newDraft("note"); root.nav.show("Composer") } }
        Btn { icon: "article"; text: "Article"; outlined: true; onClicked: { App.newDraft("article"); root.nav.show("Composer") } }
        Btn { icon: "draw"; text: "Drawing"; onClicked: { App.newDraft("photo"); root.nav.show("Composer"); root.nav.show("Drawing") } }
        Btn { icon: "more"; name: "More types"; checked: root.choosing; onClicked: root.choosing = !root.choosing }
    }
    KindPicker {
        width: parent.width
        visible: App.signedIn && root.choosing
        except: ["note", "article"]
        onChosen: (key) => { root.choosing = false; App.newDraft(key); root.nav.show("Composer") }
    }

    // Two views: drafts on the tablet (the default) and all posts on the site.
    property string actionsFor: ""   // the draft whose Duplicate and Delete are showing (after a long press)
    Shortcut { sequence: "Esc"; enabled: root.actionsFor !== ""; onActivated: root.actionsFor = "" }
    readonly property bool showingPosts: root.nav ? root.nav.homeView === "posts" : false
    Item {
        visible: App.signedIn
        width: parent.width; height: Theme.tap
        Row {
            id: tabs
            spacing: 40
            visible: !root.searching
            Repeater {
                model: [{ key: "drafts", title: "Drafts" }, { key: "posts", title: "All posts" }]
                Item {
                    readonly property bool on: root.nav.homeView === modelData.key
                    width: label.implicitWidth; height: Theme.tap
                    Text {
                        id: label
                        anchors.verticalCenter: parent.verticalCenter
                        text: modelData.title
                        font.family: Theme.sans; font.pixelSize: Theme.large; font.bold: parent.on
                        color: parent.on ? Theme.ink : Theme.faint
                    }
                    Rectangle { visible: parent.on; anchors.bottom: parent.bottom; width: parent.width; height: 4; color: Theme.ink }
                    MouseArea { anchors.fill: parent; anchors.margins: -12; onClicked: root.nav.homeView = modelData.key }
                }
            }
        }
        Field {
            id: search
            visible: root.searching
            anchors.verticalCenter: parent.verticalCenter
            width: parent.width - 2 * Theme.tap - Theme.gap
            placeholder: root.showingPosts ? Theme.keys("Search all posts") : "Search drafts"
            onAccepted: { searchDelay.stop(); root.runSearch(input.text) }
            // Search once typing pauses, not on every key.
            onEdited: (t) => { searchDelay.text = t; searchDelay.restart() }
            Keys.onEscapePressed: root.closeSearch()
            Keys.onDownPressed: { root.forceActiveFocus(); root.select(0) }   // on into the results
        }
        Row {
            anchors.right: parent.right; anchors.verticalCenter: parent.verticalCenter
            Btn { visible: root.searching; text: "✕"; name: "Close search"; small: true; onClicked: root.closeSearch() }
            // Drafts on GitHub: sync now (pull and push). Dimmed while a sync runs.
            Btn { visible: !root.searching && !root.showingPosts && (App.hub.isOn || App.github.state === "on"); icon: "refresh"
                  name: App.hub.isOn ? "Sync drafts with the hub" : "Sync drafts with GitHub"
                  small: true; enabled: !(App.hub.isOn ? App.hub.busy : App.github.busy)
                  onClicked: App.hub.isOn ? App.hub.syncNow() : App.github.syncNow() }
            Btn { icon: "search"; name: "Search"; small: true; onClicked: root.searching ? root.runSearch(search.text) : root.openSearch() }
        }
    }
    Shortcut { sequences: ["Ctrl+1", "Alt+1"]; onActivated: root.nav.homeView = "drafts" }
    Shortcut { sequences: ["Ctrl+2", "Alt+2"]; onActivated: root.nav.homeView = "posts" }

    // Drafts kept on the tablet, and posts waiting in the queue.
    Column {
        width: parent.width
        spacing: 10
        visible: App.signedIn && !root.showingPosts
        Text {
            visible: App.drafts.length === 0
            text: App.draftQuery ? "No drafts match." : "No drafts. Anything you start and don't publish waits here."
            font.family: Theme.sans; font.pixelSize: Theme.body; color: Theme.faint
        }
        Repeater {
            id: draftRows
            model: App.drafts
            Row {
                readonly property string month: modelData.month
                width: parent.width
                spacing: Theme.gap
                // Like a post row: the words, then a faint line with the type and time.
                Item {
                    width: parent.width - (acts.visible ? acts.width + Theme.gap : 0)
                    height: dcol.implicitHeight + 28
                    Rectangle { visible: root.selected === index && !root.showingPosts; y: 10; width: 6; height: parent.height - 20; color: Theme.ink }
                    Column {
                        id: dcol
                        y: 14
                        x: root.selected === index ? 20 : 0
                        width: parent.width - x
                        spacing: 4
                        Text {
                            width: parent.width
                            elide: Text.ElideRight
                            text: modelData.title
                            textFormat: Text.StyledText   // search matches are marked
                            font.family: Theme.sans; font.pixelSize: Theme.body
                        }
                        Text {
                            visible: modelData.snippet !== ""
                            width: parent.width
                            text: modelData.snippet
                            textFormat: Text.StyledText
                            wrapMode: Text.Wrap; maximumLineCount: 2; elide: Text.ElideRight
                            font.family: Theme.sans; font.pixelSize: Theme.small + 2
                        }
                        Text {
                            width: parent.width
                            elide: Text.ElideRight
                            text: (modelData.editing ? "Editing a post" : modelData.kindTitle) + " · " + modelData.date
                            font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
                        }
                    }
                    Rectangle { anchors.bottom: parent.bottom; width: parent.parent.width; height: 1; color: Theme.rule }
                    // A tap opens the draft; a long press shows Duplicate and Delete for it.
                    MouseArea {
                        anchors.fill: parent
                        onClicked: {
                            if (root.actionsFor !== "") { root.actionsFor = ""; return }
                            root.openDraft(modelData.id)
                        }
                        onPressAndHold: root.actionsFor = modelData.id
                    }
                }
                Row {
                    id: acts
                    visible: root.actionsFor === modelData.id
                    spacing: 8
                    anchors.verticalCenter: parent.verticalCenter
                    Btn {
                        icon: "copy"; text: "Duplicate"; small: true
                        onClicked: { App.duplicateDraft(modelData.id); root.actionsFor = "" }
                    }
                    Btn {
                        id: del
                        property bool sure: false
                        icon: "trash"; text: sure ? "Delete?" : "Delete"; small: true; outlined: sure
                        onClicked: { if (sure) { App.deleteDraft(modelData.id); root.actionsFor = "" } else sure = true }
                    }
                }
            }
        }
    }

    // Posts on the site.
    // While posts load: a plain count, and an outlined bar filled in black when the total can be estimated.
    Column {
        width: parent.width
        spacing: 10
        visible: App.signedIn && App.syncing && root.showingPosts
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
        visible: App.signedIn && !App.syncing && root.showingPosts
        text: App.libraryNote + (App.query ? " · " + App.matchCount + (App.matchCount === 1 ? " match" : " matches") : "")
        font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
    }

    Btn {
        visible: App.signedIn && root.showingPosts && App.listStart > 0
        text: "Newer posts"; outlined: true; small: true
        onClicked: root.jumpToPost(Math.max(0, App.listStart - 200))
    }
    Repeater {
        // Long lists are cut to 200 rows to keep the screen quick; the scrubber and Older posts reach the rest.
        // Only built while shown, so the drafts view stays quick.
        id: postRows
        model: App.signedIn && root.showingPosts ? App.posts : []
        Rectangle {
            readonly property string month: modelData.month
            width: parent.width
            height: col.implicitHeight + 28
            border.width: 0
            Rectangle { anchors.bottom: parent.bottom; width: parent.width; height: 1; color: Theme.rule }
            Rectangle { visible: root.selected === index && root.showingPosts; y: 10; width: 6; height: parent.height - 20; color: Theme.ink }
            Column {
                id: col
                y: 14
                x: root.selected === index ? 20 : 0
                width: parent.width - x
                spacing: 4
                Text {
                    width: parent.width
                    text: modelData.title
                    textFormat: Text.StyledText   // matches are marked in bold and underlined
                    elide: Text.ElideRight
                    font.family: Theme.sans; font.pixelSize: Theme.body; font.bold: modelData.bold
                }
                Text {
                    visible: modelData.snippet !== ""
                    width: parent.width
                    text: modelData.snippet
                    textFormat: Text.StyledText
                    wrapMode: Text.Wrap; maximumLineCount: 2; elide: Text.ElideRight
                    font.family: Theme.sans; font.pixelSize: Theme.small + 2
                }
                Text {
                    width: parent.width
                    elide: Text.ElideRight
                    text: modelData.meta
                    font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
                }
            }
            // A post opens straight in the editor (when it can be edited here); otherwise as a page to read.
            MouseArea { anchors.fill: parent; onClicked: root.openPost(modelData.url) }
        }
    }
    Btn {
        visible: App.signedIn && root.showingPosts && App.listStart + App.posts.length < App.matchCount
        text: "Older posts"; outlined: true; small: true
        onClicked: root.jumpToPost(App.listStart + App.posts.length)
    }
}
