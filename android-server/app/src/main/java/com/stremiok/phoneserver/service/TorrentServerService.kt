package com.stremiok.phoneserver.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Binder
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import com.stremiok.phoneserver.R
import com.stremiok.phoneserver.core.AppSettings
import com.stremiok.phoneserver.core.ClientRegistry
import com.stremiok.phoneserver.core.LocalHttpServer
import com.stremiok.phoneserver.core.NetUtils
import com.stremiok.phoneserver.core.SessionSnapshot
import com.stremiok.phoneserver.core.SettingsStore
import com.stremiok.phoneserver.core.ThermalMonitor
import com.stremiok.phoneserver.core.ThermalSnapshot
import com.stremiok.phoneserver.core.TorrentEngine
import com.stremiok.phoneserver.core.TvClientInfo
import com.stremiok.phoneserver.ui.MainActivity
import java.util.concurrent.CopyOnWriteArrayList

data class ServerUiState(
    val running: Boolean = false,
    val ip: String = "",
    val port: Int = AppSettings.DEFAULT_PORT,
    val error: String = "",
    val settings: AppSettings = AppSettings(),
    val thermal: ThermalSnapshot? = null,
    val session: SessionSnapshot = SessionSnapshot(),
    val standby: SessionSnapshot = SessionSnapshot(),
    val clients: List<TvClientInfo> = emptyList(),
    val cacheBytes: Long = 0L,
    val tvAutoStatus: String = ""
)

class TorrentServerService : Service() {
    inner class LocalBinder : Binder() {
        fun service(): TorrentServerService = this@TorrentServerService
    }

    private val binder = LocalBinder()
    private val listeners = CopyOnWriteArrayList<(ServerUiState) -> Unit>()

    private lateinit var settingsStore: SettingsStore
    private lateinit var thermalMonitor: ThermalMonitor
    private lateinit var clientRegistry: ClientRegistry
    private lateinit var torrentEngine: TorrentEngine
    private lateinit var httpServer: LocalHttpServer

    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var running = false
    private var lastError = ""
    private var lastNotifyMs = 0L
    private var lastOverheatNotifyMs = 0L
    @Volatile private var tvAutoStatus = ""
    private val bgExecutor = java.util.concurrent.Executors.newSingleThreadExecutor { r ->
        Thread(r, "stremio-tv-auto").apply { isDaemon = true }
    }

    private val stateThreadHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private val uiTicker = object : Runnable {
        override fun run() {
            if (!running) return
            torrentEngine.cleanupStaleIfIdle()
            updateLocksForActivity()
            notifyListeners()
            updateNotification(force = false)
            // Update every 1.2s when streaming, 3.5s when idle to minimize wakeups and heat
            val delay = if (torrentEngine.isStreamingActive()) 1200L else 3500L
            stateThreadHandler.postDelayed(this, delay)
        }
    }

    private val engineListener: (SessionSnapshot) -> Unit = {
        stateThreadHandler.post {
            updateLocksForActivity()
            notifyListeners()
            updateNotification(force = false)
        }
    }

    private val thermalListener: (ThermalSnapshot) -> Unit = { snap ->
        stateThreadHandler.post {
            maybeNotifyOverheat(snap)
            notifyListeners()
            updateNotification(force = false)
        }
    }

    private fun maybeNotifyOverheat(snap: ThermalSnapshot) {
        if (!snap.overheatWarning || !torrentEngine.isStreamingActive()) return
        val now = System.currentTimeMillis()
        if (now - lastOverheatNotifyMs < 90_000L) return
        lastOverheatNotifyMs = now
        clientRegistry.enqueueSwitchLowerQuality(snap.tempC)
        updateNotification(force = true)
    }

