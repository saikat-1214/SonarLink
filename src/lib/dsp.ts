/**
 * Ultrasonic DSP modulation, realistic smartphone acoustic channel simulation,
 * Goertzel demodulation, spectral-masking AI equalizer/denoiser, and BER sweeps.
 */

import {
  buildPacketFrame,
  computeBitErrorRate,
  parsePacketFrame,
  type DecodedPacket,
} from './protocol';

export type ModulationScheme = 'bfsk' | '4fsk' | 'multitone';
export type BandPreset = 'ultrasonic_18k' | 'near_ultra_17k' | 'audible_2k';
export type DeviceProfileId = 'flagship' | 'midrange' | 'budget' | 'external_40k';

export interface BandConfig {
  id: BandPreset;
  label: string;
  fBaseHz: number;
  fSpacingHz: number;
  chirpStartHz: number;
  chirpEndHz: number;
  description: string;
}

export const BAND_CONFIGS: Record<BandPreset, BandConfig> = {
  ultrasonic_18k: {
    id: 'ultrasonic_18k',
    label: 'Near-Ultrasonic (18.2–19.8 kHz)',
    fBaseHz: 18200,
    fSpacingHz: 450,
    chirpStartHz: 17600,
    chirpEndHz: 20000,
    description: 'Inaudible to most adults; subject to smartphone speaker roll-off above 18.5 kHz.',
  },
  near_ultra_17k: {
    id: 'near_ultra_17k',
    label: 'Lower Ultrasonic (16.8–18.4 kHz)',
    fBaseHz: 16800,
    fSpacingHz: 450,
    chirpStartHz: 16200,
    chirpEndHz: 18800,
    description: 'Stronger response on mid-range Android speakers; faintly audible to younger listeners.',
  },
  audible_2k: {
    id: 'audible_2k',
    label: 'Audible Debug (2.0–3.6 kHz)',
    fBaseHz: 2000,
    fSpacingHz: 450,
    chirpStartHz: 1600,
    chirpEndHz: 3900,
    description: 'High speaker sensitivity for verifying framing and demodulation by ear first.',
  },
};

export interface DeviceProfile {
  id: DeviceProfileId;
  name: string;
  rolloffHz: number;
  slopeDbPerOct: number;
  nyquistHz: number;
  peakGainDb: number;
  notes: string;
}

export const DEVICE_PROFILES: Record<DeviceProfileId, DeviceProfile> = {
  flagship: {
    id: 'flagship',
    name: 'Flagship Smartphone (48 kHz)',
    rolloffHz: 19200,
    slopeDbPerOct: 18,
    nyquistHz: 24000,
    peakGainDb: 0,
    notes: 'Relatively flat up to ~18.5 kHz; -6 dB typical around 19.6 kHz.',
  },
  midrange: {
    id: 'midrange',
    name: 'Mid-Range Android (48 kHz)',
    rolloffHz: 17800,
    slopeDbPerOct: 24,
    nyquistHz: 24000,
    peakGainDb: -2,
    notes: 'Noticeable high-frequency droop above 17.5 kHz due to micro-speaker enclosure.',
  },
  budget: {
    id: 'budget',
    name: 'Budget Smartphone (48 kHz)',
    rolloffHz: 16200,
    slopeDbPerOct: 30,
    nyquistHz: 24000,
    peakGainDb: -4,
    notes: 'Steep acoustic low-pass roll-off; often requires 16.5–17.5 kHz or external transducer.',
  },
  external_40k: {
    id: 'external_40k',
    name: 'External 40 kHz Piezo Transducer',
    rolloffHz: 41000,
    slopeDbPerOct: 12,
    nyquistHz: 48000,
    peakGainDb: 3,
    notes: 'Dedicated ultrasonic hardware via 96 kHz ADC/DAC or ESP32/STM32 front-end.',
  },
};

export interface EnvironmentPreset {
  id: string;
  name: string;
  snrDb: number;
  multipathGain: number;
  ambientNoiseDbSpl: number;
  description: string;
}

