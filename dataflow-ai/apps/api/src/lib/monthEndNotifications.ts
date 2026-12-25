/**
 * Month-End Autopilot notifications (bell + live stream).
 * Accounting numbers are only sent to OWNER / ADMIN members, one notification per person.
 * A `key` makes a notification fire once per company (used by reminders so they don't repeat every hour).
 */
import { prisma } from './core';
import { emitNotification } from './notificationsEngine';

export const MONTH_END_ENTITY = 'month_end';

export interface MonthEndNotice {
  periodKey: string;
  title: string;
  titleKm: string;
  body?: string;
  bodyKm?: string;
  /** Fire at most once per company for this key. */
  key?: string;
}

const usd = (n: number) => `$${(Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export async function notifyAccountingAdmins(companyId: string, n: MonthEndNotice) {
  const entityId = n.key ?? `${n.periodKey}:event:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
  if (n.key) {
    const seen = await prisma.appNotification.findFirst({ where: { companyId, entityType: MONTH_END_ENTITY, entityId: n.key }, select: { id: true } });
    if (seen) return 0;
  }
  const admins = await prisma.companyMember.findMany({
    where: { companyId, status: 'ACTIVE', role: { in: ['OWNER', 'ADMIN'] } },
    select: { userId: true },
  });
  for (const a of admins) {
    await emitNotification({
      companyId,
      userId: a.userId,
      category: 'ACCOUNTING',
      title: n.title,
      titleKm: n.titleKm,
      body: n.body ?? null,
      bodyKm: n.bodyKm ?? null,
      link: `/app/accounting/close?period=${n.periodKey}`,
      entityType: MONTH_END_ENTITY,
      entityId,
    });
  }
  return admins.length;
}

// ───────────────────────── Per-step messages after a run ─────────────────────────

interface RunAction {
  code: string;
  result: 'DONE' | 'PARTIAL' | 'FAILED' | 'NOTHING_TO_DO';
  messages: string[];
}
interface CheckLite {
  code: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  fix: 'AUTO' | 'REVIEW' | null;
  title: string;
  titleKm: string;
  summary: string;
  summaryKm: string;
}

const STEP_OF: Record<string, { n: number; en: string; km: string }> = {
  SALES_NOT_POSTED: { n: 1, en: 'Sales', km: 'ការលក់' },
  PAYMENTS_NOT_POSTED: { n: 1, en: 'Collections', km: 'ការប្រមូលប្រាក់' },
  INVENTORY_GL_GAP: { n: 4, en: 'Inventory', km: 'ស្តុក' },
  PAYROLL_NOT_POSTED: { n: 5, en: 'Payroll', km: 'ប្រាក់បៀវត្សរ៍' },
  TUITION_TO_RECOGNIZE: { n: 6, en: 'Tuition', km: 'ថ្លៃសិក្សា' },
  TAX_RETURN: { n: 8, en: 'Tax', km: 'ពន្ធ' },
  TAX_PAYMENT: { n: 8, en: 'Tax', km: 'ពន្ធ' },
};

