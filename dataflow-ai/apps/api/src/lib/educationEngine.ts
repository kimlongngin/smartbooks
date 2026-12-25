import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { Prisma } from '@prisma/client';
import { prisma, HttpError } from './core';
import { ensureWorkspaceDocumentPresets, nextDocumentNumber, resolveKhmerFonts, KHMER_CHAR_RE, KHMER_RUN_SPLIT_RE } from './documentStudioEngine';
import { postJournalEntry, postTuitionDocumentToLedger, reverseJournalEntry } from './accountingEngine';
import { decryptToken } from './commerceEngine';
import { normalizePhone } from './salesInboxEngine';
import { COMPANY_ASSETS_DIR, publicWebUrl } from './payLinks';

/**
 * Short courses: a course runs as many classes (intakes). Students register (public link or staff), pay in full
 * or in installments through a pay link, check in to sessions by QR, and get a certificate with a verify QR.
 */

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
/** Registrations that hold a seat (waiting to be accepted counts, so a class can't be over-filled). */
export const SEAT_STATUSES = ['PENDING_APPROVAL', 'PENDING_PAYMENT', 'ENROLLED', 'COMPLETED'];
export const EXPERIENCE_LEVELS = ['NONE', 'BEGINNER', 'INTERMEDIATE', 'ADVANCED'] as const;
export const EXPERIENCE_LABELS: Record<string, string> = { NONE: 'No experience', BEGINNER: 'Beginner', INTERMEDIATE: 'Intermediate', ADVANCED: 'Advanced' };

// ───────────────────────── School branding ─────────────────────────

export async function getEducationSettings(companyId: string) {
  return prisma.educationSetting.findUnique({ where: { companyId } });
}

/** The school's own name and contacts (falls back to the company). */
export async function schoolBrand(companyId: string) {
  const [s, c] = await Promise.all([
    getEducationSettings(companyId),
    prisma.company.findUnique({ where: { id: companyId }, select: { name: true, displayName: true, phone: true, address: true, logoUrl: true } }),
  ]);
  const companyName = c?.displayName || c?.name || 'School';
  return {
    name: s?.schoolName?.trim() || companyName,
    nameKm: s?.schoolNameKm?.trim() || null,
    logoUrl: s?.schoolLogoUrl || null,
    phone: s?.schoolPhone || c?.phone || null,
    address: s?.schoolAddress || c?.address || null,
  };
}

// ───────────────────────── Prices & installments ─────────────────────────

export interface PlanStep {
  label: string;
  pct: number;
  dueDate: string | null; // null = at registration
}
export interface Installment {
  label: string;
  amount: number;
  dueDate: string | null;
}

export function priceNow(cls: { price: number; earlyBirdPrice: number | null; earlyBirdUntil: Date | null }, now = new Date()) {
  const early = cls.earlyBirdPrice !== null && cls.earlyBirdUntil !== null && now.getTime() <= cls.earlyBirdUntil.getTime();
  return { price: early ? cls.earlyBirdPrice! : cls.price, earlyBird: early };
}

export function parsePlan(raw: unknown): PlanStep[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((s) => s as PlanStep)
    .filter((s) => s && typeof s.pct === 'number' && s.pct > 0)
    .map((s) => ({ label: String(s.label || 'Installment').slice(0, 60), pct: s.pct, dueDate: s.dueDate || null }));
}

export function validatePlan(plan: PlanStep[]) {
  if (plan.length === 0) return;
  const sum = r2(plan.reduce((a, s) => a + s.pct, 0));
  if (Math.abs(sum - 100) > 0.01) throw new HttpError(400, `Installment percentages must add up to 100% (now ${sum}%).`);
  if (plan.length > 12) throw new HttpError(400, 'Up to 12 installments.');
}

export function buildInstallments(total: number, plan: PlanStep[], payPlan: 'FULL' | 'INSTALLMENTS'): Installment[] {
  if (payPlan === 'FULL' || plan.length <= 1) return [{ label: 'Full payment', amount: r2(total), dueDate: null }];
  let used = 0;
  return plan.map((s, i) => {
    const amount = i === plan.length - 1 ? r2(total - used) : r2((total * s.pct) / 100);
    used = r2(used + amount);
    return { label: s.label, amount, dueDate: s.dueDate };
  });
}

/** Same schedule for a new total (e.g. after a discount), keeping labels and dates. */
export function rescaleInstallments(items: Installment[], newTotal: number): Installment[] {
  const old = items.reduce((a, i) => a + i.amount, 0) || 1;
  let used = 0;
  return items.map((it, i) => {
    const amount = i === items.length - 1 ? r2(newTotal - used) : r2((newTotal * it.amount) / old);
    used = r2(used + amount);
    return { ...it, amount };
  });
}

/** Payments fill installments in order; shows what's paid, due now, overdue, and next. */
export function installmentStatus(items: Installment[], paidAmount: number, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  let left = paidAmount;
  const rows = items.map((it) => {
    const paid = r2(Math.min(it.amount, Math.max(0, left)));
    left = r2(left - paid);
    const remaining = r2(it.amount - paid);
    const due = !it.dueDate || it.dueDate <= today;
    return { ...it, paid, remaining, due, overdue: Boolean(it.dueDate && it.dueDate < today && remaining > 0.005), status: remaining <= 0.005 ? 'PAID' : paid > 0 ? 'PARTIAL' : 'UNPAID' };
  });
  const amountDueNow = r2(rows.filter((r) => r.due).reduce((a, r) => a + r.remaining, 0));
  const firstUnpaid = rows.find((r) => r.remaining > 0.005);
  return {
    rows,
    amountDueNow,
    overdueAmount: r2(rows.filter((r) => r.overdue).reduce((a, r) => a + r.remaining, 0)),
    nextAmount: amountDueNow > 0 ? amountDueNow : r2(firstUnpaid?.remaining ?? 0),
    nextDueDate: firstUnpaid?.dueDate ?? null,
  };
}

export function asInstallments(raw: Prisma.JsonValue): Installment[] {
  return Array.isArray(raw) ? (raw as unknown as Installment[]) : [];
}

// ───────────────────────── Slugs, students, seats ─────────────────────────

