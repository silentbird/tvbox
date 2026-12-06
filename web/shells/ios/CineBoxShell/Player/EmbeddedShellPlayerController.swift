import AVFoundation
import Foundation
import MediaPlayer
import UIKit

struct EmbeddedPlayerBounds: Equatable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double
    let visible: Bool
    let isFixed: Bool
    let rotationDeg: Int

    static let hidden = EmbeddedPlayerBounds(
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        visible: false,
        isFixed: false,
        rotationDeg: 0
    )

    static func parse(from dict: [String: Any]) -> EmbeddedPlayerBounds {
        let x = (dict["x"] as? NSNumber)?.doubleValue ?? 0
        let y = (dict["y"] as? NSNumber)?.doubleValue ?? 0
        let width = max(0, (dict["width"] as? NSNumber)?.doubleValue ?? 0)
        let height = max(0, (dict["height"] as? NSNumber)?.doubleValue ?? 0)
        let visible = (dict["visible"] as? Bool) ?? false
        let isFixed = (dict["isFixed"] as? Bool) ?? false
        let rawRot = (dict["rotationDeg"] as? NSNumber)?.intValue ?? 0
        let rotationDeg: Int
        if rawRot == 90 || rawRot == -90 {
            rotationDeg = rawRot
        } else {
            rotationDeg = 0
        }
        return EmbeddedPlayerBounds(
            x: x.isFinite ? x : 0,
            y: y.isFinite ? y : 0,
            width: width.isFinite ? width : 0,
            height: height.isFinite ? height : 0,
            visible: visible,
            isFixed: isFixed,
            rotationDeg: rotationDeg
        )
    }
}

/// Manages an embedded native dual-engine video surface (`KSPlayer` FFmpeg+VideoToolbox+Metal
/// & Apple `AVPlayer`) positioned directly beneath a transparent `WKWebView`.
///
/// The web UI (`UnifiedPlayerView`) renders controls, Canvas danmaku, subtitles, gestures, and
/// episode switching on top, while this controller seamlessly handles format/codec decoding and
/// transparent engine failover without ever opening a separate player screen.
@MainActor
final class EmbeddedShellPlayerController {
    private let localProxy: LocalStreamProxy
    private let configStore: ServerConfigStore
    private let emitEvent: (_ type: String, _ payload: Any) -> Void

    let hostView: UIView = {
        let v = UIView()
        v.backgroundColor = .black
        v.clipsToBounds = true
        v.isHidden = true
        v.isUserInteractionEnabled = false
        return v
    }()

    private let videoContainerView: UIView = {
        let v = UIView()
        v.backgroundColor = .black
        v.isUserInteractionEnabled = false
        v.translatesAutoresizingMaskIntoConstraints = false
        return v
    }()

    private let subtitleImageView: UIImageView = {
        let iv = UIImageView()
        iv.contentMode = .scaleAspectFit
        iv.isUserInteractionEnabled = false
        iv.isHidden = true
        iv.translatesAutoresizingMaskIntoConstraints = false
        return iv
    }()

    private var engine: ShellPlayerEngine?
    private var activeEngineKind: ShellEngineKind = .avplayer
    private var triedEngines: Set<ShellEngineKind> = []

    private var activeUrl: String = ""
    private var activeHeaders: [String: String] = [:]
    private var activeTitle: String = "CineBox"
    private var activeStartSec: Double = 0
    private var hasActiveSession: Bool = false

    private var currentPosition: Double = 0
    private var totalDuration: Double = 0
    private var isPaused: Bool = false
    private var desiredVolume: Float = 1.0
    private var desiredMuted: Bool = false
    private var desiredRate: Float = 1.0
    private var desiredAspect: VideoAspectMode = .fit

    private var audioTrackMap: [Int: String] = [:]
    private var subTrackMap: [Int: String] = [:]
    private var lastTracksSignature: String = ""
    private var lastMediaInfoSignature: String = ""
    private var lastNowPlayingUpdate: TimeInterval = 0

    // Geometry synchronization with WKWebView scrollView
    private var latestBounds: EmbeddedPlayerBounds = .hidden
    private var anchorScrollOffset: CGPoint = .zero
    private var currentScrollOffset: CGPoint = .zero
    private var isTemporarilySuppressed: Bool = false

    private var remoteCommandsRegistered: Bool = false
    private var playCommandTarget: Any?
    private var pauseCommandTarget: Any?
    private var toggleCommandTarget: Any?
    private var seekCommandTarget: Any?

