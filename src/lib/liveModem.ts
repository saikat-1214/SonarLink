/**
 * Real device-to-device acoustic modem (TX + streaming RX receiver + multi-hop relay framing).
 * Upgrades for real smartphone/laptop speaker-to-microphone air gaps:
 *   1. Phase-invariant quadrature linear chirp sync (auto-locks despite carrier phase shift)
 *   2. Dedicated [cal0][cal1] reference tones after chirp -> exact per-packet f0/f1 tilt equalization
 *      (eliminates -6 to -15 dB smartphone speaker/mic roll-off between low and high ultrasonic carriers!)
 *   3. Multi-bin Goertzel peak detector ([f - 35 Hz, f, f + 35 Hz]) tolerating phone/laptop clock skew
 *   4. Inner-window symbol gating (trims outer 16% edges) rejecting desk/wall multipath echo tails
 *   5. Hamming(7,4) FEC + strict CRC-16-CCITT packet verification
 */

import {
  bitsToBytes,
  bytesToBits,
  crc16Ccitt,
  hamming74DecodeBits,
  hamming74EncodeBits,
  PACKET_SYNC,
} from './protocol';

export type LiveBandId = 'audible' | 'low_ultra' | 'near_ultra' | 'custom';

export const CUSTOM_MIN_HZ = 1;
export const CUSTOM_MAX_HZ = 20000;

export interface LiveBandSpec {
  id: LiveBandId;
  label: string;
  shortLabel: string;
  chirpStartHz: number;
  chirpEndHz: number;
  chirpMs: number;
  guardMs: number;
  calToneMs: number;
  f0Hz: number;
  f1Hz: number;
  symbolMs: number;
  description: string;
}

export function formatFreqLabel(hz: number): string {
  const rounded = Math.round(hz);
  if (rounded < 1000) return `${rounded} Hz`;
  const khz = rounded / 1000;
  return `${khz.toFixed(rounded % 100 === 0 ? 1 : 2)} kHz`;
}

/**
 * Builds a valid LiveBandSpec for any user-selected f0/f1 pair between 1 Hz and 20 kHz.
 * Adapts chirp span, guard interval, and symbol timing honestly for narrow gaps or low frequencies.
 */
export function buildCustomLiveBand(f0InputHz: number, f1InputHz: number, sampleRate = 48000): LiveBandSpec {
  const nyquistSafe = Math.min(CUSTOM_MAX_HZ, Math.floor(sampleRate * 0.46));
  const clampHz = (v: number) => {
    const n = Number.isFinite(v) ? Math.round(v) : 2000;
    return Math.max(CUSTOM_MIN_HZ, Math.min(nyquistSafe, n));
  };

  const f0Hz = clampHz(f0InputHz);
  let f1Hz = clampHz(f1InputHz);
  if (f1Hz === f0Hz) {
    f1Hz = f0Hz + 500 <= nyquistSafe ? f0Hz + 500 : Math.max(CUSTOM_MIN_HZ, f0Hz - 500);
  }

  const low = Math.min(f0Hz, f1Hz);
  const high = Math.max(f0Hz, f1Hz);
  const gap = high - low;

  const chirpPad = Math.min(600, Math.max(20, Math.round(gap * 0.55)));
  const chirpStartHz = Math.max(CUSTOM_MIN_HZ, low - chirpPad);
  const chirpEndHz = Math.min(nyquistSafe, high + chirpPad);

  let symbolMs = low >= 12000 ? 40 : 32;
  if (gap < 100) symbolMs = 120;
  else if (gap < 250) symbolMs = 70;
  else if (gap < 400) symbolMs = 50;
  if (low < 200) symbolMs = Math.max(symbolMs, 80);

  const calToneMs = Math.max(65, Math.min(140, Math.round(symbolMs * 1.8)));
  const chirpMs = low < 300 ? 220 : 130;
  const guardMs = low < 300 ? 50 : 38;
  const shortLabel = `${formatFreqLabel(f0Hz)} / ${formatFreqLabel(f1Hz)}`;

  return {
    id: 'custom',
    label: 'Custom Manual (1 Hz – 20 kHz)',
    shortLabel,
    chirpStartHz,
    chirpEndHz: chirpEndHz > chirpStartHz ? chirpEndHz : Math.min(nyquistSafe, chirpStartHz + 100),
    chirpMs,
    guardMs,
    calToneMs,
    f0Hz,
    f1Hz,
    symbolMs,
    description: 'Set exact f0 and f1 frequencies manually. Both devices must match the same values.',
  };
}