export async function notifyRunResult(
  companyId: string,
  periodKey: string,
  r: {
    actions: RunAction[];
    locked: boolean;
    scoreBefore: number;
    scoreAfter: number;
    grade: string;
    blockers: number;
    checks: CheckLite[];
    tax: { estimatedTotalTaxUsd: number; dueDate: Date };
    ended: boolean;
  },
) {
  // One notification for each step that actually did something.
  for (const a of r.actions) {
    if (a.result === 'NOTHING_TO_DO') continue;
    const st = STEP_OF[a.code] ?? { n: 0, en: 'Close', km: 'បិទខែ' };
    const failed = a.result === 'FAILED';
    const text = a.messages.slice(0, 4).join(' · ');
    if (a.code === 'TAX_RETURN' && !failed && r.tax.estimatedTotalTaxUsd <= 0) {
      await notifyAccountingAdmins(companyId, {
        periodKey,
        title: `Step ${st.n} · Tax: ${periodKey} is a nil return — nothing to pay, file by ${r.tax.dueDate.toISOString().slice(0, 10)}`,
        titleKm: `ជំហាន ${st.n} · ពន្ធ៖ ខែ ${periodKey} គ្មានពន្ធត្រូវបង់ — ដាក់លិខិតប្រកាសមុន ${r.tax.dueDate.toISOString().slice(0, 10)}`,
        body: 'A nil return must still be filed on tax.gov.kh to avoid penalties.',
        bodyKm: 'ទោះគ្មានពន្ធ ក៏ត្រូវដាក់លិខិតប្រកាសនៅ tax.gov.kh ដើម្បីជៀសវាងការពិន័យ។',
      });
      continue;
    }
    if (a.code === 'TAX_RETURN' && !failed) {
      await notifyAccountingAdmins(companyId, {
        periodKey,
        title: `Step ${st.n} · Tax: ${periodKey} return ready — ${usd(r.tax.estimatedTotalTaxUsd)} due by ${r.tax.dueDate.toISOString().slice(0, 10)}`,
        titleKm: `ជំហាន ${st.n} · ពន្ធ៖ លិខិតប្រកាស ${periodKey} រួចរាល់ — ${usd(r.tax.estimatedTotalTaxUsd)} ត្រូវបង់មុន ${r.tax.dueDate.toISOString().slice(0, 10)}`,
        body: 'File and pay on tax.gov.kh, then press “Record tax payment” in Month-End Close.',
        bodyKm: 'ដាក់លិខិតប្រកាស និងបង់នៅ tax.gov.kh រួចចុច “កត់ត្រាការបង់ពន្ធ” ក្នុងទំព័របិទខែ។',
      });
      continue;
    }
    await notifyAccountingAdmins(companyId, {
      periodKey,
      title: `${failed ? '⚠ ' : ''}Step ${st.n} · ${st.en}: ${failed ? 'could not finish' : a.result === 'PARTIAL' ? 'partly done' : 'done'} (${periodKey})`,
      titleKm: `${failed ? '⚠ ' : ''}ជំហាន ${st.n} · ${st.km}៖ ${failed ? 'មិនអាចបញ្ចប់' : 'បានធ្វើរួច'} (${periodKey})`,
      body: text,
      bodyKm: text,
    });
  }

  // One notification for each step that needs a person.
  for (const c of r.checks) {
    if (c.status === 'PASS' || c.fix !== 'REVIEW' || c.code === 'TAX_PAYMENT') continue;
    const st = STEP_OF[c.code] ?? { n: 0, en: 'Review', km: 'ពិនិត្យ' };
    await notifyAccountingAdmins(companyId, {
      periodKey,
      title: `Step ${st.n} · ${st.en} needs your review (${periodKey})`,
      titleKm: `ជំហាន ${st.n} · ${st.km} ត្រូវការការពិនិត្យរបស់អ្នក (${periodKey})`,
      body: c.summary,
      bodyKm: c.summaryKm,
    });
  }

  if (r.locked) {
    await notifyAccountingAdmins(companyId, {
      periodKey,
      title: `Step 9 · ${periodKey} is closed and locked — score ${r.scoreAfter}/100 (${r.grade})`,
      titleKm: `ជំហាន ៩ · ខែ ${periodKey} ត្រូវបានបិទ និងចាក់សោ — ពិន្ទុ ${r.scoreAfter}/100 (${r.grade})`,
      body: 'Print the month report pack to share with your accountant or bank.',
      bodyKm: 'បោះពុម្ពរបាយការណ៍ខែ ដើម្បីចែករំលែកជាមួយគណនេយ្យករ ឬធនាគារ។',
    });
  } else if (r.ended && r.blockers > 0) {
    await notifyAccountingAdmins(companyId, {
      periodKey,
      title: `${periodKey} can't be locked yet — ${r.blockers} blocking item(s)`,
      titleKm: `មិនទាន់អាចចាក់សោខែ ${periodKey} — មានបញ្ហាធំ ${r.blockers}`,
      body: `Health score ${r.scoreBefore} → ${r.scoreAfter}. Fix the red items, then press “Close the month” again.`,
      bodyKm: `ពិន្ទុ ${r.scoreBefore} → ${r.scoreAfter}។ កែធាតុពណ៌ក្រហម រួចចុច “បិទខែ” ម្តងទៀត។`,
    });
  }
}

export async function notifyFixApplied(companyId: string, periodKey: string, code: string, messages: string[]) {
  const st = STEP_OF[code] ?? { n: 0, en: 'Correction', km: 'ការកែតម្រូវ' };
  await notifyAccountingAdmins(companyId, {
    periodKey,
    title: `Step ${st.n} · ${st.en}: correction posted (${periodKey})`,
    titleKm: `ជំហាន ${st.n} · ${st.km}៖ បានកត់ត្រាការកែតម្រូវ (${periodKey})`,
    body: messages.join(' · '),
    bodyKm: messages.join(' · '),
  });
}

export async function notifyTaxPaid(companyId: string, periodKey: string, amountUsd: number, ref: string, entryNumber: string | null) {
  await notifyAccountingAdmins(companyId, {
    periodKey,
    title: `Step 8 · Tax: ${periodKey} paid to GDT — ${usd(amountUsd)}`,
    titleKm: `ជំហាន ៨ · ពន្ធ៖ បានបង់ពន្ធខែ ${periodKey} — ${usd(amountUsd)}`,
    body: `Ref ${ref}${entryNumber ? ` · booked as ${entryNumber}` : ''}. Keep the GDT receipt in Tax Center.`,
    bodyKm: `លេខយោង ${ref}${entryNumber ? ` · ${entryNumber}` : ''}។ រក្សាបង្កាន់ដៃពន្ធក្នុងមជ្ឈមណ្ឌលពន្ធ។`,
  });
}