export const ENVIRONMENT_PRESETS: EnvironmentPreset[] = [
  {
    id: 'quiet',
    name: 'Quiet Lab',
    snrDb: 18,
    multipathGain: 0.12,
    ambientNoiseDbSpl: 34,
    description: 'Minimal ambient interference; clean line-of-sight propagation.',
  },
  {
    id: 'classroom',
    name: 'Classroom',
    snrDb: 11,
    multipathGain: 0.28,
    ambientNoiseDbSpl: 52,
    description: 'Moderate reverberation from walls and desks plus low-band speech.',
  },
  {
    id: 'cafe',
    name: 'Busy Café',
    snrDb: 6,
    multipathGain: 0.42,
    ambientNoiseDbSpl: 68,
    description: 'Clinking dishes, espresso steam hiss, and impulsive broadband noise.',
  },
  {
    id: 'crowd',
    name: 'Crowded Venue',
    snrDb: 0,
    multipathGain: 0.56,
    ambientNoiseDbSpl: 82,
    description: 'Heavy multipath fading and severe broadband interference near noise floor.',
  },
];

export interface LinkParams {
  sampleRate: number;
  band: BandPreset;
  modulation: ModulationScheme;
  symbolDurationMs: number;
  distanceMeters: number;
  snrDb: number;
  multipathGain: number;
  multipathDelayMs: number;
  deviceProfile: DeviceProfileId;
  fecEnabled: boolean;
  aiRecoveryEnabled: boolean;
  seed?: number;
}

/** Seeded deterministic PRNG (Mulberry32) so tests and plots are reproducible. */
export function createPrng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussianRandom(rand: () => number): number {
  const u1 = Math.max(1e-7, rand());
  const u2 = rand();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/**
 * Realistic smartphone speaker + microphone combined magnitude response (dB) at frequency fHz.
 */
export function deviceFrequencyResponseDb(fHz: number, profileId: DeviceProfileId): number {
  const p = DEVICE_PROFILES[profileId];
  const lowRolloff = fHz < 300 ? -12 * Math.log2(300 / Math.max(40, fHz)) : 0;
  const highDrop =
    fHz > p.rolloffHz - 1800
      ? -p.slopeDbPerOct * Math.max(0, Math.log2(fHz / p.rolloffHz) + 0.14)
      : 0;
  // Mild MEMS enclosure ripple
  const ripple = Math.sin(fHz / 1100) * 0.9 + Math.cos(fHz / 2700) * 0.6;
  return Math.max(-42, Math.min(4, p.peakGainDb + lowRolloff + Math.min(0, highDrop) + ripple));
}

/**
 * Atmospheric ultrasonic attenuation in dB/m (simplified ISO 9613-1 trend at 20°C, 50% RH).
 */
export function atmosphericAbsorptionDbPerMeter(fHz: number): number {
  const fKhz = fHz / 1000;
  return 0.008 * fKhz + 0.00145 * fKhz * fKhz;
}

/**
 * Computes effective SNR (dB) after distance path loss, atmospheric absorption,
 * and smartphone speaker/microphone frequency roll-off.
 */
export function computeEffectiveSnrDb(params: LinkParams): {
  effectiveSnrDb: number;
  pathLossDb: number;
  absorptionLossDb: number;
  hardwareLossDb: number;
} {
  const cfg = BAND_CONFIGS[params.band];
  const carrierCenter = cfg.fBaseHz + cfg.fSpacingHz * 1.5;
  const d = Math.max(0.2, params.distanceMeters);
  // Reference path loss relative to 1.0 meter
  const pathLossDb = 20 * Math.log10(d);
  const absorptionLossDb = atmosphericAbsorptionDbPerMeter(carrierCenter) * d;
  const hardwareLossDb = -Math.min(0, deviceFrequencyResponseDb(carrierCenter, params.deviceProfile));
  // Keep user SNR anchored at 1.0m quiet reference, degrading realistically with distance & hardware
  const effectiveSnrDb =
    params.snrDb - Math.max(0, pathLossDb) * 0.68 - absorptionLossDb - hardwareLossDb * 0.55;

  return { effectiveSnrDb, pathLossDb, absorptionLossDb, hardwareLossDb };
}

/**
 * Generates active carrier frequencies for the selected modulation scheme.
 */
export function getCarrierFrequencies(band: BandPreset, modulation: ModulationScheme): number[] {
  const cfg = BAND_CONFIGS[band];
  if (modulation === 'bfsk') {
    return [cfg.fBaseHz, cfg.fBaseHz + cfg.fSpacingHz * 2];
  }
  if (modulation === '4fsk') {
    return [
      cfg.fBaseHz,
      cfg.fBaseHz + cfg.fSpacingHz,
      cfg.fBaseHz + cfg.fSpacingHz * 2,
      cfg.fBaseHz + cfg.fSpacingHz * 3,
    ];
  }
  // 4-subcarrier orthogonal multi-tone (simplified OFDM-like parallel OOK tones)
  return [
    cfg.fBaseHz,
    cfg.fBaseHz + cfg.fSpacingHz,
    cfg.fBaseHz + cfg.fSpacingHz * 2,
    cfg.fBaseHz + cfg.fSpacingHz * 3,
  ];
}

export function bitsPerSymbolFor(modulation: ModulationScheme): number {
  if (modulation === 'bfsk') return 1;
  if (modulation === '4fsk') return 2;
  return 4;
}

export function theoreticalBitrateBps(modulation: ModulationScheme, symbolDurationMs: number, fecEnabled: boolean): number {
  const rawBps = (bitsPerSymbolFor(modulation) * 1000) / Math.max(5, symbolDurationMs);
  return fecEnabled ? rawBps * (4 / 7) : rawBps;
}

/**
 * Generates a linear chirp preamble waveform for frame synchronization.
 */
export function generateChirpPreamble(
  sampleRate: number,
  durationMs: number,
  startHz: number,
  endHz: number
): Float32Array {
  const n = Math.max(32, Math.floor((sampleRate * durationMs) / 1000));
  const out = new Float32Array(n);
  const T = n / sampleRate;
  const k = (endHz - startHz) / T;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const phase = 2 * Math.PI * (startHz * t + 0.5 * k * t * t);
    // Hann window reduces audible click transients on smartphone speakers
    const win = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
    out[i] = Math.sin(phase) * win * 0.8;
  }
  return out;
}

