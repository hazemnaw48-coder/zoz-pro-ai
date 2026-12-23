package com.zozpro.flowbridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NotificationSanitizerTest {
    @Test fun onlyWhatsAppPackagesAreAccepted() {
        assertTrue(NotificationSanitizer.isSupportedPackage("com.whatsapp"))
        assertTrue(NotificationSanitizer.isSupportedPackage("com.whatsapp.w4b"))
        assertFalse(NotificationSanitizer.isSupportedPackage("com.android.chrome"))
        assertFalse(NotificationSanitizer.isSupportedPackage("com.unknown.peach"))
    }

    @Test fun otpAndVerificationContentAreRedacted() {
        assertEquals("محتوى حساس مخفي", NotificationSanitizer.safePreview("رمز التحقق 123456"))
        assertEquals("محتوى حساس مخفي", NotificationSanitizer.safePreview("Your OTP is 123456"))
    }

    @Test fun cardLikeNumbersAreRedacted() {
        assertEquals("محتوى حساس مخفي", NotificationSanitizer.safePreview("Card 4111 1111 1111 1111"))
    }

    @Test fun ordinaryTextIsPreserved() {
        assertEquals("مرحبًا، هل أنت متاح؟", NotificationSanitizer.safePreview("مرحبًا، هل أنت متاح؟"))
    }
}
