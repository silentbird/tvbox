import AVFoundation
import AVKit
import CoreMedia
import Foundation
import UIKit

#if canImport(KSPlayer)
import KSPlayer
#endif

enum ShellEngineKind: String {
    case ksplayer = "KSPlayer"
    case avplayer = "AVPlayer"

    var badgeLabel: String {
        switch self {
        case .ksplayer: return "KSPlayer · FFmpeg"
        case .avplayer: return "AVPlayer · 原生"
        }
    }

    static var isKSPlayerAvailable: Bool {
        #if canImport(KSPlayer)
        return true
        #else
        return false
        #endif
    }

    static func resolve(preference: PlayerEnginePreference, url: String) -> ShellEngineKind {
        guard isKSPlayerAvailable else { return .avplayer }
        switch preference {
        case .ksplayer:
            return .ksplayer
        case .avplayer:
            return .avplayer
        case .auto:
            let lower = url.lowercased()
            if lower.contains(".m3u8") {
                return .avplayer
            }
            // Netdisk MKV / FLV / TS / extensionless direct URLs benefit hugely from KSPlayer FFmpeg + VideoToolbox
            return .ksplayer
        }
    }
}

enum VideoAspectMode: Int, CaseIterable {
    case fit = 0
    case fillCrop = 1
    case stretch = 2

    var label: String {
        switch self {
        case .fit: return "适应"
        case .fillCrop: return "平铺"
        case .stretch: return "拉伸"
        }
    }

    var next: VideoAspectMode {
        VideoAspectMode(rawValue: (rawValue + 1) % Self.allCases.count) ?? .fit
    }
}

struct ShellTrackOption: Identifiable, Equatable {
    let id: String
    let name: String
    let isSelected: Bool
    let isExternal: Bool
}

struct ShellMediaStats: Equatable {
    var engine: ShellEngineKind
    var width: Int = 0
    var height: Int = 0
    var container: String?
    var videoCodec: String?
    var bitDepth: Int = 0
    var dynamicRange: String?
    var audioCodec: String?
    var fps: Double = 0
    var displayFps: Double = 0
    var downloadSpeedBps: Double?
    var videoBitrateBps: Int = 0
    var bufferAheadSec: Double = 0
    var droppedFrames: Int = 0
    var hardwareDecode: Bool = true

    var resolutionLabel: String? {
        guard width > 0, height > 0 else { return nil }
        if max(width, height) >= 3800 { return "4K" }
        if max(width, height) >= 2500 { return "2K" }
        if height >= 1000 || width >= 1900 { return "1080P" }
        if height >= 700 || width >= 1200 { return "720P" }
        return "\(width)×\(height)"
    }

    var compactBadgeText: String {
        var parts: [String] = []
        if let res = resolutionLabel { parts.append(res) }
        if let c = container, !c.isEmpty { parts.append(c) }
        if let vc = videoCodec, !vc.isEmpty {
            var vStr = vc
            if bitDepth >= 10 { vStr += " \(bitDepth)bit" }
            if let dr = dynamicRange, !dr.isEmpty, dr != "SDR" { vStr += " \(dr)" }
            parts.append(vStr)
        } else if let dr = dynamicRange, !dr.isEmpty, dr != "SDR" {
            parts.append(dr)
        }
        if fps >= 1 {
            parts.append("\(Int(fps.rounded()))fps")
        }
        if let speed = downloadSpeedBps, speed > 0 {
            parts.append("↓ \(Self.formatSpeed(speed))")
        }
        return parts.joined(separator: " · ")
    }

    var diagnosticLines: [(String, String)] {
        var rows: [(String, String)] = []
        rows.append(("解码内核", "\(engine.badgeLabel)\(hardwareDecode ? " · VideoToolbox 硬解" : " · 软解")"))
        if width > 0 && height > 0 {
            let fpsStr = fps >= 1 ? String(format: " @ %.2f fps", fps) : ""
            rows.append(("画面规格", "\(width)×\(height)\(fpsStr)"))
        }
        if let container, !container.isEmpty {
            rows.append(("封装格式", container))
        }
        if let videoCodec, !videoCodec.isEmpty {
            var v = videoCodec
            if bitDepth > 0 { v += " · \(bitDepth)bit" }
            if let dr = dynamicRange, !dr.isEmpty { v += " · \(dr)" }
            rows.append(("视频编码", v))
        }
        if let audioCodec, !audioCodec.isEmpty {
            rows.append(("音频轨道", audioCodec))
        }
        if let speed = downloadSpeedBps {
            rows.append(("实时拉流", speed > 0 ? "↓ \(Self.formatSpeed(speed))" : "缓冲充足"))
        }
        if videoBitrateBps > 0 {
            let mbps = Double(videoBitrateBps) / 1_000_000.0
            rows.append(("视频码率", String(format: "%.2f Mbps", mbps)))
        }
        rows.append(("前向缓冲", String(format: "%.1f 秒", max(0, bufferAheadSec))))
        if displayFps >= 1 {
            rows.append(("渲染帧率", String(format: "%.1f fps · 掉帧 %d", displayFps, droppedFrames)))
        } else if droppedFrames > 0 {
            rows.append(("视频掉帧", "\(droppedFrames)"))
        }
        return rows
    }

