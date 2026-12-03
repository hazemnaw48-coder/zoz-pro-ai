package com.zozpro.flowbridge.notif.core

import java.io.File

/** Tiny tab-separated line file with a size cap. Used for the capture log and the audit log. Not encrypted. */
class LineStore(private val file: File, private val maxLines: Int) {
    @Synchronized
    fun append(fields: List<String>) {
        val lines = rawLines().toMutableList()
        lines.add(fields.joinToString("\t") { esc(it) })
        val trimmed = if (lines.size > maxLines) lines.takeLast(maxLines) else lines
        file.parentFile?.mkdirs()
        file.writeText(trimmed.joinToString("\n") + "\n", Charsets.UTF_8)
    }

    @Synchronized
    fun read(): List<List<String>> = rawLines().map { l -> l.split("\t").map { unesc(it) } }

    @Synchronized
    fun clear() {
        if (file.exists()) file.delete()
    }

    private fun rawLines(): List<String> =
        if (file.exists()) file.readLines(Charsets.UTF_8).filter { it.isNotEmpty() } else emptyList()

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