export const LIVE_BANDS: Record<LiveBandId, LiveBandSpec> = {
  audible: {
    id: 'audible',
    label: 'Audible (2.0–2.9 kHz · Most Reliable)',
    shortLabel: '2.0–2.9 kHz',
    chirpStartHz: 1400,
    chirpEndHz: 3500,
    chirpMs: 120,
    guardMs: 36,
    calToneMs: 65,
    f0Hz: 2000,
    f1Hz: 2900,
    symbolMs: 32,
    description: 'Strongest range on every phone speaker and mic (best for first two-phone test).',
  },
  low_ultra: {
    id: 'low_ultra',
    label: 'Lower Ultrasonic (16.5–17.3 kHz)',
    shortLabel: '16.5–17.3 kHz',
    chirpStartHz: 15900,
    chirpEndHz: 17900,
    chirpMs: 130,
    guardMs: 38,
    calToneMs: 70,
    f0Hz: 16500,
    f1Hz: 17300,
    symbolMs: 40,
    description: 'Flatter response on most Android/iPhone speakers; mostly inaudible.',
  },
  near_ultra: {
    id: 'near_ultra',
    label: 'Near-Ultrasonic (17.8–18.6 kHz)',
    shortLabel: '17.8–18.6 kHz',
    chirpStartHz: 17200,
    chirpEndHz: 19200,
    chirpMs: 140,
    guardMs: 38,
    calToneMs: 75,
    f0Hz: 17800,
    f1Hz: 18600,
    symbolMs: 44,
    description: 'Stays below the steep 19 kHz+ speaker cliff while remaining inaudible to most adults.',
  },
  custom: buildCustomLiveBand(4000, 5200, 48000),
};

export const LIVE_PROTOCOL_VERSION = 'v3-dll';
export const LIVE_HEADER_BYTES = 7; // [SYNC, SRC, DST, SEQ, TTL, FLAGS, LEN]
export const LIVE_MAX_PAYLOAD_BYTES = 96;
export const LIVE_HEADER_CHANNEL_BITS = Math.ceil((LIVE_HEADER_BYTES * 8) / 4) * 7; // 98 bits

export interface LivePacketMeta {
  srcId: number;
  dstId: number;
  seq: number;
  ttl: number;
  encrypted: boolean;
  payloadLength: number;
}

export interface LiveDecodedPacket {
  meta: LivePacketMeta;
  payload: Uint8Array;
  rawFrameBytes: Uint8Array;
  crcValid: boolean;
  fecCorrectedBits: number;
  peakCorr: number;
  tiltDb: number;
  snr0Db: number;
  snr1Db: number;
  receivedAtMs: number;
}

export function buildLiveChirp(sampleRate: number, spec: LiveBandSpec): Float32Array {
  const n = Math.max(64, Math.round((sampleRate * spec.chirpMs) / 1000));
  const out = new Float32Array(n);
  const T = n / sampleRate;
  const k = (spec.chirpEndHz - spec.chirpStartHz) / T;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const phase = 2 * Math.PI * (spec.chirpStartHz * t + 0.5 * k * t * t);
    const win = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
    out[i] = Math.sin(phase) * win;
  }
  return out;
}

export function encodeLiveFrame(params: {
  srcId: number;
  dstId: number;
  seq: number;
  ttl: number;
  encrypted: boolean;
  payload: Uint8Array;
}): { frameBytes: Uint8Array; channelBits: number[]; crc: number } {
  if (params.payload.length === 0 || params.payload.length > LIVE_MAX_PAYLOAD_BYTES) {
    throw new Error(`Payload must be 1–${LIVE_MAX_PAYLOAD_BYTES} bytes.`);
  }
  const header = new Uint8Array(LIVE_HEADER_BYTES);
  header[0] = PACKET_SYNC;
  header[1] = params.srcId & 0xff;
  header[2] = params.dstId & 0xff;
  header[3] = params.seq & 0xff;
  header[4] = params.ttl & 0xff;
  header[5] = params.encrypted ? 0x01 : 0x00;
  header[6] = params.payload.length & 0xff;

  const body = new Uint8Array(header.length + params.payload.length);
  body.set(header, 0);
  body.set(params.payload, header.length);
  const crc = crc16Ccitt(body);

  const frameBytes = new Uint8Array(body.length + 2);
  frameBytes.set(body, 0);
  frameBytes[body.length] = (crc >> 8) & 0xff;
  frameBytes[body.length + 1] = crc & 0xff;

  const channelBits = hamming74EncodeBits(bytesToBits(frameBytes));
  return { frameBytes, channelBits, crc };
}

