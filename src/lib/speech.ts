/**
 * Client-side Speech-to-Text (Mic + MP3/WAV via lazy-loaded Whisper WASM)
 * and Text-to-Speech (Web Speech Synthesis) helpers for SonarLink Live Link.
 * Zero backend servers or API keys required.
 */

import { utf8ToBytes } from './protocol';

export interface FittedTextResult {
  text: string;
  truncated: boolean;
  byteLength: number;
}

/**
 * Normalizes whitespace and truncates text cleanly to fit within the UTF-8 byte budget
 * of a single ultrasonic packet without splitting multi-byte characters or mid-word unnecessarily.
 */
export function fitTextToAcousticBytes(rawText: string, maxBytes: number): FittedTextResult {
  const cleaned = rawText.replace(/\s+/g, ' ').trim();
  if (!cleaned || maxBytes <= 0) {
    return { text: '', truncated: cleaned.length > 0, byteLength: 0 };
  }

  const fullBytes = utf8ToBytes(cleaned).length;
  if (fullBytes <= maxBytes) {
    return { text: cleaned, truncated: false, byteLength: fullBytes };
  }

  let acc = '';
  let accBytes = 0;
  let lastSpaceIdx = -1;
  let nextChar: string | null = null;

  for (const ch of cleaned) {
    const chBytes = utf8ToBytes(ch).length;
    if (accBytes + chBytes > maxBytes) {
      nextChar = ch;
      break;
    }
    if (ch === ' ') lastSpaceIdx = acc.length;
    acc += ch;
    accBytes += chBytes;
  }

  // Only roll back to the previous space if truncation landed inside a word
  const cutMidWord = nextChar !== null && nextChar !== ' ' && !acc.endsWith(' ');
  if (cutMidWord && lastSpaceIdx >= Math.floor(acc.length * 0.6)) {
    acc = acc.slice(0, lastSpaceIdx).trimEnd();
  } else {
    acc = acc.trimEnd();
  }

  return {
    text: acc,
    truncated: true,
    byteLength: utf8ToBytes(acc).length,
  };
}

/**
 * Downmixes a multi-channel PCM array to mono Float32Array.
 */
export function downmixToMono(channels: Float32Array[]): Float32Array {
  if (channels.length === 0) return new Float32Array(0);
  if (channels.length === 1) return channels[0];
  const len = channels[0].length;
  const out = new Float32Array(len);
  const inv = 1 / channels.length;
  for (let i = 0; i < len; i++) {
    let sum = 0;
    for (let c = 0; c < channels.length; c++) {
      sum += channels[c][i] ?? 0;
    }
    out[i] = sum * inv;
  }
  return out;
}

/**
 * Pure linear resampler to 16 kHz (fallback/testable helper).
 */
export function linearResample(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate || input.length === 0) return input;
  const ratio = fromRate / toRate;
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = input[idx] ?? 0;
    const s1 = input[Math.min(input.length - 1, idx + 1)] ?? s0;
    out[i] = s0 + (s1 - s0) * frac;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Microphone Speech-to-Text (Web Speech API)
