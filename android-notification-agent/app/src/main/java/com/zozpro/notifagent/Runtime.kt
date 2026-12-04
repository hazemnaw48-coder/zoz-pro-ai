package com.zozpro.notifagent

import android.content.Context
import com.zozpro.notifagent.core.AesGcmBlockCipher
import com.zozpro.notifagent.core.AgentConfig
import com.zozpro.notifagent.core.Engine
import com.zozpro.notifagent.core.EncryptedFileLogStore
import com.zozpro.notifagent.core.FileAttemptLog
import com.zozpro.notifagent.core.BusinessAutoPipeline
import com.zozpro.notifagent.core.LogStore
import com.zozpro.notifagent.core.ReplyGate
import com.zozpro.notifagent.core.SettingsStore
import com.zozpro.notifagent.core.UploadConsent
import com.zozpro.notifagent.core.UploadConsentState
import com.zozpro.notifagent.core.UploadScope
import java.io.File

/** Holds the local stores in the app's private storage (no external storage, no network). */
class Runtime private constructor(ctx: Context) {
    private val dir = File(ctx.filesDir, "agent")
    val settings = SettingsStore(File(dir, "settings.txt"))
    private val keys = KeystoreKeyProvider()
    /** Phase A3: sealed at rest with an AES-256-GCM key held by the Android Keystore. Same file name as V1,
     *  so an existing plaintext log is detected and encrypted in place on first read. */
    val log: LogStore = EncryptedFileLogStore(File(dir, "log.txt"), AesGcmBlockCipher(key = { keys.key() }))
    val engine = Engine(log, { settings.load() })
    val attempts = FileAttemptLog(File(dir, "reply-attempts.txt"))
    val replyGate = ReplyGate(attempts)
    val businessPipeline = BusinessAutoPipeline(log, replyGate) { settings.load() }
    @Volatile var lastNotificationMs: Long = 0L
    @Volatile var lastError: String? = null

    /** STOP NOW also turns replying off and drops every live reply action. */
    fun setCapture(on: Boolean) {
        settings.save(if (on) settings.load().copy(captureEnabled = true) else settings.load().copy(captureEnabled = false, replyEnabled = false))
        if (!on) ReplyDispatcher.clear()
    }
    fun update(f: (AgentConfig) -> AgentConfig) { settings.save(f(settings.load())) }

    /** Phase A1: consent state lives in settings; this build has no transport, so nothing can be sent. */
    fun consentState(): UploadConsentState = settings.load().let { UploadConsentState(it.uploadScope, it.uploadAckMs) }

    fun enableUpload(scope: UploadScope, ack: String) {
        val next = UploadConsent.enable(consentState(), scope, ack, System.currentTimeMillis())
        update { it.copy(uploadScope = next.scope, uploadAckMs = next.ackMs) }
    }

    fun disableUpload(reason: String = "owner_off") {
        val next = UploadConsent.disable(consentState(), System.currentTimeMillis(), reason)
        update { it.copy(uploadScope = next.scope, uploadAckMs = next.ackMs) }
    }

    companion object {
        @Volatile private var inst: Runtime? = null
        fun get(ctx: Context): Runtime = inst ?: synchronized(this) {
            inst ?: Runtime(ctx.applicationContext).also { inst = it }
        }
    }
}
