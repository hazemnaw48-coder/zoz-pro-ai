package com.zozpro.flowbridge.companion

import android.content.Context
import android.os.Handler
import android.os.Looper
import java.util.concurrent.atomic.AtomicInteger

/**
 * Glue between the notification listener and the pure core. All processing is local. This class never logs
 * message text and never makes a network call.
 */
class CompanionPipeline(context: Context, private val engine: SuggestionEngine = LocalRuleEngine()) {
    private val app = context.applicationContext
    private val handler = Handler(Looper.getMainLooper())
    private val batcher = MessageBatcher()
    private val deduper = Deduper()
    private val ids = AtomicInteger(0)
    private val flushTask = Runnable { flushDue() }

    fun onRaw(raw: RawNotification) {
        val config = CompanionSettings.load(app)
        val now = System.currentTimeMillis()
        val parsed = NotificationParser.parse(raw, config)
        if (parsed !is ParseResult.Messages) return
        var any = false
        for (m in parsed.items) {
            if (!deduper.isNew(m, now)) continue
            any = true
            emit(batcher.add(m, now))
        }
        if (any) {
            handler.removeCallbacks(flushTask)
            handler.postDelayed(flushTask, batcher.windowMs + 250)
        }
    }

    private fun flushDue() = emit(batcher.flushDue(System.currentTimeMillis()))

    fun shutdown() {
        handler.removeCallbacks(flushTask)
        emit(batcher.flushAll())
    }

    fun clearMemory() {
        handler.removeCallbacks(flushTask)
        batcher.flushAll()
        deduper.clear()
    }

    private fun emit(batches: List<Batch>) {
        for (b in batches) {
            val s = engine.suggest(b)
            val item = HistoryItem(
                id = java.util.UUID.randomUUID().toString(), app = b.app.label, sender = b.sender,
                summary = s.summary, reply = s.reply, count = b.messages.size, atMs = b.lastMs
            )
            CompanionStore.add(app, item)
            CompanionNotifier.post(app, item, 7000 + (ids.incrementAndGet() % 50))
        }
    }
}
