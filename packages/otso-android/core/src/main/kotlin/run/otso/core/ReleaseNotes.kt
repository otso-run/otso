package run.otso.core

/** What changed in one version of an app, from its release-notes.md. The iOS app and the reMarkable read the same format. */
data class ReleaseNotes(val version: String, val items: List<String>) {
    companion object {
        /** Versions are `##` headings, newest first, each with a `-` list. Other text is for people reading the file. */
        fun parse(markdown: String): List<ReleaseNotes> {
            val versions = mutableListOf<Pair<String, MutableList<String>>>()
            var inItem = false
            for (line in markdown.lines()) {
                val text = line.trim()
                val items = versions.lastOrNull()?.second
                when {
                    text.startsWith("## ") -> { versions += text.drop(3).trim() to mutableListOf(); inItem = false }
                    text.startsWith("- ") && items != null -> { items += text.drop(2).trim(); inItem = true }
                    text.isEmpty() -> inItem = false
                    // An item can wrap onto more lines.
                    inItem && items != null -> items[items.lastIndex] += " $text"
                }
            }
            return versions.map { (version, items) -> ReleaseNotes(version, items) }
        }

        /**
         * What to show when [current] is opened: nothing if its notes were [seen], otherwise its notes and those of any
         * versions skipped since the one last seen. Only its own when nothing was seen before, as after installing.
         */
        fun unseen(notes: List<ReleaseNotes>, current: String, seen: String?): List<ReleaseNotes> {
            val from = notes.indexOfFirst { it.version == current }
            if (from < 0 || seen == current) return emptyList()
            val until = notes.indexOfFirst { it.version == seen }
            return notes.subList(from, if (until > from) until else from + 1).filter { it.items.isNotEmpty() }
        }
    }
}
