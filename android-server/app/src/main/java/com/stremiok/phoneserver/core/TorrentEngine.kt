package com.stremiok.phoneserver.core

import android.content.Context
import org.libtorrent4j.AlertListener
import org.libtorrent4j.Priority
import org.libtorrent4j.SessionHandle
import org.libtorrent4j.SessionManager
import org.libtorrent4j.SessionParams
import org.libtorrent4j.SettingsPack
import org.libtorrent4j.Sha1Hash
import org.libtorrent4j.TorrentFlags
import org.libtorrent4j.TorrentHandle
import org.libtorrent4j.TorrentStatus
import org.libtorrent4j.alerts.Alert
import org.libtorrent4j.alerts.AlertType
import org.libtorrent4j.alerts.MetadataReceivedAlert
import org.libtorrent4j.alerts.PieceFinishedAlert
import org.libtorrent4j.alerts.TorrentErrorAlert
import org.libtorrent4j.swig.settings_pack
import java.io.File
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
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
    val tvSendBps: Long = 0L,
    val streamUrl: String = "",
    val error: String = "",
    val pieceLength: Int = 0,
    val numPieces: Int = 0
)

/**
 * Stores ONLY pure Kotlin/JVM values — NEVER caches SWIG TorrentHandle or TorrentInfo
 * objects (alert.handle() is non-owning in libtorrent4j and becomes a dangling C++ pointer
 * as soon as the alert callback returns).
 */
class ActiveStreamSession(
    val sessionId: String,
    val infoHash: String,
    val requestedFileIdx: Int,
    val title: String,
    val baseUrl: String,
    val saveDir: File
) {
    @Volatile var metadataReceived: Boolean = false
    @Volatile var fileIdx: Int = -1
    @Volatile var fileName: String = ""
    @Volatile var filePath: File? = null
    @Volatile var fileSize: Long = 0L
    @Volatile var fileOffsetInTorrent: Long = 0L
    @Volatile var pieceLength: Int = 0
    @Volatile var numPieces: Int = 0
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
    @Volatile var lastDeadlinePiece: Int = -1
    val activeReaders = AtomicLong(0L)
    @Volatile var lastActivityMs: Long = System.currentTimeMillis()
    val tvBytesSent = AtomicLong(0L)
    @Volatile var tvRateWindowStartMs: Long = System.currentTimeMillis()
    @Volatile var tvRateLastBytes: Long = 0L
    @Volatile var tvSendBps: Long = 0L
    @Volatile var lastPrioritizedCenterPiece: Int = -1

    fun recordTvBytesSent(bytes: Long) {
        val total = tvBytesSent.addAndGet(bytes)
        val now = System.currentTimeMillis()
        lastActivityMs = now
        val dt = now - tvRateWindowStartMs
        if (dt >= 1000L) {
            tvSendBps = (((total - tvRateLastBytes) * 1000L) / dt).coerceAtLeast(0L)
            tvRateLastBytes = total
            tvRateWindowStartMs = now
        }
    }
}

