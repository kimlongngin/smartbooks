import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { UserShell } from '@/components/shells';
import { Button, EmptyState, ErrorState, Icon, Modal, Skeleton } from '@/components/ui';
import { api, authHeaders, downloadUrl, errorMessage, getActiveCompanyId, uploadFile } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany, useAuth } from '@/stores';
import {
  DetailsFields,
  editTranscriptLine,
  emptyDetails,
  folderAndBelow,
  folderPath,
  FolderSelect,
  inputCls,
  labelCls,
  MeetingHeader,
  minutes,
  nowLocal,
  pathForView,
  sourceIcon,
  SpeakerBar,
  stamp,
  TranscriptLines,
  transcriptUrl,
  useDirectionLabel,
  useSourceLabel,
  viewForSection,
  when,
  type Details,
  type Direction,
  type Line,
  type Meeting,
  type MeetingStatus,
  type Session,
  type Suggestions,
  type TranscriptRecord,
  type Tree,
  type View,
} from './meetingsShared';

type Source = 'mic' | 'tab' | 'both';
const directionKey = 'nexora.meetingLanguage';

/**
 * Meetings: live speech-to-text while people talk (English, Khmer or both) with each finished sentence translated to
 * the other language. The speech models run on the AutoBooks server; audio is streamed there and never stored.
 * Folders (which nest) hold meetings; each meeting holds any number of transcripts, one per recording.
 */
