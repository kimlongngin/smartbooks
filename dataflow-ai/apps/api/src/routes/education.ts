import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import QRCode from 'qrcode';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma, ah, parse, HttpError, audit, notFound } from '../lib/core';
import { resolveActiveCompany, assertCompanyRole } from '../middleware/company';
import { assertModuleEntitlement, assertPublicModuleActive } from '../lib/entitlements';
import { withQuota } from '../lib/subscriptions';
import { renderDocumentPdfBuffer } from '../lib/documentStudioEngine';
import { sanitizeRichText, toSafeHtml } from '../lib/richText';
import { generateCourseDescription, templateDescription } from '../lib/courseAi';
import { encryptToken } from '../lib/commerceEngine';
import { normalizePhone } from '../lib/salesInboxEngine';
import { COMPANY_ASSETS_DIR, MAX_PROOF_BYTES, detectProofType, readPaymentProof, resolvePaymentQr, savePaymentProof } from '../lib/payLinks';
import {
  acceptEnrollment,
  enrollmentInvoicePayQr,
  rejectEnrollment,
  EXPERIENCE_LEVELS,
  LATE_AFTER_MS,
  asInstallments,
  attendanceSummary,
  cancelEnrollment,
  certificateEligibility,
  certificateVerifyUrl,
  checkinWindowOpen,
  classSlug,
  currentCheckin,
  educationReport,
  enrollTrainee,
  installmentStatus,
  issueCertificate,
  newCheckinSecret,
  notifyTelegram,
  parsePlan,
  priceNow,
  promoteFromWaitlist,
  recordEnrollmentPayment,
  renderCertificatePdf,
  schoolBrand,
  seatsTaken,
  setEnrollmentDiscount,
  validatePlan,
  verifyCheckinCode,
} from '../lib/educationEngine';

/** Staff API for Short Courses (mounted at /education behind the Education module). */
export const educationRouter = Router();
/** Public pages: course page & registration, pay link, QR check-in, certificate verification. */
export const publicEducationRouter = Router();

const actorOf = (req: { user?: { id: string; name: string } }) => ({ id: req.user!.id, name: req.user!.name });
const imageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_PROOF_BYTES, files: 1 } });

async function companyOf(req: Parameters<typeof resolveActiveCompany>[0], minRole?: 'MEMBER' | 'ADMIN') {
  const company = (await resolveActiveCompany(req, { required: true }))!;
  if (minRole) assertCompanyRole(req, company, minRole);
  return company;
}

/** Saves a public image (course poster, school logo) next to the company's other public assets. */
function savePublicImage(companyId: string, file: Express.Multer.File | undefined, prefix: string) {
  if (!file) throw new HttpError(400, 'Choose an image.');
  const kind = detectProofType(file.buffer);
  if (!kind || kind.ext === 'pdf') throw new HttpError(415, 'Please upload a JPG, PNG or WEBP image.');
  const dir = join(COMPANY_ASSETS_DIR, companyId);
  mkdirSync(dir, { recursive: true });
  const name = `${prefix}-${randomUUID()}.${kind.ext}`;
  writeFileSync(join(dir, name), file.buffer);
  return `/api/v1/public/company-assets/${companyId}/${name}`;
}

const uploadOne = (field: string) => (req: Parameters<ReturnType<typeof imageUpload.single>>[0], res: Parameters<ReturnType<typeof imageUpload.single>>[1], next: (e?: unknown) => void) =>
  imageUpload.single(field)(req, res, (err?: unknown) => {
    if (err && (err as { code?: string }).code === 'LIMIT_FILE_SIZE') return next(new HttpError(413, 'The image is too large (maximum 5 MB).'));
    next(err);
  });

// ───────────────────────── Overview: courses with their classes ─────────────────────────

educationRouter.get(
  '/overview',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const [courses, settings, brand] = await Promise.all([
      prisma.shortCourse.findMany({
        where: { companyId: company.id },
        orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }],
        include: {
          classes: {
            orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }],
            include: { enrollments: { select: { status: true, total: true, paidAmount: true } }, _count: { select: { sessions: true } } },
          },
        },
      }),
      prisma.educationSetting.findUnique({ where: { companyId: company.id } }),
      schoolBrand(company.id),
    ]);
    res.json({
      school: brand,
      telegramConnected: Boolean(settings?.telegramBotTokenEnc && settings.telegramChatId),
      courses: courses.map((c) => ({
        ...c,
        classes: c.classes.map(({ enrollments, ...cls }) => {
          const active = enrollments.filter((e) => e.status !== 'CANCELLED' && e.status !== 'WAITLIST');
          return {
            ...cls,
            installmentPlan: parsePlan(cls.installmentPlan),
            seatsTaken: active.length,
            waitlist: enrollments.filter((e) => e.status === 'WAITLIST').length,
            billed: active.reduce((a, e) => a + e.total, 0),
            collected: active.reduce((a, e) => a + e.paidAmount, 0),
            publicPath: `/course/${cls.slug}`,
          };
        }),
      })),
    });
  }),
);

// ───────────────────────── Courses ─────────────────────────

/** Descriptions come from the rich-text editor (or AI): keep only safe formatting. */
function cleanCourse<T extends { description?: string | null; descriptionKm?: string | null }>(b: T): T {
  return {
    ...b,
    ...(b.description !== undefined ? { description: sanitizeRichText(b.description) } : {}),
    ...(b.descriptionKm !== undefined ? { descriptionKm: sanitizeRichText(b.descriptionKm) } : {}),
  };
}

