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
        get() = prefs.getBoolean("fwd_on", false)
        set(v) { prefs.edit().putBoolean("fwd_on", v).apply() }

    override var forwardTextMode: Boolean
        get() = prefs.getBoolean("fwd_text", false)
        set(v) { prefs.edit().putBoolean("fwd_text", v).apply() }

    override var forwardKillSwitch: Boolean
        get() = prefs.getBoolean("fwd_kill", false)
        set(v) { prefs.edit().putBoolean("fwd_kill", v).apply() }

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
                onCaptured = { captured, category ->
                    com.zozpro.flowbridge.notif.core.ForwardPolicy.payload(
                        captured, category,
                        forwardEnabled = st.forwardEnabled,
                        killSwitch = st.forwardKillSwitch,
                        textMode = st.forwardTextMode,
                    )?.let { com.zozpro.flowbridge.notif.outbox.NoopForwardSink.offer(it) }
                },
            ).also { engineRef = it }
        }
    }
}