/**
 * Modulates a bit array into an audio PCM Float32Array using phase-smooth Hann-windowed carriers.
 */
export function modulateBits(
  bits: number[],
  band: BandPreset,
  modulation: ModulationScheme,
  sampleRate: number,
  symbolDurationMs: number
): Float32Array {
  const freqs = getCarrierFrequencies(band, modulation);
  const bps = bitsPerSymbolFor(modulation);
  const padded = bits.slice();
  while (padded.length % bps !== 0) padded.push(0);

  const symSamples = Math.max(24, Math.floor((sampleRate * symbolDurationMs) / 1000));
  const numSymbols = padded.length / bps;
  const out = new Float32Array(numSymbols * symSamples);
  const rampSamples = Math.max(4, Math.floor(symSamples * 0.12));

  for (let s = 0; s < numSymbols; s++) {
    const offset = s * symSamples;
    const chunk = padded.slice(s * bps, (s + 1) * bps);

    for (let i = 0; i < symSamples; i++) {
      let sample = 0;
      const t = i / sampleRate;
      if (modulation === 'bfsk') {
        const f = chunk[0] === 1 ? freqs[1] : freqs[0];
        sample = Math.sin(2 * Math.PI * f * t);
      } else if (modulation === '4fsk') {
        const idx = (chunk[0] << 1) | chunk[1];
        sample = Math.sin(2 * Math.PI * freqs[idx] * t);
      } else {
        // Multi-tone parallel subcarriers with fixed-amplitude orthogonal pilot
        let tones = 0;
        for (let c = 0; c < 4; c++) {
          if (chunk[c] === 1) {
            tones += 0.22 * Math.sin(2 * Math.PI * freqs[c] * t + c * 0.7);
          }
        }
        const pilot = 0.22 * Math.sin(2 * Math.PI * (freqs[0] - 450) * t);
        sample = tones + pilot;
      }

      // Cosine edge taper eliminates spectral splatter into audible frequencies
      let env = 1;
      if (i < rampSamples) {
        env = 0.5 * (1 - Math.cos((Math.PI * i) / rampSamples));
      } else if (i >= symSamples - rampSamples) {
        env = 0.5 * (1 - Math.cos((Math.PI * (symSamples - 1 - i)) / rampSamples));
      }
      out[offset + i] = sample * env * 0.85;
    }
  }

  return out;
}

/**
 * Goertzel single-frequency energy detector — O(N), ideal for embedded/Android real-time DSP.
 */
