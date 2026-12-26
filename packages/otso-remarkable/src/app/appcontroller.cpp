#include "appcontroller.h"
#include "buildtime.h"
#include "releasenotes.h"
#include <sys/stat.h>
#include <QFileSystemWatcher>
#include "textboost.h"
#include <QTimer>
#include "markdown.h"
#include "payload.h"
#include "text.h"
#include <QClipboard>
#include <QCoreApplication>
#include <QGuiApplication>
#include <QDir>
#include <QCryptographicHash>
#include <QDirIterator>
#include <QImage>
#include <QPainter>
#include <QThreadPool>
#include <QFile>
#include <QFileInfo>
#include <QUuid>
#include <QJsonArray>
#include <QJsonDocument>
#include <QKeyEvent>
#include <QQmlEngine>
#include <QRandomGenerator>
#include <QRegularExpression>
#include <climits>
#include <QSet>
#include <QStandardPaths>
#include <QQuickWindow>
#include <QWindow>

static QVariantMap mapOf(const QJsonObject &o) { return o.toVariantMap(); }

// scripts/install.sh renames a new build into place, so the file at this program's path becomes another one.
static quint64 programFile() {
    struct stat st{};
    return ::stat(QFile::encodeName(QCoreApplication::applicationFilePath()).constData(), &st) == 0 ? quint64(st.st_ino) : 0;
}

AppController::AppController(QObject *parent)
    : QObject(parent), m_store(qEnvironmentVariable("OTSO_DATA_DIR")), m_outbox(&m_store, &m_http), m_github(&m_store, &m_http), m_hub(&m_store, &m_http),
      m_tablet(onTablet(), m_store.readJson("ui.json")["keyboard"].toBool(false)), m_setup(&m_http) {
    m_programFile = programFile();
    used();
    m_log.setFileName(m_store.root() + "/otso.log");
    if (m_log.open(QIODevice::Append | QIODevice::Text) && m_log.size() > 2 * 1024 * 1024) m_log.resize(0);
    loadZone();
    log(QString("start, version %1").arg(version()));
    if (onTablet()) watchInputs();
    connect(&m_tablet, &Tablet::logged, this, &AppController::log);
    connect(&m_tablet, &Tablet::keyboardChanged, this, [this] { noteKeyboard(); emit rotationChanged(); });
    noteKeyboard();

    m_prefs = m_store.preferences();
    m_config = m_store.config();
    m_library = m_store.library();
    m_receipts = m_store.receipts();
    m_account = m_store.account();
    if (m_account) m_token = m_store.token();
    if (m_account && m_token.isEmpty()) m_account.reset();
    if (m_account) m_follows = m_followStore.load(m_account->me);
    m_outbox.setAccount(m_account, m_token);
    m_outbox.setConfig(m_config);
    m_outbox.setPreferences(m_prefs);

    m_draftSort = DraftOrder::sortFromKey(m_store.readJson("ui.json")["draftSort"].toString());

    // Connected first, so the list is rebuilt before QML reads it.
    connect(this, &AppController::libraryChanged, this, &AppController::rebuildList);
    connect(this, &AppController::libraryChanged, this, [this] { m_links.reset(); });
    rebuildList();
    connect(&m_outbox, &Outbox::changed, this, [this] { emit outboxChanged(); emit draftsChanged(); });
    connect(&m_outbox, &Outbox::online, this, [this](bool on) {
        if (on != m_online) { m_online = on; emit outboxChanged(); }
    });
    connect(&m_outbox, &Outbox::published, this, [this](const Draft &d, const QUrl &url) {
        m_library.upsert(Post::fromDraft(d, url));
        m_store.saveLibrary(m_library);
        m_receipts.prepend(Receipt::from(d, url));
        while (m_receipts.size() > 30) m_receipts.removeLast();
        m_store.saveReceipts(m_receipts);
        log("sent " + url.toString());
        say((d.editUrl.isEmpty() ? "Published: " : "Updated: ") + d.displayTitle());
        emit libraryChanged();
        emit draftsChanged();
    });
    connect(&m_outbox, &Outbox::deleted, this, [this](const QUrl &url) {
        QList<Post> kept;
        for (const Post &p : std::as_const(m_library.posts)) if (p.url != url) kept << p;
        m_library.posts = kept;
        m_store.saveLibrary(m_library);
        say("Deleted.");
        emit libraryChanged();
    });
    connect(&m_setup, &SetupServer::status, this, [this](const QString &s) { m_setupStatus = s; emit setupChanged(); });
    connect(&m_setup, &SetupServer::signedIn, this, &AppController::signedInWith);

    m_autosave.setSingleShot(true);
    m_autosave.setInterval(1500);
    connect(&m_autosave, &QTimer::timeout, this, [this] { autosave(); });
    // Retries the queue and checks for a connection now and then; the outbox also schedules its own retries.
    m_tick.setInterval(60 * 1000);
    connect(&m_tick, &QTimer::timeout, this, [this] {
        if (m_account) m_outbox.process();
        if (++m_ticks % 5 == 0) { m_github.syncNow(); m_hub.syncNow(); }   // drafts: every five minutes, and after each save
    });
    m_github.openDraft = [this] { return m_current ? m_current->id : QString(); };
    m_github.draftsChanged = [this] { emit draftsChanged(); };
    m_github.log = [this](const QString &l) { log(l); };
    connect(this, &AppController::draftsChanged, &m_github, &GitHubSync::soon);
    QTimer::singleShot(4000, &m_github, &GitHubSync::syncNow);
    // The drafts hub, when set, takes over from GitHub.
    m_github.paused = [this] { return m_hub.isOn(); };
    m_hub.openDraft = [this] { return m_current ? m_current->id : QString(); };
    m_hub.current = [this] { return m_current; };
    m_hub.draftsChanged = [this] { emit draftsChanged(); };
    m_hub.log = [this](const QString &l) { log(l); };
    // Drafts the tablet imported from GitHub have ids of their own: their files' names tie them to other devices' copies.
    m_hub.fileKey = [this](const QString &id) { return m_github.fileKey(id); };
    m_hub.moved = [this](const QString &from, const QString &to) { m_github.moved(from, to); };
    m_hub.arrived = [this](const Draft &d) {
        // Another device changed the open draft: show it, and keep the tablet's copy in step.
        if (!m_current || m_current->id != d.id) return;
        m_current = d;
        m_autosave.start();
        emit draftChanged();
    };
    connect(this, &AppController::draftsChanged, &m_hub, [this] {
        // Drawings and picture choices save straight away without going through setField: the live session
        // hears about them here.
        if (m_current) m_hub.edited(*m_current);
        // While the open draft is shared live its socket carries the change; a round over every draft (slow on the
        // tablet) waits until the composer closes.
        if (!m_current || !m_hub.live()) m_hub.soon();
    });
    if (m_hub.isOn()) { m_hub.listen(); QTimer::singleShot(2000, &m_hub, &DraftHubApp::syncNow); }
    m_tick.start();

    if (m_account) {
        QTimer::singleShot(500, this, [this] { m_outbox.process(); });
        if (m_library.posts.isEmpty()) QTimer::singleShot(800, this, &AppController::sync);
        else QTimer::singleShot(3000, this, &AppController::refreshConfig);
    }
}

AppController::~AppController() { autosave(); }

AppController *AppController::create(QQmlEngine *, QJSEngine *) {
    QJSEngine::setObjectOwnership(s_instance, QJSEngine::CppOwnership);
    return s_instance;
}

int AppController::rotation() const {
    bool ok = false;
    const int r = qEnvironmentVariableIntValue("OTSO_ROTATION", &ok);
    return ok ? r : (onTablet() && !portrait() ? 90 : 0);
}
bool AppController::portrait() const {
    if (onTablet() && qEnvironmentVariableIsSet("OTSO_ROTATION")) return rotation() % 180 == 0;
    const QString o = m_store.readJson("ui.json")["orientation"].toString();
    return o == "portrait" || (o != "landscape" && !m_tablet.keyboard());
}
// Remembered, so a wake from sleep (which reloads Otso) starts the right way up before the keyboard is back.
void AppController::noteKeyboard() {
    if (!onTablet()) return;
    QJsonObject ui = m_store.readJson("ui.json");
    if (ui.contains("keyboard") && ui["keyboard"].toBool() == m_tablet.keyboard()) return;
    ui["keyboard"] = m_tablet.keyboard();
    m_store.writeJson("ui.json", ui);
}
QString AppController::version() const { return QStringLiteral(OTSO_VERSION " (" OTSO_BUILD ")"); }
QString AppController::builtAt() const {
    return QLocale().toString(QDateTime::fromSecsSinceEpoch(OTSO_BUILT_AT, m_zone), "MMM d, yyyy, h:mm ap");
}
QVariantList AppController::releaseNotes(bool unseen) const {
    QFile f(":/release-notes.md");
    if (!f.open(QIODevice::ReadOnly)) return {};
    const QString seen = unseen ? m_store.readJson("ui.json")["notesSeen"].toString() : QString();
    QVariantList out;
    for (const ReleaseNotes &n : ReleaseNotes::unseen(ReleaseNotes::parse(QString::fromUtf8(f.readAll())), OTSO_VERSION, seen))
        out << QVariantMap{{"version", n.version}, {"items", n.items}};
    return out;
}
void AppController::releaseNotesSeen() {
    QJsonObject ui = m_store.readJson("ui.json");
    if (ui["notesSeen"].toString() == OTSO_VERSION) return;
    ui["notesSeen"] = OTSO_VERSION;
    m_store.writeJson("ui.json", ui);
}
bool AppController::onTablet() const { return QFile::exists("/usr/bin/xochitl") || qEnvironmentVariableIsSet("OTSO_TABLET"); }