class TorrentEngine(
    context: Context,
    private val thermalMonitor: ThermalMonitor
) {
    private val cacheRoot: File = File(context.cacheDir, "stremio_torrents").apply { mkdirs() }

    init {
        // Clean up any leftover files written to externalCacheDir (FUSE) by v1.0.0/v1.0.1.
        try {
            val oldExt = context.externalCacheDir?.let { File(it, "stremio_torrents") }
            if (oldExt != null && oldExt.exists()) deleteQuietly(oldExt)
        } catch (_: Throwable) {
        }
    }

    // Guards ALL access to sessionManager and any freshly resolved TorrentHandle.
    // Never hold ltLock while calling Thread.sleep(), listeners, or sessionManager.stop().
    private val ltLock = Any()
    private val sessionManager = SessionManager()
    private val listeners = CopyOnWriteArrayList<(SessionSnapshot) -> Unit>()
    private var eventExecutor = newEventExecutor()

    @Volatile private var started = false
    @Volatile private var stopping = false
    @Volatile private var active: ActiveStreamSession? = null
    @Volatile private var standby: ActiveStreamSession? = null
    @Volatile private var settings: AppSettings = AppSettings()
    @Volatile private var lastAppliedProfile: ThermalProfile? = null
    @Volatile private var lastAppliedCapMbps: Int = -1

    private fun newEventExecutor() = Executors.newSingleThreadExecutor { r ->
        Thread(r, "stremio-lt-events").apply { isDaemon = true }
    }

    // Reads ONLY primitive data (type + infoHash hex + error message) synchronously during
    // the callback. Dispatches all SessionManager/handle work onto eventExecutor so we never
    // retain a borrowed alert.handle() pointer and never deadlock libtorrent's alert loop.
    private val alertListener = object : AlertListener {
        override fun types(): IntArray = intArrayOf(
            AlertType.METADATA_RECEIVED.swig(),
            AlertType.PIECE_FINISHED.swig(),
            AlertType.TORRENT_ERROR.swig()
        )

        override fun alert(alert: Alert<*>?) {
            if (alert == null || stopping) return
            try {
                when (alert.type()) {
                    AlertType.METADATA_RECEIVED -> {
                        val m = alert as MetadataReceivedAlert
                        val hash = safeAlertHash(m.handle()) ?: return
                        postEvent { handleMetadataEvent(hash) }
                    }
                    AlertType.PIECE_FINISHED -> {
                        val p = alert as PieceFinishedAlert
                        val hash = safeAlertHash(p.handle()) ?: return
                        postEvent { handlePieceFinishedEvent(hash) }
                    }
                    AlertType.TORRENT_ERROR -> {
                        val e = alert as TorrentErrorAlert
                        val hash = safeAlertHash(e.handle()) ?: return
                        val errMsg = try {
                            e.error()?.message ?: "bilinmeyen hata"
                        } catch (_: Throwable) {
                            "bilinmeyen hata"
                        }
                        postEvent { handleTorrentErrorEvent(hash, errMsg) }
                    }
                    else -> Unit
                }
            } catch (_: Throwable) {
                // Never allow an exception to escape into libtorrent's alert dispatcher.
            }
        }
    }

    private fun safeAlertHash(handle: TorrentHandle?): String? {
        if (handle == null) return null
        return try {
            if (!handle.isValid) null else handle.infoHash()?.toHex()?.lowercase()
        } catch (_: Throwable) {
            null
        }
    }

    private fun postEvent(block: () -> Unit) {
        if (stopping) return
        try {
            eventExecutor.execute {
                if (!stopping) {
                    try {
                        block()
                    } catch (_: Throwable) {
                    }
                }
            }
        } catch (_: Throwable) {
        }
    }

    private fun sessionMatchingHash(infoHashHex: String): ActiveStreamSession? {
        val a = active
        if (a != null && !a.cancelled && a.infoHash.equals(infoHashHex, true)) return a
        val s = standby
        if (s != null && !s.cancelled && s.infoHash.equals(infoHashHex, true)) return s
        return null
    }

    private fun handleMetadataEvent(infoHashHex: String) {
        val sess = sessionMatchingHash(infoHashHex) ?: return
        if (sess.metadataReceived) return
        val changed = synchronized(ltLock) {
            if (!started || stopping || sess.cancelled || sess.metadataReceived) return@synchronized false
            val h = findValidHandleLocked(sess.infoHash) ?: return@synchronized false
            applyMetadataLocked(sess, h)
        }
        if (changed && sess === active) emitSnapshot()
    }

    private fun handlePieceFinishedEvent(infoHashHex: String) {
        val sess = sessionMatchingHash(infoHashHex) ?: return
        if (!sess.metadataReceived || sess.bufferReady) return
        val becameReady = synchronized(ltLock) {
            if (!started || stopping || sess.cancelled || sess.bufferReady) return@synchronized false
            val h = findValidHandleLocked(sess.infoHash) ?: return@synchronized false
            checkBufferReadyLocked(sess, h)
        }
        if (becameReady && sess === active) emitSnapshot()
    }

    private fun handleTorrentErrorEvent(infoHashHex: String, errMsg: String) {
        val sess = sessionMatchingHash(infoHashHex) ?: return
        sess.error = "Torrent hatası: $errMsg"
        if (sess === active) emitSnapshot()
    }

    private val thermalListener: (ThermalSnapshot) -> Unit = { snap ->
        if (started && !stopping) {
            postEvent { applyThermalSettings(snap.effectiveProfile, force = false) }
        }
    }

    fun start(initialSettings: AppSettings) {
        synchronized(ltLock) {
            settings = initialSettings
            if (started) return
            stopping = false
            if (eventExecutor.isShutdown) eventExecutor = newEventExecutor()
            val eff = thermalMonitor.snapshot().effectiveProfile
            val sp = buildSettingsPack(eff, initialSettings.downloadCapMbps)
            sessionManager.addListener(alertListener)
            sessionManager.start(SessionParams(sp))
            // Keep session paused while idle for minimal battery drain and zero phone heating.
            sessionManager.pause()
            started = true
            lastAppliedProfile = eff
            lastAppliedCapMbps = initialSettings.downloadCapMbps
        }
        thermalMonitor.addListener(thermalListener)
    }

    fun updateSettings(newSettings: AppSettings) {
        settings = newSettings
        if (!started || stopping) return
        postEvent {
            applyThermalSettings(thermalMonitor.snapshot().effectiveProfile, force = true)
            val sess = active ?: return@postEvent
            if (sess.cancelled || !sess.metadataReceived) return@postEvent
            synchronized(ltLock) {
                if (!started || stopping || sess.cancelled) return@synchronized
                val h = findValidHandleLocked(sess.infoHash) ?: return@synchronized
                updateSlidingWindowLocked(sess, h, sess.lastOffsetBytes, force = true)
            }
        }
    }

    fun stopEngine() {
        thermalMonitor.removeListener(thermalListener)
        stopping = true
        try {
            sessionManager.removeListener(alertListener)
        } catch (_: Throwable) {
        }
        stopActiveSession(deleteFiles = settings.autoCleanCache)
        eventExecutor.shutdownNow()
        try {
            eventExecutor.awaitTermination(1500L, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
        }
        val shouldStop = synchronized(ltLock) {
            if (!started) false else {
                started = false
                true
            }
        }
        if (shouldStop) {
            try {
                sessionManager.stop()
            } catch (_: Throwable) {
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

    fun hasStandbyBuffering(): Boolean = standby?.let { !it.cancelled && !it.bufferReady } == true

    fun standbySnapshot(): SessionSnapshot = snapshotForSession(standby)

    fun prepareBackground(req: PrepareRequest, localBaseUrl: String): SessionSnapshot {
        require(NetUtils.isValidInfoHash(req.infoHash)) { "Geçersiz torrent infoHash" }
        val hash = req.infoHash.trim().lowercase()
        val existingActive = active
        if (existingActive != null && !existingActive.cancelled && existingActive.infoHash == hash) {
            return snapshotForSession(existingActive)
        }
        stopStandbySession()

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
        standby = sess
        queueTorrent(sess, req)
        return snapshotForSession(sess)
    }

    fun promoteStandby(sessionId: String): SessionSnapshot {
        val st = standby
        if (st == null || st.cancelled || st.sessionId != sessionId) {
            return snapshot()
        }
        val oldActive = active
        active = st
        standby = null
        if (oldActive != null && oldActive !== st) {
            cancelAndRemoveSession(oldActive, deleteFiles = settings.autoCleanCache, pauseIfIdle = false)
        }
        emitSnapshot()
        return snapshot()
    }

    fun stopStandbySession() {
        val st = standby ?: return
        standby = null
        cancelAndRemoveSession(st, deleteFiles = settings.autoCleanCache, pauseIfIdle = (active == null))
    }

    fun prepare(req: PrepareRequest, localBaseUrl: String): SessionSnapshot {
        require(NetUtils.isValidInfoHash(req.infoHash)) { "Geçersiz torrent infoHash" }
        val hash = req.infoHash.trim().lowercase()

        // Only keep 1 active torrent at a time (plus optional background standby during thermal switch).
        val existing = active
        if (existing != null && !existing.cancelled && existing.infoHash == hash &&
            (req.fileIdx < 0 || req.fileIdx == existing.requestedFileIdx)
        ) {
            return snapshot()
        }
        val existingStandby = standby
        if (existingStandby != null && !existingStandby.cancelled && existingStandby.infoHash == hash) {
            return promoteStandby(existingStandby.sessionId)
        }
        stopStandbySession()
        stopActiveSession(deleteFiles = settings.autoCleanCache)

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
        queueTorrent(sess, req)
        val snap = snapshot()
        emitSnapshot()
        return snap
    }

    private fun queueTorrent(sess: ActiveStreamSession, req: PrepareRequest) {
        val magnet = NetUtils.buildMagnetUri(
            infoHash = sess.infoHash,
            trackers = req.sources.ifEmpty { DEFAULT_TRACKERS },
            peers = req.peers,
            name = req.title
        )
        synchronized(ltLock) {
            if (!started && !stopping) {
                val eff = thermalMonitor.snapshot().effectiveProfile
                val sp = buildSettingsPack(eff, settings.downloadCapMbps)
                sessionManager.addListener(alertListener)
                sessionManager.start(SessionParams(sp))
                started = true
                lastAppliedProfile = eff
                lastAppliedCapMbps = settings.downloadCapMbps
            }
            if (started && !stopping) {
                try {
                    if (sessionManager.isPaused) sessionManager.resume()
                    applyThermalSettingsLocked(thermalMonitor.snapshot().effectiveProfile, force = true)
                    val flags = TorrentFlags.SEQUENTIAL_DOWNLOAD.or_(TorrentFlags.DEFAULT_DONT_DOWNLOAD)
                    sessionManager.download(magnet, sess.saveDir, flags)
                } catch (e: Throwable) {
                    sess.error = "Magnet başlatılamadı: ${e.message ?: "bilinmiyor"}"
                }
            }
        }
    }

    fun stopActiveSession(sessionId: String? = null, deleteFiles: Boolean = settings.autoCleanCache) {
        if (!sessionId.isNullOrBlank()) {
            val st = standby
            if (st != null && st.sessionId == sessionId) {
                stopStandbySession()
                return
            }
        }
        val current = active ?: return
        if (!sessionId.isNullOrBlank() && current.sessionId != sessionId) return
        active = null
        cancelAndRemoveSession(current, deleteFiles = deleteFiles, pauseIfIdle = (standby == null))
        emitSnapshot()
    }

    private fun cancelAndRemoveSession(sess: ActiveStreamSession, deleteFiles: Boolean, pauseIfIdle: Boolean) {
        sess.cancelled = true
        synchronized(ltLock) {
            if (started) {
                val h = findValidHandleLocked(sess.infoHash)
                if (h != null) {
                    try {
                        if (deleteFiles) {
                            sessionManager.remove(h, SessionHandle.DELETE_FILES)
                        } else {
                            sessionManager.remove(h)
                        }
                    } catch (_: Throwable) {
                    }
                }
                if (pauseIfIdle && active == null && standby == null) {
                    try {
                        sessionManager.pause()
                    } catch (_: Throwable) {
                    }
                }
            }
        }
        if (deleteFiles) {
            deleteQuietly(sess.saveDir)
        }
    }

    fun cleanupStaleIfIdle(maxIdleMs: Long = 10L * 60L * 1000L): Boolean {
        val now = System.currentTimeMillis()
        val cur = active
        if (cur != null && !cur.cancelled && cur.activeReaders.get() == 0L && now - cur.lastActivityMs > maxIdleMs) {
            stopActiveSession(cur.sessionId, deleteFiles = settings.autoCleanCache)
            return true
        }
        val sb = standby
        if (sb != null && !sb.cancelled && sb.activeReaders.get() == 0L && now - sb.lastActivityMs > maxIdleMs) {
            cancelAndRemoveSession(sb, deleteFiles = settings.autoCleanCache, pauseIfIdle = (active == null))
            standby = null
            return true
        }
        return false
    }

    fun clearAllCache(): Long {
        val freed = cacheSizeBytes()
        stopStandbySession()
        if (active != null) {
            stopActiveSession(deleteFiles = true)
        }
        cacheRoot.listFiles()?.forEach { deleteQuietly(it) }
        return freed
    }

    fun cacheSizeBytes(): Long = folderSize(cacheRoot)

    fun sessionFor(sessionId: String): ActiveStreamSession? {
        val a = active
        if (a != null && !a.cancelled && a.sessionId == sessionId) return a
        val s = standby
        if (s != null && !s.cancelled && s.sessionId == sessionId) return s
        return null
    }

    fun onSeekOrRead(sess: ActiveStreamSession, byteOffset: Long, force: Boolean = false) {
        if (sess.cancelled) return
        sess.lastOffsetBytes = byteOffset
        if (!sess.metadataReceived || sess.pieceLength <= 0) return
        synchronized(ltLock) {
            if (!started || stopping || sess.cancelled) return
            val h = findValidHandleLocked(sess.infoHash) ?: return
            updateSlidingWindowLocked(sess, h, byteOffset, force = force)
        }
    }

    /**
     * Blocks gently until the piece containing [byteOffset] is verified on disk,
     * keeping sliding piece deadlines tight without holding ltLock while sleeping.
     */
    fun waitForByte(
        sess: ActiveStreamSession,
        byteOffset: Long,
        isCancelled: () -> Boolean,
        timeoutMs: Long = 35_000L
    ): Boolean {
        if (sess.cancelled || isCancelled() || !sess.metadataReceived || sess.pieceLength <= 0) return false
        val piece = pieceForFileByte(sess, byteOffset)
        val firstReady = synchronized(ltLock) {
            if (!started || stopping || sess.cancelled) return@synchronized false
            val h = findValidHandleLocked(sess.infoHash) ?: return@synchronized false
            try {
                if (h.havePiece(piece)) {
                    val now = System.currentTimeMillis()
                    if (now - sess.lastWindowUpdateMs > 1200L) {
                        updateSlidingWindowLocked(sess, h, byteOffset, force = false)
                    }
                    true
                } else {
                    updateSlidingWindowLocked(sess, h, byteOffset, force = true)
                    false
                }
            } catch (_: Throwable) {
                false
            }
        }
        if (firstReady) return true

        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (sess.cancelled || stopping || isCancelled()) return false
                    val ready = synchronized(ltLock) {
                        if (!started || stopping || sess.cancelled) return@synchronized null
                        val h = findValidHandleLocked(sess.infoHash) ?: return@synchronized null
                        try {
                            val have = h.havePiece(piece)
                            if (!have && System.currentTimeMillis() - sess.lastWindowUpdateMs > 2500L) {
                                updateSlidingWindowLocked(sess, h, byteOffset, force = true)
                            }
                            have
                        } catch (_: Throwable) {
                            null
                        }
                    }
            if (ready == true) return true
            if (ready == null) return false
            try {
                Thread.sleep(120L)
            } catch (_: InterruptedException) {
                return false
            }
        }
        return false
    }

    fun snapshot(): SessionSnapshot = snapshotForSession(active)

    fun snapshotFor(sessionId: String?): SessionSnapshot {
        if (sessionId.isNullOrBlank()) return snapshotForSession(active)
        return snapshotForSession(sessionFor(sessionId))
    }

    private fun snapshotForSession(sess: ActiveStreamSession?): SessionSnapshot {
        if (sess == null || sess.cancelled) return SessionSnapshot(active = false, state = "idle")

        var downloadedBytes = 0L
        var ahead = 0L
        var peers = 0
        var seeds = 0
        var downBps = 0L
        var upBps = 0L

        synchronized(ltLock) {
            if (started && !stopping && !sess.cancelled) {
                val h = findValidHandleLocked(sess.infoHash)
                if (h != null) {
                    try {
                        val st: TorrentStatus? = h.status()
                        if (st != null) {
                            if (!sess.metadataReceived && st.hasMetadata()) {
                                applyMetadataLocked(sess, h)
                            }
                            if (sess.metadataReceived && !sess.bufferReady) {
                                checkBufferReadyLocked(sess, h)
                            }
                            downloadedBytes = st.totalWantedDone()
                            peers = st.numPeers()
                            seeds = st.numSeeds()
                            downBps = st.downloadPayloadRate().toLong()
                            upBps = st.uploadPayloadRate().toLong()
                        }
                        if (sess.metadataReceived && sess.pieceLength > 0) {
                            ahead = contiguousAheadBytesLocked(sess, h, sess.lastOffsetBytes)
                        }
                    } catch (_: Throwable) {
                    }
                }
            }
        }

        val state = when {
            sess.error.isNotBlank() -> "error"
            sess.bufferReady && sess.activeReaders.get() > 0L -> "streaming"
            sess.bufferReady -> "ready"
            sess.metadataReceived -> "buffering"
            else -> "metadata"
        }
        val targetBuf = initialBufferTargetBytes(sess.fileSize)
        val bufPct = when {
            sess.bufferReady -> 100
            !sess.metadataReceived -> 0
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
            downloadedBytes = downloadedBytes,
            bufferedAheadBytes = ahead,
            streamOffsetBytes = sess.lastOffsetBytes,
            bufferReady = sess.bufferReady,
            bufferPct = bufPct,
            peers = peers,
            seeds = seeds,
            downBps = downBps,
            upBps = upBps,
            tvSendBps = if (sess.activeReaders.get() > 0L) sess.tvSendBps else 0L,
            streamUrl = streamUrl,
            error = sess.error,
            pieceLength = sess.pieceLength,
            numPieces = sess.numPieces
        )
    }

    // Must be called strictly while holding ltLock.
    private fun findValidHandleLocked(infoHashHex: String): TorrentHandle? {
        return try {
            val h = sessionManager.find(Sha1Hash.parseHex(infoHashHex))
            if (h != null && h.isValid) h else null
        } catch (_: Throwable) {
            null
        }
    }

    // Must be called strictly while holding ltLock.
    private fun applyMetadataLocked(sess: ActiveStreamSession, h: TorrentHandle): Boolean {
        if (sess.cancelled || sess.metadataReceived) return false
        val ti = try {
            h.torrentFile()
        } catch (_: Throwable) {
            null
        } ?: return false
        val fs = ti.files()
        val files = (0 until fs.numFiles()).map { idx ->
            fs.fileName(idx) to fs.fileSize(idx)
        }
        val chosenIdx = NetUtils.chooseVideoFileIndex(files, sess.requestedFileIdx)
        if (chosenIdx < 0) {
            sess.error = "Torrent içinde oynatılabilir video dosyası bulunamadı"
            return true
        }

        val priorities = Array(fs.numFiles()) { idx ->
            if (idx == chosenIdx) Priority.DEFAULT else Priority.IGNORE
        }
        h.prioritizeFiles(priorities)

        val fileSize = fs.fileSize(chosenIdx)
        val pieceLen = ti.pieceLength()
        val numPieces = ti.numPieces()
        val firstPr = ti.mapFile(chosenIdx, 0L, 1)
        val lastPr = ti.mapFile(chosenIdx, max(0L, fileSize - 1L), 1)
        val fullPath = File(fs.filePath(chosenIdx, sess.saveDir.absolutePath))

        sess.fileIdx = chosenIdx
        sess.fileName = fs.fileName(chosenIdx)
        sess.filePath = fullPath
        sess.fileSize = fileSize
        sess.fileOffsetInTorrent = fs.fileOffset(chosenIdx)
        sess.pieceLength = pieceLen
        sess.numPieces = numPieces
        sess.firstPiece = firstPr.piece().coerceIn(0, max(0, numPieces - 1))
        sess.lastPiece = lastPr.piece().coerceIn(sess.firstPiece, max(0, numPieces - 1))
        sess.metadataReadyAt = System.currentTimeMillis()
        sess.metadataReceived = true

        updateSlidingWindowLocked(sess, h, 0L, force = true)
        checkBufferReadyLocked(sess, h)
        return true
    }

    // Must be called strictly while holding ltLock.
    private fun checkBufferReadyLocked(sess: ActiveStreamSession, h: TorrentHandle): Boolean {
        if (sess.bufferReady || sess.fileSize <= 0L || sess.pieceLength <= 0) return false
        val targetBytes = initialBufferTargetBytes(sess.fileSize)
        val ahead = contiguousAheadBytesLocked(sess, h, 0L)
        val fileExists = sess.filePath?.exists() == true
        if (ahead >= targetBytes && fileExists) {
            if (sess.headReadyAt == 0L) sess.headReadyAt = System.currentTimeMillis()
            val tailReady = try {
                h.havePiece(sess.lastPiece)
            } catch (_: Throwable) {
                false
            }
            val waitedTail = System.currentTimeMillis() - sess.headReadyAt
            // Give tail piece up to 6s after head is buffered so seek/duration headers load cleanly.
            if (tailReady || waitedTail >= 6_000L || sess.lastPiece == sess.firstPiece) {
                sess.bufferReady = true
                return true
            }
        }
        return false
    }

    // Must be called strictly while holding ltLock.
    private fun updateSlidingWindowLocked(
        sess: ActiveStreamSession,
        h: TorrentHandle,
        byteOffset: Long,
        force: Boolean
    ) {
        if (sess.pieceLength <= 0 || sess.fileSize <= 0L || sess.numPieces <= 0) return
        val curPiece = pieceForFileByte(sess, byteOffset)
        val now = System.currentTimeMillis()
        val pieceDelta = kotlin.math.abs(curPiece - sess.lastWindowCenterPiece)
        if (!force && curPiece == sess.lastWindowCenterPiece && now - sess.lastWindowUpdateMs < 1_500L) {
            return
        }
        val isSeek = sess.lastPrioritizedCenterPiece < 0 || kotlin.math.abs(curPiece - sess.lastPrioritizedCenterPiece) >= 4
        sess.lastWindowCenterPiece = curPiece
        sess.lastWindowUpdateMs = now

        val readAheadBytes = effectiveReadAheadBytes()
        val windowPieces = max(6, ceil(readAheadBytes.toDouble() / sess.pieceLength.toDouble()).toInt())
        val windowEnd = min(sess.lastPiece, curPiece + windowPieces)
        val headEnd = min(sess.lastPiece, sess.firstPiece + 1)
        val tailStart = max(sess.firstPiece, sess.lastPiece - 1)

        try {
            // Re-prioritize the full torrent array ONLY on first metadata or when moving >= 4 pieces
            // (seek or major progress) — avoids thrashing libtorrent's picker and dropping peer requests!
            if (isSeek || pieceDelta >= 2) {
                sess.lastPrioritizedCenterPiece = curPiece
                val priorities = Array(sess.numPieces) { p ->
                    if (p < sess.firstPiece || p > sess.lastPiece) {
                        Priority.IGNORE
                    } else {
                        val inHead = p in sess.firstPiece..headEnd
                        val inTail = p in tailStart..sess.lastPiece
                        val inWindow = p in curPiece..windowEnd
                        val alreadyHave = h.havePiece(p)
                        when {
                            alreadyHave -> Priority.DEFAULT // keep downloadedBytes accurate (never drop backwards)
                            p == curPiece || p == curPiece + 1 -> Priority.TOP_PRIORITY
                            inWindow || inHead || inTail -> Priority.DEFAULT
                            else -> Priority.IGNORE
                        }
                    }
                }
                h.prioritizePieces(priorities)
            }

            // Clear deadlines ONLY on an actual seek; otherwise focus ALL bandwidth on the
            // very next 1–3 missing pieces so each 4 MB piece completes FAST instead of splitting
            // bandwidth 11 ways (which causes 100 KB/s stalls per piece on AVPlay!).
            if (isSeek) {
                h.clearPieceDeadlines()
                sess.lastDeadlinePiece = -1
            }
            if (isSeek || curPiece != sess.lastDeadlinePiece) {
                sess.lastDeadlinePiece = curPiece
                var missingIdx = 0
                for (p in curPiece..min(windowEnd, curPiece + 3)) {
                    if (!h.havePiece(p)) {
                        h.piecePriority(p, if (missingIdx == 0) Priority.TOP_PRIORITY else Priority.DEFAULT)
                        h.setPieceDeadline(p, missingIdx * 1800)
                        missingIdx++
                        if (missingIdx >= 3) break
                    }
                }
                // Keep tail piece prioritized gently only before playback has buffered past head
                if (!sess.bufferReady) {
                    for (p in tailStart..sess.lastPiece) {
                        if (!h.havePiece(p)) {
                            h.setPieceDeadline(p, 2500)
                            break
                        }
                    }
                }
            }
        } catch (_: Throwable) {
        }
    }

    // Must be called strictly while holding ltLock.
    private fun contiguousAheadBytesLocked(
        sess: ActiveStreamSession,
        h: TorrentHandle,
        byteOffset: Long
    ): Long {
        if (sess.pieceLength <= 0 || sess.fileSize <= 0L) return 0L
        val startPiece = pieceForFileByte(sess, byteOffset)
        var total = 0L
        val maxCheck = min(sess.lastPiece, startPiece + 48)
        for (p in startPiece..maxCheck) {
            val have = try {
                h.havePiece(p)
            } catch (_: Throwable) {
                false
            }
            if (!have) break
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
        if (fileSize <= 0L) return 8L * 1024L * 1024L
        return min(fileSize, 12L * 1024L * 1024L)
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
            .setBoolean(settings_pack.bool_types.no_atime_storage.swigValue(), true)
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
        val changed = synchronized(ltLock) {
            if (!started || stopping) return@synchronized false
            applyThermalSettingsLocked(profile, force)
        }
        if (changed) emitSnapshot()
    }

    // Must be called strictly while holding ltLock.
    private fun applyThermalSettingsLocked(profile: ThermalProfile, force: Boolean): Boolean {
        if (!force && lastAppliedProfile == profile && lastAppliedCapMbps == settings.downloadCapMbps) return false
        lastAppliedProfile = profile
        lastAppliedCapMbps = settings.downloadCapMbps
        try {
            sessionManager.applySettings(buildSettingsPack(profile, settings.downloadCapMbps))
        } catch (_: Throwable) {
        }
        return true
    }

    private fun emitSnapshot() {
        val snap = snapshot()
        for (l in listeners) {
            try {
                l(snap)
            } catch (_: Throwable) {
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
        } catch (_: Throwable) {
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
