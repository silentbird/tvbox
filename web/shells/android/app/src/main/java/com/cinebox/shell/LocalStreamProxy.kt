package com.cinebox.shell

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.io.RandomAccessFile
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.net.URLDecoder
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

data class StreamRule(
    val url: String,
    val headers: Map<String, String> = emptyMap(),
    val createdAtMs: Long = System.currentTimeMillis()
)

/**
 * Lightweight localhost HTTP/1.1 streaming proxy (127.0.0.1:<ephemeralPort>)
 * supporting GET / HEAD / OPTIONS, Range & 206 Partial Content streaming without
 * buffering whole files, custom Referer / User-Agent / Cookie header injection,
 * and full CORS headers for zero-plugin, zero-VPS-traffic WebView playback.
 */
class LocalStreamProxy(
    private val configProvider: () -> ServerConfig,
    private val networkResilience: NetworkResilience
) {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val running = AtomicBoolean(false)
    private val rules = ConcurrentHashMap<String, StreamRule>()

    @Volatile
    private var serverSocket: ServerSocket? = null

    @Volatile
    private var listenPort: Int = 0

    private val lanRunning = AtomicBoolean(false)

    @Volatile
    private var lanServerSocket: ServerSocket? = null

    @Volatile
    private var lanListenPort: Int = 0

    @Volatile
    private var cachedClientConfigHash: Int = 0

    @Volatile
    private var cachedClient: OkHttpClient? = null

    @Synchronized
    fun start(): Int {
        if (running.get() && listenPort > 0) return listenPort
        val socket = ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"))
        serverSocket = socket
        listenPort = socket.localPort
        running.set(true)

        scope.launch {
            acceptLoop(socket)
        }
        return listenPort
    }

    @Synchronized
    fun stop() {
        running.set(false)
        try {
            serverSocket?.close()
        } catch (_: Exception) {
        }
        serverSocket = null
        listenPort = 0
        stopLanRelay()
    }

    @Synchronized
    fun startLanRelay(): Int {
        if (lanRunning.get() && lanListenPort > 0 && lanServerSocket?.isClosed == false) {
            return lanListenPort
        }
        val socket = ServerSocket(0, 64, InetAddress.getByName("0.0.0.0"))
        lanServerSocket = socket
        lanListenPort = socket.localPort
        lanRunning.set(true)

        scope.launch {
            acceptLanLoop(socket)
        }
        return lanListenPort
    }

    @Synchronized
    fun stopLanRelay() {
        lanRunning.set(false)
        try {
            lanServerSocket?.close()
        } catch (_: Exception) {
        }
        lanServerSocket = null
        lanListenPort = 0
    }

    fun getPort(): Int {
        if (!running.get() || listenPort <= 0) {
            return start()
        }
        return listenPort
    }

    fun getBaseUrl(): String = "http://127.0.0.1:${getPort()}"

    fun registerRule(url: String, headers: Map<String, String> = emptyMap()): String {
        val port = getPort()
        val token = storeRule(url, headers)
        return "http://127.0.0.1:$port/stream?id=$token"
    }

    fun registerLanRule(url: String, headers: Map<String, String> = emptyMap()): String? {
        val lanIp = getLocalWiFiIPv4Address() ?: return null
        val port = try {
            startLanRelay()
        } catch (_: Exception) {
            return null
        }
        if (port <= 0) return null
        val token = storeRule(url, headers)
        val ext = inferStreamExtension(url)
        return "http://$lanIp:$port/stream/$token.$ext"
    }

    fun unwrapLocalRule(urlString: String): StreamRule? {
        return try {
            val uri = URI(urlString)
            val host = uri.host?.lowercase() ?: return null
            if (host != "127.0.0.1" && host != "localhost") return null
            val rawTarget = (uri.rawPath ?: "") + (uri.rawQuery?.let { "?$it" } ?: "")
            val (path, query) = splitPathAndQuery(rawTarget)
            val token = extractStreamToken(path, query) ?: return null
            rules[token]
        } catch (_: Exception) {
            null
        }
    }

    private fun storeRule(url: String, headers: Map<String, String>): String {
        pruneOldRulesIfNeeded()
        val token = UUID.randomUUID().toString().replace("-", "").substring(0, 16)
        rules[token] = StreamRule(url = url.trim(), headers = headers.toMap())
        return token
    }

    @Volatile
    private var offlineManager: OfflineMediaManager? = null

    fun setOfflineManager(manager: OfflineMediaManager?) {
        offlineManager = manager
    }

    fun getRule(token: String): StreamRule? = rules[token]

    private fun pruneOldRulesIfNeeded() {
        if (rules.size <= MAX_RULES) return
        val oldestKeys = rules.entries
            .sortedBy { it.value.createdAtMs }
            .take(rules.size - MAX_RULES + 32)
            .map { it.key }
        oldestKeys.forEach { rules.remove(it) }
    }

    private fun getHttpClient(): OkHttpClient {
        val cfg = configProvider()
        val cfgHash = (cfg.dohProvider.hashCode() * 31 + cfg.preferIpv4.hashCode()) * 31 + cfg.preferredIps.hashCode()
        val existing = cachedClient
        if (existing != null && cachedClientConfigHash == cfgHash) {
            return existing
        }
        val fresh = networkResilience.buildOkHttpClient(
            config = cfg,
            connectTimeoutMs = 12_000L,
            readTimeoutMs = 60_000L,
            followRedirects = true
        )
        cachedClient = fresh
        cachedClientConfigHash = cfgHash
        return fresh
    }

    private fun acceptLoop(server: ServerSocket) {
        while (running.get() && !server.isClosed) {
            try {
                val clientSocket = server.accept()
                scope.launch {
                    handleClient(clientSocket)
                }
            } catch (_: IOException) {
                if (!running.get()) break
            }
        }
    }

    private fun acceptLanLoop(server: ServerSocket) {
        while (lanRunning.get() && !server.isClosed) {
            try {
                val clientSocket = server.accept()
                scope.launch {
                    handleClient(clientSocket)
                }
            } catch (_: IOException) {
                if (!lanRunning.get()) break
            }
        }
    }

    private fun handleClient(socket: Socket) {
        socket.use { sock ->
            sock.soTimeout = 30_000
            sock.tcpNoDelay = true
            val input = BufferedInputStream(sock.getInputStream())
            val output = BufferedOutputStream(sock.getOutputStream(), STREAM_BUFFER_SIZE)

            val requestLine = readLineCrLf(input) ?: return
            val parts = requestLine.split(" ")
            if (parts.size < 2) {
                writeSimpleResponse(output, 400, "Bad Request", "Invalid HTTP request line")
                return
            }

            val method = parts[0].uppercase()
            val rawTarget = parts[1]

            val clientHeaders = linkedMapOf<String, String>()
            while (true) {
                val line = readLineCrLf(input) ?: break
                if (line.isEmpty()) break
                val colon = line.indexOf(':')
                if (colon > 0) {
                    val key = line.substring(0, colon).trim().lowercase()
                    val value = line.substring(colon + 1).trim()
                    clientHeaders[key] = value
                }
            }

            if (method == "OPTIONS") {
                writeCorsPreflight(output)
                return
            }

            val (path, query) = splitPathAndQuery(rawTarget)
            if (path == "/health") {
                val body = """{"ok":true,"port":$listenPort,"rules":${rules.size}}"""
                writeSimpleResponse(output, 200, "OK", body, "application/json")
                return
            }

            if (path.startsWith("/local/")) {
                if (method != "GET" && method != "HEAD") {
                    writeSimpleResponse(output, 405, "Method Not Allowed", "Only GET/HEAD/OPTIONS supported")
                    return
                }
                val suffix = path.removePrefix("/local/")
                val rawId = suffix.substringBefore('.')
                serveLocalOfflineFile(method, rawId, clientHeaders, output)
                return
            }

            if (path != "/stream" && !path.startsWith("/stream/")) {
                writeSimpleResponse(output, 404, "Not Found", "Unknown route")
                return
            }

            if (method != "GET" && method != "HEAD") {
                writeSimpleResponse(output, 405, "Method Not Allowed", "Only GET/HEAD/OPTIONS supported")
                return
            }

            val token = extractStreamToken(path, query)
            if (token.isNullOrBlank()) {
                writeSimpleResponse(output, 400, "Bad Request", "Missing stream id")
                return
            }

            val rule = rules[token]
            if (rule == null) {
                writeSimpleResponse(output, 404, "Not Found", "Stream rule not found or expired")
                return
            }

            proxyUpstream(method, rule, clientHeaders, output)
        }
    }

    private fun serveLocalOfflineFile(
        method: String,
        id: String,
        clientHeaders: Map<String, String>,
        output: OutputStream,
    ) {
        val local = offlineManager?.resolveLocalFile(id)
        if (local == null || local.bytes <= 0L) {
            writeSimpleResponse(output, 404, "Not Found", "Offline file not found")
            return
        }

        val total = local.bytes
        var start = 0L
        var end = total - 1L
        var isPartial = false

        val rangeHeader = clientHeaders["range"]
        if (!rangeHeader.isNullOrBlank() && rangeHeader.lowercase().startsWith("bytes=")) {
            val spec = rangeHeader.substring(6).substringBefore(',').trim()
            val parts = spec.split('-', limit = 2)
            if (parts.size == 2) {
                if (parts[0].isEmpty()) {
                    val suffix = parts[1].toLongOrNull()
                    if (suffix != null && suffix > 0L) {
                        start = (total - suffix).coerceAtLeast(0L)
                        end = total - 1L
                        isPartial = true
                    }
                } else {
                    val s = parts[0].toLongOrNull()
                    if (s != null && s >= 0L) {
                        if (s >= total) {
                            val resp = buildString {
                                append("HTTP/1.1 416 Range Not Satisfiable\r\n")
                                append("Content-Range: bytes */$total\r\n")
                                append("Access-Control-Allow-Origin: *\r\n")
                                append("Content-Length: 0\r\n")
                                append("Connection: close\r\n\r\n")
                            }
                            output.write(resp.toByteArray(Charsets.ISO_8859_1))
                            output.flush()
                            return
                        }
                        start = s
                        val e = parts[1].toLongOrNull()
                        end = if (e != null) e.coerceIn(start, total - 1L) else total - 1L
                        isPartial = true
                    }
                }
            }
        }

        val contentLen = end - start + 1L
        val header = buildString {
            append(if (isPartial) "HTTP/1.1 206 Partial Content\r\n" else "HTTP/1.1 200 OK\r\n")
            append("Content-Type: ${local.mimeType}\r\n")
            append("Content-Length: $contentLen\r\n")
            append("Accept-Ranges: bytes\r\n")
            if (isPartial) append("Content-Range: bytes $start-$end/$total\r\n")
            append("Cache-Control: private, max-age=3600\r\n")
            append("Access-Control-Allow-Origin: *\r\n")
            append("Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n")
            append("Access-Control-Allow-Headers: Range, Origin, Accept, Content-Type\r\n")
            append("Access-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges, Content-Type\r\n")
            append("Connection: close\r\n\r\n")
        }
        output.write(header.toByteArray(Charsets.ISO_8859_1))
        if (method == "HEAD") {
            output.flush()
            return
        }

        RandomAccessFile(local.file, "r").use { raf ->
            raf.seek(start)
            val buf = ByteArray(STREAM_BUFFER_SIZE)
            var remaining = contentLen
            while (remaining > 0L) {
                val toRead = minOf(buf.size.toLong(), remaining).toInt()
                val read = raf.read(buf, 0, toRead)
                if (read <= 0) break
                output.write(buf, 0, read)
                remaining -= read
            }
        }
        output.flush()
    }

    private fun proxyUpstream(
        method: String,
        rule: StreamRule,
        clientHeaders: Map<String, String>,
        output: OutputStream
    ) {
        val reqBuilder = Request.Builder().url(rule.url)
        if (method == "HEAD") {
            reqBuilder.head()
        } else {
            reqBuilder.get()
        }

        // Forward safe conditional / Range headers from client (ExoPlayer / WebView <video>)
        val forwardKeys = listOf("range", "if-range", "if-none-match", "if-modified-since", "accept")
        for (key in forwardKeys) {
            val value = clientHeaders[key]
            if (!value.isNullOrBlank()) {
                reqBuilder.header(key, value)
            }
        }

        // Inject custom rule headers (Referer, User-Agent, Cookie, Origin, Authorization, etc.)
        var hasUserAgent = false
        for ((k, v) in rule.headers) {
            val trimmedKey = k.trim()
            if (trimmedKey.isEmpty()) continue
            if (trimmedKey.equals("host", ignoreCase = true) ||
                trimmedKey.equals("content-length", ignoreCase = true) ||
                trimmedKey.equals("accept-encoding", ignoreCase = true)
            ) {
                continue
            }
            if (trimmedKey.equals("user-agent", ignoreCase = true)) {
                hasUserAgent = true
            }
            reqBuilder.header(trimmedKey, v)
        }

        if (!hasUserAgent) {
            val clientUa = clientHeaders["user-agent"]
            reqBuilder.header(
                "User-Agent",
                clientUa ?: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36"
            )
        }
        // Prevent transparent gzip compression interfering with Content-Length / Range byte offsets
        reqBuilder.header("Accept-Encoding", "identity")

        val call = getHttpClient().newCall(reqBuilder.build())
        try {
            call.execute().use { resp ->
                val statusCode = resp.code
                val statusMsg = resp.message.ifBlank { defaultReasonPhrase(statusCode) }
                val finalUrl = resp.request.url.toString()
                val ctLower = resp.header("Content-Type")?.lowercase() ?: ""
                val isHls = ctLower.contains("mpegurl") ||
                    ctLower.contains("x-mpegurl") ||
                    finalUrl.substringBefore('?').lowercase().endsWith(".m3u8")

                if (method == "GET" && statusCode == 200 && isHls && rule.headers.isNotEmpty()) {
                    val rawText = resp.body?.string() ?: ""
                    val rewritten = rewriteHlsPlaylist(rawText, finalUrl, rule.headers, clientHeaders["host"])
                    val ct = resp.header("Content-Type") ?: "application/vnd.apple.mpegurl; charset=utf-8"
                    writeSimpleResponse(output, statusCode, statusMsg, rewritten, ct)
                    return
                }

                val headerBuilder = StringBuilder(512)
                headerBuilder.append("HTTP/1.1 ").append(statusCode).append(' ').append(statusMsg).append("\r\n")
                headerBuilder.append("Access-Control-Allow-Origin: *\r\n")
                headerBuilder.append("Access-Control-Expose-Headers: *\r\n")
                headerBuilder.append("Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n")
                headerBuilder.append("Access-Control-Allow-Headers: *\r\n")
                headerBuilder.append("Connection: close\r\n")

                val passThroughHeaders = listOf(
                    "Content-Type",
                    "Content-Length",
                    "Content-Range",
                    "Accept-Ranges",
                    "ETag",
                    "Last-Modified",
                    "Cache-Control",
                    "Content-Disposition"
                )
                var hasAcceptRanges = false
                for (name in passThroughHeaders) {
                    val value = resp.header(name)
                    if (!value.isNullOrBlank()) {
                        if (name.equals("Accept-Ranges", ignoreCase = true)) hasAcceptRanges = true
                        headerBuilder.append(name).append(": ").append(value).append("\r\n")
                    }
                }
                if (!hasAcceptRanges) {
                    headerBuilder.append("Accept-Ranges: bytes\r\n")
                }
                headerBuilder.append("\r\n")

                output.write(headerBuilder.toString().toByteArray(Charsets.ISO_8859_1))
                output.flush()

                if (method == "HEAD") return

                val bodyStream = resp.body?.byteStream() ?: return
                val buffer = ByteArray(STREAM_BUFFER_SIZE)
                while (true) {
                    val read = bodyStream.read(buffer)
                    if (read == -1) break
                    output.write(buffer, 0, read)
                }
                output.flush()
            }
        } catch (e: IOException) {
            call.cancel()
            // Client likely disconnected during seek; try to write 502 only if headers not sent
            try {
                writeSimpleResponse(output, 502, "Bad Gateway", "Upstream stream error: ${e.message}")
            } catch (_: Exception) {
            }
        } catch (e: Exception) {
            call.cancel()
            try {
                writeSimpleResponse(output, 502, "Bad Gateway", "Proxy error: ${e.message}")
            } catch (_: Exception) {
            }
        }
    }

    private fun writeCorsPreflight(output: OutputStream) {
        val resp = buildString {
            append("HTTP/1.1 204 No Content\r\n")
            append("Access-Control-Allow-Origin: *\r\n")
            append("Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n")
            append("Access-Control-Allow-Headers: Range, Origin, Accept, Content-Type, Authorization, *\r\n")
            append("Access-Control-Expose-Headers: *\r\n")
            append("Access-Control-Max-Age: 86400\r\n")
            append("Connection: close\r\n\r\n")
        }
        output.write(resp.toByteArray(Charsets.ISO_8859_1))
        output.flush()
    }

    private fun writeSimpleResponse(
        output: OutputStream,
        code: Int,
        reason: String,
        body: String,
        contentType: String = "text/plain; charset=utf-8"
    ) {
        val bytes = body.toByteArray(Charsets.UTF_8)
        val headers = buildString {
            append("HTTP/1.1 ").append(code).append(' ').append(reason).append("\r\n")
            append("Content-Type: ").append(contentType).append("\r\n")
            append("Content-Length: ").append(bytes.size).append("\r\n")
            append("Access-Control-Allow-Origin: *\r\n")
            append("Access-Control-Expose-Headers: *\r\n")
            append("Connection: close\r\n\r\n")
        }
        output.write(headers.toByteArray(Charsets.ISO_8859_1))
        output.write(bytes)
        output.flush()
    }

    private fun readLineCrLf(input: InputStream): String? {
        val baos = ByteArrayOutputStream(128)
        var b = input.read()
        if (b == -1) return null
        while (b != -1) {
            if (b == '\n'.code) break
            if (b != '\r'.code) {
                baos.write(b)
            }
            if (baos.size() > 16_384) break
            b = input.read()
        }
        return baos.toString(Charsets.ISO_8859_1.name())
    }

    private fun splitPathAndQuery(rawTarget: String): Pair<String, Map<String, String>> {
        val qIdx = rawTarget.indexOf('?')
        if (qIdx < 0) return rawTarget to emptyMap()
        val path = rawTarget.substring(0, qIdx)
        val queryStr = rawTarget.substring(qIdx + 1)
        val map = linkedMapOf<String, String>()
        queryStr.split('&').forEach { pair ->
            if (pair.isBlank()) return@forEach
            val eq = pair.indexOf('=')
            if (eq > 0) {
                val k = URLDecoder.decode(pair.substring(0, eq), "UTF-8")
                val v = URLDecoder.decode(pair.substring(eq + 1), "UTF-8")
                map[k] = v
            }
        }
        return path to map
    }

    private fun defaultReasonPhrase(code: Int): String = when (code) {
        200 -> "OK"
        206 -> "Partial Content"
        301 -> "Moved Permanently"
        302 -> "Found"
        304 -> "Not Modified"
        400 -> "Bad Request"
        403 -> "Forbidden"
        404 -> "Not Found"
        416 -> "Range Not Satisfiable"
        502 -> "Bad Gateway"
        else -> "Status"
    }

    private fun rewriteHlsPlaylist(
        rawText: String,
        baseUrl: String,
        headers: Map<String, String>,
        requestHost: String?
    ): String {
        val hostPrefix = if (!requestHost.isNullOrBlank() && !requestHost.contains("/") && !requestHost.contains(" ")) {
            "http://${requestHost.trim()}"
        } else {
            "http://127.0.0.1:${getPort()}"
        }
        val baseUri = try {
            URI(baseUrl)
        } catch (_: Exception) {
            return rawText
        }
        val uriRegex = Regex("""URI="([^"]+)"""")

        fun registerForHost(targetUrl: String): String {
            val token = storeRule(targetUrl, headers)
            return if (hostPrefix.startsWith("http://127.0.0.1:") || hostPrefix.startsWith("http://localhost:")) {
                "$hostPrefix/stream?id=$token"
            } else {
                "$hostPrefix/stream/$token.${inferStreamExtension(targetUrl)}"
            }
        }

        return rawText.lines().joinToString("\n") { rawLine ->
            val trimmed = rawLine.trim()
            when {
                trimmed.isEmpty() -> rawLine
                trimmed.startsWith("#") -> {
                    if (trimmed.contains("URI=\"")) {
                        uriRegex.replace(rawLine) { m ->
                            val rawUri = m.groupValues[1]
                            val resolved = try {
                                baseUri.resolve(rawUri).toString()
                            } catch (_: Exception) {
                                rawUri
                            }
                            if (resolved.startsWith("http://") || resolved.startsWith("https://")) {
                                """URI="${registerForHost(resolved)}""""
                            } else {
                                m.value
                            }
                        }
                    } else {
                        rawLine
                    }
                }
                else -> {
                    val resolved = try {
                        baseUri.resolve(trimmed).toString()
                    } catch (_: Exception) {
                        trimmed
                    }
                    if (resolved.startsWith("http://") || resolved.startsWith("https://")) {
                        registerForHost(resolved)
                    } else {
                        rawLine
                    }
                }
            }
        }
    }

    companion object {
        private const val STREAM_BUFFER_SIZE = 64 * 1024
        private const val MAX_RULES = 256

        fun extractStreamToken(path: String, query: Map<String, String>): String? {
            if (path == "/stream") {
                return query["id"]?.takeIf { it.isNotBlank() }
            }
            if (path.startsWith("/stream/")) {
                val suffix = path.removePrefix("/stream/")
                val token = suffix.substringBefore('.')
                return token.takeIf { it.isNotBlank() }
            }
            return null
        }

        fun inferStreamExtension(url: String): String {
            val lower = url.substringBefore('?').lowercase()
            return when {
                lower.contains(".m3u8") || lower.contains("m3u8") -> "m3u8"
                lower.endsWith(".mkv") -> "mkv"
                lower.endsWith(".ts") -> "ts"
                lower.endsWith(".flv") -> "flv"
                lower.endsWith(".webm") -> "webm"
                lower.endsWith(".mov") -> "mov"
                else -> "mp4"
            }
        }

        fun getLocalWiFiIPv4Address(): String? {
            return try {
                var preferred: String? = null
                var fallback: String? = null
                val interfaces = NetworkInterface.getNetworkInterfaces() ?: return null
                while (interfaces.hasMoreElements()) {
                    val nif = interfaces.nextElement()
                    if (!nif.isUp || nif.isLoopback) continue
                    val name = nif.name.lowercase()
                    val addrs = nif.inetAddresses
                    while (addrs.hasMoreElements()) {
                        val addr = addrs.nextElement()
                        if (addr is Inet4Address && !addr.isLoopbackAddress && !addr.isLinkLocalAddress) {
                            val ip = addr.hostAddress ?: continue
                            if (name.startsWith("wlan") || name.startsWith("eth")) {
                                preferred = ip
                                break
                            } else if (fallback == null) {
                                fallback = ip
                            }
                        }
                    }
                    if (preferred != null) break
                }
                preferred ?: fallback
            } catch (_: Exception) {
                null
            }
        }
    }
}
