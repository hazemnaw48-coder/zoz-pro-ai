package com.zozpro.flowbridge.notif.core

/**
 * Pure parser for text the user hands us (share sheet or an exported chat file). Input is untrusted data:
 * it is bounded, never executed and never sent anywhere.
 */
object Importer {
    const val MAX_CHARS = 200_000
    const val MAX_MESSAGES = 300

    private val START = Regex(
        """^\[?\d{1,4}[/.\-]\d{1,2}[/.\-]\d{1,4},?\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s?[AaPp]\.?[Mm]\.?)?\]?\s*(?:-\s*)?(.*)$""",
    )
    private val INVISIBLE = Regex("[\u200e\u200f\u202a-\u202e\u202f\u2066-\u2069]")

    /** Returns (sender, text) pairs. System lines (no "sender: text") are dropped. */
    fun parse(raw: String): List<Pair<String, String>> {
        val input = raw.take(MAX_CHARS).replace("\r\n", "\n").replace('\r', '\n')
        val out = ArrayList<Pair<String, String>>()
        var sender: String? = null
        val body = StringBuilder()
        fun flush() {
            val s = sender
            if (s != null && body.isNotBlank()) out.add(s to body.toString().trim())
            sender = null
            body.clear()
        }
        for (line0 in input.lineSequence()) {
            val line = INVISIBLE.replace(line0, "")
            val m = START.find(line)
            if (m != null) {
                flush()
                val rest = m.groupValues[1]
                val idx = rest.indexOf(": ")
                if (idx > 0 && idx <= 60) {
                    sender = rest.substring(0, idx).trim()
                    body.append(rest.substring(idx + 2))
                }
            } else if (sender != null) {
                body.append('\n').append(line)
            }
            if (out.size >= MAX_MESSAGES) break
        }
        flush()
        return out.takeLast(MAX_MESSAGES)
    }

    /** Shared text: a pasted chat becomes several messages, anything else one message. */
    fun fromShared(raw: String): List<Pair<String, String>> {
        val text = raw.take(MAX_CHARS)
        if (text.isBlank()) return emptyList()
        val parsed = parse(text)
        return parsed.ifEmpty { listOf("" to text.trim()) }
    }
}

data class ManualResult(val stored: List<Entry>, val duplicates: Int, val sensitive: Int)
