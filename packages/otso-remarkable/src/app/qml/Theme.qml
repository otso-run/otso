pragma Singleton
import QtQuick

// Sizes and colours for e-ink: black on white, large targets, no animation.
QtObject {
    readonly property color ink: "black"
    readonly property color paper: "white"
    readonly property color faint: "#777777"
    readonly property color rule: "#bbbbbb"
    readonly property string sans: "Noto Sans"
    readonly property string mono: "Noto Mono"
    readonly property int body: 30
    readonly property int small: 24
    readonly property int large: 40
    readonly property int title: 48
    readonly property int pad: 28
    readonly property int gap: 18
    readonly property int tap: 84      // smallest tap target
    readonly property int border: 2
}
