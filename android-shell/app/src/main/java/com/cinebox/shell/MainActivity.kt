package com.cinebox.shell

import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.ActivityInfo
import android.graphics.Bitmap
import android.graphics.Color
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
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
    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null
    private var originalOrientation: Int = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    private var isWebFullscreen: Boolean = false
    private var webFsOriginalOrientation: Int = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED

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

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        isTvDevice = DeviceUtils.isAndroidTv(this)
        configureWindowAppearance()
        setupUiControls()
        setupWebView()
        setupBackNavigation()

        PlayerEventBus.setListener { event ->
            dispatchPlayerEventToWebView(event)
        }

        connectBestEndpoint()
    }

    override fun onDestroy() {
        PlayerEventBus.setListener(null)
        startupJob?.cancel()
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
        binding.floatingSettingsBtn.setOnClickListener { openServerSettings() }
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
        settings.userAgentString = "$baseUa CineBoxAndroidShell/1.0.0$tvTag"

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
                view?.evaluateJavascript(bootstrapJs, null)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                view?.evaluateJavascript(bootstrapJs, null)
                if (isTvDevice) {
                    view?.evaluateJavascript(TV_FOCUS_HELPER_JS, null)
                }
                binding.loadingOverlay.visibility = View.GONE
                binding.errorOverlay.visibility = View.GONE
                binding.floatingSettingsBtn.visibility = View.VISIBLE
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
                binding.floatingSettingsBtn.visibility = View.GONE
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
        binding.floatingSettingsBtn.visibility = View.VISIBLE
        customView = null
        customViewCallback?.onCustomViewHidden()
        customViewCallback = null
        requestedOrientation = originalOrientation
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
            binding.floatingSettingsBtn.visibility = View.GONE
            enterImmersiveFullscreen()
        } else {
            if (!isTvDevice) {
                requestedOrientation = webFsOriginalOrientation
            }
            binding.floatingSettingsBtn.visibility = View.VISIBLE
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
                if (isWebFullscreen) {
                    binding.webView.evaluateJavascript(
                        "window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));",
                        null
                    )
                    applyWebFullscreen(false)
                    return
                }
                if (binding.errorOverlay.visibility == View.VISIBLE) {
                    openServerSettings()
                    return
                }
                if (binding.webView.canGoBack()) {
                    binding.webView.goBack()
                    return
                }
                val now = System.currentTimeMillis()
                if (now - lastBackPressedMs < 2000L) {
                    finish()
                } else {
                    lastBackPressedMs = now
                    Toast.makeText(this@MainActivity, R.string.press_back_again, Toast.LENGTH_SHORT).show()
                }
            }
        })
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN) {
            when (event.keyCode) {
                KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_SETTINGS -> {
                    openServerSettings()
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
        binding.errorOverlay.visibility = View.GONE
        binding.loadingOverlay.visibility = View.VISIBLE
        binding.loadingStatusText.text = "正在加载 $normalized …"
        binding.webView.loadUrl(normalized)
    }

    private fun showErrorOverlay(title: String, detail: String, showSwitchButton: Boolean = true) {
        binding.loadingOverlay.visibility = View.GONE
        binding.errorTitleText.text = title
        binding.errorDetailText.text = detail
        binding.btnErrorSwitchFastest.visibility = if (showSwitchButton) View.VISIBLE else View.GONE
        binding.errorOverlay.visibility = View.VISIBLE
        binding.floatingSettingsBtn.visibility = View.GONE
        binding.btnErrorSettings.requestFocus()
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

    private fun buildBridgeBootstrapJs(): String {
        val tvFlag = if (isTvDevice) "true" else "false"
        return """
            (function() {
              var native = window.$NATIVE_BRIDGE_NAME;
              if (!native) return;
              if (window.__CINEBOX_ANDROID__ && window.__CINEBOX_ANDROID__.version === '1.0.0') return;
              var bridge = {
                version: '1.0.0',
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
                setWebFullscreen: function(enabled) {
                  if (typeof native.setWebFullscreen === 'function') {
                    native.setWebFullscreen(Boolean(enabled));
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
            })();
        """.trimIndent()
    }

    /**
     * Exposed to WebView as window.__CINEBOX_ANDROID_NATIVE__ and wrapped into
     * window.__CINEBOX_ANDROID__ matching the shared CineBox contract 100%.
     */
    inner class CineBoxJsBridge {

        @JavascriptInterface
        fun getVersion(): String = "1.0.0"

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
            runOnUiThread {
                val intent = Intent(this@MainActivity, NativePlayerActivity::class.java).apply {
                    putExtra(NativePlayerActivity.EXTRA_PAYLOAD_JSON, payloadJson)
                }
                startActivity(intent)
            }
        }

        @JavascriptInterface
        fun openServerSettings() {
            this@MainActivity.openServerSettings()
        }

        @JavascriptInterface
        fun setWebFullscreen(enabled: Boolean) {
            runOnUiThread {
                this@MainActivity.applyWebFullscreen(enabled)
            }
        }
    }

    companion object {
        private const val NATIVE_BRIDGE_NAME = "__CINEBOX_ANDROID_NATIVE__"

        private val TV_FOCUS_HELPER_JS = """
            (function() {
              if (document.getElementById('cinebox-tv-focus-style')) return;
              var style = document.createElement('style');
              style.id = 'cinebox-tv-focus-style';
              style.textContent = 'a:focus,button:focus,[tabindex]:focus,input:focus,select:focus{outline:3px solid #60A5FA !important;outline-offset:2px !important;border-radius:6px;}';
              (document.head || document.documentElement).appendChild(style);
            })();
        """.trimIndent()
    }
}
