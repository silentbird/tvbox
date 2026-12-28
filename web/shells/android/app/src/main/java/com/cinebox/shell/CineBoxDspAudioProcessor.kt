package com.cinebox.shell

import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import org.json.JSONObject
import java.nio.ByteBuffer
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tanh

data class NativePeqBand(
    /** 0 = lowshelf, 1 = peaking, 2 = highshelf */
    val type: Int,
    val freq: Double,
    val gainDb: Double,
    val q: Double,
)

data class NativeMusicDspParams(
    val enabled: Boolean = false,
    val bands: DoubleArray = DoubleArray(10),
    val peqFilters: List<NativePeqBand> = emptyList(),
    val preampDb: Double = 0.0,
    val limiterEnabled: Boolean = true,
    val loudnessNormalize: Boolean = false,
    val stereoWidth: Double = 1.0,
    val crossfeed: Double = 0.0,
    val reverbPreset: String = "off",
    val reverbWet: Double = 0.0,
    val tubeWarmth: Double = 0.0,
) {
    val isProcessingActive: Boolean
        get() {
            if (!enabled) return false
            if (bands.any { abs(it) >= 0.05 }) return true
            if (peqFilters.any { abs(it.gainDb) >= 0.05 }) return true
            if (abs(preampDb) >= 0.05) return true
            if (loudnessNormalize) return true
            if (abs(stereoWidth - 1.0) >= 0.01) return true
            if (crossfeed >= 0.01) return true
            if (reverbPreset != "off" && reverbWet >= 0.01) return true
            if (tubeWarmth >= 0.01) return true
            return false
        }

    companion object {
        fun parse(root: JSONObject?): NativeMusicDspParams {
            if (root == null) return NativeMusicDspParams()
            val dsp = root.optJSONObject("dsp") ?: root
            val enabled = dsp.optBoolean("enabled", false)
            val limiterEnabled = dsp.optBoolean("limiterEnabled", true)
            val loudnessNormalize = dsp.optBoolean("loudnessNormalize", false)
            val stereoWidth = dsp.optDouble("stereoWidth", 1.0).let {
                if (it.isFinite()) it.coerceIn(0.0, 1.6) else 1.0
            }
            val crossfeed = dsp.optDouble("crossfeed", 0.0).let {
                if (it.isFinite()) it.coerceIn(0.0, 1.0) else 0.0
            }
            val reverbPreset = dsp.optString("reverbPreset", "off")
            val reverbWet = dsp.optDouble("reverbWet", 0.0).let {
                if (it.isFinite()) it.coerceIn(0.0, 0.45) else 0.0
            }
            val tubeWarmth = dsp.optDouble("tubeWarmth", 0.0).let {
                if (it.isFinite()) it.coerceIn(0.0, 1.0) else 0.0
            }

            val bands = DoubleArray(10)
            val effArr = root.optJSONArray("effectiveBands")
            val rawArr = dsp.optJSONArray("bands")
            val srcArr = if (effArr != null && effArr.length() >= 10) effArr else rawArr
            val bandBound = if (srcArr === effArr) 15.0 else 12.0
            if (srcArr != null) {
                for (i in 0 until min(10, srcArr.length())) {
                    val v = srcArr.optDouble(i, 0.0)
                    bands[i] = if (v.isFinite()) v.coerceIn(-bandBound, bandBound) else 0.0
                }
            }

            val peqFilters = mutableListOf<NativePeqBand>()
            val peqArr = root.optJSONArray("peqFilters")
            if (peqArr != null) {
                for (i in 0 until min(10, peqArr.length())) {
                    val item = peqArr.optJSONObject(i) ?: continue
                    val freq = item.optDouble("freq", 1000.0)
                    val gain = item.optDouble("gainDb", 0.0)
                    val q = item.optDouble("q", 1.41)
                    if (!freq.isFinite() || !gain.isFinite() || !q.isFinite() || abs(gain) < 0.01) continue
                    val typeInt = when (item.optString("type", "peaking").lowercase()) {
                        "lowshelf" -> 0
                        "highshelf" -> 2
                        else -> 1
                    }
                    peqFilters.add(
                        NativePeqBand(
                            type = typeInt,
                            freq = freq.coerceIn(20.0, 20000.0),
                            gainDb = gain.coerceIn(-15.0, 15.0),
                            q = q.coerceIn(0.25, 12.0),
                        )
                    )
                }
            }

            val preampDb = if (root.has("effectivePreampDb")) {
                val v = root.optDouble("effectivePreampDb", 0.0)
                if (v.isFinite()) v.coerceIn(-18.0, 6.0) else 0.0
            } else {
                val manual = dsp.optDouble("preampDb", 0.0).let { if (it.isFinite()) it else 0.0 }
                val auto = dsp.optBoolean("preampAuto", true)
                val peak = bands.maxOrNull() ?: 0.0
                val autoHeadroom = if (auto && peak > 0.0) -peak * 0.85 else 0.0
                (autoHeadroom + manual).coerceIn(-18.0, 6.0)
            }

            return NativeMusicDspParams(
                enabled = enabled,
                bands = bands,
                peqFilters = peqFilters,
                preampDb = preampDb,
                limiterEnabled = limiterEnabled,
                loudnessNormalize = loudnessNormalize,
                stereoWidth = stereoWidth,
                crossfeed = crossfeed,
                reverbPreset = reverbPreset,
                reverbWet = reverbWet,
                tubeWarmth = tubeWarmth,
            )
        }
    }
}

