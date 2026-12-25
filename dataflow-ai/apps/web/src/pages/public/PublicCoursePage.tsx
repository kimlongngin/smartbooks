import { Btn } from '@/pages/education/Btn';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Icon, PageLoader } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';

interface CoursePageData {
  school: { name: string; nameKm: string | null; logoUrl: string | null; phone: string | null; address: string | null };
  /** descriptionHtml / descriptionKmHtml are sanitized on the server (only simple formatting tags) */
  course: { title: string; titleKm: string | null; category: string | null; descriptionHtml: string | null; descriptionKmHtml: string | null; posterUrl: string | null; certificate: boolean };
  class: {
    name: string;
    status: string;
    startDate: string | null;
    endDate: string | null;
    schedule: string | null;
    teacherName: string | null;
    location: string | null;
    currency: string;
    price: number;
    priceNow: number;
    earlyBird: boolean;
    earlyBirdUntil: string | null;
    capacity: number | null;
    seatsLeft: number | null;
    installmentPlan: { label: string; pct: number; dueDate: string | null }[];
    requireApproval: boolean;
  };
  otherClasses: { name: string; slug: string; startDate: string | null }[];
}

const money = (n: number, c: string) => (c === 'KHR' ? `${Math.round(n).toLocaleString('en-US')} ៛` : `$${n.toFixed(2)}`);
const day = (d: string | null) => (d ? new Date(d).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : null);
const input = 'h-11 w-full rounded-xl border border-outline-variant/40 bg-white px-3 text-sm focus:border-primary focus:outline-none';
const LEVELS: [string, string][] = [
  ['NONE', 'No experience · មិនទាន់មាន'],
  ['BEGINNER', 'Beginner · កម្រិតដំបូង'],
  ['INTERMEDIATE', 'Intermediate · កម្រិតមធ្យម'],
  ['ADVANCED', 'Advanced · កម្រិតខ្ពស់'],
];

