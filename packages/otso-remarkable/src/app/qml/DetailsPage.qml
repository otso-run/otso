import QtQuick

// Everything about a post besides its text: tags, address, date, who sees it, where copies go,
// and the exact request the site will receive.
Page {
    id: root
    property var nav
    property var arg
    readonly property var d: App.draft
    property bool showRequest: false
    title: "Details"
    onBackTapped: nav.back()

    Field { width: parent.width; label: "Tags, separated by commas"; text: d.tags || ""; path: "tags" }
    Row {
        width: parent.width; spacing: Theme.gap
        Field { width: (parent.width - Theme.gap) / 2; label: "Address (slug)"; placeholder: "chosen by your site"; text: d.slug || ""; path: "slug"; visible: !App.editing }
        Field { id: published; width: (parent.width - Theme.gap) / 2; label: "Date"; placeholder: "now"; text: d.published || ""; path: "published"
                hint: App.validDate(text) ? "Leave empty for now. A later date schedules the post if your site supports it." : "Use a date, time and time zone offset, such as " + App.now() }
    }
    Field { width: parent.width; label: "Location (optional)"; placeholder: "geo:40.7,-74.0 or a place name"; text: d.location || ""; path: "location" }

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
        Flow {
            width: parent.width
            spacing: 12
            Repeater {
                model: App.targets
                Btn { small: true; text: modelData.name; checked: (d.syndication || []).indexOf(modelData.uid) >= 0; onClicked: App.toggleTarget(modelData.uid) }
            }
        }
        Text {
            visible: d.visibility && d.visibility !== "public" && (d.syndication || []).length > 0
            text: "Copies are only sent for public posts."
            font.family: Theme.sans; font.pixelSize: Theme.small
        }
        Btn { visible: App.socialTargets().length > 0; small: true; text: "Write the text for these posts"; onClicked: nav.show("Social") }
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
    Text {
        visible: root.showRequest
        width: parent.width
        text: root.showRequest ? App.requestPreview() : ""
        wrapMode: Text.WrapAnywhere
        font.family: Theme.mono; font.pixelSize: 22
    }
}
