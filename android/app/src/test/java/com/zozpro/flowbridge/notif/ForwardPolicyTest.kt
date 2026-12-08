package com.zozpro.flowbridge.notif

import com.zozpro.flowbridge.notif.core.Captured
import com.zozpro.flowbridge.notif.core.Category
import com.zozpro.flowbridge.notif.core.ForwardPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ForwardPolicyTest {
    private fun captured(
        pkg: String = "com.whatsapp.w4b",
        title: String = "Ahmed",
        text: String = "hello from the test number path",
    ) = Captured(pkg, "WhatsApp Business", 42, 1_700_000_000_000L, title, text)

    @Test fun offUnlessTheOwnerOptedIn() {
        assertNull(ForwardPolicy.payload(captured(), Category.OTHER, forwardEnabled = false, killSwitch = false, textMode = false))
        assertNotNull(ForwardPolicy.payload(captured(), Category.OTHER, forwardEnabled = true, killSwitch = false, textMode = false))
    }

    @Test fun theKillSwitchWinsOverOptIn() {
        assertNull(ForwardPolicy.payload(captured(), Category.OTHER, forwardEnabled = true, killSwitch = true, textMode = false))
    }

    @Test fun onlyWhatsAppBusinessIsAccepted() {
        assertNull(ForwardPolicy.payload(captured(pkg = "com.whatsapp"), Category.OTHER, true, false, false))
        assertNull(ForwardPolicy.payload(captured(pkg = "com.example"), Category.OTHER, true, false, false))
    }

    @Test fun sensitiveCategoriesNeverBecomeAPayload() {
        assertNull(ForwardPolicy.payload(captured(), Category.SENSITIVE, true, false, false))
        assertNull(ForwardPolicy.payload(captured(), Category.SENSITIVE, true, false, true))
    }

    @Test fun sensitiveTextIsRefusedEvenIfTheCategorySaysOtherwise() {
        assertNull(ForwardPolicy.payload(captured(text = "Your verification code is 123456"), Category.OTHER, true, false, false))
        assertNull(ForwardPolicy.payload(captured(text = "رمز التحقق 987654"), Category.OTHER, true, false, false))
    }

    @Test fun metadataModeCarriesNoText() {
        val p = ForwardPolicy.payload(captured(), Category.OTHER, true, false, false)!!
        assertFalse(p.json.contains("hello from the test number path"))
        assertFalse(p.json.contains("\"text\""))
        assertTrue(p.json.contains("\"package\":\"com.whatsapp.w4b\""))
    }

    @Test fun textModeCarriesTheTextOnlyWhenAsked() {
        val p = ForwardPolicy.payload(captured(), Category.OTHER, true, false, true)!!
        assertTrue(p.json.contains("hello from the test number path"))
    }

    @Test fun theSenderIsMaskedAndTheKeyIsStable() {
        val a = ForwardPolicy.payload(captured(title = "Ahmed Hassan"), Category.OTHER, true, false, false)!!
        assertFalse(a.json.contains("Ahmed Hassan"))
        val b = ForwardPolicy.payload(captured(title = "Ahmed Hassan"), Category.OTHER, true, false, false)!!
        assertEquals(a.dedupeKey, b.dedupeKey)
        assertEquals("****7890", ForwardPolicy.maskSender("+201234567890"))
        assertEquals("A***", ForwardPolicy.maskSender("Ahmed"))
    }

    @Test fun aMissingBodyIsNotTurnedIntoAPayload() {
        assertNull(ForwardPolicy.payload(captured(text = ""), Category.OTHER, true, false, false))
    }

    @Test fun theDestinationIsConstantAndStrictlyChecked() {
        assertTrue(ForwardPolicy.isAllowedEndpoint(ForwardPolicy.ENDPOINT))
        assertTrue(ForwardPolicy.isAllowedEndpoint("https://zoz-appcontrol-notify-test.elzozhazem379.workers.dev/ingest/appcontrol-notify"))
        assertFalse(ForwardPolicy.isAllowedEndpoint("http://zoz-appcontrol-notify-test.elzozhazem379.workers.dev/ingest/appcontrol-notify"))
        assertFalse(ForwardPolicy.isAllowedEndpoint("https://evil.example/ingest/appcontrol-notify"))
        assertFalse(ForwardPolicy.isAllowedEndpoint("https://zoz-appcontrol-notify-test.elzozhazem379.workers.dev/other"))
        assertFalse(ForwardPolicy.isAllowedEndpoint("https://zoz-appcontrol-notify-test.elzozhazem379.workers.dev/ingest/appcontrol-notify?x=1"))
        assertFalse(ForwardPolicy.isAllowedEndpoint("https://user@zoz-appcontrol-notify-test.elzozhazem379.workers.dev/ingest/appcontrol-notify"))
        assertFalse(ForwardPolicy.isAllowedEndpoint("https://zoz-appcontrol-notify-test.elzozhazem379.workers.dev.evil.example/ingest/appcontrol-notify"))
    }
}
