/**
 * Engineering blueprints: runnable Python prototype, PyTorch denoiser,
 * Android Kotlin AudioTrack/AudioRecord guide, INR hardware BOM,
 * prior art comparison, 8-phase roadmap, references, and startup analysis.
 */

export interface CodeBlueprint {
  id: string;
  filename: string;
  title: string;
  language: string;
  summary: string;
  code: string;
}

export const CODE_BLUEPRINTS: CodeBlueprint[] = [
  {
    id: 'python_modem',
    filename: 'ultrasonic_modem.py',
    title: 'Python Acoustic Modem (NumPy / SciPy)',
    language: 'python',
    summary:
      'Complete BFSK acoustic transceiver with linear chirp sync, CRC-16-CCITT framing, Hamming(7,4) FEC, and Goertzel demodulation. Test on two laptops or phones before porting to Kotlin.',
    code: `"""
ultrasonic_modem.py - Phase 1/2 Near-Ultrasonic Acoustic Modem
Requirements: pip install numpy scipy sounddevice
"""
import struct
import zlib
import numpy as np
import sounddevice as sd
from scipy.signal import chirp, correlate

FS = 48000                # Standard Android/laptop audio rate (Nyquist = 24 kHz)
F0 = 18200.0              # Bit '0' carrier (Hz) - use 2000.0 for audible debug
F1 = 19100.0              # Bit '1' carrier (Hz) - use 2900.0 for audible debug
SYM_MS = 35               # Symbol duration (ms) -> ~28.6 raw bps (~16.3 bps w/ Hamming)
SYNC_BYTE = 0xA5
CHIRP_MS = 60

def crc16_ccitt(data: bytes) -> int:
    crc = 0xFFFF
    for b in data:
        crc ^= b << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if (crc & 0x8000) else (crc << 1) & 0xFFFF
    return crc

def bytes_to_bits(data: bytes) -> list[int]:
    return [(b >> i) & 1 for b in data for i in range(7, -1, -1)]

def bits_to_bytes(bits: list[int]) -> bytes:
    out = bytearray()
    for i in range(0, len(bits) - 7, 8):
        val = 0
        for b in bits[i:i+8]:
            val = (val << 1) | b
        out.append(val)
    return bytes(out)

def hamming74_encode(bits: list[int]) -> list[int]:
    padded = bits + [0] * ((4 - len(bits) % 4) % 4)
    enc = []
    for i in range(0, len(padded), 4):
        d1, d2, d3, d4 = padded[i:i+4]
        p1 = d1 ^ d2 ^ d4
        p2 = d1 ^ d3 ^ d4
        p3 = d2 ^ d3 ^ d4
        enc.extend([p1, p2, d1, p3, d2, d3, d4])
    return enc

def hamming74_decode(enc: list[int]) -> tuple[list[int], int]:
    dec, corrected = [], 0
    for i in range(0, len(enc) - 6, 7):
        c = enc[i:i+7].copy()
        s1 = c[0] ^ c[2] ^ c[4] ^ c[6]
        s2 = c[1] ^ c[2] ^ c[5] ^ c[6]
        s3 = c[3] ^ c[4] ^ c[5] ^ c[6]
        syn = s1 + 2*s2 + 4*s3
        if 1 <= syn <= 7:
            c[syn - 1] ^= 1
            corrected += 1
        dec.extend([c[2], c[4], c[5], c[6]])
    return dec, corrected

def build_frame(payload: bytes, src: int = 1, dst: int = 4, seq: int = 1, ttl: int = 3) -> bytes:
    header = struct.pack("!BBBBBBBB", SYNC_BYTE, 1, src, dst, seq, ttl, 0x02, len(payload))
    body = header + payload
    return body + struct.pack("!H", crc16_ccitt(body))

def make_preamble() -> np.ndarray:
    t = np.linspace(0, CHIRP_MS / 1000.0, int(FS * CHIRP_MS / 1000.0), endpoint=False)
    sig = chirp(t, f0=F0 - 600, f1=F1 + 600, t1=t[-1], method="linear")
    return (sig * np.hanning(len(sig)) * 0.7).astype(np.float32)

def modulate_bfsk(bits: list[int]) -> np.ndarray:
    n_sym = int(FS * SYM_MS / 1000.0)
    ramp = max(4, int(n_sym * 0.12))
    env = np.ones(n_sym, dtype=np.float32)
    env[:ramp] = 0.5 * (1 - np.cos(np.pi * np.arange(ramp) / ramp))
    env[-ramp:] = env[:ramp][::-1]
    t = np.arange(n_sym) / FS
    tone0 = np.sin(2 * np.pi * F0 * t) * env * 0.8
    tone1 = np.sin(2 * np.pi * F1 * t) * env * 0.8
    body = np.concatenate([tone1 if b else tone0 for b in bits]).astype(np.float32)
    gap = np.zeros(int(FS * 0.025), dtype=np.float32)
    return np.concatenate([make_preamble(), gap, body])

def goertzel_power(seg: np.ndarray, freq: float) -> float:
    n = len(seg)
    k = int(round(n * freq / FS))
    omega = 2.0 * np.pi * k / n
    coeff = 2.0 * np.cos(omega)
    q1 = q2 = 0.0
    for x in seg:
        q0 = coeff * q1 - q2 + x
        q2, q1 = q1, q0
    return (q1*q1 + q2*q2 - q1*q2*coeff) / (n * n)

def demodulate_bfsk(rx: np.ndarray, expected_bits: int) -> list[int]:
    preamble = make_preamble()
    corr = correlate(rx, preamble, mode="valid")
    start = int(np.argmax(np.abs(corr))) + len(preamble) + int(FS * 0.025)
    n_sym = int(FS * SYM_MS / 1000.0)
    bits = []
    for s in range(expected_bits):
        seg = rx[start + s*n_sym : start + (s + 1)*n_sym]
        if len(seg) < n_sym:
            break
        p0 = goertzel_power(seg, F0)
        p1 = goertzel_power(seg, F1)
        bits.append(1 if p1 >= p0 else 0)
    return bits

if __name__ == "__main__":
    msg = b"OFFLINE_OK"
    frame = build_frame(msg)
    tx_bits = hamming74_encode(bytes_to_bits(frame))
    audio = modulate_bfsk(tx_bits)

    # Software loopback test with additive white Gaussian noise
    rng = np.random.default_rng(42)
    noisy = audio + rng.normal(0, 0.25, size=audio.shape).astype(np.float32)
    rx_bits = demodulate_bfsk(noisy, len(tx_bits))
    dec_bits, fixed = hamming74_decode(rx_bits)
    rx_frame = bits_to_bytes(dec_bits)
    valid = crc16_ccitt(rx_frame[:-2]) == struct.unpack("!H", rx_frame[-2:])[0]
    print(f"CRC Valid: {valid} | FEC Fixed Bits: {fixed} | Payload: {rx_frame[8:-2]}")
    # Live acoustic playback: sd.play(audio, FS); sd.wait()
`,
  },
  {
    id: 'pytorch_denoiser',
    filename: 'ai_denoiser.py',
    title: 'PyTorch 1D Spectral Mask Denoiser',
    language: 'python',
    summary:
      'Compact 1D Convolutional-Recurrent denoiser trained on clean-vs-noisy acoustic packet spectrograms. Exports cleanly to ONNX / LiteRT for on-device Android inference without cloud connectivity.',
    code: `"""
ai_denoiser.py - Phase 4 Lightweight Ultrasonic Signal Recovery Model
Targets ~140k parameters (<0.6 MB INT8 quantized) for real-time Android CPU.
NOTE: Always pair with CRC-16 + ARQ. Never allow AI output to bypass packet verification.
"""
import torch
import torch.nn as nn

class UltrasonicDenoiser1D(nn.Module):
    def __init__(self, in_ch: int = 1, base: int = 24):
        super().__init__()
        self.enc1 = nn.Sequential(
            nn.Conv1d(in_ch, base, kernel_size=15, padding=7),
            nn.BatchNorm1d(base),
            nn.SiLU(),
        )
        self.enc2 = nn.Sequential(
            nn.Conv1d(base, base * 2, kernel_size=9, stride=2, padding=4),
            nn.BatchNorm1d(base * 2),
            nn.SiLU(),
        )
        self.gru = nn.GRU(
            input_size=base * 2,
            hidden_size=base * 2,
            num_layers=1,
            batch_first=True,
            bidirectional=False,  # Causal for lower latency on mobile
        )
        self.dec1 = nn.Sequential(
            nn.ConvTranspose1d(base * 2, base, kernel_size=4, stride=2, padding=1),
            nn.BatchNorm1d(base),
            nn.SiLU(),
        )
        self.out = nn.Conv1d(base * 2, in_ch, kernel_size=7, padding=3)

    def forward(self, noisy_wav: torch.Tensor) -> torch.Tensor:
        # noisy_wav shape: (batch, 1, samples)
        e1 = self.enc1(noisy_wav)
        e2 = self.enc2(e1)
        g, _ = self.gru(e2.transpose(1, 2))
        d1 = self.dec1(g.transpose(1, 2))
        if d1.shape[-1] != e1.shape[-1]:
            d1 = nn.functional.pad(d1, (0, e1.shape[-1] - d1.shape[-1]))
        residual = self.out(torch.cat([d1, e1], dim=1))
        return noisy_wav + residual  # Residual learning preserves carrier phase

def train_step(model, opt, clean, noisy):
    pred = model(noisy)
    # Combined time-domain L1 + STFT magnitude loss preserves ultrasonic tones
    l1 = nn.functional.l1_loss(pred, clean)
    win = torch.hann_window(256, device=clean.device)
    sp_p = torch.stft(pred.squeeze(1), 256, 64, window=win, return_complex=True).abs()
    sp_c = torch.stft(clean.squeeze(1), 256, 64, window=win, return_complex=True).abs()
    loss = l1 + 0.5 * nn.functional.l1_loss(sp_p, sp_c)
    opt.zero_grad()
    loss.backward()
    opt.step()
    return loss.item()

if __name__ == "__main__":
    net = UltrasonicDenoiser1D()
    x = torch.randn(2, 1, 4800)  # 100 ms @ 48 kHz
    y = net(x)
    params = sum(p.numel() for p in net.parameters())
    print(f"Output: {tuple(y.shape)} | Parameters: {params:,}")
`,
  },
  {
    id: 'android_kotlin',
    filename: 'UltrasonicEngine.kt',
    title: 'Android Kotlin AudioTrack / AudioRecord',
    language: 'kotlin',
    summary:
      'Production Android starter using UNPROCESSED microphone source (disables AGC, noise suppression, and acoustic echo cancellation that destroy 18 kHz tones) plus AES-256-GCM.',
    code: `package com.sonarlink.offline.audio

import android.annotation.SuppressLint
import android.media.*
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

class UltrasonicEngine(private val sampleRate: Int = 48_000) {

    fun playPcmFrame(pcm: ShortArray) {
        val attrs = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
            .build()

        val format = AudioFormat.Builder()
            .setSampleRate(sampleRate)
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
            .build()

        val track = AudioTrack.Builder()
            .setAudioAttributes(attrs)
            .setAudioFormat(format)
            .setTransferMode(AudioTrack.MODE_STATIC)
            .setBufferSizeInBytes(pcm.size * 2)
            .build()

        track.write(pcm, 0, pcm.size)
        track.play()
    }

    @SuppressLint("MissingPermission")
    fun createRawRecorder(): AudioRecord {
        val minBuf = AudioRecord.getMinBufferSize(
            sampleRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        // UNPROCESSED prevents Android OS high-cut filtering & AGC pumping.
        // Fallback to VOICE_RECOGNITION on older OEM hardware.
        return AudioRecord(
            MediaRecorder.AudioSource.UNPROCESSED,
            sampleRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            minBuf * 4
        )
    }

    fun encryptAesGcm(plaintext: ByteArray, key32Bytes: ByteArray): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        val key = SecretKeySpec(key32Bytes, "AES")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val iv = cipher.iv                    // 12 bytes
        val ct = cipher.doFinal(plaintext)    // ciphertext + 16-byte GCM tag
        return iv + ct
    }
}
`,
  },
];

