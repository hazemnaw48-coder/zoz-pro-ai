package com.zozpro.flowbridge

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import androidx.core.app.NotificationCompat

class WhatsAppNotificationListener : NotificationListenerService() {
    override fun onNotificationPosted(sbn: StatusBarNotification) {
        if (!NotificationInboxStore.isMonitoringEnabled(this)) return
        if (!NotificationSanitizer.isSupportedPackage(sbn.packageName)) return
        val extras = sbn.notification?.extras ?: return
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty().trim()
        val bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString().orEmpty()
        val text = bigText.ifBlank { extras.getCharSequence(Notification.EXTRA_TEXT)?.toString().orEmpty() }
        if (text.isBlank() || text.equals("New message", true) || text == "رسالة جديدة") return

        val preview = NotificationSanitizer.safePreview(text)
        if (preview.isBlank()) return
        val id = sbn.key.ifBlank { sbn.packageName + ":" + sbn.id + ":" + sbn.postTime }
        val entry = CapturedNotification(
            id = id,
            packageName = sbn.packageName,
            sourceLabel = if (sbn.packageName == "com.whatsapp.w4b") "WhatsApp Business" else "WhatsApp",
            sender = title.take(120),
            preview = preview,
            postedAt = sbn.postTime
        )
        runCatching { NotificationInboxStore.upsert(this, entry) }
        showAlert(entry)
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification) {
        runCatching { NotificationInboxStore.markDismissed(this, sbn.key) }
    }

    private fun showAlert(entry: CapturedNotification) {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val channel = "zoz_incoming_messages"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            manager.createNotificationChannel(NotificationChannel(
                channel, "تنبيهات الرسائل الواردة", NotificationManager.IMPORTANCE_DEFAULT
            ))
        }
        val intent = Intent(this, NotificationInboxActivity::class.java)
        val pending = PendingIntent.getActivity(
            this, entry.id.hashCode(), intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val visible = if (entry.preview == "محتوى حساس مخفي") entry.preview else listOf(entry.sender, entry.preview).filter { it.isNotBlank() }.joinToString(": ")
        val notification = NotificationCompat.Builder(this, channel)
            .setSmallIcon(applicationInfo.icon)
            .setContentTitle("رسالة واردة · " + entry.sourceLabel)
            .setContentText(visible)
            .setStyle(NotificationCompat.BigTextStyle().bigText(visible))
            .setContentIntent(pending)
            .setAutoCancel(true)
            .build()
        runCatching { manager.notify(entry.id.hashCode(), notification) }
    }

    companion object {
        fun isAccessGranted(context: Context): Boolean {
            val raw = android.provider.Settings.Secure.getString(
                context.contentResolver, "enabled_notification_listeners"
            ) ?: return false
            val component = android.content.ComponentName(context, WhatsAppNotificationListener::class.java).flattenToString()
            return raw.split(':').any { it.equals(component, ignoreCase = true) }
        }
    }
}