    static func formatSpeed(_ bytesPerSec: Double) -> String {
        if bytesPerSec >= 1024 * 1024 {
            return String(format: "%.1f MB/s", bytesPerSec / (1024 * 1024))
        }
        if bytesPerSec >= 1024 {
            return String(format: "%.0f KB/s", bytesPerSec / 1024)
        }
        return String(format: "%.0f B/s", bytesPerSec)
    }

    static func codecName(from subType: FourCharCode) -> String? {
        switch subType {
        case kCMVideoCodecType_H264: return "H.264"
        case kCMVideoCodecType_HEVC, kCMVideoCodecType_HEVCWithAlpha: return "HEVC"
        case kCMVideoCodecType_VP9: return "VP9"
        case kCMVideoCodecType_AV1: return "AV1"
        case kCMVideoCodecType_MPEG2Video: return "MPEG2"
        case kCMVideoCodecType_MPEG4Video: return "MPEG4"
        case kAudioFormatMPEG4AAC, kAudioFormatMPEG4AAC_HE, kAudioFormatMPEG4AAC_HE_V2: return "AAC"
        case kAudioFormatAC3: return "AC-3"
        case kAudioFormatEnhancedAC3: return "E-AC-3"
        case kAudioFormatFLAC: return "FLAC"
        case kAudioFormatOpus: return "Opus"
        case kAudioFormatMPEGLayer3: return "MP3"
        case kAudioFormatAppleLossless: return "ALAC"
        default:
            let bytes: [UInt8] = [
                UInt8((subType >> 24) & 0xFF),
                UInt8((subType >> 16) & 0xFF),
                UInt8((subType >> 8) & 0xFF),
                UInt8(subType & 0xFF),
            ]
            let raw = String(bytes: bytes, encoding: .ascii)?
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .uppercased() ?? ""
            if raw.isEmpty { return nil }
            switch raw {
            case "AVC1", "H264": return "H.264"
            case "HVC1", "HEV1", "HEVC": return "HEVC"
            case "AV01": return "AV1"
            case "VP09": return "VP9"
            case "DVH1", "DVHE": return "Dolby Vision"
            case "EC-3", "EAC3": return "E-AC-3"
            case "AC-3": return "AC-3"
            case "MLP ", "MLPA": return "TrueHD"
            case "DTS ", "DTSC", "DTSH", "DTSE": return "DTS"
            default: return raw
            }
        }
    }

    static func normalizedContainerName(_ raw: String?) -> String? {
        guard let raw = raw?.lowercased(), !raw.isEmpty else { return nil }
        if raw.contains("matroska") { return "MKV" }
        if raw.contains("webm") { return "WebM" }
        if raw.contains("hls") || raw.contains("applehttp") { return "HLS" }
        if raw.contains("flv") { return "FLV" }
        if raw.contains("mpegts") { return "TS" }
        if raw.contains("mp4") || raw.contains("mov") || raw.contains("m4a") { return "MP4" }
        if raw.contains("avi") { return "AVI" }
        if raw.contains("dash") { return "DASH" }
        return raw.split(separator: ",").first.map { String($0).uppercased() }
    }
}

enum ShellPlayerEvent {
    case ready(duration: Double)
    case buffering(Bool)
    case progress(current: Double, duration: Double, buffered: Double)
    case mediaStats(ShellMediaStats)
    case subtitleText(String?)
    case subtitleImage(UIImage?)
    case ended
    case failed(String)
}

@MainActor
protocol ShellPlayerEngine: AnyObject {
    var kind: ShellEngineKind { get }
    var view: UIView { get }
    var isPlaying: Bool { get }
    var currentTime: Double { get }
    var duration: Double { get }
    var supportsPiP: Bool { get }
    var isPiPActive: Bool { get }
    var onEvent: ((ShellPlayerEvent) -> Void)? { get set }

    func load(url: URL, headers: [String: String], startSec: Double)
    func play()
    func pause()
    func seek(to seconds: Double)
    func setVolume(_ volume: Float)
    func setMuted(_ muted: Bool)
    func setRate(_ rate: Float)
    func setAspectMode(_ mode: VideoAspectMode)
    func audioTracks() -> [ShellTrackOption]
    func selectAudioTrack(id: String)
    func embeddedSubtitleTracks() -> [ShellTrackOption]
    func selectEmbeddedSubtitle(id: String?)
    func togglePiP()
    func stop()
}

