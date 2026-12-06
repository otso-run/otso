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

    // Heading levels and the kinds of list each open a menu above the bar.
    property string openMenu: ""
    property real menuX: 0
    // Opens a menu so its words line up with the word that opened it (18 px in from the item's edge).
    function toggleMenu(name, itemX) {
        root.menuX = Math.max(0, itemX + 18 - 28)
        root.openMenu = root.openMenu === name ? "" : name
    }
    readonly property var menus: ({
        heading: [{ op: "h0", label: "Body" }, { op: "h1", label: "Heading 1" }, { op: "h2", label: "Heading 2" }, { op: "h3", label: "Heading 3" }],
        list: [{ op: "list", label: "List" }, { op: "num", label: "Ordered list" }, { op: "task", label: "Checklist" }, { op: "otask", label: "Ordered checklist" }]
    })
    Rectangle {
        id: menuBox
        visible: root.openMenu !== ""
        z: 10
        x: root.menuX
        y: -height - 6
        width: 360; height: menuCol.implicitHeight + 16
        color: Theme.paper; border.color: Theme.ink; border.width: Theme.border; radius: 8
        Column {
            id: menuCol
            x: 8; y: 8; width: parent.width - 16
            Repeater {
                model: root.openMenu ? root.menus[root.openMenu] : []
                Rectangle {
                    width: menuCol.width; height: 76; radius: 6
                    color: "transparent"; border.color: Theme.ink; border.width: mm.pressed ? Theme.border : 0
                    Text {
                        x: 20; anchors.verticalCenter: parent.verticalCenter
                        text: modelData.label
                        font.family: Theme.sans; font.pixelSize: modelData.op === "h1" ? Theme.small + 10 : modelData.op === "h2" ? Theme.small + 6 : Theme.small + 2
                        font.bold: modelData.op.length === 2 && modelData.op[0] === "h" && modelData.op !== "h0"
                    }
                    MouseArea { id: mm; anchors.fill: parent; onClicked: { App.log("format " + modelData.op); root.openMenu = ""; root.run(modelData.op) } }
                }
            }
        }
    }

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
                { menu: "heading", label: "Heading" }, { menu: "list", label: "List" }, { op: "quote", label: "Blockquote" }, { sep: true },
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
                MouseArea {
                    id: m; anchors.fill: parent; enabled: !modelData.sep
                    onClicked: {
                        if (modelData.menu) { root.toggleMenu(modelData.menu, m.mapToItem(root, 0, 0).x); return }
                        App.log("format " + modelData.op); root.openMenu = ""; root.run(modelData.op)
                    }
                }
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
    Shortcut { sequences: ["Ctrl+Shift+T", "Alt+Shift+T"]; onActivated: root.run("otask") }
    Shortcut { sequences: ["Ctrl+'", "Alt+'"]; onActivated: root.run("quote") }
    Shortcut { sequences: ["Ctrl+0", "Alt+0"]; onActivated: root.run("h0") }
    Shortcut { sequences: ["Ctrl+1", "Alt+1"]; onActivated: root.run("h1") }
    Shortcut { sequences: ["Ctrl+2", "Alt+2"]; onActivated: root.run("h2") }
    Shortcut { sequences: ["Ctrl+3", "Alt+3"]; onActivated: root.run("h3") }
}