export interface BomItem {
  item: string;
  phase: string;
  purpose: string;
  costInrLow: number;
  costInrHigh: number;
  notes: string;
}

export const HARDWARE_BOM_INR: BomItem[] = [
  {
    item: '2–4× Ordinary Android Smartphones (owned)',
    phase: 'Phase 1–7',
    purpose: 'Built-in speakers, MEMS mics, Android Kotlin app testing',
    costInrLow: 0,
    costInrHigh: 0,
    notes: 'Verify 16–20 kHz roll-off with frequency sweep before assuming ultrasonic support.',
  },
  {
    item: 'USB Audio Measurement Mic (e.g. calibrated electret / adapter)',
    phase: 'Phase 2–3',
    purpose: 'Flat frequency reference for measuring phone speaker SPL & roll-off',
    costInrLow: 1800,
    costInrHigh: 3500,
    notes: 'Separates phone transmitter loss from receiver mic loss during thesis experiments.',
  },
  {
    item: 'Piezo Ultrasonic Transducer Pair (40 kHz TCT40-16R/T)',
    phase: 'Hardware Alt.',
    purpose: 'Dedicated narrowband ultrasonic TX/RX beyond phone speaker cutoff',
    costInrLow: 180,
    costInrHigh: 350,
    notes: 'High Q-factor (narrow ~2 kHz bandwidth), strong range, requires external driver.',
  },
  {
    item: 'ESP32 DevKit + MAX98357A / Op-Amp Front-End',
    phase: 'Hardware Alt.',
    purpose: 'Dedicated ultrasonic relay node prototype without Android battery drain',
    costInrLow: 850,
    costInrHigh: 1500,
    notes: 'Optional capstone extension for fixed emergency relay beacons.',
  },
  {
    item: '10 cm Acoustic Foam + Phone Mounts / Tripod Stand',
    phase: 'Phase 3',
    purpose: 'Repeatable distance (0.5–10 m) & angle calibration benchmarks',
    costInrLow: 700,
    costInrHigh: 1400,
    notes: 'Essential for scientifically valid BER vs distance tables.',
  },
  {
    item: 'Laptop (existing, Python + PyTorch CPU/GPU)',
    phase: 'Phase 1–4',
    purpose: 'Channel simulation, dataset generation, model training & quantization',
    costInrLow: 0,
    costInrHigh: 0,
    notes: '1D CRNN/U-Net denoiser trains comfortably in minutes on consumer laptop or Colab.',
  },
];

