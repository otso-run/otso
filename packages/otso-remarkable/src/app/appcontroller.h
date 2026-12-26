#pragma once
#include "draftorder.h"
#include "mentions.h"
#include "net.h"
#include "outbox.h"
#include "githubsync.h"
#include "drafthubapp.h"
#include "tablet.h"
#include "setupserver.h"
#include "store.h"
#include <functional>
#include <QElapsedTimer>
#include <QFile>
#include <QObject>
#include <QWindow>
#include <memory>
#include <QKeyEvent>
#include <QPointer>
#include <QTimeZone>
#include <QTimer>
#include <QVariant>
#include <qqml.h>

// Everything the QML interface needs: the account, the post list, drafts, the draft being written,
// the offline queue and preferences. Exposed to QML as the `App` singleton.
class AppController : public QObject {
    Q_OBJECT
    QML_NAMED_ELEMENT(App)
    QML_SINGLETON

    Q_PROPERTY(GitHubSync *github READ github CONSTANT)
    Q_PROPERTY(DraftHubApp *hub READ hub CONSTANT)
    Q_PROPERTY(Tablet *tablet READ tablet CONSTANT)
    Q_PROPERTY(bool signedIn READ signedIn NOTIFY accountChanged)
    Q_PROPERTY(QString site READ site NOTIFY accountChanged)
    Q_PROPERTY(bool canDelete READ canDelete NOTIFY accountChanged)
    Q_PROPERTY(bool canUpdate READ canUpdate NOTIFY accountChanged)

    Q_PROPERTY(QString setupCode READ setupCode NOTIFY setupChanged)
    Q_PROPERTY(QStringList setupAddresses READ setupAddresses NOTIFY setupChanged)
    Q_PROPERTY(QString setupStatus READ setupStatus NOTIFY setupChanged)

    Q_PROPERTY(QString query READ query WRITE setQuery NOTIFY libraryChanged)
    // The posts on Home: built once per change (not on every read), newest first, at most 200.
    Q_PROPERTY(QVariantList posts READ posts NOTIFY libraryChanged)
    Q_PROPERTY(int matchCount READ matchCount NOTIFY libraryChanged)
    // The list shows 200 posts from listStart; postMonths is where each month starts among all the
    // matches ({label, index}), for the scrubber to reach the whole site.
    Q_PROPERTY(int listStart READ listStart NOTIFY libraryChanged)
    Q_PROPERTY(QVariantList postMonths READ postMonths NOTIFY libraryChanged)
    Q_PROPERTY(int postCount READ postCount NOTIFY libraryChanged)
    Q_PROPERTY(QString libraryNote READ libraryNote NOTIFY libraryChanged)
    Q_PROPERTY(bool syncing READ syncing NOTIFY libraryChanged)
    // While posts load: how many have arrived, and the last sync's total as an estimate (0 if unknown).
    Q_PROPERTY(int syncLoaded READ syncLoaded NOTIFY syncProgress)
    Q_PROPERTY(int syncExpected READ syncExpected NOTIFY libraryChanged)
    Q_PROPERTY(QString syncText READ syncText NOTIFY syncProgress)

    Q_PROPERTY(QVariantList drafts READ drafts NOTIFY draftsChanged)
    Q_PROPERTY(QString draftQuery READ draftQuery WRITE setDraftQuery NOTIFY draftsChanged)
    // How the drafts are ordered ("updated", "alphabetical" or "custom"), every tag they have, and the ones picked to filter by.
    Q_PROPERTY(QString draftSort READ draftSort WRITE setDraftSort NOTIFY draftsChanged)
    Q_PROPERTY(QStringList draftTags READ draftTags NOTIFY draftsChanged)
    Q_PROPERTY(QStringList draftFilter READ draftFilter NOTIFY draftsChanged)
    Q_PROPERTY(QVariantList receipts READ receipts NOTIFY draftsChanged)
    Q_PROPERTY(QVariantList outbox READ outbox NOTIFY outboxChanged)
    Q_PROPERTY(int pendingCount READ pendingCount NOTIFY outboxChanged)
    Q_PROPERTY(bool online READ online NOTIFY outboxChanged)
    Q_PROPERTY(int imagesRevision MEMBER m_imagesRevision NOTIFY imagesChanged)

