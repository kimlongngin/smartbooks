import { useMemo, useState, type ReactNode } from 'react';
import { useI18n } from '@/lib/i18n';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { EmptyState, Icon, Modal, Skeleton, StatusPill } from '@/components/ui';
import { DOCUMENT_REPORT_STYLES, useDocumentReportStyle, type DocumentReportStyle } from '@/pages/documents/DocumentPreviewPaper';
import { api, downloadUrl, errorMessage } from '@/lib/api';
import { cx, fmtDateTime, fmtInt } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';

type AttSection = 'register' | 'shifts' | 'overtime' | 'exceptions' | 'import' | 'devices';

interface ShiftRow {
  id: string;
  code: string;
  name: string;
  nameKm: string | null;
  shiftType: string;
  startTime: string;
  endTime: string;
  isOvernight: boolean;
  breakMinutes: number;
  graceLateMinutes: number;
  assignedCount: number;
}

interface HolidayRow {
  id: string;
  holidayDate: string;
  name: string;
  nameKm: string | null;
  isPaid: boolean;
}

interface SummaryRow {
  id: string;
  workDate: string;
  firstCheckIn: string | null;
  lastCheckOut: string | null;
  scheduledHours: number;
  actualHours: number;
  breakDeductedMinutes: number;
  payableHours: number;
  lateMinutes: number;
  earlyDepartureMinutes: number;
  overtimeCandidateHrs: number;
  approvedOvertimeHrs: number;
  isHolidayWork: boolean;
  status: string;
  approvalStatus: string;
  employee: { id: string; employeeCode: string; firstName: string; lastName: string; department: string };
  shift: { id: string; code: string; name: string; isOvernight: boolean } | null;
}

interface ExceptionRow {
  id: string;
  workDate: string;
  exceptionType: string;
  reason: string;
  status: string;
  submittedByName: string | null;
  reviewedByName: string | null;
  employee: { id: string; employeeCode: string; firstName: string; lastName: string; department: string };
}

interface OtRow {
  id: string;
  workDate: string;
  classification: string;
  requestedHours: number;
  approvedHours: number;
  multiplier: number;
  reason: string;
  status: string;
  approvedByName: string | null;
  verifiedByName: string | null;
  employee: { id: string; employeeCode: string; firstName: string; lastName: string; department: string };
}

interface ImportJobRow {
  id: string;
  fileName: string;
  totalRows: number;
  importedRows: number;
  skippedRows: number;
  errorRows: number;
  status: string;
  createdAt: string;
}

const VALID_SECTIONS: AttSection[] = ['register', 'shifts', 'overtime', 'exceptions', 'import', 'devices'];

const fmtLocalTime = (iso: string | null) => {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'Asia/Phnom_Penh', hour: '2-digit', minute: '2-digit' });
};
const fmtInOut = (inIso: string | null, outIso: string | null) => (inIso || outIso ? `${fmtLocalTime(inIso)} → ${fmtLocalTime(outIso)}` : '—');
const fmtLongDate = (ymd: string) =>
  new Date(`${ymd}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const fmtMonth = (ym: string) => new Date(`${ym}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
/** "MISSING_CHECKOUT" → "Missing checkout" */
const humanize = (code: string) => code.charAt(0) + code.slice(1).toLowerCase().replace(/_/g, ' ');
const OT_LABEL: Record<string, string> = { NORMAL_OT: 'Normal', NIGHT_OT: 'Night', REST_DAY_OT: 'Rest day', HOLIDAY_OT: 'Holiday' };

// Shared visual language for this page — one button/input/card style instead of many one-offs.
const cardCls = 'rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70';
const btnPrimary =
  'inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-indigo-600 px-4 text-xs font-bold text-white shadow-sm transition hover:bg-indigo-700 disabled:opacity-50';
const btnSecondary =
  'inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-white px-4 text-xs font-bold text-slate-700 ring-1 ring-slate-200 transition hover:bg-slate-50 disabled:opacity-50';
const pillInput =
  'h-9 rounded-full border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100';
const fieldCls =
  'h-9 w-full rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-800 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100';
const thCls = 'whitespace-nowrap px-3 py-2.5 text-[11px] font-bold uppercase tracking-wide text-slate-400';
const tdCls = 'px-3 py-3 align-middle';

const MARK_OPTIONS = [
  { status: 'PRESENT', matches: 'PRESENT', en: 'On time', km: 'ទាន់ម៉ោង', active: 'bg-emerald-600 text-white shadow-sm' },
  { status: 'LATE', matches: 'LATE', en: 'Late', km: 'យឺត', active: 'bg-amber-500 text-white shadow-sm' },
  { status: 'PERMISSION', matches: 'ON_LEAVE', en: 'Permission', km: 'សុំច្បាប់', active: 'bg-sky-600 text-white shadow-sm' },
  { status: 'ABSENT', matches: 'ABSENT', en: 'Absent', km: 'អវត្តមាន', active: 'bg-rose-600 text-white shadow-sm' },
] as const;

function SectionCard({
  title,
  description,
  action,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className={cardCls}>
      <header className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-bold text-slate-900">{title}</h2>
          {description && <p className="mt-0.5 text-xs text-slate-500">{description}</p>}
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}

function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={cx('block', className)}>
      <span className="mb-1 block text-[11px] font-semibold text-slate-500">{label}</span>
      {children}
    </label>
  );
}

function EmployeeCell({ e }: { e: { employeeCode: string; firstName: string; lastName: string; department: string } }) {
  return (
    <div className="min-w-0">
      <div className="truncate font-bold text-slate-900">
        {e.firstName} {e.lastName}
      </div>
      <div className="truncate text-[11px] text-slate-500">
        {e.employeeCode} · {e.department}
      </div>
    </div>
  );
}

