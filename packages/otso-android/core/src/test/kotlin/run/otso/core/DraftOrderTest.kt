package run.otso.core

import org.junit.Assert.assertEquals
import org.junit.Test

class DraftOrderTest {
    private fun draft(id: String, title: String) = Draft(id = id, kind = PostKind.ARTICLE, title = title)
    /** Newest first, as the store loads them. */
    private val drafts = listOf(draft("1", "pears"), draft("2", "Apples"), draft("3", "Zucchini"), draft("4", "bananas"))
    private fun DraftOrder.ids(of: List<Draft> = drafts) = arrange(of).map { it.id }

    @Test fun newestFirstUntilAnotherOrderIsPicked() {
        assertEquals(listOf("1", "2", "3", "4"), DraftOrder().ids())
    }

    @Test fun titlesSortWithoutRegardToCase() {
        assertEquals(listOf("2", "4", "1", "3"), DraftOrder(DraftSort.ALPHABETICAL).ids())
    }

    @Test fun ownOrderPutsNewDraftsFirstAndForgetsDeletedOnes() {
        val order = DraftOrder().placing(listOf("3", "gone", "1"))
        assertEquals(DraftSort.CUSTOM, order.sort)
        assertEquals(listOf("2", "4", "3", "1"), order.ids())
    }

    @Test fun movingToTopStartsFromTheOrderShown() {
        val order = DraftOrder(DraftSort.ALPHABETICAL).movingToTop("1", drafts)
        assertEquals(listOf("1", "2", "4", "3"), order.ids())
        assertEquals(order, order.movingToTop("gone", drafts))
    }

    @Test fun ownOrderSurvivesPickingAnotherAndSaving() {
        val order = DraftOrder().placing(listOf("4", "3", "2", "1")).copy(sort = DraftSort.UPDATED)
        val read = OtsoJson.decodeFromString(DraftOrder.serializer(), OtsoJson.encodeToString(DraftOrder.serializer(), order))
        assertEquals(listOf("4", "3", "2", "1"), read.copy(sort = DraftSort.CUSTOM).ids())
    }
}
