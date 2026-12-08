package com.zozpro.flowbridge.notif

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Guards the two things the owner asked for on 2026-12-08 03:36: the screen must not claim the app
 * sends nothing, and the payload opt-in must never default to on.
 */
class NotifCopyTest {

    @Test
    fun `payload opt-in defaults to off`() {
        assertFalse("the payload opt-in must default to off", NotifCopy.DEFAULT_FORWARD_ENABLED)
    }

    @Test
    fun `section title says it is off by default`() {
        assertTrue(NotifCopy.SEND_SECTION_TITLE.contains("متوقف افتراضيًا"))
    }

    @Test
    fun `notice states that only metadata may be sent`() {
        assertTrue(
            "the notice must say metadata only",
            NotifCopy.SEND_NOTICE.contains("بيانات وصفية فقط"),
        )
        assertTrue(
            "the notice must name the isolated test receiver",
            NotifCopy.SEND_NOTICE.contains("مستقبل الاختبار المعزول"),
        )
    }

    @Test
    fun `notice states that message text is never sent`() {
        assertTrue(
            "the notice must say the message text is not sent",
            NotifCopy.SEND_NOTICE.contains("لا يُرسل نص الرسالة"),
        )
    }

    @Test
    fun `notice states that no reply is ever sent`() {
        assertTrue(
            "the notice must say no reply is sent and there are no automatic replies",
            NotifCopy.SEND_NOTICE.contains("ولا أي رد") && NotifCopy.SEND_NOTICE.contains("لا توجد أي ردود تلقائية"),
        )
    }

    @Test
    fun `notice states that sending requires the owner to turn it on`() {
        assertTrue(
            "the notice must say the owner enables it",
            NotifCopy.SEND_NOTICE.contains("بنفسك"),
        )
    }

    @Test
    fun `notice no longer claims the build sends nothing over the network`() {
        assertFalse(
            "the old false claim must be gone",
            NotifCopy.SEND_NOTICE.contains("لا ترسل شيئًا عبر الشبكة"),
        )
        assertFalse(NotifCopy.SEND_SECTION_TITLE.contains("لا ترسل شيئًا عبر الشبكة"))
    }

    @Test
    fun `notice still refuses verification codes and card numbers`() {
        assertTrue(NotifCopy.SEND_NOTICE.contains("رموز التحقق"))
        assertTrue(NotifCopy.SEND_NOTICE.contains("أرقام البطاقات"))
    }

    @Test
    fun `title and notice are not blank`() {
        assertTrue(NotifCopy.SEND_SECTION_TITLE.isNotBlank())
        assertTrue(NotifCopy.SEND_NOTICE.length > 80)
    }
}