/** Public course page from the class link: details + registration form → pay link. */
export default function PublicCoursePage() {
  const { slug = '' } = useParams<{ slug: string }>();
  const nav = useNavigate();
  const q = useQuery({ queryKey: ['public-course', slug], queryFn: () => api<CoursePageData>(`/public/education/classes/${slug}`), retry: false, refetchOnWindowFocus: false });
  const [f, setF] = useState({ fullName: '', phone: '', telegram: '', gender: '', isMinor: false, guardianName: '', guardianPhone: '', experienceLevel: '', experience: '', payPlan: 'FULL', website: '' });
  const [done, setDone] = useState<{ status: string; payPath: string | null; alreadyRegistered: boolean } | null>(null);
  const reg = useMutation({
    mutationFn: () =>
      api<{ status: string; payPath: string | null; alreadyRegistered: boolean }>(`/public/education/classes/${slug}/register`, {
        method: 'POST',
        body: {
          fullName: f.fullName.trim(),
          phone: f.phone.trim(),
          telegram: f.telegram.trim() || null,
          gender: f.gender || null,
          isMinor: f.isMinor,
          guardianName: f.isMinor ? f.guardianName.trim() || null : null,
          guardianPhone: f.isMinor ? f.guardianPhone.trim() || null : null,
          experienceLevel: f.experienceLevel || null,
          experience: f.experience.trim() || null,
          payPlan: f.payPlan,
          ...(f.website ? { website: f.website } : {}),
        },
      }),
    onSuccess: (r) => {
      if (r.payPath) nav(r.payPath);
      else setDone(r);
    },
  });

  if (q.isLoading) return <PageLoader label="Loading course…" />;
  if (q.isError || !q.data) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f5f7fc] p-6 text-center">
        <div className="max-w-md rounded-3xl bg-white p-8 shadow-md">
          <Icon name="event_busy" className="text-[40px] text-outline" />
          <h1 className="mt-3 text-lg font-bold">This class isn't available</h1>
          <p className="mt-1 text-xs text-outline">The link may be old or registration hasn't opened yet. Please contact the school.</p>
        </div>
      </div>
    );
  }
  const { school, course, class: cls, otherClasses } = q.data;
  const open = cls.status === 'OPEN';
  const full = cls.seatsLeft === 0;
  const plan = cls.installmentPlan;
  const valid = f.fullName.trim().length >= 2 && f.phone.trim().length >= 6 && (!f.isMinor || f.guardianName.trim().length >= 2);

  return (
    <div className="min-h-screen bg-[#f5f7fc] pb-12">
      <header className="bg-white shadow-sm">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-3">
          {school.logoUrl ? <img src={school.logoUrl} alt="" className="h-10 w-10 rounded-xl object-contain" /> : <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-white"><Icon name="school" className="text-[22px]" /></span>}
          <div className="min-w-0">
            <div className="truncate text-sm font-black text-on-surface">{school.name}</div>
            {school.nameKm && <div className="truncate text-xs text-on-surface-variant">{school.nameKm}</div>}
          </div>
        </div>
      </header>

      <main className="mx-auto mt-4 max-w-3xl space-y-4 px-4">
        <section className="overflow-hidden rounded-3xl bg-white shadow-md ring-1 ring-outline-variant/15">
          {course.posterUrl && <img src={course.posterUrl} alt={`${course.title} poster`} className="max-h-[420px] w-full bg-surface-container-low object-contain" />}
          <div className="space-y-3 p-5">
            <div>
              {course.category && <span className="rounded-full bg-primary-fixed px-2 py-0.5 text-[10px] font-bold uppercase text-primary">{course.category}</span>}
              <h1 className="mt-1 text-2xl font-black leading-tight text-on-surface">{course.title}</h1>
              {course.titleKm && <div className="text-lg text-on-surface-variant">{course.titleKm}</div>}
              <div className="mt-0.5 text-sm font-semibold text-primary">{cls.name}</div>
            </div>
            <div className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
              {cls.startDate && <Info icon="event" label="Starts / ចាប់ផ្តើម" value={`${day(cls.startDate)}${cls.endDate ? ` → ${day(cls.endDate)}` : ''}`} />}
              {cls.schedule && <Info icon="schedule" label="Schedule / ម៉ោងសិក្សា" value={cls.schedule} />}
              {cls.teacherName && <Info icon="person" label="Teacher / គ្រូបង្រៀន" value={cls.teacherName} />}
              {cls.location && <Info icon="location_on" label="Where / ទីតាំង" value={cls.location} />}
              {cls.seatsLeft !== null && <Info icon="event_seat" label="Seats left / កៅអីនៅសល់" value={full ? 'Full — join the waitlist' : `${cls.seatsLeft} of ${cls.capacity}`} />}
              {course.certificate && <Info icon="workspace_premium" label="Certificate / វិញ្ញាបនបត្រ" value="Yes, on completion" />}
            </div>
            <div className="flex flex-wrap items-end gap-3 rounded-2xl bg-surface-container-low/60 p-4">
              <div>
                <div className="text-[10px] font-bold uppercase text-outline">Fee / តម្លៃសិក្សា</div>
                <div className="font-metric-display text-3xl font-black text-primary">{money(cls.priceNow, cls.currency)}</div>
                {cls.earlyBird && (
                  <div className="text-xs text-emerald-700">
                    <span className="mr-1 text-outline line-through">{money(cls.price, cls.currency)}</span>
                    Early-bird price until {day(cls.earlyBirdUntil)}
                  </div>
                )}
              </div>
              {plan.length > 1 && (
                <div className="text-xs text-on-surface-variant">
                  or pay in {plan.length} parts: {plan.map((p) => `${p.label} ${p.pct}%`).join(' · ')}
                </div>
              )}
            </div>
            {(course.descriptionHtml || course.descriptionKmHtml) && (
              <div className="space-y-3 text-sm text-on-surface">
                {course.descriptionHtml && <div className="rich-text" dangerouslySetInnerHTML={{ __html: course.descriptionHtml }} />}
                {course.descriptionKmHtml && <div className="rich-text border-t border-outline-variant/15 pt-3 text-on-surface-variant" dangerouslySetInnerHTML={{ __html: course.descriptionKmHtml }} />}
              </div>
            )}
          </div>
        </section>

        <section className="rounded-3xl bg-white p-5 shadow-md ring-1 ring-outline-variant/15">
          {done ? (
            <div className="py-4 text-center">
              <Icon name={done.status === 'WAITLIST' ? 'hourglass_top' : 'check_circle'} className={cx('text-[44px]', done.status === 'WAITLIST' ? 'text-sky-600' : 'text-emerald-600')} />
              <h2 className="mt-2 text-lg font-bold">{done.status === 'WAITLIST' ? "You're on the waitlist" : done.alreadyRegistered ? "You're already registered" : 'Registered!'}</h2>
              <p className="mt-1 text-sm text-on-surface-variant">{done.status === 'WAITLIST' ? 'The class is full. We will contact you as soon as a seat opens.' : 'The school will contact you soon.'}</p>
              {done.payPath && <Link to={done.payPath} className="mt-4 inline-flex h-11 items-center rounded-full bg-primary px-6 text-sm font-bold text-white">Go to payment</Link>}
            </div>
          ) : !open ? (
            <div className="py-4 text-center text-sm text-on-surface-variant">
              <Icon name="lock_clock" className="text-[36px] text-outline" />
              <p className="mt-2 font-semibold">Registration for this class is closed.</p>
              {otherClasses.length > 0 && (
                <div className="mt-3 space-y-1">
                  <div className="text-xs text-outline">Other classes open now:</div>
                  {otherClasses.map((o) => (
                    <Link key={o.slug} to={`/course/${o.slug}`} className="block font-semibold text-primary hover:underline">{o.name}{o.startDate ? ` · ${day(o.startDate)}` : ''}</Link>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (valid) reg.mutate();
              }}
            >
              <h2 className="text-lg font-black">{full ? 'Join the waitlist / ចុះឈ្មោះរង់ចាំ' : 'Register / ចុះឈ្មោះ'}</h2>
              <input className={input} value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} placeholder="Full name / ឈ្មោះពេញ *" autoComplete="name" />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <input className={input} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="Phone / លេខទូរស័ព្ទ *" inputMode="tel" autoComplete="tel" />
                <input className={input} value={f.telegram} onChange={(e) => setF({ ...f, telegram: e.target.value })} placeholder="Telegram (@username)" />
              </div>
              <div className="flex flex-wrap gap-2 text-sm" role="radiogroup" aria-label="Gender">
                {[
                  ['MALE', 'Male / ប្រុស'],
                  ['FEMALE', 'Female / ស្រី'],
                  ['OTHER', 'Other / ផ្សេងៗ'],
                ].map(([v, l]) => (
                  <button key={v} type="button" role="radio" aria-checked={f.gender === v} onClick={() => setF({ ...f, gender: v })} className={cx('h-10 rounded-full px-4 font-semibold ring-1', f.gender === v ? 'bg-primary text-white ring-primary' : 'bg-white text-on-surface-variant ring-outline-variant/40')}>
                    {l}
                  </button>
                ))}
              </div>
              <label className="flex items-center gap-2 text-sm font-semibold">
                <input type="checkbox" checked={f.isMinor} onChange={(e) => setF({ ...f, isMinor: e.target.checked })} /> Under 18 / អាយុក្រោម ១៨ ឆ្នាំ
              </label>
              {f.isMinor && (
                <div className="grid grid-cols-1 gap-3 rounded-2xl bg-amber-50 p-3 sm:grid-cols-2">
                  <input className={input} value={f.guardianName} onChange={(e) => setF({ ...f, guardianName: e.target.value })} placeholder="Parent / guardian name *" />
                  <input className={input} value={f.guardianPhone} onChange={(e) => setF({ ...f, guardianPhone: e.target.value })} placeholder="Parent / guardian phone" inputMode="tel" />
                </div>
              )}
              <select className={input} value={f.experienceLevel} onChange={(e) => setF({ ...f, experienceLevel: e.target.value })} aria-label="Experience level">
                <option value="">Your experience with this subject / បទពិសោធន៍…</option>
                {LEVELS.map(([v, l]) => (
                  <option key={v} value={v}>{l}</option>
                ))}
              </select>
              <textarea
                rows={3}
                className={cx(input, 'h-auto py-2')}
                value={f.experience}
                onChange={(e) => setF({ ...f, experience: e.target.value })}
                placeholder="Tell the teacher what you already know and what you want to learn (optional)"
              />
              {plan.length > 1 && !full && (
                <div className="space-y-1.5">
                  <div className="text-xs font-bold">How would you like to pay?</div>
                  {[
                    ['FULL', `Pay in full · ${money(cls.priceNow, cls.currency)}`],
                    ['INSTALLMENTS', `Installments · ${plan.map((p) => `${p.label} ${money((cls.priceNow * p.pct) / 100, cls.currency)}${p.dueDate ? ` (by ${new Date(p.dueDate).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })})` : ' now'}`).join(', ')}`],
                  ].map(([v, l]) => (
                    <label key={v} className={cx('flex cursor-pointer items-start gap-2 rounded-xl p-3 text-sm ring-1', f.payPlan === v ? 'bg-primary-fixed/50 ring-primary' : 'ring-outline-variant/40')}>
                      <input type="radio" name="payPlan" checked={f.payPlan === v} onChange={() => setF({ ...f, payPlan: v })} className="mt-1" />
                      <span>{l}</span>
                    </label>
                  ))}
                </div>
              )}
              {/* Honeypot: hidden from people, bots fill it in */}
              <input tabIndex={-1} autoComplete="off" value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} className="absolute -left-[9999px] h-0 w-0 opacity-0" aria-hidden="true" name="website" />
              {reg.isError && <p className="text-xs text-error">{errorMessage(reg.error)}</p>}
              <Btn
                type="submit"
                tone="primary"
                size="lg"
                className="w-full"
                icon={full ? 'hourglass_top' : cls.requireApproval ? 'send' : 'how_to_reg'}
                trailingIcon={!full && !cls.requireApproval ? 'arrow_forward' : undefined}
                disabled={!valid}
                loading={reg.isPending}
              >
                {reg.isPending ? 'Sending…' : full ? 'Join waitlist' : cls.requireApproval ? 'Send my registration' : 'Register & continue to payment'}
              </Btn>
              <p className="text-center text-[11px] text-outline">Your details go only to {school.name}{school.phone ? ` · ${school.phone}` : ''}.</p>
            </form>
          )}
        </section>
      </main>
    </div>
  );
}

function Info({ icon, label, value }: { icon: string; label: string; value: string }) {
  return (
    <div className="flex items-start gap-2 rounded-xl bg-surface-container-low/50 px-3 py-2">
      <Icon name={icon} className="mt-0.5 text-[18px] text-primary" />
      <div className="min-w-0">
        <div className="text-[10px] font-bold uppercase text-outline">{label}</div>
        <div className="font-semibold text-on-surface">{value}</div>
      </div>
    </div>
  );
}
