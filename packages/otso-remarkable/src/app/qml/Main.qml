import QtQuick
import QtQuick.Window

Window {
    id: win
    width: App.onTablet ? Screen.width : App.portrait ? 1404 : 1872
    height: App.onTablet ? Screen.height : App.portrait ? 1872 : 1404
    visible: true
    color: "white"
    title: "Otso"
    property int rot: App.rotation

    // Navigation: a stack of screen names. Each screen is a QML file with a `nav` property.
    QtObject {
        id: nav
        property var stack: ["Home"]
        property var args: [null]
        property string homeView: "drafts"   // Home opens on drafts; kept while the app runs
        readonly property string current: stack[stack.length - 1]
        function show(name, arg) { stack = stack.concat([name]); args = args.concat([arg === undefined ? null : arg]); load() }
        function back() {
            if (stack.length <= 1) return
            stack = stack.slice(0, -1); args = args.slice(0, -1)
            load()
        }
        function leave() { page.leave() }   // back to the reMarkable interface
        function whatsNew() { whatsNew.open(App.releaseNotes(false)) }
        function home() { stack = ["Home"]; args = [null]; load() }
        // However a screen is left, what was typed there and not yet added counts, such as a tag. Shortcuts that open
        // or close a draft call it first, so it goes to the draft it was typed for.
        function keepTyped() { if (loader.item && loader.item.leaving) loader.item.leaving() }
        function load() {
            keepTyped()
            // With full refresh on, the black frame is drawn first and the screen loads just after.
            if (App.prefs.fullRefresh !== false && App.onTablet) clearFlash.start()
            else loadNow()
        }
        function loadNow() {
            const started = Date.now()
            loader.setSource(Qt.resolvedUrl(current + "Page.qml"), { nav: nav, arg: args[args.length - 1] })
            App.log("screen " + current + " in " + (Date.now() - started) + " ms")
        }
    }

    // Screenshots on a computer (OTSO_SHOTS): visit each screen and save it.
    property var shots: []
    Timer {
        id: shooter
        interval: 700
        repeat: true
        running: false
        property int step: 0
        onTriggered: {
            if (step > 0) App.grab(win, App.shotsDir() + "/" + win.shots[step - 1][0] + ".png")
            if (step >= win.shots.length) { running = false; App.quit(); return }
            step++
            win.shots[step - 1][1]()
        }
    }
    function startShots() {
        shots = [
            ["home", function () { nav.home() }],
            ["home-posts", function () { nav.homeView = "posts"; nav.home() }],
            ["home-selected", function () { loader.item.select(0); loader.item.select(loader.item.selected + 2) }],
            ["composer-note", function () { nav.homeView = "drafts"; App.newDraft("note"); App.setField("content", "# A heading\n\nSome **bold** words, ~~struck~~ ones, some *italic* ones, a [link](https://example.com) and `code`.\n\n> A quote\n\n- one\n- two"); nav.show("Composer") }],
            ["details", function () { App.toggleTarget("https://bsky.app/profile/example.com"); nav.show("Details") }],
            ["social", function () { nav.show("Social") }],
            ["composer-copies", function () { nav.home(); App.newDraft("note"); App.setField("content", "Walked the long way home along the river this evening. The light on the water was the kind you only get for ten minutes in December, low and gold, and everyone on the path slowed down to look at it. A heron stood in the shallows the whole time, not moving at all. I kept thinking about how little of this makes it into anything I write down, and how the notebook is mostly lists. So here is the river, written down instead of listed."); App.setField("tags", "walks, river"); App.toggleTarget("https://bsky.app/profile/example.com"); App.toggleTarget("https://social.example/@writer"); nav.show("Composer") }],
            ["social-thread", function () { nav.show("Social") }],
            ["social-threaded", function () { App.setSocial("", App.splitSocial("", App.socialOptions().source)); nav.back(); nav.show("Social") }],
            ["composer-threaded", function () { nav.back() }],
            ["composer-kinds", function () { nav.home(); App.newDraft("note"); App.setField("content", "Groceries\n\n- [ ] milk\n- [x] eggs\n- [ ] bread\n\n1. first\n    1. nested\n2. second"); nav.show("Composer"); Qt.callLater(function () { loader.item.choosingKind = true }) }],
            ["composer-slash", function () { loader.item.choosingKind = false; const a = loader.item.bodyArea; a.edit.forceActiveFocus(); a.edit.cursorPosition = a.edit.length; a.edit.insert(a.edit.length, "\n\n/he") }],
            ["composer-slash-div", function () { const a = loader.item.bodyArea; a.runSlash(0); a.edit.insert(a.edit.cursorPosition, "A heading\n/div") }],
            ["composer-slash-hr", function () { const a = loader.item.bodyArea; a.runSlash(0) }],
            ["composer-link", function () { const a = loader.item.bodyArea; a.edit.insert(a.edit.cursorPosition, "More on this in [[no") }],
            ["composer-linked", function () { loader.item.bodyArea.runOffer(0) }],
            ["composer-mention", function () { const a = loader.item.bodyArea; a.edit.insert(a.edit.cursorPosition, ", with thanks to @al") }],
            ["composer-mentioned", function () { loader.item.bodyArea.runOffer(0) }],
            ["composer-moved", function () { const a = loader.item.bodyArea; if (a) { a.edit.forceActiveFocus(); a.edit.cursorPosition = 13; a.moveLines("down") } }],
            ["composer-checklist", function () { loader.item.choosingKind = false; loader.item.toggleSend() }],
            ["composer-listmenu", function () { const bar = loader.item.footerItem; loader.item.choosingSend = false; if (bar) bar.toggleMenu("list", 160) }],
            ["composer-event", function () { nav.home(); App.newDraft("event"); nav.show("Composer") }],
            ["composer-itinerary", function () { nav.home(); App.newDraft("itinerary"); nav.show("Composer") }],
            ["drawing", function () { nav.home(); App.newDraft("photo"); nav.show("Composer"); nav.show("Drawing") }],
            ["drawing-lines", function () { const p = loader.item.pen; p.drawLine(200, 200, 500, 420); p.drawLine(500, 420, 760, 180); const path = App.drawingPath(); p.savePng(path, App.prefs.drawingStyle); App.addDrawing(path, "test"); }],
            ["article-draw", function () { App.discardDraft(); nav.home(); App.newDraft("article"); App.setField("title", "A walk"); App.setField("content", "First paragraph about the walk.\n\nSecond paragraph, after the picture.\n\n![A photo](https://example.com/photo.jpg)"); nav.show("Composer"); Qt.callLater(function () { nav.show("Drawing", { at: 31 }) }) }],
            ["article-drawn", function () { const p = loader.item.pen; p.drawLine(200, 200, 500, 420); p.drawLine(500, 420, 760, 180); const path = App.drawingPath(); p.savePng(path, App.prefs.drawingStyle); App.addDrawing(path, "A sketch", loader.item.arg.at); nav.back() }],
            ["article-pictures", function () { App.setMainImage(App.draft.images[0].key); const f = loader.item.flick; f.contentY = Math.max(0, f.contentHeight - f.height) }],
            ["article-social", function () { App.toggleTarget("https://bsky.app/profile/example.com"); App.toggleSocialImage(App.draft.images[0].key); nav.show("Social") }],
            ["post", function () { App.discardDraft(); nav.home(); nav.show("Post", App.posts[0].url) }],
            ["article-details", function () { nav.home(); App.newDraft("article"); App.setField("title", "A walk"); App.setField("content", "Text.\n\n![A photo](https://example.com/photo.jpg)"); App.toggleTarget("https://bsky.app/profile/example.com"); nav.show("Composer"); nav.show("Details") }],
            ["post-again", function () { nav.back(); nav.show("Post", App.posts[0].url) }],
            ["outbox", function () { nav.home(); nav.show("Outbox") }],
            ["wifi", function () { nav.home(); nav.show("Wifi") }],
            ["wifi-join", function () { loader.item.picked = "Cafe 42" }],
            ["settings", function () { nav.home(); nav.show("Settings") }],
            ["settings-end", function () { const f = loader.item.flick; f.contentY = f.contentHeight - f.height }],
            ["whats-new", function () { nav.home(); nav.whatsNew() }],
            ["signin", function () { whatsNew.close(); nav.home(); nav.show("SignIn") }],
            ["composer-focus", function () { nav.home(); App.newDraft("note"); App.setField("content", "Only the words, nothing else on the page."); nav.show("Composer"); Qt.callLater(function () { loader.item.toggleFocus() }) }],
            ["home-more", function () { nav.homeView = "drafts"; nav.home(); loader.item.choosing = true }],
            ["home-search", function () { nav.homeView = "posts"; nav.home(); loader.item.searchFor("quiet") }],
            ["home-post-actions", function () { loader.item.closeSearch(); loader.item.actionsFor = App.posts[1].url }],
            ["home-drafts-actions", function () { loader.item.closeSearch(); nav.homeView = "drafts"; nav.home(); loader.item.actionsFor = App.drafts[0].id }],
            ["home-drafts-dup", function () { App.duplicateDraft(App.drafts[0].id); loader.item.actionsFor = "" }],
            ["home-drafts-search", function () { loader.item.closeSearch(); nav.homeView = "drafts"; nav.home(); loader.item.searchFor("garden") }],
            ["home-drafts-order", function () { loader.item.closeSearch(); App.addDraftTags(App.drafts[1].id, "walks, garden"); App.addDraftTags(App.drafts[0].id, "books"); App.draftSort = "custom"; loader.item.panel = "sort"; const last = App.drafts.length - 1; App.moveDraft(App.drafts[last].id, App.drafts[0].id, App.drafts[1].id); loader.item.dragging = 2; loader.item.gap = 1 }],
            ["home-drafts-filter", function () { loader.item.dragging = -1; loader.item.panel = "tags"; App.toggleDraftFilter("garden") }],
            ["home-drafts-menu", function () { App.clearDraftFilter(); loader.item.panel = ""; loader.item.actionsFor = App.drafts[1].id }],
            ["draft-tags", function () { nav.show("Tags", App.drafts.filter(function (d) { return d.tags !== "" })[0].id) }],
            ["home-scrub", function () { nav.home(); nav.homeView = "posts"; nav.home(); loader.item.scrubFinger = 1100 }],
            ["home-scrub-old", function () { loader.item.scrubFinger = -1; loader.item.jumpToPost(350) }],
            ["shortcuts", function () { nav.home(); shortcuts.toggle() }],
            ["keyboard-letters", function () { shortcuts.toggle(); App.newDraft("note"); App.setField("content", "A first line."); nav.show("Composer") }],
            ["keyboard-symbols", function () { keyboard.symbols = true }],
            ["keyboard-accents", function () { keyboard.symbols = false; keyboard.accentsOf = "e" }],
            ["keyboard-hidden", function () { keyboard.accentsOf = ""; keyboard.dismissed = true }],
            ["leaving", function () { sleepScreen.state_ = "leaving" }],
            ["sleep", function () { sleepScreen.state_ = "sleeping" }]
        ]
        shooter.running = true
    }

    Component.onCompleted: {
        if (App.shotsDir() !== "") Qt.callLater(startShots)
        if (App.typeBench()) Qt.callLater(function () {
            let t = "# A long note\n\n"
            for (let i = 0; i < 12; i++) t += "Paragraph " + i + " with **some bold** words and a [link](https://example.com), long enough to wrap onto a second line of the page.\n\n"
            App.newDraft("note"); App.setField("content", t); nav.show("Composer")
        })
        App.log("window " + width + "x" + height + " rotation " + rot)
        if (!App.signedIn) { nav.stack = ["Home", "SignIn"]; nav.args = [null, null] }
        else if (App.resumeDraft()) { nav.stack = ["Home", "Composer"]; nav.args = [null, null] }   // back where you were before a sleep
        if (App.tablet.coverClosed) stillClosed.start()
        nav.load()
        // A new version's release notes, the first time it's opened.
        if (App.shotsDir() === "" && !App.typeBench()) whatsNew.open(App.releaseNotes(true))
    }
    Connections {
        target: App
        function onAccountChanged() { if (App.signedIn && nav.current === "SignIn") nav.home() }
    }

    Item {
        id: page
        anchors.centerIn: parent
        width: (win.rot % 180 === 0) ? win.width : win.height
        height: (win.rot % 180 === 0) ? win.height : win.width
        rotation: win.rot

        Loader {
            id: loader
            anchors { top: parent.top; left: parent.left; right: parent.right; bottom: status.top }
            focus: true
            onLoaded: if (!whatsNew.visible) item.forceActiveFocus()
        }

        // A refresh mode for everything else (Settings > Screen): "default" leaves reMarkable's own choice.
        Loader {
            anchors.fill: loader
            active: App.onTablet && App.prefs.uiMode !== undefined && App.prefs.uiMode !== "default"
            sourceComponent: Component { FastMode { mode: App.prefs.uiMode } }
        }

        // A fast refresh while typing (Settings > Screen), as reMarkable's own type mode does: it turns on
        // with the first key and off a second after the last, which redraws the page cleanly.
        Loader {
            anchors.fill: loader
            active: nav.current === "Composer" && App.prefs.typingMode !== "default" && typingIdle.running
            sourceComponent: Component { FastMode { mode: App.prefs.typingMode } }
        }
        Timer { id: typingIdle; interval: 1000 }
        Connections { target: App; function onTyped() { if (nav.current === "Composer") typingIdle.restart() } }

        // The on-screen keyboard: without the Type Folio, while a text field has the cursor. Everything above
        // it gets shorter, so the formatting row sits on top of it. "hide" puts it away until the text is tapped.
        ScreenKeyboard {
            id: keyboard
            property var focused: null
            function follow() {
                const i = win.activeFocusItem
                focused = i && "cursorRectangle" in i && i.readOnly !== true ? i : null
            }
            Component.onCompleted: follow()
            Connections { target: win; function onActiveFocusItemChanged() { keyboard.follow() } }
            property bool dismissed: false
            readonly property bool up: focused !== null && !dismissed && !App.tablet.keyboard && !shortcuts.visible && !whatsNew.visible
            editor: focused
            anchors { left: parent.left; right: parent.right; bottom: parent.bottom }
            visible: up
            onFocusedChanged: { dismissed = false; if (up) revealLater.restart() }
            onUpChanged: revealLater.restart()
            onHideTapped: dismissed = true
            FastMode { anchors.fill: parent; mode: App.prefs.typingMode }
        }
        Timer { id: revealLater; interval: 30; onTriggered: if (keyboard.up) page.reveal(keyboard.focused) }
        // Scrolls the page so the line being typed is in view above the keyboard.
        function reveal(item) {
            const f = loader.item ? loader.item.flick : undefined
            if (!item || !f) return
            const c = item.cursorRectangle
            const at = item.mapToItem(f.contentItem, c.x, c.y)
            if (at.y < f.contentY || at.y + c.height + 24 > f.contentY + f.height)
                f.contentY = Math.max(0, Math.min(Math.max(0, f.contentHeight - f.height), at.y - f.height / 3))
        }
        Connections {
            target: App
            // A tap in the text brings the keyboard back; a real key means there is a keyboard after all.
            function onTouched(x, y) {
                stillClosed.stop()
                const i = keyboard.focused
                if (!keyboard.dismissed || !i) return
                const p = i.mapFromItem(null, x, y)
                if (i.contains(Qt.point(p.x, p.y))) keyboard.dismissed = false
            }
            function onRealKey() { stillClosed.stop(); if (keyboard.up) keyboard.dismissed = true }
            function onRotationChanged() { App.log("rotation " + App.rotation + (App.portrait ? " portrait" : " landscape")); clearFlash.refresh(); revealLater.restart() }
        }

        // The status line: what just happened, and whether the queue is waiting for a connection.
        Rectangle {
            id: status
            anchors.bottom: keyboard.up ? keyboard.top : parent.bottom
            width: parent.width
            // Quiet: no rule, and no space taken when there's nothing to say.
            height: (App.notice !== "" || queueText.text !== "") && !(loader.item && loader.item.focusMode === true) ? 56 : 0
            visible: height > 0
            color: Theme.paper
            Text {
                x: Theme.pad
                anchors.verticalCenter: parent.verticalCenter
                width: parent.width - queueText.width - 3 * Theme.pad
                text: App.notice
                elide: Text.ElideRight
                font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
            }
            Text {
                id: queueText
                anchors.right: parent.right; anchors.rightMargin: Theme.pad
                anchors.verticalCenter: parent.verticalCenter
                text: App.signedIn ? "" : "Not signed in"   // posts waiting to send show as an icon in the top bar
                font.family: Theme.sans; font.pixelSize: Theme.small
            }
        }

        // A full refresh when the screen changes: one black frame, then the new screen, which
        // clears ghosting the way the reMarkable interface does. Settings > Screen turns it off.
        Rectangle {
            id: clearFlash
            anchors.fill: parent
            z: 99
            color: Theme.ink
            visible: false
            property bool reload: true
            function start() { reload = true; visible = true; drawn.restart() }
            // A full refresh of what's on screen, without changing it (Alt+Shift+R, and the cheatsheet).
            function refresh() { if (!App.onTablet) return; reload = false; visible = true; drawn.restart() }
            Timer { id: drawn; interval: 120; onTriggered: { if (clearFlash.reload) nav.loadNow(); flashTimer.restart() } }
            Timer { id: flashTimer; interval: 60; onTriggered: clearFlash.visible = false }
        }

        // Every keyboard shortcut, from the ? icon or Alt+/. Esc, a tap or the same key closes it.
        Rectangle {
            id: shortcuts
            anchors.fill: parent
            z: 98
            visible: false
            color: Theme.paper
            function toggle() { visible = !visible; clearFlash.refresh(); if (!visible) loader.item.forceActiveFocus() }
            readonly property var groups: [
                { title: "Write", keys: [
                    ["New article", "Ctrl+N"], ["Publish or update", "Ctrl+Enter"], ["Save and close", "Ctrl+S"],
                    ["Details", "Ctrl+D"], ["Draw", "Ctrl+P"], ["Focus mode", "Ctrl+Shift+F"], ["Undo · Redo", "Ctrl+Z · Ctrl+Shift+Z"], ["Move line up · down", "Ctrl+↑ · ↓"] ] },
                { title: "Format", keys: [
                    ["Bold", "Ctrl+B"], ["Italic", "Ctrl+I"], ["Strikethrough", "Ctrl+U"], ["Code", "Ctrl+E"],
                    ["Link", "Ctrl+K"], ["Heading 1, 2, 3", "Ctrl+1 · 2 · 3"], ["Body text", "Ctrl+0"],
                    ["List", "Ctrl+L"], ["Numbered list", "Ctrl+O"], ["Checklist", "Ctrl+T"], ["Ordered checklist", "Ctrl+Shift+T"], ["Blockquote", "Ctrl+'"],
                    ["Indent · Outdent a list item", "Tab · Shift+Tab"] ] },
                { title: "Navigate", keys: [
                    ["Back", "Esc"], ["Home", "Ctrl+H"], ["Drafts · All posts", "Ctrl+1 · 2"], ["Move the chosen draft", "Ctrl+↑ · ↓"], ["Search", "Ctrl+F"],
                    ["Refresh posts", "Ctrl+R"], ["Page down · up", "PgDn · PgUp"], ["Settings", "Ctrl+,"], ["Reload Otso", "Ctrl+Q"], ["Back to reMarkable", "Ctrl+Shift+Q"] ] },
                { title: "Screen", keys: [
                    ["Refresh the screen", "Ctrl+Shift+R"], ["These shortcuts", "Ctrl+/"] ] }
            ]
            Text {
                x: Theme.pad; y: Theme.pad
                text: "Keyboard shortcuts"
                font.family: Theme.sans; font.pixelSize: Theme.large; font.bold: true
            }
            Text {
                anchors.right: parent.right; anchors.rightMargin: Theme.pad; y: Theme.pad + 8
                text: "Esc or tap to close"
                font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
            }
            Flow {
                x: Theme.pad; y: Theme.pad + 100
                width: parent.width - 2 * Theme.pad
                spacing: 48
                Repeater {
                    model: shortcuts.groups
                    Column {
                        width: (shortcuts.width - 2 * Theme.pad - 48) / 2
                        spacing: 6
                        Text { text: modelData.title; font.family: Theme.sans; font.pixelSize: Theme.body; font.bold: true; bottomPadding: 6 }
                        Rectangle { width: parent.width; height: 1; color: Theme.ink }
                        Repeater {
                            model: modelData.keys
                            Item {
                                width: parent.width; height: 44
                                Text { anchors.verticalCenter: parent.verticalCenter; text: modelData[0]; font.family: Theme.sans; font.pixelSize: Theme.small + 2 }
                                Text { anchors.right: parent.right; anchors.verticalCenter: parent.verticalCenter; text: Theme.keys(modelData[1]); font.family: Theme.mono; font.pixelSize: Theme.small }
                            }
                        }
                    }
                }
            }
            MouseArea { anchors.fill: parent; onClicked: shortcuts.toggle() }
        }

        // The release notes: Esc, Return or OK closes them.
        WhatsNew { id: whatsNew; anchors.fill: parent; z: 97; onClosed: { clearFlash.refresh(); if (loader.item) loader.item.forceActiveFocus() } }

        // Sleep and power off. The reMarkable interface is stopped while Otso is open, so Otso
        // answers the power button: one press sleeps, holding it for two seconds turns the tablet off.
        Rectangle {
            id: sleepScreen
            property string state_: ""     // "", "sleeping", "off" or "leaving"
            anchors.fill: parent
            visible: state_ !== ""
            color: Theme.paper
            z: 100
            Column {
                anchors.centerIn: parent
                spacing: 24
                Image { anchors.horizontalCenter: parent.horizontalCenter; source: "qrc:/images/logo.png"; width: 360; height: 360; smooth: false }
                Text {
                    anchors.horizontalCenter: parent.horizontalCenter
                    text: sleepScreen.state_ === "off" ? "Turned off. Hold the power button to start the tablet."
                        : sleepScreen.state_ === "leaving" ? "Opening reMarkable…"
                        : App.tablet.coverClosed ? "Sleeping. Open the cover to wake."
                        : "Sleeping. Press the power button to wake."
                    font.family: Theme.sans; font.pixelSize: Theme.body; color: Theme.faint
                }
            }
            MouseArea { anchors.fill: parent; enabled: sleepScreen.state_ === "sleeping"; onClicked: sleepScreen.state_ = "" }
        }
        // The sleep screen needs a moment to reach the e-ink before the tablet sleeps.
        Timer { id: sleepDelay; interval: 900; onTriggered: { App.tablet.prepareSleep(); power.suspend() } }
        // The system can refuse to sleep; waking reloads Otso, so still being here a minute later means it did.
        Timer {
            interval: 60000; repeat: true
            running: sleepScreen.state_ === "sleeping" && !sleepDelay.running
            onTriggered: { App.log("sleep: still awake, trying again"); sleepDelay.restart() }
        }
        function sleep(why) {
            if (sleepScreen.state_ !== "") return
            App.log("sleep: " + why)
            App.flush()
            sleepScreen.state_ = "sleeping"
            sleepDelay.restart()
        }
        // The cover, as in the reMarkable interface: closing it sleeps, opening it wakes.
        Connections {
            target: App.tablet
            function onCoverChanged() {
                if (App.tablet.coverClosed) { if (App.prefs.coverSleep !== false) page.sleep("cover closed"); return }
                stillClosed.stop()
                if (sleepScreen.state_ !== "sleeping") return
                // Opened again before the tablet slept: just carry on. After a sleep, onResumed reloads.
                sleepDelay.stop()
                sleepScreen.state_ = ""
            }
        }
        // Woken with the cover still closed (the power button, or a charger): back to sleep after a while,
        // unless someone is using it.
        Timer { id: stillClosed; interval: 30000; onTriggered: if (App.tablet.coverClosed && App.prefs.coverSleep !== false) page.sleep("cover still closed") }
        // Left alone, it sleeps by itself, or an open Otso would run the battery down. On its cable it stays awake.
        Timer {
            interval: 15000; repeat: true
            running: App.prefs.sleepAfter > 0 && !App.tablet.plugged && sleepScreen.state_ === ""
            onRunningChanged: if (running) App.used()   // unplugged just now, or the time was just chosen: count from here
            onTriggered: if (App.idleSeconds() >= App.prefs.sleepAfter * 60) page.sleep("not used for " + App.prefs.sleepAfter + " minutes")
        }
        // A newly installed build starts by itself once nobody has touched Otso for a minute. Only from these screens: a
        // reload keeps the open draft and the cursor, but not a drawing or a half-filled form.
        Timer {
            interval: 15000; repeat: true
            running: sleepScreen.state_ === ""
            onTriggered: {
                if (["Home", "Composer", "Settings"].indexOf(nav.current) < 0 || App.idleSeconds() < 60 || !App.newBuildReady()) return
                App.log("a new build is installed, reloading")
                App.reload()
            }
        }
        // Going back to reMarkable takes a few seconds, so say so before the screen stops answering.
        function leave() { App.flush(); sleepScreen.state_ = "leaving"; leaveDelay.start() }
        Timer { id: leaveDelay; interval: 600; onTriggered: App.quit() }
        Timer { id: offDelay; interval: 900; onTriggered: { App.flush(); power.powerOff() } }
        PowerKey {
            id: power
            property double wokeAt: 0
            onSleepRequested: {
                // The press that wakes the tablet arrives as a press too: don't sleep again on it.
                if (Date.now() - wokeAt < 2500) return
                page.sleep("power button")
            }
            onPressed: if (sleepScreen.state_ === "sleeping" && !sleepDelay.running) { wokeAt = Date.now(); sleepScreen.state_ = "" }
            // After a wake the keyboard comes back as a new device and the screen stops updating, and
            // neither recovers inside this process: start Otso afresh (drafts are saved first).
            onResumed: { App.log("power: woke, reloading"); App.reload() }
            onPowerOffRequested: { App.log("power: off"); sleepDelay.stop(); sleepScreen.state_ = "off"; offDelay.restart() }
        }
    }

    // Keyboard shortcuts that work everywhere. Ctrl+Q reloads and Ctrl+Shift+Q quits (handled in C++ so it works inside text fields too).
    Shortcut { sequences: ["Escape", "Ctrl+W", "Alt+W", "Ctrl+["]; onActivated: {
            if (shortcuts.visible) shortcuts.toggle()
            else if (whatsNew.visible) whatsNew.close()
            else if (loader.item && loader.item.focusMode === true) loader.item.toggleFocus()   // Esc leaves focus mode first
            else nav.back()
        } }
    Shortcut { sequences: ["Ctrl+/", "Alt+/", "Ctrl+?", "Alt+?", "Ctrl+Shift+/", "Alt+Shift+/"]; onActivated: shortcuts.toggle() }
    Shortcut { sequences: ["Ctrl+Shift+R", "Alt+Shift+R"]; onActivated: { App.log("screen refresh"); clearFlash.refresh() } }
    Shortcut { sequences: ["Ctrl+N", "Alt+N"]; enabled: App.signedIn; onActivated: { nav.keepTyped(); App.newDraft("article"); nav.show("Composer") } }
    Shortcut { sequences: ["Ctrl+H", "Alt+H"]; onActivated: { nav.keepTyped(); App.closeDraft(); nav.home() } }
    Shortcut { sequences: ["Ctrl+,", "Alt+,"]; onActivated: nav.show("Settings") }
}
