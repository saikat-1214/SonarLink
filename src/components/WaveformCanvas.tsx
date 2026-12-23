import { useEffect, useRef, useState } from 'react';
import {
  deviceFrequencyResponseDb,
  getCarrierFrequencies,
  type BandPreset,
  type DeviceProfileId,
  type ModulationScheme,
} from '../lib/dsp';

interface WaveformCanvasProps {
  mode: 'time' | 'spectrum' | 'mic';
  txSignal: Float32Array;
  rxSignal: Float32Array;
  aiSignal: Float32Array;
  txSpectrum: { freqHz: number; db: number }[];
  rxSpectrum: { freqHz: number; db: number }[];
  aiSpectrum: { freqHz: number; db: number }[];
  sampleRate: number;
  band: BandPreset;
  modulation: ModulationScheme;
  deviceProfile: DeviceProfileId;
  showTx: boolean;
  showRx: boolean;
  showAi: boolean;
  micSpectrum: Uint8Array | null;
  micSampleRate: number;
}

export function WaveformCanvas({
  mode,
  txSignal,
  rxSignal,
  aiSignal,
  txSpectrum,
  rxSpectrum,
  aiSpectrum,
  sampleRate,
  band,
  modulation,
  deviceProfile,
  showTx,
  showRx,
  showAi,
  micSpectrum,
  micSampleRate,
}: WaveformCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hoverInfo, setHoverInfo] = useState<string | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(300, Math.floor(rect.width));
    const height = Math.max(220, Math.floor(rect.height));

    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Instrument dark slate background
    ctx.fillStyle = '#0b0e17';
    ctx.fillRect(0, 0, width, height);

    const padLeft = 52;
    const padRight = 18;
    const padTop = 24;
    const padBottom = 34;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;

    // Subtle calibration grid
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = padTop + (i / 4) * plotH;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + plotW, y);
      ctx.stroke();
    }
    for (let i = 0; i <= 6; i++) {
      const x = padLeft + (i / 6) * plotW;
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, padTop + plotH);
      ctx.stroke();
    }

    ctx.font = '11px "IBM Plex Mono", monospace';
    ctx.fillStyle = '#94a3b8';

    if (mode === 'time') {
      // Show a zoomed 8 ms slice in the middle of the frame so carriers remain readable
      const sliceLen = Math.min(txSignal.length, Math.floor(sampleRate * 0.008));
      const start = Math.max(0, Math.floor((txSignal.length - sliceLen) / 3));

      // Y labels
      const yLabels = ['+1.5', '+0.75', '0.0', '-0.75', '-1.5'];
      yLabels.forEach((lbl, idx) => {
        ctx.textAlign = 'right';
        ctx.fillText(lbl, padLeft - 8, padTop + (idx / 4) * plotH + 4);
      });

      // X labels
      const durMs = (sliceLen / sampleRate) * 1000;
      for (let i = 0; i <= 6; i++) {
        ctx.textAlign = 'center';
        ctx.fillText(`${((i / 6) * durMs).toFixed(1)} ms`, padLeft + (i / 6) * plotW, height - 12);
      }

      const drawTrace = (arr: Float32Array, color: string, lineWidth: number, alpha = 1) => {
        if (sliceLen < 2) return;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.beginPath();
        for (let i = 0; i < sliceLen; i++) {
          const x = padLeft + (i / (sliceLen - 1)) * plotW;
          const clamped = Math.max(-1.5, Math.min(1.5, arr[start + i] ?? 0));
          const y = padTop + ((1.5 - clamped) / 3.0) * plotH;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.restore();
      };

      if (showRx) drawTrace(rxSignal, '#f59e0b', 1.15, 0.72);
      if (showTx) drawTrace(txSignal, '#38bdf8', 1.5, 0.9);
      if (showAi) drawTrace(aiSignal, '#34d399', 1.75, 0.95);
    } else if (mode === 'spectrum') {
      const nyquist = sampleRate / 2;
      const yDb = ['+6 dB', '-12', '-30', '-48', '-68'];
      yDb.forEach((lbl, idx) => {
        ctx.textAlign = 'right';
        ctx.fillText(lbl, padLeft - 8, padTop + (idx / 4) * plotH + 4);
      });
      for (let i = 0; i <= 6; i++) {
        const khz = ((i / 6) * nyquist) / 1000;
        ctx.textAlign = 'center';
        ctx.fillText(`${khz.toFixed(0)} kHz`, padLeft + (i / 6) * plotW, height - 12);
      }

      // Highlight active carrier frequencies
      const carriers = getCarrierFrequencies(band, modulation);
      ctx.save();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
      ctx.setLineDash([4, 4]);
      for (const f of carriers) {
        const x = padLeft + (Math.min(nyquist, f) / nyquist) * plotW;
        ctx.beginPath();
        ctx.moveTo(x, padTop);
        ctx.lineTo(x, padTop + plotH);
        ctx.stroke();
      }
      ctx.restore();

      const drawSpec = (pts: { freqHz: number; db: number }[], color: string, lineWidth: number, dash: number[] = []) => {
        if (pts.length < 2) return;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.setLineDash(dash);
        ctx.beginPath();
        pts.forEach((pt, idx) => {
          const x = padLeft + (pt.freqHz / nyquist) * plotW;
          const norm = (6 - Math.max(-68, Math.min(6, pt.db))) / 74;
          const y = padTop + norm * plotH;
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.restore();
      };

      // Overlay phone speaker/mic roll-off response curve
      const hwCurve: { freqHz: number; db: number }[] = [];
      for (let i = 0; i < 64; i++) {
        const f = (i / 63) * nyquist;
        hwCurve.push({ freqHz: f, db: deviceFrequencyResponseDb(f, deviceProfile) });
      }
      drawSpec(hwCurve, '#94a3b8', 1.2, [6, 4]);

      if (showRx) drawSpec(rxSpectrum, '#f59e0b', 1.4);
      if (showTx) drawSpec(txSpectrum, '#38bdf8', 1.6);
      if (showAi) drawSpec(aiSpectrum, '#34d399', 1.8);
    } else {
      // Live microphone FFT spectrum
      const nyquist = micSampleRate / 2;
      const yDb = ['0 dB', '-25%', '-50%', '-75%', '-100%'];
      yDb.forEach((lbl, idx) => {
        ctx.textAlign = 'right';
        ctx.fillText(lbl, padLeft - 8, padTop + (idx / 4) * plotH + 4);
      });
      for (let i = 0; i <= 6; i++) {
        const khz = ((i / 6) * nyquist) / 1000;
        ctx.textAlign = 'center';
        ctx.fillText(`${khz.toFixed(0)} kHz`, padLeft + (i / 6) * plotW, height - 12);
      }

      if (micSpectrum && micSpectrum.length > 0) {
        const bars = Math.min(96, micSpectrum.length);
        const step = micSpectrum.length / bars;
        ctx.fillStyle = '#06b6d4';
        for (let b = 0; b < bars; b++) {
          const val = micSpectrum[Math.floor(b * step)] / 255;
          const barW = Math.max(2, plotW / bars - 1.5);
          const barH = val * plotH;
          const x = padLeft + (b / bars) * plotW;
          const y = padTop + plotH - barH;
          ctx.fillRect(x, y, barW, barH);
        }
      } else {
        ctx.fillStyle = '#94a3b8';
        ctx.textAlign = 'center';
        ctx.font = '13px "IBM Plex Sans", sans-serif';
        ctx.fillText(
          'Click "Monitor Mic" to stream live unprocessed frequency energy up to Nyquist',
          padLeft + plotW / 2,
          padTop + plotH / 2
        );
      }
    }

    // Axes border
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(padLeft, padTop, plotW, plotH);
  }, [
    mode,
    txSignal,
    rxSignal,
    aiSignal,
    txSpectrum,
    rxSpectrum,
    aiSpectrum,
    sampleRate,
    band,
    modulation,
    deviceProfile,
    showTx,
    showRx,
    showAi,
    micSpectrum,
    micSampleRate,
  ]);

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const padLeft = 52;
    const padRight = 18;
    const plotW = Math.max(1, rect.width - padLeft - padRight);
    const frac = Math.max(0, Math.min(1, (x - padLeft) / plotW));

    if (mode === 'time') {
      const sliceLen = Math.min(txSignal.length, Math.floor(sampleRate * 0.008));
      const ms = frac * ((sliceLen / sampleRate) * 1000);
      setHoverInfo(`t = ${ms.toFixed(2)} ms`);
    } else {
      const nyquist = mode === 'mic' ? micSampleRate / 2 : sampleRate / 2;
      const khz = (frac * nyquist) / 1000;
      setHoverInfo(`f = ${khz.toFixed(2)} kHz`);
    }
  };

  return (
    <div className="relative w-full h-72 bg-[#0b0e17] rounded-md overflow-hidden border border-slate-800">
      <canvas
        ref={canvasRef}
        data-testid="acoustic-canvas"
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverInfo(null)}
        className="w-full h-full cursor-crosshair block"
      />
      {hoverInfo && (
        <div className="pointer-events-none absolute top-2 right-3 px-2 py-0.5 rounded bg-slate-900/90 border border-slate-700 text-xs font-mono tabular-nums text-slate-200">
          {hoverInfo}
        </div>
      )}
    </div>
  );
}