export function classSlug(courseTitle: string, className: string) {
  const base = `${courseTitle}-${className}`
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `${base || 'class'}-${randomBytes(3).toString('hex')}`;
}

export interface TraineeInput {
  fullName: string;
  phone: string;
  telegram?: string | null;
  gender?: string | null;
  guardianName?: string | null;
  guardianPhone?: string | null;
}

/** One student per phone number per company; newer details update the record. */
export async function upsertTrainee(companyId: string, t: TraineeInput) {
  const phoneKey = normalizePhone(t.phone);
  if (!phoneKey) throw new HttpError(400, 'Please enter a valid phone number.');
  const data = {
    fullName: t.fullName.trim(),
    phone: t.phone.trim(),
    ...(t.telegram ? { telegram: t.telegram.trim() } : {}),
    ...(t.gender ? { gender: t.gender } : {}),
    ...(t.guardianName ? { guardianName: t.guardianName.trim() } : {}),
    ...(t.guardianPhone ? { guardianPhone: t.guardianPhone.trim() } : {}),
  };
  const existing = await prisma.trainee.findUnique({ where: { companyId_phoneKey: { companyId, phoneKey } } });
  if (existing) return prisma.trainee.update({ where: { id: existing.id }, data });
  const code = await nextDocumentNumber(companyId, 'TRAINEE', 'STU');
  try {
    return await prisma.trainee.create({ data: { companyId, phoneKey, code, ...data } });
  } catch (e) {
    if ((e as { code?: string }).code === 'P2002') return prisma.trainee.findUniqueOrThrow({ where: { companyId_phoneKey: { companyId, phoneKey } } });
    throw e;
  }
}

export async function seatsTaken(classId: string) {
  return prisma.courseEnrollment.count({ where: { classId, status: { in: SEAT_STATUSES } } });
}

// ───────────────────────── Enrolment ─────────────────────────

export interface EnrollInput {
  companyId: string;
  classId: string;
  trainee: TraineeInput;
  isMinor?: boolean;
  experienceLevel?: string | null;
  experience?: string | null;
  payPlan?: 'FULL' | 'INSTALLMENTS';
  source: 'PUBLIC_LINK' | 'STAFF';
  actor?: { id: string; name: string } | null;
  publicOnly?: boolean; // public link: class must be OPEN
}

/** Registers a student in a class: waitlist when full; otherwise a registration (fee) document and a pay link. */
export async function enrollTrainee(input: EnrollInput) {
  const cls = await prisma.courseClass.findFirst({ where: { id: input.classId, companyId: input.companyId }, include: { course: true } });
  if (!cls) throw new HttpError(404, 'Class not found');
  if (input.publicOnly && cls.status !== 'OPEN') throw new HttpError(409, 'Registration for this class is closed.');
  if (cls.status === 'FINISHED') throw new HttpError(409, 'This class has finished.');
  if (input.isMinor && !input.trainee.guardianName?.trim()) throw new HttpError(400, "Please give a parent or guardian's name for students under 18.");

  const trainee = await upsertTrainee(input.companyId, input.trainee);
  const existing = await prisma.courseEnrollment.findUnique({ where: { classId_traineeId: { classId: cls.id, traineeId: trainee.id } } });
  if (existing && existing.status !== 'CANCELLED') return { enrollment: existing, created: false };

  const full = cls.capacity !== null && (await seatsTaken(cls.id)) >= cls.capacity;
  const { price } = priceNow(cls);
  const plan = parsePlan(cls.installmentPlan);
  const payPlan = input.payPlan === 'INSTALLMENTS' && plan.length > 1 ? 'INSTALLMENTS' : 'FULL';
  const data = {
    companyId: input.companyId,
    classId: cls.id,
    traineeId: trainee.id,
    // Online registrations wait for staff to accept them when the class asks for it
    status: full ? 'WAITLIST' : cls.requireApproval && input.source === 'PUBLIC_LINK' ? 'PENDING_APPROVAL' : 'PENDING_PAYMENT',
    statusNote: null,
    source: input.source,
    isMinor: Boolean(input.isMinor),
    experienceLevel: input.experienceLevel ?? null,
    experience: input.experience?.trim() || null,
    listPrice: price,
    discountAmount: 0,
    discountReason: null,
    total: price,
    paidAmount: 0,
    paymentStatus: 'UNPAID',
    payPlan,
    installments: buildInstallments(price, plan, payPlan) as unknown as Prisma.InputJsonValue,
    paymentLinkToken: randomBytes(18).toString('base64url'),
    paymentClaimedAt: null,
    paymentClaimNote: null,
    registrationDocumentId: null,
  };
  const enrollment = existing
    ? await prisma.courseEnrollment.update({ where: { id: existing.id }, data })
    : await prisma.courseEnrollment.create({ data });
  if (enrollment.status === 'PENDING_PAYMENT') await issueRegistrationDocument(enrollment.id, input.actor ?? null);

  void notifyTelegram(input.companyId, 'registration', registrationAlert(cls.course.title, cls.name, trainee, enrollment.status, input));
  return { enrollment: await prisma.courseEnrollment.findUniqueOrThrow({ where: { id: enrollment.id } }), created: true };
}

function registrationAlert(course: string, cls: string, t: { fullName: string; phone: string; telegram: string | null }, status: string, input: EnrollInput) {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return [
    status === 'WAITLIST'
      ? '⏳ <b>Waitlist</b> (class is full)'
      : status === 'PENDING_APPROVAL'
        ? '📝 <b>New registration — please accept or reject it</b> in Short Courses'
        : '🎓 <b>New registration</b>',
    `<b>${esc(t.fullName)}</b> · ${esc(t.phone)}${t.telegram ? ` · ${esc(t.telegram)}` : ''}`,
    `${esc(course)} — ${esc(cls)}`,
    input.experienceLevel ? `Experience: ${EXPERIENCE_LABELS[input.experienceLevel] ?? input.experienceLevel}${input.experience ? ` — ${esc(input.experience.slice(0, 200))}` : ''}` : '',
    input.isMinor ? `Under 18 · guardian: ${esc(input.trainee.guardianName ?? '')} ${esc(input.trainee.guardianPhone ?? '')}` : '',
    `Via ${input.source === 'PUBLIC_LINK' ? 'registration link' : 'staff'}`,
  ]
    .filter(Boolean)
    .join('\n');
}

