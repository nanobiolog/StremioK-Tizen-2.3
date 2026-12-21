package com.stremiok.phoneserver.core

import java.net.Inet4Address
import java.net.NetworkInterface
import java.net.URLEncoder
import java.util.Locale

data class ByteRange(
    val start: Long,
    val end: Long,
    val partial: Boolean
) {
    val length: Long get() = (end - start) + 1L
}

object NetUtils {
    private val VIDEO_EXTS = setOf("mkv", "mp4", "m4v", "avi", "mov", "webm", "ts", "wmv", "mpg", "mpeg")
    private val INFO_HASH_REGEX = Regex("^[a-fA-F0-9]{40}$")

    fun isValidInfoHash(hash: String?): Boolean = hash != null && INFO_HASH_REGEX.matches(hash.trim())

    fun parseRangeHeader(header: String?, fileSize: Long): ByteRange? {
        if (fileSize <= 0L) return null
        if (header.isNullOrBlank()) {
            return ByteRange(0L, fileSize - 1L, partial = false)
        }
        val trimmed = header.trim()
        if (!trimmed.startsWith("bytes=", ignoreCase = true)) {
            return ByteRange(0L, fileSize - 1L, partial = false)
        }
        val spec = trimmed.substring(6).split(',')[0].trim()
        val dash = spec.indexOf('-')
        if (dash < 0) return null
        val startPart = spec.substring(0, dash).trim()
        val endPart = spec.substring(dash + 1).trim()
        return try {
            if (startPart.isEmpty()) {
                val suffix = endPart.toLong()
                if (suffix <= 0L) return null
                val start = (fileSize - suffix).coerceAtLeast(0L)
                ByteRange(start, fileSize - 1L, partial = true)
            } else {
                val start = startPart.toLong()
                if (start < 0L || start >= fileSize) return null
                val end = if (endPart.isEmpty()) {
                    fileSize - 1L
                } else {
                    endPart.toLong().coerceAtMost(fileSize - 1L)
                }
                if (end < start) return null
                ByteRange(start, end, partial = true)
            }
        } catch (_: NumberFormatException) {
            null
        }
    }

    fun mimeTypeFor(fileName: String): String {
        val ext = fileName.substringAfterLast('.', "").lowercase(Locale.ROOT)
        return when (ext) {
            "mkv" -> "video/x-matroska"
            "mp4", "m4v" -> "video/mp4"
            "avi" -> "video/x-msvideo"
            "mov" -> "video/quicktime"
            "webm" -> "video/webm"
            "ts" -> "video/mp2t"
            "wmv" -> "video/x-ms-wmv"
            "mpg", "mpeg" -> "video/mpeg"
            else -> "application/octet-stream"
        }
    }

    fun chooseVideoFileIndex(files: List<Pair<String, Long>>, requestedIdx: Int): Int {
        if (files.isEmpty()) return -1
        if (requestedIdx in files.indices) {
            val (name, size) = files[requestedIdx]
            if (size > 0L) {
                val ext = name.substringAfterLast('.', "").lowercase(Locale.ROOT)
                if (ext in VIDEO_EXTS || files.size == 1) return requestedIdx
            }
        }
        var bestVideoIdx = -1
        var bestVideoSize = -1L
        var bestAnyIdx = -1
        var bestAnySize = -1L

        for (i in files.indices) {
            val (path, size) = files[i]
            val lower = path.lowercase(Locale.ROOT)
            val ext = lower.substringAfterLast('.', "")
            if (size > bestAnySize) {
                bestAnySize = size
                bestAnyIdx = i
            }
            val isSample = lower.contains("/sample") || lower.contains("sample.") || lower.contains("-sample")
            if (ext in VIDEO_EXTS && (!isSample || bestVideoIdx < 0) && size > bestVideoSize) {
                bestVideoSize = size
                bestVideoIdx = i
            }
        }
        return if (bestVideoIdx >= 0) bestVideoIdx else bestAnyIdx
    }