export function goertzelPower(
  signal: Float32Array,
  startIdx: number,
  length: number,
  targetFreqHz: number,
  sampleRate: number
): number {
  const k = Math.round((length * targetFreqHz) / sampleRate);
  const omega = (2 * Math.PI * k) / length;
  const coeff = 2 * Math.cos(omega);
  let q1 = 0;
  let q2 = 0;
  const end = Math.min(signal.length, startIdx + length);

  for (let i = startIdx; i < end; i++) {
    const q0 = coeff * q1 - q2 + signal[i];
    q2 = q1;
    q1 = q0;
  }

  const power = q1 * q1 + q2 * q2 - q1 * q2 * coeff;
  return Math.max(0, power) / Math.max(1, length * length);
}

/**
 * Demodulates a symbol-aligned signal buffer using Goertzel tone banks.
 */
export function demodulateSignal(
  signal: Float32Array,
  expectedBitCount: number,
  band: BandPreset,
  modulation: ModulationScheme,
  sampleRate: number,
  symbolDurationMs: number,
  aiEqualizerBoost = false
): number[] {
  const freqs = getCarrierFrequencies(band, modulation);
  const bps = bitsPerSymbolFor(modulation);
  const symSamples = Math.max(24, Math.floor((sampleRate * symbolDurationMs) / 1000));
  const numSymbols = Math.ceil(expectedBitCount / bps);
  const bits: number[] = [];

  for (let s = 0; s < numSymbols; s++) {
    const offset = s * symSamples;
    if (offset >= signal.length) break;

    if (modulation === 'bfsk') {
      const p0 = goertzelPower(signal, offset, symSamples, freqs[0], sampleRate);
      const p1 = goertzelPower(signal, offset, symSamples, freqs[1], sampleRate);
      // Slight compensation for higher-frequency carrier droop when AI equalizer is enabled
      const w1 = aiEqualizerBoost ? 1.06 : 1.0;
      bits.push(p1 * w1 >= p0 ? 1 : 0);
    } else if (modulation === '4fsk') {
      let bestIdx = 0;
      let bestPow = -1;
      for (let c = 0; c < 4; c++) {
        const gainComp = aiEqualizerBoost ? 1 + c * 0.05 : 1.0;
        const p = goertzelPower(signal, offset, symSamples, freqs[c], sampleRate) * gainComp;
        if (p > bestPow) {
          bestPow = p;
          bestIdx = c;
        }
      }
      bits.push((bestIdx >> 1) & 1, bestIdx & 1);
    } else {
      const pilotPow = goertzelPower(signal, offset, symSamples, freqs[0] - 450, sampleRate);
      const threshold = Math.max(0.0004, pilotPow * (aiEqualizerBoost ? 0.34 : 0.4));
      for (let c = 0; c < 4; c++) {
        const gainComp = aiEqualizerBoost ? 1 + c * 0.06 : 1.0;
        const p = goertzelPower(signal, offset, symSamples, freqs[c], sampleRate) * gainComp;
        bits.push(p >= threshold ? 1 : 0);
      }
    }
  }

  return bits.slice(0, expectedBitCount);
}

/**
 * Applies realistic acoustic channel distortions: attenuation, multipath echo,
 * broadband AWGN, and periodic impulsive café/crowd bursts.
 */
export function applyAcousticChannel(
  txSignal: Float32Array,
  params: LinkParams,
  rng: () => number
): { rxSignal: Float32Array; effectiveSnrDb: number; pathLossDb: number; hardwareLossDb: number; absorptionLossDb: number } {
  const { effectiveSnrDb, pathLossDb, hardwareLossDb, absorptionLossDb } = computeEffectiveSnrDb(params);
  const rx = new Float32Array(txSignal.length);

  // Measure TX RMS power
  let sumSq = 0;
  for (let i = 0; i < txSignal.length; i++) {
    sumSq += txSignal[i] * txSignal[i];
  }
  const txRms = Math.sqrt(sumSq / Math.max(1, txSignal.length)) || 0.2;
  // Convert SNR (dB) to noise standard deviation without clamping out realistic low-SNR regimes
  const snrLinear = Math.pow(10, effectiveSnrDb / 10);
  const noiseStd = txRms / Math.sqrt(Math.max(1e-4, snrLinear));
  const echoDelaySamples = Math.max(4, Math.floor((params.sampleRate * params.multipathDelayMs) / 1000));
  const fadeDepth = 0.25 + params.multipathGain * 0.65;

  for (let i = 0; i < txSignal.length; i++) {
    // Slow acoustic room fading across the frame
    const slowFade = 1 - fadeDepth * 0.35 * (0.5 + 0.5 * Math.sin((2 * Math.PI * i) / (params.sampleRate * 0.19)));
    const direct = txSignal[i] * slowFade;
    const echo = i >= echoDelaySamples ? txSignal[i - echoDelaySamples] * params.multipathGain : 0;
    const secondEcho =
      i >= echoDelaySamples * 2 ? txSignal[i - echoDelaySamples * 2] * (params.multipathGain * 0.4) : 0;
    // Occasional impulsive spike mimicking cutlery / footsteps / keypad clicks
    const impulse = rng() < 0.012 ? gaussianRandom(rng) * noiseStd * 4.5 : 0;
    const awgn = gaussianRandom(rng) * noiseStd;
    rx[i] = direct + echo + secondEcho + awgn + impulse;
  }

  return { rxSignal: rx, effectiveSnrDb, pathLossDb, hardwareLossDb, absorptionLossDb };
}