function writeWindowedTone(
  out: Float32Array,
  offset: number,
  length: number,
  freqHz: number,
  sampleRate: number,
  gain: number
): void {
  const ramp = Math.max(8, Math.floor(length * 0.14));
  for (let i = 0; i < length; i++) {
    let env = 1;
    if (i < ramp) env = 0.5 * (1 - Math.cos((Math.PI * i) / ramp));
    else if (i >= length - ramp) env = 0.5 * (1 - Math.cos((Math.PI * (length - 1 - i)) / ramp));
    out[offset + i] = Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * env * gain;
  }
}

/**
 * Synthesizes complete over-the-air PCM audio buffer:
 * [Lead-in] + [Chirp Preamble] + [Guard] + [cal0 @ f0] + [cal1 @ f1] + [Guard] + [BFSK Symbols] + [Tail]
 */
export function synthesizeLiveAudio(
  channelBits: number[],
  sampleRate: number,
  spec: LiveBandSpec,
  volume = 0.85
): Float32Array {
  const leadSamples = Math.round(sampleRate * 0.04);
  const chirp = buildLiveChirp(sampleRate, spec);
  const guardSamples = Math.round((sampleRate * spec.guardMs) / 1000);
  const calSamples = Math.round((sampleRate * spec.calToneMs) / 1000);
  const symSamples = Math.max(32, Math.round((sampleRate * spec.symbolMs) / 1000));
  const tailSamples = Math.round(sampleRate * 0.06);

  const total =
    leadSamples +
    chirp.length +
    guardSamples +
    calSamples * 2 +
    guardSamples +
    channelBits.length * symSamples +
    tailSamples;
  const out = new Float32Array(total);
  const gain = Math.max(0.05, Math.min(1.0, volume)) * 0.92;

  for (let i = 0; i < chirp.length; i++) {
    out[leadSamples + i] = chirp[i] * gain;
  }

  let cursor = leadSamples + chirp.length + guardSamples;
  // Calibration tone for f0 and f1 so receiver equalizes speaker/mic roll-off per packet
  writeWindowedTone(out, cursor, calSamples, spec.f0Hz, sampleRate, gain);
  cursor += calSamples;
  writeWindowedTone(out, cursor, calSamples, spec.f1Hz, sampleRate, gain);
  cursor += calSamples + guardSamples;

  for (let b = 0; b < channelBits.length; b++) {
    const freq = channelBits[b] === 1 ? spec.f1Hz : spec.f0Hz;
    writeWindowedTone(out, cursor, symSamples, freq, sampleRate, gain);
    cursor += symSamples;
  }

  return out;
}

/**
 * Estimates total audio duration (seconds) including preamble and calibration tones.
 */
export function estimateLiveDurationSec(spec: LiveBandSpec, payloadBytes: number): number {
  const totalBytes = LIVE_HEADER_BYTES + Math.max(1, payloadBytes) + 2;
  const channelBits = Math.ceil((totalBytes * 8) / 4) * 7;
  const ms = 40 + spec.chirpMs + spec.guardMs * 2 + spec.calToneMs * 2 + channelBits * spec.symbolMs + 60;
  return ms / 1000;
}

/**
 * Exact-frequency Hann-windowed Goertzel power detector with edge trimming to reject room echoes.
 */
function exactGoertzelPower(
  samples: Float32Array,
  start: number,
  len: number,
  freqHz: number,
  sampleRate: number,
  edgeFrac = 0.16
): number {
  const edge = Math.floor(len * edgeFrac);
  const s0 = Math.max(0, start + edge);
  const s1 = Math.min(samples.length, start + len - edge);
  const activeLen = s1 - s0;
  if (activeLen < 8) return 0;

  const omega = (2 * Math.PI * freqHz) / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let q1 = 0;
  let q2 = 0;
  const denom = Math.max(1, activeLen - 1);

  for (let i = s0; i < s1; i++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * (i - s0)) / denom));
    const x = samples[i] * w;
    const q0 = coeff * q1 - q2 + x;
    q2 = q1;
    q1 = q0;
  }
  const real = q1 - q2 * Math.cos(omega);
  const imag = q2 * Math.sin(omega);
  return Math.max(0, real * real + imag * imag) / (denom * denom);
}