/**
 * 64-bit 双精度 ExoPlayer 自定义音频处理器：
 * 完整对齐 Web Audio / iOS 原生引擎的 10 段参量 EQ、自动净空 Pre-amp、黑胶温暖度、
 * Mid-Side 声场拓宽、耳机 Crossfeed、Schroeder 立体声空间混响、智能响度平衡与真峰值防削波限幅器。
 * 在 24-bit/32-bit Hi-Res FLAC 上输出全精度 PCM_FLOAT，不截断动态范围。
 */
@UnstableApi
class CineBoxDspAudioProcessor : BaseAudioProcessor() {

    private class BiquadCoeffs(
        val b0: Double = 1.0,
        val b1: Double = 0.0,
        val b2: Double = 0.0,
        val a1: Double = 0.0,
        val a2: Double = 0.0,
        val bypass: Boolean = true,
    )

    private class CombFilter(size: Int) {
        private val buf = FloatArray(max(8, size))
        private var idx = 0
        private var store = 0f
        var feedback = 0.72f
        var damp = 0.35f

        fun reset() {
            buf.fill(0f)
            idx = 0
            store = 0f
        }

        fun process(input: Float): Float {
            val out = buf[idx]
            store = out * (1f - damp) + store * damp
            buf[idx] = input + store * feedback
            idx++
            if (idx >= buf.size) idx = 0
            return out
        }
    }

    private class AllpassFilter(size: Int) {
        private val buf = FloatArray(max(8, size))
        private var idx = 0

        fun reset() {
            buf.fill(0f)
            idx = 0
        }

        fun process(input: Float): Float {
            val bufOut = buf[idx]
            val out = -input + bufOut
            buf[idx] = input + bufOut * 0.5f
            idx++
            if (idx >= buf.size) idx = 0
            return out
        }
    }

    @Volatile
    private var pendingParams: NativeMusicDspParams = NativeMusicDspParams()

    @Volatile
    private var paramsVersion: Long = 1L

    private var appliedVersion: Long = 0L
    private var activeParams: NativeMusicDspParams = NativeMusicDspParams()

    private var sampleRateHz: Double = 44100.0
    private val peqCoeffs = Array(10) { BiquadCoeffs() }
    private val peqZ1L = DoubleArray(10)
    private val peqZ2L = DoubleArray(10)
    private val peqZ1R = DoubleArray(10)
    private val peqZ2R = DoubleArray(10)
    private val coeffs = Array(10) { BiquadCoeffs() }
    private val z1L = DoubleArray(10)
    private val z2L = DoubleArray(10)
    private val z1R = DoubleArray(10)
    private val z2R = DoubleArray(10)

