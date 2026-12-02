package com.zozpro.notifagent

import org.junit.Assert.*
import org.junit.Test
import java.io.File

/** Guards the Arabic-only rule: no Latin letters in user-visible strings of the screen file. */
class ArabicUiTest {
    @Test fun screen_strings_are_arabic_only() {
        val f = File("src/main/java/com/zozpro/notifagent/ui/MainActivity.kt")
        assertTrue("screen file not found from " + File(".").absolutePath, f.exists())
        val src = f.readText()
        val flat = src.replace(Regex("\\$\\{[^}]*\\}"), "")
        val bad = ArrayList<String>()
        Regex("(?<![A-Za-z])Text\\(\"((?:[^\"\\\\]|\\\\.)*)\"").findAll(flat).forEach { m ->
            val literal = m.groupValues[1].replace(Regex("\\$\\{[^}]*\\}"), "").replace(Regex("\\$[A-Za-z]+"), "")
            val cleaned = literal.replace("ZOZ", "")
            if (cleaned.any { it in 'A'..'Z' || it in 'a'..'z' }) bad += m.groupValues[1]
        }
        assertTrue("Latin text in UI: $bad", bad.isEmpty())
        assertTrue(src.contains("LayoutDirection.Rtl"))
    }
}
