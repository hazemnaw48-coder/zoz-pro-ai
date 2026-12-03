package com.zozpro.flowbridge.companion

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build

/** Shows the summary and suggested reply as a local, private-by-default notification. It cannot send anything. */
object CompanionNotifier {
    const val CHANNEL_ID = "zoz_companion_suggestions"

    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return
        val ch = NotificationChannel(CHANNEL_ID, "ZOZ Companion: اقتراحات الرد", NotificationManager.IMPORTANCE_LOW)
        ch.description = "ملخص رسالة واتساب واقتراح رد. لا يتم إرسال أي رد تلقائيًا."
        ch.lockscreenVisibility = Notification.VISIBILITY_PRIVATE
        nm.createNotificationChannel(ch)
    }

    fun post(context: Context, item: HistoryItem, notificationId: Int) {
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        ensureChannel(context)
        val open = PendingIntent.getActivity(
            context, 0, Intent(context, CompanionActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val publicVersion = Notification.Builder(context, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_email)
            .setContentTitle("ZOZ Companion")
            .setContentText("اقتراح رد جاهز")
            .build()
        val body = buildString {
            append(item.summary)
            if (!item.reply.isNullOrBlank()) append("\n\nاقتراح: ").append(item.reply)
        }
        val n = Notification.Builder(context, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_email)
            .setContentTitle(item.sender)
            .setContentText(item.summary)
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion)
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
        runCatching { nm.notify(notificationId, n) }
    }
}
