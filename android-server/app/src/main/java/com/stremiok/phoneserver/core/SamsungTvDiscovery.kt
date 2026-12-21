package com.stremiok.phoneserver.core

import android.content.Context
import android.net.wifi.WifiManager
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

data class DiscoveredTv(
    val ip: String,
    val name: String,
    val model: String,
    val id: String
)

object SamsungTvDiscovery {
    private const val SSDP_ADDR = "239.255.255.250"
    private const val SSDP_PORT = 1900

    fun scan(context: Context): List<DiscoveredTv> {
        val found = ConcurrentHashMap<String, DiscoveredTv>()
        val myIp = NetUtils.getLocalIpv4Addresses().firstOrNull() ?: ""
        val candidateIps = ConcurrentHashMap.newKeySet<String>()

        // 1) SSDP multicast probe (holds multicast lock strictly during probe)
        val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        val mlock = wifi?.createMulticastLock("stremio-tv-scan")?.apply { setReferenceCounted(false) }
        try {
            mlock?.acquire()
            val targets = listOf(
                "urn:samsung.com:device:RemoteControlReceiver:1",
                "urn:dial-multiscreen-org:service:dial:1",
                "ssdp:all"
            )
            DatagramSocket().use { socket ->
                socket.soTimeout = 1200
                val group = InetAddress.getByName(SSDP_ADDR)
                for (st in targets) {
                    val msg = (
                        "M-SEARCH * HTTP/1.1\r\n" +
                            "HOST: $SSDP_ADDR:$SSDP_PORT\r\n" +
                            "MAN: \"ssdp:discover\"\r\n" +
                            "MX: 2\r\n" +
                            "ST: $st\r\n\r\n"
                        ).toByteArray(StandardCharsets.ISO_8859_1)
                    socket.send(DatagramPacket(msg, msg.size, group, SSDP_PORT))
                }
                val buf = ByteArray(2048)
                val endAt = System.currentTimeMillis() + 2200L
                while (System.currentTimeMillis() < endAt) {
                    try {
                        val packet = DatagramPacket(buf, buf.size)
                        socket.receive(packet)
                        val senderIp = packet.address?.hostAddress ?: continue
                        if (senderIp != myIp && NetUtils.isPrivateIpv4(senderIp)) {
                            val body = String(packet.data, 0, packet.length, StandardCharsets.ISO_8859_1)
                            if (body.contains("samsung", true) || body.contains("tizen", true) || body.contains("dial", true)) {
                                candidateIps.add(senderIp)
                            }
                        }
                    } catch (_: Exception) {
                        break
                    }
                }
            }
        } catch (_: Exception) {
        } finally {
            try {
                if (mlock?.isHeld == true) mlock.release()
            } catch (_: Exception) {
            }
        }

        // 2) Fast parallel check of Samsung port 8001 /api/v2/ across subnet (catches TVs ignoring SSDP)
        val pool = Executors.newFixedThreadPool(24)
        val ipsToProbe = LinkedHashSet<String>()
        ipsToProbe.addAll(candidateIps)
        if (myIp.isNotBlank()) {
            val prefix = myIp.substringBeforeLast('.') + "."
            for (host in 1..254) {
                val ip = prefix + host
                if (ip != myIp) ipsToProbe.add(ip)
            }
        }
        for (ip in ipsToProbe) {
            pool.execute {
                val tv = probeSamsungTv(ip)
                if (tv != null) found[ip] = tv
            }
        }
        pool.shutdown()
        try {
            pool.awaitTermination(5, TimeUnit.SECONDS)
        } catch (_: Exception) {
        }
        return found.values.sortedBy { it.name.lowercase() }
    }

    fun probeSamsungTv(ip: String): DiscoveredTv? {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL("http://$ip:8001/api/v2/").openConnection() as HttpURLConnection).apply {
                connectTimeout = 550
                readTimeout = 700
                requestMethod = "GET"
            }
            if (conn.responseCode !in 200..299) return null
            val body = conn.inputStream.bufferedReader(StandardCharsets.UTF_8).use { it.readText() }
            val root = JSONObject(body)
            val dev = root.optJSONObject("device") ?: root
            val name = dev.optString("name").ifBlank { root.optString("name") }.ifBlank { "Samsung TV ($ip)" }
            val model = dev.optString("modelName").ifBlank { dev.optString("model") }.ifBlank { "Tizen TV" }
            val id = dev.optString("id").ifBlank { ip }
            DiscoveredTv(ip = ip, name = name, model = model, id = id)
        } catch (_: Exception) {
            null
        } finally {
            conn?.disconnect()
        }
    }

    fun launchStremioOnTv(tvIp: String, appId: String = "StrTzEs5v1.StremioK"): Boolean {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL("http://$tvIp:8001/api/v2/applications/$appId").openConnection() as HttpURLConnection).apply {
                connectTimeout = 2000
                readTimeout = 3000
                requestMethod = "POST"
                doOutput = true
                setFixedLengthStreamingMode(0)
            }
            conn.responseCode in 200..299
        } catch (_: Exception) {
            false
        } finally {
            conn?.disconnect()
        }
    }
}
