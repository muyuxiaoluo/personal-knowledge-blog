package com.asaba.capture

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DeduplicatorTest {
    @Test fun ignoresTheSameNormalizedNotificationFor120Seconds() {
        var now = 0L
        val deduplicator = Deduplicator { now }
        assertFalse(deduplicator.isDuplicate("expense", "[微信]  消费　１８ 元"))
        now = 119_999
        assertTrue(deduplicator.isDuplicate("expense", "[微信] 消费 18 元"))
        assertFalse(deduplicator.isDuplicate("note", "[微信] 消费 18 元"))
        assertFalse(deduplicator.isDuplicate("expense", "[微信] 消费 19 元"))
        now = 120_000
        assertFalse(deduplicator.isDuplicate("expense", "[微信] 消费 18 元"))
    }
}