    Q_PROPERTY(QVariantMap draft READ draft NOTIFY draftChanged)
    Q_PROPERTY(bool editing READ editing NOTIFY draftChanged)
    Q_PROPERTY(bool loadingPost READ loadingPost NOTIFY draftChanged)

    Q_PROPERTY(QVariantList targets READ targets NOTIFY configChanged)
    Q_PROPERTY(QStringList channels READ channels NOTIFY configChanged)
    Q_PROPERTY(QStringList visibilityOptions READ visibilityOptions NOTIFY configChanged)
    Q_PROPERTY(bool threads READ threads NOTIFY configChanged)

    Q_PROPERTY(QVariantList kinds READ kinds NOTIFY prefsChanged)
    Q_PROPERTY(QVariantList allKinds READ allKinds NOTIFY prefsChanged)
    Q_PROPERTY(QVariantMap prefs READ prefs NOTIFY prefsChanged)

    Q_PROPERTY(QString notice READ notice NOTIFY noticeChanged)
    // How far the page is turned on the screen, whose own shape is portrait: landscape for the Type Folio,
    // portrait without it (Settings > Screen can hold either).
    Q_PROPERTY(int rotation READ rotation NOTIFY rotationChanged)
    Q_PROPERTY(bool portrait READ portrait NOTIFY rotationChanged)
    // Where the cursor is in the open draft's text, to put it back after a reload.
    Q_PROPERTY(int caret MEMBER m_caret)
    Q_PROPERTY(QString version READ version CONSTANT)
    Q_PROPERTY(QString builtAt READ builtAt NOTIFY prefsChanged)
    Q_PROPERTY(bool onTablet READ onTablet CONSTANT)

public:
    // No default argument: QML would otherwise make its own instance instead of calling create().
    explicit AppController(QObject *parent);
    ~AppController() override;
    // QML uses the one controller main.cpp made, so there is never a second.
    static AppController *create(QQmlEngine *, QJSEngine *);
    static inline AppController *s_instance = nullptr;

    bool signedIn() const { return m_account.has_value(); }
    QString site() const { return m_account ? m_account->me.host() : QString(); }
    bool canDelete() const { return m_account && m_account->permits("delete"); }
    bool canUpdate() const { return m_account && m_account->permits("update"); }

    QString setupCode() const { return m_setup.code(); }
    QStringList setupAddresses() const { return m_setup.isRunning() ? m_setup.addresses() : QStringList(); }
    QString setupStatus() const { return m_setupStatus; }

    QString query() const { return m_query; }
    QString draftQuery() const { return m_draftQuery; }
    void setDraftQuery(const QString &q);
    QString draftSort() const { return DraftOrder::key(m_draftSort); }
    void setDraftSort(const QString &key);
    QStringList draftTags() const;
    QStringList draftFilter() const;
    QString monthOf(const QDateTime &t) const;
    void setQuery(const QString &q);
    QVariantList posts() const { return m_shown; }
    int matchCount() const { return m_matchCount; }
    int listStart() const { return m_listStart; }
    QVariantList postMonths() const { return m_postMonths; }
    Q_INVOKABLE void showFrom(int index);
    int postCount() const { return m_library.posts.size(); }
    QString libraryNote() const;
    bool syncing() const { return m_syncing; }
    int syncLoaded() const { return m_syncLoaded; }
    int syncExpected() const { return m_syncExpected; }
    QString syncText() const;

    QVariantList drafts() const;
    QVariantList receipts() const;
    QVariantList outbox() const;
    int pendingCount() const { return m_outbox.pendingCount(); }
    bool online() const { return m_online; }

    QVariantMap draft() const;
    GitHubSync *github() { return &m_github; }
    DraftHubApp *hub() { return &m_hub; }
    Tablet *tablet() { return &m_tablet; }
    bool editing() const { return m_current && !m_current->editUrl.isEmpty(); }
    bool loadingPost() const { return m_loadingPost; }

    QVariantList targets() const;
    QStringList channels() const { return m_config.channels; }
    QStringList visibilityOptions() const;
    bool threads() const { return m_config.thread.has_value(); }

    QVariantList kinds() const;
    QVariantList allKinds() const;
    QVariantMap prefs() const;

    QString notice() const { return m_notice; }
    int rotation() const;
    bool portrait() const;
    QString version() const;
    QString builtAt() const;   // when this build was made, in the chosen time zone
    bool onTablet() const;