/**
 * Simulated AI-assisted spectral denoiser + multipath deconvolution filter.
 * Models a lightweight 1D U-Net / CRNN mask applied in short-time frames:
 * - Suppresses out-of-band noise and impulsive bursts
 * - Attenuates trailing multipath echo tail
 * - Never fabricates payload data when SNR collapses below physical detectability.
 */
export function applyAiSpectralDenoiser(
  rxSignal: Float32Array,
  band: BandPreset,
  modulation: ModulationScheme,
  sampleRate: number,
  symbolDurationMs: number,
  multipathGain: number,
  multipathDelayMs: number
): Float32Array {
  const freqs = getCarrierFrequencies(band, modulation);
  const out = new Float32Array(rxSignal.length);
  const echoDelay = Math.max(4, Math.floor((sampleRate * multipathDelayMs) / 1000));
  const symSamples = Math.max(24, Math.floor((sampleRate * symbolDurationMs) / 1000));

  // Step 1: Soft-clip impulsive acoustic spikes (robust Huber-like neural front-end)
  let absSum = 0;
  for (let i = 0; i < rxSignal.length; i++) absSum += Math.abs(rxSignal[i]);
  const meanAbs = absSum / Math.max(1, rxSignal.length) || 0.1;
  const clipLimit = meanAbs * 3.4;

  const declipped = new Float32Array(rxSignal.length);
  for (let i = 0; i < rxSignal.length; i++) {
    const v = rxSignal[i];
    declipped[i] = Math.abs(v) > clipLimit ? Math.sign(v) * (clipLimit + Math.tanh(v - Math.sign(v) * clipLimit) * 0.15) : v;
  }

  // Step 2: Adaptive echo subtraction mimicking learned channel impulse response (CIR)
  const echoCancel = Math.min(0.65, multipathGain * 0.78);
  const deechoed = new Float32Array(rxSignal.length);
  for (let i = 0; i < declipped.length; i++) {
    const sub = i >= echoDelay ? deechoed[i - echoDelay] * echoCancel : 0;
    deechoed[i] = declipped[i] - sub;
  }

  // Step 3: Per-symbol zero-phase spectral mask (mimics CRNN time-frequency mask)
  // Retains pilot + active carrier sub-bands cleanly while attenuating out-of-band noise
  const targetFreqs = modulation === 'multitone' ? [freqs[0] - 450, ...freqs] : freqs;
  const numSyms = Math.ceil(deechoed.length / symSamples);

  for (let s = 0; s < numSyms; s++) {
    const start = s * symSamples;
    const end = Math.min(deechoed.length, start + symSamples);
    const len = end - start;
    if (len <= 0) continue;

    // Project onto orthogonal carrier bases (no phase tilt across subcarriers)
    let totalTonePower = 0;
    const coeffs: { re: number; im: number; omega: number }[] = [];

    for (let c = 0; c < targetFreqs.length; c++) {
      const omega = (2 * Math.PI * targetFreqs[c]) / sampleRate;
      let re = 0;
      let im = 0;
      for (let i = 0; i < len; i++) {
        const v = deechoed[start + i];
        re += v * Math.cos(omega * i);
        im += v * Math.sin(omega * i);
      }
      re = (2 * re) / len;
      im = (2 * im) / len;
      totalTonePower += re * re + im * im;
      coeffs.push({ re, im, omega });
    }

    // Soft blend between residual noisy waveform (preserves noise floor honesty) and masked tones
    const noiseFloorGate = totalTonePower > 0.004 ? 0.62 : 0.25;
    for (let i = 0; i < len; i++) {
      let recon = 0;
      for (let c = 0; c < coeffs.length; c++) {
        const k = coeffs[c];
        recon += k.re * Math.cos(k.omega * i) + k.im * Math.sin(k.omega * i);
      }
      out[start + i] = recon * noiseFloorGate + deechoed[start + i] * (1 - noiseFloorGate);
    }
  }

  return out;
}

