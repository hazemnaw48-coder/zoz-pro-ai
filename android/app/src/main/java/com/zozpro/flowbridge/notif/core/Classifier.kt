package com.zozpro.flowbridge.notif.core

/**
 * Rule-based and local. Decides whether a notification holds sensitive content (never stored),
 * or a topic that always needs the owner's own decision. It is conservative: when a keyword matches,
 * the stricter handling wins.
 */
object Classifier {
    private val otpWords = listOf(
        "otp", "verification code", "one-time", "one time", "passcode", "password", "pin code", "cvv", "security code",
        "رمز التحقق", "كود التحقق", "رمز التأكيد", "كود التفعيل", "كلمة المرور", "كلمة السر", "الرقم السري", "رمز سري", "رمز الدخول",
    )
    private val digitRun = Regex("(?<!\\d)\\d{4,8}(?!\\d)")
    private val moneyWords = listOf(
        "price", "payment", "pay ", "refund", "invoice", "transfer", "deposit", "bank", "discount", "quote", "cost",
        "سعر", "أسعار", "اسعار", "دفع", "سداد", "استرجاع", "استرداد", "فاتورة", "تحويل", "حوالة", "عربون", "بنك", "خصم", "تكلفة", "ثمن", "مبلغ",
    )
    private val complaintWords = listOf(
        "complaint", "complain", "unacceptable", "terrible", "scam", "fraud", "legal action", "lawyer", "report you",
        "شكوى", "أشتكي", "اشتكي", "سيء", "سيئ", "نصب", "احتيال", "محامي", "غير مقبول", "مشكلة",
    )
    private val promiseWords = listOf(
        "guarantee", "promise", "deadline", "deliver by", "will deliver", "contract", "commit",
        "ضمان", "نضمن", "تضمن", "أضمن", "اضمن", "وعد", "أعدك", "اعدك", "موعد التسليم", "عقد", "التزام", "نلتزم",
    )
    private val personalWords = listOf(
        "address", "passport", "national id", "id number", "date of birth", "home location",
        "عنوان", "جواز السفر", "الرقم القومي", "رقم الهوية", "تاريخ الميلاد", "رقم البطاقة",
    )
    private val greetingWords = listOf(
        "hello", "hi ", "hey", "good morning", "good evening", "السلام عليكم", "مرحبا", "مرحباً", "أهلا", "اهلا", "صباح الخير", "مساء الخير",
    )

    private fun has(t: String, words: List<String>) = words.any { t.contains(it) }

    /** True when the content must not be stored or shown at all. */
    fun isSensitive(raw: String): Boolean {
        val t = raw.lowercase()
        if (Redact.cardLike.containsMatchIn(raw)) return true
        if (has(t, otpWords)) return true
        return false
    }

    fun categorize(raw: String): Category {
        val t = " " + raw.lowercase() + " "
        if (isSensitive(raw)) return Category.SENSITIVE
        if (has(t, personalWords)) return Category.PERSONAL
        if (has(t, complaintWords)) return Category.COMPLAINT
        if (has(t, promiseWords)) return Category.PROMISE
        if (has(t, moneyWords)) return Category.MONEY
        if (t.contains('?') || t.contains('؟')) return Category.QUESTION
        if (has(t, greetingWords)) return Category.GREETING
        return Category.OTHER
    }
}
