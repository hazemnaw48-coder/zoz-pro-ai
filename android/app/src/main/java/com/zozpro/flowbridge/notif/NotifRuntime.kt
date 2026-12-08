package com.zozpro.flowbridge.notif

import android.content.Context
import android.content.SharedPreferences
import com.zozpro.flowbridge.notif.core.Engine
import com.zozpro.flowbridge.notif.core.LineStore
import com.zozpro.flowbridge.notif.core.NotifSettings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.zozpro.flowbridge.notif.core.AesGcmCodec
import java.io.File
import java.security.KeyStore
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

/** Private SharedPreferences settings. Everything defaults to off. Never leaves the device. */
class AndroidNotifSettings(private val prefs: SharedPreferences) : NotifSettings {
    override var captureEnabled: Boolean
        get() = prefs.getBoolean("capture", false)
        set(v) { prefs.edit().putBoolean("capture", v).apply() }

    override var retentionHours: Int
        get() = prefs.getInt("retention_h", 24)
        set(v) { prefs.edit().putInt("retention_h", v.coerceIn(1, Engine.MAX_RETENTION_HOURS)).apply() }

    override var forwardEnabled: Boolean
        get() = prefs.getBoolean("fwd_on", NotifCopy.DEFAULT_FORWARD_ENABLED)
        set(v) { prefs.edit().putBoolean("fwd_on", v).apply() }

    override var forwardTextMode: Boolean
        get() = prefs.getBoolean("fwd_text", false)
        set(v) { prefs.edit().putBoolean("fwd_text", v).apply() }

    override var forwardKillSwitch: Boolean
        get() = prefs.getBoolean("fwd_kill", false)
        set(v) { prefs.edit().putBoolean("fwd_kill", v).apply() }

    override var forwardLastResult: String
        get() = prefs.getString("fwd_last", "") ?: ""
        set(v) { prefs.edit().putString("fwd_last", v.take(64)).apply() }

    override fun isSelected(pkg: String): Boolean = prefs.getBoolean("sel_$pkg", false)

    override fun setSelected(pkg: String, selected: Boolean) {
        prefs.edit().apply { if (selected) putBoolean("sel_$pkg", true) else remove("sel_$pkg") }.apply()
    }

    @Synchronized
    override fun noteSeen(pkg: String, label: String) {
        val cur = prefs.getStringSet("seen", emptySet()) ?: emptySet()
        if (cur.any { it.substringBefore(';') == pkg }) return
        prefs.edit().putStringSet("seen", cur + "$pkg;$label").apply()
    }

    override fun seen(): Map<String, String> =
        (prefs.getStringSet("seen", emptySet()) ?: emptySet()).associate { it.substringBefore(';') to it.substringAfter(';') }

    override fun clearSeen() { prefs.edit().remove("seen").apply() }
}

/** AES-256 key held in Android Keystore (non-exportable). Created on first use, never leaves the device. */
object NotifKey {
    private const val ALIAS = "zoz_notif_viewer_v1"

    @Synchronized
    fun get(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        g.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(256)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build(),
        )
        return g.generateKey()
    }
}

object NotifRuntime {
    @Volatile private var engineRef: Engine? = null
    @Volatile private var settingsRef: AndroidNotifSettings? = null

    fun settings(ctx: Context): AndroidNotifSettings = settingsRef ?: synchronized(this) {
        settingsRef ?: AndroidNotifSettings(
            ctx.applicationContext.getSharedPreferences("zoz_notif_viewer", Context.MODE_PRIVATE),
        ).also { settingsRef = it }
    }

    fun engine(ctx: Context): Engine = engineRef ?: synchronized(this) {
        engineRef ?: run {
            val app = ctx.applicationContext
            val codec = AesGcmCodec { NotifKey.get() }
            val st = settings(app)
            Engine(
                settings = st,
                log = LineStore(File(app.filesDir, "notif_viewer/entries.log"), 300, codec),
                audit = LineStore(File(app.filesDir, "notif_viewer/audit.log"), 500, codec),
                // Local viewer only. The single forwarder is the event plane (NotifEvents ->
                // NotifDispatcher), whose payload has no field for text, sender, number or chat.
                // This callback used to also build a content-capable payload (ForwardPolicy.payload:
                // masked sender, optional full text) and post it, which would have sent twice per
                // notification and put a sender on the wire. Owner rule 2026-12-08: metadata only.
                onCaptured = { _, _ -> },
            ).also { engineRef = it }
        }
    }
}

/**
 * Builds the delivery path once. With no test key configured the app has no network path at all
 * (NoopForwardSink). Delivery runs on a single background thread so the notification listener is
 * never blocked, and a failure can only ever produce a short code in the settings.
 */
object ForwardWiring {
    private val executor = java.util.concurrent.Executors.newSingleThreadExecutor()

    @Volatile private var sinkRef: com.zozpro.flowbridge.notif.outbox.ForwardSink? = null

    fun sink(ctx: Context): com.zozpro.flowbridge.notif.outbox.ForwardSink = sinkRef ?: synchronized(this) {
        sinkRef ?: run {
            // The credential is read at send time, so pairing on the device takes effect immediately
            // and an unpaired device has no credential to send.
            val store = com.zozpro.flowbridge.notif.outbox.AndroidCredentialStore(ctx)
            com.zozpro.flowbridge.notif.outbox.HttpForwardSink(
                com.zozpro.flowbridge.notif.outbox.HttpsForwardTransport(),
                { store.credential() },
            ).also { sinkRef = it }
        }
    }

    fun deliver(
        payload: com.zozpro.flowbridge.notif.core.ForwardPolicy.Payload,
        settings: AndroidNotifSettings,
        ctx: Context,
    ) {
        executor.execute {
            val code = try {
                sink(ctx).offer(payload)
            } catch (t: Throwable) {
                "failed:exception"
            }
            settings.forwardLastResult = code
        }
    }
}

/**
 * Device enrollment: exchanges a single-use pairing code for a device credential and seals it with
 * the Android Keystore key. Blocking; call it off the main thread. Returns a short status code.
 */
object Pairing {
    fun enroll(ctx: Context, code: String): String {
        val store = com.zozpro.flowbridge.notif.outbox.AndroidCredentialStore(ctx)
        val result = com.zozpro.flowbridge.notif.outbox.HttpsPairingClient().enroll(code, store.deviceId())
        return when (result) {
            is com.zozpro.flowbridge.notif.outbox.PairResult.Success -> {
                store.saveCredential(result.credential)
                "paired"
            }
            is com.zozpro.flowbridge.notif.outbox.PairResult.Failure -> result.code
        }
    }

    fun isPaired(ctx: Context): Boolean =
        com.zozpro.flowbridge.notif.outbox.AndroidCredentialStore(ctx).credential() != null
}