void AppController::log(const QString &line) {
    if (!m_log.isOpen()) return;
    m_log.write((QDateTime::currentDateTimeUtc().toString("yyyy-MM-dd HH:mm:ss'Z' ") + line + "\n").toUtf8());
    m_log.flush();
}

void AppController::say(const QString &message) {
    m_notice = message;
    emit noticeChanged();
    // A notice is news, not a label: it goes after a few seconds, so the footer stays empty.
    static int serial = 0;
    const int mine = ++serial;
    QTimer::singleShot(6000, this, [this, mine] {
        if (mine != serial || m_notice.isEmpty()) return;
        m_notice.clear();
        emit noticeChanged();
    });
}

void AppController::quit() {
    autosave();
    log("quit");
    QCoreApplication::quit();
}

QHash<QString, quint64> AppController::inputDevices() const {
    QHash<QString, quint64> out;
    for (const QString &f : QDir("/dev/input").entryList({"event*"}, QDir::System)) {
        struct stat st;
        if (::stat(QFile::encodeName("/dev/input/" + f).constData(), &st) == 0) out.insert(f, quint64(st.st_ino));
    }
    return out;
}

void AppController::watchInputs() {
    m_inputs = inputDevices();
    auto *watcher = new QFileSystemWatcher({"/dev/input"}, this);
    auto *settle = new QTimer(this);
    settle->setSingleShot(true);
    settle->setInterval(1500);   // devices come and go in bursts around sleep
    connect(watcher, &QFileSystemWatcher::directoryChanged, settle, qOverload<>(&QTimer::start));
    connect(settle, &QTimer::timeout, this, [this] {
        const auto now = inputDevices();
        for (auto it = now.cbegin(); it != now.cend(); ++it) {
            if (m_inputs.value(it.key()) != it.value()) {
                log("input: " + it.key() + " is a new device (a keyboard back after sleep?); reloading so it's read");
                reload();
                return;
            }
        }
        m_inputs = now;   // only removals: remember them, so the device coming back counts as new
    });
}

void AppController::reload() {
    autosave();
    log("reload");
    if (m_current && m_store.hasDraft(m_current->id)) m_store.writeJson("resume.json", {{"draft", m_current->id}, {"caret", m_caret}});
    QCoreApplication::exit(kReloadCode);   // run.sh starts Otso again on this code
}

bool AppController::newBuildReady() const {
    const quint64 now = programFile();
    return now && m_programFile && now != m_programFile && !m_outbox.busy();
}

bool AppController::resumeDraft() {
    const QJsonObject o = m_store.readJson("resume.json");
    if (o.isEmpty()) return false;
    m_store.remove("resume.json");
    const QString id = o["draft"].toString();
    if (!m_store.hasDraft(id)) return false;
    openDraft(id);
    m_cursorHint = o["caret"].toInt(-1);
    return m_current.has_value();
}

void AppController::typeKey(int key, const QString &text) {
    QWindow *w = QGuiApplication::focusWindow();
    if (!w) w = QGuiApplication::topLevelWindows().value(0);
    if (!w) return;
    QKeyEvent press(QEvent::KeyPress, key, Qt::NoModifier, text);
    QCoreApplication::sendEvent(w, &press);
    QKeyEvent release(QEvent::KeyRelease, key, Qt::NoModifier, text);
    QCoreApplication::sendEvent(w, &release);
}

bool AppController::grab(QObject *window, const QString &path) const {
    auto *w = qobject_cast<QQuickWindow *>(window);
    return w && w->grabWindow().save(path);
}

// Ctrl+Q quits from anywhere, even when a text field has focus. Taps and keys are logged so problems
// on the tablet can be traced from otso.log.
bool AppController::eventFilter(QObject *o, QEvent *e) {
    if (!qobject_cast<QWindow *>(o)) return QObject::eventFilter(o, e);
    switch (e->type()) {
    case QEvent::KeyPress: case QEvent::TouchBegin: case QEvent::TouchUpdate: case QEvent::TouchEnd:
    case QEvent::MouseButtonPress: case QEvent::MouseMove: case QEvent::TabletPress: case QEvent::TabletMove: used(); break;
    default: break;
    }
    if (e->type() == QEvent::KeyPress) {
        auto *k = static_cast<QKeyEvent *>(e);
        if (k->spontaneous()) emit realKey();
        // Alt+Q reloads Otso (a newly installed build starts); Alt+Shift+Q goes back to reMarkable.
        if ((k->modifiers() & (Qt::ControlModifier | Qt::AltModifier)) && k->key() == Qt::Key_Q) {
            if (k->modifiers() & Qt::ShiftModifier) quit(); else reload();
            return true;
        }
        // A held key repeats faster than e-ink can draw (a frame takes ~140 ms, repeats come every
        // ~30): while a frame is on its way, repeats wait and are applied together once it shows.
        if (k->isAutoRepeat() && !m_replaying && m_framePending.isValid() && m_framePending.elapsed() < 400) {
            if (m_heldCount && (m_held->key() != k->key() || m_held->modifiers() != k->modifiers())) replayHeld();
            if (!m_heldCount) { m_held.reset(static_cast<QKeyEvent *>(k->clone())); m_heldWindow = qobject_cast<QWindow *>(o); }
            if (!m_heldSince.isValid()) m_heldSince.start();
            ++m_heldCount;
            if (!m_heldFlush) {
                m_heldFlush = new QTimer(this);
                m_heldFlush->setSingleShot(true);
                connect(m_heldFlush, &QTimer::timeout, this, &AppController::replayHeld);
            }
            if (!m_heldFlush->isActive()) m_heldFlush->start(400);   // in case no frame comes (nothing changed)
            return true;
        }
        if (!k->isAutoRepeat()) m_heldSince.invalidate();   // a fresh press: a held key starts over
        else if (!m_heldSince.isValid()) m_heldSince.start();
        m_framePending.start();
        // Only plain typing is timed; shortcuts change screens and would skew the average.
        if (!(k->modifiers() & (Qt::ControlModifier | Qt::AltModifier)) && !m_keyClock.isValid()) { m_keyClock.start(); m_syncAt = m_renderAt = m_syncedAt = m_renderStartAt = -1; }
        emit typed();
    } else if (e->type() == QEvent::KeyRelease && static_cast<QKeyEvent *>(e)->isAutoRepeat() && !m_replaying && m_heldCount) {
        return true;   // the release half of a held-back repeat
    } else if (e->type() == QEvent::TouchBegin) {
        auto *t = static_cast<QTouchEvent *>(e);
        if (!t->points().isEmpty()) {
            const QPointF at = t->points().first().scenePosition();
            emit touched(at.x(), at.y());
            log(QString("tap %1,%2").arg(int(t->points().first().scenePosition().x())).arg(int(t->points().first().scenePosition().y())));
        }
    }
    return QObject::eventFilter(o, e);
}

void AppController::frameSyncing() { if (m_keyClock.isValid() && m_syncAt < 0) m_syncAt = m_keyClock.elapsed(); }
void AppController::frameSynced() { if (m_keyClock.isValid() && m_syncAt >= 0 && m_syncedAt < 0) m_syncedAt = m_keyClock.elapsed(); }
void AppController::frameRenderStarting() { if (m_keyClock.isValid() && m_syncAt >= 0 && m_renderStartAt < 0) m_renderStartAt = m_keyClock.elapsed(); }
void AppController::frameRendered() { if (m_keyClock.isValid() && m_renderAt < 0) m_renderAt = m_keyClock.elapsed(); }

void AppController::replayHeld() {
    if (m_heldFlush) m_heldFlush->stop();
    const int n = m_heldCount;
    m_heldCount = 0;
    if (!n || !m_heldWindow || !m_held) return;
    // The longer an arrow is held, the further each step goes: after half a second Left and Right
    // move by words and Up and Down by two lines, after a second and a half Up and Down by four.
    const qint64 held = m_heldSince.isValid() ? m_heldSince.elapsed() : 0;
    const int key = m_held->key();
    const bool sideways = key == Qt::Key_Left || key == Qt::Key_Right;
    const bool vertical = key == Qt::Key_Up || key == Qt::Key_Down;
    const bool plain = !(m_held->modifiers() & (Qt::ControlModifier | Qt::AltModifier | Qt::MetaModifier));
    int steps = n;
    if (plain && vertical && held > 500) steps = n * (held > 1500 ? 4 : 2);
    std::unique_ptr<QKeyEvent> step(static_cast<QKeyEvent *>(m_held->clone()));
    if (plain && sideways && held > 500)   // Control+arrow is Qt's word step (the Folio's Alt key)
        step.reset(new QKeyEvent(QEvent::KeyPress, key, m_held->modifiers() | Qt::ControlModifier, QString(), true));
    m_replaying = true;
    for (int i = 0; i < steps; ++i) {
        std::unique_ptr<QKeyEvent> ev(static_cast<QKeyEvent *>(step->clone()));
        QCoreApplication::sendEvent(m_heldWindow, ev.get());
    }
    m_replaying = false;
    m_framePending.start();
}