    // Sign-in
    Q_INVOKABLE void startSetup();
    Q_INVOKABLE void stopSetup();
    Q_INVOKABLE void signInWithToken(const QString &site, const QString &token);
    Q_INVOKABLE void signOut();

    // Posts
    Q_INVOKABLE void sync();
    Q_INVOKABLE QVariantMap post(const QString &url) const;
    Q_INVOKABLE void editPost(const QString &url);
    Q_INVOKABLE void deletePost(const QString &url);
    Q_INVOKABLE QVariantList unsyndicated(const QString &url) const;
    Q_INVOKABLE void syndicatePost(const QString &url, const QStringList &uids);

    // The draft being written
    Q_INVOKABLE void newDraft(const QString &kind);
    Q_INVOKABLE void openDraft(const QString &id);
    Q_INVOKABLE void closeDraft();
    Q_INVOKABLE void setKind(const QString &kind);
    Q_INVOKABLE void setField(const QString &path, const QVariant &value);
    Q_INVOKABLE void toggleTarget(const QString &uid);
    Q_INVOKABLE void addLeg();
    Q_INVOKABLE void removeLeg(int index);
    Q_INVOKABLE QString drawingPath() const;
    Q_INVOKABLE QString now() const { return Dates::nowIso(QDateTime::currentDateTime(m_zone)); }
    // Time zones offered in Settings; the tablet's own clock is UTC, so the app keeps its own.
    Q_INVOKABLE QVariantList timeZones() const;
    // Writes the open draft now if it has changed (before sleep or power off).
    Q_INVOKABLE void flush() { autosave(); }
    // Markdown formatting for the editor: returns {text, start, end}, or an empty map for an unknown op.
    Q_INVOKABLE QVariantMap format(const QString &op, const QString &text, int start, int end) const;
    Q_INVOKABLE bool validDate(const QString &v) const { return v.trimmed().isEmpty() || Dates::isZoned(v.trimmed()); }
    // Adds a drawing. In an article it goes in the text at `at` (a character position; -1 is the end),
    // as Markdown pointing at the file until it is uploaded; takeCursor() then gives the position after it.
    Q_INVOKABLE void addDrawing(const QString &path, const QString &alt, int at = -1);
    Q_INVOKABLE int takeCursor() { const int c = m_cursorHint; m_cursorHint = -1; return c; }
    // A picture of the draft (attachment id, otso-attachment: reference or URL) as something Image can show.
    Q_INVOKABLE QString imageSource(const QString &key);
    // The main picture (metadata), and the pictures sent with an article's social copies.
    Q_INVOKABLE void setMainImage(const QString &key);
    Q_INVOKABLE void toggleSocialImage(const QString &key);
    Q_INVOKABLE void removeAttachment(const QString &id);
    Q_INVOKABLE QVariantList formats() const;
    Q_INVOKABLE QString problem() const;
    Q_INVOKABLE QString requestPreview() const;
    Q_INVOKABLE QString publish();
    Q_INVOKABLE void saveDraft();
    Q_INVOKABLE void discardDraft();
    Q_INVOKABLE void deleteDraft(const QString &id);
    Q_INVOKABLE void duplicateDraft(const QString &id);
    // Moves a draft in the person's own order, right below `above`, or right above `below` when nothing is above it.
    Q_INVOKABLE void moveDraft(const QString &id, const QString &above, const QString &below);
    // To the top of the person's own order, which the list then shows.
    Q_INVOKABLE void moveDraftToTop(const QString &id);
    Q_INVOKABLE void toggleDraftFilter(const QString &tag);
    Q_INVOKABLE void clearDraftFilter();
    // One draft's tags, and all the tags to offer for it: its own, then other drafts' and the site's, most used first.
    Q_INVOKABLE QVariantMap draftTagging(const QString &id) const;
    Q_INVOKABLE void addDraftTags(const QString &id, const QString &tags);
    Q_INVOKABLE void removeDraftTag(const QString &id, const QString &tag);
    // The same for the post being written, and every tag to offer: the drafts' and the site's, most used first.
    Q_INVOKABLE void addTags(const QString &tags);
    Q_INVOKABLE void removeTag(const QString &tag);
    Q_INVOKABLE QStringList knownTags() const;

