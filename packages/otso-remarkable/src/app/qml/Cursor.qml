import QtQuick

// A steady cursor: a plain line that never blinks, because blinking makes e-ink flash.
Rectangle {
    width: 3
    color: Theme.ink
    visible: parent && parent.cursorVisible !== undefined ? parent.cursorVisible : true
}
