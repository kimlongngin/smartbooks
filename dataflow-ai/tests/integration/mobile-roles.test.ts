import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../../apps/api/src/app';
import { prisma } from '../../apps/api/src/lib/core';
import { config } from '../../apps/api/src/config';
import { writeFileSync } from 'node:fs';

/**
 * Mobile app workspaces: the app shows each person the workspace for their job (owner, sales, accountant,
 * employee), taken from the same permissions the API enforces. A seller sees their own sales, an accountant the
 * money, an employee their own HR self-service. The assistant answers from facts for that role only.
 */
const app = createApp();
const stamp = Date.now();

interface Msg {
  role: string;
  content: string;
}

describe('Mobile app roles and workspaces', () => {
  let llm: Server;
  let llmUp = true;
  let lastSystemPrompt = '';
  const saved = { ...config.aiAgent };
  let companyId = '';
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};

  /** A Bearer-token call, as the mobile app makes them. */
  const mob = (who: string, method: 'get' | 'post', path: string, body?: object) => {
    const r = request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`).set('X-Company-Id', companyId);
    return method === 'get' ? r : r.send(body ?? {});
  };

  async function register(who: string) {
    const email = `mobile-${who}-${stamp}@nexora.test`;
    const reg = await request(app).post('/api/v1/auth/register').send({ email, password: 'Password123!', name: `Mobile ${who}` });
    expect(reg.status).toBe(201);
    ids[who] = reg.body.user.id;
    return email;
  }
  async function mobileLogin(who: string, email: string) {
    const r = await request(app).post('/api/v1/mobile/auth/login').send({ email, password: 'Password123!' });
    expect(r.status).toBe(200);
    tokens[who] = r.body.accessToken;
  }

  beforeAll(async () => {
    llm = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        if (!llmUp) {
          res.statusCode = 500;
          res.end('down');
          return;
        }
        const body = JSON.parse(raw) as { messages: Msg[]; tools?: unknown };
        lastSystemPrompt = body.messages[0]?.content ?? '';
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ message: { role: 'assistant', content: 'Here is what I found.' } }));
      });
    });
    await new Promise<void>((r) => llm.listen(0, '127.0.0.1', r));
    Object.assign(config.aiAgent, { ollamaUrl: `http://127.0.0.1:${(llm.address() as AddressInfo).port}`, model: 'qwen2.5:7b', timeoutMs: 5000 });

    const ownerEmail = await register('owner');
    await mobileLogin('owner', ownerEmail);
    const cs = await request(app).post('/api/v1/companies').set('Authorization', `Bearer ${tokens.owner}`).send({ name: `Mobile Shop ${stamp}`, baseCurrency: 'USD' });
    expect(cs.status).toBe(201);
    companyId = cs.body.company.id;
    await prisma.workspaceSubscription.update({ where: { companyId }, data: { customEntitlements: { maxMembers: 50 } } });

    const sellerEmail = await register('seller');
    const accEmail = await register('accountant');
    const empEmail = await register('employee');
    await prisma.companyMember.createMany({
      data: [
        { companyId, userId: ids.seller, role: 'MEMBER', modulePermissions: { modules: { sales_commerce: 'WRITE' } } },
        { companyId, userId: ids.accountant, role: 'MEMBER', modulePermissions: { modules: { accounting_finance: 'READ' } } },
        { companyId, userId: ids.employee, role: 'MEMBER', seatClass: 'EMPLOYEE_SELF_SERVICE' },
      ],
    });
    await mobileLogin('seller', sellerEmail);
    await mobileLogin('accountant', accEmail);
    await mobileLogin('employee', empEmail);

    const emp = await mob('owner', 'post', '/payroll/employees', { firstName: 'Dara', lastName: 'Sok', position: 'Cashier', baseSalary: 400, hireDate: '2026-01-01' });
    expect(emp.status).toBe(201);
    ids.employeeRow = emp.body.employee.id;
    await prisma.employee.update({ where: { id: ids.employeeRow }, data: { userId: ids.employee, annualLeaveBalance: 10 } });

    const p = await mob('owner', 'post', '/commerce/products', { sku: `MOB-${stamp}`, name: 'Phone Case', sellingPrice: 10, stockQty: 50, status: 'PUBLISHED' });
    expect(p.status).toBe(201);
    ids.product = p.body.product.id;
  });

  afterAll(async () => {
    Object.assign(config.aiAgent, saved);
    await new Promise((r) => llm.close(r));
  });

  it('gives each person the workspaces their access allows', async () => {
    const boot = async (who: string) => (await mob(who, 'get', '/mobile/bootstrap')).body.permissions;

    const owner = await boot('owner');
    expect(owner.personas).toEqual(['OWNER', 'SALES', 'ACCOUNTANT']);
    expect(owner.primaryPersona).toBe('OWNER');

    const seller = await boot('seller');
    expect(seller.personas).toEqual(['SALES']);
    expect(seller.modules.salesPos).toBe(true);
    expect(seller.modules.accounting).toBe(false);
    expect(seller.actions.replyChats).toBe(true);

    const accountant = await boot('accountant');
    expect(accountant.personas).toEqual(['ACCOUNTANT']);
    expect(accountant.modules.salesPos).toBe(false);
    expect(accountant.actions.viewFinance).toBe(true);

    const employee = await boot('employee');
    expect(employee.personas).toEqual(['EMPLOYEE']);
    expect(employee.modules.crmInbox).toBe(false);
    const full = await mob('employee', 'get', '/mobile/bootstrap');
    expect(full.body.employee.fullName).toBe('Dara Sok');
  });

  it('opens each screen only to the roles that may see it', async () => {
    expect((await mob('accountant', 'get', '/mobile/finance')).status).toBe(200);
    expect((await mob('accountant', 'get', '/accounting/overview')).status).toBe(200);
    expect((await mob('accountant', 'get', '/mobile/sales-home')).status).toBe(403);
    expect((await mob('seller', 'get', '/mobile/finance')).status).toBe(403);
    expect((await mob('seller', 'get', '/mobile/sales-home')).status).toBe(200);
    expect((await mob('employee', 'get', '/mobile/sales-home')).status).toBe(403);
    expect((await mob('employee', 'get', '/commerce/orders')).status).toBe(403);
    expect((await mob('employee', 'get', '/ess/me')).status).toBe(200);
  });

  it("shows a seller their own sales, apart from the rest of the shop's", async () => {
    const sell = (who: string, qty: number) =>
      mob(who, 'post', '/commerce/orders', { customerName: `Buyer ${who}`, channel: 'POS', taxRatePct: 0, generateInvoice: false, items: [{ productId: ids.product, productName: 'Phone Case', quantity: qty, unitPrice: 10 }] });
    const mine = await sell('seller', 2);
    expect(mine.status).toBe(201);
    expect((await sell('owner', 3)).status).toBe(201);

    const all = await mob('seller', 'get', '/commerce/orders');
    expect(all.body.items.length).toBe(2);
    const own = await mob('seller', 'get', '/commerce/orders?seller=me');
    expect(own.body.items.map((o: { id: string }) => o.id)).toEqual([mine.body.order.id]);

    const home = await mob('seller', 'get', '/mobile/sales-home');
    expect(home.body.today).toEqual({ orders: 1, revenue: 20 });
    expect(home.body.unpaid).toEqual({ count: 1, balance: 20 });
    expect(home.body.recentOrders).toHaveLength(1);
    expect(home.body.canSell).toBe(true);
  });

  it('lets a seller reply to a customer from the inbox, and take an unassigned one', async () => {
    const dm = await mob('owner', 'post', '/commerce/social/messages', { channel: 'TELEGRAM', customerName: 'Srey Pov', body: 'Do you have phone cases?' });
    expect(dm.status).toBe(201);
    const convId = dm.body.conversation.id as string;
    await prisma.salesConversation.update({ where: { id: convId }, data: { assignedUserId: null, assignedUserName: null } });

    const r = await mob('seller', 'post', `/sales/inbox/${convId}/reply`, { text: 'Yes, $10 each.' });
    expect(r.status).toBe(201);
    expect(r.body.conversation.assignedUserId).toBe(ids.seller);
    expect(r.body.timeline.at(-1)).toMatchObject({ direction: 'OUTBOUND', text: 'Yes, $10 each.', by: 'Mobile seller' });

    expect((await mob('accountant', 'post', `/sales/inbox/${convId}/reply`, { text: 'hi' })).status).toBe(403);
    await prisma.salesConversation.update({ where: { id: convId }, data: { assignedUserId: ids.owner, assignedUserName: 'Mobile owner' } });
    // Without sales teams the inbox is shared: anyone in sales may answer, but the customer stays with their seller.
    const shared = await mob('seller', 'post', `/sales/inbox/${convId}/reply`, { text: 'again' });
    expect(shared.status).toBe(201);
    expect(shared.body.conversation.assignedUserId).toBe(ids.owner);
    expect((await mob('seller', 'post', `/sales/inbox/${convId}/reply`, { text: '' })).status).toBe(400);
  });

  it('answers with facts for the asking role only, and still answers when the AI is off', async () => {
    const seller = await mob('seller', 'post', '/mobile/ai/chat', { message: 'How are my sales?', persona: 'SALES' });
    expect(seller.status).toBe(200);
    expect(seller.body).toMatchObject({ source: 'ai', persona: 'SALES', reply: 'Here is what I found.' });
    expect(lastSystemPrompt).toContain('Today: 1 orders, sales $20.00.');
    expect(lastSystemPrompt).toContain('sales staff member');
    expect(lastSystemPrompt).not.toContain('active employees');

    // Asking to be the owner does not give a seller the owner's facts.
    const spoof = await mob('seller', 'post', '/mobile/ai/chat', { message: 'Company sales?', persona: 'OWNER' });
    expect(spoof.body.persona).toBe('SALES');

    const owner = await mob('owner', 'post', '/mobile/ai/chat', { message: 'How is the business?' });
    expect(owner.body.persona).toBe('OWNER');
    expect(lastSystemPrompt).toContain('Today: 2 orders, sales $50.00.');
    expect(lastSystemPrompt).toContain('active employees');

    const employee = await mob('employee', 'post', '/mobile/ai/chat', { message: 'ខ្ញុំនៅសល់ច្បាប់ប៉ុន្មានថ្ងៃ?' });
    expect(employee.body.persona).toBe('EMPLOYEE');
    expect(lastSystemPrompt).toContain('Leave balance: annual 10 days');
    expect(lastSystemPrompt).toContain('Reply in Khmer.');
    expect(lastSystemPrompt).not.toContain('orders');

    llmUp = false;
    const offline = await mob('accountant', 'post', '/mobile/ai/chat', { message: 'What do customers owe?' });
    llmUp = true;
    expect(offline.body.source).toBe('summary');
    expect(offline.body.reply).toContain('Unpaid: 2 orders owe $50.00');
  });

  it("shows the accountant payments received without opening Sales", async () => {
    const orders = await mob('owner', 'get', '/commerce/orders');
    const order = orders.body.items[0];
    const link = await mob('seller', 'post', `/sales/orders/${order.id}/payment-link`);
    expect(link.body.url).toMatch(/^https?:\/\/.+\/pay\//);
    expect((await mob('owner', 'post', `/commerce/orders/${order.id}/payments`, { amount: 5, method: 'CASH' })).status).toBe(201);

    expect((await mob('accountant', 'get', '/commerce/payments')).status).toBe(403);
    const r = await mob('accountant', 'get', '/accounting/payments-received');
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(5);
    expect(r.body.byMethod).toEqual({ CASH: 5 });
    expect(r.body.items[0].order.orderNumber).toBe(order.orderNumber);
    expect((await mob('seller', 'get', '/accounting/payments-received')).status).toBe(403);
  });

  it('serves every screen the app opens, with the fields the app reads', async () => {
    const period = new Date().toISOString().slice(0, 7);
    // ── Seller: inbox list → conversation → AI panel → claim / status ──
    const dm = await mob('owner', 'post', '/commerce/social/messages', { channel: 'TELEGRAM', customerName: 'Contract Buyer', body: 'Price?' });
    const convId = dm.body.conversation.id as string;
    await prisma.salesConversation.update({ where: { id: convId }, data: { assignedUserId: null, assignedUserName: null } });
    const list = await mob('seller', 'get', '/sales/inbox?view=unassigned&status=open');
    expect(list.status).toBe(200);
    expect(list.body.counts).toEqual(expect.objectContaining({ mine: expect.any(Number), unassigned: expect.any(Number), open: expect.any(Number) }));
    expect(list.body.items.find((c: { id: string }) => c.id === convId)).toMatchObject({ channel: 'TELEGRAM', status: 'NEW', lastDirection: 'INBOUND', customerName: 'Contract Buyer' });
    const detail = await mob('seller', 'get', `/sales/inbox/${convId}`);
    expect(detail.body.conversation).toMatchObject({ id: convId, canUpdate: expect.any(Boolean), canReassign: expect.any(Boolean) });
    expect(detail.body.timeline[0]).toMatchObject({ direction: 'INBOUND', text: 'Price?', at: expect.any(String) });
    const ai = await mob('seller', 'get', `/sales/ai/conversations/${convId}`);
    expect(ai.status).toBe(200);
    expect(ai.body).toMatchObject({ enabled: expect.any(Boolean), aiPaused: false, draft: null, pending: false });
    expect((await mob('seller', 'post', `/sales/inbox/${convId}/claim`)).body.conversation.assignedUserId).toBe(ids.seller);
    expect((await mob('seller', 'post', `/sales/inbox/${convId}/status`, { status: 'WAITING' })).body.conversation.status).toBe('WAITING');
    expect((await mob('seller', 'post', `/sales/inbox/${convId}/status`, { status: 'LOST', lostReason: 'Too far' })).body.conversation.lostReason).toBe('Too far');
    expect((await mob('seller', 'post', `/sales/ai/conversations/${convId}/pause`, { paused: true })).body.aiPaused).toBe(true);

    // ── Seller: order detail actions, in the order the app offers them ──
    const created = await mob('seller', 'post', '/commerce/orders', {
      customerName: 'Contract Buyer', channel: 'MANUAL', taxRatePct: 0, generateInvoice: false, confirmImmediately: false,
      items: [{ productId: ids.product, productName: 'Phone Case', quantity: 1, unitPrice: 10 }],
    });
    const orderId = created.body.order.id as string;
    const o1 = (await mob('seller', 'get', `/commerce/orders/${orderId}`)).body.order;
    expect(o1).toMatchObject({ status: 'PENDING', paymentStatus: 'UNPAID', subtotal: 10, grandTotal: 10, allowedNextStatuses: ['CONFIRMED', 'CANCELLED'] });
    expect(o1.items[0]).toMatchObject({ productName: 'Phone Case', quantity: 1, unitPrice: 10, lineTotal: 10 });
    expect((await mob('seller', 'post', `/commerce/orders/${orderId}/confirm`)).status).toBe(200);
    expect((await mob('seller', 'post', `/commerce/orders/${orderId}/status`, { status: 'SENT' })).status).toBe(200);
    expect((await mob('seller', 'post', `/commerce/orders/${orderId}/status`, { status: 'RECEIVED', confirmationSource: 'PHONE' })).status).toBe(200);
    const pay = { amount: 10, method: 'KHQR', idempotencyKey: `mob_contract_${stamp}` };
    expect((await mob('seller', 'post', `/commerce/orders/${orderId}/payments`, pay)).status).toBe(201);
    expect((await mob('seller', 'post', `/commerce/orders/${orderId}/payments`, pay)).status).toBe(200); // retried tap
    const o2 = (await mob('seller', 'get', `/commerce/orders/${orderId}`)).body.order;
    expect(o2).toMatchObject({ status: 'RECEIVED', paymentStatus: 'PAID', paidAmount: 10, allowedNextStatuses: ['COMPLETED'] });
    expect(o2.payments).toHaveLength(1);
    expect(o2.statusHistory[0]).toMatchObject({ toStatus: 'RECEIVED', fromStatus: 'SENT' });
    const other = await mob('seller', 'post', '/commerce/orders', {
      customerName: 'Changed Mind', taxRatePct: 0, generateInvoice: false, confirmImmediately: false,
      items: [{ productId: ids.product, productName: 'Phone Case', quantity: 1, unitPrice: 10 }],
    });
    expect((await mob('seller', 'post', `/commerce/orders/${other.body.order.id}/cancel`, { reason: 'Customer changed mind' })).status).toBe(200);

    // ── Employee: home → check in/out → history → requests → payslips ──
    const me0 = (await mob('employee', 'get', '/ess/me')).body;
    expect(me0).toMatchObject({ linked: true, employee: { firstName: 'Dara', lastName: 'Sok', position: 'Cashier' }, monthStats: { daysWorked: expect.any(Number), lateCount: expect.any(Number), pendingLeave: expect.any(Number) } });
    expect(Array.isArray(me0.recentPayslips)).toBe(true);
    expect((await mob('employee', 'post', '/ess/check-in', { deviceRef: 'MOBILE_APP' })).status).toBe(201);
    expect((await mob('employee', 'post', '/ess/check-in', { deviceRef: 'MOBILE_APP' })).status).toBe(409);
    expect((await mob('employee', 'get', '/ess/me')).body.todaySummary.firstCheckIn).toEqual(expect.any(String));
    expect([200, 201]).toContain((await mob('employee', 'post', '/ess/check-out', { deviceRef: 'MOBILE_APP' })).status);
    const att = (await mob('employee', 'get', '/ess/attendance')).body;
    expect(att.summaries[0]).toMatchObject({ workDate: expect.any(String), firstCheckIn: expect.any(String), status: expect.any(String) });
    expect((await mob('employee', 'post', '/ess/overtime', { workDate: new Date().toISOString().slice(0, 10), requestedHours: 2, classification: 'NORMAL_OT', reason: 'Stock count' })).status).toBe(201);
    const req = (await mob('employee', 'get', '/ess/requests')).body;
    expect(req).toMatchObject({ leaveBalances: { annualLeaveBalance: expect.any(Number), sickLeaveBalance: expect.any(Number) } });
    expect(req.overtimeRequests[0]).toMatchObject({ status: 'PENDING', requestedHours: 2, classification: 'NORMAL_OT' });
    expect((await mob('employee', 'get', '/ess/payslips')).body.items).toEqual([]);

    // ── Owner: approvals, home, more ──
    const team = (await mob('owner', 'get', '/ess/team')).body;
    const ot = team.overtimeRequests.find((r: { status: string }) => r.status === 'PENDING');
    expect(ot.employee).toMatchObject({ firstName: 'Dara', lastName: 'Sok' });
    expect((await mob('owner', 'post', `/ess/team/overtime/${ot.id}/decide`, { decision: 'APPROVE' })).status).toBe(200);
    expect((await mob('owner', 'post', `/ess/team/overtime/${ot.id}/decide`, { decision: 'APPROVE' })).status).toBe(409);
    const dash = (await mob('owner', 'get', '/mobile/dashboard')).body;
    expect(dash.manager).toMatchObject({ todayRevenue: expect.any(Number), unpaidBalance: expect.any(Number), openChats: expect.any(Number), pendingApprovals: expect.any(Number), lowStockCount: expect.any(Number) });
    for (const path of ['/mobile/reports', '/mobile/staff', '/mobile/tasks', '/mobile/products', '/mobile/forms']) {
      expect([path, (await mob('owner', 'get', path)).status]).toEqual([path, 200]);
    }
    expect((await mob('seller', 'get', '/mobile/products')).status).toBe(200);
    expect((await mob('seller', 'get', '/mobile/tasks')).status).toBe(200);

    // ── Accountant: finance home, owed, payments, month-end ──
    const ov = (await mob('accountant', 'get', '/accounting/overview')).body;
    expect(ov.kpis).toMatchObject({ cashAndBankBalance: expect.any(Number), accountsReceivable: expect.any(Number), accountsPayable: expect.any(Number), vatPayable: expect.any(Number), arOverdueCount: expect.any(Number) });
    const pnl = (await mob('accountant', 'get', `/accounting/reports/pnl?period=${period}`)).body;
    expect(pnl).toMatchObject({ totalRevenue: expect.any(Number), grossProfit: expect.any(Number), totalOperatingExpenses: expect.any(Number), netIncome: expect.any(Number) });
    const aging = (await mob('accountant', 'get', '/accounting/reports/aging')).body;
    expect(aging.arItems[0]).toMatchObject({ id: expect.any(String), orderNumber: expect.any(String), customerName: expect.any(String), balance: expect.any(Number), bucket: '0-30' });
    const close = (await mob('accountant', 'get', `/accounting/close/${period}`)).body;
    expect(close.health).toMatchObject({ score: expect.any(Number), grade: expect.any(String), blockers: expect.any(Number) });
    expect(close.checks[0]).toMatchObject({ title: expect.any(String), status: expect.stringMatching(/PASS|WARN|FAIL/) });
    expect(close.period.status).toEqual(expect.any(String));
    expect((await mob('accountant', 'get', `/accounting/payments-received?period=${period}`)).body.byMethod).toMatchObject({ KHQR: 10 });
  });

  it('lists products with pictures, prices and stock, and finds them by name, Khmer name, SKU or barcode', async () => {
    const cat = await prisma.productCategory.create({ data: { companyId, name: 'Drinks', nameKm: 'ភេសជ្ជៈ' } });
    const img = `/api/v1/public/commerce/media/${companyId}/11111111-1111-4111-8111-111111111111.jpg`;
    const tea = await prisma.product.create({
      data: {
        companyId, categoryId: cat.id, sku: `TEA-${stamp}`, slug: `tea-${stamp}`, name: 'Iced Lemon Tea', nameKm: 'តែក្រូចឆ្មា',
        barcode: `885${stamp}`.slice(0, 13), sellingPrice: 3, discountAmount: 0.5, stockQty: 4, reservedQty: 1, lowStockThreshold: 5,
        imageUrl: img, galleryUrls: [img, '/api/v1/public/commerce/media/x/second.png'], description: 'Fresh every morning',
        variants: [{ label: 'Large', sku: `TEA-L-${stamp}`, priceDelta: 1 }, { label: 'Small', price: 2 }],
      },
    });
    await prisma.product.create({ data: { companyId, sku: `OLD-${stamp}`, slug: `old-${stamp}`, name: 'Old Tea Mug', sellingPrice: 9, stockQty: 0 } });
    await prisma.product.create({ data: { companyId, sku: `DRF-${stamp}`, slug: `drf-${stamp}`, name: 'Draft Tea Set', sellingPrice: 50, status: 'DRAFT' } });

    const list = (await mob('seller', 'get', '/mobile/products?q=tea')).body;
    expect(list.products.map((p: { name: string }) => p.name)).toEqual(['Iced Lemon Tea', 'Old Tea Mug']);
    expect(list.total).toBe(2);
    expect(list.hasMore).toBe(false);
    expect(list.canSell).toBe(true);
    const card = list.products[0];
    expect(card).toMatchObject({
      id: tea.id, price: 2.5, listPrice: 3, discountAmount: 0.5, currency: 'USD', imageUrl: img, availableQty: 3, stockStatus: 'LOW', canSell: true,
      category: { id: cat.id, name: 'Drinks', nameKm: 'ភេសជ្ជៈ' },
    });
    expect(card.images).toEqual([img, '/api/v1/public/commerce/media/x/second.png']);
    expect(card.variants).toEqual([
      { index: 0, label: 'Large', sku: `TEA-L-${stamp}`, barcode: null, price: 3.5 },
      { index: 1, label: 'Small', sku: null, barcode: null, price: 1.5 },
    ]);
    expect(list.products[1]).toMatchObject({ stockStatus: 'OUT', canSell: false, imageUrl: null, images: [] });
    expect(list.categories).toEqual(expect.arrayContaining([{ id: cat.id, name: 'Drinks', nameKm: 'ភេសជ្ជៈ', count: 1 }]));

    const ids = async (qs: string) => (await mob('seller', 'get', `/mobile/products?${qs}`)).body.products.map((p: { id: string }) => p.id);
    expect(await ids('q=តែក្រូច')).toEqual([tea.id]);
    expect(await ids(`q=tea-${stamp}`.toLowerCase())).toEqual([tea.id]);
    expect(await ids(`q=${tea.barcode}`)).toEqual([tea.id]);
    expect(await ids(`categoryId=${cat.id}`)).toEqual([tea.id]);
    expect(await ids('q=tea&inStock=1')).toEqual([tea.id]);
    expect(await ids('q=tea&sort=price_desc')).toEqual([expect.any(String), tea.id]);
    expect(await ids('q=draft')).toEqual([]);

    // Paging: the app asks for the next page while scrolling; categories come with the first page only.
    const p1 = (await mob('seller', 'get', '/mobile/products?limit=1')).body;
    const p2 = (await mob('seller', 'get', '/mobile/products?limit=1&offset=1')).body;
    expect(p1.hasMore).toBe(true);
    expect(p1.products[0].id).not.toBe(p2.products[0].id);
    expect(p2.categories).toBeUndefined();

    const one = (await mob('seller', 'get', `/mobile/products/${tea.id}`)).body.product;
    expect(one).toMatchObject({ id: tea.id, description: 'Fresh every morning', price: 2.5 });
    expect((await mob('seller', 'get', '/mobile/products/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await mob('seller', 'get', '/mobile/products/not-an-id')).status).toBe(404);

    // Pictures are public files the app can load without a token.
    expect((await mob('employee', 'get', '/mobile/products')).status).toBe(403);
    expect((await mob('employee', 'get', `/mobile/products/${tea.id}`)).status).toBe(403);
    expect((await mob('accountant', 'get', '/mobile/products')).status).toBe(403);
  });

  it('sells from the app at the server price, once per sale, and says when stock is short', async () => {
    const tea = await prisma.product.findFirstOrThrow({ where: { companyId, sku: `TEA-${stamp}` } });
    await prisma.product.update({ where: { id: tea.id }, data: { stockQty: 10, reservedQty: 0 } });
    // The exact body the app sends.
    const sale = {
      idempotencyKey: `mob-${stamp}-sale-1`,
      channel: 'POS',
      taxRatePct: 0,
      items: [
        { productId: tea.id, quantity: 2, variantSku: `TEA-L-${stamp}` },
        { productId: tea.id, quantity: 1 },
      ],
      payment: { method: 'CASH', tendered: 10, reference: null },
    };
    const first = await mob('seller', 'post', '/commerce/pos/checkout', sale);
    expect(first.status).toBe(201);
    expect(first.body.order.grandTotal).toBe(9.5); // 2 × 3.50 (large) + 1 × 2.50
    expect(first.body.changeDue).toBe(0.5);
    expect(first.body.order.paymentStatus).toBe('PAID');
    const again = await mob('seller', 'post', '/commerce/pos/checkout', sale);
    expect(again.status).toBe(200);
    expect(again.body.replayed).toBe(true);
    expect(again.body.order.id).toBe(first.body.order.id);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: tea.id } })).stockQty).toBe(7);

    const tooMany = await mob('seller', 'post', '/commerce/pos/checkout', { ...sale, idempotencyKey: `mob-${stamp}-sale-2`, items: [{ productId: tea.id, quantity: 50 }] });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body.error ?? tooMany.body.message).toMatch(/Not enough stock/);
    expect((await mob('employee', 'post', '/commerce/pos/checkout', { ...sale, idempotencyKey: `mob-${stamp}-sale-3` })).status).toBe(403);
  });

  it('fills in a dynamic form from the phone: published forms only, same rules, drafts and status', async () => {
    await prisma.companyMember.update({
      where: { companyId_userId: { companyId, userId: ids.seller } },
      data: { modulePermissions: { modules: { sales_commerce: 'WRITE', smart_forms: 'WRITE' } } },
    });
    const fields = [
      { fieldKey: 'shop', label: 'Shop name', labelKm: 'ឈ្មោះហាង', fieldType: 'TEXT', position: 0, required: true },
      { fieldKey: 'kind', label: 'Customer type', fieldType: 'DROPDOWN', position: 1, required: true, options: [{ value: 'new', label: 'New' }, { value: 'old', label: 'Returning' }] },
      { fieldKey: 'why', label: 'Why did they come back?', fieldType: 'LONG_TEXT', position: 2, conditionalLogic: { showIf: [{ fieldKey: 'kind', operator: 'equals', value: 'old' }], requiredIf: [{ fieldKey: 'kind', operator: 'equals', value: 'old' }] } },
      { fieldKey: 'qty', label: 'Quantity', fieldType: 'INTEGER', position: 3, validation: { min: 0 } },
      { fieldKey: 'price', label: 'Price', fieldType: 'CURRENCY_USD', position: 4 },
      { fieldKey: 'total', label: 'Total', fieldType: 'CALCULATED', position: 5, calculationFormula: 'qty * price' },
      { fieldKey: 'visit_date', label: 'Visit date', fieldType: 'DATE', position: 6 },
      { fieldKey: 'tags', label: 'Interests', fieldType: 'MULTISELECT', position: 7, options: [{ value: 'phone', label: 'Phones' }, { value: 'case', label: 'Cases' }] },
      { fieldKey: 'ok', label: 'Customer agreed', fieldType: 'CHECKBOX', position: 8 },
    ];
    const created = await mob('owner', 'post', '/forms', { name: 'Shop visit report', nameKm: 'របាយការណ៍ចុះហាង', fields });
    expect(created.status).toBe(201);
    const formId = created.body.form.id as string;
    expect((await mob('owner', 'post', `/forms/${formId}/publish`, {})).status).toBeLessThan(300);
    const draftForm = await mob('owner', 'post', '/forms', { name: 'Unfinished form', fields });
    expect(draftForm.status).toBe(201);

    const list = (await mob('seller', 'get', '/mobile/forms')).body;
    expect(list.forms.map((f: { title: string }) => f.title)).toEqual(['Shop visit report']);
    expect(list.forms[0]).toMatchObject({ id: formId, titleKm: 'របាយការណ៍ចុះហាង', fieldCount: 9, drafts: 0 });

    const one = (await mob('seller', 'get', `/mobile/forms/${formId}`)).body;
    expect(one.fields.map((f: { fieldKey: string }) => f.fieldKey)).toEqual(fields.map((f) => f.fieldKey));
    expect(one.canSubmit).toBe(true);
    expect((await mob('seller', 'get', `/mobile/forms/${draftForm.body.form.id}`)).status).toBe(404);

    const bad = await mob('seller', 'post', `/mobile/forms/${formId}/submissions`, { values: { kind: 'old', qty: -1 } });
    expect(bad.status).toBe(422);
    expect(bad.body.validationErrors.map((e: { fieldKey: string }) => e.fieldKey).sort()).toEqual(['qty', 'shop', 'why']);

    const draft = await mob('seller', 'post', `/mobile/forms/${formId}/submissions`, { values: { shop: 'Half done' }, isDraft: true });
    expect(draft.status).toBe(201);
    expect(draft.body.submission.status).toBe('DRAFT');

    const ok = await mob('seller', 'post', `/mobile/forms/${formId}/submissions`, {
      values: { shop: 'Toul Kork branch', kind: 'new', qty: 2, price: 10, visit_date: '2026-12-11', tags: ['phone'], ok: true },
    });
    expect(ok.status).toBe(201);
    expect(ok.body.submission.status).toBe('SUBMITTED');
    expect(ok.body.submission.computedValues).toEqual({ total: 20 });

    const after = (await mob('seller', 'get', '/mobile/forms')).body;
    expect(after.forms[0].drafts).toBe(1);
    expect(after.submissions.map((x: { status: string }) => x.status).sort()).toEqual(['DRAFT', 'SUBMITTED']);
    const detail = (await mob('seller', 'get', `/mobile/forms/submissions/${ok.body.submission.id}`)).body.submission;
    expect(detail).toMatchObject({ status: 'SUBMITTED', form: { id: formId, title: 'Shop visit report' } });
    expect(detail.history.map((h: { action: string }) => h.action)).toEqual(['SUBMITTED']);
    // Someone else's submission stays private.
    expect((await mob('owner', 'get', `/mobile/forms/submissions/${ok.body.submission.id}`)).status).toBe(404);

    // Continue the saved draft: it is updated in place, never copied.
    const draftId = draft.body.submission.id;
    expect((await mob('seller', 'get', `/mobile/forms/submissions/${draftId}`)).body.submission).toMatchObject({ status: 'DRAFT', canContinue: true, values: { shop: 'Half done' } });
    const resaved = await mob('seller', 'post', `/mobile/forms/${formId}/submissions`, { draftId, values: { shop: 'Half done, more', kind: 'old' }, isDraft: true });
    expect(resaved.body.submission).toMatchObject({ id: draftId, status: 'DRAFT' });
    const stillBad = await mob('seller', 'post', `/mobile/forms/${formId}/submissions`, { draftId, values: { shop: 'Half done, more', kind: 'old' } });
    expect(stillBad.status).toBe(422);
    expect(stillBad.body.validationErrors.map((e: { fieldKey: string }) => e.fieldKey)).toEqual(['why']);
    const sent = await mob('seller', 'post', `/mobile/forms/${formId}/submissions`, { draftId, values: { shop: 'Half done, more', kind: 'old', why: 'Good service' } });
    expect(sent.status).toBe(201);
    expect(sent.body.submission).toMatchObject({ id: draftId, status: 'SUBMITTED' });
    expect((await mob('seller', 'get', '/mobile/forms')).body.forms[0].drafts).toBe(0);
    expect((await mob('seller', 'post', `/mobile/forms/${formId}/submissions`, { draftId, values: { shop: 'again' } })).status).toBe(409);
    expect((await mob('owner', 'post', `/mobile/forms/${formId}/submissions`, { draftId, values: {}, isDraft: true })).status).toBe(404);
    // Leave one draft so the phone screens show both kinds.
    await mob('seller', 'post', `/mobile/forms/${formId}/submissions`, { values: { shop: 'Russian market stall' }, isDraft: true });

    expect((await mob('employee', 'get', '/mobile/forms')).status).toBe(403);
    expect((await mob('accountant', 'post', `/mobile/forms/${formId}/submissions`, { values: { shop: 'x', kind: 'new' } })).status).toBe(403);
  });

  it('gives the seller the invoice and receipt of a sale as PDF to print or share', async () => {
    const tea = await prisma.product.findFirstOrThrow({ where: { companyId, sku: `TEA-${stamp}` } });
    const sale = await mob('seller', 'post', '/commerce/pos/checkout', {
      idempotencyKey: `mob-${stamp}-print`, channel: 'POS', taxRatePct: 10, items: [{ productId: tea.id, quantity: 1 }], payment: { method: 'CASH', tendered: 5, reference: null },
    });
    expect(sale.status).toBe(201);
    for (const docId of [sale.body.invoiceDocumentId, sale.body.receiptDocumentId]) {
      expect(docId).toEqual(expect.any(String));
      const pdf = await mob('seller', 'get', `/documents/documents/${docId}/pdf`).buffer(true);
      expect(pdf.status).toBe(200);
      expect(pdf.headers['content-type']).toContain('application/pdf');
      expect(Buffer.from(pdf.body).subarray(0, 4).toString()).toBe('%PDF');
    }
    // An order without an invoice yet gets one on request.
    const plain = await mob('seller', 'post', '/commerce/orders', { customerName: 'Walk-in', channel: 'POS', taxRatePct: 0, generateInvoice: false, items: [{ productId: ids.product, productName: 'Phone Case', quantity: 1, unitPrice: 10 }] });
    const inv = await mob('seller', 'post', `/commerce/orders/${plain.body.order.id}/generate-invoice`, {});
    expect(inv.status).toBe(201);
    expect((await mob('seller', 'get', `/documents/documents/${inv.body.invoice.id}/pdf`)).status).toBe(200);
    const pnl = await mob('accountant', 'get', `/accounting/reports/pnl/pdf?period=${new Date().toISOString().slice(0, 7)}`).buffer(true);
    expect(pnl.status).toBe(200);
    expect(pnl.headers['content-type']).toContain('application/pdf');
    expect((await mob('employee', 'get', `/documents/documents/${sale.body.invoiceDocumentId}/pdf`)).status).toBe(403);
  });

  it('decides a leave request once, even when approved twice at the same moment', async () => {
    const lv = await mob('employee', 'post', '/ess/leave', { leaveType: 'ANNUAL', startDate: '2026-12-21', endDate: '2026-12-22', days: 2, reason: 'Family visit' });
    expect(lv.status).toBe(201);
    const id = lv.body.leaveRequest.id;

    const [a, b] = await Promise.all([
      mob('owner', 'post', `/ess/team/leave/${id}/decide`, { decision: 'APPROVE' }),
      mob('owner', 'post', `/ess/team/leave/${id}/decide`, { decision: 'APPROVE' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const emp = await prisma.employee.findUnique({ where: { id: ids.employeeRow } });
    expect(emp?.annualLeaveBalance).toBe(8);

    const late = await mob('owner', 'post', `/ess/team/leave/${id}/decide`, { decision: 'REJECT' });
    expect(late.status).toBe(409);
  });

  it('lets the owner see what each person did and control their access, with the same rules as the web', async () => {
    const team = await mob('owner', 'get', '/mobile/staff');
    expect(team.status).toBe(200);
    const seller = team.body.staff.find((m: { userId: string }) => m.userId === ids.seller);
    const me = team.body.staff.find((m: { userId: string }) => m.userId === ids.owner);
    expect(me.isMe).toBe(true);
    expect(seller.today.orders).toBeGreaterThan(0);
    expect(seller.today.salesUsd).toBeGreaterThan(0);
    expect(seller.access).toMatchObject({ sales_commerce: 'WRITE', smart_forms: 'WRITE', accounting_finance: 'NONE' });
    expect(seller.lastActiveAt).toEqual(expect.any(String));

    const feed = await mob('owner', 'get', '/mobile/staff/activity?days=1');
    expect(feed.status).toBe(200);
    const sale = feed.body.items.find((i: { action: string }) => i.action === 'commerce.pos_checkout');
    expect(sale).toMatchObject({ userId: ids.seller, userName: 'Mobile seller', kind: 'SALE', label: 'Made a sale at the counter', labelKm: 'បានលក់នៅបញ្ជរ' });
    expect(sale).not.toHaveProperty('ip');
    const mine = (await mob('owner', 'get', `/mobile/staff/activity?userId=${ids.seller}&kind=SALE`)).body.items;
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((i: { userId: string; kind: string }) => i.userId === ids.seller && i.kind === 'SALE')).toBe(true);
    const page = await mob('owner', 'get', '/mobile/staff/activity?limit=1');
    expect(page.body.items).toHaveLength(1);
    const next = await mob('owner', 'get', `/mobile/staff/activity?limit=1&before=${page.body.nextBefore}`);
    expect(next.body.items[0].id).not.toBe(page.body.items[0].id);

    // Take forms away from the seller, then give them back; both changes are flagged for the owner.
    const off = await mob('owner', 'patch', `/mobile/staff/${seller.memberId}`, { modules: { smart_forms: 'NONE' } });
    expect(off.status).toBe(200);
    expect(off.body.member.access).toMatchObject({ smart_forms: 'NONE', sales_commerce: 'WRITE' });
    expect((await mob('seller', 'get', '/mobile/forms')).status).toBe(403);
    expect((await mob('owner', 'patch', `/mobile/staff/${seller.memberId}`, { modules: { smart_forms: 'WRITE' } })).body.member.access.smart_forms).toBe('WRITE');
    const flagged = (await mob('owner', 'get', '/mobile/staff/activity?flagged=1&days=1')).body.items;
    expect(flagged.length).toBeGreaterThan(0);
    expect(flagged.every((i: { sensitive: boolean }) => i.sensitive)).toBe(true);
    expect(flagged.filter((i: { action: string }) => i.action === 'company.member_update')).toHaveLength(2);
    expect(flagged.some((i: { action: string }) => i.action === 'mobile.staff.update')).toBe(false);

    // Nobody locks themselves out, made-up roles are refused, and only managers get in.
    expect((await mob('owner', 'patch', `/mobile/staff/${me.memberId}`, { status: 'SUSPENDED' })).status).toBe(409);
    expect((await mob('owner', 'patch', `/mobile/staff/${seller.memberId}`, { role: 'OWNER' })).status).toBe(400);
    for (const who of ['seller', 'accountant', 'employee']) {
      expect((await mob(who, 'get', '/mobile/staff')).status).toBe(403);
      expect((await mob(who, 'get', '/mobile/staff/activity')).status).toBe(403);
      expect((await mob(who, 'patch', `/mobile/staff/${seller.memberId}`, { status: 'SUSPENDED' })).status).toBe(403);
    }
  });

  /**
   * With MOBILE_FIXTURES_OUT=<file>, records what every screen of the app gets from this server, for each role,
   * so the app's screen tests run on real responses (nexora-mobile/test/fixtures/server_responses.json).
   */
  it.runIf(Boolean(process.env.MOBILE_FIXTURES_OUT))('records real responses for the app screen tests', async () => {
    const period = new Date().toISOString().slice(0, 7);
    const order = await prisma.salesOrder.findFirstOrThrow({ where: { companyId, sellerId: ids.seller }, orderBy: { createdAt: 'desc' } });
    const conv = await prisma.salesConversation.findFirstOrThrow({ where: { companyId } });
    const tea = await prisma.product.findFirstOrThrow({ where: { companyId, sku: `TEA-${stamp}` } });
    const form = await prisma.smartForm.findFirstOrThrow({ where: { companyId, status: 'PUBLISHED' } });
    const gets = [
      '/mobile/bootstrap', '/mobile/dashboard', '/mobile/sales-home', '/mobile/reports', '/mobile/staff', '/mobile/staff/activity', '/mobile/tasks', '/mobile/forms',
      '/mobile/products', `/mobile/products/${tea.id}`,
      '/mobile/forms', `/mobile/forms/${form.id}`,
      '/commerce/orders', `/commerce/orders/${order.id}`,
      '/sales/inbox', `/sales/inbox/${conv.id}`, `/sales/ai/conversations/${conv.id}`,
      '/accounting/overview', `/accounting/reports/pnl?period=${period}`, '/accounting/reports/aging', `/accounting/close/${period}`,
      `/accounting/payments-received?period=${period}`,
      '/ess/me', '/ess/attendance', '/ess/requests', '/ess/payslips', '/ess/team',
    ];
    const out: Record<string, Record<string, { status: number; body: unknown }>> = {};
    for (const who of ['owner', 'seller', 'accountant', 'employee']) {
      out[who] = {};
      for (const path of gets) {
        const r = await mob(who, 'get', path);
        out[who][`GET ${path.split('?')[0]}`] = { status: r.status, body: r.body };
      }
    }
    const sale = await mob('seller', 'post', '/commerce/pos/checkout', {
      idempotencyKey: `mob-${stamp}-fixture`, channel: 'POS', taxRatePct: 10,
      items: [{ productId: tea.id, quantity: 1 }], payment: { method: 'CASH', tendered: 5, reference: null },
    });
    out.seller['POST /commerce/pos/checkout'] = { status: sale.status, body: sale.body };
    const short = await mob('seller', 'post', '/commerce/pos/checkout', {
      idempotencyKey: `mob-${stamp}-fixture-short`, channel: 'POS', taxRatePct: 10, items: [{ productId: tea.id, quantity: 9999 }],
    });
    out.seller['POST /commerce/pos/checkout#409'] = { status: short.status, body: short.body };
    // Forms: one sent and one draft of the seller's, plus what sending gives back.
    const sentSub = await prisma.smartFormSubmission.findFirstOrThrow({ where: { companyId, submittedById: ids.seller, status: 'SUBMITTED' } });
    const draftSub = await prisma.smartFormSubmission.findFirstOrThrow({ where: { companyId, submittedById: ids.seller, status: 'DRAFT' } });
    for (const sub of [sentSub, draftSub]) {
      const r = await mob('seller', 'get', `/mobile/forms/submissions/${sub.id}`);
      out.seller[`GET /mobile/forms/submissions/${sub.id}`] = { status: r.status, body: r.body };
    }
    const formBad = await mob('seller', 'post', `/mobile/forms/${form.id}/submissions`, { values: { kind: 'old' } });
    out.seller['POST /mobile/forms/submissions#422'] = { status: formBad.status, body: formBad.body };
    writeFileSync(
      process.env.MOBILE_FIXTURES_OUT!,
      JSON.stringify({ companyId, productId: tea.id, formId: form.id, submissionId: sentSub.id, draftId: draftSub.id, orderId: order.id, conversationId: conv.id, roles: out }, null, 1),
    );
  });
});
