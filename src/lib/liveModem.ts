/**
 * Real device-to-device acoustic modem (TX + streaming RX receiver + multi-hop relay framing).
 * Designed for genuine over-the-air smartphone/laptop speaker-to-microphone communication
 * using normalized linear chirp cross-correlation, Hann-windowed Goertzel BFSK demodulation,
 * Hamming(7,4) FEC, and CRC-16-CCITT packet verification.
 */

import {
  bitsToBytes,
  bytesToBits,
  crc16Ccitt,
  hamming74DecodeBits,
  hamming74EncodeBits,
  PACKET_SYNC,
} from './protocol';

export type LiveBandId = 'audible' | 'low_ultra' | 'near_ultra';

export interface LiveBandSpec {
  id: LiveBandId;
  label: string;
  shortLabel: string;
  chirpStartHz: number;
  chirpEndHz: number;
  chirpMs: number;
  guardMs: number;
  f0Hz: number;
  f1Hz: number;
  symbolMs: number;
  description: string;
}

export const LIVE_BANDS: Record<LiveBandId, LiveBandSpec> = {
  audible: {
    id: 'audible',
    label: 'Audible (2.0–3.2 kHz · Most Reliable)',
    shortLabel: '2.0–3.2 kHz',
    chirpStartHz: 1500,
    chirpEndHz: 3700,
    chirpMs: 120,
    guardMs: 36,
    f0Hz: 2100,
    f1Hz: 3100,
    symbolMs: 42,
    description: 'Strongest range on every phone speaker and mic (best for first two-phone test).',
  },
  low_ultra: {
    id: 'low_ultra',
    label: 'Lower Ultrasonic (16.8–17.9 kHz)',
    shortLabel: '16.8–17.9 kHz',
    chirpStartHz: 16200,
    chirpEndHz: 18400,
    chirpMs: 130,
    guardMs: 36,
    f0Hz: 16800,
    f1Hz: 17900,
    symbolMs: 48,
    description: 'Mostly inaudible on mid/flagship smartphones; keep volume at 75–90%.',
  },
  near_ultra: {
    id: 'near_ultra',
    label: 'Near-Ultrasonic (18.2–19.3 kHz)',
    shortLabel: '18.2–19.3 kHz',
    chirpStartHz: 17600,
    chirpEndHz: 19800,
    chirpMs: 140,
    guardMs: 36,
    f0Hz: 18200,
    f1Hz: 19300,
    symbolMs: 55,
    description: 'Inaudible to most adults; shorter range due to built-in speaker roll-off.',
  },
};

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
  receivedAtMs: number;
}

/**
 * Generates a Hann-windowed linear chirp preamble for robust time synchronization.
 */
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

/**
 * Encodes header + payload + CRC-16 into Hamming(7,4) channel bits for over-the-air TX.
 */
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

/**
 * Synthesizes a complete over-the-air PCM audio buffer:
 * [Lead-in silence] + [Chirp Preamble] + [Guard] + [BFSK Symbols] + [Tail silence]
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
  const symSamples = Math.max(32, Math.round((sampleRate * spec.symbolMs) / 1000));
  const tailSamples = Math.round(sampleRate * 0.05);
  const rampSamples = Math.max(8, Math.floor(symSamples * 0.14));

  const total = leadSamples + chirp.length + guardSamples + channelBits.length * symSamples + tailSamples;
  const out = new Float32Array(total);
  const gain = Math.max(0.05, Math.min(1.0, volume));

  for (let i = 0; i < chirp.length; i++) {
    out[leadSamples + i] = chirp[i] * gain * 0.92;
  }

  let cursor = leadSamples + chirp.length + guardSamples;
  for (let b = 0; b < channelBits.length; b++) {
    const freq = channelBits[b] === 1 ? spec.f1Hz : spec.f0Hz;
    for (let i = 0; i < symSamples; i++) {
      let env = 1;
      if (i < rampSamples) env = 0.5 * (1 - Math.cos((Math.PI * i) / rampSamples));
      else if (i >= symSamples - rampSamples) env = 0.5 * (1 - Math.cos((Math.PI * (symSamples - 1 - i)) / rampSamples));
      out[cursor + i] = Math.sin((2 * Math.PI * freq * i) / sampleRate) * env * gain * 0.92;
    }
    cursor += symSamples;
  }

  return out;
}

/**
 * Exact-frequency (non-rounded k) Hann-windowed Goertzel power detector.
 * Resilient to slight clock mismatch between sender and receiver smartphones.
 */
function exactGoertzelPower(samples: Float32Array, start: number, len: number, freqHz: number, sampleRate: number): number {
  const omega = (2 * Math.PI * freqHz) / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let q1 = 0;
  let q2 = 0;
  const denom = Math.max(1, len - 1);
  // Ignore outer 10% guard edges to reduce multipath smear from adjacent symbol
  const edge = Math.floor(len * 0.08);
  const s0 = start + edge;
  const s1 = start + len - edge;
  const activeLen = Math.max(1, s1 - s0);

  for (let i = s0; i < s1; i++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * (i - s0)) / Math.max(1, activeLen - 1)));
    const x = samples[i] * w;
    const q0 = coeff * q1 - q2 + x;
    q2 = q1;
    q1 = q0;
  }
  const real = q1 - q2 * Math.cos(omega);
  const imag = q2 * Math.sin(omega);
  return (real * real + imag * imag) / (denom * denom);
}

