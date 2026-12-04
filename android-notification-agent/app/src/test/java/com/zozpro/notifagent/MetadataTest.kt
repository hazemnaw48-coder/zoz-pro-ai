package com.zozpro.notifagent

import com.zozpro.notifagent.core.*
import org.junit.Assert.*
import org.junit.Test

/** Phase A2: the metadata payload can only ever carry counts, enums and booleans. */
class MetadataTest {
    private fun entry(
        id: String,
        cat: Category = Category.PRICE,
        group: Boolean = false,
        media: Boolean = false,
        text: String = "سعر المنتج 250 جنيه عند Ahmed 01000000000"
    ) = LogEntry(
        id = id, app = WaApp.WHATSAPP, conversationKey = "+201000000000", conversation = "Ahmed",
        isGroup = group, messages = listOf(LogMessage("Ahmed", text, 1000L, media)),
        category = cat, priority = Priority.NORMAL, lang = Lang.AR, summary = "ملخص سري",
        replyDraft = "رد", taskDraft = null, status = Status.DRAFT, createdMs = 1000L, updatedMs = 1000L
    )

    private fun keys(json: String) = Regex("\"([a-z_]+)\":").findAll(json).map { it.groupValues[1] }.toSet()

    @Test fun payload_carries_no_message_text_sender_or_conversation() {
        val cfg = AgentConfig(uploadScope = UploadScope.HEARTBEAT_AND_COUNTS)
        val e = entry("a")
        val h = Health.snapshot(listOf(e), emptyList(), cfg, null, 10_000L)
        val json = MetadataOutbox.build(listOf(e), cfg, h, 10_000L)!!
        assertFalse(json.contains("سعر"))
        assertFalse(json.contains("Ahmed"))
        assertFalse(json.contains("201000000000"))
        assertFalse(json.contains("ملخص"))
        assertFalse(json.contains("رد"))
    }

    @Test fun payload_keys_are_all_allowlisted() {
        val cfg = AgentConfig(uploadScope = UploadScope.HEARTBEAT_AND_COUNTS)
        val e = entry("a")
        val h = Health.snapshot(listOf(e), emptyList(), cfg, null, 10_000L)
        val json = MetadataOutbox.build(listOf(e), cfg, h, 10_000L)!!
        assertTrue("unexpected keys: " + keys(json), MetadataPolicy.ALLOWED_KEYS.containsAll(keys(json)))
    }

    @Test fun payload_is_under_the_size_cap() {
        val cfg = AgentConfig(uploadScope = UploadScope.HEARTBEAT_AND_COUNTS)
        val entries = (1..60).map { entry("e$it", Category.values()[it % Category.values().size], group = it % 3 == 0, media = it % 4 == 0) }
        val h = Health.snapshot(entries, emptyList(), cfg, null, 10_000L)
        val json = MetadataOutbox.build(entries, cfg, h, 10_000L)!!
        assertTrue(json.toByteArray(Charsets.UTF_8).size <= MetadataPolicy.MAX_BYTES)
    }

    @Test fun off_scope_builds_nothing() {
        val cfg = AgentConfig()
        val e = entry("a")
        val h = Health.snapshot(listOf(e), emptyList(), cfg, null, 10_000L)
        assertNull(MetadataOutbox.build(listOf(e), cfg, h, 10_000L))
        assertEquals(MetadataOutbox.PREVIEW_OFF_AR, MetadataOutbox.preview(listOf(e), cfg, h, 10_000L))
    }

    @Test fun heartbeat_only_has_no_counts_and_no_categories() {
        val cfg = AgentConfig(uploadScope = UploadScope.HEARTBEAT_ONLY)
        val e = entry("a")
        val h = Health.snapshot(listOf(e), emptyList(), cfg, null, 10_000L)
        val json = MetadataOutbox.build(listOf(e), cfg, h, 10_000L)!!
        val k = keys(json)
        assertFalse(k.contains("entry_count"))
        assertFalse(k.contains("categories"))
        assertTrue(k.contains("health_ok"))
    }

    @Test fun counts_match_the_local_data() {
        val cfg = AgentConfig(uploadScope = UploadScope.HEARTBEAT_AND_COUNTS)
        val entries = listOf(entry("a"), entry("b", group = true), entry("c", media = true, cat = Category.ORDER))
        val h = Health.snapshot(entries, emptyList(), cfg, null, 10_000L)
        val json = MetadataOutbox.build(entries, cfg, h, 10_000L)!!
        assertTrue(json.contains("\"entry_count\":3"))
        assertTrue(json.contains("\"group_count\":1"))
        assertTrue(json.contains("\"media_count\":1"))
        assertTrue(json.contains("\"PRICE\":2"))
        assertTrue(json.contains("\"ORDER\":1"))
    }

    @Test fun non_enum_category_is_refused() {
        val meta = NabdMetaV1("2026-12-04T02:00:00Z", 1, 0, 0, true, false, true, "none", mapOf("CUSTOM_FREE_TEXT" to 1))
        var threw = false
        try {
            MetadataCodec.encode(meta, includeCounts = true)
        } catch (_: IllegalArgumentException) {
            threw = true
        }
        assertTrue(threw)
    }

    @Test fun denied_key_tokens_are_refused() {
        assertFalse(MetadataPolicy.keyAllowed("sender_name"))
        assertFalse(MetadataPolicy.keyAllowed("message_text"))
        assertFalse(MetadataPolicy.keyAllowed("conversation"))
        assertTrue(MetadataPolicy.keyAllowed("entry_count"))
    }
}
