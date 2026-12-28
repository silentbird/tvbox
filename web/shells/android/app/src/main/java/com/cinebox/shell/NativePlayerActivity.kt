package com.cinebox.shell

import android.content.Context
import android.media.AudioManager
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.view.GestureDetector
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.widget.SeekBar
import androidx.annotation.OptIn
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector
import androidx.media3.ui.AspectRatioFrameLayout
import com.cinebox.shell.databinding.ActivityNativePlayerBinding
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToInt

data class ExternalSubtitle(
    val name: String,
    val url: String
)

data class TvEpisode(val index: Int, val title: String)

data class NativePlayPayload(
    val url: String,
    val headers: Map<String, String> = emptyMap(),
    val title: String = "",
    val positionSec: Double = 0.0,
    val durationSec: Double = 0.0,
    val subs: List<ExternalSubtitle> = emptyList(),
    val hasNext: Boolean = false,
    val hasPrev: Boolean = false,
    val episodes: List<TvEpisode> = emptyList(),
    val episodeIndex: Int = -1
)

@OptIn(UnstableApi::class)
class NativePlayerActivity : AppCompatActivity() {

    private lateinit var binding: ActivityNativePlayerBinding
    private lateinit var audioManager: AudioManager
    private lateinit var gestureDetector: GestureDetector

    private var player: ExoPlayer? = null
    private var trackSelector: DefaultTrackSelector? = null
    private var payload: NativePlayPayload? = null

    private val mainHandler = Handler(Looper.getMainLooper())
    private var osdVisible = true
    private var isSeekingByBar = false
    private var hasReportedTerminalEvent = false
    private val isTv by lazy { DeviceUtils.isAndroidTv(this) }
    private var currentSpeedIndex = 2 // 1.0x
    private var currentResizeIndex = 0 // FIT
    private var lastProgressEmitMs = 0L

    // Touch gesture tracking
    private enum class GestureMode { NONE, BRIGHTNESS, VOLUME, SEEK }
    private var gestureMode = GestureMode.NONE
    private var gestureStartX = 0f
    private var gestureStartY = 0f
    private var gestureStartBrightness = 0.5f
    private var gestureStartVolume = 0
    private var gestureStartPositionMs = 0L
    private var pendingSeekMs = -1L
    private var doubleTapComboDir = 0 // -1: rewind, 1: forward
    private var doubleTapComboTotalSec = 0
    private var doubleTapComboExpiresAtMs = 0L

    private val speedOptions = floatArrayOf(0.5f, 0.75f, 1.0f, 1.25f, 1.5f, 1.75f, 2.0f)
    private val resizeModes = intArrayOf(
        AspectRatioFrameLayout.RESIZE_MODE_FIT,
        AspectRatioFrameLayout.RESIZE_MODE_ZOOM,
        AspectRatioFrameLayout.RESIZE_MODE_FILL
    )
    private val resizeLabels = arrayOf("适应", "平铺", "拉伸")

    private val hideOsdRunnable = Runnable { hideOsd() }
    private val hideHudRunnable = Runnable { binding.centerHudText.visibility = View.GONE }
    private val uiTickRunnable = object : Runnable {
        override fun run() {
            updatePlaybackUi()
            mainHandler.postDelayed(this, 500L)
        }
    }

    private val app: CineBoxApp
        get() = application as CineBoxApp

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityNativePlayerBinding.inflate(layoutInflater)
        setContentView(binding.root)

        audioManager = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        enterImmersiveMode()

        val rawJson = intent.getStringExtra(EXTRA_PAYLOAD_JSON).orEmpty()
        payload = parsePayload(rawJson)
        val p = payload
        if (p == null || p.url.isBlank()) {
            emitEvent("error", message = "无效的播放地址")
            hasReportedTerminalEvent = true
            finish()
            return
        }