export interface PriorArtRow {
  system: string;
  year: string;
  band: string;
  bitrate: string;
  multiHop: string;
  aiRecovery: string;
  keyLimitation: string;
}

export const PRIOR_ART_MATRIX: PriorArtRow[] = [
  {
    system: 'SoniTalk (TU Wien)',
    year: '2019–2021',
    band: '18–20 kHz',
    bitrate: '15–60 bps',
    multiHop: 'No (Point-to-point)',
    aiRecovery: 'No (DSP FSK)',
    keyLimitation: 'Open research framework; no mesh routing or neural multipath recovery.',
  },
  {
    system: 'LISNR (Commercial)',
    year: '2012–Present',
    band: '18.5–20 kHz',
    bitrate: 'Low payload IDs',
    multiHop: 'No',
    aiRecovery: 'Proprietary DSP',
    keyLimitation: 'Commercial short-range proximity/ticketing SDK; closed protocol, not offline mesh.',
  },
  {
    system: 'ggwave (Open Source)',
    year: '2020–Present',
    band: '1.8–19.5 kHz',
    bitrate: '8–16 B/s (FSK)',
    multiHop: 'No',
    aiRecovery: 'No (RS FEC)',
    keyLimitation: 'Excellent phone-to-phone Reed-Solomon text demo, lacks mesh relay & AES-GCM routing.',
  },
  {
    system: 'BatComm / BatNet (Acoustic)',
    year: '2015–2022',
    band: '17–22 kHz',
    bitrate: 'Tens to ~100s bps',
    multiHop: 'Partial research',
    aiRecovery: 'Limited',
    keyLimitation: 'High sensitivity to device speaker heterogeneity and indoor reverberation.',
  },
  {
    system: 'Chirp.io (Sonos/Legacy)',
    year: '2013–2020',
    band: 'Audible / 17–19 kHz',
    bitrate: '~30–120 bps',
    multiHop: 'No',
    aiRecovery: 'No',
    keyLimitation: 'Discontinued SDK; primarily one-way broadcast token transfer.',
  },
  {
    system: 'SonarLink (Proposed Thesis)',
    year: '2026',
    band: 'Adaptive 16.5–19.8 kHz',
    bitrate: '20–120 bps target',
    multiHop: 'Yes (TTL + ARQ blind relay)',
    aiRecovery: 'Yes (1D CRNN + strict CRC gate)',
    keyLimitation: 'Short acoustic range (~1–5 m/hop), battery drain, OS background mic restrictions.',
  },
];

