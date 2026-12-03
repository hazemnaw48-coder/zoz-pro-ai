package com.zozpro.flowbridge.notif

import android.content.Context
import android.content.SharedPreferences
import com.zozpro.flowbridge.notif.core.Engine
import com.zozpro.flowbridge.notif.core.LineStore
import com.zozpro.flowbridge.notif.core.NotifSettings
import java.io.File

/** Private SharedPreferences settings. Everything defaults to off. Never leaves the device. */
class AndroidNotifSettings(private val prefs: SharedPreferences) : NotifSettings {
    override var captureEnabled: Boolean
        get() = prefs.getBoolean("capture", false)
        set(v) { prefs.edit().putBoolean("capture", v).apply() }

    override var retentionHours: Int
        get() = prefs.getInt("retention_h", 24)
        set(v) { prefs.edit().putInt("retention_h", v.coerceIn(1, Engine.MAX_RETENTION_HOURS)).apply() }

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
            Engine(
                settings = settings(app),
                log = LineStore(File(app.filesDir, "notif_viewer/entries.log"), 300),
                audit = LineStore(File(app.filesDir, "notif_viewer/audit.log"), 500),
            ).also { engineRef = it }
        }
    }
}