    init(
        localProxy: LocalStreamProxy,
        configStore: ServerConfigStore,
        emitEvent: @escaping (_ type: String, _ payload: Any) -> Void
    ) {
        self.localProxy = localProxy
        self.configStore = configStore
        self.emitEvent = emitEvent

        hostView.addSubview(videoContainerView)
        hostView.addSubview(subtitleImageView)
        NSLayoutConstraint.activate([
            videoContainerView.topAnchor.constraint(equalTo: hostView.topAnchor),
            videoContainerView.leadingAnchor.constraint(equalTo: hostView.leadingAnchor),
            videoContainerView.bottomAnchor.constraint(equalTo: hostView.bottomAnchor),
            videoContainerView.trailingAnchor.constraint(equalTo: hostView.trailingAnchor),

            subtitleImageView.leadingAnchor.constraint(equalTo: hostView.leadingAnchor, constant: 16),
            subtitleImageView.trailingAnchor.constraint(equalTo: hostView.trailingAnchor, constant: -16),
            subtitleImageView.bottomAnchor.constraint(equalTo: hostView.bottomAnchor, constant: -14),
            subtitleImageView.heightAnchor.constraint(lessThanOrEqualTo: hostView.heightAnchor, multiplier: 0.32),
        ])
    }

    var isActive: Bool { hasActiveSession }

    // MARK: - Playback Commands

    func load(
        url: String,
        headers: [String: String],
        startSec: Double,
        title: String?
    ) {
        let trimmed = url.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            emitEvent("error", ["message": "播放地址为空"])
            return
        }

        localProxy.ensureRunning()
        configureAudioSession()

        activeUrl = trimmed
        activeHeaders = headers
        activeTitle = (title?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false)
            ? title!.trimmingCharacters(in: .whitespacesAndNewlines)
            : "CineBox"
        activeStartSec = max(0, startSec.isFinite ? startSec : 0)
        currentPosition = activeStartSec
        totalDuration = 0
        isPaused = false
        hasActiveSession = true
        triedEngines = []
        audioTrackMap = [:]
        subTrackMap = [:]
        lastTracksSignature = ""
        lastMediaInfoSignature = ""
        subtitleImageView.image = nil
        subtitleImageView.isHidden = true

        setupRemoteCommandsIfNeeded()
        updateIdleTimer()
        applyGeometry()