export interface RoadmapPhase {
  id: number;
  title: string;
  deliverable: string;
  metric: string;
}

export const ROADMAP_PHASES: RoadmapPhase[] = [
  {
    id: 1,
    title: 'Phase 1: Two-Phone Ultrasonic Link',
    deliverable: 'Verify speaker/mic 16–20 kHz response & pass first audible + 18 kHz BFSK tone burst.',
    metric: 'Detected SNR > 6 dB at 0.5 m',
  },
  {
    id: 2,
    title: 'Phase 2: Reliable Text & BER Harness',
    deliverable: 'Add chirp sync, packet header, CRC-16, Hamming(7,4), and automated BER logging script.',
    metric: 'BER < 10⁻² at 1.5 m quiet room',
  },
  {
    id: 3,
    title: 'Phase 3: Environmental Stress Testing',
    deliverable: 'Collect empirical datasets across quiet lab, classroom, café, and outdoor crowd noise.',
    metric: 'BER & PDR curves across 0.5–6 m',
  },
  {
    id: 4,
    title: 'Phase 4: AI-Assisted Signal Recovery',
    deliverable: 'Train causal 1D CRNN/U-Net denoiser on real + synthetic multipath pairs; benchmark vs DSP.',
    metric: '≥ 2.5 dB effective SNR gain at equal BER',
  },
  {
    id: 5,
    title: 'Phase 5: AES-256-GCM Secure Framing',
    deliverable: 'Integrate authenticated encryption, replay-protection sequence numbers, and key exchange.',
    metric: '0% plaintext leakage at relay nodes',
  },
  {
    id: 6,
    title: 'Phase 6: Multi-Hop Mesh Relay (A→B→C→D)',
    deliverable: 'TTL decrement, seen-cache deduplication, Stop-and-Wait ARQ, and CSMA/CA backoff.',
    metric: '3-hop PDR > 85% in indoor corridor',
  },
  {
    id: 7,
    title: 'Phase 7: Android Kotlin App & TFLite Runtime',
    deliverable: 'AudioTrack/UNPROCESSED AudioRecord pipeline with quantized INT8 ONNX/LiteRT inference.',
    metric: 'End-to-end RX DSP latency < 60 ms/frame',
  },
  {
    id: 8,
    title: 'Phase 8: Voice & Low-Res Video Feasibility Study',
    deliverable: 'Evaluate Codec2 (700 bps) push-to-talk feasibility; document Shannon limits for video.',
    metric: 'Measured goodput vs Codec2 frame budget',
  },
];

