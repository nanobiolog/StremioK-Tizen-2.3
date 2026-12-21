package com.stremiok.phoneserver.core

import android.content.Context
import org.libtorrent4j.AlertListener
import org.libtorrent4j.SessionHandle
import org.libtorrent4j.SessionManager
import org.libtorrent4j.SettingsPack
import org.libtorrent4j.Sha1Hash
import org.libtorrent4j.TorrentFlags
import org.libtorrent4j.TorrentHandle
import org.libtorrent4j.TorrentInfo
import org.libtorrent4j.TorrentStatus
import org.libtorrent4j.alerts.Alert
import org.libtorrent4j.alerts.AlertType
import org.libtorrent4j.alerts.MetadataReceivedAlert
import org.libtorrent4j.alerts.PieceFinishedAlert
import org.libtorrent4j.alerts.TorrentErrorAlert
import org.libtorrent4j.Priority
import org.libtorrent4j.swig.settings_pack
import java.io.File
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

data class PrepareRequest(
    val infoHash: String,
    val fileIdx: Int,
    val sources: List<String>,
    val peers: List<String>,
    val title: String,
    val clientId: String
)

data class SessionSnapshot(
    val active: Boolean = false,
    val sessionId: String = "",
    val state: String = "idle",
    val infoHash: String = "",
    val fileIdx: Int = -1,
    val fileName: String = "",
    val fileSize: Long = 0L,
    val title: String = "",
    val downloadedBytes: Long = 0L,
    val bufferedAheadBytes: Long = 0L,
    val streamOffsetBytes: Long = 0L,
    val bufferReady: Boolean = false,
    val bufferPct: Int = 0,
    val peers: Int = 0,
    val seeds: Int = 0,
    val downBps: Long = 0L,
    val upBps: Long = 0L,
    val streamUrl: String = "",
    val error: String = "",
    val pieceLength: Int = 0,
    val numPieces: Int = 0
)

class ActiveStreamSession(
    val sessionId: String,
    val infoHash: String,
    val requestedFileIdx: Int,
    val title: String,
    val baseUrl: String,
    val saveDir: File
) {
    @Volatile var handle: TorrentHandle? = null
    @Volatile var torrentInfo: TorrentInfo? = null
    @Volatile var fileIdx: Int = -1
    @Volatile var fileName: String = ""
    @Volatile var filePath: File? = null
    @Volatile var fileSize: Long = 0L
    @Volatile var fileOffsetInTorrent: Long = 0L
    @Volatile var pieceLength: Int = 0
    @Volatile var firstPiece: Int = 0
    @Volatile var lastPiece: Int = 0
    @Volatile var metadataReadyAt: Long = 0L
    @Volatile var headReadyAt: Long = 0L
    @Volatile var bufferReady: Boolean = false
    @Volatile var error: String = ""
    @Volatile var cancelled: Boolean = false
    @Volatile var lastOffsetBytes: Long = 0L
    @Volatile var lastWindowCenterPiece: Int = -1
    @Volatile var lastWindowUpdateMs: Long = 0L
    val activeReaders = AtomicLong(0L)
}

