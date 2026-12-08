package com.zozpro.flowbridge.notif.outbox

import com.zozpro.flowbridge.notif.core.Codec
import com.zozpro.flowbridge.notif.core.NotifEvent
import java.io.File

/**
 * Durable, encrypted, bounded queue for events that could not be delivered at once.
 *
 * Capture is driven by the notification callback, never by this class. The queue only holds events
 * that already happened and failed to send, so in steady state it is empty and nothing runs. No code
 * here reads a notification and no code here wakes on a schedule to look for new messages.
 *
 * Stored fields are the same five metadata fields that go on the wire, plus an attempt counter and a
 * local id. The whole file is sealed with the Keystore key (AES-256-GCM) through [Codec].
 */
interface NotifOutbox {
    fun add(event: NotifEvent, attempts: Int = 0)
    fun peek(limit: Int = 20): List<Pending>
    fun remove(localId: String)
    fun size(): Int
    fun clear()

    data class Pending(val localId: String, val event: NotifEvent, val attempts: Int, val queuedAt: Long)
}

class FileNotifOutbox(
    private val file: File,
    private val codec: Codec,
    private val clock: () -> Long = { System.currentTimeMillis() },
    private val maxEvents: Int = 500,
    private val maxAgeMs: Long = 24 * 3_600_000L,
) : NotifOutbox {

    @Synchronized
    override fun add(event: NotifEvent, attempts: Int) {
        val rows = read().toMutableList()
        rows.removeAll { it.second.key() == event.key() }
        rows.add(Pair(Triple(localId(), clock(), attempts), event))
        write(rows.filter { it.first.second >= clock() - maxAgeMs }.takeLast(maxEvents))
    }

    @Synchronized
    override fun peek(limit: Int): List<NotifOutbox.Pending> =
        read().take(limit).map { (meta, event) -> NotifOutbox.Pending(meta.first, event, meta.third, meta.second) }

    @Synchronized
    override fun remove(localId: String) {
        write(read().filterNot { it.first.first == localId })
    }

    @Synchronized
    override fun size(): Int = read().size

    @Synchronized
    override fun clear() {
        if (file.exists()) file.delete()
    }

    /** One sealed blob: local id, queuedAt, attempts, package, notification id, post time. */
    private fun read(): List<Pair<Triple<String, Long, Int>, NotifEvent>> {
        if (!file.exists()) return emptyList()
        val clear = runCatching { codec.open(file.readText()) }.getOrNull() ?: return emptyList()
        return clear.lineSequence().mapNotNull { line ->
            val p = line.split('\t')
            if (p.size != 6) null else runCatching {
                Pair(Triple(p[0], p[1].toLong(), p[2].toInt()), NotifEvent(p[3], p[4].toInt(), p[5].toLong()))
            }.getOrNull()
        }.toList()
    }

    private fun write(rows: List<Pair<Triple<String, Long, Int>, NotifEvent>>) {
        val clear = rows.joinToString("\n") { (meta, e) ->
            listOf(meta.first, meta.second.toString(), meta.third.toString(), e.packageName, e.notifId.toString(), e.postTime.toString())
                .joinToString("\t")
        }
        file.parentFile?.mkdirs()
        val tmp = File(file.parentFile, file.name + ".tmp")
        tmp.writeText(codec.seal(clear))
        if (!tmp.renameTo(file)) {
            file.delete()
            tmp.renameTo(file)
        }
    }

    private fun localId(): String = java.util.UUID.randomUUID().toString().replace("-", "").take(16)
}
