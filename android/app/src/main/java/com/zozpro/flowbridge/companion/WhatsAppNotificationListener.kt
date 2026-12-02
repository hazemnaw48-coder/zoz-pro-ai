package com.zozpro.flowbridge.companion

import android.app.Notification
import android.os.Build
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

/**
 * Reads WhatsApp / WhatsApp Business notifications as Android presents them, after the user grants
 * "Notification access" in system settings. It ignores every other app, and reads nothing but the notification
 * text and sender shown in it. No WhatsApp data files, no Accessibility, no clicking or sending.
 */
class WhatsAppNotificationListener : NotificationListenerService() {
    private var pipeline: CompanionPipeline? = null

    override fun onListenerConnected() {
        pipeline = CompanionPipeline(applicationContext)
    }

    override fun onListenerDisconnected() {
        pipeline?.shutdown()
        pipeline = null
    }

    override fun onDestroy() {
        pipeline?.shutdown()
        pipeline = null
        super.onDestroy()
    }

    @Suppress("DEPRECATION")
    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        val s = sbn ?: return
        val app = WaApp.fromPackage(s.packageName) ?: return
        val p = pipeline ?: CompanionPipeline(applicationContext).also { pipeline = it }
        val n = s.notification ?: return
        val extras = n.extras
        val title = extras?.getCharSequence(Notification.EXTRA_TITLE)?.toString()
        val text = (extras?.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: extras?.getCharSequence(Notification.EXTRA_TEXT))?.toString()
        val lines = ArrayList<RawLine>()
        val parcels = extras?.getParcelableArray(Notification.EXTRA_MESSAGES)
        if (parcels != null) {
            val msgs = runCatching { Notification.MessagingStyle.Message.getMessagesFromBundleArray(parcels) }.getOrNull()
            msgs?.forEach { m ->
                val t = m.text?.toString() ?: return@forEach
                val sender = if (Build.VERSION.SDK_INT >= 28) m.senderPerson?.name?.toString() else m.sender?.toString()
                lines += RawLine(sender, t, m.timestamp)
            }
        }
        val conversationKey = (n.shortcutId ?: s.tag ?: title ?: "").ifEmpty { "unknown" }
        val raw = RawNotification(
            app = app,
            conversationKey = conversationKey,
            title = title,
            text = text,
            lines = lines,
            isGroup = extras?.getBoolean(Notification.EXTRA_IS_GROUP_CONVERSATION, false) ?: false,
            isGroupSummary = (n.flags and Notification.FLAG_GROUP_SUMMARY) != 0,
            isOngoing = (n.flags and Notification.FLAG_ONGOING_EVENT) != 0,
            isCall = n.category == Notification.CATEGORY_CALL,
            postedAtMs = s.postTime
        )
        p.onRaw(raw)
    }
}
