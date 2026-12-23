/**
 * Real Web Audio API acoustic transmitter and live microphone spectrum capture.
 * Allows playing genuine near-ultrasonic (16.8–19.8 kHz) or audible debug tones
 * through speakers and inspecting real ambient microphone energy.
 */

import {
  BAND_CONFIGS,
  generateChirpPreamble,
  modulateBits,
  type BandPreset,
  type ModulationScheme,
} from './dsp';
import {
  LIVE_BANDS,
  LiveAcousticReceiver,
  synthesizeLiveAudio,
  type LiveBandId,
  type LiveBandSpec,
  type LiveReceiverEvent,
} from './liveModem';

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext {
  const Ctx =
    window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new Ctx({ sampleRate: 48000 });
  }
  return sharedAudioCtx;
}

export interface LiveTransmitHandle {
  durationSec: number;
  actualSampleRate: number;
  stop: () => void;
}

export async function playAcousticPacket(
  txBits: number[],
  band: BandPreset,
  modulation: ModulationScheme,
  symbolDurationMs: number,
  volume = 0.65
): Promise<LiveTransmitHandle> {
  const ctx = getAudioContext();
  if (ctx.state === 'suspended') {
    await ctx.resume();
  }

  const sr = ctx.sampleRate;
  const cfg = BAND_CONFIGS[band];
  const preamble = generateChirpPreamble(sr, 60, cfg.chirpStartHz, cfg.chirpEndHz);
  const gapSamples = Math.floor(sr * 0.025);
  const body = modulateBits(txBits, band, modulation, sr, symbolDurationMs);
  const totalSamples = preamble.length + gapSamples + body.length;

  const buffer = ctx.createBuffer(1, totalSamples, sr);
  const channelData = buffer.getChannelData(0);
  for (let i = 0; i < preamble.length; i++) channelData[i] = preamble[i] * volume;
  for (let i = 0; i < body.length; i++) channelData[preamble.length + gapSamples + i] = body[i] * volume;

  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(ctx.destination);
  source.start();

  return {
    durationSec: totalSamples / sr,
    actualSampleRate: sr,
    stop: () => {
      try {
        source.stop();
      } catch {
        // already stopped
      }
    },
  };
}

export interface MicMonitorHandle {
  sampleRate: number;
  getSpectrum: () => Uint8Array;
  getPeakFrequencyHz: () => { freqHz: number; dbNorm: number };
  stop: () => void;
}

export async function startMicMonitor(): Promise<MicMonitorHandle> {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('Microphone capture is not supported in this browser.');
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
  });

  const ctx = getAudioContext();
  if (ctx.state === 'suspended') {
    await ctx.resume();
  }

  const src = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  analyser.smoothingTimeConstant = 0.55;
  src.connect(analyser);

  const freqBins = new Uint8Array(analyser.frequencyBinCount);

  return {
    sampleRate: ctx.sampleRate,
    getSpectrum: () => {
      analyser.getByteFrequencyData(freqBins);
      return freqBins;
    },
    getPeakFrequencyHz: () => {
      analyser.getByteFrequencyData(freqBins);
      // Focus search above 1.2 kHz to ignore DC hum and desk rumble
      const startBin = Math.floor((1200 / (ctx.sampleRate / 2)) * freqBins.length);
      let maxVal = 0;
      let maxIdx = startBin;
      for (let i = startBin; i < freqBins.length; i++) {
        if (freqBins[i] > maxVal) {
          maxVal = freqBins[i];
          maxIdx = i;
        }
      }
      const freqHz = (maxIdx / freqBins.length) * (ctx.sampleRate / 2);
      return { freqHz, dbNorm: maxVal / 255 };
    },
    stop: () => {
      stream.getTracks().forEach((t) => t.stop());
      src.disconnect();
    },
  };
}

function resolveLiveSpec(band: LiveBandId | LiveBandSpec): LiveBandSpec {
  return typeof band === 'string' ? LIVE_BANDS[band] : band;
}

/**
 * Plays a pre-encoded live acoustic packet (chirp + guard + BFSK symbols) through the device speaker.
 */
