package com.zozpro.notifagent

import android.app.Notification
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.Context
import android.content.Intent
import android.os.Bundle
import com.zozpro.notifagent.core.ReplyResult
import com.zozpro.notifagent.core.ReplySender
import com.zozpro.notifagent.core.WaApp
import java.util.concurrent.ConcurrentHashMap

/**
 * Holds the live "Reply" action WhatsApp attached to each conversation notification, in memory only.
 * It fires only from ReplyGate after an owner tap. When the notification is gone, the reply fails; nothing is queued.
 */
object ReplyDispatcher {
    private class Live(val action: Notification.Action, val input: RemoteInput)
    private val live = ConcurrentHashMap<String, Live>()
    private fun k(app: WaApp, key: String) = app.packageName + "|" + key

    fun remember(app: WaApp, key: String, n: Notification) {
        val a = n.actions?.firstOrNull { act -> act.remoteInputs?.any { it.allowFreeFormInput } == true } ?: return
        val ri = a.remoteInputs.first { it.allowFreeFormInput }
        live[k(app, key)] = Live(a, ri)
    }
    fun forget(app: WaApp, key: String) { live.remove(k(app, key)) }
    fun clear() = live.clear()
    fun liveCount() = live.size
    fun hasLive(app: WaApp, key: String) = live.containsKey(k(app, key))

    fun sender(ctx: Context) = ReplySender { app, key, text ->
        val l = live[k(app, key)] ?: return@ReplySender ReplyResult.FAILED_NO_LIVE_ACTION
        val intent = Intent()
        val results = Bundle().apply { putCharSequence(l.input.resultKey, text) }
        RemoteInput.addResultsToIntent(arrayOf(l.input), intent, results)
        try {
            l.action.actionIntent.send(ctx, 0, intent)
            live.remove(k(app, key))
            ReplyResult.SENT
        } catch (_: PendingIntent.CanceledException) {
            live.remove(k(app, key))
            ReplyResult.FAILED_CANCELED
        }
    }
}
