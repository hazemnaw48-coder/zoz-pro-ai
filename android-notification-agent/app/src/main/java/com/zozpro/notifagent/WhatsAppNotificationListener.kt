package com.zozpro.notifagent

import android.app.Notification
import android.os.Build
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import com.zozpro.notifagent.core.RawLine
import com.zozpro.notifagent.core.RawNotification
import com.zozpro.notifagent.core.WaApp

/**
 * Reads WhatsApp / WhatsApp Business notifications as Android shows them, after the user grants Notification access.
 * Reads only the notification title and text. Never dismisses or opens WhatsApp data. It only remembers the Reply
 * action in memory; sending happens only from an owner tap in the app (ReplyGate).
 * Capture is off by default and re-checked on every notification, so the Stop switch takes effect immediately.
 */
class WhatsAppNotificationListener : NotificationListenerService() {

    @Suppress("DEPRECATION")
    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        val s = sbn ?: return
        val app = WaApp.fromPackage(s.packageName) ?: return
        val rt = Runtime.get(applicationContext)
        if (!rt.settings.load().captureEnabled) return
        val n = s.notification ?: return
        val extras = n.extras
        val title = extras?.getCharSequence(Notification.EXTRA_TITLE)?.toString()
        val text = (extras?.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: extras?.getCharSequence(Notification.EXTRA_TEXT))?.toString()
        val lines = ArrayList<RawLine>()
        val parcels = extras?.getParcelableArray(Notification.EXTRA_MESSAGES)
        if (parcels != null) {
            for (parcel in parcels) {
                val b = parcel as? Bundle ?: continue
                val t = b.getCharSequence("text")?.toString() ?: continue
                var sender: String? = null
                if (Build.VERSION.SDK_INT >= 28) {
                    sender = b.getParcelable<android.app.Person>("sender_person")?.name?.toString()
                }
                if (sender == null) sender = b.getCharSequence("sender")?.toString()
                lines += RawLine(sender, t, b.getLong("time", s.postTime))
            }
        }
        val key = (n.shortcutId ?: s.tag ?: title ?: "").ifEmpty { "unknown" }
        val raw = RawNotification(
            app = app,
            conversationKey = key,
            title = title,
            text = text,
            lines = lines,
            isGroup = extras?.getBoolean("android.isGroupConversation", false) ?: false,
            isGroupSummary = (n.flags and Notification.FLAG_GROUP_SUMMARY) != 0,
            isOngoing = (n.flags and Notification.FLAG_ONGOING_EVENT) != 0,
            isCall = n.category == Notification.CATEGORY_CALL,
            postedAtMs = s.postTime
        )
        val c0 = rt.settings.load()
        rt.lastNotificationMs = System.currentTimeMillis()
        if ((c0.replyEnabled || (c0.businessAutoEnabled && app == WaApp.BUSINESS)) && !raw.isGroup && !raw.isGroupSummary) ReplyDispatcher.remember(app, key, n)
        try {
            val now = System.currentTimeMillis()
            val out = rt.engine.process(raw, now)
            // The only automatic path is Business-scoped (owner directive 03:51); it no-ops for ordinary WhatsApp,
            // for the flag off, for unlisted chats and for groups. Manual replies still need the owner's tap.
            for (id in out.stored) rt.businessPipeline.handle(id, now, ReplyDispatcher.sender(applicationContext))
        } catch (e: Exception) { rt.lastError = e.javaClass.simpleName /* never crash the listener */ }
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification?) {
        val s = sbn ?: return
        val app = WaApp.fromPackage(s.packageName) ?: return
        val n = s.notification ?: return
        val title = n.extras?.getCharSequence(Notification.EXTRA_TITLE)?.toString()
        ReplyDispatcher.forget(app, (n.shortcutId ?: s.tag ?: title ?: "").ifEmpty { "unknown" })
    }
}
