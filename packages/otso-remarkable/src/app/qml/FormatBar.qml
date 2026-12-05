import QtQuick

// Formatting for the editor: a quiet row of text buttons, plus Alt shortcuts. Each one edits the
// Markdown in place (the markers stay visible), wraps the selection, or applies to the current line.
// Taps don't take focus from the text, so you can select with the pen and tap a button.
Row {
    id: root
    property var area                 // the Area being edited
    signal used()                     // the first use switches a plain-text post to Markdown
    spacing: 4
    x: -30   // the first letter lines up with the text below

    function run(op) {
        const e = area.edit
        const t = e.text, a = e.selectionStart, b = e.selectionEnd
        const r = App.format(op, t, a, b)
        if (!r || r.text === undefined) return
        used()
        area.apply(r)
    }

    Repeater {
        model: [
            { op: "h", label: "H", hint: "Heading" },
            { op: "b", label: "B", bold: true, hint: "Bold" },
            { op: "i", label: "I", italic: true, hint: "Italic" },
            { op: "link", label: "Link" },
            { op: "quote", label: "Quote" },
            { op: "list", label: "List" },
            { op: "num", label: "1. 2. 3." },
            { op: "code", label: "Code" }
        ]
        Rectangle {
            width: Math.max(Theme.tap, t.implicitWidth + 32); height: Theme.tap - 12
            color: m.pressed ? Theme.ink : Theme.paper
            Text {
                id: t
                anchors.centerIn: parent
                text: modelData.label
                font.family: modelData.op === "code" ? Theme.mono : Theme.sans
                font.pixelSize: Theme.small + 4
                font.bold: modelData.bold === true
                font.italic: modelData.italic === true
                color: m.pressed ? Theme.paper : Theme.ink
            }
            MouseArea { id: m; anchors.fill: parent; onClicked: { App.log("format " + modelData.op); root.run(modelData.op) } }
        }
    }

    Shortcut { sequences: ["Ctrl+B", "Alt+B"]; onActivated: root.run("b") }
    Shortcut { sequences: ["Ctrl+I", "Alt+I"]; onActivated: root.run("i") }
    Shortcut { sequences: ["Ctrl+K", "Alt+K"]; onActivated: root.run("link") }
    Shortcut { sequences: ["Ctrl+E", "Alt+E"]; onActivated: root.run("code") }
    Shortcut { sequences: ["Ctrl+L", "Alt+L"]; onActivated: root.run("list") }
    Shortcut { sequences: ["Ctrl+O", "Alt+O"]; onActivated: root.run("num") }
    Shortcut { sequences: ["Ctrl+'", "Alt+'"]; onActivated: root.run("quote") }
    Shortcut { sequences: ["Ctrl+0", "Alt+0"]; onActivated: root.run("h0") }
    Shortcut { sequences: ["Ctrl+1", "Alt+1"]; onActivated: root.run("h1") }
    Shortcut { sequences: ["Ctrl+2", "Alt+2"]; onActivated: root.run("h2") }
    Shortcut { sequences: ["Ctrl+3", "Alt+3"]; onActivated: root.run("h3") }
}
