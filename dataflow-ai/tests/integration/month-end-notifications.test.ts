import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';
import { runMonthEndReminders } from '../../apps/api/src/lib/monthEndReminders';

const app = createApp();
const ym = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
const thisMonth = ym(new Date());
const [ty, tm] = thisMonth.split('-').map(Number);
/** A moment inside next month (so "this month" is the one that just ended). */
const nextMonthDay = (day: number) => new Date(Date.UTC(ty, tm, day, 3, 0, 0));

type Note = { title: string; category: string; link: string | null };

describe('Month-End Autopilot — step notifications & reminders', () => {
  let agent: ReturnType<typeof request.agent>;
  let csrf = '';
  let companyId = '';

  const h = () => ({ 'X-CSRF-Token': csrf, 'X-Company-Id': companyId });
  const notes = async (): Promise<Note[]> => {
    const r = await agent.get('/api/v1/notifications').query({ category: 'ACCOUNTING', limit: 100 }).set(h());
    expect(r.status).toBe(200);
    return r.body.items;
  };

  beforeAll(async () => {
    agent = request.agent(app);
    const reg = await agent.post('/api/v1/auth/register').send({ email: `mecn-${Date.now()}@nexora.test`, password: 'Password123!', name: 'Owner Notify' });
    expect(reg.status).toBe(201);
    const raw = reg.headers['set-cookie'];
    const cookieStr = Array.isArray(raw) ? raw.map((c: string) => c.split(';')[0]).join('; ') : String(raw ?? '');
    csrf = (reg.headers['x-csrf-token'] as string) ?? cookieStr.match(/df_csrf=([^;]+)/)?.[1] ?? '';
    const comp = await agent.post('/api/v1/companies').set('X-CSRF-Token', csrf).send({ name: 'Notify Co', industry: 'Retail', baseCurrency: 'USD' });
    companyId = comp.body.company.id;
    const prod = await agent.post('/api/v1/commerce/products').set(h()).send({ sku: 'N-1', name: 'Notify Widget', sellingPrice: 50, purchaseCost: 20, stockQty: 10 });
    const ord = await agent.post('/api/v1/commerce/orders').set(h()).send({
      customerName: 'Bopha',
      channel: 'POS',
      taxRatePct: 10,
      confirmImmediately: true,
      generateInvoice: false,
      items: [{ productId: prod.body.product.id, productName: 'Notify Widget', sku: 'N-1', quantity: 2, unitPrice: 50 }],
    });
    expect(ord.status).toBe(201);
  });

  it('sends one notification per step that did something, linking to the month', async () => {
    const run = await agent.post(`/api/v1/accounting/close/${thisMonth}/run`).set(h()).send({});
    expect(run.status).toBe(200);
    const list = await notes();
    const titles = list.map((n) => n.title);
    expect(titles.some((t) => t.startsWith('Step 1 · Sales: done'))).toBe(true);
    expect(titles.some((t) => t.startsWith(`Step 8 · Tax: ${thisMonth} return ready`))).toBe(true);
    expect(list.every((n) => n.category === 'ACCOUNTING' && n.link === `/app/accounting/close?period=${thisMonth}`)).toBe(true);
  });

  it('sends a "time to close" reminder once when the month ends, and a reminder on the 10th', async () => {
    const before = (await notes()).length;
    const r1 = await runMonthEndReminders({ now: nextMonthDay(1), companyIds: [companyId] });
    expect(r1.periodKey).toBe(thisMonth);
    expect(r1.sent).toBe(1);
    const again = await runMonthEndReminders({ now: nextMonthDay(1), companyIds: [companyId] });
    expect(again.sent).toBe(0); // no duplicates from the hourly sweep
    const r10 = await runMonthEndReminders({ now: nextMonthDay(10), companyIds: [companyId] });
    expect(r10.sent).toBe(1);
    const list = await notes();
    expect(list.length).toBe(before + 2);
    expect(list.some((n) => n.title === `${thisMonth} has ended — time to close the month`)).toBe(true);
    expect(list.some((n) => n.title === `Reminder: ${thisMonth} is not closed yet`)).toBe(true);
  });

  it('warns 5 days before the tax deadline and again when it is overdue, then stops once paid', async () => {
    const soon = await runMonthEndReminders({ now: nextMonthDay(22), companyIds: [companyId] });
    expect(soon.sent).toBe(1);
    const late = await runMonthEndReminders({ now: nextMonthDay(27), companyIds: [companyId] });
    expect(late.sent).toBe(1);
    const titles = (await notes()).map((n) => n.title);
    expect(titles.some((t) => t.startsWith(`Tax for ${thisMonth} is due in 4 day(s)`))).toBe(true); // deadline is the 25th, 17:00
    expect(titles.some((t) => t.startsWith(`⚠ Tax for ${thisMonth} is overdue`))).toBe(true);

    const pay = await agent
      .post(`/api/v1/accounting/close/${thisMonth}/pay-tax`)
      .set(h())
      .send({ paidAt: new Date().toISOString().slice(0, 10), method: 'BANK', paymentRef: 'ABA-1', officialFilingRef: 'EF-1' });
    expect(pay.status).toBe(200);
    expect((await notes()).some((n) => n.title.startsWith(`Step 8 · Tax: ${thisMonth} paid to GDT`))).toBe(true);
  });

  it('only owners and admins receive accounting notifications', async () => {
    const other = request.agent(app);
    const reg = await other.post('/api/v1/auth/register').send({ email: `mecn-x-${Date.now()}@nexora.test`, password: 'Password123!', name: 'Outsider' });
    const raw = reg.headers['set-cookie'];
    const cookieStr = Array.isArray(raw) ? raw.map((c: string) => c.split(';')[0]).join('; ') : String(raw ?? '');
    const c2 = (reg.headers['x-csrf-token'] as string) ?? cookieStr.match(/df_csrf=([^;]+)/)?.[1] ?? '';
    const r = await other.get('/api/v1/notifications').query({ category: 'ACCOUNTING' }).set({ 'X-CSRF-Token': c2 });
    expect(r.status).toBe(200);
    expect(r.body.items.length).toBe(0);
  });
});