    // Crossfeed 700Hz 1-pole LP + 0.28ms delay
    private var cfAlpha = 0.1
    private var cfLpL = 0.0
    private var cfLpR = 0.0
    private val cfDelayL = DoubleArray(64)
    private val cfDelayR = DoubleArray(64)
    private var cfDelaySamples = 12
    private var cfDelayIdx = 0

    // Lightweight Schroeder Stereo Reverb
    private var combsL: Array<CombFilter> = emptyArray()
    private var combsR: Array<CombFilter> = emptyArray()
    private var allpassL: Array<AllpassFilter> = emptyArray()
    private var allpassR: Array<AllpassFilter> = emptyArray()
    private var configuredReverbPreset = "off"

    private var loudnessRmsSq = 0.02
    private var limiterEnv = 0.0

    fun updateParams(params: NativeMusicDspParams) {
        pendingParams = params
        paramsVersion++
    }

    override fun onConfigure(inputAudioFormat: AudioProcessor.AudioFormat): AudioProcessor.AudioFormat {
        val encoding = inputAudioFormat.encoding
        if (encoding != C.ENCODING_PCM_16BIT &&
            encoding != C.ENCODING_PCM_24BIT &&
            encoding != C.ENCODING_PCM_32BIT &&
            encoding != C.ENCODING_PCM_FLOAT
        ) {
            return AudioProcessor.AudioFormat.NOT_SET
        }
        if (inputAudioFormat.channelCount != 1 && inputAudioFormat.channelCount != 2) {
            return AudioProcessor.AudioFormat.NOT_SET
        }
        setupForSampleRate(inputAudioFormat.sampleRate.toDouble())
        // 统一输出 32-bit Float PCM，避免 24bit Hi-Res 截断与 16bit 重复量化底噪
        return AudioProcessor.AudioFormat(
            inputAudioFormat.sampleRate,
            inputAudioFormat.channelCount,
            C.ENCODING_PCM_FLOAT,
        )
    }

    override fun onFlush() {
        resetDspState()
    }

    override fun onReset() {
        resetDspState()
    }

    private fun setupForSampleRate(sr: Double) {
        val safeSr = if (sr > 8000.0) sr else 44100.0
        sampleRateHz = safeSr
        val rc = 1.0 / (2.0 * PI * 700.0)
        val dt = 1.0 / safeSr
        cfAlpha = dt / (rc + dt)
        cfDelaySamples = ((0.00028 * safeSr).toInt()).coerceIn(1, 63)

        val scale = safeSr / 44100.0
        val combLens = intArrayOf(1116, 1188, 1277, 1356)
        val apLens = intArrayOf(225, 556)
        combsL = Array(combLens.size) { CombFilter((combLens[it] * scale).toInt()) }
        combsR = Array(combLens.size) { CombFilter(((combLens[it] + 23) * scale).toInt()) }
        allpassL = Array(apLens.size) { AllpassFilter((apLens[it] * scale).toInt()) }
        allpassR = Array(apLens.size) { AllpassFilter(((apLens[it] + 17) * scale).toInt()) }

        configuredReverbPreset = "off"
        appliedVersion = 0L
        resetDspState()
    }

    private fun resetDspState() {
        peqZ1L.fill(0.0)
        peqZ2L.fill(0.0)
        peqZ1R.fill(0.0)
        peqZ2R.fill(0.0)
        z1L.fill(0.0)
        z2L.fill(0.0)
        z1R.fill(0.0)
        z2R.fill(0.0)
        cfLpL = 0.0
        cfLpR = 0.0
        cfDelayL.fill(0.0)
        cfDelayR.fill(0.0)
        cfDelayIdx = 0
        combsL.forEach { it.reset() }
        combsR.forEach { it.reset() }
        allpassL.forEach { it.reset() }
        allpassR.forEach { it.reset() }
        loudnessRmsSq = 0.02
        limiterEnv = 0.0
    }