// MARK: - Apple Native AVPlayer Engine (4K VideoToolbox HDR + PiP + AirPlay)

@MainActor
final class AVShellPlayerEngine: NSObject, ShellPlayerEngine {
    let kind: ShellEngineKind = .avplayer
    var onEvent: ((ShellPlayerEvent) -> Void)?

    private let containerView: AVPlayerContainerView
    private var player: AVPlayer?
    private var playerItem: AVPlayerItem?
    private var timeObserver: Any?
    private var statusObserver: NSKeyValueObservation?
    private var bufferEmptyObserver: NSKeyValueObservation?
    private var likelyToKeepUpObserver: NSKeyValueObservation?
    private var endObserver: NSObjectProtocol?
    private var failObserver: NSObjectProtocol?
    private var pipController: AVPictureInPictureController?
    private var pendingStartSec: Double = 0
    private var desiredVolume: Float = 1.0
    private var desiredMuted: Bool = false
    private var desiredRate: Float = 1.0
    private var hasNotifiedReady = false
    private var sourceUrlString = ""
    private var cachedVideoCodec: String?
    private var cachedAudioCodec: String?
    private var cachedFps: Double = 0
    private var lastStatsTime: TimeInterval = 0
    private var lastBytesTransferred: Int64 = 0

    private let localProxy: LocalStreamProxy

    init(localProxy: LocalStreamProxy) {
        self.localProxy = localProxy
        self.containerView = AVPlayerContainerView()
        super.init()
    }

    var view: UIView { containerView }

    var isPlaying: Bool {
        guard let player else { return false }
        return player.timeControlStatus == .playing || player.rate > 0
    }

    var currentTime: Double {
        guard let t = player?.currentTime().seconds, t.isFinite, t >= 0 else { return 0 }
        return t
    }

    var duration: Double {
        guard let d = playerItem?.duration.seconds, d.isFinite, d > 0 else { return 0 }
        return d
    }

    var supportsPiP: Bool {
        AVPictureInPictureController.isPictureInPictureSupported() && pipController != nil
    }

    var isPiPActive: Bool {
        pipController?.isPictureInPictureActive ?? false
    }

