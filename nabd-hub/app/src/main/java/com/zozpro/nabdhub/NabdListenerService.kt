package com.zozpro.nabdhub

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import com.zozpro.nabdhub.core.Captured

/**
 * The only intake point. It reads notifications only after the user grants Notification access in Android settings,
 * and hands them to [com.zozpro.nabdhub.core.Engine], which drops everything the user did not select.
 * It never replies, never posts, never cancels and never triggers actions in other apps.
 */
class NabdListenerService : NotificationListenerService() {
    override fun onNotificationPosted(sbn: StatusBarNotification) {
        if (sbn.packageName == packageName) return
        val n = sbn.notification ?: return
        if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return
        val extras = n.extras
        val title = extras?.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty()
        val text = extras?.getCharSequence(Notification.EXTRA_TEXT)?.toString().orEmpty()
        val label = try {
            packageManager.getApplicationLabel(packageManager.getApplicationInfo(sbn.packageName, 0)).toString()
        } catch (e: Exception) {
            sbn.packageName
        }
        Runtime.engine(this).handle(Captured(sbn.packageName, label, sbn.id, sbn.postTime, title, text))
    }
}
