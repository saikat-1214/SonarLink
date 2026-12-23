import { useMemo, useState } from 'react';
import { Download, Play } from 'lucide-react';
import {
  DEVICE_PROFILES,
  deviceFrequencyResponseDb,
  type BandPreset,
  type DeviceProfileId,
  type ModulationScheme,
  type SweepPoint,
} from '../lib/dsp';

interface AiRecoveryViewProps {
  sweepData: SweepPoint[];
  sweeping: boolean;
  onRunSweep: () => void;
  band: BandPreset;
  modulation: ModulationScheme;
  deviceProfile: DeviceProfileId;
}

export function AiRecoveryView({
  sweepData,
  sweeping,
  onRunSweep,
  band,
  modulation,
  deviceProfile,
}: AiRecoveryViewProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  // Build frequency response comparison curves from 1 kHz to 24 kHz
  const freqCurves = useMemo(() => {
    const freqs = Array.from({ length: 47 }, (_, i) => 1000 + i * 500);
    return (['flagship', 'midrange', 'budget', 'external_40k'] as DeviceProfileId[]).map((id) => ({
      id,
      name: DEVICE_PROFILES[id].name,
      points: freqs.map((f) => ({ f, db: deviceFrequencyResponseDb(f, id) })),
    }));
  }, []);

  const exportSweepCsv = () => {
    if (sweepData.length === 0) return;
    const header = 'SNR_dB,BER_NoFEC,BER_DSP_FEC,BER_AI_FEC,PDR_DSP_pct,PDR_AI_pct';
    const rows = sweepData.map(
      (p) =>
        `${p.snrDb},${p.berNoFec.toFixed(5)},${p.berDspFec.toFixed(5)},${p.berAiFec.toFixed(5)},${p.pdrDsp.toFixed(1)},${p.pdrAi.toFixed(1)}`
    );
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sonarlink_snr_sweep_${modulation}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // SVG chart helpers
  const chartW = 540;
  const chartH = 240;
  const padL = 48;
  const padR = 16;
  const padT = 18;
  const padB = 34;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;

  const minSnr = sweepData[0]?.snrDb ?? -6;
  const maxSnr = sweepData[sweepData.length - 1]?.snrDb ?? 18;
  const xForSnr = (snr: number) => padL + ((snr - minSnr) / Math.max(1, maxSnr - minSnr)) * plotW;
  const yForBer = (ber: number) => {
    const clamped = Math.max(0, Math.min(0.55, ber));
    return padT + (clamped / 0.55) * plotH * -1 + plotH;
  };
  const yForPdr = (pdr: number) => padT + ((100 - Math.max(0, Math.min(100, pdr))) / 100) * plotH;

  const toPolyline = (fn: (p: SweepPoint) => string) => sweepData.map(fn).join(' ');
  const activePt = hoveredIdx !== null ? sweepData[hoveredIdx] : null;

  return (
    <div className="space-y-6">
      {/* Header strip */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Conventional DSP vs AI-Assisted Recovery Benchmarks</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Simulated Monte Carlo sweep ({modulation.toUpperCase()} · {band.replace(/_/g, ' ')} · {DEVICE_PROFILES[deviceProfile].name}).
            All results pass through strict CRC-16 gating so the AI denoiser never hallucinates corrupted messages.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={sweeping}
            onClick={onRunSweep}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-blue-600 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" />
            {sweeping ? 'Running Sweep...' : 'Re-Run SNR Sweep'}
          </button>
          <button
            type="button"
            disabled={sweepData.length === 0}
            onClick={exportSweepCsv}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
        </div>
      </section>

      {/* Dual Scientific Curves */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">Bit Error Rate (BER) vs Reference SNR</h3>
            <span className="text-[11px] font-mono text-slate-500">Lower is better</span>
          </div>
          <svg viewBox={`0 0 ${chartW} ${chartH}`} className="w-full h-auto" role="img" aria-label="BER versus SNR chart">
            {[0, 0.1, 0.2, 0.3, 0.4, 0.5].map((v) => (
              <g key={v}>
                <line x1={padL} y1={yForBer(v)} x2={padL + plotW} y2={yForBer(v)} stroke="#e2e8f0" strokeWidth="1" />
                <text x={padL - 8} y={yForBer(v) + 4} textAnchor="end" fontSize="10" fill="#64748b" fontFamily="IBM Plex Mono, monospace">
                  {(v * 100).toFixed(0)}%
                </text>
              </g>
            ))}
            {sweepData.map((p, idx) => (
              <text
                key={`x-ber-${p.snrDb}`}
                x={xForSnr(p.snrDb)}
                y={chartH - 12}
                textAnchor="middle"
                fontSize="10"
                fill="#64748b"
                fontFamily="IBM Plex Mono, monospace"
                onMouseEnter={() => setHoveredIdx(idx)}
              >
                {p.snrDb}
              </text>
            ))}
            <text x={padL + plotW / 2} y={chartH - 1} textAnchor="middle" fontSize="10" fill="#475569">
              SNR (dB)
            </text>

            <polyline
              fill="none"
              stroke="#94a3b8"
              strokeWidth="1.75"
              strokeDasharray="5 4"
              points={toPolyline((p) => `${xForSnr(p.snrDb)},${yForBer(p.berNoFec)}`)}
            />
            <polyline
              fill="none"
              stroke="#d97706"
              strokeWidth="2.2"
              points={toPolyline((p) => `${xForSnr(p.snrDb)},${yForBer(p.berDspFec)}`)}
            />
            <polyline
              fill="none"
              stroke="#2563eb"
              strokeWidth="2.5"
              points={toPolyline((p) => `${xForSnr(p.snrDb)},${yForBer(p.berAiFec)}`)}
            />

            {sweepData.map((p, idx) => (
              <g key={`dot-${p.snrDb}`} onMouseEnter={() => setHoveredIdx(idx)} onMouseLeave={() => setHoveredIdx(null)}>
                <circle cx={xForSnr(p.snrDb)} cy={yForBer(p.berAiFec)} r={4} fill="#2563eb" />
                <circle cx={xForSnr(p.snrDb)} cy={yForBer(p.berDspFec)} r={3.5} fill="#d97706" />
              </g>
            ))}
          </svg>
          <div className="flex flex-wrap gap-4 text-xs text-slate-600">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-4 border-t-2 border-dashed border-slate-400" />
              Raw Demod (No FEC)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-4 border-t-2 border-amber-600" />
              DSP + Hamming(7,4)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-4 border-t-2 border-blue-600" />
              AI Spectral Mask + Hamming(7,4)
            </span>
          </div>
        </section>

        <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">Packet Delivery Ratio (PDR) vs SNR</h3>
            <span className="text-[11px] font-mono text-slate-500">Strict CRC-16 pass %</span>
          </div>
          <svg viewBox={`0 0 ${chartW} ${chartH}`} className="w-full h-auto" role="img" aria-label="PDR versus SNR chart">
            {[0, 25, 50, 75, 100].map((v) => (
              <g key={v}>
                <line x1={padL} y1={yForPdr(v)} x2={padL + plotW} y2={yForPdr(v)} stroke="#e2e8f0" strokeWidth="1" />
                <text x={padL - 8} y={yForPdr(v) + 4} textAnchor="end" fontSize="10" fill="#64748b" fontFamily="IBM Plex Mono, monospace">
                  {v}%
                </text>
              </g>
            ))}
            {sweepData.map((p) => (
              <text
                key={`x-pdr-${p.snrDb}`}
                x={xForSnr(p.snrDb)}
                y={chartH - 12}
                textAnchor="middle"
                fontSize="10"
                fill="#64748b"
                fontFamily="IBM Plex Mono, monospace"
              >
                {p.snrDb}
              </text>
            ))}
            <text x={padL + plotW / 2} y={chartH - 1} textAnchor="middle" fontSize="10" fill="#475569">
              SNR (dB)
            </text>
            <polyline
              fill="none"
              stroke="#d97706"
              strokeWidth="2.2"
              points={toPolyline((p) => `${xForSnr(p.snrDb)},${yForPdr(p.pdrDsp)}`)}
            />
            <polyline
              fill="none"
              stroke="#059669"
              strokeWidth="2.5"
              points={toPolyline((p) => `${xForSnr(p.snrDb)},${yForPdr(p.pdrAi)}`)}
            />
            {sweepData.map((p) => (
              <g key={`pdot-${p.snrDb}`}>
                <circle cx={xForSnr(p.snrDb)} cy={yForPdr(p.pdrAi)} r={4} fill="#059669" />
                <circle cx={xForSnr(p.snrDb)} cy={yForPdr(p.pdrDsp)} r={3.5} fill="#d97706" />
              </g>
            ))}
          </svg>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <div className="flex gap-4">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-4 border-t-2 border-amber-600" />
                Conventional DSP
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-4 border-t-2 border-emerald-600" />
                AI-Assisted Recovery
              </span>
            </div>
            {activePt && (
              <span className="font-mono tabular-nums text-[11px] text-slate-800">
                {activePt.snrDb} dB → DSP {(activePt.berDspFec * 100).toFixed(1)}% / AI {(activePt.berAiFec * 100).toFixed(1)}%
              </span>
            )}
          </div>
        </section>
      </div>

      {/* Smartphone Hardware Frequency Response Explorer */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">Typical Smartphone Speaker + Microphone Roll-Off (1–24 kHz)</h3>
          <p className="text-xs text-slate-600 mt-0.5">
            Built-in MEMS microphones and micro-speakers are engineered for human speech (300 Hz–8 kHz). Always sweep real target handsets before locking carrier frequencies.
          </p>
        </div>

        <svg viewBox="0 0 840 220" className="w-full h-auto" role="img" aria-label="Device frequency response roll-off">
          {[0, -10, -20, -30, -40].map((db) => {
            const y = 20 + ((4 - db) / 46) * 165;
            return (
              <g key={db}>
                <line x1={52} y1={y} x2={816} y2={y} stroke="#e2e8f0" strokeWidth="1" />
                <text x={44} y={y + 4} textAnchor="end" fontSize="10" fill="#64748b" fontFamily="IBM Plex Mono, monospace">
                  {db} dB
                </text>
              </g>
            );
          })}
          {[2, 6, 10, 14, 18, 22, 24].map((khz) => {
            const x = 52 + ((khz * 1000 - 1000) / 23000) * (816 - 52);
            return (
              <text key={khz} x={x} y={205} textAnchor="middle" fontSize="10" fill="#64748b" fontFamily="IBM Plex Mono, monospace">
                {khz} kHz
              </text>
            );
          })}

          {/* Near-ultrasonic target band shading */}
          <rect
            x={52 + ((16800 - 1000) / 23000) * (816 - 52)}
            y={20}
            width={(3000 / 23000) * (816 - 52)}
            height={165}
            fill="rgba(37,99,235,0.08)"
          />
          <text
            x={52 + ((18300 - 1000) / 23000) * (816 - 52)}
            y={178}
            textAnchor="middle"
            fontSize="10"
            fill="#1d4ed8"
            fontFamily="IBM Plex Mono, monospace"
          >
            16.8–19.8 kHz
          </text>

          {freqCurves.map((c) => {
            const color =
              c.id === 'external_40k'
                ? '#059669'
                : c.id === 'flagship'
                ? '#2563eb'
                : c.id === 'midrange'
                ? '#d97706'
                : '#dc2626';
            const pts = c.points
              .map((p) => {
                const x = 52 + ((p.f - 1000) / 23000) * (816 - 52);
                const y = 20 + ((4 - Math.max(-42, Math.min(4, p.db))) / 46) * 165;
                return `${x},${y}`;
              })
              .join(' ');
            return <polyline key={c.id} fill="none" stroke={color} strokeWidth={c.id === deviceProfile ? 2.8 : 1.7} points={pts} />;
          })}
        </svg>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          {freqCurves.map((c) => {
            const dotColor =
              c.id === 'external_40k'
                ? 'bg-emerald-600'
                : c.id === 'flagship'
                ? 'bg-blue-600'
                : c.id === 'midrange'
                ? 'bg-amber-600'
                : 'bg-red-600';
            return (
              <div key={c.id} className="border border-slate-200 rounded-md p-3 space-y-1">
                <div className="flex items-center gap-2 font-medium text-slate-900">
                  <span className={`inline-block w-2.5 h-2.5 rounded-xs ${dotColor}`} />
                  {c.name.replace(' (48 kHz)', '')}
                </div>
                <p className="text-[11px] text-slate-600 leading-snug">{DEVICE_PROFILES[c.id].notes}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* AI Methodology & Raw Sweep Table */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">Anti-Hallucination Safety Architecture</h3>
          <div className="space-y-2.5 text-xs text-slate-700 leading-relaxed">
            <p>
              <strong>1. Physical-layer denoising only:</strong> The neural model operates on raw PCM waveforms or STFT magnitude masks before demodulation. It suppresses impulsive noise, broadband hiss, and multipath echo tails.
            </p>
            <p>
              <strong>2. Strict cryptographic & CRC acceptance:</strong> Every recovered bit stream passes through Hamming(7,4) syndrome decoding, CRC-16-CCITT verification, and AES-256-GCM tag validation. If any check fails, the frame is dropped and ARQ requests retransmission.
            </p>
            <p>
              <strong>3. Mobile deployment target:</strong> A causal 1D Conv-GRU denoiser (~140k parameters, INT8 quantized &lt; 0.6 MB) runs offline inside LiteRT / ONNX Runtime on Android CPUs without cloud servers.
            </p>
          </div>
        </section>

        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">Sweep Measurement Table</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-1.5 pr-3 font-medium">SNR (dB)</th>
                  <th className="py-1.5 pr-3 font-medium text-right">Raw BER</th>
                  <th className="py-1.5 pr-3 font-medium text-right">DSP+FEC BER</th>
                  <th className="py-1.5 pr-3 font-medium text-right">AI+FEC BER</th>
                  <th className="py-1.5 pr-3 font-medium text-right">DSP PDR</th>
                  <th className="py-1.5 font-medium text-right">AI PDR</th>
                </tr>
              </thead>
              <tbody className="font-mono tabular-nums divide-y divide-slate-100">
                {sweepData.map((p) => (
                  <tr key={p.snrDb}>
                    <td className="py-1.5 pr-3 text-slate-900">{p.snrDb > 0 ? `+${p.snrDb}` : p.snrDb}</td>
                    <td className="py-1.5 pr-3 text-right text-slate-600">{(p.berNoFec * 100).toFixed(2)}%</td>
                    <td className="py-1.5 pr-3 text-right text-amber-700">{(p.berDspFec * 100).toFixed(2)}%</td>
                    <td className="py-1.5 pr-3 text-right text-blue-700">{(p.berAiFec * 100).toFixed(2)}%</td>
                    <td className="py-1.5 pr-3 text-right">{p.pdrDsp.toFixed(0)}%</td>
                    <td className="py-1.5 text-right font-semibold text-emerald-700">{p.pdrAi.toFixed(0)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
