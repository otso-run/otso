import QtQuick

// A labelled multi-line text area that scrolls to keep the cursor in view. Steady cursor, no animation.
Column {
    id: root
    property string label
    // The text from outside (the draft). It's copied in only when it differs from what's in the
    // editor: a binding that set the editor's text on every key made it lay out and redraw the whole
    // note each time.
    property string text
    onTextChanged: if (edit.text !== text) adopt(text)
    // Changes only the part that differs, so the cursor stays where it was when another device's typing
    // arrives (the drafts hub) and only the changed lines are laid out again.
    function adopt(t) {
        const old = edit.text
        let a = 0
        while (a < old.length && a < t.length && old.charCodeAt(a) === t.charCodeAt(a)) a++
        let b = 0
        while (b < old.length - a && b < t.length - a && old.charCodeAt(old.length - 1 - b) === t.charCodeAt(t.length - 1 - b)) b++
        if (old.length - b > a) edit.remove(a, old.length - b)
        if (t.length - b > a) edit.insert(a, t.substring(a, t.length - b))
    }
    property string placeholder
    property string path
    property bool mono: false
    property int boxHeight: 400
    property bool frameless: false   // just text on the page, for the main writing area
    property bool markdown: false    // style Markdown as you type
    property bool lists: false       // Return, Tab and taps on [ ] work Markdown lists (signals formatted())
    // Pictures in the text ([{key, alt}]): each gets a small preview in a margin beside its line.
    property var images: []
    // Other devices editing the same text ([{peer, name, position}], the drafts hub): a grey caret with the
    // device's name above it, so you can see where they are writing.
    property var others: []
    readonly property int gutter: images.length > 0 ? 176 : 0
    signal formatted()

    // Slash commands: "/" at the start of a line opens a menu of these ([{op, label, keys}]); typing
    // narrows it, Up and Down choose, Return runs one (the "/word" is removed first), Escape closes.
    property var commands: []
    signal command(string op)
    property int slashDismissed: -1
    readonly property int slashAt: {
        const t = edit.text, p = edit.cursorPosition
        if (root.commands.length === 0 || !edit.activeFocus || edit.selectionStart !== edit.selectionEnd) return -1
        const ls = t.lastIndexOf("\n", p - 1) + 1
        const line = t.substring(ls, p)
        if (!/^\s*\/\w*$/.test(line)) return -1
        const at = ls + line.indexOf("/")
        return at === root.slashDismissed ? -1 : at
    }
    readonly property string slashQuery: slashAt >= 0 ? edit.text.substring(slashAt + 1, edit.cursorPosition).toLowerCase() : ""
    readonly property var slashMatches: slashAt < 0 ? [] : root.commands.filter(function (c) {
        return (c.label + " " + (c.keys || "")).toLowerCase().split(/[\s-]+/).some(function (w) { return w.indexOf(root.slashQuery) === 0 })
    })
    property int slashChosen: 0
    onSlashQueryChanged: slashChosen = 0
    onSlashAtChanged: { slashChosen = 0; if (slashAt < 0 && edit.text.charAt(slashDismissed) !== "/") slashDismissed = -1 }
    function runSlash(i) {
        const c = root.slashMatches[i]
        if (!c) return
        edit.remove(root.slashAt, edit.cursorPosition)
        App.log("slash " + c.op)
        root.command(c.op)
    }
    function slashKey(e) {
        if (root.slashMatches.length === 0) return false
        if (e.key === Qt.Key_Down) root.slashChosen = (root.slashChosen + 1) % root.slashMatches.length
        else if (e.key === Qt.Key_Up) root.slashChosen = (root.slashChosen + root.slashMatches.length - 1) % root.slashMatches.length
        else if (e.key === Qt.Key_Return || e.key === Qt.Key_Enter || e.key === Qt.Key_Tab) root.runSlash(root.slashChosen)
        else if (e.key === Qt.Key_Escape) root.slashDismissed = root.slashAt
        else return false
        return true
    }

    // Offers while writing: the site's posts after "[[" (`links`) and followed accounts after "@" (`mentions`, limited to
    // `networks` when given). They show in the slash menu's place and work the same way: Up, Down, Return or a tap, Escape.
    property bool links: false
    property bool mentions: false
    property var networks: []
    property var offers: []
    property int offerChosen: 0
    property int offerDismissed: -1
    readonly property bool offering: offers.length > 0
    // Only the text just before the cursor is read, and only a "[[" or an "@" in it asks for anything, so
    // ordinary typing costs next to nothing.
    function findOffers() {
        const p = edit.cursorPosition
        if (!(root.links || root.mentions) || !edit.activeFocus || edit.selectionStart !== edit.selectionEnd) return []
        const base = Math.max(0, p - 260), before = edit.getText(base, p)
        const at = Math.max(root.links ? before.lastIndexOf("[[") : -1, root.mentions ? before.lastIndexOf("@") : -1)
        if (at < 0 || before.indexOf("\n", at) >= 0) { root.offerDismissed = -1; return [] }
        if (base + at === root.offerDismissed) return []
        const text = before + edit.getText(p, Math.min(edit.length, p + 2))
        let found = root.links ? App.linkOffers(text, before.length) : []
        if (found.length === 0 && root.mentions) found = App.mentionOffers(text, before.length, root.networks)
        return found.map(function (o) { o.start += base; o.end += base; o.caret += base; return o })
    }
    function refreshOffers() {
        const found = root.findOffers()
        if (found.length === 0 && root.offers.length === 0) return
        // The rows are drawn again only when they differ: each redraw shows on e-ink.
        const same = found.length === root.offers.length && found.every(function (o, i) { return o.title === root.offers[i].title && o.detail === root.offers[i].detail })
        if (!same) { root.offerChosen = 0; root.offers = found }
    }
    function replaceText(o) {
        edit.remove(o.start, o.end)
        edit.insert(o.start, o.text)
        edit.cursorPosition = Math.min(o.caret, edit.length)
    }
    function runOffer(i) {
        const o = root.findOffers()[i]   // worked out again: the text may have grown since the row was drawn
        root.offers = []
        if (o) root.replaceText(o)
    }
    function offerKey(e) {
        if (!root.offering) return false
        const n = root.offers.length
        if (e.key === Qt.Key_Down) root.offerChosen = (root.offerChosen + 1) % n
        else if (e.key === Qt.Key_Up) root.offerChosen = (root.offerChosen + n - 1) % n
        else if (e.key === Qt.Key_Return || e.key === Qt.Key_Enter || e.key === Qt.Key_Tab) root.runOffer(root.offerChosen)
        else if (e.key === Qt.Key_Escape) { root.offerDismissed = root.findOffers()[0].start; root.offers = [] }
        else return false
        return true
    }
    // "]]" typed after a post's exact name makes the link.
    function closeLink() {
        const p = edit.cursorPosition
        if (!root.links || p < 2 || edit.getText(p - 2, p) !== "]]") return
        const base = Math.max(0, p - 260)
        const o = App.closedLink(edit.getText(base, p), p - base)
        if (o.text !== undefined) root.replaceText({ start: o.start + base, end: o.end + base, text: o.text, caret: o.caret + base })
    }

    // A list edit from App.format: applied when it applies, else false so the key does its usual thing.
    function listEdit(op, start, end) {
        if (!root.lists) return false
        const r = App.format(op, edit.text, start, end)
        if (!r || r.text === undefined) return false
        root.formatted()
        root.apply(r)
        return true
    }

    // Alt+Up/Down: the line (or a list item with its nested items) changes places with its neighbour.
    function moveLines(dir) {
        const r = App.format(dir, edit.text, edit.selectionStart, edit.selectionEnd)
        if (r && r.text !== undefined) root.apply(r)
    }

    // Replaces the text with a formatting result ({text, start, end}) and keeps the cursor or selection.
    // Only the changed part is replaced, so formatting can be undone (Alt+Z) like typing.
    function apply(r) {
        edit.forceActiveFocus()
        const a = edit.text, b = r.text
        let p = 0
        while (p < a.length && p < b.length && a[p] === b[p]) p++
        let s = 0
        while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++
        if (a.length - s > p) edit.remove(p, a.length - s)
        if (b.length - s > p) edit.insert(p, b.substring(p, b.length - s))
        if (r.start === r.end) edit.cursorPosition = r.start
        else edit.select(r.start, r.end)
    }
    property alias edit: edit
    signal edited(string text)
    spacing: 6
    Text { visible: root.label !== ""; text: root.label; font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint }
    Rectangle {
        width: root.width
        height: root.boxHeight
        // While the text is dragged, the fast black-and-white refresh, as lists use (Settings > Screen).
        Loader {
            anchors.fill: parent
            z: 1
            active: App.prefs.scrollMode !== "default" && (flick.moving || dragSettle.running)
            sourceComponent: Component { FastMode { mode: App.prefs.scrollMode } }
        }
        Timer { id: dragSettle; interval: 400 }
        Connections { target: flick; function onMovementEnded() { dragSettle.restart() } }
        border.width: root.frameless ? 0 : edit.activeFocus ? 3 : Theme.border
        border.color: Theme.ink
        radius: 8
        Flickable {
            id: flick
            anchors.fill: parent
            anchors.margins: root.frameless ? 0 : 16
            contentWidth: width
            contentHeight: edit.contentHeight
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            flickDeceleration: 100000   // stop where the finger stops: no momentum on e-ink
            onHeightChanged: if (edit.activeFocus) ensureVisible(edit.cursorRectangle)   // the on-screen keyboard came up
            // When the cursor leaves the view, jump so it sits a third of the way in, instead of
            // scrolling one line at a time: each scroll redraws the whole box, the slowest thing on e-ink.
            function ensureVisible(r) {
                const top = Math.max(0, contentHeight - height)
                if (contentY > r.y) contentY = Math.max(0, r.y + r.height - height * 2 / 3)
                else if (contentY + height < r.y + r.height) contentY = Math.min(top, r.y - height / 3)
            }
            FastTextEdit {
                id: edit
                width: flick.width
                height: Math.max(contentHeight, flick.height)   // the whole box takes taps, even when empty
                wrapMode: TextEdit.Wrap
                rightPadding: root.gutter
                textFormat: TextEdit.PlainText   // never scanned for rich text, so each key costs less
                font.family: root.mono ? Theme.mono : root.frameless ? Theme.writing : Theme.sans
                font.pixelSize: root.frameless ? Theme.editor : Theme.body
                selectByMouse: true
                activeFocusOnTab: true
                cursorDelegate: Cursor {}
                onCursorRectangleChanged: flick.ensureVisible(cursorRectangle)
                onCursorPositionChanged: root.refreshOffers()
                onActiveFocusChanged: root.refreshOffers()
                // Down on the last line goes to the end, Up on the first line to the start, as on a Mac.
                // Elsewhere the keys move by a line as usual. With Shift, the selection extends.
                function jump(to, e) {
                    const anchor = selectionStart === cursorPosition ? selectionEnd : selectionStart
                    if (e.modifiers & Qt.ShiftModifier) select(anchor, to); else cursorPosition = to
                }
                Shortcut { sequences: ["Ctrl+Z", "Alt+Z"]; enabled: edit.activeFocus; onActivated: edit.undo() }
                Shortcut { sequences: ["Ctrl+Shift+Z", "Alt+Shift+Z", "Ctrl+Y", "Alt+Y"]; enabled: edit.activeFocus; onActivated: edit.redo() }
                // Alt+Backspace (the Folio's Alt reaches Qt as Control) deletes one word back, and Alt+Delete one
                // word ahead: spaces next to the cursor, then a run of letters (or of punctuation). Qt's own
                // binding for it is Undo, which takes back a whole burst of typing.
                function wordBack(p) {
                    const t = text
                    let i = p
                    while (i > 0 && /\s/.test(t[i - 1]) && t[i - 1] !== "\n") i--
                    if (i === p && i > 0 && t[i - 1] === "\n") return i - 1
                    // As on a Mac: punctuation next to the word goes with it ("stop." in one go).
                    while (i > 0 && !/\s/.test(t[i - 1]) && !/[\p{L}\p{N}_']/u.test(t[i - 1])) i--
                    while (i > 0 && /[\p{L}\p{N}_']/u.test(t[i - 1])) i--
                    return i
                }
                function wordAhead(p) {
                    const t = text
                    let i = p
                    while (i < t.length && /\s/.test(t[i]) && t[i] !== "\n") i++
                    if (i === p && i < t.length && t[i] === "\n") return i + 1
                    while (i < t.length && !/\s/.test(t[i]) && !/[\p{L}\p{N}_']/u.test(t[i])) i++
                    while (i < t.length && /[\p{L}\p{N}_']/u.test(t[i])) i++
                    return i
                }
                // The handlers for single keys below run before this one, so each asks the open menu first.
                function menuKey(e) {
                    if (e.modifiers & (Qt.ControlModifier | Qt.AltModifier | Qt.ShiftModifier) || !(root.offerKey(e) || root.slashKey(e))) return false
                    e.accepted = true
                    return true
                }
                // Escape closes the menu here, instead of the page through its shortcut.
                Keys.onShortcutOverride: (e) => { e.accepted = e.key === Qt.Key_Escape && (root.offering || root.slashMatches.length > 0) }
                Keys.onPressed: (e) => {
                    if (menuKey(e)) return
                    if (e.text === "]" && root.links) Qt.callLater(root.closeLink)
                    const word = e.modifiers & (Qt.ControlModifier | Qt.AltModifier)
                    if (!word || (e.key !== Qt.Key_Backspace && e.key !== Qt.Key_Delete)) return
                    e.accepted = true
                    if (selectionStart !== selectionEnd) { remove(selectionStart, selectionEnd); return }
                    const p = cursorPosition
                    if (e.key === Qt.Key_Backspace) { const s = wordBack(p); if (s < p) remove(s, p) }
                    else { const end = wordAhead(p); if (end > p) remove(p, end) }
                }
                Keys.onDownPressed: (e) => {
                    if (menuKey(e)) return
                    if (e.modifiers & (Qt.ControlModifier | Qt.AltModifier)) { root.moveLines("down"); return }
                    if (positionToRectangle(cursorPosition).y >= positionToRectangle(length).y) jump(length, e)
                    else e.accepted = false
                }
                Keys.onUpPressed: (e) => {
                    if (menuKey(e)) return
                    if (e.modifiers & (Qt.ControlModifier | Qt.AltModifier)) { root.moveLines("up"); return }
                    if (positionToRectangle(cursorPosition).y <= positionToRectangle(0).y) jump(0, e)
                    else e.accepted = false
                }
                Keys.onReturnPressed: (e) => {
                    if (menuKey(e)) return
                    e.accepted = !(e.modifiers & (Qt.ShiftModifier | Qt.ControlModifier | Qt.AltModifier))
                        && selectionStart === selectionEnd && root.listEdit("newline", cursorPosition, cursorPosition)
                }
                Keys.onEnterPressed: (e) => Keys.returnPressed(e)
                Keys.onTabPressed: (e) => { if (!menuKey(e)) e.accepted = root.listEdit("indent", selectionStart, selectionEnd) }
                Keys.onBacktabPressed: (e) => { e.accepted = root.listEdit("outdent", selectionStart, selectionEnd) }
                // A tap on a checklist item's "- [ ]" ticks or unticks it.
                TapHandler {
                    enabled: root.lists
                    onTapped: (pt) => {
                        const p = edit.positionAt(pt.position.x, pt.position.y)
                        // positionAt snaps to the nearest character, so a tap past the end of a short
                        // line lands on its last one. Only a tap right on the box counts.
                        if (Math.abs(edit.positionToRectangle(p).x - pt.position.x) > edit.font.pixelSize) return
                        Qt.callLater(function () { root.listEdit("toggle", p, p) })
                    }
                }
                onTextChanged: if (activeFocus) { if (root.path) App.setField(root.path, text); root.edited(text) }
            }
            Repeater {
                model: root.others
                Item {
                    readonly property rect at: { edit.text; edit.contentHeight; edit.width; return edit.positionToRectangle(Math.min(modelData.position, edit.length)) }
                    x: at.x; y: at.y
                    z: 2
                    Rectangle { width: 3; height: parent.at.height; color: Theme.faint }
                    Rectangle {
                        // Small, in the gap above the line (below it on the first line), so it hides little of the text.
                        y: parent.at.y >= height ? 4 - height : parent.at.height
                        x: Math.min(0, edit.width - root.gutter - width - parent.x)
                        width: tag.implicitWidth + 10; height: tag.implicitHeight
                        radius: 4
                        color: Theme.faint
                        Text {
                            id: tag
                            anchors.centerIn: parent
                            text: modelData.name
                            font.family: Theme.sans; font.pixelSize: Theme.small - 8
                            color: Theme.paper
                        }
                    }
                }
            }
            Markdown { document: edit.textDocument; enabled: root.markdown; baseSize: Theme.editor; mono: Theme.mono }
            // A preview beside each picture's Markdown line; it moves with the line (Alt+Up/Down, cut and paste).
            Repeater {
                model: root.images.length
                Rectangle {
                    readonly property var img: root.images[index] || ({})
                    readonly property string target: (img.key || "").indexOf("http") === 0 ? img.key : "otso-attachment:" + img.key
                    readonly property int at: { edit.text; return edit.text.indexOf("](" + target + ")") }
                    visible: at >= 0
                    width: root.gutter - 16; height: 120
                    x: edit.width - width
                    y: { edit.contentHeight; edit.width; return at >= 0 ? edit.positionToRectangle(at).y : 0 }
                    border.width: Theme.border; border.color: Theme.rule
                    Image {
                        anchors.fill: parent; anchors.margins: 4
                        source: { App.imagesRevision; return App.imageSource(parent.img.key || "") }
                        fillMode: Image.PreserveAspectFit
                        asynchronous: true
                        sourceSize.width: 2 * width
                    }
                }
            }
        }
        // The slash menu, or the posts or people offered, just below the cursor (above it near the bottom of the box).
        Rectangle {
            id: slashMenu
            visible: root.offering || root.slashMatches.length > 0
            z: 20
            readonly property rect at: { edit.cursorRectangle; flick.contentY; return Qt.rect(edit.cursorRectangle.x + flick.x, edit.cursorRectangle.y - flick.contentY + flick.y, 0, edit.cursorRectangle.height) }
            width: root.offering ? Math.min(760, parent.width) : 420
            height: slashCol.implicitHeight + 16
            x: Math.max(0, Math.min(parent.width - width, at.x))
            y: at.y + at.height + 8 + height <= parent.height ? at.y + at.height + 8 : Math.max(0, at.y - height - 8)
            color: Theme.paper; border.color: Theme.ink; border.width: Theme.border; radius: 8
            Column {
                id: slashCol
                x: 8; y: 8; width: parent.width - 16
                Repeater {
                    model: root.slashMatches
                    Rectangle {
                        width: slashCol.width; height: 64; radius: 6
                        color: index === root.slashChosen ? Theme.ink : "transparent"
                        Text {
                            x: 20; anchors.verticalCenter: parent.verticalCenter
                            text: modelData.label
                            font.family: Theme.sans; font.pixelSize: Theme.small + 2
                            color: index === root.slashChosen ? Theme.paper : Theme.ink
                        }
                        MouseArea { anchors.fill: parent; onClicked: root.runSlash(index) }
                    }
                }
                Repeater {
                    model: root.offers
                    Rectangle {
                        readonly property color ink: index === root.offerChosen ? Theme.paper : Theme.ink
                        width: slashCol.width; height: 72; radius: 6
                        color: index === root.offerChosen ? Theme.ink : "transparent"
                        Text {
                            id: offerTitle
                            x: 20; anchors.verticalCenter: parent.verticalCenter
                            width: Math.min(implicitWidth, parent.width - 40 - Math.min(offerDetail.implicitWidth, 260) - 20)
                            text: modelData.title; textFormat: Text.PlainText; elide: Text.ElideRight
                            font.family: Theme.sans; font.pixelSize: Theme.small + 2
                            color: parent.ink
                        }
                        Text {
                            id: offerDetail
                            anchors.left: offerTitle.right; anchors.leftMargin: 20
                            anchors.right: parent.right; anchors.rightMargin: 20
                            anchors.verticalCenter: parent.verticalCenter
                            horizontalAlignment: Text.AlignRight
                            text: modelData.detail; textFormat: Text.PlainText; elide: Text.ElideMiddle
                            font.family: Theme.sans; font.pixelSize: Theme.small
                            color: index === root.offerChosen ? Theme.paper : Theme.faint
                        }
                        MouseArea { anchors.fill: parent; onClicked: root.runOffer(index) }
                    }
                }
            }
        }
        Text {
            x: root.frameless ? 0 : 16; y: x; width: parent.width - 2 * x
            visible: edit.length === 0
            text: root.placeholder
            wrapMode: Text.Wrap
            font: edit.font
            color: Theme.faint
        }
        MouseArea { anchors.fill: parent; enabled: !edit.activeFocus; onClicked: { edit.forceActiveFocus(); edit.cursorPosition = edit.length } }
    }
}
