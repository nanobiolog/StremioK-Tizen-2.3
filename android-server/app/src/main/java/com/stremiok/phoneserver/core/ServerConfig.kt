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
        labelTr = "Otomatik Tasarruf",
        shortTr = "Tasarruf",
        connectionsLimit = 48,
        uploadRateLimitBps = 48 * 1024,
        downloadRateLimitBps = 4500 * 1024,
        dhtUploadRateLimitBps = 6 * 1024,
        maxOutRequestQueue = 260,
        hashingThreads = 1,
        aioThreads = 2,
        tickIntervalMs = 550,
        readAheadBytes = 32L * 1024L * 1024L,
        enableLsd = false
    ),
    BALANCED(
        id = "balanced",
        labelTr = "Otomatik Optimum",
        shortTr = "Optimum",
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
        connectionsLimit = 26,
        uploadRateLimitBps = 8 * 1024,
        downloadRateLimitBps = 2200 * 1024,
        dhtUploadRateLimitBps = 2 * 1024,
        maxOutRequestQueue = 100,
        hashingThreads = 1,
        aioThreads = 1,
        tickIntervalMs = 900,
        readAheadBytes = 20L * 1024L * 1024L,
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
    val selectedTvName: String = "",
    val tmdbKey: String = "",
    val mdblistKey: String = "",
    val omdbKey: String = ""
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
        profile = ThermalProfile.BALANCED,
        autoCool = true,
        keepWifiAwake = prefs.getBoolean("keep_wifi_awake", true),
        autoCleanCache = prefs.getBoolean("auto_clean_cache", true),
        downloadCapMbps = 0,
        readAheadMb = 0,
        selectedClientId = prefs.getString("selected_client_id", "") ?: "",
        selectedTvIp = prefs.getString("selected_tv_ip", "") ?: "",
        selectedTvName = prefs.getString("selected_tv_name", "") ?: "",
        tmdbKey = prefs.getString("tmdb_key", "") ?: "",
        mdblistKey = prefs.getString("mdblist_key", "") ?: "",
        omdbKey = prefs.getString("omdb_key", "") ?: ""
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
            .putString("tmdb_key", settings.tmdbKey)
            .putString("mdblist_key", settings.mdblistKey)
            .putString("omdb_key", settings.omdbKey)
            .apply()
    }

    fun hasPendingKeysPush(): Boolean = prefs.getBoolean("pending_keys_push", false)
    fun setPendingKeysPush(pending: Boolean) {
        prefs.edit().putBoolean("pending_keys_push", pending).apply()
    }

    fun serverId(): String {
        val existing = prefs.getString("server_id", null)
        if (!existing.isNullOrBlank()) return existing
        val created = "srv-" + java.util.UUID.randomUUID().toString().replace("-", "").take(12)
        prefs.edit().putString("server_id", created).apply()
        return created
    }
}