// ---------------------------------------------------------------------------

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  readonly resultIndex: number;
  readonly results: {
    readonly length: number;
    readonly [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike {
  readonly error: string;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function isMicDictationSupported(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

export interface DictationHandle {
  stop: () => void;
}

export function startMicDictation(callbacks: {
  lang?: string;
  onTranscript: (text: string, isFinal: boolean) => void;
  onError: (message: string) => void;
  onEnd: () => void;
}): DictationHandle {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) {
    callbacks.onError('Live voice dictation is not supported in this browser. Try Chrome/Edge or upload an MP3/WAV.');
    callbacks.onEnd();
    return { stop: () => {} };
  }

  const rec = new Ctor();
  rec.continuous = false;
  rec.interimResults = true;
  rec.lang = callbacks.lang ?? 'en-US';

  rec.onresult = (ev) => {
    let combined = '';
    let hasFinal = false;
    for (let i = 0; i < ev.results.length; i++) {
      const res = ev.results[i];
      combined += res[0]?.transcript ?? '';
      if (res.isFinal) hasFinal = true;
    }
    callbacks.onTranscript(combined.trim(), hasFinal);
  };

  rec.onerror = (ev) => {
    const code = ev.error;
    if (code === 'no-speech') {
      callbacks.onError('No speech detected. Speak clearly near the microphone and try again.');
    } else if (code === 'not-allowed' || code === 'service-not-allowed') {
      callbacks.onError('Microphone permission denied for speech recognition.');
    } else if (code === 'network') {
      callbacks.onError('Browser speech recognition needs internet or an offline OS language pack. You can also type or upload an MP3/WAV.');
    } else {
      callbacks.onError(`Voice dictation failed (${code}).`);
    }
  };

  rec.onend = () => {
    callbacks.onEnd();
  };

  try {
    rec.start();
  } catch (err) {
    callbacks.onError(err instanceof Error ? err.message : 'Could not start voice dictation.');
    callbacks.onEnd();
  }

  return {
    stop: () => {
      try {
        rec.stop();
      } catch {
        // ignore if already stopped
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Uploaded Audio File (MP3/WAV/M4A/OGG) -> Local Whisper WASM Speech-to-Text
// ---------------------------------------------------------------------------

type AsrCallable = (
  audio: Float32Array,
  options?: { return_timestamps?: boolean }
) => Promise<{ text?: string } | Array<{ text?: string }>>;

let cachedTranscriber: AsrCallable | null = null;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const MAX_TRANSCRIBE_SECONDS = 25;
const WHISPER_MODEL_ID = 'onnx-community/whisper-tiny.en';

async function decodeFileTo16kMono(file: File): Promise<{ pcm: Float32Array; durationSec: number }> {
  const Ctx =
    window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const arrayBuf = await file.arrayBuffer();
  const ctx = new Ctx();
  try {
    const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
    const durationSec = Math.min(decoded.duration, MAX_TRANSCRIBE_SECONDS);
    const maxSamples = Math.floor(decoded.sampleRate * durationSec);
    const channels: Float32Array[] = [];
    for (let c = 0; c < decoded.numberOfChannels; c++) {
      channels.push(decoded.getChannelData(c).slice(0, maxSamples));
    }
    const mono = downmixToMono(channels);

    if (typeof OfflineAudioContext !== 'undefined' && decoded.sampleRate !== 16000) {
      const targetLen = Math.max(1, Math.ceil(durationSec * 16000));
      const offline = new OfflineAudioContext(1, targetLen, 16000);
      const srcBuf = offline.createBuffer(1, mono.length, decoded.sampleRate);
      srcBuf.getChannelData(0).set(mono);
      const src = offline.createBufferSource();
      src.buffer = srcBuf;
      src.connect(offline.destination);
      src.start();
      const rendered = await offline.startRendering();
      return { pcm: new Float32Array(rendered.getChannelData(0)), durationSec };
    }

    return { pcm: linearResample(mono, decoded.sampleRate, 16000), durationSec };
  } finally {
    void ctx.close();
  }
}

export interface FileTranscribeProgress {
  stage: 'decoding' | 'loading_model' | 'transcribing';
  label: string;
  percent?: number;
}

/**
 * Transcribes an uploaded audio file (MP3, WAV, M4A, OGG, WebM) locally in the browser
 * using a lazy-loaded quantized Whisper-tiny model cached in browser storage after first run.
 */
export async function transcribeAudioFile(
  file: File,
  onProgress?: (progress: FileTranscribeProgress) => void
): Promise<{ text: string; durationSec: number }> {
  if (file.size === 0) {
    throw new Error('Selected audio file is empty.');
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error('Audio file is too large (max 25 MB). Trim it to a short voice clip.');
  }

  onProgress?.({ stage: 'decoding', label: `Decoding ${file.name}...` });
  const { pcm, durationSec } = await decodeFileTo16kMono(file);
  if (pcm.length < 1600) {
    throw new Error('Audio clip is too short to transcribe.');
  }

  if (!cachedTranscriber) {
    onProgress?.({
      stage: 'loading_model',
      label: 'Loading on-device Whisper speech model (cached after first download)...',
      percent: 0,
    });
    const transformers = await import('@huggingface/transformers');
    transformers.env.allowLocalModels = false;
    transformers.env.useBrowserCache = true;

    const pipe = await transformers.pipeline('automatic-speech-recognition', WHISPER_MODEL_ID, {
      dtype: 'q8',
      device: 'wasm',
      progress_callback: (info: { status?: string; progress?: number; file?: string }) => {
        if (info.status === 'progress' && typeof info.progress === 'number') {
          onProgress?.({
            stage: 'loading_model',
            label: `Downloading speech model (${Math.round(info.progress)}%)...`,
            percent: Math.round(info.progress),
          });
        }
      },
    });
    cachedTranscriber = pipe as unknown as AsrCallable;
  }

  onProgress?.({ stage: 'transcribing', label: 'Transcribing audio locally...' });
  const output = await cachedTranscriber(pcm, { return_timestamps: false });
  const rawText = Array.isArray(output) ? output[0]?.text ?? '' : output?.text ?? '';
  const text = rawText.replace(/\s+/g, ' ').trim();
  if (!text) {
    throw new Error('No clear speech detected in this audio clip.');
  }
  return { text, durationSec };
}

// ---------------------------------------------------------------------------
// Text-to-Speech Playback (Web Speech Synthesis)
// ---------------------------------------------------------------------------

export function isTtsSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
}

export function stopSpeaking(): void {
  if (!isTtsSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // ignore browser quirks
  }
}

/**
 * Reads received text aloud using the device's built-in speech synthesizer.
 * Resolves reliably even if a mobile browser skips the `onend` event.
 */
export function speakText(text: string, options?: { rate?: number; lang?: string }): Promise<void> {
  return new Promise((resolve) => {
    const clean = text.trim();
    if (!clean || !isTtsSupported()) {
      resolve();
      return;
    }

    stopSpeaking();
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(fallbackTimer);
      resolve();
    };

    const maxWaitMs = Math.max(3000, Math.min(20000, clean.length * 160 + 2500));
    const fallbackTimer = window.setTimeout(finish, maxWaitMs);

    try {
      const utter = new SpeechSynthesisUtterance(clean);
      utter.rate = options?.rate ?? 0.98;
      if (options?.lang) utter.lang = options.lang;
      utter.onend = finish;
      utter.onerror = finish;
      window.speechSynthesis.speak(utter);
    } catch {
      finish();
    }
  });
}