    // What to offer at the cursor while writing: the site's posts after "[[", and followed accounts after "@".
    // Each is {title, detail, start, end, text, caret}; `networks` limits mentions to some networks (bluesky, mastodon).
    Q_INVOKABLE QVariantList linkOffers(const QString &text, int caret);
    Q_INVOKABLE QVariantList mentionOffers(const QString &text, int caret, const QStringList &networks) const;
    // The link for brackets just typed shut around a post's exact name, or an empty map.
    Q_INVOKABLE QVariantMap closedLink(const QString &text, int caret);
    // Puts a post's address on the clipboard, for pasting in a draft.
    Q_INVOKABLE void copyLink(const QString &url);
    // A post's picture from the local cache, as a file URL; empty until it is cached. When the site can
    // be reached it starts the download (shrunk and kept in greyscale), and imagesRevision changes when done.
    Q_INVOKABLE QString cachedImage(const QString &url);

    // Social text for Bluesky and Mastodon
    Q_INVOKABLE QVariantList socialTargets() const;
    Q_INVOKABLE QVariantMap social() const;
    Q_INVOKABLE void setSocial(const QString &uid, const QStringList &posts);
    Q_INVOKABLE void setSocialOption(const QString &name, bool value);
    Q_INVOKABLE QVariantList socialCounts(const QString &uid, const QStringList &posts) const;
    Q_INVOKABLE int defaultSocialCount(const QString &uid) const;
    Q_INVOKABLE QStringList splitSocial(const QString &uid, const QString &text) const;
    Q_INVOKABLE QString socialProblem() const;
    // For the composer, under the network buttons: each chosen network's count against its limit (the
    // site's own text, or the longest written post), a short note, and the label of the button that opens
    // the social text.
    Q_INVOKABLE QVariantMap socialSummary() const;
    // What the site's thread support allows: maxPosts, linkBack (the site fills in a link to the post),
    // separates (each chosen network can have its own text), and the post's own text to start a thread from.
    Q_INVOKABLE QVariantMap socialOptions() const;
    Q_INVOKABLE void resetSocial();

    // Queue
    Q_INVOKABLE void sendNow();
    Q_INVOKABLE void retry(const QString &id);
    Q_INVOKABLE void returnToDrafts(const QString &id);

    // Preferences
    Q_INVOKABLE void setPref(const QString &name, const QVariant &value);
    Q_INVOKABLE void setKindHidden(const QString &kind, bool hidden);
    Q_INVOKABLE void setKindFormat(const QString &kind, const QString &format);

    Q_INVOKABLE void say(const QString &message);
    Q_INVOKABLE void log(const QString &line);
    Q_INVOKABLE void quit();
    Q_INVOKABLE void reload();
    // The draft that was open when Otso last reloaded (a wake from sleep does), opened again; false if none.
    Q_INVOKABLE bool resumeDraft();
    // A key of the on-screen keyboard, delivered to the focused field as if a real one were pressed.
    Q_INVOKABLE void typeKey(int key, const QString &text);
    // How long since a key, a finger or the pen was last used, for sleeping when nobody is. used() counts as use.
    Q_INVOKABLE void used() { m_lastUsed.start(); }
    Q_INVOKABLE double idleSeconds() const { return m_lastUsed.isValid() ? double(m_lastUsed.elapsed()) / 1000 : 0; }
    // Another build has been installed over this one since it started, and nothing is being sent that a reload would cut off.
    Q_INVOKABLE bool newBuildReady() const;
    static constexpr int kReloadCode = 75;
    // For screenshots on a computer: OTSO_SHOTS names a folder, and the interface walks through its screens.
    // This version's release notes: `unseen`, only if they haven't been read yet (with any versions skipped since).
    Q_INVOKABLE QVariantList releaseNotes(bool unseen) const;
    Q_INVOKABLE void releaseNotesSeen();
    Q_INVOKABLE QString shotsDir() const { return qEnvironmentVariable("OTSO_SHOTS"); }
    // A typing benchmark on a computer (OTSO_TYPEBENCH=1): the composer opens with a long note and
    // main.cpp types into it, logging the same timings as on the tablet.
    Q_INVOKABLE bool typeBench() const { return qEnvironmentVariableIsSet("OTSO_TYPEBENCH"); }
    Q_INVOKABLE bool grab(QObject *window, const QString &path) const;

    bool eventFilter(QObject *o, QEvent *e) override;

