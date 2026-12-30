package com.cinebox.shell

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.annotation.OptIn
import androidx.core.content.ContextCompat
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

object MusicEventBus {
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

/**
 * CineBox Android 原生音乐前台服务：
 * - Media3 ExoPlayer 原生硬解 FLAC (含 24-bit Hi-Res) / AAC / MP3 / OGG / WAV
 * - 32-bit Float PCM 端到端链路 + 自定义 CineBoxDspAudioProcessor（10 段双精度 EQ / 声场 / 混响 / 限幅）
 * - 系统 MediaSession + 通知栏/锁屏/蓝牙耳机播控 + AudioFocus + 拔耳机自动暂停
 */
@OptIn(UnstableApi::class)
class NativeMusicService : Service() {

    private val mainHandler = Handler(Looper.getMainLooper())
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private val httpClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .followRedirects(true)
            .followSslRedirects(true)
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .build()
    }

    private val dspProcessor = CineBoxDspAudioProcessor()
    private var exoPlayer: ExoPlayer? = null
    private var mediaSession: MediaSession? = null
    private val audioDeviceCallback = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) {
            emitRouteInfo()
        }

        override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) {
            emitRouteInfo()
        }
    }

    private var currentTitle: String = ""
    private var currentArtist: String = ""
    private var currentAlbum: String = ""
    private var currentCoverUrl: String = ""
    private var currentArtwork: Bitmap? = null
    private var currentDurationSec: Double = 0.0
    private var currentVolume: Float = 0.85f
    private var currentMuted: Boolean = false
    private var isForeground: Boolean = false

    private val progressRunnable = object : Runnable {
        override fun run() {
            val p = exoPlayer ?: return
            val posSec = (p.currentPosition.coerceAtLeast(0L)).toDouble() / 1000.0
            val durMs = p.duration
            val durSec = if (durMs != C.TIME_UNSET && durMs > 0) {
                durMs.toDouble() / 1000.0
            } else {
                currentDurationSec
            }
            if (durSec > 0) currentDurationSec = durSec
            MusicEventBus.emit(
                JSONObject().apply {
                    put("type", "time")
                    put("positionSec", posSec)
                    put("durationSec", durSec)
                }
            )
            if (p.isPlaying) {
                mainHandler.postDelayed(this, 350L)
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        instance = this
        ensureNotificationChannel()
        initMediaSession()
        initPlayer()
        try {
            val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
            am.registerAudioDeviceCallback(audioDeviceCallback, mainHandler)
        } catch (_: Exception) {
            // ignore
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_LOAD -> {
                val json = intent.getStringExtra(EXTRA_PAYLOAD_JSON)
                if (!json.isNullOrBlank()) {
                    try {
                        handleLoad(JSONObject(json))
                    } catch (e: Exception) {
                        emitError(e.message ?: "音频参数解析失败")
                    }
                }
            }
            ACTION_PLAY -> handlePlay()
            ACTION_PAUSE -> handlePause()
            ACTION_TOGGLE -> {
                if (exoPlayer?.isPlaying == true) {
                    handlePause()
                    emitRemote("pause")
                } else {
                    handlePlay()
                    emitRemote("play")
                }
            }
            ACTION_NEXT -> emitRemote("next")
            ACTION_PREV -> emitRemote("prev")
            ACTION_STOP -> handleStop()
            ACTION_SEEK -> {
                val sec = intent.getDoubleExtra(EXTRA_SEEK_SEC, 0.0)
                handleSeek(sec)
            }
            ACTION_SET_VOLUME -> {
                val vol = intent.getFloatExtra(EXTRA_VOLUME, 0.85f)
                val muted = intent.getBooleanExtra(EXTRA_MUTED, false)
                handleSetVolume(vol, muted)
            }
            ACTION_SET_DSP -> {
                val json = intent.getStringExtra(EXTRA_PAYLOAD_JSON)
                if (!json.isNullOrBlank()) {
                    try {
                        dspProcessor.updateParams(NativeMusicDspParams.parse(JSONObject(json)))
                    } catch (_: Exception) {
                        // ignore invalid json
                    }
                }
            }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        try {
            val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
            am.unregisterAudioDeviceCallback(audioDeviceCallback)
        } catch (_: Exception) {
            // ignore
        }
        mainHandler.removeCallbacks(progressRunnable)
        exoPlayer?.release()
        exoPlayer = null
        mediaSession?.isActive = false
        mediaSession?.release()
        mediaSession = null
        ioExecutor.shutdownNow()
        if (instance === this) instance = null
        super.onDestroy()
    }

    private fun initPlayer() {
        val renderersFactory = object : DefaultRenderersFactory(this) {
            override fun buildAudioSink(
                context: Context,
                enableFloatOutput: Boolean,
                enableAudioTrackPlaybackParams: Boolean,
            ): AudioSink {
                return DefaultAudioSink.Builder(context)
                    .setEnableFloatOutput(true)
                    .setEnableAudioTrackPlaybackParams(enableAudioTrackPlaybackParams)
                    .setAudioProcessors(arrayOf(dspProcessor))
                    .build()
            }
        }

        val audioAttrs = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
            .build()

        val player = ExoPlayer.Builder(this, renderersFactory)
            .setAudioAttributes(audioAttrs, /* handleAudioFocus= */ true)
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .build()

        player.addListener(object : Player.Listener {
            override fun onPlaybackStateChanged(playbackState: Int) {
                when (playbackState) {
                    Player.STATE_BUFFERING -> emitState("loading")
                    Player.STATE_READY -> {
                        val durMs = player.duration
                        if (durMs != C.TIME_UNSET && durMs > 0) {
                            currentDurationSec = durMs.toDouble() / 1000.0
                        }
                        emitState(if (player.isPlaying) "playing" else "paused")
                        emitRouteInfo()
                        updateMediaSessionAndNotification(player.isPlaying)
                    }
                    Player.STATE_ENDED -> {
                        mainHandler.removeCallbacks(progressRunnable)
                        MusicEventBus.emit(JSONObject().apply { put("type", "ended") })
                    }
                    else -> {}
                }
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                mainHandler.removeCallbacks(progressRunnable)
                if (isPlaying) {
                    emitState("playing")
                    mainHandler.post(progressRunnable)
                } else if (player.playbackState != Player.STATE_ENDED &&
                    player.playbackState != Player.STATE_IDLE
                ) {
                    emitState("paused")
                }
                updateMediaSessionAndNotification(isPlaying)
            }

            override fun onPlayerError(error: PlaybackException) {
                mainHandler.removeCallbacks(progressRunnable)
                emitError(error.localizedMessage ?: "ExoPlayer 解码失败")
            }
        })

        exoPlayer = player
    }

    private fun initMediaSession() {
        val session = MediaSession(this, "CineBoxMusicSession")
        session.setCallback(object : MediaSession.Callback() {
            override fun onPlay() {
                handlePlay()
                emitRemote("play")
            }

            override fun onPause() {
                handlePause()
                emitRemote("pause")
            }

            override fun onSkipToNext() {
                emitRemote("next")
            }

            override fun onSkipToPrevious() {
                emitRemote("prev")
            }

            override fun onSeekTo(pos: Long) {
                val sec = pos.coerceAtLeast(0L).toDouble() / 1000.0
                handleSeek(sec)
                MusicEventBus.emit(
                    JSONObject().apply {
                        put("type", "remote")
                        put("action", "seek")
                        put("seekSec", sec)
                    }
                )
            }

            override fun onStop() {
                handleStop()
            }
        })
        session.isActive = true
        mediaSession = session
    }

    private fun handleLoad(payload: JSONObject) {
        val url = payload.optString("url", "").trim()
        if (url.isEmpty()) {
            emitError("音频地址为空")
            return
        }

        currentTitle = payload.optString("title", "")
        currentArtist = payload.optString("artist", "")
        currentAlbum = payload.optString("album", "")
        val coverUrl = payload.optString("cover", "")
        currentDurationSec = payload.optDouble("durationSec", 0.0).let {
            if (it.isFinite() && it > 0) it else 0.0
        }
        val seekSec = payload.optDouble("seekSec", 0.0).let {
            if (it.isFinite() && it > 0) it else 0.0
        }
        val autoplay = payload.optBoolean("autoplay", true)
        currentVolume = payload.optDouble("volume", 0.85).toFloat().coerceIn(0f, 1f)
        currentMuted = payload.optBoolean("muted", false)

        dspProcessor.updateParams(NativeMusicDspParams.parse(payload))

        val headers = linkedMapOf<String, String>(
            "User-Agent" to DEFAULT_UA,
        )
        val hObj = payload.optJSONObject("headers")
        if (hObj != null) {
            val keys = hObj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val v = hObj.optString(k, "")
                if (k.isNotBlank() && v.isNotBlank()) headers[k] = v
            }
        }

        val upstreamFactory = OkHttpDataSource.Factory(httpClient)
            .setDefaultRequestProperties(headers)
        val isLocalLoopback = url.startsWith("http://127.0.0.1:") || url.startsWith("http://localhost:")
        val cacheKey = payload.optString("cacheKey", "").trim()
        val dataSourceFactory = if (!isLocalLoopback) {
            val cache = getOrCreateMusicCache(applicationContext)
            if (cache != null) {
                CacheDataSource.Factory()
                    .setCache(cache)
                    .setUpstreamDataSourceFactory(upstreamFactory)
                    .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)
            } else {
                upstreamFactory
            }
        } else {
            upstreamFactory
        }

        val mediaItemBuilder = MediaItem.Builder().setUri(url)
        if (!isLocalLoopback && cacheKey.isNotEmpty()) {
            mediaItemBuilder.setCustomCacheKey(cacheKey)
        }
        val mediaSource = DefaultMediaSourceFactory(dataSourceFactory)
            .createMediaSource(mediaItemBuilder.build())

        val player = exoPlayer ?: return
        player.volume = if (currentMuted) 0f else currentVolume
        player.setMediaSource(mediaSource)
        if (seekSec > 0.25) {
            player.seekTo((seekSec * 1000.0).toLong())
        }
        player.playWhenReady = autoplay
        player.prepare()

        emitState("loading")
        emitRouteInfo()
        loadCoverAsync(coverUrl)
        updateMediaSessionAndNotification(autoplay)
    }

    private fun handlePlay() {
        exoPlayer?.play()
    }

    private fun handlePause() {
        exoPlayer?.pause()
    }

    private fun handleSeek(sec: Double) {
        if (!sec.isFinite()) return
        val clampedMs = (sec.coerceAtLeast(0.0) * 1000.0).toLong()
        exoPlayer?.seekTo(clampedMs)
        updateMediaSessionAndNotification(exoPlayer?.isPlaying == true)
    }

    private fun handleSetVolume(vol01: Float, muted: Boolean) {
        currentVolume = if (vol01.isFinite()) vol01.coerceIn(0f, 1f) else 0.85f
        currentMuted = muted
        exoPlayer?.volume = if (muted) 0f else currentVolume
    }

    private fun handleStop() {
        mainHandler.removeCallbacks(progressRunnable)
        exoPlayer?.stop()
        exoPlayer?.clearMediaItems()
        mediaSession?.setPlaybackState(
            PlaybackState.Builder()
                .setState(PlaybackState.STATE_STOPPED, 0L, 0f)
                .build()
        )
        if (isForeground) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE)
            } else {
                @Suppress("DEPRECATION")
                stopForeground(true)
            }
            isForeground = false
        }
        emitState("idle")
        stopSelf()
    }

    private fun loadCoverAsync(url: String) {
        if (url == currentCoverUrl) return
        currentCoverUrl = url
        currentArtwork = null
        if (url.isBlank()) return
        ioExecutor.execute {
            try {
                val req = Request.Builder().url(url).header("User-Agent", DEFAULT_UA).build()
                httpClient.newCall(req).execute().use { resp ->
                    val bytes = resp.body?.bytes() ?: return@use
                    val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return@use
                    mainHandler.post {
                        if (currentCoverUrl == url) {
                            currentArtwork = bmp
                            updateMediaSessionAndNotification(exoPlayer?.isPlaying == true)
                        }
                    }
                }
            } catch (_: Exception) {
                // 封面拉取失败不影响播放
            }
        }
    }

    private fun emitRouteInfo() {
        try {
            val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
            val sampleRate = am.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE)
                ?.toIntOrNull() ?: 48000
            val devices = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
            val preferred = devices.firstOrNull {
                it.type == AudioDeviceInfo.TYPE_USB_HEADSET ||
                    it.type == AudioDeviceInfo.TYPE_USB_DEVICE ||
                    it.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP ||
                    it.type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
                    it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
                    it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET
            } ?: devices.firstOrNull()

            val deviceName = when (preferred?.type) {
                AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_USB_DEVICE ->
                    preferred.productName?.toString()?.takeIf { it.isNotBlank() } ?: "USB DAC"
                AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, AudioDeviceInfo.TYPE_BLE_HEADSET ->
                    preferred.productName?.toString()?.takeIf { it.isNotBlank() } ?: "蓝牙音频"
                AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_WIRED_HEADSET -> "有线耳机"
                AudioDeviceInfo.TYPE_HDMI, AudioDeviceInfo.TYPE_HDMI_ARC -> "HDMI 音频"
                else -> "系统扬声器"
            }

            MusicEventBus.emit(
                JSONObject().apply {
                    put("type", "route")
                    put("outputDevice", deviceName)
                    put("sampleRate", sampleRate)
                }
            )
        } catch (_: Exception) {
            // ignore
        }
    }

    private fun emitState(status: String) {
        MusicEventBus.emit(
            JSONObject().apply {
                put("type", "state")
                put("status", status)
            }
        )
    }

    private fun emitRemote(action: String) {
        MusicEventBus.emit(
            JSONObject().apply {
                put("type", "remote")
                put("action", action)
            }
        )
    }

    private fun emitError(message: String) {
        MusicEventBus.emit(
            JSONObject().apply {
                put("type", "error")
                put("message", message)
            }
        )
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (nm.getNotificationChannel(CHANNEL_ID) == null) {
                val ch = NotificationChannel(
                    CHANNEL_ID,
                    "CineBox 音乐播放",
                    NotificationManager.IMPORTANCE_LOW,
                ).apply {
                    description = "后台高音质音频播放与锁屏播控"
                    setShowBadge(false)
                }
                nm.createNotificationChannel(ch)
            }
        }
    }

    private fun updateMediaSessionAndNotification(isPlaying: Boolean) {
        val session = mediaSession ?: return
        val posMs = exoPlayer?.currentPosition?.coerceAtLeast(0L) ?: 0L
        val durMs = (currentDurationSec * 1000.0).toLong().coerceAtLeast(0L)

        val metadata = MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, currentTitle.ifBlank { "CineBox 音乐" })
            .putString(MediaMetadata.METADATA_KEY_ARTIST, currentArtist)
            .putString(MediaMetadata.METADATA_KEY_ALBUM, currentAlbum)
            .putLong(MediaMetadata.METADATA_KEY_DURATION, durMs)
            .apply {
                currentArtwork?.let { putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, it) }
            }
            .build()
        session.setMetadata(metadata)

        val state = PlaybackState.Builder()
            .setActions(
                PlaybackState.ACTION_PLAY or
                    PlaybackState.ACTION_PAUSE or
                    PlaybackState.ACTION_PLAY_PAUSE or
                    PlaybackState.ACTION_SKIP_TO_NEXT or
                    PlaybackState.ACTION_SKIP_TO_PREVIOUS or
                    PlaybackState.ACTION_SEEK_TO or
                    PlaybackState.ACTION_STOP
            )
            .setState(
                if (isPlaying) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED,
                posMs,
                if (isPlaying) 1.0f else 0.0f,
            )
            .build()
        session.setPlaybackState(state)

        val contentIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val prevAction = Notification.Action.Builder(
            android.R.drawable.ic_media_previous,
            "上一首",
            servicePendingIntent(ACTION_PREV, 101),
        ).build()
        val toggleAction = Notification.Action.Builder(
            if (isPlaying) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play,
            if (isPlaying) "暂停" else "播放",
            servicePendingIntent(ACTION_TOGGLE, 102),
        ).build()
        val nextAction = Notification.Action.Builder(
            android.R.drawable.ic_media_next,
            "下一首",
            servicePendingIntent(ACTION_NEXT, 103),
        ).build()

        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }

        val notification = builder
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(currentTitle.ifBlank { "CineBox 音乐" })
            .setContentText(currentArtist.ifBlank { currentAlbum })
            .setContentIntent(contentIntent)
            .setOngoing(isPlaying)
            .setOnlyAlertOnce(true)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .addAction(prevAction)
            .addAction(toggleAction)
            .addAction(nextAction)
            .setStyle(
                Notification.MediaStyle()
                    .setMediaSession(session.sessionToken)
                    .setShowActionsInCompactView(0, 1, 2)
            )
            .apply {
                currentArtwork?.let { setLargeIcon(it) }
            }
            .build()

        try {
            if (!isForeground) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    startForeground(
                        NOTIFICATION_ID,
                        notification,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK,
                    )
                } else {
                    startForeground(NOTIFICATION_ID, notification)
                }
                isForeground = true
            } else {
                val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                nm.notify(NOTIFICATION_ID, notification)
            }
        } catch (_: Exception) {
            // 部分系统后台受限时降级为静默更新，不阻断播放
        }
    }

    private fun servicePendingIntent(action: String, requestCode: Int): PendingIntent {
        val intent = Intent(this, NativeMusicService::class.java).apply { this.action = action }
        return PendingIntent.getService(
            this,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    companion object {
        private const val MUSIC_CACHE_MAX_BYTES = 512L * 1024L * 1024L

        @Volatile
        private var sharedMusicCache: SimpleCache? = null

        @OptIn(UnstableApi::class)
        private fun getOrCreateMusicCache(context: Context): SimpleCache? {
            sharedMusicCache?.let { return it }
            return synchronized(this) {
                sharedMusicCache?.let { return@synchronized it }
                runCatching {
                    val dir = File(context.cacheDir, "music_exo_cache").apply { mkdirs() }
                    SimpleCache(
                        dir,
                        LeastRecentlyUsedCacheEvictor(MUSIC_CACHE_MAX_BYTES),
                        StandaloneDatabaseProvider(context),
                    ).also { sharedMusicCache = it }
                }.getOrNull()
            }
        }

        private const val CHANNEL_ID = "cinebox_music_playback"
        private const val NOTIFICATION_ID = 4102
        private const val DEFAULT_UA =
            "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"

        const val ACTION_LOAD = "com.cinebox.shell.music.LOAD"
        const val ACTION_PLAY = "com.cinebox.shell.music.PLAY"
        const val ACTION_PAUSE = "com.cinebox.shell.music.PAUSE"
        const val ACTION_TOGGLE = "com.cinebox.shell.music.TOGGLE"
        const val ACTION_NEXT = "com.cinebox.shell.music.NEXT"
        const val ACTION_PREV = "com.cinebox.shell.music.PREV"
        const val ACTION_STOP = "com.cinebox.shell.music.STOP"
        const val ACTION_SEEK = "com.cinebox.shell.music.SEEK"
        const val ACTION_SET_VOLUME = "com.cinebox.shell.music.SET_VOLUME"
        const val ACTION_SET_DSP = "com.cinebox.shell.music.SET_DSP"

        const val EXTRA_PAYLOAD_JSON = "payload_json"
        const val EXTRA_SEEK_SEC = "seek_sec"
        const val EXTRA_VOLUME = "volume"
        const val EXTRA_MUTED = "muted"

        @Volatile
        private var instance: NativeMusicService? = null

        fun dispatchCommand(context: Context, action: String, configure: (Intent.() -> Unit)? = null) {
            val intent = Intent(context.applicationContext, NativeMusicService::class.java).apply {
                this.action = action
                configure?.invoke(this)
            }
            if (action == ACTION_LOAD) {
                ContextCompat.startForegroundService(context.applicationContext, intent)
            } else if (instance != null || action == ACTION_PLAY) {
                context.applicationContext.startService(intent)
            }
        }
    }
}
