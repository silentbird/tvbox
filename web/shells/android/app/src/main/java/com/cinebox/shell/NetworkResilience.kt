package com.cinebox.shell

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Dns
import okhttp3.EventListener
import okhttp3.Handshake
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.dnsoverhttps.DnsOverHttps
import java.io.IOException
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit

data class EndpointDiagnostic(
    val endpoint: ServerEndpoint,
    val ok: Boolean,
    val httpCode: Int = -1,
    val dnsMs: Long = -1,
    val tcpMs: Long = -1,
    val tlsMs: Long = -1,
    val httpMs: Long = -1,
    val totalMs: Long = -1,
    val resolvedIps: List<String> = emptyList(),
    val error: String? = null
) {
    fun formatSummaryLine(): String {
        return if (ok) {
            val ip = resolvedIps.firstOrNull()?.let { " [$it]" } ?: ""
            val tlsPart = if (tlsMs >= 0) " TLS:${tlsMs}ms" else ""
            "OK ($httpCode)$ip · 总计 ${totalMs}ms (DNS:${dnsMs}ms TCP:${tcpMs}ms$tlsPart HTTP:${httpMs}ms)"
        } else {
            val ip = resolvedIps.firstOrNull()?.let { " [$it]" } ?: ""
            "不可达$ip · ${error ?: "HTTP $httpCode"}"
        }
    }
}

data class EndpointSelectionResult(
    val best: ServerEndpoint?,
    val diagnostics: List<EndpointDiagnostic>
)

class NetworkResilience {

