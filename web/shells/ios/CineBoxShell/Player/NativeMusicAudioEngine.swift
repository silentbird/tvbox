import AVFoundation
import CoreMedia
import Foundation
import MediaPlayer
import UIKit
import os.lock

// MARK: - DSP Parameters Snapshot (matches Web MusicDspConfig 1:1)

struct NativePeqBand {
    /// 0 = lowshelf, 1 = peaking, 2 = highshelf
    var type: Int
    var freq: Double
    var gainDb: Double
    var q: Double
}

struct NativeMusicDspParams {
    var enabled: Bool = false
    var bands: [Double] = Array(repeating: 0.0, count: 10)
    var peqFilters: [NativePeqBand] = []
    var preampDb: Double = 0.0
    var limiterEnabled: Bool = true
    var loudnessNormalize: Bool = false
    var stereoWidth: Double = 1.0
    var crossfeed: Double = 0.0
    var reverbPreset: String = "off"
    var reverbWet: Double = 0.0
    var tubeWarmth: Double = 0.0

    var isProcessingActive: Bool {
        guard enabled else { return false }
        if bands.contains(where: { abs($0) >= 0.05 }) { return true }
        if peqFilters.contains(where: { abs($0.gainDb) >= 0.05 }) { return true }
        if abs(preampDb) >= 0.05 { return true }
        if loudnessNormalize { return true }
        if abs(stereoWidth - 1.0) >= 0.01 { return true }
        if crossfeed >= 0.01 { return true }
        if reverbPreset != "off" && reverbWet >= 0.01 { return true }
        if tubeWarmth >= 0.01 { return true }
        return false
    }

    static func parse(from payload: [String: Any]) -> NativeMusicDspParams {
        var params = NativeMusicDspParams()
        let dsp = (payload["dsp"] as? [String: Any]) ?? payload
        params.enabled = (dsp["enabled"] as? Bool) ?? false
        params.limiterEnabled = (dsp["limiterEnabled"] as? Bool) ?? true
        params.loudnessNormalize = (dsp["loudnessNormalize"] as? Bool) ?? false
        params.stereoWidth = min(max((dsp["stereoWidth"] as? NSNumber)?.doubleValue ?? 1.0, 0.0), 1.6)
        params.crossfeed = min(max((dsp["crossfeed"] as? NSNumber)?.doubleValue ?? 0.0, 0.0), 1.0)
        params.reverbPreset = (dsp["reverbPreset"] as? String) ?? "off"
        params.reverbWet = min(max((dsp["reverbWet"] as? NSNumber)?.doubleValue ?? 0.0, 0.0), 0.45)
        params.tubeWarmth = min(max((dsp["tubeWarmth"] as? NSNumber)?.doubleValue ?? 0.0, 0.0), 1.0)

        if let effBands = payload["effectiveBands"] as? [Any], effBands.count >= 10 {
            params.bands = (0..<10).map { idx in
                let raw = (effBands[idx] as? NSNumber)?.doubleValue ?? 0.0
                return min(max(raw.isFinite ? raw : 0.0, -15.0), 15.0)
            }
        } else if let rawBands = dsp["bands"] as? [Any], rawBands.count >= 10 {
            params.bands = (0..<10).map { idx in
                let raw = (rawBands[idx] as? NSNumber)?.doubleValue ?? 0.0
                return min(max(raw.isFinite ? raw : 0.0, -12.0), 12.0)
            }
        }

        if let rawPeq = payload["peqFilters"] as? [[String: Any]] {
            params.peqFilters = rawPeq.prefix(10).compactMap { item in
                let freq = (item["freq"] as? NSNumber)?.doubleValue ?? 1000.0
                let gain = (item["gainDb"] as? NSNumber)?.doubleValue ?? 0.0
                let q = (item["q"] as? NSNumber)?.doubleValue ?? 1.41
                guard freq.isFinite, gain.isFinite, q.isFinite, abs(gain) >= 0.01 else { return nil }
                let typeStr = (item["type"] as? String)?.lowercased() ?? "peaking"
                let typeInt = typeStr == "lowshelf" ? 0 : (typeStr == "highshelf" ? 2 : 1)
                return NativePeqBand(
                    type: typeInt,
                    freq: min(max(freq, 20.0), 20000.0),
                    gainDb: min(max(gain, -15.0), 15.0),
                    q: min(max(q, 0.25), 12.0)
                )
            }
        }

        if let effPreamp = (payload["effectivePreampDb"] as? NSNumber)?.doubleValue, effPreamp.isFinite {
            params.preampDb = min(max(effPreamp, -18.0), 6.0)
        } else {
            let manual = (dsp["preampDb"] as? NSNumber)?.doubleValue ?? 0.0
            let auto = (dsp["preampAuto"] as? Bool) ?? true
            let peak = params.bands.max() ?? 0.0
            let autoHeadroom = (auto && peak > 0.0) ? -peak * 0.85 : 0.0
            params.preampDb = min(max(autoHeadroom + manual, -18.0), 6.0)
        }
        return params
    }
}

// MARK: - Real-Time Zero-Allocation 64-bit Audio DSP Processor

