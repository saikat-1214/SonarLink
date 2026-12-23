import { CheckSquare, Square } from 'lucide-react';
import {
  PATENT_DIRECTIONS,
  PRIOR_ART_MATRIX,
  RESEARCH_REFERENCES,
  ROADMAP_PHASES,
  STARTUP_EVALUATION,
} from '../lib/blueprints';

interface ResearchViewProps {
  completedPhases: number[];
  onTogglePhase: (phaseId: number) => void;
}

export function ResearchView({ completedPhases, onTogglePhase }: ResearchViewProps) {
  const pctDone = Math.round((completedPhases.length / ROADMAP_PHASES.length) * 100);

  return (
    <div className="space-y-6">
      {/* Prior Art Comparison */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Prior Art & Existing Ultrasonic Technologies</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Acoustic smartphone messaging is not new. A strong final-year thesis clearly differentiates its contribution: cross-device adaptation, CRC-gated neural denoising, and blind multi-hop forwarding.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-3 font-medium">System / Protocol</th>
                <th className="py-2 pr-3 font-medium">Era</th>
                <th className="py-2 pr-3 font-medium">Band</th>
                <th className="py-2 pr-3 font-medium">Bitrate</th>
                <th className="py-2 pr-3 font-medium">Multi-Hop</th>
                <th className="py-2 pr-3 font-medium">AI Recovery</th>
                <th className="py-2 font-medium">Known Limitation</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {PRIOR_ART_MATRIX.map((r) => {
                const isOurs = r.system.startsWith('SonarLink');
                return (
                  <tr key={r.system} className={isOurs ? 'bg-blue-50/60' : undefined}>
                    <td className="py-2.5 pr-3 font-medium text-slate-900 whitespace-nowrap">{r.system}</td>
                    <td className="py-2.5 pr-3 font-mono whitespace-nowrap text-slate-600">{r.year}</td>
                    <td className="py-2.5 pr-3 font-mono whitespace-nowrap text-slate-700">{r.band}</td>
                    <td className="py-2.5 pr-3 font-mono whitespace-nowrap text-slate-700">{r.bitrate}</td>
                    <td className="py-2.5 pr-3 text-slate-700">{r.multiHop}</td>
                    <td className="py-2.5 pr-3 text-slate-700">{r.aiRecovery}</td>
                    <td className="py-2.5 text-slate-600">{r.keyLimitation}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* 8-Phase Interactive Engineering Roadmap */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">8-Phase Prototype Execution Tracker</h2>
            <p className="text-xs text-slate-600 mt-0.5">
              Click phases as you complete them in your lab. Progress persists locally in this browser.
            </p>
          </div>
          <span className="font-mono tabular-nums text-xs font-semibold text-slate-900">
            {completedPhases.length} / {ROADMAP_PHASES.length} ({pctDone}%)
          </span>
        </div>

        <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
          <div
            className="h-full bg-blue-600 transition-all duration-200"
            style={{ width: `${pctDone}%` }}
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {ROADMAP_PHASES.map((phase) => {
            const done = completedPhases.includes(phase.id);
            return (
              <button
                key={phase.id}
                type="button"
                onClick={() => onTogglePhase(phase.id)}
                className={`text-left rounded-md border p-3.5 transition-colors flex items-start gap-3 ${
                  done ? 'border-emerald-300 bg-emerald-50/50' : 'border-slate-200 bg-slate-50 hover:bg-slate-100'
                }`}
              >
                {done ? (
                  <CheckSquare className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                ) : (
                  <Square className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                )}
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-slate-900">{phase.title}</p>
                  <p className="text-[11px] text-slate-600 leading-snug">{phase.deliverable}</p>
                  <p className="text-[11px] font-mono text-slate-500">Target: {phase.metric}</p>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Patents & Startup Feasibility */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <h2 className="text-base font-semibold text-slate-900">Patent Research Directions</h2>
          <div className="space-y-3">
            {PATENT_DIRECTIONS.map((p) => (
              <div key={p.title} className="border-b border-slate-100 last:border-b-0 pb-3 last:pb-0 space-y-1">
                <h3 className="text-xs font-semibold text-slate-900">{p.title}</h3>
                <p className="text-xs text-slate-600 leading-relaxed">{p.angle}</p>
                <p className="text-[11px] font-medium text-blue-700">Novelty focus: {p.novelty}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <h2 className="text-base font-semibold text-slate-900">Startup Feasibility & Market Reality</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-1.5 pr-3 font-medium">Use Case</th>
                  <th className="py-1.5 pr-3 font-medium">Demand</th>
                  <th className="py-1.5 font-medium">Realistic Fit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {STARTUP_EVALUATION.map((row) => (
                  <tr key={row.segment}>
                    <td className="py-2 pr-3 font-medium text-slate-900">{row.segment}</td>
                    <td className="py-2 pr-3 whitespace-nowrap text-slate-600">{row.demand}</td>
                    <td className="py-2 text-slate-600 leading-snug">{row.fit}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* Foundational Academic References */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
        <h2 className="text-base font-semibold text-slate-900">Foundational Literature & Standards</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {RESEARCH_REFERENCES.map((ref) => (
            <div key={ref.title} className="border border-slate-200 rounded-md p-3.5 space-y-1">
              <p className="text-xs font-semibold text-slate-900">{ref.title}</p>
              <p className="text-[11px] text-slate-600">{ref.authors} · <span className="italic">{ref.venue}</span></p>
              <p className="text-[11px] text-slate-500">{ref.focus}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
