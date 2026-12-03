package com.zozpro.flowbridge.notif.core

import java.security.MessageDigest

/** Remembers the last [max] event keys so the same notification posted twice is handled once. */
class Dedup(private val max: Int = 500) {
    private val seen = LinkedHashSet<String>()

    @Synchronized
    fun firstSeen(key: String): Boolean {
        if (!seen.add(key)) return false
        while (seen.size > max) {
            val it = seen.iterator()
            it.next()
            it.remove()
        }
        return true
    }

    @Synchronized
    fun clear() = seen.clear()

    companion object {
        fun sha256Hex(s: String): String =
            MessageDigest.getInstance("SHA-256").digest(s.toByteArray(Charsets.UTF_8))
                .joinToString("") { "%02x".format(it) }
    }
}
