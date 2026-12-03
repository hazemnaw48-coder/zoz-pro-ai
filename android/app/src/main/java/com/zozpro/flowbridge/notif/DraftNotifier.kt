package com.zozpro.flowbridge.notif

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.zozpro.flowbridge.notif.core.DraftPolicy

/** Posts this app's own notifications with a suggested reply. Private on the lock screen, no buttons, no actions. */
object DraftNotifier {
    private const val CHANNEL = "zoz_drafts"

    fun post(ctx: Context, drafts: List<DraftPolicy.Draft>): Int {
        if (drafts.isEmpty()) return 0
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return 0
        val nm = NotificationManagerCompat.from(ctx)
        if (Build.VERSION.SDK_INT >= 26) {
            val ch = NotificationChannel(CHANNEL, "مسودات الردود المقترحة", NotificationManager.IMPORTANCE_LOW)
            ch.lockscreenVisibility = android.app.Notification.VISIBILITY_SECRET
            nm.createNotificationChannel(ch)
        }
        var n = 0
        drafts.forEachIndexed { i, d ->
            val b = NotificationCompat.Builder(ctx, CHANNEL)
                .setSmallIcon(android.R.drawable.ic_dialog_email)
                .setContentTitle("مسودة رد مقترحة: " + d.who)
                .setContentText(d.reply)
                .setStyle(NotificationCompat.BigTextStyle().bigText(d.reply))
                .setVisibility(NotificationCompat.VISIBILITY_SECRET)
                .setOnlyAlertOnce(true)
                .setAutoCancel(true)
                .build()
            try { nm.notify(7000 + i, b); n++ } catch (_: SecurityException) { }
        }
        return n
    }
}
