package com.zozpro.flowbridge.notif

import com.zozpro.flowbridge.notif.core.Category
import com.zozpro.flowbridge.notif.core.Classifier
import com.zozpro.flowbridge.notif.core.Redact
import com.zozpro.flowbridge.notif.core.Suggester
import com.zozpro.flowbridge.notif.core.needsOwner
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CoreTest {
    @Test fun redactMasksEmailUrlTokenAndCard() {
        val m = Redact.mask("a@b.com https://x.io/a 4111 1111 1111 1111 Abc123Def456Ghi789Jkl")
        assertFalse(m.contains("a@b.com")); assertFalse(m.contains("x.io")); assertFalse(m.contains("4111")); assertFalse(m.contains("Abc123"))
    }

    @Test fun plainWordsStayReadable() {
        assertEquals("مرحبا كيف حالك", Redact.mask("مرحبا كيف حالك"))
        assertEquals("internationalization", Redact.mask("internationalization"))
    }

    @Test fun classifierRules() {
        assertEquals(Category.SENSITIVE, Classifier.categorize("Your OTP is 123456"))
        assertEquals(Category.SENSITIVE, Classifier.categorize("كلمة المرور الجديدة"))
        assertEquals(Category.MONEY, Classifier.categorize("كم السعر؟"))
        assertEquals(Category.COMPLAINT, Classifier.categorize("عندي شكوى"))
        assertEquals(Category.PROMISE, Classifier.categorize("هل تضمن التسليم"))
        assertEquals(Category.PERSONAL, Classifier.categorize("send me your passport"))
        assertEquals(Category.QUESTION, Classifier.categorize("متى تفتحون؟"))
        assertEquals(Category.GREETING, Classifier.categorize("السلام عليكم"))
        assertEquals(Category.OTHER, Classifier.categorize("تمام"))
    }

    @Test fun suggestionsOnlyForSafeCategories() {
        for (c in Category.values()) {
            val s = Suggester.suggest(c, "مرحبا")
            if (c.needsOwner) assertNull(c.name, s) else assertNotNull(c.name, s)
        }
        assertTrue(Suggester.suggest(Category.GREETING, "hello")!!.startsWith("Hello"))
    }
}