void AppController::frameShown() {
    m_framePending.invalidate();
    if (m_heldCount) QMetaObject::invokeMethod(this, &AppController::replayHeld, Qt::QueuedConnection);
    if (!m_keyClock.isValid()) return;
    const qint64 shown = m_keyClock.elapsed();
    m_keyTotal += shown;
    m_syncTotal += m_syncAt < 0 ? shown : m_syncAt;
    m_renderTotal += m_renderAt < 0 ? shown : m_renderAt;
    m_syncedTotal += m_syncedAt < 0 ? shown : m_syncedAt;
    m_renderStartTotal += m_renderStartAt < 0 ? shown : m_renderStartAt;
    m_keyClock.invalidate();
    if (++m_keyCount == 40) {
        const int n = m_keyCount;
        log(QString("typing (%1): key to frame %2 ms on average; to sync %3, synced %4, render start %5, rendered %6")
                .arg(prefs().value("typingMode").toString()).arg(m_keyTotal / n).arg(m_syncTotal / n)
                .arg(m_syncedTotal / n).arg(m_renderStartTotal / n).arg(m_renderTotal / n));
        using S = TextBoostStats;
        log(QString("text nodes per update (%1 updates, %2 ms each): held back %3, moved %4, added %5, removed %6, other %7")
                .arg(S::updates).arg(S::updates ? double(S::updateNs) / S::updates / 1e6 : 0.0, 0, 'f', 1)
                .arg(S::updates ? double(S::held) / S::updates : 0.0, 0, 'f', 1).arg(S::updates ? double(S::moved) / S::updates : 0.0, 0, 'f', 1)
                .arg(S::updates ? double(S::added) / S::updates : 0.0, 0, 'f', 1).arg(S::updates ? double(S::removed) / S::updates : 0.0, 0, 'f', 1)
                .arg(S::updates ? double(S::other) / S::updates : 0.0, 0, 'f', 1));
        S::reset();
        m_keyCount = 0; m_keyTotal = m_syncTotal = m_renderTotal = m_syncedTotal = m_renderStartTotal = 0;
    }
}

// MARK: Sign-in

void AppController::startSetup() {
    if (m_setup.isRunning()) return;
    m_setup.setCode(QString::number(QRandomGenerator::system()->bounded(100000, 1000000)));
    if (!m_setup.start(8418)) m_setupStatus = "Couldn't open the sign-in page on port 8418.";
    else m_setupStatus = "Waiting for you to sign in.";
    log("sign-in page " + QString(m_setup.isRunning() ? "open" : "failed"));
    emit setupChanged();
}

void AppController::stopSetup() {
    m_setup.stop();
    emit setupChanged();
}

void AppController::signInWithToken(const QString &site, const QString &token) {
    m_setupStatus = "Checking the token…";
    emit setupChanged();
    m_setup.checkToken(site, token, [this](std::optional<Account> a, QString token, QString error) {
        if (!a) { m_setupStatus = error; emit setupChanged(); return; }
        signedInWith(*a, token);
    });
}

void AppController::signedInWith(const Account &a, const QString &token) {
    if (!m_store.saveAccount(a, token)) { m_setupStatus = "Couldn't save the sign-in on the tablet."; emit setupChanged(); return; }
    // Another site's posts don't belong in the list.
    if (m_account && m_account->me != a.me) { m_library = Library(); m_store.deleteLibrary(); }
    m_account = a;
    m_token = token;
    m_follows = m_followStore.load(a.me);
    m_outbox.setAccount(m_account, m_token);
    log("signed in to " + a.me.host());
    stopSetup();
    // No footer notice: the account is shown only in Settings.
    emit accountChanged();
    emit libraryChanged();
    sync();
    m_outbox.process(true);
    m_hub.accountChanged();
}

void AppController::signOut() {
    m_store.clearAccount();
    m_store.deleteLibrary();
    m_followStore.clear();
    m_follows.clear();
    m_library = Library();
    m_account.reset();
    m_token.clear();
    m_outbox.setAccount(std::nullopt, {});
    log("signed out");
    m_hub.accountChanged();
    emit accountChanged();
    emit libraryChanged();
}

// MARK: Posts

void AppController::refreshConfig() {
    if (!m_account) return;
    MicropubClient(&m_http, m_account->micropub, m_token).configuration([this](std::optional<ServerConfig> c, QString error) {
        if (!c) { log("config: " + error); return; }
        m_config = *c;
        m_store.saveConfig(m_config);
        m_outbox.setConfig(m_config);
        emit configChanged();
        refreshFollows();
    });
}

void AppController::sync() {
    if (!m_account || m_syncing) return;
    m_syncing = true;
    m_syncLoaded = 0;
    m_syncExpected = m_library.posts.size(); // the last sync's count, as an estimate: Micropub gives no total
    m_syncTimer.start();
    log(QString("sync started, %1 posts last time").arg(m_syncExpected));
    emit libraryChanged();
    refreshConfig();
    const MicropubClient client(&m_http, m_account->micropub, m_token);
    LibrarySync::fetch(&m_http, client, m_account->me, {}, [this](const QList<Post> &page) {
        // One update per page of posts, so the screen redraws a few times, not constantly.
        m_syncLoaded += page.size();
        emit syncProgress();
    }, [this](LibrarySync::Result r) {
        m_syncing = false;
        if (!r.error.isEmpty() && r.posts.isEmpty()) {
            log("sync: " + r.error);
            say(r.error);
            emit libraryChanged();
            return;
        }
        // A feed only has recent posts, so older ones already on the tablet are kept.
        if (!r.posts.isEmpty() && r.posts.first().published.isValid()) {
            QJsonObject ui = m_store.readJson("ui.json");
            const int offset = r.posts.first().published.offsetFromUtc();
            if (ui["guessedOffset"].toInt(INT_MIN) != offset) {
                ui["guessedOffset"] = offset;
                m_store.writeJson("ui.json", ui);
                loadZone();
            }
        }
        m_library.replace(r.posts, r.source, r.source == "feed" || !r.finished, r.finished && r.source == "micropub");
        m_store.saveLibrary(m_library);
        log(QString("sync: %1 posts from %2 in %3 s").arg(r.posts.size()).arg(r.source).arg(m_syncTimer.elapsed() / 1000));
        emit libraryChanged();
        refreshFollows();   // the copies on these posts can say whose accounts to read, when the server doesn't
    });
}

void AppController::setQuery(const QString &q) {
    if (q == m_query) return;
    m_query = q;
    m_listStart = 0;
    rebuildList();   // before anything reads the list
    m_listFresh = true;
    emit libraryChanged();
    m_listFresh = false;
}

QVariantMap AppController::postMap(const Post &p) const {
    QVariantMap m;
    m["url"] = p.url.toString();
    m["kind"] = Kind::key(p.kind);
    m["kindTitle"] = Kind::title(p.kind);
    m["title"] = p.displayTitle();
    m["name"] = p.name;
    m["text"] = p.text;
    m["target"] = p.target;
    m["tags"] = p.categories.join(", ");
    m["date"] = p.published.isValid() ? formatTime(p.published, true) : QString();
    m["isDraft"] = p.isDraft;
    m["hasPhoto"] = !p.photo.isEmpty();
    // Pictures to show: the photo, then any images written into the text (Markdown or HTML).
    QStringList images;
    if (!p.photo.isEmpty()) images << p.photo.toString();
    static const QRegularExpression img(R"re(!\[[^\]]*\]\((\S+?)(?:\s+"[^"]*")?\)|<img[^>]*\ssrc="([^"]+)")re");
    for (auto it = img.globalMatch(p.text); it.hasNext();) {
        const auto m = it.next();
        const QString u = m.captured(1).isEmpty() ? m.captured(2) : m.captured(1);
        if (u.startsWith("https://") && !images.contains(u)) images << u;
    }
    m["images"] = images;
    m["photoAlt"] = p.photoAlt;
    QStringList copies;
    for (const QUrl &u : p.syndication) copies << SyndicatedCopy::service(u);
    m["copies"] = copies.join(", ");
    m["editable"] = Kind::isEditable(p.kind);
    return m;
}

// MARK: Time

void AppController::loadZone() {
    // A zone chosen in Settings wins. Otherwise the tablet's zone, unless it is plain UTC (as a reMarkable
    // ships), in which case the offset on the newest synced post is the best guess at where you are.
    const QJsonObject ui = m_store.readJson("ui.json");
    const QByteArray chosen = ui["timeZone"].toString().toUtf8();
    if (!chosen.isEmpty() && QTimeZone(chosen).isValid()) m_zone = QTimeZone(chosen);
    else if (QDateTime::currentDateTime().offsetFromUtc() != 0 || !ui.contains("guessedOffset")) m_zone = QTimeZone::LocalTime;
    else m_zone = QTimeZone::fromSecondsAheadOfUtc(ui["guessedOffset"].toInt());
}

QString AppController::monthOf(const QDateTime &t) const {
    return t.isValid() ? QLocale().toString(t.toTimeZone(m_zone), "MMM yyyy") : QString();
}

void AppController::setDraftQuery(const QString &q) {
    if (q == m_draftQuery) return;
    m_draftQuery = q;
    emit draftsChanged();
}

QString AppController::formatTime(const QDateTime &t, bool year) const {
    if (!t.isValid()) return {};
    const QDateTime local = t.toTimeZone(m_zone);
    return QLocale().toString(local, year ? "d MMM yyyy, h:mm ap" : "d MMM, h:mm ap");
}

