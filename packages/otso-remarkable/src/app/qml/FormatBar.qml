import QtQuick

// Formatting, in the manner of iA Writer: a quiet row of words along the bottom of the editor.
// Each edits the Markdown in place (the markers stay visible), wraps the selection, or applies to
// the current line. Taps don't take focus from the text, so you can select with the pen and tap.
Rectangle {
    id: root
    property var area                 // the Area being edited
    signal used()                     // the first use switches a plain-text post to Markdown
    implicitHeight: Theme.tap
    color: Theme.paper
    Rectangle { width: parent.width; height: 1; color: Theme.rule }

    function run(op) {
        const e = area.edit
        const r = App.format(op, e.text, e.selectionStart, e.selectionEnd)
        if (!r || r.text === undefined) return
        used()
        area.apply(r)
    }

    Row {
        x: Theme.pad
        anchors.verticalCenter: parent.verticalCenter
        spacing: 0
        Repeater {
            model: [
                { op: "h0", label: "Body" }, { op: "h", label: "Heading" }, { op: "list", label: "List" },
                { op: "num", label: "Numbers" }, { op: "task", label: "Checklist" }, { op: "quote", label: "Blockquote" }, { sep: true },
                { op: "b", label: "Bold", bold: true }, { op: "i", label: "Italic", italic: true },
                { op: "s", label: "Strikethrough", strike: true }, { op: "code", label: "Code", mono: true }, { sep: true },
                { op: "link", label: "Link" }
            ]
            Item {
                width: modelData.sep ? 33 : t.implicitWidth + 36
                height: Theme.tap
                Rectangle { visible: modelData.sep === true; anchors.centerIn: parent; width: 1; height: 40; color: Theme.rule }
                Rectangle { visible: !modelData.sep; anchors.fill: parent; color: m.pressed ? Theme.ink : "transparent" }
                Text {
                    id: t
                    visible: !modelData.sep
                    anchors.centerIn: parent
                    text: modelData.label || ""
                    font.family: modelData.mono ? Theme.mono : Theme.sans
                    font.pixelSize: Theme.small + 2
                    font.bold: modelData.bold === true
                    font.italic: modelData.italic === true
                    font.strikeout: modelData.strike === true
                    color: m.pressed ? Theme.paper : Theme.ink
                }
                MouseArea { id: m; anchors.fill: parent; enabled: !modelData.sep; onClicked: { App.log("format " + modelData.op); root.run(modelData.op) } }
            }
        }
    }

    Shortcut { sequences: ["Ctrl+B", "Alt+B"]; onActivated: root.run("b") }
    Shortcut { sequences: ["Ctrl+I", "Alt+I"]; onActivated: root.run("i") }
    Shortcut { sequences: ["Ctrl+U", "Alt+U"]; onActivated: root.run("s") }
    Shortcut { sequences: ["Ctrl+K", "Alt+K"]; onActivated: root.run("link") }
    Shortcut { sequences: ["Ctrl+E", "Alt+E"]; onActivated: root.run("code") }
    Shortcut { sequences: ["Ctrl+L", "Alt+L"]; onActivated: root.run("list") }
    Shortcut { sequences: ["Ctrl+O", "Alt+O"]; onActivated: root.run("num") }
    Shortcut { sequences: ["Ctrl+T", "Alt+T"]; onActivated: root.run("task") }
    Shortcut { sequences: ["Ctrl+'", "Alt+'"]; onActivated: root.run("quote") }
    Shortcut { sequences: ["Ctrl+0", "Alt+0"]; onActivated: root.run("h0") }
    Shortcut { sequences: ["Ctrl+1", "Alt+1"]; onActivated: root.run("h1") }
    Shortcut { sequences: ["Ctrl+2", "Alt+2"]; onActivated: root.run("h2") }
    Shortcut { sequences: ["Ctrl+3", "Alt+3"]; onActivated: root.run("h3") }
}
