import QtQuick

// Under the composer's text, as on the phones: what Details has set (a tap opens Details), a switch for each
// place a copy can go, and each chosen Bluesky or Mastodon copy's count against its limit, with the way into
// writing that text. Counts follow typing after a short pause, so each key doesn't redraw them.
Column {
    id: root
    property var nav
    readonly property var d: App.draft
    readonly property bool isPublic: !d.visibility || d.visibility === "public"
    // Copies go with new public posts; an edit sends its new copies from Details.
    readonly property bool offersCopies: !App.editing && App.targets.length > 0 && isPublic
    property int revision: 0
    property var summary: ({ networks: [] })
    function refresh() { root.summary = App.socialSummary(); root.revision++ }
    function typed() { later.restart() }
    Timer { id: later; interval: 800; onTriggered: root.refresh() }
    Connections { target: App; function onDraftChanged() { root.refresh() } }
    Component.onCompleted: refresh()
    spacing: 16

    // What has been set in Details, at a glance.
    readonly property var chips: {
        const out = [], f = d.fields || {}
        if (d.location) out.push(d.location.indexOf("geo:") === 0 ? "Location" : d.location)
        if (d.tags) out.push("# " + d.tags)
        if (d.published) out.push(d.published.replace("T", " ").substring(0, 16))
        if (d.remoteDraft === true) out.push("Site draft")
        if (f.rsvp) out.push("RSVP " + f.rsvp)
        if (d.visibility && d.visibility !== "public") out.push(d.visibility.charAt(0).toUpperCase() + d.visibility.substring(1))
        if (d.channel) out.push("Channel: " + d.channel)
        return out
    }
    Flow {
        width: parent.width
        spacing: 12
        visible: root.chips.length > 0
        Repeater {
            model: root.chips
            Rectangle {
                width: chipText.implicitWidth + 32; height: 56; radius: 28
                color: Theme.paper; border.color: Theme.rule; border.width: Theme.border
                Text {
                    id: chipText
                    anchors.centerIn: parent
                    text: modelData
                    font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
                }
                MouseArea { anchors.fill: parent; anchors.margins: -4; onClicked: root.nav.show("Details") }
            }
        }
    }

    // Where copies go: tap to add or take one away.
    Flow {
        width: parent.width
        spacing: 12
        visible: root.offersCopies
        Repeater {
            model: App.targets
            Rectangle {
                readonly property bool on: (root.d.syndication || []).indexOf(modelData.uid) >= 0
                width: targetText.implicitWidth + 40; height: 64; radius: 32
                color: on ? Theme.ink : Theme.paper; border.color: Theme.ink; border.width: Theme.border
                Text {
                    id: targetText
                    anchors.centerIn: parent
                    text: (parent.on ? "✓ " : "+ ") + modelData.name
                    font.family: Theme.sans; font.pixelSize: Theme.small + 2; font.bold: parent.on
                    color: parent.on ? Theme.paper : Theme.ink
                }
                MouseArea { anchors.fill: parent; anchors.margins: -4; onClicked: { App.log("copy " + modelData.name); App.toggleTarget(modelData.uid) } }
            }
        }
    }

    // Each chosen network's count: your site's text, or the longest post you wrote.
    Item {
        width: parent.width
        height: Math.max(counts.implicitHeight, socialBtn.height)
        visible: root.offersCopies && root.summary.networks.length > 0
        Row {
            id: counts
            anchors.verticalCenter: parent.verticalCenter
            spacing: 28
            Repeater {
                model: root.summary.networks
                Text {
                    text: modelData.name + " " + modelData.count + "/" + modelData.limit
                    font.family: Theme.sans; font.pixelSize: Theme.small
                    font.bold: modelData.over
                    font.underline: modelData.over && root.summary.written
                    color: modelData.over ? Theme.ink : Theme.faint
                }
            }
        }
        Btn {
            id: socialBtn
            anchors.right: parent.right; anchors.verticalCenter: parent.verticalCenter
            visible: App.threads
            small: true; outlined: true
            text: root.summary.action || "Customize"
            onClicked: root.nav.show("Social")
        }
    }
    Text {
        width: parent.width
        visible: root.offersCopies && root.summary.networks.length > 0 && (root.summary.note || "") !== ""
        text: root.summary.note || ""
        wrapMode: Text.Wrap
        font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
    }
}