/** The registration form + fee (a School Registration document) — and its accounts entry. */
export async function issueRegistrationDocument(enrollmentId: string, actor: { id: string; name: string } | null) {
  const e = await prisma.courseEnrollment.findUniqueOrThrow({ where: { id: enrollmentId }, include: { trainee: true, class: { include: { course: true } } } });
  if (e.registrationDocumentId) return e.registrationDocumentId;
  await ensureWorkspaceDocumentPresets(e.companyId, actor?.id);
  const [tpl, comp, brand] = await Promise.all([
    prisma.documentTemplate.findFirst({ where: { companyId: e.companyId, docType: 'SCHOOL_REGISTRATION', status: 'PUBLISHED' }, orderBy: { createdAt: 'asc' } }),
    prisma.company.findUnique({ where: { id: e.companyId }, select: { taxIdentifier: true } }),
    schoolBrand(e.companyId),
  ]);
  if (!tpl) throw new HttpError(500, 'No published School Registration template found in Document Studio');
  const docNumber = await nextDocumentNumber(e.companyId, 'SCHOOL_REGISTRATION', 'REG');
  const date = e.createdAt.toISOString().slice(0, 10);
  const courseLabel = `${e.class.course.title} — ${e.class.name}`;
  const snapshotData = {
    company: { name: brand.name, tin: comp?.taxIdentifier || '', phone: brand.phone || '', address: brand.address || '', currency: e.class.currency, exchangeRateKhr: 4100 },
    student: {
      id: e.trainee.code,
      name: e.trainee.fullName,
      grade: courseLabel,
      course: courseLabel,
      registration_date: date,
      guardian: e.trainee.guardianName ? `${e.trainee.guardianName}${e.trainee.guardianPhone ? ` (${e.trainee.guardianPhone})` : ''}` : '—',
      phone: e.trainee.phone,
      telegram: e.trainee.telegram || '',
    },
    invoice: { number: docNumber, date, due_date: date, total: `$${e.total.toFixed(2)}`, currency: e.class.currency },
    class: { schedule: e.class.schedule || '', start: e.class.startDate?.toISOString().slice(0, 10) || '', teacher: e.class.teacherName || '' },
    items: [{ name: courseLabel, quantity: 1, unit_price: e.listPrice, total: e.listPrice }],
  };
  const doc = await prisma.generatedDocument.create({
    data: {
      companyId: e.companyId,
      templateId: tpl.id,
      templateVersion: tpl.currentVersion,
      documentNumber: docNumber,
      docType: 'SCHOOL_REGISTRATION',
      title: `Registration ${docNumber} — ${e.trainee.fullName} (${courseLabel})`,
      status: 'ISSUED',
      paymentStatus: 'UNPAID',
      paperSize: tpl.paperSize,
      orientation: tpl.orientation,
      language: tpl.language,
      currency: e.class.currency,
      subtotal: e.listPrice,
      discountAmount: e.discountAmount,
      taxAmount: 0,
      totalAmount: e.total,
      paidAmount: 0,
      counterpartyName: e.trainee.fullName,
      sourceType: 'COURSE_ENROLLMENT',
      sourceId: e.id,
      idempotencyKey: `enroll-reg:${e.id}`,
      snapshotData: snapshotData as unknown as Prisma.InputJsonValue,
      snapshotLayout: tpl.layout as Prisma.InputJsonValue,
      snapshotBranding: tpl.branding as Prisma.InputJsonValue,
      createdById: actor?.id ?? null,
      createdByName: actor?.name ?? 'Registration link',
      issuedAt: new Date(),
    },
  });
  await prisma.courseEnrollment.update({ where: { id: e.id }, data: { registrationDocumentId: doc.id } });
  // Fee owed: Dr Receivable, Cr Tuition revenue (or deferred) — payments are posted one by one below
  await postTuitionDocumentToLedger(e.companyId, { ...doc, paidAmount: 0 }, actor?.id, actor?.name).catch(() => null);
  return doc.id;
}

// ───────────────────────── Payments ─────────────────────────

export async function recordEnrollmentPayment(
  companyId: string,
  enrollmentId: string,
  p: { amount: number; method: string; reference?: string | null },
  actor: { id: string; name: string },
) {
  const e = await prisma.courseEnrollment.findFirst({ where: { id: enrollmentId, companyId }, include: { trainee: true, class: { include: { course: true } } } });
  if (!e) throw new HttpError(404, 'Registration not found');
  if (e.status === 'PENDING_APPROVAL') throw new HttpError(409, 'Accept this registration before taking payment.');
  if (e.status === 'CANCELLED' || e.status === 'WAITLIST') throw new HttpError(409, 'Move the student into the class before taking payment.');
  const balance = r2(e.total - e.paidAmount);
  if (balance <= 0) throw new HttpError(409, 'This student has already paid in full.');
  if (p.amount > balance + 0.009) throw new HttpError(400, `The balance is $${balance.toFixed(2)}; you can't take more than that.`);
  const docId = e.registrationDocumentId ?? (await issueRegistrationDocument(e.id, actor));

  const newPaid = r2(e.paidAmount + p.amount);
  const paymentStatus = newPaid + 0.009 >= e.total ? 'PAID' : 'PARTIAL';
  const payment = await prisma.$transaction(async (tx) => {
    const pay = await tx.enrollmentPayment.create({
      data: { companyId, enrollmentId: e.id, amount: r2(p.amount), method: p.method, reference: p.reference ?? null, recordedByName: actor.name },
    });
    await tx.courseEnrollment.update({
      where: { id: e.id },
      data: { paidAmount: newPaid, paymentStatus, status: e.status === 'PENDING_PAYMENT' ? 'ENROLLED' : e.status },
    });
    await tx.generatedDocument.update({ where: { id: docId }, data: { paidAmount: newPaid, paymentStatus, paymentMethod: p.method } });
    return pay;
  });

  // Receipt for this payment (Tuition Receipt document)
  const sched = installmentStatus(asInstallments(e.installments), newPaid);
  const paidRow = [...sched.rows].reverse().find((r) => r.paid > 0);
  const receiptId = await issueTuitionReceipt(e, docId, payment, paidRow?.label ?? 'Payment', actor).catch(() => null);
  if (receiptId) await prisma.enrollmentPayment.update({ where: { id: payment.id }, data: { receiptDocumentId: receiptId } });

  // Money in: Dr Cash/Bank, Cr Receivable — one entry per payment
  const isCash = p.method.toUpperCase().includes('CASH');
  const reg = await prisma.generatedDocument.findUniqueOrThrow({ where: { id: docId }, select: { documentNumber: true } });
  await postJournalEntry({
    companyId,
    journalCode: isCash ? 'CSH' : 'BNK',
    entryDate: new Date(),
    description: `Tuition payment (${p.method}) — ${reg.documentNumber} ${e.trainee.fullName}`,
    reference: reg.documentNumber,
    sourceType: 'TUITION_PAYMENT',
    sourceId: payment.id,
    idempotencyKey: `acct:enroll-pay:${payment.id}`,
    currency: e.class.currency,
    exchangeRate: 4100,
    actorId: actor.id,
    actorName: actor.name,
    lines: [
      { accountCode: isCash ? '1010' : '1020', debit: r2(p.amount), credit: 0, partnerType: 'STUDENT', partnerName: e.trainee.fullName },
      { accountCode: '1200', debit: 0, credit: r2(p.amount), partnerType: 'STUDENT', partnerName: e.trainee.fullName },
    ],
  }).catch(() => null);

  return { payment: { ...payment, receiptDocumentId: receiptId }, paymentStatus, paidAmount: newPaid };
}

