package com.cinebox.shell

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * In-app APK downloader & system installer launcher for Android / Android TV.
 * Streams APK directly into app cache/updates/ with real-time progress events,
 * supports cancellation, and launches Android's package installer via FileProvider.
 */
class AppUpdater(
    private val context: Context,
    private val onEvent: (JSONObject) -> Unit
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val cancelled = AtomicBoolean(false)

    @Volatile
    private var activeJob: Job? = null

    @Volatile
    private var activeCall: Call? = null

    @Volatile
    private var downloadedApkFile: File? = null

    @Volatile
    private var pendingInstallAfterPermission: Boolean = false

    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(45, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build()

    fun startDownload(url: String, fileName: String? = null) {
        val cleanUrl = url.trim()
        if (cleanUrl.isEmpty()) {
            emitError("下载地址为空")
            return
        }
        cancelDownloadInternal(emitCancelEvent = false)
        cancelled.set(false)
        pendingInstallAfterPermission = false

        val safeName = sanitizeFileName(fileName, defaultName = "CineBox-update.apk")
        val updatesDir = File(context.cacheDir, "updates").apply { mkdirs() }
        // Clean stale APKs before downloading
        updatesDir.listFiles()?.forEach { f ->
            if (f.isFile && (f.name.endsWith(".apk") || f.name.endsWith(".part"))) {
                runCatching { f.delete() }
            }
        }

        val partFile = File(updatesDir, "$safeName.part")
        val finalFile = File(updatesDir, safeName)
        downloadedApkFile = null

        emitState(
            status = "downloading",
            downloadedBytes = 0L,
            totalBytes = 0L,
            percent = 0,
            speedBps = 0L,
            message = "正在连接下载服务器…"
        )

        activeJob = scope.launch {
            try {
                val request = Request.Builder()
                    .url(cleanUrl)
                    .header("User-Agent", "CineBox-Android/${BuildConfig.VERSION_NAME}")
                    .build()
                val call = client.newCall(request)
                activeCall = call

                call.execute().use { response ->
                    if (!response.isSuccessful) {
                        throw IllegalStateException("下载请求失败 (HTTP ${response.code})")
                    }
                    val body = response.body ?: throw IllegalStateException("响应内容为空")
                    val totalBytes = body.contentLength().coerceAtLeast(0L)
                    var downloadedBytes = 0L
                    var lastEmitMs = System.currentTimeMillis()
                    var lastSampleBytes = 0L
                    var lastSpeedBps = 0L

                    body.byteStream().use { input ->
                        FileOutputStream(partFile).use { output ->
                            val buffer = ByteArray(32 * 1024)
                            while (isActive && !cancelled.get()) {
                                val read = input.read(buffer)
                                if (read < 0) break
                                if (read == 0) continue
                                output.write(buffer, 0, read)
                                downloadedBytes += read

                                val now = System.currentTimeMillis()
                                val dt = now - lastEmitMs
                                if (dt >= 250L) {
                                    val deltaBytes = downloadedBytes - lastSampleBytes
                                    lastSpeedBps = if (dt > 0) (deltaBytes * 1000L) / dt else 0L
                                    lastEmitMs = now
                                    lastSampleBytes = downloadedBytes
                                    val pct = if (totalBytes > 0L) {
                                        ((downloadedBytes * 100L) / totalBytes).toInt().coerceIn(0, 99)
                                    } else {
                                        0
                                    }
                                    emitState(
                                        status = "downloading",
                                        downloadedBytes = downloadedBytes,
                                        totalBytes = totalBytes,
                                        percent = pct,
                                        speedBps = lastSpeedBps
                                    )
                                }
                            }
                            output.flush()
                        }
                    }

                    if (cancelled.get() || !isActive) {
                        runCatching { partFile.delete() }
                        return@launch
                    }

                    if (downloadedBytes <= 0L) {
                        runCatching { partFile.delete() }
                        throw IllegalStateException("下载的文件为空，请切换加速镜像重试")
                    }

                    if (finalFile.exists()) {
                        finalFile.delete()
                    }
                    if (!partFile.renameTo(finalFile)) {
                        partFile.copyTo(finalFile, overwrite = true)
                        partFile.delete()
                    }
                    downloadedApkFile = finalFile

                    val finalTotal = if (totalBytes > 0L) totalBytes else downloadedBytes
                    emitState(
                        status = "downloaded",
                        downloadedBytes = downloadedBytes,
                        totalBytes = finalTotal,
                        percent = 100,
                        speedBps = 0L,
                        filePath = finalFile.absolutePath,
                        message = "APK 下载完成，准备安装"
                    )
                }
            } catch (_: CancellationException) {
                runCatching { partFile.delete() }
            } catch (e: Exception) {
                runCatching { partFile.delete() }
                if (cancelled.get()) return@launch
                emitError(e.message ?: "下载失败，请检查网络或切换镜像")
            } finally {
                activeCall = null
            }
        }
    }

    fun cancelDownload() {
        cancelDownloadInternal(emitCancelEvent = true)
    }

    private fun cancelDownloadInternal(emitCancelEvent: Boolean) {
        cancelled.set(true)
        pendingInstallAfterPermission = false
        runCatching { activeCall?.cancel() }
        activeCall = null
        activeJob?.cancel()
        activeJob = null
        if (emitCancelEvent) {
            emitState(
                status = "cancelled",
                downloadedBytes = 0L,
                totalBytes = 0L,
                percent = 0,
                speedBps = 0L,
                message = "已取消下载"
            )
        }
    }

    /**
     * Launches Android's system package installer for the downloaded APK.
     * On Android 8+, prompts the user to enable "Install unknown apps" first if needed
     * and remembers the intent so installation resumes automatically in onResume().
     */
    fun installDownloadedApk(): Boolean {
        val apk = downloadedApkFile
        if (apk == null || !apk.exists() || apk.length() <= 0L) {
            emitError("未找到已下载的安装包，请重新下载")
            return false
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !context.packageManager.canRequestPackageInstalls()
        ) {
            pendingInstallAfterPermission = true
            emitState(
                status = "permission_required",
                downloadedBytes = apk.length(),
                totalBytes = apk.length(),
                percent = 100,
                speedBps = 0L,
                filePath = apk.absolutePath,
                message = "请在系统设置中允许 CineBox 安装应用，返回后将自动继续安装"
            )
            return runCatching {
                val settingsIntent = Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:${context.packageName}")
                ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(settingsIntent)
                true
            }.getOrElse {
                emitError("无法打开系统安装权限设置，请手动在系统设置中开启安装未知应用权限")
                false
            }
        }

        pendingInstallAfterPermission = false
        return runCatching {
            val contentUri = FileProvider.getUriForFile(
                context,
                "${context.packageName}.fileprovider",
                apk
            )
            val installIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(contentUri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            emitState(
                status = "installing",
                downloadedBytes = apk.length(),
                totalBytes = apk.length(),
                percent = 100,
                speedBps = 0L,
                filePath = apk.absolutePath,
                message = "正在调起 Android 系统安装器…"
            )
            context.startActivity(installIntent)
            true
        }.getOrElse { err ->
            emitError("调起系统安装器失败：${err.message ?: "未知错误"}")
            false
        }
    }

    fun onHostResumed() {
        if (!pendingInstallAfterPermission) return
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
            context.packageManager.canRequestPackageInstalls()
        ) {
            pendingInstallAfterPermission = false
            installDownloadedApk()
        }
    }

    fun openExternalUrl(url: String): Boolean {
        val clean = url.trim()
        if (clean.isEmpty()) return false
        return runCatching {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(clean)).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            true
        }.getOrDefault(false)
    }

    fun destroy() {
        cancelDownloadInternal(emitCancelEvent = false)
    }

    private fun sanitizeFileName(raw: String?, defaultName: String): String {
        val base = raw?.substringAfterLast('/')?.trim().orEmpty()
        val safe = base.replace(Regex("[^a-zA-Z0-9._-]"), "_")
        return when {
            safe.isEmpty() -> defaultName
            safe.endsWith(".apk", ignoreCase = true) -> safe
            else -> "$safe.apk"
        }
    }

    private fun emitError(message: String) {
        emitState(
            status = "error",
            downloadedBytes = 0L,
            totalBytes = 0L,
            percent = 0,
            speedBps = 0L,
            message = message
        )
    }

    private fun emitState(
        status: String,
        downloadedBytes: Long,
        totalBytes: Long,
        percent: Int,
        speedBps: Long,
        filePath: String? = null,
        message: String? = null
    ) {
        val payload = JSONObject().apply {
            put("status", status)
            put("downloadedBytes", downloadedBytes)
            put("totalBytes", totalBytes)
            put("percent", percent)
            put("speedBps", speedBps)
            if (!filePath.isNullOrEmpty()) put("filePath", filePath)
            if (!message.isNullOrEmpty()) put("message", message)
        }
        onEvent(payload)
    }
}