    fun selectEffectiveProfile(
        base: ThermalProfile,
        autoCool: Boolean,
        tempC: Float,
        androidThermalStatus: Int,
        wasCooling: Boolean
    ): ThermalProfile {
        if (!autoCool) return base
        // PowerManager.THERMAL_STATUS_MODERATE = 2, SEVERE = 3, CRITICAL = 4
        if (tempC >= 42.0f || androidThermalStatus >= 3) {
            return ThermalProfile.COOLDOWN
        }
        if (tempC >= 39.0f || androidThermalStatus == 2) {
            return if (base == ThermalProfile.COOLDOWN) ThermalProfile.COOLDOWN else ThermalProfile.ECO
        }
        // Hysteresis: stay in cool profile until temperature drops below 37°C
        if (wasCooling && tempC >= 37.0f && androidThermalStatus >= 1) {
            return ThermalProfile.ECO
        }
        return base
    }

    fun buildMagnetUri(
        infoHash: String,
        trackers: List<String>,
        peers: List<String>,
        name: String?
    ): String {
        val cleanHash = infoHash.trim().lowercase(Locale.ROOT)
        val sb = StringBuilder("magnet:?xt=urn:btih:").append(cleanHash)
        if (!name.isNullOrBlank()) {
            sb.append("&dn=").append(URLEncoder.encode(name.take(100), "UTF-8"))
        }
        val seen = HashSet<String>()
        for (raw in trackers) {
            val tr = raw.trim().removePrefix("tracker:")
            if ((tr.startsWith("udp://", true) || tr.startsWith("http://", true) || tr.startsWith("https://", true)) &&
                seen.add(tr.lowercase(Locale.ROOT))
            ) {
                sb.append("&tr=").append(URLEncoder.encode(tr, "UTF-8"))
                if (seen.size >= 16) break
            }
        }
        var peerCount = 0
        for (raw in peers) {
            val p = raw.trim().removePrefix("peer:").removePrefix("x.pe:")
            if (p.matches(Regex("^\\d+\\.\\d+\\.\\d+\\.\\d+:\\d+$"))) {
                sb.append("&x.pe=").append(URLEncoder.encode(p, "UTF-8"))
                if (++peerCount >= 12) break
            }
        }
        return sb.toString()
    }

    fun getLocalIpv4Addresses(): List<String> {
        val preferred = mutableListOf<String>()
        val fallback = mutableListOf<String>()
        try {
            val interfaces = NetworkInterface.getNetworkInterfaces() ?: return emptyList()
            for (nif in interfaces) {
                if (!nif.isUp || nif.isLoopback) continue
                val ifName = nif.name.lowercase(Locale.ROOT)
                val isWifiOrLan = ifName.startsWith("wlan") || ifName.startsWith("eth") || ifName.startsWith("ap")
                for (addr in nif.inetAddresses) {
                    if (addr is Inet4Address && !addr.isLoopbackAddress) {
                        val ip = addr.hostAddress ?: continue
                        if (isWifiOrLan && isPrivateIpv4(ip)) {
                            preferred.add(ip)
                        } else if (isPrivateIpv4(ip)) {
                            fallback.add(ip)
                        }
                    }
                }
            }
        } catch (_: Exception) {
        }
        return (preferred + fallback).distinct()
    }

    fun isPrivateIpv4(ip: String): Boolean {
        val parts = ip.split('.')
        if (parts.size != 4) return false
        val a = parts[0].toIntOrNull() ?: return false
        val b = parts[1].toIntOrNull() ?: return false
        return a == 10 || (a == 192 && b == 168) || (a == 172 && b in 16..31)
    }

    fun formatBytes(bytes: Long): String {
        if (bytes <= 0L) return "0 B"
        val units = arrayOf("B", "KB", "MB", "GB", "TB")
        var value = bytes.toDouble()
        var idx = 0
        while (value >= 1024.0 && idx < units.lastIndex) {
            value /= 1024.0
            idx++
        }
        return if (idx == 0) {
            String.format(Locale.US, "%.0f %s", value, units[idx])
        } else {
            String.format(Locale.US, "%.1f %s", value, units[idx])
        }
    }

    fun formatSpeed(bps: Long): String = "${formatBytes(bps.coerceAtLeast(0L))}/sn"
}
