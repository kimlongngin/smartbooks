import { Btn } from '@/pages/education/Btn';
import { useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Icon, PageLoader } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

/** Student scans the classroom QR → confirms with their phone number (remembered on this phone for next time). */
export default function PublicCheckinPage() {
  const { sessionId = '' } = useParams<{ sessionId: string }>();
  const [params] = useSearchParams();
  const code = params.get('c') ?? '';
  const [phone, setPhone] = useState(() => window.localStorage.getItem('nexora-checkin-phone') ?? '');
  const q = useQuery({
    queryKey: ['public-checkin', sessionId],
    queryFn: () => api<{ school: string; course: string; className: string; session: { seq: number; title: string | null; startsAt: string }; windowOpen: boolean }>(`/public/education/checkin/${sessionId}`),
    retry: false,
  });
  const go = useMutation({
    mutationFn: () => api<{ name: string; status: string; alreadyCheckedIn: boolean }>(`/public/education/checkin/${sessionId}`, { method: 'POST', body: { code, phone: phone.trim() } }),
    onSuccess: () => window.localStorage.setItem('nexora-checkin-phone', phone.trim()),
  });

  if (q.isLoading) return <PageLoader label="Loading…" />;
  const shell = (body: React.ReactNode) => (
    <div className="flex min-h-screen items-center justify-center bg-[#f5f7fc] p-4">
      <div className="w-full max-w-sm rounded-3xl bg-white p-6 text-center shadow-lg ring-1 ring-outline-variant/15">{body}</div>
    </div>
  );
  if (q.isError || !q.data) return shell(<><Icon name="qr_code_scanner" className="text-[40px] text-outline" /><h1 className="mt-2 text-lg font-bold">Check-in not found</h1><p className="text-xs text-outline">Please scan the QR code on the classroom screen again.</p></>);
  const d = q.data;
  const head = (
    <div className="mb-4">
      <div className="text-[11px] font-bold uppercase tracking-wider text-primary">{d.school}</div>
      <h1 className="text-lg font-black">{d.course}</h1>
      <div className="text-xs text-outline">{d.className} · session {d.session.seq} · {new Date(d.session.startsAt).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</div>
    </div>
  );
  if (go.isSuccess)
    return shell(
      <>
        {head}
        <Icon name="check_circle" className="text-[56px] text-emerald-600" />
        <h2 className="mt-2 text-xl font-black">{go.data.alreadyCheckedIn ? 'Already checked in' : 'Checked in!'}</h2>
        <p className="text-sm">{go.data.name}</p>
        <p className="mt-1 text-xs text-outline">{go.data.status === 'LATE' ? 'Marked as late.' : 'Marked as present.'} បានចុះវត្តមាន</p>
      </>,
    );
  if (!code) return shell(<>{head}<p className="text-sm text-on-surface-variant">Please scan the QR code shown in class with your phone camera.</p></>);
  if (!d.windowOpen) return shell(<>{head}<Icon name="schedule" className="text-[40px] text-outline" /><p className="mt-2 text-sm text-on-surface-variant">Check-in for this session is closed.</p></>);
  return shell(
    <form
      onSubmit={(e) => {
        e.preventDefault();
        go.mutate();
      }}
      className="space-y-3"
    >
      {head}
      <label className="block text-left text-xs font-bold">
        Your phone number (the one you registered with) / លេខទូរស័ព្ទរបស់អ្នក
        <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" autoComplete="tel" className="mt-1 h-12 w-full rounded-xl border border-outline-variant/40 px-3 text-center text-lg font-semibold tracking-wider" placeholder="012 345 678" />
      </label>
      {go.isError && <p className="text-xs text-error">{errorMessage(go.error)}</p>}
      <Btn type="submit" tone="primary" size="lg" icon="how_to_reg" className="w-full" disabled={phone.trim().length < 6} loading={go.isPending}>
        {go.isPending ? 'Checking in…' : 'Check in / ចុះវត្តមាន'}
      </Btn>
    </form>,
  );
}
