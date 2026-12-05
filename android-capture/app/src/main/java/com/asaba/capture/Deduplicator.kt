package com.asaba.capture

import java.security.MessageDigest
import java.text.Normalizer
import java.util.Locale

class Deduplicator(private val clock: () -> Long = { System.nanoTime() / 1_000_000 }) {
    private val seen = mutableMapOf<String, Long>()
    private val whitespace = Regex("[\\s\\p{Z}]+")

    @Synchronized
    fun isDuplicate(kind: String, text: String): Boolean {
        val now = clock()
        seen.entries.removeAll { now - it.value >= 120_000 }
        val normalized = Normalizer.normalize(text, Normalizer.Form.NFKC)
            .replace(whitespace, " ").trim().lowercase(Locale.ROOT)
        val fingerprint = MessageDigest.getInstance("SHA-256")
            .digest("$kind\u0000$normalized".toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
        return seen.putIfAbsent(fingerprint, now) != null
    }
}
