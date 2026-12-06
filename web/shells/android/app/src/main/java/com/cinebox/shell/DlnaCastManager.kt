package com.cinebox.shell

import android.content.Context
import android.net.wifi.WifiManager
import android.util.Xml
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import org.xmlpull.v1.XmlPullParser
import java.io.StringReader
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.SocketTimeoutException
import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

data class DlnaDeviceInfo(
    val id: String,
    val name: String,
    val ip: String,
    val manufacturer: String? = null,
    val modelName: String? = null,
    val controlUrl: String,
    val renderingControlUrl: String? = null,
    val serviceType: String = DlnaCastManager.AV_TRANSPORT_SERVICE
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("name", name)
        put("ip", ip)
        put("controlUrl", controlUrl)
        put("serviceType", serviceType)
        if (!manufacturer.isNullOrBlank()) put("manufacturer", manufacturer)
        if (!modelName.isNullOrBlank()) put("modelName", modelName)
        if (!renderingControlUrl.isNullOrBlank()) put("renderingControlUrl", renderingControlUrl)
    }
}

class DlnaCastManager(
    private val context: Context,
    private val localStreamProxy: LocalStreamProxy
) {
    private val httpClient = OkHttpClient.Builder()
        .connectTimeout(4, TimeUnit.SECONDS)
        .readTimeout(5, TimeUnit.SECONDS)
        .writeTimeout(5, TimeUnit.SECONDS)
        .build()

    private val devicesById = ConcurrentHashMap<String, DlnaDeviceInfo>()

    @Volatile
    private var activeDeviceId: String? = null

    @Volatile
    private var activeProxyMode: String = "direct"

    suspend fun discover(timeoutMs: Int = 3000): List<DlnaDeviceInfo> = withContext(Dispatchers.IO) {
        val clampedMs = timeoutMs.coerceIn(1200, 6000)
        val locations = runSsdpDiscovery(clampedMs)
        if (locations.isEmpty()) {
            return@withContext devicesById.values.sortedBy { it.name.lowercase() }
        }

        val fetched = coroutineScope {
            locations.map { loc ->
                async { fetchDeviceDescription(loc) }
            }.awaitAll().filterNotNull()
        }

        val deduped = linkedMapOf<String, DlnaDeviceInfo>()
        for (dev in fetched) {
            deduped[dev.id] = dev
            devicesById[dev.id] = dev
        }
        deduped.values.sortedBy { it.name.lowercase() }
    }

    suspend fun cast(
        deviceId: String,
        url: String,
        headers: Map<String, String>,
        title: String,
        positionSec: Double,
        forceProxy: Boolean
    ): JSONObject = withContext(Dispatchers.IO) {
        val device = devicesById[deviceId]
            ?: return@withContext JSONObject().apply {
                put("ok", false)
                put("error", "未找到目标投屏设备，请重新扫描电视")
            }

        var upstreamUrl = url.trim()
        var effectiveHeaders = headers

        val unwrapped = localStreamProxy.unwrapLocalRule(upstreamUrl)
        if (unwrapped != null) {
            upstreamUrl = unwrapped.url
            if (effectiveHeaders.isEmpty()) {
                effectiveHeaders = unwrapped.headers
            }
        }

        if (upstreamUrl.isEmpty()) {
            return@withContext JSONObject().apply {
                put("ok", false)
                put("error", "无效的播放地址")
            }
        }

        val needsLanProxy = forceProxy || effectiveHeaders.isNotEmpty() || isLoopbackUrl(upstreamUrl)
        val castUrl: String
        val proxyMode: String

        if (needsLanProxy) {
            val lanUrl = localStreamProxy.registerLanRule(upstreamUrl, effectiveHeaders)
                ?: return@withContext JSONObject().apply {
                    put("ok", false)
                    put("proxyMode", "lan_proxy")
                    put("error", "未能获取手机局域网 Wi-Fi IP，请确认手机与电视连接在同一 Wi-Fi")
                }
            castUrl = lanUrl
            proxyMode = "lan_proxy"
        } else {
            castUrl = upstreamUrl
            proxyMode = "direct"
        }

        // Best-effort stop previous playback
        sendSoapAction(device.controlUrl, device.serviceType, "Stop", "<InstanceID>0</InstanceID>")

        val metadataXml = buildDidlLiteMetadata(castUrl, title.ifBlank { "CineBox 视频" })
        val setUriBody = """
            <InstanceID>0</InstanceID>
            <CurrentURI>${xmlEscape(castUrl)}</CurrentURI>
            <CurrentURIMetaData>${xmlEscape(metadataXml)}</CurrentURIMetaData>
        """.trimIndent()
        val setRes = sendSoapAction(device.controlUrl, device.serviceType, "SetAVTransportURI", setUriBody)
        if (!setRes.first) {
            return@withContext JSONObject().apply {
                put("ok", false)
                put("proxyMode", proxyMode)
                put("castUrl", castUrl)
                put("error", setRes.third ?: "电视拒绝加载该视频地址（SetAVTransportURI 失败）")
            }
        }

        val playRes = sendSoapAction(
            device.controlUrl,
            device.serviceType,
            "Play",
            "<InstanceID>0</InstanceID><Speed>1</Speed>"
        )
        if (!playRes.first) {
            return@withContext JSONObject().apply {
                put("ok", false)
                put("proxyMode", proxyMode)
                put("castUrl", castUrl)
                put("error", playRes.third ?: "电视启动播放失败（Play 失败）")
            }
        }

        activeDeviceId = device.id
        activeProxyMode = proxyMode

        val targetSec = positionSec.toInt()
        if (targetSec > 5) {
            delay(800)
            seek(device.id, targetSec)
        }

        JSONObject().apply {
            put("ok", true)
            put("proxyMode", proxyMode)
            put("castUrl", castUrl)
        }
    }

    suspend fun play(deviceId: String): Boolean = withContext(Dispatchers.IO) {
        val device = devicesById[deviceId] ?: return@withContext false
        sendSoapAction(device.controlUrl, device.serviceType, "Play", "<InstanceID>0</InstanceID><Speed>1</Speed>").first
    }

    suspend fun pause(deviceId: String): Boolean = withContext(Dispatchers.IO) {
        val device = devicesById[deviceId] ?: return@withContext false
        sendSoapAction(device.controlUrl, device.serviceType, "Pause", "<InstanceID>0</InstanceID>").first
    }

    suspend fun stop(deviceId: String): Boolean = withContext(Dispatchers.IO) {
        val device = devicesById[deviceId]
        val ok = if (device != null) {
            sendSoapAction(device.controlUrl, device.serviceType, "Stop", "<InstanceID>0</InstanceID>").first
        } else {
            false
        }
        if (activeDeviceId == deviceId) {
            activeDeviceId = null
        }
        localStreamProxy.stopLanRelay()
        ok
    }

    suspend fun seek(deviceId: String, positionSec: Int): Boolean = withContext(Dispatchers.IO) {
        val device = devicesById[deviceId] ?: return@withContext false
        val target = formatDlnaTime(positionSec.coerceAtLeast(0))
        val body = "<InstanceID>0</InstanceID><Unit>REL_TIME</Unit><Target>$target</Target>"
        sendSoapAction(device.controlUrl, device.serviceType, "Seek", body).first
    }

    suspend fun setVolume(deviceId: String, volume: Int): Boolean = withContext(Dispatchers.IO) {
        val device = devicesById[deviceId] ?: return@withContext false
        val rcUrl = device.renderingControlUrl ?: return@withContext false
        val clamped = volume.coerceIn(0, 100)
        val body = "<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredVolume>$clamped</DesiredVolume>"
        sendSoapAction(rcUrl, RENDERING_CONTROL_SERVICE, "SetVolume", body).first
    }

    suspend fun getState(deviceId: String): JSONObject? = withContext(Dispatchers.IO) {
        val device = devicesById[deviceId] ?: return@withContext null
        val transportRes = sendSoapAction(device.controlUrl, device.serviceType, "GetTransportInfo", "<InstanceID>0</InstanceID>")
        val posRes = sendSoapAction(device.controlUrl, device.serviceType, "GetPositionInfo", "<InstanceID>0</InstanceID>")
        if (!transportRes.first && !posRes.first) return@withContext null

        val volRes = device.renderingControlUrl?.let { rcUrl ->
            sendSoapAction(rcUrl, RENDERING_CONTROL_SERVICE, "GetVolume", "<InstanceID>0</InstanceID><Channel>Master</Channel>")
        }

        val state = extractXmlTag("CurrentTransportState", transportRes.second)?.uppercase() ?: "UNKNOWN"
        val relTime = extractXmlTag("RelTime", posRes.second) ?: ""
        val duration = extractXmlTag("TrackDuration", posRes.second) ?: ""
        val vol = volRes?.takeIf { it.first }?.let { extractXmlTag("CurrentVolume", it.second)?.toIntOrNull() }

        JSONObject().apply {
            put("connected", true)
            put("deviceId", device.id)
            put("deviceName", device.name)
            put("transportState", state)
            put("positionSec", parseDlnaTime(relTime))
            put("durationSec", parseDlnaTime(duration))
            put("proxyMode", activeProxyMode)
            if (vol != null) put("volume", vol)
        }
    }

    private fun runSsdpDiscovery(timeoutMs: Int): Set<String> {
        val locations = linkedSetOf<String>()
        val wifiMgr = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        val multicastLock = try {
            wifiMgr?.createMulticastLock("cinebox-dlna-ssdp")?.apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (_: Exception) {
            null
        }

        var socket: DatagramSocket? = null
        try {
            socket = DatagramSocket().apply {
                soTimeout = 300
                reuseAddress = true
            }
            val group = InetAddress.getByName("239.255.255.250")
            val targets = listOf(AV_TRANSPORT_SERVICE, MEDIA_RENDERER_DEVICE)

            fun sendProbes() {
                for (st in targets) {
                    val msg = buildString {
                        append("M-SEARCH * HTTP/1.1\r\n")
                        append("HOST: 239.255.255.250:1900\r\n")
                        append("MAN: \"ssdp:discover\"\r\n")
                        append("MX: 2\r\n")
                        append("ST: ").append(st).append("\r\n")
                        append("USER-AGENT: CineBox/1.0 UPnP/1.1\r\n\r\n")
                    }
                    val bytes = msg.toByteArray(Charsets.UTF_8)
                    val packet = DatagramPacket(bytes, bytes.size, group, 1900)
                    try {
                        socket.send(packet)
                    } catch (_: Exception) {
                    }
                }
            }

            sendProbes()
            val startMs = System.currentTimeMillis()
            val deadline = startMs + timeoutMs
            var sentSecond = false
            val buf = ByteArray(4096)

            while (System.currentTimeMillis() < deadline) {
                if (!sentSecond && System.currentTimeMillis() - startMs >= 350) {
                    sentSecond = true
                    sendProbes()
                }
                val recvPacket = DatagramPacket(buf, buf.size)
                try {
                    socket.receive(recvPacket)
                    val text = String(recvPacket.data, 0, recvPacket.length, Charsets.UTF_8)
                    parseSsdpLocation(text)?.let { locations.add(it) }
                } catch (_: SocketTimeoutException) {
                    // keep polling until deadline
                } catch (_: Exception) {
                    break
                }
            }
        } catch (_: Exception) {
        } finally {
            try {
                socket?.close()
            } catch (_: Exception) {
            }
            try {
                if (multicastLock?.isHeld == true) multicastLock.release()
            } catch (_: Exception) {
            }
        }
        return locations
    }

    private fun fetchDeviceDescription(location: String): DlnaDeviceInfo? {
        return try {
            val req = Request.Builder().url(location).get().build()
            httpClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return null
                val xml = resp.body?.string() ?: return null
                parseDeviceDescriptionXml(xml, location)
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun sendSoapAction(
        controlUrl: String,
        serviceType: String,
        action: String,
        bodyXml: String
    ): Triple<Boolean, String, String?> {
        val envelope = """
            <?xml version="1.0" encoding="utf-8"?>
            <s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
            <s:Body>
            <u:$action xmlns:u="$serviceType">
            $bodyXml
            </u:$action>
            </s:Body>
            </s:Envelope>
        """.trimIndent()

        return try {
            val req = Request.Builder()
                .url(controlUrl)
                .header("SOAPACTION", "\"$serviceType#$action\"")
                .post(envelope.toRequestBody("text/xml; charset=utf-8".toMediaType()))
                .build()
            httpClient.newCall(req).execute().use { resp ->
                val text = resp.body?.string() ?: ""
                if (resp.isSuccessful) {
                    Triple(true, text, null)
                } else {
                    val fault = extractXmlTag("errorDescription", text) ?: extractXmlTag("faultstring", text)
                    val msg = if (!fault.isNullOrBlank()) {
                        "电视返回错误 (HTTP ${resp.code}): $fault"
                    } else {
                        "电视返回 HTTP ${resp.code}"
                    }
                    Triple(false, text, msg)
                }
            }
        } catch (e: Exception) {
            Triple(false, "", "连接电视失败：${e.message ?: "网络异常"}")
        }
    }

    companion object {
        const val AV_TRANSPORT_SERVICE = "urn:schemas-upnp-org:service:AVTransport:1"
        const val RENDERING_CONTROL_SERVICE = "urn:schemas-upnp-org:service:RenderingControl:1"
        const val MEDIA_RENDERER_DEVICE = "urn:schemas-upnp-org:device:MediaRenderer:1"

        fun devicesToJsonArray(devices: List<DlnaDeviceInfo>): JSONArray = JSONArray().apply {
            devices.forEach { put(it.toJson()) }
        }

        fun parseSsdpLocation(response: String): String? {
            for (line in response.lines()) {
                val trimmed = line.trim()
                if (trimmed.lowercase().startsWith("location:")) {
                    val loc = trimmed.substring("location:".length).trim()
                    if (loc.startsWith("http://", ignoreCase = true) || loc.startsWith("https://", ignoreCase = true)) {
                        return loc
                    }
                }
            }
            return null
        }

        fun parseDeviceDescriptionXml(xml: String, locationUrl: String): DlnaDeviceInfo? {
            val baseUri = try {
                URI(locationUrl)
            } catch (_: Exception) {
                return null
            }
            var urlBase: String? = null
            var friendlyName: String? = null
            var manufacturer: String? = null
            var modelName: String? = null
            var udn: String? = null
            var avControlUrl: String? = null
            var avServiceType: String? = null
            var rcControlUrl: String? = null

            var inService = false
            var curServiceType = ""
            var curControlUrl = ""

            try {
                val parser = Xml.newPullParser()
                parser.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, false)
                parser.setInput(StringReader(xml))
                var event = parser.eventType
                var curTag = ""
                while (event != XmlPullParser.END_DOCUMENT) {
                    when (event) {
                        XmlPullParser.START_TAG -> {
                            curTag = parser.name.substringAfter(':').lowercase()
                            if (curTag == "service") {
                                inService = true
                                curServiceType = ""
                                curControlUrl = ""
                            }
                        }
                        XmlPullParser.TEXT -> {
                            val text = parser.text?.trim() ?: ""
                            if (text.isNotEmpty()) {
                                if (inService) {
                                    when (curTag) {
                                        "servicetype" -> curServiceType = text
                                        "controlurl" -> curControlUrl = text
                                    }
                                } else {
                                    when (curTag) {
                                        "urlbase" -> if (urlBase == null) urlBase = text
                                        "friendlyname" -> if (friendlyName == null) friendlyName = text
                                        "manufacturer" -> if (manufacturer == null) manufacturer = text
                                        "modelname" -> if (modelName == null) modelName = text
                                        "udn" -> if (udn == null) udn = text
                                    }
                                }
                            }
                        }
                        XmlPullParser.END_TAG -> {
                            val endTag = parser.name.substringAfter(':').lowercase()
                            if (endTag == "service" && inService) {
                                val lowerType = curServiceType.lowercase()
                                if (lowerType.contains("avtransport") && curControlUrl.isNotBlank()) {
                                    avControlUrl = curControlUrl
                                    avServiceType = curServiceType
                                } else if (lowerType.contains("renderingcontrol") && curControlUrl.isNotBlank()) {
                                    rcControlUrl = curControlUrl
                                }
                                inService = false
                            }
                            curTag = ""
                        }
                    }
                    event = parser.next()
                }
            } catch (_: Exception) {
                return null
            }

            fun resolve(raw: String?): String? {
                val trimmed = raw?.trim() ?: return null
                if (trimmed.isEmpty()) return null
                if (trimmed.startsWith("http://", true) || trimmed.startsWith("https://", true)) return trimmed
                return try {
                    val base = urlBase?.let { URI(it) } ?: baseUri
                    base.resolve(trimmed).toString()
                } catch (_: Exception) {
                    null
                }
            }

            val resolvedControl = resolve(avControlUrl) ?: return null
            val ip = baseUri.host ?: ""
            return DlnaDeviceInfo(
                id = udn?.takeIf { it.isNotBlank() } ?: resolvedControl,
                name = friendlyName?.takeIf { it.isNotBlank() }
                    ?: modelName?.takeIf { it.isNotBlank() }
                    ?: "DLNA 电视 ($ip)",
                ip = ip,
                manufacturer = manufacturer,
                modelName = modelName,
                controlUrl = resolvedControl,
                renderingControlUrl = resolve(rcControlUrl),
                serviceType = avServiceType ?: AV_TRANSPORT_SERVICE
            )
        }

        fun buildDidlLiteMetadata(url: String, title: String): String {
            val mime = inferMimeType(url)
            val protocolInfo = "http-get:*:$mime:DLNA.ORG_OP=01;DLNA.ORG_FLAGS=01700000000000000000000000000000"
            return """
                <DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">
                <item id="0" parentID="-1" restricted="1">
                <dc:title>${xmlEscape(title)}</dc:title>
                <upnp:class>object.item.videoItem.movie</upnp:class>
                <res protocolInfo="$protocolInfo">${xmlEscape(url)}</res>
                </item>
                </DIDL-Lite>
            """.trimIndent()
        }

        fun inferMimeType(url: String): String {
            val lower = url.substringBefore('?').lowercase()
            return when {
                lower.contains(".m3u8") || lower.contains("m3u8") -> "application/vnd.apple.mpegurl"
                lower.endsWith(".mkv") -> "video/x-matroska"
                lower.endsWith(".ts") -> "video/MP2T"
                lower.endsWith(".flv") -> "video/x-flv"
                lower.endsWith(".webm") -> "video/webm"
                else -> "video/mp4"
            }
        }

        fun isLoopbackUrl(url: String): Boolean {
            return try {
                val host = URI(url).host?.lowercase()
                host == "127.0.0.1" || host == "localhost" || host == "::1"
            } catch (_: Exception) {
                false
            }
        }

        fun xmlEscape(text: String): String = text
            .replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
            .replace("\"", "&quot;")
            .replace("'", "&apos;")

        fun formatDlnaTime(totalSec: Int): String {
            val safe = totalSec.coerceAtLeast(0)
            val h = safe / 3600
            val m = (safe % 3600) / 60
            val s = safe % 60
            return String.format("%02d:%02d:%02d", h, m, s)
        }

        fun parseDlnaTime(raw: String): Int {
            val trimmed = raw.trim()
            if (trimmed.isEmpty() || trimmed.equals("NOT_IMPLEMENTED", ignoreCase = true)) return 0
            val parts = trimmed.substringBefore('.').split(':').mapNotNull { it.toIntOrNull() }
            return when (parts.size) {
                3 -> (parts[0] * 3600 + parts[1] * 60 + parts[2]).coerceAtLeast(0)
                2 -> (parts[0] * 60 + parts[1]).coerceAtLeast(0)
                else -> 0
            }
        }

        fun extractXmlTag(tagName: String, xml: String): String? {
            val escaped = Regex.escape(tagName)
            val regex = Regex("""<(?:[a-zA-Z0-9_-]+:)?$escaped(?:\s[^>]*)?>([\s\S]*?)</(?:[a-zA-Z0-9_-]+:)?$escaped>""", RegexOption.IGNORE_CASE)
            return regex.find(xml)?.groupValues?.getOrNull(1)?.trim()
        }
    }
}
