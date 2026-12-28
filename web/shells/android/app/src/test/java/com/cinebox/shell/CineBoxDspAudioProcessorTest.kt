package com.cinebox.shell

import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.util.UnstableApi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin

@UnstableApi
class CineBoxDspAudioProcessorTest {

    @Test
    fun bypassPreservesSignalAndOutputsFloatPcm() {
        val processor = CineBoxDspAudioProcessor()
        val outFmt = processor.configure(
            AudioProcessor.AudioFormat(44100, 2, C.ENCODING_PCM_16BIT)
        )
        assertEquals(C.ENCODING_PCM_FLOAT, outFmt.encoding)
        assertEquals(44100, outFmt.sampleRate)
        assertEquals(2, outFmt.channelCount)
        processor.flush()

        val frames = 128
        val input = ByteBuffer.allocateDirect(frames * 2 * 2).order(ByteOrder.nativeOrder())
        for (i in 0 until frames) {
            val s = (sin(2.0 * PI * 440.0 * i / 44100.0) * 16384.0).toInt().toShort()
            input.putShort(s)
            input.putShort(s)
        }
        input.flip()

        processor.queueInput(input)
        val out = processor.output
        assertEquals(frames * 2 * 4, out.remaining())

        var maxDiff = 0.0
        for (i in 0 until frames) {
            val expected = (sin(2.0 * PI * 440.0 * i / 44100.0) * 16384.0).toInt().toShort().toDouble() / 32768.0
            val l = out.float.toDouble()
            val r = out.float.toDouble()
            maxDiff = maxOf(maxDiff, abs(l - expected), abs(r - expected))
        }
        assertTrue("Bypass should be transparent, got maxDiff=$maxDiff", maxDiff < 1e-4)
    }

    @Test
    fun bassBoostWithLimiterPreventsClippingOnFullScaleInput() {
        val processor = CineBoxDspAudioProcessor()
        processor.configure(AudioProcessor.AudioFormat(48000, 2, C.ENCODING_PCM_24BIT))
        processor.updateParams(
            NativeMusicDspParams(
                enabled = true,
                bands = doubleArrayOf(9.0, 9.0, 6.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0),
                preampDb = 0.0,
                limiterEnabled = true,
                loudnessNormalize = false,
                stereoWidth = 1.2,
                crossfeed = 0.25,
                reverbPreset = "studio",
                reverbWet = 0.15,
                tubeWarmth = 0.3,
            )
        )
        processor.flush()

        val frames = 1024
        val input = ByteBuffer.allocateDirect(frames * 2 * 3).order(ByteOrder.nativeOrder())
        for (i in 0 until frames) {
            // Near full-scale 60Hz sine in signed 24-bit little-endian
            val v = (sin(2.0 * PI * 60.0 * i / 48000.0) * 7_500_000.0).toInt()
            repeat(2) {
                input.put((v and 0xFF).toByte())
                input.put(((v shr 8) and 0xFF).toByte())
                input.put(((v shr 16) and 0xFF).toByte())
            }
        }
        input.flip()

        processor.queueInput(input)
        val out = processor.output
        assertEquals(frames * 2 * 4, out.remaining())

        var maxPeak = 0f
        var nonZero = 0
        while (out.hasRemaining()) {
            val sample = out.float
            assertTrue("Sample must be finite", sample.isFinite())
            val a = abs(sample)
            if (a > 0.01f) nonZero++
            if (a > maxPeak) maxPeak = a
        }
        assertTrue("Output should contain audible audio", nonZero > 500)
        assertTrue("Limiter must keep peak <= 1.0, got $maxPeak", maxPeak <= 1.0f)
    }

    @Test
    fun headphonePeqNotchAttenuatesTargetFrequencySelectively() {
        fun measureRms(freqHz: Double, peq: List<NativePeqBand>): Double {
            val processor = CineBoxDspAudioProcessor()
            processor.configure(AudioProcessor.AudioFormat(48000, 2, C.ENCODING_PCM_16BIT))
            processor.updateParams(
                NativeMusicDspParams(
                    enabled = true,
                    peqFilters = peq,
                    preampDb = 0.0,
                    limiterEnabled = false,
                )
            )
            processor.flush()

            val frames = 2048
            val input = ByteBuffer.allocateDirect(frames * 2 * 2).order(ByteOrder.nativeOrder())
            for (i in 0 until frames) {
                val s = (sin(2.0 * PI * freqHz * i / 48000.0) * 12000.0).toInt().toShort()
                input.putShort(s)
                input.putShort(s)
            }
            input.flip()
            processor.queueInput(input)
            val out = processor.output
            // Skip first 512 frames transient, measure steady-state RMS
            var sumSq = 0.0
            var count = 0
            for (i in 0 until frames) {
                val l = out.float.toDouble()
                out.float // r
                if (i >= 512) {
                    sumSq += l * l
                    count++
                }
            }
            return kotlin.math.sqrt(sumSq / count)
        }

        // IE 200 5850Hz -4.2dB Q=4.2 surgical notch
        val ie200Notch = listOf(NativePeqBand(type = 1, freq = 5850.0, gainDb = -4.2, q = 4.2))
        val rms5850Flat = measureRms(5850.0, emptyList())
        val rms5850Notched = measureRms(5850.0, ie200Notch)
        val dbDrop5850 = 20.0 * kotlin.math.log10(rms5850Notched / rms5850Flat)
        assertTrue("Expected ~-4.2dB drop at 5850Hz, got $dbDrop5850 dB", dbDrop5850 < -3.5 && dbDrop5850 > -5.0)

        val rms1000Flat = measureRms(1000.0, emptyList())
        val rms1000Notched = measureRms(1000.0, ie200Notch)
        val dbDiff1000 = 20.0 * kotlin.math.log10(rms1000Notched / rms1000Flat)
        assertTrue("1000Hz should remain untouched (<0.2dB), got $dbDiff1000 dB", abs(dbDiff1000) < 0.2)
    }
}
