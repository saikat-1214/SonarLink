import { useEffect, useState } from 'react';
import {
  runSnrSweep,
  type BandPreset,
  type DeviceProfileId,
  type ModulationScheme,
  type SweepPoint,
} from './lib/dsp';
import { LiveLinkView } from './components/LiveLinkView';
import { TransceiverView, type TrialRecord } from './components/TransceiverView';
import { MeshLabView } from './components/MeshLabView';
import { AiRecoveryView } from './components/AiRecoveryView';
import { BlueprintsView } from './components/BlueprintsView';
import { ResearchView } from './components/ResearchView';

type TabId = 'live' | 'transceiver' | 'mesh' | 'ai' | 'blueprints' | 'research';

const TRIALS_KEY = 'sonarlink_trials_v1';
const PHASES_KEY = 'sonarlink_phases_v1';

const NAV_ITEMS: { id: TabId; label: string }[] = [
  { id: 'live', label: 'Live Link' },
  { id: 'transceiver', label: 'Transceiver' },
  { id: 'mesh', label: 'Mesh Lab' },
  { id: 'ai', label: 'AI Recovery' },
  { id: 'blueprints', label: 'Blueprints' },
  { id: 'research', label: 'Research' },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>('live');
  const [deviceProfile, setDeviceProfile] = useState<DeviceProfileId>('midrange');
  const [band, setBand] = useState<BandPreset>('ultrasonic_18k');
  const [modulation, setModulation] = useState<ModulationScheme>('bfsk');

  const [trials, setTrials] = useState<TrialRecord[]>(() => {
    try {
      const raw = localStorage.getItem(TRIALS_KEY);
      return raw ? (JSON.parse(raw) as TrialRecord[]) : [];
    } catch {
      return [];
    }
  });

  const [completedPhases, setCompletedPhases] = useState<number[]>(() => {
    try {
      const raw = localStorage.getItem(PHASES_KEY);
      return raw ? (JSON.parse(raw) as number[]) : [1];
    } catch {
      return [1];
    }
  });

  const [sweepData, setSweepData] = useState<SweepPoint[]>(() =>
    runSnrSweep(
      {
        sampleRate: 48000,
        band: 'ultrasonic_18k',
        modulation: 'bfsk',
        symbolDurationMs: 20,
        distanceMeters: 1.8,
        multipathGain: 0.32,
        multipathDelayMs: 6.5,
        deviceProfile: 'midrange',
        fecEnabled: true,
        aiRecoveryEnabled: true,
      },
      [-22, -19, -16, -13, -10, -7, -4, -1, 2],
      5
    )
  );
  const [sweeping, setSweeping] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(TRIALS_KEY, JSON.stringify(trials.slice(0, 40)));
    } catch {
      // ignore storage quota failures
    }
  }, [trials]);

  useEffect(() => {
    try {
      localStorage.setItem(PHASES_KEY, JSON.stringify(completedPhases));
    } catch {
      // ignore storage quota failures
    }
  }, [completedPhases]);

  const handleRunSweep = () => {
    setActiveTab('ai');
    setSweeping(true);
    setTimeout(() => {
      const points = runSnrSweep(
        {
          sampleRate: 48000,
          band,
          modulation,
          symbolDurationMs: 20,
          distanceMeters: 1.8,
          multipathGain: 0.32,
          multipathDelayMs: 6.5,
          deviceProfile,
          fecEnabled: true,
          aiRecoveryEnabled: true,
        },
        [-22, -19, -16, -13, -10, -7, -4, -1, 2],
        5
      );
      setSweepData(points);
      setSweeping(false);
    }, 20);
  };

  const handleTogglePhase = (phaseId: number) => {
    setCompletedPhases((prev) =>
      prev.includes(phaseId) ? prev.filter((id) => id !== phaseId) : [...prev, phaseId].sort((a, b) => a - b)
    );
  };

  return (
    <div className="min-h-screen bg-[#f8fafc] text-slate-900 flex flex-col">
      {/* Strict 3-zone Top Bar Contract */}
      <header className="sticky top-0 z-20 bg-white border-b border-slate-200">
        <div className="max-w-[1360px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4 sm:gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('live');
            }}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            SonarLink
          </a>

          {/* Zone 2: Clean single-line text nav links */}
          <nav className="hidden md:flex items-center gap-5 text-sm font-medium text-slate-600" aria-label="Primary">
            {NAV_ITEMS.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'border-blue-600 text-slate-900'
                      : 'border-transparent hover:text-slate-900 hover:border-slate-300'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: 1 primary action */}
          <button
            type="button"
            disabled={sweeping}
            onClick={handleRunSweep}
            className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 rounded-md hover:bg-blue-700 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
          >
            {sweeping ? 'Sweeping...' : 'Run Sweep'}
          </button>
        </div>

        {/* Compact mobile nav row */}
        <nav className="md:hidden flex items-center gap-4 px-4 pb-2 overflow-x-auto text-xs font-medium text-slate-600" aria-label="Mobile navigation">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`py-1 border-b-2 whitespace-nowrap shrink-0 ${
                activeTab === item.id ? 'border-blue-600 text-slate-900' : 'border-transparent'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </header>

      <main className="flex-1 max-w-[1360px] w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* Concise editorial intro heading */}
        <div className="flex flex-wrap items-baseline justify-between gap-2 pb-4 border-b border-slate-200">
          <div>
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900">
              Ultrasonic Offline Acoustic Communication Lab
            </h1>
            <p className="text-sm text-slate-600 mt-1 max-w-3xl">
              Real speaker-to-microphone messaging with chirp sync and auto-relay, plus a link simulator, AI signal-recovery benchmark, and Python/Android implementation kit.
            </p>
          </div>
          <p className="text-xs text-slate-500 whitespace-nowrap">
            48 kHz PCM · 2.0–18.6 kHz · Live TX / RX / Relay
          </p>
        </div>

        {activeTab === 'live' && <LiveLinkView />}

        {activeTab === 'transceiver' && (
          <TransceiverView
            deviceProfile={deviceProfile}
            onChangeDevice={setDeviceProfile}
            band={band}
            onChangeBand={setBand}
            modulation={modulation}
            onChangeModulation={setModulation}
            trials={trials}
            onAddTrial={(t) => setTrials((prev) => [t, ...prev])}
            onClearTrials={() => setTrials([])}
          />
        )}

        {activeTab === 'mesh' && <MeshLabView />}

        {activeTab === 'ai' && (
          <AiRecoveryView
            sweepData={sweepData}
            sweeping={sweeping}
            onRunSweep={handleRunSweep}
            band={band}
            modulation={modulation}
            deviceProfile={deviceProfile}
          />
        )}

        {activeTab === 'blueprints' && <BlueprintsView />}

        {activeTab === 'research' && (
          <ResearchView completedPhases={completedPhases} onTogglePhase={handleTogglePhase} />
        )}
      </main>

      <footer className="border-t border-slate-200 bg-white mt-8">
        <div className="max-w-[1360px] mx-auto px-4 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <span>SonarLink Lab — Acoustic Engineering &amp; Mesh Research Workbench</span>
          <span>Use &ldquo;Audible (2.0–2.9 kHz)&rdquo; first to verify framing by ear before switching to 16.5–18.6 kHz.</span>
        </div>
      </footer>
    </div>
  );
}