export const RESEARCH_REFERENCES = [
  {
    authors: 'F. Z. H. M. Al-Sulaifanie et al. / TU Wien (SoniTalk)',
    title: 'SoniTalk: An Open Protocol for Near-Ultrasonic Acoustic Data Transmission',
    venue: 'Austrian Institute of Technology / FH St. Pölten Technical Framework',
    focus: 'Open ultrasonic FSK protocol & cross-device Android calibration considerations.',
  },
  {
    authors: 'G. Georgiev (ggwave)',
    title: 'Tiny Data-over-Sound Library Using Multi-Frequency FSK and Reed-Solomon FEC',
    venue: 'Open-Source Implementation & Benchmarks',
    focus: 'Practical smartphone acoustic framing, audible vs ultrasound modes, and RS error correction.',
  },
  {
    authors: 'A. Nandakumar, R. Chintalapudi, V. N. Padmanabhan (Dhwani)',
    title: 'Dhwani: Secure Peer-to-Peer Acoustic NFC',
    venue: 'ACM SIGCOMM',
    focus: 'OFDM-based near-field acoustic communication and jamming-based security on smartphones.',
  },
  {
    authors: 'Q. Wang, K. Ren, M. Zhou, T. Lei, D. Koutsonikolas, L. Su (Chirp / Backdoor)',
    title: 'Messages Behind the Sound: Real-Time Hidden Acoustic Signal Capture with Smartphones',
    venue: 'ACM MobiCom',
    focus: 'Exploiting smartphone microphone nonlinearities and ultrasonic frequency characteristics.',
  },
  {
    authors: 'ISO 9613-1',
    title: 'Acoustics — Attenuation of Sound During Propagation Outdoors',
    venue: 'International Organization for Standardization',
    focus: 'Mathematical basis for frequency-dependent atmospheric absorption at 16–40 kHz.',
  },
  {
    authors: 'C. E. Shannon',
    title: 'Communication in the Presence of Noise',
    venue: 'Proceedings of the IRE',
    focus: 'Fundamental capacity bound C = B log₂(1 + SNR) proving smartphone ultrasonic video limits.',
  },
];

