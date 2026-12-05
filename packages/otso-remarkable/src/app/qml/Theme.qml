pragma Singleton
import QtQuick

// Sizes and colours for e-ink: black on white, large targets, no animation.
QtObject {
    // The Type Folio's key that Qt reads as Control is the one marked Alt, so hints say Alt on the tablet.
    function keys(s) { return App.onTablet ? s.replace(/Ctrl/g, "Alt") : s }
    readonly property color ink: "black"
    readonly property color paper: "white"
    readonly property color faint: "#666666"   // meta text and placeholders; lighter greys dither away on e-ink
    readonly property color rule: "#999999"    // 1px separators only
    readonly property string sans: "iA Writer Quattro S"   // the interface
    readonly property string writing: "iA Writer Duo S"    // the editor, as in iA Writer
    readonly property string mono: "iA Writer Mono S"      // code
    readonly property int body: 32
    readonly property int small: 24
    readonly property int editor: 34
    readonly property int large: 40
    readonly property int title: 44
    readonly property int column: 1240   // one reading column, about 75 characters
    readonly property int pad: 28
    readonly property int gap: 18
    readonly property int tap: 84      // smallest tap target
    readonly property int border: 2
}
