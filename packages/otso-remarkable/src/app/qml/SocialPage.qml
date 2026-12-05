import QtQuick

// The text of the copies sent to Bluesky and Mastodon, with live counts as each network counts them.
// Empty means your site writes the text. Several posts make a thread, when your site supports threads.
Page {
    id: root
    property var nav
    property var arg
    readonly property var targets: App.socialTargets()
    property var copy: App.social()
    title: "Social text"
    onBackTapped: nav.back()

    function postsFor(uid) {
        const list = copy.separate ? (copy.targets[uid] || []) : (copy.shared || [])
        return list.length ? list : [""]
    }

    Text {
        visible: root.targets.length === 0
        width: parent.width; wrapMode: Text.Wrap
        text: "Choose Bluesky or Mastodon under Details first."
        font.family: Theme.sans; font.pixelSize: Theme.body
    }
    Row {
        spacing: Theme.gap * 2
        visible: root.targets.length > 0
        Toggle { visible: root.targets.length > 1; text: "Different text for each"; checked: root.copy.separate
                 onToggled: (c) => { App.setSocialOption("separate", c); root.copy = App.social() } }
        Toggle { text: "Link back to the post"; checked: root.copy.linkBack
                 onToggled: (c) => { App.setSocialOption("linkBack", c); root.copy = App.social() } }
    }

    // An article's pictures: tap one to send it with the posts (photos go on the last post of a thread).
    readonly property var d: App.draft
    Column {
        width: parent.width
        spacing: 12
        visible: root.targets.length > 0 && root.d.kind === "article" && (root.d.images || []).length > 0
        Text { text: "Pictures with the posts"; font.family: Theme.sans; font.pixelSize: Theme.large; font.bold: true }
        Text {
            width: parent.width; wrapMode: Text.Wrap
            text: "Tap a picture to include it or leave it out (up to four)."
            font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
        }
        Flow {
            width: parent.width
            spacing: Theme.gap
            Repeater {
                model: root.d.images || []
                Column {
                    spacing: 6
                    readonly property bool on: (root.d.socialImages || []).indexOf(modelData.key) >= 0
                    Rectangle {
                        width: 220; height: 165
                        border.width: parent.on ? 5 : Theme.border
                        border.color: parent.on ? Theme.ink : Theme.rule
                        Image {
                            anchors.fill: parent; anchors.margins: 8
                            source: { App.imagesRevision; return App.imageSource(modelData.key) }
                            fillMode: Image.PreserveAspectFit; asynchronous: true; sourceSize.width: 440
                            opacity: parent.parent.on ? 1 : 0.35
                        }
                        MouseArea { anchors.fill: parent; onClicked: App.toggleSocialImage(modelData.key) }
                    }
                    Text {
                        text: parent.on ? "✓ Included" : "Left out"
                        font.family: Theme.sans; font.pixelSize: Theme.small; font.bold: parent.on
                    }
                }
            }
        }
    }

    Repeater {
        // One editor for all networks, or one for each.
        model: root.copy.separate ? root.targets : (root.targets.length ? [{ uid: "", name: root.targets.map(function (t) { return t.name }).join(" and ") }] : [])
        Column {
            id: editor
            width: parent.width
            spacing: 12
            readonly property string uid: modelData.uid
            property var posts: root.postsFor(uid)
            property int revision: 0
            function save() { App.setSocial(uid, posts); revision++ }
            // Changes go through the editor: a change that shrinks the list destroys the delegate whose
            // button started it, so code left in that delegate's handler would never run (and save would be lost).
            function replace(i, count, parts) { const p = posts.slice(); p.splice.apply(p, [i, count].concat(parts)); posts = p; save() }
            function countText(i) {
                revision
                const uids = uid ? [uid] : root.targets.map(function (t) { return t.uid })
                return uids.map(function (u) {
                    const c = App.socialCounts(u, editor.posts)[i]
                    const name = root.targets.filter(function (t) { return t.uid === u })[0].name
                    return (uids.length > 1 ? name + " " : "") + c.count + "/" + c.limit + (c.fits ? "" : " too long")
                }).join(" · ")
            }
            Text { text: modelData.name; font.family: Theme.sans; font.pixelSize: Theme.large; font.bold: true }
            Text {
                visible: editor.posts.length === 1 && editor.posts[0] === ""
                width: parent.width; wrapMode: Text.Wrap
                text: "Empty: your site writes it from the post (" + (editor.uid ? App.defaultSocialCount(editor.uid) : App.defaultSocialCount(root.targets[0].uid)) + " characters)."
                font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
            }
            Repeater {
                model: editor.posts.length
                Column {
                    width: editor.width
                    spacing: 6
                    readonly property int i: index
                    Area {
                        width: parent.width
                        boxHeight: 220
                        label: editor.posts.length > 1 ? "Post " + (i + 1) : ""
                        text: editor.posts[i]
                        onEdited: (t) => editor.replace(i, 1, [t])
                    }
                    Row {
                        spacing: Theme.gap
                        Text { anchors.verticalCenter: parent.verticalCenter; text: editor.countText(i); font.family: Theme.sans; font.pixelSize: Theme.small; font.bold: text.indexOf("too long") >= 0 }
                        Btn { small: true; visible: App.threads && editor.countText(i).indexOf("too long") >= 0; text: "Split into a thread"
                              onClicked: {
                                  editor.replace(i, 1, App.splitSocial(editor.uid || root.targets[0].uid, editor.posts[i]))
                              } }
                        Btn { small: true; visible: editor.posts.length > 1; text: "Remove"
                              onClicked: editor.replace(i, 1, []) }
                    }
                }
            }
            Btn { small: true; visible: App.threads; text: "Add a post to the thread"; onClicked: editor.replace(editor.posts.length, 0, [""]) }
        }
    }
    Text {
        width: parent.width; wrapMode: Text.Wrap
        text: App.socialProblem()
        font.family: Theme.sans; font.pixelSize: Theme.body; font.bold: true
    }
}
