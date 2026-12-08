package com.zozpro.flowbridge.net

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test
import java.net.URI

/**
 * The control plane must talk to the standalone Worker + D1, never to the Supabase function that
 * answers 402. These assertions are cheap and they fail loudly if someone edits the constant back.
 */
class EngineEndpointsTest {

    @Test
    fun controlApiTargetsTheWorkerOverHttps() {
        val uri = URI(EngineEndpoints.CONTROL_API)
        assertEquals("https", uri.scheme)
        assertEquals("zoz-appcontrol-auto2.elzozhazem379.workers.dev", uri.host)
        assertEquals("/functions/v1/zoz-pro-device-agent", uri.path)
        assertEquals(-1, uri.port)
        assertNull(uri.userInfo)
        assertNull(uri.query)
    }

    @Test
    fun controlApiCarriesNoSupabaseReference() {
        assertFalse(EngineEndpoints.CONTROL_API.contains("supabase", ignoreCase = true))
        assertFalse(EngineEndpoints.CONTROL_HOST.contains("supabase", ignoreCase = true))
    }

    @Test
    fun workerKeepsTheLegacyActionPath() {
        // The Worker router dispatches the action API on this exact path; changing it means 404.
        assertEquals(EngineEndpoints.CONTROL_PATH, URI(EngineEndpoints.CONTROL_API).path)
        assertEquals("https://" + EngineEndpoints.CONTROL_HOST + EngineEndpoints.CONTROL_PATH, EngineEndpoints.CONTROL_API)
    }
}
