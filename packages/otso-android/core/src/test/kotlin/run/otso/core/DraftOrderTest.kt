package run.otso.core

import org.automerge.Document
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DraftOrderTest {
    private fun draft(id: String, title: String, position: Double? = null, modified: Long = 0, tags: String = "") =
        Draft(id = id, kind = PostKind.ARTICLE, title = title, position = position, modified = modified, tags = tags)
    /** Newest changes first, as the store loads them. */
    private val drafts = listOf(draft("1", "pears", 1000.0, 9), draft("2", "Apples", 4000.0, 8), draft("3", "Zucchini", 3000.0, 7), draft("4", "bananas", 2000.0, 6))
    private fun List<Draft>.ids(sort: DraftSort) = DraftOrder.arrange(this, sort).map { it.id }
    private fun List<Draft>.placing(changes: Map<String, Double>) = map { d -> changes[d.id]?.let { d.copy(position = it) } ?: d }
    private fun List<Draft>.move(id: String, above: String?, below: String?, now: Long = 5000) =
        placing(DraftOrder.moving(id, above, below, DraftOrder.places(this), now))

    @Test fun theThreeOrders() {
        assertEquals(listOf("1", "2", "3", "4"), drafts.ids(DraftSort.UPDATED))
        assertEquals(listOf("2", "4", "1", "3"), drafts.ids(DraftSort.ALPHABETICAL))
        assertEquals(listOf("2", "3", "4", "1"), drafts.ids(DraftSort.CUSTOM))
    }

    @Test fun movingChangesOneDraft() {
        assertEquals(mapOf("1" to 3500.0), DraftOrder.moving("1", "2", "3", DraftOrder.places(drafts)))
        assertEquals(listOf("2", "1", "3", "4"), drafts.move("1", "2", "3").ids(DraftSort.CUSTOM))
        assertEquals(listOf("3", "4", "1", "2"), drafts.move("2", "1", null).ids(DraftSort.CUSTOM))
        assertEquals(listOf("4", "2", "3", "1"), drafts.move("4", null, "2").ids(DraftSort.CUSTOM))
    }

    @Test fun aDraftMadeAfterAMoveToTheTopGoesFirst() {
        val moved = drafts.move("4", null, "2", now = 5000)
        assertEquals(listOf("5", "4", "2", "3", "1"), (moved + draft("5", "new", 5001.0)).ids(DraftSort.CUSTOM))
        assertTrue(DraftOrder.movingToTop("2", DraftOrder.places(drafts)).isEmpty())
        assertEquals(setOf("3"), DraftOrder.movingToTop("3", DraftOrder.places(drafts)).keys)
    }

    @Test fun movingInAFilteredListStaysBesideTheDraftAbove() {
        // Only 2 and 1 show; 4 goes between them, and lands right below 2, above the hidden 3.
        assertEquals(listOf("2", "4", "3", "1"), drafts.move("4", "2", "1").ids(DraftSort.CUSTOM))
    }

    @Test fun draftsAtTheSamePlaceAreSpreadApart() {
        val same = (1..6).map { draft("$it", "t", 1000.0) }
        assertEquals(listOf("1", "6", "2", "3", "4", "5"), same.move("6", "1", "2").ids(DraftSort.CUSTOM))
        val between = same + draft("0", "top", 2000.0) + draft("9", "end", 0.0)
        assertEquals(listOf("0", "1", "2", "5", "3", "4", "6", "9"), between.move("5", "2", "3").ids(DraftSort.CUSTOM))
    }

    @Test fun movingBetweenTheSameTwoManyTimesKeepsTheOrder() {
        var list = drafts
        var expected = drafts.ids(DraftSort.CUSTOM)
        repeat(200) {
            val id = expected[2]
            list = list.move(id, expected[0], expected[1])
            expected = listOf(expected[0], id, expected[1]) + expected.drop(3)
            assertEquals(expected, list.ids(DraftSort.CUSTOM))
        }
    }

    @Test fun anOrderKeptOnOneDeviceIsTakenOver() {
        // The phone's own list had 3, 1, 2. The other drafts keep their positions.
        val changes = DraftOrder.adopting(listOf("3", "gone", "1", "2"), DraftOrder.places(drafts))
        assertEquals(mapOf("3" to 4000.0, "1" to 3000.0, "2" to 1000.0), changes)
        assertEquals(listOf("3", "1", "4", "2"), drafts.placing(changes).ids(DraftSort.CUSTOM))
        val same = (1..3).map { draft("$it", "t", 1000.0) }
        assertEquals(listOf("3", "1", "2"), same.placing(DraftOrder.adopting(listOf("3", "1", "2"), DraftOrder.places(same))).ids(DraftSort.CUSTOM))
    }

    @Test fun aMoveIsNotAnEditAndReachesTheDocument() {
        val doc = Document()
        val id = "11111111-0000-4000-8000-000000000001"
        val draft = Draft(id = id, kind = PostKind.NOTE, content = "Hello")
        DraftDocs.write(doc, draft, 1000)
        assertEquals(1000.0, DraftDocs.read(doc, id)!!.position!!, 0.0)
        assertFalse(DraftDocs.write(doc, DraftDocs.read(doc, id)!!, 2000))
        assertTrue(DraftDocs.write(doc, draft.copy(position = 1500.5), 3000))
        val read = DraftDocs.read(doc, id)!!
        assertEquals(1500.5, read.position!!, 0.0)
        assertEquals(1000L, read.modified)
        DraftDocs.place(doc, 7.0)
        assertEquals(7.0, DraftDocs.read(doc, id, draft)!!.position!!, 0.0)
        // A copy from before positions were kept doesn't clear it.
        assertFalse(DraftDocs.write(doc, draft, 4000))
    }

    @Test fun twoDevicesMovingDifferentDraftsBothKeepTheirMove() {
        val a = Document(); val b = Document()
        val id = "11111111-0000-4000-8000-000000000001"
        DraftDocs.write(a, Draft(id = id, kind = PostKind.NOTE, content = "One"), 1000)
        b.merge(a)
        // One device types while the other moves the draft.
        DraftDocs.write(a, DraftDocs.read(a, id)!!.copy(content = "One two"), 2000)
        DraftDocs.place(b, 9000.0)
        a.merge(b); b.merge(a)
        for (doc in listOf(a, b)) {
            assertEquals("One two", DraftDocs.read(doc, id)!!.content)
            assertEquals(9000.0, DraftDocs.read(doc, id)!!.position!!, 0.0)
        }
    }

    @Test fun filteringByTagsNeedsEveryPickedTag() {
        val tagged = listOf(draft("1", "a", tags = "Web, food"), draft("2", "b", tags = "web"), draft("3", "c"))
        assertEquals(listOf("1", "2"), tagged.filter { Tags.matches(it.tagList, setOf("web")) }.map { it.id })
        assertEquals(listOf("1"), tagged.filter { Tags.matches(it.tagList, setOf("web", "Food")) }.map { it.id })
        assertEquals(3, tagged.count { Tags.matches(it.tagList, emptySet()) })
        assertEquals(setOf("web"), Tags.active(setOf("web", "gone"), tagged.flatMap { it.tagList }))
    }

    @Test fun positionSurvivesSaving() {
        val read = OtsoJson.decodeFromString(Draft.serializer(), OtsoJson.encodeToString(Draft.serializer(), drafts[0]))
        assertEquals(1000.0, read.position!!, 0.0)
    }
}
