package com.stremiok.phoneserver.ui

import android.Manifest
import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.os.PowerManager
import android.provider.Settings
import android.text.InputType
import android.view.View
import android.widget.EditText
import android.widget.ImageView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import com.stremiok.phoneserver.R
import com.stremiok.phoneserver.core.AppSettings
import com.stremiok.phoneserver.core.NetUtils
import com.stremiok.phoneserver.core.SamsungTvDiscovery
import com.stremiok.phoneserver.core.SettingsStore
import com.stremiok.phoneserver.databinding.ActivityMainBinding
import com.stremiok.phoneserver.service.ServerUiState
import com.stremiok.phoneserver.service.TorrentServerService
import java.util.Locale
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {
    private lateinit var binding: ActivityMainBinding
    private lateinit var settingsStore: SettingsStore
    private val ioExecutor = Executors.newSingleThreadExecutor()

    private var serverService: TorrentServerService? = null
    private var bound = false
    private var suppressControls = false
    private var lastRenderedState: ServerUiState? = null
    private var lastOverheatToastAt = 0L

    private val notifPermLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { _ ->
        startServerService()
    }

    private val stateListener: (ServerUiState) -> Unit = { state ->
        runOnUiThread { render(state) }
    }

    private val connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
            val binder = service as? TorrentServerService.LocalBinder ?: return
            serverService = binder.service()
            bound = true
            serverService?.addListener(stateListener)
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            serverService?.removeListener(stateListener)
            serverService = null
            bound = false
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        ViewCompat.setOnApplyWindowInsetsListener(binding.rootScroll) { v, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }

        settingsStore = SettingsStore(this)
        setupControls()
        renderOfflineSettings()
        bindServerService()
        ensureNotificationsAndStart()
    }

    override fun onStart() {
        super.onStart()
        if (!bound) {
            bindServerService()
        } else {
            serverService?.addListener(stateListener)
        }
    }

    override fun onStop() {
        serverService?.removeListener(stateListener)
        super.onStop()
    }

    override fun onDestroy() {
        if (bound) {
            serverService?.removeListener(stateListener)
            try {
                unbindService(connection)
            } catch (_: Exception) {
            }
            bound = false
        }
        ioExecutor.shutdownNow()
        super.onDestroy()
    }

    private fun setupControls() {
        binding.btnToggleServer.setOnClickListener {
            if (lastRenderedState?.running == true) {
                serverService?.stopServerAndSelf() ?: TorrentServerService.stop(this)
            } else {
                ensureNotificationsAndStart()
            }
        }

        binding.tvServerAddress.setOnClickListener {
            val addr = currentAddressText()
            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("Stremio Sunucu", addr))
            Toast.makeText(this, "Kopyalandı: $addr", Toast.LENGTH_SHORT).show()
        }

        binding.btnShowQr.setOnClickListener { showQrDialog() }
        binding.btnChangeTv.setOnClickListener { showTvPickerDialog() }
        binding.btnStopStream.setOnClickListener { serverService?.stopActiveStream() }

        binding.switchScreenOff.setOnCheckedChangeListener { _, checked ->
            if (!suppressControls) updateSettings { it.copy(keepWifiAwake = checked) }
        }
        binding.switchAutoClean.setOnCheckedChangeListener { _, checked ->
            if (!suppressControls) updateSettings { it.copy(autoCleanCache = checked) }
        }

        binding.btnClearCache.setOnClickListener {
            val freed = serverService?.clearCache() ?: 0L
            Toast.makeText(this, "Önbellek temizlendi (${NetUtils.formatBytes(freed)})", Toast.LENGTH_SHORT).show()
        }
        binding.btnBatteryOpt.setOnClickListener { openBatteryOptimizationSettings() }
        binding.btnApiKeys.setOnClickListener { showApiKeysDialog() }
    }

    private fun bindServerService() {
        bindService(Intent(this, TorrentServerService::class.java), connection, Context.BIND_AUTO_CREATE)
    }

    private fun ensureNotificationsAndStart() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED
        ) {
            notifPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            startServerService()
        }
    }

    private fun startServerService() {
        TorrentServerService.start(this)
        if (!bound) bindServerService()
    }

    private fun updateSettings(block: (AppSettings) -> AppSettings) {
        val svc = serverService
        if (svc != null) {
            svc.updateSettings(block)
        } else {
            settingsStore.save(block(settingsStore.load()))
            renderOfflineSettings()
        }
    }

    private fun renderOfflineSettings() {
        val cfg = settingsStore.load()
        suppressControls = true
        binding.switchScreenOff.isChecked = cfg.keepWifiAwake
        binding.switchAutoClean.isChecked = cfg.autoCleanCache
        suppressControls = false
    }

    private fun render(state: ServerUiState) {
        lastRenderedState = state

        // Server status pill & button
        if (state.running) {
            binding.badgeServerStatus.text = "Aktif"
            binding.badgeServerStatus.setTextColor(ContextCompat.getColor(this, R.color.ok))
            binding.badgeServerStatus.backgroundTintList = ContextCompat.getColorStateList(this, R.color.ok_bg)
            binding.btnToggleServer.text = getString(R.string.btn_stop)
            binding.btnToggleServer.backgroundTintList = ContextCompat.getColorStateList(this, R.color.hot)
        } else {
            binding.badgeServerStatus.text = "Kapalı"
            binding.badgeServerStatus.setTextColor(ContextCompat.getColor(this, R.color.text_secondary))
            binding.badgeServerStatus.backgroundTintList = ContextCompat.getColorStateList(this, R.color.bg_elevated)
            binding.btnToggleServer.text = getString(R.string.btn_start)
            binding.btnToggleServer.backgroundTintList = ContextCompat.getColorStateList(this, R.color.accent)
        }

        val ip = state.ip.ifBlank { NetUtils.getLocalIpv4Addresses().firstOrNull() ?: "" }
        binding.tvServerAddress.text = if (ip.isNotBlank()) "$ip:${state.port}" else "Wi-Fi bağlı değil"
        if (state.error.isNotBlank()) {
            binding.tvServerHint.text = "Hata: ${state.error}"
        } else {
            binding.tvServerHint.text = "Adrese dokunarak kopyalayabilirsiniz · Film başlayınca ekranı kilitleyin."
        }

        // Saved / connected TV single row
        val activeClient = state.clients.firstOrNull { it.selected } ?: state.clients.firstOrNull()
        if (activeClient != null) {
            binding.tvSelectedTv.text = "● ${activeClient.name} (${activeClient.ip})"
            binding.tvSelectedTv.setTextColor(ContextCompat.getColor(this, R.color.ok))
            binding.tvTvStatus.text = "Bağlı · Kaydedildi (sonraki açılışta tarama yapılmaz)"
        } else if (state.settings.selectedTvIp.isNotBlank()) {
            val nm = state.settings.selectedTvName.ifBlank { "Samsung TV" }
            binding.tvSelectedTv.text = "$nm (${state.settings.selectedTvIp})"
            binding.tvSelectedTv.setTextColor(ContextCompat.getColor(this, R.color.text_primary))
            binding.tvTvStatus.text = state.tvAutoStatus.ifBlank { "Kayıtlı TV — otomatik bağlanmaya hazır" }
        } else {
            binding.tvSelectedTv.text = "TV aranıyor…"
            binding.tvSelectedTv.setTextColor(ContextCompat.getColor(this, R.color.text_secondary))
            binding.tvTvStatus.text = state.tvAutoStatus.ifBlank { "Aynı ağdaki TV ilk açılışta otomatik bulunur ve kaydedilir" }
        }

        // Overheat alert banner & background lower-quality standby indicator
        val th = state.thermal
        val standby = state.standby
        if (th != null && th.overheatWarning) {
            binding.bannerOverheat.visibility = View.VISIBLE
            binding.tvOverheatTitle.text = "Telefon Çok Isındı (${String.format(Locale.US, "%.1f", th.tempC)}°C)"
            binding.tvOverheatDetail.text = if (standby.active) {
                "Arka planda daha düşük kaliteli kaynak hazırlanıyor (%${standby.bufferPct}) — hazır olunca otomatik geçilecek."
            } else {
                "Soğutma koruması devrede. Daha hafif / düşük kaliteli yayın arka planda hazırlanıp TV’ye aktarılacak."
            }
            val now = System.currentTimeMillis()
            if (state.session.active && now - lastOverheatToastAt > 60_000L) {
                lastOverheatToastAt = now
                Toast.makeText(this, "Telefon ısındı (${String.format(Locale.US, "%.1f", th.tempC)}°C) — daha hafif kaynağa geçiliyor", Toast.LENGTH_LONG).show()
            }
        } else if (standby.active) {
            binding.bannerOverheat.visibility = View.VISIBLE
            binding.tvOverheatTitle.text = "Daha Hafif Kaynak Hazırlanıyor"
            binding.tvOverheatDetail.text = "${standby.title} · %${standby.bufferPct} arabelleğe alındı."
        } else {
            binding.bannerOverheat.visibility = View.GONE
        }

        // Active stream card
        val sess = state.session
        if (sess.active) {
            binding.tvStreamTitle.text = sess.title
            val stateLabel = when (sess.state) {
                "metadata" -> "Hazırlanıyor"
                "buffering" -> "Arabellek"
                "ready" -> "Hazır"
                "streaming" -> "Aktarılıyor"
                "error" -> "Hata"
                else -> "Aktif"
            }
            binding.badgeStreamState.text = stateLabel
            binding.badgeStreamState.setTextColor(
                ContextCompat.getColor(this, if (sess.state == "error") R.color.hot else R.color.ok)
            )
            binding.tvStreamMeta.text = if (sess.error.isNotBlank()) {
                sess.error
            } else {
                val sz = if (sess.fileSize > 0L) {
                    " · ${NetUtils.formatBytes(sess.downloadedBytes)} / ${NetUtils.formatBytes(sess.fileSize)}"
                } else ""
                "Arabellek %${sess.bufferPct}$sz"
            }
            binding.progressBuffer.progress = sess.bufferPct.coerceIn(0, 100)
            binding.tvSpeedDown.text = "↓ ${NetUtils.formatSpeed(sess.downBps)}"
            binding.tvSpeedUp.text = if (sess.tvSendBps > 0L) {
                "TV → ${NetUtils.formatSpeed(sess.tvSendBps)}"
            } else {
                "TV → bekleniyor"
            }
            binding.tvPeers.text = "${sess.peers} eş"
            binding.btnStopStream.visibility = View.VISIBLE
        } else {
            binding.badgeStreamState.text = "Beklemede"
            binding.badgeStreamState.setTextColor(ContextCompat.getColor(this, R.color.text_secondary))
            binding.tvStreamTitle.text = "Şu anda aktif yayın yok"
            binding.tvStreamMeta.text = "Boştayken motor uyku modundadır (minimum pil ve sıfır ısınma)."
            binding.progressBuffer.progress = 0
            binding.tvSpeedDown.text = "↓ 0 KB/sn"
            binding.tvSpeedUp.text = "TV → 0 KB/sn"
            binding.tvPeers.text = "0 eş"
            binding.btnStopStream.visibility = View.GONE
        }

        // Automatic thermal protection card
        if (th != null) {
            val tempText = if (th.tempC > 0f) {
                "${String.format(Locale.US, "%.1f", th.tempC)}°C · ${th.badgeTr}"
            } else {
                th.badgeTr
            }
            binding.badgeTemp.text = tempText
            val (fg, bg) = when {
                th.overheatWarning -> R.color.hot to R.color.hot_bg
                th.tempC >= 39.0f || th.androidThermalStatus == 2 -> R.color.warn to R.color.warn_bg
                else -> R.color.ok to R.color.ok_bg
            }
            binding.badgeTemp.setTextColor(ContextCompat.getColor(this, fg))
            binding.badgeTemp.backgroundTintList = ContextCompat.getColorStateList(this, bg)
            val charge = if (th.isCharging) " · Şarjda" else ""
            binding.tvThermalDesc.text =
                "Etkin: ${th.effectiveProfile.labelTr}$charge · Telefon çok ısınırsa uyarı gösterilip arka planda daha düşük kaliteli kaynağa geçilir."
        }

        suppressControls = true
        binding.switchScreenOff.isChecked = state.settings.keepWifiAwake
        binding.switchAutoClean.isChecked = state.settings.autoCleanCache
        suppressControls = false
        binding.btnClearCache.text = "Önbellek (${NetUtils.formatBytes(state.cacheBytes)})"
        val tmdbSt = if (state.settings.tmdbKey.isNotBlank()) "TMDB ✓" else "TMDB —"
        val mdbSt = if (state.settings.mdblistKey.isNotBlank()) "MDBList ✓" else "MDBList —"
        val omdbSt = if (state.settings.omdbKey.isNotBlank()) "OMDb ✓" else "OMDb —"
        binding.tvKeysStatus.text = "$tmdbSt · $mdbSt · $omdbSt"
    }

    private fun showTvPickerDialog() {
        Toast.makeText(this, "Ağdaki TV’ler taranıyor…", Toast.LENGTH_SHORT).show()
        binding.btnChangeTv.isEnabled = false
        ioExecutor.execute {
            val discovered = SamsungTvDiscovery.scan(applicationContext)
            val connected = lastRenderedState?.clients ?: emptyList()
            runOnUiThread {
                binding.btnChangeTv.isEnabled = true
                val labels = mutableListOf<String>()
                val actions = mutableListOf<() -> Unit>()

                for (c in connected) {
                    labels.add("● ${c.name} (${c.ip}) — Bağlı")
                    actions.add {
                        serverService?.selectClient(c)
                        Toast.makeText(this, "Kaydedildi: ${c.name}", Toast.LENGTH_SHORT).show()
                    }
                }
                for (tv in discovered) {
                    if (connected.any { it.ip == tv.ip }) continue
                    labels.add("${tv.name} (${tv.ip})")
                    actions.add {
                        serverService?.selectDiscoveredTv(tv.ip, tv.name)
                            ?: updateSettings { it.copy(selectedTvIp = tv.ip, selectedTvName = tv.name) }
                        ioExecutor.execute {
                            val ok = SamsungTvDiscovery.launchStremioOnTv(tv.ip)
                            runOnUiThread {
                                Toast.makeText(
                                    this,
                                    if (ok) "${tv.name} kaydedildi ve açılıyor" else "${tv.name} kaydedildi",
                                    Toast.LENGTH_SHORT
                                ).show()
                            }
                        }
                    }
                }
                labels.add("Manuel TV IP gir…")
                actions.add { showManualTvDialog() }

                AlertDialog.Builder(this)
                    .setTitle("TV Seç")
                    .setItems(labels.toTypedArray()) { _, which -> actions[which]() }
                    .setNegativeButton("İptal", null)
                    .show()
            }
        }
    }

    private fun showApiKeysDialog() {
        val cfg = settingsStore.load()
        val pad = (18 * resources.displayMetrics.density).toInt()
        val box = android.widget.LinearLayout(this).apply {
            orientation = android.widget.LinearLayout.VERTICAL
            setPadding(pad, pad / 2, pad, 0)
        }
        val etTmdb = EditText(this).apply {
            hint = "TMDB API Key"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            setText(cfg.tmdbKey)
        }
        val etMdb = EditText(this).apply {
            hint = "MDBList API Key"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            setText(cfg.mdblistKey)
        }
        val etOmdb = EditText(this).apply {
            hint = "OMDb API Key (isteğe bağlı)"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            setText(cfg.omdbKey)
        }
        box.addView(etTmdb)
        box.addView(etMdb)
        box.addView(etOmdb)

        AlertDialog.Builder(this)
            .setTitle("TV API Anahtarları")
            .setMessage("Anahtarlar telefonda saklanır ve yerel ağ üzerinden TV uygulamasına gönderilir:")
            .setView(box)
            .setPositiveButton("Kaydet ve TV’ye Gönder") { _, _ ->
                val tmdb = etTmdb.text.toString().trim()
                val mdb = etMdb.text.toString().trim()
                val omdb = etOmdb.text.toString().trim()
                val svc = serverService
                if (svc != null) {
                    val sent = svc.sendKeysToTv(tmdb, mdb, omdb)
                    Toast.makeText(
                        this,
                        if (sent) "Anahtarlar kaydedildi ve TV’ye gönderildi" else "Kaydedildi — TV bağlanınca otomatik gönderilecek",
                        Toast.LENGTH_LONG
                    ).show()
                } else {
                    settingsStore.save(cfg.copy(tmdbKey = tmdb, mdblistKey = mdb, omdbKey = omdb))
                    settingsStore.setPendingKeysPush(true)
                    Toast.makeText(this, "Kaydedildi — sunucu açılınca TV’ye gönderilecek", Toast.LENGTH_LONG).show()
                }
            }
            .setNegativeButton("İptal", null)
            .show()
    }

    private fun showManualTvDialog() {
        val input = EditText(this).apply {
            hint = "ör. 192.168.1.193"
            inputType = InputType.TYPE_CLASS_TEXT
            setText(settingsStore.load().selectedTvIp)
        }
        AlertDialog.Builder(this)
            .setTitle("TV IP Adresi")
            .setMessage("Kaydedildikten sonra uygulama her açıldığında doğrudan bu TV’ye bağlanır:")
            .setView(input)
            .setPositiveButton("Kaydet") { _, _ ->
                val ip = input.text.toString().trim()
                if (ip.isBlank()) {
                    updateSettings { it.copy(selectedTvIp = "", selectedTvName = "", selectedClientId = "") }
                } else {
                    serverService?.selectDiscoveredTv(ip, "Samsung TV")
                        ?: updateSettings { it.copy(selectedTvIp = ip, selectedTvName = "Samsung TV") }
                    Toast.makeText(this, "Kaydedildi: $ip", Toast.LENGTH_SHORT).show()
                }
            }
            .setNegativeButton("İptal", null)
            .show()
    }

    private fun currentAddressText(): String {
        val st = lastRenderedState
        val ip = st?.ip?.ifBlank { null } ?: NetUtils.getLocalIpv4Addresses().firstOrNull() ?: "127.0.0.1"
        val port = st?.port ?: settingsStore.load().port
        return "http://$ip:$port"
    }

    private fun showQrDialog() {
        val addr = currentAddressText()
        val size = 560
        val matrix = QRCodeWriter().encode(addr, BarcodeFormat.QR_CODE, size, size)
        val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.RGB_565)
        for (x in 0 until size) {
            for (y in 0 until size) {
                bmp.setPixel(x, y, if (matrix.get(x, y)) Color.BLACK else Color.WHITE)
            }
        }
        val iv = ImageView(this).apply {
            setImageBitmap(bmp)
            setPadding(32, 32, 32, 16)
            adjustViewBounds = true
        }
        AlertDialog.Builder(this)
            .setTitle("Sunucu Adresi")
            .setMessage(addr)
            .setView(iv)
            .setPositiveButton("Tamam", null)
            .show()
    }

    @SuppressLint("BatteryLife")
    private fun openBatteryOptimizationSettings() {
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
        if (pm?.isIgnoringBatteryOptimizations(packageName) == true) {
            Toast.makeText(this, "Pil optimizasyonu zaten kapalı", Toast.LENGTH_SHORT).show()
            return
        }
        try {
            startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:$packageName")
            })
        } catch (_: Exception) {
            try {
                startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
            } catch (_: Exception) {
                Toast.makeText(this, "Ayarlar açılamadı", Toast.LENGTH_SHORT).show()
            }
        }
    }
}
