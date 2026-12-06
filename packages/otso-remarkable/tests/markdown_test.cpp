#include "markdown.h"
#include <QTest>

// The editor's list edits. Each returns {text, start, end}; `|` marks the cursor in these cases.
class MarkdownTest : public QObject {
    Q_OBJECT
    static QString show(const QVariantMap &r) {
        QString t = r["text"].toString();
        return t.insert(r["start"].toInt(), '|');
    }
    static std::pair<QString, int> at(QString s) { const int p = int(s.indexOf('|')); s.remove(p, 1); return {s, p}; }
private slots:
    void checklistAddsAndRemoves() {
        auto [t, p] = at("buy |milk");
        const auto r = MarkdownStyle::task(t, p, p);
        QCOMPARE(show(r), QString("- [ ] buy |milk"));
        const auto back = MarkdownStyle::task(r["text"].toString(), r["start"].toInt(), r["start"].toInt());
        QCOMPARE(show(back), QString("buy |milk"));
        auto [t2, p2] = at("- eggs|");
        QCOMPARE(show(MarkdownStyle::task(t2, p2, p2)), QString("- [ ] eggs|"));
    }
    void orderedChecklist() {
        auto [t, p] = at("milk|\neggs");
        const auto r = MarkdownStyle::task(t, 0, int(t.size()), true);
        QCOMPARE(r["text"].toString(), QString("1. [ ] milk\n2. [ ] eggs"));
        auto [t2, p2] = at("1. [x] milk|");
        QCOMPARE(show(MarkdownStyle::newline(t2, p2)), QString("1. [x] milk\n2. [ ] |"));
        QCOMPARE(MarkdownStyle::toggleTask("1. [ ] milk", 4)["text"].toString(), QString("1. [x] milk"));
        // switching a plain checklist to an ordered one
        QCOMPARE(MarkdownStyle::task("- [ ] a", 0, 0, true)["text"].toString(), QString("1. [ ] a"));
    }
    void returnContinuesLists() {
        auto [t, p] = at("- [x] milk|");
        QCOMPARE(show(MarkdownStyle::newline(t, p)), QString("- [x] milk\n- [ ] |"));
        auto [t2, p2] = at("- a|");
        QCOMPARE(show(MarkdownStyle::newline(t2, p2)), QString("- a\n- |"));
        auto [t3, p3] = at("> q|");
        QCOMPARE(show(MarkdownStyle::newline(t3, p3)), QString("> q\n> |"));
        auto [t4, p4] = at("plain|");
        QVERIFY(MarkdownStyle::newline(t4, p4).isEmpty());
    }
    void returnOnEmptyItemEndsList() {
        auto [t, p] = at("- [ ] milk\n- [ ] |");
        QCOMPARE(show(MarkdownStyle::newline(t, p)), QString("- [ ] milk\n|"));
    }
    void returnRenumbers() {
        auto [t, p] = at("1. a|\n2. b\n3. c");
        QCOMPARE(show(MarkdownStyle::newline(t, p)), QString("1. a\n2. |\n3. b\n4. c"));
    }
    void tapTogglesBox() {
        const QString t = "- [ ] milk\n- [x] eggs";
        QCOMPARE(MarkdownStyle::toggleTask(t, 3)["text"].toString(), QString("- [x] milk\n- [x] eggs"));
        QCOMPARE(MarkdownStyle::toggleTask(t, 13)["text"].toString(), QString("- [ ] milk\n- [ ] eggs"));
        QVERIFY(MarkdownStyle::toggleTask(t, 8).isEmpty());   // on the words: no toggle
        QVERIFY(MarkdownStyle::toggleTask("- [ ] ", 6).isEmpty());   // after a blank item: no toggle
        QVERIFY(MarkdownStyle::toggleTask("- [ ] milk", 0).isEmpty());   // on the dash: no toggle
    }
    void tabIndentsAndRenumbers() {
        auto [t, p] = at("1. a\n2. b|\n3. c");
        const auto r = MarkdownStyle::indent(t, p, p, 1);
        QCOMPARE(show(r), QString("1. a\n    1. b|\n2. c"));
        const auto back = MarkdownStyle::indent(r["text"].toString(), r["start"].toInt(), r["start"].toInt(), -1);
        QCOMPARE(show(back), QString("1. a\n2. b|\n3. c"));
        auto [t2, p2] = at("not a |list");
        QVERIFY(MarkdownStyle::indent(t2, p2, p2, 1).isEmpty());
        auto [t3, p3] = at("- [ ] x|");
        QCOMPARE(show(MarkdownStyle::indent(t3, p3, p3, 1)), QString("    - [ ] x|"));
    }
    void renumberKeepsCursor() {
        int s = 14, e = 14;   // after "b" on the third line
        const QString out = MarkdownStyle::renumber("1. a\n5. x\n9. b", &s, &e);
        QCOMPARE(out, QString("1. a\n2. x\n3. b"));
        QCOMPARE(s, 14);
    }
    void moveLines() {
        auto mv = [](const QString &t, int s, int e, int d) { return MarkdownStyle::moveLines(t, s, e, d)["text"].toString(); };
        // Plain lines swap one at a time.
        QCOMPARE(mv("one\ntwo\nthree", 5, 5, -1), QString("two\none\nthree"));
        QCOMPARE(mv("one\ntwo\nthree", 0, 0, 1), QString("two\none\nthree"));
        QVERIFY(MarkdownStyle::moveLines("one\ntwo", 0, 0, -1).isEmpty());   // already at the top
        // A list item takes its nested items with it, past the whole neighbouring item.
        const QString t = "- a\n    - a1\n- b\n    - b1\n    - b2";
        QCOMPARE(mv(t, 0, 0, 1), QString("- b\n    - b1\n    - b2\n- a\n    - a1"));
        QCOMPARE(mv(t, 13, 13, -1), QString("- b\n    - b1\n    - b2\n- a\n    - a1"));
        // Numbers follow the move, and the cursor stays on the moved line.
        const auto r = MarkdownStyle::moveLines("1. a\n2. b", 6, 6, -1);
        QCOMPARE(r["text"].toString(), QString("1. b\n2. a"));
        QCOMPARE(r["start"].toInt(), 1);
    }
};

QTEST_GUILESS_MAIN(MarkdownTest)
#include "markdown_test.moc"