const courseSchema = z.object({
  title: z.string().trim().min(2).max(160),
  titleKm: z.string().trim().max(160).optional().nullable(),
  category: z.string().trim().max(80).optional().nullable(),
  description: z.string().trim().max(20000).optional().nullable(),
  descriptionKm: z.string().trim().max(20000).optional().nullable(),
  certificateEnabled: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

educationRouter.post(
  '/courses',
  ah(async (req, res) => {
    const company = await companyOf(req, 'MEMBER');
    const body = parse(courseSchema, req.body);
    const course = await prisma.shortCourse.create({ data: { companyId: company.id, ...cleanCourse(body) } });
    await audit(req, 'education.course_create', 'short_course', course.id, { companyId: company.id, title: course.title });
    res.status(201).json({ course });
  }),
);

educationRouter.patch(
  '/courses/:id',
  ah(async (req, res) => {
    const company = await companyOf(req, 'MEMBER');
    const body = parse(courseSchema.partial(), req.body);
    const found = await prisma.shortCourse.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!found) throw notFound('Course');
    const course = await prisma.shortCourse.update({ where: { id: found.id }, data: cleanCourse(body) });
    res.json({ course });
  }),
);

/**
 * "Write with AI": a draft description (English, Khmer or both) from a short brief. Part of AI Services:
 * needs that module on the plan and counts toward the monthly AI limit. Without an AI key on the server
 * it returns a starter template instead.
 */
educationRouter.post(
  '/ai/course-description',
  ah(async (req, res) => {
    const company = await companyOf(req, 'MEMBER');
    const b = parse(
      z.object({
        title: z.string().trim().min(2).max(160),
        category: z.string().trim().max(80).optional().nullable(),
        audience: z.string().trim().max(300).optional().nullable(),
        level: z.string().trim().max(60).optional().nullable(),
        duration: z.string().trim().max(120).optional().nullable(),
        outcomes: z.array(z.string().trim().min(1).max(200)).max(12).default([]),
        extra: z.string().trim().max(600).optional().nullable(),
        tone: z.enum(['friendly', 'professional']).default('friendly'),
        language: z.enum(['en', 'km', 'both']).default('both'),
      }),
      req.body,
    );
    const { config } = await import('../config');
    if (!config.anthropicApiKey) return res.json(templateDescription(b));
    await assertModuleEntitlement(company.id, 'ai_services', 'WRITE').catch(() => {
      throw new HttpError(403, 'Writing with AI is part of AI Services. Add it in Billing & Plan, or write the description yourself.');
    });
    const result = await withQuota(company.id, 'ai', async () => {
      try {
        return await generateCourseDescription(b);
      } catch (err) {
        throw new HttpError(502, err instanceof Error && err.message.startsWith('The AI') ? err.message : 'The AI service is not available right now. Please try again in a minute.');
      }
    });
    await audit(req, 'education.ai_description', 'short_course', null, { companyId: company.id, title: b.title, source: result.source, model: result.model });
    res.json(result);
  }),
);

educationRouter.post(
  '/courses/:id/poster',
  uploadOne('poster'),
  ah(async (req, res) => {
    const company = await companyOf(req, 'MEMBER');
    const found = await prisma.shortCourse.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!found) throw notFound('Course');
    const posterUrl = savePublicImage(company.id, req.file, 'course-poster');
    const course = await prisma.shortCourse.update({ where: { id: found.id }, data: { posterUrl } });
    res.json({ course });
  }),
);

/** Courses that were only saved in this browser (old list): import them once into the database. */
educationRouter.post(
  '/courses/import',
  ah(async (req, res) => {
    const company = await companyOf(req, 'MEMBER');
    const body = parse(
      z.object({
        presets: z
          .array(z.object({ id: z.string().max(80), name: z.string().trim().min(1).max(160), fee: z.number().min(0), duration: z.string().max(80).optional(), schedule: z.string().max(160).optional(), active: z.boolean().optional() }))
          .max(100),
      }),
      req.body,
    );
    let created = 0;
    for (const p of body.presets) {
      const exists = await prisma.shortCourse.findFirst({ where: { companyId: company.id, OR: [{ legacyKey: p.id }, { title: p.name }] } });
      if (exists) continue;
      const course = await prisma.shortCourse.create({
        data: { companyId: company.id, title: p.name, description: p.duration ? `Duration: ${p.duration}` : null, isActive: p.active !== false, legacyKey: p.id },
      });
      await prisma.courseClass.create({
        data: { companyId: company.id, courseId: course.id, name: 'First class', slug: classSlug(p.name, 'first-class'), status: 'DRAFT', schedule: p.schedule || null, price: p.fee },
      });
      created += 1;
    }
    res.json({ created });
  }),
);

// ───────────────────────── Classes (intakes) ─────────────────────────

const planSchema = z.array(z.object({ label: z.string().trim().min(1).max(60), pct: z.number().positive().max(100), dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable() })).max(12);
const classSchema = z.object({
  name: z.string().trim().min(1).max(120),
  status: z.enum(['DRAFT', 'OPEN', 'CLOSED', 'FINISHED']).optional(),
  startDate: z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional().nullable(),
  endDate: z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional().nullable(),
  schedule: z.string().trim().max(200).optional().nullable(),
  teacherName: z.string().trim().max(120).optional().nullable(),
  location: z.string().trim().max(200).optional().nullable(),
  capacity: z.number().int().min(1).max(10000).optional().nullable(),
  price: z.number().min(0).max(1_000_000),
  currency: z.enum(['USD', 'KHR']).optional(),
  earlyBirdPrice: z.number().min(0).optional().nullable(),
  earlyBirdUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  installmentPlan: planSchema.optional().nullable(),
  requireApproval: z.boolean().optional(),
});
const toDate = (v: string | null | undefined) => (v ? new Date(v.length === 10 ? `${v}T00:00:00.000Z` : v) : v === null ? null : undefined);
const classData = (b: Partial<z.infer<typeof classSchema>>) => {
  if (b.installmentPlan) validatePlan(b.installmentPlan);
  if (b.earlyBirdPrice !== undefined && b.earlyBirdPrice !== null && b.price !== undefined && b.earlyBirdPrice > b.price) throw new HttpError(400, 'The early-bird price should be lower than the normal price.');
  return {
    ...b,
    startDate: toDate(b.startDate),
    endDate: toDate(b.endDate),
    earlyBirdUntil: b.earlyBirdUntil ? new Date(`${b.earlyBirdUntil}T23:59:59.000Z`) : b.earlyBirdUntil === null ? null : undefined,
    installmentPlan: b.installmentPlan === undefined ? undefined : ((b.installmentPlan ?? []) as unknown as Prisma.InputJsonValue),
  };
};

educationRouter.post(
  '/courses/:id/classes',
  ah(async (req, res) => {
    const company = await companyOf(req, 'MEMBER');
    const course = await prisma.shortCourse.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!course) throw notFound('Course');
    const body = parse(classSchema, req.body);
    const cls = await prisma.courseClass.create({
      data: { companyId: company.id, courseId: course.id, slug: classSlug(course.title, body.name), ...(classData(body) as Omit<ReturnType<typeof classData>, 'name' | 'price'>), name: body.name, price: body.price },
    });
    await audit(req, 'education.class_create', 'course_class', cls.id, { companyId: company.id, course: course.title, name: cls.name });
    res.status(201).json({ class: cls, publicPath: `/course/${cls.slug}` });
  }),
);

