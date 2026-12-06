import QtQuick

// A row of options; the chosen one is filled. `options` is a list of strings or of {key, title}.
Column {
    id: root
    property string label
    property var options: []
    property string current
    property bool small: true
    signal chosen(string key)
    spacing: 6
    Text { visible: root.label !== ""; text: root.label; width: root.width; wrapMode: Text.Wrap; font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint }
    Flow {
        width: root.width
        spacing: 12
        Repeater {
            model: root.options
            Btn {
                readonly property string k: typeof modelData === "string" ? modelData : modelData.key
                text: typeof modelData === "string" ? modelData : modelData.title
                small: root.small
                checked: root.current === k
                onClicked: root.chosen(k)
            }
        }
    }
}