export default function MeetingsPage() {
  const { t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const companyId = company?.id;
  const { section } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [view, setView] = useState<View>(() => viewForSection(section));
  const [session, setSession] = useState<Session | null>(null);
  /** The meeting being recorded (its participants drive the speaker keys). */
  const [liveDetails, setLiveDetails] = useState<Details | null>(null);
  const [level, setLevel] = useState(-90);
  const [error, setError] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [capturing, setCapturing] = useState(false);
  const [reuse, setReuse] = useState<Details | null>(null);
  const capture = useRef<{ context: AudioContext; streams: MediaStream[] } | null>(null);
  const events = useRef<EventSource | null>(null);
  const outbox = useRef<ArrayBuffer[]>([]);
  const sending = useRef(false);
  const startedAt = useRef(0);
  const bottom = useRef<HTMLDivElement>(null);

  const treeQ = useQuery({ queryKey: ['meetings', 'tree', companyId], queryFn: () => api<Tree>('/meetings/tree'), enabled: !!companyId });
  const statusQ = useQuery({ queryKey: ['meetings', 'status', companyId], queryFn: () => api<MeetingStatus>('/meetings/status'), enabled: !!companyId });
  const suggestionsQ = useQuery({ queryKey: ['meetings', 'suggestions', companyId], queryFn: () => api<Suggestions>('/meetings/suggestions'), enabled: !!companyId, staleTime: 60_000 });
  const tree = treeQ.data ?? { folders: [], meetings: [] };
  const suggestions = suggestionsQ.data ?? { speakers: [], locations: [], titles: [] };
  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: ['meetings'] }), [qc]);

  // A different company: start from its top level.
  const shownCompany = useRef(companyId);
  useEffect(() => {
    if (shownCompany.current && companyId && shownCompany.current !== companyId) setView({ kind: 'folder', id: null });
    shownCompany.current = companyId;
  }, [companyId]);

  const open = useCallback((next: View) => {
    setView(next);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  // The sidebar (All Meetings / Live Transcription / Upload) picks the page; the page keeps the address in step.
  const liveRef = useRef(false);
  useEffect(() => {
    if ((location.state as { internal?: boolean } | null)?.internal) return;
    setView(section === 'live' && liveRef.current ? { kind: 'live' } : viewForSection(section));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a navigation from outside the page resets the view
  }, [location.key]);
  useEffect(() => {
    const want = pathForView(view);
    if (location.pathname !== want) navigate(want, { state: { internal: true } });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follow the view, not the address
  }, [view]);

  const stopCapture = useCallback(() => {
    const c = capture.current;
    capture.current = null;
    setCapturing(false);
    if (!c) return;
    for (const stream of c.streams) for (const track of stream.getTracks()) track.stop();
    void c.context.close().catch(() => {});
    setLevel(-90);
  }, []);

  const listen = useCallback(
    (id: string) => {
      events.current?.close();
      const es = new EventSource(`/api/v1/meetings/live-sessions/${id}/events?companyId=${encodeURIComponent(getActiveCompanyId() ?? '')}`, { withCredentials: true });
      events.current = es;
      const data = (e: Event) => JSON.parse((e as MessageEvent).data);
      es.addEventListener('snapshot', (e) => setSession(data(e)));
      es.addEventListener('state', (e) => {
        const state = data(e);
        setSession((s) => (s ? { ...s, ...state } : s));
        if (state.status === 'stopped' || state.status === 'error') {
          stopCapture();
          es.close();
          void refresh();
        }
      });
      es.addEventListener('partial', (e) => {
        const { text, language } = data(e);
        setSession((s) => (s ? { ...s, partial: text, partialLanguage: language } : s));
      });
      es.addEventListener('hint', (e) => setSession((s) => (s ? { ...s, hint: data(e).hint } : s)));
      es.addEventListener('speaker', (e) => setSession((s) => (s ? { ...s, currentSpeaker: data(e).name } : s)));
      es.addEventListener('line', (e) => {
        const line = data(e) as Line;
        setSession((s) => {
          if (!s) return s;
          const lines = s.lines.some((l) => l.index === line.index) ? s.lines.map((l) => (l.index === line.index ? line : l)) : [...s.lines, line];
          return { ...s, lines };
        });
      });
    },
    [stopCapture, refresh],
  );

  // A session started earlier in another tab of this browser: show it (its audio comes from that tab).
  const resumedFor = useRef<string | null>(null);
  useEffect(() => {
    const s = statusQ.data;
    if (!s?.activeSessionId || s.activeSource !== 'live' || session || resumedFor.current === s.activeSessionId) return;
    resumedFor.current = s.activeSessionId;
    listen(s.activeSessionId);
    setView({ kind: 'live' });
    if (s.activeMeetingId)
      void api<Meeting>(`/meetings/${s.activeMeetingId}`)
        .then(setLiveDetails)
        .catch(() => {});
  }, [statusQ.data, session, listen]);

  useEffect(
    () => () => {
      events.current?.close();
      stopCapture();
    },
    [stopCapture],
  );

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'nearest' });
  }, [session?.lines.length, session?.partial]);

  const live = session?.status === 'loading' || session?.status === 'listening';
  // Stopped by itself (silence, time limit): show what was saved.
  useEffect(() => {
    if (session?.status !== 'stopped' || !session.transcriptId) return;
    const { meetingId, transcriptId } = session;
    setView((v) => (v.kind === 'live' ? { kind: 'transcript', meetingId, id: transcriptId } : v));
    setSession(null);
    setLiveDetails(null);
  }, [session]);
  useEffect(() => {
    if (!live) return;
    if (!startedAt.current) startedAt.current = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - startedAt.current) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [live]);

  const pickSpeaker = useCallback(
    async (name: string) => {
      if (!session) return;
      setSession((s) => (s ? { ...s, currentSpeaker: name } : s));
      if (name)
        setLiveDetails((d) => (d && !d.participants.some((n) => n.toLowerCase() === name.toLowerCase()) ? { ...d, participants: [...d.participants, name] } : d));
      try {
        await api(`/meetings/live-sessions/${session.id}/speaker`, { method: 'POST', body: { name } });
      } catch (e) {
        setError(errorMessage(e));
      }
    },
    [session],
  );

  // Keys 1–9 pick a participant, 0 "unknown", while the recording is on screen.
  useEffect(() => {
    if (!live || !liveDetails || view.kind !== 'live') return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if (e.key === '0') void pickSpeaker('');
      const n = Number(e.key);
      if (n >= 1 && n <= 9 && liveDetails.participants[n - 1]) void pickSpeaker(liveDetails.participants[n - 1]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [live, liveDetails, pickSpeaker, view.kind]);

  /** Posts captured chunks one request at a time, in order. */
  const flush = useCallback(
    async (id: string) => {
      if (sending.current) return;
      sending.current = true;
      try {
        while (outbox.current.length) {
          // Merge what piled up while the last request was in flight, up to 256 KB (8 s of audio).
          let count = 0;
          for (let n = 0; count < outbox.current.length; count++) {
            n += outbox.current[count].byteLength;
            if (n > 256 * 1024 && count > 0) break;
          }
          const parts = outbox.current.splice(0, count);
          const body = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
          let at = 0;
          for (const p of parts) {
            body.set(new Uint8Array(p), at);
            at += p.byteLength;
          }
          const response = await fetch(`/api/v1/meetings/live-sessions/${id}/audio`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/octet-stream', ...authHeaders() },
            body,
          });
          if (!response.ok) {
            const data = await response.json().catch(() => null);
            setError(data?.error ?? `Audio upload failed (${response.status})`);
            stopCapture();
            return;
          }
        }
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        sending.current = false;
      }
    },
    [stopCapture],
  );

  /** Called by the setup form once the microphone/tab is open and the session started. */
  const begin = async (created: Session, details: Details, streams: MediaStream[]) => {
    setSession(created);
    setLiveDetails(details);
    setError('');
    startedAt.current = Date.now();
    setElapsed(0);
    resumedFor.current = created.id;
    listen(created.id);
    setView({ kind: 'live' });
    void refresh();
    const context = new AudioContext({ sampleRate: 16000 });
    await context.audioWorklet.addModule('/pcm-recorder-worklet.js');
    const recorder = new AudioWorkletNode(context, 'pcm-recorder', { numberOfInputs: 1, channelCount: 1, channelCountMode: 'explicit' });
    for (const stream of streams) {
      context.createMediaStreamSource(stream).connect(recorder);
      for (const track of stream.getTracks())
        track.addEventListener('ended', () => {
          if (track.kind === 'audio') setError(t('Audio sharing ended. Stop the session or start again.', 'ការចែករំលែកសំឡេងបានបញ្ចប់។ សូមបញ្ឈប់ ឬចាប់ផ្តើមម្តងទៀត។'));
        });
    }
    // The node must reach the output to run; a muted gain keeps the room quiet.
    const mute = context.createGain();
    mute.gain.value = 0;
    recorder.connect(mute).connect(context.destination);
    recorder.port.onmessage = (e) => {
      setLevel(e.data.db);
      outbox.current.push(e.data.pcm);
      void flush(created.id);
    };
    capture.current = { context, streams };
    setCapturing(true);
  };

  const stop = async () => {
    if (!session) return;
    stopCapture();
    // Send what is still buffered so the last sentence is not lost.
    await flush(session.id);
    try {
      const stopped = await api<Session>(`/meetings/live-sessions/${session.id}/stop`, { method: 'POST' });
      events.current?.close();
      setSession(null);
      setLiveDetails(null);
      startedAt.current = 0;
      await refresh();
      setView({ kind: 'transcript', meetingId: stopped.meetingId, id: stopped.transcriptId });
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  /** A new meeting with the same name, place and people (now). */
  const reuseMeeting = (m: Meeting) => {
    setReuse({ title: m.title, location: m.location, participants: m.participants, startedAt: nowLocal() });
    open({ kind: 'record', folderId: m.folderId });
  };

  const showLive = !!session && (live || session.status === 'stopping' || session.status === 'error');
  liveRef.current = showLive;
  const fileJob = statusQ.data?.activeSource === 'file' ? statusQ.data : null;
  // While a recording is transcribed, keep its progress fresh.
  useEffect(() => {
    if (!fileJob) return;
    const timer = setInterval(() => void statusQ.refetch(), 3000);
    return () => clearInterval(timer);
  }, [fileJob, statusQ]);
  const fileMeeting = fileJob ? tree.meetings.find((m) => m.id === fileJob.activeMeetingId) : undefined;
  const recording = tree.meetings.find((m) => m.id === session?.meetingId);
  const recordingPart = recording?.transcripts.find((x) => x.id === session?.transcriptId);
  const meter = Math.max(0, Math.min(100, ((level + 60) / 60) * 100));
  const common = { tree, status: statusQ.data, onOpen: open, onChanged: refresh };

  return (
    <UserShell breadcrumb={t('Meetings', 'កិច្ចប្រជុំ')}>
      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-4 px-4 py-4 lg:px-5">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-xl font-bold text-slate-900">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white">
                <Icon name="record_voice_over" className="text-[20px]" />
              </span>
              {t('Meetings & Live Transcripts', 'កិច្ចប្រជុំ និងកំណត់ត្រាផ្ទាល់')}
            </h1>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <Button variant="secondary" icon="upload_file" onClick={() => open({ kind: 'upload', folderId: view.kind === 'folder' ? view.id : null })}>
              {t('Upload SRT / audio', 'ផ្ទុក SRT / សំឡេង')}
            </Button>
            <Button icon="mic" onClick={() => open({ kind: 'record', folderId: view.kind === 'folder' ? view.id : null })} disabled={showLive}>
              {t('Record a meeting', 'ថតកិច្ចប្រជុំ')}
            </Button>
          </div>
        </header>

        {showLive && view.kind !== 'live' && (
          <button type="button" onClick={() => open({ kind: 'live' })} className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-left text-sm font-semibold text-red-700">
            <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-red-600" /> {t('Recording now', 'កំពុងថត')}: {recording?.title ?? '…'}
            {recordingPart ? ` › ${recordingPart.title}` : ''} · {stamp(elapsed)} — {t('Back to the recording', 'ត្រឡប់ទៅការថត')}
          </button>
        )}

        {fileJob && fileJob.activeMeetingId && fileJob.activeTranscriptId && !(view.kind === 'transcript' && view.id === fileJob.activeTranscriptId) && (
          <button
            type="button"
            onClick={() => open({ kind: 'transcript', meetingId: fileJob.activeMeetingId!, id: fileJob.activeTranscriptId! })}
            className="flex items-center gap-2 rounded-xl border border-sky-200 bg-sky-50 px-4 py-2.5 text-left text-sm font-semibold text-sky-800"
          >
            <Icon name="progress_activity" className="animate-spin text-[18px]" /> {t('Transcribing your upload', 'កំពុងបំលែងឯកសារដែលអ្នកបានផ្ទុក')}: {fileMeeting?.title ?? '…'}
            {fileJob.activeProgress?.percent != null ? ` · ${fileJob.activeProgress.percent}%` : ''} — {t('open', 'បើក')}
          </button>
        )}

        <div className="grid gap-4 lg:grid-cols-[18rem_1fr]">
          <MeetingTree tree={tree} loading={treeQ.isLoading} view={view} onOpen={open} />
          <div className="min-w-0">
            {treeQ.isError ? (
              <ErrorState error={treeQ.error} onRetry={() => treeQ.refetch()} />
            ) : view.kind === 'live' && showLive ? (
              <section className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4" aria-live="polite">
                <MeetingHeader details={liveDetails} />
                {recordingPart && (
                  <p className="flex items-center gap-1 text-sm font-semibold text-slate-600">
                    <Icon name="radio_button_checked" className="text-[16px] text-red-600" /> {recordingPart.title}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-3">
                  <span
                    className={cx(
                      'rounded-full px-3 py-1 text-xs font-bold',
                      session!.status === 'listening' ? 'bg-emerald-100 text-emerald-700' : session!.status === 'error' ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-700',
                    )}
                  >
                    {session!.status === 'loading'
                      ? t('Loading models…', 'កំពុងផ្ទុកម៉ូដែល…')
                      : session!.status === 'listening'
                        ? t('Listening', 'កំពុងស្តាប់')
                        : session!.status === 'stopping'
                          ? t('Finishing…', 'កំពុងបញ្ចប់…')
                          : t('Error', 'កំហុស')}
                  </span>
                  {live && <span className="font-mono text-sm text-slate-500">{stamp(elapsed)}</span>}
                  {session!.device && (
                    <span className="text-xs text-slate-400">
                      {session!.device.toUpperCase()} · {t('models loaded in', 'ផ្ទុកម៉ូដែលក្នុង')} {session!.loadSeconds}s
                    </span>
                  )}
                  {capturing && (
                    <span className="h-2 w-32 overflow-hidden rounded-full bg-slate-100" title={`${Math.round(level)} dBFS`}>
                      <span className="block h-full rounded-full bg-emerald-500 transition-[width]" style={{ width: `${meter}%` }} />
                    </span>
                  )}
                  {live && (
                    <Button variant="destructive" size="sm" icon="stop" className="ml-auto" onClick={() => void stop()}>
                      {t('Stop', 'បញ្ឈប់')}
                    </Button>
                  )}
                </div>
                {session!.status === 'error' && (
                  <div className="flex flex-wrap items-center gap-2 rounded-xl bg-red-50 p-3 text-sm text-red-700">
                    {session!.message}
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        open({ kind: 'transcript', meetingId: session!.meetingId, id: session!.transcriptId });
                        setSession(null);
                      }}
                    >
                      {t('Open the saved transcript', 'បើកកំណត់ត្រាដែលបានរក្សាទុក')}
                    </Button>
                  </div>
                )}
                {error && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
                {session!.hint && (
                  <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800" role="alert">
                    {session!.hint}
                  </p>
                )}
                {live && liveDetails && (
                  <SpeakerBar speakers={liveDetails.participants} current={session!.currentSpeaker} suggestions={suggestions.speakers} onPick={(name) => void pickSpeaker(name)} />
                )}
                {session!.status === 'loading' && (
                  <p className="text-sm text-slate-500">
                    {t('You can start talking: what you say now is kept and written once the models are ready.', 'អ្នកអាចចាប់ផ្តើមនិយាយបាន៖ អ្វីដែលអ្នកនិយាយឥឡូវនេះត្រូវបានរក្សាទុក ហើយសរសេរនៅពេលម៉ូដែលរួចរាល់។')}
                  </p>
                )}
                <TranscriptLines
                  lines={session!.lines}
                  partial={session!.partial}
                  partialLanguage={session!.partialLanguage}
                  speakers={liveDetails?.participants ?? []}
                  onEdit={(index, body) => editTranscriptLine(session!.meetingId, session!.transcriptId, index, body)}
                />
                <div ref={bottom} />
                {session!.lines.length === 0 && !session!.partial && live && <p className="text-sm text-slate-400">{t('Waiting for speech…', 'កំពុងរង់ចាំការនិយាយ…')}</p>}
              </section>
            ) : view.kind === 'record' ? (
              <RecordForm
                key={`${view.meetingId ?? ''}:${view.folderId ?? ''}:${reuse?.title ?? ''}`}
                tree={tree}
                status={statusQ.data}
                suggestions={suggestions}
                meetingId={view.meetingId}
                folderId={view.folderId}
                initial={reuse}
                busy={showLive}
                onStarted={async (created, details, streams) => {
                  setReuse(null);
                  await begin(created, details, streams);
                }}
              />
            ) : view.kind === 'upload' ? (
              <UploadForm
                key={`${view.meetingId ?? ''}:${view.folderId ?? ''}`}
                tree={tree}
                status={statusQ.data}
                suggestions={suggestions}
                meetingId={view.meetingId}
                folderId={view.folderId ?? null}
                onDone={async (meetingId, transcriptId) => {
                  await refresh();
                  open({ kind: 'transcript', meetingId, id: transcriptId });
                }}
              />
            ) : view.kind === 'meeting' ? (
              <MeetingView {...common} id={view.id} suggestions={suggestions} onReuse={reuseMeeting} />
            ) : view.kind === 'transcript' ? (
              <TranscriptView {...common} meetingId={view.meetingId} id={view.id} />
            ) : (
              <FolderView {...common} folderId={view.kind === 'folder' ? view.id : null} />
            )}
          </div>
        </div>
      </div>
    </UserShell>
  );
}

// ───────────────────────── Tree ─────────────────────────

function MeetingTree({ tree, loading, view, onOpen }: { tree: Tree; loading: boolean; view: View; onOpen: (v: View) => void }) {
  const { t } = useI18n();
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const activeMeeting = view.kind === 'meeting' ? view.id : view.kind === 'transcript' ? view.meetingId : null;
  const renderLevel = (parentId: string | null, depth: number): JSX.Element[] => {
    const folders = tree.folders.filter((f) => f.parentId === parentId).sort((a, b) => a.name.localeCompare(b.name));
    const meetings = tree.meetings.filter((m) => m.folderId === parentId);
    return [
      ...folders.map((f) => (
        <li key={f.id}>
          <div className={cx('flex items-center rounded-lg', view.kind === 'folder' && view.id === f.id ? 'bg-blue-50 text-blue-700' : 'hover:bg-slate-50')} style={{ paddingLeft: depth * 12 }}>
            <button type="button" className="p-1 text-slate-400" aria-label={closed[f.id] ? t('Expand', 'ពង្រីក') : t('Collapse', 'បង្រួម')} onClick={() => setClosed((c) => ({ ...c, [f.id]: !c[f.id] }))}>
              <Icon name={closed[f.id] ? 'chevron_right' : 'expand_more'} className="text-[16px]" />
            </button>
            <button type="button" className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pr-2 text-left text-[13px] font-semibold" onClick={() => onOpen({ kind: 'folder', id: f.id })}>
              <Icon name="folder" className="text-[17px] text-amber-500" filled /> <span className="truncate">{f.name}</span>
            </button>
          </div>
          {!closed[f.id] && <ul>{renderLevel(f.id, depth + 1)}</ul>}
        </li>
      )),
      ...meetings.map((m) => (
        <li key={m.id}>
          <button
            type="button"
            onClick={() => onOpen({ kind: 'meeting', id: m.id })}
            className={cx('flex w-full items-center gap-1.5 rounded-lg py-1.5 pr-2 text-left text-[13px]', activeMeeting === m.id ? 'bg-blue-50 font-semibold text-blue-700' : 'text-slate-700 hover:bg-slate-50')}
            style={{ paddingLeft: depth * 12 + 24 }}
          >
            <Icon name={m.status === 'LIVE' ? 'radio_button_checked' : 'record_voice_over'} className={cx('text-[16px]', m.status === 'LIVE' ? 'text-red-600' : 'text-slate-400')} />
            <span className="min-w-0 flex-1 truncate">{m.title}</span>
            <span className="shrink-0 text-[11px] text-slate-400">{m.startedAt.slice(5, 10)}</span>
          </button>
        </li>
      )),
    ];
  };
  return (
    <aside className="h-fit rounded-2xl border border-slate-200 bg-white p-2 lg:sticky lg:top-4">
      <button
        type="button"
        onClick={() => onOpen({ kind: 'folder', id: null })}
        className={cx('flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm font-bold', view.kind === 'folder' && view.id === null ? 'bg-blue-50 text-blue-700' : 'text-slate-800 hover:bg-slate-50')}
      >
        <Icon name="home_storage" className="text-[18px]" /> {t('All meetings', 'កិច្ចប្រជុំទាំងអស់')}
      </button>
      {loading ? (
        <div className="flex flex-col gap-2 p-2">
          <Skeleton className="h-5" />
          <Skeleton className="h-5" />
          <Skeleton className="h-5" />
        </div>
      ) : (
        <ul className="max-h-[70vh] overflow-auto">{renderLevel(null, 0)}</ul>
      )}
    </aside>
  );
}

// ───────────────────────── Folder view ─────────────────────────

interface CommonProps {
  tree: Tree;
  status?: MeetingStatus;
  onOpen: (v: View) => void;
  onChanged: () => Promise<unknown> | void;
}

function FolderView({ tree, status, folderId, onOpen, onChanged }: CommonProps & { folderId: string | null }) {
  const { t } = useI18n();
  const userId = useAuth((s) => s.user?.id);
  const folder = folderId ? tree.folders.find((f) => f.id === folderId) : null;
  const path = folderPath(tree.folders, folderId);
  const subfolders = tree.folders.filter((f) => f.parentId === folderId).sort((a, b) => a.name.localeCompare(b.name));
  const meetings = tree.meetings.filter((m) => m.folderId === folderId);
  const [naming, setNaming] = useState<'new' | 'rename' | null>(null);
  const [name, setName] = useState('');
  const [moving, setMoving] = useState(false);
  const [moveTo, setMoveTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);

  if (folderId && !folder) return <EmptyState icon="folder_off" title={t('Folder not found', 'រកមិនឃើញថត')} />;

  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await work();
      toast.success(done);
      await onChanged();
      return true;
    } catch (e) {
      toast.error(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-4">
      <nav className="flex flex-wrap items-center gap-1 text-sm text-slate-500" aria-label={t('Folder path', 'ផ្លូវថត')}>
        <button type="button" className="hover:text-blue-700" onClick={() => onOpen({ kind: 'folder', id: null })}>
          {t('All meetings', 'កិច្ចប្រជុំទាំងអស់')}
        </button>
        {path.map((f) => (
          <span key={f.id} className="flex items-center gap-1">
            <Icon name="chevron_right" className="text-[16px]" />
            <button type="button" className={cx('hover:text-blue-700', f.id === folderId && 'font-semibold text-slate-900')} onClick={() => onOpen({ kind: 'folder', id: f.id })}>
              {f.name}
            </button>
          </span>
        ))}
      </nav>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" icon="mic" onClick={() => onOpen({ kind: 'record', folderId })}>
          {t('Record a meeting here', 'ថតកិច្ចប្រជុំនៅទីនេះ')}
        </Button>
        <Button size="sm" variant="secondary" icon="upload_file" onClick={() => onOpen({ kind: 'upload', folderId })}>
          {t('Upload recording / SRT here', 'ផ្ទុកការថត / SRT នៅទីនេះ')}
        </Button>
        <Button size="sm" variant="secondary" icon="event_note" onClick={() => setAdding(true)}>
          {t('Add a meeting (record later)', 'បន្ថែមកិច្ចប្រជុំ (ថតពេលក្រោយ)')}
        </Button>
        <Button size="sm" variant="ghost" icon="create_new_folder" onClick={() => (setNaming('new'), setName(''))}>
          {t('New folder', 'ថតថ្មី')}
        </Button>
        {folder && (
          <>
            <Button size="sm" variant="ghost" icon="edit" onClick={() => (setNaming('rename'), setName(folder.name))}>
              {t('Rename', 'ប្តូរឈ្មោះ')}
            </Button>
            <Button size="sm" variant="ghost" icon="drive_file_move" onClick={() => (setMoving(true), setMoveTo(folder.parentId))}>
              {t('Move', 'ផ្លាស់ទី')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon="delete"
              disabled={busy || subfolders.length > 0 || meetings.length > 0 || !(status?.canApprove || folder.createdById === userId)}
              title={subfolders.length || meetings.length ? t('Only empty folders can be deleted', 'អាចលុបបានតែថតទទេ') : undefined}
              onClick={() => void run(() => api(`/meetings/folders/${folder.id}`, { method: 'DELETE' }), t('Folder deleted', 'បានលុបថត')).then((ok) => ok && onOpen({ kind: 'folder', id: folder.parentId }))}
            >
              {t('Delete', 'លុប')}
            </Button>
          </>
        )}
      </div>
      {naming && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            const work =
              naming === 'new'
                ? () => api('/meetings/folders', { method: 'POST', body: { name, parentId: folderId } })
                : () => api(`/meetings/folders/${folderId}`, { method: 'PATCH', body: { name } });
            void run(work, naming === 'new' ? t('Folder created', 'បានបង្កើតថត') : t('Folder renamed', 'បានប្តូរឈ្មោះថត')).then((ok) => ok && setNaming(null));
          }}
        >
          <input autoFocus className={cx(inputCls, 'max-w-sm')} value={name} maxLength={120} placeholder={t('Folder name', 'ឈ្មោះថត')} onChange={(e) => setName(e.target.value)} />
          <Button size="sm" type="submit" loading={busy} disabled={!name.trim()}>
            {t('Save', 'រក្សាទុក')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setNaming(null)}>
            {t('Cancel', 'បោះបង់')}
          </Button>
        </form>
      )}
      {moving && folder && (
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-72">
            <FolderSelect label={t('Move into', 'ផ្លាស់ទីទៅក្នុង')} folders={tree.folders} value={moveTo} exclude={folderAndBelow(tree.folders, folder.id)} onChange={setMoveTo} />
          </div>
          <Button
            size="sm"
            loading={busy}
            onClick={() => void run(() => api(`/meetings/folders/${folder.id}`, { method: 'PATCH', body: { parentId: moveTo } }), t('Folder moved', 'បានផ្លាស់ទីថត')).then((ok) => ok && setMoving(false))}
          >
            {t('Move', 'ផ្លាស់ទី')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setMoving(false)}>
            {t('Cancel', 'បោះបង់')}
          </Button>
        </div>
      )}
      {subfolders.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {subfolders.map((f) => (
            <button key={f.id} type="button" onClick={() => onOpen({ kind: 'folder', id: f.id })} className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2.5 text-left text-sm font-semibold text-slate-800 hover:border-blue-300 hover:bg-blue-50/40">
              <Icon name="folder" className="text-[20px] text-amber-500" filled /> <span className="truncate">{f.name}</span>
            </button>
          ))}
        </div>
      )}
      {meetings.length > 0 ? (
        <ul className="flex flex-col divide-y divide-slate-100 rounded-xl border border-slate-200">
          {meetings.map((m) => (
            <li key={m.id}>
              <button type="button" onClick={() => onOpen({ kind: 'meeting', id: m.id })} className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-left hover:bg-slate-50">
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 font-semibold text-slate-900">
                    {m.status === 'LIVE' && <span className="h-2 w-2 animate-pulse rounded-full bg-red-600" />}
                    {m.title}
                  </span>
                  <span className="block truncate text-xs text-slate-500">
                    {when(m.startedAt)}
                    {m.location ? ` · ${m.location}` : ''}
                    {m.participants.length ? ` · ${m.participants.join(', ')}` : ''}
                  </span>
                </span>
                <span className="text-xs text-slate-500">
                  {m.transcripts.length} {t('transcript(s)', 'កំណត់ត្រា')} · {minutes(m.durationSeconds)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        subfolders.length === 0 && (
          <EmptyState
            icon="record_voice_over"
            title={t('No meetings here yet', 'មិនទាន់មានកិច្ចប្រជុំនៅទីនេះទេ')}
            description={t('Record a meeting, or add one now and record its transcripts later.', 'ថតកិច្ចប្រជុំ ឬបន្ថែមវាឥឡូវនេះ ហើយថតកំណត់ត្រាពេលក្រោយ។')}
          />
        )
      )}
      <AddMeetingModal open={adding} onClose={() => setAdding(false)} tree={tree} folderId={folderId} onCreated={async (m) => (await onChanged(), onOpen({ kind: 'meeting', id: m.id }))} />
    </section>
  );
}

function AddMeetingModal({ open, onClose, tree, folderId, onCreated }: { open: boolean; onClose: () => void; tree: Tree; folderId: string | null; onCreated: (m: Meeting) => void }) {
  const { t } = useI18n();
  const company = useActiveCompany();
  const suggestionsQ = useQuery({ queryKey: ['meetings', 'suggestions', company?.id], queryFn: () => api<Suggestions>('/meetings/suggestions'), enabled: open, staleTime: 60_000 });
  const [form, setForm] = useState<Details>(emptyDetails);
  const [folder, setFolder] = useState<string | null>(folderId);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) (setForm(emptyDetails()), setFolder(folderId));
  }, [open, folderId]);
  const save = async () => {
    setBusy(true);
    try {
      const m = await api<Meeting>('/meetings', { method: 'POST', body: { ...form, folderId: folder } });
      toast.success(t('Meeting added', 'បានបន្ថែមកិច្ចប្រជុំ'));
      onClose();
      onCreated(m);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('Add a meeting', 'បន្ថែមកិច្ចប្រជុំ')}
      wide
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel', 'បោះបង់')}
          </Button>
          <Button loading={busy} disabled={!form.title.trim()} onClick={() => void save()}>
            {t('Add meeting', 'បន្ថែមកិច្ចប្រជុំ')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <DetailsFields details={form} onChange={setForm} suggestions={suggestionsQ.data ?? { speakers: [], locations: [], titles: [] }} />
        <FolderSelect label={t('Folder', 'ថត')} folders={tree.folders} value={folder} onChange={setFolder} />
      </div>
    </Modal>
  );
}

// ───────────────────────── Meeting view ─────────────────────────

function MeetingView({ tree, status, id, suggestions, onOpen, onChanged, onReuse }: CommonProps & { id: string; suggestions: Suggestions; onReuse: (m: Meeting) => void }) {
  const { t } = useI18n();
  const userId = useAuth((s) => s.user?.id);
  const directionLabel = useDirectionLabel();
  const sourceLabel = useSourceLabel();
  const company = useActiveCompany();
  const q = useQuery({ queryKey: ['meetings', 'meeting', company?.id, id], queryFn: () => api<Meeting>(`/meetings/${id}`) });
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<Details>(emptyDetails);
  const [folder, setFolder] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const m = q.data;
  if (q.isLoading) return <Skeleton className="h-64" />;
  if (q.isError || !m) return <ErrorState error={q.error ?? new Error('Meeting not found')} onRetry={() => q.refetch()} />;
  const canDelete = !!status?.canApprove || m.createdById === userId;

  const saveDetails = async () => {
    setBusy(true);
    try {
      await api(`/meetings/${m.id}`, { method: 'PATCH', body: { ...form, folderId: folder } });
      toast.success(t('Meeting saved', 'បានរក្សាទុកកិច្ចប្រជុំ'));
      setEditing(false);
      await onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!window.confirm(t(`Delete “${m.title}” and all ${m.transcripts.length} transcript(s)? This cannot be undone.`, `លុប «${m.title}» និងកំណត់ត្រាទាំង ${m.transcripts.length}? មិនអាចត្រឡប់វិញបានទេ។`))) return;
    try {
      await api(`/meetings/${m.id}`, { method: 'DELETE' });
      toast.success(t('Meeting deleted', 'បានលុបកិច្ចប្រជុំ'));
      await onChanged();
      onOpen({ kind: 'folder', id: m.folderId });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <section className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-4">
      <nav className="flex flex-wrap items-center gap-1 text-sm text-slate-500">
        <button type="button" className="hover:text-blue-700" onClick={() => onOpen({ kind: 'folder', id: null })}>
          {t('All meetings', 'កិច្ចប្រជុំទាំងអស់')}
        </button>
        {folderPath(tree.folders, m.folderId).map((f) => (
          <span key={f.id} className="flex items-center gap-1">
            <Icon name="chevron_right" className="text-[16px]" />
            <button type="button" className="hover:text-blue-700" onClick={() => onOpen({ kind: 'folder', id: f.id })}>
              {f.name}
            </button>
          </span>
        ))}
      </nav>
      <MeetingHeader details={m} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" icon="mic" disabled={m.status === 'LIVE'} onClick={() => onOpen({ kind: 'record', meetingId: m.id, folderId: m.folderId })}>
          {t('Record a new transcript', 'ថតកំណត់ត្រាថ្មី')}
        </Button>
        <Button size="sm" variant="secondary" icon="upload_file" onClick={() => onOpen({ kind: 'upload', meetingId: m.id, folderId: m.folderId })}>
          {t('Add from file', 'បន្ថែមពីឯកសារ')}
        </Button>
        <Button size="sm" variant="secondary" icon="edit" onClick={() => (setForm({ title: m.title, startedAt: m.startedAt, location: m.location, participants: m.participants }), setFolder(m.folderId), setEditing(true))}>
          {t('Edit details / move', 'កែព័ត៌មាន / ផ្លាស់ទី')}
        </Button>
        <Button size="sm" variant="ghost" icon="download" disabled={!m.transcripts.length} onClick={() => downloadUrl(`/meetings/${m.id}/download`)}>
          {t('Download all (TXT)', 'ទាញយកទាំងអស់ (TXT)')}
        </Button>
        <Button size="sm" variant="ghost" icon="content_copy" onClick={() => onReuse(m)}>
          {t('New meeting like this', 'កិច្ចប្រជុំថ្មីដូចនេះ')}
        </Button>
        {canDelete && (
          <Button size="sm" variant="ghost" icon="delete" disabled={m.status === 'LIVE'} onClick={() => void remove()}>
            {t('Delete', 'លុប')}
          </Button>
        )}
      </div>
      <div>
        <h3 className="mb-2 text-sm font-bold text-slate-700">{t('Transcripts', 'កំណត់ត្រា')}</h3>
        {m.transcripts.length ? (
          <ul className="flex flex-col divide-y divide-slate-100 rounded-xl border border-slate-200">
            {m.transcripts.map((tr) => (
              <li key={tr.id}>
                <button type="button" onClick={() => onOpen({ kind: 'transcript', meetingId: m.id, id: tr.id })} className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-left hover:bg-slate-50">
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 font-semibold text-slate-900">
                      {tr.status === 'LIVE' && <span className="h-2 w-2 animate-pulse rounded-full bg-red-600" />}
                      <Icon name={sourceIcon(tr.source)} className="text-[16px] text-slate-400" />
                      {tr.title}
                    </span>
                    <span className="block text-xs text-slate-500">
                      {sourceLabel(tr.source, tr.sourceFileName)} · {when(tr.startedAt)} · {directionLabel(tr.language)}
                      {tr.translate ? '' : ` · ${t('no translation', 'គ្មានការបកប្រែ')}`}
                      {tr.createdByName ? ` · ${tr.createdByName}` : ''}
                    </span>
                  </span>
                  <span className="text-xs text-slate-500">
                    {tr.lineCount} {t('lines', 'បន្ទាត់')} · {stamp(tr.durationSeconds)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-slate-500">{t('No transcripts yet. Record one to start.', 'មិនទាន់មានកំណត់ត្រាទេ។ សូមថតមួយដើម្បីចាប់ផ្តើម។')}</p>
        )}
      </div>
      <Modal
        open={editing}
        onClose={() => setEditing(false)}
        title={t('Meeting details', 'ព័ត៌មានកិច្ចប្រជុំ')}
        wide
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditing(false)}>
              {t('Cancel', 'បោះបង់')}
            </Button>
            <Button loading={busy} disabled={!form.title.trim()} onClick={() => void saveDetails()}>
              {t('Save', 'រក្សាទុក')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <DetailsFields details={form} onChange={setForm} suggestions={suggestions} />
          <FolderSelect label={t('Folder', 'ថត')} folders={tree.folders} value={folder} onChange={setFolder} />
        </div>
      </Modal>
    </section>
  );
}

// ───────────────────────── Transcript view ─────────────────────────

function TranscriptView({ status, meetingId, id, onOpen, onChanged }: CommonProps & { meetingId: string; id: string }) {
  const { t } = useI18n();
  const userId = useAuth((s) => s.user?.id);
  const directionLabel = useDirectionLabel();
  const sourceLabel = useSourceLabel();
  const [cancelling, setCancelling] = useState(false);
  const company = useActiveCompany();
  const meetingQ = useQuery({ queryKey: ['meetings', 'meeting', company?.id, meetingId], queryFn: () => api<Meeting>(`/meetings/${meetingId}`) });
  const q = useQuery({
    queryKey: ['meetings', 'transcript', company?.id, id],
    queryFn: () => api<TranscriptRecord>(transcriptUrl(meetingId, id)),
    // Someone else is recording it: follow along.
    refetchInterval: (query) => (query.state.data?.status === 'LIVE' ? 3000 : false),
  });
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState('');
  const tr = q.data;
  const m = meetingQ.data;
  const speakers = useMemo(() => {
    const names = [...(m?.participants ?? [])];
    for (const l of tr?.lines ?? []) if (l.speaker && !names.includes(l.speaker)) names.push(l.speaker);
    return names;
  }, [m, tr]);
  if (q.isLoading || meetingQ.isLoading) return <Skeleton className="h-64" />;
  if (q.isError || !tr || !m) return <ErrorState error={q.error ?? meetingQ.error ?? new Error('Transcript not found')} onRetry={() => q.refetch()} />;
  const canDelete = !!status?.canApprove || tr.createdById === userId;

  const rename = async () => {
    try {
      await api(transcriptUrl(m.id, tr.id), { method: 'PATCH', body: { title } });
      setRenaming(false);
      await q.refetch();
      await onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const fromFile = tr.source === 'AUDIO_UPLOAD';
  const cancel = async () => {
    if (!tr.liveSessionId || !window.confirm(t('Stop transcribing this recording? The lines written so far are kept.', 'បញ្ឈប់ការបំលែងការថតនេះ? បន្ទាត់ដែលបានសរសេររួចនៅតែរក្សាទុក។'))) return;
    setCancelling(true);
    try {
      await api(`/meetings/live-sessions/${tr.liveSessionId}/stop`, { method: 'POST' });
      await q.refetch();
      await onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setCancelling(false);
    }
  };
  const remove = async () => {
    if (!window.confirm(t(`Delete the transcript “${tr.title}”? This cannot be undone.`, `លុបកំណត់ត្រា «${tr.title}»? មិនអាចត្រឡប់វិញបានទេ។`))) return;
    try {
      await api(transcriptUrl(m.id, tr.id), { method: 'DELETE' });
      toast.success(t('Transcript deleted', 'បានលុបកំណត់ត្រា'));
      await onChanged();
      onOpen({ kind: 'meeting', id: m.id });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <section className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-4">
      <button type="button" className="flex w-fit items-center gap-1 text-sm text-slate-500 hover:text-blue-700" onClick={() => onOpen({ kind: 'meeting', id: m.id })}>
        <Icon name="arrow_back" className="text-[16px]" /> {m.title}
      </button>
      <MeetingHeader details={m} />
      <div className="flex flex-wrap items-center gap-2">
        {renaming ? (
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void rename();
            }}
          >
            <input autoFocus className={cx(inputCls, 'w-64')} value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
            <Button size="sm" type="submit" disabled={!title.trim()}>
              {t('Save', 'រក្សាទុក')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setRenaming(false)}>
              {t('Cancel', 'បោះបង់')}
            </Button>
          </form>
        ) : (
          <h3 className="flex items-center gap-2 text-base font-bold text-slate-800">
            {tr.status === 'LIVE' && <span className="h-2 w-2 animate-pulse rounded-full bg-red-600" />}
            {tr.title}
            <button type="button" className="text-slate-300 hover:text-blue-600" aria-label={t('Rename', 'ប្តូរឈ្មោះ')} onClick={() => (setTitle(tr.title), setRenaming(true))}>
              <Icon name="edit" className="text-[16px]" />
            </button>
          </h3>
        )}
        <span className="flex items-center gap-1 text-xs text-slate-500">
          <Icon name={sourceIcon(tr.source)} className="text-[14px]" />
          {sourceLabel(tr.source, tr.sourceFileName)} · {when(tr.startedAt)} · {directionLabel(tr.language)} · {tr.lines.length} {t('lines', 'បន្ទាត់')} · {stamp(tr.durationSeconds)}
        </span>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" icon="description" disabled={!tr.lines.length} onClick={() => downloadUrl(`${transcriptUrl(m.id, tr.id)}/download`, { format: 'txt' })}>
            TXT
          </Button>
          <Button size="sm" variant="secondary" icon="subtitles" disabled={!tr.lines.length} onClick={() => downloadUrl(`${transcriptUrl(m.id, tr.id)}/download`, { format: 'srt' })}>
            {t('Bilingual SRT', 'SRT ពីរភាសា')}
          </Button>
          {canDelete && (
            <Button size="sm" variant="ghost" icon="delete" disabled={tr.status === 'LIVE'} onClick={() => void remove()}>
              {t('Delete', 'លុប')}
            </Button>
          )}
        </div>
      </div>
      {tr.status === 'LIVE' && fromFile && (
        <div className="flex flex-col gap-2 rounded-xl bg-sky-50 p-3 text-sm text-sky-800" role="status">
          <div className="flex flex-wrap items-center gap-2">
            <Icon name="progress_activity" className="animate-spin text-[18px]" />
            <span className="flex-1">
              {t('Turning the recording into text. You can leave this page; it keeps going on the server.', 'កំពុងបំលែងការថតទៅជាអត្ថបទ។ អ្នកអាចចាកចេញពីទំព័រនេះ វានៅតែបន្តលើម៉ាស៊ីនមេ។')}
              {tr.progress ? ` ${stamp(tr.progress.doneSeconds)} / ${tr.progress.totalSeconds ? stamp(tr.progress.totalSeconds) : '…'}` : ''}
            </span>
            {tr.createdById === userId && tr.liveSessionId && (
              <Button size="sm" variant="secondary" icon="stop_circle" loading={cancelling} onClick={() => void cancel()}>
                {t('Stop', 'បញ្ឈប់')}
              </Button>
            )}
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-sky-100" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={tr.progress?.percent ?? undefined}>
            <div className={cx('h-full rounded-full bg-sky-500 transition-all', tr.progress?.percent == null && 'w-1/3 animate-pulse')} style={tr.progress?.percent != null ? { width: `${Math.max(2, tr.progress.percent)}%` } : undefined} />
          </div>
        </div>
      )}
      {tr.status === 'LIVE' && !fromFile && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{t('This transcript is being recorded now; new lines appear every few seconds.', 'កំណត់ត្រានេះកំពុងត្រូវបានថត។ បន្ទាត់ថ្មីបង្ហាញរៀងរាល់ប៉ុន្មានវិនាទី។')}</p>}
      {tr.lines.length ? (
        <TranscriptLines
          lines={tr.lines}
          speakers={speakers}
          onEdit={async (index, body) => {
            const line = await editTranscriptLine(m.id, tr.id, index, body);
            void onChanged();
            return line;
          }}
        />
      ) : (
        <p className="text-sm text-slate-500">
          {tr.status === 'LIVE' ? t('The first lines appear in a few seconds…', 'បន្ទាត់ដំបូងនឹងបង្ហាញក្នុងពេលប៉ុន្មានវិនាទី…') : t('Nothing was said in this recording.', 'គ្មានអ្វីត្រូវបាននិយាយក្នុងការថតនេះទេ។')}
        </p>
      )}
    </section>
  );
}

// ───────────────────────── Record form ─────────────────────────

/** Setup before recording: a new meeting (details and folder) or another transcript of a meeting, then language, sound source and translation. */
function RecordForm({
  tree,
  status,
  suggestions,
  meetingId,
  folderId: initialFolder,
  initial,
  busy,
  onStarted,
}: {
  tree: Tree;
  status?: MeetingStatus;
  suggestions: Suggestions;
  meetingId?: string;
  folderId: string | null;
  initial: Details | null;
  busy: boolean;
  onStarted: (created: Session, details: Details, streams: MediaStream[]) => Promise<void>;
}) {
  const { t } = useI18n();
  const meeting = meetingId ? tree.meetings.find((m) => m.id === meetingId) : undefined;
  const [form, setForm] = useState<Details>(() => initial ?? emptyDetails());
  const [folderId, setFolderId] = useState<string | null>(initialFolder);
  const [partTitle, setPartTitle] = useState('');
  const [source, setSource] = useState<Source>('mic');
  const [translate, setTranslate] = useState(true);
  const [language, setLanguage] = useState<Direction>(() => {
    const saved = localStorage.getItem(directionKey);
    return saved === 'km' || saved === 'auto' ? saved : 'en';
  });
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (status && !status.translationReady) setTranslate(false);
  }, [status]);
  // Another recording of a meeting keeps the language the last one used.
  const lastLanguage = meeting?.transcripts.at(-1)?.language;
  useEffect(() => {
    if (lastLanguage) setLanguage(lastLanguage);
  }, [lastLanguage]);

  const chooseLanguage = (value: Direction) => {
    setLanguage(value);
    localStorage.setItem(directionKey, value);
  };

  const openSources = async (kind: Source) => {
    const streams: MediaStream[] = [];
    if (!navigator.mediaDevices?.getUserMedia)
      throw new Error(t('This browser cannot record audio here. Use Chrome or Edge over HTTPS (or localhost).', 'កម្មវិធីរុករកនេះមិនអាចថតសំឡេងបានទេ។ សូមប្រើ Chrome ឬ Edge តាម HTTPS (ឬ localhost)។'));
    try {
      if (kind === 'mic' || kind === 'both') streams.push(await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } }));
      if (kind === 'tab' || kind === 'both') {
        // Browsers only share tab audio together with the picture.
        const shared = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
        if (!shared.getAudioTracks().length) {
          for (const track of shared.getTracks()) track.stop();
          throw new Error(t('No sound was shared. Pick the meeting tab and turn on “Share tab audio”.', 'គ្មានសំឡេងត្រូវបានចែករំលែកទេ។ សូមជ្រើសផ្ទាំងកិច្ចប្រជុំ ហើយបើក «Share tab audio»។'));
        }
        streams.push(shared);
      }
      return streams;
    } catch (e) {
      for (const s of streams) for (const track of s.getTracks()) track.stop();
      if (e instanceof DOMException && e.name === 'NotAllowedError') throw new Error(t('Microphone permission was refused. Allow it in the browser’s address bar and try again.', 'ការអនុញ្ញាតមីក្រូហ្វូនត្រូវបានបដិសេធ។ សូមអនុញ្ញាតនៅរបារអាសយដ្ឋាន ហើយព្យាយាមម្តងទៀត។'));
      throw e;
    }
  };

  const start = async () => {
    setError('');
    if (!meeting && !form.title.trim()) {
      setError(t('Give the meeting a name', 'សូមដាក់ឈ្មោះកិច្ចប្រជុំ'));
      return;
    }
    setStarting(true);
    let streams: MediaStream[] = [];
    try {
      // Ask for the microphone / tab first, so a refused permission does not start the models for nothing.
      streams = await openSources(source);
      const transcript = { startedAt: nowLocal(), ...(partTitle.trim() ? { title: partTitle.trim() } : {}) };
      const created = await api<Session>('/meetings/live-sessions', {
        method: 'POST',
        body: { translate, language, transcript, ...(meeting ? { meetingId: meeting.id } : { meeting: form, folderId }) },
      });
      await onStarted(created, meeting ?? form, streams);
    } catch (e) {
      for (const s of streams) for (const track of s.getTracks()) track.stop();
      setError(errorMessage(e));
    } finally {
      setStarting(false);
    }
  };

  if (meetingId && !meeting) return <EmptyState icon="search_off" title={t('Meeting not found', 'រកមិនឃើញកិច្ចប្រជុំ')} />;
  const ready = !!status && status.whisperReady && (language === 'en' || status.khmerWhisperReady);
  const nextPart = `Part ${(meeting?.transcripts.length ?? 0) + 1}`;
  const options: [Direction, string, string][] = [
    ['en', t('English → Khmer', 'អង់គ្លេស → ខ្មែរ'), t('People speak English', 'មនុស្សនិយាយភាសាអង់គ្លេស')],
    ['km', t('Khmer → English', 'ខ្មែរ → អង់គ្លេស'), t('People speak Khmer', 'មនុស្សនិយាយភាសាខ្មែរ')],
    ['auto', t('Both: English ↔ Khmer', 'ទាំងពីរ៖ អង់គ្លេស ↔ ខ្មែរ'), t('Detects the language of each sentence', 'រកឃើញភាសានៃប្រយោគនីមួយៗ')],
  ];
  return (
    <section className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-4">
      <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
        <Icon name="mic" className="text-[20px] text-indigo-600" />
        {meeting ? t('Record a new transcript', 'ថតកំណត់ត្រាថ្មី') : t('Live meeting: speech to text, English ↔ Khmer', 'កិច្ចប្រជុំផ្ទាល់៖ សំឡេងទៅអត្ថបទ អង់គ្លេស ↔ ខ្មែរ')}
      </h2>
      {meeting ? (
        <>
          <MeetingHeader details={meeting} />
          <p className="text-sm text-slate-500">{t('This recording is added to the meeting as a new transcript. Earlier transcripts stay as they are.', 'ការថតនេះត្រូវបានបន្ថែមទៅកិច្ចប្រជុំជាកំណត់ត្រាថ្មី។ កំណត់ត្រាមុនៗនៅដដែល។')}</p>
        </>
      ) : (
        <p className="text-sm text-slate-500">
          {t(
            'Writes what people say as they talk, then translates each finished sentence. English speech: Whisper large-v3-turbo. Khmer speech: the Khmer Whisper model. Translation: NLLB-200. Everything runs on your AutoBooks server; audio is not saved.',
            'សរសេរអ្វីដែលមនុស្សនិយាយ ហើយបកប្រែប្រយោគនីមួយៗដែលនិយាយចប់។ សំឡេងអង់គ្លេស៖ Whisper large-v3-turbo។ សំឡេងខ្មែរ៖ ម៉ូដែល Khmer Whisper។ ការបកប្រែ៖ NLLB-200។ អ្វីៗទាំងអស់ដំណើរការលើម៉ាស៊ីនមេ AutoBooks របស់អ្នក ហើយសំឡេងមិនត្រូវបានរក្សាទុកទេ។',
          )}
        </p>
      )}
      <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label={t('Language', 'ភាសា')}>
        {options.map(([value, label, help]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={language === value}
            onClick={() => chooseLanguage(value)}
            className={cx('flex flex-col items-start rounded-xl border px-3 py-2.5 text-left', language === value ? 'border-blue-500 bg-blue-50 ring-2 ring-blue-100' : 'border-slate-200 hover:border-blue-300')}
          >
            <strong className="text-sm text-slate-900">{label}</strong>
            <span className="text-xs text-slate-500">{help}</span>
          </button>
        ))}
      </div>
      {status && !ready && (
        <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800" role="status">
          {!status.pythonReady
            ? t('The speech engine is not installed on this server (see docs/MEETINGS.md).', 'ម៉ាស៊ីនសំឡេងមិនទាន់បានដំឡើងលើម៉ាស៊ីនមេនេះទេ (មើល docs/MEETINGS.md)។')
            : !status.whisperReady
              ? t('The Whisper model (model_AI/Whisper-large-v3-turbo) is not installed on this server.', 'ម៉ូដែល Whisper (model_AI/Whisper-large-v3-turbo) មិនទាន់បានដំឡើងលើម៉ាស៊ីនមេនេះទេ។')
              : t('The Khmer Whisper model (model_AI/Khmer_Whisper_Final) is not installed on this server.', 'ម៉ូដែល Khmer Whisper (model_AI/Khmer_Whisper_Final) មិនទាន់បានដំឡើងលើម៉ាស៊ីនមេនេះទេ។')}
        </p>
      )}
      {status && !status.translationReady && (
        <p className="text-xs text-slate-500">{t('Translation is unavailable until the NLLB model is installed on the server.', 'ការបកប្រែមិនអាចប្រើបានទេ រហូតដល់ម៉ូដែល NLLB ត្រូវបានដំឡើងលើម៉ាស៊ីនមេ។')}</p>
      )}
      {!meeting && <DetailsFields details={form} onChange={setForm} suggestions={suggestions} />}
      <div className="grid gap-3 md:grid-cols-2">
        {!meeting && <FolderSelect label={t('Save in folder', 'រក្សាទុកក្នុងថត')} folders={tree.folders} value={folderId} onChange={setFolderId} />}
        <label className={labelCls}>
          {t('Transcript name', 'ឈ្មោះកំណត់ត្រា')}
          <input className={inputCls} value={partTitle} maxLength={120} placeholder={`${nextPart} — ${t('e.g. Morning session', 'ឧ. វគ្គព្រឹក')}`} onChange={(e) => setPartTitle(e.target.value)} />
        </label>
        <label className={labelCls}>
          {t('Listen to', 'ស្តាប់ពី')}
          <select className={inputCls} value={source} onChange={(e) => setSource(e.target.value as Source)}>
            <option value="mic">{t('Microphone (people in the room)', 'មីក្រូហ្វូន (មនុស្សក្នុងបន្ទប់)')}</option>
            <option value="tab">{t("A meeting tab's sound (Zoom, Meet, Teams in Chrome)", 'សំឡេងផ្ទាំងកិច្ចប្រជុំ (Zoom, Meet, Teams ក្នុង Chrome)')}</option>
            <option value="both">{t('Both microphone and meeting tab', 'ទាំងមីក្រូហ្វូន និងផ្ទាំងកិច្ចប្រជុំ')}</option>
          </select>
        </label>
        <label className="flex items-center gap-2 self-end pb-2 text-sm text-slate-700">
          <input type="checkbox" checked={translate} disabled={!status?.translationReady} onChange={(e) => setTranslate(e.target.checked)} />
          <Icon name="translate" className="text-[18px] text-slate-500" />
          {language === 'en'
            ? t('Translate each sentence to Khmer', 'បកប្រែប្រយោគនីមួយៗទៅជាខ្មែរ')
            : language === 'km'
              ? t('Translate each sentence to English', 'បកប្រែប្រយោគនីមួយៗទៅជាអង់គ្លេស')
              : t('Translate each sentence to the other language', 'បកប្រែប្រយោគនីមួយៗទៅភាសាម្ខាងទៀត')}
        </label>
      </div>
      <p className="text-xs text-slate-500">
        {t(
          'Tell everyone the meeting is being transcribed. One live meeting runs on the server at a time; it stops by itself after 2 minutes without sound or after 4 hours. NLLB-200 is licensed for non-commercial use only.',
          'សូមប្រាប់អ្នករាល់គ្នាថាកិច្ចប្រជុំកំពុងត្រូវបានកត់ត្រា។ ម៉ាស៊ីនមេដំណើរការកិច្ចប្រជុំផ្ទាល់ម្តងមួយ។ វាឈប់ដោយខ្លួនឯងបន្ទាប់ពី ២ នាទីគ្មានសំឡេង ឬបន្ទាប់ពី ៤ ម៉ោង។ NLLB-200 មានអាជ្ញាប័ណ្ណសម្រាប់ការប្រើប្រាស់មិនមែនពាណិជ្ជកម្មប៉ុណ្ណោះ។',
        )}
      </p>
      {busy && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800">{t('You already have a live session running. Stop it first.', 'អ្នកមានការថតផ្ទាល់កំពុងដំណើរការ។ សូមបញ្ឈប់វាជាមុនសិន។')}</p>}
      {!busy && status?.serverBusy && (
        <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800">{t('The speech models are busy with another live meeting on this server. Try again when it ends.', 'ម៉ូដែលសំឡេងកំពុងរវល់ជាមួយកិច្ចប្រជុំផ្ទាល់ផ្សេងទៀត។ សូមព្យាយាមម្តងទៀតពេលវាបញ្ចប់។')}</p>
      )}
      {error && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      <div>
        <Button icon={source === 'mic' ? 'mic' : 'screen_share'} loading={starting} disabled={!ready || busy} onClick={() => void start()}>
          {starting ? t('Starting…', 'កំពុងចាប់ផ្តើម…') : t('Start live transcription', 'ចាប់ផ្តើមកត់ត្រាផ្ទាល់')}
        </Button>
      </div>
    </section>
  );
}

// ───────────────────────── Upload form ─────────────────────────

type UploadKind = 'audio' | 'subtitles';

/** Turn a file into a transcript: a recording (audio or video) is transcribed by the server's models; an SRT / VTT file is imported as it is. */
function UploadForm({
  tree,
  status,
  suggestions,
  meetingId: initialMeeting,
  folderId: initialFolder,
  onDone,
}: {
  tree: Tree;
  status?: MeetingStatus;
  suggestions: Suggestions;
  meetingId?: string;
  folderId: string | null;
  onDone: (meetingId: string, transcriptId: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const [kind, setKind] = useState<UploadKind>('audio');
  const [target, setTarget] = useState<'new' | 'existing'>(initialMeeting ? 'existing' : 'new');
  const [meetingId, setMeetingId] = useState(initialMeeting ?? '');
  const [form, setForm] = useState<Details>(() => emptyDetails());
  const [folderId, setFolderId] = useState<string | null>(initialFolder);
  const [partTitle, setPartTitle] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [translate, setTranslate] = useState(true);
  const [language, setLanguage] = useState<Direction>(() => {
    const saved = localStorage.getItem(directionKey);
    return saved === 'km' || saved === 'auto' ? saved : 'en';
  });
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(0);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (status && !status.translationReady) setTranslate(false);
  }, [status]);

  const meetings = useMemo(() => [...tree.meetings].sort((a, b) => b.startedAt.localeCompare(a.startedAt)), [tree.meetings]);
  const meeting = target === 'existing' ? meetings.find((m) => m.id === meetingId) : undefined;
  const maxMb = status?.maxUploadMb ?? 500;
  const accept = kind === 'audio' ? 'audio/*,video/*,.mp3,.m4a,.aac,.wav,.ogg,.opus,.flac,.webm,.mp4,.mov,.mkv' : '.srt,.vtt';

  const pick = (f: File | null | undefined) => {
    setError('');
    if (!f) return;
    const isSubtitle = /\.(srt|vtt)$/i.test(f.name);
    if (isSubtitle !== (kind === 'subtitles')) setKind(isSubtitle ? 'subtitles' : 'audio');
    if (!isSubtitle && f.size > maxMb * 1024 * 1024) {
      setError(t(`The file is larger than ${maxMb} MB.`, `ឯកសារធំជាង ${maxMb} MB។`));
      return;
    }
    setFile(f);
  };

  const engineReady = !!status && status.pythonReady && status.whisperReady && (language === 'en' || status.khmerWhisperReady) && status.ffmpegReady;
  const audioBlocked = kind === 'audio' && (!engineReady || !!status?.serverBusy);

  const submit = async () => {
    setError('');
    if (!file) return setError(t('Choose a file first', 'សូមជ្រើសឯកសារជាមុនសិន'));
    if (target === 'new' && !form.title.trim()) return setError(t('Give the meeting a name', 'សូមដាក់ឈ្មោះកិច្ចប្រជុំ'));
    if (target === 'existing' && !meeting) return setError(t('Choose a meeting', 'សូមជ្រើសកិច្ចប្រជុំ'));
    const meta = {
      ...(meeting ? { meetingId: meeting.id } : { meeting: form, folderId }),
      ...(partTitle.trim() ? { title: partTitle.trim() } : {}),
      ...(kind === 'audio' ? { language, translate } : {}),
    };
    setSending(true);
    setSent(0);
    try {
      const done = await uploadFile<{ meetingId: string; transcriptId: string; lines?: number }>(
        kind === 'audio' ? '/meetings/import/audio' : '/meetings/import/subtitles',
        file,
        setSent,
        { meta: JSON.stringify(meta) },
      );
      toast.success(
        kind === 'audio'
          ? t('Uploaded. The recording is being turned into text.', 'បានផ្ទុក។ ការថតកំពុងត្រូវបានបំលែងទៅជាអត្ថបទ។')
          : t(`Imported ${done.lines ?? 0} lines`, `បាននាំចូល ${done.lines ?? 0} បន្ទាត់`),
      );
      await onDone(done.meetingId, done.transcriptId);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSending(false);
    }
  };

  const options: [Direction, string][] = [
    ['en', t('English (translate to Khmer)', 'អង់គ្លេស (បកប្រែទៅខ្មែរ)')],
    ['km', t('Khmer (translate to English)', 'ខ្មែរ (បកប្រែទៅអង់គ្លេស)')],
    ['auto', t('Both English and Khmer', 'ទាំងអង់គ្លេស និងខ្មែរ')],
  ];
  const tabs: [UploadKind, string, string, string][] = [
    ['audio', 'audio_file', t('Recording (audio / video)', 'ការថត (សំឡេង / វីដេអូ)'), t('MP3, M4A, WAV, OGG, MP4, MOV… → text', 'MP3, M4A, WAV, OGG, MP4, MOV… → អត្ថបទ')],
    ['subtitles', 'subtitles', t('Subtitles (SRT / VTT)', 'ចំណងជើងរង (SRT / VTT)'), t('Import an existing transcript', 'នាំចូលកំណត់ត្រាដែលមានស្រាប់')],
  ];

  return (
    <section className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-4">
      <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
        <Icon name="upload_file" className="text-[20px] text-sky-600" />
        {t('Upload a recording or subtitles', 'ផ្ទុកការថត ឬចំណងជើងរង')}
      </h2>
      <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t('File type', 'ប្រភេទឯកសារ')}>
        {tabs.map(([value, icon, label, help]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={kind === value}
            onClick={() => {
              setKind(value);
              if (file && /\.(srt|vtt)$/i.test(file.name) !== (value === 'subtitles')) setFile(null);
            }}
            className={cx('flex items-start gap-3 rounded-xl border px-3 py-2.5 text-left', kind === value ? 'border-sky-500 bg-sky-50 ring-2 ring-sky-100' : 'border-slate-200 hover:border-sky-300')}
          >
            <Icon name={icon} className="mt-0.5 text-[22px] text-sky-600" />
            <span>
              <strong className="block text-sm text-slate-900">{label}</strong>
              <span className="text-xs text-slate-500">{help}</span>
            </span>
          </button>
        ))}
      </div>

      <div
        onDragOver={(e) => (e.preventDefault(), setDragging(true))}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          pick(e.dataTransfer.files?.[0]);
        }}
        className={cx('flex flex-col items-center gap-2 rounded-xl border-2 border-dashed p-6 text-center', dragging ? 'border-sky-500 bg-sky-50' : 'border-slate-200')}
      >
        <Icon name={file ? 'task' : 'cloud_upload'} className="text-[32px] text-slate-400" />
        {file ? (
          <p className="text-sm font-semibold text-slate-800">
            {file.name} <span className="font-normal text-slate-500">· {(file.size / 1024 / 1024).toFixed(file.size < 1024 * 1024 ? 2 : 1)} MB</span>
          </p>
        ) : (
          <p className="text-sm text-slate-500">{t('Drop the file here, or', 'ទម្លាក់ឯកសារនៅទីនេះ ឬ')}</p>
        )}
        <input ref={input} type="file" accept={accept} className="hidden" onChange={(e) => (pick(e.target.files?.[0]), (e.target.value = ''))} />
        <Button size="sm" variant="secondary" icon="folder_open" onClick={() => input.current?.click()}>
          {file ? t('Choose another file', 'ជ្រើសឯកសារផ្សេង') : t('Choose a file', 'ជ្រើសឯកសារ')}
        </Button>
        <p className="text-xs text-slate-400">
          {kind === 'audio'
            ? t(`Up to ${maxMb} MB. Video files work too; only the sound is used. The file is deleted from the server once it is read.`, `រហូតដល់ ${maxMb} MB។ ឯកសារវីដេអូក៏ប្រើបាន ដោយយកតែសំឡេង។ ឯកសារត្រូវបានលុបពីម៉ាស៊ីនមេនៅពេលអានរួច។`)
            : t('Up to 5 MB. Two-language cues keep their translation; “Name: text” keeps the speaker.', 'រហូតដល់ 5 MB។ ឃ្លាពីរភាសារក្សាការបកប្រែ ហើយ «ឈ្មោះ៖ អត្ថបទ» រក្សាអ្នកនិយាយ។')}
        </p>
      </div>

      <div className="flex flex-wrap gap-4 text-sm text-slate-700" role="radiogroup" aria-label={t('Save to', 'រក្សាទុកទៅ')}>
        <label className="flex items-center gap-2">
          <input type="radio" checked={target === 'new'} onChange={() => setTarget('new')} /> {t('A new meeting', 'កិច្ចប្រជុំថ្មី')}
        </label>
        <label className={cx('flex items-center gap-2', !meetings.length && 'opacity-50')}>
          <input type="radio" disabled={!meetings.length} checked={target === 'existing'} onChange={() => setTarget('existing')} /> {t('Add to an existing meeting', 'បន្ថែមទៅកិច្ចប្រជុំដែលមានស្រាប់')}
        </label>
      </div>
      {target === 'existing' ? (
        <label className={labelCls}>
          {t('Meeting', 'កិច្ចប្រជុំ')}
          <select className={inputCls} value={meetingId} onChange={(e) => setMeetingId(e.target.value)}>
            <option value="">{t('Choose…', 'ជ្រើស…')}</option>
            {meetings.map((m) => (
              <option key={m.id} value={m.id}>
                {m.title} · {when(m.startedAt)}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <>
          <DetailsFields details={form} onChange={setForm} suggestions={suggestions} />
          <FolderSelect label={t('Save in folder', 'រក្សាទុកក្នុងថត')} folders={tree.folders} value={folderId} onChange={setFolderId} />
        </>
      )}
      <label className={labelCls}>
        {t('Transcript name (optional)', 'ឈ្មោះកំណត់ត្រា (ស្រេចចិត្ត)')}
        <input className={inputCls} value={partTitle} maxLength={120} placeholder={file ? file.name.replace(/\.[^.]+$/, '') : t('Defaults to the file name', 'លំនាំដើមជាឈ្មោះឯកសារ')} onChange={(e) => setPartTitle(e.target.value)} />
      </label>

      {kind === 'audio' && (
        <>
          <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label={t('Spoken language', 'ភាសាដែលនិយាយ')}>
            {options.map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={language === value}
                onClick={() => (setLanguage(value), localStorage.setItem(directionKey, value))}
                className={cx('rounded-xl border px-3 py-2 text-left text-sm', language === value ? 'border-blue-500 bg-blue-50 font-semibold text-slate-900 ring-2 ring-blue-100' : 'border-slate-200 text-slate-700 hover:border-blue-300')}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={translate} disabled={!status?.translationReady} onChange={(e) => setTranslate(e.target.checked)} />
            <Icon name="translate" className="text-[18px] text-slate-500" />
            {t('Translate each sentence', 'បកប្រែប្រយោគនីមួយៗ')}
          </label>
          {status && !engineReady && (
            <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800" role="status">
              {!status.ffmpegReady
                ? t('The server cannot read recordings: ffmpeg is not installed (see docs/MEETINGS.md). Subtitle files can still be imported.', 'ម៉ាស៊ីនមេមិនអាចអានការថតបានទេ៖ ffmpeg មិនទាន់បានដំឡើង (មើល docs/MEETINGS.md)។ ឯកសារចំណងជើងរងនៅតែអាចនាំចូលបាន។')
                : !status.pythonReady
                  ? t('The speech engine is not installed on this server (see docs/MEETINGS.md).', 'ម៉ាស៊ីនសំឡេងមិនទាន់បានដំឡើងលើម៉ាស៊ីនមេនេះទេ (មើល docs/MEETINGS.md)។')
                  : !status.whisperReady
                    ? t('The Whisper model (model_AI/Whisper-large-v3-turbo) is not installed on this server.', 'ម៉ូដែល Whisper (model_AI/Whisper-large-v3-turbo) មិនទាន់បានដំឡើងលើម៉ាស៊ីនមេនេះទេ។')
                    : t('The Khmer Whisper model (model_AI/Khmer_Whisper_Final) is not installed on this server.', 'ម៉ូដែល Khmer Whisper (model_AI/Khmer_Whisper_Final) មិនទាន់បានដំឡើងលើម៉ាស៊ីនមេនេះទេ។')}
            </p>
          )}
          {engineReady && status?.serverBusy && (
            <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800">{t('The speech models are busy with another meeting or upload. Try again when it ends.', 'ម៉ូដែលសំឡេងកំពុងរវល់ជាមួយកិច្ចប្រជុំ ឬការផ្ទុកផ្សេងទៀត។ សូមព្យាយាមម្តងទៀតពេលវាបញ្ចប់។')}</p>
          )}
          <p className="text-xs text-slate-500">
            {t(
              'The recording is transcribed on your AutoBooks server by the same models as a live meeting, usually faster than it plays. Lines appear while it runs; you can stop it at any time.',
              'ការថតត្រូវបានបំលែងលើម៉ាស៊ីនមេ AutoBooks ដោយម៉ូដែលដូចកិច្ចប្រជុំផ្ទាល់ ជាធម្មតាលឿនជាងពេលចាក់។ បន្ទាត់បង្ហាញខណៈពេលដំណើរការ ហើយអ្នកអាចបញ្ឈប់បានគ្រប់ពេល។',
            )}
          </p>
        </>
      )}

      {sending && (
        <div className="h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={sent}>
          <div className="h-full rounded-full bg-sky-500 transition-all" style={{ width: `${Math.max(2, sent)}%` }} />
        </div>
      )}
      {error && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      <div>
        <Button icon={kind === 'audio' ? 'graphic_eq' : 'subtitles'} loading={sending} disabled={!file || audioBlocked} onClick={() => void submit()}>
          {sending
            ? sent < 100
              ? `${t('Uploading', 'កំពុងផ្ទុក')} ${sent}%`
              : t('Starting…', 'កំពុងចាប់ផ្តើម…')
            : kind === 'audio'
              ? t('Upload & transcribe', 'ផ្ទុក និងបំលែងជាអត្ថបទ')
              : t('Import subtitles', 'នាំចូលចំណងជើងរង')}
        </Button>
      </div>
    </section>
  );
}