async function issueTuitionReceipt(
  e: { companyId: string; total: number; listPrice: number; discountAmount: number; trainee: { fullName: string; code: string }; class: { name: string; currency: string; course: { title: string } } },
  regDocId: string,
  payment: { id: string; amount: number; method: string; reference: string | null },
  installmentLabel: string,
  actor: { id: string; name: string },
) {
  const [tpl, reg] = await Promise.all([
    prisma.documentTemplate.findFirst({ where: { companyId: e.companyId, docType: 'TUITION_RECEIPT', status: 'PUBLISHED' }, orderBy: { createdAt: 'asc' } }),
    prisma.generatedDocument.findUniqueOrThrow({ where: { id: regDocId } }),
  ]);
  if (!tpl) return null;
  const no = await nextDocumentNumber(e.companyId, 'TUITION_RECEIPT', 'TUI');
  const snap = (reg.snapshotData && typeof reg.snapshotData === 'object' ? reg.snapshotData : {}) as Record<string, unknown>;
  const doc = await prisma.generatedDocument.create({
    data: {
      companyId: e.companyId,
      templateId: tpl.id,
      templateVersion: tpl.currentVersion,
      documentNumber: no,
      docType: 'TUITION_RECEIPT',
      title: `Payment Receipt for ${reg.documentNumber} — ${installmentLabel}`,
      status: 'ISSUED',
      paymentStatus: reg.paymentStatus,
      paperSize: tpl.paperSize,
      orientation: tpl.orientation,
      language: tpl.language,
      currency: reg.currency,
      subtotal: reg.subtotal,
      discountAmount: reg.discountAmount,
      taxAmount: 0,
      totalAmount: reg.totalAmount,
      paidAmount: payment.amount,
      paymentMethod: payment.method,
      paymentReference: payment.reference ?? reg.documentNumber,
      counterpartyName: e.trainee.fullName,
      sourceType: 'ENROLLMENT_PAYMENT',
      sourceId: payment.id,
      idempotencyKey: `enroll-rcp:${payment.id}`,
      snapshotData: {
        ...snap,
        invoice: { ...((snap.invoice as object) ?? {}), number: no, date: new Date().toISOString().slice(0, 10) },
        payment: { method: payment.method, reference: payment.reference || reg.documentNumber, received: payment.amount, installment: installmentLabel },
        receipt: { cashier: actor.name },
      } as Prisma.InputJsonValue,
      snapshotLayout: tpl.layout as Prisma.InputJsonValue,
      createdById: actor.id,
      createdByName: actor.name,
      issuedAt: new Date(),
    },
  });
  return doc.id;
}

// ───────────────────────── Discount, waitlist, cancel ─────────────────────────

