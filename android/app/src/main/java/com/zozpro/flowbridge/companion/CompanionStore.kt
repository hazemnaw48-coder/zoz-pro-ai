package com.zozpro.flowbridge.companion

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

data class HistoryItem(
    val id: String,
    val app: String,
    val sender: String,
    val summary: String,
    val reply: String?,
    val count: Int,
    val atMs: Long
)

/**
 * Local history in app-private storage (never backed up: allowBackup=false). Holds only sender, summary and the
 * suggested reply, capped in size and age. Nothing is sent anywhere. [deleteAll] removes the file.
 */
object CompanionStore {
    private const val FILE = "zoz_companion_history.json"
    private const val MAX_ITEMS = 100
    private const val MAX_AGE_MS = 7L * 24 * 3600 * 1000
    private val lock = Any()

    private fun file(context: Context) = File(context.applicationContext.filesDir, FILE)

    fun list(context: Context, nowMs: Long = System.currentTimeMillis()): List<HistoryItem> = synchronized(lock) {
        val f = file(context)
        if (!f.exists()) return emptyList()
        val arr = runCatching { JSONArray(f.readText()) }.getOrNull() ?: return emptyList()
        (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            val at = o.optLong("at")
            if (nowMs - at > MAX_AGE_MS) null
            else HistoryItem(o.optString("id"), o.optString("app"), o.optString("sender"), o.optString("summary"),
                if (o.has("reply")) o.optString("reply") else null, o.optInt("count", 1), at)
        }
    }

    fun add(context: Context, item: HistoryItem) = synchronized(lock) {
        val items = (listOf(item) + list(context, item.atMs)).take(MAX_ITEMS)
        write(context, items)
    }

    fun removeBySender(context: Context, sender: String) = synchronized(lock) {
        val n = CompanionNameKey.of(sender)
        write(context, list(context).filter { CompanionNameKey.of(it.sender) != n })
    }

    fun deleteAll(context: Context) = synchronized(lock) {
        file(context).delete()
        Unit
    }

    private fun write(context: Context, items: List<HistoryItem>) {
        val arr = JSONArray()
        items.forEach {
            arr.put(JSONObject().put("id", it.id).put("app", it.app).put("sender", it.sender).put("summary", it.summary)
                .apply { if (it.reply != null) put("reply", it.reply) }.put("count", it.count).put("at", it.atMs))
        }
        file(context).writeText(arr.toString())
    }
}

object CompanionNameKey {
    fun of(s: String) = NotificationParser.normalizeName(s)
}
