import { useMemo, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { EmptyState, Icon, Modal, Skeleton, StatusPill } from '@/components/ui';
import { api, downloadUrl, errorMessage } from '@/lib/api';
import { cx, fmtDateTime, fmtInt } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';
import { DocumentPreviewPaper, DocumentStylePicker, useDocumentReportStyle, type DocLayout } from './DocumentPreviewPaper';
import { DocumentTemplatesGallery } from './DocumentTemplatesGallery';

interface DocTemplate {
  id: string;
  name: string;
  docType: string;
  paperSize: string;
}

interface CourseDoc {
  id: string;
  documentNumber: string;
  docType: string;
  title: string;
  status: string;
  paymentStatus: string;
  paperSize: string;
  orientation: string;
  currency: string;
  subtotal: number;
  discountAmount: number;
  taxAmount: number;
  totalAmount: number;
  paidAmount: number;
  paymentMethod: string | null;
  counterpartyName: string | null;
  snapshotData: Record<string, unknown>;
  snapshotLayout: DocLayout;
  createdAt: string;
}

interface ShortCoursePreset {
  id: string;
  name: string;
  fee: number;
  duration: string;
  schedule: string;
  active?: boolean;
}

const DEFAULT_COURSES: ShortCoursePreset[] = [
  { id: 'c1', name: 'Excel & BI Data Analytics', fee: 120, duration: '6 Weeks', schedule: 'Mon–Wed Evening (6:00–8:00 PM)', active: true },
  { id: 'c2', name: 'Web Design & React Development', fee: 160, duration: '8 Weeks', schedule: 'Sat–Sun Morning (8:30–11:30 AM)', active: true },
  { id: 'c3', name: 'Python & AI Automation', fee: 180, duration: '8 Weeks', schedule: 'Tue–Thu Evening (6:00–8:00 PM)', active: true },
  { id: 'c4', name: 'Cambodia Accounting & GDT Tax', fee: 140, duration: '6 Weeks', schedule: 'Sat–Sun Afternoon (2:00–5:00 PM)', active: true },
  { id: 'c5', name: 'Business English Communication', fee: 85, duration: '10 Weeks', schedule: 'Mon–Fri Morning (8:00–9:30 AM)', active: true },
];

type FilterTab = 'all' | 'registrations' | 'receipts' | 'unpaid' | 'paid' | 'templates';

export default function TuitionManagementPage() {
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();
  const { lang, setLang } = useI18n();
  const km = lang === 'km';

  const [tab, setTab] = useState<FilterTab>('all');
  const [search, setSearch] = useState('');
  const [courseFilter, setCourseFilter] = useState('');

  // Custom Short Courses catalog (persisted in localStorage)
  const [courses, setCourses] = useState<ShortCoursePreset[]>(() => {
    try {
      const saved = window.localStorage.getItem('nexora-short-courses');
      return saved ? (JSON.parse(saved) as ShortCoursePreset[]) : DEFAULT_COURSES;
    } catch {
      return DEFAULT_COURSES;
    }
  });
  const [showInactiveCourses, setShowInactiveCourses] = useState(false);
  const [courseModalOpen, setCourseModalOpen] = useState(false);
  const [editingCourseId, setEditingCourseId] = useState<string | null>(null);
  const [newCourseName, setNewCourseName] = useState('');
  const [newCourseFee, setNewCourseFee] = useState('120');
  const [newCourseDuration, setNewCourseDuration] = useState('6 Weeks');
  const [newCourseSchedule, setNewCourseSchedule] = useState('Sat–Sun Morning (8:30–11:30 AM)');
  const [newCourseActive, setNewCourseActive] = useState(true);

  const persistCourses = (next: ShortCoursePreset[]) => {
    setCourses(next);
    window.localStorage.setItem('nexora-short-courses', JSON.stringify(next));
  };

  const activeCoursesList = useMemo(() => courses.filter((c) => c.active !== false), [courses]);
  const inactiveCoursesCount = courses.length - activeCoursesList.length;
  const visibleCourses = showInactiveCourses ? courses : activeCoursesList;

  // Registration / Tuition Receipt Modal state
  const [createMode, setCreateMode] = useState<'SCHOOL_REGISTRATION' | 'TUITION_RECEIPT' | null>(null);
  const [templateId, setTemplateId] = useState('');
  const [studentName, setStudentName] = useState('');
  const [studentId, setStudentId] = useState('');
  const [selectedCourse, setSelectedCourse] = useState(DEFAULT_COURSES[0].name);
  const [batchLabel, setBatchLabel] = useState('Batch 01 · Nov 2026');
  const [scheduleShift, setScheduleShift] = useState(DEFAULT_COURSES[0].schedule);
  const [studentPhone, setStudentPhone] = useState('');
  const [paidAmount, setPaidAmount] = useState('0');
  const [paymentMethod, setPaymentMethod] = useState('Bakong KHQR');
  const [feeItems, setFeeItems] = useState<{ name: string; quantity: number; unit_price: number }[]>([
    { name: DEFAULT_COURSES[0].name, quantity: 1, unit_price: DEFAULT_COURSES[0].fee },
    { name: 'Course Materials & Certificate', quantity: 1, unit_price: 15 },
  ]);

  const [previewDoc, setPreviewDoc] = useState<CourseDoc | null>(null);
  const [docStyle, setDocStyle] = useDocumentReportStyle();
  const [payDoc, setPayDoc] = useState<CourseDoc | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('Bakong KHQR');
  const [payRef, setPayRef] = useState('');

  const invalidate = () => void qc.invalidateQueries({ queryKey: ['doc-studio'] });

  const templatesQ = useQuery({
    queryKey: ['doc-studio', 'templates', activeCompany?.id, 'tuition'],
    queryFn: () => api<{ items: DocTemplate[] }>('/documents/templates'),
  });

  const docsQ = useQuery({
    queryKey: ['doc-studio', 'documents', activeCompany?.id, 'tuition-page'],
    queryFn: () => api<{ items: CourseDoc[] }>('/documents/documents', { query: { docTypes: 'SCHOOL_REGISTRATION,TUITION_RECEIPT' } }), // only course documents (not the latest 100 of every kind)
  });

  const schoolTemplates = useMemo(
    () => (templatesQ.data?.items ?? []).filter((t) => t.docType === 'SCHOOL_REGISTRATION' || t.docType === 'TUITION_RECEIPT'),
    [templatesQ.data],
  );

  const courseDocs = useMemo(
    () => (docsQ.data?.items ?? []).filter((d) => d.docType === 'SCHOOL_REGISTRATION' || d.docType === 'TUITION_RECEIPT'),
    [docsQ.data],
  );

  const metrics = useMemo(() => {
    const active = courseDocs.filter((d) => d.status !== 'VOIDED');
    const regs = active.filter((d) => d.docType === 'SCHOOL_REGISTRATION');
    const receipts = active.filter((d) => d.docType === 'TUITION_RECEIPT');
    const billed = regs.reduce((s, d) => s + d.totalAmount, 0);
    const collected =
      regs.reduce((s, d) => s + d.paidAmount, 0) +
      receipts.filter((r) => !r.title.startsWith('Payment Receipt for')).reduce((s, d) => s + d.paidAmount, 0);
    const outstanding = regs.reduce((s, d) => s + Math.max(0, d.totalAmount - d.paidAmount), 0);
    return { enrolledCount: regs.length, activeCourses: activeCoursesList.length, billed, collected, outstanding };
  }, [courseDocs, activeCoursesList.length]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return courseDocs.filter((d) => {
      if (tab === 'registrations' && d.docType !== 'SCHOOL_REGISTRATION') return false;
      if (tab === 'receipts' && d.docType !== 'TUITION_RECEIPT') return false;
      if (tab === 'unpaid' && (d.paymentStatus === 'PAID' || d.status === 'VOIDED')) return false;
      if (tab === 'paid' && d.paymentStatus !== 'PAID') return false;
      const stu = (d.snapshotData?.student as Record<string, unknown> | undefined) ?? {};
      const courseName = String(stu.grade ?? stu.course ?? '');
      if (courseFilter && courseName !== courseFilter) return false;
      if (q) {
        const hay = `${d.documentNumber} ${d.counterpartyName ?? ''} ${stu.id ?? ''} ${courseName} ${stu.guardian ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [courseDocs, tab, search, courseFilter]);

  const totalFees = useMemo(() => feeItems.reduce((s, it) => s + it.quantity * it.unit_price, 0), [feeItems]);

  const applyCoursePreset = (courseName: string) => {
    setSelectedCourse(courseName);
    const found = courses.find((c) => c.name === courseName);
    if (found) {
      setScheduleShift(found.schedule);
      setFeeItems([
        { name: `${found.name} (${found.duration})`, quantity: 1, unit_price: found.fee },
        { name: 'Course Materials & Certificate', quantity: 1, unit_price: 15 },
      ]);
      if (createMode === 'TUITION_RECEIPT') {
        setPaidAmount(String(found.fee + 15));
      }
    }
  };

  const openModal = (mode: 'SCHOOL_REGISTRATION' | 'TUITION_RECEIPT', preset?: ShortCoursePreset) => {
    setCreateMode(mode);
    const match = schoolTemplates.find((t) => t.docType === mode);
    if (match) setTemplateId(match.id);
    setStudentId(`SC-${new Date().getFullYear()}-${String(Math.floor(1000 + Math.random() * 9000))}`);
    const target = preset ?? courses[0];
    if (target) {
      setSelectedCourse(target.name);
      setScheduleShift(target.schedule);
      const nextItems = [
        { name: `${target.name} (${target.duration})`, quantity: 1, unit_price: target.fee },
        { name: 'Course Materials & Certificate', quantity: 1, unit_price: 15 },
      ];
      setFeeItems(nextItems);
      setPaidAmount(mode === 'TUITION_RECEIPT' ? String(target.fee + 15) : '0');
    }
  };

  const openCreateCourseModal = () => {
    setEditingCourseId(null);
    setNewCourseName('');
    setNewCourseFee('120');
    setNewCourseDuration('6 Weeks');
    setNewCourseSchedule('Sat–Sun Morning (8:30–11:30 AM)');
    setNewCourseActive(true);
    setCourseModalOpen(true);
  };

  const openEditCourseModal = (c: ShortCoursePreset) => {
    setEditingCourseId(c.id);
    setNewCourseName(c.name);
    setNewCourseFee(String(c.fee));
    setNewCourseDuration(c.duration);
    setNewCourseSchedule(c.schedule);
    setNewCourseActive(c.active !== false);
    setCourseModalOpen(true);
  };

  const saveShortCourse = () => {
    if (!newCourseName.trim()) return;
    if (editingCourseId) {
      const next = courses.map((c) =>
        c.id === editingCourseId
          ? {
              ...c,
              name: newCourseName.trim(),
              fee: Number(newCourseFee) || 0,
              duration: newCourseDuration.trim() || '6 Weeks',
              schedule: newCourseSchedule.trim() || 'Weekend',
              active: newCourseActive,
            }
          : c,
      );
      persistCourses(next);
      setCourseModalOpen(false);
      toast.success(km ? 'បានកែប្រែវគ្គសិក្សា' : 'Short course updated');
      return;
    }
    const next: ShortCoursePreset[] = [
      ...courses,
      {
        id: `c_${Date.now()}`,
        name: newCourseName.trim(),
        fee: Number(newCourseFee) || 100,
        duration: newCourseDuration.trim() || '6 Weeks',
        schedule: newCourseSchedule.trim() || 'Weekend',
        active: newCourseActive,
      },
    ];
    persistCourses(next);
    setNewCourseName('');
    setCourseModalOpen(false);
    toast.success(km ? 'បានបន្ថែមវគ្គសិក្សា' : 'Short course added to catalog');
  };

  const toggleCourseActive = (c: ShortCoursePreset) => {
    const isCurrentlyActive = c.active !== false;
    if (isCurrentlyActive && !window.confirm(km ? `ដាក់វគ្គសិក្សា "${c.name}" ជាមិនសកម្ម (Inactive)?` : `Set "${c.name}" to Inactive? Existing enrollments are preserved.`)) {
      return;
    }
    const next = courses.map((item) => (item.id === c.id ? { ...item, active: !isCurrentlyActive } : item));
    persistCourses(next);
    if (isCurrentlyActive && courseFilter === c.name) setCourseFilter('');
    toast.info(isCurrentlyActive ? (km ? 'បានដាក់វគ្គសិក្សាជាមិនសកម្ម' : `"${c.name}" set to Inactive`) : (km ? 'បានបើកដំណើរការវគ្គសិក្សាឡើងវិញ' : `"${c.name}" restored to Active`));
  };

  const createMut = useMutation({
    mutationFn: () =>
      api<{ document: CourseDoc }>('/documents/documents', {
        method: 'POST',
        body: {
          templateId,
          title: createMode === 'TUITION_RECEIPT' ? `Course Fee Receipt — ${studentName || 'Trainee'}` : `Course Enrollment — ${studentName || 'Trainee'}`,
          issueImmediately: true,
          currency: 'USD',
          counterpartyName: studentName.trim() || 'Trainee',
          counterpartyPhone: studentPhone.trim() || undefined,
          taxRatePct: 0,
          discountAmount: 0,
          paidAmount: Number(paidAmount) || 0,
          paymentMethod,
          items: feeItems.filter((i) => i.name.trim()),
          extraData: {
            student: {
              name: studentName.trim() || 'Trainee',
              id: studentId.trim() || `SC-${Date.now().toString().slice(-4)}`,
              grade: selectedCourse,
              course: selectedCourse,
              registration_date: new Date().toISOString().slice(0, 10),
              guardian: `${batchLabel} · ${scheduleShift}`,
              phone: studentPhone.trim(),
            },
          },
        },
      }),
    onSuccess: (res) => {
      toast.success(`${res.document.documentNumber} issued!`);
      setCreateMode(null);
      setStudentName('');
      setStudentPhone('');
      setPreviewDoc(res.document);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const collectTuitionMut = useMutation({
    mutationFn: () =>
      api<{ document: CourseDoc; generatedReceiptId: string | null }>(`/documents/documents/${payDoc!.id}/record-payment`, {
        method: 'POST',
        body: { amount: Number(payAmount), paymentMethod: payMethod, paymentReference: payRef.trim() || null, generateReceipt: true },
      }),
    onSuccess: () => {
      toast.success(km ? 'បានកត់ត្រាការបង់ថ្លៃវគ្គសិក្សា និងចេញបង្កាន់ដៃ A5!' : 'Course fee collected & A5 receipt auto-issued!');
      setPayDoc(null);
      setPayAmount('');
      setPayRef('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <UserShell breadcrumb={km ? 'គ្រប់គ្រងវគ្គសិក្សាខ្លី (Short Courses)' : 'Short Course & Tuition Management'}>
      <div className={cx('mx-auto flex w-full max-w-[1440px] flex-col gap-5 px-space-lg py-space-lg', km && 'font-khmer')}>
        <AdminHero
          icon="school"
          title={km ? 'គ្រប់គ្រងវគ្គសិក្សាខ្លី និងថ្លៃសិក្សា' : 'Short Course & Tuition Management'}
          badge={<span className="rounded-full bg-teal-400/25 px-3 py-0.5 font-code-mono text-xs font-bold text-teal-100">Enrollments · Batches · Receipts A5</span>}
          actions={
            <>
              <button type="button" onClick={openCreateCourseModal} className="inline-flex h-10 items-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700">
                <Icon name="menu_book" className="text-[18px]" /> {km ? '+ បន្ថែមវគ្គសិក្សា' : '+ Add Course'}
              </button>
              <button type="button" onClick={() => openModal('TUITION_RECEIPT')} className="inline-flex h-10 items-center gap-2 rounded-xl bg-sky-600 px-4 text-sm font-semibold text-white hover:bg-sky-700">
                <Icon name="payments" className="text-[18px]" /> {km ? 'បង្កាន់ដៃថ្លៃសិក្សា' : 'Course Receipt'}
              </button>
              <button type="button" onClick={() => openModal('SCHOOL_REGISTRATION')} className="inline-flex h-10 items-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700">
                <Icon name="person_add" className="text-[18px]" /> {km ? 'ចុះឈ្មោះសិក្ខាកាម' : 'Enroll Trainee'}
              </button>
            </>
          }
          stats={[
            { icon: 'menu_book', label: km ? 'វគ្គសិក្សា' : 'Courses', value: fmtInt(metrics.activeCourses), color: 'bg-sky-500/20 text-sky-300' },
            { icon: 'school', label: km ? 'សិក្ខាកាមចុះឈ្មោះ' : 'Enrolled', value: fmtInt(metrics.enrolledCount), color: 'bg-teal-500/20 text-teal-300' },
            { icon: 'verified', label: km ? 'ប្រមូលបាន' : 'Collected', value: `$${metrics.collected.toLocaleString(undefined, { maximumFractionDigits: 0 })}`, color: 'bg-emerald-500/20 text-emerald-300' },
            { icon: 'pending_actions', label: km ? 'នៅជំពាក់' : 'Balance Due', value: `$${metrics.outstanding.toLocaleString(undefined, { maximumFractionDigits: 0 })}`, color: 'bg-amber-500/20 text-amber-300' },
          ]}
        />

        {/* Quick Short Course Catalog Cards */}
        <div className="space-y-2.5">
          {inactiveCoursesCount > 0 && (
            <div className="flex items-center justify-end">
              <button
                type="button"
                onClick={() => setShowInactiveCourses((v) => !v)}
                className={cx(
                  'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-bold transition-colors',
                  showInactiveCourses ? 'bg-slate-800 text-white' : 'bg-surface-container-lowest text-on-surface-variant ring-1 ring-outline-variant/25 hover:bg-surface-container-low',
                )}
              >
                <Icon name={showInactiveCourses ? 'visibility_off' : 'visibility'} className="text-[14px]" />
                {showInactiveCourses
                  ? km ? `លាក់វគ្គសិក្សាមិនសកម្ម (${inactiveCoursesCount})` : `Hide Inactive (${inactiveCoursesCount})`
                  : km ? `បង្ហាញវគ្គសិក្សាមិនសកម្ម (${inactiveCoursesCount})` : `Show Inactive (${inactiveCoursesCount})`}
              </button>
            </div>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {visibleCourses.map((c) => {
              const activeFilter = courseFilter === c.name;
              const isInactive = c.active === false;
              return (
                <div
                  key={c.id}
                  onClick={() => !isInactive && setCourseFilter(activeFilter ? '' : c.name)}
                  className={cx(
                    'flex flex-col justify-between gap-2 rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 transition-all',
                    isInactive ? 'opacity-65 ring-outline-variant/20' : 'cursor-pointer hover:-translate-y-0.5 hover:shadow-md',
                    activeFilter ? 'ring-2 ring-primary' : 'ring-outline-variant/15',
                  )}
                >
                  <div>
                    <div className="flex items-center justify-between gap-1">
                      <div className="flex items-center gap-1">
                        <span className="rounded-full bg-teal-50 px-2 py-0.5 text-[10px] font-bold text-teal-700">{c.duration}</span>
                        {isInactive && <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-bold text-slate-600">INACTIVE</span>}
                      </div>
                      <span className="font-code-mono text-sm font-black text-primary">${c.fee}</span>
                    </div>
                    <div className="mt-2 line-clamp-2 text-xs font-bold text-on-surface">{c.name}</div>
                    <div className="mt-0.5 line-clamp-1 text-[10px] text-outline">{c.schedule}</div>
                  </div>
                  <div className="mt-1 flex items-center gap-1.5">
                    {!isInactive ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openModal('SCHOOL_REGISTRATION', c);
                        }}
                        className="inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-full bg-primary-fixed/80 text-[11px] font-bold text-primary hover:bg-primary-fixed"
                      >
                        <Icon name="person_add" className="text-[13px]" /> {km ? 'ចុះឈ្មោះ' : 'Enroll'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleCourseActive(c);
                        }}
                        className="inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-full bg-emerald-100 text-[11px] font-bold text-emerald-800 hover:bg-emerald-200"
                      >
                        <Icon name="restore" className="text-[13px]" /> {km ? 'បើកវិញ' : 'Restore'}
                      </button>
                    )}
                    <button
                      type="button"
                      title={km ? 'កែប្រែវគ្គសិក្សា' : 'Edit course'}
                      onClick={(e) => {
                        e.stopPropagation();
                        openEditCourseModal(c);
                      }}
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-surface-container-low text-on-surface-variant hover:bg-surface-container hover:text-primary"
                    >
                      <Icon name="edit" className="text-[14px]" />
                    </button>
                    {!isInactive && (
                      <button
                        type="button"
                        title={km ? 'ដាក់ជាមិនសកម្ម (Delete / Inactive)' : 'Set Inactive (Delete)'}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleCourseActive(c);
                        }}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-surface-container-low text-on-surface-variant hover:bg-rose-100 hover:text-rose-700"
                      >
                        <Icon name="delete_outline" className="text-[14px]" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl bg-surface-container-lowest p-3 shadow-sm ring-1 ring-outline-variant/15">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['all', km ? 'ទាំងអស់' : 'All Enrollments'],
                ['registrations', km ? 'ទម្រង់ចុះឈ្មោះ' : 'Enrollment Forms'],
                ['receipts', km ? 'បង្កាន់ដៃបង់ប្រាក់' : 'Fee Receipts'],
                ['unpaid', km ? 'នៅជំពាក់' : 'Balance Due'],
                ['paid', km ? 'បង់រួច' : 'Paid in Full'],
                ['templates', km ? 'គំរូឯកសារ' : 'Templates'],
              ] as [FilterTab, string][]
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTab(k)}
                className={cx('h-8 rounded-full px-3.5 text-xs font-bold transition-colors', tab === k ? 'bg-primary text-white' : 'bg-surface-container-low text-on-surface-variant hover:bg-surface-container')}
              >
                {lbl}
              </button>
            ))}
            {courseFilter && (
              <button type="button" onClick={() => setCourseFilter('')} className="inline-flex h-8 items-center gap-1 rounded-full bg-teal-100 px-3 text-xs font-bold text-teal-800">
                {courseFilter} <Icon name="close" className="text-[14px]" />
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <div className="relative">
              <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-[16px] text-outline" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={km ? 'ស្វែងរកសិក្ខាកាម ឬវគ្គសិក្សា…' : 'Search trainee, ID, course…'}
                className="h-9 w-56 rounded-full bg-surface-container-low pl-8 pr-3 text-xs focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
            </div>
            <Link to="/app/forms" className="inline-flex h-9 items-center gap-1 rounded-full bg-surface-container-low px-3.5 text-xs font-bold text-on-surface-variant hover:bg-surface-container">
              <Icon name="dynamic_form" className="text-[15px]" /> Smart Forms
            </Link>
          </div>
        </div>

        {/* Grouped Document Templates Tab OR Enrollments & Receipts Table */}
        {tab === 'templates' ? (
          <DocumentTemplatesGallery
            docTypes={['SCHOOL_REGISTRATION', 'TUITION_RECEIPT']}
            km={km}
            groupTitle={km ? 'គំរូឯកសារវគ្គសិក្សាខ្លី និងថ្លៃសិក្សា' : 'Short Course & Tuition Document Templates'}
            groupDescription={km ? 'គំរូទម្រង់ចុះឈ្មោះសិក្ខាកាម (A4) និងបង្កាន់ដៃបង់ថ្លៃសិក្សា (A5) ពី Document Studio' : 'Enrollment Forms (A4) and Tuition Fee Receipts (A5) synced with Document Studio.'}
            onUseTemplate={(tpl) => {
              const mode = tpl.docType === 'TUITION_RECEIPT' ? 'TUITION_RECEIPT' : 'SCHOOL_REGISTRATION';
              openModal(mode);
              setTemplateId(tpl.id);
            }}
          />
        ) : (
        <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
          {docsQ.isPending ? (
            <div className="p-5"><Skeleton className="h-44 rounded-2xl" /></div>
          ) : filtered.length === 0 ? (
            <EmptyState
              icon="school"
              title={km ? 'មិនទាន់មានសិក្ខាកាមចុះឈ្មោះទេ' : 'No short course enrollments yet'}
              description={km ? 'ចុចលើកាតវគ្គសិក្សាខាងលើ ឬប៊ូតុងចុះឈ្មោះសិក្ខាកាម ដើម្បីចាប់ផ្តើម។' : 'Click any course card above or Enroll Trainee to register a student and issue receipts.'}
              action={
                <button type="button" onClick={() => openModal('SCHOOL_REGISTRATION')} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-5 text-xs font-bold text-white">
                  <Icon name="person_add" className="text-[16px]" /> Enroll First Trainee
                </button>
              }
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-outline-variant/15 bg-surface-container-low/60 uppercase text-outline">
                  <tr>
                    <th className="px-4 py-3">Doc # / Date</th>
                    <th className="px-3 py-3">Trainee &amp; ID</th>
                    <th className="px-3 py-3">Short Course &amp; Schedule</th>
                    <th className="px-3 py-3">Document</th>
                    <th className="px-3 py-3">Fee / Paid</th>
                    <th className="px-3 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/10">
                  {filtered.map((d) => {
                    const stu = (d.snapshotData?.student as Record<string, unknown> | undefined) ?? {};
                    return (
                      <tr key={d.id} className="hover:bg-surface-container-low/40">
                        <td className="px-4 py-3">
                          <div className="font-code-mono font-bold text-primary">{d.documentNumber}</div>
                          <div className="text-[10px] text-outline">{fmtDateTime(d.createdAt)}</div>
                        </td>
                        <td className="px-3 py-3">
                          <div className="font-bold text-on-surface">{String(stu.name || d.counterpartyName || '—')}</div>
                          <div className="font-code-mono text-[10px] text-outline">{String(stu.id || '—')} {stu.phone ? `· ${String(stu.phone)}` : ''}</div>
                        </td>
                        <td className="px-3 py-3">
                          <div className="font-semibold text-on-surface">{String(stu.course || stu.grade || '—')}</div>
                          <div className="text-[10px] text-outline">{String(stu.guardian || '—')}</div>
                        </td>
                        <td className="px-3 py-3">
                          <span className={cx('rounded-full px-2 py-0.5 text-[10px] font-bold', d.docType === 'TUITION_RECEIPT' ? 'bg-sky-100 text-sky-700' : 'bg-teal-100 text-teal-700')}>
                            {d.docType === 'TUITION_RECEIPT' ? 'Fee Receipt' : 'Enrollment'} · {d.paperSize}
                          </span>
                        </td>
                        <td className="px-3 py-3 font-code-mono">
                          <div className="font-bold text-on-surface">${d.totalAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}</div>
                          <div className="text-[10px] text-emerald-700">Paid: ${d.paidAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}</div>
                        </td>
                        <td className="px-3 py-3">
                          <StatusPill status={d.paymentStatus === 'PAID' ? 'READY' : d.paymentStatus === 'PARTIAL' ? 'QUEUED' : 'FAILED'} label={d.paymentStatus} />
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1">
                            <button type="button" onClick={() => setPreviewDoc(d)} className="rounded-full bg-surface-container-low px-2.5 py-1 font-bold hover:bg-surface-container">Print</button>
                            <button type="button" onClick={() => downloadUrl(`/documents/documents/${d.id}/pdf`)} className="rounded-full bg-primary-fixed px-2.5 py-1 font-bold text-primary">PDF</button>
                            {d.status !== 'VOIDED' && d.paymentStatus !== 'PAID' && (
                              <button
                                type="button"
                                onClick={() => (setPayDoc(d), setPayAmount(String(Math.max(0, Number((d.totalAmount - d.paidAmount).toFixed(2))))))}
                                className="rounded-full bg-emerald-100 px-2.5 py-1 font-bold text-emerald-800 hover:bg-emerald-200"
                              >
                                Collect Fee
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
        )}
      </div>

      {/* Create / Edit Short Course Modal */}
      <Modal open={courseModalOpen} onClose={() => setCourseModalOpen(false)} title={editingCourseId ? (km ? 'កែប្រែវគ្គសិក្សា' : 'Edit Short Course') : (km ? 'បន្ថែមវគ្គសិក្សាថ្មី' : 'Add Short Course to Catalog')}>
        <div className="space-y-3 text-xs">
          <div>
            <label className="font-bold">Course Title *</label>
            <input value={newCourseName} onChange={(e) => setNewCourseName(e.target.value)} placeholder="e.g. Digital Marketing & Facebook Ads" className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="font-bold">Course Fee ($)</label>
              <input type="number" value={newCourseFee} onChange={(e) => setNewCourseFee(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" />
            </div>
            <div>
              <label className="font-bold">Duration</label>
              <input value={newCourseDuration} onChange={(e) => setNewCourseDuration(e.target.value)} placeholder="e.g. 6 Weeks" className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3" />
            </div>
          </div>
          <div>
            <label className="font-bold">Schedule / Shift</label>
            <input value={newCourseSchedule} onChange={(e) => setNewCourseSchedule(e.target.value)} placeholder="e.g. Mon–Wed Evening (6:00–8:00 PM)" className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3" />
          </div>
          {editingCourseId && (
            <div>
              <label className="font-bold">Status</label>
              <select
                value={newCourseActive ? 'ACTIVE' : 'INACTIVE'}
                onChange={(e) => setNewCourseActive(e.target.value === 'ACTIVE')}
                className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3"
              >
                <option value="ACTIVE">Active (visible for enrollment)</option>
                <option value="INACTIVE">Inactive (soft-deleted / hidden)</option>
              </select>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setCourseModalOpen(false)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
            <button type="button" onClick={saveShortCourse} disabled={!newCourseName.trim()} className="h-9 rounded-full bg-primary px-5 font-bold text-white">
              {editingCourseId ? (km ? 'រក្សាទុក' : 'Save Changes') : (km ? 'បន្ថែមវគ្គសិក្សា' : 'Add Course')}
            </button>
          </div>
        </div>
      </Modal>

      {/* Enroll Trainee / Issue Course Receipt Modal */}
      <Modal open={Boolean(createMode)} onClose={() => setCreateMode(null)} title={createMode === 'TUITION_RECEIPT' ? 'Issue Short Course Fee Receipt (A5)' : 'Short Course Enrollment Form (A4)'} wide>
        <div className="space-y-4 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="font-bold">Trainee / Student Full Name *</label>
              <input value={studentName} onChange={(e) => setStudentName(e.target.value)} placeholder="e.g. Sok Dara" className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3" />
            </div>
            <div>
              <label className="font-bold">Trainee ID</label>
              <input value={studentId} onChange={(e) => setStudentId(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" />
            </div>
            <div>
              <label className="font-bold">Phone / Telegram</label>
              <input value={studentPhone} onChange={(e) => setStudentPhone(e.target.value)} placeholder="+855 12 345 678" className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3" />
            </div>
            <div>
              <label className="font-bold">Short Course</label>
              <select value={selectedCourse} onChange={(e) => applyCoursePreset(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3">
                {activeCoursesList.map((c) => (
                  <option key={c.id} value={c.name}>{c.name} (${c.fee})</option>
                ))}
              </select>
            </div>
            <div>
              <label className="font-bold">Batch / Intake</label>
              <input value={batchLabel} onChange={(e) => setBatchLabel(e.target.value)} placeholder="Batch 01 · Nov 2026" className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3" />
            </div>
            <div>
              <label className="font-bold">Schedule / Shift</label>
              <input value={scheduleShift} onChange={(e) => setScheduleShift(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3" />
            </div>
          </div>

          <div className="space-y-2 rounded-2xl bg-surface-container-low/70 p-3">
            <div className="flex items-center justify-between">
              <span className="font-bold">Course Fee Breakdown</span>
              <button type="button" onClick={() => setFeeItems((p) => [...p, { name: '', quantity: 1, unit_price: 0 }])} className="font-bold text-primary hover:underline">+ Add Fee</button>
            </div>
            {feeItems.map((it, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2">
                <input value={it.name} onChange={(e) => setFeeItems((p) => p.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)))} placeholder="Fee item" className="col-span-7 h-8 rounded-lg bg-white px-2.5" />
                <input type="number" value={it.quantity} onChange={(e) => setFeeItems((p) => p.map((x, i) => (i === idx ? { ...x, quantity: Number(e.target.value) || 0 } : x)))} className="col-span-1 h-8 rounded-lg bg-white px-2 font-code-mono" />
                <input type="number" step="any" value={it.unit_price} onChange={(e) => setFeeItems((p) => p.map((x, i) => (i === idx ? { ...x, unit_price: Number(e.target.value) || 0 } : x)))} className="col-span-3 h-8 rounded-lg bg-white px-2 font-code-mono" />
                <button type="button" onClick={() => setFeeItems((p) => p.filter((_, i) => i !== idx))} className="col-span-1 text-error"><Icon name="close" className="text-[16px]" /></button>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div>
              <label className="font-bold">Paid Now ($) {createMode === 'TUITION_RECEIPT' && '*'}</label>
              <input type="number" step="any" value={paidAmount} onChange={(e) => setPaidAmount(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" />
            </div>
            <div>
              <label className="font-bold">Payment Method</label>
              <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3">
                <option value="Bakong KHQR">Bakong KHQR</option>
                <option value="Cash">Cash</option>
                <option value="Bank Transfer">Bank Transfer</option>
              </select>
            </div>
            <div className="flex items-end">
              <div className="flex h-9 w-full items-center justify-between rounded-xl bg-teal-50 px-3 font-bold text-teal-900">
                <span>Total Fee:</span>
                <span className="font-code-mono text-sm">${totalFees.toFixed(2)}</span>
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setCreateMode(null)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
            <button type="button" disabled={createMut.isPending || !studentName.trim()} onClick={() => createMut.mutate()} className="h-9 rounded-full bg-primary px-5 font-bold text-white">
              {createMut.isPending ? 'Saving…' : createMode === 'TUITION_RECEIPT' ? 'Issue Fee Receipt' : 'Enroll & Generate Form'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Print Preview Modal */}
      <Modal open={Boolean(previewDoc)} onClose={() => setPreviewDoc(null)} title={previewDoc ? `${previewDoc.documentNumber} — Print & PDF` : ''} wide>
        {previewDoc && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
              <DocumentStylePicker value={docStyle} onChange={setDocStyle} />
              <div className="flex gap-2">
                <button type="button" onClick={() => window.print()} className="inline-flex h-8 items-center gap-1 rounded-full bg-slate-900 px-3.5 text-xs font-bold text-white"><Icon name="print" className="text-[15px]" /> Print</button>
                <button type="button" onClick={() => downloadUrl(`/documents/documents/${previewDoc.id}/pdf`, { style: docStyle })} className="inline-flex h-8 items-center gap-1 rounded-full bg-primary px-3.5 text-xs font-bold text-white"><Icon name="picture_as_pdf" className="text-[15px]" /> Download PDF</button>
              </div>
            </div>
            <div className="max-h-[65vh] overflow-y-auto rounded-2xl bg-slate-100 p-4">
              <DocumentPreviewPaper layout={previewDoc.snapshotLayout} paperSize={previewDoc.paperSize} orientation={previewDoc.orientation} data={previewDoc.snapshotData} status={previewDoc.status} totals={previewDoc} reportStyle={docStyle} />
            </div>
          </div>
        )}
      </Modal>

      {/* Collect Course Fee Modal */}
      <Modal open={Boolean(payDoc)} onClose={() => setPayDoc(null)} title="Collect Course Fee & Issue A5 Receipt">
        {payDoc && (
          <div className="space-y-3 text-xs">
            <p className="text-outline">Remaining balance for <strong>{payDoc.counterpartyName}</strong> ({payDoc.documentNumber}): <strong>${(payDoc.totalAmount - payDoc.paidAmount).toFixed(2)}</strong></p>
            <input type="number" step="any" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} className="h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" placeholder="Amount ($)" />
            <select value={payMethod} onChange={(e) => setPayMethod(e.target.value)} className="h-9 w-full rounded-xl bg-surface-container-low px-3">
              <option value="Bakong KHQR">Bakong KHQR</option>
              <option value="Cash">Cash</option>
              <option value="Bank Transfer">Bank Transfer</option>
            </select>
            <input value={payRef} onChange={(e) => setPayRef(e.target.value)} className="h-9 w-full rounded-xl bg-surface-container-low px-3" placeholder="Payment reference (optional)" />
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setPayDoc(null)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
              <button type="button" disabled={collectTuitionMut.isPending} onClick={() => collectTuitionMut.mutate()} className="h-9 rounded-full bg-emerald-600 px-5 font-bold text-white">Confirm &amp; Issue Receipt</button>
            </div>
          </div>
        )}
      </Modal>
    </UserShell>
  );
}
