package com.zozpro.notifagent.core

import java.time.Instant
import java.time.temporal.ChronoUnit

/**
 * Builds the metadata payload locally (phase A2/A4). There is no transport in this phase: nothing here can send.
 * Returns null when the owner has not enabled upload, so a disabled app produces no payload at all.
 */
object MetadataOutbox {
    const val PREVIEW_OFF_AR = "الرفع متوقف"

    fun build(entries: List<LogEntry>, cfg: AgentConfig, health: HealthSnapshot, nowMs: Long): String? {
        val scope = cfg.uploadScope
        if (scope == UploadScope.OFF) return null
        val counts = scope == UploadScope.HEARTBEAT_AND_COUNTS
        val meta = NabdMetaV1(
            tsBucket = Instant.ofEpochMilli(nowMs).truncatedTo(ChronoUnit.HOURS).toString(),
            entryCount = if (counts) entries.size else 0,
            groupCount = if (counts) entries.count { it.isGroup } else 0,
            mediaCount = if (counts) entries.count { e -> e.messages.any { it.isMedia } } else 0,
            captureOn = cfg.captureEnabled,
            replyOn = cfg.replyEnabled,
            healthOk = health.ok,
            errorCode = health.errorCode,
            categories = if (counts) entries.groupingBy { it.category.name }.eachCount() else emptyMap()
        )
        return MetadataCodec.encode(meta, includeCounts = counts)
    }

    fun preview(entries: List<LogEntry>, cfg: AgentConfig, health: HealthSnapshot, nowMs: Long): String =
        build(entries, cfg, health, nowMs) ?: PREVIEW_OFF_AR
}
