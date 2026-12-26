import QtQuick

// Writing and editing a post of any type. Changes are saved on the tablet as you type;
// Publish puts the post in the queue, which sends it now or when the tablet is next online.
Page {
    id: root
    property alias bodyArea: content
    property var nav
    property var arg
    readonly property var d: App.draft
    readonly property string k: d.kind || "note"
    readonly property bool editing: App.editing
    property bool choosingKind: false
    property bool choosingSend: false
    property real sendMenuRight: 0
    function toggleSend() {
        root.sendMenuRight = sendBtn.mapToItem(root, sendBtn.width, 0).x
        root.choosingSend = !root.choosingSend
    }
    function publishAs(draft) {
        root.choosingSend = false
        App.setField("remoteDraft", draft)
        root.publish()
    }
    // The send menu, under the send button and lined up with its right edge.
    MouseArea {
        parent: root
        z: 40
        anchors.fill: parent
        visible: root.choosingSend
        onClicked: root.choosingSend = false
        Rectangle {
            x: root.sendMenuRight - width; y: Theme.tap + 24
            width: 380; height: sendCol.implicitHeight + 16
            color: Theme.paper; border.color: Theme.ink; border.width: Theme.border; radius: 8
            MouseArea { anchors.fill: parent }
            Column {
                id: sendCol
                x: 8; y: 8; width: parent.width - 16
                Repeater {
                    model: [{ label: "Publish", draft: false }, { label: "Publish as draft", draft: true }]
                    Rectangle {
                        width: sendCol.width; height: 84; radius: 6
                        color: "transparent"; border.color: Theme.ink; border.width: sm.pressed ? Theme.border : 0
                        Text {
                            x: 20; anchors.verticalCenter: parent.verticalCenter
                            text: modelData.label
                            font.family: Theme.sans; font.pixelSize: Theme.small + 2; font.bold: index === 0
                        }
                        MouseArea { id: sm; anchors.fill: parent; onClicked: root.publishAs(modelData.draft) }
                    }
                }
            }
        }
    }

    // Post type, in the top bar on the left: its icon and name. While the post is new, a tap opens a
    // menu of the types under it.
    leading: [
        Item {
            visible: !App.loadingPost
            anchors.verticalCenter: parent ? parent.verticalCenter : undefined
            width: kindRow.implicitWidth + 24; height: Theme.tap
            id: kindButton
            Rectangle { anchors.fill: parent; radius: 8; color: "transparent"; border.color: Theme.ink; border.width: root.choosingKind || kindTap.pressed ? Theme.border : 0 }
            Row {
                id: kindRow
                x: 12
                anchors.verticalCenter: parent.verticalCenter
                spacing: 12
                Image {
                    anchors.verticalCenter: parent.verticalCenter
                    width: 40; height: 40
                    source: "qrc:/icons/" + root.k + ".png"
                    sourceSize: Qt.size(96, 96); smooth: true; mipmap: true
                }
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: d.kindTitle || ""
                    font.family: Theme.sans; font.pixelSize: Theme.small
                }
            }
            MouseArea { id: kindTap; anchors.fill: parent; enabled: !root.editing; onClicked: { kindMenu.more = false; root.choosingKind = !root.choosingKind } }
        }
    ]
    // The menu: over the page, under the bar; a tap outside closes it.
    MouseArea {
        parent: root
        z: 40
        anchors.fill: parent
        visible: root.choosingKind
        onClicked: root.choosingKind = false
        Rectangle {
            // Under the type button, its icons in line with the button's icon.
            x: kindButton.mapToItem(root, 0, 0).x + 12 - 28; y: Theme.tap + 24
            width: 420; height: kindMenu.implicitHeight + 16
            color: Theme.paper; border.color: Theme.ink; border.width: Theme.border; radius: 8
            MouseArea { anchors.fill: parent }   // taps on the menu's edge don't close it
            KindPicker {
                id: kindMenu
                x: 8; y: 8; width: parent.width - 16
                menu: true; spacing: 0
                current: root.k
                onChosen: (key) => { root.choosingKind = false; App.setKind(key) }
            }
        }
    }
    // Focus mode: only the words. The bar, the other fields and the formatting row are hidden.
    property bool focusMode: false
    chrome: !focusMode
    function toggleFocus() { focusMode = !focusMode; App.log("focus " + focusMode); content.edit.forceActiveFocus() }
    property string error: ""
    title: editing ? "Editing" : ""
    // Back keeps what you wrote: the draft is saved (and left out if nothing changed).
    onBackTapped: { App.closeDraft(); nav.back() }

    function publish() {
        error = App.publish()
        if (error === "") nav.home()
    }
    function has(kinds) { return kinds.indexOf(k) >= 0 }
    readonly property bool hasContent: !has(["like", "repost", "weight", "exercise", "itinerary"])

    actions: [
        Btn { icon: "details"; name: "Details"; onClicked: nav.show("Details") },
        Btn {
            id: sendBtn
            icon: "send"; name: editing ? "Update" : "Publish"; outlined: true
            // A published post updates straight away; a new one offers Publish or Publish as draft.
            onClicked: editing ? root.publish() : root.toggleSend()
        }
    ]

    Shortcut { sequences: ["Ctrl+Return", "Ctrl+Enter", "Alt+Return", "Alt+Enter"]; onActivated: root.publish() }
    // Formatting along the bottom, for posts whose text can be Markdown. Using it turns a plain-text post into Markdown.
    footer: Component {
        FormatBar {
            visible: !root.focusMode && content.visible && d.format !== "html" && (d.formats || []).indexOf("markdown") >= 0
            enabled: visible
            area: content
            onUsed: if (d.format === "plain") App.setField("format", "markdown")
        }
    }

    Shortcut { sequences: ["Ctrl+Shift+F", "Alt+Shift+F"]; enabled: content.visible; onActivated: root.toggleFocus() }
    // Focus mode's switch: always in the bottom-right corner, in both modes, so it's also the way back.
    Btn {
        parent: root
        z: 5
        visible: content.visible
        icon: "focus"; name: root.focusMode ? "Leave focus" : "Focus"
        outlined: root.focusMode
        color: "transparent"          // sits on the formatting bar without covering its top rule
        opacity: root.focusMode ? 1 : 0.6   // grey, quieter than the formatting words
        height: Theme.tap - 8
        anchors.right: parent.right; anchors.rightMargin: Theme.pad
        anchors.bottom: parent.bottom; anchors.bottomMargin: 4
        onClicked: root.toggleFocus()
    }
    Shortcut { sequences: ["Ctrl+S", "Alt+S"]; onActivated: { App.saveDraft(); nav.back(); App.closeDraft() } }
    Shortcut { sequences: ["Ctrl+D", "Alt+D"]; onActivated: nav.show("Details") }
    Shortcut { sequences: ["Ctrl+P", "Alt+P"]; enabled: d.takesDrawings === true; onActivated: root.draw() }
    // In an article the drawing goes where the cursor is.
    // A slash command from the editor (the "/word" is already gone).
    function slashCommand(op) {
        const e = content.edit, p = e.cursorPosition, t = e.text
        if (op === "draw") { root.draw(); return }
        if (op === "paste") { e.paste(); return }   // the on-screen keyboard has no key for it
        if (op === "hr" || op === "codeblock") {
            // On a line of its own, after a blank line, so Markdown reads it as a block.
            const ls = t.lastIndexOf("\n", p - 1) + 1, nl = t.indexOf("\n", p), lineEnd = nl < 0 ? t.length : nl
            const empty = t.substring(ls, lineEnd).trim() === ""
            if (empty && lineEnd > ls) e.remove(ls, lineEnd)
            const at = empty ? ls : lineEnd
            let lead = empty ? "" : "\n"
            const pre = e.text.substring(0, at) + lead
            if (pre.length > 0 && !pre.endsWith("\n\n")) lead += "\n"
            const block = op === "hr" ? "---\n\n" : "```\n\n```\n"
            e.insert(at, lead + block)
            e.cursorPosition = at + lead.length + (op === "hr" ? 5 : 4)
            if (d.format === "plain") App.setField("format", "markdown")
            return
        }
        const r = App.format(op, e.text, e.selectionStart, e.selectionEnd)
        if (r && r.text !== undefined) { if (d.format === "plain") App.setField("format", "markdown"); content.apply(r) }
    }
    function draw() { nav.show("Drawing", { at: content.edit.activeFocus || content.edit.cursorPosition > 0 ? content.edit.cursorPosition : -1 }) }

    // Puts the cursor where writing starts, once the screen is laid out.
    Timer {
        interval: 50; running: true
        onTriggered: {
        if (App.loadingPost) return
        const back = App.takeCursor()   // back from adding a drawing: the cursor goes just after it
        if (back >= 0) { content.edit.forceActiveFocus(); content.edit.cursorPosition = Math.min(back, content.edit.length); return }
        if (root.hasContent && !root.has(["article", "event", "bookmark", "reply"])) content.edit.forceActiveFocus()
        else if (root.has(["reply", "bookmark", "like", "repost"])) target.input.forceActiveFocus()
        else if (root.has(["article", "event"])) titleField.input.forceActiveFocus()
        }
    }

    // Where you are writing goes to the other devices with this draft open (the drafts hub).
    Connections {
        target: content.edit
        function onCursorPositionChanged() { App.caret = content.edit.cursorPosition; if (content.edit.activeFocus) App.hub.caretMoved(content.edit.cursorPosition) }
        function onActiveFocusChanged() { if (content.edit.activeFocus) App.hub.caretMoved(content.edit.cursorPosition) }
    }
    Connections {
        target: App
        function onPostOpened() { content.edit.forceActiveFocus() }
        function onPostFailed(url) { nav.back(); nav.show("Post", url) }
    }

    Column {
        width: parent.width
        spacing: Theme.gap
        visible: !root.focusMode
        Text {
            visible: App.loadingPost
            text: "Opening the post from your site…"
            font.family: Theme.sans; font.pixelSize: Theme.body
        }

        Field {
            id: titleField
            width: parent.width
            visible: has(["article", "event", "bookmark"])
            label: k === "event" ? "Event name" : k === "bookmark" ? "Title (optional)" : "Title"
            text: d.title || ""
            path: "title"
            onEdited: publishBar.typed()
        }
        Field {
            id: target
            width: parent.width
            visible: has(["reply", "bookmark", "like", "repost"])
            label: ({ reply: "Replying to", bookmark: "Page to bookmark", like: "Page you like", repost: "Page to repost" })[k] || ""
            placeholder: "https://"
            text: d.target || ""
            path: "target"
        }
        Choice {
            width: parent.width
            visible: k === "reply"
            label: "RSVP, when replying to an event"
            options: [{ key: "", title: "None" }, "yes", "no", "maybe", "interested"]
            current: (d.fields || {}).rsvp || ""
            onChosen: (key) => { App.setField("fields.rsvp", key); current = key }
        }

        // Event
        Row {
            width: parent.width; spacing: Theme.gap; visible: k === "event"
            Field { id: start; width: (parent.width - Theme.gap) / 2; label: "Starts"; placeholder: "2026-12-05T18:00:00-05:00"; text: (d.fields || {}).start || ""; path: "fields.start"
                    hint: App.validDate(text) ? "" : "Use a date, time and time zone offset" }
            Field { width: (parent.width - Theme.gap) / 2; label: "Ends (optional)"; placeholder: "2026-12-05T20:00:00-05:00"; text: (d.fields || {}).end || ""; path: "fields.end"
                    hint: App.validDate(text) ? "" : "Use a date, time and time zone offset" }
        }
        Btn { visible: k === "event" && start.text === ""; small: true; text: "Starts now"; onClicked: { start.text = App.now(); App.setField("fields.start", start.text) } }
        Row {
            width: parent.width; spacing: Theme.gap; visible: k === "event"
            Field { width: (parent.width - Theme.gap) / 2; label: "Place (optional)"; text: (d.fields || {})["place-name"] || ""; path: "fields.place-name" }
            Field { width: (parent.width - Theme.gap) / 2; label: "Town or city"; text: (d.fields || {}).locality || ""; path: "fields.locality" }
        }
        Row {
            width: parent.width; spacing: Theme.gap; visible: k === "event"
            Field { width: (parent.width - Theme.gap) / 2; label: "Part of a conference (optional)"; text: (d.fields || {})["conference-name"] || ""; path: "fields.conference-name" }
            Field { width: (parent.width - Theme.gap) / 2; label: "Conference link"; placeholder: "https://"; text: (d.fields || {})["conference-url"] || ""; path: "fields.conference-url" }
        }

        // Review
        Row {
            width: parent.width; spacing: Theme.gap; visible: k === "review"
            Field { width: (parent.width - Theme.gap) / 2; label: "What you're reviewing"; text: (d.fields || {})["item-name"] || ""; path: "fields.item-name" }
            Field { width: (parent.width - Theme.gap) / 2; label: "Its link"; placeholder: "https://"; text: (d.fields || {})["item-url"] || ""; path: "fields.item-url" }
        }
        Choice {
            width: parent.width; visible: k === "review"
            label: "Rating"
            options: ["1", "2", "3", "4", "5"]
            current: String((d.fields || {}).rating || "5")
            onChosen: (key) => { App.setField("fields.rating", key); current = key }
        }
        Field { width: parent.width; visible: has(["review", "bookmark"]); label: k === "review" ? "Summary (optional)" : "Quote or summary (optional)"; text: (d.fields || {}).summary || ""; path: "fields.summary" }

        // Measures
        Field { width: 500; visible: k === "weight"; label: "Weight (" + App.prefs.weightUnit + ")"; text: (d.fields || {}).weight || ""; path: "fields.weight" }
        Row {
            width: parent.width; spacing: Theme.gap; visible: k === "exercise"
            Field { width: (parent.width - 2 * Theme.gap) / 3; label: "Activity"; placeholder: "running"; text: (d.fields || {}).activity || ""; path: "fields.activity" }
            Field { width: (parent.width - 2 * Theme.gap) / 3; label: "Minutes"; text: (d.fields || {}).minutes || ""; path: "fields.minutes" }
            Field { width: (parent.width - 2 * Theme.gap) / 3; label: "Heart rate (optional)"; text: (d.fields || {}).heartrate || ""; path: "fields.heartrate" }
        }
        Field { width: 500; visible: k === "code"; label: "Language"; placeholder: "swift"; text: (d.fields || {}).language || ""; path: "fields.language" }

        // Itinerary
        Repeater {
            model: k === "itinerary" ? (d.legs || []) : []
            Column {
                width: parent.width
                spacing: 10
                property int leg: index
                Row {
                    spacing: Theme.gap
                    Text { anchors.verticalCenter: parent.verticalCenter; text: "Leg " + (index + 1); font.family: Theme.sans; font.pixelSize: Theme.body; font.bold: true }
                    Choice { width: root.flick.width - 420; options: ["air", "train", "bus", "boat", "car"]; current: modelData.transitType || "air"
                             onChosen: (key) => { App.setField("legs." + leg + ".transitType", key); current = key } }
                    Btn { small: true; text: "Remove"; visible: (d.legs || []).length > 1; onClicked: App.removeLeg(leg) }
                }
                Row {
                    width: parent.width; spacing: Theme.gap
                    Field { width: (parent.width - 3 * Theme.gap) / 4; label: "From"; text: modelData.origin || ""; path: "legs." + leg + ".origin" }
                    Field { width: (parent.width - 3 * Theme.gap) / 4; label: "To"; text: modelData.destination || ""; path: "legs." + leg + ".destination" }
                    Field { width: (parent.width - 3 * Theme.gap) / 4; label: "Operator"; text: modelData.operatorName || ""; path: "legs." + leg + ".operator" }
                    Field { width: (parent.width - 3 * Theme.gap) / 4; label: "Number"; text: modelData.number || ""; path: "legs." + leg + ".number" }
                }
                Row {
                    width: parent.width; spacing: Theme.gap
                    Field { width: (parent.width - Theme.gap) / 2; label: "Departs"; placeholder: "2026-12-05T09:30:00-05:00"; text: modelData.departure || ""; path: "legs." + leg + ".departure" }
                    Field { width: (parent.width - Theme.gap) / 2; label: "Arrives"; placeholder: "2026-12-05T12:10:00-08:00"; text: modelData.arrival || ""; path: "legs." + leg + ".arrival" }
                }
            }
        }
        Btn { visible: k === "itinerary"; small: true; text: "Add a leg"; onClicked: App.addLeg() }


    }

    Area {
        id: content
        width: parent.width
        frameless: true
        markdown: d.format === "markdown"
        lists: d.format !== "html" && (d.formats || []).indexOf("markdown") >= 0
        links: d.format !== "html" && k !== "code"
        mentions: links
        onFormatted: if (d.format === "plain") App.setField("format", "markdown")
        visible: root.hasContent && !App.loadingPost
        images: k === "article" ? (d.images || []).filter(function (i) { return i.inText }) : []
        others: App.hub.others
        label: ({ photo: "Caption", event: "Description (optional)", review: "Review (optional)", code: "Code", bookmark: "Your note (optional)" })[k] || ""
        placeholder: k === "note" ? "What's on your mind?" : k === "reply" ? "Your reply" : ""
        mono: k === "code"
        // The writing area reaches down to the formatting bar, so a tap anywhere below the words
        // lands in it.
        boxHeight: has(["note", "article", "reply", "code"])
            ? Math.max(380, root.flick.height - y - Theme.pad - (root.chrome ? Theme.pad : 3 * Theme.pad) - (tail.height > 0 && tail.visible ? root.bodySpacing + tail.height : 0))
            : 320
        text: d.content || ""
        path: "content"
        commands: !content.lists ? [] : [
            { op: "h1", label: "Heading 1", keys: "title h1" }, { op: "h2", label: "Heading 2", keys: "h2" },
            { op: "h3", label: "Heading 3", keys: "h3" }, { op: "h0", label: "Body text", keys: "paragraph normal" },
            { op: "list", label: "List", keys: "bullet unordered" }, { op: "num", label: "Ordered list", keys: "numbered" },
            { op: "task", label: "Checklist", keys: "todo task checkbox" }, { op: "quote", label: "Quote", keys: "blockquote" },
            { op: "hr", label: "Divider", keys: "hr rule line horizontal" }, { op: "codeblock", label: "Code block", keys: "pre fence" },
            { op: "paste", label: "Paste", keys: "clipboard link" }
        ].concat(d.takesDrawings === true ? [{ op: "draw", label: "Drawing", keys: "picture image sketch" }] : [])
        onCommand: (op) => root.slashCommand(op)
        onEdited: publishBar.typed()
    }

    Column {
        id: tail
        width: parent.width
        spacing: Theme.gap
        visible: !root.focusMode
        PublishBar { id: publishBar; width: parent.width; nav: root.nav; visible: !App.loadingPost }
        Text {
            width: parent.width
            visible: root.error !== ""
            text: root.error
            wrapMode: Text.Wrap
            font.family: Theme.sans; font.pixelSize: Theme.body; font.bold: true
        }

    }

}
