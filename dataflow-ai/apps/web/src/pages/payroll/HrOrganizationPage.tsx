import { useMemo, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { EmptyState, Icon, Modal, Skeleton, StatusPill } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtDateTime, fmtInt } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';

type HrSection =
  | 'overview'
  | 'departments'
  | 'positions'
  | 'categories'
  | 'grades'
  | 'schedules'
  | 'leave-policies'
  | 'reporting-lines'
  | 'cost-centers';

interface DeptRow {
  id: string;
  code: string;
  name: string;
  nameKm: string | null;
  description: string | null;
  parentDepartmentId: string | null;
  parentDepartmentName: string | null;
  managerEmployeeId: string | null;
  managerName: string | null;
  costCenterId: string | null;
  isActive: boolean;
  activeEmployeeCount: number;
  costCenter: { id: string; code: string; name: string } | null;
}

interface PosRow {
  id: string;
  code: string;
  title: string;
  titleKm: string | null;
  description: string | null;
  salaryGradeId: string | null;
  allowedDepartmentIds: string[];
  reportsToPositionId: string | null;
  reportsToPositionTitle: string | null;
  isActive: boolean;
  activeEmployeeCount: number;
  salaryGrade: { id: string; code: string; name: string; minSalaryUsd: number; maxSalaryUsd: number } | null;
}

interface GradeRow {
  id: string;
  code: string;
  name: string;
  minSalaryUsd: number;
  midSalaryUsd: number;
  maxSalaryUsd: number;
  effectiveFrom: string;
  isActive: boolean;
}

interface ScheduleRow {
  id: string;
  code: string;
  name: string;
  workingDaysPerMonth: number;
  workingHoursPerDay: number;
  overtimeNormalRate: number;
  overtimeHolidayRate: number;
  isActive: boolean;
}

interface LeavePolicyRow {
  id: string;
  code: string;
  name: string;
  leaveType: string;
  annualEntitlementDays: number;
  carryOverMaxDays: number;
  isPaid: boolean;
  isActive: boolean;
}

interface CostCenterRow {
  id: string;
  code: string;
  name: string;
  nameKm: string | null;
  glAccountCode: string | null;
  isActive: boolean;
}

interface CategoryRow {
  code: string;
  name: string;
  nameKm: string;
  nssfEligible: boolean;
  tosEligible: boolean;
  activeCount: number;
  monthlyPayrollUsd: number;
}

interface ReportingLineRow {
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  department: string;
  position: string;
  managerId: string;
  managerCode: string;
  managerName: string;
  managerPosition: string;
}

interface ManagerOption {
  id: string;
  employeeCode: string;
  name: string;
  department: string;
  position: string;
}

interface AssignmentRow {
  id: string;
  changeType: string;
  departmentName: string;
  positionTitle: string;
  branchName: string | null;
  baseSalaryUsd: number;
  effectiveDate: string;
  notes: string | null;
  employee: { id: string; employeeCode: string; firstName: string; lastName: string };
}

