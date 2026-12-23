import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Lock, Mic, MicOff, Repeat, Send, ShieldCheck, Square, Trash2, Upload, Volume2 } from 'lucide-react';
import {
  buildCustomLiveBand,
  CUSTOM_MAX_HZ,
  CUSTOM_MIN_HZ,
  encodeLiveFrame,
  estimateLiveDurationSec,
  formatFreqLabel,
  LIVE_BANDS,
  LIVE_MAX_PAYLOAD_BYTES,
  LIVE_PROTOCOL_VERSION,
  type LiveBandId,
  type LiveDecodedPacket,
} from '../lib/liveModem';
import {
  playDiagnosticTonePair,
  playLiveAcousticPacket,
  startLiveAcousticReceiver,
  type LiveRxHandle,
} from '../lib/audioEngine';
import { decryptAesGcm, encryptAesGcm } from '../lib/crypto';
import { bytesToHex, bytesToUtf8, utf8ToBytes } from '../lib/protocol';
import {
  fitTextToAcousticBytes,
  isMicDictationSupported,
  isTtsSupported,
  speakText,
  startMicDictation,
  stopSpeaking,
  transcribeAudioFile,
  type DictationHandle,
} from '../lib/speech';
import { PWAInstallControl } from './PWAInstallBanner';

interface LiveMessageEntry {
  id: string;
  direction: 'sent' | 'received' | 'relayed' | 'rejected';
  time: string;
  fromNode: string;
  toNode: string;
  ttl: number;
  encrypted: boolean;
  text: string;
  meta: string;
}

const NODE_OPTIONS = [
  { id: 1, name: 'Phone A' },
  { id: 2, name: 'Phone B' },
  { id: 3, name: 'Phone C' },
  { id: 4, name: 'Phone D' },
];

const AUTO_SPEAK_KEY = 'sonarlink_autospeak_v1';
const CUSTOM_FREQ_KEY = 'sonarlink_custom_freq_v1';

const loadSavedCustomFreqs = (): { f0: number; f1: number } => {
  try {
    const raw = localStorage.getItem(CUSTOM_FREQ_KEY);
    if (!raw) return { f0: 4000, f1: 5200 };
    const parsed = JSON.parse(raw) as { f0?: number; f1?: number };
    return {
      f0: typeof parsed.f0 === 'number' && Number.isFinite(parsed.f0) ? parsed.f0 : 4000,
      f1: typeof parsed.f1 === 'number' && Number.isFinite(parsed.f1) ? parsed.f1 : 5200,
    };
  } catch {
    return { f0: 4000, f1: 5200 };
  }
};

const nodeLabel = (id: number) => NODE_OPTIONS.find((n) => n.id === id)?.name ?? `Node ${id}`;