        setupUi(p)
        setupGestures()
        initPlayer(p)
        showOsd(autoHide = true)
        mainHandler.post(uiTickRunnable)
    }

    override fun onStop() {
        super.onStop()
        player?.pause()
        emitProgressNow()
    }

    override fun onDestroy() {
        mainHandler.removeCallbacksAndMessages(null)
        if (!hasReportedTerminalEvent) {
            emitEvent("closed")
            hasReportedTerminalEvent = true
        }
        player?.release()
        player = null
        super.onDestroy()
    }

    private fun enterImmersiveMode() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsetsCompat.Type.systemBars())
    }

    private fun parsePayload(rawJson: String): NativePlayPayload? {
        if (rawJson.isBlank()) return null
        return try {
            val obj = JSONObject(rawJson)
            val url = obj.optString("url", "").trim()
            if (url.isBlank()) return null

            val headers = linkedMapOf<String, String>()
            val hObj = obj.optJSONObject("headers")
            if (hObj != null) {
                val keys = hObj.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    val v = hObj.optString(k, "")
                    if (k.isNotBlank() && v.isNotBlank()) {
                        headers[k] = v
                    }
                }
            }

            val subs = mutableListOf<ExternalSubtitle>()
            val sArr = obj.optJSONArray("subs") ?: JSONArray()
            for (i in 0 until sArr.length()) {
                val item = sArr.optJSONObject(i) ?: continue
                val subUrl = item.optString("url", "").trim()
                if (subUrl.isNotBlank()) {
                    subs.add(
                        ExternalSubtitle(
                            name = item.optString("name", "外挂字幕 ${i + 1}").ifBlank { "外挂字幕 ${i + 1}" },
                            url = subUrl
                        )
                    )
                }
            }

            val episodes = mutableListOf<TvEpisode>()
            val rows = obj.optJSONArray("episodes")
            if (isTv && rows != null) {
                for (i in 0 until rows.length()) {
                    val row = rows.optJSONObject(i) ?: continue
                    val index = row.optInt("index", -1)
                    val title = row.optString("title").trim()
                    if (index >= 0 && title.isNotEmpty()) episodes.add(TvEpisode(index, title))
                }
            }
            NativePlayPayload(
                url = url,
                headers = headers,
                title = obj.optString("title", "CineBox Native Player").ifBlank { "CineBox Native Player" },
                positionSec = obj.optDouble("positionSec", 0.0).takeIf { !it.isNaN() && it >= 0.0 } ?: 0.0,
                durationSec = obj.optDouble("durationSec", 0.0).takeIf { !it.isNaN() && it >= 0.0 } ?: 0.0,
                subs = subs,
                hasNext = obj.optBoolean("hasNext", false),
                hasPrev = obj.optBoolean("hasPrev", false),
                episodes = episodes,
                episodeIndex = obj.optInt("episodeIndex", -1)
            )
        } catch (_: Exception) {
            null
        }
    }

    private fun setupUi(p: NativePlayPayload) {
        binding.playerTitleText.text = p.title
        binding.btnNext.visibility = if (p.hasNext) View.VISIBLE else View.GONE
        binding.btnPrev.visibility = if (p.hasPrev) View.VISIBLE else View.GONE
        binding.btnEpisodes.visibility = if (p.episodes.size > 1) View.VISIBLE else View.GONE
        binding.btnEpisodes.setOnClickListener { showEpisodes() }
        binding.textHintKeys.text = if (isTv) {
            "左右快进退 · 确认暂停 · 上控制栏" + if (p.episodes.size > 1) " · 下选集" else ""
        } else {
            "左滑亮度 · 右滑音量 · 横滑进度 · 双击暂停"
        }

        binding.btnPlayerBack.setOnClickListener { closeWithEvent("closed") }
        binding.btnPlayPause.setOnClickListener {
            togglePlayPause()
            scheduleHideOsd()
        }
        binding.btnRewind.setOnClickListener {
            seekRelativeMs(-10_000L)
            scheduleHideOsd()
        }
        binding.btnForward.setOnClickListener {
            seekRelativeMs(10_000L)
            scheduleHideOsd()
        }
        binding.btnPrev.setOnClickListener { closeWithEvent("prev") }
        binding.btnNext.setOnClickListener { closeWithEvent("next") }
        binding.btnTracks.setOnClickListener { showTrackSelectionDialog() }
        binding.btnSpeed.setOnClickListener { showSpeedDialog() }
        binding.btnAspect.setOnClickListener { cycleResizeMode() }
        if (isTv) {
            binding.playerView.isFocusable = false
            binding.seekBar.nextFocusDownId = R.id.btnPlayPause
            binding.seekBar.nextFocusUpId = R.id.btnTracks
            listOf(binding.btnPlayerBack, binding.btnTracks, binding.btnSpeed, binding.btnAspect)
                .forEach { it.nextFocusDownId = R.id.seekBar }
            listOf(binding.btnPrev, binding.btnRewind, binding.btnPlayPause, binding.btnForward, binding.btnNext, binding.btnEpisodes)
                .forEach { it.nextFocusUpId = R.id.seekBar }
        }

        binding.seekBar.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
                if (!fromUser) return
                val dur = currentDurationMs()
                if (dur > 0) {
                    val targetMs = (dur * progress / 1000L).coerceIn(0L, dur)
                    binding.textPosition.text = formatTimeMs(targetMs)
                    showHud("${formatTimeMs(targetMs)} / ${formatTimeMs(dur)}")
                }
            }

            override fun onStartTrackingTouch(seekBar: SeekBar?) {
                isSeekingByBar = true
                mainHandler.removeCallbacks(hideOsdRunnable)
            }

            override fun onStopTrackingTouch(seekBar: SeekBar?) {
                isSeekingByBar = false
                val dur = currentDurationMs()
                val progress = seekBar?.progress ?: 0
                if (dur > 0) {
                    val targetMs = (dur * progress / 1000L).coerceIn(0L, dur)
                    player?.seekTo(targetMs)
                    emitProgressNow()
                }
                scheduleHideOsd()
            }
        })
    }

    private fun currentScreenBrightness01(): Float {
        val current = window.attributes.screenBrightness
        if (current in 0f..1f) return current
        return try {
            val sys = Settings.System.getInt(contentResolver, Settings.System.SCREEN_BRIGHTNESS, 128)
            (sys / 255f).coerceIn(0.05f, 1.0f)
        } catch (_: Exception) {
            0.5f
        }
    }

    private fun triggerDoubleTapSeek(direction: Int) {
        val now = SystemClock.uptimeMillis()
        if (doubleTapComboDir == direction && now < doubleTapComboExpiresAtMs) {
            doubleTapComboTotalSec += 10
        } else {
            doubleTapComboDir = direction
            doubleTapComboTotalSec = 10
        }
        doubleTapComboExpiresAtMs = now + 650L
        val exo = player ?: return
        val dur = currentDurationMs()
        val deltaMs = direction * 10_000L
        val target = if (dur > 0) {
            (exo.currentPosition + deltaMs).coerceIn(0L, dur)
        } else {
            (exo.currentPosition + deltaMs).coerceAtLeast(0L)
        }
        exo.seekTo(target)
        val label = if (direction < 0) {
            "« 快退 ${doubleTapComboTotalSec} 秒"
        } else {
            "快进 ${doubleTapComboTotalSec} 秒 »"
        }
        showHud(label)
        emitProgressNow()
    }

    private fun setupGestures() {
        gestureDetector = GestureDetector(
            this,
            object : GestureDetector.SimpleOnGestureListener() {
                override fun onSingleTapConfirmed(e: MotionEvent): Boolean {
                    val now = SystemClock.uptimeMillis()
                    val width = binding.gestureOverlay.width.coerceAtLeast(1)
                    if (doubleTapComboDir != 0 && now < doubleTapComboExpiresAtMs) {
                        val relX = e.x / width
                        val tapDir = when {
                            relX < 0.35f -> -1
                            relX > 0.65f -> 1
                            else -> 0
                        }
                        if (tapDir == doubleTapComboDir) {
                            triggerDoubleTapSeek(tapDir)
                            return true
                        }
                    }
                    if (osdVisible) hideOsd() else showOsd(autoHide = true)
                    return true
                }

                override fun onDoubleTap(e: MotionEvent): Boolean {
                    val width = binding.gestureOverlay.width.coerceAtLeast(1)
                    val relX = e.x / width
                    when {
                        relX < 0.35f -> triggerDoubleTapSeek(-1)
                        relX > 0.65f -> triggerDoubleTapSeek(1)
                        else -> {
                            doubleTapComboDir = 0
                            doubleTapComboTotalSec = 0
                            doubleTapComboExpiresAtMs = 0L
                            togglePlayPause()
                        }
                    }
                    return true
                }
            }
        )

        binding.gestureOverlay.setOnTouchListener { view, event ->
            gestureDetector.onTouchEvent(event)
            handleTouchDrag(view, event)
            true
        }
    }

    private fun handleTouchDrag(view: View, event: MotionEvent) {
        val width = view.width.coerceAtLeast(1)
        val height = view.height.coerceAtLeast(1)
        val slopPx = 28f

        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                gestureMode = GestureMode.NONE
                gestureStartX = event.x
                gestureStartY = event.y
                gestureStartBrightness = currentScreenBrightness01()
                gestureStartVolume = audioManager.getStreamVolume(AudioManager.STREAM_MUSIC)
                gestureStartPositionMs = player?.currentPosition ?: 0L
                pendingSeekMs = -1L
            }

            MotionEvent.ACTION_MOVE -> {
                val dx = event.x - gestureStartX
                val dy = event.y - gestureStartY

                if (gestureMode == GestureMode.NONE) {
                    if (abs(dx) > slopPx || abs(dy) > slopPx) {
                        gestureMode = if (abs(dx) > abs(dy)) {
                            GestureMode.SEEK
                        } else if (gestureStartX < width * 0.5f) {
                            GestureMode.BRIGHTNESS
                        } else {
                            GestureMode.VOLUME
                        }
                    }
                }

                when (gestureMode) {
                    GestureMode.BRIGHTNESS -> {
                        val delta = -dy / (height * 0.7f)
                        val next = (gestureStartBrightness + delta).coerceIn(0.02f, 1.0f)
                        val lp = window.attributes
                        lp.screenBrightness = next
                        window.attributes = lp
                        showHud("亮度 ${(next * 100).roundToInt()}%")
                    }

                    GestureMode.VOLUME -> {
                        val maxVol = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
                        val deltaVol = (-dy / (height * 0.65f)) * maxVol
                        val nextVol = (gestureStartVolume + deltaVol).roundToInt().coerceIn(0, maxVol)
                        audioManager.setStreamVolume(AudioManager.STREAM_MUSIC, nextVol, 0)
                        val pct = (nextVol * 100f / maxVol).roundToInt()
                        showHud("音量 $pct%")
                    }

                    GestureMode.SEEK -> {
                        val dur = currentDurationMs()
                        if (dur > 0) {
                            val maxSpanMs = minOf(dur, 180_000L) // Full swipe = up to 3 minutes
                            val deltaMs = ((dx / width) * maxSpanMs).toLong()
                            pendingSeekMs = (gestureStartPositionMs + deltaMs).coerceIn(0L, dur)
                            val sign = if (deltaMs >= 0) "+" else "-"
                            showHud("${formatTimeMs(pendingSeekMs)} / ${formatTimeMs(dur)} ($sign${abs(deltaMs / 1000)}s)")
                        }
                    }

                    GestureMode.NONE -> Unit
                }
            }

            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                if (gestureMode == GestureMode.SEEK && pendingSeekMs >= 0L) {
                    player?.seekTo(pendingSeekMs)
                    emitProgressNow()
                }
                gestureMode = GestureMode.NONE
                pendingSeekMs = -1L
            }
        }
    }

    private fun initPlayer(p: NativePlayPayload) {
        val dataSourceFactory = buildHttpDataSourceFactory(p.headers)

        // Enable hardware decoders with graceful fallback for 4K HEVC / AV1 / HDR10
        val renderersFactory = DefaultRenderersFactory(this)
            .setEnableDecoderFallback(true)
            .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_PREFER)

        val selector = DefaultTrackSelector(this).apply {
            setParameters(
                buildUponParameters()
                    .setExceedVideoConstraintsIfNecessary(true)
                    .setExceedRendererCapabilitiesIfNecessary(false)
                    .setPreferredAudioLanguages("zh", "chi", "zho", "en")
                    .setPreferredTextLanguages("zh", "chi", "zho", "en")
            )
        }
        trackSelector = selector

        // Generous buffer for 4K high-bitrate streams over mobile / WAN links
        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(
                15_000, // minBufferMs
                60_000, // maxBufferMs
                2_500,  // bufferForPlaybackMs
                5_000   // bufferForPlaybackAfterRebufferMs
            )
            .build()

        val mediaSourceFactory = DefaultMediaSourceFactory(dataSourceFactory)

        val exo = ExoPlayer.Builder(this, renderersFactory)
            .setMediaSourceFactory(mediaSourceFactory)
            .setTrackSelector(selector)
            .setLoadControl(loadControl)
            .build()

        exo.addListener(object : Player.Listener {
            override fun onPlaybackStateChanged(playbackState: Int) {
                binding.bufferingSpinner.visibility =
                    if (playbackState == Player.STATE_BUFFERING) View.VISIBLE else View.GONE
                if (playbackState == Player.STATE_ENDED) {
                    closeWithEvent("ended")
                }
                updatePlayPauseLabel()
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                updatePlayPauseLabel()
                if (!isPlaying) {
                    emitProgressNow()
                }
            }

            override fun onVideoSizeChanged(videoSize: VideoSize) {
                updateMetaLine(videoSize)
            }

            override fun onTracksChanged(tracks: Tracks) {
                updateMetaLine(exo.videoSize)
            }

            override fun onPlayerError(error: PlaybackException) {
                binding.bufferingSpinner.visibility = View.GONE
                val msg = error.localizedMessage ?: error.errorCodeName
                showHud("播放失败：$msg", holdMs = 4000L)
                emitEvent("error", message = msg)
            }
        })

        val mediaItemBuilder = MediaItem.Builder().setUri(Uri.parse(p.url))
        if (p.subs.isNotEmpty()) {
            val subtitleConfigs = p.subs.mapIndexed { idx, sub ->
                MediaItem.SubtitleConfiguration.Builder(Uri.parse(sub.url))
                    .setMimeType(guessSubtitleMimeType(sub.url))
                    .setLabel(sub.name)
                    .setLanguage("zh")
                    .setSelectionFlags(if (idx == 0) C.SELECTION_FLAG_DEFAULT else 0)
                    .build()
            }
            mediaItemBuilder.setSubtitleConfigurations(subtitleConfigs)
        }

        player = exo
        binding.playerView.player = exo
        binding.playerView.resizeMode = resizeModes[currentResizeIndex]

        exo.setMediaItem(mediaItemBuilder.build())
        if (p.positionSec > 1.0) {
            exo.seekTo((p.positionSec * 1000.0).toLong())
        }
        exo.playWhenReady = true
        exo.prepare()
    }

    private fun buildHttpDataSourceFactory(headers: Map<String, String>): DataSource.Factory {
        val cleanedHeaders = linkedMapOf<String, String>()
        var customUa: String? = null
        headers.forEach { (k, v) ->
            val key = k.trim()
            if (key.isEmpty() || v.isEmpty()) return@forEach
            if (key.equals("user-agent", ignoreCase = true)) {
                customUa = v
            }
            cleanedHeaders[key] = v
        }
        val effectiveUa = customUa
            ?: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"

        val cfg = app.configStore.load()
        val needsResilientDns = cfg.dohProvider != DohProvider.SYSTEM ||
            cfg.preferredIps.isNotEmpty() ||
            cfg.preferIpv4

        if (needsResilientDns) {
            val okClient = app.networkResilience.buildOkHttpClient(
                config = cfg,
                connectTimeoutMs = 15_000L,
                readTimeoutMs = 45_000L,
                followRedirects = true
            )
            return OkHttpDataSource.Factory(okClient)
                .setUserAgent(effectiveUa)
                .setDefaultRequestProperties(cleanedHeaders)
        }

        return DefaultHttpDataSource.Factory()
            .setUserAgent(effectiveUa)
            .setAllowCrossProtocolRedirects(true)
            .setConnectTimeoutMs(15_000)
            .setReadTimeoutMs(45_000)
            .setDefaultRequestProperties(cleanedHeaders)
    }

    private fun guessSubtitleMimeType(url: String): String {
        val lower = url.substringBefore('?').lowercase(Locale.ROOT)
        return when {
            lower.endsWith(".vtt") -> MimeTypes.TEXT_VTT
            lower.endsWith(".ass") || lower.endsWith(".ssa") -> MimeTypes.TEXT_SSA
            lower.endsWith(".ttml") || lower.endsWith(".xml") -> MimeTypes.APPLICATION_TTML
            else -> MimeTypes.APPLICATION_SUBRIP
        }
    }

    private fun updateMetaLine(videoSize: VideoSize) {
        val exo = player ?: return
        val parts = mutableListOf<String>()
        if (videoSize.width > 0 && videoSize.height > 0) {
            val tag = when {
                videoSize.height >= 2100 -> "4K"
                videoSize.height >= 1060 -> "1080p"
                videoSize.height >= 700 -> "720p"
                else -> "${videoSize.height}p"
            }
            parts.add("$tag (${videoSize.width}×${videoSize.height})")
        }
        exo.videoFormat?.let { fmt ->
            fmt.sampleMimeType?.substringAfter('/')?.uppercase(Locale.ROOT)?.let { parts.add(it) }
            if (fmt.colorInfo?.colorTransfer == C.COLOR_TRANSFER_ST2084 ||
                fmt.colorInfo?.colorTransfer == C.COLOR_TRANSFER_HLG
            ) {
                parts.add("HDR")
            }
        }
        exo.audioFormat?.let { fmt ->
            fmt.sampleMimeType?.substringAfter('/')?.uppercase(Locale.ROOT)?.let { parts.add(it) }
            if (fmt.channelCount > 0) {
                parts.add("${fmt.channelCount}ch")
            }
        }
        binding.playerMetaText.text = parts.joinToString(" · ").ifBlank { "Media3 硬件解码" }
    }

    private fun updatePlaybackUi() {
        val exo = player ?: return
        val pos = exo.currentPosition.coerceAtLeast(0L)
        val dur = currentDurationMs()

        if (!isSeekingByBar) {
            binding.textPosition.text = formatTimeMs(pos)
            binding.textDuration.text = formatTimeMs(dur)
            if (dur > 0) {
                binding.seekBar.progress = ((pos * 1000L) / dur).toInt().coerceIn(0, 1000)
            }
        }

        val now = System.currentTimeMillis()
        if (exo.isPlaying && now - lastProgressEmitMs >= 5000L) {
            lastProgressEmitMs = now
            emitEvent("progress")
        }
    }

    private fun updatePlayPauseLabel() {
        val playing = player?.playWhenReady == true
        binding.btnPlayPause.text = if (playing) "暂停" else "播放"
    }

    private fun togglePlayPause() {
        val exo = player ?: return
        if (exo.playWhenReady) {
            exo.pause()
            showHud("已暂停")
        } else {
            exo.play()
            showHud("继续播放")
        }
        updatePlayPauseLabel()
    }

    private fun seekRelativeMs(deltaMs: Long) {
        val exo = player ?: return
        val dur = currentDurationMs()
        val target = if (dur > 0) {
            (exo.currentPosition + deltaMs).coerceIn(0L, dur)
        } else {
            (exo.currentPosition + deltaMs).coerceAtLeast(0L)
        }
        exo.seekTo(target)
        updatePlaybackUi()
        val sign = if (deltaMs >= 0) "+" else "-"
        showHud("${formatTimeMs(target)} ($sign${abs(deltaMs / 1000)}s)")
        emitProgressNow()
    }

    private fun cycleResizeMode() {
        currentResizeIndex = (currentResizeIndex + 1) % resizeModes.size
        binding.playerView.resizeMode = resizeModes[currentResizeIndex]
        val label = resizeLabels[currentResizeIndex]
        binding.btnAspect.text = label
        showHud("画面比例：$label")
        scheduleHideOsd()
    }

    private fun showSpeedDialog() {
        val labels = speedOptions.map { "${it}x" }.toTypedArray()
        AlertDialog.Builder(this, androidx.appcompat.R.style.Theme_AppCompat_Dialog_Alert)
            .setTitle("播放倍速")
            .setSingleChoiceItems(labels, currentSpeedIndex) { dialog, which ->
                currentSpeedIndex = which
                val speed = speedOptions[which]
                player?.playbackParameters = PlaybackParameters(speed)
                binding.btnSpeed.text = "${speed}x"
                showHud("倍速：${speed}x")
                dialog.dismiss()
                scheduleHideOsd()
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun showTrackSelectionDialog() {
        val exo = player ?: return
        val selector = trackSelector ?: return
        val tracks = exo.currentTracks

        data class TrackChoice(
            val label: String,
            val trackType: Int,
            val group: Tracks.Group?,
            val trackIndex: Int,
            val selected: Boolean
        )

        val choices = mutableListOf<TrackChoice>()

        // Audio tracks
        for (group in tracks.groups) {
            if (group.type == C.TRACK_TYPE_AUDIO) {
                for (i in 0 until group.length) {
                    if (!group.isTrackSupported(i)) continue
                    val fmt = group.getTrackFormat(i)
                    val lang = fmt.language?.uppercase(Locale.ROOT) ?: "默认"
                    val ch = if (fmt.channelCount > 0) "${fmt.channelCount}ch" else ""
                    val codec = fmt.sampleMimeType?.substringAfter('/')?.uppercase(Locale.ROOT) ?: ""
                    val name = fmt.label ?: listOf(lang, ch, codec).filter { it.isNotBlank() }.joinToString(" ")
                    choices.add(
                        TrackChoice(
                            label = "[音轨] $name",
                            trackType = C.TRACK_TYPE_AUDIO,
                            group = group,
                            trackIndex = i,
                            selected = group.isTrackSelected(i)
                        )
                    )
                }
            }
        }

        // Subtitle disable option + subtitle tracks
        val textDisabled = selector.parameters.disabledTrackTypes.contains(C.TRACK_TYPE_TEXT)
        choices.add(
            TrackChoice(
                label = "[字幕] 关闭字幕",
                trackType = C.TRACK_TYPE_TEXT,
                group = null,
                trackIndex = -1,
                selected = textDisabled
            )
        )
        for (group in tracks.groups) {
            if (group.type == C.TRACK_TYPE_TEXT) {
                for (i in 0 until group.length) {
                    if (!group.isTrackSupported(i)) continue
                    val fmt = group.getTrackFormat(i)
                    val label = fmt.label ?: fmt.language?.uppercase(Locale.ROOT) ?: "字幕 ${i + 1}"
                    choices.add(
                        TrackChoice(
                            label = "[字幕] $label",
                            trackType = C.TRACK_TYPE_TEXT,
                            group = group,
                            trackIndex = i,
                            selected = !textDisabled && group.isTrackSelected(i)
                        )
                    )
                }
            }
        }

        if (choices.isEmpty()) {
            showHud("当前片源无可选音轨或字幕")
            return
        }

        val items = choices.map { choice ->
            if (choice.selected) "✓ ${choice.label}" else "   ${choice.label}"
        }.toTypedArray()

        AlertDialog.Builder(this, androidx.appcompat.R.style.Theme_AppCompat_Dialog_Alert)
            .setTitle("音轨与字幕选择")
            .setItems(items) { dialog, which ->
                val picked = choices[which]
                val paramsBuilder = selector.buildUponParameters()
                if (picked.trackType == C.TRACK_TYPE_TEXT && picked.group == null) {
                    paramsBuilder.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
                    showHud("已关闭字幕")
                } else if (picked.group != null) {
                    paramsBuilder.setTrackTypeDisabled(picked.trackType, false)
                    paramsBuilder.setOverrideForType(
                        TrackSelectionOverride(picked.group.mediaTrackGroup, picked.trackIndex)
                    )
                    showHud("已切换：${picked.label}")
                }
                selector.setParameters(paramsBuilder.build())
                dialog.dismiss()
                scheduleHideOsd()
            }
            .setNegativeButton("关闭", null)
            .show()
    }

    private fun showEpisodes() {
        val p = payload ?: return
        if (p.episodes.size < 2) return
        mainHandler.removeCallbacks(hideOsdRunnable)
        val selected = p.episodes.indexOfFirst { it.index == p.episodeIndex }
        val dialog = AlertDialog.Builder(this, androidx.appcompat.R.style.Theme_AppCompat_Dialog_Alert)
            .setTitle("选集 · ${p.episodes.size} 集" + if (p.episodes.size > 10) "    左右跳 10 集" else "")
            .setSingleChoiceItems(p.episodes.map { it.title }.toTypedArray(), selected) { d, which ->
                d.dismiss()
                if (which != selected) closeWithEvent("episode", p.episodes[which].index)
            }
            .setOnDismissListener { if (osdVisible) scheduleHideOsd() }
            .show()
        dialog.listView.requestFocus()
        dialog.listView.setSelection(selected.coerceAtLeast(0))
        if (p.episodes.size > 10) {
            dialog.listView.setOnKeyListener { _, key, event ->
                val delta = when (key) {
                    KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_PAGE_UP -> -10
                    KeyEvent.KEYCODE_DPAD_RIGHT, KeyEvent.KEYCODE_PAGE_DOWN -> 10
                    else -> return@setOnKeyListener false
                }
                if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount % 4 == 0) {
                    val next = (dialog.listView.selectedItemPosition + delta).coerceIn(0, p.episodes.lastIndex)
                    dialog.listView.setSelection(next)
                }
                true
            }
        }
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN) {
            if (isTv && event.repeatCount > 0 && event.keyCode in nonRepeatingKeys) return true
            if (isTv && (event.keyCode == KeyEvent.KEYCODE_DPAD_LEFT || event.keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) &&
                (!osdVisible || binding.seekBar.hasFocus())) {
                if (event.repeatCount % 4 == 0) {
                    seekRelativeMs(if (event.keyCode == KeyEvent.KEYCODE_DPAD_LEFT) -10_000L else 10_000L)
                }
                if (osdVisible) scheduleHideOsd()
                return true
            }
            when (event.keyCode) {
                KeyEvent.KEYCODE_BACK -> {
                    if (osdVisible) {
                        hideOsd()
                        return true
                    }
                    closeWithEvent("closed")
                    return true
                }

                KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> {
                    togglePlayPause()
                    return true
                }

                KeyEvent.KEYCODE_MEDIA_PLAY -> {
                    player?.play()
                    showHud("播放")
                    return true
                }

                KeyEvent.KEYCODE_MEDIA_PAUSE -> {
                    player?.pause()
                    showHud("暂停")
                    return true
                }

                KeyEvent.KEYCODE_MEDIA_REWIND -> {
                    seekRelativeMs(-10_000L)
                    return true
                }

                KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> {
                    seekRelativeMs(10_000L)
                    return true
                }

                KeyEvent.KEYCODE_MEDIA_NEXT -> {
                    if (payload?.hasNext == true) {
                        closeWithEvent("next")
                        return true
                    }
                }

                KeyEvent.KEYCODE_MEDIA_PREVIOUS -> {
                    if (payload?.hasPrev == true) {
                        closeWithEvent("prev")
                        return true
                    }
                }

                KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_INFO, KeyEvent.KEYCODE_CAPTIONS -> {
                    showTrackSelectionDialog()
                    return true
                }

                KeyEvent.KEYCODE_DPAD_LEFT -> {
                    if (!osdVisible) {
                        seekRelativeMs(-10_000L)
                        return true
                    }
                    scheduleHideOsd()
                }

                KeyEvent.KEYCODE_DPAD_RIGHT -> {
                    if (!osdVisible) {
                        seekRelativeMs(10_000L)
                        return true
                    }
                    scheduleHideOsd()
                }

                KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_SPACE -> {
                    if (!osdVisible || (isTv && binding.seekBar.hasFocus())) {
                        togglePlayPause()
                        if (osdVisible) scheduleHideOsd()
                        return true
                    }
                    scheduleHideOsd()
                }

                KeyEvent.KEYCODE_DPAD_UP -> {
                    if (!osdVisible) {
                        showOsd(autoHide = true)
                        binding.btnPlayPause.requestFocus()
                        return true
                    }
                    scheduleHideOsd()
                }

                KeyEvent.KEYCODE_DPAD_DOWN -> {
                    if (isTv && binding.btnEpisodes.visibility == View.VISIBLE &&
                        (!osdVisible || currentFocus?.parent == binding.btnPlayPause.parent)) {
                        showEpisodes()
                        return true
                    }
                    if (!osdVisible) {
                        if (!isTv) adjustVolumeStep(-1)
                        showOsd(autoHide = true)
                        binding.btnPlayPause.requestFocus()
                        return true
                    }
                    scheduleHideOsd()
                }
            }
        }
        return super.dispatchKeyEvent(event)
    }

    private fun adjustVolumeStep(direction: Int) {
        val maxVol = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
        val cur = audioManager.getStreamVolume(AudioManager.STREAM_MUSIC)
        val next = (cur + direction).coerceIn(0, maxVol)
        audioManager.setStreamVolume(AudioManager.STREAM_MUSIC, next, 0)
        val pct = (next * 100f / maxVol).roundToInt()
        showHud("音量 $pct%")
    }

    private fun showOsd(autoHide: Boolean) {
        osdVisible = true
        binding.osdContainer.visibility = View.VISIBLE
        if (isTv) binding.btnPlayPause.requestFocus()
        if (autoHide) {
            scheduleHideOsd()
        }
    }

    private fun hideOsd() {
        osdVisible = false
        binding.osdContainer.visibility = View.GONE
        mainHandler.removeCallbacks(hideOsdRunnable)
    }

    private fun scheduleHideOsd() {
        mainHandler.removeCallbacks(hideOsdRunnable)
        if (isTv && player?.playWhenReady == false) return
        mainHandler.postDelayed(hideOsdRunnable, OSD_AUTO_HIDE_MS)
    }

    private fun showHud(text: String, holdMs: Long = 1600L) {
        binding.centerHudText.text = text
        binding.centerHudText.visibility = View.VISIBLE
        mainHandler.removeCallbacks(hideHudRunnable)
        mainHandler.postDelayed(hideHudRunnable, holdMs)
    }

    private fun currentDurationMs(): Long {
        val exoDur = player?.duration ?: C.TIME_UNSET
        if (exoDur != C.TIME_UNSET && exoDur > 0L) return exoDur
        val fallbackSec = payload?.durationSec ?: 0.0
        return if (fallbackSec > 0.0) (fallbackSec * 1000.0).toLong() else 0L
    }

    private fun emitProgressNow() {
        if (hasReportedTerminalEvent) return
        lastProgressEmitMs = System.currentTimeMillis()
        emitEvent("progress")
    }

    private fun emitEvent(type: String, message: String? = null, episodeIndex: Int? = null) {
        val posSec = ((player?.currentPosition ?: 0L).coerceAtLeast(0L)) / 1000.0
        val durSec = currentDurationMs() / 1000.0
        PlayerEventBus.emit(
            PlayerBridgeEvent(
                type = type,
                currentTime = posSec,
                duration = durSec,
                message = message,
                episodeIndex = episodeIndex
            )
        )
    }

    private fun closeWithEvent(type: String, episodeIndex: Int? = null) {
        if (!hasReportedTerminalEvent) {
            hasReportedTerminalEvent = true
            emitEvent(type, episodeIndex = episodeIndex)
        }
        finish()
    }

    private fun formatTimeMs(ms: Long): String {
        val totalSec = (ms / 1000L).coerceAtLeast(0L)
        val h = totalSec / 3600L
        val m = (totalSec % 3600L) / 60L
        val s = totalSec % 60L
        return if (h > 0) {
            String.format(Locale.US, "%02d:%02d:%02d", h, m, s)
        } else {
            String.format(Locale.US, "%02d:%02d", m, s)
        }
    }

    companion object {
        const val EXTRA_PAYLOAD_JSON = "cinebox_play_payload_json"
        private const val OSD_AUTO_HIDE_MS = 4500L
        private val nonRepeatingKeys = setOf(
            KeyEvent.KEYCODE_BACK, KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_SPACE,
            KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_MEDIA_NEXT, KeyEvent.KEYCODE_MEDIA_PREVIOUS
        )
    }
}