export const PATENT_DIRECTIONS = [
  {
    title: 'Per-Device Self-Calibrating Ultrasonic Subcarrier Selection',
    angle: 'Uses a quick loopback chirp handshake to probe OEM speaker/mic roll-off and dynamically shift modulation carriers to the flattest surviving frequency band.',
    novelty: 'Addresses the single biggest deployment failure across heterogeneous Android models.',
  },
  {
    title: 'CRC-Gated Neural Multipath Deconvolution for Half-Duplex Relays',
    angle: 'Couples a lightweight causal neural denoiser with strict cryptographic/CRC acceptance gating so relays drop corrupted frames instead of forwarding hallucinated packets.',
    novelty: 'Prevents error amplification across multi-hop acoustic chains.',
  },
  {
    title: 'Energy-Aware Acoustic CSMA/CA with Adaptive Duty-Cycling',
    angle: 'Schedules ultrasonic wake-up chirps and backoff slots to reduce continuous 48 kHz ADC microphone battery draw on relay smartphones.',
    novelty: 'Directly mitigates mobile power consumption bottlenecks.',
  },
];

export const STARTUP_EVALUATION = [
  {
    segment: 'Emergency & Disaster Outage Check-Ins',
    demand: 'High (niche spikes)',
    fit: 'Moderate — BLE/Wi-Fi Direct mesh (e.g. Bridgefy) offers higher range & speed, so ultrasound works best as an RF-jammed or zero-pairing fallback.',
  },
  {
    segment: 'Zero-Pairing Local Authentication / Retail Proximity',
    demand: 'Proven commercial market',
    fit: 'Strong — proven by LISNR; ultrasonic packets naturally respect walls and rooms (physical locality).',
  },
  {
    segment: 'Crowded Venues & Offline Classroom Polling',
    demand: 'Moderate',
    fit: 'Constrained by high crowd ambient noise and 1–5 m per-hop attenuation; better suited for short burst tokens.',
  },
  {
    segment: 'General Long-Distance Voice / Video Replacement',
    demand: 'High',
    fit: 'Not commercially viable with smartphone speakers due to ~2 kHz usable bandwidth, half-duplex latency, and ~343 m/s acoustic propagation.',
  },
];
