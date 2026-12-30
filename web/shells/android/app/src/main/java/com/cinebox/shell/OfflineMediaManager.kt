package com.cinebox.shell

import android.content.Context
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit

object OfflineEventBus {
    private val pending = CopyOnWriteArrayList<JSONObject>()

    @Volatile
    private var listener: ((JSONObject) -> Unit)? = null

    fun setListener(l: ((JSONObject) -> Unit)?) {
        listener = l
        if (l != null && pending.isNotEmpty()) {
            val drained = pending.toList()
            pending.clear()
            drained.forEach { l.invoke(it) }
        }
    }

    fun emit(obj: JSONObject) {
        val current = listener
        if (current != null) {
            current.invoke(obj)
        } else {
            pending.add(obj)
            if (pending.size > 32) pending.removeAt(0)
        }
    }
}

data class OfflineMediaRecord(
    val id: String,
    val kind: String,
    val fileName: String,
    val mimeType: String,
    val bytes: Long,
    val createdAt: Long,
    @Volatile var accessedAt: Long,
    val metaJson: String? = null,
)

data class OfflineLocalFile(
    val file: File,
    val mimeType: String,
    val bytes: Long,
)

/**
 * Android 原生离线媒体下载与本地存储管理器：
 * - 文件存于 `filesDir/cinebox_offline/`，OkHttp 直连上游（0 VPS 媒体流量）
 * - 支持自定义防盗链 Header、流式 `.part` 原子落盘、取消清理与按 kind 字节上限 LRU 淘汰
 * - 经由 `LocalStreamProxy` `/local/<id>` 以 HTTP Range 206 + CORS 供流（ExoPlayer 与 WebView 通用）
 */