const VALID_SECTIONS: HrSection[] = [
  'overview',
  'departments',
  'positions',
  'categories',
  'grades',
  'schedules',
  'leave-policies',
  'reporting-lines',
  'cost-centers',
];
const usd = (n: number) => `$${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function HrOrganizationPage() {
  const { section: rawSection } = useParams<{ section?: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();
  const { lang, setLang } = useI18n();
  const km = lang === 'km';
  const section: HrSection = VALID_SECTIONS.includes(rawSection as HrSection) ? (rawSection as HrSection) : 'overview';

  // Search, filter & sort
  const [search, setSearch] = useState('');
  const [deptStatusFilter, setDeptStatusFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL');
  const [deptSort, setDeptSort] = useState<'code' | 'name' | 'employees'>('code');
  const [posSearch, setPosSearch] = useState('');

  // Department Create/Edit Modal
  const [deptModal, setDeptModal] = useState(false);
  const [editingDeptId, setEditingDeptId] = useState<string | null>(null);
  const [deptCode, setDeptCode] = useState('');
  const [deptName, setDeptName] = useState('');
  const [deptKm, setDeptKm] = useState('');
  const [deptDesc, setDeptDesc] = useState('');
  const [deptParentId, setDeptParentId] = useState('');
  const [deptManagerId, setDeptManagerId] = useState('');
  const [deptCcId, setDeptCcId] = useState('');
  const [deptActive, setDeptActive] = useState(true);

  // Reassign & Archive Department Modal
  const [reassignDept, setReassignDept] = useState<DeptRow | null>(null);
  const [reassignTargetId, setReassignTargetId] = useState('');

  // Position Create/Edit Modal
  const [posModal, setPosModal] = useState(false);
  const [editingPosId, setEditingPosId] = useState<string | null>(null);
  const [posCode, setPosCode] = useState('');
  const [posTitle, setPosTitle] = useState('');
  const [posKm, setPosKm] = useState('');
  const [posDesc, setPosDesc] = useState('');
  const [posGradeId, setPosGradeId] = useState('');
  const [posReportsToId, setPosReportsToId] = useState('');
  const [posAllowedDepts, setPosAllowedDepts] = useState<string[]>([]);
  const [posActive, setPosActive] = useState(true);

  // Salary Grade Modal
  const [gradeModal, setGradeModal] = useState(false);
  const [gCode, setGCode] = useState('');
  const [gName, setGName] = useState('');
  const [gMin, setGMin] = useState('400');
  const [gMax, setGMax] = useState('800');

  // Work Schedule Modal
  const [schedModal, setSchedModal] = useState(false);
  const [sCode, setSCode] = useState('');
  const [sName, setSName] = useState('');
  const [sDays, setSDays] = useState('26');
  const [sHours, setSHours] = useState('8');
  const [sOtNormal, setSOtNormal] = useState('1.5');
  const [sOtHoliday, setSOtHoliday] = useState('2.0');

  // Leave Policy Modal
  const [leaveModal, setLeaveModal] = useState(false);
  const [lpCode, setLpCode] = useState('');
  const [lpName, setLpName] = useState('');
  const [lpType, setLpType] = useState<'ANNUAL' | 'SICK' | 'SPECIAL' | 'MATERNITY' | 'UNPAID'>('ANNUAL');
  const [lpDays, setLpDays] = useState('18');
  const [lpCarry, setLpCarry] = useState('5');
  const [lpPaid, setLpPaid] = useState(true);

  // Cost Center Modal
  const [ccModal, setCcModal] = useState(false);
  const [ccCode, setCcCode] = useState('');
  const [ccName, setCcName] = useState('');
  const [ccNameKm, setCcNameKm] = useState('');
  const [ccGl, setCcGl] = useState('6100');

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['hr-org'] });
    void qc.invalidateQueries({ queryKey: ['payroll'] });
  };

  const q = useQuery({
    queryKey: ['hr-org', 'overview', activeCompany?.id],
    queryFn: () =>
      api<{
        canManage: boolean;
        departments: DeptRow[];
        positions: PosRow[];
        salaryGrades: GradeRow[];
        workSchedules: ScheduleRow[];
        leavePolicies: LeavePolicyRow[];
        costCenters: CostCenterRow[];
        employmentCategories: CategoryRow[];
        reportingLines: ReportingLineRow[];
        managers: ManagerOption[];
        recentAssignments: AssignmentRow[];
        reports: {
          byDepartment: { department: string; headcount: number; monthlyBaseUsd: number; historicalPayrollUsd: number }[];
          byPosition: { position: string; headcount: number; monthlyBaseUsd: number }[];
          byBranch: { branch: string; headcount: number; monthlyBaseUsd: number }[];
          bySalaryGrade: { code: string; name: string; minSalaryUsd: number; maxSalaryUsd: number; headcount: number; avgSalaryUsd: number }[];
          headcountTrends: { month: string; newHires: number; cumulativeHeadcount: number }[];
          totalTransfersAndPromotions: number;
        };
      }>('/hr-org/overview'),
  });

  const openCreateDept = () => {
    setEditingDeptId(null);
    setDeptCode('');
    setDeptName('');
    setDeptKm('');
    setDeptDesc('');
    setDeptParentId('');
    setDeptManagerId('');
    setDeptCcId('');
    setDeptActive(true);
    setDeptModal(true);
  };

  const openEditDept = (dept: DeptRow) => {
    setEditingDeptId(dept.id);
    setDeptCode(dept.code);
    setDeptName(dept.name);
    setDeptKm(dept.nameKm ?? '');
    setDeptDesc(dept.description ?? '');
    setDeptParentId(dept.parentDepartmentId ?? '');
    setDeptManagerId(dept.managerEmployeeId ?? '');
    setDeptCcId(dept.costCenterId ?? '');
    setDeptActive(dept.isActive);
    setDeptModal(true);
  };

  const saveDeptMut = useMutation({
    mutationFn: () => {
      const payload = {
        code: deptCode.trim(),
        name: deptName.trim(),
        nameKm: deptKm.trim() || null,
        description: deptDesc.trim() || null,
        parentDepartmentId: deptParentId || null,
        managerEmployeeId: deptManagerId || null,
        costCenterId: deptCcId || null,
        isActive: deptActive,
      };
      return editingDeptId
        ? api(`/hr-org/departments/${editingDeptId}`, { method: 'PATCH', body: payload })
        : api('/hr-org/departments', { method: 'POST', body: payload });
    },
    onSuccess: () => {
      toast.success(editingDeptId ? 'Department updated' : 'Department created');
      setDeptModal(false);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const archiveDeptMut = useMutation({
    mutationFn: (id: string) => api(`/hr-org/departments/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.info('Department archived');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const reassignArchiveMut = useMutation({
    mutationFn: () =>
      api(`/hr-org/departments/${reassignDept!.id}/reassign-and-archive`, {
        method: 'POST',
        body: { targetDepartmentId: reassignTargetId },
      }),
    onSuccess: () => {
      toast.success('Employees reassigned & department archived');
      setReassignDept(null);
      setReassignTargetId('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const openCreatePos = () => {
    setEditingPosId(null);
    setPosCode('');
    setPosTitle('');
    setPosKm('');
    setPosDesc('');
    setPosGradeId('');
    setPosReportsToId('');
    setPosAllowedDepts([]);
    setPosActive(true);
    setPosModal(true);
  };

  const openEditPos = (p: PosRow) => {
    setEditingPosId(p.id);
    setPosCode(p.code);
    setPosTitle(p.title);
    setPosKm(p.titleKm ?? '');
    setPosDesc(p.description ?? '');
    setPosGradeId(p.salaryGradeId ?? '');
    setPosReportsToId(p.reportsToPositionId ?? '');
    setPosAllowedDepts(p.allowedDepartmentIds ?? []);
    setPosActive(p.isActive);
    setPosModal(true);
  };

  const savePosMut = useMutation({
    mutationFn: () => {
      const payload = {
        code: posCode.trim(),
        title: posTitle.trim(),
        titleKm: posKm.trim() || null,
        description: posDesc.trim() || null,
        salaryGradeId: posGradeId || null,
        reportsToPositionId: posReportsToId || null,
        allowedDepartmentIds: posAllowedDepts,
        isActive: posActive,
      };
      return editingPosId
        ? api(`/hr-org/positions/${editingPosId}`, { method: 'PATCH', body: payload })
        : api('/hr-org/positions', { method: 'POST', body: payload });
    },
    onSuccess: () => {
      toast.success(editingPosId ? 'Position updated' : 'Position created');
      setPosModal(false);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createGradeMut = useMutation({
    mutationFn: () =>
      api('/hr-org/salary-grades', {
        method: 'POST',
        body: { code: gCode.trim(), name: gName.trim(), minSalaryUsd: Number(gMin) || 0, maxSalaryUsd: Number(gMax) || 0 },
      }),
    onSuccess: () => {
      toast.success('Salary grade created');
      setGradeModal(false);
      setGCode('');
      setGName('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createSchedMut = useMutation({
    mutationFn: () =>
      api('/hr-org/work-schedules', {
        method: 'POST',
        body: {
          code: sCode.trim(),
          name: sName.trim(),
          workingDaysPerMonth: Number(sDays) || 26,
          workingHoursPerDay: Number(sHours) || 8,
          overtimeNormalRate: Number(sOtNormal) || 1.5,
          overtimeHolidayRate: Number(sOtHoliday) || 2.0,
        },
      }),
    onSuccess: () => {
      toast.success('Work schedule created');
      setSchedModal(false);
      setSCode('');
      setSName('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createLeavePolicyMut = useMutation({
    mutationFn: () =>
      api('/hr-org/leave-policies', {
        method: 'POST',
        body: {
          code: lpCode.trim(),
          name: lpName.trim(),
          leaveType: lpType,
          annualEntitlementDays: Number(lpDays) || 18,
          carryOverMaxDays: Number(lpCarry) || 0,
          isPaid: lpPaid,
        },
      }),
    onSuccess: () => {
      toast.success('Leave policy created');
      setLeaveModal(false);
      setLpCode('');
      setLpName('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createCcMut = useMutation({
    mutationFn: () =>
      api('/hr-org/cost-centers', {
        method: 'POST',
        body: { code: ccCode.trim(), name: ccName.trim(), nameKm: ccNameKm.trim() || null, glAccountCode: ccGl.trim() || '6100' },
      }),
    onSuccess: () => {
      toast.success('Cost center created');
      setCcModal(false);
      setCcCode('');
      setCcName('');
      setCcNameKm('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const migrateLegacyMut = useMutation({
    mutationFn: () => api<{ linkedDepts: number; linkedPositions: number }>('/hr-org/migrate-legacy', { method: 'POST' }),
    onSuccess: (res) => {
      toast.success(`Synced legacy employees (${res.linkedDepts} depts, ${res.linkedPositions} positions linked)`);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const d = q.data;
  const deptNameById = useMemo(() => new Map((d?.departments ?? []).map((x) => [x.id, `${x.code} — ${x.name}`])), [d?.departments]);

  const filteredDepts = useMemo(() => {
    const s = search.trim().toLowerCase();
    const list = (d?.departments ?? []).filter((x) => {
      if (deptStatusFilter === 'ACTIVE' && !x.isActive) return false;
      if (deptStatusFilter === 'INACTIVE' && x.isActive) return false;
      return !s || `${x.code} ${x.name} ${x.nameKm ?? ''} ${x.managerName ?? ''}`.toLowerCase().includes(s);
    });
    return [...list].sort((a, b) => {
      if (deptSort === 'employees') return b.activeEmployeeCount - a.activeEmployeeCount;
      if (deptSort === 'name') return a.name.localeCompare(b.name);
      return a.code.localeCompare(b.code);
    });
  }, [d?.departments, search, deptStatusFilter, deptSort]);

  const filteredPositions = useMemo(() => {
    const s = posSearch.trim().toLowerCase();
    return (d?.positions ?? []).filter(
      (p) => !s || `${p.code} ${p.title} ${p.titleKm ?? ''} ${p.salaryGrade?.code ?? ''}`.toLowerCase().includes(s),
    );
  }, [d?.positions, posSearch]);

  const tabs: { id: HrSection; label: string; icon: string }[] = [
    { id: 'overview', label: km ? 'ទិដ្ឋភាពអង្គភាព' : 'Organization Overview', icon: 'account_tree' },
    { id: 'departments', label: km ? 'ផ្នែក' : 'Departments', icon: 'corporate_fare' },
    { id: 'positions', label: km ? 'តួនាទី' : 'Positions', icon: 'work' },
    { id: 'categories', label: km ? 'ប្រភេទបុគ្គលិក' : 'Employee Categories', icon: 'badge' },
    { id: 'grades', label: km ? 'កម្រិតប្រាក់ខែ' : 'Salary Grades', icon: 'stairs' },
    { id: 'schedules', label: km ? 'ម៉ោងការងារ' : 'Work Schedules', icon: 'calendar_month' },
    { id: 'leave-policies', label: km ? 'គោលការណ៍ច្បាប់ឈប់' : 'Leave Policies', icon: 'event_available' },
    { id: 'reporting-lines', label: km ? 'រចនាសម្ព័ន្ធ & អ្នកគ្រប់គ្រង' : 'Reporting Lines', icon: 'hub' },
    { id: 'cost-centers', label: km ? 'មជ្ឈមណ្ឌលចំណាយ' : 'Cost Centers', icon: 'account_balance_wallet' },
  ];

  const toggleAllowedDept = (deptId: string) =>
    setPosAllowedDepts((prev) => (prev.includes(deptId) ? prev.filter((id) => id !== deptId) : [...prev, deptId]));

  return (
    <UserShell breadcrumb={km ? 'ការកំណត់រចនាសម្ព័ន្ធធនធានមនុស្ស' : 'HR Organization & Master Data'}>
      <div className={cx('space-y-6', km && 'font-khmer')}>
        <AdminHero
          icon="account_tree"
          title={km ? 'ការកំណត់រចនាសម្ព័ន្ធអង្គភាព និងធនធានមនុស្ស' : 'HR Organization & Master Data'}
          badge={<span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-semibold text-white/90">Departments · Positions · Grades · Policies · Org Chart</span>}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {d?.canManage && (
                <button
                  type="button"
                  onClick={() => migrateLegacyMut.mutate()}
                  className="inline-flex h-10 items-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700"
                >
                  <Icon name="sync" className="text-[18px]" /> {km ? 'ភ្ជាប់បុគ្គលិកចាស់' : 'Sync Legacy Staff'}
                </button>
              )}
              <Link to="/app/payroll/employees" className="inline-flex h-10 items-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700">
                <Icon name="groups" className="text-[18px]" /> {km ? 'បញ្ជីបុគ្គលិក' : 'Employee Directory'} →
              </Link>
            </div>
          }
          stats={
            d
              ? [
                  { icon: 'corporate_fare', label: km ? 'ផ្នែកសកម្ម' : 'Departments', value: fmtInt(d.departments.filter((x) => x.isActive).length) },
                  { icon: 'work', label: km ? 'តួនាទីសកម្ម' : 'Positions', value: fmtInt(d.positions.filter((x) => x.isActive).length) },
                  { icon: 'stairs', label: km ? 'កម្រិតប្រាក់ខែ' : 'Salary Grades', value: fmtInt(d.salaryGrades.length) },
                  { icon: 'swap_horiz', label: km ? 'ផ្ទេរ / ឡើងតួនាទី' : 'Transfers / Promos', value: fmtInt(d.reports.totalTransfersAndPromotions) },
                ]
              : undefined
          }
        />

        <div className="flex flex-wrap gap-1.5 rounded-2xl bg-white p-1.5 shadow-sm ring-1 ring-slate-200/70">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => navigate(t.id === 'overview' ? '/app/hr-config' : `/app/hr-config/${t.id}`)}
              className={cx(
                'inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition',
                section === t.id ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100',
              )}
            >
              <Icon name={t.icon} className="text-[15px]" />
              {t.label}
            </button>
          ))}
        </div>

        {q.isLoading || !d ? (
          <Skeleton className="h-60 w-full rounded-3xl" />
        ) : (
          <>
            {/* ═══════════════ OVERVIEW & AUTOMATIC HR REPORTS ═══════════════ */}
            {section === 'overview' && (
              <div className="space-y-6">
                <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                  <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                    <h2 className="mb-4 text-base font-bold text-slate-900">{km ? 'ចំនួនបុគ្គលិក និងចំណាយប្រាក់ខែតាមផ្នែក' : 'Headcount & Payroll Cost by Department'}</h2>
                    <div className="space-y-2.5 text-xs">
                      {d.reports.byDepartment.length === 0 ? (
                        <p className="text-slate-500">Add employees to view departmental headcount and payroll distribution.</p>
                      ) : (
                        d.reports.byDepartment.map((r) => (
                          <div key={r.department} className="flex items-center justify-between rounded-2xl bg-slate-50 px-4 py-3">
                            <div>
                              <div className="font-bold text-slate-900">{r.department}</div>
                              <div className="text-[11px] text-slate-500">{r.headcount} active employee(s)</div>
                            </div>
                            <div className="text-right font-mono">
                              <div className="font-bold text-indigo-700">{usd(r.monthlyBaseUsd)} / mo</div>
                              {r.historicalPayrollUsd > 0 && <div className="text-[10px] text-emerald-700">Posted GL: {usd(r.historicalPayrollUsd)}</div>}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>

                  <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                    <h2 className="mb-4 text-base font-bold text-slate-900">{km ? 'ប្រវត្តិជ្រើសរើស ផ្ទេរ និងឡើងតួនាទី' : 'Recent Hires, Transfers & Promotions'}</h2>
                    {d.recentAssignments.length === 0 ? (
                      <EmptyState icon="swap_horiz" title="No assignment history yet" description="Hiring, transferring, or promoting employees automatically builds an immutable effective-dated audit trail." />
                    ) : (
                      <div className="space-y-2 text-xs">
                        {d.recentAssignments.slice(0, 8).map((a) => (
                          <div key={a.id} className="flex items-center justify-between rounded-2xl border border-slate-100 px-3.5 py-2.5">
                            <div>
                              <div className="font-bold text-slate-900">
                                {a.employee.employeeCode} — {a.employee.firstName} {a.employee.lastName}
                              </div>
                              <div className="text-[11px] text-slate-500">
                                {a.departmentName} • {a.positionTitle} • {usd(a.baseSalaryUsd)}
                              </div>
                            </div>
                            <div className="text-right">
                              <StatusPill status={a.changeType} />
                              <div className="mt-0.5 font-mono text-[10px] text-slate-400">{fmtDateTime(a.effectiveDate)}</div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
                  <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                    <h3 className="mb-3 text-sm font-bold text-slate-900">{km ? 'បុគ្គលិកតាមតួនាទី' : 'Employees by Position'}</h3>
                    <div className="space-y-2 text-xs">
                      {d.reports.byPosition.length === 0 ? (
                        <p className="text-slate-400">No position data yet.</p>
                      ) : (
                        d.reports.byPosition.map((p) => (
                          <div key={p.position} className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2">
                            <span className="font-semibold text-slate-800">{p.position}</span>
                            <span className="font-mono text-indigo-700">
                              {p.headcount} · {usd(p.monthlyBaseUsd)}
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  </div>

                  <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                    <h3 className="mb-3 text-sm font-bold text-slate-900">{km ? 'ចំណាយប្រាក់ខែតាមសាខា' : 'Payroll Cost by Branch'}</h3>
                    <div className="space-y-2 text-xs">
                      {(d.reports.byBranch ?? []).length === 0 ? (
                        <p className="text-slate-400">No branch data yet.</p>
                      ) : (
                        d.reports.byBranch.map((b) => (
                          <div key={b.branch} className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2">
                            <span className="font-semibold text-slate-800">{b.branch}</span>
                            <span className="font-mono text-emerald-700">
                              {b.headcount} staff · {usd(b.monthlyBaseUsd)}
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  </div>

                  <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                    <h3 className="mb-3 text-sm font-bold text-slate-900">{km ? 'ការបែងចែកកម្រិតប្រាក់ខែ & និន្នាការ' : 'Salary Grade Distribution & Headcount'}</h3>
                    <div className="space-y-2 text-xs">
                      {(d.reports.bySalaryGrade ?? []).map((g) => (
                        <div key={g.code} className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2">
                          <div>
                            <span className="font-mono font-bold text-indigo-700">{g.code}</span>{' '}
                            <span className="text-slate-700">{g.name}</span>
                          </div>
                          <span className="font-mono text-slate-700">
                            {g.headcount} · avg {usd(g.avgSalaryUsd)}
                          </span>
                        </div>
                      ))}
                      {(d.reports.headcountTrends ?? []).length > 0 && (
                        <div className="mt-3 border-t border-slate-100 pt-2.5">
                          <div className="mb-1.5 text-[10px] font-bold uppercase text-slate-400">Headcount Trend (Monthly)</div>
                          <div className="flex flex-wrap gap-1.5">
                            {d.reports.headcountTrends.slice(-6).map((t) => (
                              <span key={t.month} className="rounded-lg bg-indigo-50 px-2 py-1 font-mono text-[10px] font-bold text-indigo-800">
                                {t.month}: {t.cumulativeHeadcount} (+{t.newHires})
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ═══════════════ DEPARTMENTS ═══════════════ */}
            {section === 'departments' && (
              <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-bold text-slate-900">{km ? 'ការគ្រប់គ្រងផ្នែក' : 'Departments'}</h2>
                    <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search code, name, manager…" className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs" />
                    <select value={deptStatusFilter} onChange={(e) => setDeptStatusFilter(e.target.value as 'ALL' | 'ACTIVE' | 'INACTIVE')} className="rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs">
                      <option value="ALL">All Status</option>
                      <option value="ACTIVE">Active Only</option>
                      <option value="INACTIVE">Archived</option>
                    </select>
                    <select value={deptSort} onChange={(e) => setDeptSort(e.target.value as 'code' | 'name' | 'employees')} className="rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs">
                      <option value="code">Sort: Code</option>
                      <option value="name">Sort: Name</option>
                      <option value="employees">Sort: Headcount</option>
                    </select>
                  </div>
                  {d.canManage && (
                    <button type="button" onClick={openCreateDept} className="rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700">
                      + Add Department
                    </button>
                  )}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-100 text-[11px] uppercase text-slate-400">
                        <th className="py-2">Code</th>
                        <th className="py-2">Department (EN / ខ្មែរ)</th>
                        <th className="py-2">Parent / Manager</th>
                        <th className="py-2">Cost Center</th>
                        <th className="py-2 text-right">Employees</th>
                        <th className="py-2 text-center">Status</th>
                        {d.canManage && <th className="py-2 text-right">Actions</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredDepts.map((dept) => (
                        <tr key={dept.id} className="hover:bg-slate-50">
                          <td className="py-2.5 font-mono font-bold text-indigo-700">{dept.code}</td>
                          <td className="py-2.5">
                            <div className="font-semibold text-slate-900">{dept.name}</div>
                            {dept.nameKm && <div className="text-[11px] text-slate-500">{dept.nameKm}</div>}
                          </td>
                          <td className="py-2.5 text-[11px] text-slate-600">
                            {dept.parentDepartmentName && <div>Parent: {dept.parentDepartmentName}</div>}
                            {dept.managerName ? <div className="font-semibold text-slate-800">Mgr: {dept.managerName}</div> : !dept.parentDepartmentName && '—'}
                          </td>
                          <td className="py-2.5 font-mono text-slate-600">{dept.costCenter ? `${dept.costCenter.code}` : '—'}</td>
                          <td className="py-2.5 text-right font-mono font-bold">{dept.activeEmployeeCount}</td>
                          <td className="py-2.5 text-center"><StatusPill status={dept.isActive ? 'ACTIVE' : 'INACTIVE'} /></td>
                          {d.canManage && (
                            <td className="py-2.5 text-right space-x-1.5 whitespace-nowrap">
                              <button type="button" onClick={() => openEditDept(dept)} className="rounded-lg bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100">
                                Edit
                              </button>
                              {dept.isActive && dept.activeEmployeeCount > 0 ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setReassignDept(dept);
                                    const firstOther = d.departments.find((x) => x.isActive && x.id !== dept.id);
                                    setReassignTargetId(firstOther?.id ?? '');
                                  }}
                                  className="rounded-lg bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-800 hover:bg-amber-100"
                                >
                                  Reassign &amp; Archive
                                </button>
                              ) : dept.isActive ? (
                                <button type="button" onClick={() => archiveDeptMut.mutate(dept.id)} className="rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-rose-50 hover:text-rose-700">
                                  Archive
                                </button>
                              ) : null}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* ═══════════════ POSITIONS ═══════════════ */}
            {section === 'positions' && (
              <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <h2 className="text-base font-bold text-slate-900">Job Positions &amp; Salary Bands</h2>
                    <input value={posSearch} onChange={(e) => setPosSearch(e.target.value)} placeholder="Search code, title, grade…" className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs" />
                  </div>
                  {d.canManage && (
                    <button type="button" onClick={openCreatePos} className="rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700">
                      + Add Position
                    </button>
                  )}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-100 text-[11px] uppercase text-slate-400">
                        <th className="py-2">Code</th>
                        <th className="py-2">Job Title (EN / ខ្មែរ)</th>
                        <th className="py-2">Salary Grade Band</th>
                        <th className="py-2">Allowed Departments / Reports To</th>
                        <th className="py-2 text-right">Employees</th>
                        <th className="py-2 text-center">Status</th>
                        {d.canManage && <th className="py-2 text-right">Action</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredPositions.map((p) => (
                        <tr key={p.id} className="hover:bg-slate-50">
                          <td className="py-2.5 font-mono font-bold text-indigo-700">{p.code}</td>
                          <td className="py-2.5">
                            <div className="font-semibold text-slate-900">{p.title}</div>
                            {p.titleKm && <div className="text-[11px] text-slate-500">{p.titleKm}</div>}
                          </td>
                          <td className="py-2.5 font-mono text-slate-600">
                            {p.salaryGrade ? `${p.salaryGrade.code}: ${usd(p.salaryGrade.minSalaryUsd)} – ${usd(p.salaryGrade.maxSalaryUsd)}` : 'Open Band'}
                          </td>
                          <td className="py-2.5 text-[11px] text-slate-600">
                            <div>
                              {p.allowedDepartmentIds.length > 0
                                ? p.allowedDepartmentIds.map((id) => deptNameById.get(id) ?? id).join(', ')
                                : 'All Departments'}
                            </div>
                            {p.reportsToPositionTitle && <div className="text-slate-400">Reports to: {p.reportsToPositionTitle}</div>}
                          </td>
                          <td className="py-2.5 text-right font-mono font-bold">{p.activeEmployeeCount}</td>
                          <td className="py-2.5 text-center"><StatusPill status={p.isActive ? 'ACTIVE' : 'INACTIVE'} /></td>
                          {d.canManage && (
                            <td className="py-2.5 text-right">
                              <button type="button" onClick={() => openEditPos(p)} className="rounded-lg bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100">
                                Edit
                              </button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* ═══════════════ EMPLOYEE CATEGORIES ═══════════════ */}
            {section === 'categories' && (
              <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                <h2 className="mb-4 text-base font-bold text-slate-900">{km ? 'ប្រភេទបុគ្គលិក និងលក្ខខណ្ឌច្បាប់ការងារ' : 'Employment Categories & Statutory Eligibility'}</h2>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  {(d.employmentCategories ?? []).map((c) => (
                    <div key={c.code} className="rounded-2xl border border-slate-200 p-4 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-bold text-indigo-700">{c.code}</span>
                        <span className="rounded-full bg-indigo-50 px-2 py-0.5 font-mono text-[10px] font-bold text-indigo-700">{c.activeCount} staff</span>
                      </div>
                      <div className="mt-2 text-sm font-bold text-slate-900">{c.name}</div>
                      <div className="text-[11px] text-slate-500">{c.nameKm}</div>
                      <div className="mt-3 flex flex-wrap gap-1.5">
                        <span className={cx('rounded-full px-2 py-0.5 text-[10px] font-bold', c.nssfEligible ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500')}>
                          NSSF {c.nssfEligible ? 'Eligible' : 'Exempt'}
                        </span>
                        <span className={cx('rounded-full px-2 py-0.5 text-[10px] font-bold', c.tosEligible ? 'bg-sky-50 text-sky-700' : 'bg-slate-100 text-slate-500')}>
                          ToS {c.tosEligible ? 'Applicable' : 'Exempt'}
                        </span>
                      </div>
                      <div className="mt-3 border-t border-slate-100 pt-2 font-mono text-slate-700">Monthly Base: {usd(c.monthlyPayrollUsd)}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* ═══════════════ SALARY GRADES ═══════════════ */}
            {section === 'grades' && (
              <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                <div className="mb-4 flex items-center justify-between">
                  <h2 className="text-base font-bold text-slate-900">Salary Grades</h2>
                  {d.canManage && (
                    <button type="button" onClick={() => setGradeModal(true)} className="rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700">
                      + Add Salary Grade
                    </button>
                  )}
                </div>
                {d.salaryGrades.length === 0 ? (
                  <EmptyState icon="stairs" title="No salary grades defined yet" description="Create standardized salary bands (e.g. G1 Junior, G2 Senior, G3 Manager)." />
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    {d.salaryGrades.map((g) => (
                      <div key={g.id} className="rounded-2xl border border-slate-200 p-4 text-xs">
                        <div className="font-mono font-bold text-indigo-700">{g.code}</div>
                        <div className="mt-1 text-sm font-bold text-slate-900">{g.name}</div>
                        <div className="mt-2 font-mono text-emerald-700">
                          {usd(g.minSalaryUsd)} – {usd(g.maxSalaryUsd)}
                        </div>
                        <div className="mt-1 text-[10px] text-slate-400">Midpoint: {usd(g.midSalaryUsd)}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* ═══════════════ WORK SCHEDULES ═══════════════ */}
            {section === 'schedules' && (
              <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                <div className="mb-4 flex items-center justify-between">
                  <h2 className="text-base font-bold text-slate-900">Work Schedules &amp; Overtime Multipliers</h2>
                  {d.canManage && (
                    <button type="button" onClick={() => setSchedModal(true)} className="rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700">
                      + Add Work Schedule
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {d.workSchedules.map((s) => (
                    <div key={s.id} className="rounded-2xl border border-slate-200 p-4 text-xs">
                      <div className="font-mono font-bold text-indigo-700">{s.code}</div>
                      <div className="mt-1 text-sm font-bold text-slate-900">{s.name}</div>
                      <div className="mt-2 text-slate-600">
                        {s.workingDaysPerMonth} days/mo • {s.workingHoursPerDay}h/day • Normal OT {s.overtimeNormalRate}× • Holiday OT {s.overtimeHolidayRate}×
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* ═══════════════ LEAVE POLICIES ═══════════════ */}
            {section === 'leave-policies' && (
              <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                <div className="mb-4 flex items-center justify-between">
                  <h2 className="text-base font-bold text-slate-900">Leave Policies (Cambodia Labour Law Aligned)</h2>
                  {d.canManage && (
                    <button type="button" onClick={() => setLeaveModal(true)} className="rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700">
                      + Add Leave Policy
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  {d.leavePolicies.map((lp) => (
                    <div key={lp.id} className="rounded-2xl border border-slate-200 p-4 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-bold text-indigo-700">{lp.code}</span>
                        <span className={cx('rounded-full px-2 py-0.5 text-[10px] font-bold', lp.isPaid ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700')}>
                          {lp.isPaid ? 'PAID' : 'UNPAID'}
                        </span>
                      </div>
                      <div className="mt-2 text-sm font-bold text-slate-900">{lp.name}</div>
                      <div className="mt-1 text-slate-600">
                        {lp.annualEntitlementDays} days/yr • Carry-over max: {lp.carryOverMaxDays}d
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* ═══════════════ REPORTING LINES & ORG CHART ═══════════════ */}
            {section === 'reporting-lines' && (
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                  <h2 className="mb-4 text-base font-bold text-slate-900">{km ? 'រចនាសម្ព័ន្ធផ្នែក (Department Org Chart)' : 'Department Organization Chart'}</h2>
                  <div className="space-y-3 text-xs">
                    {d.departments
                      .filter((dept) => dept.isActive && !dept.parentDepartmentId)
                      .map((root) => {
                        const children = d.departments.filter((c) => c.isActive && c.parentDepartmentId === root.id);
                        return (
                          <div key={root.id} className="rounded-2xl border border-indigo-100 bg-indigo-50/40 p-4">
                            <div className="flex items-center justify-between">
                              <div>
                                <span className="font-mono font-bold text-indigo-700">{root.code}</span>{' '}
                                <span className="text-sm font-bold text-slate-900">{root.name}</span>
                                {root.managerName && <div className="mt-0.5 text-[11px] text-slate-600">Lead: {root.managerName}</div>}
                              </div>
                              <span className="rounded-full bg-white px-2.5 py-0.5 font-mono text-[11px] font-bold text-indigo-700 ring-1 ring-indigo-100">
                                {root.activeEmployeeCount} staff
                              </span>
                            </div>
                            {children.length > 0 && (
                              <div className="mt-3 space-y-2 border-l-2 border-indigo-200 pl-4">
                                {children.map((ch) => (
                                  <div key={ch.id} className="flex items-center justify-between rounded-xl bg-white px-3 py-2 ring-1 ring-slate-100">
                                    <div>
                                      <span className="font-mono font-bold text-slate-700">{ch.code}</span> {ch.name}
                                      {ch.managerName && <div className="text-[10px] text-slate-500">Lead: {ch.managerName}</div>}
                                    </div>
                                    <span className="font-mono text-[11px] font-semibold text-slate-600">{ch.activeEmployeeCount} staff</span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                  </div>
                </div>

                <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                  <h2 className="mb-4 text-base font-bold text-slate-900">{km ? 'ខ្សែរបាយការណ៍បុគ្គលិក' : 'Employee Reporting Lines'}</h2>
                  {(d.reportingLines ?? []).length === 0 ? (
                    <EmptyState icon="hub" title="No reporting managers assigned yet" description="Assign a Reporting Manager to employees in the Employee Directory to visualize reporting lines." />
                  ) : (
                    <div className="space-y-2 text-xs">
                      {d.reportingLines.map((rl) => (
                        <div key={rl.employeeId} className="flex items-center justify-between rounded-2xl border border-slate-100 px-3.5 py-2.5">
                          <div>
                            <div className="font-bold text-slate-900">
                              {rl.employeeCode} — {rl.employeeName}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {rl.department} • {rl.position}
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="text-[10px] uppercase text-slate-400">Reports To</div>
                            <div className="font-semibold text-indigo-700">{rl.managerName}</div>
                            <div className="text-[10px] text-slate-500">{rl.managerPosition}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ═══════════════ COST CENTERS ═══════════════ */}
            {section === 'cost-centers' && (
              <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
                <div className="mb-4 flex items-center justify-between">
                  <h2 className="text-base font-bold text-slate-900">Accounting Cost Centers</h2>
                  {d.canManage && (
                    <button type="button" onClick={() => setCcModal(true)} className="rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700">
                      + Add Cost Center
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  {d.costCenters.map((cc) => (
                    <div key={cc.id} className="rounded-2xl border border-slate-200 p-4 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-bold text-indigo-700">{cc.code}</span>
                        <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[10px] text-slate-600">GL {cc.glAccountCode ?? '6100'}</span>
                      </div>
                      <div className="mt-2 text-sm font-bold text-slate-900">{cc.name}</div>
                      {cc.nameKm && <div className="text-slate-500">{cc.nameKm}</div>}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Add / Edit Department Modal */}
      <Modal open={deptModal} onClose={() => setDeptModal(false)} title={editingDeptId ? 'Edit Department' : 'Add Department'}>
        <form className="space-y-3 text-xs" onSubmit={(e) => (e.preventDefault(), saveDeptMut.mutate())}>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold">Code *</span>
              <input required value={deptCode} onChange={(e) => setDeptCode(e.target.value)} placeholder="ENG" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
            </label>
            <label className="block">
              <span className="font-semibold">Name (English) *</span>
              <input required value={deptName} onChange={(e) => setDeptName(e.target.value)} placeholder="Engineering" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
            </label>
          </div>
          <label className="block">
            <span className="font-semibold">Name (Khmer)</span>
            <input value={deptKm} onChange={(e) => setDeptKm(e.target.value)} placeholder="ផ្នែកវិស្វកម្ម" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
          </label>
          <label className="block">
            <span className="font-semibold">Description</span>
            <input value={deptDesc} onChange={(e) => setDeptDesc(e.target.value)} placeholder="Optional scope or notes" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold">Parent Department</span>
              <select value={deptParentId} onChange={(e) => setDeptParentId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                <option value="">Top-Level Department</option>
                {(d?.departments ?? [])
                  .filter((x) => x.isActive && x.id !== editingDeptId)
                  .map((x) => (
                    <option key={x.id} value={x.id}>{x.code} — {x.name}</option>
                  ))}
              </select>
            </label>
            <label className="block">
              <span className="font-semibold">Department Manager</span>
              <select value={deptManagerId} onChange={(e) => setDeptManagerId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                <option value="">None</option>
                {(d?.managers ?? []).map((m) => (
                  <option key={m.id} value={m.id}>{m.employeeCode} — {m.name}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold">Cost Center</span>
              <select value={deptCcId} onChange={(e) => setDeptCcId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                <option value="">None</option>
                {(d?.costCenters ?? []).map((cc) => (
                  <option key={cc.id} value={cc.id}>{cc.code} — {cc.name}</option>
                ))}
              </select>
            </label>
            {editingDeptId && (
              <label className="flex items-center gap-2 pt-5">
                <input type="checkbox" checked={deptActive} onChange={(e) => setDeptActive(e.target.checked)} />
                <span className="font-semibold">Active Department</span>
              </label>
            )}
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setDeptModal(false)} className="rounded-xl px-4 py-2 font-semibold text-slate-600">Cancel</button>
            <button type="submit" disabled={saveDeptMut.isPending} className="rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white">Save Department</button>
          </div>
        </form>
      </Modal>

      {/* Reassign & Archive Department Modal */}
      <Modal open={!!reassignDept} onClose={() => setReassignDept(null)} title="Reassign Employees & Archive Department">
        {reassignDept && (
          <form className="space-y-3 text-xs" onSubmit={(e) => (e.preventDefault(), reassignArchiveMut.mutate())}>
            <p className="text-slate-600">
              <strong>{reassignDept.name}</strong> has <strong>{reassignDept.activeEmployeeCount}</strong> active employee(s). Select a target department to move them (historical payroll records remain untouched) before archiving.
            </p>
            <label className="block">
              <span className="font-semibold">Target Active Department *</span>
              <select required value={reassignTargetId} onChange={(e) => setReassignTargetId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                <option value="">Choose target department…</option>
                {(d?.departments ?? [])
                  .filter((x) => x.isActive && x.id !== reassignDept.id)
                  .map((x) => (
                    <option key={x.id} value={x.id}>{x.code} — {x.name}</option>
                  ))}
              </select>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setReassignDept(null)} className="rounded-xl px-4 py-2 font-semibold text-slate-600">Cancel</button>
              <button type="submit" disabled={!reassignTargetId || reassignArchiveMut.isPending} className="rounded-xl bg-amber-600 px-4 py-2 font-semibold text-white">Reassign &amp; Archive</button>
            </div>
          </form>
        )}
      </Modal>

      {/* Add / Edit Position Modal */}
      <Modal open={posModal} onClose={() => setPosModal(false)} title={editingPosId ? 'Edit Job Position' : 'Add Job Position'}>
        <form className="space-y-3 text-xs" onSubmit={(e) => (e.preventDefault(), savePosMut.mutate())}>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold">Code *</span>
              <input required value={posCode} onChange={(e) => setPosCode(e.target.value)} placeholder="SR_DEV" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
            </label>
            <label className="block">
              <span className="font-semibold">Title (English) *</span>
              <input required value={posTitle} onChange={(e) => setPosTitle(e.target.value)} placeholder="Senior Developer" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
            </label>
          </div>
          <label className="block">
            <span className="font-semibold">Title (Khmer)</span>
            <input value={posKm} onChange={(e) => setPosKm(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold">Salary Grade</span>
              <select value={posGradeId} onChange={(e) => setPosGradeId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                <option value="">Open Band</option>
                {(d?.salaryGrades ?? []).map((g) => (
                  <option key={g.id} value={g.id}>{g.code} — {g.name} ({usd(g.minSalaryUsd)}–{usd(g.maxSalaryUsd)})</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="font-semibold">Reports To Position</span>
              <select value={posReportsToId} onChange={(e) => setPosReportsToId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                <option value="">None / Executive</option>
                {(d?.positions ?? [])
                  .filter((p) => p.isActive && p.id !== editingPosId)
                  .map((p) => (
                    <option key={p.id} value={p.id}>{p.code} — {p.title}</option>
                  ))}
              </select>
            </label>
          </div>
          <div>
            <div className="font-semibold text-slate-700">Allowed Departments (leave empty to allow all)</div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {(d?.departments ?? [])
                .filter((x) => x.isActive)
                .map((x) => {
                  const active = posAllowedDepts.includes(x.id);
                  return (
                    <button
                      key={x.id}
                      type="button"
                      onClick={() => toggleAllowedDept(x.id)}
                      className={cx(
                        'rounded-full px-2.5 py-1 text-[11px] font-semibold transition',
                        active ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200',
                      )}
                    >
                      {x.code} · {x.name}
                    </button>
                  );
                })}
            </div>
          </div>
          {editingPosId && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={posActive} onChange={(e) => setPosActive(e.target.checked)} />
              <span className="font-semibold">Active Position</span>
            </label>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setPosModal(false)} className="rounded-xl px-4 py-2 font-semibold text-slate-600">Cancel</button>
            <button type="submit" disabled={savePosMut.isPending} className="rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white">Save Position</button>
          </div>
        </form>
      </Modal>

      {/* Add Salary Grade Modal */}
      <Modal open={gradeModal} onClose={() => setGradeModal(false)} title="Add Salary Grade">
        <form className="space-y-3 text-xs" onSubmit={(e) => (e.preventDefault(), createGradeMut.mutate())}>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold">Code *</span>
              <input required value={gCode} onChange={(e) => setGCode(e.target.value)} placeholder="G3" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
            </label>
            <label className="block">
              <span className="font-semibold">Grade Name *</span>
              <input required value={gName} onChange={(e) => setGName(e.target.value)} placeholder="Senior Specialist" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold">Min Salary (USD)</span>
              <input type="number" required value={gMin} onChange={(e) => setGMin(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
            </label>
            <label className="block">
              <span className="font-semibold">Max Salary (USD)</span>
              <input type="number" required value={gMax} onChange={(e) => setGMax(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
            </label>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setGradeModal(false)} className="rounded-xl px-4 py-2 font-semibold text-slate-600">Cancel</button>
            <button type="submit" disabled={createGradeMut.isPending} className="rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white">Save Grade</button>
          </div>
        </form>
      </Modal>

      {/* Add Work Schedule Modal */}
      <Modal open={schedModal} onClose={() => setSchedModal(false)} title="Add Work Schedule">
        <form className="space-y-3 text-xs" onSubmit={(e) => (e.preventDefault(), createSchedMut.mutate())}>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold">Code *</span>
              <input required value={sCode} onChange={(e) => setSCode(e.target.value)} placeholder="MON-FRI-22" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
            </label>
            <label className="block">
              <span className="font-semibold">Name *</span>
              <input required value={sName} onChange={(e) => setSName(e.target.value)} placeholder="Office 5-Day Week" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold">Working Days / Month</span>
              <input type="number" required value={sDays} onChange={(e) => setSDays(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
            </label>
            <label className="block">
              <span className="font-semibold">Hours / Day</span>
              <input type="number" step="0.5" required value={sHours} onChange={(e) => setSHours(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold">Normal OT Rate (×)</span>
              <input type="number" step="0.1" required value={sOtNormal} onChange={(e) => setSOtNormal(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
            </label>
            <label className="block">
              <span className="font-semibold">Holiday OT Rate (×)</span>
              <input type="number" step="0.1" required value={sOtHoliday} onChange={(e) => setSOtHoliday(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
            </label>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setSchedModal(false)} className="rounded-xl px-4 py-2 font-semibold text-slate-600">Cancel</button>
            <button type="submit" disabled={createSchedMut.isPending} className="rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white">Save Schedule</button>
          </div>
        </form>
      </Modal>

      {/* Add Leave Policy Modal */}
      <Modal open={leaveModal} onClose={() => setLeaveModal(false)} title="Add Leave Policy">
        <form className="space-y-3 text-xs" onSubmit={(e) => (e.preventDefault(), createLeavePolicyMut.mutate())}>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold">Code *</span>
              <input required value={lpCode} onChange={(e) => setLpCode(e.target.value)} placeholder="ML-90" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
            </label>
            <label className="block">
              <span className="font-semibold">Leave Type</span>
              <select value={lpType} onChange={(e) => setLpType(e.target.value as 'ANNUAL' | 'SICK' | 'SPECIAL' | 'MATERNITY' | 'UNPAID')} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                <option value="ANNUAL">Annual</option>
                <option value="SICK">Sick</option>
                <option value="SPECIAL">Special</option>
                <option value="MATERNITY">Maternity</option>
                <option value="UNPAID">Unpaid</option>
              </select>
            </label>
          </div>
          <label className="block">
            <span className="font-semibold">Policy Name *</span>
            <input required value={lpName} onChange={(e) => setLpName(e.target.value)} placeholder="Maternity Leave (90 Days)" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
          </label>
          <div className="grid grid-cols-3 gap-3">
            <label className="block">
              <span className="font-semibold">Days / Year</span>
              <input type="number" required value={lpDays} onChange={(e) => setLpDays(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
            </label>
            <label className="block">
              <span className="font-semibold">Max Carry-Over</span>
              <input type="number" required value={lpCarry} onChange={(e) => setLpCarry(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
            </label>
            <label className="flex items-center gap-2 pt-5">
              <input type="checkbox" checked={lpPaid} onChange={(e) => setLpPaid(e.target.checked)} />
              <span className="font-semibold">Paid Leave</span>
            </label>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setLeaveModal(false)} className="rounded-xl px-4 py-2 font-semibold text-slate-600">Cancel</button>
            <button type="submit" disabled={createLeavePolicyMut.isPending} className="rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white">Save Policy</button>
          </div>
        </form>
      </Modal>

      {/* Add Cost Center Modal */}
      <Modal open={ccModal} onClose={() => setCcModal(false)} title="Add Cost Center">
        <form className="space-y-3 text-xs" onSubmit={(e) => (e.preventDefault(), createCcMut.mutate())}>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold">Code *</span>
              <input required value={ccCode} onChange={(e) => setCcCode(e.target.value)} placeholder="CC-ENG" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
            </label>
            <label className="block">
              <span className="font-semibold">GL Account</span>
              <input value={ccGl} onChange={(e) => setCcGl(e.target.value)} placeholder="6100" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
            </label>
          </div>
          <label className="block">
            <span className="font-semibold">Name (English) *</span>
            <input required value={ccName} onChange={(e) => setCcName(e.target.value)} placeholder="Engineering Cost Center" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
          </label>
          <label className="block">
            <span className="font-semibold">Name (Khmer)</span>
            <input value={ccNameKm} onChange={(e) => setCcNameKm(e.target.value)} placeholder="មជ្ឈមណ្ឌលចំណាយវិស្វកម្ម" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setCcModal(false)} className="rounded-xl px-4 py-2 font-semibold text-slate-600">Cancel</button>
            <button type="submit" disabled={createCcMut.isPending} className="rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white">Save Cost Center</button>
          </div>
        </form>
      </Modal>
    </UserShell>
  );
}