    private fun autoConnectSavedOrScanTv() {
        val cfg = settingsStore.load()
        bgExecutor.execute {
            if (cfg.selectedTvIp.isNotBlank()) {
                tvAutoStatus = "Kayıtlı TV’ye bağlanılıyor…"
                stateThreadHandler.post { notifyListeners() }
                val direct = com.stremiok.phoneserver.core.SamsungTvDiscovery.probeSamsungTv(cfg.selectedTvIp)
                if (direct != null) {
                    val savedName = direct.name.ifBlank { cfg.selectedTvName.ifBlank { "Samsung TV" } }
                    settingsStore.save(settingsStore.load().copy(selectedTvIp = direct.ip, selectedTvName = savedName))
                    clientRegistry.selectTvByIp(direct.ip)
                    tvAutoStatus = "Otomatik bağlandı: $savedName"
                } else {
                    tvAutoStatus = "Kayıtlı TV bekleniyor (${cfg.selectedTvIp})"
                }
                stateThreadHandler.post { notifyListeners() }
                return@execute
            }
            // No saved TV IP yet -> scan LAN once and save the first discovered TV automatically!
            tvAutoStatus = "Ağdaki TV otomatik aranıyor…"
            stateThreadHandler.post { notifyListeners() }
            val found = com.stremiok.phoneserver.core.SamsungTvDiscovery.scan(applicationContext)
            val first = found.firstOrNull()
            if (first != null) {
                selectDiscoveredTv(first.ip, first.name)
                tvAutoStatus = "Bulundu ve kaydedildi: ${first.name}"
            } else {
                tvAutoStatus = "TV bulunamadı — TV Değiştir ile seçebilirsiniz"
            }
            stateThreadHandler.post { notifyListeners() }
        }
    }

