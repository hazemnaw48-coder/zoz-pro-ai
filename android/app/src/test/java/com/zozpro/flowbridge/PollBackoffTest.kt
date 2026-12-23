package com.zozpro.flowbridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PollBackoffTest {
    @Test
    fun firstEmptyPollKeepsTheCurrentFifteenSecondCadence() {
        assertEquals(15_000L, PollBackoff.idleDelayMs(1))
    }

    @Test
    fun backoffDoublesThenStopsAtSixtySeconds() {
        assertEquals(30_000L, PollBackoff.idleDelayMs(2))
        assertEquals(60_000L, PollBackoff.idleDelayMs(3))
        assertEquals(60_000L, PollBackoff.idleDelayMs(4))
        assertEquals(60_000L, PollBackoff.idleDelayMs(1000))
    }

    @Test
    fun delayNeverDropsBelowBaseOrExceedsMax() {
        for (streak in 0..50) {
            val d = PollBackoff.idleDelayMs(streak)
            assertTrue(d >= PollBackoff.BASE_DELAY_MS && d <= PollBackoff.MAX_DELAY_MS)
        }
    }

    @Test
    fun activityDelaysAreShorterThanTheBaseCadence() {
        assertTrue(PollBackoff.ACTIVITY_DELAY_MS < PollBackoff.BASE_DELAY_MS)
    }
}