export async function setEnrollmentDiscount(companyId: string, enrollmentId: string, d: { amount: number; reason: string | null }, actor: { id: string; name: string }) {
  const e = await prisma.courseEnrollment.findFirst({ where: { id: enrollmentId, companyId } });
  if (!e) throw new HttpError(404, 'Registration not found');
  if (e.status === 'CANCELLED') throw new HttpError(409, 'This registration is cancelled.');
  if (d.amount < 0 || d.amount > e.listPrice) throw new HttpError(400, `The discount must be between $0 and $${e.listPrice.toFixed(2)}.`);
  const total = r2(e.listPrice - d.amount);
  if (total + 0.009 < e.paidAmount) throw new HttpError(409, `The student already paid $${e.paidAmount.toFixed(2)}; the new fee can't be lower than that.`);
  const oldTotal = e.total;
  const paymentStatus = e.paidAmount <= 0 ? 'UNPAID' : e.paidAmount + 0.009 >= total ? 'PAID' : 'PARTIAL';
  await prisma.courseEnrollment.update({
    where: { id: e.id },
    data: {
      discountAmount: r2(d.amount),
      discountReason: d.amount > 0 ? d.reason : null,
      total,
      paymentStatus,
      installments: rescaleInstallments(asInstallments(e.installments), total) as unknown as Prisma.InputJsonValue,
    },
  });
  if (e.registrationDocumentId) {
    const doc = await prisma.generatedDocument.findUnique({ where: { id: e.registrationDocumentId } });
    if (doc) {
      const snap = (doc.snapshotData && typeof doc.snapshotData === 'object' ? doc.snapshotData : {}) as Record<string, unknown>;
      await prisma.generatedDocument.update({
        where: { id: doc.id },
        data: {
          discountAmount: r2(d.amount),
          totalAmount: total,
          paymentStatus,
          snapshotData: { ...snap, invoice: { ...((snap.invoice as object) ?? {}), total: `$${total.toFixed(2)}`, discount_label: d.reason ? `Discount (${d.reason})` : 'Discount' } } as Prisma.InputJsonValue,
        },
      });
      // Fee already in the books: adjust by the difference (posted entries are never edited)
      const posted = await prisma.journalEntry.findUnique({ where: { companyId_idempotencyKey: { companyId, idempotencyKey: `acct:tuition:${doc.id}` } } });
      const delta = r2(oldTotal - total);
      if (posted && Math.abs(delta) >= 0.005) {
        const setting = await prisma.accountingSetting.findUnique({ where: { companyId } });
        const revenue = setting?.tuitionRecognition === 'DEFERRED_REVENUE' ? '2300' : '4200';
        const seq = await prisma.journalEntry.count({ where: { companyId, sourceType: 'TUITION_DISCOUNT', sourceId: e.id } });
        const more = delta > 0;
        await postJournalEntry({
          companyId,
          journalCode: 'SJ',
          entryDate: new Date(),
          description: `Tuition discount — ${doc.documentNumber}`,
          reference: doc.documentNumber,
          sourceType: 'TUITION_DISCOUNT',
          sourceId: e.id,
          idempotencyKey: `acct:tuition-discount:${e.id}:${seq + 1}`,
          currency: doc.currency,
          exchangeRate: 4100,
          actorId: actor.id,
          actorName: actor.name,
          lines: [
            { accountCode: revenue, debit: more ? Math.abs(delta) : 0, credit: more ? 0 : Math.abs(delta), description: `Tuition discount — ${doc.documentNumber}` },
            { accountCode: '1200', debit: more ? 0 : Math.abs(delta), credit: more ? Math.abs(delta) : 0, partnerType: 'STUDENT', partnerName: doc.counterpartyName ?? 'Trainee' },
          ],
        }).catch(() => null);
      }
    }
  }
}

/** Staff accept an online registration: the invoice is issued and the student can pay from their link. */
export async function acceptEnrollment(companyId: string, enrollmentId: string, actor: { id: string; name: string }) {
  const e = await prisma.courseEnrollment.findFirst({ where: { id: enrollmentId, companyId } });
  if (!e || e.status !== 'PENDING_APPROVAL') throw new HttpError(404, 'Registration waiting for approval not found');
  await prisma.courseEnrollment.update({ where: { id: e.id }, data: { status: 'PENDING_PAYMENT', statusNote: null } });
  await issueRegistrationDocument(e.id, actor);
}

/** Staff decline an online registration (or a waitlisted one); the student sees the reason on their page. */
export async function rejectEnrollment(companyId: string, enrollmentId: string, reason: string) {
  const e = await prisma.courseEnrollment.findFirst({ where: { id: enrollmentId, companyId } });
  if (!e || (e.status !== 'PENDING_APPROVAL' && e.status !== 'WAITLIST')) throw new HttpError(404, 'Registration waiting for a decision not found');
  await prisma.courseEnrollment.update({ where: { id: e.id }, data: { status: 'CANCELLED', statusNote: reason } });
}

/**
 * "Scan to pay" on a course invoice PDF, worked out when printed so it asks for what is due now:
 * KHQR to the school's Bakong ID, its own bank QR image, or a QR that opens the student's registration page.
 */
export async function enrollmentInvoicePayQr(doc: { docType: string; sourceType: string | null; sourceId: string | null; companyId: string; documentNumber: string; status: string }) {
  if (doc.docType !== 'SCHOOL_REGISTRATION' || doc.sourceType !== 'COURSE_ENROLLMENT' || !doc.sourceId || doc.status === 'VOIDED') return null;
  const e = await prisma.courseEnrollment.findFirst({ where: { id: doc.sourceId, companyId: doc.companyId }, include: { class: true } });
  if (!e || !e.paymentLinkToken || e.status === 'CANCELLED' || e.status === 'WAITLIST' || e.status === 'PENDING_APPROVAL') return null;
  const sched = installmentStatus(asInstallments(e.installments), e.paidAmount);
  const due = sched.nextAmount;
  if (due <= 0.005) return null;
  const { resolvePaymentQr } = await import('./payLinks');
  const brand = await schoolBrand(e.companyId);
  const url = `${publicWebUrl()}/course-pay/${e.paymentLinkToken}`;
  const amount = e.class.currency === 'KHR' ? `${Math.round(due).toLocaleString('en-US')} KHR` : `$${due.toFixed(2)}`;
  const qr = await resolvePaymentQr({ companyId: e.companyId, orderNumber: doc.documentNumber, currency: e.class.currency }, due, brand.name, 30 * 24 * 3600 * 1000);
  const label = e.payPlan === 'INSTALLMENTS' ? `Due now ${amount}` : `Amount ${amount}`;
  if (qr.mode === 'DYNAMIC_KHQR') {
    return { qrText: qr.khqrPayload, title: 'Scan to pay / ស្កេនដើម្បីបង់ប្រាក់ (KHQR)', lines: [`Any Bakong bank app · ${qr.accountName} (${qr.bank})`, `${label} is filled in · ref ${doc.documentNumber}`, `Pay online or send proof: ${url}`] };
  }
  if (qr.mode === 'STATIC_QR' && qr.staticQrPath) {
    return { imagePath: qr.staticQrPath, title: 'Scan to pay / ស្កេនដើម្បីបង់ប្រាក់', lines: [`${qr.accountName} (${qr.bank})`, `Please enter ${amount} and write ${doc.documentNumber} as the note`, `Send proof of payment: ${url}`] };
  }
  return { qrText: url, title: 'Scan to pay online / ស្កេនដើម្បីបង់ប្រាក់', lines: [label, 'Open with your phone camera to pay and send proof', url] };
}

