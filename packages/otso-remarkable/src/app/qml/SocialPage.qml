import QtQuick

// The text of the copies sent to Bluesky and Mastodon, with live counts as each network counts them.
// Empty means your site writes the text. Several posts make a thread, when your site supports threads.
Page {
    id: root
    property var nav
    property var arg
    readonly property var targets: App.socialTargets()
    property var copy: App.social()
    property var options: App.socialOptions()
    function reload() { root.copy = App.social(); root.options = App.socialOptions(); root.saves++ }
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
    Text {
        visible: root.targets.length > 0
        width: parent.width; wrapMode: Text.Wrap
        text: "Leave this empty and your site writes the text: your post, shortened to fit, with a link back. Write here to say something else, or split it into a thread."
              + (root.options.linkBack ? " Your site adds the link back when it posts." : "")
        font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
    }
    Flow {
        // Wraps: in portrait the three controls don't fit on one line.
        width: parent.width
        spacing: Theme.gap * 2
        visible: root.targets.length > 0
        // Each network's own text, when the site takes one for each (both ways, every network starts from what was showing).
        Toggle { visible: root.options.separates || root.copy.separate; text: "Different text for each"; checked: root.copy.separate
                 onToggled: (c) => {
                     // Read the copy as saved now: the editors save through App, not into root.copy.
                     const now = App.social()
                     if (c) { const shared = now.shared || []; App.setSocialOption("separate", true); root.targets.forEach(function (t) { App.setSocial(t.uid, shared) }) }
                     else {
                         let first = []
                         root.targets.forEach(function (t) { const p = (now.targets || {})[t.uid] || []; if (!first.length && p.some(function (x) { return x.trim() !== "" })) first = p })
                         App.setSocialOption("separate", false); App.setSocial("", first)
                     }
                     root.reload()
                 } }
        Toggle { visible: root.options.linkBack; text: "End with a link to the post"; checked: root.copy.linkBack
                 onToggled: (c) => { App.setSocialOption("linkBack", c); root.reload() } }
        Btn { small: true; text: "Use your post's text"; visible: root.hasWriting; onClicked: { App.resetSocial(); root.reload() } }
    }
    // Bumped by each editor's save: the editors write through App, so root.copy doesn't change.
    property int saves: 0
    readonly property bool hasWriting: {
        saves
        const copy = App.social()
        const all = (copy.shared || []).concat(Object.keys(copy.targets || {}).reduce(function (a, k) { return a.concat(copy.targets[k]) }, []))
        return all.some(function (x) { return x.trim() !== "" })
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
            function save() { App.setSocial(uid, posts); revision++; root.saves++ }
            // Changes go through the editor: a change that shrinks the list destroys the delegate whose
            // button started it, so code left in that delegate's handler would never run (and save would be lost).
            function replace(i, count, parts) { const p = posts.slice(); p.splice.apply(p, [i, count].concat(parts)); posts = p; save() }
            readonly property bool empty: !posts.some(function (x) { return x.trim() !== "" })
            readonly property string source: root.options.source || ""
            readonly property bool threadable: posts.length === 1 && source !== "" && App.splitSocial(uid, source).length > 1
            function join(i) {
                const parts = [posts[i - 1], posts[i]].map(function (x) { return x.trim() }).filter(function (x) { return x !== "" })
                replace(i - 1, 2, [parts.join("\n\n")])
            }
            function countText(i) {
                revision
                if (editor.empty) return "Your site's text"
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
                        boxHeight: editor.posts.length > 1 ? 230 : 240
                        label: editor.posts.length > 1 ? (i + 1) + " of " + editor.posts.length : ""
                        placeholder: i === 0 ? (editor.posts.length > 1 ? "First post" : "Your post's text, shortened to fit") : "Another post"
                        text: editor.posts[i]
                        mentions: true
                        networks: root.targets.filter(function (t) { return !editor.uid || t.uid === editor.uid }).map(function (t) { return t.service })
                        onEdited: (t) => editor.replace(i, 1, [t])
                    }
                    Flow {
                        // Wraps, so Remove stays on screen next to a long count in portrait.
                        width: parent.width
                        spacing: Theme.gap
                        Text { height: removeBtn.height; verticalAlignment: Text.AlignVCenter; text: editor.countText(i); font.family: Theme.sans; font.pixelSize: Theme.small; font.bold: text.indexOf("too long") >= 0 }
                        Btn { small: true; visible: i > 0; text: "Join with previous"; onClicked: editor.join(i) }
                        Btn { small: true; visible: editor.posts.length > 1 && editor.posts.length < root.options.maxPosts; text: "Insert after"
                              onClicked: editor.replace(i + 1, 0, [""]) }
                        Btn { id: removeBtn; small: true; visible: editor.posts.length > 1; text: "Remove"
                              onClicked: editor.replace(i, 1, []) }
                    }
                    Text {
                        visible: i === editor.posts.length - 1 && root.options.linkBack && root.copy.linkBack
                        text: "Then a link to the post"
                        font.family: Theme.sans; font.pixelSize: Theme.small; color: Theme.faint
                    }
                }
            }
            Flow {
                width: parent.width
                spacing: Theme.gap
                Btn { small: true; visible: App.threads; text: "Add post"
                      enabled: editor.posts.length < root.options.maxPosts && editor.posts[editor.posts.length - 1].trim() !== ""
                      onClicked: editor.replace(editor.posts.length, 0, [""]) }
                // Start from the post itself, as one post or already threaded when it doesn't fit in one.
                Btn { small: true; visible: editor.empty && editor.source !== ""; text: editor.threadable && App.threads ? "Thread your post" : "Start from your post"
                      onClicked: editor.replace(0, editor.posts.length, editor.threadable && App.threads ? App.splitSocial(editor.uid, editor.source) : [editor.source]) }
                Btn { small: true; visible: App.threads && !editor.empty && (editor.countText(0) && editor.posts.some(function (p, j) { return editor.countText(j).indexOf("too long") >= 0 }))
                      text: "Split into posts"
                      onClicked: editor.replace(0, editor.posts.length, App.splitSocial(editor.uid, editor.posts.map(function (x) { return x.trim() }).filter(function (x) { return x !== "" }).join("\n\n"))) }
            }
            Text {
                visible: editor.posts.length > root.options.maxPosts
                text: "A thread can have " + root.options.maxPosts + " posts."
                font.family: Theme.sans; font.pixelSize: Theme.small; font.bold: true
            }
        }
    }
    Text {
        width: parent.width; wrapMode: Text.Wrap
        text: App.socialProblem()
        font.family: Theme.sans; font.pixelSize: Theme.body; font.bold: true
    }
}