educationRouter.patch(
  '/classes/:id',
  ah(async (req, res) => {
    const company = await companyOf(req, 'MEMBER');
    const found = await prisma.courseClass.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!found) throw notFound('Class');
    const body = parse(classSchema.partial(), req.body);
    const cls = await prisma.courseClass.update({ where: { id: found.id }, data: classData({ price: body.price ?? found.price, ...body }) as Prisma.CourseClassUpdateInput });
    res.json({ class: cls });
  }),
);

/** Class roster: students, money, installments, attendance and certificates in one view. */
educationRouter.get(
  '/classes/:id',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const cls = await prisma.courseClass.findFirst({
      where: { id: req.params.id, companyId: company.id },
      include: {
        course: true,
        sessions: { orderBy: { seq: 'asc' }, include: { attendance: { select: { enrollmentId: true, status: true, method: true, checkedInAt: true } } } },
        enrollments: {
          orderBy: { createdAt: 'asc' },
          include: { trainee: true, payments: { orderBy: { createdAt: 'desc' } }, _count: { select: { paymentProofs: true } } },
        },
      },
    });
    if (!cls) throw notFound('Class');
    const att = await attendanceSummary(cls.id);
    res.json({
      class: { ...cls, installmentPlan: parsePlan(cls.installmentPlan), enrollments: undefined, sessions: cls.sessions.map(({ checkinSecret: _s, ...s }) => s) },
      publicPath: `/course/${cls.slug}`,
      seatsTaken: await seatsTaken(cls.id),
      attendance: { totalSessions: att.totalSessions, held: att.held },
      enrollments: cls.enrollments.map((e) => {
        const sched = installmentStatus(asInstallments(e.installments), e.paidAmount);
        return {
          ...e,
          installments: sched.rows,
          amountDueNow: sched.amountDueNow,
          overdueAmount: sched.overdueAmount,
          nextDueDate: sched.nextDueDate,
          attended: att.attendedOf(e.id),
          attendancePct: att.pctOf(e.id),
          proofs: e._count.paymentProofs,
          payPath: e.paymentLinkToken && e.status !== 'WAITLIST' && e.status !== 'CANCELLED' ? `/course-pay/${e.paymentLinkToken}` : null,
          certificateVerifyUrl: e.certificateToken ? certificateVerifyUrl(e.certificateToken) : null,
        };
      }),
    });
  }),
);

/** The registration link as a QR (for posters, flyers, the classroom door). */
educationRouter.get(
  '/classes/:id/qr',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const cls = await prisma.courseClass.findFirst({ where: { id: req.params.id, companyId: company.id }, select: { slug: true } });
    if (!cls) throw notFound('Class');
    const { publicWebUrl } = await import('../lib/payLinks');
    const url = `${publicWebUrl()}/course/${cls.slug}`;
    res.json({ url, qrDataUrl: await QRCode.toDataURL(url, { width: 640, margin: 2 }) });
  }),
);

// ───────────────────────── Registrations ─────────────────────────

const registrationSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(6).max(40),
  telegram: z.string().trim().max(80).optional().nullable(),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER']).optional().nullable(),
  isMinor: z.boolean().optional(),
  guardianName: z.string().trim().max(120).optional().nullable(),
  guardianPhone: z.string().trim().max(40).optional().nullable(),
  experienceLevel: z.enum(EXPERIENCE_LEVELS).optional().nullable(),
  experience: z.string().trim().max(1000).optional().nullable(),
  payPlan: z.enum(['FULL', 'INSTALLMENTS']).optional(),
});

educationRouter.post(
  '/classes/:id/enrollments',
  ah(async (req, res) => {
    const company = await companyOf(req, 'MEMBER');
    const b = parse(registrationSchema, req.body);
    const r = await enrollTrainee({
      companyId: company.id,
      classId: req.params.id,
      trainee: { fullName: b.fullName, phone: b.phone, telegram: b.telegram, gender: b.gender, guardianName: b.guardianName, guardianPhone: b.guardianPhone },
      isMinor: b.isMinor,
      experienceLevel: b.experienceLevel,
      experience: b.experience,
      payPlan: b.payPlan,
      source: 'STAFF',
      actor: actorOf(req),
    });
    res.status(r.created ? 201 : 200).json(r);
  }),
);

async function enrollmentOf(req: Parameters<typeof resolveActiveCompany>[0], id: string, minRole?: 'MEMBER') {
  const company = await companyOf(req, minRole);
  const e = await prisma.courseEnrollment.findFirst({ where: { id, companyId: company.id } });
  if (!e) throw notFound('Registration');
  return { company, e };
}

educationRouter.post(
  '/enrollments/:id/payments',
  ah(async (req, res) => {
    const { company, e } = await enrollmentOf(req, req.params.id, 'MEMBER');
    const b = parse(z.object({ amount: z.number().positive(), method: z.enum(['CASH', 'KHQR', 'BANK_TRANSFER', 'CARD']), reference: z.string().trim().max(120).optional().nullable() }), req.body);
    const r = await recordEnrollmentPayment(company.id, e.id, b, actorOf(req));
    await audit(req, 'education.payment', 'course_enrollment', e.id, { companyId: company.id, amount: b.amount, method: b.method });
    res.status(201).json(r);
  }),
);

educationRouter.post(
  '/enrollments/:id/discount',
  ah(async (req, res) => {
    const { company, e } = await enrollmentOf(req, req.params.id, 'MEMBER');
    const b = parse(z.object({ type: z.enum(['PERCENT', 'AMOUNT']), value: z.number().min(0), reason: z.string().trim().max(120).optional().nullable() }), req.body);
    const amount = b.type === 'PERCENT' ? Math.round(((e.listPrice * Math.min(100, b.value)) / 100) * 100) / 100 : b.value;
    if (amount > 0 && !b.reason) throw new HttpError(400, 'Choose a reason for the discount.');
    await setEnrollmentDiscount(company.id, e.id, { amount, reason: b.reason ?? null }, actorOf(req));
    await audit(req, 'education.discount', 'course_enrollment', e.id, { companyId: company.id, amount, reason: b.reason });
    res.json({ enrollment: await prisma.courseEnrollment.findUnique({ where: { id: e.id } }) });
  }),
);