private final class RealTimeMusicDspProcessor {
    private static let eqFreqs: [Double] = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]

    private struct BiquadCoeffs {
        var b0: Double = 1
        var b1: Double = 0
        var b2: Double = 0
        var a1: Double = 0
        var a2: Double = 0
        var bypass: Bool = true
    }

    private struct BiquadState {
        var z1: Double = 0
        var z2: Double = 0
    }

    private final class CombFilter {
        private var buffer: [Float]
        private var index: Int = 0
        private var filterStore: Float = 0
        var feedback: Float = 0.72
        var damp: Float = 0.35

        init(size: Int) {
            self.buffer = Array(repeating: 0, count: max(8, size))
        }

        func reset() {
            for i in buffer.indices { buffer[i] = 0 }
            index = 0
            filterStore = 0
        }

        @inline(__always)
        func process(_ input: Float) -> Float {
            let output = buffer[index]
            filterStore = output * (1 - damp) + filterStore * damp
            buffer[index] = input + filterStore * feedback
            index += 1
            if index >= buffer.count { index = 0 }
            return output
        }
    }

    private final class AllpassFilter {
        private var buffer: [Float]
        private var index: Int = 0

        init(size: Int) {
            self.buffer = Array(repeating: 0, count: max(8, size))
        }

        func reset() {
            for i in buffer.indices { buffer[i] = 0 }
            index = 0
        }

        @inline(__always)
        func process(_ input: Float) -> Float {
            let bufOut = buffer[index]
            let output = -input + bufOut
            buffer[index] = input + bufOut * 0.5
            index += 1
            if index >= buffer.count { index = 0 }
            return output
        }
    }

    private var lock = os_unfair_lock_s()
    private var pendingParams = NativeMusicDspParams()
    private var activeParams = NativeMusicDspParams()
    private var paramsGeneration: UInt64 = 1
    private var appliedGeneration: UInt64 = 0

    private var sampleRate: Double = 44100.0
    private var peqCoeffs: [BiquadCoeffs] = Array(repeating: BiquadCoeffs(), count: 10)
    private var peqStateL: [BiquadState] = Array(repeating: BiquadState(), count: 10)
    private var peqStateR: [BiquadState] = Array(repeating: BiquadState(), count: 10)
    private var coeffs: [BiquadCoeffs] = Array(repeating: BiquadCoeffs(), count: 10)
    private var stateL: [BiquadState] = Array(repeating: BiquadState(), count: 10)
    private var stateR: [BiquadState] = Array(repeating: BiquadState(), count: 10)

    // Crossfeed 700Hz 1-pole LP + 0.28ms delay line
    private var cfAlpha: Double = 0.1
    private var cfLpL: Double = 0
    private var cfLpR: Double = 0
    private var cfDelayL: [Double] = Array(repeating: 0, count: 64)
    private var cfDelayR: [Double] = Array(repeating: 0, count: 64)
    private var cfDelaySamples: Int = 12
    private var cfDelayIdx: Int = 0

    // Lightweight Schroeder Stereo Reverb (preallocated on prepare)
    private var combsL: [CombFilter] = []
    private var combsR: [CombFilter] = []
    private var allpassL: [AllpassFilter] = []
    private var allpassR: [AllpassFilter] = []
    private var configuredReverbPreset: String = "off"

    // Loudness normalizer & True-Peak Limiter envelopes
    private var loudnessRmsSq: Double = 0.02
    private var limiterEnv: Double = 0.0

    func updateParams(_ params: NativeMusicDspParams) {
        os_unfair_lock_lock(&lock)
        pendingParams = params
        paramsGeneration &+= 1
        os_unfair_lock_unlock(&lock)
    }

    func prepare(sampleRate: Double) {
        let sr = sampleRate > 8000 ? sampleRate : 44100.0
        self.sampleRate = sr
        resetStates()

        let rc = 1.0 / (2.0 * Double.pi * 700.0)
        let dt = 1.0 / sr
        cfAlpha = dt / (rc + dt)
        cfDelaySamples = max(1, min(63, Int((0.00028 * sr).rounded())))

        let srScale = sr / 44100.0
        let combLens = [1116, 1188, 1277, 1356]
        let apLens = [225, 556]
        combsL = combLens.map { CombFilter(size: Int(Double($0) * srScale)) }
        combsR = combLens.map { CombFilter(size: Int(Double($0 + 23) * srScale)) }
        allpassL = apLens.map { AllpassFilter(size: Int(Double($0) * srScale)) }
        allpassR = apLens.map { AllpassFilter(size: Int(Double($0 + 17) * srScale)) }

        os_unfair_lock_lock(&lock)
        appliedGeneration = 0
        os_unfair_lock_unlock(&lock)
    }

    func resetStates() {
        for i in 0..<10 {
            peqStateL[i] = BiquadState()
            peqStateR[i] = BiquadState()
            stateL[i] = BiquadState()
            stateR[i] = BiquadState()
        }
        cfLpL = 0
        cfLpR = 0
        for i in cfDelayL.indices { cfDelayL[i] = 0; cfDelayR[i] = 0 }
        cfDelayIdx = 0
        combsL.forEach { $0.reset() }
        combsR.forEach { $0.reset() }
        allpassL.forEach { $0.reset() }
        allpassR.forEach { $0.reset() }
        loudnessRmsSq = 0.02
        limiterEnv = 0.0
    }

    private func syncParamsIfNeeded() {
        os_unfair_lock_lock(&lock)
        let gen = paramsGeneration
        let needUpdate = (gen != appliedGeneration)
        let snapshot = pendingParams
        os_unfair_lock_unlock(&lock)

        guard needUpdate else { return }
        activeParams = snapshot
        appliedGeneration = gen

        for i in 0..<10 {
            if i < snapshot.peqFilters.count {
                let pf = snapshot.peqFilters[i]
                peqCoeffs[i] = Self.makeBiquad(
                    type: pf.type,
                    fc: pf.freq,
                    fs: sampleRate,
                    gainDb: pf.gainDb,
                    q: pf.q
                )
            } else {
                peqCoeffs[i] = BiquadCoeffs()
            }
        }

        for i in 0..<10 {
            let db = i < snapshot.bands.count ? snapshot.bands[i] : 0.0
            let type: Int = (i == 0) ? 0 : (i == 9 ? 2 : 1)
            coeffs[i] = Self.makeBiquad(
                type: type,
                fc: Self.eqFreqs[i],
                fs: sampleRate,
                gainDb: db,
                q: type == 1 ? 1.41 : 0.707
            )
        }

        if snapshot.reverbPreset != configuredReverbPreset {
            configuredReverbPreset = snapshot.reverbPreset
            let (fb, damp): (Float, Float)
            switch snapshot.reverbPreset {
            case "studio":
                (fb, damp) = (0.64, 0.28)
            case "vinyl_room":
                (fb, damp) = (0.72, 0.45)
            case "livehouse":
                (fb, damp) = (0.81, 0.32)
            case "concert_hall":
                (fb, damp) = (0.87, 0.38)
            default:
                (fb, damp) = (0.60, 0.35)
            }
            combsL.forEach { $0.feedback = fb; $0.damp = damp }
            combsR.forEach { $0.feedback = fb; $0.damp = damp }
        }
    }

    private static func makeBiquad(type: Int, fc: Double, fs: Double, gainDb: Double, q: Double) -> BiquadCoeffs {
        if abs(gainDb) < 0.01 { return BiquadCoeffs() }
        let A = pow(10.0, gainDb / 40.0)
        let w0 = 2.0 * Double.pi * min(fc, fs * 0.45) / fs
        let cosW0 = cos(w0)
        let sinW0 = sin(w0)
        let safeQ = max(0.25, q)

        var b0 = 1.0, b1 = 0.0, b2 = 0.0
        var a0 = 1.0, a1 = 0.0, a2 = 0.0

        if type == 1 {
            let alpha = sinW0 / (2.0 * safeQ)
            b0 = 1.0 + alpha * A
            b1 = -2.0 * cosW0
            b2 = 1.0 - alpha * A
            a0 = 1.0 + alpha / A
            a1 = -2.0 * cosW0
            a2 = 1.0 - alpha / A
        } else if type == 0 {
            let alpha = sinW0 / (2.0 * safeQ)
            let twoSqrtA = 2.0 * sqrt(A) * alpha
            b0 = A * ((A + 1.0) - (A - 1.0) * cosW0 + twoSqrtA)
            b1 = 2.0 * A * ((A - 1.0) - (A + 1.0) * cosW0)
            b2 = A * ((A + 1.0) - (A - 1.0) * cosW0 - twoSqrtA)
            a0 = (A + 1.0) + (A - 1.0) * cosW0 + twoSqrtA
            a1 = -2.0 * ((A - 1.0) + (A + 1.0) * cosW0)
            a2 = (A + 1.0) + (A - 1.0) * cosW0 - twoSqrtA
        } else {
            let alpha = sinW0 / (2.0 * safeQ)
            let twoSqrtA = 2.0 * sqrt(A) * alpha
            b0 = A * ((A + 1.0) + (A - 1.0) * cosW0 + twoSqrtA)
            b1 = -2.0 * A * ((A - 1.0) + (A + 1.0) * cosW0)
            b2 = A * ((A + 1.0) + (A - 1.0) * cosW0 - twoSqrtA)
            a0 = (A + 1.0) - (A - 1.0) * cosW0 + twoSqrtA
            a1 = 2.0 * ((A - 1.0) - (A + 1.0) * cosW0)
            a2 = (A + 1.0) - (A - 1.0) * cosW0 - twoSqrtA
        }

        return BiquadCoeffs(
            b0: b0 / a0,
            b1: b1 / a0,
            b2: b2 / a0,
            a1: a1 / a0,
            a2: a2 / a0,
            bypass: false
        )
    }

    func process(bufferList: UnsafeMutablePointer<AudioBufferList>, frameCount: Int, isInterleaved: Bool) {
        syncParamsIfNeeded()
        guard activeParams.isProcessingActive, frameCount > 0 else { return }

        let abl = UnsafeMutableAudioBufferListPointer(bufferList)
        guard !abl.isEmpty else { return }

        let p = activeParams
        let preampLin = pow(10.0, p.preampDb / 20.0)
        let warmth = p.tubeWarmth
        let useWarmth = warmth > 0.01
        let warmthDrive = 1.0 + warmth * 2.4
        let warmthBias = warmth * 0.06
        let warmthNorm = max(0.001, tanh(warmthDrive))
        let warmthBiasTanh = tanh(warmthDrive * warmthBias)
        let warmthWet = warmth * 0.45
        let warmthDry = 1.0 - warmthWet

        let width = p.stereoWidth
        let useWidth = abs(width - 1.0) >= 0.01
        let widthNorm = 1.0 / (1.0 + max(0.0, width - 1.0) * 0.25)

        let cf = p.crossfeed
        let useCrossfeed = cf >= 0.01
        let cfDirGain = 1.0 - cf * 0.22
        let cfCrossGain = cf * 0.28

        let useReverb = p.reverbPreset != "off" && p.reverbWet >= 0.005 && !combsL.isEmpty
        let revWet = Float(p.reverbWet)
        let revDry = Float(1.0 - p.reverbWet * 0.25)

        let useLoudness = p.loudnessNormalize
        let useLimiter = p.limiterEnabled
        let rmsAlpha = 1.0 - exp(-1.0 / max(1.0, sampleRate * 0.22))
        let limAttack = 1.0 - exp(-1.0 / max(1.0, sampleRate * 0.002))
        let limRelease = 1.0 - exp(-1.0 / max(1.0, sampleRate * 0.08))
        let limCeiling = 0.92 // ~ -0.72 dBFS true peak headroom

        let isStereoNonInterleaved = !isInterleaved && abl.count >= 2
        let isStereoInterleaved = isInterleaved && abl[0].mNumberChannels >= 2

        let ptrL: UnsafeMutablePointer<Float>?
        let ptrR: UnsafeMutablePointer<Float>?
        let stride: Int

        if isStereoNonInterleaved {
            ptrL = abl[0].mData?.assumingMemoryBound(to: Float.self)
            ptrR = abl[1].mData?.assumingMemoryBound(to: Float.self)
            stride = 1
        } else if isStereoInterleaved {
            let base = abl[0].mData?.assumingMemoryBound(to: Float.self)
            ptrL = base
            ptrR = base?.advanced(by: 1)
            stride = Int(abl[0].mNumberChannels)
        } else {
            ptrL = abl[0].mData?.assumingMemoryBound(to: Float.self)
            ptrR = nil
            stride = Int(max(1, abl[0].mNumberChannels))
        }

        guard let outL = ptrL else { return }

        for i in 0..<frameCount {
            let idx = i * stride
            var l = Double(outL[idx]) * preampLin
            var r = ptrR != nil ? Double(ptrR![idx]) * preampLin : l

            // 1a. 10-Slot Arbitrary-Freq/Q Headphone Calibration PEQ (AutoEQ)
            for b in 0..<10 {
                let c = peqCoeffs[b]
                if c.bypass { continue }
                let yL = c.b0 * l + peqStateL[b].z1
                peqStateL[b].z1 = c.b1 * l - c.a1 * yL + peqStateL[b].z2
                peqStateL[b].z2 = c.b2 * l - c.a2 * yL
                l = yL

                if ptrR != nil {
                    let yR = c.b0 * r + peqStateR[b].z1
                    peqStateR[b].z1 = c.b1 * r - c.a1 * yR + peqStateR[b].z2
                    peqStateR[b].z2 = c.b2 * r - c.a2 * yR
                    r = yR
                } else {
                    r = l
                }
            }

            // 1b. 10-Band 64-bit Direct Form II Transposed Biquad EQ
            for b in 0..<10 {
                let c = coeffs[b]
                if c.bypass { continue }
                let yL = c.b0 * l + stateL[b].z1
                stateL[b].z1 = c.b1 * l - c.a1 * yL + stateL[b].z2
                stateL[b].z2 = c.b2 * l - c.a2 * yL
                l = yL

                if ptrR != nil {
                    let yR = c.b0 * r + stateR[b].z1
                    stateR[b].z1 = c.b1 * r - c.a1 * yR + stateR[b].z2
                    stateR[b].z2 = c.b2 * r - c.a2 * yR
                    r = yR
                } else {
                    r = l
                }
            }

            // 2. Vinyl / Tube Warmth
            if useWarmth {
                let sL = (tanh(warmthDrive * (l + warmthBias)) - warmthBiasTanh) / warmthNorm
                l = l * warmthDry + sL * warmthWet
                if ptrR != nil {
                    let sR = (tanh(warmthDrive * (r + warmthBias)) - warmthBiasTanh) / warmthNorm
                    r = r * warmthDry + sR * warmthWet
                } else {
                    r = l
                }
            }

            // 3. Mid-Side Stereo Widener
            if useWidth && ptrR != nil {
                let mid = 0.5 * (l + r)
                let side = 0.5 * (l - r) * width
                l = (mid + side) * widthNorm
                r = (mid - side) * widthNorm
            }

            // 4. Binaural Crossfeed (700Hz LP + 0.28ms delay)
            if useCrossfeed && ptrR != nil {
                cfLpL += cfAlpha * (l - cfLpL)
                cfLpR += cfAlpha * (r - cfLpR)
                cfDelayL[cfDelayIdx] = cfLpL
                cfDelayR[cfDelayIdx] = cfLpR
                let readIdx = (cfDelayIdx + 64 - cfDelaySamples) & 63
                let delayedL = cfDelayL[readIdx]
                let delayedR = cfDelayR[readIdx]
                cfDelayIdx = (cfDelayIdx + 1) & 63
                let newL = l * cfDirGain + delayedR * cfCrossGain
                let newR = r * cfDirGain + delayedL * cfCrossGain
                l = newL
                r = newR
            }

            // 5. Stereo Schroeder Space Reverb
            if useReverb {
                let inF = Float(0.5 * (l + r)) * 0.25
                var revL: Float = 0
                var revR: Float = 0
                for c in combsL { revL += c.process(inF) }
                for c in combsR { revR += c.process(inF) }
                for ap in allpassL { revL = ap.process(revL) }
                for ap in allpassR { revR = ap.process(revR) }
                l = Double(Float(l) * revDry + revL * revWet)
                r = Double(Float(r) * revDry + revR * revWet)
            }

            // 6. Smart Loudness Normalizer (gentle RMS AGC)
            if useLoudness {
                let energy = 0.5 * (l * l + r * r)
                loudnessRmsSq += rmsAlpha * (energy - loudnessRmsSq)
                let rms = sqrt(max(1e-6, loudnessRmsSq))
                let targetRms = 0.16 // ~ -16 dBFS
                let desiredGain = min(2.2, max(0.45, pow(targetRms / rms, 0.55)))
                l *= desiredGain
                r *= desiredGain
            }

            // 7. True-Peak Soft Limiter
            if useLimiter {
                let peak = max(abs(l), abs(r))
                if peak > limiterEnv {
                    limiterEnv += limAttack * (peak - limiterEnv)
                } else {
                    limiterEnv += limRelease * (peak - limiterEnv)
                }
                if limiterEnv > limCeiling {
                    let reduction = limCeiling / limiterEnv
                    l *= reduction
                    r *= reduction
                }
            }

            outL[idx] = Float(max(-1.0, min(1.0, l)))
            if let outR = ptrR {
                outR[idx] = Float(max(-1.0, min(1.0, r)))
            }
        }
    }
}

