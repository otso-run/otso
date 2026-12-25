package run.otso.core

import kotlinx.serialization.Serializable

/** How the list of drafts is ordered. Custom is this device's own order, set by dragging drafts by their handles. */
@Serializable
enum class DraftSort(val title: String) { UPDATED("Newest First"), ALPHABETICAL("Title, A to Z"), CUSTOM("Your Own Order") }

/** The order picked for the drafts list, and the draft IDs in the person's own order. As on the Light Phone, it stays on this device. */
@Serializable
data class DraftOrder(val sort: DraftSort = DraftSort.UPDATED, val ids: List<String> = emptyList()) {
    /** [drafts], which come newest first, in this order. */
    fun arrange(drafts: List<Draft>): List<Draft> = when (sort) {
        DraftSort.UPDATED -> drafts
        DraftSort.ALPHABETICAL -> drafts.map { it.displayTitle to it }
            .sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.first }).map { it.second }
        // Drafts not placed yet (new ones) go first, newest first; the rest keep their place.
        DraftSort.CUSTOM -> {
            val at = ids.withIndex().associate { (index, id) -> id to index }
            val (placed, new) = drafts.partition { it.id in at }
            new + placed.sortedBy { at.getValue(it.id) }
        }
    }

    /** Keeps [ids] as the person's own order and switches to it. */
    fun placing(ids: List<String>) = DraftOrder(DraftSort.CUSTOM, ids)

    /** Moves a draft to the top, starting from the order [drafts] show in now, and switches to the person's own order. */
    fun movingToTop(id: String, drafts: List<Draft>): DraftOrder {
        val shown = arrange(drafts).map { it.id }
        return if (id in shown) placing(listOf(id) + (shown - id)) else this
    }
}
