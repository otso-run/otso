import QtQuick

// A labelled multi-line text area that scrolls to keep the cursor in view. Steady cursor, no animation.
Column {
    id: root
    property string label
    property alias text: edit.text
    property string placeholder
    property string path
    property bool mono: false
    property int boxHeight: 400
    property bool frameless: false   // just text on the page, for the main writing area
    property bool markdown: false    // style Markdown as you type

    // Replaces the text with a formatting result ({text, start, end}) and keeps the cursor or selection.
    function apply(r) {
        edit.forceActiveFocus()
        edit.text = r.text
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
            function ensureVisible(r) {
                if (contentY >= r.y) contentY = r.y
                else if (contentY + height <= r.y + r.height) contentY = r.y + r.height - height
            }
            TextEdit {
                id: edit
                width: flick.width
                wrapMode: TextEdit.Wrap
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
                Keys.onDownPressed: (e) => {
                    if (positionToRectangle(cursorPosition).y >= positionToRectangle(length).y) jump(length, e)
                    else e.accepted = false
                }
                Keys.onUpPressed: (e) => {
                    if (positionToRectangle(cursorPosition).y <= positionToRectangle(0).y) jump(0, e)
                    else e.accepted = false
                }
                onTextChanged: if (activeFocus) { if (root.path) App.setField(root.path, text); root.edited(text) }
            }
            Markdown { document: edit.textDocument; enabled: root.markdown; baseSize: Theme.editor; mono: Theme.mono }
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
