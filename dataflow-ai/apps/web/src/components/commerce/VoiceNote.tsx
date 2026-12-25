import { useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/ui';
import { cx } from '@/lib/format';

/**
 * Voice messages in the Sales Inbox and the public web chat: a record button (the browser's microphone; tap to start,
 * tap again to send) and a small player. Recordings go to the server as they are (webm/opus in Chrome, mp4 in Safari);
 * the server keeps an MP3 and transcribes it with the local Whisper.
 */

const MAX_SECONDS = 120;
const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function VoiceRecordButton({
  onRecorded,
  disabled,
  busy,
  label = { start: 'Record a voice message', stop: 'Stop and send', denied: 'Allow the microphone to record' },
  className,
}: {
  onRecorded: (audio: Blob) => void;
  disabled?: boolean;
  busy?: boolean;
  label?: { start: string; stop: string; denied: string };
  className?: string;
}) {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const timer = useRef<number | null>(null);

  const stop = () => {
    if (timer.current) window.clearInterval(timer.current);
    timer.current = null;
    if (rec.current && rec.current.state !== 'inactive') rec.current.stop();
    setRecording(false);
  };
  useEffect(() => () => stop(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async () => {
    setError(null);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      setError(label.denied);
      return;
    }
    const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t));
    const r = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const chunks: Blob[] = [];
    r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    r.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(chunks, { type: r.mimeType || 'audio/webm' });
      if (blob.size > 1000) onRecorded(blob);
    };
    rec.current = r;
    r.start();
    setSeconds(0);
    setRecording(true);
    const began = Date.now();
    timer.current = window.setInterval(() => {
      const s = (Date.now() - began) / 1000;
      setSeconds(s);
      if (s >= MAX_SECONDS) stop();
    }, 250);
  };

  return (
    <span className="inline-flex flex-col items-end">
      <button
        type="button"
        disabled={disabled || busy}
        onClick={() => (recording ? stop() : void start())}
        aria-label={recording ? label.stop : label.start}
        title={recording ? label.stop : label.start}
        className={cx(
          'inline-flex h-11 min-w-[44px] items-center justify-center gap-1.5 rounded-xl px-3 text-sm font-bold transition disabled:opacity-50',
          recording ? 'bg-rose-600 text-white hover:bg-rose-700' : 'bg-slate-100 text-slate-700 hover:bg-indigo-50 hover:text-indigo-700',
          className,
        )}
      >
        <Icon name={busy ? 'hourglass_top' : recording ? 'stop' : 'mic'} className="text-[18px]" />
        {recording && <span className="tabular-nums">{fmt(seconds)}</span>}
      </button>
      {error && <span className="mt-1 text-[10px] text-rose-600">{error}</span>}
    </span>
  );
}

/** Plays a voice message. `load` fetches the audio when the URL needs headers (the web chat key). */
export function VoicePlayer({ src, load, seconds, tone = 'light' }: { src?: string; load?: () => Promise<Blob>; seconds?: number | null; tone?: 'light' | 'dark' }) {
  const [url, setUrl] = useState<string | null>(src ?? null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  useEffect(() => () => {
    if (url && !src) URL.revokeObjectURL(url);
  }, [url, src]);

  if (!url && load) {
    return (
      <button
        type="button"
        disabled={loading}
        onClick={async () => {
          setLoading(true);
          try {
            const blob = await load();
            const u = URL.createObjectURL(blob);
            setUrl(u);
            window.setTimeout(() => void audio.current?.play().catch(() => undefined), 50);
          } catch {
            setFailed(true);
          } finally {
            setLoading(false);
          }
        }}
        className={cx('mb-1 inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold', tone === 'dark' ? 'bg-white/20 text-white' : 'bg-indigo-50 text-indigo-700')}
      >
        <Icon name={failed ? 'error' : loading ? 'hourglass_top' : 'play_arrow'} className="text-[16px]" />
        🎤 {seconds ? fmt(seconds) : ''}
      </button>
    );
  }
  return url ? <audio ref={audio} controls preload="none" src={url} className="mb-1 h-9 w-full min-w-[200px] max-w-[260px]" /> : null;
}