    private fun syncParamsIfNeeded() {
        val ver = paramsVersion
        if (ver == appliedVersion) return
        val p = pendingParams
        activeParams = p
        appliedVersion = ver

        for (i in 0 until 10) {
            if (i < p.peqFilters.size) {
                val pf = p.peqFilters[i]
                peqCoeffs[i] = makeBiquad(pf.type, pf.freq, sampleRateHz, pf.gainDb, pf.q)
            } else {
                peqCoeffs[i] = BiquadCoeffs()
            }
        }

        for (i in 0 until 10) {
            val db = if (i < p.bands.size) p.bands[i] else 0.0
            val type = when (i) {
                0 -> 0
                9 -> 2
                else -> 1
            }
            coeffs[i] = makeBiquad(type, EQ_FREQS[i], sampleRateHz, db, if (type == 1) 1.41 else 0.707)
        }

        if (p.reverbPreset != configuredReverbPreset) {
            configuredReverbPreset = p.reverbPreset
            val (fb, damp) = when (p.reverbPreset) {
                "studio" -> 0.64f to 0.28f
                "vinyl_room" -> 0.72f to 0.45f
                "livehouse" -> 0.81f to 0.32f
                "concert_hall" -> 0.87f to 0.38f
                else -> 0.60f to 0.35f
            }
            combsL.forEach { it.feedback = fb; it.damp = damp }
            combsR.forEach { it.feedback = fb; it.damp = damp }
        }
    }

