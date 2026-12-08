package com.zozpro.flowbridge.notif

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.service.notification.StatusBarNotification
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.zozpro.flowbridge.notif.core.AesGcmCodec
import com.zozpro.flowbridge.notif.core.NotifEvent
import com.zozpro.flowbridge.notif.outbox.AndroidCredentialStore
import com.zozpro.flowbridge.notif.outbox.FileNotifOutbox
import com.zozpro.flowbridge.notif.outbox.HttpsForwardTransport
import com.zozpro.flowbridge.notif.outbox.NotifDispatcher
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Event-driven forwarding of one notification event, as it happens.
 *
 * The trigger is the system callback in [NotificationViewerService.onNotificationPosted]. Nothing
 * here polls: there is no periodic work, no timer that looks for messages, and no query of WhatsApp.
 * The only scheduled work is a single retry for an event that already failed to send, and it is
 * scheduled only while the encrypted outbox is non-empty.
 *
 * The event is built from the notification's package, id and post time. The notification's extras
 * are never read on this path, so title, text, sender, number, chat and attachments cannot travel.
 */
object NotifEvents {
    private val executor = Executors.newSingleThreadExecutor()

    @Volatile private var dispatcherRef: NotifDispatcher? = null

    fun dispatcher(ctx: Context): NotifDispatcher = dispatcherRef ?: synchronized(this) {
        dispatcherRef ?: run {
            val app = ctx.applicationContext
            val store = AndroidCredentialStore(app)
            NotifDispatcher(
                outbox = FileNotifOutbox(
                    File(app.filesDir, "notif_event/outbox.log"),
                    AesGcmCodec { NotifKey.get() },
                ),
                transport = HttpsForwardTransport(),
                credential = { store.credential() },
                scheduleRetry = { delayMs -> NotifRetryWorker.enqueue(app, delayMs) },
            ).also { dispatcherRef = it }
        }
    }

    /** Called by the listener for every posted notification. Reads no notification content. */
    fun onPosted(ctx: Context, sbn: StatusBarNotification) {
        val settings = NotifRuntime.settings(ctx)
        if (!settings.forwardEnabled || settings.forwardKillSwitch) return
        val event = NotifEvent(sbn.packageName, sbn.id, sbn.postTime)
        if (!event.allowed()) return
        val app = ctx.applicationContext
        executor.execute {
            val code = runCatching { dispatcher(app).submit(event) }.getOrElse { "failed:exception" }
            settings.forwardLastResult = code
        }
    }

    /** Called when a network becomes available and by the retry worker. */
    fun flushAsync(ctx: Context) {
        val app = ctx.applicationContext
        executor.execute { runCatching { dispatcher(app).flush() } }
    }

    /** Blocking drain for a worker thread. Returns how many events left the outbox. */
    fun flushNow(ctx: Context): Int = runCatching { dispatcher(ctx).flush() }.getOrDefault(0)

    fun pending(ctx: Context): Int = runCatching { dispatcher(ctx).pending() }.getOrDefault(0)
}

/**
 * One delayed attempt at an event that is already queued. Not a poller: it drains the outbox and
 * ends. A device with nothing queued never schedules it, and it never reads a notification.
 */
class NotifRetryWorker(appContext: Context, params: WorkerParameters) : Worker(appContext, params) {
    override fun doWork(): Result {
        if (NotifEvents.pending(applicationContext) == 0) return Result.success()
        NotifEvents.flushNow(applicationContext)
        return if (NotifEvents.pending(applicationContext) == 0) Result.success() else Result.retry()
    }

    companion object {
        private const val UNIQUE = "zoz-notif-event-retry"

        fun enqueue(ctx: Context, delayMs: Long) {
            val request = OneTimeWorkRequestBuilder<NotifRetryWorker>()
                .setInitialDelay(delayMs.coerceIn(0L, 30 * 60_000L), TimeUnit.MILLISECONDS)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(ctx).enqueueUniqueWork(UNIQUE, ExistingWorkPolicy.REPLACE, request)
        }
    }
}

/** Wakes the drain the moment a network appears, instead of waiting for the next retry delay. */
object NotifNetwork {
    fun watch(ctx: Context) {
        val app = ctx.applicationContext
        val manager = app.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        runCatching {
            manager.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    if (NotifEvents.pending(app) > 0) NotifEvents.flushAsync(app)
                }
            })
        }
    }
}
