import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';

/**
 * Full-screen attendance QR for a tablet or PC at the door. Staff scan it with the AutoBooks app to check in or out.
 * The code changes every minute, so a photo of it stops working. Opened from the owner's private display link;
 * nobody signs in on this device.
 */

interface StationQr {
  label: string;
  companyName: string;
  qrDataUrl: string | null;
  rotationSeconds: number;
  changesInSeconds: number;
}

export default function PublicAttendanceStationPage() {
  const { displayKey } = useParams<{ displayKey: string }>();
  const [qr, setQr] = useState<StationQr | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [left, setLeft] = useState(0);
  const [now, setNow] = useState(() => new Date());
  const timer = useRef<number | null>(null);

  const load = useCallback(async () => {
    if (timer.current) window.clearTimeout(timer.current);
    try {
      const res = await fetch(`/api/v1/public/ess/station/${encodeURIComponent(displayKey || '')}`, { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setQr(null);
        setError(data.error || 'This attendance station is not available.');
        // Try again later: the owner may switch the station back on.
        timer.current = window.setTimeout(() => void load(), 30000);
        return;
      }
      setError(null);
      setQr(data);
      setLeft(data.changesInSeconds);
      // Fetch the next code just after this one changes.
      timer.current = window.setTimeout(() => void load(), (data.changesInSeconds + 1) * 1000);
    } catch {
      setError('No internet connection. Retrying…');
      timer.current = window.setTimeout(() => void load(), 5000);
    }
  }, [displayKey]);

  useEffect(() => {
    void load();
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, [load]);

  useEffect(() => {
    const id = window.setInterval(() => {
      setNow(new Date());
      setLeft((v) => Math.max(0, v - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  // Keep the screen on while the station is showing (supported browsers only).
  useEffect(() => {
    let lock: { release: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } };
    const ask = () => nav.wakeLock?.request('screen').then((l) => (lock = l)).catch(() => {});
    void ask();
    const onVis = () => document.visibilityState === 'visible' && void ask();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      void lock?.release().catch(() => {});
    };
  }, []);

  const goFull = () => document.documentElement.requestFullscreen?.().catch(() => {});

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-950 p-6 text-white" onDoubleClick={goFull}>
      <div className="text-center">
        <div className="text-sm font-semibold uppercase tracking-[0.2em] text-slate-400">{qr?.companyName}</div>
        <h1 className="mt-1 text-3xl font-extrabold sm:text-4xl">{qr?.label || 'Attendance'}</h1>
        <div className="mt-2 font-mono text-5xl font-bold tabular-nums sm:text-6xl">
          {now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
        </div>
        <div className="mt-1 text-sm text-slate-400">{now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</div>
      </div>

      <div className="mt-8 rounded-3xl bg-white p-5 shadow-2xl">
        {qr?.qrDataUrl ? (
          <img src={qr.qrDataUrl} alt="Attendance QR code" className="h-[min(70vw,58vh)] w-[min(70vw,58vh)]" />
        ) : (
          <div className="flex h-[min(70vw,58vh)] w-[min(70vw,58vh)] items-center justify-center p-6 text-center text-base font-semibold text-slate-700">
            {error || 'Loading…'}
          </div>
        )}
      </div>

      {qr && !error && (
        <div className="mt-6 w-[min(70vw,58vh)]">
          <div className="h-1.5 overflow-hidden rounded-full bg-slate-800">
            <div className="h-full rounded-full bg-emerald-400 transition-all duration-1000 ease-linear" style={{ width: `${(left / qr.rotationSeconds) * 100}%` }} />
          </div>
          <div className="mt-2 text-center text-xs text-slate-400">New code in {left}s</div>
        </div>
      )}

      <div className="mt-6 text-center">
        <div className="text-lg font-bold">Open the AutoBooks app → Scan to check in or out</div>
        <div className="mt-1 text-base text-slate-300">បើកកម្មវិធី AutoBooks → ស្កេន ដើម្បីចុះវត្តមាន</div>
      </div>
      <button type="button" onClick={goFull} className="mt-6 rounded-full border border-slate-700 px-4 py-1.5 text-xs text-slate-400 hover:text-white">
        Full screen
      </button>
    </div>
  );
}
