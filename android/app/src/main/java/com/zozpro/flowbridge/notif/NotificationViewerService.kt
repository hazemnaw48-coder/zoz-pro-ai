package com.zozpro.flowbridge.notif

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import com.zozpro.flowbridge.notif.core.Captured

/**
 * Optional, read-only notification intake. It works only after the user grants Notification access in
 * Android settings, and hands each notification to the engine, which drops everything the user did not select.
 * It never replies, posts, cancels or snoozes notifications, and never acts in other apps.
 */
class NotificationViewerService : NotificationListenerService() {
    override fun onCreate() {
        super.onCreate()
        NotifNetwork.watch(this)
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        if (sbn.packageName == packageName) return
        // Event plane first: package, id and post time only, no extras, sent as it happens.
        NotifEvents.onPosted(this, sbn)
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
        NotifRuntime.engine(this).handle(Captured(sbn.packageName, label, sbn.id, sbn.postTime, title, text))
    }
}
