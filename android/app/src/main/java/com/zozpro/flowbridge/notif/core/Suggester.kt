package com.zozpro.flowbridge.notif.core

/**
 * Produces a short draft the owner may copy and send by hand. Fixed templates only, no model call,
 * no network. Returns null for any category that needs the owner's own decision.
 * This class has no way to send anything.
 */
object Suggester {
    private fun arabic(s: String): Boolean {
        val letters = s.filter { it.isLetter() }
        if (letters.isEmpty()) return true
        return letters.count { it.code in 0x0600..0x06FF } * 2 >= letters.length
    }

    fun suggest(category: Category, textForLang: String): String? {
        if (category.needsOwner) return null
        val ar = arabic(textForLang)
        return when (category) {
            Category.GREETING -> if (ar) "أهلًا بك، شكرًا لتواصلك. كيف يمكنني مساعدتك؟" else "Hello, thank you for reaching out. How can I help?"
            Category.QUESTION -> if (ar) "شكرًا على سؤالك، سأراجع وأعود إليك قريبًا." else "Thanks for your question. I will check and get back to you soon."
            else -> if (ar) "شكرًا لرسالتك، تم الاستلام وسأرد عليك قريبًا." else "Thanks for your message. Received, and I will reply soon."
        }
    }
}
