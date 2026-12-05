package com.cinebox.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.ServerSocket
import java.net.URL
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

class LocalStreamProxyTest {

    @Test
    fun normalizeUrlAndPreferredIps() {
        assertEquals("https://tv.example.com", ServerConfigStore.normalizeUrl("tv.example.com/"))
        assertEquals("http://192.168.1.5:3000", ServerConfigStore.normalizeUrl("192.168.1.5:3000/"))
        assertEquals("http://100.64.0.10:3000", ServerConfigStore.normalizeUrl("100.64.0.10:3000"))

        val parsed = ServerConfigStore.parsePreferredIpsText(
            """
            # comment
            cinebox.example.com=104.16.132.229
            api.example.com 104.16.133.229
            """.trimIndent()
        )
        assertEquals("104.16.132.229", parsed["cinebox.example.com"])
        assertEquals("104.16.133.229", parsed["api.example.com"])
    }

    @Test
    fun proxyStreamsRangeAndInjectsCustomHeaders() {
        val capturedReferer = AtomicReference<String>("")
        val capturedRange = AtomicReference<String>("")
        val payload = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"

        // Tiny upstream stub server on 127.0.0.1
        val upstream = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
        val upstreamPort = upstream.localPort
        val serverThread = thread(isDaemon = true) {
            try {
                upstream.accept().use { sock ->
                    val reader = BufferedReader(InputStreamReader(sock.getInputStream()))
                    while (true) {
                        val line = reader.readLine() ?: break
                        if (line.isEmpty()) break
                        val lower = line.lowercase()
                        if (lower.startsWith("referer:")) {
                            capturedReferer.set(line.substringAfter(':').trim())
                        } else if (lower.startsWith("range:")) {
                            capturedRange.set(line.substringAfter(':').trim())
                        }
                    }
                    val slice = payload.substring(0, 10)
                    val resp = buildString {
                        append("HTTP/1.1 206 Partial Content\r\n")
                        append("Content-Type: video/mp4\r\n")
                        append("Content-Range: bytes 0-9/${payload.length}\r\n")
                        append("Content-Length: ${slice.length}\r\n")
                        append("Accept-Ranges: bytes\r\n")
                        append("Connection: close\r\n\r\n")
                        append(slice)
                    }
                    sock.getOutputStream().write(resp.toByteArray(Charsets.UTF_8))
                    sock.getOutputStream().flush()
                }
            } catch (_: Exception) {
            }
        }

        val proxy = LocalStreamProxy(
            configProvider = { ServerConfig(dohProvider = DohProvider.SYSTEM, preferIpv4 = true) },
            networkResilience = NetworkResilience()
        )
        try {
            val port = proxy.start()
            assertTrue(port > 0)
            assertEquals("http://127.0.0.1:$port", proxy.getBaseUrl())

            // Verify OPTIONS CORS preflight
            val optConn = URL("${proxy.getBaseUrl()}/stream").openConnection() as HttpURLConnection
            optConn.requestMethod = "OPTIONS"
            assertEquals(204, optConn.responseCode)
            assertEquals("*", optConn.getHeaderField("Access-Control-Allow-Origin"))
            optConn.disconnect()

            // Verify Range + Referer injection + 206 streaming
            val streamUrl = proxy.registerRule(
                url = "http://127.0.0.1:$upstreamPort/video.mp4",
                headers = mapOf("Referer" to "https://cdn.example.com/")
            )
            assertTrue(streamUrl.startsWith("http://127.0.0.1:$port/stream?id="))

            val conn = URL(streamUrl).openConnection() as HttpURLConnection
            conn.requestMethod = "GET"
            conn.setRequestProperty("Range", "bytes=0-9")
            assertEquals(206, conn.responseCode)
            assertEquals("*", conn.getHeaderField("Access-Control-Allow-Origin"))
            assertEquals("*", conn.getHeaderField("Access-Control-Expose-Headers"))
            val body = conn.inputStream.bufferedReader().readText()
            assertEquals("0123456789", body)
            assertEquals("https://cdn.example.com/", capturedReferer.get())
            assertEquals("bytes=0-9", capturedRange.get())
            conn.disconnect()
        } finally {
            proxy.stop()
            upstream.close()
            serverThread.join(1000)
        }
    }
}