/**
 * Multi-bin Goertzel detector tolerating ±35 Hz clock skew or slight Doppler shift between devices.
 */
function clampDetectorFreq(hz: number, sampleRate: number): number {
  return Math.max(1, Math.min(sampleRate * 0.48, hz));
}

function robustTonePower(
  samples: Float32Array,
  start: number,
  len: number,
  centerFreqHz: number,
  sampleRate: number,
  spreadHz = 35
): number {
  const safeSpread = Math.min(spreadHz, Math.max(2, Math.floor(centerFreqHz * 0.15)));
  const pCenter = exactGoertzelPower(samples, start, len, clampDetectorFreq(centerFreqHz, sampleRate), sampleRate);
  const pLow = exactGoertzelPower(samples, start, len, clampDetectorFreq(centerFreqHz - safeSpread, sampleRate), sampleRate);
  const pHigh = exactGoertzelPower(samples, start, len, clampDetectorFreq(centerFreqHz + safeSpread, sampleRate), sampleRate);
  return Math.max(pCenter, pLow, pHigh);
}

/**
 * Finer 5-bin sweep used once per packet on longer calibration tones so ±20–45 Hz clock skew
 * never lands in a Hann-window notch during tilt estimation.
 */
function robustCalPower(
  samples: Float32Array,
  start: number,
  len: number,
  centerFreqHz: number,
  sampleRate: number,
  spreadHz = 40
): number {
  const safeSpread = Math.min(spreadHz, Math.max(2, Math.floor(centerFreqHz * 0.15)));
  const half = safeSpread * 0.5;
  let maxP = 0;
  for (const offset of [-safeSpread, -half, 0, half, safeSpread]) {
    const p = exactGoertzelPower(samples, start, len, clampDetectorFreq(centerFreqHz + offset, sampleRate), sampleRate);
    if (p > maxP) maxP = p;
  }
  return maxP;
}

export interface LiveReceiverEvent {
  type: 'level' | 'sync_locked' | 'calibrated' | 'header_progress' | 'header_rejected' | 'packet';
  rmsLevel?: number;
  f0Level?: number;
  f1Level?: number;
  corrScore?: number;
  tiltDb?: number;
  snr0Db?: number;
  snr1Db?: number;
  progress?: number;
  reason?: string;
  packet?: LiveDecodedPacket;
}

export class LiveAcousticReceiver {
  private readonly sampleRate: number;
  private readonly spec: LiveBandSpec;
  private readonly chirpSin: Float32Array;
  private readonly chirpCos: Float32Array;
  private readonly chirpEnergy: number;
  private readonly guardSamples: number;
  private readonly calSamples: number;
  private readonly symSamples: number;

  // Persistent 2nd-order Butterworth high-pass filter (bypassed for low custom frequencies <= 200 Hz)
  private readonly hpBypassed: boolean;
  private readonly binSpreadHz: number;
  private hpB0 = 1;
  private hpB1 = 0;
  private hpB2 = 0;
  private hpA1 = 0;
  private hpA2 = 0;
  private hpZ1 = 0;
  private hpZ2 = 0;

  private buf: Float32Array = new Float32Array(0);
  private state: 'idle' | 'rx_cal' | 'rx_header' | 'rx_body' = 'idle';
  private peakCorr = 0;
  private cooldownSamples = 0;

  // Per-packet calibrated channel gains (f0 vs f1 roll-off compensation)
  private calStartOffset = 0;
  private cal0Power = 1;
  private cal1Power = 1;
  private tiltDb = 0;
  private snr0Db = 0;
  private snr1Db = 0;

  private expectedHeader: LivePacketMeta | null = null;
  private expectedTotalBits = LIVE_HEADER_CHANNEL_BITS;
  private capturedBits: number[] = [];
  private bodyStartOffset = 0;

  private readonly onEvent: (ev: LiveReceiverEvent) => void;
  private readonly corrThreshold: number;
  private readonly downsampleStep: number;

