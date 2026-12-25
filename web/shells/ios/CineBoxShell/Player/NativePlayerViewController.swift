import AVKit
import MediaPlayer
import UIKit

@MainActor
final class NativePlayerViewController: UIViewController {
    private let payload: NativePlayPayload
    private let localProxy: LocalStreamProxy
    private let configStore: ServerConfigStore
    private let onEvent: (PlayerBridgeEvent) -> Void

    private var engine: ShellPlayerEngine?
    private var activeEngineKind: ShellEngineKind = .avplayer
    private var currentPosition: Double = 0
    private var totalDuration: Double = 0
    private var bufferedPosition: Double = 0
    private var isBuffering = true
    private var isOsdVisible = true
    private var isScrubbing = false
    private var hasReportedTerminalEvent = false
    private var lastProgressEmitTime: TimeInterval = 0

    private var currentSpeed: Float = 1.0
    private var currentAspect: VideoAspectMode = .fit
    private let speedOptions: [Float] = [0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0, 3.0]

    // External subtitle support (SRT / VTT / ASS)
    private var externalSubCues: [String: [SubtitleCue]] = [:]
    private var activeExternalSubUrl: String?

    // Gesture tracking
    private enum PanMode { case none, brightness, volume, seek }
    private var panMode: PanMode = .none
    private var panStartPoint: CGPoint = .zero
    private var panStartBrightness: CGFloat = 0.5
    private var panStartVolume: Float = 0.5
    private var panStartTime: Double = 0
    private var pendingSeekTarget: Double?
    private var isBoostSpeedActive = false
    private var preBoostSpeed: Float = 1.0
    private var doubleTapComboDir: Int = 0 // -1: back, 1: forward
    private var doubleTapComboTotalSec: Int = 0
    private var doubleTapComboExpiresAt: TimeInterval = 0

    private var hideOsdWorkItem: DispatchWorkItem?
    private var hideHudWorkItem: DispatchWorkItem?

    // UI Elements
    private let videoHostView = UIView()
    private let subtitleImageView = UIImageView()
    private let subtitleLabel = UILabel()
    private let loadingSpinner = UIActivityIndicatorView(style: .large)
    private let centerHudLabel = UILabel()

    private let osdContainer = UIView()
    private let topBar = UIView()
    private let bottomBar = UIView()
    private let backButton = UIButton(type: .system)
    private let titleLabel = UILabel()
    private let statsBadgeButton = UIButton(type: .system)
    private let statsPanelView = UIView()
    private let statsPanelLabel = UILabel()
    private var isStatsPanelVisible = false
    private var latestStats: ShellMediaStats?
    private let engineButton = UIButton(type: .system)
    private let pipButton = UIButton(type: .system)
    private let airplayPicker = AVRoutePickerView()
    private let externalButton = UIButton(type: .system)

    private let playPauseButton = UIButton(type: .system)
    private let rewindButton = UIButton(type: .system)
    private let forwardButton = UIButton(type: .system)
    private let prevButton = UIButton(type: .system)
    private let nextButton = UIButton(type: .system)
    private let timeLabel = UILabel()
    private let durationLabel = UILabel()
    private let seekSlider = UISlider()
    private let speedButton = UIButton(type: .system)
    private let aspectButton = UIButton(type: .system)
    private let tracksButton = UIButton(type: .system)
    private let hintLabel = UILabel()

    // Hidden system volume slider for smooth right-edge volume gesture
    private let hiddenVolumeView = MPVolumeView(frame: CGRect(x: -2000, y: -2000, width: 1, height: 1))

