package com.stremiok.phoneserver.core

import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue

data class TvClientInfo(
    val clientId: String,
    val name: String,
    val model: String,
    val ip: String,
    val resolution: String,
    val platform: String,
    val version: String,
    val lastSeenMs: Long,
    val selected: Boolean
)

class ClientRegistry(
    initialSelectedClientId: String,
    initialSelectedTvIp: String
) {
    private val clients = ConcurrentHashMap<String, TvClientInfo>()
    private val commands = ConcurrentHashMap<String, ConcurrentLinkedQueue<JSONObject>>()

    @Volatile var selectedClientId: String = initialSelectedClientId
    @Volatile var selectedTvIp: String = initialSelectedTvIp

    fun register(
        clientId: String,
        name: String,
        model: String,
        ip: String,
        resolution: String,
        platform: String,
        version: String
    ): Pair<TvClientInfo, JSONObject?> {
        pruneStale()
        val now = System.currentTimeMillis()
        val isSelected = isMatch(clientId, ip)
        val info = TvClientInfo(
            clientId = clientId,
            name = name.ifBlank { model.ifBlank { "Samsung Tizen TV" } },
            model = model.ifBlank { name },
            ip = ip,
            resolution = resolution,
            platform = platform,
            version = version,
            lastSeenMs = now,
            selected = isSelected
        )
        clients[clientId] = info
        val pending = commands[clientId]?.poll()
        return info to pending
    }

    fun selectClient(clientId: String, ip: String = "") {
        selectedClientId = clientId
        if (ip.isNotBlank()) selectedTvIp = ip
        for ((k, v) in clients) {
            clients[k] = v.copy(selected = isMatch(v.clientId, v.ip))
        }
    }

    fun selectTvByIp(ip: String) {
        selectedTvIp = ip
        val match = clients.values.firstOrNull { it.ip == ip }
        if (match != null) {
            selectedClientId = match.clientId
        } else {
            selectedClientId = ""
        }
        for ((k, v) in clients) {
            clients[k] = v.copy(selected = isMatch(v.clientId, v.ip))
        }
    }

    fun touchByIpOrId(clientId: String, ip: String) {
        val now = System.currentTimeMillis()
        val existing = when {
            clientId.isNotBlank() && clients.containsKey(clientId) -> clients[clientId]
            ip.isNotBlank() -> clients.values.firstOrNull { it.ip == ip }
            else -> null
        } ?: return
        clients[existing.clientId] = existing.copy(lastSeenMs = now, selected = isMatch(existing.clientId, existing.ip))
    }

    fun enqueueCommand(clientId: String, cmd: JSONObject) {
        val queue = commands.getOrPut(clientId) { ConcurrentLinkedQueue() }
        if (queue.size < 8) queue.offer(cmd)
    }

    fun enqueueToastForSelected(message: String) {
        val target = selectedOrLatest() ?: return
        enqueueCommand(target.clientId, JSONObject().put("type", "toast").put("message", message))
    }

    fun enqueueStopForSelected() {
        val target = selectedOrLatest() ?: return
        enqueueCommand(target.clientId, JSONObject().put("type", "stop"))
    }

    fun enqueueSwitchLowerQuality(tempC: Float) {
        val target = selectedOrLatest() ?: return
        enqueueCommand(
            target.clientId,
            JSONObject()
                .put("type", "switch_lower_quality")
                .put("tempC", tempC.toDouble())
                .put("message", "Telefon ısındı (${String.format("%.1f", tempC)}°C) — daha hafif kaynak hazırlanıyor")
        )
    }

    fun enqueueSetKeys(tmdb: String, mdblist: String, omdb: String): Boolean {
        val target = selectedOrLatest() ?: return false
        enqueueCommand(
            target.clientId,
            JSONObject()
                .put("type", "set_keys")
                .put("tmdb", tmdb.trim())
                .put("mdblist", mdblist.trim())
                .put("omdb", omdb.trim())
        )
        return true
    }

    fun listActive(): List<TvClientInfo> {
        pruneStale()
        return clients.values
            .map { it.copy(selected = isMatch(it.clientId, it.ip)) }
            .sortedWith(compareByDescending<TvClientInfo> { it.selected }.thenByDescending { it.lastSeenMs })
    }

    fun selectedOrLatest(): TvClientInfo? {
        val list = listActive()
        return list.firstOrNull { it.selected } ?: list.firstOrNull()
    }

    private fun isMatch(clientId: String, ip: String): Boolean {
        if (selectedClientId.isNotBlank() && selectedClientId == clientId) return true
        if (selectedTvIp.isNotBlank() && ip.isNotBlank() && selectedTvIp == ip) return true
        return false
    }

    private fun pruneStale() {
        val cutoff = System.currentTimeMillis() - STALE_MS
        for ((k, v) in clients) {
            if (v.lastSeenMs < cutoff) {
                clients.remove(k)
                commands.remove(k)
            }
        }
    }

    companion object {
        private const val STALE_MS = 45_000L
    }
}
