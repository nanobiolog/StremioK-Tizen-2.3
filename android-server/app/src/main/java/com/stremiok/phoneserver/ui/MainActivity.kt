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
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.google.android.material.button.MaterialButton
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import com.stremiok.phoneserver.R
import com.stremiok.phoneserver.core.DiscoveredTv
import com.stremiok.phoneserver.core.NetUtils
import com.stremiok.phoneserver.core.SamsungTvDiscovery
import com.stremiok.phoneserver.core.SettingsStore
import com.stremiok.phoneserver.core.ThermalProfile
import com.stremiok.phoneserver.core.TvClientInfo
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
    private var lastDiscoveredTvs: List<DiscoveredTv> = emptyList()
    private var lastClientSig: String = ""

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
        // Edge-to-edge safe insets so Android 16 status bar & camera cutout never overlap the header!
        androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(binding.root) { v, insets ->
            val bars = insets.getInsets(
                androidx.core.view.WindowInsetsCompat.Type.systemBars() or
                    androidx.core.view.WindowInsetsCompat.Type.displayCutout()
            )
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        binding.root.clipToPadding = false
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

        binding.btnCopyAddr.setOnClickListener {
            val addr = currentAddressText()
            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("Stremio Sunucu", addr))
            Toast.makeText(this, "Kopyalandı: $addr", Toast.LENGTH_SHORT).show()
        }

        binding.btnShowQr.setOnClickListener { showQrDialog() }
        binding.btnStopStream.setOnClickListener { serverService?.stopActiveStream() }

        binding.chipGroupProfile.setOnCheckedStateChangeListener { _, checkedIds ->
            if (suppressControls || checkedIds.isEmpty()) return@setOnCheckedStateChangeListener
            val profile = when (checkedIds.first()) {
                R.id.chipEco -> ThermalProfile.ECO
                R.id.chipFast -> ThermalProfile.FAST
                else -> ThermalProfile.BALANCED
            }
            updateSettings { it.copy(profile = profile) }
            Toast.makeText(this, "Mod: ${profile.labelTr}", Toast.LENGTH_SHORT).show()
        }

        binding.switchAutoCool.setOnCheckedChangeListener { _, checked ->
            if (!suppressControls) updateSettings { it.copy(autoCool = checked) }
        }
        binding.switchScreenOff.setOnCheckedChangeListener { _, checked ->
            if (!suppressControls) updateSettings { it.copy(keepWifiAwake = checked) }
        }
        binding.switchAutoClean.setOnCheckedChangeListener { _, checked ->
            if (!suppressControls) updateSettings { it.copy(autoCleanCache = checked) }
        }

        binding.btnSpeedCap.setOnClickListener { showSpeedCapDialog() }
        binding.btnClearCache.setOnClickListener {
            val freed = serverService?.clearCache() ?: 0L
            Toast.makeText(this, "Önbellek temizlendi (${NetUtils.formatBytes(freed)})", Toast.LENGTH_SHORT).show()
        }
        binding.btnBatteryOpt.setOnClickListener { openBatteryOptimizationSettings() }

        binding.btnScanTvs.setOnClickListener { scanSamsungTvs() }
        binding.btnManualTv.setOnClickListener { showManualTvDialog() }
        binding.btnToggleServer.post {
            if (!isFinishing && !isDestroyed) {
                binding.tvFooterPort.text = "Stremio Sunucu v1.0.3 · Kategoriler, afişler ve altyazılar TV istemcisinde yüklenir."
            }
        }
    }

    private fun bindServerService() {
        val intent = Intent(this, TorrentServerService::class.java)
        bindService(intent, connection, Context.BIND_AUTO_CREATE)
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

    private fun updateSettings(block: (com.stremiok.phoneserver.core.AppSettings) -> com.stremiok.phoneserver.core.AppSettings) {
        val svc = serverService
        if (svc != null) {
            svc.updateSettings(block)
        } else {
            val next = block(settingsStore.load())
            settingsStore.save(next)
            renderOfflineSettings()
        }
    }

    private fun renderOfflineSettings() {
        val cfg = settingsStore.load()
        suppressControls = true
        binding.chipGroupProfile.check(
            when (cfg.profile) {
                ThermalProfile.ECO -> R.id.chipEco
                ThermalProfile.FAST -> R.id.chipFast
                else -> R.id.chipBalanced
            }
        )
        binding.switchAutoCool.isChecked = cfg.autoCool
        binding.switchScreenOff.isChecked = cfg.keepWifiAwake
        binding.switchAutoClean.isChecked = cfg.autoCleanCache
        binding.btnSpeedCap.text = speedCapLabel(cfg.downloadCapMbps)
        suppressControls = false
    }

    private fun render(state: ServerUiState) {
        lastRenderedState = state

        // Server status header
        if (state.running) {
            binding.badgeServerStatus.text = "Aktif"
            binding.badgeServerStatus.setTextColor(ContextCompat.getColor(this, R.color.ok))
            binding.badgeServerStatus.backgroundTintList =
                ContextCompat.getColorStateList(this, R.color.ok_bg)
            binding.btnToggleServer.text = getString(R.string.btn_stop)
            binding.btnToggleServer.backgroundTintList =
                ContextCompat.getColorStateList(this, R.color.hot)
        } else {
            binding.badgeServerStatus.text = "Kapalı"
            binding.badgeServerStatus.setTextColor(ContextCompat.getColor(this, R.color.text_secondary))
            binding.badgeServerStatus.backgroundTintList =
                ContextCompat.getColorStateList(this, R.color.bg_elevated)
            binding.btnToggleServer.text = getString(R.string.btn_start)
            binding.btnToggleServer.backgroundTintList =
                ContextCompat.getColorStateList(this, R.color.accent)
        }

        val ip = state.ip.ifBlank { NetUtils.getLocalIpv4Addresses().firstOrNull() ?: "Wi-Fi bağlı değil" }
        binding.tvServerAddress.text = if (state.ip.isNotBlank() || NetUtils.getLocalIpv4Addresses().isNotEmpty()) {
            "$ip:${state.port}"
        } else {
            "Wi-Fi bağlı değil (Port ${state.port})"
        }
        binding.tvServerHint.text = if (state.error.isNotBlank()) {
            "Hata: ${state.error}"
        } else if (state.running) {
            "TV’niz aynı ağdaysa otomatik bağlanır. Film başlayınca ekranı kilitleyebilirsiniz."
        } else {
            "Sunucu durduruldu. Başlatmak için yukarıdaki düğmeye basın."
        }

        // Active stream card
        val sess = state.session
        if (sess.active) {
            binding.tvStreamTitle.text = sess.title
            val stateLabel = when (sess.state) {
                "metadata" -> "Meta veri alınıyor"
                "buffering" -> "Arabelleğe alınıyor"
                "ready" -> "TV’ye hazır"
                "streaming" -> "TV’ye aktarılıyor"
                "error" -> "Hata"
                else -> "Aktif"
            }
            binding.badgeStreamState.text = stateLabel
            binding.badgeStreamState.setTextColor(
                ContextCompat.getColor(this, if (sess.state == "error") R.color.hot else R.color.ok)
            )
            binding.tvStreamMeta.text = buildString {
                if (sess.error.isNotBlank()) {
                    append(sess.error)
                } else {
                    append("Arabellek: %${sess.bufferPct}")
                    if (sess.fileSize > 0L) {
                        append(" · ${NetUtils.formatBytes(sess.downloadedBytes)} / ${NetUtils.formatBytes(sess.fileSize)}")
                    }
                    if (sess.fileName.isNotBlank()) {
                        append("\n${sess.fileName}")
                    }
                }
            }
            binding.progressBuffer.progress = sess.bufferPct.coerceIn(0, 100)
            binding.tvSpeedDown.text = "↓ ${NetUtils.formatSpeed(sess.downBps)}"
            binding.tvSpeedUp.text = if (sess.tvSendBps > 0L) {
                "TV → ${NetUtils.formatSpeed(sess.tvSendBps)}"
            } else {
                "↑ ${NetUtils.formatSpeed(sess.upBps)}"
            }
            binding.tvPeers.text = "${sess.peers} eş (${sess.seeds} kaynak)"
            binding.btnStopStream.visibility = View.VISIBLE
        } else {
            binding.badgeStreamState.text = "Beklemede"
            binding.badgeStreamState.setTextColor(ContextCompat.getColor(this, R.color.text_secondary))
            binding.tvStreamTitle.text = "Şu anda aktif yayın yok"
            binding.tvStreamMeta.text = "Boştayken torrent motoru uyku modundadır (sıfır ısınma ve minimum pil)."
            binding.progressBuffer.progress = 0
            binding.tvSpeedDown.text = "↓ 0 KB/sn"
            binding.tvSpeedUp.text = "↑ 0 KB/sn"
            binding.tvPeers.text = "0 eş"
            binding.btnStopStream.visibility = View.GONE
        }

        // Thermal card
        val th = state.thermal
        if (th != null) {
            val tempText = if (th.tempC > 0f) {
                "${String.format(Locale.US, "%.1f", th.tempC)}°C · ${th.badgeTr}"
            } else {
                th.badgeTr
            }
            binding.badgeTemp.text = tempText
            val (fg, bg) = when {
                th.tempC >= 42f || th.androidThermalStatus >= 3 -> R.color.hot to R.color.hot_bg
                th.tempC >= 38.5f || th.androidThermalStatus == 2 -> R.color.warn to R.color.warn_bg
                else -> R.color.ok to R.color.ok_bg
            }
            binding.badgeTemp.setTextColor(ContextCompat.getColor(this, fg))
            binding.badgeTemp.backgroundTintList = ContextCompat.getColorStateList(this, bg)
            val chargeNote = if (th.isCharging) " · Şarjda (daha fazla ısınabilir)" else ""
            binding.tvThermalDesc.text = "Etkin profil: ${th.effectiveProfile.labelTr} (maks ${th.effectiveProfile.connectionsLimit} bağlantı, ↑${NetUtils.formatSpeed(th.effectiveProfile.uploadRateLimitBps.toLong())})$chargeNote"
        }

        suppressControls = true
        binding.chipGroupProfile.check(
            when (state.settings.profile) {
                ThermalProfile.ECO -> R.id.chipEco
                ThermalProfile.FAST -> R.id.chipFast
                else -> R.id.chipBalanced
            }
        )
        binding.switchAutoCool.isChecked = state.settings.autoCool
        binding.switchScreenOff.isChecked = state.settings.keepWifiAwake
        binding.switchAutoClean.isChecked = state.settings.autoCleanCache
        suppressControls = false

        binding.btnSpeedCap.text = speedCapLabel(state.settings.downloadCapMbps)
        binding.btnClearCache.text = "Önbellek (${NetUtils.formatBytes(state.cacheBytes)})"

        // Selected TV & connected clients
        val selLabel = when {
            state.settings.selectedTvName.isNotBlank() ->
                "${state.settings.selectedTvName} (${state.settings.selectedTvIp})"
            state.settings.selectedTvIp.isNotBlank() -> state.settings.selectedTvIp
            else -> "Otomatik (İlk bağlanan TV)"
        }
        binding.tvSelectedTv.text = "Seçili TV: $selLabel"

        val sig = state.clients.joinToString("|") { "${it.clientId}:${it.ip}:${it.selected}" }
        if (sig != lastClientSig) {
            lastClientSig = sig
            renderConnectedClients(state.clients)
        }
    }

    private fun renderConnectedClients(clients: List<TvClientInfo>) {
        val box = binding.containerConnectedTvs
        box.removeAllViews()
        if (clients.isEmpty()) {
            val empty = TextView(this).apply {
                text = "Henüz bağlanan TV yok. TV uygulamasını açın veya aşağıdan Samsung TV tarayın."
                setTextColor(ContextCompat.getColor(this@MainActivity, R.color.text_muted))
                textSize = 12f
                setPadding(0, 6, 0, 6)
            }
            box.addView(empty)
            return
        }
        for (client in clients) {
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setBackgroundColor(
                    ContextCompat.getColor(
                        this@MainActivity,
                        if (client.selected) R.color.accent_soft else R.color.bg_elevated
                    )
                )
                setPadding(24, 18, 20, 18)
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = 10 }
            }
            val infoCol = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            }
            infoCol.addView(TextView(this).apply {
                text = "● ${client.name}" + if (client.selected) "  (Seçili)" else ""
                setTextColor(ContextCompat.getColor(this@MainActivity, R.color.ok))
                textSize = 14f
                setTypeface(typeface, android.graphics.Typeface.BOLD)
            })
            infoCol.addView(TextView(this).apply {
                text = "${client.ip} · ${client.platform} · v${client.version}"
                setTextColor(ContextCompat.getColor(this@MainActivity, R.color.text_secondary))
                textSize = 11f
            })
            row.addView(infoCol)

            val btn = MaterialButton(this).apply {
                text = if (client.selected) "Test" else "Seç"
                isAllCaps = false
                textSize = 12f
                setOnClickListener {
                    if (client.selected) {
                        serverService?.sendToastToSelectedTv("Telefon sunucusu hazır!")
                        Toast.makeText(this@MainActivity, "TV’ye bildirim gönderildi", Toast.LENGTH_SHORT).show()
                    } else {
                        serverService?.selectClient(client)
                        Toast.makeText(this@MainActivity, "Seçili TV: ${client.name}", Toast.LENGTH_SHORT).show()
                    }
                }
            }
            row.addView(btn)
            box.addView(row)
        }
    }

    private fun scanSamsungTvs() {
        binding.btnScanTvs.isEnabled = false
        binding.btnScanTvs.text = "Taranıyor…"
        ioExecutor.execute {
            val found = SamsungTvDiscovery.scan(applicationContext)
            runOnUiThread {
                binding.btnScanTvs.isEnabled = true
                binding.btnScanTvs.text = "Samsung TV Tara"
                lastDiscoveredTvs = found
                renderDiscoveredTvs(found)
                if (found.isEmpty()) {
                    Toast.makeText(this, "Ağda Samsung TV bulunamadı. Manuel IP ekleyebilirsiniz.", Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    private fun renderDiscoveredTvs(tvs: List<DiscoveredTv>) {
        val box = binding.containerDiscoveredTvs
        box.removeAllViews()
        for (tv in tvs) {
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setBackgroundColor(ContextCompat.getColor(this@MainActivity, R.color.bg_elevated))
                setPadding(22, 16, 18, 16)
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = 8 }
            }
            val infoCol = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            }
            infoCol.addView(TextView(this).apply {
                text = tv.name
                setTextColor(ContextCompat.getColor(this@MainActivity, R.color.text_primary))
                textSize = 13f
                setTypeface(typeface, android.graphics.Typeface.BOLD)
            })
            infoCol.addView(TextView(this).apply {
                text = "${tv.ip} · ${tv.model}"
                setTextColor(ContextCompat.getColor(this@MainActivity, R.color.text_secondary))
                textSize = 11f
            })
            row.addView(infoCol)

            val launchBtn = MaterialButton(this).apply {
                text = "Seç & Aç"
                isAllCaps = false
                textSize = 11f
                backgroundTintList = ContextCompat.getColorStateList(this@MainActivity, R.color.accent)
                setOnClickListener {
                    serverService?.selectDiscoveredTv(tv.ip, tv.name)
                        ?: updateSettings { it.copy(selectedTvIp = tv.ip, selectedTvName = tv.name) }
                    ioExecutor.execute {
                        val launched = SamsungTvDiscovery.launchStremioOnTv(tv.ip)
                        runOnUiThread {
                            val msg = if (launched) {
                                "${tv.name} seçildi ve Stremio açılıyor"
                            } else {
                                "${tv.name} seçildi (TV’den uygulamayı açın)"
                            }
                            Toast.makeText(this@MainActivity, msg, Toast.LENGTH_LONG).show()
                        }
                    }
                }
            }
            row.addView(launchBtn)
            box.addView(row)
        }
    }

    private fun showManualTvDialog() {
        val input = EditText(this).apply {
            hint = "ör. 192.168.1.42"
            inputType = InputType.TYPE_CLASS_TEXT
            setText(settingsStore.load().selectedTvIp)
        }
        AlertDialog.Builder(this)
            .setTitle("TV IP Adresi Gir")
            .setMessage("Samsung Tizen TV’nizin yerel ağ IP adresini yazın:")
            .setView(input)
            .setPositiveButton("Seç") { _, _ ->
                val ip = input.text.toString().trim()
                if (ip.isBlank()) {
                    updateSettings { it.copy(selectedTvIp = "", selectedTvName = "", selectedClientId = "") }
                } else {
                    serverService?.selectDiscoveredTv(ip, "Samsung TV")
                        ?: updateSettings { it.copy(selectedTvIp = ip, selectedTvName = "Samsung TV") }
                    Toast.makeText(this, "Seçili TV IP: $ip", Toast.LENGTH_SHORT).show()
                }
            }
            .setNegativeButton("İptal", null)
            .show()
    }

    private fun showSpeedCapDialog() {
        val labels = arrayOf("Profil Varsayılanı (Oto)", "15 Mbps (En Serin)", "25 Mbps (1080p)", "40 Mbps (Yüksek Kalite)")
        val values = intArrayOf(0, 15, 25, 40)
        val cur = settingsStore.load().downloadCapMbps
        val idx = values.indexOf(cur).coerceAtLeast(0)
        AlertDialog.Builder(this)
            .setTitle("İndirme Hız Sınırı")
            .setSingleChoiceItems(labels, idx) { dlg, which ->
                updateSettings { it.copy(downloadCapMbps = values[which]) }
                dlg.dismiss()
            }
            .setNegativeButton("İptal", null)
            .show()
    }

    private fun speedCapLabel(mbps: Int): String = if (mbps <= 0) "Hız Sınırı: Oto" else "Hız Sınırı: $mbps Mbps"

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
            val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:$packageName")
            }
            startActivity(intent)
        } catch (_: Exception) {
            try {
                startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
            } catch (_: Exception) {
                Toast.makeText(this, "Ayarlar açılamadı", Toast.LENGTH_SHORT).show()
            }
        }
    }
}