export async function playLiveAcousticPacket(
  channelBits: number[],
  band: LiveBandId | LiveBandSpec,
  volume = 0.85
): Promise<{ durationSec: number; sampleRate: number }> {
  const ctx = getAudioContext();
  if (ctx.state === 'suspended') {
    await ctx.resume();
  }
  const sr = ctx.sampleRate;
  const pcm = synthesizeLiveAudio(channelBits, sr, resolveLiveSpec(band), volume);
  const buffer = ctx.createBuffer(1, pcm.length, sr);
  buffer.getChannelData(0).set(pcm);

  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.connect(ctx.destination);
  src.start();

  return { durationSec: pcm.length / sr, sampleRate: sr };
}

/**
 * Plays a short f0 -> gap -> f1 carrier check pair so users can verify both frequencies
 * reach the receiving phone's microphone via the live dual-carrier bars.
 */
export async function playDiagnosticTonePair(
  band: LiveBandId | LiveBandSpec,
  volume = 0.85
): Promise<{ durationSec: number; sampleRate: number }> {
  const ctx = getAudioContext();
  if (ctx.state === 'suspended') {
    await ctx.resume();
  }
  const sr = ctx.sampleRate;
  const spec = resolveLiveSpec(band);
  const toneSamples = Math.round(sr * 0.7);
  const gapSamples = Math.round(sr * 0.2);
  const total = toneSamples * 2 + gapSamples;
  const pcm = new Float32Array(total);
  const gain = Math.max(0.05, Math.min(1, volume)) * 0.9;
  const ramp = Math.round(sr * 0.03);

  const writeTone = (offset: number, hz: number) => {
    for (let i = 0; i < toneSamples; i++) {
      let env = 1;
      if (i < ramp) env = 0.5 * (1 - Math.cos((Math.PI * i) / ramp));
      else if (i >= toneSamples - ramp) env = 0.5 * (1 - Math.cos((Math.PI * (toneSamples - 1 - i)) / ramp));
      pcm[offset + i] = Math.sin((2 * Math.PI * hz * i) / sr) * env * gain;
    }
  };
  writeTone(0, spec.f0Hz);
  writeTone(toneSamples + gapSamples, spec.f1Hz);

  const buffer = ctx.createBuffer(1, total, sr);
  buffer.getChannelData(0).set(pcm);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.connect(ctx.destination);
  src.start();
  return { durationSec: total / sr, sampleRate: sr };
}

export interface LiveRxHandle {
  sampleRate: number;
  setPaused: (paused: boolean) => void;
  stop: () => void;
}

/**
 * Opens the raw unprocessed microphone stream and feeds PCM chunks continuously into LiveAcousticReceiver.
 */
export async function startLiveAcousticReceiver(
  band: LiveBandId | LiveBandSpec,
  onEvent: (ev: LiveReceiverEvent) => void
): Promise<LiveRxHandle> {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('Microphone access is not available in this browser (HTTPS required on phones).');
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
  });

  const ctx = getAudioContext();
  if (ctx.state === 'suspended') {
    await ctx.resume();
  }

  const sr = ctx.sampleRate;
  const receiver = new LiveAcousticReceiver(sr, resolveLiveSpec(band), onEvent, 0.3);
  const source = ctx.createMediaStreamSource(stream);
  // ScriptProcessorNode works reliably across Android Chrome, Desktop Chrome, and iOS Safari
  const processor = ctx.createScriptProcessor(4096, 1, 1);
  const silentGain = ctx.createGain();
  silentGain.gain.value = 0;

  let paused = false;
  processor.onaudioprocess = (ev) => {
    if (paused) return;
    const input = ev.inputBuffer.getChannelData(0);
    // Copy buffer so Web Audio reuse never corrupts queued DSP frames
    receiver.pushSamples(new Float32Array(input));
  };

  source.connect(processor);
  processor.connect(silentGain);
  silentGain.connect(ctx.destination);

  return {
    sampleRate: sr,
    setPaused: (p: boolean) => {
      paused = p;
      if (p) receiver.reset();
    },
    stop: () => {
      paused = true;
      processor.onaudioprocess = null;
      source.disconnect();
      processor.disconnect();
      silentGain.disconnect();
      stream.getTracks().forEach((t) => t.stop());
    },
  };
}

