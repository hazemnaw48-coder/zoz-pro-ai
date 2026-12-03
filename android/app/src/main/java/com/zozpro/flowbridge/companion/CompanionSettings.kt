package com.zozpro.flowbridge.companion

import android.content.Context

/** Local settings only. Capture is OFF until the user turns it on. */
object CompanionSettings {
    private const val PREFS = "zoz_companion_settings"
    private const val K_ENABLED = "capture_enabled"
    private const val K_MODE = "mode"
    private const val K_EXCLUDED = "excluded"
    private const val SEP = "\u0001"

    fun load(context: Context): CompanionConfig {
        val p = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val mode = runCatching { CaptureMode.valueOf(p.getString(K_MODE, CaptureMode.BOTH.name) ?: CaptureMode.BOTH.name) }
            .getOrDefault(CaptureMode.BOTH)
        val raw = p.getString(K_EXCLUDED, "") ?: ""
        val excluded = raw.split(SEP).map { it.trim() }.filter { it.isNotEmpty() }.toSet()
        return CompanionConfig(p.getBoolean(K_ENABLED, false), mode, excluded)
    }

    fun save(context: Context, config: CompanionConfig) {
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putBoolean(K_ENABLED, config.captureEnabled)
            .putString(K_MODE, config.mode.name)
            .putString(K_EXCLUDED, config.excluded.joinToString(SEP))
            .apply()
    }
}
