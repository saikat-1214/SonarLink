import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Mic, MicOff, Play, Radio, RotateCcw, Trash2, Volume2 } from 'lucide-react';
import {
  BAND_CONFIGS,
  DEVICE_PROFILES,
  ENVIRONMENT_PRESETS,
  getCarrierFrequencies,
  runFullLinkSimulation,
  type BandPreset,
  type DeviceProfileId,
  type ModulationScheme,
  type SimulationResult,
} from '../lib/dsp';
import { bytesToHex, bytesToUtf8, utf8ToBytes } from '../lib/protocol';
import { decryptAesGcm, encryptAesGcm } from '../lib/crypto';
import { playAcousticPacket, startMicMonitor, type MicMonitorHandle } from '../lib/audioEngine';
import { WaveformCanvas } from './WaveformCanvas';

export interface TrialRecord {
  id: string;
  timestamp: string;
  messagePreview: string;
  band: string;
  modulation: string;
  distanceM: number;
  snrDb: number;
  device: string;
  encrypted: boolean;
  crcDsp: boolean;
  crcAi: boolean;
  berDsp: number;
  berAi: number;
  fecFixes: number;
  bitrateBps: number;
  latencyMs: number;
}

interface TransceiverViewProps {
  deviceProfile: DeviceProfileId;
  onChangeDevice: (d: DeviceProfileId) => void;
  band: BandPreset;
  onChangeBand: (b: BandPreset) => void;
  modulation: ModulationScheme;
  onChangeModulation: (m: ModulationScheme) => void;
  trials: TrialRecord[];
  onAddTrial: (t: TrialRecord) => void;
  onClearTrials: () => void;
}