educationRouter.post(
  '/enrollments/:id/accept',
  ah(async (req, res) => {
    const { company, e } = await enrollmentOf(req, req.params.id, 'MEMBER');
    await acceptEnrollment(company.id, e.id, actorOf(req));
    await audit(req, 'education.accept', 'course_enrollment', e.id, { companyId: company.id });
    res.json({ enrollment: await prisma.courseEnrollment.findUnique({ where: { id: e.id } }) });
  }),
);

educationRouter.post(
  '/enrollments/:id/reject',
  ah(async (req, res) => {
    const { company, e } = await enrollmentOf(req, req.params.id, 'MEMBER');
    const b = parse(z.object({ reason: z.string().trim().min(2).max(300) }), req.body);
    await rejectEnrollment(company.id, e.id, b.reason);
    await audit(req, 'education.reject', 'course_enrollment', e.id, { companyId: company.id, reason: b.reason });
    res.json({ ok: true });
  }),
);

educationRouter.post(
  '/enrollments/:id/promote',
  ah(async (req, res) => {
    const { company, e } = await enrollmentOf(req, req.params.id, 'MEMBER');
    await promoteFromWaitlist(company.id, e.id, actorOf(req));
    res.json({ enrollment: await prisma.courseEnrollment.findUnique({ where: { id: e.id } }) });
  }),
);

educationRouter.post(
  '/enrollments/:id/cancel',
  ah(async (req, res) => {
    const { company, e } = await enrollmentOf(req, req.params.id, 'MEMBER');
    const b = parse(z.object({ reason: z.string().trim().min(2).max(200) }), req.body);
    await cancelEnrollment(company.id, e.id, b.reason, actorOf(req));
    await audit(req, 'education.cancel', 'course_enrollment', e.id, { companyId: company.id, reason: b.reason });
    res.json({ ok: true });
  }),
);

educationRouter.get(
  '/enrollments/:id/payment-proofs',
  ah(async (req, res) => {
    const { e } = await enrollmentOf(req, req.params.id);
    const items = await prisma.salesPaymentProof.findMany({
      where: { enrollmentId: e.id },
      orderBy: { createdAt: 'desc' },
      select: { id: true, originalName: true, mimeType: true, sizeBytes: true, payerName: true, reference: true, createdAt: true },
    });
    res.json({ items });
  }),
);

educationRouter.get(
  '/payment-proofs/:proofId/file',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const proof = await prisma.salesPaymentProof.findFirst({ where: { id: req.params.proofId, companyId: company.id, enrollmentId: { not: null } } });
    if (!proof) throw notFound('Payment proof');
    res.setHeader('Content-Type', proof.mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${proof.originalName.replace(/"/g, '')}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(readPaymentProof(proof));
  }),
);

// ───────────────────────── Sessions & attendance ─────────────────────────

educationRouter.post(
  '/classes/:id/sessions',
  ah(async (req, res) => {
    const company = await companyOf(req, 'MEMBER');
    const cls = await prisma.courseClass.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!cls) throw notFound('Class');
    const b = parse(z.object({ sessions: z.array(z.object({ startsAt: z.string().datetime({ offset: true }), title: z.string().trim().max(120).optional().nullable() })).min(1).max(200) }), req.body);
    const last = await prisma.courseSession.findFirst({ where: { classId: cls.id }, orderBy: { seq: 'desc' }, select: { seq: true } });
    let seq = last?.seq ?? 0;
    const sorted = [...b.sessions].sort((a, z2) => a.startsAt.localeCompare(z2.startsAt));
    await prisma.courseSession.createMany({
      data: sorted.map((s) => ({ companyId: company.id, classId: cls.id, seq: (seq += 1), title: s.title ?? null, startsAt: new Date(s.startsAt), checkinSecret: newCheckinSecret() })),
    });
    res.status(201).json({ created: sorted.length });
  }),
);

educationRouter.delete(
  '/sessions/:id',
  ah(async (req, res) => {
    const company = await companyOf(req, 'MEMBER');
    const s = await prisma.courseSession.findFirst({ where: { id: req.params.id, companyId: company.id }, include: { _count: { select: { attendance: true } } } });
    if (!s) throw notFound('Session');
    if (s._count.attendance > 0) throw new HttpError(409, 'Students already checked in to this session; it cannot be deleted.');
    await prisma.courseSession.delete({ where: { id: s.id } });
    res.json({ ok: true });
  }),
);

/** The classroom screen: a QR that changes every 30 seconds, and who has checked in. */
educationRouter.get(
  '/sessions/:id/checkin',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const s = await prisma.courseSession.findFirst({
      where: { id: req.params.id, companyId: company.id },
      include: { class: { include: { course: { select: { title: true } } } }, attendance: { include: { enrollment: { include: { trainee: { select: { fullName: true } } } } } } },
    });
    if (!s) throw notFound('Session');
    const cur = currentCheckin(s);
    res.json({
      session: { id: s.id, seq: s.seq, title: s.title, startsAt: s.startsAt, course: s.class.course.title, className: s.class.name },
      windowOpen: checkinWindowOpen(s.startsAt),
      url: cur.url,
      qrDataUrl: await QRCode.toDataURL(cur.url, { width: 420, margin: 1 }),
      refreshInMs: cur.refreshInMs,
      checkedIn: s.attendance
        .filter((a) => a.status === 'PRESENT' || a.status === 'LATE')
        .sort((a, b) => b.checkedInAt.getTime() - a.checkedInAt.getTime())
        .map((a) => ({ name: a.enrollment.trainee.fullName, status: a.status, at: a.checkedInAt })),
      enrolled: await prisma.courseEnrollment.count({ where: { classId: s.classId, status: { in: ['ENROLLED', 'PENDING_PAYMENT', 'COMPLETED'] } } }),
    });
  }),
);

educationRouter.post(
  '/sessions/:id/attendance',
  ah(async (req, res) => {
    const company = await companyOf(req, 'MEMBER');
    const b = parse(z.object({ enrollmentId: z.string().uuid(), status: z.enum(['PRESENT', 'LATE', 'ABSENT', 'EXCUSED', 'CLEAR']) }), req.body);
    const s = await prisma.courseSession.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!s) throw notFound('Session');
    const e = await prisma.courseEnrollment.findFirst({ where: { id: b.enrollmentId, classId: s.classId } });
    if (!e) throw notFound('Student in this class');
    if (b.status === 'CLEAR') await prisma.sessionAttendance.deleteMany({ where: { sessionId: s.id, enrollmentId: e.id } });
    else
      await prisma.sessionAttendance.upsert({
        where: { sessionId_enrollmentId: { sessionId: s.id, enrollmentId: e.id } },
        create: { companyId: company.id, sessionId: s.id, enrollmentId: e.id, status: b.status, method: 'STAFF' },
        update: { status: b.status, method: 'STAFF' },
      });
    res.json({ ok: true });
  }),
);

