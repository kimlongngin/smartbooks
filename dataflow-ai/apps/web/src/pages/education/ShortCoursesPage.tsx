import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { EmptyState, Icon, Modal, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { toast, useActiveCompany, useAuth } from '@/stores';
import { ClassRoster } from './ClassRoster';
import { CourseDocumentsTab } from './CourseDocumentsTab';
import { Btn, btnClass } from './Btn';
import { RichTextEditor, htmlToText } from '@/components/RichTextEditor';
import { CLASS_STATUS, EXPERIENCE, fmtDay, fullUrl, money, type ClassSummary, type Course, type Overview, type PlanStep } from './types';

type Tab = 'courses' | 'documents' | 'class' | 'students' | 'reports' | 'settings';
const TABS: Tab[] = ['courses', 'documents', 'class', 'students', 'reports', 'settings'];

const input = 'h-9 w-full rounded-xl bg-surface-container-low px-3 text-xs ring-1 ring-outline-variant/30 focus:outline-none focus:ring-2 focus:ring-primary';

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block space-y-1">
      <span className="text-[10px] font-bold uppercase tracking-wide text-outline">{label}</span>
      {children}
      {hint && <span className="block text-[10px] text-outline">{hint}</span>}
    </label>
  );
}

/** Short courses: catalogue → classes (intakes) → students, payments, attendance, certificates. */
export default function ShortCoursesPage() {
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();
  const user = useAuth((s) => s.user);
  const isAdmin = user?.role === 'ADMIN' || activeCompany?.myRole === 'OWNER' || activeCompany?.myRole === 'ADMIN';
  const [params] = useSearchParams();
  const [tab, setTab] = useState<Tab>(() => (TABS.includes(params.get('tab') as Tab) ? (params.get('tab') as Tab) : 'courses'));
  const [classId, setClassId] = useState<string | null>(null);
  const [courseModal, setCourseModal] = useState<Course | 'new' | null>(null);
  const [classModal, setClassModal] = useState<{ course: Course; cls: ClassSummary | null } | null>(null);
  const [qrFor, setQrFor] = useState<ClassSummary | null>(null);

  const q = useQuery({ queryKey: ['education', 'overview', activeCompany?.id], queryFn: () => api<Overview>('/education/overview') });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['education'] });

  // Courses that were saved only in this browser by the old page: offer a one-time import
  const legacy = useMemo(() => {
    try {
      const raw = window.localStorage.getItem('nexora-short-courses');
      const list = raw ? (JSON.parse(raw) as { id: string; name: string; fee: number; duration?: string; schedule?: string; active?: boolean }[]) : [];
      const known = new Set((q.data?.courses ?? []).flatMap((c) => [c.legacyKey, c.title]));
      return list.filter((p) => p && p.name && !known.has(p.id) && !known.has(p.name));
    } catch {
      return [];
    }
  }, [q.data]);
  const importLegacy = useMutation({
    mutationFn: () => api<{ created: number }>('/education/courses/import', { method: 'POST', body: { presets: legacy.map((p) => ({ ...p, fee: Number(p.fee) || 0 })) } }),
    onSuccess: (r) => (toast.success(`Imported ${r.created} course${r.created === 1 ? '' : 's'}`), refresh()),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const stats = useMemo(() => {
    const classes = (q.data?.courses ?? []).flatMap((c) => c.classes);
    return {
      open: classes.filter((c) => c.status === 'OPEN').length,
      students: classes.reduce((a, c) => a + c.seatsTaken, 0),
      collected: classes.reduce((a, c) => a + c.collected, 0),
      owed: classes.reduce((a, c) => a + (c.billed - c.collected), 0),
    };
  }, [q.data]);

  const openClass = (id: string) => (setClassId(id), setTab('class'));

  return (
    <UserShell breadcrumb="Short Courses">
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-5 px-space-lg py-space-xl">
        <AdminHero
          icon="school"
          title="Short Courses"
          actions={
            <>
              <Btn tone="light" size="md" icon="add_circle" onClick={() => setCourseModal('new')}>
                New course
              </Btn>
            </>
          }
          stats={[
            { icon: 'event_available', label: 'Open classes', value: stats.open },
            { icon: 'groups', label: 'Students', value: stats.students },
            { icon: 'payments', label: 'Collected', value: money(stats.collected) },
            { icon: 'pending_actions', label: 'Still owed', value: money(stats.owed) },
          ]}
        />

        <div className="flex flex-wrap gap-1.5 rounded-3xl bg-surface-container-lowest p-1.5 shadow-sm ring-1 ring-outline-variant/15">
          {(
            [
              ['courses', 'menu_book', 'Courses & classes'],
              ['documents', 'receipt_long', 'Registrations & receipts'],
              ['class', 'groups', 'Class roster'],
              ['students', 'badge', 'Students'],
              ['reports', 'monitoring', 'Reports'],
              ['settings', 'tune', 'School & alerts'],
            ] as [Tab, string, string][]
          ).map(([k, icon, label]) => (
            <button
              key={k}
              type="button"
              disabled={k === 'class' && !classId}
              onClick={() => setTab(k)}
              className={cx(
                'inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-xs font-bold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:cursor-not-allowed disabled:opacity-40',
                tab === k ? 'bg-primary text-white shadow-sm' : 'text-on-surface-variant hover:bg-surface-container-low hover:text-primary',
              )}
            >
              <Icon name={icon} className="text-[16px]" /> {label}
            </button>
          ))}
        </div>

        {tab === 'courses' && (
          <>
            {legacy.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-amber-50 px-4 py-3 text-xs text-amber-900 ring-1 ring-amber-200">
                <span>
                  <Icon name="info" className="mr-1 align-middle text-[16px]" />
                  {legacy.length} course{legacy.length === 1 ? ' was' : 's were'} saved only in this browser by the old page. Import them so every staff member sees them.
                </span>
                <Btn tone="primary" icon="cloud_upload" loading={importLegacy.isPending} onClick={() => importLegacy.mutate()}>
                  Import {legacy.length}
                </Btn>
              </div>
            )}
            {q.isLoading ? (
              <Skeleton className="h-64" />
            ) : (q.data?.courses ?? []).length === 0 ? (
              <div className="rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
                <EmptyState
                  icon="school"
                  title="No courses yet"
                  description="Create a course (e.g. “Excel & Power BI”), then add a class with dates, seats and price. Share the class link so students can register and pay."
                  action={<Btn tone="primary" size="md" icon="add_circle" onClick={() => setCourseModal('new')}>Create your first course</Btn>}
                />
              </div>
            ) : (
              <div className="space-y-4">
                {q.data!.courses.map((c) => (
                  <CourseCard key={c.id} course={c} onEdit={() => setCourseModal(c)} onNewClass={() => setClassModal({ course: c, cls: null })} onEditClass={(cls) => setClassModal({ course: c, cls })} onOpenClass={openClass} onQr={setQrFor} onChanged={refresh} />
                ))}
              </div>
            )}
          </>
        )}

        {tab === 'class' && classId && <ClassRoster classId={classId} isAdmin={isAdmin} onBack={() => setTab('courses')} />}
        {tab === 'documents' && <CourseDocumentsTab onOpenClass={openClass} />}
        {tab === 'students' && <StudentsTab onOpenClass={openClass} />}
        {tab === 'reports' && <ReportsTab onOpenClass={openClass} />}
        {tab === 'settings' && <SettingsTab isAdmin={isAdmin} />}
      </div>

      <CourseModal course={courseModal} onClose={() => setCourseModal(null)} onSaved={refresh} />
      <ClassModal target={classModal} onClose={() => setClassModal(null)} onSaved={refresh} onCreated={(cls) => setQrFor(cls)} />
      <LinkQrModal cls={qrFor} onClose={() => setQrFor(null)} />
    </UserShell>
  );
}