export function TransceiverView({
  deviceProfile,
  onChangeDevice,
  band,
  onChangeBand,
  modulation,
  onChangeModulation,
  trials,
  onAddTrial,
  onClearTrials,
}: TransceiverViewProps) {
  const [message, setMessage] = useState('Meet at Lab 204 offline');
  const [passphrase, setPassphrase] = useState('sonar-key-2026');
  const [encrypted, setEncrypted] = useState(true);
  const [fecEnabled, setFecEnabled] = useState(true);
  const [aiRecoveryEnabled, setAiRecoveryEnabled] = useState(true);
  const [distanceMeters, setDistanceMeters] = useState(1.8);
  const [snrDb, setSnrDb] = useState(11);
  const [multipathGain, setMultipathGain] = useState(0.28);
  const [multipathDelayMs, setMultipathDelayMs] = useState(6.5);
  const [symbolDurationMs, setSymbolDurationMs] = useState(25);
  const [seedCounter, setSeedCounter] = useState(42);

  const [viewMode, setViewMode] = useState<'time' | 'spectrum' | 'mic'>('spectrum');
  const [showTx, setShowTx] = useState(true);
  const [showRx, setShowRx] = useState(true);
  const [showAi, setShowAi] = useState(true);

  const [busy, setBusy] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [audioStatus, setAudioStatus] = useState<string | null>(null);

  const [simResult, setSimResult] = useState<SimulationResult | null>(null);
  const [txCipherHex, setTxCipherHex] = useState<string>('');
  const [decodedDspText, setDecodedDspText] = useState<string>('');
  const [decodedAiText, setDecodedAiText] = useState<string>('');
  const [decryptErrorAi, setDecryptErrorAi] = useState<string | null>(null);

  // Live microphone state
  const micHandleRef = useRef<MicMonitorHandle | null>(null);
  const rafRef = useRef<number | null>(null);
  const [micActive, setMicActive] = useState(false);
  const [micSpectrum, setMicSpectrum] = useState<Uint8Array | null>(null);
  const [micPeak, setMicPeak] = useState<{ freqHz: number; dbNorm: number } | null>(null);
  const [micSampleRate, setMicSampleRate] = useState(48000);

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (micHandleRef.current) micHandleRef.current.stop();
    };
  }, []);

  const carriers = useMemo(() => getCarrierFrequencies(band, modulation), [band, modulation]);

  const executeTransmission = async (recordTrial: boolean, overrideSeed?: number) => {
    const trimmed = message.trim();
    if (!trimmed) {
      setValidationError('Enter a message payload before transmitting.');
      return;
    }
    if (encrypted && passphrase.trim().length < 4) {
      setValidationError('Enter an AES-GCM passphrase of at least 4 characters.');
      return;
    }
    setValidationError(null);
    setBusy(true);

    try {
      const seq = (trials.length + 1) % 255;
      let payloadBytes: Uint8Array;
      if (encrypted) {
        const enc = await encryptAesGcm(trimmed, passphrase);
        payloadBytes = enc.combined;
        setTxCipherHex(bytesToHex(enc.ciphertextWithTag.slice(0, 24)));
      } else {
        payloadBytes = utf8ToBytes(trimmed);
        setTxCipherHex('');
      }

      const activeSeed = overrideSeed ?? seedCounter;
      const result = runFullLinkSimulation(
        payloadBytes,
        {
          sampleRate: 48000,
          band,
          modulation,
          symbolDurationMs,
          distanceMeters,
          snrDb,
          multipathGain,
          multipathDelayMs,
          deviceProfile,
          fecEnabled,
          aiRecoveryEnabled,
          seed: activeSeed,
        },
        { srcId: 1, dstId: 4, seq, ttl: 3, encrypted }
      );

      setSimResult(result);

      // Decode DSP path
      if (!result.decodedDsp.crcValid) {
        setDecodedDspText('Packet rejected (CRC-16 mismatch — ARQ retry required)');
      } else if (encrypted) {
        const dec = await decryptAesGcm(result.decodedDsp.payload, passphrase);
        setDecodedDspText(dec.ok ? dec.plaintext : dec.error ?? 'Decryption error');
      } else {
        setDecodedDspText(bytesToUtf8(result.decodedDsp.payload));
      }

      // Decode AI-assisted path
      if (!result.decodedAi.crcValid) {
        setDecodedAiText('Packet rejected (CRC-16 mismatch — ARQ retry required)');
        setDecryptErrorAi('AI denoiser cannot invent lost bits; receiver requests retransmission.');
      } else if (encrypted) {
        const dec = await decryptAesGcm(result.decodedAi.payload, passphrase);
        setDecodedAiText(dec.ok ? dec.plaintext : dec.error ?? 'Decryption error');
        setDecryptErrorAi(dec.ok ? null : dec.error ?? null);
      } else {
        setDecodedAiText(bytesToUtf8(result.decodedAi.payload));
        setDecryptErrorAi(null);
      }

      if (recordTrial) {
        onAddTrial({
          id: `${Date.now()}-${seq}`,
          timestamp: new Date().toLocaleTimeString([], { hour12: false }),
          messagePreview: trimmed.slice(0, 22),
          band: BAND_CONFIGS[band].fBaseHz / 1000 + ' kHz',
          modulation: modulation.toUpperCase(),
          distanceM: distanceMeters,
          snrDb: Number(result.effectiveSnrDb.toFixed(1)),
          device: DEVICE_PROFILES[deviceProfile].id,
          encrypted,
          crcDsp: result.decodedDsp.crcValid,
          crcAi: result.decodedAi.crcValid,
          berDsp: result.berPostFecDsp,
          berAi: result.berPostFecAi,
          fecFixes: result.decodedAi.fecCorrectedBits,
          bitrateBps: Math.round(result.effectiveBitrateBps),
          latencyMs: Math.round(result.latencyMs),
        });
        setSeedCounter((s) => s + 17);
      }
    } finally {
      setBusy(false);
    }
  };

  // Run one deterministic initial simulation so the workbench opens alive with real data
  useEffect(() => {
    void executeTransmission(false, 42);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handlePlayAudio = async () => {
    if (!simResult) return;
    try {
      setAudioStatus('Transmitting acoustic frame through speaker...');
      const handle = await playAcousticPacket(simResult.txBits, band, modulation, symbolDurationMs, 0.55);
      setTimeout(() => {
        setAudioStatus(
          `Played ${handle.durationSec.toFixed(2)} s at ${handle.actualSampleRate / 1000} kHz (${carriers[0]}–${carriers[carriers.length - 1]} Hz).`
        );
      }, Math.min(4000, handle.durationSec * 1000));
    } catch (err) {
      setAudioStatus(err instanceof Error ? err.message : 'Unable to start Web Audio playback.');
    }
  };

  const handleToggleMic = async () => {
    if (micActive) {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (micHandleRef.current) micHandleRef.current.stop();
      micHandleRef.current = null;
      setMicActive(false);
      setAudioStatus('Microphone monitor stopped.');
      return;
    }

    try {
      const handle = await startMicMonitor();
      micHandleRef.current = handle;
      setMicSampleRate(handle.sampleRate);
      setMicActive(true);
      setViewMode('mic');
      setAudioStatus(`Listening raw unprocessed audio at ${handle.sampleRate / 1000} kHz.`);

      const tick = () => {
        if (!micHandleRef.current) return;
        const spec = micHandleRef.current.getSpectrum();
        setMicSpectrum(new Uint8Array(spec));
        setMicPeak(micHandleRef.current.getPeakFrequencyHz());
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch (err) {
      setAudioStatus(err instanceof Error ? err.message : 'Microphone access denied.');
    }
  };

  const handleExportCsv = () => {
    if (trials.length === 0) return;
    const header = [
      'Time',
      'Message',
      'Band',
      'Modulation',
      'Distance_m',
      'Eff_SNR_dB',
      'Device',
      'Encrypted',
      'CRC_DSP',
      'CRC_AI',
      'BER_DSP',
      'BER_AI',
      'FEC_Fixes',
      'Bitrate_bps',
      'Latency_ms',
    ];
    const rows = trials.map((t) => [
      t.timestamp,
      `"${t.messagePreview.replace(/"/g, '""')}"`,
      t.band,
      t.modulation,
      t.distanceM,
      t.snrDb,
      t.device,
      t.encrypted,
      t.crcDsp,
      t.crcAi,
      t.berDsp.toFixed(5),
      t.berAi.toFixed(5),
      t.fecFixes,
      t.bitrateBps,
      t.latencyMs,
    ]);
    const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sonarlink_ber_trials.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const activeDecoded = aiRecoveryEnabled ? simResult?.decodedAi : simResult?.decodedDsp;
  const activeBer = aiRecoveryEnabled ? simResult?.berPostFecAi ?? 0 : simResult?.berPostFecDsp ?? 0;

  return (
    <div className="space-y-6">
      {/* Main Asymmetric Split Console */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Control & Parameter Column */}
        <section
          aria-label="Transceiver Parameters"
          className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-5 space-y-5"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">Link Configuration</h2>
            <button
              type="button"
              onClick={() => {
                setMessage('Meet at Lab 204 offline');
                setPassphrase('sonar-key-2026');
                setDistanceMeters(1.8);
                setSnrDb(11);
                setMultipathGain(0.28);
                setSymbolDurationMs(25);
                onChangeBand('ultrasonic_18k');
                onChangeModulation('bfsk');
                onChangeDevice('midrange');
              }}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset
            </button>
          </div>

          <div className="space-y-3">
            <div>
              <label htmlFor="tx-message" className="block text-xs font-medium text-slate-700 mb-1">
                Message payload
              </label>
              <textarea
                id="tx-message"
                rows={2}
                maxLength={80}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                placeholder="Enter offline message..."
              />
              <div className="flex justify-between text-xs text-slate-500 mt-1 font-mono tabular-nums">
                <span>{utf8ToBytes(message).length} / 80 bytes</span>
                <span>{encrypted ? 'AES-256-GCM' : 'Plaintext'}</span>
              </div>
            </div>

            {encrypted && (
              <div>
                <label htmlFor="tx-passphrase" className="block text-xs font-medium text-slate-700 mb-1">
                  Shared recipient key passphrase
                </label>
                <input
                  id="tx-passphrase"
                  type="text"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>
            )}

            {validationError && (
              <p role="alert" className="text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded px-3 py-2">
                {validationError}
              </p>
            )}
          </div>

          <div className="space-y-3 pt-2 border-t border-slate-100">
            <div>
              <label htmlFor="band-select" className="block text-xs font-medium text-slate-700 mb-1">
                Frequency band
              </label>
              <select
                id="band-select"
                value={band}
                onChange={(e) => onChangeBand(e.target.value as BandPreset)}
                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
              >
                {Object.values(BAND_CONFIGS).map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="mod-select" className="block text-xs font-medium text-slate-700 mb-1">
                Modulation
              </label>
              <select
                id="mod-select"
                value={modulation}
                onChange={(e) => onChangeModulation(e.target.value as ModulationScheme)}
                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
              >
                <option value="bfsk">BFSK (1 bit/sym)</option>
                <option value="4fsk">4-FSK (2 bits/sym)</option>
                <option value="multitone">Multi-Tone OFDM-4 (4 bits/sym)</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="device-select" className="block text-xs font-medium text-slate-700 mb-1">
              Smartphone hardware profile
            </label>
            <select
              id="device-select"
              value={deviceProfile}
              onChange={(e) => onChangeDevice(e.target.value as DeviceProfileId)}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
            >
              {Object.values(DEVICE_PROFILES).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-slate-700">Acoustic environment preset</span>
            <div className="grid grid-cols-2 gap-1.5">
              {ENVIRONMENT_PRESETS.map((preset) => {
                const active = snrDb === preset.snrDb && Math.abs(multipathGain - preset.multipathGain) < 0.02;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => {
                      setSnrDb(preset.snrDb);
                      setMultipathGain(preset.multipathGain);
                    }}
                    className={`px-2.5 py-1.5 text-xs font-medium rounded border transition-colors text-left ${
                      active
                        ? 'border-blue-600 bg-blue-50 text-blue-700'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {preset.name}
                    <span className="block font-mono tabular-nums text-[11px] text-slate-500">
                      {preset.snrDb} dB · {preset.ambientNoiseDbSpl} dBSPL
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-3 pt-2 border-t border-slate-100">
            <div>
              <div className="flex justify-between text-xs mb-1">
                <label htmlFor="dist-range" className="font-medium text-slate-700">
                  TX–RX distance
                </label>
                <span className="font-mono tabular-nums text-slate-900">{distanceMeters.toFixed(1)} m</span>
              </div>
              <input
                id="dist-range"
                type="range"
                min={0.3}
                max={10}
                step={0.1}
                value={distanceMeters}
                onChange={(e) => setDistanceMeters(Number(e.target.value))}
                className="w-full"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1">
                <label htmlFor="snr-range" className="font-medium text-slate-700">
                  Reference channel SNR (1 m)
                </label>
                <span className="font-mono tabular-nums text-slate-900">{snrDb} dB</span>
              </div>
              <input
                id="snr-range"
                type="range"
                min={-6}
                max={24}
                step={1}
                value={snrDb}
                onChange={(e) => setSnrDb(Number(e.target.value))}
                className="w-full"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1">
                <label htmlFor="echo-range" className="font-medium text-slate-700">
                  Multipath echo gain
                </label>
                <span className="font-mono tabular-nums text-slate-900">{Math.round(multipathGain * 100)}%</span>
              </div>
              <input
                id="echo-range"
                type="range"
                min={0}
                max={0.75}
                step={0.02}
                value={multipathGain}
                onChange={(e) => setMultipathGain(Number(e.target.value))}
                className="w-full"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1">
                <label htmlFor="sym-range" className="font-medium text-slate-700">
                  Symbol duration
                </label>
                <span className="font-mono tabular-nums text-slate-900">{symbolDurationMs} ms</span>
              </div>
              <input
                id="sym-range"
                type="range"
                min={12}
                max={50}
                step={1}
                value={symbolDurationMs}
                onChange={(e) => setSymbolDurationMs(Number(e.target.value))}
                className="w-full"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-x-4 gap-y-2 pt-2 border-t border-slate-100 text-xs text-slate-700">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={encrypted}
                onChange={(e) => setEncrypted(e.target.checked)}
                className="rounded border-slate-300"
              />
              AES-256-GCM
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={fecEnabled}
                onChange={(e) => setFecEnabled(e.target.checked)}
                className="rounded border-slate-300"
              />
              Hamming(7,4)
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={aiRecoveryEnabled}
                onChange={(e) => setAiRecoveryEnabled(e.target.checked)}
                className="rounded border-slate-300"
              />
              AI Denoiser
            </label>
          </div>

          <div className="space-y-2 pt-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void executeTransmission(true)}
              className="w-full inline-flex items-center justify-center gap-2 rounded-md bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60 transition-colors"
            >
              <Radio className="w-4 h-4" />
              {busy ? 'Simulating Link...' : 'Transmit Simulated Packet'}
            </button>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={!simResult}
                onClick={() => void handlePlayAudio()}
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 transition-colors whitespace-nowrap"
              >
                <Volume2 className="w-3.5 h-3.5" />
                Play Speaker
              </button>
              <button
                type="button"
                onClick={() => void handleToggleMic()}
                className={`inline-flex items-center justify-center gap-1.5 rounded-md border px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                  micActive
                    ? 'border-amber-500 bg-amber-50 text-amber-800'
                    : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                }`}
              >
                {micActive ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                {micActive ? 'Stop Mic' : 'Monitor Mic'}
              </button>
            </div>

            {audioStatus && (
              <p className="text-[11px] font-mono text-slate-600 leading-snug">{audioStatus}</p>
            )}
          </div>
        </section>

        {/* Main Visualization Stage */}
        <section className="lg:col-span-8 space-y-5">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Signal & Spectrum Analyzer</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Carriers: {carriers.map((f) => `${(f / 1000).toFixed(2)}`).join(', ')} kHz · 48 kHz PCM · Nyquist 24 kHz
                </p>
              </div>

              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-md" role="tablist" aria-label="Analyzer view">
                {(
                  [
                    { id: 'spectrum', label: 'Spectrum FFT' },
                    { id: 'time', label: 'Oscilloscope' },
                    { id: 'mic', label: 'Live Mic' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={viewMode === tab.id}
                    onClick={() => setViewMode(tab.id)}
                    className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                      viewMode === tab.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {simResult && (
              <WaveformCanvas
                mode={viewMode}
                txSignal={simResult.txSignal}
                rxSignal={simResult.rxSignal}
                aiSignal={simResult.aiSignal}
                txSpectrum={simResult.txSpectrum}
                rxSpectrum={simResult.rxSpectrum}
                aiSpectrum={simResult.aiSpectrum}
                sampleRate={48000}
                band={band}
                modulation={modulation}
                deviceProfile={deviceProfile}
                showTx={showTx}
                showRx={showRx}
                showAi={showAi}
                micSpectrum={micSpectrum}
                micSampleRate={micSampleRate}
              />
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
              {viewMode !== 'mic' ? (
                <div className="flex flex-wrap items-center gap-4">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={showTx} onChange={(e) => setShowTx(e.target.checked)} />
                    <span className="inline-block w-3 h-0.5 bg-sky-400" />
                    Transmitted
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={showRx} onChange={(e) => setShowRx(e.target.checked)} />
                    <span className="inline-block w-3 h-0.5 bg-amber-500" />
                    Noisy Channel
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={showAi} onChange={(e) => setShowAi(e.target.checked)} />
                    <span className="inline-block w-3 h-0.5 bg-emerald-500" />
                    AI Spectral Mask
                  </label>
                  {viewMode === 'spectrum' && (
                    <span className="inline-flex items-center gap-1.5 text-slate-500">
                      <span className="inline-block w-3 h-0.5 border-t border-dashed border-slate-400" />
                      Phone Roll-off
                    </span>
                  )}
                </div>
              ) : (
                <div className="font-mono tabular-nums text-slate-700">
                  {micActive && micPeak
                    ? `Peak energy: ${(micPeak.freqHz / 1000).toFixed(2)} kHz (${Math.round(micPeak.dbNorm * 100)}%)`
                    : 'Play an audible or ultrasonic tone on a nearby phone to observe its spectral peak.'}
                </div>
              )}

              <span className="text-slate-500">
                {BAND_CONFIGS[band].description}
              </span>
            </div>
          </div>

          {/* 4-Column Instrument Metric Strip */}
          {simResult && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="bg-white border border-slate-200 rounded-lg p-4">
                <p className="text-xs font-medium text-slate-500">Effective SNR</p>
                <p className="text-2xl font-mono font-semibold tabular-nums text-slate-900 mt-1">
                  {simResult.effectiveSnrDb.toFixed(1)}
                  <span className="text-xs font-normal text-slate-500 ml-1">dB</span>
                </p>
                <p className="text-[11px] font-mono tabular-nums text-slate-500 mt-1">
                  HW loss {simResult.hardwareLossDb.toFixed(1)} dB · Path {Math.max(0, simResult.pathLossDb).toFixed(1)} dB
                </p>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-4">
                <p className="text-xs font-medium text-slate-500">Post-FEC BER</p>
                <p className="text-2xl font-mono font-semibold tabular-nums text-slate-900 mt-1">
                  {(activeBer * 100).toFixed(2)}
                  <span className="text-xs font-normal text-slate-500 ml-1">%</span>
                </p>
                <p className="text-[11px] font-mono tabular-nums text-slate-500 mt-1">
                  {activeDecoded?.fecCorrectedBits ?? 0} bits corrected by Hamming
                </p>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-4">
                <p className="text-xs font-medium text-slate-500">Payload Goodput</p>
                <p className="text-2xl font-mono font-semibold tabular-nums text-slate-900 mt-1">
                  {Math.round(simResult.effectiveBitrateBps)}
                  <span className="text-xs font-normal text-slate-500 ml-1">bps</span>
                </p>
                <p className="text-[11px] font-mono tabular-nums text-slate-500 mt-1">
                  {simResult.txBits.length} channel bits total
                </p>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-4">
                <p className="text-xs font-medium text-slate-500">Frame Latency</p>
                <p className="text-2xl font-mono font-semibold tabular-nums text-slate-900 mt-1">
                  {Math.round(simResult.latencyMs)}
                  <span className="text-xs font-normal text-slate-500 ml-1">ms</span>
                </p>
                <p className="text-[11px] font-mono tabular-nums text-slate-500 mt-1">
                  Air + sync + {((distanceMeters / 343) * 1000).toFixed(1)} ms prop
                </p>
              </div>
            </div>
          )}

          {/* Packet Decoder Comparison */}
          {simResult && (
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">Side-by-Side Receiver Verification</h3>
                <span className="text-xs font-mono tabular-nums text-slate-500">
                  Sync 0xA5 · Frame {simResult.frameBytes.length} B · CRC-16 0x{simResult.decodedAi.computedCrc.toString(16).padStart(4, '0').toUpperCase()}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-md border border-slate-200 bg-slate-50 p-3.5 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-800">Conventional DSP</span>
                    <span className={`font-mono font-medium ${simResult.decodedDsp.crcValid ? 'text-emerald-700' : 'text-rose-700'}`}>
                      {simResult.decodedDsp.crcValid ? '✓ CRC Pass' : '✕ CRC Fail'}
                    </span>
                  </div>
                  <p className="text-sm font-mono text-slate-900 break-words min-h-[2.5rem]">{decodedDspText}</p>
                  <p className="text-[11px] font-mono tabular-nums text-slate-500">
                    Raw BER {(simResult.berRawDsp * 100).toFixed(2)}% · Post-FEC {(simResult.berPostFecDsp * 100).toFixed(2)}% · Fixed {simResult.decodedDsp.fecCorrectedBits}
                  </p>
                </div>

                <div className="rounded-md border border-slate-200 bg-slate-50 p-3.5 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-800">AI-Assisted Spectral Mask</span>
                    <span className={`font-mono font-medium ${simResult.decodedAi.crcValid ? 'text-emerald-700' : 'text-rose-700'}`}>
                      {simResult.decodedAi.crcValid ? '✓ CRC Pass' : '✕ CRC Fail'}
                    </span>
                  </div>
                  <p className="text-sm font-mono text-slate-900 break-words min-h-[2.5rem]">{decodedAiText}</p>
                  <p className="text-[11px] font-mono tabular-nums text-slate-500">
                    Raw BER {(simResult.berRawAi * 100).toFixed(2)}% · Post-FEC {(simResult.berPostFecAi * 100).toFixed(2)}% · Fixed {simResult.decodedAi.fecCorrectedBits}
                  </p>
                </div>
              </div>

              {decryptErrorAi && (
                <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2">
                  {decryptErrorAi}
                </p>
              )}

              {encrypted && txCipherHex && (
                <div className="text-[11px] font-mono text-slate-600 bg-slate-50 border border-slate-200 rounded px-3 py-2 overflow-x-auto whitespace-nowrap">
                  <span className="font-semibold text-slate-800 mr-2">On-air ciphertext (first 24 B):</span>
                  {txCipherHex}
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Persisted Trial Log */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Recorded Experiment Trials</h2>
            <p className="text-xs text-slate-500">
              {trials.length} saved locally in browser storage. Click &ldquo;Transmit Simulated Packet&rdquo; to log new runs.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={trials.length === 0}
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
            <button
              type="button"
              disabled={trials.length === 0}
              onClick={onClearTrials}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear Log
            </button>
          </div>
        </div>

        {trials.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-md">
            <Play className="w-4 h-4 mx-auto mb-1.5 text-slate-400" />
            No trials recorded yet. Transmit a simulated packet above to capture BER, PDR, and latency metrics.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-3 font-medium">Time</th>
                  <th className="py-2 pr-3 font-medium">Payload</th>
                  <th className="py-2 pr-3 font-medium">Mode</th>
                  <th className="py-2 pr-3 font-medium text-right">Dist (m)</th>
                  <th className="py-2 pr-3 font-medium text-right">SNR (dB)</th>
                  <th className="py-2 pr-3 font-medium text-right">DSP BER</th>
                  <th className="py-2 pr-3 font-medium text-right">AI BER</th>
                  <th className="py-2 pr-3 font-medium text-right">Goodput</th>
                  <th className="py-2 pr-3 font-medium text-right">Latency</th>
                  <th className="py-2 font-medium">DSP / AI CRC</th>
                </tr>
              </thead>
              <tbody className="font-mono tabular-nums divide-y divide-slate-100">
                {trials.map((t) => (
                  <tr key={t.id} className="text-slate-800">
                    <td className="py-2 pr-3 text-slate-500">{t.timestamp}</td>
                    <td className="py-2 pr-3 font-sans text-slate-900">{t.messagePreview}</td>
                    <td className="py-2 pr-3">{t.modulation} · {t.band}</td>
                    <td className="py-2 pr-3 text-right">{t.distanceM.toFixed(1)}</td>
                    <td className="py-2 pr-3 text-right">{t.snrDb.toFixed(1)}</td>
                    <td className="py-2 pr-3 text-right">{(t.berDsp * 100).toFixed(2)}%</td>
                    <td className="py-2 pr-3 text-right">{(t.berAi * 100).toFixed(2)}%</td>
                    <td className="py-2 pr-3 text-right">{t.bitrateBps} bps</td>
                    <td className="py-2 pr-3 text-right">{t.latencyMs} ms</td>
                    <td className="py-2 whitespace-nowrap">
                      <span className={t.crcDsp ? 'text-emerald-700' : 'text-rose-700'}>
                        {t.crcDsp ? '✓' : '✕'}
                      </span>
                      {' / '}
                      <span className={t.crcAi ? 'text-emerald-700' : 'text-rose-700'}>
                        {t.crcAi ? '✓' : '✕'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
