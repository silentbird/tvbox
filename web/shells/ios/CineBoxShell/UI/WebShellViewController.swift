import AVFoundation
import MediaPlayer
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
    private let dlnaCastManager: DlnaCastManager
    private var offlineMediaStore: OfflineMediaStore!
    private var embeddedPlayer: EmbeddedShellPlayerController!
    private var nativeMusicEngine: NativeMusicAudioEngine!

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
    private let errorOfflineButton = UIButton(type: .system)
    private var offlineMusicPlaying = false

    private let floatingSettingsButton = UIButton(type: .system)
    private var isWebFullscreen = false
    private var webSwipeBackEnabled = true
    private var webUrlObservation: NSKeyValueObservation?
    private var isWebAppReady = false
    private var showFallbackFloatingButton = false
    private var floatingFallbackTask: Task<Void, Never>?
    /// Hidden system volume slider so WebView right-side vertical swipe controls real iOS volume
    private let hiddenVolumeView = MPVolumeView(frame: CGRect(x: -2000, y: -2000, width: 1, height: 1))

    init(
        configStore: ServerConfigStore,
        networkResilience: NetworkResilience,
        localStreamProxy: LocalStreamProxy
    ) {
        self.configStore = configStore
        self.networkResilience = networkResilience
        self.localStreamProxy = localStreamProxy
        self.dlnaCastManager = DlnaCastManager(localStreamProxy: localStreamProxy)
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

    static func isReaderUrl(_ url: URL?) -> Bool {
        guard let path = url?.path else { return false }
        return path == "/reading/read"
            || path.hasPrefix("/reading/read/")
            || path == "/preview/reading/read"
            || path.hasPrefix("/preview/reading/read/")
    }

    private func updateSwipeBackGesture() {
        let allowed = webSwipeBackEnabled && !Self.isReaderUrl(webView?.url)
        if webView?.allowsBackForwardNavigationGestures != allowed {
            webView?.allowsBackForwardNavigationGestures = allowed
        }
    }

    private func applyWebFullscreen(_ enabled: Bool) {
        isWebFullscreen = enabled
        updateFloatingButtonVisibility()
        setNeedsStatusBarAppearanceUpdate()
        setNeedsUpdateOfHomeIndicatorAutoHidden()
        OrientationController.shared.setWebLandscape(enabled, in: view.window?.windowScene)
    }

    private func updateFloatingButtonVisibility() {
        let shouldShow = showFallbackFloatingButton
            && !isWebFullscreen
            && loadingOverlay.isHidden
            && errorOverlay.isHidden
        floatingSettingsButton.isHidden = !shouldShow
    }

    private func resetWebReadyState() {
        isWebAppReady = false
        showFallbackFloatingButton = false
        floatingFallbackTask?.cancel()
        floatingFallbackTask = nil
        updateFloatingButtonVisibility()
    }

    private func markWebAppReady() {
        isWebAppReady = true
        showFallbackFloatingButton = false
        floatingFallbackTask?.cancel()
        floatingFallbackTask = nil
        updateFloatingButtonVisibility()
    }

    private func scheduleFloatingFallbackIfNeeded() {
        floatingFallbackTask?.cancel()
        guard !isWebAppReady else {
            showFallbackFloatingButton = false
            updateFloatingButtonVisibility()
            return
        }
        floatingFallbackTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            guard !Task.isCancelled, let self, !self.isWebAppReady else { return }
            self.showFallbackFloatingButton = true
            self.updateFloatingButtonVisibility()
        }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.043, green: 0.051, blue: 0.071, alpha: 1)

        setupWebView()
        setupOfflineMediaStore()
        setupEmbeddedPlayer()
        setupNativeMusicEngine()
        setupOverlays()
        setupFloatingButton()
        hiddenVolumeView.alpha = 0.01
        view.addSubview(hiddenVolumeView)

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleWillEnterForeground),
            name: UIApplication.willEnterForegroundNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleShortcutOpenSettings),
            name: ShellShortcutCoordinator.openServerSettingsNotification,
            object: nil
        )

        connectBestEndpoint()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if ShellShortcutCoordinator.shared.consumePendingOpenServerSettings() {
            openServerSettings()
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        embeddedPlayer?.handleHostContainerLayout()
    }

    deinit {
        startupTask?.cancel()
        floatingFallbackTask?.cancel()
        webUrlObservation?.invalidate()
        NotificationCenter.default.removeObserver(self)
    }

    @objc private func handleShortcutOpenSettings() {
        guard view.window != nil else { return }
        if ShellShortcutCoordinator.shared.consumePendingOpenServerSettings() {
            openServerSettings()
        }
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
        wv.backgroundColor = .clear
        wv.scrollView.backgroundColor = .clear
        wv.scrollView.bounces = false
        wv.scrollView.delegate = self
        wv.scrollView.contentInsetAdjustmentBehavior = .never
        wv.allowsBackForwardNavigationGestures = webSwipeBackEnabled
        wv.navigationDelegate = self
        wv.uiDelegate = self
        wv.customUserAgent = nil
        wv.translatesAutoresizingMaskIntoConstraints = false
        webUrlObservation = wv.observe(\.url, options: [.initial, .new]) { [weak self] _, _ in
            Task { @MainActor [weak self] in
                self?.updateSwipeBackGesture()
            }
        }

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

    private func setupEmbeddedPlayer() {
        let controller = EmbeddedShellPlayerController(
            localProxy: localStreamProxy,
            configStore: configStore
        ) { [weak self] type, payload in
            self?.dispatchEmbeddedPlayerEvent(type: type, payload: payload)
        }
        self.embeddedPlayer = controller
        view.insertSubview(controller.hostView, belowSubview: webView)
    }

    private func setupOfflineMediaStore() {
        let proxy = localStreamProxy
        let store = OfflineMediaStore(
            proxyBaseProvider: { proxy.getBaseUrl() },
            onEvent: { [weak self] payload in
                Task { @MainActor [weak self] in
                    self?.dispatchOfflineEvent(payload)
                }
            }
        )
        self.offlineMediaStore = store
        localStreamProxy.setOfflineStore(store)
    }

    private func dispatchOfflineEvent(_ payload: [String: Any]) {
        guard JSONSerialization.isValidJSONObject(payload),
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else {
            return
        }
        let js = "if (window.__CINEBOX_IOS_OFFLINE_DISPATCH__) { window.__CINEBOX_IOS_OFFLINE_DISPATCH__(\(json)); }"
        webView?.evaluateJavaScript(js, completionHandler: nil)
    }

    private func setupNativeMusicEngine() {
        nativeMusicEngine = NativeMusicAudioEngine(localProxy: localStreamProxy) { [weak self] payload in
            self?.dispatchNativeMusicEvent(payload)
        }
    }

    private func dispatchNativeMusicEvent(_ payload: [String: Any]) {
        guard JSONSerialization.isValidJSONObject(payload),
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else {
            return
        }
        let js = "if (window.__CINEBOX_IOS_MUSIC_DISPATCH__) { window.__CINEBOX_IOS_MUSIC_DISPATCH__(\(json)); }"
        webView?.evaluateJavaScript(js, completionHandler: nil)
    }

    private func dispatchEmbeddedPlayerEvent(type: String, payload: Any) {
        let envelope: [String: Any] = ["type": type, "payload": payload]
        guard JSONSerialization.isValidJSONObject(envelope),
              let data = try? JSONSerialization.data(withJSONObject: envelope),
              let json = String(data: data, encoding: .utf8) else {
            return
        }
        let js = "if (window.__CINEBOX_IOS_PLAYER_DISPATCH__) { window.__CINEBOX_IOS_PLAYER_DISPATCH__(\(json)); }"
        webView?.evaluateJavaScript(js, completionHandler: nil)
    }

    private func buildBridgeBootstrapJs() -> String {
        let appVersion = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String)
            .flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
            ?? "1.0.0"
        let isPadFlag = UIDevice.current.userInterfaceIdiom == .pad ? "true" : "false"
        let hasKsPlayer = ShellEngineKind.isKSPlayerAvailable ? "true" : "false"
        let proxyBase = localStreamProxy.getBaseUrl()
        return """
        (function() {
          if (window.__CINEBOX_IOS__ && window.__CINEBOX_IOS__.dlna && window.__CINEBOX_IOS__.player && window.__CINEBOX_IOS__.music && window.__CINEBOX_IOS__.offline && typeof window.__CINEBOX_IOS__.openExternalUrl === 'function' && typeof window.__CINEBOX_IOS__.setSwipeBackEnabled === 'function') {
            window.__CINEBOX_IOS__.localProxyBaseUrl = '\(proxyBase)';
            return;
          }
          var playerListeners = new Set();
          var musicListeners = new Set();
          var offlineListeners = new Set();
          window.__CINEBOX_IOS_PLAYER_DISPATCH__ = function(ev) {
            if (!ev || typeof ev !== 'object') return;
            playerListeners.forEach(function(cb) {
              try {
                cb(ev);
              } catch (_) {}
            });
          };
          window.__CINEBOX_IOS_MUSIC_DISPATCH__ = function(ev) {
            if (!ev || typeof ev !== 'object') return;
            musicListeners.forEach(function(cb) {
              try {
                cb(ev);
              } catch (_) {}
            });
          };
          window.__CINEBOX_IOS_OFFLINE_DISPATCH__ = function(ev) {
            if (!ev || typeof ev !== 'object') return;
            offlineListeners.forEach(function(cb) {
              try {
                cb(ev);
              } catch (_) {}
            });
          };
          function callNative(action, payload) {
            var handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.\(Self.bridgeHandlerName);
            if (!handler || typeof handler.postMessage !== 'function') {
              return Promise.reject(new Error('CineBox iOS native handler unavailable'));
            }
            return handler.postMessage({ action: action, payload: payload || {} });
          }
          var bridge = {
            version: '\(appVersion)',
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
            openExternalUrl: function(url) {
              return callNative('openExternalUrl', { url: String(url || '') });
            },
            openServerSettings: function() {
              return callNative('openServerSettings', {});
            },
            notifyWebReady: function() {
              return callNative('notifyWebReady', {});
            },
            setWebFullscreen: function(enabled) {
              return callNative('setWebFullscreen', { enabled: Boolean(enabled) });
            },
            setSwipeBackEnabled: function(enabled) {
              return callNative('setSwipeBackEnabled', { enabled: Boolean(enabled) });
            },
            getSystemBrightness: function() {
              return callNative('getSystemBrightness', {});
            },
            setSystemBrightness: function(val01) {
              var clamped = Math.max(0.01, Math.min(1, Number(val01)));
              return callNative('setSystemBrightness', { val01: isFinite(clamped) ? clamped : 0.5 });
            },
            getSystemVolume: function() {
              return callNative('getSystemVolume', {});
            },
            setSystemVolume: function(val01) {
              var clamped = Math.max(0, Math.min(1, Number(val01)));
              return callNative('setSystemVolume', { val01: isFinite(clamped) ? clamped : 0.5 });
            },
            player: {
              load: function(opts) {
                var o = opts || {};
                return callNative('playerLoad', {
                  url: String(o.url || ''),
                  headers: o.headers || {},
                  startSec: (typeof o.startSec === 'number' && isFinite(o.startSec)) ? o.startSec : 0,
                  title: typeof o.title === 'string' ? o.title : ''
                });
              },
              stop: function() {
                return callNative('playerStop', {});
              },
              play: function() {
                return callNative('playerPlay', {});
              },
              pause: function() {
                return callNative('playerPause', {});
              },
              seek: function(sec) {
                return callNative('playerSeek', { sec: Number(sec) || 0 });
              },
              setVolume: function(vol01) {
                var clamped = Math.max(0, Math.min(1, Number(vol01)));
                return callNative('playerSetVolume', { vol01: isFinite(clamped) ? clamped : 1 });
              },
              setMuted: function(muted) {
                return callNative('playerSetMuted', { muted: Boolean(muted) });
              },
              setRate: function(rate) {
                var val = Number(rate);
                return callNative('playerSetRate', { rate: (isFinite(val) && val > 0) ? val : 1.0 });
              },
              setFitMode: function(mode) {
                var m = (mode === 'cover' || mode === 'fill') ? mode : 'contain';
                return callNative('playerSetFitMode', { mode: m });
              },
              selectAudio: function(id) {
                return callNative('playerSelectAudio', { id: Number(id) || 0 });
              },
              selectSub: function(id) {
                return callNative('playerSelectSub', { id: Number(id) || 0 });
              },
              setBounds: function(rect) {
                var r = rect || {};
                return callNative('playerSetBounds', {
                  x: Number(r.x) || 0,
                  y: Number(r.y) || 0,
                  width: Math.max(0, Number(r.width) || 0),
                  height: Math.max(0, Number(r.height) || 0),
                  dpr: Number(r.dpr) || window.devicePixelRatio || 1,
                  visible: Boolean(r.visible),
                  isFixed: Boolean(r.isFixed),
                  rotationDeg: Number(r.rotationDeg) || 0
                });
              },
              togglePiP: function() {
                return callNative('playerTogglePiP', {});
              },
              onEvent: function(cb) {
                if (typeof cb !== 'function') return function() {};
                playerListeners.add(cb);
                return function() { playerListeners.delete(cb); };
              }
            },
            dlna: {
              discover: function(timeoutMs) {
                return callNative('dlnaDiscover', { timeoutMs: Number(timeoutMs) || 3000 });
              },
              cast: function(payload) {
                var obj = typeof payload === 'string' ? JSON.parse(payload) : (payload || {});
                return callNative('dlnaCast', obj);
              },
              play: function(deviceId) {
                return callNative('dlnaPlay', { deviceId: String(deviceId || '') });
              },
              pause: function(deviceId) {
                return callNative('dlnaPause', { deviceId: String(deviceId || '') });
              },
              stop: function(deviceId) {
                return callNative('dlnaStop', { deviceId: String(deviceId || '') });
              },
              seek: function(deviceId, positionSec) {
                return callNative('dlnaSeek', { deviceId: String(deviceId || ''), positionSec: Number(positionSec) || 0 });
              },
              setVolume: function(deviceId, volume) {
                return callNative('dlnaSetVolume', { deviceId: String(deviceId || ''), volume: Number(volume) || 0 });
              },
              getState: function(deviceId) {
                return callNative('dlnaGetState', { deviceId: String(deviceId || '') });
              }
            },
            music: {
              load: function(payload) {
                var obj = typeof payload === 'string' ? JSON.parse(payload) : (payload || {});
                return callNative('musicLoad', obj);
              },
              play: function() {
                return callNative('musicPlay', {});
              },
              pause: function() {
                return callNative('musicPause', {});
              },
              stop: function() {
                return callNative('musicStop', {});
              },
              seek: function(sec) {
                return callNative('musicSeek', { sec: Number(sec) || 0 });
              },
              setVolume: function(vol01, muted) {
                var clamped = Math.max(0, Math.min(1, Number(vol01)));
                return callNative('musicSetVolume', {
                  vol01: isFinite(clamped) ? clamped : 0.85,
                  muted: Boolean(muted)
                });
              },
              setDsp: function(payload) {
                var obj = typeof payload === 'string' ? JSON.parse(payload) : (payload || {});
                return callNative('musicSetDsp', obj);
              },
              onEvent: function(cb) {
                if (typeof cb !== 'function') return function() {};
                musicListeners.add(cb);
                return function() { musicListeners.delete(cb); };
              }
            },
            offline: {
              download: function(req) {
                return callNative('offlineDownload', req || {});
              },
              cancel: function(id) {
                return callNative('offlineCancel', { id: String(id || '') });
              },
              remove: function(id) {
                return callNative('offlineRemove', { id: String(id || '') });
              },
              get: function(id) {
                return callNative('offlineGet', { id: String(id || '') });
              },
              list: function(kind) {
                return callNative('offlineList', { kind: kind ? String(kind) : '' });
              },
              clearKind: function(kind) {
                return callNative('offlineClearKind', { kind: String(kind || '') });
              },
              getUsage: function() {
                return callNative('offlineGetUsage', {});
              },
              setCacheLimit: function(kind, maxBytes) {
                return callNative('offlineSetCacheLimit', { kind: String(kind || ''), maxBytes: Number(maxBytes) || 0 });
              },
              onEvent: function(cb) {
                if (typeof cb !== 'function') return function() {};
                offlineListeners.add(cb);
                return function() { offlineListeners.delete(cb); };
              }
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
          if (window.__CINEBOX_WEB_READY__ && typeof bridge.notifyWebReady === 'function') {
            bridge.notifyWebReady().catch(function() {});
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
        configureSecondaryButton(errorOfflineButton, title: "进入离线模式", action: #selector(handleOpenOfflineLibrary))

        let btnRow = UIStackView(arrangedSubviews: [errorSettingsButton, errorFastestButton, errorRetryButton])
        btnRow.axis = .horizontal
        btnRow.spacing = 10
        btnRow.alignment = .center

        let errStack = UIStackView(arrangedSubviews: [errorTitleLabel, errorDetailLabel, btnRow, errorOfflineButton])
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
        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        let buttonHeight: CGFloat = 36
        // 与 Web 顶栏胶囊（手机 56pt 内居中 44pt 胶囊，中心在 safeTop+28pt；iPad 60pt 内居中 48pt 胶囊，中心在 safeTop+30pt）垂直居中对齐
        let topOffset: CGFloat = isPad ? 12 : 10

        var cfg = UIButton.Configuration.filled()
        cfg.title = "线路"
        cfg.image = UIImage(systemName: "server.rack")
        cfg.imagePadding = 5
        cfg.baseBackgroundColor = UIColor(red: 0.10, green: 0.10, blue: 0.125, alpha: 0.78)
        cfg.baseForegroundColor = UIColor.white.withAlphaComponent(0.92)
        cfg.cornerStyle = .capsule
        cfg.contentInsets = NSDirectionalEdgeInsets(top: 7, leading: 11, bottom: 7, trailing: 11)
        cfg.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { incoming in
            var out = incoming
            out.font = .systemFont(ofSize: 12, weight: .semibold)
            return out
        }
        floatingSettingsButton.configuration = cfg
        floatingSettingsButton.layer.borderWidth = 1
        floatingSettingsButton.layer.borderColor = UIColor.white.withAlphaComponent(0.16).cgColor
        floatingSettingsButton.layer.cornerRadius = buttonHeight / 2
        floatingSettingsButton.clipsToBounds = true
        floatingSettingsButton.isHidden = true
        floatingSettingsButton.addTarget(self, action: #selector(handleOpenSettings), for: .touchUpInside)
        floatingSettingsButton.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(floatingSettingsButton)

        NSLayoutConstraint.activate([
            floatingSettingsButton.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: topOffset),
            floatingSettingsButton.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -12),
            floatingSettingsButton.heightAnchor.constraint(equalToConstant: buttonHeight),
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
        embeddedPlayer?.stop()
        resetWebReadyState()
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
        embeddedPlayer?.stop()
        loadingOverlay.isHidden = true
        loadingSpinner.stopAnimating()
        errorTitleLabel.text = title
        errorDetailLabel.text = detail
        errorFastestButton.isHidden = !showSwitchButton
        errorOverlay.isHidden = false
        floatingFallbackTask?.cancel()
        floatingFallbackTask = nil
        showFallbackFloatingButton = false
        updateFloatingButtonVisibility()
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

    @objc private func handleOpenOfflineLibrary() {
        openOfflineLibrary()
    }

    private func loadCachedOfflineWeb() {
        let baseRaw = currentLoadedUrl ?? configStore.load().activeEndpoint()?.url ?? ""
        let normalized = ServerConfigStore.normalizeUrl(baseRaw).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !normalized.isEmpty, let url = URL(string: "\(normalized)/offline") else {
            return
        }
        embeddedPlayer?.stop()
        resetWebReadyState()
        currentLoadedUrl = url.absoluteString
        errorOverlay.isHidden = true
        loadingOverlay.isHidden = false
        loadingSpinner.startAnimating()
        loadingLabel.text = "正在从本机缓存打开离线页面…"
        var req = URLRequest(url: url, cachePolicy: .returnCacheDataElseLoad, timeoutInterval: 10)
        req.networkServiceType = .responsiveData
        webView.load(req)
    }

    func openOfflineLibrary() {
        guard presentedViewController == nil else { return }
        localStreamProxy.ensureRunning()
        embeddedPlayer?.setTemporarilySuppressed(true)
        let offlineView = OfflineLibraryView(
            offlineStore: offlineMediaStore,
            onPlayMusic: { [weak self] item in
                guard let self else { return }
                self.offlineMusicPlaying = true
                self.nativeMusicEngine.load(payload: [
                    "url": item.localUrl,
                    "title": item.title,
                    "artist": item.subtitle,
                    "durationSec": item.durationSec,
                    "autoplay": true,
                    "volume": 0.9,
                    "muted": false,
                ])
            },
            onToggleMusicPlayPause: { [weak self] in
                guard let self else { return }
                if self.offlineMusicPlaying {
                    self.offlineMusicPlaying = false
                    self.nativeMusicEngine.pause()
                } else {
                    self.offlineMusicPlaying = true
                    self.nativeMusicEngine.play()
                }
            },
            onPlayVideo: { [weak self] item in
                guard let self else { return }
                self.dismiss(animated: true) {
                    self.embeddedPlayer?.setTemporarilySuppressed(false)
                    let payload = NativePlayPayload(
                        url: item.localUrl,
                        headers: [:],
                        title: item.title,
                        positionSec: 0,
                        durationSec: item.durationSec,
                        subs: [],
                        hasNext: false,
                        hasPrev: false
                    )
                    self.launchNativePlayer(payload: payload)
                }
            },
            onOpenCachedWebOffline: { [weak self] in
                self?.embeddedPlayer?.setTemporarilySuppressed(false)
                self?.loadCachedOfflineWeb()
            },
            onDismiss: { [weak self] in
                self?.dismiss(animated: true) {
                    self?.embeddedPlayer?.setTemporarilySuppressed(false)
                }
            }
        )
        let host = UIHostingController(rootView: offlineView)
        host.modalPresentationStyle = .pageSheet
        host.presentationController?.delegate = self
        present(host, animated: true)
    }

    func openServerSettings() {
        guard presentedViewController == nil else { return }
        embeddedPlayer?.setTemporarilySuppressed(true)
        let settingsView = ServerSettingsView(
            configStore: configStore,
            networkResilience: networkResilience,
            localStreamProxy: localStreamProxy,
            onApply: { [weak self] forcedUrl in
                self?.dismiss(animated: true) {
                    self?.embeddedPlayer?.setTemporarilySuppressed(false)
                    if let forcedUrl, !forcedUrl.isEmpty {
                        self?.loadServerUrl(forcedUrl)
                    } else {
                        self?.connectBestEndpoint()
                    }
                }
            },
            onDismiss: { [weak self] in
                self?.dismiss(animated: true) {
                    self?.embeddedPlayer?.setTemporarilySuppressed(false)
                }
            }
        )
        let host = UIHostingController(rootView: settingsView)
        host.modalPresentationStyle = .pageSheet
        host.presentationController?.delegate = self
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
            nativeMusicEngine?.pause()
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

        case "openExternalUrl":
            let rawUrl = (payload["url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            guard let targetUrl = URL(string: rawUrl), !rawUrl.isEmpty else {
                replyHandler(false, "Invalid external URL")
                return
            }
            UIApplication.shared.open(targetUrl) { ok in
                replyHandler(ok, nil)
            }

        case "openServerSettings":
            openServerSettings()
            replyHandler(true, nil)

        case "notifyWebReady":
            markWebAppReady()
            replyHandler(true, nil)

        case "setWebFullscreen":
            let enabled = (payload["enabled"] as? Bool) ?? false
            applyWebFullscreen(enabled)
            replyHandler(true, nil)

        case "setSwipeBackEnabled":
            let enabled = (payload["enabled"] as? Bool) ?? true
            webSwipeBackEnabled = enabled
            updateSwipeBackGesture()
            replyHandler(true, nil)

        case "getSystemBrightness":
            replyHandler(Double(UIScreen.main.brightness), nil)

        case "setSystemBrightness":
            let raw = (payload["val01"] as? NSNumber)?.doubleValue ?? 0.5
            let clamped = CGFloat(min(max(raw.isFinite ? raw : 0.5, 0.01), 1.0))
            UIScreen.main.brightness = clamped
            replyHandler(Double(clamped), nil)

        case "getSystemVolume":
            let vol: Float
            if let slider = hiddenVolumeView.subviews.first(where: { $0 is UISlider }) as? UISlider {
                vol = slider.value
            } else {
                vol = AVAudioSession.sharedInstance().outputVolume
            }
            replyHandler(Double(vol), nil)

        case "setSystemVolume":
            let raw = (payload["val01"] as? NSNumber)?.floatValue ?? 0.5
            let clamped = min(max(raw.isFinite ? raw : 0.5, 0.0), 1.0)
            if let slider = hiddenVolumeView.subviews.first(where: { $0 is UISlider }) as? UISlider {
                slider.value = clamped
            }
            replyHandler(Double(clamped), nil)

        case "playerLoad":
            let url = (payload["url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let startSec = (payload["startSec"] as? NSNumber)?.doubleValue ?? 0
            let title = payload["title"] as? String
            var headers: [String: String] = [:]
            if let rawHeaders = payload["headers"] as? [String: Any] {
                for (k, v) in rawHeaders {
                    let key = k.trimmingCharacters(in: .whitespacesAndNewlines)
                    let val = String(describing: v).trimmingCharacters(in: .whitespacesAndNewlines)
                    if !key.isEmpty && !val.isEmpty { headers[key] = val }
                }
            }
            nativeMusicEngine?.pause()
            embeddedPlayer.load(url: url, headers: headers, startSec: startSec, title: title)
            replyHandler(true, nil)

        case "playerStop":
            embeddedPlayer.stop()
            replyHandler(true, nil)

        case "playerPlay":
            embeddedPlayer.play()
            replyHandler(true, nil)

        case "playerPause":
            embeddedPlayer.pause()
            replyHandler(true, nil)

        case "playerSeek":
            let sec = (payload["sec"] as? NSNumber)?.doubleValue ?? 0
            embeddedPlayer.seek(to: sec)
            replyHandler(true, nil)

        case "playerSetVolume":
            let vol = (payload["vol01"] as? NSNumber)?.floatValue ?? 1.0
            embeddedPlayer.setVolume(vol)
            replyHandler(true, nil)

        case "playerSetMuted":
            let muted = (payload["muted"] as? Bool) ?? false
            embeddedPlayer.setMuted(muted)
            replyHandler(true, nil)

        case "playerSetRate":
            let rate = (payload["rate"] as? NSNumber)?.floatValue ?? 1.0
            embeddedPlayer.setRate(rate)
            replyHandler(true, nil)

        case "playerSetFitMode":
            let mode = (payload["mode"] as? String) ?? "contain"
            embeddedPlayer.setFitMode(mode)
            replyHandler(true, nil)

        case "playerSelectAudio":
            let id = (payload["id"] as? NSNumber)?.intValue ?? 0
            embeddedPlayer.selectAudio(id: id)
            replyHandler(true, nil)

        case "playerSelectSub":
            let id = (payload["id"] as? NSNumber)?.intValue ?? 0
            embeddedPlayer.selectSub(id: id)
            replyHandler(true, nil)

        case "playerSetBounds":
            let bounds = EmbeddedPlayerBounds.parse(from: payload)
            embeddedPlayer.setBounds(bounds, scrollOffset: webView.scrollView.contentOffset)
            replyHandler(true, nil)

        case "playerTogglePiP":
            let ok = embeddedPlayer.togglePiP()
            replyHandler(ok, nil)

        case "dlnaDiscover":
            let timeoutMs = (payload["timeoutMs"] as? Int)
                ?? (payload["timeoutMs"] as? Double).map(Int.init)
                ?? 3000
            let manager = dlnaCastManager
            Task {
                let devices = await manager.discover(timeoutMs: timeoutMs)
                let dicts = devices.map { $0.toDictionary() }
                replyHandler(["ok": true, "devices": dicts], nil)
            }

        case "dlnaCast":
            let deviceId = (payload["deviceId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let url = (payload["url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let title = (payload["title"] as? String) ?? ""
            let positionSec = (payload["positionSec"] as? Double)
                ?? (payload["positionSec"] as? Int).map(Double.init)
                ?? 0
            let forceProxy = (payload["forceProxy"] as? Bool) ?? false
            var headers: [String: String] = [:]
            if let rawHeaders = payload["headers"] as? [String: Any] {
                for (k, v) in rawHeaders {
                    let key = k.trimmingCharacters(in: .whitespacesAndNewlines)
                    let val = String(describing: v).trimmingCharacters(in: .whitespacesAndNewlines)
                    if !key.isEmpty && !val.isEmpty { headers[key] = val }
                }
            }
            guard !deviceId.isEmpty, !url.isEmpty else {
                replyHandler(["ok": false, "error": "缺少投屏设备或播放地址"], nil)
                return
            }
            let manager = dlnaCastManager
            Task {
                let res = await manager.cast(
                    deviceId: deviceId,
                    url: url,
                    headers: headers,
                    title: title,
                    positionSec: positionSec,
                    forceProxy: forceProxy
                )
                var out: [String: Any] = ["ok": res.ok, "proxyMode": res.proxyMode]
                if let castUrl = res.castUrl { out["castUrl"] = castUrl }
                if let error = res.error { out["error"] = error }
                replyHandler(out, nil)
            }

        case "dlnaPlay":
            let deviceId = (payload["deviceId"] as? String) ?? ""
            let manager = dlnaCastManager
            Task {
                let ok = await manager.play(deviceId: deviceId)
                replyHandler(ok, nil)
            }

        case "dlnaPause":
            let deviceId = (payload["deviceId"] as? String) ?? ""
            let manager = dlnaCastManager
            Task {
                let ok = await manager.pause(deviceId: deviceId)
                replyHandler(ok, nil)
            }

        case "dlnaStop":
            let deviceId = (payload["deviceId"] as? String) ?? ""
            let manager = dlnaCastManager
            Task {
                let ok = await manager.stop(deviceId: deviceId)
                replyHandler(ok, nil)
            }

        case "dlnaSeek":
            let deviceId = (payload["deviceId"] as? String) ?? ""
            let sec = (payload["positionSec"] as? Int)
                ?? (payload["positionSec"] as? Double).map(Int.init)
                ?? 0
            let manager = dlnaCastManager
            Task {
                let ok = await manager.seek(deviceId: deviceId, positionSec: sec)
                replyHandler(ok, nil)
            }

        case "dlnaSetVolume":
            let deviceId = (payload["deviceId"] as? String) ?? ""
            let vol = (payload["volume"] as? Int)
                ?? (payload["volume"] as? Double).map(Int.init)
                ?? 50
            let manager = dlnaCastManager
            Task {
                let ok = await manager.setVolume(deviceId: deviceId, volume: vol)
                replyHandler(ok, nil)
            }

        case "dlnaGetState":
            let deviceId = (payload["deviceId"] as? String) ?? ""
            let manager = dlnaCastManager
            Task {
                if let snapshot = await manager.getState(deviceId: deviceId) {
                    replyHandler(snapshot.toDictionary(), nil)
                } else {
                    replyHandler(NSNull(), nil)
                }
            }

        case "musicLoad":
            embeddedPlayer?.stop()
            nativeMusicEngine.load(payload: payload)
            replyHandler(true, nil)

        case "musicPlay":
            nativeMusicEngine.play()
            replyHandler(true, nil)

        case "musicPause":
            nativeMusicEngine.pause()
            replyHandler(true, nil)

        case "musicStop":
            nativeMusicEngine.stop()
            replyHandler(true, nil)

        case "musicSeek":
            let sec = (payload["sec"] as? NSNumber)?.doubleValue ?? 0
            nativeMusicEngine.seek(to: sec)
            replyHandler(true, nil)

        case "musicSetVolume":
            let vol = (payload["vol01"] as? NSNumber)?.floatValue ?? 0.85
            let muted = (payload["muted"] as? Bool) ?? false
            nativeMusicEngine.setVolume(vol, muted: muted)
            replyHandler(true, nil)

        case "musicSetDsp":
            nativeMusicEngine.setDsp(payload: payload)
            replyHandler(true, nil)

        case "offlineDownload":
            localStreamProxy.ensureRunning()
            let id = (payload["id"] as? String) ?? ""
            let kind = (payload["kind"] as? String) ?? "music"
            let url = (payload["url"] as? String) ?? ""
            let fileName = payload["fileName"] as? String
            let mimeType = payload["mimeType"] as? String
            let meta = payload["meta"]
            var headers: [String: String] = [:]
            if let rawHeaders = payload["headers"] as? [String: Any] {
                for (k, v) in rawHeaders {
                    let key = k.trimmingCharacters(in: .whitespacesAndNewlines)
                    let val = String(describing: v).trimmingCharacters(in: .whitespacesAndNewlines)
                    if !key.isEmpty && !val.isEmpty { headers[key] = val }
                }
            }
            let store = offlineMediaStore!
            Task {
                let res = await store.download(
                    id: id,
                    kind: kind,
                    urlString: url,
                    headers: headers,
                    fileName: fileName,
                    mimeType: mimeType,
                    meta: meta
                )
                replyHandler(res, nil)
            }

        case "offlineCancel":
            let id = (payload["id"] as? String) ?? ""
            offlineMediaStore.cancel(id: id)
            replyHandler(true, nil)

        case "offlineRemove":
            let id = (payload["id"] as? String) ?? ""
            replyHandler(offlineMediaStore.remove(id: id), nil)

        case "offlineGet":
            localStreamProxy.ensureRunning()
            let id = (payload["id"] as? String) ?? ""
            if let item = offlineMediaStore.get(id: id) {
                replyHandler(item, nil)
            } else {
                replyHandler(NSNull(), nil)
            }

        case "offlineList":
            localStreamProxy.ensureRunning()
            let kind = (payload["kind"] as? String)
            replyHandler(offlineMediaStore.list(kind: kind), nil)

        case "offlineClearKind":
            let kind = (payload["kind"] as? String) ?? ""
            replyHandler(offlineMediaStore.clearKind(kind), nil)

        case "offlineGetUsage":
            replyHandler(offlineMediaStore.getUsage(), nil)

        case "offlineSetCacheLimit":
            let kind = (payload["kind"] as? String) ?? ""
            let maxBytes = (payload["maxBytes"] as? NSNumber)?.int64Value ?? 0
            offlineMediaStore.setCacheLimit(kind: kind, maxBytes: maxBytes)
            replyHandler(true, nil)

        default:
            replyHandler(nil, "Unknown bridge action: \(action)")
        }
    }
}

// MARK: - WKNavigationDelegate & WKUIDelegate

extension WebShellViewController: WKNavigationDelegate, WKUIDelegate {
    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        embeddedPlayer?.stop()
        resetWebReadyState()
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        webView.evaluateJavaScript(buildBridgeBootstrapJs(), completionHandler: nil)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.evaluateJavaScript(buildBridgeBootstrapJs(), completionHandler: nil)
        loadingOverlay.isHidden = true
        loadingSpinner.stopAnimating()
        errorOverlay.isHidden = true
        updateFloatingButtonVisibility()
        scheduleFloatingFallbackIfNeeded()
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

// MARK: - UIScrollViewDelegate & Presentation Delegate

extension WebShellViewController: UIScrollViewDelegate {
    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        embeddedPlayer?.syncScrollOffset(scrollView.contentOffset)
    }
}

extension WebShellViewController: UIAdaptivePresentationControllerDelegate {
    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        embeddedPlayer?.setTemporarilySuppressed(false)
    }
}
