package com.zozpro.flowbridge.notif.core

/**
 * Masks credential-like strings before anything is stored or shown. Masking is lossy on purpose.
 * Emails, URLs, long token-like strings and card-like digit runs are replaced with a fixed placeholder.
 */
object Redact {
    const val PLACEHOLDER = "[مُخفى]"

    private val email = Regex("[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}")
    private val url = Regex("(?i)\\b(https?://|www\\.)\\S+")
    private val tokenCandidate = Regex("[A-Za-z0-9][A-Za-z0-9._~+/=-]{15,}")
    /** 13 to 19 digits, optionally grouped by spaces or dashes. */
    val cardLike = Regex("(?<!\\d)(?:\\d[ -]?){12,18}\\d(?!\\d)")

    private fun looksLikeToken(s: String): Boolean {
        val hasDigit = s.any { it.isDigit() }
        val hasUpper = s.any { it.isUpperCase() }
        val hasLower = s.any { it.isLowerCase() }
        val hasSymbol = s.any { it in "._~+/=-" }
        return hasDigit || (hasUpper && hasLower) || hasSymbol
    }

    fun mask(text: String): String {
        var out = email.replace(text, PLACEHOLDER)
        out = url.replace(out, PLACEHOLDER)
        out = cardLike.replace(out, PLACEHOLDER)
        return tokenCandidate.replace(out) { m -> if (looksLikeToken(m.value)) PLACEHOLDER else m.value }
    }
}
