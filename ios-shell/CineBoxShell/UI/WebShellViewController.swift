import SwiftUI
import UIKit
import WebKit

@MainActor
final class WebShellViewController: UIViewController {
    private static let bridgeHandlerName = "cineboxIos"
    private static let playerEventName = "cinebox-ios-player-event"

    private let configStore: ServerConfigStore
    private let networkResilience: NetworkResilience
    private let localStreamProxy: LocalStreamProxy

    private var webView: WKWebView!
    private var currentLoadedUrl: String?
    private var startupTask: Task<Void, Never>?

    // Overlays & Controls
    private let loadingOverlay = UIView()
    private let loadingSpinner = UIActivityIndicatorView(style: .large)
    private let loadingLabel = UILabel()
    private let loadingSettingsButton = UIButton(type: .system)

    private let errorOverlay = UIView()
    private let errorTitleLabel = UILabel()
    private let errorDetailLabel = UILabel()
    private let errorRetryButton = UIButton(type: .system)
    private let errorFastestButton = UIButton(type: .system)
    private let errorSettingsButton = UIButton(type: .system)

    private let floatingSettingsButton = UIButton(type: .system)
    private var isWebFullscreen = false

    init(
        configStore: ServerConfigStore,
        networkResilience: NetworkResilience,
        localStreamProxy: LocalStreamProxy
    ) {
        self.configStore = configStore
        self.networkResilience = networkResilience
        self.localStreamProxy = localStreamProxy
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }
    override var prefersStatusBarHidden: Bool { isWebFullscreen }
    override var prefersHomeIndicatorAutoHidden: Bool { isWebFullscreen }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        OrientationController.shared.currentMask
    }

    private func applyWebFullscreen(_ enabled: Bool) {
        isWebFullscreen = enabled
        floatingSettingsButton.isHidden = enabled || !loadingOverlay.isHidden || !errorOverlay.isHidden
        setNeedsStatusBarAppearanceUpdate()
        setNeedsUpdateOfHomeIndicatorAutoHidden()
        OrientationController.shared.setWebLandscape(enabled, in: view.window?.windowScene)
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.043, green: 0.051, blue: 0.071, alpha: 1)

        setupWebView()
        setupOverlays()
        setupFloatingButton()

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleWillEnterForeground),
            name: UIApplication.willEnterForegroundNotification,
            object: nil
        )

        connectBestEndpoint()
    }

    deinit {
        startupTask?.cancel()
        NotificationCenter.default.removeObserver(self)
    }

    @objc private func handleWillEnterForeground() {
        localStreamProxy.ensureRunning()
        syncProxyBaseUrlToWebView()
    }

    // MARK: - WKWebView Setup

    private func setupWebView() {
        let contentController = WKUserContentController()
        let bridgeScript = WKUserScript(
            source: buildBridgeBootstrapJs(),
            injectionTime: .atDocumentStart,
            forMainFrameOnly: false
        )
        contentController.addUserScript(bridgeScript)
        contentController.addScriptMessageHandler(self, contentWorld: .page, name: Self.bridgeHandlerName)

        let config = WKWebViewConfiguration()
        config.userContentController = contentController
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        config.allowsPictureInPictureMediaPlayback = true
        config.allowsAirPlayForMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.defaultWebpagePreferences.allowsContentJavaScript = true

        let wv = WKWebView(frame: .zero, configuration: config)
        wv.isOpaque = false
        wv.backgroundColor = UIColor(red: 0.043, green: 0.051, blue: 0.071, alpha: 1)
        wv.scrollView.backgroundColor = UIColor(red: 0.043, green: 0.051, blue: 0.071, alpha: 1)
        wv.scrollView.contentInsetAdjustmentBehavior = .automatic
        wv.allowsBackForwardNavigationGestures = true
        wv.navigationDelegate = self
        wv.uiDelegate = self
        wv.customUserAgent = nil
        wv.translatesAutoresizingMaskIntoConstraints = false

        // Append CineBoxIosShell marker while preserving Safari's native UA
        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        let padTag = isPad ? " CineBoxPad/1.0" : ""
        wv.evaluateJavaScript("navigator.userAgent") { [weak wv] result, _ in
            if let baseUa = result as? String, !baseUa.isEmpty, !baseUa.contains("CineBoxIosShell") {
                wv?.customUserAgent = "\(baseUa) CineBoxIosShell/1.0.0\(padTag)"
            }
        }

        view.addSubview(wv)
        NSLayoutConstraint.activate([
            wv.topAnchor.constraint(equalTo: view.topAnchor),
            wv.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            wv.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            wv.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        self.webView = wv
    }

    private func buildBridgeBootstrapJs() -> String {
        let isPadFlag = UIDevice.current.userInterfaceIdiom == .pad ? "true" : "false"
        let hasKsPlayer = ShellEngineKind.isKSPlayerAvailable ? "true" : "false"
        let proxyBase = localStreamProxy.getBaseUrl()
        return """
        (function() {
          if (window.__CINEBOX_IOS__ && typeof window.__CINEBOX_IOS__.setWebFullscreen === 'function') {
            window.__CINEBOX_IOS__.localProxyBaseUrl = '\(proxyBase)';
            return;
          }
          function callNative(action, payload) {
            var handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.\(Self.bridgeHandlerName);
            if (!handler || typeof handler.postMessage !== 'function') {
              return Promise.reject(new Error('CineBox iOS native handler unavailable'));
            }
            return handler.postMessage({ action: action, payload: payload || {} });
          }
          var bridge = {
            version: '1.0.0',
            platform: 'ios',
            isPad: \(isPadFlag),
            hasKsPlayer: \(hasKsPlayer),
            localProxyBaseUrl: '\(proxyBase)',
            getLocalProxyBaseUrl: function() {
              return String(bridge.localProxyBaseUrl || '');
            },
            registerStreamRule: function(payload) {
              var obj = typeof payload === 'string' ? JSON.parse(payload) : (payload || {});
              return callNative('registerStreamRule', obj).then(function(res) {
                if (typeof res === 'string') {
                  return { ok: Boolean(res), proxyUrl: res || undefined };
                }
                return res || { ok: false };
              });
            },
            playNative: function(payload) {
              var obj = typeof payload === 'string' ? JSON.parse(payload) : (payload || {});
              return callNative('playNative', obj);
            },
            openExternalPlayer: function(payload) {
              var obj = typeof payload === 'string' ? JSON.parse(payload) : (payload || {});
              return callNative('openExternalPlayer', obj);
            },
            openServerSettings: function() {
              return callNative('openServerSettings', {});
            },
            setWebFullscreen: function(enabled) {
              return callNative('setWebFullscreen', { enabled: Boolean(enabled) });
            }
          };
          try {
            Object.defineProperty(window, '__CINEBOX_IOS__', {
              value: bridge,
              writable: false,
              configurable: true,
              enumerable: true
            });
          } catch (e) {
            window.__CINEBOX_IOS__ = bridge;
          }
        })();
        """
    }

    private func syncProxyBaseUrlToWebView() {
        let proxyBase = localStreamProxy.getBaseUrl()
        let js = "if (window.__CINEBOX_IOS__) { window.__CINEBOX_IOS__.localProxyBaseUrl = '\(proxyBase)'; }"
        webView?.evaluateJavaScript(js, completionHandler: nil)
    }

    private func dispatchPlayerEventToWebView(_ event: PlayerBridgeEvent) {
        let json = event.toJsonString()
        let js = "window.dispatchEvent(new CustomEvent('\(Self.playerEventName)', { detail: \(json) }));"
        webView?.evaluateJavaScript(js, completionHandler: nil)
    }

    // MARK: - Overlays & Floating Settings

    private func setupOverlays() {
        let darkBg = UIColor(red: 0.043, green: 0.051, blue: 0.071, alpha: 0.96)

        // Loading overlay
        loadingOverlay.backgroundColor = darkBg
        loadingOverlay.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(loadingOverlay)

        loadingSpinner.color = UIColor(red: 0.984, green: 0.749, blue: 0.141, alpha: 1)
        loadingSpinner.startAnimating()
        loadingSpinner.translatesAutoresizingMaskIntoConstraints = false

        loadingLabel.text = "正在连接 CineBox 服务器…"
        loadingLabel.font = .systemFont(ofSize: 14, weight: .medium)
        loadingLabel.textColor = UIColor.white.withAlphaComponent(0.85)
        loadingLabel.textAlignment = .center
        loadingLabel.numberOfLines = 0
        loadingLabel.translatesAutoresizingMaskIntoConstraints = false

        configureSecondaryButton(loadingSettingsButton, title: "服务器设置", action: #selector(handleOpenSettings))

        let loadStack = UIStackView(arrangedSubviews: [loadingSpinner, loadingLabel, loadingSettingsButton])
        loadStack.axis = .vertical
        loadStack.alignment = .center
        loadStack.spacing = 16
        loadStack.translatesAutoresizingMaskIntoConstraints = false
        loadingOverlay.addSubview(loadStack)

        // Error overlay
        errorOverlay.backgroundColor = darkBg
        errorOverlay.isHidden = true
        errorOverlay.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(errorOverlay)

        errorTitleLabel.font = .systemFont(ofSize: 18, weight: .bold)
        errorTitleLabel.textColor = .white
        errorTitleLabel.textAlignment = .center
        errorTitleLabel.numberOfLines = 0

        errorDetailLabel.font = .systemFont(ofSize: 13)
        errorDetailLabel.textColor = UIColor.white.withAlphaComponent(0.7)
        errorDetailLabel.textAlignment = .center
        errorDetailLabel.numberOfLines = 0

        configurePrimaryButton(errorSettingsButton, title: "服务器设置", action: #selector(handleOpenSettings))
        configureSecondaryButton(errorFastestButton, title: "自动切最快线路", action: #selector(handleSwitchFastest))
        configureSecondaryButton(errorRetryButton, title: "重试", action: #selector(handleRetryLoad))

        let btnRow = UIStackView(arrangedSubviews: [errorSettingsButton, errorFastestButton, errorRetryButton])
        btnRow.axis = .horizontal
        btnRow.spacing = 10
        btnRow.alignment = .center

        let errStack = UIStackView(arrangedSubviews: [errorTitleLabel, errorDetailLabel, btnRow])
        errStack.axis = .vertical
        errStack.alignment = .center
        errStack.spacing = 14
        errStack.translatesAutoresizingMaskIntoConstraints = false
        errorOverlay.addSubview(errStack)

        NSLayoutConstraint.activate([
            loadingOverlay.topAnchor.constraint(equalTo: view.topAnchor),
            loadingOverlay.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            loadingOverlay.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            loadingOverlay.trailingAnchor.constraint(equalTo: view.trailingAnchor),

            loadStack.centerXAnchor.constraint(equalTo: loadingOverlay.centerXAnchor),
            loadStack.centerYAnchor.constraint(equalTo: loadingOverlay.centerYAnchor),
            loadStack.leadingAnchor.constraint(greaterThanOrEqualTo: loadingOverlay.leadingAnchor, constant: 28),
            loadStack.trailingAnchor.constraint(lessThanOrEqualTo: loadingOverlay.trailingAnchor, constant: -28),

            errorOverlay.topAnchor.constraint(equalTo: view.topAnchor),
            errorOverlay.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            errorOverlay.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            errorOverlay.trailingAnchor.constraint(equalTo: view.trailingAnchor),

            errStack.centerXAnchor.constraint(equalTo: errorOverlay.centerXAnchor),
            errStack.centerYAnchor.constraint(equalTo: errorOverlay.centerYAnchor),
            errStack.leadingAnchor.constraint(greaterThanOrEqualTo: errorOverlay.leadingAnchor, constant: 28),
            errStack.trailingAnchor.constraint(lessThanOrEqualTo: errorOverlay.trailingAnchor, constant: -28),
        ])
    }

    private func setupFloatingButton() {
        var cfg = UIButton.Configuration.filled()
        cfg.title = "线路"
        cfg.image = UIImage(systemName: "server.rack")
        cfg.imagePadding = 4
        cfg.baseBackgroundColor = UIColor(red: 0.08, green: 0.095, blue: 0.13, alpha: 0.85)
        cfg.baseForegroundColor = UIColor.white.withAlphaComponent(0.88)
        cfg.cornerStyle = .capsule
        cfg.contentInsets = NSDirectionalEdgeInsets(top: 6, leading: 10, bottom: 6, trailing: 10)
        cfg.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { incoming in
            var out = incoming
            out.font = .systemFont(ofSize: 11, weight: .semibold)
            return out
        }
        floatingSettingsButton.configuration = cfg
        floatingSettingsButton.layer.borderWidth = 1
        floatingSettingsButton.layer.borderColor = UIColor.white.withAlphaComponent(0.14).cgColor
        floatingSettingsButton.layer.cornerRadius = 15
        floatingSettingsButton.clipsToBounds = true
        floatingSettingsButton.isHidden = true
        floatingSettingsButton.addTarget(self, action: #selector(handleOpenSettings), for: .touchUpInside)
        floatingSettingsButton.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(floatingSettingsButton)

        NSLayoutConstraint.activate([
            floatingSettingsButton.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 6),
            floatingSettingsButton.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -10),
            floatingSettingsButton.heightAnchor.constraint(equalToConstant: 30),
        ])
    }

    private func configurePrimaryButton(_ button: UIButton, title: String, action: Selector) {
        var cfg = UIButton.Configuration.filled()
        cfg.title = title
        cfg.baseBackgroundColor = UIColor(red: 0.984, green: 0.749, blue: 0.141, alpha: 1)
        cfg.baseForegroundColor = UIColor(red: 0.05, green: 0.06, blue: 0.08, alpha: 1)
        cfg.cornerStyle = .medium
        cfg.contentInsets = NSDirectionalEdgeInsets(top: 9, leading: 14, bottom: 9, trailing: 14)
        button.configuration = cfg
        button.addTarget(self, action: action, for: .touchUpInside)
    }

    private func configureSecondaryButton(_ button: UIButton, title: String, action: Selector) {
        var cfg = UIButton.Configuration.filled()
        cfg.title = title
        cfg.baseBackgroundColor = UIColor.white.withAlphaComponent(0.12)
        cfg.baseForegroundColor = .white
        cfg.cornerStyle = .medium
        cfg.contentInsets = NSDirectionalEdgeInsets(top: 9, leading: 14, bottom: 9, trailing: 14)
        button.configuration = cfg
        button.addTarget(self, action: action, for: .touchUpInside)
    }

    // MARK: - Server Connection Flow

    private func connectBestEndpoint(forceAutoSelect: Bool = false) {
        startupTask?.cancel()
        let config = configStore.load()
        let enabled = config.endpoints.filter {
            $0.enabled && !$0.url.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }

        if enabled.isEmpty {
            showErrorOverlay(
                title: "欢迎使用 CineBox iOS 客户端",
                detail: "请先添加至少一个 CineBox Web 服务端地址（支持 Cloudflare 域名、IPv6 DDNS、Tailscale 或局域网地址）。",
                showSwitchButton: false
            )
            return
        }

        if enabled.count == 1 && !forceAutoSelect {
            loadServerUrl(enabled[0].url)
            return
        }

        errorOverlay.isHidden = true
        loadingOverlay.isHidden = false
        loadingSpinner.startAnimating()
        loadingLabel.text = "正在并发测速 \(enabled.count) 条线路，自动选择最快节点…"

        startupTask = Task { [weak self] in
            guard let self else { return }
            let result = await self.networkResilience.selectFastestEndpoint(config: config)
            if Task.isCancelled { return }
            if let chosen = result.best {
                self.configStore.setActiveEndpoint(chosen.id)
                let diag = result.diagnostics.first { $0.endpoint.id == chosen.id }
                self.loadingLabel.text = "已连接：\(chosen.name) (\(diag?.totalMs ?? 0)ms)"
                self.loadServerUrl(chosen.url)
            } else {
                let fallback = config.activeEndpoint() ?? enabled[0]
                let summary = result.diagnostics.map { "• \($0.endpoint.name): \($0.formatSummaryLine())" }.joined(separator: "\n")
                if forceAutoSelect {
                    self.showErrorOverlay(
                        title: "所有线路探活均未通过",
                        detail: "\(summary)\n\n请检查网络或进入服务器设置调整线路与 DoH。"
                    )
                } else {
                    self.loadingLabel.text = "健康检查未通过，尝试直接加载 \(fallback.name)…"
                    self.loadServerUrl(fallback.url)
                }
            }
        }
    }

    private func loadServerUrl(_ rawUrl: String) {
        let normalized = ServerConfigStore.normalizeUrl(rawUrl)
        guard let url = URL(string: normalized) else {
            showErrorOverlay(title: "无效的服务器地址", detail: "请检查地址格式：\(rawUrl)")
            return
        }
        currentLoadedUrl = normalized
        errorOverlay.isHidden = true
        loadingOverlay.isHidden = false
        loadingSpinner.startAnimating()
        loadingLabel.text = "正在加载 \(normalized) …"
        webView.load(URLRequest(url: url))
    }

    private func showErrorOverlay(title: String, detail: String, showSwitchButton: Bool = true) {
        loadingOverlay.isHidden = true
        loadingSpinner.stopAnimating()
        errorTitleLabel.text = title
        errorDetailLabel.text = detail
        errorFastestButton.isHidden = !showSwitchButton
        errorOverlay.isHidden = false
        floatingSettingsButton.isHidden = true
    }

    // MARK: - Actions

    @objc private func handleOpenSettings() {
        openServerSettings()
    }

    @objc private func handleSwitchFastest() {
        connectBestEndpoint(forceAutoSelect: true)
    }

    @objc private func handleRetryLoad() {
        if let url = currentLoadedUrl ?? configStore.load().activeEndpoint()?.url {
            loadServerUrl(url)
        } else {
            connectBestEndpoint()
        }
    }

    func openServerSettings() {
        let settingsView = ServerSettingsView(
            configStore: configStore,
            networkResilience: networkResilience,
            localStreamProxy: localStreamProxy,
            onApply: { [weak self] forcedUrl in
                self?.dismiss(animated: true) {
                    if let forcedUrl, !forcedUrl.isEmpty {
                        self?.loadServerUrl(forcedUrl)
                    } else {
                        self?.connectBestEndpoint()
                    }
                }
            },
            onDismiss: { [weak self] in
                self?.dismiss(animated: true)
            }
        )
        let host = UIHostingController(rootView: settingsView)
        host.modalPresentationStyle = .pageSheet
        present(host, animated: true)
    }

    private func launchNativePlayer(payload: NativePlayPayload) {
        localStreamProxy.ensureRunning()
        let vc = NativePlayerViewController(
            payload: payload,
            localProxy: localStreamProxy,
            configStore: configStore
        ) { [weak self] event in
            self?.dispatchPlayerEventToWebView(event)
        }
        present(vc, animated: true)
    }
}

// MARK: - WKScriptMessageHandlerWithReply (Async JS <-> Swift Bridge)

extension WebShellViewController: WKScriptMessageHandlerWithReply {
    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        guard message.name == Self.bridgeHandlerName,
              let body = message.body as? [String: Any],
              let action = body["action"] as? String else {
            replyHandler(nil, "Invalid bridge message")
            return
        }
        let payload = body["payload"] as? [String: Any] ?? [:]

        switch action {
        case "registerStreamRule":
            localStreamProxy.ensureRunning()
            let url = (payload["url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            guard !url.isEmpty else {
                replyHandler(["ok": false, "error": "Missing stream url"], nil)
                return
            }
            var headers: [String: String] = [:]
            if let rawHeaders = payload["headers"] as? [String: Any] {
                for (k, v) in rawHeaders {
                    let key = k.trimmingCharacters(in: .whitespacesAndNewlines)
                    let val = String(describing: v).trimmingCharacters(in: .whitespacesAndNewlines)
                    if !key.isEmpty && !val.isEmpty {
                        headers[key] = val
                    }
                }
            }
            let proxyUrl = localStreamProxy.registerRule(url: url, headers: headers)
            replyHandler(["ok": true, "proxyUrl": proxyUrl], nil)

        case "playNative":
            guard let playPayload = NativePlayPayload.parse(from: payload) else {
                replyHandler(false, "Invalid playNative payload")
                return
            }
            launchNativePlayer(payload: playPayload)
            replyHandler(true, nil)

        case "openExternalPlayer":
            let appKey = (payload["app"] as? String)?.lowercased() ?? "infuse"
            let rawUrl = (payload["url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let title = payload["title"] as? String
            guard !rawUrl.isEmpty, let app = ExternalIosPlayerApp(rawValue: appKey) else {
                replyHandler(false, "Invalid external player payload")
                return
            }
            var headers: [String: String] = [:]
            if let rawHeaders = payload["headers"] as? [String: Any] {
                for (k, v) in rawHeaders {
                    let key = k.trimmingCharacters(in: .whitespacesAndNewlines)
                    let val = String(describing: v).trimmingCharacters(in: .whitespacesAndNewlines)
                    if !key.isEmpty && !val.isEmpty { headers[key] = val }
                }
            }
            let targetUrl = headers.isEmpty
                ? rawUrl
                : localStreamProxy.registerRule(url: rawUrl, headers: headers)
            guard let openUrl = app.launchUrl(streamUrl: targetUrl, title: title) else {
                replyHandler(false, "Cannot build external player URL")
                return
            }
            UIApplication.shared.open(openUrl) { ok in
                replyHandler(ok, nil)
            }

        case "openServerSettings":
            openServerSettings()
            replyHandler(true, nil)

        case "setWebFullscreen":
            let enabled = (payload["enabled"] as? Bool) ?? false
            applyWebFullscreen(enabled)
            replyHandler(true, nil)

        default:
            replyHandler(nil, "Unknown bridge action: \(action)")
        }
    }
}

// MARK: - WKNavigationDelegate & WKUIDelegate

extension WebShellViewController: WKNavigationDelegate, WKUIDelegate {
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        webView.evaluateJavaScript(buildBridgeBootstrapJs(), completionHandler: nil)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.evaluateJavaScript(buildBridgeBootstrapJs(), completionHandler: nil)
        loadingOverlay.isHidden = true
        loadingSpinner.stopAnimating()
        errorOverlay.isHidden = true
        floatingSettingsButton.isHidden = isWebFullscreen
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let nsError = error as NSError
        if nsError.code == NSURLErrorCancelled { return }
        showErrorOverlay(
            title: "页面加载失败",
            detail: "地址：\(currentLoadedUrl ?? "")\n错误：\(error.localizedDescription)\n\n请检查网络或进入「服务器设置」切换备用线路。"
        )
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        let nsError = error as NSError
        if nsError.code == NSURLErrorCancelled { return }
        showErrorOverlay(
            title: "页面加载中断",
            detail: "地址：\(currentLoadedUrl ?? "")\n错误：\(error.localizedDescription)"
        )
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url,
              let scheme = url.scheme?.lowercased() else {
            decisionHandler(.allow)
            return
        }
        if scheme == "http" || scheme == "https" || scheme == "about" || scheme == "blob" || scheme == "data" {
            decisionHandler(.allow)
            return
        }
        // Allow external player URL schemes (infuse://, vlc-x-callback://, etc.)
        if UIApplication.shared.canOpenURL(url) {
            UIApplication.shared.open(url)
        }
        decisionHandler(.cancel)
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        // Keep target="_blank" links inside the same WebView
        if navigationAction.targetFrame == nil, let url = navigationAction.request.url {
            if let scheme = url.scheme?.lowercased(), scheme != "http", scheme != "https" {
                UIApplication.shared.open(url)
            } else {
                webView.load(navigationAction.request)
            }
        }
        return nil
    }
}
