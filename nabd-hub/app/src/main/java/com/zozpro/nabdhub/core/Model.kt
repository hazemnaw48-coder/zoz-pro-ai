package com.zozpro.nabdhub.core

/** One notification as seen by the listener, before masking. Never persisted in this form. */
data class Captured(
    val pkg: String,
    val label: String,
    val sbnId: Int,
    val postTime: Long,
    val title: String,
    val text: String,
) {
    /** Android may hide the text (lock screen, previews off, or the app sets none). Never assume it is there. */
    val contentAvailable: Boolean get() = text.isNotBlank()
}

/** Per-app choices. Everything is off until the user turns it on. */
data class AppPolicy(
    val consented: Boolean = false,
    val forward: Boolean = false,
    val forwardContent: Boolean = false,
)

enum class Outcome { CAPTURE_OFF, NOT_SELECTED, DUPLICATE, CAPTURED }

interface SettingsStore {
    var captureEnabled: Boolean
    var endpoint: String
    var deviceId: String
    fun policy(pkg: String): AppPolicy?
    fun setPolicy(pkg: String, policy: AppPolicy)
    fun secret(): ByteArray?
    fun setSecret(value: ByteArray?)
    fun noteSeen(pkg: String, label: String)
    fun seen(): Map<String, String>
}