QVariantMap AppController::format(const QString &op, const QString &text, int start, int end) const {
    if (op == "h") return MarkdownStyle::heading(text, start, end, -1);
    if (op.size() == 2 && op[0] == 'h') return MarkdownStyle::heading(text, start, end, op.mid(1).toInt());
    if (op == "b") return MarkdownStyle::wrap(text, start, end, "**");
    if (op == "i") return MarkdownStyle::wrap(text, start, end, "*");
    if (op == "code") return MarkdownStyle::wrap(text, start, end, "`");
    if (op == "s") return MarkdownStyle::wrap(text, start, end, "~~");
    if (op == "link") return MarkdownStyle::link(text, start, end);
    if (op == "quote") return MarkdownStyle::prefixLines(text, start, end, "> ");
    if (op == "list") return MarkdownStyle::prefixLines(text, start, end, "- ");
    if (op == "num") {
        QVariantMap r = MarkdownStyle::prefixLines(text, start, end, "1. ");
        int s = r["start"].toInt(), e = r["end"].toInt();
        const QString t = MarkdownStyle::renumber(r["text"].toString(), &s, &e);
        return {{"text", t}, {"start", s}, {"end", e}};
    }
    if (op == "task") return MarkdownStyle::task(text, start, end);
    if (op == "otask") return MarkdownStyle::task(text, start, end, true);
    if (op == "indent") return MarkdownStyle::indent(text, start, end, 1);
    if (op == "outdent") return MarkdownStyle::indent(text, start, end, -1);
    if (op == "newline") return MarkdownStyle::newline(text, start);
    if (op == "toggle") return MarkdownStyle::toggleTask(text, start);
    if (op == "up") return MarkdownStyle::moveLines(text, start, end, -1);
    if (op == "down") return MarkdownStyle::moveLines(text, start, end, 1);
    return {};
}

QVariantList AppController::timeZones() const {
    QVariantList out{QVariantMap{{"key", ""}, {"title", "Automatic"}}};
    for (const char *z : {"America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "America/Anchorage",
                          "Pacific/Honolulu", "America/Sao_Paulo", "Europe/London", "Europe/Paris", "Europe/Berlin", "Europe/Helsinki",
                          "Africa/Johannesburg", "Asia/Kolkata", "Asia/Shanghai", "Asia/Tokyo", "Australia/Sydney", "Pacific/Auckland", "UTC"}) {
        if (!QTimeZone(z).isValid()) continue;
        QString title = QString(z).section('/', -1).replace('_', ' ');
        out << QVariantMap{{"key", z}, {"title", title}};
    }
    return out;
}

void AppController::rebuildList() {
    if (m_listFresh) return;
    QElapsedTimer t; t.start();
    m_shown.clear();
    m_postMonths.clear();
    m_matchCount = 0;
    const QStringList terms = Post::terms(m_query);
    QString lastMonth;
    for (const Post &p : std::as_const(m_library.posts)) {
        if (!p.matches(terms)) continue;
        const int index = m_matchCount++;
        const QString month = monthOf(p.published);
        if (!month.isEmpty() && month != lastMonth) { m_postMonths << QVariantMap{{"label", month}, {"index", index}}; lastMonth = month; }
        if (index < m_listStart || index >= m_listStart + 200) continue;
        // Only what a row shows: the full text stays out of the list.
        QStringList copies;
        for (const QUrl &u : p.syndication) copies << SyndicatedCopy::service(u);
        // While searching, the matches are marked in the title and in a line of the text around the first one.
        const QString title = p.displayTitle();
        QString snippet;
        if (!terms.isEmpty()) {
            const QString e = Highlight::excerpt(p.text, terms);
            if (!e.isEmpty() && !title.startsWith(e.left(40).remove(QChar(0x2026)))) snippet = Highlight::mark(e, terms);
        }
        m_shown << QVariantMap{{"url", p.url.toString()}, {"title", terms.isEmpty() ? title.toHtmlEscaped() : Highlight::mark(title, terms)},
                               {"snippet", snippet}, {"bold", !p.name.isEmpty()}, {"month", month}, {"index", index}, {"isDraft", p.isDraft},
                               {"meta", QStringList{Kind::title(p.kind), p.published.isValid() ? formatTime(p.published, true) : QString(),
                                                    p.isDraft ? QString("Draft") : QString(), copies.join(", ")}.filter(QRegularExpression(".")).join(" · ")}};
    }
    if (m_listStart > 0 && m_listStart >= m_matchCount) { m_listStart = 0; rebuildList(); return; }   // the list got shorter
    if (t.elapsed() > 50) log(QString("post list built in %1 ms, %2 matches for \"%3\"").arg(t.elapsed()).arg(m_matchCount).arg(m_query));
}

// Moves the list's window of 200 so it starts at a post (by its place among the matches).
void AppController::showFrom(int index) {
    index = qBound(0, index, qMax(0, m_matchCount - 1));
    if (index == m_listStart) return;
    m_listStart = index;
    rebuildList();
    m_listFresh = true;
    emit libraryChanged();
    m_listFresh = false;
}

QString AppController::syncText() const {
    if (!m_syncing) return {};
    const QLocale l;
    if (m_syncExpected > 0 && m_syncLoaded <= m_syncExpected)
        return QString("Loading posts… %1 of about %2").arg(l.toString(m_syncLoaded), l.toString(m_syncExpected));
    return QString("Loading posts… %1").arg(l.toString(m_syncLoaded));
}

QString AppController::libraryNote() const {
    if (m_syncing) return syncText();
    if (m_library.posts.isEmpty()) return m_account ? "No posts yet." : QString();
    QString s = QString("%1 posts").arg(m_library.posts.size());
    if (m_library.source == "feed") s += " (recent posts from your feed)";
    if (m_library.synced.isValid()) s += ", updated " + formatTime(m_library.synced);
    return s;
}

QVariantMap AppController::post(const QString &url) const {
    for (const Post &p : m_library.posts) if (p.url.toString() == url) return postMap(p);
    return {};
}

void AppController::editPost(const QString &url) {
    if (!m_account) return;
    // A draft already open for this post keeps the changes made offline.
    for (const Draft &d : m_store.drafts()) {
        if (d.editUrl.toString() == url) { openDraft(d.id); emit postOpened(); return; }
    }
    m_loadingPost = true;
    emit draftChanged();
    MicropubClient(&m_http, m_account->micropub, m_token).source(QUrl(url), [this, url](std::optional<Draft> d, QString error) {
        m_loadingPost = false;
        if (!d) {
            say(m_online ? (error.isEmpty() ? "Couldn't open that post to edit." : error) : QString("Editing a post needs Wi-Fi the first time."));
            emit draftChanged(); emit postFailed(url); return;
        }
        d->accountUrl = m_account ? m_account->me : QUrl();
        begin(*d);
        emit draftChanged();
        emit draftsChanged();
        emit postOpened();
    });
}

void AppController::deletePost(const QString &url) {
    QString title;
    for (const Post &p : std::as_const(m_library.posts)) if (p.url.toString() == url) title = p.displayTitle();
    m_outbox.enqueueDelete(QUrl(url), title);
    say("Deleting when your site can be reached.");
}

QVariantList AppController::unsyndicated(const QString &url) const {
    QVariantList out;
    for (const Post &p : m_library.posts) {
        if (p.url.toString() != url) continue;
        for (const SyndicationTarget &t : ::unsyndicated(p, m_config.targets)) out << QVariantMap{{"uid", t.uid}, {"name", t.name}};
    }
    return out;
}

void AppController::syndicatePost(const QString &url, const QStringList &uids) {
    if (!m_account || uids.isEmpty()) return;
    QString error;
    const QJsonObject body = Payload::syndicate(QUrl(url), uids, {}, {}, m_prefs, &error);
    if (!error.isEmpty()) { say(error); return; }
    say("Sending…");
    MicropubClient(&m_http, m_account->micropub, m_token).syndicate(body, [this](std::optional<OtsoError> e, const Response &) {
        say(e ? e->message : QString("Sent. The copies appear after your site posts them."));
        if (!e) QTimer::singleShot(4000, this, &AppController::sync);
    });
}

// MARK: The draft being written

QVariantMap AppController::draft() const {
    if (!m_current) return {};
    QVariantMap m = mapOf(m_current->toJson());
    m["kindTitle"] = Kind::title(m_current->kind);
    m["format"] = Format::key(m_current->format());
    QStringList formats;
    for (ContentFormat f : Format::supported(m_current->kind)) formats << Format::key(f);
    m["formats"] = formats;
    m["takesDrawings"] = Kind::hasPhotoProperty(m_current->kind) || m_current->kind == PostKind::Article;
    m["targetProperty"] = Kind::targetProperty(m_current->kind);
    m["displayTitle"] = m_current->displayTitle();
    // The draft's pictures, in order: those in the text (attached files and links), then attached ones not in it.
    QVariantList images;
    QStringList seen;
    const QStringList placed = m_current->fields.value("inline").split(' ', Qt::SkipEmptyParts);
    static const QRegularExpression md(R"re(!\[([^\]]*)\]\(([^)\s]+)\))re");
    for (auto it = md.globalMatch(m_current->content); it.hasNext();) {
        const auto x = it.next();
        QString key = x.captured(2);
        const bool ref = key.startsWith(Payload::AttachmentRef);
        if (ref) key = key.mid(Payload::AttachmentRef.size());
        else if (!key.startsWith("https://") && !key.startsWith("http://")) continue;
        if (seen.contains(key)) continue;
        seen << key;
        images << QVariantMap{{"key", key}, {"alt", x.captured(1)}, {"inText", true}};
    }
    for (const Attachment &a : m_current->attachments) {
        if (a.isAudio() || Payload::namesAny(seen, a)) continue;
        images << QVariantMap{{"key", Payload::keyOf(a)}, {"alt", a.alt}, {"inText", false}, {"removed", Payload::namesAny(placed, a)}};
    }
    m["images"] = images;
    m["mainImage"] = m_current->fields.value("featured");
    m["socialImages"] = m_current->fields.value("social-photos").split('\n', Qt::SkipEmptyParts);
    return m;
}