  constructor(
    sampleRate: number,
    spec: LiveBandSpec,
    onEvent: (ev: LiveReceiverEvent) => void,
    corrThreshold = 0.3
  ) {
    this.sampleRate = sampleRate;
    this.spec = spec;
    this.onEvent = onEvent;
    this.corrThreshold = corrThreshold;
    this.guardSamples = Math.round((sampleRate * spec.guardMs) / 1000);
    this.calSamples = Math.round((sampleRate * spec.calToneMs) / 1000);
    this.symSamples = Math.max(32, Math.round((sampleRate * spec.symbolMs) / 1000));
    this.downsampleStep = sampleRate >= 40000 ? 4 : 2;

    const n = Math.max(64, Math.round((sampleRate * spec.chirpMs) / 1000));
    this.chirpSin = new Float32Array(n);
    this.chirpCos = new Float32Array(n);
    const T = n / sampleRate;
    const k = (spec.chirpEndHz - spec.chirpStartHz) / T;
    let e = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sampleRate;
      const phase = 2 * Math.PI * (spec.chirpStartHz * t + 0.5 * k * t * t);
      const win = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
      this.chirpSin[i] = Math.sin(phase) * win;
      this.chirpCos[i] = Math.cos(phase) * win;
      if (i % this.downsampleStep === 0) {
        e += this.chirpSin[i] * this.chirpSin[i];
      }
    }
    this.chirpEnergy = Math.max(1e-6, e);

    const lowTone = Math.min(spec.f0Hz, spec.f1Hz, spec.chirpStartHz);
    const gap = Math.abs(spec.f1Hz - spec.f0Hz);
    this.binSpreadHz = Math.min(35, Math.max(2, Math.floor(gap * 0.12)));

    let fc: number | null = null;
    if (spec.id === 'audible') {
      fc = 900;
    } else if (spec.id === 'low_ultra' || spec.id === 'near_ultra') {
      fc = Math.max(12000, spec.chirpStartHz - 1800);
    } else if (lowTone > 200) {
      fc = Math.max(20, Math.min(lowTone * 0.45, spec.chirpStartHz - 200));
    }

