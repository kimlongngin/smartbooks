import { useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { EmptyState, Icon, Modal, Skeleton, StatusPill } from '@/components/ui';
import { api, downloadUrl, errorMessage } from '@/lib/api';
import { cx, fmtDateTime } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';

type EssSection = 'dashboard' | 'checkin' | 'attendance' | 'schedule' | 'overtime' | 'leave' | 'payslips' | 'team' | 'notifications' | 'profile';

interface EssMenu {
  key: EssSection;
  label: string;
  labelKm: string;
  icon: string;
}

interface EssMeResponse {
  linked: boolean;
  attendanceWifiOnly?: boolean;
  onWorkNetwork?: boolean;
  workNetworkLabel?: string | null;
  company: { id: string; name: string; role: string | null; seatClass: string };
  isCompanyAdmin: boolean;
  isSupervisor: boolean;
  directReportCount: number;
  scope: string;
  actions: string[];
  menus: EssMenu[];
  employee: {
    id: string;
    employeeCode: string;
    firstName: string;
    lastName: string;
    fullNameKm: string | null;
    email: string | null;
    phone: string | null;
    department: string;
    position: string;
    branchId: string | null;
    employmentType: string;
    hireDate: string;
    status: string;
    bankName: string | null;
    bankAccountLast4: string | null;
    annualLeaveBalance: number;
    sickLeaveBalance: number;
  } | null;
  todaySummary: {
    workDate: string;
    firstCheckIn: string | null;
    lastCheckOut: string | null;
    actualHours: number;
    payableHours: number;
    lateMinutes: number;
    status: string;
    shift: { code: string; name: string; startTime: string; endTime: string } | null;
  } | null;
  activeShift: { id: string; code: string; name: string; nameKm: string | null; startTime: string; endTime: string; breakMinutes: number; graceLateMinutes: number } | null;
  monthStats: {
    daysWorked: number;
    lateCount: number;
    approvedOtHours: number;
    pendingOt: number;
    pendingLeave: number;
    teamPendingApprovals: number;
  };
  recentPayslips: {
    id: string;
    runId: string;
    runNumber: string;
    periodKey: string;
    status: string;
    paymentStatus: string;
    payDate: string;
    grossSalaryUsd: number;
    netSalaryUsd: number;
    taxOnSalaryUsd: number;
    employeeNssfUsd: number;
  }[];
  notifications: { id: string; action: string; source: string; details: Record<string, unknown>; createdAt: string }[];
}

const VALID_SECTIONS: EssSection[] = ['dashboard', 'checkin', 'attendance', 'schedule', 'overtime', 'leave', 'payslips', 'team', 'notifications', 'profile'];
const usd = (n: number) => `$${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtTime = (iso: string | null) =>
  iso ? new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'Asia/Phnom_Penh', hour: '2-digit', minute: '2-digit' }) : '—';

export default function EmployeePortalPage() {
  const { section: rawSection } = useParams<{ section?: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();
  const { lang, setLang } = useI18n();
  const km = lang === 'km';
  const section: EssSection = VALID_SECTIONS.includes(rawSection as EssSection) ? (rawSection as EssSection) : 'dashboard';

  // Form states
  const [qrToken, setQrToken] = useState('');
  const [punchNotes, setPunchNotes] = useState('');

  const [corrModal, setCorrModal] = useState(false);
  const [corrDate, setCorrDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [corrType, setCorrType] = useState<'MISSING_CHECKOUT' | 'MISSING_CHECKIN' | 'LATE_EXPLANATION' | 'MANUAL_CORRECTION'>('MISSING_CHECKOUT');
  const [corrTime, setCorrTime] = useState('17:00');
  const [corrReason, setCorrReason] = useState('');

  const [otDate, setOtDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [otClass, setOtClass] = useState<'NORMAL_OT' | 'NIGHT_OT' | 'REST_DAY_OT' | 'HOLIDAY_OT'>('NORMAL_OT');
  const [otHours, setOtHours] = useState('2');
  const [otReason, setOtReason] = useState('');

  const [lvType, setLvType] = useState<'ANNUAL' | 'SICK' | 'SPECIAL' | 'MATERNITY' | 'UNPAID'>('ANNUAL');
  const [lvStart, setLvStart] = useState(() => new Date().toISOString().slice(0, 10));
  const [lvEnd, setLvEnd] = useState(() => new Date().toISOString().slice(0, 10));
  const [lvDays, setLvDays] = useState('1');
  const [lvReason, setLvReason] = useState('');

  const [profilePhone, setProfilePhone] = useState<string | null>(null);
  const [profileKmName, setProfileKmName] = useState<string | null>(null);

  const invalidate = () => void qc.invalidateQueries({ queryKey: ['ess'] });

  const meQ = useQuery({
    queryKey: ['ess', 'me', activeCompany?.id],
    queryFn: () => api<EssMeResponse>('/ess/me'),
    enabled: Boolean(activeCompany?.id),
  });

  const d = meQ.data;
  const actions = new Set(d?.actions ?? []);

  const attQ = useQuery({
    queryKey: ['ess', 'attendance', activeCompany?.id],
    queryFn: () =>
      api<{
        summaries: { id: string; workDate: string; firstCheckIn: string | null; lastCheckOut: string | null; payableHours: number; lateMinutes: number; approvedOvertimeHrs: number; status: string }[];
        events: { id: string; workDate: string; eventType: string; serverTimestamp: string; source: string; deviceRef: string | null }[];
        shifts: { id: string; effectiveFrom: string; effectiveTo: string | null; shift: { code: string; name: string; startTime: string; endTime: string; breakMinutes: number; graceLateMinutes: number } }[];
        corrections: { id: string; workDate: string; exceptionType: string; reason: string; status: string; createdAt: string }[];
      }>('/ess/attendance'),
    enabled: Boolean(d?.linked && (section === 'attendance' || section === 'schedule' || section === 'checkin')),
  });

  const reqQ = useQuery({
    queryKey: ['ess', 'requests', activeCompany?.id],
    queryFn: () =>
      api<{
        overtimeRequests: { id: string; workDate: string; classification: string; requestedHours: number; approvedHours: number; multiplier: number; reason: string; status: string }[];
        leaveRequests: { id: string; leaveType: string; startDate: string; endDate: string; days: number; reason: string | null; status: string; approvedByName: string | null }[];
        leaveBalances: { annualLeaveBalance: number; sickLeaveBalance: number };
      }>('/ess/requests'),
    enabled: Boolean(d?.linked && (section === 'overtime' || section === 'leave')),
  });

  const payslipsQ = useQuery({
    queryKey: ['ess', 'payslips', activeCompany?.id],
    queryFn: () =>
      api<{
        items: {
          id: string;
          runNumber: string;
          periodKey: string;
          status: string;
          paymentStatus: string;
          baseSalaryUsd: number;
          overtimeUsd: number;
          bonusUsd: number;
          commissionUsd: number;
          grossSalaryUsd: number;
          taxOnSalaryUsd: number;
          employeeNssfUsd: number;
          netSalaryUsd: number;
        }[];
      }>('/ess/payslips'),
    enabled: Boolean(d?.linked && section === 'payslips'),
  });

  const teamQ = useQuery({
    queryKey: ['ess', 'team', activeCompany?.id],
    queryFn: () =>
      api<{
        scope: string;
        members: { id: string; employeeCode: string; firstName: string; lastName: string; department: string; position: string; status: string }[];
        overtimeRequests: { id: string; workDate: string; classification: string; requestedHours: number; status: string; reason: string; employee: { employeeCode: string; firstName: string; lastName: string } }[];
        leaveRequests: { id: string; leaveType: string; startDate: string; endDate: string; days: number; status: string; reason: string | null; employee: { employeeCode: string; firstName: string; lastName: string } }[];
      }>('/ess/team'),
    enabled: Boolean((d?.isSupervisor || d?.isCompanyAdmin) && section === 'team'),
  });

  // Mutations
  const checkInMut = useMutation({
    mutationFn: () => api('/ess/check-in', { method: 'POST', body: { notes: punchNotes.trim() || undefined } }),
    onSuccess: () => {
      toast.success(km ? 'កត់ត្រាវត្តមានចូលធ្វើការជោគជ័យ' : 'Checked in successfully (Server Time)');
      setPunchNotes('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const checkOutMut = useMutation({
    mutationFn: () => api('/ess/check-out', { method: 'POST', body: { notes: punchNotes.trim() || undefined } }),
    onSuccess: () => {
      toast.success(km ? 'កត់ត្រាចេញពីធ្វើការជោគជ័យ' : 'Checked out successfully (Server Time)');
      setPunchNotes('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const qrScanMut = useMutation({
    mutationFn: () => api<{ eventType: string; updatedCheckOut?: boolean }>('/ess/qr/scan', { method: 'POST', body: { qrToken: qrToken.trim() } }),
    onSuccess: (res) => {
      toast.success(
        res.updatedCheckOut ? 'Check-out time updated.' : `Verified rotating QR ${res.eventType === 'CHECK_OUT' ? 'Check-Out' : 'Check-In'} recorded!`,
      );
      setQrToken('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const corrMut = useMutation({
    mutationFn: () =>
      api('/ess/corrections', {
        method: 'POST',
        body: { workDate: corrDate, exceptionType: corrType, requestedTime: corrTime, reason: corrReason.trim() },
      }),
    onSuccess: () => {
      toast.success('Attendance correction request submitted');
      setCorrModal(false);
      setCorrReason('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const otMut = useMutation({
    mutationFn: () =>
      api('/ess/overtime', {
        method: 'POST',
        body: { workDate: otDate, classification: otClass, requestedHours: Number(otHours) || 1, reason: otReason.trim() },
      }),
    onSuccess: () => {
      toast.success('Overtime request submitted for supervisor approval');
      setOtReason('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const lvMut = useMutation({
    mutationFn: () =>
      api('/ess/leave', {
        method: 'POST',
        body: { leaveType: lvType, startDate: lvStart, endDate: lvEnd, days: Number(lvDays) || 1, reason: lvReason.trim() },
      }),
    onSuccess: () => {
      toast.success('Leave request submitted for approval');
      setLvReason('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const decideOtMut = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: 'APPROVE' | 'REJECT' }) =>
      api(`/ess/team/overtime/${id}/decide`, { method: 'POST', body: { decision } }),
    onSuccess: () => {
      toast.success('Team overtime request updated');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const decideLvMut = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: 'APPROVE' | 'REJECT' }) =>
      api(`/ess/team/leave/${id}/decide`, { method: 'POST', body: { decision } }),
    onSuccess: () => {
      toast.success('Team leave request updated');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const profileMut = useMutation({
    mutationFn: () =>
      api('/ess/profile', {
        method: 'PATCH',
        body: {
          phone: profilePhone !== null ? profilePhone : d?.employee?.phone ?? null,
          fullNameKm: profileKmName !== null ? profileKmName : d?.employee?.fullNameKm ?? null,
        },
      }),
    onSuccess: () => {
      toast.success('Personal contact profile updated');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const emp = d?.employee;
  const menus = d?.menus ?? [];

  return (
    <UserShell breadcrumb={km ? 'ប្រព័ន្ធបុគ្គលិកផ្ទាល់ខ្លួន (ESS)' : 'Employee Self-Service Portal'}>
      <div className={cx('mx-auto flex w-full max-w-[1400px] flex-col gap-5 px-space-lg py-space-lg', km && 'font-khmer')}>
        <AdminHero
          icon="badge"
          title={
            emp
              ? km
                ? `សួស្តី, ${emp.fullNameKm || `${emp.firstName} ${emp.lastName}`}`
                : `Welcome, ${emp.firstName} ${emp.lastName}`
              : km
                ? 'ប្រព័ន្ធបុគ្គលិកផ្ទាល់ខ្លួន AutoBooks'
                : 'AutoBooks Employee Self-Service Portal'
          }
          badge={
            emp ? (
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600">
                {emp.employeeCode} · {emp.position}
              </span>
            ) : undefined
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {d?.isCompanyAdmin && (
                <Link
                  to="/app/attendance/devices"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-white/15 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/25"
                >
                  <Icon name="qr_code_2" className="text-[16px]" />
                  {km ? 'គ្រប់គ្រង QR & ម៉ាស៊ីនស្កេនម្រាមដៃ' : 'Manage QR Kiosk & Devices'}
                </Link>
              )}
              {d?.linked && actions.has('attendance.check_in') && (
                <button
                  type="button"
                  onClick={() => navigate('/app/ess/checkin')}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-white px-4 py-2 text-xs font-bold text-indigo-900 shadow-sm hover:bg-indigo-50"
                >
                  <Icon name="qr_code_scanner" className="text-[16px]" />
                  {km ? 'កត់ត្រាវត្តមាន / ស្កេន QR' : 'Check-In / Scan QR'}
                </button>
              )}
            </div>
          }
          stats={
            d
              ? [
                  { icon: 'calendar_today', label: km ? 'ថ្ងៃធ្វើការខែនេះ' : 'Days Worked (Mo)', value: String(d.monthStats.daysWorked) },
                  { icon: 'more_time', label: km ? 'ថែមម៉ោងអនុម័ត' : 'Approved OT', value: `${d.monthStats.approvedOtHours}h` },
                  { icon: 'beach_access', label: km ? 'ច្បាប់ប្រចាំឆ្នាំសល់' : 'Annual Leave Bal.', value: emp ? `${emp.annualLeaveBalance}d` : '—' },
                  { icon: 'description', label: km ? 'បង្កាន់ដៃប្រាក់ខែ' : 'Payslips Ready', value: String(d.recentPayslips.length) },
                ]
              : undefined
          }
        />

        {/* Personalized Menu Bar — dynamically filtered by backend authorized menus[] */}
        {menus.length > 0 && (
          <div className="flex flex-wrap gap-1.5 rounded-3xl bg-white p-2 shadow-sm ring-1 ring-slate-200/70">
            {menus.map((m) => (
              <button
                key={m.key}
                type="button"
                onClick={() => navigate(m.key === 'dashboard' ? '/app/ess' : `/app/ess/${m.key}`)}
                className={cx(
                  'inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-xs font-bold transition',
                  section === m.key ? 'bg-indigo-600 text-white shadow-sm' : 'bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                )}
              >
                <Icon name={m.icon} className="text-[16px]" />
                {km ? m.labelKm : m.label}
                {m.key === 'team' && (d?.monthStats.teamPendingApprovals ?? 0) > 0 && (
                  <span className="ml-0.5 rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
                    {d?.monthStats.teamPendingApprovals}
                  </span>
                )}
              </button>
            ))}
          </div>
        )}

        {meQ.isLoading ? (
          <Skeleton className="h-64 w-full rounded-3xl" />
        ) : !d?.linked && section !== 'team' ? (
          <div className="rounded-3xl bg-white p-8 shadow-sm ring-1 ring-slate-200/70">
            <EmptyState
              icon="link_off"
              title={km ? 'គណនីរបស់អ្នកមិនទាន់ភ្ជាប់ជាមួយប្រវត្តិរូបបុគ្គលិក' : 'Your account is not linked to an Employee profile yet'}
            />
            {d?.isCompanyAdmin && (
              <div className="mt-4 flex justify-center gap-3">
                <Link to="/app/payroll/employees" className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700">
                  <Icon name="groups" className="text-[16px]" /> Open Employee Directory
                </Link>
                <Link to="/app/attendance/devices" className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50">
                  <Icon name="qr_code_2" className="text-[16px]" /> QR Kiosk &amp; Biometric Devices
                </Link>
              </div>
            )}
          </div>
        ) : (
          <>
            {/* ────────── MY DASHBOARD ────────── */}
            {section === 'dashboard' && emp && (
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <div className="space-y-4 rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70 lg:col-span-2">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base font-bold text-slate-900">{km ? 'វត្តមានថ្ងៃនេះ (Asia/Phnom_Penh)' : "Today's Attendance Status"}</h2>
                      <p className="text-xs text-slate-500">
                        {d.activeShift ? `${d.activeShift.name} (${d.activeShift.startTime}–${d.activeShift.endTime})` : 'Standard Day Shift (08:00–17:00)'}
                      </p>
                    </div>
                    <StatusPill status={d.todaySummary?.status ?? 'PENDING'} />
                  </div>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="rounded-2xl bg-slate-50 p-3.5">
                      <div className="text-[11px] text-slate-500">{km ? 'ម៉ោងចូល' : 'First Check-In'}</div>
                      <div className="mt-1 font-mono text-lg font-extrabold text-emerald-700">{fmtTime(d.todaySummary?.firstCheckIn ?? null)}</div>
                    </div>
                    <div className="rounded-2xl bg-slate-50 p-3.5">
                      <div className="text-[11px] text-slate-500">{km ? 'ម៉ោងចេញ' : 'Last Check-Out'}</div>
                      <div className="mt-1 font-mono text-lg font-extrabold text-indigo-700">{fmtTime(d.todaySummary?.lastCheckOut ?? null)}</div>
                    </div>
                    <div className="rounded-2xl bg-slate-50 p-3.5">
                      <div className="text-[11px] text-slate-500">{km ? 'ម៉ោងធ្វើការ' : 'Payable Hours'}</div>
                      <div className="mt-1 font-mono text-lg font-extrabold text-slate-900">{d.todaySummary?.payableHours ?? 0}h</div>
                    </div>
                    <div className="rounded-2xl bg-slate-50 p-3.5">
                      <div className="text-[11px] text-slate-500">{km ? 'យឺត (នាទី)' : 'Late Minutes'}</div>
                      <div className="mt-1 font-mono text-lg font-extrabold text-amber-700">{d.todaySummary?.lateMinutes ?? 0}m</div>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2 pt-1">
                    {actions.has('attendance.check_in') && (
                      <button
                        type="button"
                        disabled={checkInMut.isPending}
                        onClick={() => checkInMut.mutate()}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        <Icon name="login" className="text-[16px]" /> {km ? 'កត់ត្រាចូលធ្វើការ' : 'Check In Now'}
                      </button>
                    )}
                    {actions.has('attendance.check_out') && (
                      <button
                        type="button"
                        disabled={checkOutMut.isPending}
                        onClick={() => checkOutMut.mutate()}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
                      >
                        <Icon name="logout" className="text-[16px]" /> {km ? 'កត់ត្រាចេញធ្វើការ' : 'Check Out Now'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => navigate('/app/ess/checkin')}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-xs font-bold text-indigo-700 hover:bg-indigo-100"
                    >
                      <Icon name="qr_code_scanner" className="text-[16px]" /> {km ? 'ស្កេន QR កត់វត្តមាន' : 'Scan Branch QR'}
                    </button>
                  </div>
                </div>

                <div className="space-y-4 rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                  <h2 className="text-base font-bold text-slate-900">{km ? 'សង្ខេបផ្ទាល់ខ្លួន' : 'My Quick Summary'}</h2>
                  <div className="space-y-2.5 text-xs">
                    <div className="flex items-center justify-between rounded-2xl bg-emerald-50/70 px-3.5 py-2.5">
                      <span className="font-semibold text-emerald-900">{km ? 'ច្បាប់ប្រចាំឆ្នាំសល់' : 'Annual Leave Balance'}</span>
                      <span className="font-mono font-bold text-emerald-700">{emp.annualLeaveBalance} days</span>
                    </div>
                    <div className="flex items-center justify-between rounded-2xl bg-sky-50/70 px-3.5 py-2.5">
                      <span className="font-semibold text-sky-900">{km ? 'ច្បាប់ឈឺសល់' : 'Sick Leave Balance'}</span>
                      <span className="font-mono font-bold text-sky-700">{emp.sickLeaveBalance} days</span>
                    </div>
                    <div className="flex items-center justify-between rounded-2xl bg-amber-50/70 px-3.5 py-2.5">
                      <span className="font-semibold text-amber-900">{km ? 'សំណើកំពុងរង់ចាំ' : 'Pending OT / Leave'}</span>
                      <span className="font-mono font-bold text-amber-700">{d.monthStats.pendingOt} OT · {d.monthStats.pendingLeave} LV</span>
                    </div>
                  </div>
                  {d.recentPayslips.length > 0 && (
                    <div className="border-t border-slate-100 pt-3">
                      <div className="mb-2 text-[11px] font-bold uppercase text-slate-400">{km ? 'ប្រាក់ខែចុងក្រោយ' : 'Latest Approved Payslip'}</div>
                      <div className="flex items-center justify-between rounded-2xl bg-slate-50 p-3 text-xs">
                        <div>
                          <div className="font-bold text-slate-900">{d.recentPayslips[0].periodKey}</div>
                          <div className="font-mono text-emerald-700 font-bold">{usd(d.recentPayslips[0].netSalaryUsd)} net</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => downloadUrl(`/ess/payslips/${d.recentPayslips[0].id}/pdf`, { style: 'modern' })}
                          className="inline-flex items-center gap-1 rounded-xl bg-indigo-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-indigo-700"
                        >
                          <Icon name="picture_as_pdf" className="text-[14px]" /> PDF
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ────────── CHECK-IN / CHECK-OUT & ROTATING QR SCANNER ────────── */}
            {section === 'checkin' && emp && d?.attendanceWifiOnly && (
              <div
                className={cx(
                  'mb-4 flex items-center gap-2 rounded-2xl p-3 text-sm ring-1',
                  d.onWorkNetwork ? 'bg-emerald-50 text-emerald-800 ring-emerald-200' : 'bg-amber-50 text-amber-900 ring-amber-200',
                )}
              >
                <Icon name={d.onWorkNetwork ? 'wifi' : 'wifi_off'} className="text-[20px]" />
                {d.onWorkNetwork
                  ? km
                    ? `អ្នកកំពុងភ្ជាប់ ${d.workNetworkLabel ?? 'WiFi ការិយាល័យ'}។ អាចចុះវត្តមានបាន។`
                    : `You are on ${d.workNetworkLabel ?? 'the office WiFi'}. You can check in.`
                  : km
                    ? 'ចុះវត្តមានបានតែលើ WiFi ការិយាល័យ។ សូមភ្ជាប់ WiFi ការិយាល័យ ហើយផ្ទុកទំព័រឡើងវិញ។'
                    : 'Check-in works only on the office WiFi. Connect to it, then reload this page.'}
              </div>
            )}
            {section === 'checkin' && emp && (
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                <div className="space-y-4 rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                  <div className="flex items-center gap-3">
                    <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700">
                      <Icon name="touch_app" className="text-[22px]" />
                    </span>
                    <div>
                      <h2 className="text-base font-bold text-slate-900">{km ? 'កត់ត្រាវត្តមានតាមគេហទំព័រ' : 'Web Self-Service Check-In / Check-Out'}</h2>
                      <p className="text-xs text-slate-500">Server-validated timestamp in Asia/Phnom_Penh with duplicate protection.</p>
                    </div>
                  </div>
                  <label className="block text-xs">
                    <span className="font-semibold text-slate-700">{km ? 'កំណត់ចំណាំ (ជម្រើស)' : 'Optional Note (e.g. site visit / remote)'}</span>
                    <input
                      value={punchNotes}
                      onChange={(e) => setPunchNotes(e.target.value)}
                      placeholder="Working from Phnom Penh HQ"
                      className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
                    />
                  </label>
                  <div className="flex flex-wrap gap-3">
                    <button
                      type="button"
                      disabled={checkInMut.isPending}
                      onClick={() => checkInMut.mutate()}
                      className="flex-1 rounded-2xl bg-emerald-600 px-4 py-3.5 text-sm font-bold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
                    >
                      <Icon name="login" className="mr-1.5 inline text-[18px]" />
                      {km ? 'ចូលធ្វើការ (Check In)' : 'Check In'}
                    </button>
                    <button
                      type="button"
                      disabled={checkOutMut.isPending}
                      onClick={() => checkOutMut.mutate()}
                      className="flex-1 rounded-2xl bg-indigo-600 px-4 py-3.5 text-sm font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
                    >
                      <Icon name="logout" className="mr-1.5 inline text-[18px]" />
                      {km ? 'ចេញធ្វើការ (Check Out)' : 'Check Out'}
                    </button>
                  </div>
                </div>

                <div className="space-y-4 rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                  <div className="flex items-center gap-3">
                    <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-700">
                      <Icon name="qr_code_scanner" className="text-[22px]" />
                    </span>
                    <div>
                      <h2 className="text-base font-bold text-slate-900">{km ? 'ស្កេនកូដ QR វត្តមានសាខា' : 'Rotating Branch QR Attendance'}</h2>
                      <p className="text-xs text-slate-500">HMAC-signed time-rotating token prevents screenshot replay and cross-company scans.</p>
                    </div>
                  </div>
                  <form
                    className="space-y-3"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (qrToken.trim()) qrScanMut.mutate();
                    }}
                  >
                    <label className="block text-xs">
                      <span className="font-semibold text-slate-700">Scanned QR Token *</span>
                      <input
                        required
                        value={qrToken}
                        onChange={(e) => setQrToken(e.target.value)}
                        placeholder="Paste or scan rotating QR code token from branch kiosk"
                        className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 font-mono text-xs"
                      />
                    </label>
                    <button
                      type="submit"
                      disabled={qrScanMut.isPending || !qrToken.trim()}
                      className="w-full rounded-2xl bg-slate-900 px-4 py-3 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
                    >
                      <Icon name="verified" className="mr-1.5 inline text-[16px]" />
                      {qrScanMut.isPending ? 'Verifying Signature…' : 'Verify & Record QR Attendance'}
                    </button>
                  </form>
                </div>
              </div>
            )}

            {/* ────────── MY ATTENDANCE & CORRECTIONS ────────── */}
            {section === 'attendance' && (
              <div className="space-y-5">
                <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base font-bold text-slate-900">{km ? 'ប្រវត្តិវត្តមានផ្ទាល់ខ្លួន' : 'My Attendance History'}</h2>
                      <p className="text-xs text-slate-500">Includes Web Self-Service, Branch QR, and Fingerprint Terminal punches.</p>
                    </div>
                    {actions.has('attendance.request_correction') && (
                      <button
                        type="button"
                        onClick={() => setCorrModal(true)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-indigo-700"
                      >
                        <Icon name="edit_calendar" className="text-[16px]" />
                        {km ? 'ស្នើកែតម្រូវវត្តមាន' : 'Request Correction'}
                      </button>
                    )}
                  </div>
                  {(attQ.data?.summaries ?? []).length === 0 ? (
                    <EmptyState icon="schedule" title="No attendance records yet" description="Your daily check-ins from Web, QR, or Fingerprint terminals appear here." />
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="border-b border-slate-100 text-[11px] uppercase text-slate-400">
                            <th className="py-2">Date</th>
                            <th className="py-2">Check-In</th>
                            <th className="py-2">Check-Out</th>
                            <th className="py-2 text-right">Payable Hrs</th>
                            <th className="py-2 text-right">Late</th>
                            <th className="py-2 text-right">Approved OT</th>
                            <th className="py-2 text-center">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {attQ.data!.summaries.map((s) => (
                            <tr key={s.id}>
                              <td className="py-2.5 font-mono font-semibold text-slate-800">{s.workDate.slice(0, 10)}</td>
                              <td className="py-2.5 font-mono text-emerald-700">{fmtTime(s.firstCheckIn)}</td>
                              <td className="py-2.5 font-mono text-indigo-700">{fmtTime(s.lastCheckOut)}</td>
                              <td className="py-2.5 text-right font-mono">{s.payableHours}h</td>
                              <td className="py-2.5 text-right font-mono text-amber-700">{s.lateMinutes > 0 ? `${s.lateMinutes}m` : '—'}</td>
                              <td className="py-2.5 text-right font-mono font-semibold text-indigo-700">{s.approvedOvertimeHrs > 0 ? `${s.approvedOvertimeHrs}h` : '—'}</td>
                              <td className="py-2.5 text-center"><StatusPill status={s.status} /></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {(attQ.data?.events ?? []).length > 0 && (
                  <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                    <h3 className="mb-3 text-sm font-bold text-slate-900">Raw Verified Punch Log (Source Traceability)</h3>
                    <div className="divide-y divide-slate-100 text-xs">
                      {attQ.data!.events.slice(0, 15).map((ev) => (
                        <div key={ev.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                          <div className="flex items-center gap-2">
                            <span className={cx('rounded-lg px-2 py-0.5 font-mono text-[10px] font-bold', ev.eventType === 'CHECK_IN' ? 'bg-emerald-50 text-emerald-700' : 'bg-indigo-50 text-indigo-700')}>
                              {ev.eventType}
                            </span>
                            <span className="font-mono text-slate-700">{fmtDateTime(ev.serverTimestamp)}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[10px] font-semibold text-slate-700">{ev.source}</span>
                            {ev.deviceRef && <span className="font-mono text-[10px] text-slate-500">{ev.deviceRef}</span>}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* ────────── MY SCHEDULE ────────── */}
            {section === 'schedule' && (
              <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                <h2 className="mb-3 text-base font-bold text-slate-900">{km ? 'កាលវិភាគវេនការងាររបស់ខ្ញុំ' : 'My Assigned Shift Schedule'}</h2>
                {d?.activeShift ? (
                  <div className="rounded-2xl bg-indigo-50 p-4 text-xs text-indigo-950">
                    <div className="font-bold text-sm">{d.activeShift.name} ({d.activeShift.code})</div>
                    <div className="mt-1 font-mono">
                      Hours: {d.activeShift.startTime} – {d.activeShift.endTime} · Break: {d.activeShift.breakMinutes} mins · Late Grace: {d.activeShift.graceLateMinutes} mins
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">Default Company Schedule: Standard Day Shift (08:00–17:00, 60 min break, 15 min grace).</p>
                )}
                {(attQ.data?.shifts ?? []).length > 0 && (
                  <div className="mt-4 space-y-2 text-xs">
                    {attQ.data!.shifts.map((a) => (
                      <div key={a.id} className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-2.5">
                        <span className="font-semibold text-slate-800">{a.shift.name} ({a.shift.startTime}–{a.shift.endTime})</span>
                        <span className="font-mono text-slate-500">From {a.effectiveFrom.slice(0, 10)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* ────────── OVERTIME REQUESTS ────────── */}
            {section === 'overtime' && (
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    otMut.mutate();
                  }}
                  className="space-y-3 rounded-3xl bg-white p-6 text-xs shadow-sm ring-1 ring-slate-200/70"
                >
                  <h2 className="text-base font-bold text-slate-900">{km ? 'ដាក់សំណើថែមម៉ោង (OT)' : 'Submit Overtime Request'}</h2>
                  <label className="block">
                    <span className="font-semibold text-slate-700">Work Date *</span>
                    <input type="date" required value={otDate} onChange={(e) => setOtDate(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block">
                      <span className="font-semibold text-slate-700">Rate Type</span>
                      <select value={otClass} onChange={(e) => setOtClass(e.target.value as typeof otClass)} className="mt-1 w-full rounded-xl border border-slate-200 px-2.5 py-2">
                        <option value="NORMAL_OT">Normal (1.5×)</option>
                        <option value="NIGHT_OT">Night (2.0×)</option>
                        <option value="REST_DAY_OT">Rest Day (2.0×)</option>
                        <option value="HOLIDAY_OT">Holiday (2.0×)</option>
                      </select>
                    </label>
                    <label className="block">
                      <span className="font-semibold text-slate-700">Hours *</span>
                      <input type="number" step="0.5" min="0.5" max="16" required value={otHours} onChange={(e) => setOtHours(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
                    </label>
                  </div>
                  <label className="block">
                    <span className="font-semibold text-slate-700">Reason *</span>
                    <input required value={otReason} onChange={(e) => setOtReason(e.target.value)} placeholder="Urgent customer delivery / closing" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
                  </label>
                  <button type="submit" disabled={otMut.isPending} className="w-full rounded-xl bg-indigo-600 px-4 py-2.5 font-bold text-white hover:bg-indigo-700">
                    Submit OT Request
                  </button>
                </form>

                <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70 lg:col-span-2">
                  <h2 className="mb-3 text-base font-bold text-slate-900">My Overtime History</h2>
                  {(reqQ.data?.overtimeRequests ?? []).length === 0 ? (
                    <EmptyState icon="more_time" title="No overtime requests" description="Approved overtime hours flow automatically into monthly payroll calculation." />
                  ) : (
                    <div className="divide-y divide-slate-100 text-xs">
                      {reqQ.data!.overtimeRequests.map((o) => (
                        <div key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                          <div>
                            <div className="font-bold text-slate-800">{o.workDate.slice(0, 10)} • {o.requestedHours}h ({o.multiplier}× {o.classification})</div>
                            <div className="text-slate-500">{o.reason}</div>
                          </div>
                          <StatusPill status={o.status} />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ────────── LEAVE REQUESTS ────────── */}
            {section === 'leave' && emp && (
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    lvMut.mutate();
                  }}
                  className="space-y-3 rounded-3xl bg-white p-6 text-xs shadow-sm ring-1 ring-slate-200/70"
                >
                  <h2 className="text-base font-bold text-slate-900">{km ? 'ដាក់សំណើច្បាប់ឈប់សម្រាក' : 'Request Leave'}</h2>
                  <div className="flex gap-2 rounded-2xl bg-slate-50 p-2.5 font-mono text-[11px]">
                    <span className="font-bold text-emerald-700">Annual: {emp.annualLeaveBalance}d</span>
                    <span>·</span>
                    <span className="font-bold text-sky-700">Sick: {emp.sickLeaveBalance}d</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block">
                      <span className="font-semibold text-slate-700">Type</span>
                      <select value={lvType} onChange={(e) => setLvType(e.target.value as typeof lvType)} className="mt-1 w-full rounded-xl border border-slate-200 px-2.5 py-2">
                        <option value="ANNUAL">Annual Leave</option>
                        <option value="SICK">Sick Leave</option>
                        <option value="SPECIAL">Special Leave</option>
                        <option value="UNPAID">Unpaid Leave</option>
                      </select>
                    </label>
                    <label className="block">
                      <span className="font-semibold text-slate-700">Days *</span>
                      <input type="number" step="0.5" min="0.5" required value={lvDays} onChange={(e) => setLvDays(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
                    </label>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block">
                      <span className="font-semibold text-slate-700">Start Date</span>
                      <input type="date" required value={lvStart} onChange={(e) => setLvStart(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-2.5 py-2" />
                    </label>
                    <label className="block">
                      <span className="font-semibold text-slate-700">End Date</span>
                      <input type="date" required value={lvEnd} onChange={(e) => setLvEnd(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-2.5 py-2" />
                    </label>
                  </div>
                  <label className="block">
                    <span className="font-semibold text-slate-700">Reason *</span>
                    <input required value={lvReason} onChange={(e) => setLvReason(e.target.value)} placeholder="Family matter / medical checkup" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
                  </label>
                  <button type="submit" disabled={lvMut.isPending} className="w-full rounded-xl bg-indigo-600 px-4 py-2.5 font-bold text-white hover:bg-indigo-700">
                    Submit Leave Request
                  </button>
                </form>

                <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70 lg:col-span-2">
                  <h2 className="mb-3 text-base font-bold text-slate-900">My Leave History</h2>
                  {(reqQ.data?.leaveRequests ?? []).length === 0 ? (
                    <EmptyState icon="event_busy" title="No leave requests yet" description="Submit annual, sick, or unpaid leave requests for supervisor review." />
                  ) : (
                    <div className="divide-y divide-slate-100 text-xs">
                      {reqQ.data!.leaveRequests.map((l) => (
                        <div key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                          <div>
                            <div className="font-bold text-slate-800">{l.leaveType} • {l.days}d ({l.startDate.slice(0, 10)} → {l.endDate.slice(0, 10)})</div>
                            <div className="text-slate-500">{l.reason || '—'} {l.approvedByName ? `• By ${l.approvedByName}` : ''}</div>
                          </div>
                          <StatusPill status={l.status} />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ────────── MY PAYSLIPS (OWN-RECORD PROTECTED PDF) ────────── */}
            {section === 'payslips' && (
              <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                <div className="mb-4">
                  <h2 className="text-base font-bold text-slate-900">{km ? 'បង្កាន់ដៃប្រាក់ខែផ្ទាល់ខ្លួន' : 'My Approved Payslips'}</h2>
                  <p className="text-xs text-slate-500">Strictly scoped to your own approved/paid payroll records. Every download is audited.</p>
                </div>
                {(payslipsQ.data?.items ?? []).length === 0 ? (
                  <EmptyState icon="description" title="No approved payslips available" description="Payslips appear here automatically once your monthly payroll run is approved." />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-100 text-[11px] uppercase text-slate-400">
                          <th className="py-2">Period</th>
                          <th className="py-2">Run #</th>
                          <th className="py-2 text-right">Base + OT</th>
                          <th className="py-2 text-right">Gross</th>
                          <th className="py-2 text-right">Tax / NSSF</th>
                          <th className="py-2 text-right">Net Pay</th>
                          <th className="py-2 text-center">Payment</th>
                          <th className="py-2 text-right">Download</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {payslipsQ.data!.items.map((p) => (
                          <tr key={p.id}>
                            <td className="py-2.5 font-mono font-bold text-slate-900">{p.periodKey}</td>
                            <td className="py-2.5 font-mono text-indigo-700">{p.runNumber}</td>
                            <td className="py-2.5 text-right font-mono">{usd(p.baseSalaryUsd)} {p.overtimeUsd > 0 ? `(+${usd(p.overtimeUsd)} OT)` : ''}</td>
                            <td className="py-2.5 text-right font-mono font-semibold">{usd(p.grossSalaryUsd)}</td>
                            <td className="py-2.5 text-right font-mono text-rose-700">-{usd(p.taxOnSalaryUsd + p.employeeNssfUsd)}</td>
                            <td className="py-2.5 text-right font-mono font-extrabold text-emerald-700">{usd(p.netSalaryUsd)}</td>
                            <td className="py-2.5 text-center"><StatusPill status={p.paymentStatus || p.status} /></td>
                            <td className="py-2.5 text-right">
                              <button
                                type="button"
                                onClick={() => downloadUrl(`/ess/payslips/${p.id}/pdf`, { style: 'modern' })}
                                className="inline-flex items-center gap-1 rounded-xl bg-indigo-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-indigo-700"
                              >
                                <Icon name="picture_as_pdf" className="text-[14px]" /> A4 PDF
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* ────────── TEAM APPROVALS (SUPERVISOR TEAM-ONLY SCOPE) ────────── */}
            {section === 'team' && (
              <div className="space-y-5">
                <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                  <div className="mb-3 flex items-center justify-between">
                    <h2 className="text-base font-bold text-slate-900">{km ? 'បុគ្គលិកក្រោមបង្គាប់' : 'My Assigned Direct Reports'}</h2>
                    <span className="rounded-full bg-indigo-50 px-3 py-1 font-mono text-[11px] font-bold text-indigo-700">
                      Scope: {teamQ.data?.scope ?? d?.scope} ({teamQ.data?.members.length ?? 0} staff)
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 text-xs">
                    {(teamQ.data?.members ?? []).map((m) => (
                      <div key={m.id} className="flex items-center justify-between rounded-2xl bg-slate-50 p-3">
                        <div>
                          <div className="font-bold text-slate-900">{m.firstName} {m.lastName}</div>
                          <div className="text-[11px] text-slate-500">{m.employeeCode} • {m.position}</div>
                        </div>
                        <StatusPill status={m.status} />
                      </div>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                  <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                    <h3 className="mb-3 text-sm font-bold text-slate-900">Team Overtime Approvals</h3>
                    {(teamQ.data?.overtimeRequests ?? []).length === 0 ? (
                      <p className="text-xs text-slate-500">No team overtime requests.</p>
                    ) : (
                      <div className="divide-y divide-slate-100 text-xs">
                        {teamQ.data!.overtimeRequests.map((o) => (
                          <div key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                            <div>
                              <div className="font-bold text-slate-900">{o.employee.firstName} {o.employee.lastName} · {o.requestedHours}h ({o.classification})</div>
                              <div className="text-slate-500">{o.workDate.slice(0, 10)} — {o.reason}</div>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <StatusPill status={o.status} />
                              {o.status === 'PENDING' && (
                                <>
                                  <button type="button" onClick={() => decideOtMut.mutate({ id: o.id, decision: 'APPROVE' })} className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white">Approve</button>
                                  <button type="button" onClick={() => decideOtMut.mutate({ id: o.id, decision: 'REJECT' })} className="rounded-lg bg-rose-50 px-2.5 py-1 text-[11px] font-bold text-rose-700">Reject</button>
                                </>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                    <h3 className="mb-3 text-sm font-bold text-slate-900">Team Leave Approvals</h3>
                    {(teamQ.data?.leaveRequests ?? []).length === 0 ? (
                      <p className="text-xs text-slate-500">No team leave requests.</p>
                    ) : (
                      <div className="divide-y divide-slate-100 text-xs">
                        {teamQ.data!.leaveRequests.map((l) => (
                          <div key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                            <div>
                              <div className="font-bold text-slate-900">{l.employee.firstName} {l.employee.lastName} · {l.leaveType} ({l.days}d)</div>
                              <div className="text-slate-500">{l.startDate.slice(0, 10)} → {l.endDate.slice(0, 10)} · {l.reason}</div>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <StatusPill status={l.status} />
                              {l.status === 'PENDING' && (
                                <>
                                  <button type="button" onClick={() => decideLvMut.mutate({ id: l.id, decision: 'APPROVE' })} className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white">Approve</button>
                                  <button type="button" onClick={() => decideLvMut.mutate({ id: l.id, decision: 'REJECT' })} className="rounded-lg bg-rose-50 px-2.5 py-1 text-[11px] font-bold text-rose-700">Reject</button>
                                </>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* ────────── NOTIFICATIONS ────────── */}
            {section === 'notifications' && (
              <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                <h2 className="mb-3 text-base font-bold text-slate-900">{km ? 'ប្រវត្តិការជូនដំណឹង និងសុវត្ថិភាព' : 'My Notifications & Security Activity'}</h2>
                {(d?.notifications ?? []).length === 0 ? (
                  <EmptyState icon="notifications_none" title="No notifications yet" description="QR check-ins, payslip downloads, and account updates appear here." />
                ) : (
                  <div className="divide-y divide-slate-100 text-xs">
                    {d!.notifications.map((n) => (
                      <div key={n.id} className="flex items-center justify-between py-2.5">
                        <div>
                          <div className="font-bold text-slate-800">{n.action}</div>
                          <div className="text-[11px] text-slate-500">Source: {n.source}</div>
                        </div>
                        <span className="font-mono text-[11px] text-slate-400">{fmtDateTime(n.createdAt)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* ────────── MY PROFILE ────────── */}
            {section === 'profile' && emp && (
              <div className="max-w-2xl rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70 text-xs space-y-4">
                <h2 className="text-base font-bold text-slate-900">{km ? 'ប្រវត្តិរូបបុគ្គលិកផ្ទាល់ខ្លួន' : 'My Employee Profile'}</h2>
                <div className="grid grid-cols-2 gap-3 rounded-2xl bg-slate-50 p-4">
                  <div><span className="text-slate-400">Code</span><div className="font-mono font-bold text-slate-900">{emp.employeeCode}</div></div>
                  <div><span className="text-slate-400">Email</span><div className="font-semibold text-slate-900">{emp.email ?? '—'}</div></div>
                  <div><span className="text-slate-400">Department</span><div className="font-semibold text-slate-900">{emp.department}</div></div>
                  <div><span className="text-slate-400">Position</span><div className="font-semibold text-slate-900">{emp.position}</div></div>
                  <div><span className="text-slate-400">Bank Payout</span><div className="font-semibold text-slate-900">{emp.bankName ?? '—'} {emp.bankAccountLast4 ? `••••${emp.bankAccountLast4}` : ''}</div></div>
                  <div><span className="text-slate-400">Seat Class</span><div className="font-mono font-semibold text-indigo-700">{d.company.seatClass}</div></div>
                </div>
                <form
                  className="space-y-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    profileMut.mutate();
                  }}
                >
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="block">
                      <span className="font-semibold text-slate-700">Phone Number</span>
                      <input
                        value={profilePhone ?? emp.phone ?? ''}
                        onChange={(e) => setProfilePhone(e.target.value)}
                        className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"
                      />
                    </label>
                    <label className="block">
                      <span className="font-semibold text-slate-700">Full Name (Khmer)</span>
                      <input
                        value={profileKmName ?? emp.fullNameKm ?? ''}
                        onChange={(e) => setProfileKmName(e.target.value)}
                        className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-khmer"
                      />
                    </label>
                  </div>
                  <button type="submit" disabled={profileMut.isPending} className="rounded-xl bg-indigo-600 px-4 py-2 font-bold text-white hover:bg-indigo-700">
                    Save Contact Info
                  </button>
                </form>
              </div>
            )}
          </>
        )}
      </div>

      {/* Attendance Correction Modal */}
      <Modal open={corrModal} onClose={() => setCorrModal(false)} title="Submit Attendance Correction Request">
        <form
          className="space-y-3 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            corrMut.mutate();
          }}
        >
          <div className="grid grid-cols-3 gap-2">
            <label className="block"><span className="font-semibold">Date *</span><input type="date" required value={corrDate} onChange={(e) => setCorrDate(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-2.5 py-2" /></label>
            <label className="block">
              <span className="font-semibold">Type</span>
              <select value={corrType} onChange={(e) => setCorrType(e.target.value as typeof corrType)} className="mt-1 w-full rounded-xl border border-slate-200 px-2 py-2">
                <option value="MISSING_CHECKOUT">Missing Check-Out</option>
                <option value="MISSING_CHECKIN">Missing Check-In</option>
                <option value="LATE_EXPLANATION">Late Explanation</option>
                <option value="MANUAL_CORRECTION">Manual Correction</option>
              </select>
            </label>
            <label className="block"><span className="font-semibold">Time (HH:mm)</span><input value={corrTime} onChange={(e) => setCorrTime(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-2.5 py-2 font-mono" /></label>
          </div>
          <label className="block"><span className="font-semibold">Reason *</span><input required value={corrReason} onChange={(e) => setCorrReason(e.target.value)} placeholder="Forgot to scan out after client visit" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" /></label>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setCorrModal(false)} className="rounded-xl px-4 py-2 font-semibold text-slate-600">Cancel</button>
            <button type="submit" disabled={corrMut.isPending} className="rounded-xl bg-indigo-600 px-4 py-2 font-bold text-white">Submit Request</button>
          </div>
        </form>
      </Modal>
    </UserShell>
  );
}