// ───────────────────────── Certificates ─────────────────────────

educationRouter.get(
  '/enrollments/:id/certificate/eligibility',
  ah(async (req, res) => {
    const { e } = await enrollmentOf(req, req.params.id);
    res.json(await certificateEligibility(e.id));
  }),
);

educationRouter.post(
  '/enrollments/:id/certificate',
  ah(async (req, res) => {
    const { company, e } = await enrollmentOf(req, req.params.id, 'MEMBER');
    const b = parse(z.object({ override: z.boolean().optional() }), req.body ?? {});
    if (b.override) assertCompanyRole(req, company, 'ADMIN'); // only owners/admins can issue without meeting the rules
    const updated = await issueCertificate(company.id, e.id, { override: b.override });
    await audit(req, 'education.certificate', 'course_enrollment', e.id, { companyId: company.id, certificateNo: updated.certificateNo, override: Boolean(b.override) });
    res.json({ enrollment: updated, verifyUrl: certificateVerifyUrl(updated.certificateToken!) });
  }),
);

educationRouter.get(
  '/enrollments/:id/certificate/pdf',
  ah(async (req, res) => {
    const { e } = await enrollmentOf(req, req.params.id);
    const buf = await renderCertificatePdf(e.id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="certificate-${e.certificateNo}.pdf"`);
    res.send(buf);
  }),
);

// ───────────────────────── Registration forms & receipts (all course documents) ─────────────────────────

/**
 * Every course registration form and tuition receipt, including ones made before classes existed
 * (the old page). Documents from a class registration say which class/student they belong to.
 */
educationRouter.get(
  '/documents',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const docs = await prisma.generatedDocument.findMany({
      where: { companyId: company.id, docType: { in: ['SCHOOL_REGISTRATION', 'TUITION_RECEIPT'] } },
      orderBy: { createdAt: 'desc' },
      take: 500,
      select: {
        id: true,
        documentNumber: true,
        docType: true,
        title: true,
        status: true,
        paymentStatus: true,
        currency: true,
        totalAmount: true,
        paidAmount: true,
        counterpartyName: true,
        sourceType: true,
        sourceId: true,
        snapshotData: true,
        createdAt: true,
      },
    });
    // Link documents made by class registrations (form) and their payments (receipt) to the class
    const enrollmentIds = docs.filter((d) => d.sourceType === 'COURSE_ENROLLMENT' && d.sourceId).map((d) => d.sourceId!);
    const paymentIds = docs.filter((d) => d.sourceType === 'ENROLLMENT_PAYMENT' && d.sourceId).map((d) => d.sourceId!);
    const payments = paymentIds.length
      ? await prisma.enrollmentPayment.findMany({ where: { id: { in: paymentIds }, companyId: company.id }, select: { id: true, enrollmentId: true } })
      : [];
    const enrollments = await prisma.courseEnrollment.findMany({
      where: { companyId: company.id, id: { in: [...enrollmentIds, ...payments.map((p) => p.enrollmentId)] } },
      select: { id: true, classId: true, status: true, class: { select: { name: true, course: { select: { title: true } } } } },
    });
    const byEnrollment = new Map(enrollments.map((e) => [e.id, e]));
    const paymentToEnrollment = new Map(payments.map((p) => [p.id, p.enrollmentId]));
    res.json({
      items: docs.map(({ snapshotData, ...d }) => {
        const enrollmentId = d.sourceType === 'COURSE_ENROLLMENT' ? d.sourceId : d.sourceType === 'ENROLLMENT_PAYMENT' && d.sourceId ? (paymentToEnrollment.get(d.sourceId) ?? null) : null;
        const e = enrollmentId ? byEnrollment.get(enrollmentId) : undefined;
        const student = ((snapshotData as Record<string, unknown> | null)?.student ?? {}) as Record<string, unknown>;
        return {
          ...d,
          studentName: d.counterpartyName ?? (typeof student.name === 'string' ? student.name : null),
          studentCode: typeof student.id === 'string' ? student.id : null,
          course: e ? `${e.class.course.title} — ${e.class.name}` : typeof student.grade === 'string' ? student.grade : typeof student.course === 'string' ? student.course : null,
          enrollmentId: e?.id ?? null,
          classId: e?.classId ?? null,
          enrollmentStatus: e?.status ?? null,
        };
      }),
    });
  }),
);

// ───────────────────────── Students, reports, settings ─────────────────────────

educationRouter.get(
  '/trainees',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const items = await prisma.trainee.findMany({
      where: { companyId: company.id, ...(q ? { OR: [{ fullName: { contains: q, mode: 'insensitive' } }, { phone: { contains: q } }, { telegram: { contains: q, mode: 'insensitive' } }, { code: { contains: q, mode: 'insensitive' } }] } : {}) },
      orderBy: { updatedAt: 'desc' },
      take: 200,
      include: { enrollments: { include: { class: { select: { name: true, course: { select: { title: true } } } } }, orderBy: { createdAt: 'desc' } } },
    });
    res.json({ items });
  }),
);

educationRouter.get(
  '/reports',
  ah(async (req, res) => {
    const company = await companyOf(req);
    res.json(await educationReport(company.id));
  }),
);

educationRouter.get(
  '/settings',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const s = await prisma.educationSetting.findUnique({ where: { companyId: company.id } });
    res.json({
      settings: {
        schoolName: s?.schoolName ?? '',
        schoolNameKm: s?.schoolNameKm ?? '',
        schoolLogoUrl: s?.schoolLogoUrl ?? null,
        schoolPhone: s?.schoolPhone ?? '',
        schoolAddress: s?.schoolAddress ?? '',
        telegramConnected: Boolean(s?.telegramBotTokenEnc && s.telegramChatId),
        telegramChatId: s?.telegramChatId ?? '',
        notifyRegistrations: s?.notifyRegistrations ?? true,
        notifyPaymentClaims: s?.notifyPaymentClaims ?? true,
        lastTelegramError: s?.lastTelegramError ?? null,
        certMinAttendancePct: s?.certMinAttendancePct ?? 80,
        certRequireFullPayment: s?.certRequireFullPayment ?? true,
        certSignatoryName: s?.certSignatoryName ?? '',
        certSignatoryTitle: s?.certSignatoryTitle ?? '',
      },
      school: await schoolBrand(company.id),
    });
  }),
);

educationRouter.put(
  '/settings',
  ah(async (req, res) => {
    const company = await companyOf(req, 'ADMIN');
    const b = parse(
      z.object({
        schoolName: z.string().trim().max(160).optional().nullable(),
        schoolNameKm: z.string().trim().max(160).optional().nullable(),
        schoolPhone: z.string().trim().max(60).optional().nullable(),
        schoolAddress: z.string().trim().max(300).optional().nullable(),
        telegramBotToken: z.string().trim().regex(/^\d{5,15}:[A-Za-z0-9_-]{20,80}$/, 'That does not look like a Telegram bot token (123456:ABC…)').optional().nullable(),
        telegramChatId: z.string().trim().regex(/^-?\d{3,20}$|^@[A-Za-z0-9_]{4,64}$/, 'Chat ID is a number like -1001234567890 or @channelname').optional().nullable().or(z.literal('')),
        disconnectTelegram: z.boolean().optional(),
        notifyRegistrations: z.boolean().optional(),
        notifyPaymentClaims: z.boolean().optional(),
        certMinAttendancePct: z.number().int().min(0).max(100).optional(),
        certRequireFullPayment: z.boolean().optional(),
        certSignatoryName: z.string().trim().max(120).optional().nullable(),
        certSignatoryTitle: z.string().trim().max(120).optional().nullable(),
      }),
      req.body,
    );
    const { telegramBotToken, disconnectTelegram, ...rest } = b;
    const data = {
      ...rest,
      ...(rest.telegramChatId === '' ? { telegramChatId: null } : {}),
      ...(telegramBotToken ? { telegramBotTokenEnc: encryptToken(telegramBotToken) } : {}),
      ...(disconnectTelegram ? { telegramBotTokenEnc: null, telegramChatId: null, lastTelegramError: null } : {}),
    };
    await prisma.educationSetting.upsert({ where: { companyId: company.id }, create: { companyId: company.id, ...data }, update: data });
    await audit(req, 'education.settings', 'education_setting', company.id, { companyId: company.id, telegramTokenChanged: Boolean(telegramBotToken), disconnectTelegram: Boolean(disconnectTelegram) });
    res.json({ ok: true, school: await schoolBrand(company.id) });
  }),
);

educationRouter.post(
  '/settings/logo',
  uploadOne('logo'),
  ah(async (req, res) => {
    const company = await companyOf(req, 'ADMIN');
    const schoolLogoUrl = savePublicImage(company.id, req.file, 'school-logo');
    await prisma.educationSetting.upsert({ where: { companyId: company.id }, create: { companyId: company.id, schoolLogoUrl }, update: { schoolLogoUrl } });
    res.json({ schoolLogoUrl });
  }),
);

educationRouter.post(
  '/settings/telegram-test',
  ah(async (req, res) => {
    const company = await companyOf(req, 'ADMIN');
    const brand = await schoolBrand(company.id);
    const r = await notifyTelegram(company.id, 'test', `✅ <b>${brand.name.replace(/[<>&]/g, '')}</b> is connected. New course registrations will appear here.`);
    if (!r.sent) throw new HttpError(400, r.reason === 'not_configured' ? 'Add the bot token and chat ID first.' : `Telegram did not accept the message: ${'error' in r ? r.error : r.reason}`);
    res.json({ sent: true });
  }),
);

// ═════════════════════════ Public (no login) ═════════════════════════

const publicFormLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: Number(process.env.PUBLIC_FORM_RATE_LIMIT ?? 30), standardHeaders: 'draft-7', legacyHeaders: false });

async function publicClass(slug: string) {
  if (!/^[a-z0-9-]{3,80}$/.test(slug)) throw notFound('Class');
  const cls = await prisma.courseClass.findUnique({ where: { slug }, include: { course: true } });
  if (!cls || cls.status === 'DRAFT' || !cls.course.isActive) throw notFound('Class');
  await assertPublicModuleActive(cls.companyId, 'education', 'This course page');
  return cls;
}

/** Course page: poster, description, dates, seats left, price (early bird), installment plan. */
publicEducationRouter.get(
  '/classes/:slug',
  ah(async (req, res) => {
    const cls = await publicClass(req.params.slug);
    await prisma.courseClass.update({ where: { id: cls.id }, data: { pageViews: { increment: 1 } } });
    const [taken, brand, otherClasses] = await Promise.all([
      seatsTaken(cls.id),
      schoolBrand(cls.companyId),
      prisma.courseClass.findMany({ where: { courseId: cls.courseId, status: 'OPEN', id: { not: cls.id } }, select: { name: true, slug: true, startDate: true }, take: 5 }),
    ]);
    const now = priceNow(cls);
    res.json({
      school: { name: brand.name, nameKm: brand.nameKm, logoUrl: brand.logoUrl, phone: brand.phone, address: brand.address },
      course: {
        title: cls.course.title,
        titleKm: cls.course.titleKm,
        category: cls.course.category,
        descriptionHtml: toSafeHtml(cls.course.description),
        descriptionKmHtml: toSafeHtml(cls.course.descriptionKm),
        posterUrl: cls.course.posterUrl,
        certificate: cls.course.certificateEnabled,
      },
      class: {
        name: cls.name,
        status: cls.status,
        startDate: cls.startDate,
        endDate: cls.endDate,
        schedule: cls.schedule,
        teacherName: cls.teacherName,
        location: cls.location,
        currency: cls.currency,
        price: cls.price,
        priceNow: now.price,
        earlyBird: now.earlyBird,
        earlyBirdUntil: cls.earlyBirdUntil,
        capacity: cls.capacity,
        seatsLeft: cls.capacity === null ? null : Math.max(0, cls.capacity - taken),
        installmentPlan: parsePlan(cls.installmentPlan),
        requireApproval: cls.requireApproval,
      },
      otherClasses,
    });
  }),
);

publicEducationRouter.post(
  '/classes/:slug/register',
  publicFormLimiter,
  ah(async (req, res) => {
    const cls = await publicClass(req.params.slug);
    const b = parse(registrationSchema.extend({ website: z.string().max(0).optional() }), req.body); // website = honeypot
    const r = await enrollTrainee({
      companyId: cls.companyId,
      classId: cls.id,
      trainee: { fullName: b.fullName, phone: b.phone, telegram: b.telegram, gender: b.gender, guardianName: b.guardianName, guardianPhone: b.guardianPhone },
      isMinor: b.isMinor,
      experienceLevel: b.experienceLevel,
      experience: b.experience,
      payPlan: b.payPlan,
      source: 'PUBLIC_LINK',
      publicOnly: true,
    });
    const e = r.enrollment;
    res.status(r.created ? 201 : 200).json({
      status: e.status,
      alreadyRegistered: !r.created,
      // Their own page: status (waiting / accepted / waitlist), invoice, payment, receipts
      payPath: e.status === 'CANCELLED' || !e.paymentLinkToken ? null : `/course-pay/${e.paymentLinkToken}`,
    });
  }),
);

const ENROLL_TOKEN_RE = /^[A-Za-z0-9_-]{20,40}$/;
async function enrollmentByToken(token: string) {
  if (!ENROLL_TOKEN_RE.test(token)) throw notFound('Payment link');
  const e = await prisma.courseEnrollment.findUnique({
    where: { paymentLinkToken: token },
    include: { trainee: true, class: { include: { course: true } }, payments: { orderBy: { createdAt: 'asc' } }, _count: { select: { paymentProofs: true } } },
  });
  if (!e) throw notFound('Payment link');
  await assertPublicModuleActive(e.companyId, 'education', 'This payment link');
  return e;
}

/** Same shape as the sales pay page, plus the installment schedule and what to pay now. */
publicEducationRouter.get(
  '/pay/:token',
  ah(async (req, res) => {
    const e = await enrollmentByToken(req.params.token);
    const brand = await schoolBrand(e.companyId);
    const balance = Math.max(0, Math.round((e.total - e.paidAmount) * 100) / 100);
    const sched = installmentStatus(asInstallments(e.installments), e.paidAmount);
    const reg = e.registrationDocumentId ? await prisma.generatedDocument.findUnique({ where: { id: e.registrationDocumentId }, select: { documentNumber: true } }) : null;
    const payable = e.status !== 'WAITLIST' && e.status !== 'CANCELLED' && e.status !== 'PENDING_APPROVAL' && balance > 0;
    let payment: Record<string, unknown> = { mode: 'NONE' };
    if (payable) {
      const qr = await resolvePaymentQr({ companyId: e.companyId, orderNumber: reg?.documentNumber ?? e.trainee.code, currency: e.class.currency }, sched.nextAmount, brand.name, 15 * 60 * 1000);
      if (qr.mode === 'DYNAMIC_KHQR') {
        payment = { mode: 'DYNAMIC_KHQR', khqrPayload: qr.khqrPayload, qrDataUrl: await QRCode.toDataURL(qr.khqrPayload, { errorCorrectionLevel: 'M', margin: 2, width: 300 }).catch(() => null), expiresAt: qr.expiresAt, accountName: qr.accountName, bank: qr.bank };
      } else if (qr.mode === 'STATIC_QR') payment = { mode: 'STATIC_QR', staticQrUrl: qr.staticQrUrl, accountName: qr.accountName, bank: qr.bank };
    }
    const label = `${e.class.course.title} — ${e.class.name}`;
    res.json({
      merchant: { name: brand.name, phone: brand.phone, logoUrl: brand.logoUrl },
      order: {
        orderNumber: reg?.documentNumber ?? label,
        status: e.status === 'CANCELLED' ? 'CANCELLED' : e.status,
        paymentStatus: e.paymentStatus,
        currency: e.class.currency,
        customerName: e.trainee.fullName,
        items: [{ name: label, quantity: 1, unitPrice: e.listPrice, lineTotal: e.listPrice }],
        subtotal: e.listPrice,
        discountAmount: e.discountAmount,
        discountLabel: e.discountReason ? `Discount (${e.discountReason})` : 'Discount',
        taxAmount: 0,
        grandTotal: e.total,
        paidAmount: e.paidAmount,
        balance,
        amountNow: payable ? sched.nextAmount : 0,
        paymentClaimedAt: e.paymentClaimedAt,
        proofsReceived: e._count.paymentProofs,
      },
      installments: e.payPlan === 'INSTALLMENTS' ? sched.rows.map((r) => ({ label: r.label, amount: r.amount, dueDate: r.dueDate, status: r.status, overdue: r.overdue })) : null,
      notice:
        e.status === 'WAITLIST'
          ? 'You are on the waitlist. The school will contact you when a seat opens. Keep this page to check your status.'
          : e.status === 'PENDING_APPROVAL'
            ? `Thank you! ${brand.name} will check your registration. Once it is accepted you can pay on this page — keep this link.`
            : e.status === 'CANCELLED'
              ? `This registration was not accepted${e.statusNote ? `: ${e.statusNote}` : '.'}`
              : null,
      documents: {
        invoice: Boolean(reg) && e.status !== 'CANCELLED' && e.status !== 'PENDING_APPROVAL' && e.status !== 'WAITLIST',
        receipts: e.payments.filter((p) => p.receiptDocumentId).map((p) => ({ id: p.id, amount: p.amount, method: p.method, date: p.createdAt })),
      },
      payment,
    });
  }),
);

/** The student's invoice (registration form with fees and a Scan-to-pay QR) and their payment receipts. */
publicEducationRouter.get(
  '/pay/:token/invoice.pdf',
  ah(async (req, res) => {
    const e = await enrollmentByToken(req.params.token);
    if (!e.registrationDocumentId || e.status === 'CANCELLED') throw notFound('Invoice');
    const doc = await prisma.generatedDocument.findFirst({ where: { id: e.registrationDocumentId, companyId: e.companyId } });
    if (!doc || doc.status === 'VOIDED') throw notFound('Invoice');
    const payQr = await enrollmentInvoicePayQr(doc);
    const buf = await renderDocumentPdfBuffer(doc, 'modern', { payQr: payQr ?? undefined });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${doc.documentNumber}.pdf"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(buf);
  }),
);

publicEducationRouter.get(
  '/pay/:token/receipts/:paymentId.pdf',
  ah(async (req, res) => {
    const e = await enrollmentByToken(req.params.token);
    const payment = e.payments.find((p) => p.id === req.params.paymentId);
    if (!payment?.receiptDocumentId) throw notFound('Receipt');
    const doc = await prisma.generatedDocument.findFirst({ where: { id: payment.receiptDocumentId, companyId: e.companyId } });
    if (!doc) throw notFound('Receipt');
    const buf = await renderDocumentPdfBuffer(doc, 'modern');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${doc.documentNumber}.pdf"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(buf);
  }),
);

const proofUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_PROOF_BYTES, files: 1, fields: 5 } });

publicEducationRouter.post(
  '/pay/:token/claim',
  publicFormLimiter,
  (req, res, next) =>
    proofUpload.single('proof')(req, res, (err?: unknown) => {
      if (err && (err as { code?: string }).code === 'LIMIT_FILE_SIZE') return next(new HttpError(413, 'The file is too large (maximum 5 MB).'));
      next(err);
    }),
  ah(async (req, res) => {
    const e = await enrollmentByToken(req.params.token);
    if (e.status === 'CANCELLED' || e.status === 'WAITLIST' || e.status === 'PENDING_APPROVAL') throw new HttpError(409, 'There is nothing to pay for this registration yet.');
    if (e.paymentStatus === 'PAID') throw new HttpError(409, 'This registration is already paid in full.');
    const b = parse(z.object({ payerName: z.string().trim().max(120).optional(), reference: z.string().trim().max(120).optional() }), req.body ?? {});
    let proofAttached = false;
    if (req.file) {
      await savePaymentProof({ enrollmentId: e.id, companyId: e.companyId }, { buffer: req.file.buffer, originalname: req.file.originalname }, { payerName: b.payerName ?? null, reference: b.reference ?? null });
      proofAttached = true;
    }
    const note = [b.payerName && `Payer: ${b.payerName}`, b.reference && `Ref: ${b.reference}`, proofAttached && 'Proof attached'].filter(Boolean).join(' · ') || e.paymentClaimNote || null;
    await prisma.courseEnrollment.update({ where: { id: e.id }, data: { paymentClaimedAt: new Date(), paymentClaimNote: note } });
    void notifyTelegram(
      e.companyId,
      'payment_claim',
      `💵 <b>Student says they paid</b>\n${e.trainee.fullName.replace(/[<>&]/g, '')} · ${e.class.course.title.replace(/[<>&]/g, '')} — ${e.class.name.replace(/[<>&]/g, '')}${proofAttached ? '\nProof of payment attached — check it in Short Courses.' : ''}`,
    );
    res.json({ ok: true, proofAttached });
  }),
);

/** QR check-in: the student scans the classroom QR and confirms with their phone number. */
publicEducationRouter.get(
  '/checkin/:sessionId',
  ah(async (req, res) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.sessionId)) throw notFound('Session');
    const s = await prisma.courseSession.findUnique({ where: { id: req.params.sessionId }, include: { class: { include: { course: true } } } });
    if (!s) throw notFound('Session');
    await assertPublicModuleActive(s.companyId, 'education', 'Check-in');
    const brand = await schoolBrand(s.companyId);
    res.json({ school: brand.name, course: s.class.course.title, className: s.class.name, session: { seq: s.seq, title: s.title, startsAt: s.startsAt }, windowOpen: checkinWindowOpen(s.startsAt) });
  }),
);

publicEducationRouter.post(
  '/checkin/:sessionId',
  publicFormLimiter,
  ah(async (req, res) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.sessionId)) throw notFound('Session');
    const b = parse(z.object({ code: z.string().trim().min(4).max(20), phone: z.string().trim().min(6).max(40) }), req.body);
    const s = await prisma.courseSession.findUnique({ where: { id: req.params.sessionId } });
    if (!s) throw notFound('Session');
    await assertPublicModuleActive(s.companyId, 'education', 'Check-in');
    if (!checkinWindowOpen(s.startsAt)) throw new HttpError(409, 'Check-in for this session is closed.');
    if (!verifyCheckinCode(s, b.code)) throw new HttpError(410, 'This QR code has changed. Please scan the code on the screen again.');
    const phoneKey = normalizePhone(b.phone);
    const e = phoneKey
      ? await prisma.courseEnrollment.findFirst({
          where: { classId: s.classId, status: { in: ['ENROLLED', 'PENDING_PAYMENT', 'COMPLETED'] }, trainee: { companyId: s.companyId, phoneKey } },
          include: { trainee: { select: { fullName: true } } },
        })
      : null;
    if (!e) throw new HttpError(404, 'We could not find this phone number in the class. Use the number you registered with, or ask the teacher.');
    const late = Date.now() > s.startsAt.getTime() + LATE_AFTER_MS;
    const existing = await prisma.sessionAttendance.findUnique({ where: { sessionId_enrollmentId: { sessionId: s.id, enrollmentId: e.id } } });
    if (!existing) {
      await prisma.sessionAttendance.create({ data: { companyId: s.companyId, sessionId: s.id, enrollmentId: e.id, status: late ? 'LATE' : 'PRESENT', method: 'QR' } });
    }
    res.json({ ok: true, name: e.trainee.fullName, status: existing?.status ?? (late ? 'LATE' : 'PRESENT'), alreadyCheckedIn: Boolean(existing) });
  }),
);

/** Anyone can check a certificate by its QR. */
publicEducationRouter.get(
  '/certificates/:token',
  ah(async (req, res) => {
    if (!ENROLL_TOKEN_RE.test(req.params.token)) throw notFound('Certificate');
    const e = await prisma.courseEnrollment.findUnique({ where: { certificateToken: req.params.token }, include: { trainee: true, class: { include: { course: true } } } });
    if (!e || !e.certificateNo) throw notFound('Certificate');
    const brand = await schoolBrand(e.companyId);
    res.json({
      valid: e.status === 'COMPLETED',
      certificateNo: e.certificateNo,
      issuedAt: e.certificateIssuedAt,
      student: e.trainee.fullName,
      course: e.class.course.title,
      courseKm: e.class.course.titleKm,
      className: e.class.name,
      startDate: e.class.startDate,
      endDate: e.class.endDate,
      school: { name: brand.name, nameKm: brand.nameKm, logoUrl: brand.logoUrl },
    });
  }),
);

publicEducationRouter.get(
  '/certificates/:token/pdf',
  ah(async (req, res) => {
    if (!ENROLL_TOKEN_RE.test(req.params.token)) throw notFound('Certificate');
    const e = await prisma.courseEnrollment.findUnique({ where: { certificateToken: req.params.token }, select: { id: true, certificateNo: true, status: true } });
    if (!e || e.status !== 'COMPLETED') throw notFound('Certificate');
    const buf = await renderCertificatePdf(e.id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="certificate-${e.certificateNo}.pdf"`);
    res.send(buf);
  }),
);
