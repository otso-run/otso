package run.otso.core

import kotlinx.serialization.Serializable

/** How a list of drafts is ordered. Each device picks its own; the person's own order itself is the same on every device. */
@Serializable
enum class DraftSort(val title: String) { UPDATED("Newest First"), ALPHABETICAL("Title, A to Z"), CUSTOM("Your Own Order") }

/**
 * The person's own order of drafts. Each draft has a position, a number of milliseconds, and the highest goes first. It
 * starts as the time the draft was made, so new drafts come first, and moving a draft gives it a position between its
 * new neighbors. Only the moved draft's document changes, so devices moving different drafts at once both keep their
 * move. The iOS app's `DraftOrder.swift` and the reMarkable's `draftorder.cpp` do the same.
 */
object DraftOrder {
    data class Place(val id: String, val position: Double)

    private const val STEP = 1_000.0
    /** Neighbors closer than this have no safe room between them: the drafts around are spread out too. */
    private const val CLOSE = 0.01

    /** [places] top first. Drafts at the same position keep one order everywhere, by id. */
    fun sorted(places: List<Place>): List<Place> = places.sortedWith(compareByDescending<Place> { it.position }.thenBy { it.id.uppercase() })

    /**
     * The new positions that put draft [id] right below [above], or right above [below] when there is nothing above it.
     * The two are its neighbors as the list shows them, which may leave drafts out (a filter or a search). Nearly always
     * one position; more when drafts sit too close together to fit one between.
     */
    fun moving(id: String, above: String?, below: String?, places: List<Place>, now: Long = System.currentTimeMillis()): Map<String, Double> {
        val rest = sorted(places).filter { it.id != id }
        val at = rest.indexOfFirst { it.id == above }.takeIf { it >= 0 }?.plus(1) ?: rest.indexOfFirst { it.id == below }
        if (at < 0) return emptyMap()
        val up = rest.getOrNull(at - 1)?.position
        val down = rest.getOrNull(at)?.position
        return when {
            up == null -> mapOf(id to maxOf(now.toDouble(), down!! + 1))
            down == null -> mapOf(id to up - STEP)
            up - down > CLOSE -> mapOf(id to (up + down) / 2)
            else -> spread(id, at, rest)
        }
    }

    fun movingToTop(id: String, places: List<Place>, now: Long = System.currentTimeMillis()): Map<String, Double> {
        val first = sorted(places).firstOrNull() ?: return emptyMap()
        return if (first.id == id) emptyMap() else moving(id, null, first.id, places, now)
    }

    /** Takes in drafts around place [at] until there is room for all of them, then spaces them evenly. */
    private fun spread(id: String, at: Int, rest: List<Place>): Map<String, Double> {
        var from = at
        var to = at
        while (true) {
            if (from > 0) from--
            if (to < rest.size) to++
            val ids = rest.subList(from, at).map { it.id } + id + rest.subList(at, to).map { it.id }
            val up = rest.getOrNull(from - 1)?.position
            val down = rest.getOrNull(to)?.position
            val bottom = down ?: ((up ?: rest.first().position) - STEP * (ids.size + 1))
            val top = up ?: maxOf(rest.first().position, bottom + STEP * (ids.size + 1))
            val step = (top - bottom) / (ids.size + 1)
            if (step >= 1) return ids.withIndex().associate { (i, each) -> each to top - step * (i + 1) }
        }
    }

    /**
     * The new positions that put the drafts of [ids], an order kept on one device until now, in that order. They share
     * out the positions those drafts have already, so drafts the order doesn't know (newer ones) keep their place.
     */
    fun adopting(ids: List<String>, places: List<Place>): Map<String, Double> {
        val byId = places.associateBy { it.id }
        val known = ids.distinct().mapNotNull(byId::get)
        val changes = mutableMapOf<String, Double>()
        var last = Double.MAX_VALUE
        for ((place, free) in known.zip(known.map { it.position }.sortedDescending())) {
            last = if (free < last) free else last - 1
            if (place.position != last) changes[place.id] = last
        }
        return changes
    }

    /** [drafts], which come newest changes first, in the order [sort] picks. */
    fun arrange(drafts: List<Draft>, sort: DraftSort): List<Draft> = when (sort) {
        DraftSort.UPDATED -> drafts
        DraftSort.ALPHABETICAL -> drafts.map { it.displayTitle to it }
            .sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.first }).map { it.second }
        DraftSort.CUSTOM -> {
            val byId = drafts.associateBy { it.id }
            sorted(places(drafts)).mapNotNull { byId[it.id] }
        }
    }

    fun places(drafts: List<Draft>): List<Place> = drafts.map { Place(it.id, it.place) }
}