    if (fc === null) {
      this.hpBypassed = true;
    } else {
      this.hpBypassed = false;
      const w0 = (2 * Math.PI * fc) / sampleRate;
      const cosW0 = Math.cos(w0);
      const alpha = Math.sin(w0) / Math.SQRT2;
      const a0 = 1 + alpha;
      this.hpB0 = (1 + cosW0) / 2 / a0;
      this.hpB1 = -(1 + cosW0) / a0;
      this.hpB2 = (1 + cosW0) / 2 / a0;
      this.hpA1 = (-2 * cosW0) / a0;
      this.hpA2 = (1 - alpha) / a0;
    }
  }

  public reset(): void {
    this.buf = new Float32Array(0);
    this.state = 'idle';
    this.expectedHeader = null;
    this.capturedBits = [];
    this.bodyStartOffset = 0;
    this.calStartOffset = 0;
    this.cal0Power = 1;
    this.cal1Power = 1;
    this.tiltDb = 0;
    this.snr0Db = 0;
    this.snr1Db = 0;
    this.cooldownSamples = 0;
    this.hpZ1 = 0;
    this.hpZ2 = 0;
  }

  private preFilter(input: Float32Array): Float32Array {
    if (this.hpBypassed) return input;
    const out = new Float32Array(input.length);
    let z1 = this.hpZ1;
    let z2 = this.hpZ2;
    const { hpB0, hpB1, hpB2, hpA1, hpA2 } = this;
    for (let i = 0; i < input.length; i++) {
      const x = input[i];
      const y = hpB0 * x + z1;
      z1 = hpB1 * x - hpA1 * y + z2;
      z2 = hpB2 * x - hpA2 * y;
      out[i] = y;
    }
    this.hpZ1 = z1;
    this.hpZ2 = z2;
    return out;
  }

  private normalizedCorrAt(offset: number): number {
    let dotI = 0;
    let dotQ = 0;
    let sigE = 0;
    const cLen = this.chirpSin.length;
    const step = this.downsampleStep;
    for (let i = 0; i < cLen; i += step) {
      const s = this.buf[offset + i];
      dotI += s * this.chirpSin[i];
      dotQ += s * this.chirpCos[i];
      sigE += s * s;
    }
    if (sigE < 1e-6) return 0;
    return Math.min(1, Math.hypot(dotI, dotQ) / Math.sqrt(sigE * this.chirpEnergy));
  }

  private demodSingleBit(startIdx: number): number {
    const raw0 = robustTonePower(this.buf, startIdx, this.symSamples, this.spec.f0Hz, this.sampleRate, this.binSpreadHz);
    const raw1 = robustTonePower(this.buf, startIdx, this.symSamples, this.spec.f1Hz, this.sampleRate, this.binSpreadHz);
    // Normalize each frequency by its measured calibration tone power to cancel speaker roll-off tilt
    const n0 = raw0 / Math.max(1e-9, this.cal0Power);
    const n1 = raw1 / Math.max(1e-9, this.cal1Power);
    return n1 >= n0 ? 1 : 0;
  }

  /**
   * Closed-loop Early-Late symbol timing tracker (DLL):
   * On clean transitions (prev !== curr && next === curr), compares early vs late energy at f_curr
   * and nudges bodyStartOffset to stay locked onto symbol centers across long 20–30 s packets
   * even when sender and receiver sample clocks drift by ±0.5% or jitter slightly.
   */
  private trackSymbolTiming(currStart: number, prevBit: number, currBit: number, nextBit: number): void {
    if (prevBit === currBit || nextBit !== currBit) return;
    const shift = Math.max(8, Math.round(this.symSamples * 0.16));
    if (currStart - shift < 0 || currStart + this.symSamples + shift > this.buf.length) return;

    const targetHz = currBit === 1 ? this.spec.f1Hz : this.spec.f0Hz;
    const earlyPow = robustTonePower(this.buf, currStart - shift, this.symSamples, targetHz, this.sampleRate, this.binSpreadHz);
    const latePow = robustTonePower(this.buf, currStart + shift, this.symSamples, targetHz, this.sampleRate, this.binSpreadHz);
    const total = earlyPow + latePow;
    if (total <= 1e-10) return;

    const err = (latePow - earlyPow) / total; // >0 means true symbol starts later than our window
    if (Math.abs(err) > 0.06) {
      const nudge = Math.round(err * this.symSamples * 0.12);
      const maxStep = Math.max(4, Math.round(this.symSamples * 0.08));
      const clamped = Math.max(-maxStep, Math.min(maxStep, nudge));
      this.bodyStartOffset = Math.max(0, this.bodyStartOffset + clamped);
    }
  }

  public pushSamples(rawChunk: Float32Array): void {
    const chunk = this.preFilter(rawChunk);

    let sq = 0;
    for (let i = 0; i < chunk.length; i++) sq += chunk[i] * chunk[i];
    const rms = Math.sqrt(sq / Math.max(1, chunk.length));
    // Fast per-chunk Goertzel energy at f0 and f1 so users can visually confirm both carriers arrive
    const f0Pow = exactGoertzelPower(chunk, 0, chunk.length, this.spec.f0Hz, this.sampleRate, 0.08);
    const f1Pow = exactGoertzelPower(chunk, 0, chunk.length, this.spec.f1Hz, this.sampleRate, 0.08);
    const f0Level = Math.min(1, Math.sqrt(f0Pow) * 18);
    const f1Level = Math.min(1, Math.sqrt(f1Pow) * 18);
    this.onEvent({ type: 'level', rmsLevel: Math.min(1, rms * 6), f0Level, f1Level });

    const merged = new Float32Array(this.buf.length + chunk.length);
    merged.set(this.buf, 0);
    merged.set(chunk, this.buf.length);
    this.buf = merged;

    if (this.cooldownSamples > 0) {
      const drop = Math.min(this.cooldownSamples, this.buf.length);
      this.cooldownSamples -= drop;
      this.buf = this.buf.slice(drop);
      return;
    }

    if (this.state === 'idle') {
      const cLen = this.chirpSin.length;
      const searchMargin = Math.floor(this.sampleRate * 0.04);
      if (this.buf.length < cLen + searchMargin) return;

      const scanEnd = this.buf.length - cLen - searchMargin;
      const coarseStep = Math.max(4, Math.floor(this.sampleRate * 0.00025));
      let bestOffset = -1;
      let bestScore = 0;

      for (let off = 0; off <= scanEnd; off += coarseStep) {
        const sc = this.normalizedCorrAt(off);
        if (sc > bestScore) {
          bestScore = sc;
          bestOffset = off;
        }
      }

      if (bestScore >= this.corrThreshold && bestOffset >= 0) {
        const refineStart = Math.max(0, bestOffset - coarseStep * 2);
        const refineEnd = Math.min(this.buf.length - cLen, bestOffset + coarseStep * 2 + searchMargin);
        let fineBest = bestOffset;
        let fineScore = bestScore;
        const fineStep = Math.max(2, Math.floor(this.sampleRate * 0.0001));

        for (let off = refineStart; off <= refineEnd; off += fineStep) {
          const sc = this.normalizedCorrAt(off);
          if (sc > fineScore) {
            fineScore = sc;
            fineBest = off;
          }
        }

        this.peakCorr = fineScore;
        this.calStartOffset = fineBest + cLen + this.guardSamples;
        this.bodyStartOffset = this.calStartOffset + this.calSamples * 2 + this.guardSamples;
        this.capturedBits = [];
        this.expectedHeader = null;
        this.expectedTotalBits = LIVE_HEADER_CHANNEL_BITS;
        this.state = 'rx_cal';
        this.onEvent({ type: 'sync_locked', corrScore: fineScore });
      } else {
        const keep = cLen + searchMargin;
        if (this.buf.length > keep) {
          this.buf = this.buf.slice(this.buf.length - keep);
        }
        return;
      }
    }

    if (this.state === 'rx_cal') {
      if (this.buf.length < this.calStartOffset + this.calSamples * 2) return;

      const calSpread = Math.min(40, Math.max(2, Math.floor(Math.abs(this.spec.f1Hz - this.spec.f0Hz) * 0.12)));
      const p0 = robustCalPower(this.buf, this.calStartOffset, this.calSamples, this.spec.f0Hz, this.sampleRate, calSpread);
      const p1 = robustCalPower(
        this.buf,
        this.calStartOffset + this.calSamples,
        this.calSamples,
        this.spec.f1Hz,
        this.sampleRate,
        calSpread
      );
      // Estimate in-band noise floor at midpoint frequency (zero extra airtime)
      const midHz = 0.5 * (this.spec.f0Hz + this.spec.f1Hz);
      const n0 = exactGoertzelPower(this.buf, this.calStartOffset, this.calSamples, midHz, this.sampleRate);
      const n1 = exactGoertzelPower(
        this.buf,
        this.calStartOffset + this.calSamples,
        this.calSamples,
        midHz,
        this.sampleRate
      );
      const noiseFloor = Math.max(1e-9, 0.5 * (n0 + n1));
      this.snr0Db = Math.max(-20, Math.min(60, 10 * Math.log10(Math.max(1e-9, p0) / noiseFloor)));
      this.snr1Db = Math.max(-20, Math.min(60, 10 * Math.log10(Math.max(1e-9, p1) / noiseFloor)));

      // Report true unclamped tilt (up to ±40 dB) so hardware cliffs are obvious in diagnostics,
      // while clamping decoder equalization boost to [-18 dB, +18 dB] so pure noise never explodes.
      const safeP0 = Math.max(1e-9, p0);
      const rawRatio = Math.max(0.0001, Math.min(10000, p1 / safeP0));
      const clampedRatio = Math.max(0.015, Math.min(64, rawRatio));
      this.cal0Power = safeP0;
      this.cal1Power = safeP0 * clampedRatio;
      this.tiltDb = 10 * Math.log10(rawRatio);
      this.state = 'rx_header';
      this.onEvent({
        type: 'calibrated',
        corrScore: this.peakCorr,
        tiltDb: this.tiltDb,
        snr0Db: this.snr0Db,
        snr1Db: this.snr1Db,
      });
    }

    while (this.state === 'rx_header' || this.state === 'rx_body') {
      const nextBitStart = this.bodyStartOffset + this.capturedBits.length * this.symSamples;
      const shiftPad = Math.max(8, Math.round(this.symSamples * 0.18));
      // Keep 1-symbol + shift lookahead so the Early-Late DLL can track clock drift on transitions
      if (this.buf.length < nextBitStart + this.symSamples * 2 + shiftPad) break;

      const bit = this.demodSingleBit(nextBitStart);
      if (this.capturedBits.length >= 1) {
        const prevBit = this.capturedBits[this.capturedBits.length - 1];
        const nextBit = this.demodSingleBit(nextBitStart + this.symSamples);
        this.trackSymbolTiming(nextBitStart, prevBit, bit, nextBit);
      }
      this.capturedBits.push(bit);

      if (this.state === 'rx_header') {
        this.onEvent({
          type: 'header_progress',
          progress: Math.min(1, this.capturedBits.length / LIVE_HEADER_CHANNEL_BITS),
        });
        if (this.capturedBits.length >= LIVE_HEADER_CHANNEL_BITS) {
          const { dataBits } = hamming74DecodeBits(this.capturedBits.slice(0, LIVE_HEADER_CHANNEL_BITS));
          const hdrBytes = bitsToBytes(dataBits);
          const syncOk = hdrBytes.length >= LIVE_HEADER_BYTES && hdrBytes[0] === PACKET_SYNC;
          const payloadLen = hdrBytes[6] ?? 0;
          if (!syncOk || payloadLen < 1 || payloadLen > LIVE_MAX_PAYLOAD_BYTES) {
            const diag = `corr ${this.peakCorr.toFixed(2)} · f0 ${this.snr0Db.toFixed(0)} dB / f1 ${this.snr1Db.toFixed(0)} dB · tilt ${this.tiltDb.toFixed(1)} dB`;
            let hint = '';
            if (this.snr1Db < 5 && this.snr0Db >= 8) {
              hint = ' — f1 blocked/too weak; switch to Audible (2.0–2.9 kHz) or Lower Ultrasonic';
            } else if (this.peakCorr < 0.45) {
              hint = ' — weak/noise trigger or mismatched band/version';
            }
            this.onEvent({
              type: 'header_rejected',
              corrScore: this.peakCorr,
              tiltDb: this.tiltDb,
              snr0Db: this.snr0Db,
              snr1Db: this.snr1Db,
              reason: syncOk
                ? `Invalid length ${payloadLen} B (${diag})${hint}`
                : `Sync mismatch 0x${(hdrBytes[0] ?? 0).toString(16).toUpperCase().padStart(2, '0')} (${diag})${hint}`,
            });
            this.state = 'idle';
            this.buf = this.buf.slice(Math.min(this.buf.length, this.bodyStartOffset + this.symSamples));
            this.cooldownSamples = Math.floor(this.sampleRate * 0.08);
            return;
          }

          this.expectedHeader = {
            srcId: hdrBytes[1],
            dstId: hdrBytes[2],
            seq: hdrBytes[3],
            ttl: hdrBytes[4],
            encrypted: (hdrBytes[5] & 0x01) !== 0,
            payloadLength: payloadLen,
          };
          const totalFrameBytes = LIVE_HEADER_BYTES + payloadLen + 2;
          this.expectedTotalBits = Math.ceil((totalFrameBytes * 8) / 4) * 7;
          this.state = 'rx_body';
        }
      } else if (this.state === 'rx_body') {
        this.onEvent({
          type: 'header_progress',
          progress: Math.min(1, this.capturedBits.length / this.expectedTotalBits),
        });
        if (this.capturedBits.length >= this.expectedTotalBits) {
          const totalFrameBytes = LIVE_HEADER_BYTES + this.expectedHeader!.payloadLength + 2;
          const { dataBits, correctedCount } = hamming74DecodeBits(this.capturedBits.slice(0, this.expectedTotalBits));
          const frameBytes = bitsToBytes(dataBits).slice(0, totalFrameBytes);
          const bodyEnd = LIVE_HEADER_BYTES + this.expectedHeader!.payloadLength;
          const payload = frameBytes.slice(LIVE_HEADER_BYTES, bodyEnd);
          const rxCrc = (frameBytes[bodyEnd] << 8) | frameBytes[bodyEnd + 1];
          const calcCrc = crc16Ccitt(frameBytes.slice(0, bodyEnd));

          const packet: LiveDecodedPacket = {
            meta: this.expectedHeader!,
            payload,
            rawFrameBytes: frameBytes,
            crcValid: rxCrc === calcCrc && frameBytes[0] === PACKET_SYNC,
            fecCorrectedBits: correctedCount,
            peakCorr: this.peakCorr,
            tiltDb: this.tiltDb,
            snr0Db: this.snr0Db,
            snr1Db: this.snr1Db,
            receivedAtMs: Date.now(),
          };
          this.onEvent({ type: 'packet', packet });

          const endIdx = this.bodyStartOffset + this.expectedTotalBits * this.symSamples;
          this.buf = this.buf.slice(Math.min(this.buf.length, endIdx));
          this.state = 'idle';
          this.expectedHeader = null;
          this.capturedBits = [];
          this.cooldownSamples = Math.floor(this.sampleRate * 0.14);
          return;
        }
      }
    }
  }
}