    func load(url: URL, headers: [String: String], startSec: Double) {
        stop()
        pendingStartSec = max(0, startSec)
        hasNotifiedReady = false
        sourceUrlString = url.absoluteString
        cachedVideoCodec = nil
        cachedAudioCodec = nil
        cachedFps = 0
        lastStatsTime = 0
        lastBytesTransferred = 0

        // Route streams with custom headers through LocalStreamProxy so AVPlayer handles
        // Cookie/Referer/User-Agent + 302 CDN redirects + HLS segment headers reliably.
        let effectiveUrl: URL
        if !headers.isEmpty,
           url.host != "127.0.0.1",
           url.host != "localhost",
           let proxied = URL(string: localProxy.registerRule(url: url.absoluteString, headers: headers)) {
            effectiveUrl = proxied
        } else {
            effectiveUrl = url
        }

        let assetOptions: [String: Any] = headers.isEmpty
            ? [:]
            : ["AVURLAssetHTTPHeaderFieldsKey": headers]
        let asset = AVURLAsset(url: effectiveUrl, options: assetOptions)
        let item = AVPlayerItem(asset: asset)
        item.preferredForwardBufferDuration = 30

        let avPlayer = AVPlayer(playerItem: item)
        avPlayer.automaticallyWaitsToMinimizeStalling = true
        avPlayer.allowsExternalPlayback = true
        avPlayer.volume = desiredVolume
        avPlayer.isMuted = desiredMuted

        self.playerItem = item
        self.player = avPlayer
        containerView.playerLayer.player = avPlayer
        containerView.playerLayer.videoGravity = .resizeAspect

        if AVPictureInPictureController.isPictureInPictureSupported() {
            let pip = AVPictureInPictureController(playerLayer: containerView.playerLayer)
            pip?.canStartPictureInPictureAutomaticallyFromInline = true
            self.pipController = pip
        }

        statusObserver = item.observe(\.status, options: [.new]) { [weak self] item, _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                switch item.status {
                case .readyToPlay:
                    if !self.hasNotifiedReady {
                        self.hasNotifiedReady = true
                        if self.pendingStartSec > 1 {
                            let target = CMTime(seconds: self.pendingStartSec, preferredTimescale: 600)
                            self.pendingStartSec = 0
                            await avPlayer.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero)
                        }
                        self.inspectAssetMetadata(asset)
                        self.onEvent?(.ready(duration: self.duration))
                        self.onEvent?(.buffering(false))
                        avPlayer.playImmediately(atRate: self.desiredRate)
                    }
                case .failed:
                    let msg = item.error?.localizedDescription ?? "AVPlayer 无法解析该格式（MKV/FLV 请切换 KSPlayer）"
                    self.onEvent?(.failed(msg))
                default:
                    break
                }
            }
        }

        bufferEmptyObserver = item.observe(\.isPlaybackBufferEmpty, options: [.new]) { [weak self] item, _ in
            Task { @MainActor [weak self] in
                if item.isPlaybackBufferEmpty {
                    self?.onEvent?(.buffering(true))
                }
            }
        }

        likelyToKeepUpObserver = item.observe(\.isPlaybackLikelyToKeepUp, options: [.new]) { [weak self] item, _ in
            Task { @MainActor [weak self] in
                if item.isPlaybackLikelyToKeepUp {
                    self?.onEvent?(.buffering(false))
                }
            }
        }

        endObserver = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemDidPlayToEndTime,
            object: item,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.onEvent?(.ended)
            }
        }

        failObserver = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemFailedToPlayToEndTime,
            object: item,
            queue: .main
        ) { [weak self] note in
            let err = (note.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error)?.localizedDescription
            Task { @MainActor [weak self] in
                self?.onEvent?(.failed(err ?? "播放中断"))
            }
        }

        let interval = CMTime(seconds: 0.25, preferredTimescale: 600)
        timeObserver = avPlayer.addPeriodicTimeObserver(forInterval: interval, queue: .main) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                let cur = self.currentTime
                let dur = self.duration
                let buf = self.bufferedTime()
                self.onEvent?(.progress(current: cur, duration: dur, buffered: buf))
                self.maybeEmitStats(current: cur, buffered: buf)
            }
        }

        onEvent?(.buffering(true))
        avPlayer.play()
    }

    private func inspectAssetMetadata(_ asset: AVURLAsset) {
        Task { [weak self] in
            if let videoTracks = try? await asset.loadTracks(withMediaType: .video), let vt = videoTracks.first {
                let fps = (try? await vt.load(.nominalFrameRate)) ?? 0
                let descs = (try? await vt.load(.formatDescriptions)) ?? []
                let subType = descs.first.map { CMFormatDescriptionGetMediaSubType($0) }
                await MainActor.run {
                    self?.cachedFps = Double(fps)
                    if let subType {
                        self?.cachedVideoCodec = ShellMediaStats.codecName(from: subType)
                    }
                }
            }
            if let audioTracks = try? await asset.loadTracks(withMediaType: .audio), let at = audioTracks.first {
                let descs = (try? await at.load(.formatDescriptions)) ?? []
                let subType = descs.first.map { CMFormatDescriptionGetMediaSubType($0) }
                await MainActor.run {
                    if let subType {
                        self?.cachedAudioCodec = ShellMediaStats.codecName(from: subType)
                    }
                }
            }
        }
    }

    private func maybeEmitStats(current: Double, buffered: Double) {
        let now = CACurrentMediaTime()
        guard now - lastStatsTime >= 1.0 else { return }
        let dt = lastStatsTime > 0 ? (now - lastStatsTime) : 1.0
        lastStatsTime = now

        var speedBps: Double?
        var bitrateBps = 0
        var dropped = 0
        if let lastEvent = playerItem?.accessLog()?.events.last {
            let totalBytes = lastEvent.numberOfBytesTransferred
            if lastBytesTransferred > 0 && totalBytes >= lastBytesTransferred && dt > 0.2 {
                speedBps = Double(totalBytes - lastBytesTransferred) / dt
            } else if lastEvent.observedBitrate > 0 {
                speedBps = lastEvent.observedBitrate / 8.0
            }
            lastBytesTransferred = totalBytes
            if lastEvent.indicatedBitrate > 0 {
                bitrateBps = Int(lastEvent.indicatedBitrate)
            }
            dropped = max(0, lastEvent.numberOfDroppedVideoFrames)
        }

        let size = playerItem?.presentationSize ?? .zero
        let container: String? = sourceUrlString.lowercased().contains(".m3u8") ? "HLS" : "MP4"
        let stats = ShellMediaStats(
            engine: .avplayer,
            width: Int(size.width.rounded()),
            height: Int(size.height.rounded()),
            container: container,
            videoCodec: cachedVideoCodec,
            bitDepth: 0,
            dynamicRange: nil,
            audioCodec: cachedAudioCodec,
            fps: cachedFps,
            displayFps: 0,
            downloadSpeedBps: speedBps,
            videoBitrateBps: bitrateBps,
            bufferAheadSec: max(0, buffered - current),
            droppedFrames: dropped,
            hardwareDecode: true
        )
        onEvent?(.mediaStats(stats))
    }

    private func bufferedTime() -> Double {
        guard let ranges = playerItem?.loadedTimeRanges, !ranges.isEmpty else { return currentTime }
        let cur = currentTime
        for val in ranges {
            let r = val.timeRangeValue
            let start = r.start.seconds
            let end = (r.start + r.duration).seconds
            if start.isFinite && end.isFinite && cur >= start - 1 && cur <= end + 1 {
                return end
            }
        }
        return currentTime
    }

    func play() {
        player?.playImmediately(atRate: desiredRate)
    }

    func pause() {
        player?.pause()
    }

    func seek(to seconds: Double) {
        let target = CMTime(seconds: max(0, seconds), preferredTimescale: 600)
        player?.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero)
    }

    func setVolume(_ volume: Float) {
        let clamped = max(0, min(1, volume))
        desiredVolume = clamped
        player?.volume = clamped
    }

    func setMuted(_ muted: Bool) {
        desiredMuted = muted
        player?.isMuted = muted
    }

    func setRate(_ rate: Float) {
        desiredRate = rate
        if isPlaying {
            player?.rate = rate
        }
    }

    func setAspectMode(_ mode: VideoAspectMode) {
        switch mode {
        case .fit:
            containerView.playerLayer.videoGravity = .resizeAspect
        case .fillCrop:
            containerView.playerLayer.videoGravity = .resizeAspectFill
        case .stretch:
            containerView.playerLayer.videoGravity = .resize
        }
    }

    func audioTracks() -> [ShellTrackOption] {
        guard let item = playerItem,
              let group = item.asset.mediaSelectionGroup(forMediaCharacteristic: .audible) else {
            return []
        }
        let selected = item.currentMediaSelection.selectedMediaOption(in: group)
        return group.options.enumerated().map { idx, opt in
            let name = opt.displayName.isEmpty ? "音轨 \(idx + 1)" : opt.displayName
            return ShellTrackOption(id: "\(idx)", name: name, isSelected: opt == selected, isExternal: false)
        }
    }

    func selectAudioTrack(id: String) {
        guard let idx = Int(id),
              let item = playerItem,
              let group = item.asset.mediaSelectionGroup(forMediaCharacteristic: .audible),
              group.options.indices.contains(idx) else {
            return
        }
        item.select(group.options[idx], in: group)
    }

    func embeddedSubtitleTracks() -> [ShellTrackOption] {
        guard let item = playerItem,
              let group = item.asset.mediaSelectionGroup(forMediaCharacteristic: .legible) else {
            return []
        }
        let selected = item.currentMediaSelection.selectedMediaOption(in: group)
        return group.options.enumerated().map { idx, opt in
            let name = opt.displayName.isEmpty ? "内嵌字幕 \(idx + 1)" : opt.displayName
            return ShellTrackOption(id: "avsub-\(idx)", name: name, isSelected: opt == selected, isExternal: false)
        }
    }

    func selectEmbeddedSubtitle(id: String?) {
        guard let item = playerItem,
              let group = item.asset.mediaSelectionGroup(forMediaCharacteristic: .legible) else {
            return
        }
        guard let id, id.hasPrefix("avsub-"),
              let idx = Int(id.dropFirst("avsub-".count)),
              group.options.indices.contains(idx) else {
            item.select(nil, in: group)
            return
        }
        item.select(group.options[idx], in: group)
    }

    func togglePiP() {
        guard let pip = pipController else { return }
        if pip.isPictureInPictureActive {
            pip.stopPictureInPicture()
        } else if pip.isPictureInPicturePossible {
            pip.startPictureInPicture()
        }
    }

    func stop() {
        if let obs = timeObserver {
            player?.removeTimeObserver(obs)
            timeObserver = nil
        }
        if let endObserver {
            NotificationCenter.default.removeObserver(endObserver)
            self.endObserver = nil
        }
        if let failObserver {
            NotificationCenter.default.removeObserver(failObserver)
            self.failObserver = nil
        }
        statusObserver?.invalidate()
        statusObserver = nil
        bufferEmptyObserver?.invalidate()
        bufferEmptyObserver = nil
        likelyToKeepUpObserver?.invalidate()
        likelyToKeepUpObserver = nil
        pipController = nil
        player?.pause()
        containerView.playerLayer.player = nil
        player = nil
        playerItem = nil
    }
}

