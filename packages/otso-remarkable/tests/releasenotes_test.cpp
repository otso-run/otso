#include "releasenotes.h"
#include <QTest>

class ReleaseNotesTest : public QObject {
    Q_OBJECT
    const QList<ReleaseNotes> notes = ReleaseNotes::parse(
        "# Release notes\n\nSome words for people reading the file.\n\n## 0.3.0\n\n- Third,\n  on two lines.\n- Another.\n\n"
        "## 0.2.0\n- Second.\n\n## 0.1.0\n- First.\n");
    QStringList shown(const QString &current, const QString &seen) const {
        QStringList out;
        for (const ReleaseNotes &n : ReleaseNotes::unseen(notes, current, seen)) out << n.version;
        return out;
    }
private slots:
    void readsVersionsAndTheirItems() {
        QCOMPARE(notes.size(), 3);
        QCOMPARE(notes[0].version, "0.3.0");
        QCOMPARE(notes[0].items, QStringList({"Third, on two lines.", "Another."}));
        QCOMPARE(notes[1].items, QStringList({"Second."}));
    }
    void showsEachVersionOnce() {
        QCOMPARE(shown("0.3.0", ""), QStringList({"0.3.0"}));
        QCOMPARE(shown("0.3.0", "0.2.0"), QStringList({"0.3.0"}));
        QCOMPARE(shown("0.3.0", "0.3.0"), QStringList());
    }
    void includesSkippedVersions() { QCOMPARE(shown("0.3.0", "0.1.0"), QStringList({"0.3.0", "0.2.0"})); }
    void showsOnlyItsOwnNotesAfterGoingBackOrFromAnUnknownVersion() {
        QCOMPARE(shown("0.2.0", "0.3.0"), QStringList({"0.2.0"}));
        QCOMPARE(shown("0.3.0", "0.0.9"), QStringList({"0.3.0"}));
    }
    void showsNothingForAVersionWithoutNotes() { QCOMPARE(shown("0.4.0", "0.3.0"), QStringList()); }
};
QTEST_GUILESS_MAIN(ReleaseNotesTest)
#include "releasenotes_test.moc"
