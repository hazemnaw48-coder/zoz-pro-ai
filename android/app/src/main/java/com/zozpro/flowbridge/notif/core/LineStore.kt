package com.zozpro.flowbridge.notif.core

import java.io.File

/** Tiny tab-separated line file with a size cap. Used for the entries and the audit log. Encrypted per line when a [Codec] is given. */
class LineStore(private val file: File, private val maxLines: Int, private val codec: Codec? = null) {
    @Synchronized
    fun append(fields: List<String>) {
        val lines = rawLines().toMutableList()
        lines.add(fields.joinToString("\t") { esc(it) })
        val trimmed = if (lines.size > maxLines) lines.takeLast(maxLines) else lines
        file.parentFile?.mkdirs()
        val out = if (codec == null) trimmed else trimmed.map { codec.seal(it) }
        file.writeText(out.joinToString("\n") + "\n", Charsets.UTF_8)
    }

    @Synchronized
    fun read(): List<List<String>> = rawLines().map { l -> l.split("\t").map { unesc(it) } }

    @Synchronized
    fun clear() {
        if (file.exists()) file.delete()
    }

    /** Plain lines. With a codec, lines that cannot be opened (damaged, other key) are dropped. */
    private fun rawLines(): List<String> {
        if (!file.exists()) return emptyList()
        val lines = file.readLines(Charsets.UTF_8).filter { it.isNotEmpty() }
        return if (codec == null) lines else lines.mapNotNull { codec.open(it) }
    }

    companion object {
        fun esc(s: String): String {
            val sb = StringBuilder()
            for (c in s) when (c) {
                '\\' -> sb.append("\\\\")
                '\t' -> sb.append("\\t")
                '\n' -> sb.append("\\n")
                '\r' -> {}
                else -> sb.append(c)
            }
            return sb.toString()
        }

        fun unesc(s: String): String {
            val sb = StringBuilder()
            var i = 0
            while (i < s.length) {
                val c = s[i]
                if (c == '\\' && i + 1 < s.length) {
                    when (s[i + 1]) {
                        't' -> sb.append('\t')
                        'n' -> sb.append('\n')
                        '\\' -> sb.append('\\')
                        else -> sb.append(s[i + 1])
                    }
                    i += 2
                } else {
                    sb.append(c)
                    i++
                }
            }
            return sb.toString()
        }
    }
}
