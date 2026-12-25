#include "draftdoc.h"
#include "draftorder.h"
#include <QtTest>

// The same cases as the Android app's DraftOrderTest and the iOS app's DraftOrderTests.
class DraftOrderTest : public QObject {
    Q_OBJECT
    using Sort = DraftOrder::Sort;
    static Draft draft(const QString &id, const QString &title, std::optional<double> position = {}, qint64 modified = 0, const QString &tags = {}) {
        Draft d(PostKind::Article);
        d.id = id;
        d.title = title;
        d.position = position;
        d.modified = QDateTime::fromMSecsSinceEpoch(modified, QTimeZone::UTC);
        d.tags = tags;
        return d;
    }
    // Newest changes first, as the store loads them.
    static QList<Draft> drafts() { return {draft("1", "pears", 1000, 9), draft("2", "Apples", 4000, 8), draft("3", "Zucchini", 3000, 7), draft("4", "bananas", 2000, 6)}; }
    static QString ids(const QList<Draft> &list, Sort sort = Sort::Custom) {
        QString out;
        for (const Draft &d : DraftOrder::arrange(list, sort)) out += d.id;
        return out;
    }
    static QList<Draft> move(QList<Draft> list, const QString &id, const QString &above, const QString &below, qint64 now = 5000) {
        const auto changes = DraftOrder::moving(id, above, below, DraftOrder::places(list), now);
        for (Draft &d : list) if (changes.contains(d.id)) d.position = changes[d.id];
        return list;
    }
private slots:
    void theThreeOrders() {
        QCOMPARE(ids(drafts(), Sort::Updated), QString("1234"));
        QCOMPARE(ids(drafts(), Sort::Alphabetical), QString("2413"));
        QCOMPARE(ids(drafts()), QString("2341"));
        for (Sort s : {Sort::Updated, Sort::Alphabetical, Sort::Custom}) QCOMPARE(DraftOrder::sortFromKey(DraftOrder::key(s)), s);
    }

    void movingChangesOneDraft() {
        QCOMPARE(DraftOrder::moving("1", "2", "3", DraftOrder::places(drafts()), 5000), (QMap<QString, double>{{"1", 3500}}));
        QCOMPARE(ids(move(drafts(), "1", "2", "3")), QString("2134"));
        QCOMPARE(ids(move(drafts(), "2", "1", "")), QString("3412"));
        QCOMPARE(ids(move(drafts(), "4", "", "2")), QString("4231"));
        QVERIFY(DraftOrder::moving("4", "gone", "", DraftOrder::places(drafts()), 5000).isEmpty());
    }

    void aDraftMadeAfterAMoveToTheTopGoesFirst() {
        const QList<Draft> moved = move(drafts(), "4", "", "2");
        QCOMPARE(ids(moved + QList<Draft>{draft("5", "new", 5001)}), QString("54231"));
        QVERIFY(DraftOrder::movingToTop("2", DraftOrder::places(drafts()), 5000).isEmpty());
        QCOMPARE(DraftOrder::movingToTop("3", DraftOrder::places(drafts()), 5000).keys(), QStringList{"3"});
    }

    void movingInAFilteredListStaysBesideTheDraftAbove() {
        QCOMPARE(ids(move(drafts(), "4", "2", "1")), QString("2431"));
    }

    void draftsAtTheSamePlaceAreSpreadApart() {
        QList<Draft> same;
        for (int i = 1; i <= 6; ++i) same << draft(QString::number(i), "t", 1000);
        QCOMPARE(ids(move(same, "6", "1", "2")), QString("162345"));
        const QList<Draft> between = same + QList<Draft>{draft("0", "top", 2000), draft("9", "end", 0)};
        QCOMPARE(ids(move(between, "5", "2", "3")), QString("01253469"));
    }

    void movingBetweenTheSameTwoManyTimesKeepsTheOrder() {
        QList<Draft> list = drafts();
        QString expected = ids(list);
        for (int i = 0; i < 200; ++i) {
            const QChar id = expected[2];
            list = move(list, id, expected.at(0), expected.at(1));
            expected = QString(expected[0]) + id + expected[1] + expected.mid(3);
            QCOMPARE(ids(list), expected);
        }
    }

    void aMoveIsNotAnEditAndReachesTheDocument() {
        DraftDoc doc;
        Draft d = draft("11111111-0000-4000-8000-000000000001", "Hello");
        QVERIFY(doc.write(d, 1000));
        QCOMPARE(*doc.read(d.id)->position, 1000.0);
        QVERIFY(!doc.write(*doc.read(d.id), 2000));
        Draft moved = d;
        moved.position = 1796498008123.0626;
        QVERIFY(!DraftDocs::same(moved, d));
        QCOMPARE(DraftDocs::fingerprint(moved), DraftDocs::fingerprint(d));
        QVERIFY(doc.write(moved, 3000));
        const Draft back = *doc.read(d.id, &d);
        QVERIFY(back.position == moved.position);
        QCOMPARE(doc.modified(), qint64(1000));
        QVERIFY(!doc.write(back, 4000));
        QVERIFY(!doc.write(d, 5000));   // a copy with no position doesn't clear it
        // The tablet's own file keeps it exactly.
        QVERIFY(Draft::fromJson(QJsonDocument::fromJson(QJsonDocument(back.toJson()).toJson()).object()).position == moved.position);
    }

    void tags() {
        QCOMPARE(Tags::add("#New, web", "Web, food"), QString("Web, food, New"));
        QCOMPARE(Tags::remove("FOOD", "Web, food"), QString("Web"));
        QCOMPARE(Tags::ranked({"web", "food", "Food", "https://example.com/ann"}), (QStringList{"food", "web"}));
        QVERIFY(Tags::matches("Web, food", {"web", "Food"}));
        QVERIFY(!Tags::matches("web", {"web", "food"}));
        QVERIFY(Tags::matches("", {}));
        QCOMPARE(Tags::active({"web", "gone"}, {"Web", "food"}), QStringList{"web"});
    }
};
QTEST_GUILESS_MAIN(DraftOrderTest)
#include "draftorder_test.moc"
