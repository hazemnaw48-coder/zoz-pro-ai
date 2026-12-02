package com.zozpro.notifagent.core

/** Local summary, reply suggestion and task draft. Templates only; every output is a DRAFT for the owner. */
object Drafts {
    private fun clip(s: String, n: Int): String = if (s.length <= n) s else s.take(n - 1).trimEnd() + "\u2026"

    fun summary(who: String, messages: List<LogMessage>, lang: Lang): String {
        val n = messages.size
        val last = messages.last().text
        val allMedia = messages.all { it.isMedia }
        return when {
            allMedia -> if (lang == Lang.AR) "$who أرسل ${if (n == 1) "مرفقًا" else "$n مرفقات"} (وسائط، لا يظهر المحتوى)"
            else "$who sent ${if (n == 1) "an attachment" else "$n attachments"} (media, content not shown)"
            n == 1 -> "$who: ${clip(last, 110)}"
            lang == Lang.AR -> "$n رسائل من $who. آخرها: ${clip(last, 90)}"
            else -> "$n messages from $who. Latest: ${clip(last, 90)}"
        }
    }

    fun reply(cat: Category, lang: Lang): String {
        val ar = lang == Lang.AR
        return when (cat) {
            Category.URGENT -> if (ar) "وصلتني رسالتك وأنا على الموضوع حالًا، هرد عليك خلال وقت قصير." else "Got your message, I am on it and will reply shortly."
            Category.COMPLAINT -> if (ar) "آسف على الإزعاج. ممكن توضح لي التفاصيل علشان أحل المشكلة بأسرع وقت؟" else "Sorry for the trouble. Could you share the details so I can sort it out quickly?"
            Category.PAYMENT -> if (ar) "تمام، هراجع بيانات الدفع وأأكد لك." else "Thanks, I will check the payment details and confirm."
            Category.ORDER -> if (ar) "تمام، هراجع تفاصيل الطلب وأرد عليك بالتأكيد." else "Sure, I will review the order details and confirm with you."
            Category.APPOINTMENT -> if (ar) "تمام، هراجع المواعيد المتاحة وأرد عليك بتأكيد الموعد." else "Sure, I will check availability and confirm the time."
            Category.PRICE -> if (ar) "أهلًا بيك، هجهز لك السعر وأبعته لك." else "Hi, I will prepare the price and send it to you."
            Category.QUESTION -> if (ar) "وصلتني رسالتك، هراجع وأرد عليك في أقرب وقت." else "Got your message, I will check and reply as soon as I can."
            Category.GREETING -> if (ar) "أهلًا بيك، أؤمرني." else "Hi, how can I help?"
            Category.THANKS -> if (ar) "العفو، في أي وقت." else "You are welcome, anytime."
            Category.MEDIA -> if (ar) "وصلني، هشوفه وأرد عليك." else "Got it, I will take a look and get back to you."
            Category.OTHER -> if (ar) "تمام، وصلتني. هرد عليك قريبًا." else "Noted, thanks. I will reply soon."
        }
    }

    /** A task draft only for categories that normally need follow-up work. */
    fun task(cat: Category, who: String, lang: Lang): String? {
        val actionable = setOf(Category.URGENT, Category.COMPLAINT, Category.PAYMENT, Category.ORDER,
            Category.APPOINTMENT, Category.PRICE, Category.QUESTION)
        if (cat !in actionable) return null
        return if (lang == Lang.AR) "متابعة $who: ${cat.ar}" else "Follow up with $who: ${cat.en}"
    }

    /**
     * Reply text for a message: the owner's template for this category and language when it passes the text rules,
     * else the built-in template. A short first name is added for DMs only when it is plain letters.
     */
    fun compose(cat: Category, lang: Lang, name: String?, templates: Map<String, String>): String {
        val custom = templates[cat.name + ":" + lang.name]?.trim()
        val base = if (custom != null && ReplyGate.textProblem(custom) == null) custom else reply(cat, lang)
        val first = name?.trim()?.split(" ")?.firstOrNull().orEmpty()
        val ok = first.length in 2..20 && first.all { it.isLetter() }
        if (!ok || cat == Category.GREETING && false) return base
        val withName = (if (lang == Lang.AR) "$first، " else "$first, ") + base
        return if (ReplyGate.textProblem(withName) == null) withName else base
    }
}
