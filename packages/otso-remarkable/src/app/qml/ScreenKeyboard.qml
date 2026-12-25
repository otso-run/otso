import QtQuick

// The on-screen keyboard, for writing without the Type Folio. Its keys arrive as ordinary key presses, so
// lists, slash commands and every other key the editor handles work the same. Made for e-ink: letters are
// typed as the finger lands, a key press redraws only that key, and nothing slides or fades.
// (reMarkable's SDK has no keyboard; Qt's own is GPL and isn't in the SDK.)
Rectangle {
    id: root
    property var editor: null          // the text field being typed into
    signal hideTapped()
    height: rows.length * (keyHeight + gap) + gap + 1
    color: Theme.paper
    readonly property int gap: 8
    readonly property int keyHeight: width < 1600 ? 100 : 88

    property bool symbols: false
    // Shift: on for one letter, locked by a second tap, or on by itself where a sentence starts.
    property bool shiftOnce: false
    property bool shiftLock: false
    property bool autoOff: false       // Shift was tapped to turn a sentence's capital off
    property bool sentenceStart: false
    readonly property bool upper: shiftLock || shiftOnce || (sentenceStart && !autoOff)
    // Holding a letter puts its accented forms in the top row, until one is picked or another key is tapped.
    property string accentsOf: ""
    readonly property var accents: ({
        a: "àáâäæãåā", c: "çćč", e: "èéêëēė", i: "ìíîïī", l: "ł", n: "ñń", o: "òóôöœøõō", s: "ßśš", u: "ùúûüū", y: "ÿ", z: "žźż"
    })

    function chars(s) { return Array.from(s).map(c => ({ t: c })) }
    readonly property var topRow: accentsOf === "" ? chars("1234567890") : chars(accents[accentsOf])
    readonly property var letters: [
        chars("qwertyuiop"),
        [{ gap: 0.5 }].concat(chars("asdfghjkl"), [{ gap: 0.5 }]),
        [{ act: "shift", label: "shift", w: 1.5 }].concat(chars("zxcvbnm"), [{ act: "delete", label: "delete", w: 1.5 }]),
        [{ act: "symbols", label: "#+=", w: 1.5 }, { t: "," }, { act: "space", label: "", w: 4 }, { t: "." }, { act: "return", label: "return", w: 1.5 }, { act: "hide", label: "hide", w: 1 }]
    ]
    // Markdown's characters come first, on the first two rows.
    readonly property var signs: [
        chars("#*_`[]()>-"),
        chars("!?'\":;/@&~"),
        chars("+=%$€|\\<").concat([{ act: "delete", label: "delete", w: 2 }]),
        [{ act: "symbols", label: "abc", w: 1.5 }].concat(chars("—{}"), [{ act: "space", label: "", w: 2 }, { t: "…" }, { act: "return", label: "return", w: 1.5 }, { act: "hide", label: "hide", w: 1 }])
    ]
    readonly property var rows: [topRow].concat(symbols ? signs : letters)

    // Every key with its place. Built when the page of keys changes, not on each press.
    readonly property var keys: {
        const out = []
        rows.forEach(function (row, r) {
            const unit = (width - 2 * Theme.gap + gap) / 10
            const total = row.reduce((n, k) => n + (k.gap || k.w || 1), 0)
            let x = Theme.gap + (10 - total) / 2 * unit
            row.forEach(function (k) {
                const w = (k.gap || k.w || 1) * unit
                if (!k.gap) out.push({ t: k.t || "", act: k.act || "", label: k.label !== undefined ? k.label : k.t, x: x, y: 1 + gap + r * (keyHeight + gap), w: w - gap, top: r === 0 })
                x += w
            })
        })
        return out
    }
    // The key under a finger, or the nearest one in that row, so the gaps between keys aren't dead.
    function keyAt(x, y) {
        const row = Math.max(0, Math.min(rows.length - 1, Math.floor((y - 1 - gap / 2) / (keyHeight + gap))))
        let best = -1, far = 60
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i]
            if (Math.round((k.y - 1 - gap) / (keyHeight + gap)) !== row) continue
            const d = Math.max(k.x - x, x - k.x - k.w, 0)
            if (d < far) { best = i; far = d }
        }
        return best
    }

    property var held: ({})            // touch point id -> key index
    property int heldRevision: 0
    function isHeld(i) { heldRevision; for (const id in held) if (held[id] === i) return true; return false }

    function press(id, i) {
        held[id] = i; heldRevision++
        if (i < 0) return
        const k = keys[i]
        repeat.stop(); hold.stop()
        if (k.act === "delete") { App.typeKey(Qt.Key_Backspace, "\b"); repeat.interval = 450; repeat.start() }
        else if (k.act === "space") type(Qt.Key_Space, " ")
        else if (k.act === "return") App.typeKey(Qt.Key_Return, "\r")
        else if (k.t !== "" && k.top && accentsOf !== "") {   // an accent takes the place of the plain letter just typed
            App.typeKey(Qt.Key_Backspace, "\b")
            type(0, accentUpper ? k.t.toUpperCase() : k.t)
        } else if (k.t !== "") {
            const c = upper ? k.t.toUpperCase() : k.t
            hold.letter = accents[k.t] ? k.t : ""
            hold.upper = c !== k.t
            if (hold.letter !== "") hold.start()
            type(0, c)
        }
    }
    property bool accentUpper: false
    function type(key, text) {
        shiftOnce = false; autoOff = false
        App.typeKey(key, text)
    }
    // Keys that change the keyboard itself act as the finger lifts, so the keys don't move under it.
    function release(id) {
        const i = held[id]
        delete held[id]; heldRevision++
        repeat.stop(); hold.stop()
        if (i === undefined || i < 0) return
        const k = keys[i]
        if (accentsOf !== "" && !justHeld) accentsOf = ""
        justHeld = false
        if (k.act === "shift") {
            if (shiftLock) { shiftLock = false; autoOff = true }
            else if (shiftOnce) { shiftOnce = false; shiftLock = doubleTap.running; autoOff = !shiftLock }
            else if (upper) { autoOff = true; doubleTap.restart() }
            else { shiftOnce = true; autoOff = false; doubleTap.restart() }
        }
        else if (k.act === "symbols") symbols = !symbols
        else if (k.act === "hide") hideTapped()
    }
    property bool justHeld: false
    Timer { id: doubleTap; interval: 500 }
    Timer { id: repeat; repeat: true; onTriggered: { interval = 120; App.typeKey(Qt.Key_Backspace, "\b") } }
    Timer {
        id: hold
        property string letter: ""
        property bool upper: false
        interval: 500
        onTriggered: { root.accentUpper = upper; root.justHeld = true; root.accentsOf = letter }
    }

    // A capital where a sentence starts, in prose only: not in addresses, tags or code.
    function lookBack() {
        const e = editor
        if (!e || e.textDocument === undefined || e.font.family === Theme.mono) { sentenceStart = false; return }
        const before = e.getText(Math.max(0, e.cursorPosition - 60), e.cursorPosition)
        sentenceStart = (e.cursorPosition <= 60 && before.trim() === "")
            || /[.!?]["'”’)\]]*\s+$/.test(before)
            || /\n\s*(#{1,6}\s+|>\s*|[-*+]\s+(\[[ x]\]\s+)?|\d+[.)]\s+(\[[ x]\]\s+)?)?$/.test("\n" + before.slice(before.lastIndexOf("\n") + 1)) && (e.cursorPosition <= 60 || before.indexOf("\n") >= 0)
    }
    onEditorChanged: { shiftOnce = false; shiftLock = false; autoOff = false; accentsOf = ""; symbols = false; lookBack() }
    Connections { target: root.editor; ignoreUnknownSignals: true; function onCursorPositionChanged() { root.lookBack() } }

    Rectangle { width: parent.width; height: 1; color: Theme.ink }
    Repeater {
        model: root.keys
        Rectangle {
            readonly property bool on: root.isHeld(index) || (modelData.act === "shift" && root.upper)
            x: modelData.x; y: modelData.y; width: modelData.w; height: root.keyHeight
            radius: 8
            color: on ? Theme.ink : Theme.paper
            border.color: modelData.act === "" || modelData.act === "space" ? Theme.rule : Theme.ink
            border.width: 2
            Text {
                anchors.centerIn: parent
                text: modelData.act === "shift" && root.shiftLock ? "SHIFT" : modelData.label
                font.family: Theme.sans
                font.pixelSize: modelData.act !== "" ? Theme.small + 2 : Theme.title
                color: parent.on ? Theme.paper : Theme.ink
            }
        }
    }
    // One touch area for all the keys, so two thumbs can overlap without losing a letter.
    MultiPointTouchArea {
        anchors.fill: parent
        onPressed: (points) => { for (const p of points) root.press(p.pointId, root.keyAt(p.x, p.y)) }
        onReleased: (points) => { for (const p of points) root.release(p.pointId) }
        onCanceled: (points) => { repeat.stop(); hold.stop(); root.held = ({}); root.heldRevision++ }
    }
    onVisibleChanged: if (!visible) { repeat.stop(); hold.stop(); held = ({}); heldRevision++ }
}
