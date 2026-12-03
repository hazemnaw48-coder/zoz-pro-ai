package com.zozpro.flowbridge.notif

import java.io.File
import java.security.MessageDigest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Guards that existing behavior and permissions are untouched and the new module cannot act or send. */
class PreservationTest {
    private val main = File("src/main")
    private fun sha(f: File) = MessageDigest.getInstance("SHA-256").digest(f.readBytes()).joinToString("") { "%02x".format(it) }
    private val manifest get() = File(main, "AndroidManifest.xml").readText()

    @Test fun accessibilityServiceAndConfigAreByteIdenticalToMain() {
        assertEquals("b8a4aae9c36533d04b0bd41908f7e0ae30f18f9cd49c2f23df85eb7e45e10e3b", sha(File(main, "java/com/zozpro/flowbridge/FlowAutomationService.kt")))
        assertEquals("c2a60922b9a2f3769ec9f2a798d12310886351830d258a088c7f4d6b9babb0ec", sha(File(main, "res/xml/zoz_flow_accessibility.xml")))
    }

    @Test fun permissionsAreExactlyTheOriginalFour() {
        val perms = Regex("<uses-permission android:name=\"([^\"]+)\"").findAll(manifest).map { it.groupValues[1] }.toSet()
        assertEquals(
            setOf(
                "android.permission.INTERNET", "android.permission.MANAGE_EXTERNAL_STORAGE",
                "android.permission.ACCESS_NETWORK_STATE", "android.permission.POST_NOTIFICATIONS",
            ),
            perms,
        )
    }

    @Test fun accessibilityServiceDeclarationIsStillThereUnchanged() {
        assertTrue(manifest.contains("android:name=\".FlowAutomationService\""))
        assertTrue(manifest.contains("android:resource=\"@xml/zoz_flow_accessibility\""))
        assertTrue(manifest.contains("android:label=\"ZOZ App Control 0.9.10\""))
    }

    @Test fun noNotificationListenerAnywhere() {
        assertFalse(manifest.contains("BIND_NOTIFICATION_LISTENER_SERVICE"))
        assertFalse(manifest.contains("NotificationListenerService"))
        assertFalse(File(main, "java/com/zozpro/flowbridge/notif/NotificationViewerService.kt").exists())
        File(main, "java").walkTopDown().filter { it.isFile && it.extension == "kt" }.forEach {
            assertFalse("${it.name} uses a listener", it.readText().contains("NotificationListenerService"))
        }
    }

    @Test fun shareReceiverIsTextPlainSendOnlyAndNothingElseIsExported() {
        val block = manifest.substringAfter("android:name=\".notif.ShareReceiverActivity\"").substringBefore("</activity>")
        assertTrue(block.contains("android.intent.action.SEND\""))
        assertTrue(block.contains("android:mimeType=\"text/plain\""))
        assertFalse(block.contains("SEND_MULTIPLE"))
        assertTrue(manifest.substringAfter("android:name=\".notif.NotificationViewerActivity\"").substringBefore("/>").contains("exported=\"false\""))
    }

    @Test fun actionSendLiteralOnlyAppearsInTheShareReceiver() {
        File(main, "java/com/zozpro/flowbridge/notif").walkTopDown().filter { it.isFile && it.extension == "kt" && it.name != "ShareReceiverActivity.kt" }.forEach {
            assertFalse("${it.name} references ACTION_SEND", it.readText().contains("ACTION_SEND"))
        }
        val sr = File(main, "java/com/zozpro/flowbridge/notif/ShareReceiverActivity.kt").readText()
        assertTrue(sr.contains("intent?.action == Intent.ACTION_SEND"))
        assertFalse(sr.contains("startActivity"))
    }

    @Test fun draftNotificationsHaveNoActionsOrPendingIntents() {
        val n = File(main, "java/com/zozpro/flowbridge/notif/DraftNotifier.kt").readText()
        assertFalse(n.contains("addAction")); assertFalse(n.contains("PendingIntent")); assertFalse(n.contains("setContentIntent"))
    }

    @Test fun manifestIsValidXmlWithNoLiteralBackslashN() {
        assertFalse(manifest.contains("\\n"))
        val doc = javax.xml.parsers.DocumentBuilderFactory.newInstance().apply { isNamespaceAware = true }
            .newDocumentBuilder().parse(File(main, "AndroidManifest.xml"))
        assertEquals("manifest", doc.documentElement.tagName)
        val services = doc.getElementsByTagName("service").length
        assertEquals(1, services)
    }

    @Test fun newModuleHasNoNetworkSendOrAccessibilityCode() {
        val banned = listOf(
            "java.net", "HttpURLConnection", "okhttp", "Socket", "WorkManager", "sendTextMessage", "SmsManager",
            "AccessibilityService", "AccessibilityNodeInfo", "performAction", "dispatchGesture", "cancelNotification",
            "snoozeNotification", "ACTION_SENDTO", "RemoteInput", "PendingIntent", "startActivity(Intent.createChooser",
        )
        File(main, "java/com/zozpro/flowbridge/notif").walkTopDown().filter { it.isFile && it.extension == "kt" }.forEach { f ->
            val body = f.readText().lines().filter { l -> !l.trimStart().startsWith("*") && !l.trimStart().startsWith("//") && !l.trimStart().startsWith("/*") }.joinToString("\n")
            banned.forEach { b -> assertFalse("${f.name} contains $b", body.contains(b)) }
        }
    }
}
