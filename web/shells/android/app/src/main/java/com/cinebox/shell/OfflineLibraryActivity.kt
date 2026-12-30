package com.cinebox.shell

import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.os.Bundle
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONObject

data class OfflineUiEntry(
    val id: String,
    val kind: String,
    val title: String,
    val subtitle: String,
    val quality: String,
    val bytes: Long,
    val durationSec: Double,
    val localUrl: String,
)

/**
 * Android 原生离线媒体库：
 * 断网冷启动时可直接从 `OfflineMediaManager` 浏览并播放本机离线音乐（通过 `NativeMusicService`）
 * 与离线视频（通过 `NativePlayerActivity`），不依赖服务端或 WebView 缓存。
 */
class OfflineLibraryActivity : AppCompatActivity() {

    private val app: CineBoxApp
        get() = application as CineBoxApp

    private lateinit var summaryText: TextView
    private lateinit var listContainer: LinearLayout
    private lateinit var miniBar: LinearLayout
    private lateinit var miniTitle: TextView
    private lateinit var miniSub: TextView
    private lateinit var miniPlayBtn: TextView
    private lateinit var tabMusicBtn: TextView
    private lateinit var tabVideoBtn: TextView

    private var selectedTab = 0 // 0 = music, 1 = video
    private var musicItems: List<OfflineUiEntry> = emptyList()
    private var videoItems: List<OfflineUiEntry> = emptyList()
    private var currentPlayingId: String? = null
    private var isPlaying = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, true)
        window.statusBarColor = Color.parseColor("#0B0D12")
        window.navigationBarColor = Color.parseColor("#0B0D12")
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }

        buildUi()
        reloadData()
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun buildUi() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#0B0D12"))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }

        // Top bar
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(16), dp(14), dp(16), dp(12))
        }
        val backBtn = makePillButton("返回", primary = false) { finish() }
        val titleView = TextView(this).apply {
            text = "离线媒体库"
            setTextColor(Color.WHITE)
            textSize = 18f
            setTypeface(null, Typeface.BOLD)
            setPadding(dp(12), 0, dp(12), 0)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        val webOfflineBtn = makePillButton("离线网页书库", primary = false) {
            setResult(RESULT_OPEN_WEB_OFFLINE)
            finish()
        }
        header.addView(backBtn)
        header.addView(titleView)
        header.addView(webOfflineBtn)
        root.addView(header)

        // Summary card
        val summaryRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundResource(R.drawable.bg_card_dark)
            setPadding(dp(14), dp(12), dp(14), dp(12))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { setMargins(dp(16), 0, dp(16), dp(12)) }
        }
        summaryText = TextView(this).apply {
            setTextColor(Color.parseColor("#D4D4D8"))
            textSize = 13f
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        val clearCacheBtn = makePillButton("清音乐缓存", primary = false) {
            app.offlineMediaManager.clearKind("music_cache")
            Toast.makeText(this, "已清空音乐边听边存缓存", Toast.LENGTH_SHORT).show()
            reloadData()
        }
        summaryRow.addView(summaryText)
        summaryRow.addView(clearCacheBtn)
        root.addView(summaryRow)

        // Tabs
        val tabsRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(dp(16), 0, dp(16), dp(10))
        }
        tabMusicBtn = makePillButton("离线音乐", primary = true) {
            selectedTab = 0
            updateTabs()
            renderList()
        }
        tabVideoBtn = makePillButton("离线影视", primary = false) {
            selectedTab = 1
            updateTabs()
            renderList()
        }
        (tabVideoBtn.layoutParams as LinearLayout.LayoutParams).marginStart = dp(10)
        tabsRow.addView(tabMusicBtn)
        tabsRow.addView(tabVideoBtn)
        root.addView(tabsRow)

        // Scrollable list
        val scroll = ScrollView(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f,
            )
        }
        listContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(4), dp(16), dp(16))
        }
        scroll.addView(listContainer)
        root.addView(scroll)

        // Mini music player bar
        miniBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.parseColor("#161922"))
            setPadding(dp(16), dp(10), dp(16), dp(12))
            visibility = View.GONE
        }
        val miniTextCol = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        miniTitle = TextView(this).apply {
            setTextColor(Color.WHITE)
            textSize = 14f
            setTypeface(null, Typeface.BOLD)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }
        miniSub = TextView(this).apply {
            setTextColor(Color.parseColor("#A1A1AA"))
            textSize = 12f
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }
        miniTextCol.addView(miniTitle)
        miniTextCol.addView(miniSub)

        val prevBtn = makePillButton("上一首", primary = false) { stepTrack(-1) }
        miniPlayBtn = makePillButton("暂停", primary = true) { togglePlayPause() }
        val nextBtn = makePillButton("下一首", primary = false) { stepTrack(1) }
        (miniPlayBtn.layoutParams as LinearLayout.LayoutParams).marginStart = dp(8)
        (nextBtn.layoutParams as LinearLayout.LayoutParams).marginStart = dp(8)

        miniBar.addView(miniTextCol)
        miniBar.addView(prevBtn)
        miniBar.addView(miniPlayBtn)
        miniBar.addView(nextBtn)
        root.addView(miniBar)

        setContentView(root)
    }

    private fun makePillButton(label: String, primary: Boolean, onClick: () -> Unit): TextView {
        return TextView(this).apply {
            text = label
            setTextColor(if (primary) Color.parseColor("#0B0D12") else Color.WHITE)
            textSize = 13f
            if (primary) setTypeface(null, Typeface.BOLD)
            setBackgroundResource(if (primary) R.drawable.bg_button_primary else R.drawable.bg_button_secondary)
            setPadding(dp(12), dp(8), dp(12), dp(8))
            isClickable = true
            isFocusable = true
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
            setOnClickListener { onClick() }
        }
    }

    private fun updateTabs() {
        tabMusicBtn.text = "离线音乐 (${musicItems.size})"
        tabVideoBtn.text = "离线影视 (${videoItems.size})"
        tabMusicBtn.setBackgroundResource(if (selectedTab == 0) R.drawable.bg_button_primary else R.drawable.bg_button_secondary)
        tabMusicBtn.setTextColor(if (selectedTab == 0) Color.parseColor("#0B0D12") else Color.WHITE)
        tabVideoBtn.setBackgroundResource(if (selectedTab == 1) R.drawable.bg_button_primary else R.drawable.bg_button_secondary)
        tabVideoBtn.setTextColor(if (selectedTab == 1) Color.parseColor("#0B0D12") else Color.WHITE)
    }

    private fun parseItems(kind: String): List<OfflineUiEntry> {
        val arr = app.offlineMediaManager.list(kind)
        val out = mutableListOf<OfflineUiEntry>()
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            val id = obj.optString("id", "")
            val localUrl = obj.optString("localUrl", "")
            if (id.isEmpty() || localUrl.isEmpty()) continue
            val meta = obj.optJSONObject("meta")
            val title = meta?.optString("title", "")?.takeIf { it.isNotEmpty() } ?: id
            val artist = meta?.optString("artist", "").orEmpty()
            val album = meta?.optString("album", "").orEmpty()
            val episode = meta?.optString("episode", "").orEmpty()
            val subtitle = listOf(artist, album, episode).filter { it.isNotBlank() }.joinToString(" · ")
            val quality = meta?.optString("quality", "")?.takeIf { it.isNotEmpty() }
                ?: if (kind == "music_cache") "缓存" else "本地"
            out.add(
                OfflineUiEntry(
                    id = id,
                    kind = kind,
                    title = title,
                    subtitle = subtitle,
                    quality = quality,
                    bytes = obj.optLong("bytes", 0L),
                    durationSec = meta?.optDouble("durationSec", 0.0) ?: 0.0,
                    localUrl = localUrl,
                )
            )
        }
        return out
    }

    private fun reloadData() {
        musicItems = parseItems("music") + parseItems("music_cache")
        videoItems = parseItems("video")
        val usage = app.offlineMediaManager.getUsage()
        val totalBytes = usage.optLong("totalBytes", 0L)
        summaryText.text = "本机离线存储：${formatBytes(totalBytes)} · 音乐 ${musicItems.size} 首 · 视频 ${videoItems.size} 部"
        updateTabs()
        renderList()
    }

    private fun renderList() {
        listContainer.removeAllViews()
        val items = if (selectedTab == 0) musicItems else videoItems
        if (items.isEmpty()) {
            val empty = TextView(this).apply {
                text = if (selectedTab == 0) {
                    "本机暂无离线音乐。\n联网后在音乐页点击下载按钮或播放自动「边听边存」，即可在无网时直接播放。"
                } else {
                    "本机暂无离线影视。\n已下载的视频文件会显示在这里，断网可直接调用原生播放器观看。"
                }
                setTextColor(Color.parseColor("#71717A"))
                textSize = 14f
                gravity = Gravity.CENTER
                setPadding(dp(20), dp(48), dp(20), dp(20))
            }
            listContainer.addView(empty)
            return
        }

        for (item in items) {
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setBackgroundResource(R.drawable.bg_card_dark)
                setPadding(dp(14), dp(12), dp(12), dp(12))
                isClickable = true
                isFocusable = true
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                ).apply { bottomMargin = dp(8) }
                setOnClickListener {
                    if (selectedTab == 0) playTrack(item) else playVideo(item)
                }
            }

            val col = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            }
            val titleTv = TextView(this).apply {
                text = "${item.title}  [${if (item.kind == "music_cache") "缓存" else item.quality}]"
                setTextColor(
                    if (currentPlayingId == item.id) Color.parseColor("#FBBF24") else Color.WHITE
                )
                textSize = 14f
                setTypeface(null, Typeface.BOLD)
                maxLines = 1
                ellipsize = TextUtils.TruncateAt.END
            }
            val subTv = TextView(this).apply {
                text = if (item.subtitle.isNotBlank()) {
                    "${item.subtitle} · ${formatBytes(item.bytes)}"
                } else {
                    formatBytes(item.bytes)
                }
                setTextColor(Color.parseColor("#A1A1AA"))
                textSize = 12f
                maxLines = 1
                ellipsize = TextUtils.TruncateAt.END
                setPadding(0, dp(3), 0, 0)
            }
            col.addView(titleTv)
            col.addView(subTv)

            val delBtn = makePillButton("删除", primary = false) {
                app.offlineMediaManager.remove(item.id)
                if (currentPlayingId == item.id) {
                    currentPlayingId = null
                    isPlaying = false
                    miniBar.visibility = View.GONE
                    NativeMusicService.dispatchCommand(this, NativeMusicService.ACTION_STOP)
                }
                reloadData()
            }
            row.addView(col)
            row.addView(delBtn)
            listContainer.addView(row)
        }
    }

    private fun playTrack(item: OfflineUiEntry) {
        currentPlayingId = item.id
        isPlaying = true
        miniTitle.text = item.title
        miniSub.text = item.subtitle.ifBlank { formatBytes(item.bytes) }
        miniPlayBtn.text = "暂停"
        miniBar.visibility = View.VISIBLE

        val payload = JSONObject().apply {
            put("url", item.localUrl)
            put("title", item.title)
            put("artist", item.subtitle)
            put("durationSec", item.durationSec)
            put("autoplay", true)
            put("volume", 0.9)
            put("muted", false)
        }
        NativeMusicService.dispatchCommand(this, NativeMusicService.ACTION_LOAD) {
            putExtra(NativeMusicService.EXTRA_PAYLOAD_JSON, payload.toString())
        }
        renderList()
    }

    private fun togglePlayPause() {
        if (isPlaying) {
            isPlaying = false
            miniPlayBtn.text = "播放"
            NativeMusicService.dispatchCommand(this, NativeMusicService.ACTION_PAUSE)
        } else {
            isPlaying = true
            miniPlayBtn.text = "暂停"
            NativeMusicService.dispatchCommand(this, NativeMusicService.ACTION_PLAY)
        }
    }

    private fun stepTrack(delta: Int) {
        if (musicItems.isEmpty()) return
        val idx = musicItems.indexOfFirst { it.id == currentPlayingId }.let { if (it < 0) 0 else it }
        val next = (idx + delta + musicItems.size) % musicItems.size
        playTrack(musicItems[next])
    }

    private fun playVideo(item: OfflineUiEntry) {
        val payload = JSONObject().apply {
            put("url", item.localUrl)
            put("title", item.title)
            put("positionSec", 0.0)
            put("durationSec", item.durationSec)
        }
        val intent = Intent(this, NativePlayerActivity::class.java).apply {
            putExtra(NativePlayerActivity.EXTRA_PAYLOAD_JSON, payload.toString())
        }
        startActivity(intent)
    }

    private fun formatBytes(bytes: Long): String {
        if (bytes <= 0L) return "0 B"
        val kb = bytes / 1024.0
        if (kb < 1024.0) return String.format("%.1f KB", kb)
        val mb = kb / 1024.0
        if (mb < 1024.0) return String.format("%.1f MB", mb)
        return String.format("%.2f GB", mb / 1024.0)
    }

    companion object {
        const val RESULT_OPEN_WEB_OFFLINE = 1001
    }
}
