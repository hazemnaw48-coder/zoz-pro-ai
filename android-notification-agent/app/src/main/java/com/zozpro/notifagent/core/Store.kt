package com.zozpro.notifagent.core

import java.io.File

/**
 * Local-only storage in the app's private directory. Plain text lines, NOT encrypted: V1 makes no encryption claim.
 * Android's app sandbox is the only protection until encryption is implemented and tested.
 */
interface LogStore {
    fun all(): List<LogEntry>
    fun put(e: LogEntry)
    fun delete(id: String)
    fun clear()
    fun pruneOlderThan(cutoffMs: Long): Int
}

class InMemoryLogStore : LogStore {
    private val m = LinkedHashMap<String, LogEntry>()
    @Synchronized override fun all() = m.values.sortedByDescending { it.updatedMs }
    @Synchronized override fun put(e: LogEntry) { m[e.id] = e }
    @Synchronized override fun delete(id: String) { m.remove(id) }
    @Synchronized override fun clear() = m.clear()
    @Synchronized override fun pruneOlderThan(cutoffMs: Long): Int {
        val old = m.values.filter { it.updatedMs < cutoffMs }.map { it.id }
        old.forEach { m.remove(it) }
        return old.size
    }
}

internal object Codec {
    private const val RS = '\u001E'
    private const val US = '\u001F'

    fun esc(s: String): String {
        val sb = StringBuilder(s.length + 8)
        for (c in s) when (c) {
            '\\' -> sb.append("\\\\")
            '\n' -> sb.append("\\n")
            '\r' -> sb.append("\\r")
            '\t' -> sb.append("\\t")
            RS -> sb.append("\\e")
            US -> sb.append("\\f")
            else -> sb.append(c)
        }
        return sb.toString()
    }

    fun unesc(s: String): String {
        val sb = StringBuilder(s.length)
        var i = 0
        while (i < s.length) {
            val c = s[i]
            if (c == '\\' && i + 1 < s.length) {
                when (s[i + 1]) {
                    'n' -> sb.append('\n')
                    'r' -> sb.append('\r')
                    't' -> sb.append('\t')
                    'e' -> sb.append(RS)
                    'f' -> sb.append(US)
                    else -> sb.append(s[i + 1])
                }
                i += 2
            } else { sb.append(c); i++ }
        }
        return sb.toString()
    }

    fun encode(e: LogEntry): String {
        val msgs = e.messages.joinToString(RS.toString()) {
            listOf(it.timeMs.toString(), if (it.isMedia) "1" else "0", esc(it.sender), esc(it.text)).joinToString(US.toString())
        }
        return listOf(
            esc(e.id), e.app.name, esc(e.conversationKey), esc(e.conversation), if (e.isGroup) "1" else "0",
            e.category.name, e.priority.name, e.lang.name, esc(e.summary), esc(e.replyDraft), esc(e.taskDraft ?: ""),
            if (e.taskDraft == null) "0" else "1", e.status.name, e.createdMs.toString(), e.updatedMs.toString(), msgs
        ).joinToString("\t")
    }

    fun decode(line: String): LogEntry? = try {
        val f = line.split('\t')
        if (f.size < 16) null else {
            val msgs = if (f[15].isEmpty()) emptyList() else f[15].split(RS).map {
                val p = it.split(US)
                LogMessage(unesc(p[2]), unesc(p[3]), p[0].toLong(), p[1] == "1")
            }
            LogEntry(
                unesc(f[0]), WaApp.valueOf(f[1]), unesc(f[2]), unesc(f[3]), f[4] == "1",
                msgs, Category.valueOf(f[5]), Priority.valueOf(f[6]), Lang.valueOf(f[7]), unesc(f[8]), unesc(f[9]),
                if (f[11] == "1") unesc(f[10]) else null, Status.valueOf(f[12]), f[13].toLong(), f[14].toLong()
            )
        }
    } catch (_: Exception) { null }
}

class FileLogStore(private val file: File) : LogStore {
    @Synchronized private fun load(): LinkedHashMap<String, LogEntry> {
        val m = LinkedHashMap<String, LogEntry>()
        if (!file.exists()) return m
        file.readLines(Charsets.UTF_8).forEach { l -> Codec.decode(l)?.let { m[it.id] = it } }
        return m
    }

