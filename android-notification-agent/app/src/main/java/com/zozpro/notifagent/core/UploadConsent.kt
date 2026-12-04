package com.zozpro.notifagent.core

/** What, if anything, this app may send. OFF is the default and the only state at first launch. */
enum class UploadScope(val ar: String) {
    OFF("متوقف"),
    HEARTBEAT_ONLY("نبض فقط"),
    HEARTBEAT_AND_COUNTS("نبض وأعداد")
}

data class UploadConsentState(
    val scope: UploadScope = UploadScope.OFF,
    val ackMs: Long = 0L,
    val changedMs: Long = 0L,
    val reason: String = ""
) {
    val active: Boolean get() = scope != UploadScope.OFF
}

/**
 * Owner consent for the (future) metadata link. Pure logic, no network: this file decides state only.
 * Enabling requires the exact acknowledgement sentence; anything else leaves the app OFF (fail closed).
 */
object UploadConsent {
    const val ACK_AR = "أوافق على إرسال أعداد وإحصاءات فقط، بدون أي نص رسالة"

    fun enable(current: UploadConsentState, scope: UploadScope, ack: String, nowMs: Long): UploadConsentState =
        if (scope == UploadScope.OFF || ack.trim() != ACK_AR) {
            current.copy(scope = UploadScope.OFF, ackMs = 0L, changedMs = nowMs, reason = "ack_missing")
        } else {
            current.copy(scope = scope, ackMs = nowMs, changedMs = nowMs, reason = "")
        }

    /** Always allowed, from any state, and it also clears the stored acknowledgement. */
    fun disable(current: UploadConsentState, nowMs: Long, reason: String = "owner_off"): UploadConsentState =
        current.copy(scope = UploadScope.OFF, ackMs = 0L, changedMs = nowMs, reason = reason)
}