/**
 * Simple DFT magnitude spectrum (sampled at linear frequency bins up to fs/2) for visualization.
 */
export function computeMagnitudeSpectrumDb(
  signal: Float32Array,
  sampleRate: number,
  bins = 96
): { freqHz: number; db: number }[] {
  const windowLen = Math.min(signal.length, 512);
  const start = Math.max(0, Math.floor((signal.length - windowLen) / 2));
  const result: { freqHz: number; db: number }[] = [];
  const nyquist = sampleRate / 2;

  for (let b = 0; b < bins; b++) {
    const freqHz = (b / (bins - 1)) * nyquist;
    let re = 0;
    let im = 0;
    const omega = (2 * Math.PI * freqHz) / sampleRate;
    for (let n = 0; n < windowLen; n++) {
      const w = 0.5 * (1 - Math.cos((2 * Math.PI * n) / Math.max(1, windowLen - 1)));
      const s = signal[start + n] * w;
      re += s * Math.cos(omega * n);
      im -= s * Math.sin(omega * n);
    }
    const mag = Math.sqrt(re * re + im * im) / (windowLen / 2);
    const db = Math.max(-68, Math.min(6, 20 * Math.log10(Math.max(1e-4, mag))));
    result.push({ freqHz, db });
  }
  return result;
}

export interface SimulationResult {
  frameBytes: Uint8Array;
  txBits: number[];
  rawBits: number[];
  txSignal: Float32Array;
  rxSignal: Float32Array;
  aiSignal: Float32Array;
  demodBitsDsp: number[];
  demodBitsAi: number[];
  decodedDsp: DecodedPacket;
  decodedAi: DecodedPacket;
  berRawDsp: number;
  berPostFecDsp: number;
  berRawAi: number;
  berPostFecAi: number;
  bitErrorsDsp: number;
  bitErrorsAi: number;
  effectiveSnrDb: number;
  pathLossDb: number;
  absorptionLossDb: number;
  hardwareLossDb: number;
  effectiveBitrateBps: number;
  latencyMs: number;
  txSpectrum: { freqHz: number; db: number }[];
  rxSpectrum: { freqHz: number; db: number }[];
  aiSpectrum: { freqHz: number; db: number }[];
}

