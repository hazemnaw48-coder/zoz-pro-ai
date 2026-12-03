package com.zozpro.notifagent.core

/**
 * Masks credential-like strings before anything is stored or shown. Emails, URLs and long
 * token-like strings are replaced with a fixed placeholder. Masking is lossy on purpose: the
 * original text never reaches the log file, the summary, or a reply draft. The engine applies it
 * at capture time, and language detection counts letters after stripping the same patterns so a
 * secret cannot flip an Arabic conversation to English templates.
 */
object Redact {
    const val PLACEHOLDER = "[مُخفى]"

    private val email = Regex("[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}")
    private val url = Regex("(?i)\\b(https?://|www\\.)\\S+")

    /** Unbroken ASCII run of 16+ chars. A run this long is still only a candidate: a real word
     *  (all letters, one case) stays readable; a secret has digits, mixed case, or token symbols. */
    private val tokenCandidate = Regex("[A-Za-z0-9][A-Za-z0-9._~+/=-]{15,}")

    private fun looksLikeToken(s: String): Boolean {
        val hasDigit = s.any { it.isDigit() }
        val hasUpper = s.any { it.isUpperCase() }
        val hasLower = s.any { it.isLowerCase() }
        val hasSymbol = s.any { it in "._~+/=-" }
        return hasDigit || (hasUpper && hasLower) || hasSymbol
    }

    private fun maskTokens(text: String, replacement: String): String =
        tokenCandidate.replace(text) { m -> if (looksLikeToken(m.value)) replacement else m.value }

    /** Replaces emails, URLs and token-like strings with [PLACEHOLDER]. */
    fun mask(text: String): String {
        var out = email.replace(text, PLACEHOLDER)
        out = url.replace(out, PLACEHOLDER)
        return maskTokens(out, PLACEHOLDER)
    }

    /** Removes the same patterns entirely so language detection judges real words only. */
    fun stripForLang(text: String): String {
        var out = email.replace(text, " ")
        out = url.replace(out, " ")
        return maskTokens(out, " ")
    }
}