export default function WorkforceAttendancePage() {
  const { section: rawSection } = useParams<{ section?: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();
  const { lang, setLang } = useI18n();
  const km = lang === 'km';
  const [docStyle, setDocStyle] = useDocumentReportStyle();

  const section: AttSection = VALID_SECTIONS.includes(rawSection as AttSection) ? (rawSection as AttSection) : 'register';
  const [monthKey, setMonthKey] = useState(() => new Date().toISOString().slice(0, 7));
  const [selectedDate, setSelectedDate] = useState(() => {
    const pp = new Date(Date.now() + 7 * 3600 * 1000);
    return pp.toISOString().slice(0, 10);
  });
  const [registerMode, setRegisterMode] = useState<'daily' | 'monthly'>('daily');
  const [statusFilter, setStatusFilter] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [punchEmpId, setPunchEmpId] = useState('');

  // Modals
  const [shiftModal, setShiftModal] = useState(false);
  const [shCode, setShCode] = useState('');
  const [shName, setShName] = useState('');
  const [shType, setShType] = useState<'STANDARD' | 'FLEXIBLE' | 'ROTATING' | 'OVERNIGHT'>('STANDARD');
  const [shStart, setShStart] = useState('08:00');
  const [shEnd, setShEnd] = useState('17:00');
  const [shBreak, setShBreak] = useState('60');

  const [holModal, setHolModal] = useState(false);
  const [holDate, setHolDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [holName, setHolName] = useState('');

  const [otModal, setOtModal] = useState(false);
  const [otEmpId, setOtEmpId] = useState('');
  const [otDate, setOtDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [otClass, setOtClass] = useState<'NORMAL_OT' | 'NIGHT_OT' | 'REST_DAY_OT' | 'HOLIDAY_OT'>('NORMAL_OT');
  const [otHours, setOtHours] = useState('2');
  const [otReason, setOtReason] = useState('');

  const [excModal, setExcModal] = useState(false);
  const [excEmpId, setExcEmpId] = useState('');
  const [excDate, setExcDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [excType, setExcType] = useState<'MISSING_CHECKOUT' | 'MISSING_CHECKIN' | 'LATE_EXPLANATION' | 'EARLY_DEPARTURE' | 'MANUAL_CORRECTION'>('MISSING_CHECKOUT');
  const [excOut, setExcOut] = useState('17:00');
  const [excReason, setExcReason] = useState('');

  const [csvText, setCsvText] = useState('EMP-202611-0001,2026-11-20,08:00,17:00');

  // QR Kiosk & Fingerprint Device Setup states
  const [qrLabel, setQrLabel] = useState('Main Office Reception Kiosk');
  const [qrRotateSec, setQrRotateSec] = useState('60');
  const [activeQrSessionId, setActiveQrSessionId] = useState('');
  const [devCode, setDevCode] = useState('ZK-HQ-01');
  const [devName, setDevName] = useState('HQ Front Door Fingerprint Terminal');
  const [devVendor, setDevVendor] = useState<'ZKTECO' | 'HIKVISION' | 'SUPREMA' | 'GENERIC_WEBHOOK'>('ZKTECO');
  const [devPrivacyOk, setDevPrivacyOk] = useState(false);
  const [createdDeviceSecret, setCreatedDeviceSecret] = useState<{ deviceCode: string; secret: string; ingestUrl: string } | null>(null);
  const [mapDeviceId, setMapDeviceId] = useState('');
  const [mapEmpId, setMapEmpId] = useState('');
  const [mapVendorRef, setMapVendorRef] = useState('');

  const invalidate = () => void qc.invalidateQueries({ queryKey: ['attendance'] });

  const q = useQuery({
    queryKey: ['attendance', 'overview', activeCompany?.id, monthKey],
    queryFn: () =>
      api<{
        monthKey: string;
        canManage: boolean;
        kpis: {
          activeEmployees: number;
          totalSummaries: number;
          attendanceRatePct: number;
          lateCount: number;
          missingPunchCount: number;
          pendingExceptions: number;
          pendingOt: number;
          totalApprovedOtHrs: number;
        };
        shifts: ShiftRow[];
        holidays: HolidayRow[];
        summaries: SummaryRow[];
        exceptions: ExceptionRow[];
        otRequests: OtRow[];
        imports: ImportJobRow[];
        employees: { id: string; employeeCode: string; firstName: string; lastName: string; department: string }[];
      }>('/attendance/overview', { query: { month: monthKey } }),
  });

  const punchMut = useMutation({
    mutationFn: ({ employeeId, eventType }: { employeeId: string; eventType: 'CHECK_IN' | 'CHECK_OUT' }) =>
      api<{ duplicate: boolean }>('/attendance/punch', {
        method: 'POST',
        body: { employeeId, eventType, source: 'WEB_SELF_SERVICE' },
      }),
    onSuccess: (res, vars) => {
      toast.success(res.duplicate ? 'Duplicate punch ignored (idempotent)' : `${vars.eventType === 'CHECK_IN' ? 'Checked In' : 'Checked Out'} (Server Time Asia/Phnom_Penh)`);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const markStatusMut = useMutation({
    mutationFn: ({ employeeId, status, lateMinutes }: { employeeId: string; status: 'PRESENT' | 'LATE' | 'ABSENT' | 'PERMISSION'; lateMinutes?: number }) =>
      api('/attendance/mark', {
        method: 'POST',
        body: { employeeId, workDate: selectedDate, status, lateMinutes },
      }),
    onSuccess: (_res, vars) => {
      toast.success(`Marked ${vars.status === 'PRESENT' ? 'On Time' : vars.status === 'PERMISSION' ? 'Permission / Leave' : vars.status}`);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const markAllOnTimeMut = useMutation({
    mutationFn: () => api<{ markedCount: number }>('/attendance/mark-all-ontime', { method: 'POST', body: { workDate: selectedDate } }),
    onSuccess: (res) => {
      toast.success(`Marked ${res.markedCount} employee(s) On Time for ${selectedDate}`);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createShiftMut = useMutation({
    mutationFn: () =>
      api('/attendance/shifts', {
        method: 'POST',
        body: { code: shCode.trim(), name: shName.trim(), shiftType: shType, startTime: shStart, endTime: shEnd, breakMinutes: Number(shBreak) || 0 },
      }),
    onSuccess: () => {
      toast.success('Work shift created');
      setShiftModal(false);
      setShCode('');
      setShName('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createHolMut = useMutation({
    mutationFn: () => api('/attendance/holidays', { method: 'POST', body: { holidayDate: holDate, name: holName.trim(), isPaid: true } }),
    onSuccess: () => {
      toast.success('Public holiday added');
      setHolModal(false);
      setHolName('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createOtMut = useMutation({
    mutationFn: () =>
      api('/attendance/overtime', {
        method: 'POST',
        body: { employeeId: otEmpId, workDate: otDate, classification: otClass, requestedHours: Number(otHours) || 1, reason: otReason.trim() },
      }),
    onSuccess: () => {
      toast.success('Overtime request submitted');
      setOtModal(false);
      setOtReason('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const decideOtMut = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'SUPERVISOR_APPROVED' | 'HR_VERIFIED' | 'REJECTED' }) =>
      api(`/attendance/overtime/${id}/decide`, { method: 'POST', body: { status } }),
    onSuccess: () => {
      toast.success('Overtime status updated');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createExcMut = useMutation({
    mutationFn: () =>
      api('/attendance/exceptions', {
        method: 'POST',
        body: { employeeId: excEmpId, workDate: excDate, exceptionType: excType, requestedCheckOut: excOut || null, reason: excReason.trim() },
      }),
    onSuccess: () => {
      toast.success('Attendance exception submitted');
      setExcModal(false);
      setExcReason('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const decideExcMut = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'APPROVED' | 'REJECTED' }) =>
      api(`/attendance/exceptions/${id}/decide`, { method: 'POST', body: { status } }),
    onSuccess: () => {
      toast.success('Exception reviewed & attendance recalculated');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const importMut = useMutation({
    mutationFn: () => {
      const rows = csvText
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .map((line) => {
          const [employeeCode, workDate, checkIn, checkOut] = line.split(',').map((x) => x.trim());
          return { employeeCode, workDate, checkIn: checkIn || undefined, checkOut: checkOut || undefined };
        });
      return api<{ job: ImportJobRow }>('/attendance/import', { method: 'POST', body: { fileName: 'batch-import.csv', rows } });
    },
    onSuccess: (res) => {
      toast.success(`Imported ${res.job.importedRows} rows (${res.job.skippedRows} skipped, ${res.job.errorRows} errors)`);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const essAdminQ = useQuery({
    queryKey: ['ess', 'admin', 'overview', activeCompany?.id],
    queryFn: () =>
      api<{
        qrSessions: { id: string; label: string; rotationSeconds: number; isActive: boolean; createdAt: string }[];
        devices: { id: string; deviceCode: string; name: string; vendor: string; connectionMode: string; status: string; lastSyncAt: string | null; mappings: { id: string; employeeId: string; vendorEmployeeRef: string; isActive: boolean }[] }[];
      }>('/ess/admin/overview'),
    enabled: section === 'devices',
    retry: false,
  });

  const activeQrSessions = (essAdminQ.data?.qrSessions ?? []).filter((s) => s.isActive !== false);
  const effectiveQrId = activeQrSessionId || activeQrSessions[0]?.id || '';
  const qrLiveQ = useQuery({
    queryKey: ['ess', 'qr', 'token', effectiveQrId],
    queryFn: () => api<{ sessionId: string; label: string; qrToken: string; qrDataUrl: string | null; slot: number; rotationSeconds: number }>(`/ess/admin/qr-sessions/${effectiveQrId}/token`),
    enabled: section === 'devices' && Boolean(effectiveQrId),
    refetchInterval: 25_000,
  });

  const createQrMut = useMutation({
    mutationFn: () => api<{ session: { id: string } }>('/ess/admin/qr-sessions', { method: 'POST', body: { label: qrLabel.trim(), rotationSeconds: Number(qrRotateSec) || 60 } }),
    onSuccess: (res) => {
      toast.success('Rotating QR attendance kiosk created');
      setActiveQrSessionId(res.session.id);
      void qc.invalidateQueries({ queryKey: ['ess'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const qrSettingsQ = useQuery({
    queryKey: ['ess', 'qr', 'settings'],
    queryFn: () =>
      api<{
        qrOnly: boolean;
        wifiOnly: boolean;
        networks: { key: string; ip: string; label: string; addedAt: string }[];
        currentNetwork: { ip: string; key: string; saved: boolean };
        stations: { id: string; label: string; isActive: boolean; hasDisplayLink: boolean; scansToday: number }[];
      }>('/ess/admin/qr-sessions'),
    enabled: section === 'devices',
    retry: false,
  });

  const qrOnlyMut = useMutation({
    mutationFn: (qrOnly: boolean) => api<{ qrOnly: boolean }>('/ess/admin/attendance-settings', { method: 'PUT', body: { qrOnly } }),
    onSuccess: (r) => {
      toast.success(r.qrOnly ? 'Staff now check in by scanning the QR' : 'The plain check-in button works again');
      void qc.invalidateQueries({ queryKey: ['ess'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const wifiOnlyMut = useMutation({
    mutationFn: (wifiOnly: boolean) => api<{ wifiOnly: boolean }>('/ess/admin/attendance-settings', { method: 'PUT', body: { wifiOnly } }),
    onSuccess: (r) => {
      toast.success(r.wifiOnly ? 'Staff can now check in only on the office WiFi' : 'Staff can check in from any network again');
      void qc.invalidateQueries({ queryKey: ['ess'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const [wifiLabel, setWifiLabel] = useState('');
  const addNetworkMut = useMutation({
    mutationFn: () => api('/ess/admin/attendance-networks', { method: 'POST', body: { label: wifiLabel.trim() || undefined } }),
    onSuccess: () => {
      toast.success('Office WiFi saved');
      setWifiLabel('');
      void qc.invalidateQueries({ queryKey: ['ess'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const removeNetworkMut = useMutation({
    mutationFn: (key: string) => api(`/ess/admin/attendance-networks?key=${encodeURIComponent(key)}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('WiFi removed');
      void qc.invalidateQueries({ queryKey: ['ess'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const displayLinkMut = useMutation({
    mutationFn: (id: string) => api<{ url: string }>(`/ess/admin/qr-sessions/${id}/display-link`, { method: 'POST', body: {} }),
    onSuccess: (r) => {
      void navigator.clipboard?.writeText(r.url).catch(() => {});
      window.open(r.url, '_blank', 'noopener');
      toast.success('Door screen opened. The link is copied: open it on the door tablet.');
      void qc.invalidateQueries({ queryKey: ['ess'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const stationOffMut = useMutation({
    mutationFn: (id: string) => api(`/ess/admin/qr-sessions/${id}`, { method: 'PATCH', body: { isActive: false } }),
    onSuccess: () => {
      toast.success('Station switched off');
      setActiveQrSessionId('');
      void qc.invalidateQueries({ queryKey: ['ess'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createDeviceMut = useMutation({
    mutationFn: () =>
      api<{ device: { id: string; deviceCode: string }; deviceSecret: string; ingestUrl: string }>('/ess/admin/devices', {
        method: 'POST',
        body: { deviceCode: devCode.trim(), name: devName.trim(), vendor: devVendor, connectionMode: 'CLOUD_WEBHOOK', privacyNoticeAccepted: devPrivacyOk },
      }),
    onSuccess: (res) => {
      toast.success('Fingerprint device adapter registered (no raw biometric templates stored)');
      setCreatedDeviceSecret({ deviceCode: res.device.deviceCode, secret: res.deviceSecret, ingestUrl: res.ingestUrl });
      setMapDeviceId(res.device.id);
      void qc.invalidateQueries({ queryKey: ['ess'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const mapEmpDeviceMut = useMutation({
    mutationFn: () =>
      api(`/ess/admin/devices/${mapDeviceId || essAdminQ.data?.devices?.[0]?.id}/mappings`, {
        method: 'POST',
        body: { employeeId: mapEmpId || employees[0]?.id, vendorEmployeeRef: mapVendorRef.trim(), consentRecorded: true },
      }),
    onSuccess: () => {
      toast.success('Employee mapped to biometric device terminal ID');
      setMapVendorRef('');
      void qc.invalidateQueries({ queryKey: ['ess'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const d = q.data;
  const employees = d?.employees ?? [];
  const departments = useMemo(() => [...new Set(employees.map((e) => e.department))], [employees]);
  const filteredSummaries = useMemo(() => {
    return (d?.summaries ?? []).filter((s) => {
      if (statusFilter && s.status !== statusFilter) return false;
      if (deptFilter && s.employee.department !== deptFilter) return false;
      return true;
    });
  }, [d?.summaries, statusFilter, deptFilter]);

  // Auto-populate ALL active employees for the selected date in Daily Roll-Call mode
  const dailyRollCallRows = useMemo(() => {
    const byEmp = new Map<string, SummaryRow>();
    for (const s of d?.summaries ?? []) {
      if (s.workDate.slice(0, 10) === selectedDate) {
        byEmp.set(s.employee.id, s);
      }
    }
    return employees
      .filter((e) => !deptFilter || e.department === deptFilter)
      .map((e) => {
        const sum = byEmp.get(e.id) ?? null;
        return { employee: e, summary: sum, status: sum?.status ?? 'UNMARKED' };
      })
      .filter((r) => !statusFilter || r.status === statusFilter);
  }, [employees, d?.summaries, selectedDate, deptFilter, statusFilter]);

  const tabs: { id: AttSection; label: string; icon: string; count?: number }[] = [
    { id: 'register', label: km ? 'វត្តមានប្រចាំថ្ងៃ' : 'Daily Register', icon: 'schedule' },
    { id: 'shifts', label: km ? 'វេនការងារ & ថ្ងៃឈប់សម្រាក' : 'Shifts & Holidays', icon: 'calendar_month' },
    { id: 'overtime', label: km ? 'ថែមម៉ោង (OT)' : 'Overtime', icon: 'more_time', count: d?.kpis.pendingOt },
    { id: 'exceptions', label: km ? 'ការកែតម្រូវ' : 'Corrections', icon: 'fact_check', count: d?.kpis.pendingExceptions },
    { id: 'import', label: km ? 'នាំចូល CSV' : 'CSV Import', icon: 'upload_file' },
    { id: 'devices', label: km ? 'QR & ម៉ាស៊ីនស្កេន' : 'Devices', icon: 'qr_code_2' },
  ];

  const markedOnDate = (d?.summaries ?? []).filter((s) => s.workDate.slice(0, 10) === selectedDate).length;
  const filtersActive = Boolean(deptFilter || statusFilter);
  const openOtModal = () => {
    if (!otEmpId && employees[0]) setOtEmpId(employees[0].id);
    setOtModal(true);
  };
  const openExcModal = () => {
    if (!excEmpId && employees[0]) setExcEmpId(employees[0].id);
    setExcModal(true);
  };

  return (
    <UserShell breadcrumb={km ? 'ប្រព័ន្ធគ្រប់គ្រងវត្តមាន និងថែមម៉ោង' : 'Workforce Time Management'}>
      <div className={cx('mx-auto flex w-full max-w-[1440px] flex-col gap-5 px-space-lg py-space-lg', km && 'font-khmer')}>
        <AdminHero
          icon="schedule"
          title={km ? 'ប្រព័ន្ធគ្រប់គ្រងវត្តមាន និងថែមម៉ោង' : 'Attendance & Overtime'}
          badge={<span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-semibold text-white/90">Phnom Penh time (UTC+7)</span>}
          actions={
            <>
              <button type="button" onClick={openOtModal} className="inline-flex h-10 items-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700">
                <Icon name="more_time" className="text-[18px]" /> Request OT
              </button>
              <button type="button" onClick={openExcModal} className="inline-flex h-10 items-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700">
                <Icon name="edit_calendar" className="text-[18px]" /> Report Missed Punch
              </button>
            </>
          }
          stats={
            d
              ? [
                  { icon: 'verified', label: 'Attendance', value: `${d.kpis.attendanceRatePct}%` },
                  { icon: 'running_with_errors', label: 'Late', value: fmtInt(d.kpis.lateCount) },
                  { icon: 'warning', label: 'Missing punches', value: fmtInt(d.kpis.missingPunchCount) },
                  { icon: 'more_time', label: 'OT approved', value: `${d.kpis.totalApprovedOtHrs}h` },
                ]
              : undefined
          }
        />

        {/* Section tabs + working date (date stays pinned top-right; tabs wrap only when space runs out) */}
        <nav className="flex items-start gap-2 rounded-3xl bg-white p-1.5 shadow-sm ring-1 ring-slate-200/70" aria-label="Attendance sections">
          <div className="flex min-w-0 flex-1 flex-wrap gap-1">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                aria-current={section === t.id ? 'page' : undefined}
                onClick={() => navigate(t.id === 'register' ? '/app/attendance' : `/app/attendance/${t.id}`)}
                className={cx(
                  'inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-4 text-xs font-bold transition',
                  section === t.id ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                )}
              >
                <Icon name={t.icon} className="text-[16px]" />
                {t.label}
                {t.count ? (
                  <span className={cx('rounded-full px-1.5 text-[10px] leading-4', section === t.id ? 'bg-white/25 text-white' : 'bg-amber-100 text-amber-800')}>{t.count}</span>
                ) : null}
              </button>
            ))}
          </div>
          <label className="flex shrink-0 items-center gap-1.5 border-l border-slate-100 pl-2">
            <span className="sr-only">Working date</span>
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => {
                setSelectedDate(e.target.value);
                if (e.target.value.length >= 7) setMonthKey(e.target.value.slice(0, 7));
              }}
              className="h-9 rounded-full bg-slate-50 px-3.5 font-mono text-xs font-semibold text-slate-700 ring-1 ring-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-200"
            />
          </label>
        </nav>

        {q.isLoading || !d ? (
          <Skeleton className="h-64 w-full rounded-3xl" />
        ) : (
          <>
            {/* ────────── CHECK-IN/OUT & DAILY REGISTER ────────── */}
            {section === 'register' && (
              <div className="space-y-5">
                {/* Quick check-in / check-out */}
                <section className={cx(cardCls, 'flex flex-wrap items-center justify-between gap-4 py-4')}>
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-700">
                      <Icon name="fingerprint" className="text-[22px]" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-slate-900">Quick check-in / check-out</div>
                      <div className="text-xs text-slate-500">Stamps the current Phnom Penh time; shift and break hours are calculated automatically.</div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Employee to check in or out"
                      value={punchEmpId || employees[0]?.id || ''}
                      onChange={(e) => setPunchEmpId(e.target.value)}
                      className={cx(pillInput, 'max-w-[260px]')}
                    >
                      {employees.map((e) => (
                        <option key={e.id} value={e.id}>
                          {e.firstName} {e.lastName} ({e.employeeCode})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={punchMut.isPending || employees.length === 0}
                      onClick={() => punchMut.mutate({ employeeId: punchEmpId || employees[0]?.id, eventType: 'CHECK_IN' })}
                      className="inline-flex h-9 items-center gap-1.5 rounded-full bg-emerald-600 px-4 text-xs font-bold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
                    >
                      <Icon name="login" className="text-[16px]" /> Check in
                    </button>
                    <button
                      type="button"
                      disabled={punchMut.isPending || employees.length === 0}
                      onClick={() => punchMut.mutate({ employeeId: punchEmpId || employees[0]?.id, eventType: 'CHECK_OUT' })}
                      className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white px-4 text-xs font-bold text-rose-700 ring-1 ring-rose-200 hover:bg-rose-50 disabled:opacity-50"
                    >
                      <Icon name="logout" className="text-[16px]" /> Check out
                    </button>
                  </div>
                </section>

                {/* Register (daily roll-call / monthly log) */}
                <SectionCard
                  title={
                    registerMode === 'daily'
                      ? `${km ? 'បញ្ជីប្រចាំថ្ងៃ' : 'Daily roll-call'} · ${fmtLongDate(selectedDate)}`
                      : `${km ? 'ប្រវត្តិប្រចាំខែ' : 'Monthly log'} · ${fmtMonth(monthKey)}`
                  }
                  description={
                    registerMode === 'daily'
                      ? `${markedOnDate} of ${employees.length} employees marked`
                      : `${filteredSummaries.length} attendance record${filteredSummaries.length === 1 ? '' : 's'}`
                  }
                  action={
                    <div className="flex flex-wrap items-center gap-2">
                      {registerMode === 'daily' && d.canManage && (
                        <button type="button" disabled={markAllOnTimeMut.isPending} onClick={() => markAllOnTimeMut.mutate()} className={cx(btnSecondary, 'text-emerald-700')}>
                          <Icon name="done_all" className="text-[16px]" /> {km ? 'ទាន់ម៉ោងទាំងអស់' : 'Mark all on time'}
                        </button>
                      )}
                      {d.canManage && (
                        <div className="inline-flex h-9 items-center overflow-hidden rounded-full ring-1 ring-slate-200">
                          <select
                            aria-label="PDF style"
                            value={docStyle}
                            onChange={(e) => setDocStyle(e.target.value as DocumentReportStyle)}
                            className="h-full border-0 bg-white pl-3.5 pr-7 text-xs font-semibold text-slate-600 focus:outline-none focus:ring-0"
                          >
                            {DOCUMENT_REPORT_STYLES.map((s) => (
                              <option key={s.key} value={s.key}>
                                {s.label}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => downloadUrl('/attendance/reports/register/pdf', { month: monthKey, style: docStyle })}
                            className="inline-flex h-full items-center gap-1.5 bg-indigo-600 px-3.5 text-xs font-bold text-white hover:bg-indigo-700"
                          >
                            <Icon name="picture_as_pdf" className="text-[16px]" /> Register PDF
                          </button>
                        </div>
                      )}
                    </div>
                  }
                >
                  {/* Filters */}
                  <div className="mb-4 flex flex-wrap items-center gap-2">
                    <div className="inline-flex h-9 items-center rounded-full bg-slate-100 p-1" role="group" aria-label="Register view">
                      {(['daily', 'monthly'] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          aria-pressed={registerMode === m}
                          onClick={() => setRegisterMode(m)}
                          className={cx('h-7 rounded-full px-3.5 text-xs font-bold transition', registerMode === m ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800')}
                        >
                          {m === 'daily' ? (km ? 'ប្រចាំថ្ងៃ' : 'Daily') : km ? 'ប្រចាំខែ' : 'Monthly'}
                        </button>
                      ))}
                    </div>
                    <select aria-label="Department" value={deptFilter} onChange={(e) => setDeptFilter(e.target.value)} className={pillInput}>
                      <option value="">All departments</option>
                      {departments.map((dep) => (
                        <option key={dep} value={dep}>
                          {dep}
                        </option>
                      ))}
                    </select>
                    <select aria-label="Status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className={pillInput}>
                      <option value="">All statuses</option>
                      <option value="UNMARKED">Not marked</option>
                      <option value="PRESENT">On time</option>
                      <option value="LATE">Late</option>
                      <option value="ABSENT">Absent</option>
                      <option value="ON_LEAVE">Permission / leave</option>
                      <option value="MISSING_CHECKOUT">Missing checkout</option>
                    </select>
                    {filtersActive && (
                      <button
                        type="button"
                        onClick={() => {
                          setDeptFilter('');
                          setStatusFilter('');
                        }}
                        className="h-9 px-2 text-xs font-semibold text-indigo-700 hover:underline"
                      >
                        Clear filters
                      </button>
                    )}
                  </div>

                  {registerMode === 'daily' ? (
                    dailyRollCallRows.length === 0 ? (
                      <EmptyState
                        icon="groups"
                        title={filtersActive ? 'No employees match these filters' : 'No active employees found'}
                        description={filtersActive ? 'Clear the filters to see everyone.' : 'Add employees in Employee Directory to populate the daily roll-call automatically.'}
                      />
                    ) : (
                      <div className="-mx-3 overflow-x-auto">
                        <table className="w-full min-w-[600px] text-left text-xs">
                          <thead>
                            <tr className="border-b border-slate-100">
                              <th className={thCls}>Employee</th>
                              {/* Managers see status via the highlighted "Mark as" option, so the column is dropped on narrower screens */}
                              <th className={cx(thCls, d.canManage && 'hidden xl:table-cell')}>Status</th>
                              <th className={thCls}>Time</th>
                              <th className={cx(thCls, 'text-right')}>{d.canManage ? 'Mark as' : ''}</th>
                              <th className={cx(thCls, 'w-12')}>
                                <span className="sr-only">Punch</span>
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {dailyRollCallRows.map(({ employee: e, summary: s, status }) => {
                              // One flag drives both the label and the action so they can never disagree.
                              const checkOutNext = Boolean(s?.firstCheckIn && !s?.lastCheckOut);
                              return (
                                <tr key={e.id} className="hover:bg-slate-50/70">
                                  <td className={cx(tdCls, 'max-w-[200px]')}>
                                    <EmployeeCell e={e} />
                                  </td>
                                  <td className={cx(tdCls, 'whitespace-nowrap', d.canManage && 'hidden xl:table-cell')}>
                                    <StatusPill status={status === 'UNMARKED' ? 'PENDING' : status} label={status === 'UNMARKED' ? 'NOT MARKED' : status === 'ON_LEAVE' ? 'PERMISSION' : status === 'PRESENT' ? 'ON TIME' : status} />
                                  </td>
                                  <td className={cx(tdCls, 'whitespace-nowrap font-mono')}>
                                    {s && (s.firstCheckIn || s.lastCheckOut) ? (
                                      <>
                                        <div className="text-slate-700">{fmtInOut(s.firstCheckIn, s.lastCheckOut)}</div>
                                        <div className="mt-0.5 text-[11px] text-slate-500">
                                          <b className="text-slate-900">{s.actualHours}h</b> worked
                                          {s.lateMinutes > 0 && <span className="ml-1 font-semibold text-amber-700">· {s.lateMinutes}m late</span>}
                                        </div>
                                      </>
                                    ) : (
                                      <span className="text-slate-400">—</span>
                                    )}
                                  </td>
                                  <td className={cx(tdCls, 'text-right')}>
                                    {d.canManage && (
                                      <div className="inline-flex rounded-full bg-slate-100 p-0.5" role="group" aria-label={`Mark ${e.firstName} ${e.lastName}`}>
                                        {MARK_OPTIONS.map((o) => {
                                          const active = status === o.matches;
                                          return (
                                            <button
                                              key={o.status}
                                              type="button"
                                              aria-pressed={active}
                                              disabled={markStatusMut.isPending}
                                              onClick={() => markStatusMut.mutate({ employeeId: e.id, status: o.status, lateMinutes: o.status === 'LATE' ? 30 : undefined })}
                                              className={cx('whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-bold transition', active ? o.active : 'text-slate-500 hover:bg-white hover:text-slate-900')}
                                            >
                                              {km ? o.km : o.en}
                                            </button>
                                          );
                                        })}
                                      </div>
                                    )}
                                  </td>
                                  <td className={cx(tdCls, 'text-right')}>
                                    <button
                                      type="button"
                                      title={checkOutNext ? 'Check out now' : 'Check in now'}
                                      aria-label={`${checkOutNext ? 'Check out' : 'Check in'} ${e.firstName} ${e.lastName} now`}
                                      disabled={punchMut.isPending}
                                      onClick={() => punchMut.mutate({ employeeId: e.id, eventType: checkOutNext ? 'CHECK_OUT' : 'CHECK_IN' })}
                                      className={cx(
                                        'inline-flex h-8 w-8 items-center justify-center rounded-full ring-1 transition disabled:opacity-50',
                                        checkOutNext ? 'text-rose-700 ring-rose-200 hover:bg-rose-50' : 'text-emerald-700 ring-emerald-200 hover:bg-emerald-50',
                                      )}
                                    >
                                      <Icon name={checkOutNext ? 'logout' : 'login'} className="text-[16px]" />
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )
                  ) : filteredSummaries.length === 0 ? (
                    <EmptyState
                      icon="schedule"
                      title={filtersActive ? 'No records match these filters' : 'No attendance records for this month'}
                      description="Mark daily attendance or import a CSV batch to populate the monthly register."
                    />
                  ) : (
                    <div className="-mx-3 overflow-x-auto">
                      <table className="w-full min-w-[900px] text-left text-xs">
                        <thead>
                          <tr className="border-b border-slate-100">
                            <th className={thCls}>Date</th>
                            <th className={thCls}>Employee</th>
                            <th className={thCls}>Shift</th>
                            <th className={thCls}>In → Out</th>
                            <th className={cx(thCls, 'text-right')}>Worked / Payable</th>
                            <th className={cx(thCls, 'text-right')}>Late</th>
                            <th className={cx(thCls, 'text-right')}>Break</th>
                            <th className={cx(thCls, 'text-right')}>OT</th>
                            <th className={thCls}>Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {filteredSummaries.map((s) => (
                            <tr key={s.id} className="hover:bg-slate-50/70">
                              <td className={cx(tdCls, 'whitespace-nowrap font-mono text-slate-600')}>{s.workDate.slice(0, 10)}</td>
                              <td className={cx(tdCls, 'max-w-[220px]')}>
                                <EmployeeCell e={s.employee} />
                              </td>
                              <td className={cx(tdCls, 'whitespace-nowrap text-slate-600')}>{s.shift ? `${s.shift.code}${s.shift.isOvernight ? ' (night)' : ''}` : 'Default'}</td>
                              <td className={cx(tdCls, 'whitespace-nowrap font-mono text-slate-700')}>{fmtInOut(s.firstCheckIn, s.lastCheckOut)}</td>
                              <td className={cx(tdCls, 'whitespace-nowrap text-right font-mono font-semibold text-slate-900')}>
                                {s.actualHours}h <span className="font-normal text-slate-400">/ {s.payableHours}h</span>
                              </td>
                              <td className={cx(tdCls, 'whitespace-nowrap text-right font-mono')}>
                                {s.lateMinutes > 0 ? <span className="font-semibold text-amber-700">{s.lateMinutes}m</span> : <span className="text-slate-400">—</span>}
                              </td>
                              <td className={cx(tdCls, 'whitespace-nowrap text-right font-mono text-slate-500')}>{s.breakDeductedMinutes}m</td>
                              <td className={cx(tdCls, 'whitespace-nowrap text-right font-mono font-bold text-indigo-700')}>{s.approvedOvertimeHrs > 0 ? `${s.approvedOvertimeHrs}h` : <span className="font-normal text-slate-400">—</span>}</td>
                              <td className={tdCls}>
                                <StatusPill status={s.status} />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </SectionCard>
              </div>
            )}

            {/* ────────── SHIFTS & PUBLIC HOLIDAYS ────────── */}
            {section === 'shifts' && (
              <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
                <SectionCard
                  title="Work shifts"
                  description="Standard, flexible, rotating and overnight schedules."
                  action={
                    d.canManage && (
                      <button type="button" onClick={() => setShiftModal(true)} className={btnPrimary}>
                        <Icon name="add" className="text-[16px]" /> New shift
                      </button>
                    )
                  }
                >
                  {d.shifts.length === 0 ? (
                    <EmptyState icon="calendar_month" title="No shifts yet" description="Create a shift to schedule employees." />
                  ) : (
                    <div className="space-y-2.5 text-xs">
                      {d.shifts.map((sh) => (
                        <div key={sh.id} className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200 p-3.5">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 font-bold text-slate-900">
                              <span className="rounded-md bg-indigo-50 px-1.5 py-0.5 font-mono text-[10px] text-indigo-700">{sh.code}</span>
                              <span className="truncate">{sh.name}</span>
                            </div>
                            <div className="mt-1 text-[11px] text-slate-500">
                              {sh.startTime}–{sh.endTime}
                              {sh.isOvernight ? ' (overnight)' : ''} · Break {sh.breakMinutes}m · Grace {sh.graceLateMinutes}m
                              {sh.assignedCount > 0 ? ` · ${sh.assignedCount} assigned` : ''}
                            </div>
                          </div>
                          <span className="shrink-0 rounded-full bg-slate-100 px-2.5 py-0.5 text-[10px] font-bold text-slate-600">{humanize(sh.shiftType)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </SectionCard>

                <SectionCard
                  title="Public holidays"
                  description="Work on these dates is classified as holiday work automatically."
                  action={
                    d.canManage && (
                      <button type="button" onClick={() => setHolModal(true)} className={btnPrimary}>
                        <Icon name="add" className="text-[16px]" /> Add holiday
                      </button>
                    )
                  }
                >
                  {d.holidays.length === 0 ? (
                    <EmptyState icon="celebration" title="No public holidays configured" description="Add Cambodian public holidays so holiday work is classified automatically." />
                  ) : (
                    <div className="divide-y divide-slate-100 text-xs">
                      {d.holidays.map((h) => (
                        <div key={h.id} className="flex items-center justify-between gap-3 py-2.5">
                          <div className="min-w-0">
                            <div className="truncate font-semibold text-slate-900">{h.name}</div>
                            <div className="text-[11px] text-slate-500">{fmtLongDate(h.holidayDate.slice(0, 10))}</div>
                          </div>
                          <span className={cx('shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-bold', h.isPaid ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600')}>
                            {h.isPaid ? 'Paid' : 'Unpaid'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </SectionCard>
              </div>
            )}

            {/* ────────── OVERTIME REQUESTS ────────── */}
            {section === 'overtime' && (
              <SectionCard
                title="Overtime requests"
                description="Approved and HR-verified overtime flows into draft payroll runs automatically."
                action={
                  <button type="button" onClick={openOtModal} className={btnPrimary}>
                    <Icon name="add" className="text-[16px]" /> Request OT
                  </button>
                }
              >
                {d.otRequests.length === 0 ? (
                  <EmptyState icon="more_time" title="No overtime requests" description="Submit an overtime request for supervisor approval and HR verification." />
                ) : (
                  <div className="-mx-3 overflow-x-auto">
                    <table className="w-full min-w-[820px] text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-100">
                          <th className={thCls}>Date</th>
                          <th className={thCls}>Employee</th>
                          <th className={thCls}>Type</th>
                          <th className={cx(thCls, 'text-right')}>Hours</th>
                          <th className={thCls}>Reason</th>
                          <th className={thCls}>Status</th>
                          {d.canManage && <th className={cx(thCls, 'text-right')}>Actions</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {d.otRequests.map((o) => (
                          <tr key={o.id} className="hover:bg-slate-50/70">
                            <td className={cx(tdCls, 'whitespace-nowrap font-mono text-slate-600')}>{o.workDate.slice(0, 10)}</td>
                            <td className={cx(tdCls, 'max-w-[220px]')}>
                              <EmployeeCell e={o.employee} />
                            </td>
                            <td className={cx(tdCls, 'whitespace-nowrap text-slate-700')}>{OT_LABEL[o.classification] ?? humanize(o.classification)}</td>
                            <td className={cx(tdCls, 'whitespace-nowrap text-right font-mono')}>
                              <b className="text-indigo-700">{o.requestedHours}h</b> <span className="text-slate-400">× {o.multiplier}</span>
                            </td>
                            <td className={cx(tdCls, 'max-w-[280px] truncate text-slate-600')} title={o.reason}>
                              {o.reason}
                            </td>
                            <td className={tdCls}>
                              <StatusPill status={o.status} />
                            </td>
                            {d.canManage && (
                              <td className={cx(tdCls, 'whitespace-nowrap text-right')}>
                                {o.status === 'PENDING' && (
                                  <button type="button" disabled={decideOtMut.isPending} onClick={() => decideOtMut.mutate({ id: o.id, status: 'SUPERVISOR_APPROVED' })} className="h-8 rounded-full bg-sky-600 px-3 text-[11px] font-bold text-white hover:bg-sky-700 disabled:opacity-50">
                                    Approve
                                  </button>
                                )}
                                {o.status === 'SUPERVISOR_APPROVED' && (
                                  <button type="button" disabled={decideOtMut.isPending} onClick={() => decideOtMut.mutate({ id: o.id, status: 'HR_VERIFIED' })} className="h-8 rounded-full bg-emerald-600 px-3 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50">
                                    HR verify
                                  </button>
                                )}
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </SectionCard>
            )}

            {/* ────────── EXCEPTIONS & APPROVAL INBOX ────────── */}
            {section === 'exceptions' && (
              <SectionCard
                title="Corrections & exceptions"
                description="Original punches are kept; approved corrections are added as traceable events. Nobody can approve their own request."
                action={
                  <button type="button" onClick={openExcModal} className={btnPrimary}>
                    <Icon name="add" className="text-[16px]" /> Submit correction
                  </button>
                }
              >
                {d.exceptions.length === 0 ? (
                  <EmptyState icon="fact_check" title="No attendance exceptions" description="Missed punches or late explanations submitted by staff appear here for review." />
                ) : (
                  <div className="divide-y divide-slate-100 text-xs">
                    {d.exceptions.map((ex) => (
                      <div key={ex.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                        <div className="flex min-w-0 items-start gap-3">
                          <EmployeeCell e={ex.employee} />
                          <div className="min-w-0 border-l border-slate-100 pl-3">
                            <div className="font-semibold text-slate-800">
                              {humanize(ex.exceptionType)} <span className="font-normal text-slate-400">· {fmtLongDate(ex.workDate.slice(0, 10))}</span>
                            </div>
                            <div className="mt-0.5 text-slate-600">{ex.reason}</div>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <StatusPill status={ex.status} />
                          {d.canManage && ex.status === 'PENDING' && (
                            <>
                              <button type="button" disabled={decideExcMut.isPending} onClick={() => decideExcMut.mutate({ id: ex.id, status: 'APPROVED' })} className="h-8 rounded-full bg-emerald-600 px-3 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50">
                                Approve
                              </button>
                              <button type="button" disabled={decideExcMut.isPending} onClick={() => decideExcMut.mutate({ id: ex.id, status: 'REJECTED' })} className="h-8 rounded-full px-3 text-[11px] font-bold text-rose-700 ring-1 ring-rose-200 hover:bg-rose-50 disabled:opacity-50">
                                Reject
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </SectionCard>
            )}

            {/* ────────── CSV IMPORT ────────── */}
            {section === 'import' && (
              <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
                <SectionCard title="Batch CSV import" description="Paste one row per attendance day. Duplicate rows are skipped safely.">
                  <div className="space-y-3 text-xs">
                    <Field label="Rows">
                      <textarea
                        rows={7}
                        value={csvText}
                        onChange={(e) => setCsvText(e.target.value)}
                        className="w-full rounded-2xl border border-slate-200 p-3 font-mono text-xs focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100"
                      />
                    </Field>
                    <p className="text-[11px] text-slate-500">
                      Format: <code className="rounded bg-slate-100 px-1 py-0.5 font-mono">employeeCode,YYYY-MM-DD,HH:mm,HH:mm</code> (check-in, check-out)
                    </p>
                    {d.canManage && (
                      <button type="button" disabled={importMut.isPending} onClick={() => importMut.mutate()} className={btnPrimary}>
                        <Icon name="upload_file" className="text-[16px]" /> Run import
                      </button>
                    )}
                  </div>
                </SectionCard>
                <SectionCard title="Recent import jobs">
                  {d.imports.length === 0 ? (
                    <EmptyState icon="history" title="No imports yet" description="Completed imports and their row counts will be listed here." />
                  ) : (
                    <div className="space-y-2 text-xs">
                      {d.imports.map((j) => (
                        <div key={j.id} className="flex items-center justify-between gap-3 rounded-2xl bg-slate-50 p-3">
                          <div className="min-w-0">
                            <div className="truncate font-bold text-slate-800">{j.fileName}</div>
                            <div className="text-[11px] text-slate-500">
                              {j.importedRows} imported · {j.skippedRows} skipped · {j.errorRows} errors
                            </div>
                          </div>
                          <div className="shrink-0 text-right">
                            <StatusPill status={j.status} />
                            <div className="mt-0.5 text-[10px] text-slate-400">{fmtDateTime(j.createdAt)}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </SectionCard>
              </div>
            )}

            {/* ────────── ROTATING QR KIOSK & VENDOR-INDEPENDENT BIOMETRIC DEVICES ────────── */}
            {section === 'devices' && (
              <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
                {/* Rotating QR Kiosk */}
                <SectionCard
                  title={km ? 'ស្ថានីយ៍ QR កត់ត្រាវត្តមាន' : 'QR attendance kiosk'}
                  description="Show a QR code on a screen at reception; it changes regularly so screenshots can't be reused."
                >
                  <div className="space-y-4 text-xs">
                    <form
                      className="grid grid-cols-[1fr_auto] items-end gap-2 sm:grid-cols-[1fr_120px_auto]"
                      onSubmit={(e) => {
                        e.preventDefault();
                        createQrMut.mutate();
                      }}
                    >
                      <Field label="Kiosk name" className="col-span-2 sm:col-span-1">
                        <input required value={qrLabel} onChange={(e) => setQrLabel(e.target.value)} placeholder="Branch reception kiosk" className={fieldCls} />
                      </Field>
                      <Field label="Refresh every (sec)">
                        <input type="number" min="15" max="300" value={qrRotateSec} onChange={(e) => setQrRotateSec(e.target.value)} className={cx(fieldCls, 'font-mono')} />
                      </Field>
                      <button type="submit" disabled={createQrMut.isPending} className={btnPrimary}>
                        <Icon name="add" className="text-[16px]" /> New kiosk
                      </button>
                    </form>

                    {activeQrSessions.length === 0 ? (
                      <EmptyState icon="qr_code_2" title="No kiosks yet" description="Create a kiosk to get a rotating QR code employees can scan to check in." />
                    ) : (
                      <div className="space-y-3">
                        <Field label="Active kiosk">
                          <select value={effectiveQrId} onChange={(e) => setActiveQrSessionId(e.target.value)} className={cx(fieldCls, 'font-semibold')}>
                            {activeQrSessions.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.label} (every {s.rotationSeconds}s)
                              </option>
                            ))}
                          </select>
                        </Field>
                        {qrLiveQ.data && (
                          <div className="flex flex-col items-center gap-3 rounded-2xl bg-slate-50 p-5 text-center ring-1 ring-slate-200/80">
                            {qrLiveQ.data.qrDataUrl && <img src={qrLiveQ.data.qrDataUrl} alt="Rotating attendance QR code" className="h-52 w-52 rounded-2xl bg-white p-2 shadow-sm" />}
                            <div className="w-full break-all rounded-xl bg-white p-2 font-mono text-[10px] text-slate-500 ring-1 ring-slate-200">{qrLiveQ.data.qrToken}</div>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  void navigator.clipboard.writeText(qrLiveQ.data!.qrToken);
                                  toast.success('Current QR token copied');
                                }}
                                className={btnSecondary}
                              >
                                <Icon name="content_copy" className="text-[15px]" /> Copy token
                              </button>
                              <button type="button" onClick={() => void qrLiveQ.refetch()} className={btnSecondary}>
                                <Icon name="refresh" className="text-[15px]" /> Refresh
                              </button>
                            </div>
                          </div>
                        )}
                        <div className="flex flex-wrap items-center gap-2">
                          <button type="button" disabled={displayLinkMut.isPending || !effectiveQrId} onClick={() => displayLinkMut.mutate(effectiveQrId)} className={btnPrimary}>
                            <Icon name="tablet" className="text-[16px]" /> {km ? 'បើកលើអេក្រង់មាត់ទ្វារ' : 'Show on a door screen'}
                          </button>
                          <button type="button" disabled={stationOffMut.isPending || !effectiveQrId} onClick={() => window.confirm(km ? 'បិទស្ថានីយនេះ?' : 'Switch this station off? Its QR and door link stop working.') && stationOffMut.mutate(effectiveQrId)} className={btnSecondary}>
                            <Icon name="block" className="text-[15px]" /> {km ? 'បិទ' : 'Switch off'}
                          </button>
                        </div>
                        <p className="text-xs text-slate-500">
                          {km
                            ? 'បើកតំណនេះលើ tablet ឬកុំព្យូទ័រនៅមាត់ទ្វារ។ មិនចាំបាច់ចូលគណនីទេ។ កុំចែករំលែកតំណជាមួយបុគ្គលិក។'
                            : 'Open the link on a tablet or PC at the door; nobody signs in there. Do not share the link with staff: anyone with it can see the code. Making a new link ends the old one.'}
                        </p>
                        <label className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-sm ring-1 ring-amber-200">
                          <input type="checkbox" className="mt-0.5" checked={Boolean(qrSettingsQ.data?.qrOnly)} disabled={qrOnlyMut.isPending || !qrSettingsQ.data} onChange={(e) => qrOnlyMut.mutate(e.target.checked)} />
                          <span>
                            <strong>{km ? 'ត្រូវស្កេន QR ទើបចុះវត្តមានបាន' : 'Staff must scan the QR to check in/out'}</strong>
                            <span className="block text-xs text-slate-600">
                              {km ? 'ប៊ូតុង «ចុះវត្តមាន» ធម្មតាក្នុងកម្មវិធីនឹងមិនដំណើរការទេ។' : 'The plain check-in button in the app and web stops working, so staff must be at the door.'}
                            </span>
                          </span>
                        </label>
                      </div>
                    )}
                  </div>
                </SectionCard>

                {/* Attendance only from the office WiFi (manual button and QR scan) */}
                <SectionCard
                  title={km ? 'ចុះវត្តមានតែលើ WiFi ការិយាល័យ' : 'Office WiFi only'}
                  description={
                    km
                      ? 'បុគ្គលិកចុះវត្តមាន (ប៊ូតុង ឬស្កេន QR) បានតែពេលភ្ជាប់ WiFi ការិយាល័យប៉ុណ្ណោះ។'
                      : 'Staff can check in or out (button or QR scan) only while their phone is on the office WiFi.'
                  }
                >
                  {qrSettingsQ.data && (
                    <div className="space-y-3 text-sm">
                      {(() => {
                        const cur = qrSettingsQ.data.currentNetwork;
                        const loopback = cur.ip === '::1' || cur.ip.startsWith('127.');
                        return (
                          <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
                            <div className="text-xs text-slate-500">{km ? 'បណ្តាញរបស់អ្នកឥឡូវនេះ' : 'The network you are on now'}</div>
                            <div className="mt-0.5 font-mono text-sm font-semibold text-slate-800">
                              {cur.ip || '—'} {cur.saved && <span className="ml-1 rounded-full bg-emerald-100 px-2 py-0.5 font-sans text-[11px] text-emerald-700">{km ? 'បានរក្សាទុក' : 'Saved'}</span>}
                            </div>
                            {loopback ? (
                              <p className="mt-1 text-xs text-amber-700">
                                {km
                                  ? 'កុំព្យូទ័រនេះជាម៉ាស៊ីនមេ។ សូមរក្សាទុក WiFi ពីទូរស័ព្ទដែលភ្ជាប់ WiFi ការិយាល័យ។'
                                  : 'This computer is the server itself, so its address is not your WiFi. Save the WiFi from a phone on the office WiFi (More → Attendance stations).'}
                              </p>
                            ) : (
                              !cur.saved && (
                                <div className="mt-2 flex flex-wrap gap-2">
                                  <input
                                    value={wifiLabel}
                                    onChange={(e) => setWifiLabel(e.target.value)}
                                    placeholder={km ? 'ឈ្មោះ ឧ. WiFi សាខាកណ្តាល' : 'Name, e.g. Main shop WiFi'}
                                    className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2 text-xs"
                                  />
                                  <button type="button" disabled={addNetworkMut.isPending} onClick={() => addNetworkMut.mutate()} className={btnPrimary}>
                                    <Icon name="wifi" className="text-[16px]" /> {km ? 'ប្រើ WiFi នេះ' : 'Use this WiFi'}
                                  </button>
                                </div>
                              )
                            )}
                          </div>
                        );
                      })()}
                      {qrSettingsQ.data.networks.length > 0 && (
                        <div className="divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200">
                          {qrSettingsQ.data.networks.map((n) => (
                            <div key={n.key} className="flex items-center justify-between gap-2 px-3 py-2">
                              <div className="min-w-0">
                                <div className="font-semibold text-slate-800">
                                  <Icon name="wifi" className="mr-1 inline text-[15px] text-emerald-600" />
                                  {n.label}
                                </div>
                                <div className="font-mono text-[11px] text-slate-500">{n.ip}</div>
                              </div>
                              <button
                                type="button"
                                disabled={removeNetworkMut.isPending}
                                onClick={() => window.confirm(km ? 'លុប WiFi នេះ?' : `Remove ${n.label}?`) && removeNetworkMut.mutate(n.key)}
                                className={btnSecondary}
                              >
                                <Icon name="delete" className="text-[15px]" /> {km ? 'លុប' : 'Remove'}
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                      <label className={cx('flex items-start gap-2 rounded-xl p-3 ring-1', qrSettingsQ.data.networks.length ? 'bg-amber-50 ring-amber-200' : 'bg-slate-50 ring-slate-200 opacity-70')}>
                        <input
                          type="checkbox"
                          className="mt-0.5"
                          checked={qrSettingsQ.data.wifiOnly}
                          disabled={wifiOnlyMut.isPending || !qrSettingsQ.data.networks.length}
                          onChange={(e) => wifiOnlyMut.mutate(e.target.checked)}
                        />
                        <span>
                          <strong>{km ? 'ចុះវត្តមានបានតែលើ WiFi ខាងលើ' : 'Check-in only on the WiFi above'}</strong>
                          <span className="block text-xs text-slate-600">
                            {km
                              ? 'ទាំងប៊ូតុងចុះវត្តមាន និងការស្កេន QR។ អ្នកគ្រប់គ្រងនៅតែកែកំណត់ត្រាបាន។'
                              : 'Applies to both the check-in button and the QR scan. Managers can still fix records. If your internet provider changes the address, save the WiFi again.'}
                          </span>
                        </span>
                      </label>
                    </div>
                  )}
                </SectionCard>

                {/* Vendor-Independent Fingerprint / Biometric Device Adapter */}
                <SectionCard
                  title={km ? 'ឧបករណ៍ស្កេនម្រាមដៃ' : 'Fingerprint devices'}
                  description="Connect ZKTeco, Hikvision, Suprema or any webhook-capable terminal. Fingerprints never leave the device."
                >
                  <div className="space-y-4 text-xs">
                    <form
                      className="space-y-3 rounded-2xl bg-slate-50 p-4"
                      onSubmit={(e) => {
                        e.preventDefault();
                        createDeviceMut.mutate();
                      }}
                    >
                      <div className="grid grid-cols-2 gap-2">
                        <Field label="Device code">
                          <input required value={devCode} onChange={(e) => setDevCode(e.target.value)} placeholder="ZK-HQ-01" className={cx(fieldCls, 'font-mono')} />
                        </Field>
                        <Field label="Vendor">
                          <select value={devVendor} onChange={(e) => setDevVendor(e.target.value as typeof devVendor)} className={fieldCls}>
                            <option value="ZKTECO">ZKTeco</option>
                            <option value="HIKVISION">Hikvision</option>
                            <option value="SUPREMA">Suprema</option>
                            <option value="GENERIC_WEBHOOK">Generic webhook / connector</option>
                          </select>
                        </Field>
                      </div>
                      <Field label="Display name">
                        <input required value={devName} onChange={(e) => setDevName(e.target.value)} placeholder="HQ front door terminal" className={fieldCls} />
                      </Field>
                      <label className="flex items-start gap-2 text-[11px] text-slate-700">
                        <input type="checkbox" checked={devPrivacyOk} onChange={(e) => setDevPrivacyOk(e.target.checked)} className="mt-0.5 rounded" />
                        <span>Employees have received our Biometric Privacy Notice. Matching stays on the device; only event IDs and timestamps are sent.</span>
                      </label>
                      <button type="submit" disabled={!devPrivacyOk || createDeviceMut.isPending} className={btnPrimary}>
                        <Icon name="key" className="text-[16px]" /> Register device
                      </button>
                    </form>

                    {createdDeviceSecret && (
                      <div className="space-y-1.5 rounded-2xl bg-emerald-50 p-3.5 text-emerald-950 ring-1 ring-emerald-200">
                        <div className="font-bold">One-time device secret for {createdDeviceSecret.deviceCode} — copy it now, it won't be shown again:</div>
                        <div className="break-all rounded-lg bg-white p-2 font-mono text-[11px] ring-1 ring-emerald-200">{createdDeviceSecret.secret}</div>
                        <div className="text-[11px]">
                          Ingest URL: <code>POST {createdDeviceSecret.ingestUrl}</code> with headers <code>X-Company-Id</code>, <code>X-Device-Code</code>, <code>X-Device-Secret</code>.
                        </div>
                      </div>
                    )}

                    {(essAdminQ.data?.devices ?? []).length > 0 && (
                      <div className="space-y-3 border-t border-slate-100 pt-4">
                        <div className="font-bold text-slate-800">Registered devices</div>
                        <div className="space-y-2">
                          {essAdminQ.data!.devices.map((dev) => (
                            <div key={dev.id} className="flex items-center justify-between gap-3 rounded-2xl bg-slate-50 px-3.5 py-2.5">
                              <div className="min-w-0">
                                <div className="truncate font-bold text-slate-900">
                                  {dev.name} <span className="font-mono font-normal text-slate-400">· {dev.deviceCode}</span>
                                </div>
                                <div className="text-[11px] text-slate-500">
                                  {humanize(dev.vendor)} · {dev.mappings.length} employee{dev.mappings.length === 1 ? '' : 's'} mapped · Last sync {dev.lastSyncAt ? fmtDateTime(dev.lastSyncAt) : 'never'}
                                </div>
                              </div>
                              <StatusPill status={dev.status} />
                            </div>
                          ))}
                        </div>
                        <form
                          className="grid grid-cols-2 items-end gap-2 sm:grid-cols-[1fr_1.4fr_110px_auto]"
                          onSubmit={(e) => {
                            e.preventDefault();
                            mapEmpDeviceMut.mutate();
                          }}
                        >
                          <Field label="Device">
                            <select value={mapDeviceId || essAdminQ.data!.devices[0].id} onChange={(e) => setMapDeviceId(e.target.value)} className={fieldCls}>
                              {essAdminQ.data!.devices.map((dev) => (
                                <option key={dev.id} value={dev.id}>
                                  {dev.deviceCode}
                                </option>
                              ))}
                            </select>
                          </Field>
                          <Field label="Employee">
                            <select value={mapEmpId || employees[0]?.id || ''} onChange={(e) => setMapEmpId(e.target.value)} className={fieldCls}>
                              {employees.map((em) => (
                                <option key={em.id} value={em.id}>
                                  {em.firstName} {em.lastName} ({em.employeeCode})
                                </option>
                              ))}
                            </select>
                          </Field>
                          <Field label="Device PIN">
                            <input required value={mapVendorRef} onChange={(e) => setMapVendorRef(e.target.value)} placeholder="101" className={cx(fieldCls, 'font-mono')} />
                          </Field>
                          <button type="submit" disabled={mapEmpDeviceMut.isPending} className={btnSecondary}>
                            <Icon name="link" className="text-[16px]" /> Map PIN
                          </button>
                        </form>
                      </div>
                    )}
                  </div>
                </SectionCard>
              </div>
            )}
          </>
        )}
      </div>

      {/* Create Shift Modal */}
      <Modal open={shiftModal} onClose={() => setShiftModal(false)} title="Create Work Shift">
        <form className="space-y-3 text-xs" onSubmit={(e) => (e.preventDefault(), createShiftMut.mutate())}>
          <div className="grid grid-cols-2 gap-3">
            <label className="block"><span className="font-semibold">Code *</span><input required value={shCode} onChange={(e) => setShCode(e.target.value)} placeholder="SHIFT-B" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" /></label>
            <label className="block"><span className="font-semibold">Type</span><select value={shType} onChange={(e) => setShType(e.target.value as typeof shType)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"><option value="STANDARD">Standard</option><option value="FLEXIBLE">Flexible</option><option value="ROTATING">Rotating</option><option value="OVERNIGHT">Overnight</option></select></label>
          </div>
          <label className="block"><span className="font-semibold">Shift Name *</span><input required value={shName} onChange={(e) => setShName(e.target.value)} placeholder="Evening Shift" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" /></label>
          <div className="grid grid-cols-3 gap-3">
            <label className="block"><span className="font-semibold">Start (HH:mm)</span><input required value={shStart} onChange={(e) => setShStart(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" /></label>
            <label className="block"><span className="font-semibold">End (HH:mm)</span><input required value={shEnd} onChange={(e) => setShEnd(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" /></label>
            <label className="block"><span className="font-semibold">Break (mins)</span><input type="number" value={shBreak} onChange={(e) => setShBreak(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" /></label>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShiftModal(false)} className="rounded-xl px-4 py-2 font-semibold text-slate-600">Cancel</button>
            <button type="submit" disabled={createShiftMut.isPending} className="rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white">Save Shift</button>
          </div>
        </form>
      </Modal>

      {/* Add Holiday Modal */}
      <Modal open={holModal} onClose={() => setHolModal(false)} title="Add Public Holiday">
        <form className="space-y-3 text-xs" onSubmit={(e) => (e.preventDefault(), createHolMut.mutate())}>
          <label className="block"><span className="font-semibold">Date *</span><input type="date" required value={holDate} onChange={(e) => setHolDate(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" /></label>
          <label className="block"><span className="font-semibold">Holiday Name *</span><input required value={holName} onChange={(e) => setHolName(e.target.value)} placeholder="Water Festival" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" /></label>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setHolModal(false)} className="rounded-xl px-4 py-2 font-semibold text-slate-600">Cancel</button>
            <button type="submit" disabled={createHolMut.isPending} className="rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white">Save Holiday</button>
          </div>
        </form>
      </Modal>

      {/* Request OT Modal */}
      <Modal open={otModal} onClose={() => setOtModal(false)} title="Submit Overtime Request">
        <form className="space-y-3 text-xs" onSubmit={(e) => (e.preventDefault(), createOtMut.mutate())}>
          <label className="block"><span className="font-semibold">Employee *</span><select required value={otEmpId} onChange={(e) => setOtEmpId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">{employees.map((e) => <option key={e.id} value={e.id}>{e.employeeCode} — {e.firstName} {e.lastName}</option>)}</select></label>
          <div className="grid grid-cols-3 gap-3">
            <label className="block"><span className="font-semibold">Date</span><input type="date" required value={otDate} onChange={(e) => setOtDate(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" /></label>
            <label className="block"><span className="font-semibold">Classification</span><select value={otClass} onChange={(e) => setOtClass(e.target.value as typeof otClass)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"><option value="NORMAL_OT">Normal (1.5×)</option><option value="NIGHT_OT">Night (2.0×)</option><option value="REST_DAY_OT">Rest Day (2.0×)</option><option value="HOLIDAY_OT">Holiday (2.0×)</option></select></label>
            <label className="block"><span className="font-semibold">Hours</span><input type="number" step="0.5" required value={otHours} onChange={(e) => setOtHours(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" /></label>
          </div>
          <label className="block"><span className="font-semibold">Reason *</span><input required value={otReason} onChange={(e) => setOtReason(e.target.value)} placeholder="Month-end closing support" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" /></label>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setOtModal(false)} className="rounded-xl px-4 py-2 font-semibold text-slate-600">Cancel</button>
            <button type="submit" disabled={createOtMut.isPending} className="rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white">Submit OT Request</button>
          </div>
        </form>
      </Modal>

      {/* Exception / Missed Punch Modal */}
      <Modal open={excModal} onClose={() => setExcModal(false)} title="Submit Attendance Correction / Exception">
        <form className="space-y-3 text-xs" onSubmit={(e) => (e.preventDefault(), createExcMut.mutate())}>
          <label className="block"><span className="font-semibold">Employee *</span><select required value={excEmpId} onChange={(e) => setExcEmpId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">{employees.map((e) => <option key={e.id} value={e.id}>{e.employeeCode} — {e.firstName} {e.lastName}</option>)}</select></label>
          <div className="grid grid-cols-3 gap-3">
            <label className="block"><span className="font-semibold">Date</span><input type="date" required value={excDate} onChange={(e) => setExcDate(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" /></label>
            <label className="block"><span className="font-semibold">Type</span><select value={excType} onChange={(e) => setExcType(e.target.value as typeof excType)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"><option value="MISSING_CHECKOUT">Missing Checkout</option><option value="MISSING_CHECKIN">Missing Check-in</option><option value="LATE_EXPLANATION">Late Explanation</option><option value="MANUAL_CORRECTION">Manual Correction</option></select></label>
            <label className="block"><span className="font-semibold">Checkout (HH:mm)</span><input value={excOut} onChange={(e) => setExcOut(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" /></label>
          </div>
          <label className="block"><span className="font-semibold">Reason *</span><input required value={excReason} onChange={(e) => setExcReason(e.target.value)} placeholder="Forgot to punch out after client visit" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" /></label>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setExcModal(false)} className="rounded-xl px-4 py-2 font-semibold text-slate-600">Cancel</button>
            <button type="submit" disabled={createExcMut.isPending} className="rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white">Submit Exception</button>
          </div>
        </form>
      </Modal>
    </UserShell>
  );
}