// MARK: - MTAudioProcessingTap Context Wrapper

private final class AudioTapContext {
    let processor: RealTimeMusicDspProcessor
    var isInterleaved: Bool = false

    init(processor: RealTimeMusicDspProcessor) {
        self.processor = processor
    }
}

// MARK: - Native Music Audio Engine (AVPlayer + MTAudioProcessingTap + Lockscreen)

@MainActor
final class NativeMusicAudioEngine: NSObject {
    typealias EventHandler = ([String: Any]) -> Void

    private let localProxy: LocalStreamProxy
    private let onEvent: EventHandler
    private let dspProcessor = RealTimeMusicDspProcessor()

    private var player: AVPlayer?
    private var timeObserver: Any?
    private var itemStatusObs: NSKeyValueObservation?
    private var endObserver: NSObjectProtocol?
    private var failedObserver: NSObjectProtocol?
    private var routeObserver: NSObjectProtocol?
    private var interruptionObserver: NSObjectProtocol?

    private var loadToken: UInt64 = 0
    private var currentTitle: String = ""
    private var currentArtist: String = ""
    private var currentAlbum: String = ""
    private var currentCoverUrl: String = ""
    private var currentArtwork: MPMediaItemArtwork?
    private var artworkTask: Task<Void, Never>?
    private var currentDurationSec: Double = 0
    private var currentVolume: Float = 0.85
    private var currentMuted: Bool = false
    private var wasPlayingBeforeInterruption: Bool = false
    private var remoteCommandsConfigured = false
    private var isActive = false

