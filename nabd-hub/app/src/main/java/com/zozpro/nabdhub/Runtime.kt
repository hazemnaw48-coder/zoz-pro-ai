package com.zozpro.nabdhub

import android.content.Context
import android.content.SharedPreferences
import com.zozpro.nabdhub.core.AppPolicy
import com.zozpro.nabdhub.core.Engine
import com.zozpro.nabdhub.core.HttpsForwarder
import com.zozpro.nabdhub.core.LineStore
import com.zozpro.nabdhub.core.SettingsStore
import java.io.File
import java.util.concurrent.Executors

/** SharedPreferences-backed settings. Everything defaults to off. The forwarding secret is sealed by [SecretBox]. */
class AndroidSettings(private val prefs: SharedPreferences) : SettingsStore {
    override var captureEnabled: Boolean
        get() = prefs.getBoolean("capture", false)
        set(v) { prefs.edit().putBoolean("capture", v).apply() }

    override var endpoint: String
        get() = prefs.getString("endpoint", "") ?: ""
        set(v) { prefs.edit().putString("endpoint", v.trim()).apply() }

    override var deviceId: String
        get() = prefs.getString("device", "") ?: ""
        set(v) { prefs.edit().putString("device", v).apply() }

    override fun policy(pkg: String): AppPolicy? = prefs.getString("pol_$pkg", null)?.let {
        val p = it.split(",")
        AppPolicy(p.getOrNull(0) == "1", p.getOrNull(1) == "1", p.getOrNull(2) == "1")
    }

    override fun setPolicy(pkg: String, policy: AppPolicy) {
        fun b(x: Boolean) = if (x) "1" else "0"
        prefs.edit().putString("pol_$pkg", "${b(policy.consented)},${b(policy.forward)},${b(policy.forwardContent)}").apply()
    }

    override fun secret(): ByteArray? = prefs.getString("secret", null)?.let { SecretBox.open(it) }

    override fun setSecret(value: ByteArray?) {
        prefs.edit().apply { if (value == null) remove("secret") else putString("secret", SecretBox.seal(value)) }.apply()
    }

    @Synchronized
    override fun noteSeen(pkg: String, label: String) {
        val cur = prefs.getStringSet("seen", emptySet()) ?: emptySet()
        if (cur.any { it.substringBefore(';') == pkg }) return
        prefs.edit().putStringSet("seen", cur + "$pkg;$label").apply()
    }

    override fun seen(): Map<String, String> =
        (prefs.getStringSet("seen", emptySet()) ?: emptySet()).associate { it.substringBefore(';') to it.substringAfter(';') }
}

object Runtime {
    @Volatile private var engineRef: Engine? = null
    @Volatile private var settingsRef: AndroidSettings? = null
    private val executor = Executors.newSingleThreadExecutor()

    fun settings(ctx: Context): AndroidSettings = settingsRef ?: synchronized(this) {
        settingsRef ?: AndroidSettings(ctx.applicationContext.getSharedPreferences("nabdhub", Context.MODE_PRIVATE)).also { settingsRef = it }
    }

    fun engine(ctx: Context): Engine = engineRef ?: synchronized(this) {
        engineRef ?: run {
            val app = ctx.applicationContext
            Engine(
                settings = settings(app),
                log = LineStore(File(app.filesDir, "capture.log"), 300),
                audit = LineStore(File(app.filesDir, "audit.log"), 500),
                forwarder = HttpsForwarder(),
                runAsync = { job -> executor.execute(job) },
            ).also { engineRef = it }
        }
    }
}