class TorrentEngine(
    context: Context,
    private val thermalMonitor: ThermalMonitor
) {
    private val cacheRoot: File = run {
        val base = context.externalCacheDir ?: context.cacheDir
        File(base, "stremio_torrents").apply { mkdirs() }
    }

    private val lock = Any()
    private val sessionManager = SessionManager()
    private val listeners = CopyOnWriteArrayList<(SessionSnapshot) -> Unit>()

    @Volatile private var started = false
    @Volatile private var active: ActiveStreamSession? = null
    @Volatile private var settings: AppSettings = AppSettings()
    @Volatile private var lastAppliedProfile: ThermalProfile? = null
    @Volatile private var lastAppliedCapMbps: Int = -1

    private val alertListener = object : AlertListener {
        override fun types(): IntArray = intArrayOf(
            AlertType.ADD_TORRENT.swig(),
            AlertType.METADATA_RECEIVED.swig(),
            AlertType.PIECE_FINISHED.swig(),
            AlertType.TORRENT_ERROR.swig()
        )

        override fun alert(alert: Alert<*>?) {
            if (alert == null) return
            when (alert.type()) {
                AlertType.METADATA_RECEIVED -> {
                    val m = alert as MetadataReceivedAlert
                    val h = m.handle()
                    if (h != null && h.isValid) onMetadataReceived(h)
                }
                AlertType.PIECE_FINISHED -> {
                    val p = alert as PieceFinishedAlert
                    val sess = active ?: return
                    val h = p.handle() ?: return
                    if (!sess.cancelled && h.isValid && h.infoHash().toHex().equals(sess.infoHash, true)) {
                        checkBufferReady(sess, h)
                    }
                }
                AlertType.TORRENT_ERROR -> {
                    val e = alert as TorrentErrorAlert
                    val sess = active ?: return
                    val h = e.handle()
                    if (h != null && h.isValid && h.infoHash().toHex().equals(sess.infoHash, true)) {
                        sess.error = "Torrent hatası: ${e.error().message()}"
                        emitSnapshot()
                    }
                }
                else -> Unit
            }
        }
    }

    private val thermalListener: (ThermalSnapshot) -> Unit = { snap ->
        if (started) {
            applyThermalSettings(snap.effectiveProfile, force = false)
        }
    }

    fun start(initialSettings: AppSettings) {
        synchronized(lock) {
            settings = initialSettings
            if (started) return
            val sp = buildSettingsPack(thermalMonitor.snapshot().effectiveProfile, initialSettings.downloadCapMbps)
            sessionManager.addListener(alertListener)
            sessionManager.start(org.libtorrent4j.SessionParams(sp))
            // Keep session paused while idle for minimal battery drain and zero phone heating
            sessionManager.pause()
            started = true
            lastAppliedProfile = thermalMonitor.snapshot().effectiveProfile
            lastAppliedCapMbps = initialSettings.downloadCapMbps
        }
        thermalMonitor.addListener(thermalListener)
    }

    fun updateSettings(newSettings: AppSettings) {
        settings = newSettings
        if (started) {
            applyThermalSettings(thermalMonitor.snapshot().effectiveProfile, force = true)
            active?.let { sess ->
                sess.handle?.takeIf { it.isValid }?.let { h ->
                    updateSlidingWindow(sess, h, sess.lastOffsetBytes, force = true)
                }
            }
        }
    }

    fun stopEngine() {
        thermalMonitor.removeListener(thermalListener)
        stopActiveSession(deleteFiles = settings.autoCleanCache)
        synchronized(lock) {
            if (!started) return
            started = false
            try {
                sessionManager.removeListener(alertListener)
                sessionManager.stop()
            } catch (_: Exception) {
            }
        }
    }

    fun addListener(listener: (SessionSnapshot) -> Unit) {
        listeners.add(listener)
    }

    fun removeListener(listener: (SessionSnapshot) -> Unit) {
        listeners.remove(listener)
    }

    fun isStreamingActive(): Boolean = active?.let { !it.cancelled } == true

    fun prepare(req: PrepareRequest, localBaseUrl: String): SessionSnapshot {
        require(NetUtils.isValidInfoHash(req.infoHash)) { "Geçersiz torrent infoHash" }
        val hash = req.infoHash.trim().lowercase()

        // Only keep 1 active torrent at a time to prevent phone heat and storage buildup
        val existing = active
        if (existing != null && !existing.cancelled && existing.infoHash == hash &&
            (req.fileIdx < 0 || req.fileIdx == existing.requestedFileIdx)
        ) {
            return snapshot()
        }
        stopActiveSession(deleteFiles = settings.autoCleanCache)

        synchronized(lock) {
            if (!started) start(settings)
            if (sessionManager.isPaused) {
                sessionManager.resume()
            }
            applyThermalSettings(thermalMonitor.snapshot().effectiveProfile, force = true)
        }

        val sessionId = UUID.randomUUID().toString().replace("-", "").take(16)
        val saveDir = File(cacheRoot, sessionId).apply { mkdirs() }
        val sess = ActiveStreamSession(
            sessionId = sessionId,
            infoHash = hash,
            requestedFileIdx = req.fileIdx,
            title = req.title.ifBlank { hash.take(10) },
            baseUrl = localBaseUrl.trimEnd('/'),
            saveDir = saveDir
        )
        active = sess

        val magnet = NetUtils.buildMagnetUri(
            infoHash = hash,
            trackers = req.sources.ifEmpty { DEFAULT_TRACKERS },
            peers = req.peers,
            name = req.title
        )
        try {
            val flags = TorrentFlags.SEQUENTIAL_DOWNLOAD.or_(TorrentFlags.DEFAULT_DONT_DOWNLOAD)
            sessionManager.download(magnet, saveDir, flags)
            // Attach handle if already queued
            tryResolveHandle(sess)
        } catch (e: Exception) {
            sess.error = "Magnet başlatılamadı: ${e.message ?: "bilinmiyor"}"
        }
        val snap = snapshot()
        emitSnapshot()
        return snap
    }

    fun stopActiveSession(sessionId: String? = null, deleteFiles: Boolean = settings.autoCleanCache) {
        val current = active ?: return
        if (!sessionId.isNullOrBlank() && current.sessionId != sessionId) return
        current.cancelled = true
        active = null

        val h = current.handle ?: try {
            sessionManager.find(Sha1Hash.parseHex(current.infoHash))
        } catch (_: Exception) {
            null
        }
        if (h != null && h.isValid) {
            try {
                val flags = if (deleteFiles) SessionHandle.DELETE_FILES else null
                if (flags != null) sessionManager.remove(h, flags) else sessionManager.remove(h)
            } catch (_: Exception) {
            }
        }
        if (deleteFiles) {
            deleteQuietly(current.saveDir)
        }
        synchronized(lock) {
            if (started && active == null) {
                // Pause DHT/peer loop completely while idle -> zero background heat!
                try {
                    sessionManager.pause()
                } catch (_: Exception) {
                }
            }
        }
        emitSnapshot()
    }

    fun clearAllCache(): Long {
        val freed = cacheSizeBytes()
        if (active != null) {
            stopActiveSession(deleteFiles = true)
        }
        cacheRoot.listFiles()?.forEach { deleteQuietly(it) }
        return freed
    }

    fun cacheSizeBytes(): Long = folderSize(cacheRoot)

    fun sessionFor(sessionId: String): ActiveStreamSession? {
        val s = active ?: return null
        return if (!s.cancelled && s.sessionId == sessionId) s else null
    }

    fun onSeekOrRead(sess: ActiveStreamSession, byteOffset: Long, force: Boolean = false) {
        if (sess.cancelled) return
        sess.lastOffsetBytes = byteOffset
        val h = sess.handle ?: tryResolveHandle(sess) ?: return
        if (!h.isValid || sess.pieceLength <= 0) return
        updateSlidingWindow(sess, h, byteOffset, force = force)
    }

    /**
     * Blocks gently until the piece containing [byteOffset] is verified on disk,
     * keeping sliding piece deadlines tight while never starving CPU with busy loops.
     */
    fun waitForByte(
        sess: ActiveStreamSession,
        byteOffset: Long,
        isCancelled: () -> Boolean,
        timeoutMs: Long = 35_000L
    ): Boolean {
        if (sess.cancelled || isCancelled()) return false
        val pieceLen = sess.pieceLength
        if (pieceLen <= 0) return false
        val h = sess.handle ?: tryResolveHandle(sess) ?: return false
        val piece = pieceForFileByte(sess, byteOffset)
        if (h.isValid && h.havePiece(piece)) {
            val now = System.currentTimeMillis()
            if (now - sess.lastWindowUpdateMs > 1200L) {
                updateSlidingWindow(sess, h, byteOffset, force = false)
            }
            return true
        }
        updateSlidingWindow(sess, h, byteOffset, force = true)
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (sess.cancelled || isCancelled() || !h.isValid) return false
            if (h.havePiece(piece)) return true
            try {
                Thread.sleep(120L)
            } catch (_: InterruptedException) {
                return false
            }
        }
        return false
    }

    fun snapshot(): SessionSnapshot {
        val sess = active ?: return SessionSnapshot(active = false, state = "idle")
        if (sess.cancelled) return SessionSnapshot(active = false, state = "idle")
        val h = sess.handle ?: tryResolveHandle(sess)
        val st: TorrentStatus? = try {
            h?.takeIf { it.isValid }?.status()
        } catch (_: Exception) {
            null
        }
        if (h != null && h.isValid && sess.torrentInfo == null && st?.hasMetadata() == true) {
            onMetadataReceived(h)
        }
        if (h != null && h.isValid && sess.torrentInfo != null && !sess.bufferReady) {
            checkBufferReady(sess, h)
        }
        val state = when {
            sess.error.isNotBlank() -> "error"
            sess.bufferReady && sess.activeReaders.get() > 0L -> "streaming"
            sess.bufferReady -> "ready"
            sess.torrentInfo != null -> "buffering"
            else -> "metadata"
        }
        val ahead = if (h != null && h.isValid && sess.pieceLength > 0) {
            contiguousAheadBytes(sess, h, sess.lastOffsetBytes)
        } else 0L
        val targetBuf = initialBufferTargetBytes(sess.fileSize)
        val bufPct = when {
            sess.bufferReady -> 100
            sess.torrentInfo == null -> 0
            targetBuf <= 0L -> 0
            else -> ((ahead * 100L) / targetBuf).toInt().coerceIn(0, 99)
        }
        val streamUrl = if (sess.fileSize > 0L && sess.filePath != null) {
            "${sess.baseUrl}/stream/${sess.sessionId}"
        } else ""
        return SessionSnapshot(
            active = true,
            sessionId = sess.sessionId,
            state = state,
            infoHash = sess.infoHash,
            fileIdx = sess.fileIdx,
            fileName = sess.fileName,
            fileSize = sess.fileSize,
            title = sess.title,
            downloadedBytes = st?.totalWantedDone() ?: 0L,
            bufferedAheadBytes = ahead,
            streamOffsetBytes = sess.lastOffsetBytes,
            bufferReady = sess.bufferReady,
            bufferPct = bufPct,
            peers = st?.numPeers() ?: 0,
            seeds = st?.numSeeds() ?: 0,
            downBps = (st?.downloadPayloadRate() ?: 0).toLong(),
            upBps = (st?.uploadPayloadRate() ?: 0).toLong(),
            streamUrl = streamUrl,
            error = sess.error,
            pieceLength = sess.pieceLength,
            numPieces = sess.torrentInfo?.numPieces() ?: 0
        )
    }

    private fun tryResolveHandle(sess: ActiveStreamSession): TorrentHandle? {
        return try {
            val h = sessionManager.find(Sha1Hash.parseHex(sess.infoHash))
            if (h != null && h.isValid) {
                sess.handle = h
                h
            } else null
        } catch (_: Exception) {
            null
        }
    }

    private fun onMetadataReceived(h: TorrentHandle) {
        val sess = active ?: return
        synchronized(lock) {
            if (sess.cancelled || sess.torrentInfo != null) return
            if (!h.infoHash().toHex().equals(sess.infoHash, true)) return
            val ti = h.torrentFile() ?: return
            val fs = ti.files()
            val files = (0 until fs.numFiles()).map { idx ->
                fs.fileName(idx) to fs.fileSize(idx)
            }
            val chosenIdx = NetUtils.chooseVideoFileIndex(files, sess.requestedFileIdx)
            if (chosenIdx < 0) {
                sess.error = "Torrent içinde oynatılabilir video dosyası bulunamadı"
                emitSnapshot()
                return
            }

            val priorities = Array(fs.numFiles()) { idx ->
                if (idx == chosenIdx) Priority.DEFAULT else Priority.IGNORE
            }
            h.prioritizeFiles(priorities)

            val fileSize = fs.fileSize(chosenIdx)
            val pieceLen = ti.pieceLength()
            val firstPr = ti.mapFile(chosenIdx, 0L, 1)
            val lastPr = ti.mapFile(chosenIdx, max(0L, fileSize - 1L), 1)
            val fullPath = File(fs.filePath(chosenIdx, sess.saveDir.absolutePath))

            sess.handle = h
            sess.torrentInfo = ti
            sess.fileIdx = chosenIdx
            sess.fileName = fs.fileName(chosenIdx)
            sess.filePath = fullPath
            sess.fileSize = fileSize
            sess.fileOffsetInTorrent = fs.fileOffset(chosenIdx)
            sess.pieceLength = pieceLen
            sess.firstPiece = firstPr.piece()
            sess.lastPiece = lastPr.piece()
            sess.metadataReadyAt = System.currentTimeMillis()
        }

        // Ensure tail pieces are fetched quickly for MP4 moov atom & MKV Cues
        updateSlidingWindow(sess, h, 0L, force = true)
        checkBufferReady(sess, h)
        emitSnapshot()
    }

    private fun checkBufferReady(sess: ActiveStreamSession, h: TorrentHandle) {
        if (sess.bufferReady || sess.fileSize <= 0L || sess.pieceLength <= 0) return
        val targetBytes = initialBufferTargetBytes(sess.fileSize)
        val ahead = contiguousAheadBytes(sess, h, 0L)
        val fileExists = sess.filePath?.exists() == true
        if (ahead >= targetBytes && fileExists) {
            if (sess.headReadyAt == 0L) sess.headReadyAt = System.currentTimeMillis()
            val tailReady = h.havePiece(sess.lastPiece)
            val waitedTail = System.currentTimeMillis() - sess.headReadyAt
            // Give tail piece up to 6s after head is buffered so seek/duration headers load cleanly
            if (tailReady || waitedTail >= 6_000L || sess.lastPiece == sess.firstPiece) {
                sess.bufferReady = true
                emitSnapshot()
            }
        }
    }

    private fun updateSlidingWindow(
        sess: ActiveStreamSession,
        h: TorrentHandle,
        byteOffset: Long,
        force: Boolean
    ) {
        if (sess.pieceLength <= 0 || sess.fileSize <= 0L) return
        val curPiece = pieceForFileByte(sess, byteOffset)
        val now = System.currentTimeMillis()
        if (!force && curPiece == sess.lastWindowCenterPiece && now - sess.lastWindowUpdateMs < 1_000L) {
            return
        }
        sess.lastWindowCenterPiece = curPiece
        sess.lastWindowUpdateMs = now

        val readAheadBytes = effectiveReadAheadBytes()
        val windowPieces = max(4, ceil(readAheadBytes.toDouble() / sess.pieceLength.toDouble()).toInt())
        val windowEnd = min(sess.lastPiece, curPiece + windowPieces)

        // Prioritize only the sliding window + first 2 pieces + last 2 pieces so the phone
        // does not overheat downloading far-ahead pieces unnecessarily.
        val headEnd = min(sess.lastPiece, sess.firstPiece + 1)
        val tailStart = max(sess.firstPiece, sess.lastPiece - 1)

        try {
            val totalPieces = sess.torrentInfo?.numPieces() ?: return
            val priorities = Array(totalPieces) { p ->
                if (p < sess.firstPiece || p > sess.lastPiece) {
                    Priority.IGNORE
                } else {
                    val inHead = p in sess.firstPiece..headEnd
                    val inTail = p in tailStart..sess.lastPiece
                    val inWindow = p in curPiece..windowEnd
                    if (inWindow || inHead || inTail) Priority.DEFAULT else Priority.IGNORE
                }
            }
            // Single JNI call instead of N per-piece calls -> huge CPU/battery savings!
            h.prioritizePieces(priorities)
            h.clearPieceDeadlines()
            // Tight deadlines on the next 10 pieces ahead (or current missing piece first)
            var d = 0
            for (p in curPiece..min(windowEnd, curPiece + 10)) {
                if (!h.havePiece(p)) {
                    h.setPieceDeadline(p, d * 250)
                    d++
                }
            }
            // Keep tail piece prioritized for MKV/MP4 container metadata until buffered
            for (p in tailStart..sess.lastPiece) {
                if (!h.havePiece(p)) {
                    h.setPieceDeadline(p, max(200, (d + 1) * 250))
                    d++
                }
            }
        } catch (_: Exception) {
        }
    }

    private fun contiguousAheadBytes(sess: ActiveStreamSession, h: TorrentHandle, byteOffset: Long): Long {
        if (sess.pieceLength <= 0 || sess.fileSize <= 0L) return 0L
        val startPiece = pieceForFileByte(sess, byteOffset)
        var total = 0L
        val maxCheck = min(sess.lastPiece, startPiece + 48)
        for (p in startPiece..maxCheck) {
            if (!h.havePiece(p)) break
            total += sess.pieceLength.toLong()
        }
        return total.coerceAtMost((sess.fileSize - byteOffset).coerceAtLeast(0L))
    }

    private fun pieceForFileByte(sess: ActiveStreamSession, byteOffset: Long): Int {
        val clamped = byteOffset.coerceIn(0L, max(0L, sess.fileSize - 1L))
        val absolute = sess.fileOffsetInTorrent + clamped
        val p = (absolute / sess.pieceLength.toLong()).toInt()
        return p.coerceIn(sess.firstPiece, sess.lastPiece)
    }

    private fun initialBufferTargetBytes(fileSize: Long): Long {
        if (fileSize <= 0L) return 6L * 1024L * 1024L
        return min(fileSize, 8L * 1024L * 1024L)
    }

    private fun effectiveReadAheadBytes(): Long {
        val profile = thermalMonitor.snapshot().effectiveProfile
        val customMb = settings.readAheadMb
        if (customMb > 0 && profile != ThermalProfile.COOLDOWN) {
            return customMb.toLong() * 1024L * 1024L
        }
        return profile.readAheadBytes
    }

    private fun buildSettingsPack(profile: ThermalProfile, capMbps: Int): SettingsPack {
        val dlLimitBps = when {
            profile == ThermalProfile.COOLDOWN -> profile.downloadRateLimitBps
            capMbps > 0 -> (capMbps.toLong() * 1024L * 1024L / 8L).toInt()
            else -> profile.downloadRateLimitBps
        }
        return SettingsPack()
            .connectionsLimit(profile.connectionsLimit)
            .activeDownloads(1)
            .activeSeeds(0)
            .activeLimit(2)
            .downloadRateLimit(dlLimitBps)
            .uploadRateLimit(profile.uploadRateLimitBps)
            .seedingOutgoingConnections(false)
            .alertQueueSize(200)
            .tickInterval(profile.tickIntervalMs)
            .listenInterfaces("0.0.0.0:0,[::]:0")
            .setBoolean(settings_pack.bool_types.enable_upnp.swigValue(), false)
            .setBoolean(settings_pack.bool_types.enable_natpmp.swigValue(), false)
            .setBoolean(settings_pack.bool_types.enable_lsd.swigValue(), profile.enableLsd)
            .setBoolean(settings_pack.bool_types.enable_dht.swigValue(), true)
            .setBoolean(settings_pack.bool_types.prefer_rc4.swigValue(), false)
            .setBoolean(settings_pack.bool_types.close_redundant_connections.swigValue(), true)
            .setBoolean(settings_pack.bool_types.smooth_connects.swigValue(), true)
            .setInteger(settings_pack.int_types.dht_upload_rate_limit.swigValue(), profile.dhtUploadRateLimitBps)
            .setInteger(settings_pack.int_types.max_out_request_queue.swigValue(), profile.maxOutRequestQueue)
            .setInteger(settings_pack.int_types.hashing_threads.swigValue(), profile.hashingThreads)
            .setInteger(settings_pack.int_types.aio_threads.swigValue(), profile.aioThreads)
            .setInteger(settings_pack.int_types.out_enc_policy.swigValue(), settings_pack.enc_policy.pe_enabled.swigValue())
            .setInteger(settings_pack.int_types.in_enc_policy.swigValue(), settings_pack.enc_policy.pe_enabled.swigValue())
            .setInteger(settings_pack.int_types.allowed_enc_level.swigValue(), settings_pack.enc_level.pe_both.swigValue())
            .setString(
                settings_pack.string_types.dht_bootstrap_nodes.swigValue(),
                "router.bittorrent.com:6881,dht.transmissionbt.com:6881,router.utorrent.com:6881"
            )
    }

    private fun applyThermalSettings(profile: ThermalProfile, force: Boolean) {
        if (!force && lastAppliedProfile == profile && lastAppliedCapMbps == settings.downloadCapMbps) return
        lastAppliedProfile = profile
        lastAppliedCapMbps = settings.downloadCapMbps
        try {
            sessionManager.applySettings(buildSettingsPack(profile, settings.downloadCapMbps))
        } catch (_: Exception) {
        }
        emitSnapshot()
    }

    private fun emitSnapshot() {
        val snap = snapshot()
        for (l in listeners) {
            try {
                l(snap)
            } catch (_: Exception) {
            }
        }
    }

    private fun folderSize(f: File): Long {
        if (!f.exists()) return 0L
        if (f.isFile) return f.length()
        var sum = 0L
        f.listFiles()?.forEach { sum += folderSize(it) }
        return sum
    }

    private fun deleteQuietly(f: File) {
        try {
            if (f.isDirectory) f.listFiles()?.forEach { deleteQuietly(it) }
            f.delete()
        } catch (_: Exception) {
        }
    }

    companion object {
        private val DEFAULT_TRACKERS = listOf(
            "udp://tracker.opentrackr.org:1337/announce",
            "udp://open.stealth.si:80/announce",
            "udp://tracker.torrent.eu.org:451/announce",
            "udp://explodie.org:6969/announce",
            "udp://open.demonii.com:1337/announce",
            "udp://exodus.desync.com:6969/announce",
            "udp://tracker.dler.org:6969/announce",
            "udp://tracker1.bt.moack.co.kr:80/announce"
        )
    }
}