/** A seat opened up: move a waitlisted student into the class (registration form + pay link). */
export async function promoteFromWaitlist(companyId: string, enrollmentId: string, actor: { id: string; name: string }) {
  const e = await prisma.courseEnrollment.findFirst({ where: { id: enrollmentId, companyId }, include: { class: true } });
  if (!e || e.status !== 'WAITLIST') throw new HttpError(404, 'Waitlisted registration not found');
  if (e.class.capacity !== null && (await seatsTaken(e.classId)) >= e.class.capacity) throw new HttpError(409, 'The class is still full. Add seats or cancel another registration first.');
  await prisma.courseEnrollment.update({ where: { id: e.id }, data: { status: 'PENDING_PAYMENT' } });
  await issueRegistrationDocument(e.id, actor);
}

export async function cancelEnrollment(companyId: string, enrollmentId: string, reason: string, actor: { id: string; name: string }) {
  const e = await prisma.courseEnrollment.findFirst({ where: { id: enrollmentId, companyId } });
  if (!e) throw new HttpError(404, 'Registration not found');
  if (e.paidAmount > 0) throw new HttpError(409, 'This student has paid. Record a refund in Accounting first, or keep the registration.');
  await prisma.courseEnrollment.update({ where: { id: e.id }, data: { status: 'CANCELLED' } });
  if (e.registrationDocumentId) {
    await prisma.generatedDocument.update({ where: { id: e.registrationDocumentId }, data: { status: 'VOIDED', voidedAt: new Date(), voidReason: reason } }).catch(() => null);
    const posted = await prisma.journalEntry.findUnique({ where: { companyId_idempotencyKey: { companyId, idempotencyKey: `acct:tuition:${e.registrationDocumentId}` } } });
    if (posted) await reverseJournalEntry(companyId, posted.id, `Registration cancelled: ${reason}`, actor.id, actor.name).catch(() => null);
  }
}

// ───────────────────────── Sessions & QR check-in ─────────────────────────

export const CHECKIN_SLOT_MS = 30_000;
export const newCheckinSecret = () => randomBytes(24).toString('base64url');

export function checkinCode(secret: string, slot: number) {
  return createHmac('sha256', secret).update(String(slot)).digest('base64url').slice(0, 10);
}

/** The code on the classroom screen changes every 30 seconds, so a photo sent to a friend stops working quickly. */
export function currentCheckin(session: { id: string; checkinSecret: string }, now = Date.now()) {
  const slot = Math.floor(now / CHECKIN_SLOT_MS);
  const code = checkinCode(session.checkinSecret, slot);
  return { code, url: `${publicWebUrl()}/checkin/${session.id}?c=${code}`, refreshInMs: (slot + 1) * CHECKIN_SLOT_MS - now };
}

export function verifyCheckinCode(session: { checkinSecret: string }, code: string, now = Date.now()) {
  const slot = Math.floor(now / CHECKIN_SLOT_MS);
  for (let s = slot; s >= slot - 3; s -= 1) if (checkinCode(session.checkinSecret, s) === code) return true;
  return false;
}

/** Check-in is open from 1 hour before a session until 4 hours after it starts. */
export function checkinWindowOpen(startsAt: Date, now = new Date()) {
  const t = now.getTime();
  return t >= startsAt.getTime() - 3600_000 && t <= startsAt.getTime() + 4 * 3600_000;
}

export const LATE_AFTER_MS = 15 * 60_000;

export async function attendanceSummary(classId: string, now = new Date()) {
  const [sessions, marks] = await Promise.all([
    prisma.courseSession.findMany({ where: { classId }, orderBy: { seq: 'asc' }, select: { id: true, startsAt: true } }),
    prisma.sessionAttendance.findMany({ where: { session: { classId } }, select: { enrollmentId: true, sessionId: true, status: true } }),
  ]);
  const held = sessions.filter((s) => s.startsAt.getTime() <= now.getTime()).length;
  const byEnrollment = new Map<string, number>();
  for (const m of marks) if (m.status === 'PRESENT' || m.status === 'LATE') byEnrollment.set(m.enrollmentId, (byEnrollment.get(m.enrollmentId) ?? 0) + 1);
  return {
    totalSessions: sessions.length,
    held,
    attendedOf: (enrollmentId: string) => byEnrollment.get(enrollmentId) ?? 0,
    pctOf: (enrollmentId: string) => (held > 0 ? Math.round(((byEnrollment.get(enrollmentId) ?? 0) / held) * 100) : null),
  };
}

// ───────────────────────── Certificates ─────────────────────────

export async function certificateEligibility(enrollmentId: string) {
  const e = await prisma.courseEnrollment.findUniqueOrThrow({ where: { id: enrollmentId }, include: { class: { include: { course: true } } } });
  const s = await getEducationSettings(e.companyId);
  const minPct = s?.certMinAttendancePct ?? 80;
  const requirePaid = s?.certRequireFullPayment ?? true;
  const att = await attendanceSummary(e.classId);
  const pct = att.pctOf(e.id);
  const reasons: string[] = [];
  if (!e.class.course.certificateEnabled) reasons.push('This course does not give certificates.');
  if (e.status === 'CANCELLED' || e.status === 'WAITLIST') reasons.push('The student is not in this class.');
  if (requirePaid && e.paymentStatus !== 'PAID') reasons.push(`Fees not fully paid ($${r2(e.total - e.paidAmount).toFixed(2)} left).`);
  if (pct !== null && pct < minPct) reasons.push(`Attendance ${pct}% is below ${minPct}%.`);
  return { eligible: reasons.length === 0, reasons, attendancePct: pct, minPct };
}

export async function issueCertificate(companyId: string, enrollmentId: string, opts: { override?: boolean }) {
  const e = await prisma.courseEnrollment.findFirst({ where: { id: enrollmentId, companyId } });
  if (!e) throw new HttpError(404, 'Registration not found');
  if (e.certificateNo) return e;
  const elig = await certificateEligibility(e.id);
  if (!elig.eligible && !opts.override) throw new HttpError(409, `Not eligible yet: ${elig.reasons.join(' ')}`);
  if (e.status === 'CANCELLED' || e.status === 'WAITLIST') throw new HttpError(409, 'The student is not in this class.');
  const certificateNo = await nextDocumentNumber(companyId, 'CERTIFICATE', 'CERT');
  return prisma.courseEnrollment.update({
    where: { id: e.id },
    data: { certificateNo, certificateToken: randomBytes(18).toString('base64url'), certificateIssuedAt: new Date(), status: 'COMPLETED' },
  });
}

