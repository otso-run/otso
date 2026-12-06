import QtQuick

// A labelled multi-line text area that scrolls to keep the cursor in view. Steady cursor, no animation.
Column {
    id: root
    property string label
    // The text from outside (the draft). It's copied in only when it differs from what's in the
    // editor: a binding that set the editor's text on every key made it lay out and redraw the whole
    // note each time.
    property string text
    onTextChanged: if (edit.text !== text) edit.text = text
    property string placeholder
    property string path
    property bool mono: false
    property int boxHeight: 400
    property bool frameless: false   // just text on the page, for the main writing area
    property bool markdown: false    // style Markdown as you type
    property bool lists: false       // Return, Tab and taps on [ ] work Markdown lists (signals formatted())
    // Pictures in the text ([{key, alt}]): each gets a small preview in a margin beside its line.
    property var images: []
    readonly property int gutter: images.length > 0 ? 176 : 0
    signal formatted()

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
                Keys.onPressed: (e) => {
                    const word = e.modifiers & (Qt.ControlModifier | Qt.AltModifier)
                    if (!word || (e.key !== Qt.Key_Backspace && e.key !== Qt.Key_Delete)) return
                    e.accepted = true
                    if (selectionStart !== selectionEnd) { remove(selectionStart, selectionEnd); return }
                    const p = cursorPosition
                    if (e.key === Qt.Key_Backspace) { const s = wordBack(p); if (s < p) remove(s, p) }
                    else { const end = wordAhead(p); if (end > p) remove(p, end) }
                }
                Keys.onDownPressed: (e) => {
                    if (e.modifiers & (Qt.ControlModifier | Qt.AltModifier)) { root.moveLines("down"); return }
                    if (positionToRectangle(cursorPosition).y >= positionToRectangle(length).y) jump(length, e)
                    else e.accepted = false
                }
                Keys.onUpPressed: (e) => {
                    if (e.modifiers & (Qt.ControlModifier | Qt.AltModifier)) { root.moveLines("up"); return }
                    if (positionToRectangle(cursorPosition).y <= positionToRectangle(0).y) jump(0, e)
                    else e.accepted = false
                }
                Keys.onReturnPressed: (e) => {
                    e.accepted = !(e.modifiers & (Qt.ShiftModifier | Qt.ControlModifier | Qt.AltModifier))
                        && selectionStart === selectionEnd && root.listEdit("newline", cursorPosition, cursorPosition)
                }
                Keys.onEnterPressed: (e) => Keys.returnPressed(e)
                Keys.onTabPressed: (e) => { e.accepted = root.listEdit("indent", selectionStart, selectionEnd) }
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
        Text {
            x: root.frameless ? 0 : 16; y: x; width: parent.width - 2 * x
            visible: edit.text === ""
            text: root.placeholder
            wrapMode: Text.Wrap
            font: edit.font
            color: Theme.faint
        }
        MouseArea { anchors.fill: parent; enabled: !edit.activeFocus; onClicked: { edit.forceActiveFocus(); edit.cursorPosition = edit.length } }
    }
}