// ───────────────────────── Courses & classes ─────────────────────────

function CourseCard({
  course,
  onEdit,
  onNewClass,
  onEditClass,
  onOpenClass,
  onQr,
  onChanged,
}: {
  course: Course;
  onEdit: () => void;
  onNewClass: () => void;
  onEditClass: (c: ClassSummary) => void;
  onOpenClass: (id: string) => void;
  onQr: (c: ClassSummary) => void;
  onChanged: () => void;
}) {
  const poster = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append('poster', file);
      return api(`/education/courses/${course.id}/poster`, { method: 'POST', form });
    },
    onSuccess: () => (toast.success('Poster updated'), onChanged()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const copy = async (path: string) => {
    await navigator.clipboard.writeText(fullUrl(path)).catch(() => undefined);
    toast.success('Registration link copied — share it on Facebook, Telegram or a poster');
  };
  return (
    <div className={cx('overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15', !course.isActive && 'opacity-60')}>
      <div className="flex flex-col gap-4 p-4 sm:flex-row">
        <label className="group relative flex h-36 w-full shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-2xl bg-surface-container-low ring-1 ring-outline-variant/20 sm:w-48" title="Upload a poster or image">
          {course.posterUrl ? <img src={course.posterUrl} alt={`${course.title} poster`} className="h-full w-full object-cover" /> : <span className="flex flex-col items-center gap-1 text-[11px] font-semibold text-outline"><Icon name="add_photo_alternate" className="text-[28px]" />Add poster</span>}
          <span className="absolute inset-x-0 bottom-0 bg-black/50 py-1 text-center text-[10px] font-bold text-white opacity-0 group-hover:opacity-100">{poster.isPending ? 'Uploading…' : 'Change poster'}</span>
          <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" aria-label={`Poster for ${course.title}`} onChange={(e) => e.target.files?.[0] && poster.mutate(e.target.files[0])} />
        </label>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-base font-black text-on-surface">{course.title}</h2>
              {course.titleKm && <div className="text-sm text-on-surface-variant">{course.titleKm}</div>}
              <div className="mt-0.5 flex flex-wrap gap-1.5 text-[10px]">
                {course.category && <span className="rounded-full bg-primary-fixed px-2 py-0.5 font-bold text-primary">{course.category}</span>}
                {course.certificateEnabled && <span className="rounded-full bg-indigo-50 px-2 py-0.5 font-bold text-indigo-700">Certificate</span>}
                {!course.isActive && <span className="rounded-full bg-surface-container px-2 py-0.5 font-bold text-outline">Hidden</span>}
              </div>
            </div>
            <div className="flex gap-1.5">
              <Btn icon="edit" onClick={onEdit}>Edit</Btn>
              <Btn tone="primary" icon="add" onClick={onNewClass}>New class</Btn>
            </div>
          </div>
          {course.description && <p className="mt-2 line-clamp-2 text-xs text-on-surface-variant">{htmlToText(course.description)}</p>}
        </div>
      </div>
      {course.classes.length === 0 ? (
        <div className="border-t border-outline-variant/15 px-4 py-3 text-xs text-outline">No classes yet — add one with dates, seats and price to open registration.</div>
      ) : (
        <div className="overflow-x-auto border-t border-outline-variant/15">
          <table className="w-full text-left text-xs">
            <thead className="bg-surface-container-low/60 text-[10px] uppercase text-outline">
              <tr>
                <th className="px-4 py-2">Class</th>
                <th className="px-3 py-2">Dates</th>
                <th className="px-3 py-2">Seats</th>
                <th className="px-3 py-2">Price</th>
                <th className="px-3 py-2">Collected</th>
                <th className="px-4 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant/10">
              {course.classes.map((cls) => (
                <tr key={cls.id} className="hover:bg-surface-container-low/40">
                  <td className="px-4 py-2.5">
                    <button type="button" onClick={() => onOpenClass(cls.id)} className="font-bold text-primary hover:underline">{cls.name}</button>
                    <div className="mt-0.5"><span className={cx('rounded-full px-2 py-0.5 text-[10px] font-bold', CLASS_STATUS[cls.status].cls)}>{CLASS_STATUS[cls.status].label}</span></div>
                  </td>
                  <td className="px-3 py-2.5 text-on-surface-variant">
                    {fmtDay(cls.startDate)}
                    {cls.endDate ? ` → ${fmtDay(cls.endDate)}` : ''}
                    {cls.schedule && <div className="text-[10px] text-outline">{cls.schedule}</div>}
                  </td>
                  <td className="px-3 py-2.5">
                    <span className="font-code-mono font-bold">{cls.seatsTaken}</span>
                    {cls.capacity ? <span className="text-outline"> / {cls.capacity}</span> : <span className="text-outline"> (no limit)</span>}
                    {cls.waitlist > 0 && <div className="text-[10px] font-semibold text-sky-700">+{cls.waitlist} waiting</div>}
                  </td>
                  <td className="px-3 py-2.5 font-code-mono">
                    {money(cls.price, cls.currency)}
                    {cls.earlyBirdPrice !== null && <div className="text-[10px] text-emerald-700">Early bird {money(cls.earlyBirdPrice, cls.currency)}</div>}
                    {cls.installmentPlan.length > 1 && <div className="text-[10px] text-outline">{cls.installmentPlan.length} installments</div>}
                  </td>
                  <td className="px-3 py-2.5 font-code-mono">
                    {money(cls.collected, cls.currency)}
                    <div className="text-[10px] text-outline">of {money(cls.billed, cls.currency)}</div>
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <div className="inline-flex flex-wrap justify-end gap-1">
                      <Btn size="xs" icon="groups" onClick={() => onOpenClass(cls.id)}>Roster</Btn>
                      <Btn size="xs" icon="link" disabled={cls.status === 'DRAFT'} title={cls.status === 'DRAFT' ? 'Open the class for registration first' : 'Copy the registration link'} onClick={() => copy(cls.publicPath)}>Link</Btn>
                      <Btn size="xs" icon="qr_code_2" onClick={() => onQr(cls)}>QR</Btn>
                      <Btn size="xs" square icon="edit" aria-label={`Edit class ${cls.name}`} title="Edit class" onClick={() => onEditClass(cls)} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function CourseModal({ course, onClose, onSaved }: { course: Course | 'new' | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ title: '', titleKm: '', category: '', description: '', descriptionKm: '', certificateEnabled: true, isActive: true });
  const [descLang, setDescLang] = useState<'en' | 'km'>('en');
  const [aiOpen, setAiOpen] = useState(false);
  useEffect(() => {
    if (course && course !== 'new')
      setF({ title: course.title, titleKm: course.titleKm ?? '', category: course.category ?? '', description: course.description ?? '', descriptionKm: course.descriptionKm ?? '', certificateEnabled: course.certificateEnabled, isActive: course.isActive });
    else if (course === 'new') setF({ title: '', titleKm: '', category: '', description: '', descriptionKm: '', certificateEnabled: true, isActive: true });
  }, [course]);
  const save = useMutation({
    mutationFn: () => {
      const body = { ...f, titleKm: f.titleKm || null, category: f.category || null, description: f.description || null, descriptionKm: f.descriptionKm || null };
      return course === 'new' ? api('/education/courses', { method: 'POST', body }) : api(`/education/courses/${(course as Course).id}`, { method: 'PATCH', body });
    },
    onSuccess: () => (toast.success('Course saved'), onSaved(), onClose()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal open={Boolean(course)} onClose={onClose} title={course === 'new' ? 'New course' : 'Edit course'} wide>
      <div className="space-y-3 text-xs">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Course name *"><input className={input} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Excel & Power BI" /></Field>
          <Field label="Name in Khmer"><input className={input} value={f.titleKm} onChange={(e) => setF({ ...f, titleKm: e.target.value })} placeholder="ឈ្មោះវគ្គជាភាសាខ្មែរ" /></Field>
          <Field label="Category"><input className={input} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} placeholder="e.g. Data, Languages, Accounting" /></Field>
          <div className="flex flex-col justify-end gap-1.5">
            <label className="flex items-center gap-2 font-semibold"><input type="checkbox" checked={f.certificateEnabled} onChange={(e) => setF({ ...f, certificateEnabled: e.target.checked })} /> Students get a certificate</label>
            <label className="flex items-center gap-2 font-semibold"><input type="checkbox" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Show this course (untick to hide it)</label>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-1 rounded-full bg-surface-container-low p-1">
            {(['en', 'km'] as const).map((l) => (
              <button key={l} type="button" onClick={() => setDescLang(l)} className={cx('inline-flex h-7 items-center gap-1 rounded-full px-3 text-[11px] font-bold transition-all', descLang === l ? 'bg-primary text-white shadow-sm' : 'text-on-surface-variant hover:text-primary')}>
                <Icon name="translate" className="text-[14px]" /> {l === 'en' ? 'Description (English)' : 'ការពិពណ៌នា (ខ្មែរ)'}
              </button>
            ))}
          </div>
          <Btn tone="ai" icon="auto_awesome" aria-expanded={aiOpen} onClick={() => setAiOpen(!aiOpen)}>
            Write with AI
          </Btn>
        </div>
        {aiOpen && <AiWriter title={f.title} category={f.category} onResult={(r) => setF((cur) => ({ ...cur, description: r.html ?? cur.description, descriptionKm: r.htmlKm ?? cur.descriptionKm }))} />}
        {descLang === 'en' ? (
          <RichTextEditor label="Course description in English" value={f.description} onChange={(html) => setF((cur) => ({ ...cur, description: html }))} />
        ) : (
          <RichTextEditor label="Course description in Khmer" value={f.descriptionKm} onChange={(html) => setF((cur) => ({ ...cur, descriptionKm: html }))} />
        )}
        <p className="text-[11px] text-outline">Shown on the registration page. Add a poster image from the course card after saving.</p>
        <div className="flex justify-end gap-2">
          <Btn size="md" icon="close" onClick={onClose}>Cancel</Btn>
          <Btn tone="primary" size="md" icon="save" disabled={f.title.trim().length < 2} loading={save.isPending} onClick={() => save.mutate()}>Save course</Btn>
        </div>
      </div>
    </Modal>
  );
}

/** A short brief → a draft description (English, Khmer or both) that the school then edits. */
function AiWriter({ title, category, onResult }: { title: string; category: string; onResult: (r: { html: string | null; htmlKm: string | null }) => void }) {
  const [b, setB] = useState({ audience: '', level: 'Beginner', duration: '', outcomes: '', extra: '', tone: 'friendly', language: 'both' });
  const gen = useMutation({
    mutationFn: () =>
      api<{ html: string | null; htmlKm: string | null; source: 'claude' | 'template' }>('/education/ai/course-description', {
        method: 'POST',
        body: {
          title,
          category: category || null,
          audience: b.audience || null,
          level: b.level || null,
          duration: b.duration || null,
          outcomes: b.outcomes.split('\n').map((o) => o.trim()).filter(Boolean).slice(0, 12),
          extra: b.extra || null,
          tone: b.tone,
          language: b.language,
        },
      }),
    onSuccess: (r) => {
      onResult(r);
      toast.success(r.source === 'claude' ? 'Draft written — review and edit it before saving' : 'Starter draft added (AI is not connected on this server) — edit it before saving');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="space-y-2 rounded-2xl bg-violet-50/70 p-3 ring-1 ring-violet-200">
      <div className="text-[11px] text-violet-900">Tell the AI about the course; it writes a draft in the editor below. Always check it before saving.</div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <Field label="Who is it for?"><input className={input} value={b.audience} onChange={(e) => setB({ ...b, audience: e.target.value })} placeholder="e.g. shop owners, office staff" /></Field>
        <Field label="Level">
          <select className={input} value={b.level} onChange={(e) => setB({ ...b, level: e.target.value })}>
            {['Beginner', 'Intermediate', 'Advanced', 'All levels'].map((l) => <option key={l}>{l}</option>)}
          </select>
        </Field>
        <Field label="Length"><input className={input} value={b.duration} onChange={(e) => setB({ ...b, duration: e.target.value })} placeholder="e.g. 6 weeks, 12 sessions" /></Field>
      </div>
      <Field label="What will students learn? (one per line)">
        <textarea rows={3} className={cx(input, 'h-auto py-2')} value={b.outcomes} onChange={(e) => setB({ ...b, outcomes: e.target.value })} placeholder={'Clean data with Power Query\nBuild pivot tables\nCreate a sales dashboard'} />
      </Field>
      <Field label="Anything else? (optional)"><input className={input} value={b.extra} onChange={(e) => setB({ ...b, extra: e.target.value })} placeholder="e.g. bring your own laptop; small classes" /></Field>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="flex gap-2">
          <select aria-label="Language" className={cx(input, 'w-auto')} value={b.language} onChange={(e) => setB({ ...b, language: e.target.value })}>
            <option value="both">English + Khmer</option>
            <option value="en">English</option>
            <option value="km">Khmer</option>
          </select>
          <select aria-label="Tone" className={cx(input, 'w-auto')} value={b.tone} onChange={(e) => setB({ ...b, tone: e.target.value })}>
            <option value="friendly">Friendly</option>
            <option value="professional">Professional</option>
          </select>
        </div>
        <Btn tone="ai" size="md" icon="auto_awesome" disabled={title.trim().length < 2} loading={gen.isPending} onClick={() => gen.mutate()} title={title.trim().length < 2 ? 'Enter the course name first' : undefined}>
          {gen.isPending ? 'Writing…' : 'Write draft'}
        </Btn>
      </div>
    </div>
  );
}

function ClassModal({ target, onClose, onSaved, onCreated }: { target: { course: Course; cls: ClassSummary | null } | null; onClose: () => void; onSaved: () => void; onCreated: (cls: ClassSummary) => void }) {
  const blank = { name: '', status: 'OPEN', startDate: '', endDate: '', schedule: '', teacherName: '', location: '', capacity: '', price: '', earlyBirdPrice: '', earlyBirdUntil: '', requireApproval: false };
  const [f, setF] = useState(blank);
  const [plan, setPlan] = useState<PlanStep[]>([]);
  useEffect(() => {
    const c = target?.cls;
    if (!target) return;
    setF(
      c
        ? {
            name: c.name,
            status: c.status,
            startDate: c.startDate?.slice(0, 10) ?? '',
            endDate: c.endDate?.slice(0, 10) ?? '',
            schedule: c.schedule ?? '',
            teacherName: c.teacherName ?? '',
            location: c.location ?? '',
            capacity: c.capacity ? String(c.capacity) : '',
            price: String(c.price),
            earlyBirdPrice: c.earlyBirdPrice !== null ? String(c.earlyBirdPrice) : '',
            earlyBirdUntil: c.earlyBirdUntil?.slice(0, 10) ?? '',
            requireApproval: c.requireApproval,
          }
        : blank,
    );
    setPlan(c?.installmentPlan ?? []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);
  const planSum = plan.reduce((a, s) => a + (Number(s.pct) || 0), 0);
  const planOk = plan.length === 0 || Math.abs(planSum - 100) < 0.01;
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: f.name,
        status: f.status,
        startDate: f.startDate || null,
        endDate: f.endDate || null,
        schedule: f.schedule || null,
        teacherName: f.teacherName || null,
        location: f.location || null,
        capacity: f.capacity ? Number(f.capacity) : null,
        price: Number(f.price) || 0,
        earlyBirdPrice: f.earlyBirdPrice ? Number(f.earlyBirdPrice) : null,
        earlyBirdUntil: f.earlyBirdPrice && f.earlyBirdUntil ? f.earlyBirdUntil : null,
        installmentPlan: plan.length > 1 ? plan.map((s) => ({ ...s, pct: Number(s.pct) })) : [],
        requireApproval: f.requireApproval,
      };
      return target!.cls
        ? api<{ class: ClassSummary }>(`/education/classes/${target!.cls.id}`, { method: 'PATCH', body })
        : api<{ class: ClassSummary }>(`/education/courses/${target!.course.id}/classes`, { method: 'POST', body });
    },
    onSuccess: (r) => {
      const isNew = !target!.cls;
      toast.success(isNew ? 'Class created — share the registration link with students' : 'Class saved');
      onSaved();
      onClose();
      if (isNew) onCreated(r.class); // straight to "share with students"
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal open={Boolean(target)} onClose={onClose} title={target ? `${target.cls ? 'Edit class' : 'New class'} — ${target.course.title}` : 'Class'} wide>
      {target && (
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="Class name *" hint="e.g. “June 2026 – evening”"><input className={input} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
            <Field label="Status">
              <select className={input} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
                <option value="DRAFT">Draft (link not public yet)</option>
                <option value="OPEN">Open for registration</option>
                <option value="CLOSED">Registration closed</option>
                <option value="FINISHED">Finished</option>
              </select>
            </Field>
            <Field label="Seats" hint="Empty = no limit. When full, new students join the waitlist."><input type="number" min={1} className={input} value={f.capacity} onChange={(e) => setF({ ...f, capacity: e.target.value })} /></Field>
            <Field label="Start date"><input type="date" className={input} value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value })} /></Field>
            <Field label="End date"><input type="date" className={input} value={f.endDate} onChange={(e) => setF({ ...f, endDate: e.target.value })} /></Field>
            <Field label="Schedule"><input className={input} value={f.schedule} onChange={(e) => setF({ ...f, schedule: e.target.value })} placeholder="Mon–Wed 6:00–8:00 PM" /></Field>
            <Field label="Teacher"><input className={input} value={f.teacherName} onChange={(e) => setF({ ...f, teacherName: e.target.value })} /></Field>
            <Field label="Location / online"><input className={input} value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} placeholder="Room 2, BKK1 — or Zoom" /></Field>
            <div />
            <Field label="Price (USD) *"><input type="number" min={0} step="any" className={input} value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></Field>
            <Field label="Early-bird price"><input type="number" min={0} step="any" className={input} value={f.earlyBirdPrice} onChange={(e) => setF({ ...f, earlyBirdPrice: e.target.value })} /></Field>
            <Field label="Early bird until"><input type="date" className={input} disabled={!f.earlyBirdPrice} value={f.earlyBirdUntil} onChange={(e) => setF({ ...f, earlyBirdUntil: e.target.value })} /></Field>
          </div>
          <label className="flex items-start gap-2 rounded-2xl bg-surface-container-low/50 p-3">
            <input type="checkbox" className="mt-0.5" checked={f.requireApproval} onChange={(e) => setF({ ...f, requireApproval: e.target.checked })} />
            <span>
              <span className="font-bold">Accept online registrations first</span>
              <span className="block text-[11px] text-outline">Students who register by link wait until you accept them; then they get the invoice and can pay from their link. Untick to let them pay straight away.</span>
            </span>
          </label>

          <div className="space-y-2 rounded-2xl bg-surface-container-low/50 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-bold">Installments</div>
                <div className="text-[11px] text-outline">Students can choose to pay in full or follow this plan. Leave empty for full payment only.</div>
              </div>
              <div className="flex gap-1.5">
                <Btn size="xs" icon="splitscreen" onClick={() => setPlan([{ label: 'Deposit', pct: 50, dueDate: null }, { label: 'Second payment', pct: 50, dueDate: f.startDate || null }])}>50 / 50</Btn>
                <Btn
                  size="xs"
                  icon="view_week"
                  onClick={() => setPlan([{ label: 'Deposit', pct: 40, dueDate: null }, { label: 'Second payment', pct: 30, dueDate: f.startDate || null }, { label: 'Final payment', pct: 30, dueDate: null }])}
                >
                  3 payments
                </Btn>
                <Btn size="xs" icon="add" onClick={() => setPlan([...plan, { label: `Payment ${plan.length + 1}`, pct: 0, dueDate: null }])}>Add</Btn>
                {plan.length > 0 && <Btn size="xs" tone="danger" icon="payments" onClick={() => setPlan([])}>Full payment only</Btn>}
              </div>
            </div>
            {plan.map((s, i) => (
              <div key={i} className="grid grid-cols-12 items-center gap-2">
                <input className={cx(input, 'col-span-5')} value={s.label} onChange={(e) => setPlan(plan.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} aria-label={`Installment ${i + 1} name`} />
                <div className="col-span-2 flex items-center gap-1">
                  <input type="number" min={1} max={100} className={input} value={s.pct || ''} onChange={(e) => setPlan(plan.map((x, j) => (j === i ? { ...x, pct: Number(e.target.value) } : x)))} aria-label={`Installment ${i + 1} percent`} />
                  <span>%</span>
                </div>
                <input type="date" className={cx(input, 'col-span-4')} value={s.dueDate ?? ''} onChange={(e) => setPlan(plan.map((x, j) => (j === i ? { ...x, dueDate: e.target.value || null } : x)))} aria-label={`Installment ${i + 1} due date`} title="Empty = due when registering" />
                <div className="col-span-1 flex justify-center"><Btn size="xs" square tone="danger" icon="delete" onClick={() => setPlan(plan.filter((_, j) => j !== i))} aria-label={`Remove installment ${i + 1}`} title="Remove" /></div>
              </div>
            ))}
            {plan.length > 0 && (
              <div className={cx('text-[11px] font-semibold', planOk ? 'text-emerald-700' : 'text-error')}>
                Total {planSum}% {planOk ? '✓' : '— must be 100%'} · Empty date = due when the student registers
              </div>
            )}
          </div>
          <div className="flex justify-end gap-2">
            <Btn size="md" icon="close" onClick={onClose}>Cancel</Btn>
            <Btn tone="primary" size="md" icon="save" disabled={!f.name.trim() || f.price === '' || !planOk} loading={save.isPending} onClick={() => save.mutate()}>Save class</Btn>
          </div>
        </div>
      )}
    </Modal>
  );
}

function LinkQrModal({ cls, onClose }: { cls: ClassSummary | null; onClose: () => void }) {
  const q = useQuery({ queryKey: ['education', 'qr', cls?.id], queryFn: () => api<{ url: string; qrDataUrl: string }>(`/education/classes/${cls!.id}/qr`), enabled: Boolean(cls) });
  return (
    <Modal open={Boolean(cls)} onClose={onClose} title={cls ? `Share with students — ${cls.name}` : 'Share'}>
      {!q.data && <div className="py-10 text-center text-xs text-outline">Preparing the registration link…</div>}
      {q.data && (
        <div className="flex flex-col items-center gap-3 text-center text-xs">
          <p className="text-on-surface-variant">Send this link on Facebook, Telegram or Messenger, or print the QR. Students register themselves, then pay and download their invoice from their own page.</p>
          <div className="flex w-full items-center gap-2 rounded-2xl bg-surface-container-low p-2">
            <span className="min-w-0 flex-1 truncate text-left font-code-mono text-[11px]">{q.data.url}</span>
            <Btn
              tone="primary"
              size="md"
              icon="content_copy"
              onClick={async () => {
                await navigator.clipboard.writeText(q.data!.url).catch(() => undefined);
                toast.success('Registration link copied');
              }}
            >
              Copy link
            </Btn>
          </div>
          <img src={q.data.qrDataUrl} alt="Registration QR code" className="h-64 w-64 rounded-2xl ring-1 ring-outline-variant/20" />
          {cls?.status === 'DRAFT' && <p className="font-semibold text-amber-700">This class is still a draft — open it for registration before sharing.</p>}
          <div className="flex gap-2">
            <a href={q.data.qrDataUrl} download={`register-${cls?.slug}.png`} className={btnClass({ tone: 'primary', size: 'md' })}><Icon name="download" className="text-[18px]" /> Download for poster</a>
            <a href={q.data.url} target="_blank" rel="noopener noreferrer" className={btnClass({ size: 'md' })}><Icon name="open_in_new" className="text-[18px]" /> Open page</a>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ───────────────────────── Students ─────────────────────────

interface TraineeRow {
  id: string;
  code: string;
  fullName: string;
  phone: string;
  telegram: string | null;
  gender: string | null;
  guardianName: string | null;
  enrollments: { id: string; status: string; classId: string; total: number; paidAmount: number; experienceLevel: string | null; class: { name: string; course: { title: string } } }[];
}

function StudentsTab({ onOpenClass }: { onOpenClass: (id: string) => void }) {
  const [search, setSearch] = useState('');
  const q = useQuery({ queryKey: ['education', 'trainees', search], queryFn: () => api<{ items: TraineeRow[] }>('/education/trainees', { query: { q: search || undefined } }) });
  return (
    <div className="space-y-3">
      <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, phone, Telegram or student ID…" className={cx(input, 'h-10 max-w-md bg-surface-container-lowest')} />
      <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
        {(q.data?.items ?? []).length === 0 ? (
          <EmptyState icon="badge" title="No students yet" description="Students appear here when they register by link or you add them to a class." />
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="bg-surface-container-low/60 text-[10px] uppercase text-outline">
              <tr>
                <th className="px-4 py-2">Student</th>
                <th className="px-3 py-2">Contact</th>
                <th className="px-3 py-2">Classes</th>
                <th className="px-4 py-2 text-right">Owes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant/10">
              {q.data!.items.map((t) => {
                const owes = t.enrollments.filter((e) => e.status !== 'CANCELLED' && e.status !== 'WAITLIST').reduce((a, e) => a + (e.total - e.paidAmount), 0);
                return (
                  <tr key={t.id}>
                    <td className="px-4 py-2.5">
                      <div className="font-bold">{t.fullName}</div>
                      <div className="font-code-mono text-[10px] text-outline">{t.code}{t.gender ? ` · ${t.gender.toLowerCase()}` : ''}{t.guardianName ? ` · guardian ${t.guardianName}` : ''}</div>
                    </td>
                    <td className="px-3 py-2.5">{t.phone}{t.telegram && <div className="text-[10px] text-sky-700">{t.telegram}</div>}</td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap gap-1">
                        {t.enrollments.map((e) => (
                          <button key={e.id} type="button" onClick={() => onOpenClass(e.classId)} className="rounded-full bg-surface-container-low px-2 py-0.5 text-[10px] font-semibold hover:bg-primary-fixed" title={e.experienceLevel ? EXPERIENCE[e.experienceLevel]?.en : undefined}>
                            {e.class.course.title} · {e.class.name} <span className="text-outline">({e.status.toLowerCase().replace('_', ' ')})</span>
                          </button>
                        ))}
                      </div>
                    </td>
                    <td className={cx('px-4 py-2.5 text-right font-code-mono font-bold', owes > 0.005 ? 'text-amber-700' : 'text-emerald-700')}>{money(owes)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

// ───────────────────────── Reports ─────────────────────────

interface ReportRow {
  classId: string;
  course: string;
  className: string;
  status: ClassSummary['status'];
  startDate: string | null;
  capacity: number | null;
  seatsTaken: number;
  fillPct: number | null;
  waitlist: number;
  cancelled: number;
  pageViews: number;
  publicRegistrations: number;
  conversionPct: number | null;
  billed: number;
  collected: number;
  outstanding: number;
  overdue: number;
  sessionsHeld: number;
  avgAttendancePct: number | null;
  completed: number;
}

function Bar({ pct, tone = 'bg-primary' }: { pct: number | null; tone?: string }) {
  if (pct === null) return <span className="text-outline">—</span>;
  return (
    <div className="flex items-center gap-1.5">
      <div className="h-1.5 w-16 overflow-hidden rounded-full bg-surface-container"><div className={cx('h-full rounded-full', tone)} style={{ width: `${Math.min(100, pct)}%` }} /></div>
      <span className="font-code-mono">{pct}%</span>
    </div>
  );
}

function ReportsTab({ onOpenClass }: { onOpenClass: (id: string) => void }) {
  const q = useQuery({
    queryKey: ['education', 'reports'],
    queryFn: () =>
      api<{
        classes: ReportRow[];
        courses: { courseId: string; course: string; classes: number; students: number; billed: number; collected: number; outstanding: number; completed: number }[];
        totals: { students: number; billed: number; collected: number; outstanding: number; overdue: number; pageViews: number; publicRegistrations: number };
      }>('/education/reports'),
  });
  if (q.isLoading || !q.data) return <Skeleton className="h-64" />;
  const t = q.data.totals;
  const card = (label: string, value: ReactNode, tone = 'text-on-surface') => (
    <div className="rounded-2xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
      <div className="text-[10px] font-bold uppercase text-outline">{label}</div>
      <div className={cx('mt-1 font-metric-display text-xl font-black', tone)}>{value}</div>
    </div>
  );
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {card('Students', t.students)}
        {card('Billed', money(t.billed))}
        {card('Collected', money(t.collected), 'text-emerald-700')}
        {card('Still owed', money(t.outstanding), 'text-amber-700')}
        {card('Overdue', money(t.overdue), t.overdue > 0 ? 'text-error' : 'text-on-surface')}
        {card('Link visits → sign-ups', `${t.pageViews} → ${t.publicRegistrations}`)}
      </div>
      <div className="overflow-x-auto rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
        <table className="w-full text-left text-xs">
          <thead className="bg-surface-container-low/60 text-[10px] uppercase text-outline">
            <tr>
              <th className="px-4 py-2">Class</th>
              <th className="px-3 py-2">Full</th>
              <th className="px-3 py-2" title="People who opened the registration link and then registered">Visits → registered</th>
              <th className="px-3 py-2">Collected / billed</th>
              <th className="px-3 py-2">Owed</th>
              <th className="px-3 py-2">Attendance</th>
              <th className="px-3 py-2">Certificates</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-outline-variant/10">
            {q.data.classes.map((r) => (
              <tr key={r.classId} className="hover:bg-surface-container-low/40">
                <td className="px-4 py-2.5">
                  <button type="button" onClick={() => onOpenClass(r.classId)} className="font-bold text-primary hover:underline">{r.course} · {r.className}</button>
                  <div className="text-[10px] text-outline">{fmtDay(r.startDate)} · {CLASS_STATUS[r.status].label}</div>
                </td>
                <td className="px-3 py-2.5">
                  <Bar pct={r.fillPct} tone={r.fillPct !== null && r.fillPct >= 100 ? 'bg-emerald-500' : 'bg-primary'} />
                  <div className="text-[10px] text-outline">{r.seatsTaken}{r.capacity ? ` / ${r.capacity}` : ''} seats{r.waitlist ? ` · ${r.waitlist} waiting` : ''}{r.cancelled ? ` · ${r.cancelled} cancelled` : ''}</div>
                </td>
                <td className="px-3 py-2.5">{r.pageViews} → {r.publicRegistrations}<div className="text-[10px] text-outline">{r.conversionPct !== null ? `${r.conversionPct}% sign up` : 'no visits yet'}</div></td>
                <td className="px-3 py-2.5 font-code-mono">{money(r.collected)}<div className="text-[10px] text-outline">of {money(r.billed)}</div></td>
                <td className="px-3 py-2.5 font-code-mono">{money(r.outstanding)}{r.overdue > 0 && <div className="text-[10px] font-bold text-error">{money(r.overdue)} overdue</div>}</td>
                <td className="px-3 py-2.5"><Bar pct={r.avgAttendancePct} tone="bg-teal-500" /><div className="text-[10px] text-outline">{r.sessionsHeld} sessions held</div></td>
                <td className="px-3 py-2.5 font-code-mono">{r.completed}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="overflow-x-auto rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
        <div className="px-4 pt-3 text-sm font-bold">By course</div>
        <table className="w-full text-left text-xs">
          <thead className="text-[10px] uppercase text-outline">
            <tr><th className="px-4 py-2">Course</th><th className="px-3 py-2">Classes</th><th className="px-3 py-2">Students</th><th className="px-3 py-2">Revenue (billed)</th><th className="px-3 py-2">Collected</th><th className="px-3 py-2">Owed</th><th className="px-3 py-2">Completed</th></tr>
          </thead>
          <tbody className="divide-y divide-outline-variant/10">
            {q.data.courses.map((c) => (
              <tr key={c.courseId}><td className="px-4 py-2 font-bold">{c.course}</td><td className="px-3 py-2">{c.classes}</td><td className="px-3 py-2">{c.students}</td><td className="px-3 py-2 font-code-mono">{money(c.billed)}</td><td className="px-3 py-2 font-code-mono text-emerald-700">{money(c.collected)}</td><td className="px-3 py-2 font-code-mono text-amber-700">{money(c.outstanding)}</td><td className="px-3 py-2">{c.completed}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ───────────────────────── Settings: school name, Telegram, certificates ─────────────────────────

interface EduSettings {
  schoolName: string;
  schoolNameKm: string;
  schoolLogoUrl: string | null;
  schoolPhone: string;
  schoolAddress: string;
  telegramConnected: boolean;
  telegramChatId: string;
  notifyRegistrations: boolean;
  notifyPaymentClaims: boolean;
  lastTelegramError: string | null;
  certMinAttendancePct: number;
  certRequireFullPayment: boolean;
  certSignatoryName: string;
  certSignatoryTitle: string;
}

function SettingsTab({ isAdmin }: { isAdmin: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['education', 'settings'], queryFn: () => api<{ settings: EduSettings; school: { name: string } }>('/education/settings') });
  const [f, setF] = useState<EduSettings | null>(null);
  const [token, setToken] = useState('');
  useEffect(() => {
    if (q.data && !f) setF(q.data.settings);
  }, [q.data, f]);
  const save = useMutation({
    mutationFn: (extra: Record<string, unknown> = {}) =>
      api('/education/settings', {
        method: 'PUT',
        body: {
          schoolName: f!.schoolName || null,
          schoolNameKm: f!.schoolNameKm || null,
          schoolPhone: f!.schoolPhone || null,
          schoolAddress: f!.schoolAddress || null,
          telegramChatId: f!.telegramChatId,
          ...(token.trim() ? { telegramBotToken: token.trim() } : {}),
          notifyRegistrations: f!.notifyRegistrations,
          notifyPaymentClaims: f!.notifyPaymentClaims,
          certMinAttendancePct: Number(f!.certMinAttendancePct) || 0,
          certRequireFullPayment: f!.certRequireFullPayment,
          certSignatoryName: f!.certSignatoryName || null,
          certSignatoryTitle: f!.certSignatoryTitle || null,
          ...extra,
        },
      }),
    onSuccess: () => {
      toast.success('Settings saved');
      setToken('');
      setF(null);
      void qc.invalidateQueries({ queryKey: ['education'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const test = useMutation({
    mutationFn: () => api('/education/settings/telegram-test', { method: 'POST' }),
    onSuccess: () => toast.success('Test message sent — check your Telegram group'),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const logo = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append('logo', file);
      return api<{ schoolLogoUrl: string }>('/education/settings/logo', { method: 'POST', form });
    },
    onSuccess: (r) => (toast.success('Logo updated'), setF((p) => (p ? { ...p, schoolLogoUrl: r.schoolLogoUrl } : p)), void qc.invalidateQueries({ queryKey: ['education'] })),
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!f) return <Skeleton className="h-64" />;
  const card = 'space-y-3 rounded-3xl bg-surface-container-lowest p-5 text-xs shadow-sm ring-1 ring-outline-variant/15';
  return (
    <fieldset disabled={!isAdmin} className="grid grid-cols-1 gap-4 xl:grid-cols-3">
      {!isAdmin && <p className="xl:col-span-3 rounded-2xl bg-amber-50 px-4 py-2 text-xs text-amber-900">Only owners and admins can change these settings.</p>}
      <div className={card}>
        <div className="text-sm font-bold">School name & contact</div>
        <p className="text-[11px] text-outline">Shown on the registration page, forms, receipts and certificates instead of the company name.</p>
        <div className="flex items-center gap-3">
          <label className="flex h-16 w-16 cursor-pointer items-center justify-center overflow-hidden rounded-2xl bg-surface-container-low ring-1 ring-outline-variant/30" title="Upload logo">
            {f.schoolLogoUrl ? <img src={f.schoolLogoUrl} alt="School logo" className="h-full w-full object-contain" /> : <Icon name="add_photo_alternate" className="text-[24px] text-outline" />}
            <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" aria-label="School logo" onChange={(e) => e.target.files?.[0] && logo.mutate(e.target.files[0])} />
          </label>
          <span className="text-[11px] text-outline">Logo (PNG/JPG, square works best)</span>
        </div>
        <Field label="School name"><input className={input} value={f.schoolName} onChange={(e) => setF({ ...f, schoolName: e.target.value })} placeholder={q.data?.school.name} /></Field>
        <Field label="School name in Khmer"><input className={input} value={f.schoolNameKm} onChange={(e) => setF({ ...f, schoolNameKm: e.target.value })} /></Field>
        <Field label="Phone"><input className={input} value={f.schoolPhone} onChange={(e) => setF({ ...f, schoolPhone: e.target.value })} /></Field>
        <Field label="Address"><input className={input} value={f.schoolAddress} onChange={(e) => setF({ ...f, schoolAddress: e.target.value })} /></Field>
      </div>

      <div className={card}>
        <div className="flex items-center justify-between">
          <div className="text-sm font-bold">Telegram alerts</div>
          <span className={cx('rounded-full px-2 py-0.5 text-[10px] font-bold', f.telegramConnected ? 'bg-emerald-100 text-emerald-800' : 'bg-surface-container text-outline')}>{f.telegramConnected ? 'Connected' : 'Not connected'}</span>
        </div>
        <ol className="list-decimal space-y-0.5 pl-4 text-[11px] text-on-surface-variant">
          <li>In Telegram, open <b>@BotFather</b>, send <code>/newbot</code>, and copy the token it gives you.</li>
          <li>Add the bot to your staff group (or channel as admin) and send any message there.</li>
          <li>Get the group's chat ID (e.g. with <b>@RawDataBot</b>; group IDs start with −100).</li>
        </ol>
        <Field label={f.telegramConnected ? 'Bot token (saved — type to replace)' : 'Bot token'}><input className={input} type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="123456789:AA…" /></Field>
        <Field label="Group / channel chat ID"><input className={input} value={f.telegramChatId} onChange={(e) => setF({ ...f, telegramChatId: e.target.value })} placeholder="-1001234567890" /></Field>
        <label className="flex items-center gap-2 font-semibold"><input type="checkbox" checked={f.notifyRegistrations} onChange={(e) => setF({ ...f, notifyRegistrations: e.target.checked })} /> New registrations & waitlist</label>
        <label className="flex items-center gap-2 font-semibold"><input type="checkbox" checked={f.notifyPaymentClaims} onChange={(e) => setF({ ...f, notifyPaymentClaims: e.target.checked })} /> Student says they paid (with proof)</label>
        {f.lastTelegramError && <p className="rounded-xl bg-error-container/40 px-3 py-2 text-[11px] text-error">Last error: {f.lastTelegramError}</p>}
        <div className="flex flex-wrap gap-2">
          <Btn tone="info" icon="send" disabled={!f.telegramConnected} loading={test.isPending} onClick={() => test.mutate()}>Send test message</Btn>
          {f.telegramConnected && <Btn tone="danger" icon="link_off" onClick={() => save.mutate({ disconnectTelegram: true })}>Disconnect</Btn>}
        </div>
      </div>

      <div className={card}>
        <div className="text-sm font-bold">Certificates</div>
        <p className="text-[11px] text-outline">A certificate can be issued when a student meets these rules. Owners/admins can still issue one manually.</p>
        <Field label="Minimum attendance (%)" hint="Counted over sessions already held. 0 = no attendance rule."><input type="number" min={0} max={100} className={input} value={f.certMinAttendancePct} onChange={(e) => setF({ ...f, certMinAttendancePct: Number(e.target.value) })} /></Field>
        <label className="flex items-center gap-2 font-semibold"><input type="checkbox" checked={f.certRequireFullPayment} onChange={(e) => setF({ ...f, certRequireFullPayment: e.target.checked })} /> Fees must be fully paid</label>
        <Field label="Signed by (name)"><input className={input} value={f.certSignatoryName} onChange={(e) => setF({ ...f, certSignatoryName: e.target.value })} placeholder="e.g. Chan Dara" /></Field>
        <Field label="Title"><input className={input} value={f.certSignatoryTitle} onChange={(e) => setF({ ...f, certSignatoryTitle: e.target.value })} placeholder="e.g. Director" /></Field>
      </div>
      <div className="flex justify-end xl:col-span-3">
        <Btn tone="primary" size="md" icon="save" loading={save.isPending} onClick={() => save.mutate({})}>Save settings</Btn>
      </div>
    </fieldset>
  );
}