export const certificateVerifyUrl = (token: string) => `${publicWebUrl()}/verify/${token}`;

/** A4 landscape certificate (English + Khmer) with a QR that opens the public verification page. */
export async function renderCertificatePdf(enrollmentId: string): Promise<Buffer> {
  const e = await prisma.courseEnrollment.findUniqueOrThrow({ where: { id: enrollmentId }, include: { trainee: true, class: { include: { course: true } } } });
  if (!e.certificateNo || !e.certificateToken) throw new HttpError(404, 'No certificate has been issued for this student yet.');
  const [brand, settings, att] = await Promise.all([schoolBrand(e.companyId), getEducationSettings(e.companyId), attendanceSummary(e.classId)]);
  const qr = await QRCode.toBuffer(certificateVerifyUrl(e.certificateToken), { width: 240, margin: 1 });
  const logoPath = assetPathFromUrl(brand.logoUrl);
  const fonts = resolveKhmerFonts();

  return new Promise<Buffer>((resolve, reject) => {
    const pdf = new PDFDocument({ size: 'A4', layout: 'landscape', margins: { top: 0, bottom: 0, left: 0, right: 0 } });
    const chunks: Buffer[] = [];
    pdf.on('data', (c: Buffer) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
    if (fonts.regular) pdf.registerFont('KmReg', fonts.regular);
    if (fonts.bold || fonts.regular) pdf.registerFont('KmBold', (fonts.bold ?? fonts.regular)!);
    const W = pdf.page.width;
    const H = pdf.page.height;

    const text = (s: string, y: number, opts: { size: number; bold?: boolean; color?: string; x?: number; width?: number; align?: 'center' | 'left' | 'right' }) => {
      const x = opts.x ?? 60;
      const width = opts.width ?? W - 120;
      pdf.fillColor(opts.color ?? '#0F172A').fontSize(opts.size);
      const parts = s.split(KHMER_RUN_SPLIT_RE).filter(Boolean);
      const fontFor = (seg: string) => (KHMER_CHAR_RE.test(seg) && fonts.regular ? (opts.bold ? 'KmBold' : 'KmReg') : opts.bold ? 'Helvetica-Bold' : 'Helvetica');
      if (parts.length <= 1) {
        pdf.font(fontFor(s)).text(s, x, y, { width, align: opts.align ?? 'center', lineBreak: false });
        return;
      }
      // Mixed Khmer/Latin line: measure each run in its own font, then place them side by side
      const widths = parts.map((seg) => pdf.font(fontFor(seg)).fontSize(opts.size).widthOfString(seg));
      const total = widths.reduce((a, b) => a + b, 0);
      let cx = (opts.align ?? 'center') === 'center' ? x + Math.max(0, (width - total) / 2) : (opts.align === 'right' ? x + Math.max(0, width - total) : x);
      parts.forEach((seg, k) => {
        pdf.font(fontFor(seg)).fontSize(opts.size).text(seg, cx, y, { lineBreak: false });
        cx += widths[k];
      });
    };

    // Frame. English and Khmer are drawn on separate lines (mixing scripts on one centred line overlaps in PDFs).
    pdf.rect(18, 18, W - 36, H - 36).lineWidth(3).strokeColor('#1E3A8A').stroke();
    pdf.rect(28, 28, W - 56, H - 56).lineWidth(0.8).strokeColor('#C9A227').stroke();
    let y = 44;
    if (logoPath) {
      pdf.image(logoPath, W / 2 - 26, y, { fit: [52, 52] });
      y += 58;
    }
    text(brand.name, y, { size: 14, bold: true, color: '#1E3A8A' });
    y += 20;
    if (brand.nameKm) {
      text(brand.nameKm, y, { size: 11, color: '#1E3A8A' });
      y += 20;
    }
    y = Math.max(y + 8, 120);
    text('CERTIFICATE OF COMPLETION', y, { size: 30, bold: true, color: '#0F172A' });
    text('វិញ្ញាបនបត្របញ្ចប់វគ្គសិក្សា', y + 40, { size: 15, color: '#475569' });
    text('This certifies that', y + 78, { size: 12, color: '#64748B' });
    text('សូមបញ្ជាក់ថា', y + 94, { size: 10, color: '#94A3B8' });
    text(e.trainee.fullName, y + 114, { size: 32, bold: true, color: '#1E3A8A' });
    pdf.moveTo(W / 2 - 200, y + 156).lineTo(W / 2 + 200, y + 156).lineWidth(0.7).strokeColor('#C9A227').stroke();
    text('has successfully completed the course', y + 166, { size: 12, color: '#64748B' });
    text('បានបញ្ចប់វគ្គសិក្សាដោយជោគជ័យ', y + 182, { size: 10, color: '#94A3B8' });
    text(e.class.course.title, y + 204, { size: 20, bold: true });
    let ly = y + 232;
    if (e.class.course.titleKm) {
      text(e.class.course.titleKm, ly, { size: 13, color: '#334155' });
      ly += 24;
    }
    const dates = [e.class.startDate, e.class.endDate].filter(Boolean).map((d) => d!.toISOString().slice(0, 10)).join(' to ');
    const attended = att.totalSessions > 0 ? ` · ${att.attendedOf(e.id)} of ${att.held} sessions attended` : '';
    text(`${e.class.name}${dates ? ` · ${dates}` : ''}${attended}`, ly, { size: 11, color: '#475569' });

    // Signature, number, QR
    const sigX = 90;
    pdf.moveTo(sigX, H - 112).lineTo(sigX + 210, H - 112).lineWidth(0.7).strokeColor('#94A3B8').stroke();
    text(settings?.certSignatoryName || 'Director', H - 104, { size: 11, bold: true, x: sigX, width: 210 });
    text(settings?.certSignatoryTitle || brand.name, H - 88, { size: 9, color: '#64748B', x: sigX, width: 210 });
    text(`Certificate No. ${e.certificateNo}`, H - 112, { size: 10, color: '#334155', x: W / 2 - 150, width: 300 });
    text(`Issued ${e.certificateIssuedAt!.toISOString().slice(0, 10)}`, H - 96, { size: 9, color: '#64748B', x: W / 2 - 150, width: 300 });
    pdf.image(qr, W - 170, H - 178, { width: 92, height: 92 });
    text('Scan to verify', H - 82, { size: 7.5, color: '#64748B', x: W - 200, width: 152 });
    text('ស្កេនដើម្បីផ្ទៀងផ្ទាត់', H - 70, { size: 7, color: '#94A3B8', x: W - 200, width: 152 });
    pdf.end();
  });
}

/** /api/v1/public/company-assets/<companyId>/<file> → the file on disk. */
export function assetPathFromUrl(url: string | null | undefined) {
  const m = url?.match(/company-assets\/([0-9a-f-]{36})\/([A-Za-z0-9._-]+)$/i);
  if (!m) return null;
  const p = join(COMPANY_ASSETS_DIR, m[1], basename(m[2]));
  return existsSync(p) ? p : null;
}

export const readAsset = (p: string) => readFileSync(p);

// ───────────────────────── Telegram alerts ─────────────────────────

/** Sends an alert to the school's Telegram group (never blocks or fails the student's registration). */
export async function notifyTelegram(companyId: string, kind: 'registration' | 'payment_claim' | 'test', html: string) {
  try {
    const s = await getEducationSettings(companyId);
    if (!s?.telegramBotTokenEnc || !s.telegramChatId) return { sent: false, reason: 'not_configured' as const };
    if (kind === 'registration' && !s.notifyRegistrations) return { sent: false, reason: 'off' as const };
    if (kind === 'payment_claim' && !s.notifyPaymentClaims) return { sent: false, reason: 'off' as const };
    const token = decryptToken(s.telegramBotTokenEnc);
    const base = (process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '');
    const res = await fetch(`${base}/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: s.telegramChatId, text: html, parse_mode: 'HTML', disable_web_page_preview: true }),
      signal: AbortSignal.timeout(8000),
    });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string };
    if (!res.ok || body.ok === false) {
      const err = body.description || `Telegram answered ${res.status}`;
      await prisma.educationSetting.update({ where: { companyId }, data: { lastTelegramError: err.slice(0, 300) } }).catch(() => null);
      return { sent: false, reason: 'error' as const, error: err };
    }
    if (s.lastTelegramError) await prisma.educationSetting.update({ where: { companyId }, data: { lastTelegramError: null } }).catch(() => null);
    return { sent: true as const };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await prisma.educationSetting.update({ where: { companyId }, data: { lastTelegramError: msg.slice(0, 300) } }).catch(() => null);
    return { sent: false, reason: 'error' as const, error: msg };
  }
}

// ───────────────────────── Reports ─────────────────────────

/** Per class: how full it is, link visits → registrations, money billed/collected/owed, attendance, completions. */
export async function educationReport(companyId: string) {
  const classes = await prisma.courseClass.findMany({
    where: { companyId },
    include: {
      course: { select: { id: true, title: true } },
      enrollments: { select: { id: true, status: true, source: true, total: true, paidAmount: true, installments: true } },
    },
    orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }],
  });
  const rows = [];
  for (const c of classes) {
    const att = await attendanceSummary(c.id);
    const active = c.enrollments.filter((x) => x.status !== 'CANCELLED' && x.status !== 'WAITLIST');
    const seats = active.length;
    const billed = r2(active.reduce((a, x) => a + x.total, 0));
    const collected = r2(active.reduce((a, x) => a + x.paidAmount, 0));
    const overdue = r2(active.reduce((a, x) => a + installmentStatus(asInstallments(x.installments), x.paidAmount).overdueAmount, 0));
    const pcts = active.map((x) => att.pctOf(x.id)).filter((p): p is number => p !== null);
    const publicRegs = c.enrollments.filter((x) => x.source === 'PUBLIC_LINK').length;
    rows.push({
      classId: c.id,
      courseId: c.course.id,
      course: c.course.title,
      className: c.name,
      status: c.status,
      startDate: c.startDate,
      capacity: c.capacity,
      seatsTaken: seats,
      fillPct: c.capacity ? Math.round((seats / c.capacity) * 100) : null,
      waitlist: c.enrollments.filter((x) => x.status === 'WAITLIST').length,
      cancelled: c.enrollments.filter((x) => x.status === 'CANCELLED').length,
      pageViews: c.pageViews,
      publicRegistrations: publicRegs,
      conversionPct: c.pageViews > 0 ? Math.min(100, Math.round((publicRegs / c.pageViews) * 1000) / 10) : null,
      billed,
      collected,
      outstanding: r2(billed - collected),
      overdue,
      sessionsHeld: att.held,
      avgAttendancePct: pcts.length ? Math.round(pcts.reduce((a, p) => a + p, 0) / pcts.length) : null,
      completed: c.enrollments.filter((x) => x.status === 'COMPLETED').length,
    });
  }
  const byCourse = new Map<string, { courseId: string; course: string; classes: number; students: number; billed: number; collected: number; outstanding: number; completed: number }>();
  for (const r of rows) {
    const cur = byCourse.get(r.courseId) ?? { courseId: r.courseId, course: r.course, classes: 0, students: 0, billed: 0, collected: 0, outstanding: 0, completed: 0 };
    cur.classes += 1;
    cur.students += r.seatsTaken;
    cur.billed = r2(cur.billed + r.billed);
    cur.collected = r2(cur.collected + r.collected);
    cur.outstanding = r2(cur.outstanding + r.outstanding);
    cur.completed += r.completed;
    byCourse.set(r.courseId, cur);
  }
  const totals = rows.reduce(
    (t, r) => ({
      students: t.students + r.seatsTaken,
      billed: r2(t.billed + r.billed),
      collected: r2(t.collected + r.collected),
      outstanding: r2(t.outstanding + r.outstanding),
      overdue: r2(t.overdue + r.overdue),
      pageViews: t.pageViews + r.pageViews,
      publicRegistrations: t.publicRegistrations + r.publicRegistrations,
    }),
    { students: 0, billed: 0, collected: 0, outstanding: 0, overdue: 0, pageViews: 0, publicRegistrations: 0 },
  );
  return { classes: rows, courses: [...byCourse.values()], totals };
}