void AppController::newDraft(const QString &kind) {
    autosave();
    Draft d(Kind::fromKey(kind).value_or(PostKind::Note));
    prepareDraft(d, d.kind, m_prefs);
    if (m_account) d.accountUrl = m_account->me;
    d.created = QDateTime::currentDateTime().toTimeZone(m_zone).toString(Qt::ISODate);
    d.position = newPosition();
    begin(d);
    emit draftChanged();
}

void AppController::begin(const Draft &d) {
    if (m_current && m_current->id != d.id) m_hub.closed(*m_current);
    m_current = d;
    m_baseline = snapshot();
    m_hub.opened(d);
}

QJsonObject AppController::snapshot() const {
    if (!m_current) return {};
    QJsonObject o = m_current->toJson();
    o.remove("modified");
    return o;
}

void AppController::openDraft(const QString &id) {
    autosave();
    for (const Draft &d : m_store.drafts()) {
        if (d.id == id) { begin(d); emit draftChanged(); return; }
    }
}

void AppController::closeDraft() {
    autosave();
    if (m_current) m_hub.closed(*m_current);
    m_current.reset();
    emit draftChanged();
    m_github.syncNow();   // leaving a post sends it to GitHub straight away
}

void AppController::setKind(const QString &kind) {
    if (!m_current) return;
    const auto k = Kind::fromKey(kind);
    if (!k || !m_current->editUrl.isEmpty()) return; // a published post keeps its type
    prepareDraft(*m_current, *k, m_prefs);
    m_autosave.start();
    emit draftChanged();
}

// Text fields write through here as the person types. Structural changes emit draftChanged;
// plain text does not, so the field being typed in isn't rebuilt (and the screen isn't redrawn).
void AppController::setField(const QString &path, const QVariant &value) {
    if (!m_current) return;
    Draft &d = *m_current;
    const QString s = value.toString();
    const QStringList parts = path.split('.');
    bool structural = false;
    if (parts[0] == "fields" && parts.size() == 2) d.fields[parts[1]] = s;
    else if (parts[0] == "legs" && parts.size() == 3) {
        const int i = parts[1].toInt();
        if (i < 0 || i >= d.legs.size()) return;
        Leg &l = d.legs[i];
        const QString &f = parts[2];
        if (f == "transitType") l.transitType = s; else if (f == "operator") l.operatorName = s; else if (f == "number") l.number = s;
        else if (f == "origin") l.origin = s; else if (f == "destination") l.destination = s;
        else if (f == "departure") l.departure = s; else if (f == "arrival") l.arrival = s;
    } else if (parts[0] == "alt" && parts.size() == 2) {
        for (Attachment &a : d.attachments) if (a.id == parts[1] || Payload::names(parts[1], a)) a.alt = s;
    } else if (path == "title") d.title = s;
    else if (path == "content") d.content = s;
    else if (path == "target") d.target = s;
    else if (path == "tags") d.tags = s;
    else if (path == "slug") d.slug = s;
    else if (path == "visibility") {
        d.visibility = s; structural = true;
        // Copies only go with public posts.
        if (!s.isEmpty() && s != "public") d.syndication.clear();
    }
    else if (path == "channel") { d.channel = s; structural = true; }
    else if (path == "location") d.location = s;
    else if (path == "published") d.published = s;
    else if (path == "remoteDraft") { d.remoteDraft = value.toBool(); structural = true; }
    else if (path == "format") {
        if (const auto f = Format::fromKey(s)) d.setFormat(*f);
        structural = true;
    } else return;
    m_autosave.start();
    m_hub.edited(d);
    if (structural) emit draftChanged();
}

void AppController::toggleTarget(const QString &uid) {
    if (!m_current) return;
    if (m_current->syndication.contains(uid)) m_current->syndication.removeAll(uid);
    else m_current->syndication << uid;
    m_autosave.start();
    emit draftChanged();
}

void AppController::addLeg() {
    if (!m_current) return;
    m_current->legs << Leg();
    m_autosave.start();
    emit draftChanged();
}

void AppController::removeLeg(int index) {
    if (!m_current || index < 0 || index >= m_current->legs.size()) return;
    m_current->legs.removeAt(index);
    m_autosave.start();
    emit draftChanged();
}

QString AppController::drawingPath() const {
    return m_store.mediaDir() + "/drawing-" + QString::number(QDateTime::currentMSecsSinceEpoch()) + ".png";
}

void AppController::addDrawing(const QString &path, const QString &alt, int at) {
    if (!m_current || !QFile::exists(path)) return;
    // A note with a drawing becomes a photo post, as on iOS.
    if (m_current->kind == PostKind::Note && m_current->editUrl.isEmpty()) prepareDraft(*m_current, PostKind::Photo, m_prefs);
    const Attachment a = Attachment::make(path, "image/png", alt);
    m_current->attachments << a;
    if (m_current->kind == PostKind::Article) {
        // In an article the drawing goes in the text where the cursor was, on a line of its own.
        QString &t = m_current->content;
        const int p = at < 0 || at > t.size() ? int(t.size()) : at;
        QString alt1 = alt; alt1.replace("]", "\\]").replace("\n", " ");
        const QString image = "![" + alt1 + "](" + Payload::AttachmentRef + Payload::keyOf(a) + ")";
        QString before = t.left(p), after = t.mid(p);
        QString lead = before.isEmpty() || before.endsWith("\n\n") ? QString() : before.endsWith('\n') ? "\n" : "\n\n";
        QString tail = after.isEmpty() || after.startsWith("\n\n") ? QString() : after.startsWith('\n') ? "\n" : "\n\n";
        t = before + lead + image + tail + after;
        m_cursorHint = int(before.size() + lead.size() + image.size());
        QStringList placed = m_current->fields.value("inline").split(' ', Qt::SkipEmptyParts);
        placed << Payload::keyOf(a);
        m_current->fields["inline"] = placed.join(' ');
    }
    m_store.saveDraft(*m_current);
    emit draftChanged();
    emit draftsChanged();
}

void AppController::removeAttachment(const QString &key) {
    if (!m_current) return;
    QString id = key;
    for (int i = 0; i < m_current->attachments.size(); ++i) {
        if (m_current->attachments[i].id != key && !Payload::names(key, m_current->attachments[i])) continue;
        id = Payload::keyOf(m_current->attachments[i]);
        const QString path = m_current->attachments[i].path;
        if (path.startsWith(m_store.mediaDir())) QFile::remove(path);
        m_current->attachments.removeAt(i);
        break;
    }
    // Its place in the text goes too.
    QString &t = m_current->content;
    t.remove(QRegularExpression("\\n{0,2}!\\[[^\\]]*\\]\\(" + QRegularExpression::escape(Payload::AttachmentRef + id) + "\\)"));
    if (m_current->fields.value("featured") == id) m_current->fields.remove("featured");
    QStringList social = m_current->fields.value("social-photos").split('\n', Qt::SkipEmptyParts);
    social.removeAll(id);
    m_current->fields["social-photos"] = social.join('\n');
    m_store.saveDraft(*m_current);
    emit draftChanged();
}

QString AppController::imageSource(const QString &key) {
    if (!m_current) return {};
    QString k = key;
    if (k.startsWith(Payload::AttachmentRef)) k = k.mid(Payload::AttachmentRef.size());
    for (const Attachment &a : m_current->attachments) {
        if (a.id != k && !Payload::names(k, a)) continue;
        if (!a.path.isEmpty() && QFile::exists(a.path)) return QUrl::fromLocalFile(a.path).toString();
        return cachedImage(a.remoteUrl.toString());
    }
    return cachedImage(k);
}

void AppController::setMainImage(const QString &key) {
    if (!m_current) return;
    if (m_current->fields.value("featured") == key) m_current->fields.remove("featured");
    else m_current->fields["featured"] = key;
    m_store.saveDraft(*m_current);
    emit draftChanged();
}

void AppController::toggleSocialImage(const QString &key) {
    if (!m_current) return;
    QStringList social = m_current->fields.value("social-photos").split('\n', Qt::SkipEmptyParts);
    if (social.contains(key)) social.removeAll(key);
    else if (social.size() < 4) social << key;   // Bluesky and Mastodon take four pictures
    m_current->fields["social-photos"] = social.join('\n');
    m_store.saveDraft(*m_current);
    emit draftChanged();
}

QVariantList AppController::formats() const {
    QVariantList out;
    if (!m_current) return out;
    for (ContentFormat f : Format::supported(m_current->kind)) out << QVariantMap{{"key", Format::key(f)}, {"title", Format::title(f)}};
    return out;
}

QString AppController::problem() const {
    if (!m_current) return {};
    QString p = Payload::validate(*m_current);
    if (p.isEmpty()) p = socialProblem();
    return p;
}

QString AppController::requestPreview() const {
    if (!m_current) return {};
    QString error;
    const QJsonObject body = m_current->editUrl.isEmpty() ? Payload::create(*m_current, m_prefs, m_config.thread, &error)
                                                          : Payload::update(*m_current, m_prefs, &error);
    if (!error.isEmpty()) return error;
    QString text = QString::fromUtf8(QJsonDocument(body).toJson(QJsonDocument::Indented));
    // Drawings are uploaded first; until then the preview shows where each one goes.
    for (const Attachment &a : m_current->attachments)
        if (!a.path.isEmpty()) text.replace(QUrl::fromLocalFile(a.path).toString(), "(" + a.filename + ", uploaded first)");
    return "POST " + (m_account ? m_account->micropub.toString() : QString("your Micropub endpoint")) + "\n\n" + text;
}

