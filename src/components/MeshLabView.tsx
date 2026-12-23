import { useMemo, useState } from 'react';
import { Lock, Send, ShieldCheck, Unlock, WifiOff } from 'lucide-react';
import {
  assessMediaFeasibility,
  DEFAULT_MESH_NODES,
  distanceBetween,
  simulateMeshRoute,
  type MeshNode,
} from '../lib/mesh';
import { bytesToHex } from '../lib/protocol';
import { encryptAesGcm } from '../lib/crypto';

export function MeshLabView() {
  const [nodes, setNodes] = useState<MeshNode[]>(DEFAULT_MESH_NODES);
  const [maxRange, setMaxRange] = useState(4.6);
  const [initialTtl, setInitialTtl] = useState(4);
  const [encrypted, setEncrypted] = useState(true);
  const [message, setMessage] = useState('SOS: Sector B needs water');
  const [cipherPreview, setCipherPreview] = useState('A4 91 F0 3C 7B 28 E2 19 04 D5 8C 6A ... (16 B GCM tag)');
  const [activeStep, setActiveStep] = useState<number>(3);
  const [currentBitrateBps, setCurrentBitrateBps] = useState(32);

  const route = useMemo(
    () =>
      simulateMeshRoute(nodes, 1, 4, {
        maxRangeMeters: maxRange,
        initialTtl,
        maxRetriesPerHop: 3,
        hopAirTimeMs: 920,
        encrypted,
      }),
    [nodes, maxRange, initialTtl, encrypted]
  );

  const mediaAssessment = useMemo(() => assessMediaFeasibility(currentBitrateBps), [currentBitrateBps]);

  const toggleNode = (id: number) => {
    setNodes((prev) => prev.map((n) => (n.id === id ? { ...n, online: !n.online } : n)));
  };

  const updateNodeNoise = (id: number, noiseFloorDb: number) => {
    setNodes((prev) => prev.map((n) => (n.id === id ? { ...n, noiseFloorDb } : n)));
  };

  const handleDispatch = async () => {
    if (encrypted && message.trim()) {
      const enc = await encryptAesGcm(message.trim(), 'mesh-shared-key');
      setCipherPreview(`${bytesToHex(enc.ciphertextWithTag.slice(0, 14))} ... (+16 B tag)`);
    }
    setActiveStep(0);
    // Step through hops cleanly to visualize relay forwarding
    const hopCount = Math.max(1, route.hops.length);
    for (let i = 1; i <= hopCount; i++) {
      setTimeout(() => setActiveStep(i), i * 380);
    }
  };

  // Floor-plan coordinate scaling (0..10 m width, 0..4 m height)
  const svgW = 860;
  const svgH = 260;
  const sx = (x: number) => 40 + (x / 10) * (svgW - 80);
  const sy = (y: number) => 30 + (y / 4) * (svgH - 60);
  const sr = (r: number) => (r / 10) * (svgW - 80);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Controls */}
        <section className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <h2 className="text-base font-semibold text-slate-900">Multi-Hop Relay Parameters</h2>
          <p className="text-xs text-slate-600 leading-relaxed">
            Click any smartphone on the floor map to take it offline and test route resilience. Intermediate relays B and C check CRC-16 and forward encrypted frames without holding Phone D&rsquo;s key.
          </p>

          <div>
            <label htmlFor="mesh-msg" className="block text-xs font-medium text-slate-700 mb-1">
              End-to-end message (Phone A → Phone D)
            </label>
            <input
              id="mesh-msg"
              type="text"
              maxLength={60}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div>
            <div className="flex justify-between text-xs mb-1">
              <label htmlFor="mesh-range" className="font-medium text-slate-700">
                Max single-hop acoustic range
              </label>
              <span className="font-mono tabular-nums text-slate-900">{maxRange.toFixed(1)} m</span>
            </div>
            <input
              id="mesh-range"
              type="range"
              min={1.8}
              max={6.5}
              step={0.1}
              value={maxRange}
              onChange={(e) => setMaxRange(Number(e.target.value))}
              className="w-full"
            />
          </div>

          <div>
            <div className="flex justify-between text-xs mb-1">
              <label htmlFor="mesh-ttl" className="font-medium text-slate-700">
                Packet TTL (max hops)
              </label>
              <span className="font-mono tabular-nums text-slate-900">{initialTtl} hops</span>
            </div>
            <input
              id="mesh-ttl"
              type="range"
              min={1}
              max={6}
              step={1}
              value={initialTtl}
              onChange={(e) => setInitialTtl(Number(e.target.value))}
              className="w-full"
            />
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={encrypted}
              onChange={(e) => setEncrypted(e.target.checked)}
              className="rounded border-slate-300"
            />
            End-to-end AES-256-GCM (blind relays)
          </label>

          <button
            type="button"
            onClick={() => void handleDispatch()}
            className="w-full inline-flex items-center justify-center gap-2 rounded-md bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 transition-colors"
          >
            <Send className="w-4 h-4" />
            Send Packet A → D
          </button>

          <div className="pt-3 border-t border-slate-100 space-y-2.5">
            <p className="text-xs font-medium text-slate-700">Per-device ambient noise floor (dB SPL)</p>
            {nodes.map((n) => (
              <div key={n.id} className="flex items-center gap-3 text-xs">
                <button
                  type="button"
                  onClick={() => toggleNode(n.id)}
                  className={`w-20 text-left font-medium transition-colors ${
                    n.online ? 'text-slate-900' : 'text-rose-700 line-through'
                  }`}
                >
                  {n.name}
                </button>
                <input
                  type="range"
                  min={35}
                  max={85}
                  value={n.noiseFloorDb}
                  onChange={(e) => updateNodeNoise(n.id, Number(e.target.value))}
                  aria-label={`${n.name} ambient noise`}
                  className="flex-1"
                />
                <span className="font-mono tabular-nums text-slate-600 w-10 text-right">{n.noiseFloorDb}</span>
              </div>
            ))}
          </div>
        </section>

        {/* Interactive Topology & Hop Trace */}
        <section className="lg:col-span-8 space-y-5">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Indoor Acoustic Mesh Topology (10 m × 4 m)</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {route.delivered
                    ? `Active route: ${route.path.map((id) => nodes.find((n) => n.id === id)?.name).join(' → ')} · Total latency ${route.totalLatencyMs} ms · ${route.totalRetries} ARQ retries`
                    : route.failureReason}
                </p>
              </div>
              <span
                className={`text-xs font-mono font-medium ${
                  route.delivered ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                {route.delivered ? '✓ Delivered' : '✕ Unreachable'}
              </span>
            </div>

            <div className="rounded-md bg-[#0b0e17] border border-slate-800 overflow-hidden">
              <svg viewBox={`0 0 ${svgW} ${svgH}`} className="w-full h-auto block" role="img" aria-label="Multi-hop ultrasonic mesh topology">
                {/* 1-meter lab grid */}
                {Array.from({ length: 11 }).map((_, i) => (
                  <line
                    key={`gx-${i}`}
                    x1={sx(i)}
                    y1={20}
                    x2={sx(i)}
                    y2={svgH - 24}
                    stroke="rgba(148,163,184,0.12)"
                    strokeWidth="1"
                  />
                ))}
                {Array.from({ length: 5 }).map((_, i) => (
                  <line
                    key={`gy-${i}`}
                    x1={40}
                    y1={sy(i)}
                    x2={svgW - 40}
                    y2={sy(i)}
                    stroke="rgba(148,163,184,0.12)"
                    strokeWidth="1"
                  />
                ))}

                {/* Scale labels */}
                {[0, 2, 4, 6, 8, 10].map((m) => (
                  <text key={`lbl-${m}`} x={sx(m)} y={svgH - 8} fill="#64748b" fontSize="10" fontFamily="IBM Plex Mono, monospace" textAnchor="middle">
                    {m} m
                  </text>
                ))}

                {/* Acoustic range circles around online nodes */}
                {nodes.map(
                  (n) =>
                    n.online && (
                      <circle
                        key={`ring-${n.id}`}
                        cx={sx(n.x)}
                        cy={sy(n.y)}
                        r={sr(maxRange)}
                        fill="rgba(37,99,235,0.06)"
                        stroke="rgba(56,189,248,0.22)"
                        strokeDasharray="4 4"
                      />
                    )
                )}

                {/* Pairwise distance hint edges */}
                {nodes.slice(0, -1).map((a, idx) => {
                  const b = nodes[idx + 1];
                  const d = distanceBetween(a, b);
                  const inRange = a.online && b.online && d <= maxRange;
                  return (
                    <text
                      key={`dist-${a.id}-${b.id}`}
                      x={(sx(a.x) + sx(b.x)) / 2}
                      y={(sy(a.y) + sy(b.y)) / 2 - 12}
                      fill={inRange ? '#94a3b8' : '#f87171'}
                      fontSize="10"
                      fontFamily="IBM Plex Mono, monospace"
                      textAnchor="middle"
                    >
                      {d.toFixed(1)} m
                    </text>
                  );
                })}

                {/* Active multi-hop links */}
                {route.hops.map((hop, idx) => {
                  const from = nodes.find((n) => n.id === hop.fromId)!;
                  const to = nodes.find((n) => n.id === hop.toId)!;
                  const lit = idx < activeStep;
                  return (
                    <line
                      key={`hop-${hop.fromId}-${hop.toId}`}
                      x1={sx(from.x)}
                      y1={sy(from.y)}
                      x2={sx(to.x)}
                      y2={sy(to.y)}
                      stroke={!hop.delivered ? '#f43f5e' : lit ? '#34d399' : '#38bdf8'}
                      strokeWidth={lit ? 3 : 2}
                      strokeDasharray={hop.delivered ? undefined : '6 4'}
                    />
                  );
                })}

                {/* Clickable phone nodes */}
                {nodes.map((n) => {
                  const fill = !n.online
                    ? '#334155'
                    : n.role === 'source'
                    ? '#2563eb'
                    : n.role === 'destination'
                    ? '#059669'
                    : '#0f172a';
                  const stroke = !n.online ? '#ef4444' : n.role === 'relay' ? '#38bdf8' : '#ffffff';
                  return (
                    <g
                      key={n.id}
                      onClick={() => toggleNode(n.id)}
                      className="cursor-pointer"
                      role="button"
                      tabIndex={0}
                      aria-label={`Toggle ${n.name} (${n.online ? 'online' : 'offline'})`}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') toggleNode(n.id);
                      }}
                    >
                      <rect
                        x={sx(n.x) - 22}
                        y={sy(n.y) - 32}
                        width={44}
                        height={64}
                        rx={8}
                        fill={fill}
                        stroke={stroke}
                        strokeWidth={2}
                      />
                      <text
                        x={sx(n.x)}
                        y={sy(n.y) - 2}
                        fill="#f8fafc"
                        fontSize="12"
                        fontWeight="600"
                        fontFamily="IBM Plex Sans, sans-serif"
                        textAnchor="middle"
                      >
                        {n.name.replace('Phone ', '')}
                      </text>
                      <text
                        x={sx(n.x)}
                        y={sy(n.y) + 14}
                        fill="#cbd5e1"
                        fontSize="9"
                        fontFamily="IBM Plex Mono, monospace"
                        textAnchor="middle"
                      >
                        {!n.online ? 'OFF' : n.role === 'relay' ? 'RELAY' : n.role === 'source' ? 'TX' : 'RX'}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>

            {/* Zero-knowledge relay forwarding table */}
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-800">Hop-by-Hop Packet & Relay Privacy Trace</h3>
              {route.hops.length === 0 ? (
                <div className="flex items-center gap-2 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded px-3 py-2.5">
                  <WifiOff className="w-4 h-4 shrink-0" />
                  {route.failureReason}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs border-collapse text-left">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-2 pr-3 font-medium">Hop</th>
                        <th className="py-2 pr-3 font-medium text-right">Dist</th>
                        <th className="py-2 pr-3 font-medium text-right">Link Est.</th>
                        <th className="py-2 pr-3 font-medium text-right">TTL</th>
                        <th className="py-2 pr-3 font-medium text-right">ARQ Retries</th>
                        <th className="py-2 pr-3 font-medium text-right">Latency</th>
                        <th className="py-2 font-medium">Visible Payload at Receiver</th>
                      </tr>
                    </thead>
                    <tbody className="font-mono tabular-nums divide-y divide-slate-100">
                      {route.hops.map((h) => (
                        <tr key={`${h.fromId}-${h.toId}`}>
                          <td className="py-2.5 pr-3 text-slate-900 whitespace-nowrap">
                            {h.fromName} → {h.toName}
                          </td>
                          <td className="py-2.5 pr-3 text-right">{h.distanceMeters.toFixed(1)} m</td>
                          <td className="py-2.5 pr-3 text-right">{h.linkQualityPct}%</td>
                          <td className="py-2.5 pr-3 text-right">{h.ttlRemaining}</td>
                          <td className="py-2.5 pr-3 text-right">{h.retriesUsed}</td>
                          <td className="py-2.5 pr-3 text-right">{h.latencyMs} ms</td>
                          <td className="py-2.5 font-sans">
                            {!h.delivered ? (
                              <span className="text-rose-700 font-medium">Dropped ({h.statusNote})</span>
                            ) : h.canDecrypt ? (
                              <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium">
                                {encrypted ? <ShieldCheck className="w-3.5 h-3.5 shrink-0" /> : <Unlock className="w-3.5 h-3.5 shrink-0" />}
                                {message}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 text-slate-600 font-mono text-[11px]">
                                <Lock className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                                {cipherPreview}
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {/* Honest Voice & Video Bandwidth Feasibility Panel */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Honest Bandwidth Feasibility: Text vs Voice vs Video</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Acoustic links over ~2 kHz usable smartphone bandwidth are physically limited by Shannon&rsquo;s theorem C = B log₂(1 + SNR).
                </p>
              </div>
              <div className="flex items-center gap-2 text-xs">
                <label htmlFor="bw-slider" className="text-slate-600 whitespace-nowrap">
                  Assumed link rate:
                </label>
                <input
                  id="bw-slider"
                  type="range"
                  min={15}
                  max={1200}
                  step={5}
                  value={currentBitrateBps}
                  onChange={(e) => setCurrentBitrateBps(Number(e.target.value))}
                  className="w-28"
                />
                <span className="font-mono tabular-nums font-semibold text-slate-900 w-16 text-right">
                  {currentBitrateBps} bps
                </span>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3 font-medium">Traffic Class</th>
                    <th className="py-2 pr-3 font-medium text-right">Required</th>
                    <th className="py-2 pr-3 font-medium text-right">Capacity Ratio</th>
                    <th className="py-2 pr-3 font-medium">Feasible</th>
                    <th className="py-2 font-medium">Engineering Assessment</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {mediaAssessment.map((row) => (
                    <tr key={row.mode}>
                      <td className="py-2.5 pr-3 font-medium text-slate-900 whitespace-nowrap">{row.mode}</td>
                      <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-700">{row.requiredBps} bps</td>
                      <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-700">{row.ratioOfCurrentLink.toFixed(2)}×</td>
                      <td className={`py-2.5 pr-3 font-mono font-medium whitespace-nowrap ${row.feasibleNow ? 'text-emerald-700' : 'text-amber-700'}`}>
                        {row.feasibleNow ? '✓ Yes' : '▲ Future R&D'}
                      </td>
                      <td className="py-2.5 text-slate-600">{row.verdict}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
