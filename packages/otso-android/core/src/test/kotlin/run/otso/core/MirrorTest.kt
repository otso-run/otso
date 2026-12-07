package run.otso.core

import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MirrorTest {
    private fun note(content: String, title: String = "") = Draft(id = "ABCDEF12-0000-0000-0000-000000000000", kind = PostKind.NOTE, content = content, title = title)

    @Test fun markdownHasQuotedFrontMatterAndBody() {
        val draft = note("Hello \"world\"\nSecond line", "A: title").copy(tags = "one, two", fields = mapOf("p3k-content-type" to "text/markdown", "empty" to ""))
        assertEquals("---\ntype: note\ntitle: \"A: title\"\ntags: [\"one\", \"two\"]\nfields:\n  \"p3k-content-type\": \"text/markdown\"\n---\n\nHello \"world\"\nSecond line\n",
            DraftExport.markdown(draft))
    }

    @Test fun pathsUseTitleOrKindAndShortId() {
        val draft = note("Body text that would otherwise rename the file")
        assertEquals("drafts/note-abcdef12.md", DraftExport.paths(draft, "drafts").markdown)
        assertEquals("cafe-notes-part-2-abcdef12.md", DraftExport.paths(draft.copy(title = "Café Notes, Part 2!"), "").markdown)
        assertEquals("a/b", DraftMirror.normalize("/a//b/../ "))
    }

    @Test fun planWritesNewDraftThenNothingUntilItChanges() {
        var draft = note("First").copy(attachments = listOf(Attachment(data = byteArrayOf(1, 2), filename = "photo.JPG", mimeType = "image/jpeg")))
        var mirror = DraftMirror.create("me/drafts", "drafts")
        val steps = mirror.plan(listOf(draft))
        assertEquals(1, steps.size)
        assertEquals("drafts/note-abcdef12.md", steps[0].writes.last().first)
        assertTrue(steps[0].writes[0].first.startsWith("drafts/media/abcdef12-") && steps[0].writes[0].first.endsWith(".jpg"))
        for ((path, _) in steps[0].writes) mirror = mirror.wrote(path, "sha-$path", draft.id)
        mirror = mirror.finished(steps[0])
        assertTrue(mirror.plan(listOf(draft)).isEmpty())
        draft = draft.copy(content = "Second")
        val edit = mirror.plan(listOf(draft))
        assertEquals(listOf("drafts/note-abcdef12.md"), edit[0].writes.map { it.first })
        assertEquals(0, edit[0].removals.size)
    }

    @Test fun renameAndDeleteRemoveOldFiles() {
        var draft = note("Words")
        var mirror = DraftMirror.create("me/drafts", "")
        for (step in mirror.plan(listOf(draft))) {
            for ((path, _) in step.writes) mirror = mirror.wrote(path, "old", draft.id)
            mirror = mirror.finished(step)
        }
        draft = draft.copy(title = "Now titled")
        val rename = mirror.plan(listOf(draft))
        assertEquals(listOf("now-titled-abcdef12.md"), rename[0].writes.map { it.first })
        assertEquals(listOf("note-abcdef12.md"), rename[0].removals.map { it.first })
        val gone = mirror.plan(emptyList())
        assertEquals(1, gone.size)
        assertTrue(gone[0].removesDraft)
        assertEquals(listOf("old"), gone[0].removals.map { it.second })
        assertTrue(mirror.finished(gone[0]).drafts.isEmpty())
    }

    @Test fun repositoryRequiresPushPermission() {
        val writable = obj("full_name" to JsonPrimitive("me/a"), "private" to JsonPrimitive(false), "permissions" to obj("push" to JsonPrimitive(true)))
        val readOnly = obj("full_name" to JsonPrimitive("me/b"), "private" to JsonPrimitive(true), "permissions" to obj("push" to JsonPrimitive(false)))
        assertEquals(GitHubRepository("me/a", false), GitHubRepository.fromApi(writable))
        assertNull(GitHubRepository.fromApi(readOnly))
    }

    @Test fun deviceFlowWaitsForApproval() {
        var polls = 0
        val flow = GitHubDeviceFlow(Transport { req ->
            if (req.url.endsWith("/device/code")) ok(req, """{"device_code":"d","user_code":"ABCD-1234","verification_uri":"https://github.com/login/device","interval":0,"expires_in":900}""")
            else if (++polls < 2) ok(req, """{"error":"authorization_pending"}""") else ok(req, """{"access_token":"gho_x","token_type":"bearer"}""")
        })
        val code = blocking { flow.start("client") }
        assertEquals("ABCD-1234", code.userCode)
        assertEquals("gho_x", blocking { flow.token("client", code.copy(interval = 0)) })
    }

    // Two-way sync

    private fun pushed(mirror: DraftMirror, drafts: List<Draft>, now: Long = 0): DraftMirror {
        var m = mirror
        for (step in m.plan(drafts)) {
            for ((path, data) in step.writes) m = m.wrote(path, "sha-" + DraftExport.digest(String(data)).take(8), step.id)
            m = m.finished(step, now)
        }
        return m
    }

    @Test fun parseReadsWhatMarkdownWrites() {
        val draft = note("Body with \"quotes\"\n\nand a paragraph", "Trip: day 1").copy(
            tags = "one, two", syndication = listOf("https://example.com/bsky"), published = "2026-12-01T10:00:00Z", remoteDraft = true,
            fields = mapOf("p3k-content-type" to "text/markdown"), editURL = "https://example.com/post/1", accountURL = "https://example.com/",
            legs = listOf(Leg(transitType = "train", origin = "A", destination = "B")),
            attachments = listOf(Attachment(data = byteArrayOf(1), filename = "x.png", mimeType = "image/png", alt = "A \"view\"")))
        val parsed = DraftExport.parse(DraftExport.markdown(draft), id = draft.id)!!
        val back = parsed.draft.copy(modified = draft.modified, attachments = parsed.draft.attachments.mapIndexed { i, a -> a.copy(id = draft.attachments[i].id, data = draft.attachments[i].data) })
        assertEquals(DraftExport.markdown(draft), DraftExport.markdown(back))
        assertEquals(listOf(DraftExport.paths(draft, "").attachments[0]), parsed.files)
        assertEquals("A \"view\"", parsed.draft.attachments[0].alt)
        assertEquals("Body with \"quotes\"\n\nand a paragraph", parsed.draft.content)
        assertNull(DraftExport.parse("no front matter"))
    }

    @Test fun parseReadsTheTabletsFiles() {
        // As the reMarkable app writes it: dated name, a kind this app may not know, Windows line endings.
        val file = "---\r\ntype: note\r\ntitle: \"Groceries\"\r\ntags: [\"list\"]\r\n---\r\n\r\n- eggs\r\n- milk\r\n"
        val parsed = DraftExport.parse(file)!!
        assertEquals("Groceries", parsed.draft.title)
        assertEquals("list", parsed.draft.tags)
        assertEquals("- eggs\n- milk", parsed.draft.content)
        assertEquals(PostKind.NOTE, DraftExport.parse("---\ntype: checklist\n---\n")!!.draft.kind)
    }

    @Test fun anIncompleteListingRemovesNothing() {
        val a = note("A", "Alpha")
        val mirror = pushed(DraftMirror.create("me/drafts", "drafts"), listOf(a))
        val later = System.currentTimeMillis() + 600_000
        assertEquals(listOf(a.id), mirror.reconcile(emptyMap(), listOf(a), now = later).deletions)
        assertTrue(mirror.reconcile(emptyMap(), listOf(a), complete = false, now = later).deletions.isEmpty())
    }

    @Test fun importedDraftKeepsTheFilesName() {
        val id = DraftExport.idImporting("drafts/groceries-1a2b3c4d.md")
        assertTrue(id.startsWith("1A2B3C4D-"))
        val draft = Draft(id = id, kind = PostKind.NOTE, title = "Groceries")
        assertEquals("drafts/groceries-1a2b3c4d.md", DraftExport.paths(draft, "drafts").markdown)
        assertEquals(36, DraftExport.idImporting("drafts/2026-12-06-from-tablet.md").length)
    }

    @Test fun anEditWithoutABaselineSendsEverything() {
        val value = Payload.update(Draft(kind = PostKind.NOTE, content = "Hello", editURL = "https://example.com/1"))
        assertEquals(setOf("content"), value["replace"].obj!!.keys)
        assertEquals(listOf("category", "name"), value["delete"]!!.jsonArray.map { it.jsonPrimitive.content })
    }

    @Test fun parseTakesEmptyFrontMatter() {
        assertEquals("Body", DraftExport.parse("---\n---\nBody")!!.draft.content)
        assertEquals("", DraftExport.parse("---\n---")!!.draft.content)
    }

    @Test fun reconcileFindsNewChangedConflictingAndDeletedFiles() {
        val a = note("A", "Alpha").copy(id = "AAAAAAAA-0000-0000-0000-000000000000")
        val b = note("B", "Beta").copy(id = "BBBBBBBB-0000-0000-0000-000000000000")
        val c = note("C", "Gamma").copy(id = "CCCCCCCC-0000-0000-0000-000000000000")
        val d = note("D", "Delta").copy(id = "DDDDDDDD-0000-0000-0000-000000000000")
        val mirror = pushed(DraftMirror.create("me/drafts", "drafts"), listOf(a, b, c, d))
        val sha = { x: Draft -> mirror.drafts[x.id]!!.files[mirror.pathsFor(x).markdown]!! }
        val remote = mapOf(
            mirror.pathsFor(a).markdown to sha(a),          // unchanged
            mirror.pathsFor(b).markdown to "changed-there", // changed elsewhere only
            mirror.pathsFor(c).markdown to "changed-there", // changed in both places
            "drafts/2026-12-06-from-tablet-12345678.md" to "new",
        )                                                   // d: removed elsewhere
        val here = listOf(a, b, c.copy(content = "C edited here"), d)
        val pull = mirror.reconcile(remote, here, now = 10 * 60_000)
        assertEquals(listOf("drafts/2026-12-06-from-tablet-12345678.md"), pull.imports)
        assertEquals(mapOf(b.id to mirror.pathsFor(b).markdown), pull.updates)
        assertEquals(listOf(mirror.pathsFor(c).markdown), pull.conflicts)
        assertEquals(listOf(d.id), pull.deletions)
        assertTrue(pull.forget.isEmpty())
        // Just written, so maybe not listed yet: left alone.
        assertTrue(mirror.reconcile(remote, here, now = 1000).deletions.isEmpty())
        // Removed elsewhere but edited here: written again.
        val edited = listOf(a, b, c, d.copy(content = "D edited"))
        assertEquals(listOf(d.id), mirror.reconcile(remote, edited, now = 10 * 60_000).forget)
        assertEquals(1, mirror.forgetting(listOf(d.id)).plan(edited).count { it.id == d.id })
    }

    @Test fun draftReadFromRepositoryKeepsItsFilesAndIsNotSentBack() {
        val file = "---\ntype: photo\ntitle: \"From the tablet\"\nattachments:\n  - file: \"media/12345678-abcdabcd.png\"\n    type: \"image/png\"\n---\n\nHello\n"
        val parsed = DraftExport.parse(file)!!
        val draft = parsed.draft.copy(attachments = parsed.draft.attachments.map { it.copy(data = byteArrayOf(9)) })
        val mirror = DraftMirror.create("me/drafts", "drafts")
            .read(draft, "drafts/2026-12-06-from-the-tablet-12345678.md", "sha1", parsed.files, mapOf("drafts/media/12345678-abcdabcd.png" to "msha"))
        assertTrue(mirror.plan(listOf(draft)).isEmpty())
        assertTrue(mirror.reconcile(mapOf("drafts/2026-12-06-from-the-tablet-12345678.md" to "sha1"), listOf(draft)).let {
            it.imports.isEmpty() && it.updates.isEmpty() && it.conflicts.isEmpty()
        })
        // Edited here: the same file is updated, with the attachment where it was.
        val edited = draft.copy(content = "Hello again", title = "Renamed")
        val step = mirror.plan(listOf(edited)).single()
        assertEquals(listOf("drafts/2026-12-06-from-the-tablet-12345678.md"), step.writes.map { it.first })
        assertTrue(String(step.writes[0].second).contains("file: \"media/12345678-abcdabcd.png\""))
        assertTrue(step.removals.isEmpty())
    }

    @Test fun draftsAlreadyThereAfterSigningInAgainAreMatchedNotImported() {
        val draft = note("Kept", "Kept")
        val path = DraftExport.paths(draft, "drafts").markdown
        val pull = DraftMirror.create("me/drafts", "drafts").reconcile(mapOf(path to "sha", "drafts/other-11111111.md" to "x"), listOf(draft))
        assertEquals(mapOf(draft.id to path), pull.matches)
        assertEquals(listOf("drafts/other-11111111.md"), pull.imports)
        val matched = DraftMirror.create("me/drafts", "drafts").wrote(path, "sha", draft.id)
        assertEquals(listOf(path), matched.plan(listOf(draft)).single().writes.map { it.first })
        assertTrue(matched.reconcile(mapOf(path to "sha"), listOf(draft)).matches.isEmpty())
    }
}
