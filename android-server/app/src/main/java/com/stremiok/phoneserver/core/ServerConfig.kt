package com.stremiok.phoneserver.core

import android.content.Context
import android.content.SharedPreferences

enum class ThermalProfile(
    val id: String,
    val labelTr: String,
    val shortTr: String,
    val connectionsLimit: Int,
    val uploadRateLimitBps: Int,
    val downloadRateLimitBps: Int,
    val dhtUploadRateLimitBps: Int,
    val maxOutRequestQueue: Int,
    val hashingThreads: Int,
    val aioThreads: Int,
    val tickIntervalMs: Int,
    val readAheadBytes: Long,
    val enableLsd: Boolean
) {
    ECO(
        id = "eco",
        labelTr = "Eko (En Serin)",
        shortTr = "Eko",
        connectionsLimit = 32,
        uploadRateLimitBps = 32 * 1024,
        downloadRateLimitBps = 3 * 1024 * 1024,
        dhtUploadRateLimitBps = 4 * 1024,
        maxOutRequestQueue = 120,
        hashingThreads = 1,
        aioThreads = 2,
        tickIntervalMs = 750,
        readAheadBytes = 24L * 1024L * 1024L,
        enableLsd = false
    ),
    BALANCED(
        id = "balanced",
        labelTr = "Dengeli (Önerilen)",
        shortTr = "Dengeli",
        connectionsLimit = 80,
        uploadRateLimitBps = 96 * 1024,
        downloadRateLimitBps = 8 * 1024 * 1024,
        dhtUploadRateLimitBps = 12 * 1024,
        maxOutRequestQueue = 500,
        hashingThreads = 1,
        aioThreads = 3,
        tickIntervalMs = 400,
        readAheadBytes = 64L * 1024L * 1024L,
        enableLsd = true
    ),
    FAST(
        id = "fast",
        labelTr = "Hızlı (Yüksek Bant)",
        shortTr = "Hızlı",
        connectionsLimit = 120,
        uploadRateLimitBps = 192 * 1024,
        downloadRateLimitBps = 20 * 1024 * 1024,
        dhtUploadRateLimitBps = 20 * 1024,
        maxOutRequestQueue = 800,
        hashingThreads = 2,
        aioThreads = 4,
        tickIntervalMs = 300,
        readAheadBytes = 128L * 1024L * 1024L,
        enableLsd = true
    ),
    COOLDOWN(
        id = "cooldown",
        labelTr = "Soğutma Koruması",
        shortTr = "Soğutma",
        connectionsLimit = 20,
        uploadRateLimitBps = 1024,
        downloadRateLimitBps = 2 * 1024 * 1024,
        dhtUploadRateLimitBps = 2 * 1024,
        maxOutRequestQueue = 80,
        hashingThreads = 1,
        aioThreads = 1,
        tickIntervalMs = 1000,
        readAheadBytes = 16L * 1024L * 1024L,
        enableLsd = false
    );

    companion object {
        fun fromId(id: String?): ThermalProfile = when (id) {
            ECO.id -> ECO
            FAST.id -> FAST
            else -> BALANCED
        }
    }
}

data class AppSettings(
    val port: Int = DEFAULT_PORT,
    val profile: ThermalProfile = ThermalProfile.BALANCED,
    val autoCool: Boolean = true,
    val keepWifiAwake: Boolean = true,
    val autoCleanCache: Boolean = true,
    val downloadCapMbps: Int = 0, // 0 = use profile default
    val readAheadMb: Int = 0,     // 0 = use profile default
    val selectedClientId: String = "",
    val selectedTvIp: String = "",
    val selectedTvName: String = ""
) {
    companion object {
        const val DEFAULT_PORT = 18420
        val FALLBACK_PORTS = intArrayOf(18420, 18421, 18422, 18423, 18424)
    }
}

class SettingsStore(context: Context) {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences("stremio_server_prefs", Context.MODE_PRIVATE)

    fun load(): AppSettings = AppSettings(
        port = prefs.getInt("port", AppSettings.DEFAULT_PORT).coerceIn(1024, 65530),
        profile = ThermalProfile.fromId(prefs.getString("profile", ThermalProfile.BALANCED.id)),
        autoCool = prefs.getBoolean("auto_cool", true),
        keepWifiAwake = prefs.getBoolean("keep_wifi_awake", true),
        autoCleanCache = prefs.getBoolean("auto_clean_cache", true),
        downloadCapMbps = prefs.getInt("download_cap_mbps", 0),
        readAheadMb = prefs.getInt("read_ahead_mb", 0),
        selectedClientId = prefs.getString("selected_client_id", "") ?: "",
        selectedTvIp = prefs.getString("selected_tv_ip", "") ?: "",
        selectedTvName = prefs.getString("selected_tv_name", "") ?: ""
    )

    fun save(settings: AppSettings) {
        prefs.edit()
            .putInt("port", settings.port)
            .putString("profile", settings.profile.id)
            .putBoolean("auto_cool", settings.autoCool)
            .putBoolean("keep_wifi_awake", settings.keepWifiAwake)
            .putBoolean("auto_clean_cache", settings.autoCleanCache)
            .putInt("download_cap_mbps", settings.downloadCapMbps)
            .putInt("read_ahead_mb", settings.readAheadMb)
            .putString("selected_client_id", settings.selectedClientId)
            .putString("selected_tv_ip", settings.selectedTvIp)
            .putString("selected_tv_name", settings.selectedTvName)
            .apply()
    }

    fun serverId(): String {
        val existing = prefs.getString("server_id", null)
        if (!existing.isNullOrBlank()) return existing
        val created = "srv-" + java.util.UUID.randomUUID().toString().replace("-", "").take(12)
        prefs.edit().putString("server_id", created).apply()
        return created
    }
}
