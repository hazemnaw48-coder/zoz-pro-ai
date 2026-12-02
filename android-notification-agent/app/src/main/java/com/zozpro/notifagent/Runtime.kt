package com.zozpro.notifagent

import android.content.Context
import com.zozpro.notifagent.core.AgentConfig
import com.zozpro.notifagent.core.Engine
import com.zozpro.notifagent.core.FileAttemptLog
import com.zozpro.notifagent.core.AutoReplyPipeline
import com.zozpro.notifagent.core.ReplyGate
import com.zozpro.notifagent.core.FileLogStore
import com.zozpro.notifagent.core.SettingsStore
import java.io.File

/** Holds the local stores in the app's private storage (no external storage, no network). */
class Runtime private constructor(ctx: Context) {
    private val dir = File(ctx.filesDir, "agent")
    val settings = SettingsStore(File(dir, "settings.txt"))
    val log = FileLogStore(File(dir, "log.txt"))
    val engine = Engine(log, { settings.load() })
    val attempts = FileAttemptLog(File(dir, "reply-attempts.txt"))
    val replyGate = ReplyGate(attempts)
    val autoPipeline = AutoReplyPipeline(log, replyGate) { settings.load() }
    @Volatile var lastNotificationMs: Long = 0L
    @Volatile var lastError: String? = null

    /** STOP NOW also turns replying off and drops every live reply action. */
    fun setCapture(on: Boolean) {
        settings.save(if (on) settings.load().copy(captureEnabled = true) else settings.load().copy(captureEnabled = false, replyEnabled = false, autoEnabled = false))
        if (!on) ReplyDispatcher.clear()
    }
    fun update(f: (AgentConfig) -> AgentConfig) { settings.save(f(settings.load())) }

    companion object {
        @Volatile private var inst: Runtime? = null
        fun get(ctx: Context): Runtime = inst ?: synchronized(this) {
            inst ?: Runtime(ctx.applicationContext).also { inst = it }
        }
    }
}
