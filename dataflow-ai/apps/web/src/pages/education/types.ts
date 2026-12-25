/** Shared types for the Short Courses screens (staff side). */

export interface PlanStep {
  label: string;
  pct: number;
  dueDate: string | null;
}

export interface ClassSummary {
  id: string;
  courseId: string;
  name: string;
  slug: string;
  status: 'DRAFT' | 'OPEN' | 'CLOSED' | 'FINISHED';
  startDate: string | null;
  endDate: string | null;
  schedule: string | null;
  teacherName: string | null;
  location: string | null;
  capacity: number | null;
  price: number;
  currency: string;
  earlyBirdPrice: number | null;
  earlyBirdUntil: string | null;
  installmentPlan: PlanStep[];
  requireApproval: boolean;
  pageViews: number;
  seatsTaken: number;
  waitlist: number;
  billed: number;
  collected: number;
  publicPath: string;
  _count: { sessions: number };
}

export interface Course {
  id: string;
  title: string;
  titleKm: string | null;
  category: string | null;
  description: string | null;
  descriptionKm: string | null;
  posterUrl: string | null;
  certificateEnabled: boolean;
  isActive: boolean;
  legacyKey: string | null;
  classes: ClassSummary[];
}

export interface School {
  name: string;
  nameKm: string | null;
  logoUrl: string | null;
  phone: string | null;
  address: string | null;
}

export interface Overview {
  school: School;
  telegramConnected: boolean;
  courses: Course[];
}

export interface InstallmentRow {
  label: string;
  amount: number;
  dueDate: string | null;
  paid: number;
  remaining: number;
  due: boolean;
  overdue: boolean;
  status: 'PAID' | 'PARTIAL' | 'UNPAID';
}

export interface Enrollment {
  id: string;
  status: 'PENDING_APPROVAL' | 'PENDING_PAYMENT' | 'ENROLLED' | 'WAITLIST' | 'CANCELLED' | 'COMPLETED';
  statusNote: string | null;
  source: 'PUBLIC_LINK' | 'STAFF';
  isMinor: boolean;
  experienceLevel: string | null;
  experience: string | null;
  listPrice: number;
  discountAmount: number;
  discountReason: string | null;
  total: number;
  paidAmount: number;
  paymentStatus: 'UNPAID' | 'PARTIAL' | 'PAID';
  payPlan: 'FULL' | 'INSTALLMENTS';
  installments: InstallmentRow[];
  amountDueNow: number;
  overdueAmount: number;
  nextDueDate: string | null;
  paymentClaimedAt: string | null;
  paymentClaimNote: string | null;
  registrationDocumentId: string | null;
  certificateNo: string | null;
  certificateIssuedAt: string | null;
  certificateVerifyUrl: string | null;
  attended: number;
  attendancePct: number | null;
  proofs: number;
  payPath: string | null;
  createdAt: string;
  trainee: { id: string; code: string; fullName: string; phone: string; telegram: string | null; gender: string | null; guardianName: string | null; guardianPhone: string | null };
  payments: { id: string; amount: number; method: string; reference: string | null; receiptDocumentId: string | null; recordedByName: string | null; createdAt: string }[];
}

export interface Session {
  id: string;
  seq: number;
  title: string | null;
  startsAt: string;
  attendance: { enrollmentId: string; status: string; method: string; checkedInAt: string }[];
}

export interface ClassDetail {
  class: ClassSummary & { course: Course; sessions: Session[] };
  publicPath: string;
  seatsTaken: number;
  attendance: { totalSessions: number; held: number };
  enrollments: Enrollment[];
}

export const EXPERIENCE: Record<string, { en: string; km: string }> = {
  NONE: { en: 'No experience', km: 'មិនទាន់មានបទពិសោធន៍' },
  BEGINNER: { en: 'Beginner', km: 'កម្រិតដំបូង' },
  INTERMEDIATE: { en: 'Intermediate', km: 'កម្រិតមធ្យម' },
  ADVANCED: { en: 'Advanced', km: 'កម្រិតខ្ពស់' },
};

export const STATUS_LABEL: Record<Enrollment['status'], { label: string; cls: string }> = {
  PENDING_APPROVAL: { label: 'Waiting for you to accept', cls: 'bg-violet-100 text-violet-800' },
  PENDING_PAYMENT: { label: 'Waiting for payment', cls: 'bg-amber-100 text-amber-800' },
  ENROLLED: { label: 'Enrolled', cls: 'bg-emerald-100 text-emerald-800' },
  WAITLIST: { label: 'Waitlist', cls: 'bg-sky-100 text-sky-800' },
  CANCELLED: { label: 'Cancelled', cls: 'bg-surface-container text-outline' },
  COMPLETED: { label: 'Completed', cls: 'bg-indigo-100 text-indigo-800' },
};

export const CLASS_STATUS: Record<ClassSummary['status'], { label: string; cls: string }> = {
  DRAFT: { label: 'Draft', cls: 'bg-surface-container text-on-surface-variant' },
  OPEN: { label: 'Open for registration', cls: 'bg-emerald-100 text-emerald-800' },
  CLOSED: { label: 'Registration closed', cls: 'bg-amber-100 text-amber-800' },
  FINISHED: { label: 'Finished', cls: 'bg-indigo-100 text-indigo-800' },
};

export const money = (n: number, currency = 'USD') => (currency === 'KHR' ? `${Math.round(n).toLocaleString('en-US')} ៛` : `$${(Number(n) || 0).toFixed(2)}`);
export const fmtDay = (d: string | null | undefined) => (d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
export const fullUrl = (path: string) => `${window.location.origin}${path}`;