export function LiveLinkView() {
  const [myNodeId, setMyNodeId] = useState(1);
  const [dstNodeId, setDstNodeId] = useState(2);
  const [bandId, setBandId] = useState<LiveBandId>('audible');
  const [customF0Hz, setCustomF0Hz] = useState<number>(() => loadSavedCustomFreqs().f0);
  const [customF1Hz, setCustomF1Hz] = useState<number>(() => loadSavedCustomFreqs().f1);
  const [message, setMessage] = useState('Hello offline!');
  const [encrypted, setEncrypted] = useState(false);
  const [passphrase, setPassphrase] = useState('sonar-key-2026');
  const [autoRelay, setAutoRelay] = useState(true);
  const [autoSpeak, setAutoSpeak] = useState<boolean>(() => {
    try {
      return localStorage.getItem(AUTO_SPEAK_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [ttl, setTtl] = useState(3);
  const [volume, setVolume] = useState(0.85);

  const [dictating, setDictating] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [transcribeStatus, setTranscribeStatus] = useState<string | null>(null);
  const [transcribePercent, setTranscribePercent] = useState<number | null>(null);
  const [speechNotice, setSpeechNotice] = useState<string | null>(null);
  const [speakingId, setSpeakingId] = useState<string | null>(null);

  const [listening, setListening] = useState(false);
  const [sending, setSending] = useState(false);
  const [testingTone, setTestingTone] = useState(false);
  const [sampleRate, setSampleRate] = useState(48000);
  const [micLevel, setMicLevel] = useState(0);
  const [f0Level, setF0Level] = useState(0);
  const [f1Level, setF1Level] = useState(0);
  const [lastDiag, setLastDiag] = useState<{
    corr: number;
    snr0Db: number;
    snr1Db: number;
    tiltDb: number;
  } | null>(null);
  const [rxProgress, setRxProgress] = useState<number | null>(null);
  const [rxStatus, setRxStatus] = useState('Tap "Start Listening" on the receiving phone before sending.');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [seqCounter, setSeqCounter] = useState(1);
  const [history, setHistory] = useState<LiveMessageEntry[]>([]);

  const activeSpec =
    bandId === 'custom' ? buildCustomLiveBand(customF0Hz, customF1Hz, sampleRate) : LIVE_BANDS[bandId];

  const rxHandleRef = useRef<LiveRxHandle | null>(null);
  const dictationRef = useRef<DictationHandle | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const seenPacketsRef = useRef<Set<string>>(new Set());
  const stateRef = useRef({ myNodeId, passphrase, autoRelay, autoSpeak, activeSpec, volume });

  useEffect(() => {
    stateRef.current = { myNodeId, passphrase, autoRelay, autoSpeak, activeSpec, volume };
  }, [myNodeId, passphrase, autoRelay, autoSpeak, activeSpec, volume]);

  useEffect(() => {
    try {
      localStorage.setItem(AUTO_SPEAK_KEY, String(autoSpeak));
    } catch {
      // ignore storage errors
    }
  }, [autoSpeak]);

  useEffect(() => {
    try {
      localStorage.setItem(CUSTOM_FREQ_KEY, JSON.stringify({ f0: customF0Hz, f1: customF1Hz }));
    } catch {
      // ignore storage errors
    }
  }, [customF0Hz, customF1Hz]);

  useEffect(() => {
    return () => {
      dictationRef.current?.stop();
      stopSpeaking();
      rxHandleRef.current?.stop();
    };
  }, []);

  const speakReceivedMessage = async (entryId: string, text: string) => {
    if (!isTtsSupported()) {
      setErrorMsg('Text-to-Speech is not available in this browser.');
      return;
    }
    if (speakingId === entryId) {
      stopSpeaking();
      setSpeakingId(null);
      rxHandleRef.current?.setPaused(false);
      return;
    }
    setSpeakingId(entryId);
    rxHandleRef.current?.setPaused(true);
    try {
      await speakText(text);
    } finally {
      setSpeakingId((cur) => (cur === entryId ? null : cur));
      window.setTimeout(() => {
        rxHandleRef.current?.setPaused(false);
      }, 250);
    }
  };

  const appendEntry = (entry: LiveMessageEntry) => {
    setHistory((prev) => [entry, ...prev].slice(0, 40));
  };

  const handleDecodedPacket = async (pkt: LiveDecodedPacket) => {
    const time = new Date().toLocaleTimeString([], { hour12: false });
    const { myNodeId: selfId, passphrase: key, autoRelay: relayOn, activeSpec: relaySpec, volume: vol } = stateRef.current;
    setRxProgress(null);

    if (!pkt.crcValid) {
      const hexPreview = bytesToHex(pkt.rawFrameBytes.slice(0, 10));
      setLastDiag({
        corr: pkt.peakCorr,
        snr0Db: pkt.snr0Db,
        snr1Db: pkt.snr1Db,
        tiltDb: pkt.tiltDb,
      });
      setRxStatus(
        `Packet rejected (CRC-16 mismatch · corr ${pkt.peakCorr.toFixed(2)} · f0 ${pkt.snr0Db.toFixed(0)} / f1 ${pkt.snr1Db.toFixed(0)} dB · tilt ${pkt.tiltDb.toFixed(1)} dB). Try Lower Ultrasonic or Audible and confirm both devices show ${LIVE_PROTOCOL_VERSION}.`
      );
      appendEntry({
        id: `${Date.now()}-bad`,
        direction: 'rejected',
        time,
        fromNode: nodeLabel(pkt.meta.srcId),
        toNode: nodeLabel(pkt.meta.dstId),
        ttl: pkt.meta.ttl,
        encrypted: pkt.meta.encrypted,
        text: `Corrupted acoustic frame dropped (CRC-16 failed · hdr ${hexPreview})`,
        meta: `Corr ${pkt.peakCorr.toFixed(2)} · f0 ${pkt.snr0Db.toFixed(0)} / f1 ${pkt.snr1Db.toFixed(0)} dB · Tilt ${pkt.tiltDb.toFixed(1)} dB · Hamming fixed ${pkt.fecCorrectedBits} bits`,
      });
      return;
    }

    const dedupeKey = `${pkt.meta.srcId}:${pkt.meta.seq}`;
    if (seenPacketsRef.current.has(dedupeKey)) {
      setRxStatus(`Ignored duplicate packet #${pkt.meta.seq} from ${nodeLabel(pkt.meta.srcId)}.`);
      return;
    }
    seenPacketsRef.current.add(dedupeKey);

    const isForMe = pkt.meta.dstId === selfId || pkt.meta.dstId === 0;
    const shouldRelay = !isForMe && relayOn && pkt.meta.ttl > 0;

    if (shouldRelay) {
      const nextTtl = pkt.meta.ttl - 1;
      const cipherPreview = bytesToHex(pkt.payload.slice(0, 12));
      setRxStatus(`Relaying packet #${pkt.meta.seq} blindly (${nodeLabel(pkt.meta.srcId)} → ${nodeLabel(pkt.meta.dstId)})...`);
      appendEntry({
        id: `${Date.now()}-relay`,
        direction: 'relayed',
        time,
        fromNode: nodeLabel(pkt.meta.srcId),
        toNode: nodeLabel(pkt.meta.dstId),
        ttl: nextTtl,
        encrypted: pkt.meta.encrypted,
        text: pkt.meta.encrypted ? `Blind relay ciphertext: ${cipherPreview}…` : bytesToUtf8(pkt.payload),
        meta: `Forwarded w/ TTL ${nextTtl} · Hamming fixed ${pkt.fecCorrectedBits}`,
      });

      // Half-duplex backoff before re-transmitting through this device's speaker
      setTimeout(() => {
        void (async () => {
          try {
            rxHandleRef.current?.setPaused(true);
            const { channelBits } = encodeLiveFrame({
              srcId: pkt.meta.srcId,
              dstId: pkt.meta.dstId,
              seq: pkt.meta.seq,
              ttl: nextTtl,
              encrypted: pkt.meta.encrypted,
              payload: pkt.payload,
            });
            const played = await playLiveAcousticPacket(channelBits, relaySpec, vol);
            setTimeout(() => {
              rxHandleRef.current?.setPaused(false);
              setRxStatus(`Relay finished forwarding #${pkt.meta.seq}. Listening again.`);
            }, Math.ceil(played.durationSec * 1000) + 180);
          } catch {
            rxHandleRef.current?.setPaused(false);
          }
        })();
      }, 450);
      return;
    }

    // Destination node (or broadcast): decrypt if AES-256-GCM enabled
    let finalText = '';
    if (pkt.meta.encrypted) {
      const dec = await decryptAesGcm(pkt.payload, key);
      if (!dec.ok) {
        setRxStatus(`Received encrypted packet #${pkt.meta.seq}, but decryption failed (check key).`);
        appendEntry({
          id: `${Date.now()}-keyerr`,
          direction: 'rejected',
          time,
          fromNode: nodeLabel(pkt.meta.srcId),
          toNode: nodeLabel(pkt.meta.dstId),
          ttl: pkt.meta.ttl,
          encrypted: true,
          text: dec.error ?? 'Wrong decryption key',
          meta: `CRC Pass · AES-GCM Auth Failed`,
        });
        return;
      }
      finalText = dec.plaintext;
    } else {
      finalText = bytesToUtf8(pkt.payload);
    }

    setLastDiag({
      corr: pkt.peakCorr,
      snr0Db: pkt.snr0Db,
      snr1Db: pkt.snr1Db,
      tiltDb: pkt.tiltDb,
    });
    setRxStatus(
      `Decoded verified message from ${nodeLabel(pkt.meta.srcId)} (corr ${pkt.peakCorr.toFixed(2)} · f0 ${pkt.snr0Db.toFixed(0)} / f1 ${pkt.snr1Db.toFixed(0)} dB · tilt ${pkt.tiltDb.toFixed(1)} dB).`
    );
    const rxEntryId = `${Date.now()}-rx`;
    appendEntry({
      id: rxEntryId,
      direction: 'received',
      time,
      fromNode: nodeLabel(pkt.meta.srcId),
      toNode: nodeLabel(pkt.meta.dstId),
      ttl: pkt.meta.ttl,
      encrypted: pkt.meta.encrypted,
      text: finalText,
      meta: `CRC-16 Pass · Hamming fixed ${pkt.fecCorrectedBits} · Corr ${pkt.peakCorr.toFixed(2)} · Tilt ${pkt.tiltDb.toFixed(1)} dB`,
    });
    if (stateRef.current.autoSpeak && finalText.trim()) {
      void speakReceivedMessage(rxEntryId, finalText);
    }
  };

  const stopListening = () => {
    rxHandleRef.current?.stop();
    rxHandleRef.current = null;
    setListening(false);
    setMicLevel(0);
    setF0Level(0);
    setF1Level(0);
    setLastDiag(null);
    setRxProgress(null);
    setRxStatus('Microphone listener stopped.');
  };

  const handleToggleListen = async () => {
    setErrorMsg(null);
    if (listening) {
      stopListening();
      return;
    }
    try {
      const handle = await startLiveAcousticReceiver(activeSpec, (ev) => {
        if (ev.type === 'level') {
          if (ev.rmsLevel !== undefined) setMicLevel(ev.rmsLevel);
          if (ev.f0Level !== undefined) setF0Level(ev.f0Level);
          if (ev.f1Level !== undefined) setF1Level(ev.f1Level);
        } else if (ev.type === 'sync_locked') {
          setRxProgress(0.05);
          setRxStatus(`Chirp preamble detected (score ${(ev.corrScore ?? 0).toFixed(2)}). Measuring speaker tilt...`);
        } else if (ev.type === 'calibrated' && ev.tiltDb !== undefined) {
          setLastDiag({
            corr: ev.corrScore ?? 0,
            snr0Db: ev.snr0Db ?? 0,
            snr1Db: ev.snr1Db ?? 0,
            tiltDb: ev.tiltDb,
          });
          setRxStatus(
            `Equalized speaker roll-off (f0 ${(ev.snr0Db ?? 0).toFixed(0)} / f1 ${(ev.snr1Db ?? 0).toFixed(0)} dB · tilt ${ev.tiltDb >= 0 ? '+' : ''}${ev.tiltDb.toFixed(1)} dB). Decoding header...`
          );
        } else if (ev.type === 'header_progress') {
          setRxProgress(ev.progress ?? 0);
        } else if (ev.type === 'header_rejected') {
          setRxProgress(null);
          if (ev.tiltDb !== undefined) {
            setLastDiag({
              corr: ev.corrScore ?? 0,
              snr0Db: ev.snr0Db ?? 0,
              snr1Db: ev.snr1Db ?? 0,
              tiltDb: ev.tiltDb,
            });
          }
          setRxStatus(`Frame ignored: ${ev.reason}`);
        } else if (ev.type === 'packet' && ev.packet) {
          void handleDecodedPacket(ev.packet);
        }
      });
      rxHandleRef.current = handle;
      setSampleRate(handle.sampleRate);
      setListening(true);
      setRxStatus(`Listening on ${activeSpec.shortLabel} at ${(handle.sampleRate / 1000).toFixed(1)} kHz (${LIVE_PROTOCOL_VERSION}).`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to access microphone.');
    }
  };

  const handleTestTone = async () => {
    setErrorMsg(null);
    setTestingTone(true);
    try {
      rxHandleRef.current?.setPaused(true);
      const played = await playDiagnosticTonePair(activeSpec, volume);
      setTimeout(() => {
        rxHandleRef.current?.setPaused(false);
        setTestingTone(false);
      }, Math.ceil(played.durationSec * 1000) + 160);
    } catch (err) {
      rxHandleRef.current?.setPaused(false);
      setTestingTone(false);
      setErrorMsg(err instanceof Error ? err.message : 'Unable to play test tone.');
    }
  };

  // Restart listener cleanly if band or custom frequencies change while active
  useEffect(() => {
    setLastDiag(null);
    setF0Level(0);
    setF1Level(0);
    if (listening) {
      stopListening();
      setRxStatus(`Switched frequency to ${activeSpec.shortLabel}. Tap "Start Listening" to resume.`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bandId, customF0Hz, customF1Hz]);

  const maxTextBytes = encrypted ? LIVE_MAX_PAYLOAD_BYTES - 28 : LIVE_MAX_PAYLOAD_BYTES;

  const applyTranscribedText = (rawText: string, sourceLabel: string) => {
    const fitted = fitTextToAcousticBytes(rawText, maxTextBytes);
    setMessage(fitted.text);
    if (fitted.truncated) {
      setSpeechNotice(
        `${sourceLabel} trimmed to ${fitted.byteLength} B to fit one acoustic burst${encrypted ? ' (AES-GCM uses 28 B overhead)' : ''}. Edit before sending.`
      );
    } else {
      setSpeechNotice(`${sourceLabel} ready (${fitted.byteLength} B). Review and tap Send Over Sound.`);
    }
  };

  const handleToggleDictate = () => {
    setErrorMsg(null);
    setSpeechNotice(null);
    if (dictating) {
      dictationRef.current?.stop();
      setDictating(false);
      rxHandleRef.current?.setPaused(false);
      return;
    }
    if (!isMicDictationSupported()) {
      setErrorMsg('Live mic dictation is not supported in this browser. Try Chrome/Edge or upload an MP3/WAV.');
      return;
    }
    // Pause acoustic receiver briefly so both features don't fight over the phone mic
    rxHandleRef.current?.setPaused(true);
    setDictating(true);
    setSpeechNotice('Listening for speech… speak a short message.');
    dictationRef.current = startMicDictation({
      onTranscript: (text, isFinal) => {
        if (!text) return;
        if (isFinal) {
          applyTranscribedText(text, 'Voice transcript');
        } else {
          setMessage(fitTextToAcousticBytes(text, maxTextBytes).text);
        }
      },
      onError: (msg) => {
        setErrorMsg(msg);
      },
      onEnd: () => {
        dictationRef.current = null;
        setDictating(false);
        rxHandleRef.current?.setPaused(false);
      },
    });
  };

  const handleAudioFileSelected = async (ev: ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    setErrorMsg(null);
    setSpeechNotice(null);
    setTranscribing(true);
    setTranscribePercent(null);
    setTranscribeStatus(`Preparing ${file.name}...`);
    try {
      const { text } = await transcribeAudioFile(file, (prog) => {
        setTranscribeStatus(prog.label);
        setTranscribePercent(prog.percent ?? null);
      });
      applyTranscribedText(text, `Transcript from ${file.name}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to transcribe audio file.');
    } finally {
      setTranscribing(false);
      setTranscribeStatus(null);
      setTranscribePercent(null);
    }
  };

  const handleSend = async () => {
    setErrorMsg(null);
    const trimmed = message.trim();
    if (!trimmed) {
      setErrorMsg('Type a message to transmit.');
      return;
    }
    if (encrypted && passphrase.trim().length < 4) {
      setErrorMsg('Encryption passphrase must be at least 4 characters.');
      return;
    }

    let payloadBytes: Uint8Array;
    if (encrypted) {
      const enc = await encryptAesGcm(trimmed, passphrase);
      payloadBytes = enc.combined;
    } else {
      payloadBytes = utf8ToBytes(trimmed);
    }

    if (payloadBytes.length > LIVE_MAX_PAYLOAD_BYTES) {
      setErrorMsg(`Message too long for one acoustic burst (${payloadBytes.length} / ${LIVE_MAX_PAYLOAD_BYTES} B max${encrypted ? ' including 28 B AES-GCM overhead' : ''}).`);
      return;
    }

    setSending(true);
    const seq = seqCounter;
    setSeqCounter((s) => (s >= 250 ? 1 : s + 1));

    try {
      // Mute local mic while transmitting so device doesn't receive its own speaker
      rxHandleRef.current?.setPaused(true);
      const { channelBits } = encodeLiveFrame({
        srcId: myNodeId,
        dstId: dstNodeId,
        seq,
        ttl,
        encrypted,
        payload: payloadBytes,
      });
      seenPacketsRef.current.add(`${myNodeId}:${seq}`);
      const played = await playLiveAcousticPacket(channelBits, activeSpec, volume);

      appendEntry({
        id: `${Date.now()}-tx`,
        direction: 'sent',
        time: new Date().toLocaleTimeString([], { hour12: false }),
        fromNode: nodeLabel(myNodeId),
        toNode: nodeLabel(dstNodeId),
        ttl,
        encrypted,
        text: trimmed,
        meta: `${played.durationSec.toFixed(1)} s · ${channelBits.length} ch bits · ${activeSpec.shortLabel}`,
      });

      setTimeout(() => {
        rxHandleRef.current?.setPaused(false);
        setSending(false);
      }, Math.ceil(played.durationSec * 1000) + 180);
    } catch (err) {
      rxHandleRef.current?.setPaused(false);
      setSending(false);
      setErrorMsg(err instanceof Error ? err.message : 'Unable to play acoustic packet.');
    }
  };

  const payloadEstBytes = utf8ToBytes(message.trim()).length + (encrypted ? 28 : 0);
  const spec = activeSpec;
  const estDurationSec = estimateLiveDurationSec(spec, payloadEstBytes);
  const customLowHz = Math.min(spec.f0Hz, spec.f1Hz);
  const customHighHz = Math.max(spec.f0Hz, spec.f1Hz);
  const customGapHz = customHighHz - customLowHz;

  return (
    <div className="space-y-6">
      {/* Quick 3-step setup guide */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-slate-900">Real Device-to-Device Offline Audio Link</h2>
          <PWAInstallControl />
        </div>
        <p className="text-xs text-slate-600 max-w-4xl leading-relaxed">
          Open this same app on two devices (phones or laptops) placed 0.3–2 m apart — no Wi-Fi, SIM card, or Bluetooth needed for transmission once the page is loaded.
          <strong className="text-slate-800"> Step 1:</strong> On the receiving device, set its ID (e.g. Phone B) and tap <strong>Start Listening</strong>.
          <strong className="text-slate-800"> Step 2:</strong> On the sender (Phone A), pick the same frequency band (try <strong>Audible 2.0–2.9 kHz</strong> first), turn volume to 85%, and tap <strong>Send Over Sound</strong>.
          <strong className="text-slate-800"> Step 3:</strong> For multi-hop relay (A → B → C → D), enable <strong>Auto-Relay</strong> on Phone B &amp; C and send to Phone D. Refresh both devices after deploying updates so both run the calibrated protocol.
        </p>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Send & Device Settings */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="live-self-id" className="block text-xs font-medium text-slate-700 mb-1">
                This device is
              </label>
              <select
                id="live-self-id"
                value={myNodeId}
                onChange={(e) => setMyNodeId(Number(e.target.value))}
                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900"
              >
                {NODE_OPTIONS.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="live-dst-id" className="block text-xs font-medium text-slate-700 mb-1">
                Send to
              </label>
              <select
                id="live-dst-id"
                value={dstNodeId}
                onChange={(e) => setDstNodeId(Number(e.target.value))}
                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900"
              >
                {NODE_OPTIONS.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="live-band" className="block text-xs font-medium text-slate-700 mb-1">
              Acoustic frequency band (must match on both devices)
            </label>
            <select
              id="live-band"
              value={bandId}
              onChange={(e) => setBandId(e.target.value as LiveBandId)}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900"
            >
              {Object.values(LIVE_BANDS).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-slate-500 mt-1">{spec.description}</p>

            {bandId === 'custom' && (
              <div className="mt-3 p-3 rounded-md bg-slate-50 border border-slate-200 space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <label htmlFor="custom-f0-num" className="font-medium text-slate-700">
                        f0 (bit 0) Hz
                      </label>
                      <span className="font-mono tabular-nums text-slate-500">{formatFreqLabel(spec.f0Hz)}</span>
                    </div>
                    <input
                      id="custom-f0-num"
                      type="number"
                      min={CUSTOM_MIN_HZ}
                      max={CUSTOM_MAX_HZ}
                      step={1}
                      value={customF0Hz}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val)) {
                          setCustomF0Hz(Math.max(CUSTOM_MIN_HZ, Math.min(CUSTOM_MAX_HZ, Math.round(val))));
                        }
                      }}
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono tabular-nums text-slate-900"
                    />
                    <input
                      aria-label="f0 frequency slider"
                      type="range"
                      min={CUSTOM_MIN_HZ}
                      max={CUSTOM_MAX_HZ}
                      step={1}
                      value={Math.max(CUSTOM_MIN_HZ, Math.min(CUSTOM_MAX_HZ, customF0Hz))}
                      onChange={(e) => setCustomF0Hz(Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <label htmlFor="custom-f1-num" className="font-medium text-slate-700">
                        f1 (bit 1) Hz
                      </label>
                      <span className="font-mono tabular-nums text-slate-500">{formatFreqLabel(spec.f1Hz)}</span>
                    </div>
                    <input
                      id="custom-f1-num"
                      type="number"
                      min={CUSTOM_MIN_HZ}
                      max={CUSTOM_MAX_HZ}
                      step={1}
                      value={customF1Hz}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val)) {
                          setCustomF1Hz(Math.max(CUSTOM_MIN_HZ, Math.min(CUSTOM_MAX_HZ, Math.round(val))));
                        }
                      }}
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono tabular-nums text-slate-900"
                    />
                    <input
                      aria-label="f1 frequency slider"
                      type="range"
                      min={CUSTOM_MIN_HZ}
                      max={CUSTOM_MAX_HZ}
                      step={1}
                      value={Math.max(CUSTOM_MIN_HZ, Math.min(CUSTOM_MAX_HZ, customF1Hz))}
                      onChange={(e) => setCustomF1Hz(Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                </div>
                <div className="flex justify-between text-[10px] font-mono tabular-nums text-slate-500">
                  <span>Gap: {customGapHz} Hz</span>
                  <span>Symbol: {spec.symbolMs} ms · Chirp: {formatFreqLabel(spec.chirpStartHz)}–{formatFreqLabel(spec.chirpEndHz)}</span>
                </div>
                {customLowHz < 250 && (
                  <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1.5">
                    Below 250 Hz: most built-in phone speakers and mics strongly attenuate sub-bass tones. Expect very short range unless using external speakers or audio loopback.
                  </p>
                )}
                {customHighHz > 18800 && (
                  <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1.5">
                    Above 18.8 kHz: many phone speakers roll off sharply near 20 kHz. Use &ldquo;Test Hardware Band&rdquo; first to check both bars jump.
                  </p>
                )}
                {customGapHz < 250 && (
                  <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1.5">
                    Narrow separation (&lt;250 Hz): symbol duration increased to {spec.symbolMs} ms to reduce cross-talk between f0 and f1.
                  </p>
                )}
              </div>
            )}
          </div>

          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
              <label htmlFor="live-message" className="block text-xs font-medium text-slate-700">
                Message to transmit over air
              </label>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={sending || transcribing}
                  onClick={handleToggleDictate}
                  className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 ${
                    dictating
                      ? 'border-rose-500 bg-rose-50 text-rose-700 hover:bg-rose-100'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {dictating ? <Square className="w-3 h-3" /> : <Mic className="w-3 h-3" />}
                  {dictating ? 'Stop' : 'Dictate'}
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="audio/*,.mp3,.wav,.m4a,.ogg,.webm"
                  aria-label="Upload audio file for speech-to-text"
                  onChange={(e) => void handleAudioFileSelected(e)}
                  className="sr-only"
                />
                <button
                  type="button"
                  disabled={sending || dictating || transcribing}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition-colors"
                >
                  <Upload className="w-3 h-3" />
                  {transcribing ? 'Converting…' : 'MP3 → Text'}
                </button>
              </div>
            </div>
            <textarea
              id="live-message"
              rows={2}
              maxLength={96}
              value={message}
              onChange={(e) => {
                setMessage(e.target.value);
                setSpeechNotice(null);
              }}
              placeholder="Type, dictate, or upload a short MP3/WAV clip"
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
            />
            <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-500 mt-1">
              <span>{payloadEstBytes} / {LIVE_MAX_PAYLOAD_BYTES} bytes on air</span>
              <span>Est. audio ~{estDurationSec.toFixed(1)} s</span>
            </div>
            {transcribing && transcribeStatus && (
              <div className="mt-2 space-y-1 bg-slate-50 border border-slate-200 rounded px-2.5 py-2">
                <p className="text-[11px] font-mono text-slate-700">{transcribeStatus}</p>
                {transcribePercent !== null && (
                  <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-blue-600 transition-all duration-100"
                      style={{ width: `${Math.min(100, Math.max(0, transcribePercent))}%` }}
                    />
                  </div>
                )}
              </div>
            )}
            {!transcribing && speechNotice && (
              <p className="mt-1.5 text-[11px] text-slate-600 bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5">
                {speechNotice}
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <div>
              <div className="flex justify-between mb-1">
                <label htmlFor="live-vol" className="font-medium text-slate-700">Speaker volume</label>
                <span className="font-mono tabular-nums">{Math.round(volume * 100)}%</span>
              </div>
              <input
                id="live-vol"
                type="range"
                min={0.2}
                max={1}
                step={0.05}
                value={volume}
                onChange={(e) => setVolume(Number(e.target.value))}
                className="w-full"
              />
            </div>
            <div>
              <div className="flex justify-between mb-1">
                <label htmlFor="live-ttl" className="font-medium text-slate-700">Max hops (TTL)</label>
                <span className="font-mono tabular-nums">{ttl}</span>
              </div>
              <input
                id="live-ttl"
                type="range"
                min={1}
                max={5}
                step={1}
                value={ttl}
                onChange={(e) => setTtl(Number(e.target.value))}
                className="w-full"
              />
            </div>
          </div>

          <div className="space-y-2 pt-2 border-t border-slate-100 text-xs text-slate-700">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={encrypted}
                onChange={(e) => setEncrypted(e.target.checked)}
              />
              Encrypt with AES-256-GCM (adds 28 bytes; relays cannot read)
            </label>
            {encrypted && (
              <input
                type="text"
                aria-label="Shared encryption passphrase"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder="Shared passphrase (same on sender & destination)"
                className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 font-mono text-xs text-slate-900"
              />
            )}
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={autoRelay}
                onChange={(e) => setAutoRelay(e.target.checked)}
              />
              Act as relay node (forward packets meant for other phones)
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={autoSpeak}
                onChange={(e) => setAutoSpeak(e.target.checked)}
              />
              Read received messages aloud (Text-to-Speech)
            </label>
          </div>

          {errorMsg && (
            <p role="alert" className="text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded px-3 py-2">
              {errorMsg}
            </p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              disabled={sending}
              onClick={() => void handleSend()}
              className="inline-flex items-center justify-center gap-2 rounded-md bg-blue-600 px-4 py-3 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60 transition-colors"
            >
              {sending ? <Volume2 className="w-4 h-4" /> : <Send className="w-4 h-4" />}
              {sending ? 'Transmitting...' : 'Send Over Sound'}
            </button>

            <button
              type="button"
              onClick={() => void handleToggleListen()}
              className={`inline-flex items-center justify-center gap-2 rounded-md border px-4 py-3 text-sm font-semibold transition-colors ${
                listening
                  ? 'border-emerald-600 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                  : 'border-slate-300 bg-white text-slate-900 hover:bg-slate-50'
              }`}
            >
              {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              {listening ? 'Stop Listening' : 'Start Listening'}
            </button>
          </div>
          <button
            type="button"
            disabled={testingTone || sending}
            onClick={() => void handleTestTone()}
            className="w-full inline-flex items-center justify-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60 transition-colors"
          >
            <Volume2 className="w-3.5 h-3.5" />
            {testingTone
              ? `Playing test tones (${formatFreqLabel(spec.f0Hz)} → ${formatFreqLabel(spec.f1Hz)})...`
              : `Test Hardware Band (${formatFreqLabel(spec.f0Hz)} → ${formatFreqLabel(spec.f1Hz)})`}
          </button>
        </section>

        {/* Right: Live Receiver Status & Transcript */}
        <section className="lg:col-span-7 space-y-4">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">Acoustic Receiver Status</h3>
              <span className="font-mono tabular-nums text-xs text-slate-500">
                {listening
                  ? `Active · ${(sampleRate / 1000).toFixed(1)} kHz · ${LIVE_PROTOCOL_VERSION}`
                  : `Idle · ${LIVE_PROTOCOL_VERSION}`}
              </span>
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-500">
                <span>In-band microphone energy</span>
                <span>{Math.round(micLevel * 100)}%</span>
              </div>
              <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden border border-slate-200">
                <div
                  className="h-full bg-blue-600 transition-all duration-75"
                  style={{ width: `${Math.round(micLevel * 100)}%` }}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-1">
              <div className="space-y-1">
                <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-600">
                  <span>f0 ({formatFreqLabel(spec.f0Hz)})</span>
                  <span>{Math.round(f0Level * 100)}%</span>
                </div>
                <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden border border-slate-200">
                  <div
                    className="h-full bg-slate-700 transition-all duration-75"
                    style={{ width: `${Math.round(f0Level * 100)}%` }}
                  />
                </div>
              </div>
              <div className="space-y-1">
                <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-600">
                  <span>f1 ({formatFreqLabel(spec.f1Hz)})</span>
                  <span>{Math.round(f1Level * 100)}%</span>
                </div>
                <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden border border-slate-200">
                  <div
                    className="h-full bg-emerald-600 transition-all duration-75"
                    style={{ width: `${Math.round(f1Level * 100)}%` }}
                  />
                </div>
              </div>
            </div>

            {lastDiag && (
              <div className="grid grid-cols-4 gap-2 pt-1 text-[11px] font-mono tabular-nums text-slate-700">
                <div className="bg-slate-50 border border-slate-200 rounded px-2 py-1.5">
                  <div className="text-[10px] text-slate-500">Chirp Corr</div>
                  <div className="font-semibold">{lastDiag.corr.toFixed(2)}</div>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded px-2 py-1.5">
                  <div className="text-[10px] text-slate-500">f0 SNR</div>
                  <div className="font-semibold">{lastDiag.snr0Db.toFixed(0)} dB</div>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded px-2 py-1.5">
                  <div className="text-[10px] text-slate-500">f1 SNR</div>
                  <div className="font-semibold">{lastDiag.snr1Db.toFixed(0)} dB</div>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded px-2 py-1.5">
                  <div className="text-[10px] text-slate-500">f1/f0 Tilt</div>
                  <div className="font-semibold">{lastDiag.tiltDb >= 0 ? '+' : ''}{lastDiag.tiltDb.toFixed(1)} dB</div>
                </div>
              </div>
            )}

            {rxProgress !== null && (
              <div className="space-y-1.5">
                <div className="flex justify-between text-[11px] font-mono tabular-nums text-emerald-700">
                  <span>Decoding incoming packet</span>
                  <span>{Math.round(rxProgress * 100)}%</span>
                </div>
                <div className="w-full h-2 bg-emerald-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-emerald-600 transition-all duration-75"
                    style={{ width: `${Math.round(rxProgress * 100)}%` }}
                  />
                </div>
              </div>
            )}

            <p className="text-xs font-mono text-slate-700 bg-slate-50 border border-slate-200 rounded px-3 py-2">
              {rxStatus}
            </p>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">Live Message Log</h3>
              <button
                type="button"
                disabled={history.length === 0}
                onClick={() => setHistory([])}
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-900 disabled:opacity-40"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear
              </button>
            </div>

            {history.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-md">
                No acoustic messages exchanged yet. Open this app on a second device, tap &ldquo;Start Listening&rdquo;, and send a message.
              </p>
            ) : (
              <div className="space-y-2 max-h-[380px] overflow-y-auto">
                {history.map((item) => (
                  <div
                    key={item.id}
                    className={`rounded-md border p-3 text-xs space-y-1 ${
                      item.direction === 'received'
                        ? 'border-emerald-200 bg-emerald-50/60'
                        : item.direction === 'relayed'
                        ? 'border-amber-200 bg-amber-50/60'
                        : item.direction === 'rejected'
                        ? 'border-rose-200 bg-rose-50/60'
                        : 'border-blue-200 bg-blue-50/50'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-slate-600">
                      <span className="inline-flex items-center gap-1 font-semibold text-slate-800">
                        {item.direction === 'received' && <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />}
                        {item.direction === 'relayed' && <Repeat className="w-3.5 h-3.5 text-amber-700" />}
                        {item.direction === 'sent' && <Send className="w-3.5 h-3.5 text-blue-700" />}
                        {item.encrypted && <Lock className="w-3 h-3 text-slate-500" />}
                        {item.direction.toUpperCase()} · {item.fromNode} → {item.toNode}
                      </span>
                      <span>{item.time}</span>
                    </div>
                    <p className="text-sm font-medium text-slate-900 break-words">{item.text}</p>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[11px] font-mono text-slate-500">{item.meta}</p>
                      {item.direction === 'received' && isTtsSupported() && (
                        <button
                          type="button"
                          onClick={() => void speakReceivedMessage(item.id, item.text)}
                          className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-white px-2 py-0.5 text-[11px] font-medium text-emerald-800 hover:bg-emerald-50 transition-colors"
                        >
                          {speakingId === item.id ? <Square className="w-2.5 h-2.5" /> : <Volume2 className="w-3 h-3" />}
                          {speakingId === item.id ? 'Stop' : 'Speak'}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
