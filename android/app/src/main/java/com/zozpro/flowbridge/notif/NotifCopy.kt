package com.zozpro.flowbridge.notif

/**
 * On-screen wording and defaults for the optional notification viewer.
 *
 * Owner decision 2026-12-08 03:36: the screen used to claim the build sends nothing over the network,
 * which stopped being true once the inbound-only HTTPS sender landed. The wording now states exactly
 * what the app may send (metadata only, to the isolated test receiver), what it never sends (message
 * text, replies), and that everything stays off until the owner turns it on.
 *
 * Kept as plain constants so a JVM unit test can assert both the wording and the default state.
 */
object NotifCopy {
    /** The payload opt-in is off unless the owner turns it on. Never default to true. */
    const val DEFAULT_FORWARD_ENABLED = false

    const val SEND_SECTION_TITLE = "تجهيز الإرسال الاختباري (متوقف افتراضيًا)"

    const val SEND_NOTICE =
        "عند تفعيل وصول الإشعارات ثم تشغيل «تجهيز الحمولة» بنفسك، قد يرسل التطبيق بيانات وصفية فقط " +
            "(اسم الحزمة، ومعرّف الإشعار، ووقت النشر، وآخر أربعة أرقام من المرسل، وطول النص وبصمته) " +
            "إلى مستقبل الاختبار المعزول على الإنترنت. لا يُرسل نص الرسالة ولا أي رد، ولا توجد أي ردود تلقائية. " +
            "الوجهة ثابتة في الكود ولا يمكن تعديلها من هنا، ولا يوجد أي مفتاح في التطبيق. " +
            "رموز التحقق وأرقام البطاقات تُرفض قبل بناء أي حمولة. " +
            "نص الرسالة لا يُرسل إلا إذا شغّلت الخيار الثاني بنفسك."
}
