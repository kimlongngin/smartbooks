/**
 * Scheduled Reports: every few minutes, runs the schedules that are due, emails the files (PDF or Excel)
 * through the company mail account and posts an in-app notification. A schedule is claimed by moving its
 * nextRunAt forward first, so two API processes never send the same run twice.
 */
import { prisma, logger } from '../core';
import { getPlanEntitlements } from '../subscriptions';
import { emitNotification } from '../notificationsEngine';
import { runReport } from './catalog';
import { toPdf, toXlsx } from './export';
import { sendCompanyMail } from './mailer';
import type { ReportParams, ReportResult } from './core';

const KH_OFFSET = 7 * 3600_000;
const SWEEP_MS = 5 * 60_000;

export interface ScheduleTiming {
  frequency: string;
  dayOfWeek?: number | null;
  dayOfMonth?: number | null;
  hour: number;
}

/** Next run strictly after `after`, at `hour` Cambodia time. */
export function nextRunAt(t: ScheduleTiming, after = new Date()): Date {
  const local = new Date(after.getTime() + KH_OFFSET);
  const base = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d, t.hour, 0, 0) - KH_OFFSET);
  let y = local.getUTCFullYear();
  let m = local.getUTCMonth();
  let d = local.getUTCDate();
  for (let i = 0; i < 400; i++) {
    const cand = base(y, m, d);
    const dow = new Date(Date.UTC(y, m, d)).getUTCDay();
    const ok = t.frequency === 'DAILY' || (t.frequency === 'WEEKLY' && dow === (t.dayOfWeek ?? 1)) || (t.frequency === 'MONTHLY' && d === Math.min(t.dayOfMonth ?? 1, 28));
    if (ok && cand.getTime() > after.getTime()) return cand;
    const nx = new Date(Date.UTC(y, m, d + 1));
    y = nx.getUTCFullYear();
    m = nx.getUTCMonth();
    d = nx.getUTCDate();
  }
  return new Date(after.getTime() + 86400_000);
}

export type ScheduledItem = { key: string; params?: ReportParams; title?: string };

export async function deliverSchedule(scheduleId: string, opts: { manual?: boolean } = {}) {
  const s = await prisma.scheduledReport.findUnique({ where: { id: scheduleId } });
  if (!s) return { ok: false, error: 'Not found' };
  const items = (Array.isArray(s.reports) ? s.reports : []) as unknown as ScheduledItem[];
  const recipients = (Array.isArray(s.recipients) ? s.recipients : []).filter((x): x is string => typeof x === 'string' && /.+@.+\..+/.test(x));
  let status = 'SENT';
  let error: string | null = null;
  try {
    const results: ReportResult[] = [];
    for (const it of items) {
      const r = await runReport(s.companyId, it.key, it.params ?? {});
      if (it.title) r.title = it.title;
      results.push(r);
    }
    if (!results.length) throw new Error('No reports in this schedule');
    if (recipients.length) {
      const date = new Date(Date.now() + KH_OFFSET).toISOString().slice(0, 10);
      const file = s.format === 'EXCEL' ? await toXlsx(results) : await toPdf(results);
      const ext = s.format === 'EXCEL' ? 'xlsx' : 'pdf';
      const safe = s.name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'reports';
      const list = results.map((r) => `• ${r.title} — ${r.subtitle}`).join('\n');
      await sendCompanyMail(s.companyId, {
        to: recipients,
        subject: `${s.name} — ${results[0].companyName} (${date})`,
        text: `Hello,\n\nAttached: ${s.name} from AutoBooks.\n\n${list}\n\nThis email is sent ${s.frequency.toLowerCase()} by a scheduled report. Change it in AutoBooks → Reports → Scheduled Reports.`,
        html: `<p>Hello,</p><p>Attached: <b>${escapeHtml(s.name)}</b> from AutoBooks.</p><ul>${results.map((r) => `<li>${escapeHtml(r.title)} — ${escapeHtml(r.subtitle)}</li>`).join('')}</ul><p style="color:#64748b;font-size:12px">Sent ${s.frequency.toLowerCase()} by a scheduled report. Change it in AutoBooks → Reports → Scheduled Reports.</p>`,
        attachments: [{ filename: `${safe}-${date}.${ext}`, content: file, contentType: s.format === 'EXCEL' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf' }],
      });
    } else if (!s.inApp) {
      throw new Error('No email recipients and in-app is off');
    }
    if (s.inApp) {
      const users = s.createdById
        ? [s.createdById]
        : (await prisma.companyMember.findMany({ where: { companyId: s.companyId, status: 'ACTIVE', role: { in: ['OWNER', 'ADMIN'] } }, select: { userId: true } })).map((m) => m.userId);
      const single = items.length === 1 ? items[0] : null;
      const link = single ? `/app/reports/run/${single.key}?p=${encodeURIComponent(JSON.stringify(single.params ?? {}))}` : `/app/reports/scheduled`;
      for (const userId of users) {
        await emitNotification({
          companyId: s.companyId,
          userId,
          category: 'SYSTEM',
          title: `Scheduled report ready: ${s.name}`,
          titleKm: `របាយការណ៍តាមកាលវិភាគរួចរាល់៖ ${s.name}`,
          body: `${results.map((r) => r.title).join(', ')}${recipients.length ? ` — emailed to ${recipients.length} recipient(s)` : ''}.`,
          bodyKm: `${results.map((r) => r.titleKm).join(', ')}${recipients.length ? ` — បានផ្ញើអ៊ីមែលទៅ ${recipients.length} នាក់` : ''}។`,
          link,
          entityType: 'scheduled_report',
          entityId: `${s.id}:${Date.now()}`,
        });
      }
    }
  } catch (err) {
    status = 'FAILED';
    error = (err as Error).message.slice(0, 500);
    logger.warn({ err: error, scheduleId }, '[reports] scheduled report failed');
  }
  await prisma.scheduledReport.update({ where: { id: s.id }, data: { lastRunAt: new Date(), lastStatus: opts.manual ? `${status} (sent now)` : status, lastError: error } });
  return { ok: status === 'SENT', error };
}

const escapeHtml = (x: string) => x.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);

export async function runDueSchedules(now = new Date()) {
  const due = await prisma.scheduledReport.findMany({ where: { active: true, nextRunAt: { lte: now } }, take: 50 });
  let ran = 0;
  for (const s of due) {
    const next = nextRunAt(s, now);
    const claimed = await prisma.scheduledReport.updateMany({ where: { id: s.id, nextRunAt: s.nextRunAt }, data: { nextRunAt: next } });
    if (!claimed.count) continue;
    // Not on the plan any more (e.g. moved to Free): skip quietly; the schedule is kept for when they upgrade.
    const { entitlements } = await getPlanEntitlements(s.companyId).catch(() => ({ entitlements: null }));
    if (!entitlements?.scheduledReports) continue;
    await deliverSchedule(s.id);
    ran++;
  }
  return ran;
}

let timer: NodeJS.Timeout | null = null;
export function startReportScheduler() {
  if (timer) return;
  const tick = () => runDueSchedules().catch((err) => logger.warn({ err: (err as Error).message }, '[reports] scheduler sweep failed'));
  setTimeout(tick, 45_000).unref();
  timer = setInterval(tick, SWEEP_MS);
  timer.unref();
}
export function stopReportScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}
