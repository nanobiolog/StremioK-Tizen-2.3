package com.stremiok.phoneserver.core

import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.io.RandomAccessFile
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.min

class LocalHttpServer(
    private val serverId: String,
    private val torrentEngine: TorrentEngine,
    private val thermalMonitor: ThermalMonitor,
    private val clientRegistry: ClientRegistry,
    private val onStateChanged: () -> Unit
) {
    private val running = AtomicBoolean(false)
    private var serverSocket: ServerSocket? = null
    private var acceptThread: Thread? = null
    private val executor = Executors.newCachedThreadPool { r ->
        Thread(r, "stremio-http-worker").apply { isDaemon = true }
    }

    @Volatile var boundPort: Int = 0
        private set

    fun start(preferredPort: Int): Int {
        if (running.get()) return boundPort
        val candidates = (listOf(preferredPort) + AppSettings.FALLBACK_PORTS.toList()).distinct()
        var lastError: Exception? = null
        var socket: ServerSocket? = null
        for (port in candidates) {
            try {
                socket = ServerSocket().apply {
                    reuseAddress = true
                    bind(InetSocketAddress("0.0.0.0", port), 32)
                }
                boundPort = port
                break
            } catch (e: Exception) {
                lastError = e
            }
        }
        if (socket == null) {
            throw IOException("Hiçbir port açılamadı (${candidates.joinToString()}): ${lastError?.message}")
        }
        serverSocket = socket
        running.set(true)
        acceptThread = Thread({
            while (running.get()) {
                try {
                    val client = socket.accept()
                    client.tcpNoDelay = true
                    client.soTimeout = 30_000
                    executor.execute { handleClient(client) }
                } catch (_: Exception) {
                    if (!running.get()) break
                }
            }
        }, "stremio-http-accept").apply {
            isDaemon = true
            start()
        }
        return boundPort
    }

    fun stop() {
        running.set(false)
        try {
            serverSocket?.close()
        } catch (_: Exception) {
        }
        serverSocket = null
        acceptThread = null
        boundPort = 0
    }

    fun buildServerJson(): JSONObject {
        val thermal = thermalMonitor.snapshot()
        val sess = torrentEngine.snapshot()
        val deviceName = listOfNotNull(
            Build.MANUFACTURER?.replaceFirstChar { it.uppercase(Locale.ROOT) },
            Build.MODEL
        ).joinToString(" ").trim().ifBlank { "Android Telefon" }
        val localIp = NetUtils.getLocalIpv4Addresses().firstOrNull() ?: ""
        return JSONObject()
            .put("app", "stremio-phone-server")
            .put("version", "1.2.1")
            .put("serverId", serverId)
            .put("name", deviceName)
            .put("model", Build.MODEL ?: "Android")
            .put("ip", localIp)
            .put("port", boundPort)
            .put("activeClients", clientRegistry.listActive().size)
            .put("selectedClientId", clientRegistry.selectedClientId)
            .put("tempC", thermal.tempC.toDouble())
            .put("isCharging", thermal.isCharging)
            .put("thermalLevel", thermal.effectiveProfile.id)
            .put("thermalBadge", thermal.badgeTr)
            .put("coolingActive", thermal.coolingActive)
            .put("overheatWarning", thermal.overheatWarning)
            .put("switchLowerQuality", thermal.overheatWarning && sess.active)
            .put("streaming", sess.active)
            .put("peers", sess.peers)
            .put("downBps", sess.downBps)
            .put("upBps", sess.upBps)
            .put("tvSendBps", sess.tvSendBps)
            .put("bufferPct", sess.bufferPct)
            .put("title", sess.title)
    }

    private fun handleClient(socket: Socket) {
        try {
            socket.use { sock ->
                val input = BufferedInputStream(sock.getInputStream(), 16 * 1024)
                val output = BufferedOutputStream(sock.getOutputStream(), 64 * 1024)
                val reqLine = readAsciiLine(input) ?: return
                val parts = reqLine.split(' ')
                if (parts.size < 2) {
                    writeJson(output, 400, "Bad Request", JSONObject().put("ok", false).put("error", "Geçersiz istek"))
                    return
                }
                val method = parts[0].uppercase(Locale.ROOT)
                val rawTarget = parts[1]
                val headers = HashMap<String, String>()
                while (true) {
                    val line = readAsciiLine(input) ?: break
                    if (line.isEmpty()) break
                    val colon = line.indexOf(':')
                    if (colon > 0) {
                        headers[line.substring(0, colon).trim().lowercase(Locale.ROOT)] =
                            line.substring(colon + 1).trim()
                    }
                }

                if (method == "OPTIONS") {
                    writeCorsEmpty(output, 204, "No Content")
                    return
                }

                val pathOnly = rawTarget.substringBefore('?')
                val query = parseQuery(rawTarget.substringAfter('?', ""))
                val remoteIp = (sock.inetAddress?.hostAddress ?: "").removePrefix("::ffff:")
                val hostHeader = headers["host"]
                val localBaseUrl = if (!hostHeader.isNullOrBlank()) {
                    "http://$hostHeader"
                } else {
                    val myIp = NetUtils.getLocalIpv4Addresses().firstOrNull() ?: "127.0.0.1"
                    "http://$myIp:$boundPort"
                }

                when {
                    method == "GET" && pathOnly == "/api/ping" -> {
                        writeJson(output, 200, "OK", buildServerJson())
                    }
                    method == "POST" && pathOnly == "/api/client/register" -> {
                        val body = readBody(input, headers)
                        val json = try {
                            if (body.isNotBlank()) JSONObject(body) else JSONObject()
                        } catch (_: Exception) {
                            JSONObject()
                        }
                        val clientId = json.optString("clientId").ifBlank { "tv-$remoteIp" }
                        val clientIp = json.optString("ip").ifBlank { remoteIp }
                        val (info, pending) = clientRegistry.register(
                            clientId = clientId,
                            name = json.optString("name"),
                            model = json.optString("model"),
                            ip = clientIp,
                            resolution = json.optString("resolution"),
                            platform = json.optString("platform"),
                            version = json.optString("version")
                        )
                        val resp = JSONObject()
                            .put("ok", true)
                            .put("selected", info.selected)
                            .put("server", buildServerJson())
                        if (pending != null) resp.put("pendingCommand", pending)
                        onStateChanged()
                        writeJson(output, 200, "OK", resp)
                    }
                    method == "GET" && pathOnly == "/api/status" -> {
                        clientRegistry.touchByIpOrId(query["clientId"] ?: "", remoteIp)
                        val reqSid = query["sessionId"]
                        val sess = torrentEngine.snapshotFor(reqSid)
                        val resp = JSONObject()
                            .put("ok", true)
                            .put("server", buildServerJson())
                            .put("session", sessionToJson(sess))
                        writeJson(output, 200, "OK", resp)
                    }
                    method == "POST" && (pathOnly == "/api/torrent/prepare" || pathOnly == "/api/torrent/prepare-bg") -> {
                        val isBg = pathOnly == "/api/torrent/prepare-bg"
                        val body = readBody(input, headers)
                        val json = try {
                            JSONObject(body)
                        } catch (_: Exception) {
                            writeJson(output, 400, "Bad Request", JSONObject().put("ok", false).put("error", "Geçersiz JSON"))
                            return
                        }
                        val infoHash = json.optString("infoHash")
                        if (!NetUtils.isValidInfoHash(infoHash)) {
                            writeJson(output, 400, "Bad Request", JSONObject().put("ok", false).put("error", "Geçersiz infoHash"))
                            return
                        }
                        val sources = mutableListOf<String>()
                        val srcArr = json.optJSONArray("sources")
                        if (srcArr != null) {
                            for (i in 0 until min(srcArr.length(), 32)) {
                                sources.add(srcArr.optString(i))
                            }
                        }
                        val peers = mutableListOf<String>()
                        val peerArr = json.optJSONArray("peers")
                        if (peerArr != null) {
                            for (i in 0 until min(peerArr.length(), 20)) {
                                peers.add(peerArr.optString(i))
                            }
                        }
                        val cid = json.optString("clientId")
                        clientRegistry.touchByIpOrId(cid, remoteIp)
                        val req = PrepareRequest(
                            infoHash = infoHash,
                            fileIdx = json.optInt("fileIdx", -1),
                            sources = sources,
                            peers = peers,
                            title = json.optString("title"),
                            clientId = cid
                        )
                        val snap = if (isBg) {
                            torrentEngine.prepareBackground(req, localBaseUrl)
                        } else {
                            torrentEngine.prepare(req, localBaseUrl)
                        }
                        onStateChanged()
                        val resp = sessionToJson(snap).put("ok", snap.error.isBlank())
                        writeJson(output, 200, "OK", resp)
                    }
                    method == "POST" && pathOnly == "/api/torrent/promote" -> {
                        val body = readBody(input, headers)
                        val sid = try {
                            if (body.isNotBlank()) JSONObject(body).optString("sessionId") else ""
                        } catch (_: Exception) {
                            ""
                        }
                        val snap = torrentEngine.promoteStandby(sid)
                        onStateChanged()
                        writeJson(output, 200, "OK", sessionToJson(snap).put("ok", snap.active && snap.error.isBlank()))
                    }
                    method == "POST" && pathOnly == "/api/torrent/stop" -> {
                        val body = readBody(input, headers)
                        val sid = try {
                            if (body.isNotBlank()) JSONObject(body).optString("sessionId") else ""
                        } catch (_: Exception) {
                            ""
                        }
                        torrentEngine.stopActiveSession(sid.ifBlank { null })
                        onStateChanged()
                        writeJson(output, 200, "OK", JSONObject().put("ok", true))
                    }
                    method == "DELETE" && pathOnly == "/api/cache" -> {
                        val freed = torrentEngine.clearAllCache()
                        onStateChanged()
                        writeJson(output, 200, "OK", JSONObject().put("ok", true).put("freedBytes", freed))
                    }
                    (method == "GET" || method == "HEAD") && pathOnly.startsWith("/stream/") -> {
                        val sid = pathOnly.removePrefix("/stream/").substringBefore('/')
                        serveStream(sock, output, sid, headers["range"], isHead = method == "HEAD")
                    }
                    method == "GET" && pathOnly == "/" -> {
                        val html = """
                            <!doctype html><html lang="tr"><meta charset="utf-8">
                            <title>Stremio Sunucu</title>
                            <body style="background:#0e1117;color:#f1f5f9;font-family:sans-serif;padding:32px">
                            <h1>Stremio Sunucu Aktif</h1>
                            <p>Port: $boundPort · Bağlı TV: ${clientRegistry.listActive().size}</p>
                            </body></html>
                        """.trimIndent().toByteArray(StandardCharsets.UTF_8)
                        writeBytes(output, 200, "OK", "text/html; charset=utf-8", html)
                    }
                    else -> {
                        writeJson(output, 404, "Not Found", JSONObject().put("ok", false).put("error", "Bulunamadı"))
                    }
                }
            }
        } catch (_: Exception) {
            // Client disconnected or socket closed during streaming/seek.
        }
    }

    private fun serveStream(
        sock: Socket,
        output: BufferedOutputStream,
        sessionId: String,
        rangeHeader: String?,
        isHead: Boolean
    ) {
        val sess = torrentEngine.sessionFor(sessionId)
        val file = sess?.filePath
        val fileSize = sess?.fileSize ?: 0L
        if (sess == null || file == null || fileSize <= 0L) {
            writeJson(output, 404, "Not Found", JSONObject().put("ok", false).put("error", "Akış oturumu bulunamadı"))
            return
        }
        val range = NetUtils.parseRangeHeader(rangeHeader, fileSize)
        if (range == null) {
            val h = "HTTP/1.1 416 Range Not Satisfiable\r\n" +
                "Content-Range: bytes */$fileSize\r\n" +
                corsHeaders() +
                "Connection: close\r\n\r\n"
            output.write(h.toByteArray(StandardCharsets.ISO_8859_1))
            output.flush()
            return
        }

        val mime = NetUtils.mimeTypeFor(sess.fileName)
        val statusLine = if (range.partial) "HTTP/1.1 206 Partial Content" else "HTTP/1.1 200 OK"
        val headers = StringBuilder(statusLine).append("\r\n")
            .append("Content-Type: ").append(mime).append("\r\n")
            .append("Accept-Ranges: bytes\r\n")
            .append("Content-Length: ").append(range.length).append("\r\n")
        if (range.partial) {
            headers.append("Content-Range: bytes ").append(range.start).append("-")
                .append(range.end).append("/").append(fileSize).append("\r\n")
        }
        headers.append(corsHeaders())
            .append("Cache-Control: no-store\r\n")
            .append("Connection: close\r\n\r\n")
        output.write(headers.toString().toByteArray(StandardCharsets.ISO_8859_1))
        output.flush()
        if (isHead) return

        sess.activeReaders.incrementAndGet()
        clientRegistry.touchByIpOrId("", (sock.inetAddress?.hostAddress ?: "").removePrefix("::ffff:"))
        onStateChanged()
        try {
            sock.soTimeout = 0
            try {
                sock.sendBufferSize = 512 * 1024
            } catch (_: Exception) {
            }
            // Do NOT let a tiny tail probe (< 256 KB near EOF) hijack the sequential playback window!
            val isTinyTailProbe = range.length in 1L..(256L * 1024L) && range.start > (fileSize - 4L * 1024L * 1024L)
            if (!torrentEngine.waitForByte(sess, range.start, { sock.isClosed || !running.get() })) {
                return
            }
            var waited = 0
            while (!file.exists() && waited < 40 && !sess.cancelled && running.get()) {
                Thread.sleep(100L)
                waited++
            }
            if (!file.exists()) return

            RandomAccessFile(file, "r").use { raf ->
                val buf = ByteArray(256 * 1024)
                var pos = range.start
                var remaining = range.length
                if (!isTinyTailProbe) {
                    torrentEngine.onSeekOrRead(sess, pos, force = true)
                }

                while (remaining > 0L && !sess.cancelled && running.get() && !sock.isClosed) {
                    if (!torrentEngine.waitForByte(sess, pos, { sock.isClosed || !running.get() })) {
                        break
                    }
                    val pieceLen = sess.pieceLength.toLong().coerceAtLeast(16 * 1024L)
                    val offsetInTorrent = sess.fileOffsetInTorrent + pos
                    val bytesLeftInPiece = pieceLen - (offsetInTorrent % pieceLen)
                    val toRead = min(min(buf.size.toLong(), remaining), bytesLeftInPiece).toInt()
                    raf.seek(pos)
                    val read = raf.read(buf, 0, toRead)
                    if (read <= 0) {
                        Thread.sleep(60L)
                        continue
                    }
                    output.write(buf, 0, read)
                    output.flush()
                    pos += read.toLong()
                    remaining -= read.toLong()
                    sess.recordTvBytesSent(read.toLong())
                    if (!isTinyTailProbe) {
                        sess.lastOffsetBytes = pos
                    }
                }
            }
        } catch (_: IOException) {
            // Expected on AVPlay seek or exit.
        } finally {
            sess.activeReaders.decrementAndGet()
            onStateChanged()
        }
    }

    private fun sessionToJson(s: SessionSnapshot): JSONObject = JSONObject()
        .put("active", s.active)
        .put("sessionId", s.sessionId)
        .put("state", s.state)
        .put("infoHash", s.infoHash)
        .put("fileIdx", s.fileIdx)
        .put("fileName", s.fileName)
        .put("fileSize", s.fileSize)
        .put("title", s.title)
        .put("downloadedBytes", s.downloadedBytes)
        .put("bufferedAheadBytes", s.bufferedAheadBytes)
        .put("streamOffsetBytes", s.streamOffsetBytes)
        .put("bufferReady", s.bufferReady)
        .put("bufferPct", s.bufferPct)
        .put("peers", s.peers)
        .put("seeds", s.seeds)
        .put("downBps", s.downBps)
        .put("upBps", s.upBps)
        .put("tvSendBps", s.tvSendBps)
        .put("streamUrl", s.streamUrl)
        .put("error", s.error)
        .put("pieceLength", s.pieceLength)
        .put("numPieces", s.numPieces)

    private fun readAsciiLine(input: InputStream): String? {
        val sb = StringBuilder()
        while (true) {
            val b = input.read()
            if (b == -1) return if (sb.isEmpty()) null else sb.toString()
            if (b == '\n'.code) break
            if (b != '\r'.code) sb.append(b.toChar())
            if (sb.length > 8192) break
        }
        return sb.toString()
    }

    private fun readBody(input: InputStream, headers: Map<String, String>): String {
        val len = headers["content-length"]?.toIntOrNull() ?: 0
        if (len <= 0) return ""
        val capped = len.coerceAtMost(512 * 1024)
        val out = ByteArrayOutputStream(capped)
        val buf = ByteArray(4096)
        var left = capped
        while (left > 0) {
            val r = input.read(buf, 0, min(buf.size, left))
            if (r <= 0) break
            out.write(buf, 0, r)
            left -= r
        }
        return out.toString(StandardCharsets.UTF_8.name())
    }

    private fun parseQuery(q: String): Map<String, String> {
        if (q.isBlank()) return emptyMap()
        val map = HashMap<String, String>()
        for (pair in q.split('&')) {
            val eq = pair.indexOf('=')
            if (eq > 0) {
                val k = URLDecoder.decode(pair.substring(0, eq), "UTF-8")
                val v = URLDecoder.decode(pair.substring(eq + 1), "UTF-8")
                map[k] = v
            }
        }
        return map
    }

    private fun corsHeaders(): String =
        "Access-Control-Allow-Origin: *\r\n" +
            "Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS, HEAD\r\n" +
            "Access-Control-Allow-Headers: Content-Type, Range, X-Client-Id\r\n" +
            "Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\n"

    private fun writeCorsEmpty(output: OutputStream, code: Int, reason: String) {
        val h = "HTTP/1.1 $code $reason\r\n${corsHeaders()}Content-Length: 0\r\nConnection: close\r\n\r\n"
        output.write(h.toByteArray(StandardCharsets.ISO_8859_1))
        output.flush()
    }

    private fun writeJson(output: OutputStream, code: Int, reason: String, json: JSONObject) {
        writeBytes(output, code, reason, "application/json; charset=utf-8", json.toString().toByteArray(StandardCharsets.UTF_8))
    }

    private fun writeBytes(output: OutputStream, code: Int, reason: String, contentType: String, bytes: ByteArray) {
        val h = "HTTP/1.1 $code $reason\r\n" +
            "Content-Type: $contentType\r\n" +
            "Content-Length: ${bytes.size}\r\n" +
            corsHeaders() +
            "Cache-Control: no-store\r\n" +
            "Connection: close\r\n\r\n"
        output.write(h.toByteArray(StandardCharsets.ISO_8859_1))
        output.write(bytes)
        output.flush()
    }

    @Suppress("unused")
    private fun unusedJsonArray(items: List<String>): JSONArray = JSONArray(items)
}