QString AppController::publish() {
    if (!m_current) return "Nothing to publish.";
    if (!m_account) return "Sign in first.";
    if (!m_current->editUrl.isEmpty() && !canUpdate()) return "Your sign-in doesn't allow editing posts. Sign in again.";
    const QString p = problem();
    if (!p.isEmpty()) return p;
    if (!m_current->editUrl.isEmpty()) {
        // An edit with no changes isn't sent at all (it used to land in the outbox as a failure).
        QString error;
        Payload::update(*m_current, m_prefs, &error);
        if (error == "Nothing has changed.") return "Nothing has changed, so there's nothing to update. Drawings already on the post can't be redrawn here yet: add a new drawing and remove the old one.";
    }
    m_autosave.stop();
    m_outbox.enqueuePublish(*m_current);
    // Sent, so it leaves the other devices' drafts too.
    m_hub.closed(*m_current);
    m_hub.deleted(m_current->id);
    log("queued a " + Kind::key(m_current->kind) + (m_current->editUrl.isEmpty() ? QString() : QString(" edit")));
    say(m_online ? "Sending…" : "Saved to send when you're online.");
    m_current.reset();
    emit draftChanged();
    emit draftsChanged();
    return {};
}

void AppController::autosave(bool force) {
    m_autosave.stop();
    if (!m_current) return;
    if (m_current->isBlank() && m_current->editUrl.isEmpty()) {
        if (m_store.hasDraft(m_current->id)) { m_store.deleteDraft(m_current->id); m_hub.deleted(m_current->id); emit draftsChanged(); }
        return;
    }
    const QJsonObject now = snapshot();
    if (!force && now == m_baseline) return; // nothing changed since it was opened or last saved
    m_store.saveDraft(*m_current);
    m_baseline = now;
    m_hub.edited(*m_current);
    m_hub.saved(*m_current);
    emit draftsChanged();
}

void AppController::saveDraft() {
    autosave(true);
    say("Draft saved on the tablet.");
}

void AppController::discardDraft() {
    if (!m_current) return;
    m_autosave.stop();
    m_store.deleteDraft(m_current->id);
    m_hub.closed(*m_current);
    m_hub.deleted(m_current->id);
    m_current.reset();
    emit draftChanged();
    emit draftsChanged();
    m_github.syncNow();
}

void AppController::deleteDraft(const QString &id) {
    if (m_current && m_current->id == id) { discardDraft(); return; }
    m_store.deleteDraft(id);
    m_hub.deleted(id);
    emit draftsChanged();
    m_github.syncNow();
}

// A copy as a new draft. It gets its own media files, so deleting one copy leaves the other whole.
// A copy of a published post's edit is a new post.
void AppController::duplicateDraft(const QString &id) {
    autosave();
    for (const Draft &src : m_store.drafts()) {
        if (src.id != id) continue;
        Draft d = src;
        d.id = QUuid::createUuid().toString(QUuid::WithoutBraces);
        d.editUrl = QUrl();
        d.original.reset();
        d.created = QDateTime::currentDateTime().toTimeZone(m_zone).toString(Qt::ISODate);
        d.position = newPosition();
        for (Attachment &a : d.attachments) {
            a.id = QUuid::createUuid().toString(QUuid::WithoutBraces);
            if (a.path.isEmpty() || !QFile::exists(a.path)) continue;
            const QString suffix = QFileInfo(a.path).suffix();
            const QString copy = m_store.mediaDir() + "/" + a.id + (suffix.isEmpty() ? "" : "." + suffix);
            if (QFile::copy(a.path, copy)) a.path = copy;
        }
        m_store.saveDraft(d);
        emit draftsChanged();
        m_github.syncNow();
        return;
    }
}

QString AppController::imageCachePath(const QString &url) const {
    return m_store.root() + "/cache/images/" + QCryptographicHash::hash(url.toUtf8(), QCryptographicHash::Sha1).toHex() + ".jpg";
}

QString AppController::cachedImage(const QString &url) {
    if (!url.startsWith("https://") && !url.startsWith("http://")) return {};
    const QString path = imageCachePath(url);
    if (QFile::exists(path)) return QUrl::fromLocalFile(path).toString();
    if (m_fetchingImages.contains(url)) return {};   // tried even when the site seems unreachable: pictures often live elsewhere
    m_fetchingImages << url;
    m_http.get(QUrl(url), [this, url, path](const Response &r) {
        if (r.status != 200 || r.body.isEmpty()) { m_fetchingImages.remove(url); return; }
        // Decoding a phone photo takes a while on the tablet, so it happens off the interface thread.
        const QByteArray data = r.body;
        QThreadPool::globalInstance()->start([this, url, path, data] {
            QImage im = QImage::fromData(data);
            bool ok = false;
            if (!im.isNull()) {
                if (im.width() > 1404) im = im.scaledToWidth(1404, Qt::SmoothTransformation);
                if (im.hasAlphaChannel()) {   // transparent drawings go on white paper
                    QImage paper(im.size(), QImage::Format_RGB32);
                    paper.fill(Qt::white);
                    QPainter(&paper).drawImage(0, 0, im);
                    im = paper;
                }
                QDir().mkpath(QFileInfo(path).path());
                ok = im.convertToFormat(QImage::Format_Grayscale8).save(path + ".part", "JPG", 85) && QFile::rename(path + ".part", path);
            }
            QMetaObject::invokeMethod(this, [this, url, ok] {
                m_fetchingImages.remove(url);
                if (!ok) return;
                pruneImageCache();
                m_imagesRevision++;
                emit imagesChanged();
            });
        });
    }, 40 * 1024 * 1024);
    return {};
}

// Keeps the picture cache under about 100 MB, dropping the least recently cached first.
void AppController::pruneImageCache() {
    QFileInfoList files = QDir(m_store.root() + "/cache/images").entryInfoList({"*.jpg"}, QDir::Files);
    qint64 total = 0;
    for (const QFileInfo &f : files) total += f.size();
    if (total < 100 * 1024 * 1024) return;
    std::sort(files.begin(), files.end(), [](const QFileInfo &a, const QFileInfo &b) { return a.lastModified() < b.lastModified(); });
    for (const QFileInfo &f : files) {
        if (total < 80 * 1024 * 1024) break;
        total -= f.size();
        QFile::remove(f.filePath());
    }
}

QVariantList AppController::drafts() const {
    QSet<QString> queued;
    for (const OutboxItem &i : m_outbox.items()) queued << i.id;
    QVariantList out;
    const QStringList terms = Post::terms(m_draftQuery);
    const QStringList picked = draftFilter();
    for (const Draft &d : DraftOrder::arrange(m_store.drafts(), m_draftSort)) {
        if (queued.contains(d.id) || !Tags::matches(d.tags, picked)) continue;
        const QString title = d.displayTitle();
        QString snippet;
        if (!terms.isEmpty()) {
            // Every word must appear somewhere in the draft, as in post search.
            const QString all = d.title + "\n" + d.content + "\n" + d.target + "\n" + d.tags;
            bool found = true;
            for (const QString &t : terms) if (!all.contains(t, Qt::CaseInsensitive)) { found = false; break; }
            if (!found) continue;
            const QString e = Highlight::excerpt(d.content, terms);
            if (!e.isEmpty() && !title.startsWith(QString(e.left(40)).remove(QChar(0x2026)))) snippet = Highlight::mark(e, terms);
        }
        out << QVariantMap{{"id", d.id}, {"title", terms.isEmpty() ? title.toHtmlEscaped() : Highlight::mark(title, terms)},
                           {"snippet", snippet}, {"kindTitle", Kind::title(d.kind)},
                           {"editing", !d.editUrl.isEmpty()},
                           {"tags", Tags::list(d.tags).join(", ")}, {"date", formatTime(d.modified)},
                           // The scrubber's months only make sense by date.
                           {"month", m_draftSort == DraftOrder::Sort::Updated ? monthOf(d.modified) : QString()}};
    }
    return out;
}

void AppController::setDraftSort(const QString &key) {
    const DraftOrder::Sort sort = DraftOrder::sortFromKey(key);
    if (sort == m_draftSort) return;
    m_draftSort = sort;
    QJsonObject ui = m_store.readJson("ui.json");
    ui["draftSort"] = DraftOrder::key(sort);
    m_store.writeJson("ui.json", ui);
    emit draftsChanged();
}

// A new draft goes first. With a hub, the time its document is made says so.
std::optional<double> AppController::newPosition() const {
    if (m_hub.isOn()) return std::nullopt;
    return double(QDateTime::currentMSecsSinceEpoch());
}

void AppController::moveDraft(const QString &id, const QString &above, const QString &below) {
    placeDrafts(DraftOrder::moving(id, above, below, DraftOrder::places(m_store.drafts()), QDateTime::currentMSecsSinceEpoch()));
}

void AppController::moveDraftToTop(const QString &id) {
    setDraftSort("custom");
    placeDrafts(DraftOrder::movingToTop(id, DraftOrder::places(m_store.drafts()), QDateTime::currentMSecsSinceEpoch()));
}