private final class AVPlayerContainerView: UIView {
    override class var layerClass: AnyClass { AVPlayerLayer.self }

    var playerLayer: AVPlayerLayer {
        // swiftlint:disable:next force_cast
        layer as! AVPlayerLayer
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .black
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }
}

// MARK: - KSPlayer FFmpeg + VideoToolbox + Metal Engine (4K MKV / HDR / DV / DTS + PiP)

#if canImport(KSPlayer)
@MainActor
final class KSShellPlayerEngine: NSObject, ShellPlayerEngine {
    let kind: ShellEngineKind = .ksplayer
    var onEvent: ((ShellPlayerEvent) -> Void)?

    private let containerView: UIView
    private var playerLayer: KSPlayerLayer?
    private var pendingStartSec: Double = 0
    private var desiredVolume: Float = 1.0
    private var desiredMuted: Bool = false
    private var desiredRate: Float = 1.0
    private var hasNotifiedReady = false
    private var didSelectDefaultSub = false
    private var lastSubtitleParts: [SubtitlePart] = []

    // Live telemetry sampling
    private var lastStatsTime: TimeInterval = 0
    private var lastBytesRead: Int64 = 0

    override init() {
        self.containerView = UIView()
        self.containerView.backgroundColor = .black
        super.init()
        KSOptions.firstPlayerType = KSMEPlayer.self
        KSOptions.secondPlayerType = nil
    }

