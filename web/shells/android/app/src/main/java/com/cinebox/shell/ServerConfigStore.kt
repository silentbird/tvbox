package com.cinebox.shell

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

enum class DohProvider(val id: String, val label: String) {
    SYSTEM("system", "系统默认 DNS"),
    ALIDNS("alidns", "阿里 DoH (223.5.5.5)"),
    DNSPOD("dnspod", "DNSPod DoH (119.29.29.29)");

    companion object {
        fun fromId(id: String?): DohProvider =
            entries.firstOrNull { it.id == id } ?: ALIDNS
    }
}

data class ServerEndpoint(
    val id: String = UUID.randomUUID().toString(),
    val name: String,
    val url: String,
    val enabled: Boolean = true
)

data class ServerConfig(
    val endpoints: List<ServerEndpoint> = emptyList(),
    val activeEndpointId: String? = null,
    val dohProvider: DohProvider = DohProvider.ALIDNS,
    val preferIpv4: Boolean = true,
    val preferredIps: Map<String, String> = emptyMap()
) {
    fun activeEndpoint(): ServerEndpoint? {
        val enabledList = endpoints.filter { it.enabled && it.url.isNotBlank() }
        if (enabledList.isEmpty()) return null
        return enabledList.firstOrNull { it.id == activeEndpointId } ?: enabledList.first()
    }
}

class ServerConfigStore(context: Context) {

    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    @Synchronized
    fun load(): ServerConfig {
        val raw = prefs.getString(KEY_CONFIG_JSON, null) ?: return ServerConfig()
        return try {
            parseConfig(JSONObject(raw))
        } catch (_: Exception) {
            ServerConfig()
        }
    }

    @Synchronized
    fun save(config: ServerConfig) {
        val json = serializeConfig(config).toString()
        prefs.edit().putString(KEY_CONFIG_JSON, json).apply()
    }

    @Synchronized
    fun setActiveEndpoint(endpointId: String) {
        val current = load()
        if (current.endpoints.any { it.id == endpointId }) {
            save(current.copy(activeEndpointId = endpointId))
        }
    }

    private fun parseConfig(obj: JSONObject): ServerConfig {
        val endpoints = mutableListOf<ServerEndpoint>()
        val arr = obj.optJSONArray("endpoints") ?: JSONArray()
        for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            val url = normalizeUrl(item.optString("url", ""))
            if (url.isBlank()) continue
            endpoints.add(
                ServerEndpoint(
                    id = item.optString("id").ifBlank { UUID.randomUUID().toString() },
                    name = item.optString("name").ifBlank { url },
                    url = url,
                    enabled = item.optBoolean("enabled", true)
                )
            )
        }

        val preferredIps = linkedMapOf<String, String>()
        val ipObj = obj.optJSONObject("preferredIps")
        if (ipObj != null) {
            val keys = ipObj.keys()
            while (keys.hasNext()) {
                val host = keys.next().trim().lowercase()
                val ip = ipObj.optString(host).trim()
                if (host.isNotBlank() && ip.isNotBlank()) {
                    preferredIps[host] = ip
                }
            }
        }

        val activeId = obj.optString("activeEndpointId").ifBlank { null }
        val doh = DohProvider.fromId(obj.optString("dohProvider", DohProvider.ALIDNS.id))
        val preferIpv4 = obj.optBoolean("preferIpv4", true)

        return ServerConfig(
            endpoints = endpoints,
            activeEndpointId = activeId,
            dohProvider = doh,
            preferIpv4 = preferIpv4,
            preferredIps = preferredIps
        )
    }

    private fun serializeConfig(config: ServerConfig): JSONObject {
        val obj = JSONObject()
        val arr = JSONArray()
        for (ep in config.endpoints) {
            val normalized = normalizeUrl(ep.url)
            if (normalized.isBlank()) continue
            val item = JSONObject()
                .put("id", ep.id)
                .put("name", ep.name.ifBlank { normalized })
                .put("url", normalized)
                .put("enabled", ep.enabled)
            arr.put(item)
        }
        obj.put("endpoints", arr)
        obj.put("activeEndpointId", config.activeEndpointId ?: "")
        obj.put("dohProvider", config.dohProvider.id)
        obj.put("preferIpv4", config.preferIpv4)

        val ipObj = JSONObject()
        config.preferredIps.forEach { (host, ip) ->
            val h = host.trim().lowercase()
            val v = ip.trim()
            if (h.isNotBlank() && v.isNotBlank()) {
                ipObj.put(h, v)
            }
        }
        obj.put("preferredIps", ipObj)
        return obj
    }

    companion object {
        private const val PREFS_NAME = "cinebox_shell_config"
        private const val KEY_CONFIG_JSON = "server_config_v1"

        fun normalizeUrl(raw: String): String {
            var s = raw.trim()
            if (s.isBlank()) return ""
            if (!s.startsWith("http://", ignoreCase = true) && !s.startsWith("https://", ignoreCase = true)) {
                val lower = s.lowercase()
                val isLocalOrIp = lower.startsWith("localhost") ||
                    lower.startsWith("127.") ||
                    lower.startsWith("10.") ||
                    lower.startsWith("192.168.") ||
                    lower.startsWith("100.") ||
                    lower.startsWith("[") ||
                    Regex("^172\\.(1[6-9]|2\\d|3[0-1])\\.").containsMatchIn(lower)
                s = if (isLocalOrIp) "http://$s" else "https://$s"
            }
            return s.trimEnd('/')
        }

        fun parsePreferredIpsText(text: String): Map<String, String> {
            val map = linkedMapOf<String, String>()
            text.lines().forEach { line ->
                val cleaned = line.trim()
                if (cleaned.isEmpty() || cleaned.startsWith("#")) return@forEach
                val sepIdx = cleaned.indexOf('=').takeIf { it > 0 } ?: cleaned.indexOf(' ')
                if (sepIdx > 0) {
                    val host = cleaned.substring(0, sepIdx).trim().lowercase()
                    val ip = cleaned.substring(sepIdx + 1).trim()
                    if (host.isNotBlank() && ip.isNotBlank()) {
                        map[host] = ip
                    }
                }
            }
            return map
        }

        fun formatPreferredIpsText(map: Map<String, String>): String =
            map.entries.joinToString("\n") { (host, ip) -> "$host=$ip" }
    }
}