// Keeps new positions. Moving a draft isn't an edit, so when it last changed stays as it was.
void AppController::placeDrafts(const QMap<QString, double> &positions) {
    if (positions.isEmpty()) return;
    for (Draft d : m_store.drafts()) {
        // Without a hub, a draft from before positions were kept holds its place from now on, rather than
        // moving up each time it is edited. With one, its place comes from the hub.
        if (positions.contains(d.id)) d.position = positions[d.id];
        else if (!m_hub.isOn() && !d.position) d.position = d.place();
        else continue;
        m_store.saveDraft(d, false);
        if (m_current && m_current->id == d.id) m_current->position = d.position;
    }
    emit draftsChanged();
    m_hub.soon();
}

QStringList AppController::draftTags() const {
    QStringList all;
    for (const Draft &d : m_store.drafts()) all << Tags::list(d.tags);
    return Tags::ranked(all);
}

QStringList AppController::draftFilter() const {
    return m_draftFilter.isEmpty() ? QStringList() : Tags::active(m_draftFilter, draftTags());
}

void AppController::toggleDraftFilter(const QString &tag) {
    m_draftFilter = draftFilter();
    if (!m_draftFilter.removeOne(tag)) m_draftFilter << tag;
    emit draftsChanged();
}

void AppController::clearDraftFilter() {
    if (m_draftFilter.isEmpty()) return;
    m_draftFilter.clear();
    emit draftsChanged();
}

QStringList AppController::knownTags() const {
    QStringList all = draftTags(), site;
    for (const Post &p : m_library.posts) site << p.categories;
    for (const QString &tag : Tags::ranked(site)) if (!Tags::contains(all, tag)) all << tag;
    return all;
}

QVariantMap AppController::draftTagging(const QString &id) const {
    for (const Draft &d : m_store.drafts()) {
        if (d.id != id) continue;
        return {{"title", d.displayTitle()}, {"own", Tags::list(d.tags)}};
    }
    return {};
}

void AppController::setDraftTags(const QString &id, const std::function<QString(const QString &)> &change) {
    for (Draft d : m_store.drafts()) {
        if (d.id != id) continue;
        const QString tags = change(d.tags);
        if (Tags::list(tags) == Tags::list(d.tags)) return;
        d.tags = tags;
        m_store.saveDraft(d);
        if (m_current && m_current->id == id) m_current->tags = tags;
        emit draftsChanged();
        m_hub.soon();
        return;
    }
}

void AppController::addDraftTags(const QString &id, const QString &tags) {
    setDraftTags(id, [&](const QString &had) { return Tags::add(tags, had); });
}

void AppController::removeDraftTag(const QString &id, const QString &tag) {
    setDraftTags(id, [&](const QString &had) { return Tags::remove(tag, had); });
}

void AppController::addTags(const QString &tags) {
    if (!m_current) return;
    m_current->tags = Tags::add(tags, m_current->tags);
    m_autosave.start();
    emit draftChanged();
}

void AppController::removeTag(const QString &tag) {
    if (!m_current) return;
    m_current->tags = Tags::remove(tag, m_current->tags);
    m_autosave.start();
    emit draftChanged();
}

// MARK: Links and mentions while writing

static QVariantMap mapOf(const TextEdit &e) { return {{"start", e.start}, {"end", e.end}, {"text", e.text}, {"caret", e.caret}}; }
static QVariantList listOf(const QList<Suggestion> &offers) {
    QVariantList out;
    for (const Suggestion &s : offers) {
        QVariantMap m = mapOf(s.edit);
        m["title"] = s.title;
        m["detail"] = s.detail;
        out << m;
    }
    return out;
}
static constexpr int kOffers = 5;   // few enough to read at a glance and to redraw quickly

const PostLinks &AppController::postLinks() {
    if (!m_links) {
        QElapsedTimer t; t.start();
        m_links.emplace(m_library.posts);
        log(QString("post names for links read in %1 ms").arg(t.elapsed()));
    }
    return *m_links;
}

QVariantList AppController::linkOffers(const QString &text, int caret) {
    if (!m_current || !PostLinks::query(text, caret)) return {};
    return listOf(postLinks().suggestions(text, caret, m_current->format() == ContentFormat::Markdown, kOffers));
}

QVariantMap AppController::closedLink(const QString &text, int caret) {
    if (!m_current) return {};
    const auto e = postLinks().closed(text, caret, m_current->format() == ContentFormat::Markdown);
    return e ? mapOf(*e) : QVariantMap();
}

QVariantList AppController::mentionOffers(const QString &text, int caret, const QStringList &networks) const {
    return listOf(Mentions::suggestions(text, caret, m_follows, networks, kOffers));
}

void AppController::copyLink(const QString &url) {
    QGuiApplication::clipboard()->setText(QUrl(url).toString(QUrl::FullyEncoded));
    say("Link copied.");
}

// Reads who the person follows again, from each network not read in the last day. One that can't be read
// keeps the accounts already here.
void AppController::refreshFollows() {
    if (!m_account || m_readingFollows) return;
    m_readingFollows = true;
    readFollows(m_followStore.due(m_account->me, QDateTime::currentMSecsSinceEpoch()));
}

void AppController::readFollows(QList<SocialService> services) {
    if (services.isEmpty() || !m_account) { m_readingFollows = false; return; }
    const SocialService service = services.takeFirst();
    const auto account = SocialAccount::find(service, m_config.targets, m_library.posts);
    if (!account) { readFollows(services); return; }
    const QUrl me = m_account->me;
    SocialFollows::fetch(&m_http, *account, [this, me, service, services](std::optional<QList<FollowedAccount>> found) {
        if (!m_account || m_account->me != me) { m_readingFollows = false; return; }   // signed out or changed meanwhile
        log(QString("%1: %2").arg(Social::name(service), found ? QString("%1 followed accounts").arg(found->size()) : "couldn't read follows"));
        if (found) {
            m_followStore.keep(me, service, *found, QDateTime::currentMSecsSinceEpoch());
            m_follows = m_followStore.load(me);
        }
        readFollows(services);
    });
}

QVariantList AppController::receipts() const {
    QVariantList out;
    for (const Receipt &r : m_receipts)
        out << QVariantMap{{"title", r.title}, {"status", r.status}, {"url", r.url.toString()},
                           {"date", formatTime(r.date)}};
    return out;
}

QVariantList AppController::outbox() const {
    QVariantList out;
    for (const OutboxItem &i : m_outbox.items()) {
        QString state;
        if (i.status == "queued") state = i.attempts == 0 ? "Waiting to send" : "Waiting for a connection (" + QString::number(i.attempts) + " tries)";
        else if (i.status == "sending") state = "Sending…";
        else if (i.status == "held") state = "The connection dropped while sending. It may already be on your site.";
        else state = i.error.contains("HTTP") || i.error.contains("site") ? "Your site refused it." : "Not sent.";
        out << QVariantMap{{"id", i.id}, {"title", i.action == "delete" ? "Delete: " + i.title : i.title}, {"status", i.status},
                           {"state", state}, {"error", i.error}, {"action", i.action}};
    }
    return out;
}

// MARK: Targets, kinds and preferences

QVariantList AppController::targets() const {
    QVariantList out;
    for (const SyndicationTarget &t : m_config.targets) {
        const auto s = Social::forTarget(t);
        out << QVariantMap{{"uid", t.uid}, {"name", t.name}, {"service", s ? Social::key(*s) : QString()}};
    }
    return out;
}

QStringList AppController::visibilityOptions() const {
    return m_config.visibility.isEmpty() ? QStringList{"public", "unlisted", "private"} : m_config.visibility;
}

QVariantList AppController::kinds() const {
    QVariantList out;
    for (PostKind k : m_prefs.visibleKinds()) out << QVariantMap{{"key", Kind::key(k)}, {"title", Kind::title(k)}};
    return out;
}

QVariantList AppController::allKinds() const {
    QVariantList out;
    for (PostKind k : Kind::all()) {
        QVariantList formats;
        for (ContentFormat f : Format::supported(k)) formats << QVariantMap{{"key", Format::key(f)}, {"title", Format::title(f)}};
        const auto f = m_prefs.formatFor(k);
        out << QVariantMap{{"key", Kind::key(k)}, {"title", Kind::title(k)}, {"hidden", m_prefs.hiddenKinds.contains(k)},
                           {"formats", formats}, {"format", f ? Format::key(*f) : QString()}};
    }
    return out;
}

QVariantMap AppController::prefs() const {
    QVariantMap m = mapOf(m_prefs.toJson());
    m["format"] = Format::key(m_prefs.format);
    const QJsonObject ui = m_store.readJson("ui.json");
    m["typingMode"] = ui["typingMode"].toString("Pen");
    m["drawingMode"] = ui["drawingMode"].toString("Pen");
    m["drawingStyle"] = ui["drawingStyle"].toString("White on gray");
    m["scrollMode"] = ui["scrollMode"].toString("Animation");
    m["uiMode"] = ui["uiMode"].toString("default");
    // Off by default: a black flash on every screen change costs two full-screen refreshes (Alt+Shift+R still clears ghosting).
    m["orientation"] = ui["orientation"].toString("auto");
    m["coverSleep"] = ui["coverSleep"].toBool(true);
    m["sleepAfter"] = ui["sleepAfter"].toDouble(10);   // minutes without use; 0 never
    m["fullRefresh"] = ui["fullRefresh"].toBool(false);
    m["timeZone"] = ui["timeZone"].toString();
    m["timeZoneName"] = QString::fromUtf8(m_zone.id());
    return m;
}