    init(
        payload: NativePlayPayload,
        localProxy: LocalStreamProxy,
        configStore: ServerConfigStore,
        onEvent: @escaping (PlayerBridgeEvent) -> Void
    ) {
        self.payload = payload
        self.localProxy = localProxy
        self.configStore = configStore
        self.onEvent = onEvent
        self.currentPosition = payload.positionSec
        self.totalDuration = payload.durationSec
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override var prefersStatusBarHidden: Bool { true }
    override var prefersHomeIndicatorAutoHidden: Bool { !isOsdVisible }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { .allButUpsideDown }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        UIApplication.shared.isIdleTimerDisabled = true

        setupLayout()
        setupGestures()
        setupRemoteCommands()

        let pref = configStore.load().playerEngine
        let initialEngine = ShellEngineKind.resolve(preference: pref, url: payload.url)
        startEngine(initialEngine, startSec: payload.positionSec)
        preloadFirstExternalSubtitleIfNeeded()
        scheduleHideOsd()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        OrientationController.shared.allowLandscape = true
        if UIDevice.current.userInterfaceIdiom == .phone {
            OrientationController.shared.requestOrientation(.landscapeRight, in: view.window?.windowScene)
        }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        if isBeingDismissed {
            UIApplication.shared.isIdleTimerDisabled = false
            OrientationController.shared.allowLandscape = false
            if UIDevice.current.userInterfaceIdiom == .phone {
                OrientationController.shared.requestOrientation(.portrait, in: view.window?.windowScene)
            }
            cleanupPlayer(emitClosedIfNeeded: true)
        }
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    // MARK: - Engine Lifecycle

    private func startEngine(_ kind: ShellEngineKind, startSec: Double) {
        engine?.stop()
        videoHostView.subviews.forEach { $0.removeFromSuperview() }

        let newEngine: ShellPlayerEngine
        #if canImport(KSPlayer)
        if kind == .ksplayer {
            newEngine = KSShellPlayerEngine()
            activeEngineKind = .ksplayer
        } else {
            newEngine = AVShellPlayerEngine(localProxy: localProxy)
            activeEngineKind = .avplayer
        }
        #else
        newEngine = AVShellPlayerEngine(localProxy: localProxy)
        activeEngineKind = .avplayer
        #endif

        self.engine = newEngine
        let host = newEngine.view
        host.translatesAutoresizingMaskIntoConstraints = false
        videoHostView.addSubview(host)
        NSLayoutConstraint.activate([
            host.topAnchor.constraint(equalTo: videoHostView.topAnchor),
            host.leadingAnchor.constraint(equalTo: videoHostView.leadingAnchor),
            host.bottomAnchor.constraint(equalTo: videoHostView.bottomAnchor),
            host.trailingAnchor.constraint(equalTo: videoHostView.trailingAnchor),
        ])

        newEngine.onEvent = { [weak self] event in
            self?.handleEngineEvent(event)
        }

        updateEngineButtons()
        newEngine.setAspectMode(currentAspect)
        newEngine.setRate(currentSpeed)

        guard let url = URL(string: payload.url) else {
            emitTerminalEvent(PlayerBridgeEvent(type: "error", message: "无效的播放地址"))
            dismiss(animated: true)
            return
        }

        loadingSpinner.startAnimating()
        newEngine.load(url: url, headers: payload.headers, startSec: startSec)
        updateNowPlayingInfo()
    }

    private func handleEngineEvent(_ event: ShellPlayerEvent) {
        switch event {
        case .ready(let dur):
            if dur > 0 {
                totalDuration = dur
            }
            loadingSpinner.stopAnimating()
            isBuffering = false
            updateTransportUi()
            updateNowPlayingInfo()

        case .buffering(let buffering):
            isBuffering = buffering
            if buffering {
                loadingSpinner.startAnimating()
            } else {
                loadingSpinner.stopAnimating()
            }

        case .progress(let cur, let dur, let buf):
            currentPosition = cur
            if dur > 0 { totalDuration = dur }
            bufferedPosition = buf
            updateTransportUi()
            refreshExternalSubtitle(at: cur)
            maybeEmitPeriodicProgress()

        case .mediaStats(let stats):
            latestStats = stats
            updateStatsUi(stats)

        case .subtitleText(let text):
            // Only show embedded subtitle if no external subtitle is actively selected
            if activeExternalSubUrl == nil {
                subtitleLabel.text = text
                subtitleLabel.isHidden = (text == nil || text?.isEmpty == true)
            }

        case .subtitleImage(let image):
            if activeExternalSubUrl == nil {
                subtitleImageView.image = image
                subtitleImageView.isHidden = (image == nil)
            }

        case .ended:
            emitTerminalEvent(PlayerBridgeEvent(
                type: "ended",
                currentTime: totalDuration > 0 ? totalDuration : currentPosition,
                duration: totalDuration
            ))
            dismiss(animated: true)

        case .failed(let message):
            // Automatic fallback: if AVPlayer failed (e.g. MKV/FLV), switch seamlessly to KSPlayer!
            if activeEngineKind == .avplayer && ShellEngineKind.isKSPlayerAvailable {
                showHud("AVPlayer 不支持该封装，自动切换 KSPlayer…")
                startEngine(.ksplayer, startSec: currentPosition)
                return
            }
            loadingSpinner.stopAnimating()
            showHud("播放失败：\(message)")
            emitTerminalEvent(PlayerBridgeEvent(
                type: "error",
                currentTime: currentPosition,
                duration: totalDuration,
                message: message
            ))
            dismiss(animated: true)
        }
    }

    private func maybeEmitPeriodicProgress() {
        let now = Date().timeIntervalSince1970
        guard now - lastProgressEmitTime >= 5.0 else { return }
        lastProgressEmitTime = now
        onEvent(PlayerBridgeEvent(
            type: "progress",
            currentTime: currentPosition,
            duration: totalDuration
        ))
    }

    private func emitTerminalEvent(_ event: PlayerBridgeEvent) {
        guard !hasReportedTerminalEvent else { return }
        hasReportedTerminalEvent = true
        onEvent(event)
    }

    private func cleanupPlayer(emitClosedIfNeeded: Bool) {
        hideOsdWorkItem?.cancel()
        hideHudWorkItem?.cancel()
        clearRemoteCommands()
        let finalPos = engine?.currentTime ?? currentPosition
        let finalDur = max(engine?.duration ?? 0, totalDuration)
        engine?.stop()
        engine = nil
        if emitClosedIfNeeded {
            emitTerminalEvent(PlayerBridgeEvent(
                type: "closed",
                currentTime: finalPos,
                duration: finalDur
            ))
        }
    }

    // MARK: - UI Setup

    private func setupLayout() {
        view.addSubview(hiddenVolumeView)

        videoHostView.backgroundColor = .black
        videoHostView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(videoHostView)

        subtitleImageView.contentMode = .scaleAspectFit
        subtitleImageView.isUserInteractionEnabled = false
        subtitleImageView.isHidden = true
        subtitleImageView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(subtitleImageView)

        subtitleLabel.font = .systemFont(ofSize: 18, weight: .semibold)
        subtitleLabel.textColor = .white
        subtitleLabel.textAlignment = .center
        subtitleLabel.numberOfLines = 0
        subtitleLabel.layer.shadowColor = UIColor.black.cgColor
        subtitleLabel.layer.shadowRadius = 3
        subtitleLabel.layer.shadowOpacity = 0.95
        subtitleLabel.layer.shadowOffset = CGSize(width: 0, height: 1)
        subtitleLabel.isHidden = true
        subtitleLabel.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(subtitleLabel)

        loadingSpinner.color = UIColor(red: 0.984, green: 0.749, blue: 0.141, alpha: 1)
        loadingSpinner.hidesWhenStopped = true
        loadingSpinner.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(loadingSpinner)

        centerHudLabel.font = .monospacedDigitSystemFont(ofSize: 15, weight: .semibold)
        centerHudLabel.textColor = .white
        centerHudLabel.backgroundColor = UIColor.black.withAlphaComponent(0.72)
        centerHudLabel.textAlignment = .center
        centerHudLabel.layer.cornerRadius = 10
        centerHudLabel.layer.masksToBounds = true
        centerHudLabel.isHidden = true
        centerHudLabel.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(centerHudLabel)

        osdContainer.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(osdContainer)

        topBar.backgroundColor = UIColor.black.withAlphaComponent(0.55)
        topBar.translatesAutoresizingMaskIntoConstraints = false
        osdContainer.addSubview(topBar)

        bottomBar.backgroundColor = UIColor.black.withAlphaComponent(0.62)
        bottomBar.translatesAutoresizingMaskIntoConstraints = false
        osdContainer.addSubview(bottomBar)

        // Top Bar Controls
        configureIconButton(backButton, systemName: "chevron.left", size: 18, action: #selector(handleBackTap))
        titleLabel.text = payload.title
        titleLabel.font = .systemFont(ofSize: 15, weight: .semibold)
        titleLabel.textColor = .white
        titleLabel.lineBreakMode = .byTruncatingTail
        titleLabel.translatesAutoresizingMaskIntoConstraints = false

        var statsBtnCfg = UIButton.Configuration.plain()
        statsBtnCfg.title = "点击查看实时解码信息"
        statsBtnCfg.baseForegroundColor = UIColor(red: 0.52, green: 0.94, blue: 0.72, alpha: 0.92)
        statsBtnCfg.contentInsets = NSDirectionalEdgeInsets(top: 1, leading: 0, bottom: 0, trailing: 4)
        statsBtnCfg.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { incoming in
            var out = incoming
            out.font = .monospacedDigitSystemFont(ofSize: 11, weight: .medium)
            return out
        }
        statsBadgeButton.configuration = statsBtnCfg
        statsBadgeButton.contentHorizontalAlignment = .leading
        statsBadgeButton.addTarget(self, action: #selector(handleToggleStatsPanel), for: .touchUpInside)
        statsBadgeButton.isHidden = true
        statsBadgeButton.translatesAutoresizingMaskIntoConstraints = false

        let titleColumn = UIStackView(arrangedSubviews: [titleLabel, statsBadgeButton])
        titleColumn.axis = .vertical
        titleColumn.alignment = .leading
        titleColumn.spacing = 1
        titleColumn.translatesAutoresizingMaskIntoConstraints = false
        titleColumn.setContentHuggingPriority(.defaultLow, for: .horizontal)
        titleColumn.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

        configurePillButton(engineButton, title: activeEngineKind.badgeLabel, action: #selector(handleToggleEngine))
        configureIconButton(pipButton, systemName: "pip.enter", size: 17, action: #selector(handleTogglePiP))
        airplayPicker.tintColor = .white
        airplayPicker.activeTintColor = UIColor(red: 0.984, green: 0.749, blue: 0.141, alpha: 1)
        airplayPicker.translatesAutoresizingMaskIntoConstraints = false
        configurePillButton(externalButton, title: "外部播放", action: #selector(handleOpenExternalMenu))

        let topStack = UIStackView(arrangedSubviews: [backButton, titleColumn, engineButton, pipButton, airplayPicker, externalButton])
        topStack.axis = .horizontal
        topStack.alignment = .center
        topStack.spacing = 10
        topStack.translatesAutoresizingMaskIntoConstraints = false
        topBar.addSubview(topStack)

        // Floating Real-Time Playback Diagnostics Panel (visible even when OSD hides)
        statsPanelView.backgroundColor = UIColor(red: 0.06, green: 0.07, blue: 0.10, alpha: 0.86)
        statsPanelView.layer.cornerRadius = 12
        statsPanelView.layer.borderWidth = 1
        statsPanelView.layer.borderColor = UIColor.white.withAlphaComponent(0.14).cgColor
        statsPanelView.isHidden = true
        statsPanelView.translatesAutoresizingMaskIntoConstraints = false
        let panelTap = UITapGestureRecognizer(target: self, action: #selector(handleToggleStatsPanel))
        statsPanelView.addGestureRecognizer(panelTap)
        view.addSubview(statsPanelView)

        statsPanelLabel.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
        statsPanelLabel.textColor = UIColor.white.withAlphaComponent(0.92)
        statsPanelLabel.numberOfLines = 0
        statsPanelLabel.translatesAutoresizingMaskIntoConstraints = false
        statsPanelView.addSubview(statsPanelLabel)

        // Bottom Bar Controls
        timeLabel.font = .monospacedDigitSystemFont(ofSize: 12, weight: .medium)
        timeLabel.textColor = .white
        timeLabel.text = "00:00"
        timeLabel.translatesAutoresizingMaskIntoConstraints = false

        durationLabel.font = .monospacedDigitSystemFont(ofSize: 12, weight: .medium)
        durationLabel.textColor = UIColor.white.withAlphaComponent(0.75)
        durationLabel.text = "00:00"
        durationLabel.translatesAutoresizingMaskIntoConstraints = false

        seekSlider.minimumValue = 0
        seekSlider.maximumValue = 1
        seekSlider.minimumTrackTintColor = UIColor(red: 0.984, green: 0.749, blue: 0.141, alpha: 1)
        seekSlider.maximumTrackTintColor = UIColor.white.withAlphaComponent(0.25)
        seekSlider.addTarget(self, action: #selector(handleSliderTouchDown), for: .touchDown)
        seekSlider.addTarget(self, action: #selector(handleSliderValueChanged), for: .valueChanged)
        seekSlider.addTarget(self, action: #selector(handleSliderTouchUp), for: [.touchUpInside, .touchUpOutside, .touchCancel])
        seekSlider.translatesAutoresizingMaskIntoConstraints = false

        let sliderRow = UIStackView(arrangedSubviews: [timeLabel, seekSlider, durationLabel])
        sliderRow.axis = .horizontal
        sliderRow.alignment = .center
        sliderRow.spacing = 10
        sliderRow.translatesAutoresizingMaskIntoConstraints = false

        configureIconButton(prevButton, systemName: "backward.end.fill", size: 17, action: #selector(handlePrevEpisode))
        configureIconButton(rewindButton, systemName: "gobackward.10", size: 19, action: #selector(handleRewind))
        configureIconButton(playPauseButton, systemName: "pause.fill", size: 22, action: #selector(handlePlayPause))
        configureIconButton(forwardButton, systemName: "goforward.10", size: 19, action: #selector(handleForward))
        configureIconButton(nextButton, systemName: "forward.end.fill", size: 17, action: #selector(handleNextEpisode))
        prevButton.isHidden = !payload.hasPrev
        nextButton.isHidden = !payload.hasNext

        configurePillButton(speedButton, title: "1.0x", action: #selector(handleSpeedTap))
        configurePillButton(aspectButton, title: currentAspect.label, action: #selector(handleAspectTap))
        configurePillButton(tracksButton, title: "音轨/字幕", action: #selector(handleTracksTap))

        hintLabel.text = "左滑亮度 · 右滑音量 · 横滑进度 · 长按 2x"
        hintLabel.font = .systemFont(ofSize: 11)
        hintLabel.textColor = UIColor.white.withAlphaComponent(0.55)
        hintLabel.translatesAutoresizingMaskIntoConstraints = false

        let spacer = UIView()
        spacer.setContentHuggingPriority(.defaultLow, for: .horizontal)

        let controlsRow = UIStackView(arrangedSubviews: [
            prevButton, rewindButton, playPauseButton, forwardButton, nextButton,
            spacer,
            speedButton, aspectButton, tracksButton,
        ])
        controlsRow.axis = .horizontal
        controlsRow.alignment = .center
        controlsRow.spacing = 10
        controlsRow.translatesAutoresizingMaskIntoConstraints = false

        let bottomStack = UIStackView(arrangedSubviews: [sliderRow, controlsRow, hintLabel])
        bottomStack.axis = .vertical
        bottomStack.spacing = 8
        bottomStack.translatesAutoresizingMaskIntoConstraints = false
        bottomBar.addSubview(bottomStack)

        NSLayoutConstraint.activate([
            videoHostView.topAnchor.constraint(equalTo: view.topAnchor),
            videoHostView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            videoHostView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            videoHostView.trailingAnchor.constraint(equalTo: view.trailingAnchor),

            subtitleImageView.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 24),
            subtitleImageView.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -24),
            subtitleImageView.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -28),
            subtitleImageView.heightAnchor.constraint(lessThanOrEqualTo: view.heightAnchor, multiplier: 0.25),

            subtitleLabel.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 28),
            subtitleLabel.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -28),
            subtitleLabel.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -26),

            loadingSpinner.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            loadingSpinner.centerYAnchor.constraint(equalTo: view.centerYAnchor),

            centerHudLabel.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            centerHudLabel.centerYAnchor.constraint(equalTo: view.centerYAnchor, constant: -42),
            centerHudLabel.widthAnchor.constraint(greaterThanOrEqualToConstant: 120),
            centerHudLabel.heightAnchor.constraint(equalToConstant: 38),

            osdContainer.topAnchor.constraint(equalTo: view.topAnchor),
            osdContainer.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            osdContainer.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            osdContainer.trailingAnchor.constraint(equalTo: view.trailingAnchor),

            topBar.topAnchor.constraint(equalTo: osdContainer.topAnchor),
            topBar.leadingAnchor.constraint(equalTo: osdContainer.leadingAnchor),
            topBar.trailingAnchor.constraint(equalTo: osdContainer.trailingAnchor),

            topStack.topAnchor.constraint(equalTo: topBar.safeAreaLayoutGuide.topAnchor, constant: 10),
            topStack.leadingAnchor.constraint(equalTo: topBar.safeAreaLayoutGuide.leadingAnchor, constant: 14),
            topStack.trailingAnchor.constraint(equalTo: topBar.safeAreaLayoutGuide.trailingAnchor, constant: -14),
            topStack.bottomAnchor.constraint(equalTo: topBar.bottomAnchor, constant: -10),
            airplayPicker.widthAnchor.constraint(equalToConstant: 32),
            airplayPicker.heightAnchor.constraint(equalToConstant: 32),

            statsPanelView.topAnchor.constraint(equalTo: topBar.bottomAnchor, constant: 10),
            statsPanelView.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -14),
            statsPanelView.widthAnchor.constraint(lessThanOrEqualToConstant: 320),
            statsPanelLabel.topAnchor.constraint(equalTo: statsPanelView.topAnchor, constant: 10),
            statsPanelLabel.leadingAnchor.constraint(equalTo: statsPanelView.leadingAnchor, constant: 12),
            statsPanelLabel.trailingAnchor.constraint(equalTo: statsPanelView.trailingAnchor, constant: -12),
            statsPanelLabel.bottomAnchor.constraint(equalTo: statsPanelView.bottomAnchor, constant: -10),

            bottomBar.leadingAnchor.constraint(equalTo: osdContainer.leadingAnchor),
            bottomBar.trailingAnchor.constraint(equalTo: osdContainer.trailingAnchor),
            bottomBar.bottomAnchor.constraint(equalTo: osdContainer.bottomAnchor),

            bottomStack.topAnchor.constraint(equalTo: bottomBar.topAnchor, constant: 10),
            bottomStack.leadingAnchor.constraint(equalTo: bottomBar.safeAreaLayoutGuide.leadingAnchor, constant: 16),
            bottomStack.trailingAnchor.constraint(equalTo: bottomBar.safeAreaLayoutGuide.trailingAnchor, constant: -16),
            bottomStack.bottomAnchor.constraint(equalTo: bottomBar.safeAreaLayoutGuide.bottomAnchor, constant: -8),
        ])
    }

    private func configureIconButton(_ button: UIButton, systemName: String, size: CGFloat, action: Selector) {
        let cfg = UIImage.SymbolConfiguration(pointSize: size, weight: .semibold)
        button.setImage(UIImage(systemName: systemName, withConfiguration: cfg), for: .normal)
        button.tintColor = .white
        button.addTarget(self, action: action, for: .touchUpInside)
        button.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            button.widthAnchor.constraint(greaterThanOrEqualToConstant: 36),
            button.heightAnchor.constraint(equalToConstant: 36),
        ])
    }

    private func configurePillButton(_ button: UIButton, title: String, action: Selector) {
        var config = UIButton.Configuration.filled()
        config.title = title
        config.baseBackgroundColor = UIColor.white.withAlphaComponent(0.14)
        config.baseForegroundColor = .white
        config.cornerStyle = .capsule
        config.contentInsets = NSDirectionalEdgeInsets(top: 5, leading: 10, bottom: 5, trailing: 10)
        config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { incoming in
            var out = incoming
            out.font = .systemFont(ofSize: 12, weight: .semibold)
            return out
        }
        button.configuration = config
        button.addTarget(self, action: action, for: .touchUpInside)
        button.translatesAutoresizingMaskIntoConstraints = false
    }

    private func updateEngineButtons() {
        var cfg = engineButton.configuration
        cfg?.title = activeEngineKind.badgeLabel
        engineButton.configuration = cfg
        engineButton.isHidden = !ShellEngineKind.isKSPlayerAvailable
        pipButton.isHidden = !(engine?.supportsPiP ?? false)
    }

    private func updateTransportUi() {
        let playing = engine?.isPlaying ?? false
        let iconName = playing ? "pause.fill" : "play.fill"
        let cfg = UIImage.SymbolConfiguration(pointSize: 22, weight: .semibold)
        playPauseButton.setImage(UIImage(systemName: iconName, withConfiguration: cfg), for: .normal)

        if !isScrubbing {
            timeLabel.text = Self.formatTime(currentPosition)
            durationLabel.text = Self.formatTime(totalDuration)
            if totalDuration > 0 {
                seekSlider.value = Float(min(max(currentPosition / totalDuration, 0), 1))
            }
        }
        pipButton.isHidden = !(engine?.supportsPiP ?? false)
    }

    // MARK: - Gestures

    private func setupGestures() {
        let singleTap = UITapGestureRecognizer(target: self, action: #selector(handleSingleTap(_:)))
        singleTap.numberOfTapsRequired = 1
        singleTap.delegate = self

        let doubleTap = UITapGestureRecognizer(target: self, action: #selector(handleDoubleTap(_:)))
        doubleTap.numberOfTapsRequired = 2
        doubleTap.delegate = self
        singleTap.require(toFail: doubleTap)

        let pan = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
        pan.delegate = self

        let longPress = UILongPressGestureRecognizer(target: self, action: #selector(handleLongPress(_:)))
        longPress.minimumPressDuration = 0.45
        longPress.delegate = self

        view.addGestureRecognizer(singleTap)
        view.addGestureRecognizer(doubleTap)
        view.addGestureRecognizer(pan)
        view.addGestureRecognizer(longPress)
    }

    private func triggerDoubleTapSeek(direction: Int) {
        let now = CACurrentMediaTime()
        if doubleTapComboDir == direction && now < doubleTapComboExpiresAt {
            doubleTapComboTotalSec += 10
        } else {
            doubleTapComboDir = direction
            doubleTapComboTotalSec = 10
        }
        doubleTapComboExpiresAt = now + 0.65
        let delta = Double(direction * 10)
        let target: Double
        if totalDuration > 0 {
            target = min(max(currentPosition + delta, 0), totalDuration)
        } else {
            target = max(0, currentPosition + delta)
        }
        currentPosition = target
        engine?.seek(to: target)
        updateTransportUi()
        let label = direction < 0
            ? "« 快退 \(doubleTapComboTotalSec) 秒"
            : "快进 \(doubleTapComboTotalSec) 秒 »"
        showHud(label)
    }

    @objc private func handleSingleTap(_ recognizer: UITapGestureRecognizer) {
        let now = CACurrentMediaTime()
        if doubleTapComboDir != 0 && now < doubleTapComboExpiresAt {
            let width = max(view.bounds.width, 1)
            let relX = recognizer.location(in: view).x / width
            let tapDir = relX < 0.35 ? -1 : (relX > 0.65 ? 1 : 0)
            if tapDir == doubleTapComboDir {
                triggerDoubleTapSeek(direction: tapDir)
                return
            }
        }
        setOsdVisible(!isOsdVisible)
    }

    @objc private func handleDoubleTap(_ recognizer: UITapGestureRecognizer) {
        let width = max(view.bounds.width, 1)
        let relX = recognizer.location(in: view).x / width
        if relX < 0.35 {
            triggerDoubleTapSeek(direction: -1)
        } else if relX > 0.65 {
            triggerDoubleTapSeek(direction: 1)
        } else {
            doubleTapComboDir = 0
            doubleTapComboTotalSec = 0
            doubleTapComboExpiresAt = 0
            handlePlayPause()
            showHud((engine?.isPlaying ?? false) ? "继续播放" : "已暂停")
        }
    }

    @objc private func handleLongPress(_ recognizer: UILongPressGestureRecognizer) {
        switch recognizer.state {
        case .began:
            preBoostSpeed = currentSpeed
            isBoostSpeedActive = true
            let boostRate: Float = max(2.0, currentSpeed)
            engine?.setRate(boostRate)
            showHud(String(format: "快进 %.1fx ▶▶", boostRate), autoHide: false)
        case .ended, .cancelled, .failed:
            guard isBoostSpeedActive else { return }
            isBoostSpeedActive = false
            engine?.setRate(preBoostSpeed)
            hideHudNow()
        default:
            break
        }
    }

    @objc private func handlePan(_ recognizer: UIPanGestureRecognizer) {
        let loc = recognizer.location(in: view)
        let translation = recognizer.translation(in: view)

        switch recognizer.state {
        case .began:
            panMode = .none
            panStartPoint = loc
            panStartBrightness = UIScreen.main.brightness
            panStartVolume = currentSystemVolume()
            panStartTime = currentPosition
            pendingSeekTarget = nil

        case .changed:
            if panMode == .none {
                let dx = abs(translation.x)
                let dy = abs(translation.y)
                guard max(dx, dy) > 12 else { return }
                if dx > dy {
                    panMode = .seek
                } else if panStartPoint.x < view.bounds.width * 0.5 {
                    panMode = .brightness
                } else {
                    panMode = .volume
                }
            }

            switch panMode {
            case .brightness:
                let delta = -translation.y / max(view.bounds.height * 0.65, 200)
                let next = min(max(panStartBrightness + delta, 0.01), 1.0)
                UIScreen.main.brightness = next
                showHud("亮度 \(Int((next * 100).rounded()))%", autoHide: false)

            case .volume:
                let delta = Float(-translation.y / max(view.bounds.height * 0.65, 200))
                let next = min(max(panStartVolume + delta, 0.0), 1.0)
                setSystemVolume(next)
                showHud("音量 \(Int((next * 100).rounded()))%", autoHide: false)

            case .seek:
                guard totalDuration > 0 else { return }
                let ratio = Double(translation.x / max(view.bounds.width, 300))
                let deltaSec = ratio * min(max(totalDuration * 0.35, 60), 240)
                let target = min(max(panStartTime + deltaSec, 0), totalDuration)
                pendingSeekTarget = target
                let sign = deltaSec >= 0 ? "+" : "-"
                showHud("\(Self.formatTime(target)) / \(Self.formatTime(totalDuration)) (\(sign)\(Int(abs(deltaSec)))s)", autoHide: false)

            case .none:
                break
            }

        case .ended, .cancelled, .failed:
            if panMode == .seek, let target = pendingSeekTarget {
                engine?.seek(to: target)
                currentPosition = target
                updateTransportUi()
            }
            panMode = .none
            pendingSeekTarget = nil
            scheduleHideHud()

        default:
            break
        }
    }

    // MARK: - Actions

    @objc private func handleBackTap() {
        cleanupPlayer(emitClosedIfNeeded: true)
        dismiss(animated: true)
    }

    @objc private func handlePlayPause() {
        if engine?.isPlaying == true {
            engine?.pause()
            onEvent(PlayerBridgeEvent(type: "progress", currentTime: currentPosition, duration: totalDuration))
        } else {
            engine?.play()
        }
        updateTransportUi()
        scheduleHideOsd()
    }

    @objc private func handleRewind() {
        let target = max(0, currentPosition - 10)
        engine?.seek(to: target)
        showHud("快退 10 秒")
        scheduleHideOsd()
    }

    @objc private func handleForward() {
        let target = totalDuration > 0 ? min(totalDuration, currentPosition + 10) : currentPosition + 10
        engine?.seek(to: target)
        showHud("快进 10 秒")
        scheduleHideOsd()
    }

    @objc private func handlePrevEpisode() {
        emitTerminalEvent(PlayerBridgeEvent(type: "prev", currentTime: currentPosition, duration: totalDuration))
        cleanupPlayer(emitClosedIfNeeded: false)
        dismiss(animated: true)
    }

    @objc private func handleNextEpisode() {
        emitTerminalEvent(PlayerBridgeEvent(type: "next", currentTime: currentPosition, duration: totalDuration))
        cleanupPlayer(emitClosedIfNeeded: false)
        dismiss(animated: true)
    }

    @objc private func handleToggleEngine() {
        guard ShellEngineKind.isKSPlayerAvailable else { return }
        let target: ShellEngineKind = activeEngineKind == .ksplayer ? .avplayer : .ksplayer
        showHud("切换至 \(target.badgeLabel)")
        startEngine(target, startSec: currentPosition)
        scheduleHideOsd()
    }

    @objc private func handleTogglePiP() {
        engine?.togglePiP()
    }

    @objc private func handleToggleStatsPanel() {
        isStatsPanelVisible.toggle()
        statsPanelView.isHidden = !isStatsPanelVisible
        if isStatsPanelVisible, let stats = latestStats {
            updateStatsUi(stats)
        }
        scheduleHideOsd()
    }

    private func updateStatsUi(_ stats: ShellMediaStats) {
        let compact = stats.compactBadgeText
        if !compact.isEmpty {
            var cfg = statsBadgeButton.configuration
            cfg?.title = compact
            statsBadgeButton.configuration = cfg
            statsBadgeButton.isHidden = false
        }
        if isStatsPanelVisible {
            let text = stats.diagnosticLines
                .map { "\($0.0)：\($0.1)" }
                .joined(separator: "\n")
            statsPanelLabel.text = "实时播放诊断（轻点关闭）\n\(text)"
        }
    }

    @objc private func handleSpeedTap() {
        let sheet = UIAlertController(title: "播放倍速", message: nil, preferredStyle: .actionSheet)
        for rate in speedOptions {
            let label = rate == currentSpeed ? "✓ \(formatRate(rate))" : formatRate(rate)
            sheet.addAction(UIAlertAction(title: label, style: .default) { [weak self] _ in
                guard let self else { return }
                self.currentSpeed = rate
                self.engine?.setRate(rate)
                var cfg = self.speedButton.configuration
                cfg?.title = self.formatRate(rate)
                self.speedButton.configuration = cfg
                self.showHud("倍速 \(self.formatRate(rate))")
            })
        }
        sheet.addAction(UIAlertAction(title: "取消", style: .cancel))
        presentActionSheet(sheet, sourceView: speedButton)
    }

    @objc private func handleAspectTap() {
        currentAspect = currentAspect.next
        engine?.setAspectMode(currentAspect)
        var cfg = aspectButton.configuration
        cfg?.title = currentAspect.label
        aspectButton.configuration = cfg
        showHud("画面比例：\(currentAspect.label)")
        scheduleHideOsd()
    }

    @objc private func handleTracksTap() {
        let sheet = UIAlertController(title: "音轨与字幕", message: nil, preferredStyle: .actionSheet)

        let audioList = engine?.audioTracks() ?? []
        for track in audioList {
            let prefix = track.isSelected ? "✓ " : ""
            sheet.addAction(UIAlertAction(title: "\(prefix)音轨：\(track.name)", style: .default) { [weak self] _ in
                self?.engine?.selectAudioTrack(id: track.id)
                self?.showHud("已切音轨：\(track.name)")
            })
        }

        let embeddedSubs = engine?.embeddedSubtitleTracks() ?? []
        for sub in embeddedSubs {
            let isSelected = sub.isSelected && activeExternalSubUrl == nil
            let prefix = isSelected ? "✓ " : ""
            sheet.addAction(UIAlertAction(title: "\(prefix)内嵌字幕：\(sub.name)", style: .default) { [weak self] _ in
                self?.activeExternalSubUrl = nil
                self?.engine?.selectEmbeddedSubtitle(id: sub.id)
                self?.showHud("已选字幕：\(sub.name)")
            })
        }

        for ext in payload.subs {
            let isSelected = activeExternalSubUrl == ext.url
            let prefix = isSelected ? "✓ " : ""
            sheet.addAction(UIAlertAction(title: "\(prefix)外挂字幕：\(ext.name)", style: .default) { [weak self] _ in
                self?.selectExternalSubtitle(ext)
            })
        }

        sheet.addAction(UIAlertAction(title: "关闭字幕", style: .destructive) { [weak self] _ in
            self?.activeExternalSubUrl = nil
            self?.engine?.selectEmbeddedSubtitle(id: nil)
            self?.subtitleLabel.text = nil
            self?.subtitleLabel.isHidden = true
            self?.subtitleImageView.image = nil
            self?.subtitleImageView.isHidden = true
            self?.showHud("已关闭字幕")
        })

        sheet.addAction(UIAlertAction(title: "取消", style: .cancel))
        presentActionSheet(sheet, sourceView: tracksButton)
    }

    @objc private func handleOpenExternalMenu() {
        let sheet = UIAlertController(
            title: "外部播放器打开",
            message: "若流需自定义请求头，将自动通过本机 127.0.0.1 直连代理转发（0 VPS 流量）",
            preferredStyle: .actionSheet
        )
        let streamUrl: String
        if !payload.headers.isEmpty {
            streamUrl = localProxy.registerRule(url: payload.url, headers: payload.headers)
        } else {
            streamUrl = payload.url
        }

        for app in ExternalIosPlayerApp.allCases {
            let suffix = app.isInstalled ? "" : "（未检测到）"
            sheet.addAction(UIAlertAction(title: "\(app.displayName)\(suffix)", style: .default) { [weak self] _ in
                guard let url = app.launchUrl(streamUrl: streamUrl, title: self?.payload.title) else { return }
                self?.engine?.pause()
                UIApplication.shared.open(url)
            })
        }

        sheet.addAction(UIAlertAction(title: "复制播放地址", style: .default) { [weak self] _ in
            UIPasteboard.general.string = streamUrl
            self?.showHud("已复制地址")
        })
        sheet.addAction(UIAlertAction(title: "取消", style: .cancel))
        presentActionSheet(sheet, sourceView: externalButton)
    }

    @objc private func handleSliderTouchDown() {
        isScrubbing = true
        hideOsdWorkItem?.cancel()
    }

    @objc private func handleSliderValueChanged() {
        guard totalDuration > 0 else { return }
        let target = Double(seekSlider.value) * totalDuration
        timeLabel.text = Self.formatTime(target)
        showHud("\(Self.formatTime(target)) / \(Self.formatTime(totalDuration))", autoHide: false)
    }

    @objc private func handleSliderTouchUp() {
        isScrubbing = false
        if totalDuration > 0 {
            let target = Double(seekSlider.value) * totalDuration
            engine?.seek(to: target)
            currentPosition = target
        }
        scheduleHideHud()
        scheduleHideOsd()
    }

    // MARK: - External Subtitles

    private func preloadFirstExternalSubtitleIfNeeded() {
        guard let first = payload.subs.first else { return }
        selectExternalSubtitle(first, silent: true)
    }

    private func selectExternalSubtitle(_ sub: ExternalSubtitleItem, silent: Bool = false) {
        engine?.selectEmbeddedSubtitle(id: nil)
        subtitleImageView.isHidden = true
        activeExternalSubUrl = sub.url

        if externalSubCues[sub.url] != nil {
            refreshExternalSubtitle(at: currentPosition)
            if !silent { showHud("已选字幕：\(sub.name)") }
            return
        }

        guard let url = URL(string: sub.url) else { return }
        Task { [weak self] in
            var req = URLRequest(url: url)
            for (k, v) in self?.payload.headers ?? [:] {
                req.setValue(v, forHTTPHeaderField: k)
            }
            guard let (data, _) = try? await URLSession.shared.data(for: req) else { return }
            let text = String(data: data, encoding: .utf8)
                ?? String(data: data, encoding: .isoLatin1)
                ?? ""
            let cues = ExternalSubtitleParser.parse(text: text)
            await MainActor.run {
                guard let self else { return }
                self.externalSubCues[sub.url] = cues
                if self.activeExternalSubUrl == sub.url {
                    self.refreshExternalSubtitle(at: self.currentPosition)
                    if !silent { self.showHud("已加载字幕：\(sub.name)") }
                }
            }
        }
    }

    private func refreshExternalSubtitle(at time: Double) {
        guard let url = activeExternalSubUrl, let cues = externalSubCues[url] else { return }
        let text = ExternalSubtitleParser.activeText(in: cues, at: time)
        subtitleLabel.text = text
        subtitleLabel.isHidden = (text == nil)
    }

    // MARK: - OSD / HUD / Helpers

    private func setOsdVisible(_ visible: Bool) {
        isOsdVisible = visible
        osdContainer.isUserInteractionEnabled = visible
        UIView.animate(withDuration: 0.2) {
            self.osdContainer.alpha = visible ? 1 : 0
        }
        setNeedsUpdateOfHomeIndicatorAutoHidden()
        if visible {
            scheduleHideOsd()
        } else {
            hideOsdWorkItem?.cancel()
        }
    }

    private func scheduleHideOsd() {
        hideOsdWorkItem?.cancel()
        let item = DispatchWorkItem { [weak self] in
            guard let self, !self.isScrubbing else { return }
            self.setOsdVisible(false)
        }
        hideOsdWorkItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + 4.0, execute: item)
    }

    private func showHud(_ text: String, autoHide: Bool = true) {
        centerHudLabel.text = "  \(text)  "
        centerHudLabel.isHidden = false
        hideHudWorkItem?.cancel()
        if autoHide {
            scheduleHideHud()
        }
    }

    private func scheduleHideHud() {
        hideHudWorkItem?.cancel()
        let item = DispatchWorkItem { [weak self] in
            self?.centerHudLabel.isHidden = true
        }
        hideHudWorkItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2, execute: item)
    }

    private func hideHudNow() {
        hideHudWorkItem?.cancel()
        centerHudLabel.isHidden = true
    }

    private func presentActionSheet(_ sheet: UIAlertController, sourceView: UIView) {
        if let pop = sheet.popoverPresentationController {
            pop.sourceView = sourceView
            pop.sourceRect = sourceView.bounds
        }
        present(sheet, animated: true)
    }

    private func currentSystemVolume() -> Float {
        if let slider = hiddenVolumeView.subviews.first(where: { $0 is UISlider }) as? UISlider {
            return slider.value
        }
        return AVAudioSession.sharedInstance().outputVolume
    }

    private func setSystemVolume(_ value: Float) {
        if let slider = hiddenVolumeView.subviews.first(where: { $0 is UISlider }) as? UISlider {
            slider.value = value
        }
    }

    private func formatRate(_ rate: Float) -> String {
        if abs(rate - rate.rounded()) < 0.01 {
            return String(format: "%.1fx", rate)
        }
        return String(format: "%.2gx", rate)
    }

    static func formatTime(_ seconds: Double) -> String {
        guard seconds.isFinite && seconds >= 0 else { return "00:00" }
        let total = Int(seconds.rounded())
        let h = total / 3600
        let m = (total % 3600) / 60
        let s = total % 60
        if h > 0 {
            return String(format: "%d:%02d:%02d", h, m, s)
        }
        return String(format: "%02d:%02d", m, s)
    }

    // MARK: - Lock Screen / Control Center Now Playing

    private func setupRemoteCommands() {
        let center = MPRemoteCommandCenter.shared()
        center.playCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.engine?.play() }
            return .success
        }
        center.pauseCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.engine?.pause() }
            return .success
        }
        center.skipForwardCommand.preferredIntervals = [10]
        center.skipForwardCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.handleForward() }
            return .success
        }
        center.skipBackwardCommand.preferredIntervals = [10]
        center.skipBackwardCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.handleRewind() }
            return .success
        }
    }

    private func clearRemoteCommands() {
        let center = MPRemoteCommandCenter.shared()
        center.playCommand.removeTarget(nil)
        center.pauseCommand.removeTarget(nil)
        center.skipForwardCommand.removeTarget(nil)
        center.skipBackwardCommand.removeTarget(nil)
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }

    private func updateNowPlayingInfo() {
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: payload.title,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: currentPosition,
            MPNowPlayingInfoPropertyPlaybackRate: (engine?.isPlaying ?? false) ? currentSpeed : 0.0,
        ]
        if totalDuration > 0 {
            info[MPMediaItemPropertyPlaybackDuration] = totalDuration
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }
}

extension NativePlayerViewController: UIGestureRecognizerDelegate {
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        if let touchedView = touch.view {
            if touchedView is UIControl
                || touchedView.isDescendant(of: topBar)
                || touchedView.isDescendant(of: bottomBar)
                || touchedView.isDescendant(of: statsPanelView) {
                return false
            }
        }
        return true
    }
}