    init(localProxy: LocalStreamProxy, onEvent: @escaping EventHandler) {
        self.localProxy = localProxy
        self.onEvent = onEvent
        super.init()
        setupAudioSessionObservers()
    }

    deinit {
        if let obs = routeObserver { NotificationCenter.default.removeObserver(obs) }
        if let obs = interruptionObserver { NotificationCenter.default.removeObserver(obs) }
    }

    // MARK: - Public Bridge Controls

    func load(payload: [String: Any]) {
        let rawUrl = (payload["url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !rawUrl.isEmpty else {
            emit(["type": "error", "message": "音频地址为空"])
            return
        }

        loadToken &+= 1
        let token = loadToken
        isActive = true

        currentTitle = (payload["title"] as? String) ?? ""
        currentArtist = (payload["artist"] as? String) ?? ""
        currentAlbum = (payload["album"] as? String) ?? ""
        let coverUrl = (payload["cover"] as? String) ?? ""
        currentDurationSec = max(0, (payload["durationSec"] as? NSNumber)?.doubleValue ?? 0)
        let seekSec = max(0, (payload["seekSec"] as? NSNumber)?.doubleValue ?? 0)
        let autoplay = (payload["autoplay"] as? Bool) ?? true
        currentVolume = min(max((payload["volume"] as? NSNumber)?.floatValue ?? 0.85, 0), 1)
        currentMuted = (payload["muted"] as? Bool) ?? false

        let dspParams = NativeMusicDspParams.parse(from: payload)
        dspProcessor.updateParams(dspParams)

        var headers: [String: String] = [:]
        if let rawHeaders = payload["headers"] as? [String: Any] {
            for (k, v) in rawHeaders {
                let key = k.trimmingCharacters(in: .whitespacesAndNewlines)
                let val = String(describing: v).trimmingCharacters(in: .whitespacesAndNewlines)
                if !key.isEmpty && !val.isEmpty { headers[key] = val }
            }
        }

        // 统一经本地 127.0.0.1 代理注入防盗链头与可靠 Range 支持（0 VPS 流量）；已是本地回环地址则直接播放避免套娃
        let lowerUrl = rawUrl.lowercased()
        let isAlreadyLoopback = lowerUrl.hasPrefix("http://127.0.0.1:") || lowerUrl.hasPrefix("http://localhost:")
        let playUrlString: String
        if !isAlreadyLoopback && (!headers.isEmpty || lowerUrl.hasPrefix("http://")) {
            localProxy.ensureRunning()
            playUrlString = localProxy.registerRule(url: rawUrl, headers: headers)
        } else {
            playUrlString = rawUrl
        }
        guard let url = URL(string: playUrlString) else {
            emit(["type": "error", "message": "无效的音频流地址"])
            return
        }

        activateAudioSession()
        configureRemoteCommandsIfNeeded()
        loadArtworkIfNeeded(urlString: coverUrl)

        teardownPlayerItemObservers()
        let asset = AVURLAsset(url: url)
        let item = AVPlayerItem(asset: asset)
        item.preferredForwardBufferDuration = 12

        if player == nil {
            let p = AVPlayer(playerItem: item)
            p.automaticallyWaitsToMinimizeStalling = true
            self.player = p
            installPeriodicTimeObserver(on: p)
        } else {
            player?.replaceCurrentItem(with: item)
        }

        player?.volume = currentMuted ? 0 : currentVolume
        player?.isMuted = currentMuted
        installItemObservers(for: item, token: token)

        emit(["type": "state", "status": "loading"])
        emitCurrentRouteInfo()
        updateNowPlayingInfo(elapsed: seekSec, isPlaying: autoplay)

        // 异步挂载 MTAudioProcessingTap（零开销实时 10 段 DSP；若流格式不支持 tap 则无感保持原生直出）
        Task { [weak self] in
            guard let self else { return }
            if let audioMix = await self.buildDspAudioMix(for: asset) {
                await MainActor.run {
                    guard self.loadToken == token, self.player?.currentItem === item else { return }
                    item.audioMix = audioMix
                }
            }
        }

        if seekSec > 0.25 {
            let target = CMTime(seconds: seekSec, preferredTimescale: 600)
            player?.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
                Task { @MainActor [weak self] in
                    guard let self, self.loadToken == token else { return }
                    if autoplay {
                        self.player?.play()
                        self.emit(["type": "state", "status": "playing"])
                        self.updateNowPlayingInfo(elapsed: seekSec, isPlaying: true)
                    } else {
                        self.emit(["type": "state", "status": "paused"])
                    }
                }
            }
        } else if autoplay {
            player?.play()
            emit(["type": "state", "status": "playing"])
        } else {
            emit(["type": "state", "status": "paused"])
        }
    }