    override fun onCreate() {
        super.onCreate()
        settingsStore = SettingsStore(this)
        val cfg = settingsStore.load()
        thermalMonitor = ThermalMonitor(this, cfg.profile, cfg.autoCool)
        clientRegistry = ClientRegistry(cfg.selectedClientId, cfg.selectedTvIp)
        torrentEngine = TorrentEngine(this, thermalMonitor)
        torrentEngine.addListener(engineListener)
        thermalMonitor.addListener(thermalListener)
        httpServer = LocalHttpServer(
            serverId = settingsStore.serverId(),
            torrentEngine = torrentEngine,
            thermalMonitor = thermalMonitor,
            clientRegistry = clientRegistry,
            onStateChanged = {
                stateThreadHandler.post {
                    if (settingsStore.hasPendingKeysPush() && clientRegistry.selectedOrLatest() != null) {
                        val c = settingsStore.load()
                        if (clientRegistry.enqueueSetKeys(c.tmdbKey, c.mdblistKey, c.omdbKey)) {
                            settingsStore.setPendingKeysPush(false)
                        }
                    }
                    updateLocksForActivity()
                    notifyListeners()
                    updateNotification(force = false)
                }
            }
        )
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopServerAndSelf()
                return START_NOT_STICKY
            }
            ACTION_STOP_STREAM -> {
                torrentEngine.stopActiveSession()
                clientRegistry.enqueueStopForSelected()
                updateLocksForActivity()
                notifyListeners()
                updateNotification(force = true)
                return START_STICKY
            }
            else -> startServer()
        }
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder = binder

    override fun onDestroy() {
        stateThreadHandler.removeCallbacks(uiTicker)
        bgExecutor.shutdownNow()
        releaseLocks()
        httpServer.stop()
        torrentEngine.removeListener(engineListener)
        thermalMonitor.removeListener(thermalListener)
        torrentEngine.stopEngine()
        thermalMonitor.stop()
        running = false
        super.onDestroy()
    }

    private fun startServer() {
        if (running) {
            notifyListeners()
            return
        }
        val cfg = settingsStore.load()
        thermalMonitor.start()
        torrentEngine.start(cfg)
        try {
            val bound = httpServer.start(cfg.port)
            running = true
            lastError = ""
            if (bound != cfg.port) {
                settingsStore.save(cfg.copy(port = bound))
            }
        } catch (e: Exception) {
            running = false
            lastError = e.message ?: "Sunucu başlatılamadı"
            notifyListeners()
            stopSelf()
            return
        }

        val notif = buildNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        } else {
            startForeground(NOTIF_ID, notif)
        }

        stateThreadHandler.removeCallbacks(uiTicker)
        stateThreadHandler.post(uiTicker)
        autoConnectSavedOrScanTv()
        notifyListeners()
    }

    fun stopServerAndSelf() {
        stateThreadHandler.removeCallbacks(uiTicker)
        running = false
        releaseLocks()
        httpServer.stop()
        torrentEngine.removeListener(engineListener)
        thermalMonitor.removeListener(thermalListener)
        torrentEngine.stopEngine()
        thermalMonitor.stop()
        notifyListeners()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    fun addListener(listener: (ServerUiState) -> Unit) {
        listeners.add(listener)
        listener(uiState())
    }

    fun removeListener(listener: (ServerUiState) -> Unit) {
        listeners.remove(listener)
    }

    fun uiState(): ServerUiState {
        val cfg = settingsStore.load()
        val ip = NetUtils.getLocalIpv4Addresses().firstOrNull() ?: ""
        return ServerUiState(
            running = running,
            ip = ip,
            port = if (httpServer.boundPort > 0) httpServer.boundPort else cfg.port,
            error = lastError,
            settings = cfg,
            thermal = thermalMonitor.snapshot(),
            session = torrentEngine.snapshot(),
            standby = torrentEngine.standbySnapshot(),
            clients = clientRegistry.listActive(),
            cacheBytes = torrentEngine.cacheSizeBytes(),
            tvAutoStatus = tvAutoStatus
        )
    }

    fun updateSettings(update: (AppSettings) -> AppSettings) {
        val next = update(settingsStore.load())
        settingsStore.save(next)
        thermalMonitor.updateSettings(next.profile, next.autoCool)
        torrentEngine.updateSettings(next)
        clientRegistry.selectedClientId = next.selectedClientId
        clientRegistry.selectedTvIp = next.selectedTvIp
        updateLocksForActivity()
        notifyListeners()
    }

    fun selectClient(client: TvClientInfo) {
        clientRegistry.selectClient(client.clientId, client.ip)
        settingsStore.save(
            settingsStore.load().copy(
                selectedClientId = client.clientId,
                selectedTvIp = client.ip,
                selectedTvName = client.name
            )
        )
        clientRegistry.enqueueToastForSelected("Telefon sunucusu bu TV’yi seçti")
        notifyListeners()
    }

    fun selectDiscoveredTv(ip: String, name: String) {
        clientRegistry.selectTvByIp(ip)
        settingsStore.save(
            settingsStore.load().copy(
                selectedTvIp = ip,
                selectedTvName = name,
                selectedClientId = clientRegistry.selectedClientId
            )
        )
        clientRegistry.enqueueToastForSelected("Telefon sunucusu bağlandı")
        notifyListeners()
    }

    fun sendToastToSelectedTv(message: String) {
        clientRegistry.enqueueToastForSelected(message)
    }

    fun sendKeysToTv(tmdb: String, mdblist: String, omdb: String): Boolean {
        val next = settingsStore.load().copy(
            tmdbKey = tmdb.trim(),
            mdblistKey = mdblist.trim(),
            omdbKey = omdb.trim()
        )
        settingsStore.save(next)
        val queued = clientRegistry.enqueueSetKeys(next.tmdbKey, next.mdblistKey, next.omdbKey)
        settingsStore.setPendingKeysPush(!queued)
        notifyListeners()
        return queued
    }

    fun stopActiveStream() {
        torrentEngine.stopActiveSession()
        clientRegistry.enqueueStopForSelected()
        updateLocksForActivity()
        notifyListeners()
        updateNotification(force = true)
    }

    fun clearCache(): Long {
        val freed = torrentEngine.clearAllCache()
        notifyListeners()
        return freed
    }

    private fun updateLocksForActivity() {
        val cfg = settingsStore.load()
        val streaming = torrentEngine.isStreamingActive()
        if (streaming && cfg.keepWifiAwake) {
            acquireLocks()
        } else {
            // Release WakeLock + WifiLock immediately when idle to save battery & stay cool!
            releaseLocks()
        }
    }

    private fun acquireLocks() {
        if (wakeLock == null) {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
            wakeLock = pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "StremioSunucu::StreamWake")
                ?.apply { setReferenceCounted(false) }
        }
        if (wakeLock?.isHeld == false) {
            try {
                wakeLock?.acquire(4 * 60 * 60 * 1000L)
            } catch (_: Exception) {
            }
        }
        if (wifiLock == null) {
            val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                WifiManager.WIFI_MODE_FULL_LOW_LATENCY
            } else {
                @Suppress("DEPRECATION")
                WifiManager.WIFI_MODE_FULL_HIGH_PERF
            }
            wifiLock = wm?.createWifiLock(mode, "StremioSunucu::StreamWifi")
                ?.apply { setReferenceCounted(false) }
        }
        if (wifiLock?.isHeld == false) {
            try {
                wifiLock?.acquire()
            } catch (_: Exception) {
            }
        }
    }

    private fun releaseLocks() {
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Exception) {
        }
        try {
            if (wifiLock?.isHeld == true) wifiLock?.release()
        } catch (_: Exception) {
        }
    }

    private fun notifyListeners() {
        val snap = uiState()
        for (l in listeners) {
            try {
                l(snap)
            } catch (_: Exception) {
            }
        }
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val ch = NotificationChannel(
                CHANNEL_ID,
                "Stremio Sunucu Durumu",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Yerel ağ torrent aktarım sunucusunun arka plan bildirimi"
                setShowBadge(false)
            }
            val nm = getSystemService(NotificationManager::class.java)
            nm?.createNotificationChannel(ch)
        }
    }

    private fun updateNotification(force: Boolean) {
        if (!running) return
        val now = System.currentTimeMillis()
        if (!force && now - lastNotifyMs < 2500L) return
        lastNotifyMs = now
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        nm?.notify(NOTIF_ID, buildNotification())
    }

    private fun buildNotification(): Notification {
        val state = uiState()
        val openIntent = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val stopIntent = PendingIntent.getService(
            this, 1,
            Intent(this, TorrentServerService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val title = if (state.thermal?.overheatWarning == true && state.session.active) {
            "Telefon Isındı — Düşük Kaliteye Geçiliyor"
        } else if (state.session.active) {
            "Aktarılıyor: ${state.session.title}"
        } else {
            "Stremio Sunucu Aktif"
        }
        val tempText = state.thermal?.tempC?.takeIf { it > 0f }?.let { " · ${String.format("%.1f", it)}°C" } ?: ""
        val text = if (state.session.active) {
            "${state.session.peers} eş · ${NetUtils.formatSpeed(state.session.downBps)}$tempText"
        } else {
            val addr = if (state.ip.isNotBlank()) "${state.ip}:${state.port}" else "Port ${state.port}"
            "$addr · Beklemede (Düşük Güç)$tempText"
        }
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_stream)
            .setContentTitle(title)
            .setContentText(text)
            .setOngoing(true)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openIntent)
            .addAction(0, "Durdur", stopIntent)
            .build()
    }

    companion object {
        const val CHANNEL_ID = "stremio_server_channel"
        const val NOTIF_ID = 1842
        const val ACTION_START = "com.stremiok.phoneserver.ACTION_START"
        const val ACTION_STOP = "com.stremiok.phoneserver.ACTION_STOP"
        const val ACTION_STOP_STREAM = "com.stremiok.phoneserver.ACTION_STOP_STREAM"

        fun start(context: Context) {
            val i = Intent(context, TorrentServerService::class.java).setAction(ACTION_START)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(i)
            } else {
                context.startService(i)
            }
        }

        fun stop(context: Context) {
            context.startService(Intent(context, TorrentServerService::class.java).setAction(ACTION_STOP))
        }
    }
}