class OfflineMediaManager(
    context: Context,
    private val proxyBaseProvider: () -> String,
    rootDirOverride: File? = null,
) {
    private val rootDir: File = rootDirOverride ?: File(context.filesDir, "cinebox_offline")
    private val manifestFile: File = File(rootDir, "manifest.json")
    private val lock = Any()
    private val records = linkedMapOf<String, OfflineMediaRecord>()
    private val kindLimits = linkedMapOf(
        "music_cache" to 300L * 1024L * 1024L,
    )
    private val activeCalls = ConcurrentHashMap<String, Call>()

    private val httpClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .followRedirects(true)
            .followSslRedirects(true)
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .build()
    }

    init {
        if (!rootDir.exists()) rootDir.mkdirs()
        loadManifest()
    }

    private fun loadManifest() {
        if (!manifestFile.isFile) return
        try {
            val raw = manifestFile.readText(Charsets.UTF_8)
            val arr = JSONArray(raw)
            var dirty = false
            synchronized(lock) {
                records.clear()
                for (i in 0 until arr.length()) {
                    val obj = arr.optJSONObject(i) ?: continue
                    val id = sanitizeId(obj.optString("id", ""))
                    val fileName = obj.optString("fileName", "")
                    if (id.isEmpty() || fileName.isEmpty()) continue
                    val file = File(rootDir, fileName)
                    if (!file.isFile) {
                        dirty = true
                        continue
                    }
                    records[id] = OfflineMediaRecord(
                        id = id,
                        kind = obj.optString("kind", "music"),
                        fileName = fileName,
                        mimeType = obj.optString("mimeType", "application/octet-stream"),
                        bytes = obj.optLong("bytes", file.length()),
                        createdAt = obj.optLong("createdAt", System.currentTimeMillis()),
                        accessedAt = obj.optLong("accessedAt", System.currentTimeMillis()),
                        metaJson = obj.optString("metaJson", "").takeIf { it.isNotEmpty() },
                    )
                }
            }
            if (dirty) persistManifest()
        } catch (_: Exception) {
            // ignore corrupt manifest
        }
    }

    private fun persistManifest() {
        val arr = JSONArray()
        synchronized(lock) {
            for (rec in records.values) {
                arr.put(
                    JSONObject().apply {
                        put("id", rec.id)
                        put("kind", rec.kind)
                        put("fileName", rec.fileName)
                        put("mimeType", rec.mimeType)
                        put("bytes", rec.bytes)
                        put("createdAt", rec.createdAt)
                        put("accessedAt", rec.accessedAt)
                        if (rec.metaJson != null) put("metaJson", rec.metaJson)
                    }
                )
            }
        }
        try {
            if (!rootDir.exists()) rootDir.mkdirs()
            val tmp = File(rootDir, "manifest.json.tmp")
            tmp.writeText(arr.toString(), Charsets.UTF_8)
            if (manifestFile.exists()) manifestFile.delete()
            tmp.renameTo(manifestFile)
        } catch (_: Exception) {
            // ignore
        }
    }

    fun localUrlFor(record: OfflineMediaRecord): String {
        val base = proxyBaseProvider().trimEnd('/')
        val ext = record.fileName.substringAfterLast('.', "")
        return if (ext.isNotEmpty()) "$base/local/${record.id}.$ext" else "$base/local/${record.id}"
    }

    fun resolveLocalFile(rawId: String): OfflineLocalFile? {
        val id = sanitizeId(rawId)
        val rec: OfflineMediaRecord
        var shouldPersist = false
        synchronized(lock) {
            rec = records[id] ?: return null
            val now = System.currentTimeMillis()
            if (now - rec.accessedAt > 60_000L) {
                rec.accessedAt = now
                shouldPersist = true
            }
        }
        val file = File(rootDir, rec.fileName)
        if (!file.isFile) {
            remove(id)
            return null
        }
        if (shouldPersist) persistManifest()
        return OfflineLocalFile(file = file, mimeType = rec.mimeType, bytes = file.length())
    }

    fun toItemJson(rec: OfflineMediaRecord): JSONObject {
        return JSONObject().apply {
            put("id", rec.id)
            put("kind", rec.kind)
            put("bytes", rec.bytes)
            put("mimeType", rec.mimeType)
            put("localUrl", localUrlFor(rec))
            put("createdAt", rec.createdAt)
            put("accessedAt", rec.accessedAt)
            if (!rec.metaJson.isNullOrBlank()) {
                runCatching { put("meta", JSONObject(rec.metaJson)) }
            }
        }
    }

    fun get(rawId: String): JSONObject? {
        val id = sanitizeId(rawId)
        val rec = synchronized(lock) { records[id] } ?: return null
        val file = File(rootDir, rec.fileName)
        if (!file.isFile) {
            remove(id)
            return null
        }
        return toItemJson(rec)
    }

    fun list(kind: String?): JSONArray {
        val snapshot = synchronized(lock) { records.values.toList() }
        val filtered = snapshot
            .filter { kind.isNullOrBlank() || it.kind == kind }
            .sortedByDescending { it.createdAt }
        return JSONArray().apply {
            filtered.forEach { put(toItemJson(it)) }
        }
    }

    fun remove(rawId: String): Boolean {
        val id = sanitizeId(rawId)
        cancel(id)
        val removed = synchronized(lock) { records.remove(id) }
        if (removed != null) {
            runCatching { File(rootDir, removed.fileName).delete() }
            persistManifest()
            return true
        }
        return false
    }

    fun clearKind(kind: String): Boolean {
        val targets = synchronized(lock) {
            val matched = records.values.filter { it.kind == kind }
            matched.forEach { records.remove(it.id) }
            matched
        }
        targets.forEach { rec ->
            cancel(rec.id)
            runCatching { File(rootDir, rec.fileName).delete() }
        }
        if (targets.isNotEmpty()) persistManifest()
        return true
    }

    fun setCacheLimit(kind: String, maxBytes: Long): Boolean {
        synchronized(lock) {
            kindLimits[kind] = maxBytes.coerceAtLeast(0L)
        }
        pruneKindIfNeeded(kind)
        return true
    }

    fun getUsage(): JSONObject {
        val snapshot = synchronized(lock) { records.values.toList() }
        var total = 0L
        val counts = linkedMapOf<String, Int>()
        val sizes = linkedMapOf<String, Long>()
        for (rec in snapshot) {
            val b = rec.bytes.coerceAtLeast(0L)
            total += b
            counts[rec.kind] = (counts[rec.kind] ?: 0) + 1
            sizes[rec.kind] = (sizes[rec.kind] ?: 0L) + b
        }
        val byKind = JSONObject()
        for (k in counts.keys) {
            byKind.put(
                k,
                JSONObject().apply {
                    put("count", counts[k] ?: 0)
                    put("bytes", sizes[k] ?: 0L)
                }
            )
        }
        return JSONObject().apply {
            put("totalBytes", total)
            put("byKind", byKind)
        }
    }

    fun cancel(rawId: String): Boolean {
        val id = sanitizeId(rawId)
        val call = activeCalls.remove(id)
        if (call != null) {
            call.cancel()
            return true
        }
        return false
    }

    fun downloadBlocking(
        rawId: String,
        kind: String,
        url: String,
        headers: Map<String, String>,
        fileName: String?,
        mimeType: String?,
        metaJson: String?,
    ): JSONObject {
        val id = sanitizeId(rawId)
        if (id.isEmpty() || (!url.startsWith("http://") && !url.startsWith("https://"))) {
            return JSONObject().apply {
                put("ok", false)
                put("error", "无效的下载地址或标识")
            }
        }

        cancel(id)
        if (!rootDir.exists()) rootDir.mkdirs()

        val partFile = File(rootDir, "$id.part")
        val reqBuilder = Request.Builder().url(url).get()
        var hasUa = false
        for ((k, v) in headers) {
            if (k.isBlank() || v.isBlank()) continue
            if (k.equals("user-agent", ignoreCase = true)) hasUa = true
            reqBuilder.header(k, v)
        }
        if (!hasUa) reqBuilder.header("User-Agent", DEFAULT_UA)

        val call = httpClient.newCall(reqBuilder.build())
        activeCalls[id] = call

        return try {
            call.execute().use { resp ->
                if (!resp.isSuccessful) {
                    val msg = "上游返回 HTTP ${resp.code}"
                    emitEvent(id, kind, "error", 0L, 0L, 0.0, message = msg)
                    return JSONObject().apply {
                        put("ok", false)
                        put("error", msg)
                    }
                }
                val body = resp.body ?: return JSONObject().apply {
                    put("ok", false)
                    put("error", "响应体为空")
                }

                val respMime = resp.header("Content-Type")?.substringBefore(';')?.trim()
                val ext = inferExtension(url, fileName, mimeType ?: respMime)
                val resolvedMime = inferMimeType(ext, mimeType ?: respMime)
                val finalFileName = "$id.$ext"
                val finalFile = File(rootDir, finalFileName)
                val total = body.contentLength().coerceAtLeast(0L)

                if (partFile.exists()) partFile.delete()
                var downloaded = 0L
                var lastEmit = 0L

                body.byteStream().use { input ->
                    FileOutputStream(partFile).use { out ->
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            if (call.isCanceled()) throw java.io.InterruptedIOException("cancelled")
                            val read = input.read(buf)
                            if (read < 0) break
                            if (read > 0) {
                                out.write(buf, 0, read)
                                downloaded += read
                                val now = System.currentTimeMillis()
                                if (now - lastEmit >= 180L) {
                                    lastEmit = now
                                    val pct = if (total > 0) (downloaded * 100.0 / total).coerceAtMost(99.0) else 0.0
                                    emitEvent(id, kind, "downloading", downloaded, total, pct)
                                }
                            }
                        }
                        out.flush()
                    }
                }

                if (call.isCanceled() || downloaded <= 0L) {
                    partFile.delete()
                    val status = if (call.isCanceled()) "cancelled" else "error"
                    val msg = if (call.isCanceled()) "已取消" else "下载内容为空"
                    emitEvent(id, kind, status, 0L, 0L, 0.0, message = msg)
                    return JSONObject().apply {
                        put("ok", false)
                        put("error", msg)
                    }
                }

                val prev = synchronized(lock) { records[id] }
                if (prev != null && prev.fileName != finalFileName) {
                    runCatching { File(rootDir, prev.fileName).delete() }
                }
                if (finalFile.exists()) finalFile.delete()
                if (!partFile.renameTo(finalFile)) {
                    partFile.copyTo(finalFile, overwrite = true)
                    partFile.delete()
                }

                val now = System.currentTimeMillis()
                val rec = OfflineMediaRecord(
                    id = id,
                    kind = kind,
                    fileName = finalFileName,
                    mimeType = resolvedMime,
                    bytes = downloaded,
                    createdAt = now,
                    accessedAt = now,
                    metaJson = metaJson,
                )
                synchronized(lock) {
                    records[id] = rec
                }
                persistManifest()
                pruneKindIfNeeded(kind)

                val localUrl = localUrlFor(rec)
                emitEvent(id, kind, "completed", downloaded, downloaded, 100.0, localUrl = localUrl)
                JSONObject().apply {
                    put("ok", true)
                    put("localUrl", localUrl)
                    put("bytes", downloaded)
                }
            }
        } catch (e: Exception) {
            runCatching { partFile.delete() }
            val canceled = call.isCanceled() || e is java.io.InterruptedIOException
            val status = if (canceled) "cancelled" else "error"
            val msg = if (canceled) "已取消" else (e.message ?: "下载失败")
            emitEvent(id, kind, status, 0L, 0L, 0.0, message = msg)
            JSONObject().apply {
                put("ok", false)
                put("error", msg)
            }
        } finally {
            activeCalls.remove(id, call)
        }
    }

    private fun pruneKindIfNeeded(kind: String) {
        val toDelete = mutableListOf<OfflineMediaRecord>()
        synchronized(lock) {
            val limit = kindLimits[kind] ?: return
            if (limit <= 0L) return
            val items = records.values.filter { it.kind == kind }.sortedBy { it.accessedAt }
            var total = items.sumOf { it.bytes.coerceAtLeast(0L) }
            if (total <= limit) return
            for (rec in items) {
                if (total <= limit) break
                records.remove(rec.id)
                total -= rec.bytes.coerceAtLeast(0L)
                toDelete.add(rec)
            }
        }
        if (toDelete.isNotEmpty()) {
            toDelete.forEach { runCatching { File(rootDir, it.fileName).delete() } }
            persistManifest()
        }
    }

    private fun emitEvent(
        id: String,
        kind: String,
        status: String,
        downloaded: Long,
        total: Long,
        percent: Double,
        localUrl: String? = null,
        message: String? = null,
    ) {
        OfflineEventBus.emit(
            JSONObject().apply {
                put("id", id)
                put("kind", kind)
                put("status", status)
                put("downloadedBytes", downloaded)
                put("totalBytes", total)
                put("percent", percent)
                if (!localUrl.isNullOrBlank()) put("localUrl", localUrl)
                if (!message.isNullOrBlank()) put("message", message)
            }
        )
    }

    companion object {
        private const val DEFAULT_UA =
            "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"

        fun sanitizeId(raw: String): String {
            return raw.map { ch ->
                if (ch.isLetterOrDigit() || ch == '_' || ch == '-' || ch == '.') ch else '_'
            }.joinToString("").take(128)
        }

        private fun inferExtension(url: String, fileName: String?, mimeType: String?): String {
            if (!fileName.isNullOrBlank() && fileName.contains('.')) {
                val ext = fileName.substringAfterLast('.').lowercase()
                if (ext.length in 1..6 && ext.all { it.isLetterOrDigit() }) return ext
            }
            val lowMime = mimeType?.lowercase().orEmpty()
            if (lowMime.contains("flac")) return "flac"
            if (lowMime.contains("wav")) return "wav"
            if (lowMime.contains("ogg")) return "ogg"
            if (lowMime.contains("mp4") || lowMime.contains("m4a") || lowMime.contains("aac")) return "m4a"
            if (lowMime.contains("mpeg") || lowMime.contains("mp3")) return "mp3"
            if (lowMime.contains("matroska")) return "mkv"
            val path = url.substringBefore('?').lowercase()
            if (path.contains('.')) {
                val ext = path.substringAfterLast('.')
                if (ext.length in 1..6 && ext.all { it.isLetterOrDigit() }) return ext
            }
            return "bin"
        }

        private fun inferMimeType(ext: String, fallback: String?): String {
            if (!fallback.isNullOrBlank() && fallback != "application/octet-stream") return fallback
            return when (ext.lowercase()) {
                "flac" -> "audio/flac"
                "mp3" -> "audio/mpeg"
                "m4a", "aac" -> "audio/mp4"
                "ogg" -> "audio/ogg"
                "wav" -> "audio/wav"
                "mp4" -> "video/mp4"
                "mkv" -> "video/x-matroska"
                "ts" -> "video/mp2t"
                "m3u8" -> "application/vnd.apple.mpegurl"
                else -> "application/octet-stream"
            }
        }
    }
}