    override fun queueInput(inputBuffer: ByteBuffer) {
        syncParamsIfNeeded()
        val remaining = inputBuffer.remaining()
        if (remaining == 0) return

        val channels = inputAudioFormat.channelCount
        val bytesPerSample = when (inputAudioFormat.encoding) {
            C.ENCODING_PCM_16BIT -> 2
            C.ENCODING_PCM_24BIT -> 3
            C.ENCODING_PCM_32BIT -> 4
            C.ENCODING_PCM_FLOAT -> 4
            else -> return
        }
        val frameBytes = bytesPerSample * channels
        val frameCount = remaining / frameBytes
        if (frameCount <= 0) return

        val outBuf = replaceOutputBuffer(frameCount * channels * 4)
        val p = activeParams
        val dspOn = p.isProcessingActive

        val preampLin = if (dspOn) 10.0.pow(p.preampDb / 20.0) else 1.0
        val warmth = p.tubeWarmth
        val useWarmth = dspOn && warmth > 0.01
        val warmthDrive = 1.0 + warmth * 2.4
        val warmthBias = warmth * 0.06
        val warmthNorm = max(0.001, tanh(warmthDrive))
        val warmthBiasTanh = tanh(warmthDrive * warmthBias)
        val warmthWet = warmth * 0.45
        val warmthDry = 1.0 - warmthWet

        val width = p.stereoWidth
        val useWidth = dspOn && channels == 2 && abs(width - 1.0) >= 0.01
        val widthNorm = 1.0 / (1.0 + max(0.0, width - 1.0) * 0.25)

        val cf = p.crossfeed
        val useCrossfeed = dspOn && channels == 2 && cf >= 0.01
        val cfDirGain = 1.0 - cf * 0.22
        val cfCrossGain = cf * 0.28

        val useReverb = dspOn && p.reverbPreset != "off" && p.reverbWet >= 0.005 && combsL.isNotEmpty()
        val revWet = p.reverbWet.toFloat()
        val revDry = (1.0 - p.reverbWet * 0.25).toFloat()

        val useLoudness = dspOn && p.loudnessNormalize
        val useLimiter = dspOn && p.limiterEnabled
        val rmsAlpha = 1.0 - exp(-1.0 / max(1.0, sampleRateHz * 0.22))
        val limAttack = 1.0 - exp(-1.0 / max(1.0, sampleRateHz * 0.002))
        val limRelease = 1.0 - exp(-1.0 / max(1.0, sampleRateHz * 0.08))
        val limCeiling = 0.92

        val encoding = inputAudioFormat.encoding
        for (f in 0 until frameCount) {
            var l = readSampleNormalized(inputBuffer, encoding)
            var r = if (channels == 2) readSampleNormalized(inputBuffer, encoding) else l

            if (dspOn) {
                l *= preampLin
                r *= preampLin

                // 10-slot arbitrary-freq/Q Headphone Calibration PEQ (AutoEQ)
                for (b in 0 until 10) {
                    val c = peqCoeffs[b]
                    if (c.bypass) continue
                    val yL = c.b0 * l + peqZ1L[b]
                    peqZ1L[b] = c.b1 * l - c.a1 * yL + peqZ2L[b]
                    peqZ2L[b] = c.b2 * l - c.a2 * yL
                    l = yL

                    if (channels == 2) {
                        val yR = c.b0 * r + peqZ1R[b]
                        peqZ1R[b] = c.b1 * r - c.a1 * yR + peqZ2R[b]
                        peqZ2R[b] = c.b2 * r - c.a2 * yR
                        r = yR
                    } else {
                        r = l
                    }
                }

                for (b in 0 until 10) {
                    val c = coeffs[b]
                    if (c.bypass) continue
                    val yL = c.b0 * l + z1L[b]
                    z1L[b] = c.b1 * l - c.a1 * yL + z2L[b]
                    z2L[b] = c.b2 * l - c.a2 * yL
                    l = yL

                    if (channels == 2) {
                        val yR = c.b0 * r + z1R[b]
                        z1R[b] = c.b1 * r - c.a1 * yR + z2R[b]
                        z2R[b] = c.b2 * r - c.a2 * yR
                        r = yR
                    } else {
                        r = l
                    }
                }

                if (useWarmth) {
                    val sL = (tanh(warmthDrive * (l + warmthBias)) - warmthBiasTanh) / warmthNorm
                    l = l * warmthDry + sL * warmthWet
                    if (channels == 2) {
                        val sR = (tanh(warmthDrive * (r + warmthBias)) - warmthBiasTanh) / warmthNorm
                        r = r * warmthDry + sR * warmthWet
                    } else {
                        r = l
                    }
                }

                if (useWidth) {
                    val mid = 0.5 * (l + r)
                    val side = 0.5 * (l - r) * width
                    l = (mid + side) * widthNorm
                    r = (mid - side) * widthNorm
                }

                if (useCrossfeed) {
                    cfLpL += cfAlpha * (l - cfLpL)
                    cfLpR += cfAlpha * (r - cfLpR)
                    cfDelayL[cfDelayIdx] = cfLpL
                    cfDelayR[cfDelayIdx] = cfLpR
                    val readIdx = (cfDelayIdx + 64 - cfDelaySamples) and 63
                    val delayedL = cfDelayL[readIdx]
                    val delayedR = cfDelayR[readIdx]
                    cfDelayIdx = (cfDelayIdx + 1) and 63
                    val newL = l * cfDirGain + delayedR * cfCrossGain
                    val newR = r * cfDirGain + delayedL * cfCrossGain
                    l = newL
                    r = newR
                }

                if (useReverb) {
                    val inF = (0.5 * (l + r)).toFloat() * 0.25f
                    var revL = 0f
                    var revR = 0f
                    for (c in combsL) revL += c.process(inF)
                    for (c in combsR) revR += c.process(inF)
                    for (ap in allpassL) revL = ap.process(revL)
                    for (ap in allpassR) revR = ap.process(revR)
                    l = (l.toFloat() * revDry + revL * revWet).toDouble()
                    r = (r.toFloat() * revDry + revR * revWet).toDouble()
                }

                if (useLoudness) {
                    val energy = 0.5 * (l * l + r * r)
                    loudnessRmsSq += rmsAlpha * (energy - loudnessRmsSq)
                    val rms = sqrt(max(1e-6, loudnessRmsSq))
                    val desiredGain = (0.16 / rms).pow(0.55).coerceIn(0.45, 2.2)
                    l *= desiredGain
                    r *= desiredGain
                }

                if (useLimiter) {
                    val peak = max(abs(l), abs(r))
                    limiterEnv += (if (peak > limiterEnv) limAttack else limRelease) * (peak - limiterEnv)
                    if (limiterEnv > limCeiling) {
                        val reduction = limCeiling / limiterEnv
                        l *= reduction
                        r *= reduction
                    }
                }
            }

            outBuf.putFloat(l.coerceIn(-1.0, 1.0).toFloat())
            if (channels == 2) {
                outBuf.putFloat(r.coerceIn(-1.0, 1.0).toFloat())
            }
        }

        outBuf.flip()
    }

