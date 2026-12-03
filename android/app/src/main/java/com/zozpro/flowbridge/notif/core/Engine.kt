package com.zozpro.flowbridge.notif.core

/**
 * The whole capture decision, in pure Kotlin so it is unit-testable without Android.
 * Order: capture switch, per-app selection, dedup, sensitivity, mask and truncate, store.
 * Local only. There is no network, reply, send or other external action anywhere in this class.
 */
class Engine(
    private val settings: NotifSettings,
    private val log: LineStore,
    val audit: LineStore,
    private val clock: () -> Long = { System.currentTimeMillis() },
    private val dedup: Dedup = Dedup(),
) {
    fun handle(c: Captured): Outcome {
        if (!settings.captureEnabled) return Outcome.CAPTURE_OFF
        settings.noteSeen(c.pkg, c.label)
        if (!settings.isSelected(c.pkg)) return Outcome.NOT_SELECTED

        val key = Dedup.sha256Hex("${c.pkg}|${c.sbnId}|${c.postTime}|${c.title}|${c.text}")
        if (!dedup.firstSeen(key)) {
            audit("DEDUP", c.pkg, key.take(12))
            return Outcome.DUPLICATE
        }
        val category = Classifier.categorize(c.title + "\n" + c.text)
        val sensitive = category == Category.SENSITIVE
        val title = if (sensitive) "" else Redact.mask(c.title).take(MAX_TITLE)
        val text = if (sensitive) "" else Redact.mask(c.text).take(MAX_TEXT)
        prune()
        log.append(
            listOf(
                clock().toString(), c.pkg, c.label, c.postTime.toString(), title, text,
                (c.contentAvailable && !sensitive).toString(), category.name,
            ),
        )
        audit("CAPTURED", c.pkg, category.name)
        return Outcome.CAPTURED
    }

    /**
     * Explicit user action (share or file import). Skips the capture switch and per-app selection because the user
     * handed us this text. Keeps dedup, classification, masking, truncation, retention and audit.
     */
    fun ingestManual(items: List<Pair<String, String>>, source: String): ManualResult {
        var dup = 0
        var sens = 0
        val stored = ArrayList<Entry>()
        for ((rawTitle, rawText) in items.take(Importer.MAX_MESSAGES)) {
            val key = Dedup.sha256Hex("$source|$rawTitle|$rawText")
            if (!dedup.firstSeen(key)) { dup++; continue }
            val category = Classifier.categorize(rawTitle + "\n" + rawText)
            val sensitive = category == Category.SENSITIVE
            if (sensitive) sens++
            val title = if (sensitive) "" else Redact.mask(rawTitle).take(MAX_TITLE)
            val text = if (sensitive) "" else Redact.mask(rawText).take(MAX_TEXT)
            prune()
            val now = clock()
            val avail = text.isNotBlank() && !sensitive
            log.append(listOf(now.toString(), source, source, now.toString(), title, text, avail.toString(), category.name))
            stored.add(Entry(now, source, source, now, title, text, avail, category))
        }
        audit("IMPORTED", source, "stored=${stored.size} dup=$dup sensitive=$sens")
        return ManualResult(stored, dup, sens)
    }

    /** Entries inside the retention window, newest last. Older ones are deleted from the file. */
    fun entries(): List<Entry> {
        prune()
        return log.read().mapNotNull { r ->
            if (r.size < 8) null else Entry(
                r[0].toLongOrNull() ?: 0L, r[1], r[2], r[3].toLongOrNull() ?: 0L, r[4], r[5],
                r[6] == "true", runCatching { Category.valueOf(r[7]) }.getOrDefault(Category.OTHER),
            )
        }
    }

    private fun prune() {
        val cutoff = clock() - settings.retentionHours.coerceIn(1, MAX_RETENTION_HOURS) * 3_600_000L
        val rows = log.read()
        val kept = rows.filter { (it.firstOrNull()?.toLongOrNull() ?: 0L) >= cutoff }
        if (kept.size != rows.size) {
            log.clear()
            kept.forEach { log.append(it) }
            audit("PRUNED", "-", (rows.size - kept.size).toString())
        }
    }

    fun wipeLog() {
        log.clear()
        dedup.clear()
        audit("WIPED", "-", "log")
    }

    /** Stops capture at once. Stored entries stay until retention expires or the user wipes them. */
    fun stopCapture() {
        settings.captureEnabled = false
        audit("STOPPED", "-", "capture_off")
    }

    private fun audit(kind: String, pkg: String, detail: String) =
        this.audit.append(listOf(clock().toString(), kind, pkg, detail))

    companion object {
        const val MAX_TITLE = 80
        const val MAX_TEXT = 280
        const val MAX_RETENTION_HOURS = 72
    }
}
