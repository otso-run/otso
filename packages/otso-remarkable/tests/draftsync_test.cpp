#include "draftsync.h"
#include <QTemporaryDir>
#include <QtTest>

// Matches OtsoKit's DraftMirrorTests, so the tablet writes the same files as the iPhone, and checks reading them back.
class DraftSyncTest : public QObject {
    Q_OBJECT
    static Draft note(const QString &content, const QString &title = {}) {
        Draft d(PostKind::Note);
        d.id = "abcdef12-0000-0000-0000-000000000000";
        d.content = content; d.title = title;
        return d;
    }
private slots:
    void markdownHasQuotedFrontMatterAndBody() {
        Draft d = note("Hello \"world\"\nSecond line", "A: title");
        d.tags = "one, two";
        d.fields = {{"p3k-content-type", "text/markdown"}, {"empty", ""}};
        QCOMPARE(DraftExport::markdown(d), QString("---\ntype: note\ntitle: \"A: title\"\ntags: [\"one\", \"two\"]\nfields:\n"
                                                   "  \"p3k-content-type\": \"text/markdown\"\n---\n\nHello \"world\"\nSecond line\n"));
    }
    void pathsUseTitleOrKindAndShortId() {
        Draft d = note("Body text that would otherwise rename the file");
        QCOMPARE(DraftExport::paths(d, "drafts").markdown, QString("drafts/note-abcdef12.md"));
        d.title = QString::fromUtf8("Café Notes, Part 2!");
        QCOMPARE(DraftExport::paths(d, "").markdown, QString("cafe-notes-part-2-abcdef12.md"));
        // New drafts are dated by the day they were started, in the writer's time zone.
        d.created = "2026-12-05T18:01:00-05:00";
        QCOMPARE(DraftExport::paths(d, "").markdown, QString("2026-12-05-cafe-notes-part-2-abcdef12.md"));
        // Editing a published post: its own date.
        d.editUrl = QUrl("https://example.com/2024/01/02/post/"); d.published = "2024-01-02T09:00:00Z";
        QCOMPARE(DraftExport::paths(d, "").markdown, QString("2024-01-02-cafe-notes-part-2-abcdef12.md"));
        d.editUrl = QUrl(); d.published.clear(); d.created.clear();
        QCOMPARE(DraftExport::normalizeFolder("/a//b/../ "), QString("a/b"));
    }
    void planWritesNewDraftThenNothingUntilItChanges() {
        QTemporaryDir dir;
        const QString photo = dir.filePath("photo.JPG");
        QFile f(photo); QVERIFY(f.open(QIODevice::WriteOnly)); f.write("12"); f.close();
        Draft d = note("First");
        d.attachments << Attachment::make(photo, "image/jpeg");
        DraftMirror m; m.repository = "me/drafts"; m.folder = "drafts";
        const auto steps = m.plan({d});
        QCOMPARE(steps.size(), 1);
        QCOMPARE(steps[0].writes.last().path, QString("drafts/note-abcdef12.md"));
        QVERIFY(steps[0].writes[0].path.startsWith("drafts/media/abcdef12-") && steps[0].writes[0].path.endsWith(".jpg"));
        for (const auto &w : steps[0].writes) m.wrote(d.id, w.path, "sha-" + w.path);
        m.finished(steps[0]);
        QVERIFY(m.plan({d}).isEmpty());
        d.content = "Second";
        const auto edit = m.plan({d});
        QCOMPARE(edit.size(), 1);
        QCOMPARE(edit[0].writes.size(), 1);
        QCOMPARE(edit[0].writes[0].path, QString("drafts/note-abcdef12.md"));
        QVERIFY(edit[0].removals.isEmpty());
    }
    void renameAndDeleteRemoveOldFiles() {
        Draft d = note("Words");
        DraftMirror m; m.repository = "me/drafts";
        for (const auto &s : m.plan({d})) { for (const auto &w : s.writes) m.wrote(d.id, w.path, "old"); m.finished(s); }
        d.title = "Now titled";
        const auto rename = m.plan({d});
        QCOMPARE(rename[0].writes[0].path, QString("now-titled-abcdef12.md"));
        QCOMPARE(rename[0].removals[0].path, QString("note-abcdef12.md"));
        const auto gone = m.plan({});
        QCOMPARE(gone.size(), 1);
        QVERIFY(gone[0].removesDraft());
        QCOMPARE(gone[0].removals[0].sha, QString("old"));
        m.finished(gone[0]);
        QVERIFY(m.drafts.isEmpty());
    }
    void parseReadsWhatMarkdownWrites() {
        Draft d(PostKind::Itinerary);
        d.id = "11111111-0000-0000-0000-000000000000";
        d.title = "Trip: \"home\""; d.content = "Line one\n\nLine two"; d.tags = "a, b";
        d.syndication = {"https://bsky.app/profile/example.com"}; d.remoteDraft = true; d.visibility = "unlisted";
        d.fields = {{"p3k-content-type", "text/markdown"}};
        Leg l; l.origin = "JFK"; l.destination = "SFO"; l.number = "12"; d.legs << l;
        Attachment a; a.id = "22222222-0000"; a.filename = "x.png"; a.mimeType = "image/png"; a.alt = "A drawing"; d.attachments << a;
        d.editUrl = QUrl("https://example.com/post/1");
        QStringList files;
        const auto back = DraftExport::parse(DraftExport::markdown(d), &files);
        QVERIFY(back);
        QCOMPARE(back->kind, PostKind::Itinerary);
        QCOMPARE(back->title, d.title); QCOMPARE(back->content, d.content); QCOMPARE(back->tags, QString("a, b"));
        QCOMPARE(back->syndication, d.syndication); QVERIFY(back->remoteDraft); QCOMPARE(back->visibility, QString("unlisted"));
        QCOMPARE(back->fields.value("p3k-content-type"), QString("text/markdown"));
        QCOMPARE(back->legs.size(), 1); QCOMPARE(back->legs[0].destination, QString("SFO")); QCOMPARE(back->legs[0].transitType, QString("air"));
        QCOMPARE(back->attachments.size(), 1); QCOMPARE(back->attachments[0].alt, QString("A drawing"));
        QCOMPARE(files, QStringList{"media/11111111-22222222.png"});
        QCOMPARE(back->editUrl, d.editUrl);
        QVERIFY(!DraftExport::parse("no front matter"));
    }
    void reconcileImportsUpdatesAndConflicts() {
        Draft mine = note("Mine");
        DraftMirror m; m.repository = "me/drafts"; m.folder = "drafts";
        for (const auto &s : m.plan({mine})) { for (const auto &w : s.writes) m.wrote(mine.id, w.path, "v1"); m.finished(s); }
        m.drafts[mine.id].synced = QDateTime::currentDateTimeUtc().addSecs(-600);
        const QDateTime now = QDateTime::currentDateTimeUtc();
        // Unchanged everywhere, plus a new file from another device.
        auto p = m.reconcile({{"drafts/note-abcdef12.md", "v1"}, {"drafts/phone-99999999.md", "x"}}, {mine}, now);
        QCOMPARE(p.imports, QStringList{"drafts/phone-99999999.md"});
        QVERIFY(p.updates.isEmpty() && p.conflicts.isEmpty() && p.deletions.isEmpty());
        // Changed elsewhere only: read it in.
        p = m.reconcile({{"drafts/note-abcdef12.md", "v2"}}, {mine}, now);
        QCOMPARE(p.updates.value(mine.id), QString("drafts/note-abcdef12.md"));
        // Changed in both places: a conflict.
        Draft edited = mine; edited.content = "Mine, edited";
        p = m.reconcile({{"drafts/note-abcdef12.md", "v2"}}, {edited}, now);
        QCOMPARE(p.conflicts, QStringList{"drafts/note-abcdef12.md"});
        // Removed elsewhere: deleted here if unchanged, sent again if changed.
        QCOMPARE(m.reconcile({}, {mine}, now).deletions, QStringList{mine.id});
        QCOMPARE(m.reconcile({}, {edited}, now).forget, QStringList{mine.id});
        // Just written: not listed yet is not a deletion.
        m.drafts[mine.id].synced = now;
        QVERIFY(m.reconcile({}, {mine}, now).deletions.isEmpty());
    }
    void pulledDraftsKeepTheirFile() {
        Draft d = note("From the phone", "Phone note");
        d.id = "33333333-0000-0000-0000-000000000000";
        DraftMirror m; m.repository = "me/drafts"; m.folder = "drafts";
        m.drafts[d.id].markdownPath = "drafts/phone-note-99999999.md";
        m.drafts[d.id].files["drafts/phone-note-99999999.md"] = "x";
        m.drafts[d.id].digest = DraftExport::digest(m.markdownFor(d));
        QVERIFY(m.plan({d}).isEmpty());
        d.content = "Edited on the tablet";
        const auto s = m.plan({d});
        QCOMPARE(s[0].writes[0].path, QString("drafts/phone-note-99999999.md"));
        QVERIFY(s[0].removals.isEmpty());
    }
    void aDraftTheHubReplacedKeepsItsFile() {
        Draft d = note("From the phone", "Phone note");
        d.id = "44444444-0000-0000-0000-000000000000";
        DraftMirror m; m.repository = "me/drafts"; m.folder = "drafts";
        m.drafts[d.id].markdownPath = "drafts/phone-note-1a2b3c4d.md";
        m.drafts[d.id].files["drafts/phone-note-1a2b3c4d.md"] = "x";
        m.drafts[d.id].digest = DraftExport::digest(m.markdownFor(d));
        Draft hub = d;
        hub.id = "1A2B3C4D-0000-0000-0000-000000000000";
        hub.content = "The hub's words";
        m.moved(d.id.toUpper(), hub.id);
        QVERIFY(!m.drafts.contains(d.id));
        const auto s = m.plan({hub});
        QCOMPARE(s.size(), 1);
        QCOMPARE(s[0].writes.size(), 1);
        QCOMPARE(s[0].writes[0].path, QString("drafts/phone-note-1a2b3c4d.md"));
        QVERIFY(s[0].removals.isEmpty());
        // A copy that already has files of its own keeps them; the other copy's go.
        DraftMirror two; two.repository = "me/drafts"; two.folder = "drafts";
        two.drafts["A"].files["drafts/a.md"] = "1";
        two.drafts["B"].files["drafts/b.md"] = "2";
        two.moved("A", "B");
        QCOMPARE(two.drafts["B"].files.keys(), QStringList{"drafts/b.md"});
        QVERIFY(two.drafts.contains("A"));
    }
};
QTEST_MAIN(DraftSyncTest)
#include "draftsync_test.moc"
