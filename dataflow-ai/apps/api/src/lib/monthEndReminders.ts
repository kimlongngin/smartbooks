/**
 * Time-based month-end reminders. Runs hourly inside the API process; each reminder has a key,
 * so it is sent once per company per month no matter how often the sweep runs.
 *   • 1st of the month   → "November has ended — time to close" (with the current health score)
 *   • 10th, still open    → "Reminder: November is not closed yet"
 *   • 5 days before due   → "Tax due soon"
 *   • after the due date  → "Tax overdue"
 */
import { prisma, logger } from './core';
import { evaluateMonthEnd, computeTaxFromLedger, previousPeriodKey } from './monthEndClose';
import { notifyAccountingAdmins } from './monthEndNotifications';

const DAY = 86_400_000;
const usd = (n: number) => `$${(Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const ymd = (d: Date) => d.toISOString().slice(0, 10);

export async function runMonthEndReminders(opts: { now?: Date; companyIds?: string[] } = {}) {
  const now = opts.now ?? new Date();
  const thisKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const periodKey = previousPeriodKey(thisKey);
  const companies = await prisma.accountingSetting.findMany({
    where: opts.companyIds ? { companyId: { in: opts.companyIds } } : {},
    select: { companyId: true },
  });
  let sent = 0;
  for (const { companyId } of companies) {
    try {
      sent += await remindCompany(companyId, periodKey, now);
    } catch (err) {
      logger.warn({ err: (err as Error).message, companyId }, '[month-end] reminder failed');
    }
  }
  return { periodKey, companies: companies.length, sent };
}

async function remindCompany(companyId: string, periodKey: string, now: Date) {
  let sent = 0;
  const period = await prisma.accountingPeriod.findUnique({ where: { companyId_periodKey: { companyId, periodKey } } });
  const closed = period?.status === 'CLOSED' || period?.status === 'LOCKED';

  if (!closed) {
    const s = await evaluateMonthEnd(companyId, periodKey);
    const blockers = s.health.blockers;
    sent += await notifyAccountingAdmins(companyId, {
      periodKey,
      key: `${periodKey}:close-due`,
      title: `${periodKey} has ended — time to close the month`,
      titleKm: `ខែ ${periodKey} បានបញ្ចប់ — ដល់ពេលបិទខែ`,
      body: `Books health ${s.health.score}/100 (${s.health.grade})${blockers ? `, ${blockers} item(s) to fix first` : ''}. Press “Close the month” — it invoices, checks, prepares the tax return and locks the month.`,
      bodyKm: `ពិន្ទុសុខភាពបញ្ជី ${s.health.score}/100 (${s.health.grade})${blockers ? `, មាន ${blockers} ធាតុត្រូវកែជាមុន` : ''}។ ចុច “បិទខែ”។`,
    });
    if (now.getUTCDate() >= 10) {
      sent += await notifyAccountingAdmins(companyId, {
        periodKey,
        key: `${periodKey}:close-reminder`,
        title: `Reminder: ${periodKey} is not closed yet`,
        titleKm: `រំលឹក៖ ខែ ${periodKey} មិនទាន់បិទ`,
        body: 'Close it before filing tax so the return matches your books.',
        bodyKm: 'សូមបិទមុនដាក់លិខិតប្រកាសពន្ធ ដើម្បីឱ្យត្រូវនឹងបញ្ជី។',
      });
    }
  }

  const ret = await prisma.taxReturn.findUnique({
    where: { companyId_returnType_periodKey: { companyId, returnType: 'MONTHLY_TAX', periodKey } },
    select: { paymentStatus: true, estimatedTotalTaxUsd: true, dueDate: true },
  });
  if (ret?.paymentStatus === 'PAID') return sent;
  const ledger = ret ? null : await computeTaxFromLedger(companyId, periodKey);
  const amount = ret?.estimatedTotalTaxUsd ?? ledger!.estimatedTotalTaxUsd;
  const due = ret?.dueDate ?? ledger!.dueDate;
  if (amount <= 0) return sent;
  const daysLeft = Math.ceil((due.getTime() - now.getTime()) / DAY);

  if (daysLeft > 0 && daysLeft <= 5) {
    sent += await notifyAccountingAdmins(companyId, {
      periodKey,
      key: `${periodKey}:tax-due-soon`,
      title: `Tax for ${periodKey} is due in ${daysLeft} day(s) — ${usd(amount)}`,
      titleKm: `ពន្ធខែ ${periodKey} ត្រូវបង់ក្នុងរយៈពេល ${daysLeft} ថ្ងៃ — ${usd(amount)}`,
      body: `Deadline ${ymd(due)}. File and pay on tax.gov.kh, then record the payment in Month-End Close.`,
      bodyKm: `ថ្ងៃផុតកំណត់ ${ymd(due)}។ ដាក់ និងបង់នៅ tax.gov.kh រួចកត់ត្រាក្នុងទំព័របិទខែ។`,
    });
  } else if (daysLeft <= 0) {
    sent += await notifyAccountingAdmins(companyId, {
      periodKey,
      key: `${periodKey}:tax-overdue`,
      title: `⚠ Tax for ${periodKey} is overdue — ${usd(amount)}`,
      titleKm: `⚠ ពន្ធខែ ${periodKey} ហួសកាលកំណត់ — ${usd(amount)}`,
      body: `It was due ${ymd(due)}. GDT adds penalties and interest for late payment — pay as soon as possible.`,
      bodyKm: `ផុតកំណត់ ${ymd(due)}។ អគ្គនាយកដ្ឋានពន្ធដារបន្ថែមការពិន័យ និងការប្រាក់ — សូមបង់ឱ្យបានឆាប់។`,
    });
  }
  return sent;
}

let timer: NodeJS.Timeout | null = null;

/** Start the hourly sweep (call once from the API entrypoint). Disable with MONTH_END_REMINDERS=off. */
export function startMonthEndReminders() {
  if (timer || process.env.MONTH_END_REMINDERS === 'off' || process.env.NODE_ENV === 'test') return;
  const tick = () => void runMonthEndReminders().catch((err) => logger.warn({ err: (err as Error).message }, '[month-end] sweep failed'));
  setTimeout(tick, 60_000).unref();
  timer = setInterval(tick, 60 * 60_000);
  timer.unref();
}

export function stopMonthEndReminders() {
  if (timer) clearInterval(timer);
  timer = null;
}
