package com.zozpro.notifagent.core

/** Local, rule-based classification. No model, no network. Labelled "initial" on purpose. */
object Classifier {
    fun normalize(s: String): String {
        val sb = StringBuilder(s.length)
        for (c in s.lowercase()) {
            when {
                c in '\u064B'..'\u065F' || c == '\u0640' -> {}
                c == 'أ' || c == 'إ' || c == 'آ' -> sb.append('ا')
                c == 'ى' -> sb.append('ي')
                c == 'ة' -> sb.append('ه')
                else -> sb.append(c)
            }
        }
        return sb.toString()
    }

    fun detectLang(s: String): Lang {
        // Judge real words only: emails, URLs and token-like strings are stripped first so a
        // captured secret cannot flip an Arabic conversation to English drafts.
        val t = Redact.stripForLang(s)
        val letters = t.count { it.isLetter() }
        if (letters == 0) return Lang.AR
        val ar = t.count { it in '\u0600'..'\u06FF' }
        return if (ar * 2 >= letters) Lang.AR else Lang.EN
    }

    private val urgent = listOf("urgent", "asap", "immediately", "emergency", "عاجل", "ضروري", "حالا", "بسرعه", "في اسرع وقت", "طارئ")
    private val complaint = listOf("complaint", "refund", "not working", "broken", "disappointed", "bad service", "worst",
        "شكوي", "مش راضي", "استرجاع", "سيئ", "وحش", "مشكله", "تاخير", "غلط", "زفت")
    private val payment = listOf("payment", "paid", "invoice", "transfer", "deposit", "receipt", "instapay", "vodafone cash",
        "دفع", "ادفع", "تحويل", "فاتوره", "ايصال", "انستاباي", "فودافون كاش", "حولت", "عربون")
    private val order = listOf("order", "buy", "purchase", "i want", "i need", "delivery", "ship",
        "اطلب", "طلب", "اوردر", "عايز", "عاوز", "اشتري", "توصيل", "شحن", "احجز")
    private val appointment = listOf("appointment", "meeting", "tomorrow", "schedule", "book", "reservation", "what time",
        "موعد", "اجتماع", "بكره", "بكرا", "غدا", "حجز", "الساعه", "ميعاد")
    private val price = listOf("price", "how much", "cost", "quote", "rate", "pricing",
        "سعر", "بكام", "كام", "تكلفه", "عرض سعر", "اسعار", "بكم")
    private val greeting = listOf("السلام عليكم", "صباح الخير", "مساء الخير", "اهلا", "مرحبا", "هاي",
        "good morning", "good evening", "hello")
    private val thanks = listOf("شكرا", "تسلم", "جزاك الله", "thanks", "thank you", "thx")

    private val prefixes = listOf("وال", "ال", "و", "ب", "ل", "ف", "ك")

    /**
     * Keywords match whole words, not fragments: "دفعة" (a batch) is not "دفع" (pay) and "كامل" is not "كام" (how much).
     * Multi-word phrases and long keywords of 6+ letters may match inside a longer word.
     */
    private fun hasAny(t: String, words: List<String>): Boolean {
        val tokens = t.split(Regex("[^\\p{L}\\p{N}]+")).filter { it.isNotEmpty() }
        val set = HashSet<String>()
        for (tok in tokens) {
            set += tok
            for (p in prefixes) if (tok.startsWith(p) && tok.length - p.length >= 2) set += tok.substring(p.length)
        }
        return words.any { w ->
            if (w.contains(' ') || w.length >= 6) t.contains(w) else w in set
        }
    }
    private fun hasWord(t: String, w: String) = Regex("(^|\\W)" + Regex.escape(w) + "(\\W|$)").containsMatchIn(t)

    fun classify(texts: List<String>, allMedia: Boolean): Pair<Category, Priority> {
        if (allMedia) return Category.MEDIA to Priority.NORMAL
        // Judge the latest message (plus the one before when the latest is a short follow-up). Very long texts are
        // reports or announcements, not a customer request: they stay GENERAL and go to manual review.
        val recent = if (texts.size > 1 && texts.last().length < 15) texts.takeLast(2) else texts.takeLast(1)
        val raw = recent.joinToString(" ")
        if (raw.length > 220) return Category.OTHER to Priority.NORMAL
        val t = normalize(raw)
        val question = raw.contains('?') || raw.contains('\u061F')
        val cat = when {
            hasAny(t, urgent.map { normalize(it) }) -> Category.URGENT
            hasAny(t, complaint.map { normalize(it) }) -> Category.COMPLAINT
            hasAny(t, payment.map { normalize(it) }) -> Category.PAYMENT
            hasAny(t, price.map { normalize(it) }) -> Category.PRICE
            hasAny(t, appointment.map { normalize(it) }) -> Category.APPOINTMENT
            hasAny(t, order.map { normalize(it) }) -> Category.ORDER
            question -> Category.QUESTION
            hasAny(t, thanks.map { normalize(it) }) -> Category.THANKS
            hasAny(t, greeting.map { normalize(it) }) || hasWord(t, "hi") || hasWord(t, "hey") -> Category.GREETING
            else -> Category.OTHER
        }
        val prio = when (cat) {
            Category.URGENT, Category.COMPLAINT, Category.PAYMENT -> Priority.HIGH
            Category.THANKS, Category.GREETING -> Priority.LOW
            else -> Priority.NORMAL
        }
        return cat to prio
    }
}
