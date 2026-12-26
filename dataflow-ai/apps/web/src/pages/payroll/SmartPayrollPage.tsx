import { useMemo, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { EmptyState, Icon, Modal, Skeleton, StatusPill } from '@/components/ui';
import { DocumentStylePicker, useDocumentReportStyle } from '@/pages/documents/DocumentPreviewPaper';
import { api, downloadUrl, errorMessage } from '@/lib/api';
import { cx, fmtInt } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';

type PayrollSection =
  | 'overview'
  | 'employees'
  | 'attendance'
  | 'leave'
  | 'components'
  | 'runs'
  | 'approvals'
  | 'payments'
  | 'payslips'
  | 'tax-nssf'
  | 'analytics'
  | 'settings';

interface EmployeeRow {
  id: string;
  employeeCode: string;
  firstName: string;
  lastName: string;
  fullNameKm: string | null;
  email: string | null;
  phone: string | null;
  department: string;
  position: string;
  employmentType: string;
  payBasis: string;
  baseSalary: number;
  currency: string;
  hireDate: string;
  status: string;
  taxResidency: string;
  dependentsCount: number;
  hasSpouseRelief: boolean;
  paymentMethod: string;
  bankName: string | null;
  bankAccountLast4: string | null;
  hasNationalId: boolean;
  hasNssfNumber: boolean;
  annualLeaveBalance: number;
  sickLeaveBalance: number;
}

interface AttendanceRow {
  id: string;
  workDate: string;
  checkIn: string | null;
  checkOut: string | null;
  status: string;
  lateMinutes: number;
  overtimeHours: number;
  overtimeMultiplier: number;
  notes: string | null;
  employee: { id: string; employeeCode: string; firstName: string; lastName: string; department: string };
}

interface LeaveRow {
  id: string;
  leaveType: string;
  startDate: string;
  endDate: string;
  days: number;
  reason: string | null;
  status: string;
  approvedByName: string | null;
  employee: { id: string; employeeCode: string; firstName: string; lastName: string; annualLeaveBalance: number };
}

interface SalaryComponentRow {
  id: string;
  code: string;
  name: string;
  nameKm: string | null;
  category: string;
  isTaxable: boolean;
  isNssfContributory: boolean;
  isReimbursement: boolean;
  defaultAmount: number;
}

interface StatutoryRuleRow {
  id: string;
  versionCode: string;
  jurisdiction: string;
  effectiveFrom: string;
  legalSource: string;
  professionallyApproved: boolean;
  approvedByName: string | null;
  approvedAt: string | null;
  isActive: boolean;
}

interface PayrollRunItemRow {
  id: string;
  employeeId: string;
  baseSalaryUsd: number;
  proratedBaseUsd: number;
  allowancesUsd: number;
  overtimeUsd: number;
  bonusUsd: number;
  commissionUsd: number;
  grossSalaryUsd: number;
  unpaidLeaveDeductionUsd: number;
  taxOnSalaryUsd: number;
  taxOnSalaryKhr: number;
  employeeNssfUsd: number;
  employerNssfUsd: number;
  netSalaryUsd: number;
  paymentStatus: string;
  paidAmountUsd: number;
  paymentRef: string | null;
  employee: {
    id: string;
    employeeCode: string;
    firstName: string;
    lastName: string;
    fullNameKm: string | null;
    department: string;
    position: string;
    paymentMethod: string;
    bankName: string | null;
    bankAccountLast4: string | null;
  };
}

interface PayrollRunRow {
  id: string;
  runNumber: string;
  periodKey: string;
  payDate: string;
  exchangeRateKhr: number;
  status: string;
  postingStatus?: string;
  postingError?: string | null;
  paymentStatus?: string;
  paidTotalUsd?: number;
  totalGrossUsd: number;
  totalTaxUsd: number;
  totalEmployeeNssfUsd: number;
  totalEmployerNssfUsd: number;
  totalDeductionsUsd: number;
  totalNetUsd: number;
  preparedByName: string | null;
  reviewedByName: string | null;
  approvedByName: string | null;
  accrualJournalEntryId: string | null;
  accrualJournalNumber?: string | null;
  paymentJournalEntryId: string | null;
  paymentJournalNumber?: string | null;
  items: PayrollRunItemRow[];
}

const VALID_SECTIONS: PayrollSection[] = [
  'overview',
  'employees',
  'attendance',
  'leave',
  'components',
  'runs',
  'approvals',
  'payments',
  'payslips',
  'tax-nssf',
  'analytics',
  'settings',
];

const usd = (n: number) => `$${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const khr = (n: number) => `${Math.round(Number(n) || 0).toLocaleString('en-US')} ៛`;

export default function SmartPayrollPage() {
  const { section: rawSection } = useParams<{ section?: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();
  const { lang, setLang } = useI18n();
  const km = lang === 'km';
  const [docStyle, setDocStyle] = useDocumentReportStyle();

  const section: PayrollSection = VALID_SECTIONS.includes(rawSection as PayrollSection) ? (rawSection as PayrollSection) : 'overview';

  // Employee Modal
  const [empModal, setEmpModal] = useState(false);
  const [empFirst, setEmpFirst] = useState('');
  const [empLast, setEmpLast] = useState('');
  const [empKm, setEmpKm] = useState('');
  const [empEmail, setEmpEmail] = useState('');
  const [empPhone, setEmpPhone] = useState('');
  const [empDept, setEmpDept] = useState('Operations');
  const [empPos, setEmpPos] = useState('Staff');
  const [empDeptId, setEmpDeptId] = useState('');
  const [empPosId, setEmpPosId] = useState('');
  const [empBranchId, setEmpBranchId] = useState('');
  const [empManagerId, setEmpManagerId] = useState('');
  const [empGradeId, setEmpGradeId] = useState('');
  const [empCcId, setEmpCcId] = useState('');
  const [empHireDate, setEmpHireDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [empSearch, setEmpSearch] = useState('');

  // Transfer / Promotion / Assignment Modal
  const [assignEmp, setAssignEmp] = useState<EmployeeRow | null>(null);
  const [asgType, setAsgType] = useState<'TRANSFER' | 'PROMOTION' | 'SALARY_CHANGE' | 'REORG'>('TRANSFER');
  const [asgDeptId, setAsgDeptId] = useState('');
  const [asgPosId, setAsgPosId] = useState('');
  const [asgBranchId, setAsgBranchId] = useState('');
  const [asgManagerId, setAsgManagerId] = useState('');
  const [asgGradeId, setAsgGradeId] = useState('');
  const [asgCcId, setAsgCcId] = useState('');
  const [asgSalary, setAsgSalary] = useState('');
  const [asgEffDate, setAsgEffDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [asgNotes, setAsgNotes] = useState('');
  const [empType, setEmpType] = useState<'FULL_TIME' | 'PART_TIME' | 'CONTRACT' | 'INTERN'>('FULL_TIME');
  const [empPayBasis, setEmpPayBasis] = useState<'MONTHLY' | 'DAILY' | 'HOURLY'>('MONTHLY');
  const [empSalary, setEmpSalary] = useState('500');
  const [empResidency, setEmpResidency] = useState<'RESIDENT' | 'NON_RESIDENT'>('RESIDENT');
  const [empDeps, setEmpDeps] = useState('0');
  const [empSpouse, setEmpSpouse] = useState(false);
  const [empPayMethod, setEmpPayMethod] = useState<'BANK_TRANSFER' | 'CASH' | 'KHQR'>('BANK_TRANSFER');
  const [empBankName, setEmpBankName] = useState('ABA Bank');
  const [empBankAcct, setEmpBankAcct] = useState('');
  const [empNatId, setEmpNatId] = useState('');
  const [empNssf, setEmpNssf] = useState('');

  // Attendance Modal
  const [attModal, setAttModal] = useState(false);
  const [attEmpId, setAttEmpId] = useState('');
  const [attDate, setAttDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [attCheckIn, setAttCheckIn] = useState('08:00');
  const [attCheckOut, setAttCheckOut] = useState('17:00');
  const [attStatus, setAttStatus] = useState<'PRESENT' | 'LATE' | 'ABSENT' | 'PAID_LEAVE' | 'UNPAID_LEAVE' | 'HOLIDAY'>('PRESENT');
  const [attOtHours, setAttOtHours] = useState('0');
  const [attOtMult, setAttOtMult] = useState('1.5');
  const [attNotes, setAttNotes] = useState('');

  // Leave Modal
  const [leaveModal, setLeaveModal] = useState(false);
  const [leaveEmpId, setLeaveEmpId] = useState('');
  const [leaveType, setLeaveType] = useState<'ANNUAL' | 'SICK' | 'SPECIAL' | 'MATERNITY' | 'UNPAID'>('ANNUAL');
  const [leaveStart, setLeaveStart] = useState(() => new Date().toISOString().slice(0, 10));
  const [leaveEnd, setLeaveEnd] = useState(() => new Date().toISOString().slice(0, 10));
  const [leaveDays, setLeaveDays] = useState('1');
  const [leaveReason, setLeaveReason] = useState('');

  // Payroll Run Modal
  const [runModal, setRunModal] = useState(false);
  const [runPeriod, setRunPeriod] = useState(() => new Date().toISOString().slice(0, 7));
  const [runRate, setRunRate] = useState('4100');
  const [selectedRunId, setSelectedRunId] = useState<string>('');

  // Payment Confirmation Modal
  const [payRun, setPayRun] = useState<PayrollRunRow | null>(null);
  const [payMethod, setPayMethod] = useState<'BANK_TRANSFER' | 'CASH' | 'KHQR'>('BANK_TRANSFER');
  const [payRef, setPayRef] = useState('');

  // Employee Self-Service Account Linking & Offboarding
  const [portalEmp, setPortalEmp] = useState<EmployeeRow | null>(null);
  const [portalMode, setPortalMode] = useState<'INVITE_ACTIVATION' | 'LINK_EXISTING'>('INVITE_ACTIVATION');
  const [portalEmail, setPortalEmail] = useState('');
  const [portalActivationPath, setPortalActivationPath] = useState<string | null>(null);

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['payroll'] });
    void qc.invalidateQueries({ queryKey: ['accounting'] });
  };

  const overviewQ = useQuery({
    queryKey: ['payroll', 'overview', activeCompany?.id],
    queryFn: () =>
      api<{
        kpis: {
          activeHeadcount: number;
          totalEmployees: number;
          pendingLeaves: number;
          latestPayrollGrossUsd: number;
          latestPayrollNetUsd: number;
          latestTaxOnSalaryUsd: number;
          latestEmployerNssfUsd: number;
          outstandingPayrollUsd: number;
          ruleProfessionallyApproved: boolean;
        };
        byDepartment: { department: string; headcount: number; monthlyBaseUsd: number }[];
        recentRuns: PayrollRunRow[];
      }>('/payroll/overview'),
  });

  const employeesQ = useQuery({
    queryKey: ['payroll', 'employees', activeCompany?.id],
    queryFn: () => api<{ items: EmployeeRow[] }>('/payroll/employees'),
  });

  const hrOrgQ = useQuery({
    queryKey: ['hr-org', 'overview', activeCompany?.id],
    queryFn: () =>
      api<{
        departments: { id: string; code: string; name: string; isActive: boolean }[];
        positions: { id: string; code: string; title: string; isActive: boolean; allowedDepartmentIds?: string[] }[];
        branches: { id: string; code: string; name: string }[];
        managers: { id: string; employeeCode: string; name: string }[];
        salaryGrades: { id: string; code: string; name: string; minSalaryUsd: number; maxSalaryUsd: number }[];
        costCenters: { id: string; code: string; name: string }[];
      }>('/hr-org/overview'),
  });

  const empHistoryQ = useQuery({
    queryKey: ['hr-org', 'assignments', assignEmp?.id],
    queryFn: () =>
      api<{
        items: { id: string; changeType: string; departmentName: string; positionTitle: string; baseSalaryUsd: number; effectiveDate: string; notes: string | null }[];
      }>(`/hr-org/employees/${assignEmp!.id}/assignments`),
    enabled: !!assignEmp,
  });

  const assignEmpMut = useMutation({
    mutationFn: () =>
      api(`/hr-org/employees/${assignEmp!.id}/assign`, {
        method: 'POST',
        body: {
          changeType: asgType,
          departmentId: asgDeptId || undefined,
          positionId: asgPosId || undefined,
          branchId: asgBranchId || undefined,
          managerId: asgManagerId || null,
          salaryGradeId: asgGradeId || null,
          costCenterId: asgCcId || null,
          baseSalaryUsd: asgSalary ? Number(asgSalary) : undefined,
          effectiveDate: asgEffDate || undefined,
          notes: asgNotes.trim() || null,
        },
      }),
    onSuccess: () => {
      toast.success(km ? 'បានធ្វើបច្ចុប្បន្នភាពការចាត់តាំងបុគ្គលិកដោយជោគជ័យ' : 'Employee assignment updated (history preserved)');
      setAssignEmp(null);
      setAsgNotes('');
      invalidate();
      void qc.invalidateQueries({ queryKey: ['hr-org'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const linkPortalMut = useMutation({
    mutationFn: () =>
      api<{ activated?: boolean; activationPath?: string }>(`/ess/admin/employees/${portalEmp!.id}/link`, {
        method: 'POST',
        body: { mode: portalMode, email: portalEmail.trim() || undefined },
      }),
    onSuccess: (res) => {
      if (res.activationPath) {
        setPortalActivationPath(`${window.location.origin}${res.activationPath}`);
        toast.success('Activation link generated! Share this link with the employee so they can set their private password.');
      } else {
        toast.success('Employee linked to existing AutoBooks user account!');
        setPortalEmp(null);
      }
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const offboardEmpMut = useMutation({
    mutationFn: (empId: string) => api(`/ess/admin/employees/${empId}/offboard`, { method: 'POST' }),
    onSuccess: () => {
      toast.success('Employee offboarded: company access & biometric mappings revoked, historical payroll preserved.');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const attendanceQ = useQuery({
    queryKey: ['payroll', 'attendance', activeCompany?.id],
    queryFn: () => api<{ items: AttendanceRow[] }>('/payroll/attendance'),
    enabled: section === 'attendance',
  });

  const leaveQ = useQuery({
    queryKey: ['payroll', 'leave', activeCompany?.id],
    queryFn: () => api<{ items: LeaveRow[] }>('/payroll/leave'),
    enabled: section === 'leave' || section === 'overview',
  });

  const componentsQ = useQuery({
    queryKey: ['payroll', 'components', activeCompany?.id],
    queryFn: () => api<{ components: SalaryComponentRow[]; rules: StatutoryRuleRow[] }>('/payroll/components'),
    enabled: ['components', 'tax-nssf', 'settings', 'overview'].includes(section),
  });

  const runsQ = useQuery({
    queryKey: ['payroll', 'runs', activeCompany?.id],
    queryFn: () =>
      api<{
        currentUserId?: string;
        isAdmin?: boolean;
        enforceApprovalSod?: boolean;
        enforceReviewSod?: boolean;
        items: (PayrollRunRow & { preparedById?: string | null; reviewedById?: string | null })[];
      }>('/payroll/runs'),
  });

  // Mutations
  const createEmpMut = useMutation({
    mutationFn: () =>
      api('/payroll/employees', {
        method: 'POST',
        body: {
          firstName: empFirst.trim(),
          lastName: empLast.trim(),
          fullNameKm: empKm.trim() || null,
          email: empEmail.trim() || null,
          phone: empPhone.trim() || null,
          department: empDept.trim() || 'Operations',
          position: empPos.trim() || 'Staff',
          departmentId: empDeptId || null,
          positionId: empPosId || null,
          branchId: empBranchId || null,
          managerId: empManagerId || null,
          salaryGradeId: empGradeId || null,
          costCenterId: empCcId || null,
          hireDate: empHireDate || undefined,
          employmentType: empType,
          payBasis: empPayBasis,
          baseSalary: Number(empSalary) || 0,
          taxResidency: empResidency,
          dependentsCount: Number(empDeps) || 0,
          hasSpouseRelief: empSpouse,
          paymentMethod: empPayMethod,
          bankName: empBankName.trim() || null,
          bankAccountNumber: empBankAcct.trim() || null,
          nationalId: empNatId.trim() || null,
          nssfNumber: empNssf.trim() || null,
        },
      }),
    onSuccess: () => {
      toast.success(km ? 'បានបន្ថែមបុគ្គលិកដោយជោគជ័យ' : 'Employee added with encrypted bank & statutory fields');
      setEmpModal(false);
      setEmpFirst('');
      setEmpLast('');
      setEmpKm('');
      setEmpEmail('');
      setEmpPhone('');
      setEmpBankAcct('');
      setEmpNatId('');
      setEmpNssf('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createAttMut = useMutation({
    mutationFn: () =>
      api('/payroll/attendance', {
        method: 'POST',
        body: {
          employeeId: attEmpId,
          workDate: attDate,
          checkIn: attCheckIn || null,
          checkOut: attCheckOut || null,
          status: attStatus,
          overtimeHours: Number(attOtHours) || 0,
          overtimeMultiplier: Number(attOtMult) || 1.5,
          notes: attNotes.trim() || null,
        },
      }),
    onSuccess: () => {
      toast.success(km ? 'បានកត់ត្រាវត្តមាន' : 'Attendance & overtime logged');
      setAttModal(false);
      setAttOtHours('0');
      setAttNotes('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createLeaveMut = useMutation({
    mutationFn: () =>
      api('/payroll/leave', {
        method: 'POST',
        body: {
          employeeId: leaveEmpId,
          leaveType,
          startDate: leaveStart,
          endDate: leaveEnd,
          days: Number(leaveDays) || 1,
          reason: leaveReason.trim() || null,
        },
      }),
    onSuccess: () => {
      toast.success(km ? 'បានដាក់សំណើច្បាប់ឈប់សម្រាក' : 'Leave request submitted');
      setLeaveModal(false);
      setLeaveReason('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const decideLeaveMut = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'APPROVED' | 'REJECTED' }) =>
      api(`/payroll/leave/${id}/decide`, { method: 'POST', body: { status } }),
    onSuccess: () => {
      toast.success(km ? 'បានធ្វើបច្ចុប្បន្នភាពច្បាប់ឈប់សម្រាក' : 'Leave decision recorded');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const approveRuleMut = useMutation({
    mutationFn: (id: string) => api(`/payroll/rules/${id}/approve`, { method: 'POST' }),
    onSuccess: () => {
      toast.success(km ? 'បានអនុម័តច្បាប់ពន្ធ និង ប.ស.ស.' : 'Statutory rule version approved for live compliance');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const generateRunMut = useMutation({
    mutationFn: () =>
      api<{ run: PayrollRunRow }>('/payroll/runs', {
        method: 'POST',
        body: { periodKey: runPeriod, exchangeRateKhr: Number(runRate) || 4100 },
      }),
    onSuccess: (res) => {
      toast.success(km ? 'បានគណនាប្រាក់បៀវត្សរ៍ព្រាង' : `Draft payroll ${res.run.runNumber} calculated`);
      setRunModal(false);
      setSelectedRunId(res.run.id);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const recalcRunMut = useMutation({
    mutationFn: (id: string) => api(`/payroll/runs/${id}/recalculate`, { method: 'POST' }),
    onSuccess: () => {
      toast.success(km ? 'បានគណនាឡើងវិញ' : 'Draft payroll recalculated');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const reviewRunMut = useMutation({
    mutationFn: (id: string) => api(`/payroll/runs/${id}/review`, { method: 'POST' }),
    onSuccess: () => {
      toast.success(km ? 'ផ្នែកហិរញ្ញវត្ថុបានត្រួតពិនិត្យ' : 'Marked as Finance Reviewed');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const approveRunMut = useMutation({
    mutationFn: (id: string) =>
      api<{ accrualJournalEntryId: string | null; accrualJournalNumber?: string | null; postingStatus?: string; postingError?: string }>(`/payroll/runs/${id}/approve`, { method: 'POST' }),
    onSuccess: (res) => {
      if (res.postingStatus === 'FAILED') {
        toast.error(`Payroll approved, but GL posting failed: ${res.postingError ?? 'Accounting error'}`);
      } else {
        toast.success(
          km
            ? `បានអនុម័ត និងកត់ត្រាចូលគណនេយ្យ (${res.accrualJournalNumber ?? 'GL Posted'})`
            : `Payroll approved & posted to GL (${res.accrualJournalNumber ?? 'Journal Created'})`,
        );
      }
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const retryPostMut = useMutation({
    mutationFn: (id: string) =>
      api<{ accrualJournalNumber?: string | null }>(`/payroll/runs/${id}/retry-post`, { method: 'POST' }),
    onSuccess: (res) => {
      toast.success(`GL Accrual posted successfully (${res.accrualJournalNumber ?? 'Journal Created'})`);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const payRunMut = useMutation({
    mutationFn: () =>
      api(`/payroll/runs/${payRun!.id}/pay`, {
        method: 'POST',
        body: { method: payMethod, paymentRef: payRef.trim() },
      }),
    onSuccess: () => {
      toast.success(km ? 'បានបញ្ជាក់ការបើកប្រាក់បៀវត្សរ៍ និងកត់ត្រាធនាគារ' : 'Salary payment confirmed & GL settlement journal posted');
      setPayRun(null);
      setPayRef('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const kpis = overviewQ.data?.kpis;
  const employees = employeesQ.data?.items ?? [];
  const runs = runsQ.data?.items ?? [];
  const activeRun = useMemo(() => {
    if (selectedRunId) return runs.find((r) => r.id === selectedRunId) ?? runs[0] ?? null;
    return runs[0] ?? null;
  }, [runs, selectedRunId]);

  const toggleLang = () => {
    const next = km ? 'en' : 'km';
    setLang(next);
    window.localStorage.setItem('nexora-lang', next);
  };

  const sectionMeta: Record<PayrollSection, { en: string; km: string; icon: string }> = {
    overview: { en: 'Payroll Overview', km: 'ទិដ្ឋភាពទូទៅប្រាក់បៀវត្សរ៍', icon: 'badge' },
    employees: { en: 'Employee Directory', km: 'បញ្ជីបុគ្គលិក', icon: 'groups' },
    attendance: { en: 'Attendance & Overtime', km: 'វត្តមាន និងថែមម៉ោង', icon: 'schedule' },
    leave: { en: 'Leave Management', km: 'ការសុំច្បាប់ឈប់សម្រាក', icon: 'event_busy' },
    components: { en: 'Salary Config & Rules', km: 'រចនាសម្ព័ន្ធប្រាក់ខែ', icon: 'tune' },
    runs: { en: 'Payroll Processing', km: 'ការគណនាប្រាក់បៀវត្សរ៍', icon: 'payments' },
    approvals: { en: 'Payroll Approvals', km: 'ការអនុម័តប្រាក់បៀវត្សរ៍', icon: 'verified_user' },
    payments: { en: 'Salary Payments', km: 'ការទូទាត់ប្រាក់ខែ', icon: 'account_balance' },
    payslips: { en: 'Bilingual Payslips', km: 'ប័ណ្ណបើកប្រាក់បៀវត្សរ៍', icon: 'description' },
    'tax-nssf': { en: 'Tax & NSSF (Cambodia)', km: 'ពន្ធប្រាក់បៀវត្សរ៍ និង ប.ស.ស.', icon: 'gavel' },
    analytics: { en: 'Payroll Analytics', km: 'វិភាគចំណាយប្រាក់ខែ', icon: 'bar_chart' },
    settings: { en: 'Payroll Settings', km: 'ការកំណត់ប្រាក់បៀវត្សរ៍', icon: 'settings' },
  };

  const quickTabs: PayrollSection[] = ['overview', 'employees', 'attendance', 'leave', 'runs', 'approvals', 'payments', 'payslips', 'tax-nssf'];

  return (
    <UserShell breadcrumb={km ? 'ប្រព័ន្ធប្រាក់បៀវត្សរ៍ និង ធនធានមនុស្ស' : 'Smart Payroll & HR'}>
      <div className="space-y-6">
        <AdminHero
          icon={sectionMeta[section].icon}
          title={km ? sectionMeta[section].km : sectionMeta[section].en}
          badge={
            <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-semibold text-white/90">
              {km ? 'កម្ពុជា • GDT & NSSF' : 'Cambodia • GDT & NSSF'}
            </span>
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setEmpModal(true)}
                className="inline-flex h-10 items-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-emerald-700"
              >
                <Icon name="person_add" className="text-[18px]" />
                {km ? 'បន្ថែមបុគ្គលិក' : 'Add Employee'}
              </button>
              <button
                type="button"
                onClick={() => setRunModal(true)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white px-4 py-2 text-xs font-bold text-indigo-900 shadow-sm transition hover:bg-indigo-50"
              >
                <Icon name="calculate" className="text-[16px]" />
                {km ? 'គណនាប្រាក់ខែថ្មី' : 'Run Payroll'}
              </button>
            </div>
          }
          stats={
            kpis
              ? [
                  { icon: 'groups', label: km ? 'បុគ្គលិកសកម្ម' : 'Active Staff', value: fmtInt(kpis.activeHeadcount) },
                  { icon: 'payments', label: km ? 'ប្រាក់ខែសរុបចុងក្រោយ' : 'Latest Gross', value: usd(kpis.latestPayrollGrossUsd) },
                  { icon: 'gavel', label: km ? 'ពន្ធ + ប.ស.ស.' : 'ToS + Emp. NSSF', value: usd(kpis.latestTaxOnSalaryUsd + kpis.latestEmployerNssfUsd) },
                  { icon: 'account_balance', label: km ? 'រង់ចាំទូទាត់' : 'Unpaid Approved', value: usd(kpis.outstandingPayrollUsd) },
                ]
              : undefined
          }
        />

        {/* Quick Section Navigation Pills */}
        <div className="flex flex-wrap items-center gap-1.5 rounded-2xl bg-white p-1.5 shadow-sm ring-1 ring-slate-200/70">
          {quickTabs.map((t) => {
            const active = section === t;
            return (
              <button
                key={t}
                type="button"
                onClick={() => navigate(t === 'overview' ? '/app/payroll' : `/app/payroll/${t}`)}
                className={cx(
                  'inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition',
                  active ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                )}
              >
                <Icon name={sectionMeta[t].icon} className="text-[15px]" />
                {km ? sectionMeta[t].km : sectionMeta[t].en}
              </button>
            );
          })}
        </div>

        {/* Statutory Rules Compact Bar */}
        {kpis && !kpis.ruleProfessionallyApproved && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/90 border-l-4 border-l-blue-600 bg-white px-4 py-3 shadow-sm">
            <div className="flex flex-wrap items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
                <Icon name="gavel" className="text-[19px]" />
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] font-bold text-slate-900">
                  {km ? 'អត្រាពន្ធ GDT និង ប.ស.ស. (NSSF)' : 'Cambodia GDT & NSSF Rates'}
                </span>
                <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10.5px] font-bold text-amber-700 ring-1 ring-amber-200/80">
                  {km ? 'រង់ចាំអនុម័ត' : 'Pending approval'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
                <span className="rounded-lg bg-slate-100 px-2.5 py-1 font-semibold text-slate-700">
                  {km ? 'ពន្ធប្រាក់ខែ 0%–20%' : 'ToS 0%–20%'}
                  <span className="ml-1 font-normal text-slate-500">({km ? '≤1.5M៛ លើកលែង' : '≤1.5M KHR exempt'})</span>
                </span>
                <span className="rounded-lg bg-slate-100 px-2.5 py-1 font-semibold text-slate-700">
                  {km ? 'និយោជក NSSF 5.4%' : 'NSSF Employer 5.4%'}
                </span>
                <span className="rounded-lg bg-slate-100 px-2.5 py-1 font-semibold text-slate-700">
                  {km ? 'បុគ្គលិក NSSF 2%' : 'NSSF Employee 2%'}
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => navigate('/app/payroll/components')}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-blue-700"
            >
              <span>{km ? 'ពិនិត្យ & អនុម័ត' : 'Review & Approve'}</span>
              <Icon name="arrow_forward" className="text-[15px]" />
            </button>
          </div>
        )}

        {/* ───────────────────────── OVERVIEW ───────────────────────── */}
        {section === 'overview' && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <div className="space-y-4 rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70 lg:col-span-2">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-slate-900">{km ? 'ដំណើរការប្រាក់បៀវត្សរ៍ថ្មីៗ' : 'Recent Payroll Runs'}</h2>
                <button type="button" onClick={() => navigate('/app/payroll/runs')} className="text-xs font-semibold text-indigo-600 hover:underline">
                  {km ? 'មើលទាំងអស់ →' : 'View all →'}
                </button>
              </div>
              {overviewQ.isLoading ? (
                <Skeleton className="h-40 w-full rounded-2xl" />
              ) : runs.length === 0 ? (
                <EmptyState
                  icon="payments"
                  title={km ? 'មិនទាន់មានការគណនាប្រាក់ខែ' : 'No payroll runs yet'}
                  description={km ? 'បន្ថែមបុគ្គលិក ហើយចុច "គណនាប្រាក់ខែថ្មី" ដើម្បីចាប់ផ្តើម។' : 'Add employees and click "Run Payroll" to compute Cambodia ToS, NSSF, and Net Pay.'}
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-100 text-[11px] uppercase text-slate-400">
                        <th className="py-2">Run #</th>
                        <th className="py-2">Period</th>
                        <th className="py-2 text-right">Gross</th>
                        <th className="py-2 text-right">ToS Tax</th>
                        <th className="py-2 text-right">Net Pay</th>
                        <th className="py-2 text-center">Status</th>
                        <th className="py-2 text-right">GL</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {runs.slice(0, 6).map((r) => (
                        <tr
                          key={r.id}
                          onClick={() => {
                            setSelectedRunId(r.id);
                            navigate('/app/payroll/runs');
                          }}
                          className="cursor-pointer hover:bg-slate-50"
                        >
                          <td className="py-2.5 font-mono font-semibold text-indigo-700">{r.runNumber}</td>
                          <td className="py-2.5 font-medium text-slate-700">{r.periodKey}</td>
                          <td className="py-2.5 text-right font-mono">{usd(r.totalGrossUsd)}</td>
                          <td className="py-2.5 text-right font-mono text-amber-700">{usd(r.totalTaxUsd)}</td>
                          <td className="py-2.5 text-right font-mono font-bold text-emerald-700">{usd(r.totalNetUsd)}</td>
                          <td className="py-2.5 text-center">
                            <StatusPill status={r.status} />
                          </td>
                          <td className="py-2.5 text-right">
                            {r.accrualJournalEntryId ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                                <Icon name="check_circle" className="text-[12px]" /> Posted
                              </span>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="space-y-4 rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
              <h2 className="text-base font-bold text-slate-900">{km ? 'ប្រាក់ខែតាមផ្នែក' : 'Payroll by Department'}</h2>
              {(overviewQ.data?.byDepartment ?? []).length === 0 ? (
                <p className="text-xs text-slate-500">{km ? 'មិនទាន់មានទិន្នន័យផ្នែក' : 'Add active employees to see department breakdown.'}</p>
              ) : (
                <div className="space-y-3">
                  {overviewQ.data!.byDepartment.map((d) => (
                    <div key={d.department} className="rounded-2xl bg-slate-50 p-3">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-slate-800">{d.department}</span>
                        <span className="font-mono font-bold text-indigo-700">{usd(d.monthlyBaseUsd)}</span>
                      </div>
                      <div className="mt-1 text-[11px] text-slate-500">
                        {d.headcount} {km ? 'នាក់' : d.headcount === 1 ? 'employee' : 'employees'}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <div className="border-t border-slate-100 pt-3">
                <Link to="/app/accounting/journals" className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-600 hover:underline">
                  <Icon name="menu_book" className="text-[16px]" />
                  {km ? 'មើលបញ្ជីគណនេយ្យទូទៅ (GL)' : 'Open Smart Accounting GL Journals →'}
                </Link>
              </div>
            </div>
          </div>
        )}

        {/* ───────────────────────── EMPLOYEES ───────────────────────── */}
        {section === 'employees' && (
          <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">{km ? 'បញ្ជីបុគ្គលិក' : 'Employee Directory'}</h2>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={empSearch}
                  onChange={(e) => setEmpSearch(e.target.value)}
                  placeholder={km ? 'ស្វែងរកបុគ្គលិក ផ្នែក ឬ តួនាទី...' : 'Search employee, dept, position...'}
                  className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs"
                />
                <Link
                  to="/app/hr-config"
                  className="inline-flex items-center gap-1 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                >
                  <Icon name="account_tree" className="text-[15px]" />
                  {km ? 'កំណត់រចនាសម្ព័ន្ធ HR' : 'HR Config'}
                </Link>
                <button
                  type="button"
                  onClick={() => setEmpModal(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
                >
                  <Icon name="person_add" className="text-[16px]" />
                  {km ? 'បន្ថែមបុគ្គលិក' : 'Add Employee'}
                </button>
              </div>
            </div>
            {employees.length === 0 ? (
              <EmptyState icon="groups" title="No employees registered" description="Register your first employee to enable attendance, leave, and automated Cambodia payroll." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-100 text-[11px] uppercase text-slate-400">
                      <th className="py-2">Code</th>
                      <th className="py-2">Employee</th>
                      <th className="py-2">Dept / Position</th>
                      <th className="py-2 text-right">Base Salary</th>
                      <th className="py-2">Tax / Relief</th>
                      <th className="py-2">Payment & Security</th>
                      <th className="py-2 text-right">Leave Bal.</th>
                      <th className="py-2 text-center">Status</th>
                      <th className="py-2 text-right">Assignment</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {employees
                      .filter((e) => {
                        const q = empSearch.trim().toLowerCase();
                        return !q || `${e.employeeCode} ${e.firstName} ${e.lastName} ${e.fullNameKm ?? ''} ${e.department} ${e.position}`.toLowerCase().includes(q);
                      })
                      .map((e) => (
                        <tr key={e.id} className="hover:bg-slate-50">
                          <td className="py-2.5 font-mono font-semibold text-indigo-700">{e.employeeCode}</td>
                          <td className="py-2.5">
                            <div className="font-semibold text-slate-900">
                              {e.firstName} {e.lastName}
                            </div>
                            {e.fullNameKm && <div className="text-[11px] text-slate-500">{e.fullNameKm}</div>}
                          </td>
                          <td className="py-2.5">
                            <div className="font-medium text-slate-800">{e.department}</div>
                            <div className="text-[11px] text-slate-500">
                              {e.position} • {e.employmentType}
                            </div>
                          </td>
                          <td className="py-2.5 text-right font-mono font-bold text-slate-900">
                            {usd(e.baseSalary)}
                            <div className="text-[10px] font-normal text-slate-400">{e.payBasis}</div>
                          </td>
                          <td className="py-2.5">
                            <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">{e.taxResidency}</span>
                            <div className="mt-0.5 text-[11px] text-slate-500">
                              Deps: {e.dependentsCount} {e.hasSpouseRelief ? '+ Spouse' : ''}
                            </div>
                          </td>
                          <td className="py-2.5">
                            <div className="text-[11px] font-medium text-slate-700">
                              {e.bankName ? `${e.bankName} ` : ''}
                              {e.bankAccountLast4 ? `••••${e.bankAccountLast4}` : e.paymentMethod}
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5 text-[10px]">
                              {e.hasNationalId && <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-700">ID Encrypted</span>}
                              {e.hasNssfNumber && <span className="rounded bg-sky-50 px-1.5 py-0.5 text-sky-700">NSSF Encrypted</span>}
                            </div>
                          </td>
                          <td className="py-2.5 text-right font-mono text-[11px] text-slate-600">
                            AL: {e.annualLeaveBalance}d • SL: {e.sickLeaveBalance}d
                          </td>
                          <td className="py-2.5 text-center">
                            <StatusPill status={e.status} />
                          </td>
                          <td className="py-2.5 text-right">
                            <div className="flex flex-wrap justify-end gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setPortalEmp(e);
                                  setPortalMode('INVITE_ACTIVATION');
                                  setPortalEmail(e.email ?? '');
                                  setPortalActivationPath(null);
                                }}
                                className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100"
                              >
                                <Icon name="badge" className="text-[14px]" />
                                {km ? 'គណនី ESS' : 'Portal Link'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setAssignEmp(e);
                                  setAsgType('TRANSFER');
                                  setAsgDeptId('');
                                  setAsgPosId('');
                                  setAsgBranchId('');
                                  setAsgManagerId('');
                                  setAsgGradeId('');
                                  setAsgCcId('');
                                  setAsgSalary(String(e.baseSalary));
                                  setAsgEffDate(new Date().toISOString().slice(0, 10));
                                  setAsgNotes('');
                                }}
                                className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-2 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100"
                              >
                                <Icon name="swap_horiz" className="text-[14px]" />
                                {km ? 'ផ្ទេរ' : 'Transfer'}
                              </button>
                              {e.status !== 'TERMINATED' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (window.confirm(`Offboard ${e.firstName} ${e.lastName}? This revokes company access and device mappings while preserving payroll history.`)) {
                                      offboardEmpMut.mutate(e.id);
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
                                >
                                  <Icon name="person_off" className="text-[14px]" />
                                  {km ? 'បញ្ឈប់' : 'Offboard'}
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ───────────────────────── ATTENDANCE ───────────────────────── */}
        {section === 'attendance' && (
          <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-slate-900">{km ? 'កំណត់ត្រាវត្តមាន និងថែមម៉ោង' : 'Attendance & Overtime Log'}</h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!attEmpId && employees[0]) setAttEmpId(employees[0].id);
                  setAttModal(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                <Icon name="add_alarm" className="text-[16px]" />
                {km ? 'កត់ត្រាវត្តមាន' : 'Log Attendance / OT'}
              </button>
            </div>
            {(attendanceQ.data?.items ?? []).length === 0 ? (
              <EmptyState icon="schedule" title="No attendance records yet" description="Record daily check-in/out or overtime hours for employees." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-100 text-[11px] uppercase text-slate-400">
                      <th className="py-2">Date</th>
                      <th className="py-2">Employee</th>
                      <th className="py-2">Check-In / Out</th>
                      <th className="py-2 text-right">Overtime</th>
                      <th className="py-2 text-center">Status</th>
                      <th className="py-2">Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {attendanceQ.data!.items.map((a) => (
                      <tr key={a.id}>
                        <td className="py-2 font-mono">{a.workDate.slice(0, 10)}</td>
                        <td className="py-2 font-semibold text-slate-800">
                          {a.employee.employeeCode} — {a.employee.firstName} {a.employee.lastName}
                        </td>
                        <td className="py-2 font-mono text-slate-600">
                          {a.checkIn ?? '—'} → {a.checkOut ?? '—'}
                        </td>
                        <td className="py-2 text-right font-mono font-semibold text-indigo-700">
                          {a.overtimeHours > 0 ? `${a.overtimeHours}h (${a.overtimeMultiplier}×)` : '—'}
                        </td>
                        <td className="py-2 text-center">
                          <StatusPill status={a.status} />
                        </td>
                        <td className="py-2 text-slate-500">{a.notes ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ───────────────────────── LEAVE ───────────────────────── */}
        {section === 'leave' && (
          <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-slate-900">{km ? 'ការសុំច្បាប់ឈប់សម្រាក' : 'Leave Requests & Approvals'}</h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!leaveEmpId && employees[0]) setLeaveEmpId(employees[0].id);
                  setLeaveModal(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                <Icon name="event_available" className="text-[16px]" />
                {km ? 'ស្នើសុំច្បាប់' : 'Submit Leave Request'}
              </button>
            </div>
            {(leaveQ.data?.items ?? []).length === 0 ? (
              <EmptyState icon="event_busy" title="No leave requests" description="Submit annual, sick, maternity, or unpaid leave requests here." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-100 text-[11px] uppercase text-slate-400">
                      <th className="py-2">Employee</th>
                      <th className="py-2">Type</th>
                      <th className="py-2">Dates</th>
                      <th className="py-2 text-right">Days</th>
                      <th className="py-2">Reason</th>
                      <th className="py-2 text-center">Status</th>
                      <th className="py-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {leaveQ.data!.items.map((l) => (
                      <tr key={l.id}>
                        <td className="py-2.5 font-semibold text-slate-800">
                          {l.employee.employeeCode} — {l.employee.firstName} {l.employee.lastName}
                        </td>
                        <td className="py-2.5">
                          <span className="rounded-md bg-slate-100 px-2 py-0.5 font-semibold text-slate-700">{l.leaveType}</span>
                        </td>
                        <td className="py-2.5 font-mono text-slate-600">
                          {l.startDate.slice(0, 10)} → {l.endDate.slice(0, 10)}
                        </td>
                        <td className="py-2.5 text-right font-mono font-bold">{l.days}</td>
                        <td className="py-2.5 text-slate-500">{l.reason ?? '—'}</td>
                        <td className="py-2.5 text-center">
                          <StatusPill status={l.status} />
                        </td>
                        <td className="py-2.5 text-right">
                          {l.status === 'PENDING' ? (
                            <div className="inline-flex gap-1.5">
                              <button
                                type="button"
                                onClick={() => decideLeaveMut.mutate({ id: l.id, status: 'APPROVED' })}
                                className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700"
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                onClick={() => decideLeaveMut.mutate({ id: l.id, status: 'REJECTED' })}
                                className="rounded-lg bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
                              >
                                Reject
                              </button>
                            </div>
                          ) : (
                            <span className="text-[11px] text-slate-400">{l.approvedByName ?? '—'}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ───────────────────────── SALARY COMPONENTS & STATUTORY RULES ───────────────────────── */}
        {(section === 'components' || section === 'settings') && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
              <h2 className="mb-3 text-base font-bold text-slate-900">{km ? 'ធាតុផ្សំប្រាក់បៀវត្សរ៍' : 'Salary Components'}</h2>
              <div className="divide-y divide-slate-100 text-xs">
                {(componentsQ.data?.components ?? []).map((c) => (
                  <div key={c.id} className="flex items-center justify-between py-2.5">
                    <div>
                      <div className="font-semibold text-slate-900">
                        <span className="mr-1.5 font-mono text-indigo-700">{c.code}</span>
                        {c.name} {c.nameKm ? `(${c.nameKm})` : ''}
                      </div>
                      <div className="mt-0.5 flex gap-1.5 text-[10px]">
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-600">{c.category}</span>
                        {c.isTaxable && <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-700">Taxable (ToS)</span>}
                        {c.isNssfContributory && <span className="rounded bg-sky-50 px-1.5 py-0.5 text-sky-700">NSSF Contributory</span>}
                        {c.isReimbursement && <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-700">Reimbursement</span>}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-4 rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
              <h2 className="text-base font-bold text-slate-900">{km ? 'កំណែច្បាប់ពន្ធ និង ប.ស.ស. (កម្ពុជា)' : 'Cambodia Statutory Rule Versions'}</h2>
              {(componentsQ.data?.rules ?? []).map((r) => (
                <div key={r.id} className="rounded-2xl border border-slate-200 p-4 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-bold text-indigo-700">{r.versionCode}</span>
                    {r.professionallyApproved ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                        <Icon name="verified" className="text-[14px]" /> Approved ({r.approvedByName})
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => approveRuleMut.mutate(r.id)}
                        className="rounded-lg bg-indigo-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700"
                      >
                        Approve Rule Version
                      </button>
                    )}
                  </div>
                  <p className="mt-2 text-slate-600">{r.legalSource}</p>
                  <div className="mt-2 text-[11px] text-slate-400">Effective from: {r.effectiveFrom.slice(0, 10)}</div>
                </div>
              ))}

              <div className="rounded-2xl bg-slate-50 p-4 text-xs">
                <div className="font-bold text-slate-800">{km ? 'ការភ្ជាប់គណនីគណនេយ្យទូទៅ (GL)' : 'Automated Double-Entry GL Mapping'}</div>
                <ul className="mt-2 space-y-1 text-slate-600">
                  <li>• <b>Dr 6100</b> Salaries &amp; Wages Expense (Gross Salary)</li>
                  <li>• <b>Dr 6110</b> Employer NSSF Contribution Expense (5.4%)</li>
                  <li>• <b>Cr 2410</b> Tax on Salary Payable (GDT)</li>
                  <li>• <b>Cr 2420</b> NSSF Payable (Employee 2% + Employer 5.4%)</li>
                  <li>• <b>Cr 2400</b> Salaries Payable (Net Pay → Settled via <b>1020 Bank</b> on payment)</li>
                </ul>
              </div>
            </div>
          </div>
        )}

        {/* ───────────────────────── PAYROLL PROCESSING / APPROVALS / PAYMENTS / PAYSLIPS / TAX-NSSF ───────────────────────── */}
        {['runs', 'approvals', 'payments', 'payslips', 'tax-nssf'].includes(section) && (
          <div className="space-y-6">
            {section === 'payslips' && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200/70">
                <div className="text-xs font-semibold text-slate-700">{km ? 'ជ្រើសរើសរចនាប័ទ្មប័ណ្ណបើកប្រាក់ខែ (PDF)' : 'Payslip PDF Style:'}</div>
                <DocumentStylePicker value={docStyle} onChange={setDocStyle} />
              </div>
            )}

            <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-base font-bold text-slate-900">
                  {section === 'approvals'
                    ? 'Payroll Approval Queue (HR → Finance → Manager)'
                    : section === 'payments'
                      ? 'Salary Payment Confirmation'
                      : section === 'tax-nssf'
                        ? 'Cambodia GDT Tax on Salary & NSSF Summary'
                        : section === 'payslips'
                          ? 'Bilingual A4 Payslips'
                          : 'Payroll Runs'}
                </h2>
                <button
                  type="button"
                  onClick={() => setRunModal(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
                >
                  <Icon name="calculate" className="text-[16px]" />
                  {km ? 'គណនាប្រាក់ខែថ្មី' : 'Generate Draft Run'}
                </button>
              </div>

              {runs.length === 0 ? (
                <EmptyState icon="payments" title="No payroll runs yet" description="Generate a draft payroll run for any YYYY-MM period." />
              ) : (
                <div className="space-y-4">
                  <div className="flex flex-wrap gap-2">
                    {runs.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => setSelectedRunId(r.id)}
                        className={cx(
                          'flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition',
                          activeRun?.id === r.id
                            ? 'border-indigo-600 bg-indigo-50 text-indigo-800'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50',
                        )}
                      >
                        <span className="font-mono">{r.runNumber}</span>
                        <span>({r.periodKey})</span>
                        <StatusPill status={r.status} />
                      </button>
                    ))}
                  </div>

                  {activeRun && (
                    <div className="space-y-4 rounded-2xl border border-slate-200 p-4">
                      {/* Workflow Action Bar */}
                      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
                            <span>{activeRun.runNumber}</span>
                            <span className="text-slate-400">•</span>
                            <span>Period {activeRun.periodKey}</span>
                            <StatusPill status={activeRun.status} />
                          </div>
                          <div className="text-[11px] text-slate-500">
                            FX: 1 USD = {fmtInt(activeRun.exchangeRateKhr)} KHR
                            {activeRun.preparedByName ? ` • Prepared: ${activeRun.preparedByName}` : ''}
                            {activeRun.reviewedByName ? ` • Reviewed: ${activeRun.reviewedByName}` : ''}
                            {activeRun.approvedByName ? ` • Approved: ${activeRun.approvedByName}` : ''}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {(() => {
                            const currentUserId = runsQ.data?.currentUserId;
                            const isAdmin = runsQ.data?.isAdmin ?? false;
                            const isPreparer = Boolean(currentUserId && activeRun.preparedById === currentUserId);
                            const blockedReview = Boolean(runsQ.data?.enforceReviewSod && isPreparer);
                            const blockedApprove = Boolean(runsQ.data?.enforceApprovalSod && isPreparer);
                            const needsApproval = activeRun.status === 'DRAFT' || activeRun.status === 'HR_REVIEWED' || activeRun.status === 'FINANCE_REVIEWED';
                            return (
                              <>
                                {activeRun.status === 'DRAFT' && (
                                  <>
                                    <button
                                      type="button"
                                      disabled={recalcRunMut.isPending}
                                      onClick={() => recalcRunMut.mutate(activeRun.id)}
                                      className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                                    >
                                      Recalculate
                                    </button>
                                    {!blockedReview && (
                                      <button
                                        type="button"
                                        disabled={reviewRunMut.isPending}
                                        onClick={() => reviewRunMut.mutate(activeRun.id)}
                                        className="rounded-xl bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700"
                                      >
                                        Finance Review →
                                      </button>
                                    )}
                                  </>
                                )}
                                {needsApproval && isAdmin && !blockedApprove && (
                                  <button
                                    type="button"
                                    disabled={approveRunMut.isPending}
                                    onClick={() => approveRunMut.mutate(activeRun.id)}
                                    className="rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                                  >
                                    Approve &amp; Post GL Accrual
                                  </button>
                                )}
                                {needsApproval && (blockedApprove || !isAdmin) && (
                                  <span className="inline-flex items-center gap-1 rounded-xl bg-amber-50 px-3 py-1.5 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-200/70">
                                    <Icon name="verified_user" className="text-[14px]" />
                                    {blockedApprove
                                      ? km
                                        ? 'រង់ចាំ Admin ផ្សេងទៀតអនុម័ត (អ្នកជាអ្នករៀបចំ)'
                                        : 'Awaiting another Admin to approve (Prepared by you)'
                                      : km
                                        ? 'រង់ចាំ Admin អនុម័ត'
                                        : 'Awaiting Admin approval'}
                                  </span>
                                )}
                                {activeRun.status === 'APPROVED' && activeRun.postingStatus !== 'POSTED' && isAdmin && (
                                  <button
                                    type="button"
                                    disabled={retryPostMut.isPending}
                                    onClick={() => retryPostMut.mutate(activeRun.id)}
                                    className="rounded-xl bg-amber-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-700"
                                  >
                                    Retry GL Posting
                                  </button>
                                )}
                                {activeRun.status === 'APPROVED' && activeRun.postingStatus === 'POSTED' && isAdmin && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setPayRun(activeRun);
                                      setPayRef(`PAY-${activeRun.periodKey}-001`);
                                    }}
                                    className="rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                                  >
                                    Confirm Salary Payment
                                  </button>
                                )}
                              </>
                            );
                          })()}
                          {activeRun.accrualJournalNumber && (
                            <Link
                              to="/app/accounting/journals"
                              className="inline-flex items-center gap-1 rounded-xl bg-indigo-50 px-3 py-1.5 font-mono text-[11px] font-bold text-indigo-700 hover:bg-indigo-100"
                            >
                              <Icon name="menu_book" className="text-[14px]" /> GL: {activeRun.accrualJournalNumber}
                            </Link>
                          )}
                          {activeRun.paymentJournalNumber && (
                            <Link
                              to="/app/accounting/journals"
                              className="inline-flex items-center gap-1 rounded-xl bg-emerald-50 px-3 py-1.5 font-mono text-[11px] font-bold text-emerald-700 hover:bg-emerald-100"
                            >
                              <Icon name="check_circle" className="text-[14px]" /> Paid JE: {activeRun.paymentJournalNumber}
                            </Link>
                          )}
                        </div>
                      </div>

                      {activeRun.postingStatus === 'FAILED' && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900">
                          <div>
                            <b>GL Posting Failed:</b> {activeRun.postingError || 'Accounting period may be closed.'} (Approved payroll is safely preserved — fix the accounting issue and click Retry GL Posting.)
                          </div>
                          <button
                            type="button"
                            disabled={retryPostMut.isPending}
                            onClick={() => retryPostMut.mutate(activeRun.id)}
                            className="rounded-lg bg-rose-600 px-3 py-1 font-semibold text-white hover:bg-rose-700"
                          >
                            Retry GL Posting
                          </button>
                        </div>
                      )}

                      {/* Summary Strip */}
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                        <div className="rounded-xl bg-slate-50 p-3">
                          <div className="text-[10px] font-semibold uppercase text-slate-400">Gross Salary</div>
                          <div className="mt-0.5 font-mono text-sm font-bold text-slate-900">{usd(activeRun.totalGrossUsd)}</div>
                        </div>
                        <div className="rounded-xl bg-amber-50 p-3">
                          <div className="text-[10px] font-semibold uppercase text-amber-600">GDT Tax on Salary</div>
                          <div className="mt-0.5 font-mono text-sm font-bold text-amber-800">{usd(activeRun.totalTaxUsd)}</div>
                        </div>
                        <div className="rounded-xl bg-sky-50 p-3">
                          <div className="text-[10px] font-semibold uppercase text-sky-600">Emp. NSSF (2%)</div>
                          <div className="mt-0.5 font-mono text-sm font-bold text-sky-800">{usd(activeRun.totalEmployeeNssfUsd)}</div>
                        </div>
                        <div className="rounded-xl bg-indigo-50 p-3">
                          <div className="text-[10px] font-semibold uppercase text-indigo-600">Employer NSSF (5.4%)</div>
                          <div className="mt-0.5 font-mono text-sm font-bold text-indigo-800">{usd(activeRun.totalEmployerNssfUsd)}</div>
                        </div>
                        <div className="rounded-xl bg-emerald-50 p-3">
                          <div className="text-[10px] font-semibold uppercase text-emerald-600">Net Take-Home</div>
                          <div className="mt-0.5 font-mono text-sm font-bold text-emerald-800">{usd(activeRun.totalNetUsd)}</div>
                        </div>
                      </div>

                      {/* Line-Item Table */}
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead>
                            <tr className="border-b border-slate-100 text-[11px] uppercase text-slate-400">
                              <th className="py-2">Employee</th>
                              <th className="py-2 text-right">Base</th>
                              <th className="py-2 text-right">OT / Bonus</th>
                              <th className="py-2 text-right">Gross</th>
                              <th className="py-2 text-right">Unpaid Lv</th>
                              <th className="py-2 text-right">GDT ToS</th>
                              <th className="py-2 text-right">Emp NSSF</th>
                              <th className="py-2 text-right">Empr NSSF</th>
                              <th className="py-2 text-right">Net Pay</th>
                              <th className="py-2 text-right">Payslip</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {activeRun.items.map((it) => (
                              <tr key={it.id} className="hover:bg-slate-50">
                                <td className="py-2.5">
                                  <div className="font-semibold text-slate-900">
                                    {it.employee.firstName} {it.employee.lastName}
                                  </div>
                                  <div className="text-[10px] text-slate-500">
                                    {it.employee.employeeCode} • {it.employee.department}
                                    {it.employee.bankAccountLast4 ? ` • ••••${it.employee.bankAccountLast4}` : ''}
                                  </div>
                                </td>
                                <td className="py-2.5 text-right font-mono">{usd(it.proratedBaseUsd)}</td>
                                <td className="py-2.5 text-right font-mono text-indigo-700">
                                  {usd(it.overtimeUsd + it.bonusUsd + it.commissionUsd + it.allowancesUsd)}
                                </td>
                                <td className="py-2.5 text-right font-mono font-semibold">{usd(it.grossSalaryUsd)}</td>
                                <td className="py-2.5 text-right font-mono text-rose-600">
                                  {it.unpaidLeaveDeductionUsd > 0 ? `-${usd(it.unpaidLeaveDeductionUsd)}` : '—'}
                                </td>
                                <td className="py-2.5 text-right font-mono text-amber-700">
                                  <div>{usd(it.taxOnSalaryUsd)}</div>
                                  <div className="text-[10px] text-slate-400">{khr(it.taxOnSalaryKhr)}</div>
                                </td>
                                <td className="py-2.5 text-right font-mono text-sky-700">{usd(it.employeeNssfUsd)}</td>
                                <td className="py-2.5 text-right font-mono text-indigo-700">{usd(it.employerNssfUsd)}</td>
                                <td className="py-2.5 text-right font-mono font-bold text-emerald-700">{usd(it.netSalaryUsd)}</td>
                                <td className="py-2.5 text-right">
                                  <button
                                    type="button"
                                    onClick={() => downloadUrl(`/payroll/runs/${activeRun.id}/payslip/${it.id}/pdf`, { style: docStyle })}
                                    className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-indigo-600 hover:text-white"
                                  >
                                    <Icon name="picture_as_pdf" className="text-[14px]" />
                                    PDF
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ───────────────────────── ANALYTICS ───────────────────────── */}
        {section === 'analytics' && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
              <h2 className="mb-4 text-base font-bold text-slate-900">{km ? 'ចំណាយប្រាក់ខែតាមផ្នែក' : 'Monthly Base Cost by Department'}</h2>
              <div className="space-y-3">
                {(overviewQ.data?.byDepartment ?? []).map((d) => {
                  const total = (overviewQ.data?.byDepartment ?? []).reduce((s, x) => s + x.monthlyBaseUsd, 0) || 1;
                  const pct = Math.round((d.monthlyBaseUsd / total) * 100);
                  return (
                    <div key={d.department} className="space-y-1">
                      <div className="flex justify-between text-xs">
                        <span className="font-semibold text-slate-800">
                          {d.department} ({d.headcount})
                        </span>
                        <span className="font-mono font-bold text-indigo-700">
                          {usd(d.monthlyBaseUsd)} ({pct}%)
                        </span>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                        <div className="h-full rounded-full bg-indigo-600" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200/70">
              <h2 className="mb-4 text-base font-bold text-slate-900">{km ? 'សង្ខេបការចំណាយនិយោជក' : 'Employer Cost & Statutory Summary'}</h2>
              <div className="space-y-2 text-xs text-slate-600">
                <div className="flex justify-between rounded-xl bg-slate-50 p-3">
                  <span>Latest Approved Gross Salary</span>
                  <span className="font-mono font-bold text-slate-900">{usd(kpis?.latestPayrollGrossUsd ?? 0)}</span>
                </div>
                <div className="flex justify-between rounded-xl bg-indigo-50 p-3">
                  <span>Employer NSSF Contribution (5.4%)</span>
                  <span className="font-mono font-bold text-indigo-800">{usd(kpis?.latestEmployerNssfUsd ?? 0)}</span>
                </div>
                <div className="flex justify-between rounded-xl bg-amber-50 p-3">
                  <span>GDT Tax on Salary Withheld</span>
                  <span className="font-mono font-bold text-amber-800">{usd(kpis?.latestTaxOnSalaryUsd ?? 0)}</span>
                </div>
                <div className="flex justify-between rounded-xl bg-emerald-50 p-3">
                  <span>Total Employer Cost (Gross + Employer NSSF)</span>
                  <span className="font-mono font-bold text-emerald-800">
                    {usd((kpis?.latestPayrollGrossUsd ?? 0) + (kpis?.latestEmployerNssfUsd ?? 0))}
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ───────────────────────── MODALS ───────────────────────── */}

      <Modal open={empModal} onClose={() => setEmpModal(false)} title={km ? 'បន្ថែមបុគ្គលិកថ្មី' : 'Add New Employee'}>
        <form
          className="space-y-3 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            createEmpMut.mutate();
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold text-slate-700">First Name *</span>
              <input required value={empFirst} onChange={(e) => setEmpFirst(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700">Last Name *</span>
              <input required value={empLast} onChange={(e) => setEmpLast(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
            </label>
          </div>
          <label className="block">
            <span className="font-semibold text-slate-700">Khmer Name (ឈ្មោះជាភាសាខ្មែរ)</span>
            <input value={empKm} onChange={(e) => setEmpKm(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" placeholder="សុខ ដារ៉ា" />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-700">Department *</span>
                <Link to="/app/hr-config/departments" className="text-[10px] font-semibold text-indigo-600 hover:underline">Manage →</Link>
              </div>
              <select
                value={empDeptId}
                onChange={(e) => {
                  setEmpDeptId(e.target.value);
                  const found = (hrOrgQ.data?.departments ?? []).find((d) => d.id === e.target.value);
                  if (found) setEmpDept(found.name);
                }}
                className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"
              >
                <option value="">Select configured department…</option>
                {(hrOrgQ.data?.departments ?? []).filter((d) => d.isActive).map((d) => (
                  <option key={d.id} value={d.id}>{d.code} — {d.name}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-700">Position *</span>
                <Link to="/app/hr-config/positions" className="text-[10px] font-semibold text-indigo-600 hover:underline">Manage →</Link>
              </div>
              <select
                value={empPosId}
                onChange={(e) => {
                  setEmpPosId(e.target.value);
                  const found = (hrOrgQ.data?.positions ?? []).find((p) => p.id === e.target.value);
                  if (found) setEmpPos(found.title);
                }}
                className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"
              >
                <option value="">Select configured position…</option>
                {(hrOrgQ.data?.positions ?? []).filter((p) => p.isActive).map((p) => (
                  <option key={p.id} value={p.id}>{p.code} — {p.title}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold text-slate-700">Branch Location</span>
              <select value={empBranchId} onChange={(e) => setEmpBranchId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                <option value="">Head Office (Default)</option>
                {(hrOrgQ.data?.branches ?? []).map((b) => (
                  <option key={b.id} value={b.id}>{b.code} — {b.name}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700">Reporting Manager</span>
              <select value={empManagerId} onChange={(e) => setEmpManagerId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                <option value="">None</option>
                {(hrOrgQ.data?.managers ?? []).map((m) => (
                  <option key={m.id} value={m.id}>{m.employeeCode} — {m.name}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <label className="block">
              <span className="font-semibold text-slate-700">Salary Grade</span>
              <select value={empGradeId} onChange={(e) => setEmpGradeId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                <option value="">Open Band</option>
                {(hrOrgQ.data?.salaryGrades ?? []).map((g) => (
                  <option key={g.id} value={g.id}>{g.code} ({usd(g.minSalaryUsd)}–{usd(g.maxSalaryUsd)})</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700">Cost Center</span>
              <select value={empCcId} onChange={(e) => setEmpCcId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                <option value="">Auto from Dept</option>
                {(hrOrgQ.data?.costCenters ?? []).map((c) => (
                  <option key={c.id} value={c.id}>{c.code} — {c.name}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700">Hire Date</span>
              <input type="date" value={empHireDate} onChange={(e) => setEmpHireDate(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
            </label>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <label className="block">
              <span className="font-semibold text-slate-700">Base Salary (USD) *</span>
              <input type="number" step="0.01" required value={empSalary} onChange={(e) => setEmpSalary(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700">Pay Basis</span>
              <select value={empPayBasis} onChange={(e) => setEmpPayBasis(e.target.value as 'MONTHLY' | 'DAILY' | 'HOURLY')} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                <option value="MONTHLY">Monthly</option>
                <option value="DAILY">Daily</option>
                <option value="HOURLY">Hourly</option>
              </select>
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700">Type</span>
              <select value={empType} onChange={(e) => setEmpType(e.target.value as 'FULL_TIME' | 'PART_TIME' | 'CONTRACT' | 'INTERN')} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                <option value="FULL_TIME">Full-Time</option>
                <option value="PART_TIME">Part-Time</option>
                <option value="CONTRACT">Contract</option>
                <option value="INTERN">Intern</option>
              </select>
            </label>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <label className="block">
              <span className="font-semibold text-slate-700">Tax Residency</span>
              <select value={empResidency} onChange={(e) => setEmpResidency(e.target.value as 'RESIDENT' | 'NON_RESIDENT')} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                <option value="RESIDENT">Resident (0-20%)</option>
                <option value="NON_RESIDENT">Non-Resident (20%)</option>
              </select>
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700">Dependents</span>
              <input type="number" min="0" value={empDeps} onChange={(e) => setEmpDeps(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
            </label>
            <label className="flex items-center gap-2 pt-5">
              <input type="checkbox" checked={empSpouse} onChange={(e) => setEmpSpouse(e.target.checked)} />
              <span className="font-semibold text-slate-700">Spouse Relief</span>
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3">
            <label className="block">
              <span className="font-semibold text-slate-700">Bank Name</span>
              <input value={empBankName} onChange={(e) => setEmpBankName(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5" />
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700">Bank Account (Encrypted)</span>
              <input value={empBankAcct} onChange={(e) => setEmpBankAcct(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 font-mono" placeholder="001234567" />
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700">National ID (Encrypted)</span>
              <input value={empNatId} onChange={(e) => setEmpNatId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 font-mono" />
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700">NSSF Card # (Encrypted)</span>
              <input value={empNssf} onChange={(e) => setEmpNssf(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 font-mono" />
            </label>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setEmpModal(false)} className="rounded-xl px-4 py-2 font-semibold text-slate-600 hover:bg-slate-100">
              Cancel
            </button>
            <button type="submit" disabled={createEmpMut.isPending} className="rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white hover:bg-indigo-700">
              Save Employee
            </button>
          </div>
        </form>
      </Modal>

      {/* Transfer / Promotion / Assignment Modal (Preserves Historical Payroll) */}
      <Modal
        open={!!assignEmp}
        onClose={() => setAssignEmp(null)}
        title={assignEmp ? `${km ? 'ផ្ទេរ / ឡើងតួនាទី' : 'Transfer / Promote'}: ${assignEmp.employeeCode} — ${assignEmp.firstName} ${assignEmp.lastName}` : 'Assignment'}
      >
        {assignEmp && (
          <div className="space-y-4 text-xs">
            <div className="rounded-xl bg-indigo-50/70 px-3.5 py-2.5 text-[11px] text-indigo-900">
              Current: <strong>{assignEmp.department}</strong> • <strong>{assignEmp.position}</strong> • <strong>{usd(assignEmp.baseSalary)}</strong>. Past approved payroll runs remain unchanged.
            </div>
            <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), assignEmpMut.mutate())}>
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="font-semibold text-slate-700">Change Type *</span>
                  <select value={asgType} onChange={(e) => setAsgType(e.target.value as 'TRANSFER' | 'PROMOTION' | 'SALARY_CHANGE' | 'REORG')} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                    <option value="TRANSFER">Department / Branch Transfer</option>
                    <option value="PROMOTION">Promotion</option>
                    <option value="SALARY_CHANGE">Salary Adjustment</option>
                    <option value="REORG">Reorganization</option>
                  </select>
                </label>
                <label className="block">
                  <span className="font-semibold text-slate-700">Effective Date *</span>
                  <input type="date" required value={asgEffDate} onChange={(e) => setAsgEffDate(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
                </label>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="font-semibold text-slate-700">New Department</span>
                  <select value={asgDeptId} onChange={(e) => setAsgDeptId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                    <option value="">Keep current ({assignEmp.department})</option>
                    {(hrOrgQ.data?.departments ?? []).filter((d) => d.isActive).map((d) => (
                      <option key={d.id} value={d.id}>{d.code} — {d.name}</option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className="font-semibold text-slate-700">New Position</span>
                  <select value={asgPosId} onChange={(e) => setAsgPosId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                    <option value="">Keep current ({assignEmp.position})</option>
                    {(hrOrgQ.data?.positions ?? [])
                      .filter((p) => p.isActive && (!asgDeptId || !p.allowedDepartmentIds?.length || p.allowedDepartmentIds.includes(asgDeptId)))
                      .map((p) => (
                        <option key={p.id} value={p.id}>{p.code} — {p.title}</option>
                      ))}
                  </select>
                </label>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <label className="block">
                  <span className="font-semibold text-slate-700">Branch</span>
                  <select value={asgBranchId} onChange={(e) => setAsgBranchId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                    <option value="">Keep current</option>
                    {(hrOrgQ.data?.branches ?? []).map((b) => (
                      <option key={b.id} value={b.id}>{b.code} — {b.name}</option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className="font-semibold text-slate-700">Salary Grade</span>
                  <select value={asgGradeId} onChange={(e) => setAsgGradeId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                    <option value="">Unchanged</option>
                    {(hrOrgQ.data?.salaryGrades ?? []).map((g) => (
                      <option key={g.id} value={g.id}>{g.code} — {g.name}</option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className="font-semibold text-slate-700">Base Salary (USD)</span>
                  <input type="number" step="0.01" value={asgSalary} onChange={(e) => setAsgSalary(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
                </label>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="font-semibold text-slate-700">Reporting Manager</span>
                  <select value={asgManagerId} onChange={(e) => setAsgManagerId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                    <option value="">Keep / None</option>
                    {(hrOrgQ.data?.managers ?? []).filter((m) => m.id !== assignEmp.id).map((m) => (
                      <option key={m.id} value={m.id}>{m.employeeCode} — {m.name}</option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className="font-semibold text-slate-700">Cost Center</span>
                  <select value={asgCcId} onChange={(e) => setAsgCcId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                    <option value="">Auto from Dept</option>
                    {(hrOrgQ.data?.costCenters ?? []).map((c) => (
                      <option key={c.id} value={c.id}>{c.code} — {c.name}</option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="block">
                <span className="font-semibold text-slate-700">Reason / Notes</span>
                <input value={asgNotes} onChange={(e) => setAsgNotes(e.target.value)} placeholder="e.g. Q4 promotion & department transfer" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
              </label>
              <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => setAssignEmp(null)} className="rounded-xl px-4 py-2 font-semibold text-slate-600 hover:bg-slate-100">Cancel</button>
                <button type="submit" disabled={assignEmpMut.isPending} className="rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white hover:bg-indigo-700">Save Assignment</button>
              </div>
            </form>

            {(empHistoryQ.data?.items ?? []).length > 0 && (
              <div className="border-t border-slate-100 pt-3">
                <div className="mb-2 text-[11px] font-bold uppercase text-slate-400">Effective-Dated Assignment History</div>
                <div className="max-h-36 space-y-1.5 overflow-y-auto">
                  {empHistoryQ.data!.items.map((h) => (
                    <div key={h.id} className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-1.5 text-[11px]">
                      <div>
                        <span className="font-bold text-indigo-700">{h.changeType}</span> · {h.departmentName} / {h.positionTitle} ({usd(h.baseSalaryUsd)})
                      </div>
                      <span className="font-mono text-[10px] text-slate-400">{new Date(h.effectiveDate).toISOString().slice(0, 10)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>

      <Modal open={attModal} onClose={() => setAttModal(false)} title="Log Attendance & Overtime">
        <form
          className="space-y-3 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            createAttMut.mutate();
          }}
        >
          <label className="block">
            <span className="font-semibold text-slate-700">Employee *</span>
            <select required value={attEmpId} onChange={(e) => setAttEmpId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
              <option value="">Select employee…</option>
              {employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.employeeCode} — {e.firstName} {e.lastName}
                </option>
              ))}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold text-slate-700">Work Date</span>
              <input type="date" required value={attDate} onChange={(e) => setAttDate(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700">Status</span>
              <select value={attStatus} onChange={(e) => setAttStatus(e.target.value as 'PRESENT' | 'LATE' | 'ABSENT' | 'PAID_LEAVE' | 'UNPAID_LEAVE' | 'HOLIDAY')} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                <option value="PRESENT">Present</option>
                <option value="LATE">Late</option>
                <option value="ABSENT">Absent</option>
                <option value="PAID_LEAVE">Paid Leave</option>
                <option value="UNPAID_LEAVE">Unpaid Leave</option>
                <option value="HOLIDAY">Public Holiday</option>
              </select>
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold text-slate-700">Check-In</span>
              <input value={attCheckIn} onChange={(e) => setAttCheckIn(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700">Check-Out</span>
              <input value={attCheckOut} onChange={(e) => setAttCheckOut(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold text-slate-700">Overtime Hours</span>
              <input type="number" step="0.5" min="0" value={attOtHours} onChange={(e) => setAttOtHours(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700">OT Multiplier</span>
              <select value={attOtMult} onChange={(e) => setAttOtMult(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                <option value="1.5">1.5× (Normal OT)</option>
                <option value="2">2.0× (Night / Holiday OT)</option>
              </select>
            </label>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setAttModal(false)} className="rounded-xl px-4 py-2 font-semibold text-slate-600 hover:bg-slate-100">
              Cancel
            </button>
            <button type="submit" disabled={createAttMut.isPending} className="rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white hover:bg-indigo-700">
              Save Attendance
            </button>
          </div>
        </form>
      </Modal>

      <Modal open={leaveModal} onClose={() => setLeaveModal(false)} title="Submit Leave Request">
        <form
          className="space-y-3 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            createLeaveMut.mutate();
          }}
        >
          <label className="block">
            <span className="font-semibold text-slate-700">Employee *</span>
            <select required value={leaveEmpId} onChange={(e) => setLeaveEmpId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
              <option value="">Select employee…</option>
              {employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.employeeCode} — {e.firstName} {e.lastName}
                </option>
              ))}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold text-slate-700">Leave Type</span>
              <select value={leaveType} onChange={(e) => setLeaveType(e.target.value as 'ANNUAL' | 'SICK' | 'SPECIAL' | 'MATERNITY' | 'UNPAID')} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                <option value="ANNUAL">Annual Leave (Paid)</option>
                <option value="SICK">Sick Leave (Paid)</option>
                <option value="SPECIAL">Special Leave (Paid)</option>
                <option value="MATERNITY">Maternity Leave</option>
                <option value="UNPAID">Unpaid Leave (Deducted if Approved)</option>
              </select>
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700">Days</span>
              <input type="number" step="0.5" min="0.5" required value={leaveDays} onChange={(e) => setLeaveDays(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold text-slate-700">Start Date</span>
              <input type="date" required value={leaveStart} onChange={(e) => setLeaveStart(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700">End Date</span>
              <input type="date" required value={leaveEnd} onChange={(e) => setLeaveEnd(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
            </label>
          </div>
          <label className="block">
            <span className="font-semibold text-slate-700">Reason</span>
            <input value={leaveReason} onChange={(e) => setLeaveReason(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setLeaveModal(false)} className="rounded-xl px-4 py-2 font-semibold text-slate-600 hover:bg-slate-100">
              Cancel
            </button>
            <button type="submit" disabled={createLeaveMut.isPending} className="rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white hover:bg-indigo-700">
              Submit Leave
            </button>
          </div>
        </form>
      </Modal>

      <Modal open={runModal} onClose={() => setRunModal(false)} title="Generate Draft Payroll Run">
        <form
          className="space-y-3 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            generateRunMut.mutate();
          }}
        >
          <label className="block">
            <span className="font-semibold text-slate-700">Payroll Period (YYYY-MM) *</span>
            <input required pattern="\d{4}-\d{2}" value={runPeriod} onChange={(e) => setRunPeriod(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" placeholder="2026-11" />
          </label>
          <label className="block">
            <span className="font-semibold text-slate-700">GDT Exchange Rate (KHR per 1 USD)</span>
            <input type="number" required value={runRate} onChange={(e) => setRunRate(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" />
          </label>
          <p className="rounded-xl bg-slate-50 p-3 text-[11px] text-slate-600">
            Calculates base salary (with part-month pro-rating), overtime (1.5×/2.0×), approved unpaid leave deductions, Cambodia GDT Tax on Salary brackets + family relief, and NSSF contributions (400k–1.2M KHR ceiling).
          </p>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setRunModal(false)} className="rounded-xl px-4 py-2 font-semibold text-slate-600 hover:bg-slate-100">
              Cancel
            </button>
            <button type="submit" disabled={generateRunMut.isPending} className="rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white hover:bg-indigo-700">
              Calculate Draft Payroll
            </button>
          </div>
        </form>
      </Modal>

      <Modal open={Boolean(payRun)} onClose={() => setPayRun(null)} title="Confirm Salary Payment Release">
        {payRun && (
          <form
            className="space-y-3 text-xs"
            onSubmit={(e) => {
              e.preventDefault();
              payRunMut.mutate();
            }}
          >
            <div className="rounded-xl bg-emerald-50 p-3 text-emerald-900">
              <div className="font-bold">
                {payRun.runNumber} ({payRun.periodKey}) — Net Payable: {usd(payRun.totalNetUsd)}
              </div>
              <div className="mt-0.5 text-[11px]">
                Confirming payment will post the GL settlement entry (Dr 2400 Salaries Payable / Cr {payMethod === 'CASH' ? '1010 Cash' : '1020 Bank'}) and prevent duplicate payments.
              </div>
            </div>
            <label className="block">
              <span className="font-semibold text-slate-700">Payment Method</span>
              <select value={payMethod} onChange={(e) => setPayMethod(e.target.value as 'BANK_TRANSFER' | 'CASH' | 'KHQR')} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                <option value="BANK_TRANSFER">Bank Transfer (ABA / ACLEDA / Wing)</option>
                <option value="KHQR">KHQR / Bakong</option>
                <option value="CASH">Cash on Hand</option>
              </select>
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700">Verified Bank / Receipt Reference *</span>
              <input required value={payRef} onChange={(e) => setPayRef(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-mono" placeholder="ABA-BATCH-20261125" />
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setPayRun(null)} className="rounded-xl px-4 py-2 font-semibold text-slate-600 hover:bg-slate-100">
                Cancel
              </button>
              <button type="submit" disabled={payRunMut.isPending} className="rounded-xl bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-700">
                Confirm &amp; Post Payment
              </button>
            </div>
          </form>
        )}
      </Modal>

      <Modal open={Boolean(portalEmp)} onClose={() => setPortalEmp(null)} title="Employee Self-Service Account Link">
        {portalEmp && (
          <div className="space-y-4 text-xs">
            <div className="rounded-2xl bg-indigo-50 p-3 text-indigo-950">
              <div className="font-bold">
                {portalEmp.employeeCode} — {portalEmp.firstName} {portalEmp.lastName}
              </div>
              <div className="mt-0.5 text-[11px]">
                Uses an Employee Self-Service seat (separate from Business seats). Employees set their own private password via activation link — admins never see or store plaintext passwords.
              </div>
            </div>
            {portalActivationPath ? (
              <div className="space-y-2 rounded-2xl bg-emerald-50 p-4 text-emerald-950 ring-1 ring-emerald-200">
                <div className="font-bold">Activation Link Ready (valid 72 hours):</div>
                <input readOnly value={portalActivationPath} className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 font-mono text-[11px]" />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(portalActivationPath);
                      toast.success('Activation link copied to clipboard');
                    }}
                    className="rounded-xl bg-emerald-600 px-3.5 py-1.5 font-bold text-white"
                  >
                    Copy Activation Link
                  </button>
                  <button type="button" onClick={() => setPortalEmp(null)} className="rounded-xl px-3 py-1.5 font-semibold text-slate-600">
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  linkPortalMut.mutate();
                }}
              >
                <label className="block">
                  <span className="font-semibold text-slate-700">Onboarding Mode</span>
                  <select value={portalMode} onChange={(e) => setPortalMode(e.target.value as typeof portalMode)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2">
                    <option value="INVITE_ACTIVATION">Invite via Secure Email Activation Link (Recommended)</option>
                    <option value="LINK_EXISTING">Link Existing AutoBooks User Account</option>
                  </select>
                </label>
                <label className="block">
                  <span className="font-semibold text-slate-700">Employee Email Address *</span>
                  <input type="email" required value={portalEmail} onChange={(e) => setPortalEmail(e.target.value)} placeholder="employee@company.com" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2" />
                </label>
                <div className="flex justify-end gap-2 pt-2">
                  <button type="button" onClick={() => setPortalEmp(null)} className="rounded-xl px-4 py-2 font-semibold text-slate-600">Cancel</button>
                  <button type="submit" disabled={linkPortalMut.isPending} className="rounded-xl bg-indigo-600 px-4 py-2 font-bold text-white hover:bg-indigo-700">
                    {portalMode === 'INVITE_ACTIVATION' ? 'Generate Activation Link' : 'Link Existing User'}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </Modal>
    </UserShell>
  );
}