    @Synchronized private fun save(m: Map<String, LogEntry>) {
        file.parentFile?.mkdirs()
        val tmp = File(file.path + ".tmp")
        tmp.writeText(m.values.joinToString("\n") { Codec.encode(it) }, Charsets.UTF_8)
        if (!tmp.renameTo(file)) { file.delete(); tmp.renameTo(file) }
    }

    @Synchronized override fun all() = load().values.sortedByDescending { it.updatedMs }
    @Synchronized override fun put(e: LogEntry) { val m = load(); m[e.id] = e; save(m) }
    @Synchronized override fun delete(id: String) { val m = load(); if (m.remove(id) != null) save(m) }
    /** Wipe removes the file itself, not just its rows. */
    @Synchronized override fun clear() { file.delete(); File(file.path + ".tmp").delete() }
    @Synchronized override fun pruneOlderThan(cutoffMs: Long): Int {
        val m = load()
        val old = m.values.filter { it.updatedMs < cutoffMs }.map { it.id }
        if (old.isNotEmpty()) { old.forEach { m.remove(it) }; save(m) }
        return old.size
    }
}

/** Settings file. Capture is OFF unless the owner turns it on. */
class SettingsStore(private val file: File) {
    @Synchronized fun load(): AgentConfig {
        if (!file.exists()) return AgentConfig()
        val kv = HashMap<String, String>()
        try {
            file.readLines(Charsets.UTF_8).forEach { l -> val i = l.indexOf('='); if (i > 0) kv[l.substring(0, i)] = l.substring(i + 1) }
        } catch (_: Exception) { return AgentConfig() }
        return AgentConfig(
            captureEnabled = kv["capture"] == "1",
            mode = kv["mode"]?.let { m -> CaptureMode.values().firstOrNull { it.name == m } } ?: CaptureMode.BOTH,
            excluded = (kv["excluded"] ?: "").split('\u001F').map { Codec.unesc(it) }.filter { it.isNotBlank() }.toSet(),
            retentionDays = kv["retention"]?.toIntOrNull()?.coerceIn(1, 90) ?: 7,
            replyEnabled = kv["reply"] == "1",
            templates = (kv["tpl"] ?: "").split('\u001F').mapNotNull { x -> val i = x.indexOf('\u001E'); if (i > 0) Codec.unesc(x.substring(0, i)) to Codec.unesc(x.substring(i + 1)) else null }.toMap(),
            replyWhitelist = (kv["replyList"] ?: "").split('\u001F').map { Codec.unesc(it) }.filter { it.isNotBlank() }.toSet(),
            businessAutoEnabled = kv["bizAuto"] == "1",
            businessAutoAllowlist = (kv["bizAutoList"] ?: "").split('\u001F').map { Codec.unesc(it) }.filter { it.isNotBlank() }.toSet(),
            uploadScope = kv["uploadScope"]?.let { v -> UploadScope.values().firstOrNull { it.name == v } } ?: UploadScope.OFF,
            uploadAckMs = kv["uploadAck"]?.toLongOrNull() ?: 0L
        )
    }

    @Synchronized fun save(c: AgentConfig) {
        file.parentFile?.mkdirs()
        val text = listOf(
            "capture=" + if (c.captureEnabled) "1" else "0",
            "mode=" + c.mode.name,
            "excluded=" + c.excluded.joinToString("\u001F") { Codec.esc(it) },
            "retention=" + c.retentionDays,
            "reply=" + if (c.replyEnabled) "1" else "0",
            "replyList=" + c.replyWhitelist.joinToString("\u001F") { Codec.esc(it) },
            "bizAuto=" + if (c.businessAutoEnabled) "1" else "0",
            "bizAutoList=" + c.businessAutoAllowlist.joinToString("\u001F") { Codec.esc(it) },
            "tpl=" + c.templates.entries.joinToString("\u001F") { Codec.esc(it.key) + "\u001E" + Codec.esc(it.value) },
            "uploadScope=" + c.uploadScope.name,
            "uploadAck=" + c.uploadAckMs
        ).joinToString("\n")
        file.writeText(text, Charsets.UTF_8)
    }
}
