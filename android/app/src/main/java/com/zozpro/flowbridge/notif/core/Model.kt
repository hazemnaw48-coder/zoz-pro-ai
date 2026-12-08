package com.zozpro.flowbridge.notif.core

/** One notification as seen by the listener, before masking. Never stored in this form. */
data class Captured(
    val pkg: String,
    val label: String,
    val sbnId: Int,
    val postTime: Long,
    val title: String,
    val text: String,
) {
    /** Android or the posting app may hide the text. Never assume it is there. */
    val contentAvailable: Boolean get() = text.isNotBlank()
}

enum class Category { SENSITIVE, MONEY, COMPLAINT, PROMISE, PERSONAL, GREETING, QUESTION, OTHER }

/** Categories that always need the owner's own decision. No suggested reply text is produced for them. */
val Category.needsOwner: Boolean
    get() = this == Category.SENSITIVE || this == Category.MONEY || this == Category.COMPLAINT ||
        this == Category.PROMISE || this == Category.PERSONAL

enum class Outcome { CAPTURE_OFF, NOT_SELECTED, DUPLICATE, CAPTURED }

/** A stored, already masked entry. */
data class Entry(
    val storedAt: Long,
    val pkg: String,
    val label: String,
    val postTime: Long,
    val title: String,
    val text: String,
    val contentAvailable: Boolean,
    val category: Category,
)

/** Everything is off until the user turns it on. Selection is per app. */
interface NotifSettings {
    var captureEnabled: Boolean
    var retentionHours: Int
    /** Off by default: the owner has to opt in on the device. */
    var forwardEnabled: Boolean
    /** Off by default: metadata only. */
    var forwardTextMode: Boolean
    /** Checked before anything is built; the owner can flip it at any time. */
    var forwardKillSwitch: Boolean
    /** Short machine code of the last delivery attempt ("sent", "duplicate", "no_key", "failed:..."). */
    var forwardLastResult: String
    fun isSelected(pkg: String): Boolean
    fun setSelected(pkg: String, selected: Boolean)
    fun noteSeen(pkg: String, label: String)
    fun seen(): Map<String, String>
    fun clearSeen()
}
