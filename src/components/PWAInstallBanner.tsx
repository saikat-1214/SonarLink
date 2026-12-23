import { useState } from 'react';
import { Download, Smartphone, WifiOff } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export function PWAInstallControl() {
  const { isInstallable, isInstalled, isIOS, isOnline, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  return (
    <div className="flex flex-wrap items-center gap-2">
      {!isOnline && (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5">
          <WifiOff className="w-3.5 h-3.5" />
          Offline Ready
        </span>
      )}

      {!isInstalled && isInstallable && (
        <button
          type="button"
          onClick={() => void install()}
          className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 transition-colors whitespace-nowrap"
        >
          <Download className="w-3.5 h-3.5" />
          Install on Phone
        </button>
      )}

      {!isInstalled && !isInstallable && (
        <button
          type="button"
          onClick={() => setShowGuide((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 transition-colors whitespace-nowrap"
        >
          <Smartphone className="w-3.5 h-3.5" />
          {isIOS ? 'Add to iPhone' : 'Install Guide'}
        </button>
      )}

      {showGuide && !isInstalled && (
        <div
          role="dialog"
          aria-label="Install SonarLink on your phone"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="w-full max-w-sm rounded-lg bg-white border border-slate-200 p-5 space-y-3 shadow-xl">
            <h3 className="text-base font-semibold text-slate-900">Install SonarLink Offline</h3>
            {isIOS ? (
              <ol className="text-xs text-slate-700 space-y-1.5 list-decimal list-inside leading-relaxed">
                <li>Open this page&rsquo;s <strong>Shared App URL</strong> in <strong>Safari</strong> on iPhone or iPad.</li>
                <li>Tap the <strong>Share</strong> icon in the toolbar.</li>
                <li>Choose <strong>Add to Home Screen</strong> and tap <strong>Add</strong>.</li>
                <li>Open once to cache all files, then it works in Airplane Mode.</li>
              </ol>
            ) : (
              <ol className="text-xs text-slate-700 space-y-1.5 list-decimal list-inside leading-relaxed">
                <li>Open this app&rsquo;s <strong>Shared App URL</strong> directly in <strong>Chrome</strong> on your Android phone (outside any iframe preview).</li>
                <li>Tap the browser menu (<strong>⋮</strong>) → <strong>Install app</strong> or <strong>Add to Home screen</strong>.</li>
                <li>Once installed and opened once, SonarLink launches fully offline with no internet required.</li>
              </ol>
            )}
            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="w-full rounded-md bg-blue-600 py-2 text-xs font-semibold text-white hover:bg-blue-700 transition-colors"
            >
              Got It
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
