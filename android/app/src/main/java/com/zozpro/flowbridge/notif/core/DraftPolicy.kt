package com.zozpro.flowbridge.notif.core

/** Decides which stored entries get a suggested-reply notification. Pure. No send path exists here. */
object DraftPolicy {
    const val MAX_NOTIFICATIONS = 3

    data class Draft(val who: String, val reply: String)

    fun drafts(entries: List<Entry>, enabled: Boolean): List<Draft> {
        if (!enabled) return emptyList()
        return entries.asSequence()
            .filter { it.contentAvailable && !it.category.needsOwner }
            .mapNotNull { e -> Suggester.suggest(e.category, e.title + " " + e.text)?.let { Draft(e.title.ifBlank { e.label }, it) } }
            .take(MAX_NOTIFICATIONS)
            .toList()
    }
}