    func play() {
        guard let player else { return }
        activateAudioSession()
        player.play()
        emit(["type": "state", "status": "playing"])
        updateNowPlayingInfo(elapsed: currentElapsedSec(), isPlaying: true)
    }

    func pause() {
        player?.pause()
        emit(["type": "state", "status": "paused"])
        updateNowPlayingInfo(elapsed: currentElapsedSec(), isPlaying: false)
    }

    func stop() {
        loadToken &+= 1
        isActive = false
        player?.pause()
        teardownPlayerItemObservers()
        player?.replaceCurrentItem(with: nil)
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        emit(["type": "state", "status": "idle"])
    }

    func seek(to sec: Double) {
        guard let player, sec.isFinite else { return }
        let clamped = max(0, sec)
        let target = CMTime(seconds: clamped, preferredTimescale: 600)
        player.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero)
        updateNowPlayingInfo(elapsed: clamped, isPlaying: player.rate > 0)
    }

    func setVolume(_ vol01: Float, muted: Bool) {
        currentVolume = min(max(vol01.isFinite ? vol01 : 0.85, 0), 1)
        currentMuted = muted
        player?.volume = muted ? 0 : currentVolume
        player?.isMuted = muted
    }

    func setDsp(payload: [String: Any]) {
        let params = NativeMusicDspParams.parse(from: payload)
        dspProcessor.updateParams(params)
    }

    // MARK: - MTAudioProcessingTap Builder

    // 兼容 iOS 18 SDK (tapOut 为 Unmanaged<MTAudioProcessingTap>?) 与 iOS 26+ SDK (CM_RETURNS_RETAINED_PARAMETER -> MTAudioProcessingTap?)
    private static func createAudioTap(
        using factory: (CFAllocator?, UnsafePointer<MTAudioProcessingTapCallbacks>, MTAudioProcessingTapCreationFlags, UnsafeMutablePointer<MTAudioProcessingTap?>) -> OSStatus,
        callbacks: UnsafePointer<MTAudioProcessingTapCallbacks>
    ) -> MTAudioProcessingTap? {
        var tap: MTAudioProcessingTap?
        let err = factory(kCFAllocatorDefault, callbacks, kMTAudioProcessingTapCreationFlag_PostEffects, &tap)
        return err == noErr ? tap : nil
    }

    private static func createAudioTap(
        using factory: (CFAllocator?, UnsafePointer<MTAudioProcessingTapCallbacks>, MTAudioProcessingTapCreationFlags, UnsafeMutablePointer<Unmanaged<MTAudioProcessingTap>?>) -> OSStatus,
        callbacks: UnsafePointer<MTAudioProcessingTapCallbacks>
    ) -> MTAudioProcessingTap? {
        var unmanagedTap: Unmanaged<MTAudioProcessingTap>?
        let err = factory(kCFAllocatorDefault, callbacks, kMTAudioProcessingTapCreationFlag_PostEffects, &unmanagedTap)
        guard err == noErr, let created = unmanagedTap?.takeRetainedValue() else {
            return nil
        }
        return created
    }

    private func buildDspAudioMix(for asset: AVURLAsset) async -> AVAudioMix? {
        guard let tracks = try? await asset.loadTracks(withMediaType: .audio),
              let audioTrack = tracks.first else {
            return nil
        }

        let ctx = AudioTapContext(processor: dspProcessor)
        let retainedCtx = Unmanaged.passRetained(ctx)
        var callbacks = MTAudioProcessingTapCallbacks(
            version: kMTAudioProcessingTapCallbacksVersion_0,
            clientInfo: retainedCtx.toOpaque(),
            init: { _, clientInfo, tapStorageOut in
                tapStorageOut.pointee = clientInfo
            },
            finalize: { tap in
                let storage = MTAudioProcessingTapGetStorage(tap)
                Unmanaged<AudioTapContext>.fromOpaque(storage).release()
            },
            prepare: { tap, _, processingFormat in
                let storage = MTAudioProcessingTapGetStorage(tap)
                let ctx = Unmanaged<AudioTapContext>.fromOpaque(storage).takeUnretainedValue()
                let asbd = processingFormat.pointee
                ctx.isInterleaved = (asbd.mFormatFlags & kAudioFormatFlagIsNonInterleaved) == 0
                ctx.processor.prepare(sampleRate: asbd.mSampleRate)
            },
            unprepare: { tap in
                let storage = MTAudioProcessingTapGetStorage(tap)
                let ctx = Unmanaged<AudioTapContext>.fromOpaque(storage).takeUnretainedValue()
                ctx.processor.resetStates()
            },
            process: { tap, numberFrames, _, bufferListInOut, numberFramesOut, flagsOut in
                let status = MTAudioProcessingTapGetSourceAudio(
                    tap,
                    numberFrames,
                    bufferListInOut,
                    flagsOut,
                    nil,
                    numberFramesOut
                )
                guard status == noErr, numberFramesOut.pointee > 0 else { return }
                let storage = MTAudioProcessingTapGetStorage(tap)
                let ctx = Unmanaged<AudioTapContext>.fromOpaque(storage).takeUnretainedValue()
                ctx.processor.process(
                    bufferList: bufferListInOut,
                    frameCount: Int(numberFramesOut.pointee),
                    isInterleaved: ctx.isInterleaved
                )
            }
        )

        guard let createdTap = Self.createAudioTap(using: MTAudioProcessingTapCreate, callbacks: &callbacks) else {
            retainedCtx.release()
            return nil
        }

        let inputParams = AVMutableAudioMixInputParameters(track: audioTrack)
        inputParams.audioTapProcessor = createdTap
        let mix = AVMutableAudioMix()
        mix.inputParameters = [inputParams]
        return mix
    }

    // MARK: - Observers & AudioSession

    private func activateAudioSession() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playback, mode: .default, options: [])
            try session.setActive(true)
        } catch {
            // Keep playback resilient even if another audio session transition is in flight
        }
    }

    private func setupAudioSessionObservers() {
        routeObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.routeChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] note in
            let reasonVal = (note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt) ?? 0
            let reason = AVAudioSession.RouteChangeReason(rawValue: reasonVal)
            Task { @MainActor [weak self] in
                guard let self, self.isActive else { return }
                if reason == .oldDeviceUnavailable {
                    self.pause()
                }
                self.emitCurrentRouteInfo()
            }
        }

        interruptionObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: nil,
            queue: .main
        ) { [weak self] note in
            let typeVal = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt) ?? 0
            let type = AVAudioSession.InterruptionType(rawValue: typeVal)
            let optVal = (note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt) ?? 0
            let options = AVAudioSession.InterruptionOptions(rawValue: optVal)
            Task { @MainActor [weak self] in
                guard let self, self.isActive else { return }
                switch type {
                case .began:
                    self.wasPlayingBeforeInterruption = (self.player?.rate ?? 0) > 0
                    self.pause()
                case .ended:
                    if options.contains(.shouldResume) && self.wasPlayingBeforeInterruption {
                        self.play()
                    }
                    self.wasPlayingBeforeInterruption = false
                default:
                    break
                }
            }
        }
    }

    private func emitCurrentRouteInfo() {
        let session = AVAudioSession.sharedInstance()
        let outPort = session.currentRoute.outputs.first
        let deviceName = outPort?.portName ?? "iOS 音频输出"
        let sr = Int(session.sampleRate.rounded())
        emit([
            "type": "route",
            "outputDevice": deviceName,
            "sampleRate": sr > 0 ? sr : 48000,
        ])
    }

    private func installPeriodicTimeObserver(on player: AVPlayer) {
        let interval = CMTime(seconds: 0.35, preferredTimescale: 600)
        timeObserver = player.addPeriodicTimeObserver(forInterval: interval, queue: .main) { [weak self] time in
            Task { @MainActor [weak self] in
                guard let self, self.isActive else { return }
                let pos = time.seconds.isFinite && time.seconds >= 0 ? time.seconds : 0
                let itemDur = self.player?.currentItem?.duration.seconds ?? 0
                let dur = (itemDur.isFinite && itemDur > 0) ? itemDur : self.currentDurationSec
                if dur > 0 { self.currentDurationSec = dur }
                self.emit([
                    "type": "time",
                    "positionSec": pos,
                    "durationSec": dur,
                ])
            }
        }
    }

    private func installItemObservers(for item: AVPlayerItem, token: UInt64) {
        itemStatusObs = item.observe(\.status, options: [.new]) { [weak self] observed, _ in
            Task { @MainActor [weak self] in
                guard let self, self.loadToken == token else { return }
                switch observed.status {
                case .failed:
                    let msg = observed.error?.localizedDescription ?? "原生音频解码失败"
                    self.emit(["type": "error", "message": msg])
                case .readyToPlay:
                    let dur = observed.duration.seconds
                    if dur.isFinite && dur > 0 {
                        self.currentDurationSec = dur
                    }
                    self.emitCurrentRouteInfo()
                    self.updateNowPlayingInfo(elapsed: self.currentElapsedSec(), isPlaying: (self.player?.rate ?? 0) > 0)
                default:
                    break
                }
            }
        }

        endObserver = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemDidPlayToEndTime,
            object: item,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.loadToken == token else { return }
                self.emit(["type": "ended"])
            }
        }

        failedObserver = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemFailedToPlayToEndTime,
            object: item,
            queue: .main
        ) { [weak self] note in
            let errMsg = (note.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error)?.localizedDescription
            Task { @MainActor [weak self] in
                guard let self, self.loadToken == token else { return }
                self.emit(["type": "error", "message": errMsg ?? "音频流播放中断"])
            }
        }
    }

    private func teardownPlayerItemObservers() {
        itemStatusObs?.invalidate()
        itemStatusObs = nil
        if let obs = endObserver { NotificationCenter.default.removeObserver(obs); endObserver = nil }
        if let obs = failedObserver { NotificationCenter.default.removeObserver(obs); failedObserver = nil }
    }

    // MARK: - Lockscreen / Control Center (MPNowPlayingInfoCenter)

    private func configureRemoteCommandsIfNeeded() {
        guard !remoteCommandsConfigured else { return }
        remoteCommandsConfigured = true
        let center = MPRemoteCommandCenter.shared()

        center.playCommand.isEnabled = true
        center.playCommand.addTarget { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.isActive else { return }
                self.play()
                self.emit(["type": "remote", "action": "play"])
            }
            return .success
        }

        center.pauseCommand.isEnabled = true
        center.pauseCommand.addTarget { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.isActive else { return }
                self.pause()
                self.emit(["type": "remote", "action": "pause"])
            }
            return .success
        }

        center.togglePlayPauseCommand.isEnabled = true
        center.togglePlayPauseCommand.addTarget { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.isActive else { return }
                if (self.player?.rate ?? 0) > 0 {
                    self.pause()
                    self.emit(["type": "remote", "action": "pause"])
                } else {
                    self.play()
                    self.emit(["type": "remote", "action": "play"])
                }
            }
            return .success
        }

        center.nextTrackCommand.isEnabled = true
        center.nextTrackCommand.addTarget { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.isActive else { return }
                self.emit(["type": "remote", "action": "next"])
            }
            return .success
        }

        center.previousTrackCommand.isEnabled = true
        center.previousTrackCommand.addTarget { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.isActive else { return }
                self.emit(["type": "remote", "action": "prev"])
            }
            return .success
        }

        center.changePlaybackPositionCommand.isEnabled = true
        center.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let posEvent = event as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            let sec = posEvent.positionTime
            Task { @MainActor [weak self] in
                guard let self, self.isActive else { return }
                self.seek(to: sec)
                self.emit(["type": "remote", "action": "seek", "seekSec": sec])
            }
            return .success
        }
    }

    private func loadArtworkIfNeeded(urlString: String) {
        guard urlString != currentCoverUrl else { return }
        currentCoverUrl = urlString
        currentArtwork = nil
        artworkTask?.cancel()
        guard let url = URL(string: urlString), !urlString.isEmpty else { return }
        artworkTask = Task { [weak self] in
            guard let (data, _) = try? await URLSession.shared.data(from: url),
                  let image = UIImage(data: data) else { return }
            let artwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
            await MainActor.run { [weak self] in
                guard let self, self.currentCoverUrl == urlString else { return }
                self.currentArtwork = artwork
                self.updateNowPlayingInfo(elapsed: self.currentElapsedSec(), isPlaying: (self.player?.rate ?? 0) > 0)
            }
        }
    }

    private func updateNowPlayingInfo(elapsed: Double, isPlaying: Bool) {
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: currentTitle,
            MPMediaItemPropertyArtist: currentArtist,
            MPMediaItemPropertyAlbumTitle: currentAlbum,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: max(0, elapsed),
            MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? 1.0 : 0.0,
        ]
        if currentDurationSec > 0 {
            info[MPMediaItemPropertyPlaybackDuration] = currentDurationSec
        }
        if let artwork = currentArtwork {
            info[MPMediaItemPropertyArtwork] = artwork
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    private func currentElapsedSec() -> Double {
        let s = player?.currentTime().seconds ?? 0
        return s.isFinite && s >= 0 ? s : 0
    }

    private func emit(_ payload: [String: Any]) {
        onEvent(payload)
    }
}