    var view: UIView { containerView }

    var isPlaying: Bool {
        playerLayer?.state.isPlaying ?? false
    }

    var currentTime: Double {
        let t = playerLayer?.player.currentPlaybackTime ?? 0
        return t.isFinite && t >= 0 ? t : 0
    }

    var duration: Double {
        let d = playerLayer?.player.duration ?? 0
        return d.isFinite && d > 0 ? d : 0
    }

    var supportsPiP: Bool {
        AVPictureInPictureController.isPictureInPictureSupported()
            && playerLayer?.player.pipController != nil
    }

    var isPiPActive: Bool {
        playerLayer?.isPipActive ?? false
    }

    func load(url: URL, headers: [String: String], startSec: Double) {
        stop()
        pendingStartSec = max(0, startSec)
        hasNotifiedReady = false
        didSelectDefaultSub = false
        lastSubtitleParts = []
        lastStatsTime = 0
        lastBytesRead = 0

        let options = KSOptions()
        // --- VideoToolbox hardware decode baseline ---
        // Keep asynchronousDecompression = false (KSPlayer recommended) so B-frame PTS-reordered MKV files
        // decode smoothly on VideoToolbox without frame-order stutter.
        options.hardwareDecode = true
        options.asynchronousDecompression = false
        options.canStartPictureInPictureAutomaticallyFromInline = true

        // --- 4K netdisk startup, seek & readahead tuning ---
        options.isSecondOpen = true
        options.isAccurateSeek = true
        options.preferredForwardBufferDuration = 5.0
        options.maxBufferDuration = 60.0
        options.formatContextOptions["reconnect"] = 1
        options.formatContextOptions["reconnect_streamed"] = 1
        options.formatContextOptions["reconnect_delay_max"] = 5
        options.formatContextOptions["rw_timeout"] = 15_000_000 // 15s microsecond timeout
        options.formatContextOptions["tls_verify"] = 0
        options.decoderOptions["threads"] = "auto"

        if !headers.isEmpty {
            options.appendHeader(headers)
            if let ua = headers.first(where: { $0.key.caseInsensitiveCompare("User-Agent") == .orderedSame })?.value {
                options.userAgent = ua
            }
            if let ref = headers.first(where: { $0.key.caseInsensitiveCompare("Referer") == .orderedSame })?.value {
                options.referer = ref
            }
        }
        if startSec > 1 {
            options.startPlayTime = startSec
        }

        let layer = KSPlayerLayer(url: url, options: options, delegate: self)
        self.playerLayer = layer
        layer.player.playbackVolume = desiredVolume
        layer.player.isMuted = desiredMuted

        if let pv = layer.player.view {
            pv.translatesAutoresizingMaskIntoConstraints = false
            containerView.addSubview(pv)
            NSLayoutConstraint.activate([
                pv.topAnchor.constraint(equalTo: containerView.topAnchor),
                pv.leadingAnchor.constraint(equalTo: containerView.leadingAnchor),
                pv.bottomAnchor.constraint(equalTo: containerView.bottomAnchor),
                pv.trailingAnchor.constraint(equalTo: containerView.trailingAnchor),
            ])
        }
        onEvent?(.buffering(true))
        layer.play()
    }

    func play() {
        playerLayer?.play()
        playerLayer?.player.playbackRate = desiredRate
    }

    func pause() {
        playerLayer?.pause()
    }

    func seek(to seconds: Double) {
        guard let playerLayer else { return }
        playerLayer.seek(time: max(0, seconds), autoPlay: playerLayer.state.isPlaying) { _ in }
    }

    func setVolume(_ volume: Float) {
        let clamped = max(0, min(1, volume))
        desiredVolume = clamped
        playerLayer?.player.playbackVolume = clamped
    }

