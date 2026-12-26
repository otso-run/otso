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
    Connections { target: App; function onDraftsChanged() { root.dragging = -1; root.gap = -1; if (root.selected >= draftRows.count) root.selected = draftRows.count - 1 } }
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

    Timer { id: edge; interval: 700 }   // between the list's steps while a draft is dragged past its edge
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
    // How the drafts are ordered and which tags they must have: a panel under the tabs, opened by its icon.
    property string panel: ""   // "", "sort" or "tags"
    readonly property bool ownOrder: App.draftSort === "custom" && !root.showingPosts
    // The draft being dragged by its handle, and the gap it would go in (0 is above the first row). Only the line
    // that marks the gap is drawn while it moves, so the e-ink redraws a strip and not the list.
    property int dragging: -1
    property int gap: -1
    function gapAt(y) {   // y in the rows' column
        let n = 0
        for (let i = 0; i < draftRows.count; i++) { const it = draftRows.itemAt(i); if (it && y > it.y + it.height / 2) n = i + 1 }
        return n
    }
    // Moves the draft in row `from` to gap `to`, between the rows on either side of it as the list shows them.
    function moveRow(from, to) {
        if (from < 0 || to < 0 || to === from || to === from + 1 || to > App.drafts.length) return false
        const list = App.drafts, above = to > 0 ? list[to - 1].id : "", below = to < list.length ? list[to].id : ""
        App.moveDraft(list[from].id, above, below)
        return true
    }
    function moveSelected(by) {
        const i = root.selected
        if (root.ownOrder && i >= 0 && root.moveRow(i, by < 0 ? i - 1 : i + 2)) root.select(i + by)
    }
    Shortcut { sequences: ["Ctrl+Up", "Alt+Up"]; onActivated: root.moveSelected(-1) }
    Shortcut { sequences: ["Ctrl+Down", "Alt+Down"]; onActivated: root.moveSelected(1) }
    onShowingPostsChanged: { panel = ""; actionsFor = ""; selected = -1; if (search.text !== "") runSearch(search.text); marksLater.restart() }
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

    // New post: Article and Note up front, a drawing, and the other types behind the ⋯ icon or a long press on any of them.
    Row {
        spacing: 14
        visible: App.signedIn
        Btn { icon: "article"; text: "Article"; outlined: true; holds: true; onHeld: root.choosing = true
              onClicked: { App.newDraft("article"); root.nav.show("Composer") } }
        Btn { icon: "note"; text: "Note"; outlined: true; holds: true; onHeld: root.choosing = true
              onClicked: { App.newDraft("note"); root.nav.show("Composer") } }
        Btn { icon: "draw"; text: "Drawing"; holds: true; onHeld: root.choosing = true
              onClicked: { App.newDraft("photo"); root.nav.show("Composer"); root.nav.show("Drawing") } }
        Btn { icon: "more"; name: "More types"; checked: root.choosing; onClicked: root.choosing = !root.choosing }
    }
    KindPicker {
        width: parent.width
        visible: App.signedIn && root.choosing
        except: ["note", "article"]
        onChosen: (key) => { root.choosing = false; App.newDraft(key); root.nav.show("Composer") }
    }

    // Two views: drafts on the tablet (the default) and all posts on the site.
    property string actionsFor: ""   // the draft or post whose actions are showing (after a long press)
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
            width: parent.width - (root.showingPosts ? 2 : 4) * Theme.tap - Theme.gap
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
            Btn { visible: !root.showingPosts; icon: "sort"; name: "Sort drafts"; small: true
                  onClicked: root.panel = root.panel === "sort" ? "" : "sort" }
            Btn { visible: !root.showingPosts; icon: "tag"; name: "Filter drafts by tag"; small: true
                  onClicked: root.panel = root.panel === "tags" ? "" : "tags" }
            Btn { icon: "search"; name: "Search"; small: true; onClicked: root.searching ? root.runSearch(search.text) : root.openSearch() }
        }
    }
    Shortcut { sequences: ["Ctrl+1", "Alt+1"]; onActivated: root.nav.homeView = "drafts" }
    Shortcut { sequences: ["Ctrl+2", "Alt+2"]; onActivated: root.nav.homeView = "posts" }

    Choice {
        visible: App.signedIn && !root.showingPosts && root.panel === "sort"
        width: parent.width
        spacing: 0
        options: [{ key: "updated", title: "Newest first" }, { key: "alphabetical", title: "Title, A to Z" }, { key: "custom", title: "Your own order" }]
        current: App.draftSort
        onChosen: (key) => { root.selected = -1; App.draftSort = key }
    }
    Text {
        visible: App.signedIn && root.ownOrder && root.panel === "sort"
        width: parent.width; wrapMode: Text.Wrap
        text: Theme.keys("Drag a draft by its handle, or choose one with the arrow keys and press Ctrl+↑ or ↓. The order is the same on all your devices.")
        font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
    }
    // Drafts must have every tag picked here. While any is picked the tags stay in view.
    Flow {
        visible: App.signedIn && !root.showingPosts && (root.panel === "tags" || App.draftFilter.length > 0)
        width: parent.width
        spacing: 12
        Text {
            visible: App.draftTags.length === 0
            text: "No tags yet. Hold a draft to add some."
            font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
        }
        Repeater {
            model: root.panel === "tags" ? App.draftTags : App.draftFilter
            Btn { text: modelData; small: true; checked: App.draftFilter.indexOf(modelData) >= 0; onClicked: App.toggleDraftFilter(modelData) }
        }
        Btn { visible: App.draftFilter.length > 0; text: "✕ Clear"; name: "Clear the tag filter"; small: true; onClicked: App.clearDraftFilter() }
    }

    // Drafts kept on the tablet, and posts waiting in the queue.
    Column {
        id: draftList
        width: parent.width
        spacing: 10
        visible: App.signedIn && !root.showingPosts
        Text {
            visible: App.drafts.length === 0
            text: App.draftQuery || App.draftFilter.length > 0 ? "No drafts match." : "No drafts. Anything you start and don't publish waits here."
            font.family: Theme.sans; font.pixelSize: Theme.body; color: Theme.faint
        }
        Repeater {
            id: draftRows
            model: App.drafts
            Column {
                readonly property string month: modelData.month
                width: parent.width
                // Like a post row: the words, then a faint line with the type and time.
                Item {
                    width: parent.width
                    height: dcol.implicitHeight + 28
                    // Where the dragged draft would go: a thick line in the gap above this row, or under the last one.
                    Rectangle {
                        visible: root.dragging >= 0 && (root.gap === index || (root.gap === index + 1 && index === draftRows.count - 1))
                        y: root.gap === index ? -8 : parent.height + 2
                        z: 2; width: parent.width; height: 6; color: Theme.ink
                    }
                    Rectangle { visible: (root.selected === index || root.dragging === index) && !root.showingPosts; y: 10; width: 6; height: parent.height - 20; color: Theme.ink }
                    Column {
                        id: dcol
                        y: 14
                        x: root.selected === index || root.dragging === index ? 20 : 0
                        width: parent.width - x - (handle.visible ? handle.width : 0)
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
                                  + (modelData.tags !== "" ? " · " + modelData.tags : "")
                            font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
                        }
                    }
                    Rectangle { anchors.bottom: parent.bottom; width: parent.width; height: 1; color: Theme.rule }
                    // A tap opens the draft; a long press shows what else can be done with it.
                    MouseArea {
                        anchors.fill: parent
                        onClicked: {
                            if (root.actionsFor !== "") { root.actionsFor = ""; return }
                            root.openDraft(modelData.id)
                        }
                        onPressAndHold: root.actionsFor = modelData.id
                    }
                    // In the person's own order, a handle to drag the draft by.
                    Item {
                        id: handle
                        visible: root.ownOrder
                        anchors.right: parent.right; anchors.verticalCenter: parent.verticalCenter
                        width: Theme.tap; height: Math.min(parent.height, Theme.tap)
                        Image { anchors.centerIn: parent; width: 44; height: 44; source: "qrc:/icons/grip.png"; sourceSize: Qt.size(96, 96); smooth: true; mipmap: true }
                        MouseArea {
                            anchors.fill: parent
                            preventStealing: true
                            onPressed: { root.actionsFor = ""; root.gap = index; root.dragging = index }
                            onPositionChanged: (m) => {
                                const at = mapToItem(draftList, 0, m.y).y
                                root.gap = root.gapAt(at)
                                // Near the top or bottom of the screen the list moves on, a third of a screen at a time.
                                const f = root.flick, y = mapToItem(f, 0, m.y).y
                                if (!edge.running && y < 60 && f.contentY > 0) { f.contentY = Math.max(0, f.contentY - f.height / 3); edge.start() }
                                else if (!edge.running && y > f.height - 60 && f.contentY < f.contentHeight - f.height) {
                                    f.contentY = Math.min(f.contentHeight - f.height, f.contentY + f.height / 3); edge.start()
                                }
                            }
                            onReleased: { const from = root.dragging, to = root.gap; root.dragging = -1; root.gap = -1; root.moveRow(from, to) }
                            onCanceled: { root.dragging = -1; root.gap = -1 }
                        }
                    }
                }
                Flow {
                    id: acts
                    visible: root.actionsFor === modelData.id
                    width: parent.width
                    topPadding: 8
                    spacing: 32
                    Btn {
                        icon: "tag"; text: "Tags"; small: true
                        onClicked: { root.actionsFor = ""; root.nav.show("Tags", modelData.id) }
                    }
                    Btn {
                        icon: "top"; text: "Move to top"; small: true
                        onClicked: { root.actionsFor = ""; root.selected = -1; App.moveDraftToTop(modelData.id) }
                    }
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
            height: col.implicitHeight + 28 + (postActs.visible ? postActs.height : 0)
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
            // A long press shows what else can be done with it.
            MouseArea {
                anchors.fill: parent
                onClicked: { if (root.actionsFor !== "") root.actionsFor = ""; else root.openPost(modelData.url) }
                onPressAndHold: root.actionsFor = modelData.url
            }
            Flow {
                id: postActs
                visible: root.actionsFor === modelData.url
                width: parent.width
                anchors.bottom: parent.bottom
                spacing: 32
                Btn {
                    visible: !modelData.isDraft
                    icon: "copy"; text: "Copy link"; small: true
                    onClicked: { App.copyLink(modelData.url); root.actionsFor = "" }
                }
                Btn { icon: "note"; text: "Read"; small: true; onClicked: { root.actionsFor = ""; root.nav.show("Post", modelData.url) } }
            }
        }
    }
    Btn {
        visible: App.signedIn && root.showingPosts && App.listStart + App.posts.length < App.matchCount
        text: "Older posts"; outlined: true; small: true
        onClicked: root.jumpToPost(App.listStart + App.posts.length)
    }
}
