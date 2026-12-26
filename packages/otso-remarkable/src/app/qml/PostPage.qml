import QtQuick

// One post from your site: read it, edit it, delete it, or send copies to more places.
Page {
    id: root
    property var nav
    property var arg
    readonly property var p: App.post(arg || "")
    property var chosen: []
    property bool confirmDelete: false
    title: p.kindTitle || "Post"
    onBackTapped: nav.back()

    actions: [
        Btn { visible: !p.isDraft && !!p.url; icon: "copy"; name: "Copy link"; text: "Copy link"; small: true; onClicked: App.copyLink(root.arg) },
        Btn { visible: p.editable === true && App.canUpdate; text: "Edit"; outlined: true; small: true
              onClicked: { App.editPost(root.arg); root.nav.show("Composer") } },
        Btn { visible: App.canDelete; icon: "trash"; name: "Delete post"; text: root.confirmDelete ? "Delete?" : ""; small: true; outlined: root.confirmDelete
              onClicked: { if (root.confirmDelete) { App.deletePost(root.arg); root.nav.back() } else root.confirmDelete = true } }
    ]

    Text { width: parent.width; wrapMode: Text.Wrap; text: p.name || ""; visible: !!p.name; font.family: Theme.sans; font.pixelSize: Theme.title; font.bold: true }
    Text {
        width: parent.width; wrapMode: Text.Wrap
        text: [p.date, p.isDraft ? "Draft" : "", p.tags ? "Tags: " + p.tags : ""].filter(function (s) { return s }).join(" · ")
        font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
    }
    Text { visible: !!p.target; width: parent.width; wrapMode: Text.WrapAnywhere; text: "↳ " + (p.target || ""); font.family: Theme.sans; font.pixelSize: Theme.small }
    // Pictures, from the tablet's cache (fetched the first time the post is opened with a connection).
    Repeater {
        model: p.images || []
        Column {
            width: parent.width
            spacing: 6
            readonly property string file: { App.imagesRevision; return App.cachedImage(modelData) }
            Image {
                visible: parent.file !== ""
                source: parent.file
                width: Math.min(parent.width, implicitWidth || parent.width)
                fillMode: Image.PreserveAspectFit
                asynchronous: true
                sourceSize.width: parent.width
            }
            Text {
                visible: parent.file === "" || (index === 0 && !!p.photoAlt)
                width: parent.width; wrapMode: Text.Wrap
                text: parent.file !== "" ? p.photoAlt
                    : (Wifi.state === "connected" ? "Loading picture…" : "Picture (shown once this post has been opened with Wi-Fi on)")
                      + (index === 0 && p.photoAlt ? ": " + p.photoAlt : "")
                font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
            }
        }
    }
    Text { width: parent.width; wrapMode: Text.Wrap; text: p.text || ""; font.family: Theme.sans; font.pixelSize: Theme.body; lineHeight: 1.2 }
    Text { width: parent.width; wrapMode: Text.WrapAnywhere; text: root.arg || ""; font.family: Theme.mono; font.pixelSize: 22; color: Theme.faint }
    Text { visible: !!p.copies; text: "Copies on " + p.copies; font.family: Theme.sans; font.pixelSize: Theme.small }
    Text {
        visible: p.editable === false
        width: parent.width; wrapMode: Text.Wrap
        text: "This type of post is edited on your site."
        font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
    }

    Column {
        width: parent.width
        spacing: 10
        visible: App.unsyndicated(root.arg || "").length > 0 && !p.isDraft
        Text { text: "Send a copy to"; font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint }
        Flow {
            width: parent.width; spacing: 12
            Repeater {
                model: App.unsyndicated(root.arg || "")
                Btn { small: true; text: modelData.name; checked: root.chosen.indexOf(modelData.uid) >= 0
                      onClicked: root.chosen = checked ? root.chosen.filter(function (u) { return u !== modelData.uid }) : root.chosen.concat([modelData.uid]) }
            }
        }
        Btn { small: true; text: "Send"; enabled: root.chosen.length > 0 && App.online; onClicked: { App.syndicatePost(root.arg, root.chosen); root.chosen = [] } }
    }
}