    // Called when a frame reaches the screen: measures how long a key takes to show (logged as an average).
    void frameShown();
    // Typing timings split into stages, so the slow part can be found on the tablet: key -> scene
    // synchronised (event handling, bindings, text layout), -> rendered, -> shown.
    void frameSyncing();
    void frameRendered();
    void frameSynced();
    void frameRenderStarting();
signals:
    void imagesChanged();
    void typed();          // a key was pressed: the composer switches to the fast refresh
    void realKey();        // ... on a real keyboard, not the on-screen one
    void touched(qreal x, qreal y);   // a finger went down, in window coordinates
    void rotationChanged();
    void accountChanged();
    void setupChanged();
    void libraryChanged();
    void draftsChanged();
    void outboxChanged();
    void draftChanged();
    void configChanged();
    void prefsChanged();
    void noticeChanged();
    void syncProgress();
    // The post asked for with editPost is ready in the composer.
    void postOpened();
    void postFailed(const QString &url);   // couldn't fetch a post to edit (offline): it opens to read instead

private:
    void signedInWith(const Account &a, const QString &token);
    void refreshConfig();
    void autosave(bool force = false);
    void begin(const Draft &d);
    QJsonObject snapshot() const;
    std::optional<SocialService> serviceFor(const QString &uid) const;
    QString likelyLink() const;
    QVariantMap postMap(const Post &p) const;
    void rebuildList();
    void loadZone();
    QString formatTime(const QDateTime &t, bool year = false) const;

    Store m_store;
    int m_imagesRevision = 0;
    int m_cursorHint = -1;
    QSet<QString> m_fetchingImages;
    QString imageCachePath(const QString &url) const;
    void pruneImageCache();
    Http m_http;
    Outbox m_outbox;
    GitHubSync m_github;
    DraftHubApp m_hub;
    Tablet m_tablet;
    int m_caret = -1;
    void noteKeyboard();
    int m_ticks = 0;
    SetupServer m_setup;
    std::optional<Account> m_account;
    QString m_token;
    ServerConfig m_config;
    Preferences m_prefs;
    Library m_library;
    std::optional<PostLinks> m_links;   // made from the library when first needed
    const PostLinks &postLinks();
    FollowStore m_followStore{&m_store};
    QList<FollowedAccount> m_follows;
    bool m_readingFollows = false;
    void refreshFollows();
    void readFollows(QList<SocialService> services);
    QTimeZone m_zone = QTimeZone::LocalTime;
    QVariantList m_shown;
    int m_matchCount = 0;
    int m_listStart = 0;
    QVariantList m_postMonths;
    QList<Receipt> m_receipts;
    std::optional<Draft> m_current;
    // The draft as it was opened: nothing is written until it differs, so opening and backing out leaves no draft.
    QJsonObject m_baseline;
    QTimer m_autosave, m_tick;
    QElapsedTimer m_syncTimer, m_keyClock;
    qint64 m_keyTotal = 0, m_syncTotal = 0, m_renderTotal = 0, m_syncAt = -1, m_renderAt = -1;
    // The tablet's input devices by name and inode. Qt here doesn't notice a keyboard that comes
    // back as a new device (the Type Folio does after sleep), so a new or recreated one reloads Otso.
    QHash<QString, quint64> m_inputs;
    QHash<QString, quint64> inputDevices() const;
    void watchInputs();
        // A held key: repeats that arrive while the last key's frame is still being drawn are held back
    // and applied together once it shows, so the screen catches up instead of lagging behind.
    QElapsedTimer m_framePending, m_heldSince, m_lastUsed;
    quint64 m_programFile = 0;   // the inode of the program this is running
    std::unique_ptr<QKeyEvent> m_held;
    QPointer<QWindow> m_heldWindow;
    int m_heldCount = 0;
    bool m_replaying = false;
    QTimer *m_heldFlush = nullptr;
    void replayHeld();
    qint64 m_syncedTotal = 0, m_renderStartTotal = 0, m_syncedAt = -1, m_renderStartAt = -1;
    int m_keyCount = 0;
    int m_syncLoaded = 0, m_syncExpected = 0;
    DraftOrder::Sort m_draftSort = DraftOrder::Sort::Updated;
    QStringList m_draftFilter;
    std::optional<double> newPosition() const;
    void placeDrafts(const QMap<QString, double> &positions);
    void setDraftTags(const QString &id, const std::function<QString(const QString &)> &change);
    QString m_query, m_draftQuery, m_notice, m_setupStatus;
    bool m_listFresh = false;
    bool m_syncing = false, m_loadingPost = false, m_online = true;
    QFile m_log;
};
