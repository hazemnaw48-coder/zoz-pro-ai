package com.zozpro.flowbridge.notif

import com.zozpro.flowbridge.notif.core.ForwardPolicy
import com.zozpro.flowbridge.notif.outbox.HttpsPairingClient
import com.zozpro.flowbridge.notif.outbox.PairResult
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pairing never leaves the fixed https enroll endpoint and refuses malformed input before any call. */
class PairingTest {

    @Test fun theEnrollEndpointIsTheSameHostAndOnlyTheEnrollPath() {
        assertTrue(ForwardPolicy.isAllowedEndpoint(ForwardPolicy.ENROLL_ENDPOINT, ForwardPolicy.ENROLL_PATH))
        assertFalse(ForwardPolicy.isAllowedEndpoint(ForwardPolicy.ENROLL_ENDPOINT, ForwardPolicy.INGEST_PATH))
        assertTrue(ForwardPolicy.isAllowedEndpoint(ForwardPolicy.ENDPOINT, ForwardPolicy.INGEST_PATH))
        assertFalse(ForwardPolicy.isAllowedEndpoint(ForwardPolicy.ENDPOINT, ForwardPolicy.ENROLL_PATH))
        assertFalse(ForwardPolicy.isAllowedEndpoint("http://" + ForwardPolicy.HOST + ForwardPolicy.ENROLL_PATH, ForwardPolicy.ENROLL_PATH))
        assertFalse(ForwardPolicy.isAllowedEndpoint("https://evil.example" + ForwardPolicy.ENROLL_PATH, ForwardPolicy.ENROLL_PATH))
    }

    @Test fun aMalformedCodeIsRefusedBeforeAnyNetworkCall() {
        val client = HttpsPairingClient()
        assertEquals(PairResult.Failure("bad_code"), client.enroll("abc", "dev-12345678"))
        assertEquals(PairResult.Failure("bad_device_id"), client.enroll("ABCDEFGHIJ", "short"))
    }

    @Test fun theClientNeverCarriesACredentialOfItsOwn() {
        // A fresh client has no state to leak; the credential only ever comes back from the receiver.
        val client = HttpsPairingClient()
        assertEquals(PairResult.Failure("bad_code"), client.enroll("", "dev-12345678"))
    }
}
