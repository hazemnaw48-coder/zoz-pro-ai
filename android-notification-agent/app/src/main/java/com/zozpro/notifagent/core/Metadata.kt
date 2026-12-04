package com.zozpro.notifagent.core

/**
 * Metadata-only payload (phase A2). Fixed fields only: counts, enums, booleans and a time bucket.
 * No message text, no title, no sender, no conversation key, no media URI. Pure Kotlin: no Android, no network.
 */
data class NabdMetaV1(
    val tsBucket: String,
    val entryCount: Int,
    val groupCount: Int,
    val mediaCount: Int,
    val captureOn: Boolean,
    val replyOn: Boolean,
    val healthOk: Boolean,
    val errorCode: String,
    val categories: Map<String, Int>
)

object MetadataPolicy {
    const val SCHEMA = "nabd.meta.v1"
    const val MAX_BYTES = 512

    /** The only keys this app may ever emit. Anything else is a bug and is refused before serialisation. */
    val ALLOWED_KEYS = setOf(
        "schema", "ts_bucket", "entry_count", "group_count", "media_count",
        "capture_on", "reply_on", "health_ok", "error_code", "categories"
    )

    /** Any key carrying message content or a person's identity is refused, even if someone adds it to the allowlist. */
    val DENIED_TOKENS = listOf("text", "title", "sender", "conversation", "body", "message", "phone", "number", "name", "uri", "jid", "contact")

    fun keyAllowed(key: String): Boolean = key in ALLOWED_KEYS && DENIED_TOKENS.none { key.contains(it) }

    /** Category keys must be enum names of [Category]; free-form strings are refused. */
    fun categoryKeyAllowed(key: String): Boolean = Category.values().any { it.name == key }
}

object MetadataCodec {
    private fun q(s: String): String {
        val sb = StringBuilder(s.length + 2)
        sb.append('"')
        for (c in s) when (c) {
            '"' -> sb.append("\\\"")
            '\\' -> sb.append("\\\\")
            '\n' -> sb.append("\\n")
            '\r' -> sb.append("\\r")
            '\t' -> sb.append("\\t")
            else -> if (c < ' ') sb.append("\\u").append(String.format("%04x", c.code)) else sb.append(c)
        }
        sb.append('"')
        return sb.toString()
    }

    /** Ordered, canonical field map. Counts are omitted entirely when [includeCounts] is false. */
    fun fields(m: NabdMetaV1, includeCounts: Boolean): LinkedHashMap<String, String> {
        val f = LinkedHashMap<String, String>()
        f["schema"] = q(MetadataPolicy.SCHEMA)
        f["ts_bucket"] = q(m.tsBucket)
        if (includeCounts) {
            f["entry_count"] = m.entryCount.toString()
            f["group_count"] = m.groupCount.toString()
            f["media_count"] = m.mediaCount.toString()
        }
        f["capture_on"] = m.captureOn.toString()
        f["reply_on"] = m.replyOn.toString()
        f["health_ok"] = m.healthOk.toString()
        f["error_code"] = q(m.errorCode)
        if (includeCounts) {
            val cats = m.categories.entries.sortedBy { it.key }.joinToString(",") { q(it.key) + ":" + it.value }
            f["categories"] = "{$cats}"
        }
        return f
    }

    /** Serialises and enforces the allowlist, the category enum and the size cap. Throws on any violation. */
    fun encode(m: NabdMetaV1, includeCounts: Boolean = true): String {
        val f = fields(m, includeCounts)
        for (k in f.keys) require(MetadataPolicy.keyAllowed(k)) { "metadata_key_not_allowed:$k" }
        for (k in m.categories.keys) require(MetadataPolicy.categoryKeyAllowed(k)) { "metadata_category_not_allowed:$k" }
        val json = f.entries.joinToString(",", "{", "}") { (k, v) -> q(k) + ":" + v }
        require(json.toByteArray(Charsets.UTF_8).size <= MetadataPolicy.MAX_BYTES) { "metadata_too_large" }
        return json
    }
}