    func setMuted(_ muted: Bool) {
        desiredMuted = muted
        playerLayer?.player.isMuted = muted
    }

    func setRate(_ rate: Float) {
        desiredRate = rate
        playerLayer?.player.playbackRate = rate
    }

    func setAspectMode(_ mode: VideoAspectMode) {
        switch mode {
        case .fit:
            playerLayer?.player.contentMode = .scaleAspectFit
        case .fillCrop:
            playerLayer?.player.contentMode = .scaleAspectFill
        case .stretch:
            playerLayer?.player.contentMode = .scaleToFill
        }
    }

    func audioTracks() -> [ShellTrackOption] {
        guard let tracks = playerLayer?.player.tracks(mediaType: .audio) else { return [] }
        return tracks.map { track in
            let lang = track.languageCode.flatMap { Locale.current.localizedString(forLanguageCode: $0) }
            let parts = [track.name, lang].compactMap { $0 }.filter { !$0.isEmpty }
            let label = parts.isEmpty ? "音轨 \(track.trackID)" : parts.joined(separator: " · ")
            return ShellTrackOption(
                id: String(track.trackID),
                name: label,
                isSelected: track.isEnabled,
                isExternal: false
            )
        }
    }

    func selectAudioTrack(id: String) {
        guard let player = playerLayer?.player,
              let track = player.tracks(mediaType: .audio).first(where: { String($0.trackID) == id }) else {
            return
        }
        player.select(track: track)
    }

    private var embeddedSubtitleInfos: [any KSPlayer.SubtitleInfo] {
        playerLayer?.player.subtitleDataSouce?.infos ?? []
    }

    func embeddedSubtitleTracks() -> [ShellTrackOption] {
        embeddedSubtitleInfos.map { info in
            ShellTrackOption(
                id: info.subtitleID,
                name: info.name.isEmpty ? "内嵌字幕" : info.name,
                isSelected: info.isEnabled,
                isExternal: false
            )
        }
    }

    func selectEmbeddedSubtitle(id: String?) {
        didSelectDefaultSub = true
        for info in embeddedSubtitleInfos {
            info.isEnabled = (info.subtitleID == id)
        }
        lastSubtitleParts = []
        onEvent?(.subtitleText(nil))
        onEvent?(.subtitleImage(nil))
        if id != nil {
            refreshEmbeddedSubtitle(at: currentTime)
        }
    }

    func togglePiP() {
        guard let playerLayer, supportsPiP else { return }
        playerLayer.isPipActive.toggle()
    }

    func stop() {
        if playerLayer?.isPipActive == true {
            playerLayer?.isPipActive = false
        }
        playerLayer?.delegate = nil
        playerLayer?.stop()
        playerLayer = nil
        lastSubtitleParts = []
        containerView.subviews.forEach { $0.removeFromSuperview() }
    }

    private func maybeEmitStats(layer: KSPlayerLayer, currentTime: TimeInterval) {
        let now = CACurrentMediaTime()
        guard now - lastStatsTime >= 1.0 else { return }
        let dt = lastStatsTime > 0 ? (now - lastStatsTime) : 1.0
        lastStatsTime = now

        let player = layer.player
        let dyn = player.dynamicInfo
        var speedBps: Double?
        if let bytes = dyn?.bytesRead, bytes >= 0 {
            if lastBytesRead > 0 && bytes >= lastBytesRead && dt > 0.2 {
                speedBps = Double(bytes - lastBytesRead) / dt
            }
            lastBytesRead = bytes
        }

        let vTrack = player.tracks(mediaType: .video).first(where: { $0.isEnabled })
            ?? player.tracks(mediaType: .video).first
        let aTrack = player.tracks(mediaType: .audio).first(where: { $0.isEnabled })
            ?? player.tracks(mediaType: .audio).first

        let videoCodec = vTrack?.formatDescription.flatMap {
            ShellMediaStats.codecName(from: CMFormatDescriptionGetMediaSubType($0))
        }
        let audioCodec: String? = {
            if let fd = aTrack?.formatDescription,
               let name = ShellMediaStats.codecName(from: CMFormatDescriptionGetMediaSubType(fd)) {
                return name
            }
            if let name = aTrack?.name, !name.isEmpty {
                return name
            }
            return nil
        }()

        let dynamicRange: String? = {
            if let dovi = vTrack?.dovi {
                return "Dolby Vision P\(dovi.dv_profile)"
            }
            if let dr = vTrack?.formatDescription?.dynamicRange {
                switch dr {
                case .dolbyVision: return "Dolby Vision"
                case .hdr10: return "HDR10"
                case .hlg: return "HLG"
                case .sdr: return "SDR"
                }
            }
            return nil
        }()

        let size = player.naturalSize
        let playable = player.playableTime
        let bufAhead = playable.isFinite ? max(0, playable - currentTime) : 0
        let stats = ShellMediaStats(
            engine: .ksplayer,
            width: Int(size.width.rounded()),
            height: Int(size.height.rounded()),
            container: ShellMediaStats.normalizedContainerName(layer.options.formatName),
            videoCodec: videoCodec,
            bitDepth: Int(vTrack?.bitDepth ?? 0),
            dynamicRange: dynamicRange,
            audioCodec: audioCodec,
            fps: Double(vTrack?.nominalFrameRate ?? 0),
            displayFps: dyn?.displayFPS ?? 0,
            downloadSpeedBps: speedBps,
            videoBitrateBps: dyn?.videoBitrate ?? Int(vTrack?.bitRate ?? 0),
            bufferAheadSec: bufAhead,
            droppedFrames: Int(dyn?.droppedVideoFrameCount ?? 0),
            hardwareDecode: layer.options.hardwareDecode
        )
        onEvent?(.mediaStats(stats))
    }

