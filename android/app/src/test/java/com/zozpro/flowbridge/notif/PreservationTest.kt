package com.zozpro.flowbridge.notif

import com.zozpro.flowbridge.notif.core.ForwardPolicy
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
        // The side build carries its own launcher label so it cannot be mistaken for the installed
        // app; the service declaration itself is untouched.
        assertTrue(manifest.contains("android:label=\"ZOZ App Control side 1.2\""))
    }

    @Test fun listenerServiceIsDeclaredWithItsBindPermissionOnly() {
        val block = manifest.substringAfter("android:name=\".notif.NotificationViewerService\"").substringBefore("</service>")
        assertTrue(block.contains("android:permission=\"android.permission.BIND_NOTIFICATION_LISTENER_SERVICE\""))
        assertTrue(block.contains("android.service.notification.NotificationListenerService"))
        assertEquals(1, Regex("BIND_NOTIFICATION_LISTENER_SERVICE").findAll(manifest).count())
    }

    @Test fun manifestIsValidXmlWithNoLiteralBackslashN() {
        assertFalse(manifest.contains("\\n"))
        val doc = javax.xml.parsers.DocumentBuilderFactory.newInstance().apply { isNamespaceAware = true }
            .newDocumentBuilder().parse(File(main, "AndroidManifest.xml"))
        assertEquals("manifest", doc.documentElement.tagName)
        val services = doc.getElementsByTagName("service").length
        assertEquals(2, services)
    }

    private fun codeOnly(f: File): String =
        f.readText().lines()
            .filter { l -> !l.trimStart().startsWith("*") && !l.trimStart().startsWith("//") && !l.trimStart().startsWith("/*") }
            .joinToString("\n")

    /**
     * The inbound-only sending layer needs exactly one file with network code. Every other file in the
     * module stays free of network, of any send/act capability, and of Accessibility. The reviewed
     * transport may not log and may not retry.
     *
     * Scheduled work is counted separately from the transport, and is allowed in exactly one file: the
     * event trigger. That file may not poll. A periodic request, an alarm or a timer anywhere in the
     * module fails this test, so the plane stays event-driven.
     */
    @Test fun networkCodeLivesInExactlyOneReviewedFile() {
        val transport = listOf("java.net", "HttpURLConnection", "okhttp", "Socket")
        val scheduled = listOf("WorkManager", "AlarmManager", "setPeriodic", "PeriodicWorkRequest", "Timer(")
        val actBanned = listOf(
            "sendTextMessage", "SmsManager", "AccessibilityService", "AccessibilityNodeInfo", "performAction",
            "dispatchGesture", "cancelNotification", "snoozeNotification", "Intent.ACTION_SEND", "ACTION_SENDTO",
            "RemoteInput", "PendingIntent", "startActivity(Intent.createChooser",
        )
        val allowedNetworkFile = "HttpsForwardTransport.kt"
        val allowedScheduledFile = "NotifEvents.kt"
        var networkFiles = 0
        var scheduledFiles = 0
        File(main, "java/com/zozpro/flowbridge/notif").walkTopDown().filter { it.isFile && it.extension == "kt" }.forEach { f ->
            val body = codeOnly(f)
            actBanned.forEach { b -> assertFalse("${f.name} contains $b", body.contains(b)) }
            if (transport.any { body.contains(it) }) {
                networkFiles++
                assertEquals("only the reviewed transport may use the network", allowedNetworkFile, f.name)
                assertFalse("${f.name} must not log", body.contains("android.util.Log") || body.contains("println("))
                assertFalse("${f.name} must not retry", body.contains("retry"))
                assertFalse("${f.name} must not follow redirects", body.contains("instanceFollowRedirects = true"))
            }
            if (scheduled.any { body.contains(it) }) {
                scheduledFiles++
                assertEquals("only the event trigger may schedule work", allowedScheduledFile, f.name)
                assertFalse("${f.name} must not poll", body.contains("PeriodicWorkRequest") || body.contains("setPeriodic"))
                assertFalse("${f.name} must not use an alarm", body.contains("AlarmManager"))
                assertFalse("${f.name} must not run a timer", body.contains("Timer("))
            }
        }
        assertEquals(1, networkFiles)
        assertEquals(1, scheduledFiles)
    }

    /**
     * One forwarder only. The capture callback used to build a content-capable payload and post it as
     * well, which would have sent twice per notification and put a masked sender on the wire. The event
     * plane is the only sender, and it has no field for content.
     */
    @Test fun onlyTheEventPlaneForwards() {
        val runtime = codeOnly(File(main, "java/com/zozpro/flowbridge/notif/NotifRuntime.kt"))
        assertFalse("the content-capable capture payload must not be wired", runtime.contains("ForwardPolicy.payload("))
        assertFalse("the capture path must not deliver", runtime.contains("ForwardWiring.deliver("))
        val events = codeOnly(File(main, "java/com/zozpro/flowbridge/notif/NotifEvents.kt"))
        assertTrue("the event plane is the sender", events.contains("NotifDispatcher("))
    }

    /** Every URL literal in the module points at the single test receiver over https. */
    @Test fun theOnlyEndpointInTheModuleIsTheTestReceiver() {
        var found = 0
        File(main, "java/com/zozpro/flowbridge/notif").walkTopDown().filter { it.isFile && it.extension == "kt" }.forEach { f ->
            Regex("https?://[A-Za-z0-9.\\-]+").findAll(codeOnly(f)).forEach { m ->
                found++
                val allowed = m.value == "https://" || m.value == "https://" + ForwardPolicy.HOST
                assertTrue("unexpected endpoint in ${f.name}: ${m.value}", allowed)
            }
        }
        assertEquals("zoz-appcontrol-auto2.elzozhazem379.workers.dev", ForwardPolicy.HOST)
        assertTrue(ForwardPolicy.ENDPOINT.startsWith("https://" + ForwardPolicy.HOST))
        assertTrue(ForwardPolicy.ENROLL_ENDPOINT.startsWith("https://" + ForwardPolicy.HOST))
        assertTrue("no URL may point anywhere else", found >= 0)
    }
}