        let pref = configStore.load().playerEngine
        let initialEngine = ShellEngineKind.resolve(preference: pref, url: trimmed)
        startEngine(initialEngine, startSec: activeStartSec)
    }

    func stop() {
        hasActiveSession = false
        isPaused = true
        engine?.stop()
        engine = nil
        videoContainerView.subviews.forEach { $0.removeFromSuperview() }
        subtitleImageView.image = nil
        subtitleImageView.isHidden = true
        audioTrackMap = [:]
        subTrackMap = [:]
        lastTracksSignature = ""
        lastMediaInfoSignature = ""
        hostView.isHidden = true
        updateIdleTimer()
        clearRemoteCommands()
    }

    func play() {
        guard hasActiveSession else { return }
        configureAudioSession()
        engine?.play()
        isPaused = false
        updateIdleTimer()
        emitEvent("paused", ["paused": false])
        updateNowPlayingInfo(force: true)
    }

    func pause() {
        guard hasActiveSession else { return }
        engine?.pause()
        isPaused = true
        updateIdleTimer()
        emitEvent("paused", ["paused": true])
        updateNowPlayingInfo(force: true)
    }

    func seek(to seconds: Double) {
        guard hasActiveSession, seconds.isFinite else { return }
        let clamped = max(0, totalDuration > 0 ? min(seconds, totalDuration) : seconds)
        currentPosition = clamped
        engine?.seek(to: clamped)
        emitEvent("time", [
            "currentTime": clamped,
            "duration": totalDuration,
        ])
        updateNowPlayingInfo(force: true)
    }

    func setVolume(_ volume: Float) {
        let clamped = max(0, min(1, volume.isFinite ? volume : 1))
        desiredVolume = clamped
        engine?.setVolume(clamped)
    }

    func setMuted(_ muted: Bool) {
        desiredMuted = muted
        engine?.setMuted(muted)
    }

    func setRate(_ rate: Float) {
        let valid = rate.isFinite && rate > 0 ? rate : 1.0
        desiredRate = valid
        engine?.setRate(valid)
        updateNowPlayingInfo(force: true)
    }

    func setFitMode(_ mode: String) {
        switch mode {
        case "cover":
            desiredAspect = .fillCrop
        case "fill":
            desiredAspect = .stretch
        default:
            desiredAspect = .fit
        }
        engine?.setAspectMode(desiredAspect)
    }

    func selectAudio(id: Int) {
        guard let engine, let nativeId = audioTrackMap[id] else { return }
        engine.selectAudioTrack(id: nativeId)
        emitTracksIfChanged(force: true)
    }

    func selectSub(id: Int) {
        guard let engine else { return }
        if id <= 0 {
            engine.selectEmbeddedSubtitle(id: nil)
            subtitleImageView.image = nil
            subtitleImageView.isHidden = true
            emitEvent("subtitle", ["text": NSNull()])
        } else if let nativeId = subTrackMap[id] {
            engine.selectEmbeddedSubtitle(id: nativeId)
        }
        emitTracksIfChanged(force: true)
    }

    func togglePiP() -> Bool {
        guard let engine, engine.supportsPiP else { return false }
        engine.togglePiP()
        return true
    }

    // MARK: - Geometry & Visibility Sync

    func setBounds(_ bounds: EmbeddedPlayerBounds, scrollOffset: CGPoint) {
        latestBounds = bounds
        anchorScrollOffset = scrollOffset
        currentScrollOffset = scrollOffset
        applyGeometry()
    }

    func syncScrollOffset(_ offset: CGPoint) {
        currentScrollOffset = offset
        guard hasActiveSession, latestBounds.visible, !latestBounds.isFixed else { return }
        applyGeometry()
    }

    func setTemporarilySuppressed(_ suppressed: Bool) {
        guard isTemporarilySuppressed != suppressed else { return }
        isTemporarilySuppressed = suppressed
        applyGeometry()
    }

    func handleHostContainerLayout() {
        applyGeometry()
    }

    private func applyGeometry() {
        guard hasActiveSession,
              !isTemporarilySuppressed,
              latestBounds.visible,
              latestBounds.width > 1,
              latestBounds.height > 1 else {
            hostView.isHidden = true
            return
        }

        let dx = latestBounds.isFixed ? 0 : (currentScrollOffset.x - anchorScrollOffset.x)
        let dy = latestBounds.isFixed ? 0 : (currentScrollOffset.y - anchorScrollOffset.y)
        let viewportRect = CGRect(
            x: latestBounds.x - dx,
            y: latestBounds.y - dy,
            width: latestBounds.width,
            height: latestBounds.height
        )

        if latestBounds.rotationDeg == 90 || latestBounds.rotationDeg == -90 {
            let radians = CGFloat(latestBounds.rotationDeg) * .pi / 180.0
            let unrotatedBounds = CGRect(
                x: 0,
                y: 0,
                width: viewportRect.height,
                height: viewportRect.width
            )
            let center = CGPoint(x: viewportRect.midX, y: viewportRect.midY)
            if hostView.transform != CGAffineTransform(rotationAngle: radians) {
                hostView.transform = .identity
                hostView.bounds = unrotatedBounds
                hostView.center = center
                hostView.transform = CGAffineTransform(rotationAngle: radians)
            } else {
                hostView.bounds = unrotatedBounds
                hostView.center = center
            }
        } else {
            if hostView.transform != .identity {
                hostView.transform = .identity
            }
            if hostView.frame != viewportRect {
                hostView.frame = viewportRect
            }
        }

        hostView.isHidden = false
    }

    // MARK: - Dual-Engine Lifecycle & Transparent Failover

    private func startEngine(_ kind: ShellEngineKind, startSec: Double) {
        engine?.stop()
        videoContainerView.subviews.forEach { $0.removeFromSuperview() }
        triedEngines.insert(kind)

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
        let pv = newEngine.view
        pv.isUserInteractionEnabled = false
        pv.translatesAutoresizingMaskIntoConstraints = false
        videoContainerView.addSubview(pv)
        NSLayoutConstraint.activate([
            pv.topAnchor.constraint(equalTo: videoContainerView.topAnchor),
            pv.leadingAnchor.constraint(equalTo: videoContainerView.leadingAnchor),
            pv.bottomAnchor.constraint(equalTo: videoContainerView.bottomAnchor),
            pv.trailingAnchor.constraint(equalTo: videoContainerView.trailingAnchor),
        ])

        newEngine.setVolume(desiredVolume)
        newEngine.setMuted(desiredMuted)
        newEngine.setRate(desiredRate)
        newEngine.setAspectMode(desiredAspect)

        newEngine.onEvent = { [weak self, weak newEngine] event in
            guard let self, self.engine === newEngine else { return }
            self.handleEngineEvent(event)
        }

        guard let targetUrl = URL(string: activeUrl) else {
            emitEvent("error", ["message": "无效的播放地址"])
            return
        }

        emitEvent("loading", ["loading": true])
        newEngine.load(url: targetUrl, headers: activeHeaders, startSec: startSec)
    }

    private func handleEngineEvent(_ event: ShellPlayerEvent) {
        switch event {
        case .ready(let dur):
            if dur.isFinite && dur > 0 {
                totalDuration = dur
                emitEvent("duration", ["duration": dur])
            }
            isPaused = false
            updateIdleTimer()
            emitEvent("paused", ["paused": false])
            emitEvent("loading", ["loading": false])
            emitEvent("ready", ["engine": activeEngineKind.rawValue])
            emitTracksIfChanged(force: true)
            updateNowPlayingInfo(force: true)

        case .buffering(let buffering):
            emitEvent("loading", ["loading": buffering])

        case .progress(let current, let duration, let buffered):
            if current.isFinite && current >= 0 {
                currentPosition = current
            }
            if duration.isFinite && duration > 0 {
                totalDuration = duration
            }
            emitEvent("time", [
                "currentTime": currentPosition,
                "duration": totalDuration,
            ])
            if buffered.isFinite && buffered >= 0 {
                emitEvent("buffered", ["buffered": buffered])
            }
            emitTracksIfChanged(force: false)
            updateNowPlayingInfo(force: false)

        case .mediaStats(let stats):
            emitMediaInfoAndStats(stats)

        case .subtitleText(let text):
            subtitleImageView.image = nil
            subtitleImageView.isHidden = true
            if let text, !text.isEmpty {
                emitEvent("subtitle", ["text": text])
            } else {
                emitEvent("subtitle", ["text": NSNull()])
            }

        case .subtitleImage(let image):
            if let image {
                subtitleImageView.image = image
                subtitleImageView.isHidden = false
                emitEvent("subtitle", ["text": NSNull()])
            } else {
                subtitleImageView.image = nil
                subtitleImageView.isHidden = true
            }

        case .ended:
            isPaused = true
            updateIdleTimer()
            emitEvent("paused", ["paused": true])
            emitEvent("ended", [:])

        case .failed(let message):
            // Transparent automatic codec/container failover between AVPlayer and KSPlayer
            if activeEngineKind == .avplayer && ShellEngineKind.isKSPlayerAvailable && !triedEngines.contains(.ksplayer) {
                let resumeAt = currentPosition > 1 ? currentPosition : activeStartSec
                startEngine(.ksplayer, startSec: resumeAt)
                return
            }
            if activeEngineKind == .ksplayer && !triedEngines.contains(.avplayer) {
                let resumeAt = currentPosition > 1 ? currentPosition : activeStartSec
                startEngine(.avplayer, startSec: resumeAt)
                return
            }
            isPaused = true
            updateIdleTimer()
            emitEvent("loading", ["loading": false])
            emitEvent("error", ["message": message])
        }
    }

    private func emitMediaInfoAndStats(_ stats: ShellMediaStats) {
        var mediaPayload: [String: Any] = [
            "width": stats.width,
            "height": stats.height,
            "duration": totalDuration,
            "engine": stats.engine.rawValue,
        ]
        if let container = stats.container, !container.isEmpty {
            mediaPayload["container"] = container
        }
        if let vc = stats.videoCodec, !vc.isEmpty {
            var vStr = vc
            if stats.bitDepth >= 10 { vStr += " \(stats.bitDepth)bit" }
            if let dr = stats.dynamicRange, !dr.isEmpty, dr != "SDR" { vStr += " \(dr)" }
            mediaPayload["videoCodec"] = vStr
        }
        if let ac = stats.audioCodec, !ac.isEmpty {
            mediaPayload["audioCodec"] = ac
        }
        if stats.fps >= 10 && stats.fps <= 240 {
            mediaPayload["fps"] = stats.fps
        }

        let mediaSig = "\(stats.width)x\(stats.height)|\(stats.container ?? "")|\(mediaPayload["videoCodec"] ?? "")|\(stats.audioCodec ?? "")|\(Int(stats.fps.rounded()))|\(stats.engine.rawValue)"
        if mediaSig != lastMediaInfoSignature && (stats.width > 0 || stats.videoCodec != nil || stats.audioCodec != nil) {
            lastMediaInfoSignature = mediaSig
            emitEvent("mediaInfo", mediaPayload)
        }

        var statsPayload: [String: Any] = [
            "engine": stats.engine.rawValue,
            "engineLabel": stats.engine == .ksplayer
                ? (stats.hardwareDecode ? "VideoToolbox 硬解 (FFmpeg)" : "FFmpeg 软解")
                : "Apple 原生硬解",
            "hardwareDecode": stats.hardwareDecode,
            "bufferAheadSec": max(0, stats.bufferAheadSec),
            "droppedFrames": max(0, stats.droppedFrames),
            "videoBitrateBps": max(0, stats.videoBitrateBps),
        ]
        if let speed = stats.downloadSpeedBps, speed.isFinite && speed >= 0 {
            statsPayload["speedBps"] = speed
        }
        if stats.displayFps >= 1 && stats.displayFps.isFinite {
            statsPayload["displayFps"] = stats.displayFps
        }
        emitEvent("stats", statsPayload)
    }

    private func emitTracksIfChanged(force: Bool) {
        guard let engine else { return }
        let rawAudio = engine.audioTracks()
        let rawSub = engine.embeddedSubtitleTracks()

        var nextAudioMap: [Int: String] = [:]
        var audioPayload: [[String: Any]] = []
        var selectedAudioId: Int?
        for (idx, tr) in rawAudio.enumerated() {
            let numId = idx + 1
            nextAudioMap[numId] = tr.id
            audioPayload.append([
                "id": numId,
                "type": "audio",
                "label": tr.name,
                "selected": tr.isSelected,
            ])
            if tr.isSelected { selectedAudioId = numId }
        }

        var nextSubMap: [Int: String] = [:]
        var subPayload: [[String: Any]] = []
        var selectedSubId: Int?
        for (idx, tr) in rawSub.enumerated() {
            let numId = idx + 1
            nextSubMap[numId] = tr.id
            subPayload.append([
                "id": numId,
                "type": "sub",
                "label": tr.name,
                "selected": tr.isSelected,
            ])
            if tr.isSelected { selectedSubId = numId }
        }

        let sig = "a:\(rawAudio.map { "\($0.id)=\($0.isSelected)" }.joined(separator: ","))|s:\(rawSub.map { "\($0.id)=\($0.isSelected)" }.joined(separator: ","))"
        if !force && sig == lastTracksSignature { return }
        lastTracksSignature = sig
        audioTrackMap = nextAudioMap
        subTrackMap = nextSubMap

        var payload: [String: Any] = [
            "audio": audioPayload,
            "sub": subPayload,
        ]
        if let selectedAudioId { payload["selectedAudioId"] = selectedAudioId }
        if let selectedSubId { payload["selectedSubId"] = selectedSubId }
        emitEvent("tracks", payload)
    }

    // MARK: - Audio Session, Idle Timer & Now Playing

    private func configureAudioSession() {
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .moviePlayback, options: [.allowAirPlay])
            try session.setActive(true)
        } catch {
            // Non-fatal
        }
    }

    private func updateIdleTimer() {
        UIApplication.shared.isIdleTimerDisabled = hasActiveSession && !isPaused
    }

    private func setupRemoteCommandsIfNeeded() {
        guard !remoteCommandsRegistered else { return }
        remoteCommandsRegistered = true
        let center = MPRemoteCommandCenter.shared()
        playCommandTarget = center.playCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.play() }
            return .success
        }
        pauseCommandTarget = center.pauseCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.pause() }
            return .success
        }
        toggleCommandTarget = center.togglePlayPauseCommand.addTarget { [weak self] _ in
            Task { @MainActor in
                guard let self else { return }
                if self.isPaused { self.play() } else { self.pause() }
            }
            return .success
        }
        seekCommandTarget = center.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let posEvent = event as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            Task { @MainActor in self?.seek(to: posEvent.positionTime) }
            return .success
        }
    }

    private func clearRemoteCommands() {
        if remoteCommandsRegistered {
            remoteCommandsRegistered = false
            let center = MPRemoteCommandCenter.shared()
            if let t = playCommandTarget { center.playCommand.removeTarget(t) }
            if let t = pauseCommandTarget { center.pauseCommand.removeTarget(t) }
            if let t = toggleCommandTarget { center.togglePlayPauseCommand.removeTarget(t) }
            if let t = seekCommandTarget { center.changePlaybackPositionCommand.removeTarget(t) }
            playCommandTarget = nil
            pauseCommandTarget = nil
            toggleCommandTarget = nil
            seekCommandTarget = nil
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }

    private func updateNowPlayingInfo(force: Bool) {
        let now = CACurrentMediaTime()
        if !force && now - lastNowPlayingUpdate < 2.0 { return }
        lastNowPlayingUpdate = now

        var info: [String: Any] = [
            MPMediaItemPropertyTitle: activeTitle,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: currentPosition,
            MPNowPlayingInfoPropertyPlaybackRate: isPaused ? 0.0 : Double(desiredRate),
        ]
        if totalDuration > 0 {
            info[MPMediaItemPropertyPlaybackDuration] = totalDuration
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }
}
