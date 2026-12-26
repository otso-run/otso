import QtQuick

    // Everything about a post besides its text: tags, address, date, who sees it, where copies go,
    // and the exact request the site will receive.
Page {
    id: root
    property var nav
    property var arg
    readonly property var d: App.draft
    property var known: App.knownTags()
    property bool showRequest: false
    readonly property string postUrl: App.editing ? (d.editURL || "") : ""
    title: "Details"
    onBackTapped: nav.back()
    function leaving() { tags.add() }

    TagField {
        id: tags
        width: parent.width
        label: "Tags"
        own: (d.tags || "").split(",").map(function (t) { return t.trim() }).filter(function (t) { return t !== "" })
        known: root.known
        onAdded: (t) => App.addTags(t)
        onRemoved: (t) => App.removeTag(t)
    }
    Row {
        width: parent.width; spacing: Theme.gap
        Field { width: (parent.width - Theme.gap) / 2; label: "Address (slug)"; placeholder: "chosen by your site"; text: d.slug || ""; path: "slug"; visible: !App.editing }
        Field { id: published; width: (parent.width - Theme.gap) / 2; label: "Date"; placeholder: "now"; text: d.published || ""; path: "published"
                hint: App.validDate(text) ? "Leave empty for now. A later date schedules the post if your site supports it." : "Use a date, time and time zone offset, such as " + App.now() }
    }
    Field { width: parent.width; label: "Location (optional)"; placeholder: "geo:40.7,-74.0 or a place name"; text: d.location || ""; path: "location" }

    // The post's pictures: drawings and pictures in the text. One can be the main picture, which goes
    // in the post's metadata (`featured`, and first for a photo post). An article's pictures can go
    // with its Bluesky and Mastodon copies (up to four).
    Text {
        visible: (root.d.images || []).length > 0
        text: "Pictures"
        font.family: Theme.sans; font.pixelSize: Theme.large; font.bold: true
    }
    Repeater {
        model: root.d.images || []
        Row {
            width: parent.width
            spacing: Theme.gap
            readonly property bool main: root.d.mainImage === modelData.key
            Rectangle {
                width: 260; height: 200; border.width: parent.main ? 4 : Theme.border
                Image {
                    anchors.fill: parent; anchors.margins: 6
                    source: { App.imagesRevision; return App.imageSource(modelData.key) }
                    fillMode: Image.PreserveAspectFit; asynchronous: true; sourceSize.width: 520
                }
            }
            Column {
                width: parent.width - 260 - Theme.gap
                spacing: 10
                Text {
                    width: parent.width; wrapMode: Text.Wrap
                    text: modelData.inText ? (modelData.alt ? "In the text: " + modelData.alt : "In the text (no description)")
                        : modelData.removed ? "Deleted from the text, so it won't be posted." : ""
                    visible: text !== ""
                    font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
                }
                Field { visible: !modelData.inText && !modelData.removed; width: parent.width; label: "Describe the picture (alt text)"; text: modelData.alt || ""; path: "alt." + modelData.key }
                Row {
                    spacing: Theme.gap
                    Btn { small: true; text: parent.parent.parent.main ? "Main picture ✓" : "Make main picture"; primary: parent.parent.parent.main
                          visible: (root.d.images || []).length > 1 || root.d.kind === "article"; onClicked: App.setMainImage(modelData.key) }
                    Btn { small: true; visible: root.d.kind === "article" && App.socialTargets().length > 0
                          readonly property bool on: (root.d.socialImages || []).indexOf(modelData.key) >= 0
                          text: on ? "With social posts ✓" : "Add to social posts"; primary: on
                          onClicked: App.toggleSocialImage(modelData.key) }
                    Btn { small: true; visible: modelData.key.indexOf("http") !== 0; text: "Remove"; onClicked: App.removeAttachment(modelData.key) }
                }
            }
        }
    }


    Choice {
        width: parent.width
        label: "Who can see it"
        options: [{ key: "", title: "Site default" }].concat(App.visibilityOptions)
        current: d.visibility || ""
        onChosen: (key) => App.setField("visibility", key)
    }
    Choice {
        width: parent.width
        visible: App.channels.length > 0
        label: "Channel"
        options: [{ key: "", title: "Default" }].concat(App.channels)
        current: d.channel || ""
        onChosen: (key) => App.setField("channel", key)
    }
    Toggle { visible: !App.editing; text: "Save as a draft on my site (not published)"; checked: d.remoteDraft === true; onToggled: (c) => App.setField("remoteDraft", c) }
    Choice {
        width: parent.width
        visible: App.formats().length > 1
        label: "Text format"
        options: App.formats()
        current: d.format || ""
        onChosen: (key) => App.setField("format", key)
    }

    Column {
        width: parent.width
        spacing: 10
        visible: App.targets.length > 0 && !App.editing
        Text { text: "Also post to"; font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint }
        Repeater {
            model: App.targets
            Toggle { text: modelData.name; checked: (d.syndication || []).indexOf(modelData.uid) >= 0; onToggled: App.toggleTarget(modelData.uid) }
        }
        Text {
            visible: d.visibility && d.visibility !== "public" && (d.syndication || []).length > 0
            text: "Copies are only sent for public posts."
            font.family: Theme.sans; font.pixelSize: Theme.small
        }
        Btn { visible: App.socialTargets().length > 0; small: true; text: "Write the text for these posts"; onClicked: nav.show("Social") }
    }

    // A published post: where it has gone (ticked, done) and where else it can go. Ticked ones are sent
    // with the update.
    Column {
        width: parent.width
        spacing: 10
        visible: root.postUrl !== "" && App.targets.length > 0
        readonly property var notYet: root.postUrl !== "" ? App.unsyndicated(root.postUrl).map(function (t) { return t.uid }) : []
        Text { text: "Also post to"; font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint }
        Repeater {
            model: App.targets
            Toggle {
                readonly property bool sent: parent.notYet.indexOf(modelData.uid) < 0
                enabled: !sent
                opacity: sent ? 0.6 : 1
                text: modelData.name + (sent ? " (already posted)" : "")
                checked: sent || (d.syndication || []).indexOf(modelData.uid) >= 0
                onToggled: App.toggleTarget(modelData.uid)
            }
        }
        Text {
            visible: (d.syndication || []).length > 0
            width: parent.width; wrapMode: Text.Wrap
            text: "Sent when you tap Update."
            font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
        }
    }

    Row {
        spacing: Theme.gap
        Btn { small: true; text: root.showRequest ? "Hide the request" : "Show the request"; onClicked: root.showRequest = !root.showRequest }
        Text { anchors.verticalCenter: parent.verticalCenter; text: App.problem(); font.family: Theme.sans; font.pixelSize: Theme.small; width: root.width - 500; wrapMode: Text.Wrap }
    }
    Btn {
        property bool sure: false
        icon: "trash"; outlined: sure
        text: sure ? "Delete this draft?" : (App.editing ? "Discard changes" : "Delete draft")
        onClicked: { if (sure) { App.discardDraft(); root.nav.home() } else sure = true }
    }
    Btn {
        property bool sure: false
        visible: root.postUrl !== "" && App.canDelete
        icon: "trash"; outlined: sure
        text: sure ? "Delete it from your site?" : "Delete post"
        onClicked: { if (sure) { const u = root.postUrl; App.discardDraft(); App.deletePost(u); root.nav.home() } else sure = true }
    }
    Text {
        visible: root.showRequest
        width: parent.width
        text: root.showRequest ? App.requestPreview() : ""
        wrapMode: Text.WrapAnywhere
        font.family: Theme.mono; font.pixelSize: 22
    }
}