void AppController::setPref(const QString &name, const QVariant &value) {
    if (name == "fullRefresh" || name == "coverSleep") {
        QJsonObject ui = m_store.readJson("ui.json");
        ui[name] = value.toBool();
        m_store.writeJson("ui.json", ui);
    } else if (name == "sleepAfter") {
        QJsonObject ui = m_store.readJson("ui.json");
        ui[name] = value.toDouble();
        m_store.writeJson("ui.json", ui);
    } else if (name == "typingMode" || name == "drawingMode" || name == "drawingStyle" || name == "scrollMode" || name == "uiMode" || name == "timeZone" || name == "orientation") {
        QJsonObject ui = m_store.readJson("ui.json");
        ui[name] = value.toString();
        m_store.writeJson("ui.json", ui);
        if (name == "orientation") emit rotationChanged();
        if (name == "timeZone") { loadZone(); rebuildList(); emit libraryChanged(); emit draftsChanged(); }
    } else {
        if (name == "slugField") m_prefs.slugField = value.toString();
        else if (name == "syndicationField") m_prefs.syndicationField = value.toString();
        else if (name == "htmlContent") m_prefs.htmlContent = value.toBool();
        else if (name == "weightUnit") m_prefs.weightUnit = value.toString();
        else if (name == "format") { if (auto f = Format::fromKey(value.toString())) m_prefs.format = *f; }
        else return;
        m_store.savePreferences(m_prefs);
        m_outbox.setPreferences(m_prefs);
    }
    emit prefsChanged();
}

void AppController::setKindHidden(const QString &kind, bool hidden) {
    const auto k = Kind::fromKey(kind);
    if (!k) return;
    m_prefs.hiddenKinds.removeAll(*k);
    if (hidden) m_prefs.hiddenKinds << *k;
    m_store.savePreferences(m_prefs);
    emit prefsChanged();
}

void AppController::setKindFormat(const QString &kind, const QString &format) {
    const auto k = Kind::fromKey(kind);
    const auto f = Format::fromKey(format);
    if (!k || !f) return;
    m_prefs.formatOverrides[*k] = *f;
    m_store.savePreferences(m_prefs);
    m_outbox.setPreferences(m_prefs);
    emit prefsChanged();
}

// MARK: Social text

std::optional<SocialService> AppController::serviceFor(const QString &uid) const {
    for (const SyndicationTarget &t : m_config.targets) if (t.uid == uid) return Social::forTarget(t);
    return std::nullopt;
}

QString AppController::likelyLink() const {
    return Social::likelyLink(m_account ? m_account->me : QUrl());
}

QVariantList AppController::socialTargets() const {
    QVariantList out;
    if (!m_current) return out;
    for (const SyndicationTarget &t : m_config.targets) {
        if (!m_current->syndication.contains(t.uid)) continue;
        const auto s = Social::forTarget(t);
        if (!s) continue;
        out << QVariantMap{{"uid", t.uid}, {"name", t.name}, {"service", Social::key(*s)}, {"limit", Social::limit(*s, m_config.thread)}};
    }
    return out;
}

QVariantMap AppController::social() const {
    if (!m_current) return {};
    const SocialCopy c = m_current->socialCopy.value_or(SocialCopy());
    QVariantMap targets;
    for (auto it = c.targets.begin(); it != c.targets.end(); ++it) targets[it.key()] = it.value();
    return {{"shared", c.shared}, {"targets", targets}, {"separate", c.separate}, {"linkBack", c.linkBack}};
}

void AppController::setSocial(const QString &uid, const QStringList &posts) {
    if (!m_current) return;
    SocialCopy c = m_current->socialCopy.value_or(SocialCopy());
    c.set(posts, uid);
    // Empty text with the default options is no copy at all; a chosen option (text for each network,
    // no link back) is kept even before anything is written.
    const bool defaults = !c.separate && c.linkBack;
    m_current->socialCopy = c.isEmpty() && defaults ? std::nullopt : std::optional<SocialCopy>(c);
    m_autosave.start();
}

void AppController::setSocialOption(const QString &name, bool value) {
    if (!m_current) return;
    SocialCopy c = m_current->socialCopy.value_or(SocialCopy());
    if (name == "separate") c.separate = value;
    else if (name == "linkBack") c.linkBack = value;
    m_current->socialCopy = c;
    m_autosave.start();
    emit draftChanged();
}

// For each post of a thread: its count and whether it fits. The last one counts the link back to the post.
QVariantList AppController::socialCounts(const QString &uid, const QStringList &posts) const {
    QVariantList out;
    const auto s = serviceFor(uid);
    if (!s) return out;
    const int limit = Social::limit(*s, m_config.thread);
    const bool linking = (!m_current || m_current->socialCopy.value_or(SocialCopy()).linkBack) && m_config.thread && !m_config.thread->linkPlaceholder.isEmpty();
    for (int i = 0; i < posts.size(); ++i) {
        const bool last = i == posts.size() - 1;
        const int n = last && linking ? Social::countLinking(posts[i], *s, likelyLink()) : Social::count(posts[i], *s);
        out << QVariantMap{{"count", n}, {"limit", limit}, {"fits", n <= limit}};
    }
    return out;
}

int AppController::defaultSocialCount(const QString &uid) const {
    const auto s = serviceFor(uid);
    if (!s || !m_current) return 0;
    return Social::defaultCount(m_current->title, m_current->content, likelyLink(), *s);
}

QVariantMap AppController::socialSummary() const {
    QVariantList networks;
    if (!m_current) return {{"networks", networks}};
    const SocialCopy copy = m_current->socialCopy.value_or(SocialCopy());
    const bool linking = copy.linkBack && m_config.thread && !m_config.thread->linkPlaceholder.isEmpty();
    bool shortened = false;
    for (const QVariant &v : socialTargets()) {
        const QVariantMap t = v.toMap();
        const auto s = serviceFor(t["uid"].toString());
        if (!s) continue;
        const int limit = Social::limit(*s, m_config.thread);
        const int site = Social::defaultCount(m_current->title, m_current->isHTML ? HTML::text(m_current->content) : m_current->content, likelyLink(), *s);
        if (site > limit) shortened = true;
        int count = site;
        if (const auto posts = SocialCopy::written(copy.posts(t["uid"].toString()))) {
            count = 0;
            for (int i = 0; i < posts->size(); ++i) {
                const QString &p = (*posts)[i];
                count = qMax(count, linking && i == posts->size() - 1 ? Social::countLinking(p, *s, likelyLink()) : Social::count(p, *s));
            }
        }
        networks << QVariantMap{{"uid", t["uid"]}, {"name", t["name"]}, {"count", count}, {"limit", limit}, {"over", count > limit}};
    }
    QString note, action;
    if (!copy.isEmpty()) {
        action = "Edit";
        const auto shared = SocialCopy::written(copy.shared);
        note = copy.separate ? "Written for each network." : shared && shared->size() > 1 ? QString("A thread of %1 posts.").arg(shared->size()) : "Your own text.";
    } else {
        action = shortened ? "Write a thread" : "Customize";
        if (shortened) note = "Too long for one post: your site will shorten it with a link back, or write a thread.";
    }
    return {{"networks", networks}, {"note", note}, {"action", action}, {"written", !copy.isEmpty()}};
}

QVariantMap AppController::socialOptions() const {
    const ThreadSupport t = m_config.thread.value_or(ThreadSupport());
    QStringList uids;
    for (const QVariant &v : socialTargets()) uids << v.toMap()["uid"].toString();
    QString source;
    if (m_current) {
        QStringList parts;
        for (const QString &p : {m_current->title.trimmed(), (m_current->isHTML ? HTML::text(m_current->content) : m_current->content).trimmed()})
            if (!p.isEmpty()) parts << p;
        source = parts.join("\n\n");
    }
    return {{"maxPosts", t.maxPosts}, {"linkBack", m_config.thread && !t.linkPlaceholder.isEmpty()},
            {"separates", uids.size() > 1 && m_config.thread && t.separates(uids)}, {"source", source}};
}

void AppController::resetSocial() {
    if (!m_current) return;
    m_current->socialCopy.reset();
    m_autosave.start();
    emit draftChanged();
}

// Splits text into posts that fit every network the thread goes to (one network's uid, or "" for all chosen),
// keeping room in the last post for the link back when the site adds one.
QStringList AppController::splitSocial(const QString &uid, const QString &text) const {
    QList<std::pair<SocialService, int>> nets;
    for (const QVariant &v : socialTargets()) {
        const QString u = v.toMap()["uid"].toString();
        if (!uid.isEmpty() && u != uid) continue;
        if (const auto s = serviceFor(u)) nets << std::make_pair(*s, Social::limit(*s, m_config.thread));
    }
    if (nets.isEmpty()) return {text};
    const bool linking = m_current && m_current->socialCopy.value_or(SocialCopy()).linkBack && m_config.thread && !m_config.thread->linkPlaceholder.isEmpty();
    const QStringList posts = Social::split(text, [nets](const QString &t) {
        for (const auto &n : nets) if (Social::count(t, n.first) > n.second) return false;
        return true;
    }, linking ? likelyLink() : QString());
    return posts.isEmpty() ? QStringList{QString()} : posts;
}

QString AppController::socialProblem() const {
    if (!m_current || !m_current->socialCopy || !m_config.thread) return {};
    return Social::problem(*m_current->socialCopy, m_current->syndication, *m_config.thread);
}

// MARK: Queue

void AppController::sendNow() { m_outbox.process(true); }
void AppController::retry(const QString &id) { m_outbox.retry(id); }
void AppController::returnToDrafts(const QString &id) {
    m_outbox.returnToDrafts(id);
    emit draftsChanged();
}
