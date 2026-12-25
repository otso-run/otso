package run.otso.core

/** Tag lists as the composer and share sheet edit them. */
object Tags {
    fun add(tags: String, value: String): String {
        val list = Draft(kind = PostKind.NOTE, tags = tags).tagList.toMutableList()
        for (part in value.split(',')) {
            val tag = part.trim().replace("#", "")
            if (tag.isNotEmpty() && list.none { it.equals(tag, ignoreCase = true) }) list += tag
        }
        return list.joinToString(", ")
    }

    fun remove(tags: String, tag: String): String = Draft(kind = PostKind.NOTE, tags = tags).tagList.filter { it != tag }.joinToString(", ")

    /** Tags used on the site, most used first, from posts and drafts. Person tags, which are URLs, are left out. */
    fun used(posts: List<Post>, drafts: List<Draft>): List<String> = ranked(posts.flatMap { it.categories } + drafts.flatMap { it.tags.split(',') })

    /** Each of [all] once, in the case it first came in, most used first. */
    fun ranked(all: List<String>): List<String> {
        val counts = mutableMapOf<String, Int>()
        val names = mutableMapOf<String, String>()
        for (raw in all) {
            val tag = raw.trim()
            if (tag.isEmpty() || tag.startsWith("http")) continue
            val key = tag.lowercase()
            counts[key] = (counts[key] ?: 0) + 1
            names.putIfAbsent(key, tag)
        }
        return counts.entries.sortedWith(compareByDescending<Map.Entry<String, Int>> { it.value }.thenBy { it.key }).mapNotNull { names[it.key] }
    }

    /** The tags picked in a drafts filter that some draft still has: a tag that is gone everywhere no longer hides anything. */
    fun active(picked: Set<String>, all: List<String>): Set<String> {
        val known = all.map { it.lowercase() }.toSet()
        return picked.filter { it.lowercase() in known }.toSet()
    }

    /** Whether a draft with these [tags] has every one of the [picked] ones, in any case. */
    fun matches(tags: List<String>, picked: Set<String>): Boolean {
        val own = tags.map { it.lowercase() }
        return picked.all { it.lowercase() in own }
    }

    /** Page tags first, then the site's own, filtered by what is being typed. */
    fun suggestions(input: String, current: String, page: List<String>, known: List<String>, limit: Int = 12): List<String> {
        val query = input.trim().lowercase()
        val used = Draft(kind = PostKind.NOTE, tags = current).tagList.map { it.lowercase() }.toSet()
        val seen = mutableSetOf<String>()
        return (page + known).filter { tag ->
            val key = tag.lowercase()
            key !in used && seen.add(key) && (query.isEmpty() || key.startsWith(query) || key.contains(" $query"))
        }.take(limit)
    }
}
