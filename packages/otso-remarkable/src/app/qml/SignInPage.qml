import QtQuick

// Signing in happens in a browser on a computer or phone, so passkeys and your site's own sign-in work.
// The tablet serves a small page while this screen is open; every request needs the code shown here.
Page {
    id: root
    property var nav
    property var arg
    property bool typing: false
    title: "Sign in"
    back: App.signedIn
    onBackTapped: nav.back()
    Component.onCompleted: App.startSetup()
    Component.onDestruction: App.stopSetup()

    actions: [ Btn { visible: !App.signedIn; text: "Quit"; small: true; onClicked: App.quit() } ]

    Text {
        width: parent.width
        wrapMode: Text.Wrap
        text: "On a computer or phone, open this address in a browser:"
        font.family: Theme.sans; font.pixelSize: Theme.body
    }
    Repeater {
        model: App.setupAddresses
        Text {
            text: modelData + (index === 0 && modelData.indexOf("10.11.99.1") >= 0 ? "   (with the tablet plugged in by USB)" : "   (on the same Wi-Fi)")
            font.family: Theme.mono; font.pixelSize: Theme.large; font.bold: index === 0
        }
    }
    Text {
        visible: App.setupAddresses.length === 0
        text: "Connect the tablet to Wi-Fi or plug it in by USB."
        font.family: Theme.sans; font.pixelSize: Theme.body
    }
    Row {
        spacing: Theme.gap
        Text { anchors.verticalCenter: parent.verticalCenter; text: "and enter this code:"; font.family: Theme.sans; font.pixelSize: Theme.body }
        Text { text: App.setupCode.replace(/(\d{3})(\d{3})/, "$1 $2"); font.family: Theme.mono; font.pixelSize: 96; font.bold: true }
    }
    Text {
        width: parent.width
        wrapMode: Text.Wrap
        text: "Then sign in with your website (IndieAuth, so your passkey works), or paste an access token from your site. "
            + "The token goes straight to the tablet and is kept only here."
        font.family: Theme.sans; font.pixelSize: Theme.body; color: Theme.faint
    }
    Text {
        width: parent.width
        wrapMode: Text.Wrap
        text: App.setupStatus
        font.family: Theme.sans; font.pixelSize: Theme.body; font.bold: true
    }

    Rectangle { width: parent.width; height: 1; color: Theme.rule }
    Btn { small: true; text: root.typing ? "Hide" : "Or type a token on the tablet"; onClicked: root.typing = !root.typing }
    Column {
        width: parent.width
        spacing: Theme.gap
        visible: root.typing
        Field { id: siteField; width: parent.width; label: "Your website"; placeholder: "example.com" }
        Row {
            width: parent.width
            spacing: Theme.gap
            property bool shown: false
            Field { id: tokenField; width: parent.width - showBtn.width - Theme.gap; label: "Access token"; secret: !parent.shown; mono: true; onAccepted: go.clicked() }
            Btn { id: showBtn; anchors.bottom: parent.bottom; anchors.bottomMargin: 4; small: true; text: parent.shown ? "Hide" : "Show"; onClicked: parent.shown = !parent.shown }
        }
        Btn { id: go; text: "Sign in"; primary: true; onClicked: App.signInWithToken(siteField.text, tokenField.text) }
    }
}
