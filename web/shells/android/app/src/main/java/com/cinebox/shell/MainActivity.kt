package com.cinebox.shell

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.graphics.Bitmap
import android.graphics.Color
import android.media.AudioManager
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.SslErrorHandler
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.cinebox.shell.databinding.ActivityMainBinding
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

class MainActivity : AppCompatActivity() {

    private lateinit var binding: ActivityMainBinding
    private val uiScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var startupJob: Job? = null

    private val app: CineBoxApp
        get() = application as CineBoxApp

    private var isTvDevice: Boolean = false
    private var currentLoadedUrl: String? = null
    private var lastBackPressedMs: Long = 0L
    private var checkingBack = false
    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null
    private var originalOrientation: Int = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    private var isWebFullscreen: Boolean = false
    private var webFsOriginalOrientation: Int = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    private var isWebAppReady: Boolean = false
    private var showFallbackFloatingButton: Boolean = false
    private var floatingFallbackJob: Job? = null
    private lateinit var appUpdater: AppUpdater

    private val settingsLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == RESULT_OK) {
            val forcedUrl = result.data?.getStringExtra(ServerSettingsActivity.EXTRA_SELECTED_URL)
            if (!forcedUrl.isNullOrBlank()) {
                loadServerUrl(forcedUrl)
            } else {
                connectBestEndpoint()
            }
        } else if (currentLoadedUrl.isNullOrBlank()) {
            connectBestEndpoint()
        }
    }

    private val offlineLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == OfflineLibraryActivity.RESULT_OPEN_WEB_OFFLINE) {
            loadCachedOfflineWeb()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        isTvDevice = DeviceUtils.isAndroidTv(this)
        appUpdater = AppUpdater(applicationContext) { eventJson ->
            dispatchUpdaterEventToWebView(eventJson)
        }
        configureWindowAppearance()
        setupUiControls()
        setupWebView()
        setupBackNavigation()

        PlayerEventBus.setListener { event ->
            dispatchPlayerEventToWebView(event)
        }
        MusicEventBus.setListener { eventJson ->
            dispatchMusicEventToWebView(eventJson)
        }
        OfflineEventBus.setListener { eventJson ->
            dispatchOfflineEventToWebView(eventJson)
        }
        registerLauncherShortcuts()

        if (intent?.action == ACTION_OPEN_SERVER_SETTINGS) {
            openServerSettings()
        } else {
            connectBestEndpoint()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (intent.action == ACTION_OPEN_SERVER_SETTINGS) {
            openServerSettings()
        }
    }

    override fun onResume() {
        super.onResume()
        if (::appUpdater.isInitialized) {
            appUpdater.onHostResumed()
        }
    }

    override fun onDestroy() {
        if (::appUpdater.isInitialized) {
            appUpdater.destroy()
        }
        PlayerEventBus.setListener(null)
        MusicEventBus.setListener(null)
        OfflineEventBus.setListener(null)
        startupJob?.cancel()
        floatingFallbackJob?.cancel()
        uiScope.cancel()
        binding.webView.apply {
            stopLoading()
            removeJavascriptInterface(NATIVE_BRIDGE_NAME)
            destroy()
        }
        super.onDestroy()
    }

    private fun configureWindowAppearance() {
        WindowCompat.setDecorFitsSystemWindows(window, true)
        window.statusBarColor = Color.parseColor("#0B0D12")
        window.navigationBarColor = Color.parseColor("#0B0D12")
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.isAppearanceLightStatusBars = false
        controller.isAppearanceLightNavigationBars = false
    }

    private fun setupUiControls() {
        binding.btnLoadingSettings.setOnClickListener { openServerSettings() }
        binding.btnErrorSettings.setOnClickListener { openServerSettings() }
        binding.btnErrorSwitchFastest.setOnClickListener { connectBestEndpoint(forceAutoSelect = true) }
        binding.btnErrorRetry.setOnClickListener {
            val url = currentLoadedUrl ?: app.configStore.load().activeEndpoint()?.url
            if (!url.isNullOrBlank()) {
                loadServerUrl(url)
            } else {
                connectBestEndpoint()
            }
        }
        binding.btnErrorOffline.setOnClickListener { openOfflineLibrary() }
        binding.btnErrorOfflineWeb.setOnClickListener { loadCachedOfflineWeb() }
        binding.floatingSettingsBtn.setOnClickListener { openServerSettings() }
    }

    private fun registerLauncherShortcuts() {
        runCatching {
            val shortcutIntent = Intent(this, MainActivity::class.java).apply {
                action = ACTION_OPEN_SERVER_SETTINGS
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val shortcut = ShortcutInfoCompat.Builder(this, "open_server_settings")
                .setShortLabel(getString(R.string.shortcut_server_routes_short))
                .setLongLabel(getString(R.string.shortcut_server_routes_long))
                .setIcon(IconCompat.createWithResource(this, R.mipmap.ic_launcher))
                .setIntent(shortcutIntent)
                .build()
            ShortcutManagerCompat.pushDynamicShortcut(this, shortcut)
        }
    }

    private fun updateFloatingButtonVisibility() {
        val shouldShow = !isTvDevice &&
            showFallbackFloatingButton &&
            !isWebFullscreen &&
            customView == null &&
            binding.loadingOverlay.visibility != View.VISIBLE &&
            binding.errorOverlay.visibility != View.VISIBLE
        binding.floatingSettingsBtn.visibility = if (shouldShow) View.VISIBLE else View.GONE
    }

    private fun resetWebReadyState() {
        isWebAppReady = false
        showFallbackFloatingButton = false
        floatingFallbackJob?.cancel()
        floatingFallbackJob = null
        updateFloatingButtonVisibility()
    }

    private fun markWebAppReady() {
        isWebAppReady = true
        showFallbackFloatingButton = false
        floatingFallbackJob?.cancel()
        floatingFallbackJob = null
        updateFloatingButtonVisibility()
    }

    private fun scheduleFloatingFallbackIfNeeded() {
        floatingFallbackJob?.cancel()
        if (isTvDevice || isWebAppReady) {
            showFallbackFloatingButton = false
            updateFloatingButtonVisibility()
            return
        }
        floatingFallbackJob = uiScope.launch {
            delay(3000L)
            if (!isWebAppReady) {
                showFallbackFloatingButton = true
                updateFloatingButtonVisibility()
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
        val webView = binding.webView
        webView.setBackgroundColor(Color.parseColor("#0B0D12"))
        webView.overScrollMode = View.OVER_SCROLL_NEVER

        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.allowFileAccess = false
        settings.allowContentAccess = true
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true
        settings.setSupportZoom(false)
        settings.builtInZoomControls = false
        settings.displayZoomControls = false
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
        settings.cacheMode = WebSettings.LOAD_DEFAULT
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            settings.safeBrowsingEnabled = false
        }
        val baseUa = settings.userAgentString ?: ""
        val tvTag = if (isTvDevice) " CineBoxTV/1.0" else ""
        settings.userAgentString = "$baseUa CineBoxAndroidShell/${BuildConfig.VERSION_NAME}$tvTag"

        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setAcceptThirdPartyCookies(webView, true)
        }

        val bridge = CineBoxJsBridge()
        webView.addJavascriptInterface(bridge, NATIVE_BRIDGE_NAME)

        // Inject bridge wrapper at document-start when supported by system WebView
        val bootstrapJs = buildBridgeBootstrapJs()
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(webView, bootstrapJs, setOf("*"))
        }

        webView.webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                resetWebReadyState()
                view?.evaluateJavascript(bootstrapJs, null)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                view?.evaluateJavascript(bootstrapJs, null)
                if (isTvDevice && binding.errorOverlay.visibility == View.VISIBLE) return
                binding.loadingOverlay.visibility = View.GONE
                binding.errorOverlay.visibility = View.GONE
                if (isTvDevice) {
                    view?.evaluateJavascript(TV_FOCUS_HELPER_JS, null)
                    view?.requestFocus()
                } else {
                    updateFloatingButtonVisibility()
                    scheduleFloatingFallbackIfNeeded()
                }
            }

            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                // Keep all http/https navigation inside CineBox shell WebView
                val scheme = request?.url?.scheme?.lowercase()
                return scheme != "http" && scheme != "https"
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame == true) {
                    val desc = error?.description?.toString() ?: "网络连接失败"
                    val code = error?.errorCode ?: -1
                    showErrorOverlay(
                        title = getString(R.string.error_load_failed),
                        detail = "地址：${request.url}\n错误：$desc (code=$code)\n\n提示：若中国移动网络访问 Cloudflare 异常，请在「服务器设置」中开启阿里 DoH、IPv4 优先或配置备用线路。"
                    )
                }
            }

            override fun onReceivedHttpError(
                view: WebView?,
                request: WebResourceRequest?,
                errorResponse: WebResourceResponse?
            ) {
                super.onReceivedHttpError(view, request, errorResponse)
                if (request?.isForMainFrame == true && (errorResponse?.statusCode ?: 200) >= 500) {
                    showErrorOverlay(
                        title = "服务器响应异常 (HTTP ${errorResponse?.statusCode})",
                        detail = "地址：${request.url}\n您可以重试或切换到其他备用线路。"
                    )
                }
            }

            @SuppressLint("WebViewClientOnReceivedSslError")
            override fun onReceivedSslError(
                view: WebView?,
                handler: SslErrorHandler?,
                error: SslError?
            ) {
                // Cancel by default for security and let user inspect/fix endpoint URL in settings
                handler?.cancel()
                showErrorOverlay(
                    title = "SSL 证书校验失败",
                    detail = "地址：${error?.url ?: currentLoadedUrl}\n请检查服务器证书或切换到正确的 HTTPS / 局域网 HTTP 线路。"
                )
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                if (view == null) return
                if (customView != null) {
                    callback?.onCustomViewHidden()
                    return
                }
                customView = view
                customViewCallback = callback
                originalOrientation = requestedOrientation
                binding.fullscreenContainer.addView(
                    view,
                    FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                )
                binding.fullscreenContainer.visibility = View.VISIBLE
                binding.webView.visibility = View.GONE
                updateFloatingButtonVisibility()
                enterImmersiveFullscreen()
            }

            override fun onHideCustomView() {
                exitCustomFullscreenView()
            }
        }
    }

    private fun exitCustomFullscreenView() {
        val view = customView ?: return
        binding.fullscreenContainer.removeView(view)
        binding.fullscreenContainer.visibility = View.GONE
        binding.webView.visibility = View.VISIBLE
        customView = null
        customViewCallback?.onCustomViewHidden()
        customViewCallback = null
        requestedOrientation = originalOrientation
        updateFloatingButtonVisibility()
        if (isTvDevice) binding.webView.requestFocus()
        exitImmersiveFullscreen()
    }

    private fun enterImmersiveFullscreen() {
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsetsCompat.Type.systemBars())
    }

    private fun exitImmersiveFullscreen() {
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.show(WindowInsetsCompat.Type.systemBars())
    }

    private fun applyWebFullscreen(enabled: Boolean) {
        if (isWebFullscreen == enabled) return
        isWebFullscreen = enabled
        if (enabled) {
            webFsOriginalOrientation = requestedOrientation
            if (!isTvDevice) {
                requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            }
            updateFloatingButtonVisibility()
            enterImmersiveFullscreen()
        } else {
            if (!isTvDevice) {
                requestedOrientation = webFsOriginalOrientation
            }
            updateFloatingButtonVisibility()
            exitImmersiveFullscreen()
        }
    }

    private fun setupBackNavigation() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (customView != null) {
                    exitCustomFullscreenView()
                    return
                }
                if (!isTvDevice || binding.errorOverlay.visibility == View.VISIBLE ||
                    binding.loadingOverlay.visibility == View.VISIBLE) return backFromPage()
                if (checkingBack) return
                checkingBack = true
                binding.webView.evaluateJavascript(
                    "typeof window.__cineboxTvBack === 'function' && window.__cineboxTvBack()"
                ) { handled ->
                    checkingBack = false
                    if (handled != "true" && !isFinishing && !isDestroyed) backFromPage()
                }
            }
        })
    }

    private fun backFromPage() {
        if (isWebFullscreen) {
            binding.webView.evaluateJavascript(
                "window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));",
                null
            )
            applyWebFullscreen(false)
        } else if (!isTvDevice && binding.errorOverlay.visibility == View.VISIBLE) {
            openServerSettings()
        } else if (binding.webView.canGoBack() && binding.errorOverlay.visibility != View.VISIBLE) {
            binding.webView.goBack()
        } else {
            val now = android.os.SystemClock.elapsedRealtime()
            if (lastBackPressedMs != 0L && now - lastBackPressedMs < 2000L) finish()
            else {
                lastBackPressedMs = now
                Toast.makeText(this, R.string.press_back_again, Toast.LENGTH_SHORT).show()
            }
        }
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN) {
            when (event.keyCode) {
                KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_SETTINGS -> {
                    if (event.repeatCount == 0) openServerSettings()
                    return true
                }
            }
        }
        return super.dispatchKeyEvent(event)
    }

    private fun connectBestEndpoint(forceAutoSelect: Boolean = false) {
        startupJob?.cancel()
        val config = app.configStore.load()
        val enabled = config.endpoints.filter { it.enabled && it.url.isNotBlank() }

        if (enabled.isEmpty()) {
            binding.loadingOverlay.visibility = View.GONE
            showErrorOverlay(
                title = getString(R.string.error_no_endpoint),
                detail = getString(R.string.error_no_endpoint_desc),
                showSwitchButton = false
            )
            return
        }

        if (enabled.size == 1 && !forceAutoSelect) {
            loadServerUrl(enabled.first().url)
            return
        }

        binding.errorOverlay.visibility = View.GONE
        binding.loadingOverlay.visibility = View.VISIBLE
        binding.loadingStatusText.text = "正在并发测速 ${enabled.size} 条线路，自动选择最快节点…"

        startupJob = uiScope.launch {
            val result = app.networkResilience.selectFastestEndpoint(config)
            val chosen = result.best
            if (chosen != null) {
                app.configStore.setActiveEndpoint(chosen.id)
                val diag = result.diagnostics.firstOrNull { it.endpoint.id == chosen.id }
                binding.loadingStatusText.text = "已连接：${chosen.name} (${diag?.totalMs ?: 0}ms)"
                loadServerUrl(chosen.url)
            } else {
                val fallback = config.activeEndpoint() ?: enabled.first()
                val summary = result.diagnostics.joinToString("\n") {
                    "• ${it.endpoint.name}: ${it.formatSummaryLine()}"
                }
                binding.loadingStatusText.text = "健康检查未通过，尝试直接加载 ${fallback.name}…"
                loadServerUrl(fallback.url)
                if (forceAutoSelect) {
                    showErrorOverlay(
                        title = "所有线路探活均未通过",
                        detail = "$summary\n\n请检查网络或进入服务器设置修改线路 / DoH。"
                    )
                }
            }
        }
    }

    private fun loadServerUrl(url: String) {
        val normalized = ServerConfigStore.normalizeUrl(url)
        currentLoadedUrl = normalized
        resetWebReadyState()
        binding.webView.settings.cacheMode = WebSettings.LOAD_DEFAULT
        binding.errorOverlay.visibility = View.GONE
        binding.loadingOverlay.visibility = View.VISIBLE
        binding.loadingStatusText.text = "正在加载 $normalized …"
        if (isTvDevice) binding.btnLoadingSettings.requestFocus()
        binding.webView.loadUrl(normalized)
    }

    private fun openOfflineLibrary() {
        val intent = Intent(this, OfflineLibraryActivity::class.java)
        offlineLauncher.launch(intent)
    }

    private fun loadCachedOfflineWeb() {
        val baseRaw = currentLoadedUrl ?: app.configStore.load().activeEndpoint()?.url ?: return
        val normalized = ServerConfigStore.normalizeUrl(baseRaw).trimEnd('/')
        val offlineUrl = "$normalized/offline"
        currentLoadedUrl = offlineUrl
        resetWebReadyState()
        binding.webView.settings.cacheMode = WebSettings.LOAD_CACHE_ELSE_NETWORK
        binding.errorOverlay.visibility = View.GONE
        binding.loadingOverlay.visibility = View.VISIBLE
        binding.loadingStatusText.text = "正在从本机缓存打开离线中心…"
        binding.webView.loadUrl(offlineUrl)
    }

    private fun showErrorOverlay(title: String, detail: String, showSwitchButton: Boolean = true) {
        binding.loadingOverlay.visibility = View.GONE
        binding.errorTitleText.text = title
        binding.errorDetailText.text = detail
        binding.btnErrorSwitchFastest.visibility = if (showSwitchButton) View.VISIBLE else View.GONE
        binding.errorOverlay.visibility = View.VISIBLE
        floatingFallbackJob?.cancel()
        floatingFallbackJob = null
        showFallbackFloatingButton = false
        updateFloatingButtonVisibility()
        if (isTvDevice && !currentLoadedUrl.isNullOrBlank()) binding.btnErrorRetry.requestFocus()
        else binding.btnErrorSettings.requestFocus()
    }

    fun openServerSettings() {
        runOnUiThread {
            val intent = Intent(this, ServerSettingsActivity::class.java)
            settingsLauncher.launch(intent)
        }
    }

    private fun dispatchPlayerEventToWebView(event: PlayerBridgeEvent) {
        val json = event.toJsonObject().toString()
        val js = "window.dispatchEvent(new CustomEvent('cinebox-android-player-event', { detail: $json }));"
        runOnUiThread {
            if (!isDestroyed && !isFinishing) {
                binding.webView.evaluateJavascript(js, null)
            }
        }
    }

    private fun resolveDlnaCallbackInWebView(reqId: String, resultJson: String) {
        val safeReqId = JSONObject.quote(reqId)
        val js = "if (window.__cineboxAndroidDlnaResolve) { window.__cineboxAndroidDlnaResolve($safeReqId, $resultJson); }"
        runOnUiThread {
            if (!isDestroyed && !isFinishing) {
                binding.webView.evaluateJavascript(js, null)
            }
        }
    }

    private fun dispatchUpdaterEventToWebView(eventJson: JSONObject) {
        val json = eventJson.toString()
        val js = "if (window.__cineboxAndroidUpdaterDispatch) { window.__cineboxAndroidUpdaterDispatch($json); }"
        runOnUiThread {
            if (!isDestroyed && !isFinishing) {
                binding.webView.evaluateJavascript(js, null)
            }
        }
    }

    private fun dispatchMusicEventToWebView(eventJson: JSONObject) {
        val json = eventJson.toString()
        val js = "if (window.__cineboxAndroidMusicDispatch) { window.__cineboxAndroidMusicDispatch($json); }"
        runOnUiThread {
            if (!isDestroyed && !isFinishing) {
                binding.webView.evaluateJavascript(js, null)
            }
        }
    }

    private fun resolveOfflineCallbackInWebView(reqId: String, resultJson: String) {
        val safeReqId = JSONObject.quote(reqId)
        val js = "if (window.__cineboxAndroidOfflineResolve) { window.__cineboxAndroidOfflineResolve($safeReqId, $resultJson); }"
        runOnUiThread {
            if (!isDestroyed && !isFinishing) {
                binding.webView.evaluateJavascript(js, null)
            }
        }
    }

    private fun dispatchOfflineEventToWebView(eventJson: JSONObject) {
        val json = eventJson.toString()
        val js = "if (window.__cineboxAndroidOfflineDispatch) { window.__cineboxAndroidOfflineDispatch($json); }"
        runOnUiThread {
            if (!isDestroyed && !isFinishing) {
                binding.webView.evaluateJavascript(js, null)
            }
        }
    }

    private fun buildBridgeBootstrapJs(): String {
        val tvFlag = if (isTvDevice) "true" else "false"
        val appVersion = BuildConfig.VERSION_NAME
        return """
            (function() {
              var native = window.$NATIVE_BRIDGE_NAME;
              if (!native) return;
              if (window.__CINEBOX_ANDROID__ && window.__CINEBOX_ANDROID__.dlna && window.__CINEBOX_ANDROID__.music && window.__CINEBOX_ANDROID__.offline && window.__CINEBOX_ANDROID__.updater && typeof window.__CINEBOX_ANDROID__.updater.startDownload === 'function') return;
              var pendingDlna = {};
              var dlnaSeq = 1;
              var pendingOffline = {};
              var offlineSeq = 1;
              var updaterListeners = new Set();
              var musicListeners = new Set();
              var offlineListeners = new Set();
              window.__cineboxAndroidUpdaterDispatch = function(ev) {
                if (!ev || typeof ev !== 'object') return;
                updaterListeners.forEach(function(cb) {
                  try { cb(ev); } catch (_) {}
                });
              };
              window.__cineboxAndroidMusicDispatch = function(ev) {
                if (!ev || typeof ev !== 'object') return;
                musicListeners.forEach(function(cb) {
                  try { cb(ev); } catch (_) {}
                });
              };
              window.__cineboxAndroidOfflineDispatch = function(ev) {
                if (!ev || typeof ev !== 'object') return;
                offlineListeners.forEach(function(cb) {
                  try { cb(ev); } catch (_) {}
                });
              };
              window.__cineboxAndroidDlnaResolve = function(reqId, result) {
                var cb = pendingDlna[reqId];
                if (!cb) return;
                delete pendingDlna[reqId];
                cb.resolve(result);
              };
              window.__cineboxAndroidOfflineResolve = function(reqId, result) {
                var cb = pendingOffline[reqId];
                if (!cb) return;
                delete pendingOffline[reqId];
                cb.resolve(result);
              };
              function callAndroidOffline(action, payload) {
                if (typeof native.offlineAction !== 'function') {
                  return Promise.reject(new Error('Android offline bridge unavailable'));
                }
                return new Promise(function(resolve) {
                  var reqId = 'off_' + (offlineSeq++) + '_' + Date.now();
                  pendingOffline[reqId] = { resolve: resolve };
                  try {
                    native.offlineAction(reqId, action, JSON.stringify(payload || {}));
                  } catch (e) {
                    delete pendingOffline[reqId];
                    resolve(null);
                  }
                });
              }
              function callAndroidDlna(action, payload) {
                if (typeof native.dlnaAction !== 'function') {
                  return Promise.reject(new Error('Android DLNA bridge unavailable'));
                }
                return new Promise(function(resolve) {
                  var reqId = 'dlna_' + (dlnaSeq++) + '_' + Date.now();
                  pendingDlna[reqId] = { resolve: resolve };
                  try {
                    native.dlnaAction(reqId, action, JSON.stringify(payload || {}));
                  } catch (e) {
                    delete pendingDlna[reqId];
                    resolve(null);
                  }
                });
              }
              var bridge = {
                version: '$appVersion',
                platform: 'android',
                isTv: $tvFlag,
                getLocalProxyBaseUrl: function() {
                  return String(native.getLocalProxyBaseUrl() || '');
                },
                registerStreamRule: function(payloadJson) {
                  var json = typeof payloadJson === 'string' ? payloadJson : JSON.stringify(payloadJson || {});
                  return String(native.registerStreamRule(json) || '');
                },
                playNative: function(payloadJson) {
                  var json = typeof payloadJson === 'string' ? payloadJson : JSON.stringify(payloadJson || {});
                  native.playNative(json);
                },
                openServerSettings: function() {
                  native.openServerSettings();
                },
                notifyWebReady: function() {
                  if (typeof native.notifyWebReady === 'function') {
                    native.notifyWebReady();
                  }
                },
                openExternalUrl: function(url) {
                  if (typeof native.openExternalUrl === 'function') {
                    return Promise.resolve(Boolean(native.openExternalUrl(String(url || ''))));
                  }
                  return Promise.resolve(false);
                },
                setWebFullscreen: function(enabled) {
                  if (typeof native.setWebFullscreen === 'function') {
                    native.setWebFullscreen(Boolean(enabled));
                  }
                },
                getSystemBrightness: function() {
                  if (typeof native.getSystemBrightness === 'function') {
                    return Promise.resolve(Number(native.getSystemBrightness()));
                  }
                  return Promise.resolve(0.5);
                },
                setSystemBrightness: function(val01) {
                  if (typeof native.setSystemBrightness === 'function') {
                    var clamped = Math.max(0.02, Math.min(1, Number(val01)));
                    native.setSystemBrightness(isFinite(clamped) ? clamped : 0.5);
                    return Promise.resolve(clamped);
                  }
                  return Promise.resolve(0.5);
                },
                getSystemVolume: function() {
                  if (typeof native.getSystemVolume === 'function') {
                    return Promise.resolve(Number(native.getSystemVolume()));
                  }
                  return Promise.resolve(0.5);
                },
                setSystemVolume: function(val01) {
                  if (typeof native.setSystemVolume === 'function') {
                    var clamped = Math.max(0, Math.min(1, Number(val01)));
                    native.setSystemVolume(isFinite(clamped) ? clamped : 0.5);
                    return Promise.resolve(clamped);
                  }
                  return Promise.resolve(0.5);
                },
                updater: {
                  startDownload: function(opts) {
                    var o = opts || {};
                    if (typeof native.updaterStartDownload === 'function') {
                      native.updaterStartDownload(String(o.url || ''), String(o.fileName || ''));
                      return Promise.resolve(true);
                    }
                    return Promise.resolve(false);
                  },
                  cancelDownload: function() {
                    if (typeof native.updaterCancelDownload === 'function') {
                      native.updaterCancelDownload();
                    }
                    return Promise.resolve(true);
                  },
                  installDownloaded: function() {
                    if (typeof native.updaterInstallDownloaded === 'function') {
                      return Promise.resolve(Boolean(native.updaterInstallDownloaded()));
                    }
                    return Promise.resolve(false);
                  },
                  onEvent: function(cb) {
                    if (typeof cb !== 'function') return function() {};
                    updaterListeners.add(cb);
                    return function() { updaterListeners.delete(cb); };
                  }
                },
                dlna: {
                  discover: function(timeoutMs) {
                    return callAndroidDlna('discover', { timeoutMs: Number(timeoutMs) || 3000 });
                  },
                  cast: function(payload) {
                    var obj = typeof payload === 'string' ? JSON.parse(payload) : (payload || {});
                    return callAndroidDlna('cast', obj);
                  },
                  play: function(deviceId) {
                    return callAndroidDlna('play', { deviceId: String(deviceId || '') });
                  },
                  pause: function(deviceId) {
                    return callAndroidDlna('pause', { deviceId: String(deviceId || '') });
                  },
                  stop: function(deviceId) {
                    return callAndroidDlna('stop', { deviceId: String(deviceId || '') });
                  },
                  seek: function(deviceId, positionSec) {
                    return callAndroidDlna('seek', { deviceId: String(deviceId || ''), positionSec: Number(positionSec) || 0 });
                  },
                  setVolume: function(deviceId, volume) {
                    return callAndroidDlna('setVolume', { deviceId: String(deviceId || ''), volume: Number(volume) || 0 });
                  },
                  getState: function(deviceId) {
                    return callAndroidDlna('getState', { deviceId: String(deviceId || '') });
                  }
                },
                music: {
                  load: function(payload) {
                    if (typeof native.musicAction !== 'function') return Promise.resolve(false);
                    var json = typeof payload === 'string' ? payload : JSON.stringify(payload || {});
                    native.musicAction('load', json);
                    return Promise.resolve(true);
                  },
                  play: function() {
                    if (typeof native.musicAction === 'function') native.musicAction('play', '{}');
                    return Promise.resolve(true);
                  },
                  pause: function() {
                    if (typeof native.musicAction === 'function') native.musicAction('pause', '{}');
                    return Promise.resolve(true);
                  },
                  stop: function() {
                    if (typeof native.musicAction === 'function') native.musicAction('stop', '{}');
                    return Promise.resolve(true);
                  },
                  seek: function(sec) {
                    if (typeof native.musicAction === 'function') {
                      native.musicAction('seek', JSON.stringify({ sec: Number(sec) || 0 }));
                    }
                    return Promise.resolve(true);
                  },
                  setVolume: function(vol01, muted) {
                    if (typeof native.musicAction === 'function') {
                      var clamped = Math.max(0, Math.min(1, Number(vol01)));
                      native.musicAction('setVolume', JSON.stringify({
                        vol01: isFinite(clamped) ? clamped : 0.85,
                        muted: Boolean(muted)
                      }));
                    }
                    return Promise.resolve(true);
                  },
                  setDsp: function(payload) {
                    if (typeof native.musicAction === 'function') {
                      var json = typeof payload === 'string' ? payload : JSON.stringify(payload || {});
                      native.musicAction('setDsp', json);
                    }
                    return Promise.resolve(true);
                  },
                  onEvent: function(cb) {
                    if (typeof cb !== 'function') return function() {};
                    musicListeners.add(cb);
                    return function() { musicListeners.delete(cb); };
                  }
                },
                offline: {
                  download: function(req) {
                    return callAndroidOffline('download', req || {});
                  },
                  cancel: function(id) {
                    return callAndroidOffline('cancel', { id: String(id || '') });
                  },
                  remove: function(id) {
                    return callAndroidOffline('remove', { id: String(id || '') });
                  },
                  get: function(id) {
                    return callAndroidOffline('get', { id: String(id || '') });
                  },
                  list: function(kind) {
                    return callAndroidOffline('list', { kind: kind ? String(kind) : '' });
                  },
                  clearKind: function(kind) {
                    return callAndroidOffline('clearKind', { kind: String(kind || '') });
                  },
                  getUsage: function() {
                    return callAndroidOffline('getUsage', {});
                  },
                  setCacheLimit: function(kind, maxBytes) {
                    return callAndroidOffline('setCacheLimit', { kind: String(kind || ''), maxBytes: Number(maxBytes) || 0 });
                  },
                  onEvent: function(cb) {
                    if (typeof cb !== 'function') return function() {};
                    offlineListeners.add(cb);
                    return function() { offlineListeners.delete(cb); };
                  }
                }
              };
              try {
                Object.defineProperty(window, '__CINEBOX_ANDROID__', {
                  value: bridge,
                  writable: false,
                  configurable: true,
                  enumerable: true
                });
              } catch (e) {
                window.__CINEBOX_ANDROID__ = bridge;
              }
              if (window.__CINEBOX_WEB_READY__ && typeof bridge.notifyWebReady === 'function') {
                bridge.notifyWebReady();
              }
            })();
        """.trimIndent()
    }

    /**
     * Exposed to WebView as window.__CINEBOX_ANDROID_NATIVE__ and wrapped into
     * window.__CINEBOX_ANDROID__ matching the shared CineBox contract 100%.
     */
    inner class CineBoxJsBridge {

        @JavascriptInterface
        fun getVersion(): String = BuildConfig.VERSION_NAME

        @JavascriptInterface
        fun getPlatform(): String = "android"

        @JavascriptInterface
        fun isTv(): Boolean = isTvDevice

        @JavascriptInterface
        fun getLocalProxyBaseUrl(): String = app.localStreamProxy.getBaseUrl()

        @JavascriptInterface
        fun registerStreamRule(payloadJson: String?): String {
            if (payloadJson.isNullOrBlank()) return ""
            return try {
                val obj = JSONObject(payloadJson)
                val url = obj.optString("url", "").trim()
                if (url.isEmpty()) return ""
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
                app.localStreamProxy.registerRule(url, headers)
            } catch (_: Exception) {
                ""
            }
        }

        @JavascriptInterface
        fun playNative(payloadJson: String?) {
            if (payloadJson.isNullOrBlank()) return
            NativeMusicService.dispatchCommand(this@MainActivity, NativeMusicService.ACTION_PAUSE)
            runOnUiThread {
                val intent = Intent(this@MainActivity, NativePlayerActivity::class.java).apply {
                    putExtra(NativePlayerActivity.EXTRA_PAYLOAD_JSON, payloadJson)
                }
                startActivity(intent)
            }
        }

        @JavascriptInterface
        fun musicAction(action: String?, payloadJson: String?) {
            val act = action ?: return
            val safeJson = payloadJson ?: "{}"
            when (act) {
                "load" -> NativeMusicService.dispatchCommand(
                    this@MainActivity,
                    NativeMusicService.ACTION_LOAD,
                ) {
                    putExtra(NativeMusicService.EXTRA_PAYLOAD_JSON, safeJson)
                }
                "play" -> NativeMusicService.dispatchCommand(
                    this@MainActivity,
                    NativeMusicService.ACTION_PLAY,
                )
                "pause" -> NativeMusicService.dispatchCommand(
                    this@MainActivity,
                    NativeMusicService.ACTION_PAUSE,
                )
                "stop" -> NativeMusicService.dispatchCommand(
                    this@MainActivity,
                    NativeMusicService.ACTION_STOP,
                )
                "seek" -> {
                    val sec = try { JSONObject(safeJson).optDouble("sec", 0.0) } catch (_: Exception) { 0.0 }
                    NativeMusicService.dispatchCommand(
                        this@MainActivity,
                        NativeMusicService.ACTION_SEEK,
                    ) {
                        putExtra(NativeMusicService.EXTRA_SEEK_SEC, sec)
                    }
                }
                "setVolume" -> {
                    val obj = try { JSONObject(safeJson) } catch (_: Exception) { JSONObject() }
                    val vol = obj.optDouble("vol01", 0.85).toFloat()
                    val muted = obj.optBoolean("muted", false)
                    NativeMusicService.dispatchCommand(
                        this@MainActivity,
                        NativeMusicService.ACTION_SET_VOLUME,
                    ) {
                        putExtra(NativeMusicService.EXTRA_VOLUME, vol)
                        putExtra(NativeMusicService.EXTRA_MUTED, muted)
                    }
                }
                "setDsp" -> NativeMusicService.dispatchCommand(
                    this@MainActivity,
                    NativeMusicService.ACTION_SET_DSP,
                ) {
                    putExtra(NativeMusicService.EXTRA_PAYLOAD_JSON, safeJson)
                }
            }
        }

        @JavascriptInterface
        fun openServerSettings() {
            this@MainActivity.openServerSettings()
        }

        @JavascriptInterface
        fun notifyWebReady() {
            runOnUiThread {
                this@MainActivity.markWebAppReady()
            }
        }

        @JavascriptInterface
        fun setWebFullscreen(enabled: Boolean) {
            runOnUiThread {
                this@MainActivity.applyWebFullscreen(enabled)
            }
        }

        @JavascriptInterface
        fun getSystemBrightness(): Float {
            val current = window.attributes.screenBrightness
            if (current in 0f..1f) return current
            return try {
                val sys = Settings.System.getInt(contentResolver, Settings.System.SCREEN_BRIGHTNESS, 128)
                (sys / 255f).coerceIn(0.05f, 1.0f)
            } catch (_: Exception) {
                0.5f
            }
        }

        @JavascriptInterface
        fun setSystemBrightness(val01: Float) {
            val clamped = if (val01.isFinite()) val01.coerceIn(0.02f, 1.0f) else 0.5f
            runOnUiThread {
                val lp = window.attributes
                lp.screenBrightness = clamped
                window.attributes = lp
            }
        }

        @JavascriptInterface
        fun getSystemVolume(): Float {
            return try {
                val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
                val maxVol = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
                val curVol = am.getStreamVolume(AudioManager.STREAM_MUSIC)
                (curVol.toFloat() / maxVol.toFloat()).coerceIn(0f, 1f)
            } catch (_: Exception) {
                0.5f
            }
        }

        @JavascriptInterface
        fun setSystemVolume(val01: Float) {
            val clamped = if (val01.isFinite()) val01.coerceIn(0f, 1f) else 0.5f
            runOnUiThread {
                try {
                    val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
                    val maxVol = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
                    val target = Math.round(clamped * maxVol).coerceIn(0, maxVol)
                    am.setStreamVolume(AudioManager.STREAM_MUSIC, target, 0)
                } catch (_: Exception) {
                    // ignore
                }
            }
        }

        @JavascriptInterface
        fun openExternalUrl(url: String?): Boolean {
            if (url.isNullOrBlank()) return false
            return appUpdater.openExternalUrl(url)
        }

        @JavascriptInterface
        fun updaterStartDownload(url: String?, fileName: String?) {
            if (url.isNullOrBlank()) return
            appUpdater.startDownload(url, fileName)
        }

        @JavascriptInterface
        fun updaterCancelDownload() {
            appUpdater.cancelDownload()
        }

        @JavascriptInterface
        fun updaterInstallDownloaded(): Boolean {
            return appUpdater.installDownloadedApk()
        }

        @JavascriptInterface
        fun dlnaAction(reqId: String?, action: String?, payloadJson: String?) {
            val safeReqId = reqId ?: return
            val safeAction = action ?: return
            uiScope.launch(Dispatchers.IO) {
                val obj = try {
                    if (payloadJson.isNullOrBlank()) JSONObject() else JSONObject(payloadJson)
                } catch (_: Exception) {
                    JSONObject()
                }
                val manager = app.dlnaCastManager
                val resultJson: String = try {
                    when (safeAction) {
                        "discover" -> {
                            val timeoutMs = obj.optInt("timeoutMs", 3000)
                            val devices = manager.discover(timeoutMs)
                            JSONObject().apply {
                                put("ok", true)
                                put("devices", DlnaCastManager.devicesToJsonArray(devices))
                            }.toString()
                        }
                        "cast" -> {
                            val deviceId = obj.optString("deviceId", "")
                            val url = obj.optString("url", "")
                            val title = obj.optString("title", "")
                            val positionSec = obj.optDouble("positionSec", 0.0)
                            val forceProxy = obj.optBoolean("forceProxy", false)
                            val headers = linkedMapOf<String, String>()
                            val hObj = obj.optJSONObject("headers")
                            if (hObj != null) {
                                val keys = hObj.keys()
                                while (keys.hasNext()) {
                                    val k = keys.next()
                                    val v = hObj.optString(k, "")
                                    if (k.isNotBlank() && v.isNotBlank()) headers[k] = v
                                }
                            }
                            manager.cast(deviceId, url, headers, title, positionSec, forceProxy).toString()
                        }
                        "play" -> manager.play(obj.optString("deviceId", "")).toString()
                        "pause" -> manager.pause(obj.optString("deviceId", "")).toString()
                        "stop" -> manager.stop(obj.optString("deviceId", "")).toString()
                        "seek" -> manager.seek(obj.optString("deviceId", ""), obj.optInt("positionSec", 0)).toString()
                        "setVolume" -> manager.setVolume(obj.optString("deviceId", ""), obj.optInt("volume", 50)).toString()
                        "getState" -> manager.getState(obj.optString("deviceId", ""))?.toString() ?: "null"
                        else -> "null"
                    }
                } catch (e: Exception) {
                    JSONObject().apply {
                        put("ok", false)
                        put("error", e.message ?: "DLNA 操作异常")
                    }.toString()
                }
                resolveDlnaCallbackInWebView(safeReqId, resultJson)
            }
        }

        @JavascriptInterface
        fun offlineAction(reqId: String?, action: String?, payloadJson: String?) {
            val safeReqId = reqId ?: return
            val safeAction = action ?: return
            uiScope.launch(Dispatchers.IO) {
                val obj = try {
                    if (payloadJson.isNullOrBlank()) JSONObject() else JSONObject(payloadJson)
                } catch (_: Exception) {
                    JSONObject()
                }
                val manager = app.offlineMediaManager
                val resultJson: String = try {
                    when (safeAction) {
                        "download" -> {
                            val headers = linkedMapOf<String, String>()
                            val hObj = obj.optJSONObject("headers")
                            if (hObj != null) {
                                val keys = hObj.keys()
                                while (keys.hasNext()) {
                                    val k = keys.next()
                                    val v = hObj.optString(k, "")
                                    if (k.isNotBlank() && v.isNotBlank()) headers[k] = v
                                }
                            }
                            manager.downloadBlocking(
                                rawId = obj.optString("id", ""),
                                kind = obj.optString("kind", "music"),
                                url = obj.optString("url", ""),
                                headers = headers,
                                fileName = obj.optString("fileName", "").takeIf { it.isNotEmpty() },
                                mimeType = obj.optString("mimeType", "").takeIf { it.isNotEmpty() },
                                metaJson = obj.optJSONObject("meta")?.toString(),
                            ).toString()
                        }
                        "cancel" -> manager.cancel(obj.optString("id", "")).toString()
                        "remove" -> manager.remove(obj.optString("id", "")).toString()
                        "get" -> manager.get(obj.optString("id", ""))?.toString() ?: "null"
                        "list" -> manager.list(obj.optString("kind", "").takeIf { it.isNotEmpty() }).toString()
                        "clearKind" -> manager.clearKind(obj.optString("kind", "")).toString()
                        "getUsage" -> manager.getUsage().toString()
                        "setCacheLimit" -> manager.setCacheLimit(
                            obj.optString("kind", ""),
                            obj.optLong("maxBytes", 0L),
                        ).toString()
                        else -> "null"
                    }
                } catch (e: Exception) {
                    JSONObject().apply {
                        put("ok", false)
                        put("error", e.message ?: "离线存储操作异常")
                    }.toString()
                }
                resolveOfflineCallbackInWebView(safeReqId, resultJson)
            }
        }
    }

    companion object {
        private const val NATIVE_BRIDGE_NAME = "__CINEBOX_ANDROID_NATIVE__"
        private const val ACTION_OPEN_SERVER_SETTINGS = "com.cinebox.shell.ACTION_OPEN_SERVER_SETTINGS"

        private val TV_FOCUS_HELPER_JS = """
            (function() {
              if (document.documentElement.dataset.cineboxTv || document.getElementById('cinebox-tv-focus-style')) return;
              var style = document.createElement('style');
              style.id = 'cinebox-tv-focus-style';
              style.textContent = 'a:focus,button:focus,[tabindex]:focus,input:focus,select:focus{outline:3px solid #60A5FA !important;outline-offset:2px !important;border-radius:6px;}';
              (document.head || document.documentElement).appendChild(style);
            })();
        """.trimIndent()
    }
}