    private func selectDefaultEmbeddedSubtitleIfNeeded() {
        guard !didSelectDefaultSub else { return }
        let infos = embeddedSubtitleInfos
        guard !infos.isEmpty else { return }
        let chinese = infos.first { info in
            let code = ((info as? MediaPlayerTrack)?.languageCode ?? "").lowercased()
            if ["chi", "zho", "chs", "cht"].contains(code) || code.hasPrefix("zh") { return true }
            let name = info.name.lowercased()
            return ["中", "简", "繁", "國", "国", "chinese", "chs", "cht"].contains { name.contains($0) }
        }
        selectEmbeddedSubtitle(id: (chinese ?? infos[0]).subtitleID)
    }

    private func refreshEmbeddedSubtitle(at time: TimeInterval) {
        guard let enabled = embeddedSubtitleInfos.first(where: { $0.isEnabled }) else {
            if !lastSubtitleParts.isEmpty {
                lastSubtitleParts = []
                onEvent?(.subtitleText(nil))
                onEvent?(.subtitleImage(nil))
            }
            return
        }
        var parts = enabled.search(for: time)
        if parts.isEmpty {
            parts = lastSubtitleParts.filter { $0 == time }
        }
        guard parts != lastSubtitleParts else { return }
        lastSubtitleParts = parts

        if let imgPart = parts.first(where: { $0.image != nil }), let img = imgPart.image {
            onEvent?(.subtitleText(nil))
            onEvent?(.subtitleImage(img))
        } else {
            onEvent?(.subtitleImage(nil))
            let joined = parts.compactMap { $0.text?.string }.filter { !$0.isEmpty }.joined(separator: "\n")
            onEvent?(.subtitleText(joined.isEmpty ? nil : joined))
        }
    }
}

extension KSShellPlayerEngine: KSPlayerLayerDelegate {
    nonisolated func player(layer: KSPlayerLayer, state: KSPlayerState) {
        Task { @MainActor [weak self] in
            guard let self else { return }
            switch state {
            case .readyToPlay:
                if !self.hasNotifiedReady {
                    self.hasNotifiedReady = true
                    self.playerLayer?.player.playbackVolume = self.desiredVolume
                    self.playerLayer?.player.isMuted = self.desiredMuted
                    self.playerLayer?.player.playbackRate = self.desiredRate
                    self.onEvent?(.ready(duration: self.duration))
                    self.onEvent?(.buffering(false))
                    self.maybeEmitStats(layer: layer, currentTime: self.currentTime)
                }
            case .buffering:
                self.onEvent?(.buffering(true))
            case .bufferFinished:
                self.onEvent?(.buffering(false))
            default:
                break
            }
        }
    }

    nonisolated func player(layer: KSPlayerLayer, currentTime: TimeInterval, totalTime: TimeInterval) {
        Task { @MainActor [weak self] in
            guard let self else { return }
            self.selectDefaultEmbeddedSubtitleIfNeeded()
            self.refreshEmbeddedSubtitle(at: currentTime)
            self.maybeEmitStats(layer: layer, currentTime: currentTime)
            let buffered = layer.player.playableTime
            self.onEvent?(.progress(
                current: currentTime,
                duration: max(totalTime, 0),
                buffered: buffered.isFinite ? buffered : currentTime
            ))
        }
    }

    nonisolated func player(layer: KSPlayerLayer, finish error: Error?) {
        Task { @MainActor [weak self] in
            guard let self else { return }
            if let error {
                self.onEvent?(.failed(error.localizedDescription))
            } else {
                self.onEvent?(.ended)
            }
        }
    }

    nonisolated func player(layer: KSPlayerLayer, bufferedCount: Int, consumeTime: TimeInterval) {}
}
#endif
