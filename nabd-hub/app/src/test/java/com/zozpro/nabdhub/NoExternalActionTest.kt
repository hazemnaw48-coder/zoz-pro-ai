package com.zozpro.nabdhub

import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Test

/** Static guard for owner rule 6: no reply, no send, no external action, no accessibility. Scans main sources. */
class NoExternalActionTest {
    private val forbidden = listOf(
        "RemoteInput", "PendingIntent", "SmsManager", "AccessibilityService", "performAction",
        "cancelNotification", "sendBroadcast", "startActivity(Intent(Intent.ACTION_SEND",
        "ACTION_SENDTO", "ACTION_SEND",
    )

    @Test fun mainSourcesContainNoReplyOrActionApis() {
        val root = File("src/main/java")
        assertTrue("source dir missing: ${root.absolutePath}", root.isDirectory)
        val hits = root.walkTopDown().filter { it.extension == "kt" }.flatMap { f ->
            val t = f.readText()
            forbidden.filter { t.contains(it) }.map { "${f.name}:$it" }.asSequence()
        }.toList()
        assertTrue("forbidden API use: $hits", hits.isEmpty())
    }
}
