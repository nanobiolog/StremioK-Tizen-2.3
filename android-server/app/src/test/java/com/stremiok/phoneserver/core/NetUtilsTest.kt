package com.stremiok.phoneserver.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NetUtilsTest {
    @Test
    fun parseRangeHandlesAllForms() {
        val full = NetUtils.parseRangeHeader(null, 1000L)
        assertNotNull(full)
        assertEquals(0L, full!!.start)
        assertEquals(999L, full.end)
        assertFalse(full.partial)

        val openEnd = NetUtils.parseRangeHeader("bytes=250-", 1000L)
        assertNotNull(openEnd)
        assertEquals(250L, openEnd!!.start)
        assertEquals(999L, openEnd.end)
        assertTrue(openEnd.partial)

        val bounded = NetUtils.parseRangeHeader("bytes=10-19", 1000L)
        assertNotNull(bounded)
        assertEquals(10L, bounded!!.length)

        val suffix = NetUtils.parseRangeHeader("bytes=-100", 1000L)
        assertNotNull(suffix)
        assertEquals(900L, suffix!!.start)
        assertEquals(999L, suffix.end)

        assertNull(NetUtils.parseRangeHeader("bytes=1000-", 1000L))
        assertNull(NetUtils.parseRangeHeader("bytes=500-200", 1000L))
    }

    @Test
    fun chooseVideoFileSkipsSamplesAndNonVideos() {
        val files = listOf(
            "readme.txt" to 1024L,
            "Sample/movie.sample.mkv" to 50_000_000L,
            "Movie.2026.1080p.mkv" to 2_500_000_000L,
            "subs/turkish.srt" to 85_000L
        )
        assertEquals(2, NetUtils.chooseVideoFileIndex(files, -1))
        assertEquals(2, NetUtils.chooseVideoFileIndex(files, 0)) // ignores .txt request
        assertEquals(2, NetUtils.chooseVideoFileIndex(files, 2))
    }

    @Test
    fun thermalPolicyAppliesHysteresis() {
        assertEquals(
            ThermalProfile.BALANCED,
            NetUtils.selectEffectiveProfile(ThermalProfile.BALANCED, true, 35.0f, 0, false)
        )
        assertEquals(
            ThermalProfile.ECO,
            NetUtils.selectEffectiveProfile(ThermalProfile.FAST, true, 39.5f, 0, false)
        )
        assertEquals(
            ThermalProfile.COOLDOWN,
            NetUtils.selectEffectiveProfile(ThermalProfile.BALANCED, true, 41.8f, 0, true)
        )
        assertEquals(
            ThermalProfile.ECO,
            NetUtils.selectEffectiveProfile(ThermalProfile.BALANCED, true, 37.5f, 1, true)
        )
        assertEquals(
            ThermalProfile.FAST,
            NetUtils.selectEffectiveProfile(ThermalProfile.FAST, false, 44.0f, 3, false)
        )
    }

    @Test
    fun magnetAndMimeWork() {
        val magnet = NetUtils.buildMagnetUri(
            infoHash = "0123456789ABCDEF0123456789abcdef01234567",
            trackers = listOf("tracker:udp://tracker.opentrackr.org:1337/announce", "udp://tracker.opentrackr.org:1337/announce"),
            peers = listOf("x.pe:1.2.3.4:6881", "bad-peer"),
            name = "Test Film"
        )
        assertTrue(magnet.startsWith("magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567"))
        assertTrue(magnet.contains("&tr="))
        assertTrue(magnet.contains("&x.pe=1.2.3.4%3A6881"))
        assertFalse(magnet.contains("bad-peer"))
        assertEquals("video/x-matroska", NetUtils.mimeTypeFor("Film.1080p.MKV"))
        assertEquals("video/mp4", NetUtils.mimeTypeFor("Clip.mp4"))
    }
}