    private fun readSampleNormalized(buf: ByteBuffer, encoding: Int): Double {
        return when (encoding) {
            C.ENCODING_PCM_16BIT -> buf.short.toDouble() / 32768.0
            C.ENCODING_PCM_24BIT -> {
                val b0 = buf.get().toInt() and 0xFF
                val b1 = buf.get().toInt() and 0xFF
                val b2 = buf.get().toInt() // signed MSB
                val sample = (b2 shl 16) or (b1 shl 8) or b0
                sample.toDouble() / 8388608.0
            }
            C.ENCODING_PCM_32BIT -> buf.int.toDouble() / 2147483648.0
            C.ENCODING_PCM_FLOAT -> buf.float.toDouble()
            else -> 0.0
        }
    }

    companion object {
        private val EQ_FREQS = doubleArrayOf(
            31.0, 62.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0
        )

        private fun makeBiquad(type: Int, fc: Double, fs: Double, gainDb: Double, q: Double): BiquadCoeffs {
            if (abs(gainDb) < 0.01) return BiquadCoeffs()
            val a = 10.0.pow(gainDb / 40.0)
            val w0 = 2.0 * PI * min(fc, fs * 0.45) / fs
            val cosW0 = cos(w0)
            val sinW0 = sin(w0)
            val safeQ = max(0.25, q)

            var b0 = 1.0
            var b1 = 0.0
            var b2 = 0.0
            var a0 = 1.0
            var a1 = 0.0
            var a2 = 0.0

            when (type) {
                1 -> {
                    val alpha = sinW0 / (2.0 * safeQ)
                    b0 = 1.0 + alpha * a
                    b1 = -2.0 * cosW0
                    b2 = 1.0 - alpha * a
                    a0 = 1.0 + alpha / a
                    a1 = -2.0 * cosW0
                    a2 = 1.0 - alpha / a
                }
                0 -> {
                    val alpha = sinW0 / (2.0 * safeQ)
                    val twoSqrtA = 2.0 * sqrt(a) * alpha
                    b0 = a * ((a + 1.0) - (a - 1.0) * cosW0 + twoSqrtA)
                    b1 = 2.0 * a * ((a - 1.0) - (a + 1.0) * cosW0)
                    b2 = a * ((a + 1.0) - (a - 1.0) * cosW0 - twoSqrtA)
                    a0 = (a + 1.0) + (a - 1.0) * cosW0 + twoSqrtA
                    a1 = -2.0 * ((a - 1.0) + (a + 1.0) * cosW0)
                    a2 = (a + 1.0) + (a - 1.0) * cosW0 - twoSqrtA
                }
                else -> {
                    val alpha = sinW0 / (2.0 * safeQ)
                    val twoSqrtA = 2.0 * sqrt(a) * alpha
                    b0 = a * ((a + 1.0) + (a - 1.0) * cosW0 + twoSqrtA)
                    b1 = -2.0 * a * ((a - 1.0) + (a + 1.0) * cosW0)
                    b2 = a * ((a + 1.0) + (a - 1.0) * cosW0 - twoSqrtA)
                    a0 = (a + 1.0) - (a - 1.0) * cosW0 + twoSqrtA
                    a1 = 2.0 * ((a - 1.0) - (a + 1.0) * cosW0)
                    a2 = (a + 1.0) - (a - 1.0) * cosW0 - twoSqrtA
                }
            }

            return BiquadCoeffs(
                b0 = b0 / a0,
                b1 = b1 / a0,
                b2 = b2 / a0,
                a1 = a1 / a0,
                a2 = a2 / a0,
                bypass = false,
            )
        }
    }
}
