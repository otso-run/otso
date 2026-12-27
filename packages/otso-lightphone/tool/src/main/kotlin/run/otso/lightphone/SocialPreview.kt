package run.otso.lightphone

/** The short forms the review before posting uses. */
object SocialPreview {
    /** A link shown short, as a tag: the site and the start of the path. */
    fun tag(link: String): String {
        val bare = link.removePrefix("https://").removePrefix("http://").trimEnd('/')
        return if (bare.length <= 28) bare else bare.take(27) + "…"
    }
}
