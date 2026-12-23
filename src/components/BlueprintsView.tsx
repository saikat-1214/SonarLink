import { useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import { CODE_BLUEPRINTS, HARDWARE_BOM_INR } from '../lib/blueprints';

export function BlueprintsView() {
  const [selectedCodeId, setSelectedCodeId] = useState(CODE_BLUEPRINTS[0].id);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const activeBlueprint = CODE_BLUEPRINTS.find((b) => b.id === selectedCodeId) ?? CODE_BLUEPRINTS[0];

  const handleCopy = async () => {
    await navigator.clipboard.writeText(activeBlueprint.code);
    setCopiedId(activeBlueprint.id);
    setTimeout(() => setCopiedId(null), 1600);
  };

  const handleDownload = () => {
    const blob = new Blob([activeBlueprint.code], { type: 'text/plain;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = activeBlueprint.filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const totalLow = HARDWARE_BOM_INR.reduce((s, r) => s + r.costInrLow, 0);
  const totalHigh = HARDWARE_BOM_INR.reduce((s, r) => s + r.costInrHigh, 0);

  return (
    <div className="space-y-6">
      {/* System Architecture Block Diagram */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">End-to-End Ultrasonic Transceiver Architecture</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Symmetric offline pipeline from message entry to speaker emission, acoustic propagation through air, neural preprocessing, and verified decryption.
          </p>
        </div>

        <div className="overflow-x-auto">
          <svg viewBox="0 0 920 245" className="w-full min-w-[720px] h-auto" role="img" aria-label="Transmitter, acoustic channel, and receiver block diagram">
            <defs>
              <marker id="arrowHead" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
                <polygon points="0 0, 8 3, 0 6" fill="#475569" />
              </marker>
            </defs>

            {/* Transmitter row */}
            <text x="16" y="20" fontSize="11" fontWeight="600" fill="#1e293b" fontFamily="IBM Plex Sans, sans-serif">
              Transmitter Pipeline (Phone A)
            </text>
            {[
              { x: 16, label: 'Text Input', sub: 'UTF-8 Bytes' },
              { x: 164, label: 'AES-256-GCM', sub: 'IV + Auth Tag' },
              { x: 312, label: 'Frame + CRC-16', sub: 'Sync · TTL · Seq' },
              { x: 460, label: 'Hamming(7,4)', sub: 'FEC Parity' },
              { x: 608, label: 'BFSK / OFDM-4', sub: '17–19.8 kHz' },
              { x: 756, label: 'Phone Speaker', sub: '48 kHz PCM' },
            ].map((box, i) => (
              <g key={box.label}>
                <rect x={box.x} y={32} width={128} height={54} rx={6} fill={i === 5 ? '#eff6ff' : '#f8fafc'} stroke={i === 5 ? '#2563eb' : '#cbd5e1'} strokeWidth="1.4" />
                <text x={box.x + 64} y={55} textAnchor="middle" fontSize="11" fontWeight="600" fill="#0f172a">
                  {box.label}
                </text>
                <text x={box.x + 64} y={72} textAnchor="middle" fontSize="10" fill="#475569" fontFamily="IBM Plex Mono, monospace">
                  {box.sub}
                </text>
                {i < 5 && (
                  <line x1={box.x + 128} y1={59} x2={box.x + 148} y2={59} stroke="#475569" strokeWidth="1.4" markerEnd="url(#arrowHead)" />
                )}
              </g>
            ))}

            {/* Air Channel connector */}
            <line x1={820} y1={86} x2={820} y2={166} stroke="#d97706" strokeWidth="1.8" strokeDasharray="4 3" markerEnd="url(#arrowHead)" />
            <rect x={410} y={108} width={385} height={28} rx={4} fill="#fffbeb" stroke="#f59e0b" strokeWidth="1" />
            <text x={602} y={126} textAnchor="middle" fontSize="10" fontWeight="500" fill="#92400e" fontFamily="IBM Plex Mono, monospace">
              Air Channel: 1/d² Loss · Absorption · Echoes · Crowd Noise
            </text>

            {/* Receiver row */}
            <text x="16" y="160" fontSize="11" fontWeight="600" fill="#1e293b" fontFamily="IBM Plex Sans, sans-serif">
              Receiver Pipeline (Relays check CRC only · Phone D decrypts)
            </text>
            {[
              { x: 756, label: 'MEMS Mic', sub: 'UNPROCESSED' },
              { x: 608, label: 'AI Denoiser', sub: '1D CRNN Mask' },
              { x: 460, label: 'Chirp Sync', sub: 'Goertzel Bank' },
              { x: 312, label: 'FEC + CRC-16', sub: 'Drop or ARQ' },
              { x: 164, label: 'AES-GCM Open', sub: 'Phone D Only' },
              { x: 16, label: 'Verified Text', sub: 'Or Forward' },
            ].map((box, i) => (
              <g key={box.label}>
                <rect x={box.x} y={172} width={128} height={54} rx={6} fill={i === 1 ? '#ecfdf5' : '#f8fafc'} stroke={i === 1 ? '#059669' : '#cbd5e1'} strokeWidth="1.4" />
                <text x={box.x + 64} y={195} textAnchor="middle" fontSize="11" fontWeight="600" fill="#0f172a">
                  {box.label}
                </text>
                <text x={box.x + 64} y={212} textAnchor="middle" fontSize="10" fill="#475569" fontFamily="IBM Plex Mono, monospace">
                  {box.sub}
                </text>
                {i < 5 && (
                  <line x1={box.x} y1={199} x2={box.x - 20} y2={199} stroke="#475569" strokeWidth="1.4" markerEnd="url(#arrowHead)" />
                )}
              </g>
            ))}
          </svg>
        </div>
      </section>

      {/* Core Mathematical Equations */}
      <section className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          {
            title: 'Shannon–Hartley Limit',
            eq: 'C = B · log₂(1 + SNR)',
            note: 'With ~2 kHz usable smartphone near-ultrasonic bandwidth and 10 dB SNR, theoretical upper ceiling is ~6.9 kbps; real FSK with FEC runs far lower.',
          },
          {
            title: 'Orthogonal FSK Spacing',
            eq: 'Δf ≥ 1 / T_sym',
            note: 'For a 25 ms symbol window, minimum orthogonal tone spacing is 40 Hz. Using 450–900 Hz guards against Doppler shift & speaker ringing.',
          },
          {
            title: 'Atmospheric Attenuation',
            eq: 'L(d) ≈ 20 log₁₀(d) + α(f)·d',
            note: 'High-frequency acoustic waves attenuate faster in air (ISO 9613-1 trend), limiting practical single-hop phone links to roughly 1–5 m indoors.',
          },
          {
            title: 'Hamming(7,4) Syndrome',
            eq: 's = H · rᵀ (mod 2)',
            note: 'Adds 3 parity bits per 4 data bits (43% overhead) to locate and flip any single-bit error per 7-bit codeword before CRC-16 verification.',
          },
        ].map((card) => (
          <div key={card.title} className="bg-white border border-slate-200 rounded-lg p-4 space-y-2">
            <h3 className="text-xs font-semibold text-slate-900">{card.title}</h3>
            <p className="font-mono text-sm font-semibold text-blue-700 bg-slate-50 border border-slate-200 rounded px-2.5 py-2">
              {card.eq}
            </p>
            <p className="text-[11px] text-slate-600 leading-relaxed">{card.note}</p>
          </div>
        ))}
      </section>

      {/* Working Code Blueprints */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Code blueprints">
            {CODE_BLUEPRINTS.map((bp) => (
              <button
                key={bp.id}
                type="button"
                role="tab"
                aria-selected={selectedCodeId === bp.id}
                onClick={() => setSelectedCodeId(bp.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  selectedCodeId === bp.id
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {bp.filename}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              {copiedId === activeBlueprint.id ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedId === activeBlueprint.id ? 'Copied' : 'Copy Code'}
            </button>
            <button
              type="button"
              onClick={handleDownload}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-blue-600 text-xs font-medium text-white hover:bg-blue-700"
            >
              <Download className="w-3.5 h-3.5" />
              Download
            </button>
          </div>
        </div>

        <div className="px-4 py-3 bg-slate-50 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">{activeBlueprint.title}</h3>
          <p className="text-xs text-slate-600 mt-0.5">{activeBlueprint.summary}</p>
        </div>

        <pre className="code-scroll m-0 p-4 bg-[#0b0e17] text-slate-100 text-xs font-mono leading-relaxed overflow-x-auto max-h-[460px]">
          <code>{activeBlueprint.code}</code>
        </pre>
      </section>

      {/* Hardware BOM in Indian Rupees */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Hardware Requirements & Cost Estimate (INR)</h2>
            <p className="text-xs text-slate-600 mt-0.5">
              Start with ₹0 using existing Android phones and a laptop; add calibrated measurement or 40 kHz transducer hardware only in later phases.
            </p>
          </div>
          <span className="font-mono tabular-nums text-xs font-semibold text-slate-900">
            Optional Lab Kit: ₹{totalLow.toLocaleString('en-IN')} – ₹{totalHigh.toLocaleString('en-IN')}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-3 font-medium">Component</th>
                <th className="py-2 pr-3 font-medium">Phase</th>
                <th className="py-2 pr-3 font-medium">Engineering Purpose</th>
                <th className="py-2 pr-3 font-medium text-right">Est. Cost (₹)</th>
                <th className="py-2 font-medium">Key Constraint / Note</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {HARDWARE_BOM_INR.map((row) => (
                <tr key={row.item}>
                  <td className="py-2.5 pr-3 font-medium text-slate-900">{row.item}</td>
                  <td className="py-2.5 pr-3 font-mono whitespace-nowrap text-slate-600">{row.phase}</td>
                  <td className="py-2.5 pr-3 text-slate-700">{row.purpose}</td>
                  <td className="py-2.5 pr-3 text-right font-mono tabular-nums whitespace-nowrap text-slate-900">
                    {row.costInrLow === 0 && row.costInrHigh === 0
                      ? '₹0 (owned)'
                      : `₹${row.costInrLow.toLocaleString('en-IN')}–₹${row.costInrHigh.toLocaleString('en-IN')}`}
                  </td>
                  <td className="py-2.5 text-slate-600">{row.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