/**
 * Streaming acoustic receiver state machine:
 *   idle -> chirp_refine -> rx_header -> rx_body -> (emits decoded packet) -> idle
 */
export interface LiveReceiverEvent {
  type: 'level' | 'sync_locked' | 'header_progress' | 'header_rejected' | 'packet';
  rmsLevel?: number;
  corrScore?: number;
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
  private readonly symSamples: number;

  // Persistent 2nd-order Butterworth high-pass filter state (kills speech & rumble <14 kHz for ultrasound)
  private hpB0 = 1;
  private hpB1 = 0;
  private hpB2 = 0;
  private hpA1 = 0;
  private hpA2 = 0;
  private hpZ1 = 0;
  private hpZ2 = 0;

  private buf: Float32Array = new Float32Array(0);
  private state: 'idle' | 'rx_header' | 'rx_body' = 'idle';
  private peakCorr = 0;
  private cooldownSamples = 0;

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
    corrThreshold = 0.22
  ) {
    this.sampleRate = sampleRate;
    this.spec = spec;
    this.onEvent = onEvent;
    this.corrThreshold = corrThreshold;
    this.guardSamples = Math.round((sampleRate * spec.guardMs) / 1000);
    this.symSamples = Math.max(32, Math.round((sampleRate * spec.symbolMs) / 1000));
    this.downsampleStep = sampleRate >= 40000 ? 4 : 2;

    // Build quadrature (sin & cos) chirp templates for phase-invariant envelope lock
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

    // Configure 2nd-order Butterworth high-pass filter
    const fc = spec.id === 'audible' ? 900 : Math.max(12000, spec.chirpStartHz - 1800);
    const w0 = (2 * Math.PI * fc) / sampleRate;
    const cosW0 = Math.cos(w0);
    const alpha = Math.sin(w0) / Math.SQRT2;
    const a0 = 1 + alpha;
    this.hpB0 = ((1 + cosW0) / 2) / a0;
    this.hpB1 = -(1 + cosW0) / a0;
    this.hpB2 = ((1 + cosW0) / 2) / a0;
    this.hpA1 = (-2 * cosW0) / a0;
    this.hpA2 = (1 - alpha) / a0;
  }

  public reset(): void {
    this.buf = new Float32Array(0);
    this.state = 'idle';
    this.expectedHeader = null;
    this.capturedBits = [];
    this.bodyStartOffset = 0;
    this.cooldownSamples = 0;
    this.hpZ1 = 0;
    this.hpZ2 = 0;
  }

  private preFilter(input: Float32Array): Float32Array {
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

  /**
   * Phase-invariant normalized quadrature cross-correlation score in [0, 1].
   */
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
    // Scale by sqrt(2) because signal energy divides across I/Q
    return Math.min(1, Math.hypot(dotI, dotQ) / Math.sqrt(sigE * this.chirpEnergy));
  }

  private demodSingleBit(startIdx: number): number {
    const p0 = exactGoertzelPower(this.buf, startIdx, this.symSamples, this.spec.f0Hz, this.sampleRate);
    const p1 = exactGoertzelPower(this.buf, startIdx, this.symSamples, this.spec.f1Hz, this.sampleRate);
    return p1 >= p0 ? 1 : 0;
  }

  public pushSamples(rawChunk: Float32Array): void {
    const chunk = this.preFilter(rawChunk);

    let sq = 0;
    for (let i = 0; i < chunk.length; i++) sq += chunk[i] * chunk[i];
    const rms = Math.sqrt(sq / Math.max(1, chunk.length));
    this.onEvent({ type: 'level', rmsLevel: Math.min(1, rms * 6) });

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
      // Coarse step of ~0.25 ms never skips the quadrature chirp envelope lobe (width ~0.45–0.9 ms)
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
        this.bodyStartOffset = fineBest + cLen + this.guardSamples;
        this.capturedBits = [];
        this.expectedHeader = null;
        this.expectedTotalBits = LIVE_HEADER_CHANNEL_BITS;
        this.state = 'rx_header';
        this.onEvent({ type: 'sync_locked', corrScore: fineScore });
      } else {
        const keep = cLen + searchMargin;
        if (this.buf.length > keep) {
          this.buf = this.buf.slice(this.buf.length - keep);
        }
        return;
      }
    }

    // Consume available symbol windows
    while (this.state === 'rx_header' || this.state === 'rx_body') {
      const nextBitStart = this.bodyStartOffset + this.capturedBits.length * this.symSamples;
      if (this.buf.length < nextBitStart + this.symSamples) break;

      const bit = this.demodSingleBit(nextBitStart);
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
            this.onEvent({
              type: 'header_rejected',
              reason: syncOk
                ? `Invalid length (${payloadLen} B)`
                : `Sync mismatch (0x${(hdrBytes[0] ?? 0).toString(16).toUpperCase()})`,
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
          const totalFrameBytes = LIVE_HEADER_BYTES + payloadLen + 2; // + CRC16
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
            receivedAtMs: Date.now(),
          };
          this.onEvent({ type: 'packet', packet });

          // Reset to idle with short guard cooldown so speaker reverb doesn't re-trigger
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