export function runFullLinkSimulation(
  payload: Uint8Array,
  params: LinkParams,
  options: { srcId?: number; dstId?: number; seq?: number; ttl?: number; encrypted?: boolean } = {}
): SimulationResult {
  const rng = createPrng(params.seed ?? 42);
  const { frameBytes, txBits, rawBits } = buildPacketFrame({
    srcId: options.srcId ?? 1,
    dstId: options.dstId ?? 4,
    seq: options.seq ?? 1,
    ttl: options.ttl ?? 3,
    encrypted: options.encrypted ?? true,
    fecEnabled: params.fecEnabled,
    payload,
  });

  // For snappy interactive simulation in browser, compute at 48 kHz (Nyquist 24 kHz)
  const txSignal = modulateBits(txBits, params.band, params.modulation, params.sampleRate, params.symbolDurationMs);
  const channel = applyAcousticChannel(txSignal, params, rng);
  const aiSignal = applyAiSpectralDenoiser(
    channel.rxSignal,
    params.band,
    params.modulation,
    params.sampleRate,
    params.symbolDurationMs,
    params.multipathGain,
    params.multipathDelayMs
  );

  const demodBitsDsp = demodulateSignal(
    channel.rxSignal,
    txBits.length,
    params.band,
    params.modulation,
    params.sampleRate,
    params.symbolDurationMs,
    false
  );
  const demodBitsAi = demodulateSignal(
    aiSignal,
    txBits.length,
    params.band,
    params.modulation,
    params.sampleRate,
    params.symbolDurationMs,
    true
  );

  const decodedDsp = parsePacketFrame(demodBitsDsp, params.fecEnabled);
  const decodedAi = parsePacketFrame(demodBitsAi, params.fecEnabled);

  const rawErrDsp = computeBitErrorRate(txBits, demodBitsDsp);
  const rawErrAi = computeBitErrorRate(txBits, demodBitsAi);

  const postErrDsp = computeBitErrorRate(
    rawBits,
    decodedDsp.rawFrameBytes.length > 0 ? Array.from(decodedDsp.rawFrameBytes).flatMap((b) => [7, 6, 5, 4, 3, 2, 1, 0].map((k) => (b >> k) & 1)) : []
  );
  const postErrAi = computeBitErrorRate(
    rawBits,
    decodedAi.rawFrameBytes.length > 0 ? Array.from(decodedAi.rawFrameBytes).flatMap((b) => [7, 6, 5, 4, 3, 2, 1, 0].map((k) => (b >> k) & 1)) : []
  );

  const bps = bitsPerSymbolFor(params.modulation);
  const numSymbols = Math.ceil(txBits.length / bps);
  const airTimeMs = numSymbols * params.symbolDurationMs;
  const acousticPropMs = (Math.max(0.2, params.distanceMeters) / 343) * 1000;
  const preambleMs = 48;
  const dspOverheadMs = params.aiRecoveryEnabled ? 22 : 6;
  const latencyMs = preambleMs + airTimeMs + acousticPropMs + dspOverheadMs;
  const effectiveBitrateBps = (payload.length * 8) / (Math.max(1, airTimeMs) / 1000);

  return {
    frameBytes,
    txBits,
    rawBits,
    txSignal,
    rxSignal: channel.rxSignal,
    aiSignal,
    demodBitsDsp,
    demodBitsAi,
    decodedDsp,
    decodedAi,
    berRawDsp: rawErrDsp.ber,
    berPostFecDsp: postErrDsp.ber,
    berRawAi: rawErrAi.ber,
    berPostFecAi: postErrAi.ber,
    bitErrorsDsp: postErrDsp.bitErrors,
    bitErrorsAi: postErrAi.bitErrors,
    effectiveSnrDb: channel.effectiveSnrDb,
    pathLossDb: channel.pathLossDb,
    absorptionLossDb: channel.absorptionLossDb,
    hardwareLossDb: channel.hardwareLossDb,
    effectiveBitrateBps,
    latencyMs,
    txSpectrum: computeMagnitudeSpectrumDb(txSignal, params.sampleRate),
    rxSpectrum: computeMagnitudeSpectrumDb(channel.rxSignal, params.sampleRate),
    aiSpectrum: computeMagnitudeSpectrumDb(aiSignal, params.sampleRate),
  };
}

export interface SweepPoint {
  snrDb: number;
  berNoFec: number;
  berDspFec: number;
  berAiFec: number;
  pdrDsp: number;
  pdrAi: number;
}

/**
 * Computes a realistic SNR vs BER/PDR benchmark curve for comparing
 * Raw Demodulator vs Conventional DSP + FEC vs AI-Assisted Denoiser + FEC.
 */
export function runSnrSweep(
  baseParams: Omit<LinkParams, 'snrDb'>,
  snrValuesDb: number[] = [-22, -19, -16, -13, -10, -7, -4, -1, 2],
  trialsPerSnr = 6
): SweepPoint[] {
  // Compact test payload keeps the real acoustic waveform sweep crisp and fast
  const samplePayload = new Uint8Array([0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x20, 0x41, 0x49]);
  const points: SweepPoint[] = [];

  for (const snrDb of snrValuesDb) {
    let rawErrSum = 0;
    let dspErrSum = 0;
    let aiErrSum = 0;
    let dspOk = 0;
    let aiOk = 0;

    for (let t = 0; t < trialsPerSnr; t++) {
      const seed = 1000 + Math.round((snrDb + 40) * 131) + t * 37;
      const res = runFullLinkSimulation(samplePayload, {
        ...baseParams,
        snrDb,
        fecEnabled: true,
        aiRecoveryEnabled: true,
        seed,
      });
      rawErrSum += res.berRawDsp;
      dspErrSum += res.berPostFecDsp;
      aiErrSum += res.berPostFecAi;
      if (res.decodedDsp.crcValid) dspOk++;
      if (res.decodedAi.crcValid) aiOk++;
    }

    points.push({
      snrDb,
      berNoFec: rawErrSum / trialsPerSnr,
      berDspFec: dspErrSum / trialsPerSnr,
      berAiFec: aiErrSum / trialsPerSnr,
      pdrDsp: (dspOk / trialsPerSnr) * 100,
      pdrAi: (aiOk / trialsPerSnr) * 100,
    });
  }

  return points;
}