    private val bootstrapClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(4, TimeUnit.SECONDS)
            .readTimeout(4, TimeUnit.SECONDS)
            .writeTimeout(4, TimeUnit.SECONDS)
            .build()
    }

    fun buildDns(config: ServerConfig): Dns {
        val dohDns: Dns? = when (config.dohProvider) {
            DohProvider.SYSTEM -> null
            DohProvider.ALIDNS -> buildDohResolver(
                url = "https://223.5.5.5/dns-query",
                bootstrapIps = listOf("223.5.5.5", "223.6.6.6")
            )
            DohProvider.DNSPOD -> buildDohResolver(
                url = "https://119.29.29.29/dns-query",
                bootstrapIps = listOf("119.29.29.29", "1.12.12.12")
            )
        }

        val preferred = config.preferredIps.mapKeys { it.key.trim().lowercase() }
        val preferIpv4 = config.preferIpv4

        return object : Dns {
            override fun lookup(hostname: String): List<InetAddress> {
                val lower = hostname.trim().lowercase()

                // 1. Explicit Cloudflare preferred-IP override
                val overrideIp = preferred[lower]
                if (!overrideIp.isNullOrBlank()) {
                    return try {
                        listOf(InetAddress.getByName(overrideIp))
                    } catch (e: Exception) {
                        throw UnknownHostException("Invalid preferred IP $overrideIp for $hostname: ${e.message}")
                    }
                }

                // 2. Skip DoH for localhost / literal IP addresses
                if (lower == "localhost" || isLiteralIp(lower)) {
                    return Dns.SYSTEM.lookup(hostname)
                }

                // 3. DoH lookup with graceful system fallback
                val rawList = if (dohDns != null) {
                    try {
                        dohDns.lookup(hostname)
                    } catch (_: Exception) {
                        Dns.SYSTEM.lookup(hostname)
                    }
                } else {
                    Dns.SYSTEM.lookup(hostname)
                }

                if (!preferIpv4 || rawList.size <= 1) return rawList
                val ipv4 = rawList.filterIsInstance<Inet4Address>()
                val others = rawList.filter { it !is Inet4Address }
                return ipv4 + others
            }
        }
    }

    private fun buildDohResolver(url: String, bootstrapIps: List<String>): Dns? {
        return try {
            val bootstrapAddresses = bootstrapIps.map { InetAddress.getByName(it) }
            DnsOverHttps.Builder()
                .client(bootstrapClient)
                .url(url.toHttpUrl())
                .bootstrapDnsHosts(bootstrapAddresses)
                .includeIPv6(true)
                .build()
        } catch (_: Exception) {
            null
        }
    }

    private fun isLiteralIp(host: String): Boolean {
        if (host.contains(':')) return true // IPv6 literal
        return Regex("^\\d{1,3}(\\.\\d{1,3}){3}$").matches(host)
    }

    fun buildOkHttpClient(
        config: ServerConfig,
        connectTimeoutMs: Long = 8_000L,
        readTimeoutMs: Long = 30_000L,
        followRedirects: Boolean = true,
        eventListener: EventListener? = null
    ): OkHttpClient {
        val builder = OkHttpClient.Builder()
            .dns(buildDns(config))
            .connectTimeout(connectTimeoutMs, TimeUnit.MILLISECONDS)
            .readTimeout(readTimeoutMs, TimeUnit.MILLISECONDS)
            .writeTimeout(15_000L, TimeUnit.MILLISECONDS)
            .followRedirects(followRedirects)
            .followSslRedirects(followRedirects)
            .retryOnConnectionFailure(true)
        if (eventListener != null) {
            builder.eventListener(eventListener)
        }
        return builder.build()
    }

    suspend fun selectFastestEndpoint(config: ServerConfig): EndpointSelectionResult = coroutineScope {
        val candidates = config.endpoints.filter { it.enabled && it.url.isNotBlank() }
        if (candidates.isEmpty()) {
            return@coroutineScope EndpointSelectionResult(null, emptyList())
        }
        val diagnostics = candidates.map { endpoint ->
            async(Dispatchers.IO) { runDiagnostic(endpoint, config, timeoutMs = 4500L) }
        }.awaitAll()

        val fastest = diagnostics
            .filter { it.ok }
            .minByOrNull { it.totalMs }
            ?.endpoint

        EndpointSelectionResult(fastest, diagnostics)
    }

    suspend fun runDiagnostic(
        endpoint: ServerEndpoint,
        config: ServerConfig,
        timeoutMs: Long = 6000L
    ): EndpointDiagnostic = withContext(Dispatchers.IO) {
        val baseUrl = ServerConfigStore.normalizeUrl(endpoint.url)
        val healthUrl = "$baseUrl/api/health"
        val first = probeSingleUrl(endpoint, healthUrl, config, timeoutMs)
        if (first.ok) return@withContext first
        // Fallback to root path `/` in case older server or reverse proxy returns 404 for /api/health
        if (first.httpCode == 404 || first.httpCode == 405) {
            return@withContext probeSingleUrl(endpoint, "$baseUrl/", config, timeoutMs)
        }
        first
    }

    private fun probeSingleUrl(
        endpoint: ServerEndpoint,
        targetUrl: String,
        config: ServerConfig,
        timeoutMs: Long
    ): EndpointDiagnostic {
        var callStartNs = 0L
        var dnsStartNs = 0L
        var dnsMs = -1L
        var connectStartNs = 0L
        var tcpMs = -1L
        var tlsStartNs = 0L
        var tlsMs = -1L
        var reqEndNs = 0L
        var httpMs = -1L
        var resolvedIps: List<String> = emptyList()

        val listener = object : EventListener() {
            override fun callStart(call: Call) {
                callStartNs = System.nanoTime()
            }

            override fun dnsStart(call: Call, domainName: String) {
                dnsStartNs = System.nanoTime()
            }

            override fun dnsEnd(call: Call, domainName: String, inetAddressList: List<InetAddress>) {
                dnsMs = elapsedMs(dnsStartNs)
                resolvedIps = inetAddressList.mapNotNull { it.hostAddress }
            }

            override fun connectStart(call: Call, inetSocketAddress: InetSocketAddress, proxy: Proxy) {
                connectStartNs = System.nanoTime()
            }

            override fun secureConnectStart(call: Call) {
                if (tcpMs < 0 && connectStartNs > 0) {
                    tcpMs = elapsedMs(connectStartNs)
                }
                tlsStartNs = System.nanoTime()
            }

            override fun secureConnectEnd(call: Call, handshake: Handshake?) {
                tlsMs = elapsedMs(tlsStartNs)
            }

            override fun connectEnd(
                call: Call,
                inetSocketAddress: InetSocketAddress,
                proxy: Proxy,
                protocol: Protocol?
            ) {
                if (tcpMs < 0 && connectStartNs > 0) {
                    tcpMs = elapsedMs(connectStartNs)
                }
            }

            override fun requestHeadersEnd(call: Call, request: Request) {
                reqEndNs = System.nanoTime()
            }

            override fun responseHeadersStart(call: Call) {
                if (reqEndNs > 0) {
                    httpMs = elapsedMs(reqEndNs)
                }
            }
        }

        val client = buildOkHttpClient(
            config = config,
            connectTimeoutMs = timeoutMs,
            readTimeoutMs = timeoutMs,
            followRedirects = true,
            eventListener = listener
        )

        val request = Request.Builder()
            .url(targetUrl)
            .get()
            .header("User-Agent", "CineBox-Android-Shell/1.0")
            .build()

        return try {
            client.newCall(request).execute().use { resp ->
                val totalMs = elapsedMs(callStartNs)
                val code = resp.code
                val reachable = code in 200..399 || code == 401 || code == 403
                EndpointDiagnostic(
                    endpoint = endpoint,
                    ok = reachable,
                    httpCode = code,
                    dnsMs = dnsMs.coerceAtLeast(0),
                    tcpMs = tcpMs.coerceAtLeast(0),
                    tlsMs = tlsMs,
                    httpMs = httpMs.coerceAtLeast(0),
                    totalMs = totalMs.coerceAtLeast(1),
                    resolvedIps = resolvedIps,
                    error = if (reachable) null else "HTTP $code ${resp.message}"
                )
            }
        } catch (e: IOException) {
            EndpointDiagnostic(
                endpoint = endpoint,
                ok = false,
                dnsMs = dnsMs,
                tcpMs = tcpMs,
                tlsMs = tlsMs,
                httpMs = httpMs,
                totalMs = if (callStartNs > 0) elapsedMs(callStartNs) else -1,
                resolvedIps = resolvedIps,
                error = e.message ?: e.javaClass.simpleName
            )
        } catch (e: Exception) {
            EndpointDiagnostic(
                endpoint = endpoint,
                ok = false,
                resolvedIps = resolvedIps,
                error = e.message ?: e.javaClass.simpleName
            )
        }
    }

    private fun elapsedMs(startNs: Long): Long {
        if (startNs <= 0L) return -1L
        return ((System.nanoTime() - startNs) / 1_000_000L).coerceAtLeast(0L)
    }
}
