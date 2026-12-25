import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';
import { prisma } from '../../apps/api/src/lib/core';

/**
 * Nexora Smart CRM acceptance tests (docs/CRM_DESIGN.md §6).
 * CRM records sit around the existing customers / sales orders / payments; these tests check that the CRM never
 * duplicates or invents sales, that record scope and financial masking hold, and that replays are no-ops.
 */
const app = createApp();
const stamp = Date.now();

const csrfFrom = (headers: Record<string, unknown>) => {
  const rc = headers['set-cookie'];
  const cs = Array.isArray(rc) ? rc.map((c: string) => c.split(';')[0]).join('; ') : String(rc ?? '');
  return (headers['x-csrf-token'] as string) ?? cs.match(/df_csrf=([^;]+)/)?.[1] ?? '';
};

type Agent = ReturnType<typeof request.agent>;
interface User {
  agent: Agent;
  csrf: string;
  id: string;
  name: string;
}

async function register(label: string): Promise<User> {
  const agent = request.agent(app);
  const name = `CRM ${label}`;
  const reg = await agent.post('/api/v1/auth/register').send({ email: `crm-${label.toLowerCase()}-${stamp}@nexora.test`, password: 'Password123!', name });
  expect(reg.status).toBe(201);
  return { agent, csrf: csrfFrom(reg.headers), id: reg.body.user.id, name };
}

describe('Nexora Smart CRM', () => {
  let owner: User;
  let sellerA: User;
  let sellerB: User;
  let noCrm: User;
  let outsider: User;
  let companyId = '';
  let otherCompanyId = '';
  let productId = '';

  const call = (u: User, method: 'get' | 'post' | 'patch' | 'put', path: string, body?: object, cid = companyId) => {
    const r = u.agent[method](`/api/v1${path}`).set('X-Company-Id', cid);
    return method === 'get' ? r : r.set('X-CSRF-Token', u.csrf).send(body ?? {});
  };

  beforeAll(async () => {
    owner = await register('Owner');
    sellerA = await register('SellerA');
    sellerB = await register('SellerB');
    noCrm = await register('NoCrm');
    outsider = await register('Outsider');
    const c = await owner.agent.post('/api/v1/companies').set('X-CSRF-Token', owner.csrf).send({ name: `CRM Shop ${stamp}`, baseCurrency: 'USD' });
    expect(c.status).toBe(201);
    companyId = c.body.company.id;
    const seller = { modules: { sales_commerce: 'WRITE', crm: 'WRITE' } };
    await prisma.companyMember.createMany({
      data: [
        { companyId, userId: sellerA.id, role: 'MEMBER', modulePermissions: seller },
        { companyId, userId: sellerB.id, role: 'MEMBER', modulePermissions: seller },
        { companyId, userId: noCrm.id, role: 'MEMBER', modulePermissions: { modules: { sales_commerce: 'WRITE' } } },
      ],
    });
    const p = await call(owner, 'post', '/commerce/products', { name: 'Wireless Mouse', sku: `MOU-${stamp}`, sellingPrice: 24, currency: 'USD', trackInventory: false, status: 'PUBLISHED' });
    expect(p.status).toBe(201);
    productId = p.body.product.id;

    const other = await outsider.agent.post('/api/v1/companies').set('X-CSRF-Token', outsider.csrf).send({ name: `Other Shop ${stamp}`, baseCurrency: 'USD' });
    expect(other.status).toBe(201);
    otherCompanyId = other.body.company.id;
  });

  it('seeds the default 7-stage pipeline and exposes viewer capabilities', async () => {
    const me = await call(sellerA, 'get', '/crm/me');
    expect(me.status).toBe(200);
    expect(me.body.stages.map((s: { name: string }) => s.name)).toEqual(['New', 'Contacted', 'Qualified', 'Quotation', 'Negotiation', 'Won', 'Lost']);
    expect(me.body.viewer.seesAll).toBe(false);
    expect(me.body.viewer.canSeeFinancials).toBe(false);
    const ownerMe = await call(owner, 'get', '/crm/me');
    expect(ownerMe.body.viewer.seesAll).toBe(true);
    expect(ownerMe.body.assignable.map((a: { userId: string }) => a.userId)).toEqual(expect.arrayContaining([owner.id, sellerA.id, sellerB.id]));
    expect(ownerMe.body.assignable.map((a: { userId: string }) => a.userId)).not.toContain(noCrm.id);
  });

  it('blocks members without CRM permission (module RBAC)', async () => {
    expect((await call(noCrm, 'get', '/crm/leads')).status).toBe(403);
  });

  it('workflow 1: manual lead → qualify → opportunity → quotation → accepted → one sales order + invoice', async () => {
    const lead = await call(sellerA, 'post', '/crm/leads', { name: 'Sok Dara', companyName: `ABC Trading ${stamp}`, phone: '012 555 0101', interest: '20 computer mice', estimatedValue: 480, productId });
    expect(lead.status).toBe(201);
    expect(lead.body.lead.ownerUserId).toBe(sellerA.id);
    const leadId = lead.body.lead.id;

    // Status flow; no order exists just because a lead exists
    expect((await call(sellerA, 'patch', `/crm/leads/${leadId}`, { status: 'CONTACTED' })).body.lead.firstContactedAt).toBeTruthy();
    expect((await call(sellerA, 'patch', `/crm/leads/${leadId}`, { status: 'QUALIFIED' })).status).toBe(200);
    expect(await prisma.salesOrder.count({ where: { companyId } })).toBe(0);

    const conv = await call(sellerA, 'post', `/crm/leads/${leadId}/convert`, {});
    expect(conv.status).toBe(201);
    const opp = conv.body.opportunity;
    expect(opp.stage.name).toBe('Qualified');
    expect(opp.value).toBe(480);
    // Converting twice returns the same opportunity
    const again = await call(sellerA, 'post', `/crm/leads/${leadId}/convert`, {});
    expect(again.status).toBe(200);
    expect(again.body.opportunity.id).toBe(opp.id);
    // A business customer + primary contact were created from the lead
    const customer = await prisma.customer.findUniqueOrThrow({ where: { id: conv.body.customerId } });
    expect(customer.partyType).toBe('BUSINESS');
    expect(customer.nameKm).toBeNull(); // the lead's Khmer name belongs to the contact person, not the business
    expect(customer.phoneNormalized).toBe('125550101');
    expect(await prisma.crmContact.count({ where: { customerId: customer.id, isPrimary: true } })).toBe(1);

    const stages = (await call(sellerA, 'get', '/crm/me')).body.stages as { id: string; name: string }[];
    const st = (n: string) => stages.find((s) => s.name === n)!.id;
    // Quotation stage requires a quotation; Won requires a documented outcome
    expect((await call(sellerA, 'post', `/crm/opportunities/${opp.id}/stage`, { stageId: st('Quotation') })).status).toBe(400);
    expect((await call(sellerA, 'post', `/crm/opportunities/${opp.id}/stage`, { stageId: st('Won') })).status).toBe(400);

    const q = await call(sellerA, 'post', `/crm/opportunities/${opp.id}/quotations`, { items: [{ productId, name: 'Wireless Mouse', quantity: 20, unitPrice: 24 }], taxRatePct: 10 });
    expect(q.status).toBe(201);
    expect(q.body.quotation.subtotal).toBe(480);
    expect(q.body.quotation.grandTotal).toBe(528);
    expect((await call(sellerA, 'post', `/crm/opportunities/${opp.id}/stage`, { stageId: st('Quotation') })).status).toBe(200);
    expect((await call(sellerA, 'patch', `/crm/quotations/${q.body.quotation.id}`, { status: 'SENT' })).body.quotation.status).toBe('SENT');

    // Quotation PDF via Document Studio, idempotent; it can never take a payment
    const doc = await call(sellerA, 'post', `/crm/quotations/${q.body.quotation.id}/document`, {});
    expect(doc.status).toBe(201);
    expect(doc.body.document.docType).toBe('QUOTATION');
    expect((await call(sellerA, 'post', `/crm/quotations/${q.body.quotation.id}/document`, {})).body.document.id).toBe(doc.body.document.id);
    expect((await call(owner, 'post', `/documents/documents/${doc.body.document.id}/record-payment`, { amount: 10, paymentMethod: 'CASH' })).status).toBe(409);

    // Still no sale until the customer accepts
    expect(await prisma.salesOrder.count({ where: { companyId } })).toBe(0);
    expect((await call(sellerA, 'post', `/crm/quotations/${q.body.quotation.id}/accept`, {})).status).toBe(400); // explicit customerAccepted required
    const acc = await call(sellerA, 'post', `/crm/quotations/${q.body.quotation.id}/accept`, { customerAccepted: true });
    expect(acc.status).toBe(201);
    expect(acc.body.order.grandTotal).toBe(528);
    expect(acc.body.order.customerId).toBe(customer.id);
    expect(acc.body.order.status).toBe('CONFIRMED');
    expect(acc.body.order.invoiceDocumentId).toBeTruthy();
    // Retried accept → same order, no duplicate
    const acc2 = await call(sellerA, 'post', `/crm/quotations/${q.body.quotation.id}/accept`, { customerAccepted: true });
    expect(acc2.status).toBe(200);
    expect(acc2.body.order.id).toBe(acc.body.order.id);
    expect(await prisma.salesOrder.count({ where: { companyId } })).toBe(1);

    const detail = await call(sellerA, 'get', `/crm/opportunities/${opp.id}`);
    expect(detail.body.opportunity.stage.kind).toBe('WON');
    expect(detail.body.opportunity.orderId).toBe(acc.body.order.id);
    expect(detail.body.lead.id).toBe(leadId); // traceability lead → opportunity → order
    // A won opportunity with an order cannot be reopened from the CRM
    expect((await call(sellerA, 'post', `/crm/opportunities/${opp.id}/stage`, { stageId: st('Negotiation') })).status).toBe(409);
  });

  it('workflow 3/4: purchase history and partial payment show in Customer 360°; collection task is generated once', async () => {
    const customer = await prisma.customer.findFirstOrThrow({ where: { companyId, name: `ABC Trading ${stamp}` } });
    const order = await prisma.salesOrder.findFirstOrThrow({ where: { companyId, customerId: customer.id } });
    const pay = await call(owner, 'post', `/commerce/orders/${order.id}/payments`, { amount: 300, method: 'CASH' });
    expect(pay.status).toBe(201);

    const view = await call(owner, 'get', `/crm/customers/${customer.id}`);
    expect(view.status).toBe(200);
    expect(view.body.summary.ordersCount).toBe(1);
    expect(view.body.summary.lifetimePurchases).toBe(528);
    expect(view.body.summary.outstandingBalance).toBe(228);
    const kinds = view.body.timeline.map((t: { kind: string }) => t.kind);
    expect(kinds).toEqual(expect.arrayContaining(['ORDER', 'PAYMENT', 'INVOICE', 'ACTIVITY']));

    // Seller A owns this customer but has no finance permission → money is hidden
    const sellerView = await call(sellerA, 'get', `/crm/customers/${customer.id}`);
    expect(sellerView.status).toBe(200);
    expect(sellerView.body.summary.financialsHidden).toBe(true);
    expect(sellerView.body.summary.outstandingBalance).toBeNull();
    expect(sellerView.body.timeline.find((t: { kind: string }) => t.kind === 'PAYMENT').amount).toBeNull();

    // Collections need manager rights; generation is idempotent and touches no payment
    expect((await call(sellerA, 'post', '/crm/tasks/generate-collections', { minDays: 0 })).status).toBe(403);
    const g1 = await call(owner, 'post', '/crm/tasks/generate-collections', { minDays: 0 });
    expect(g1.status).toBe(200);
    expect(g1.body.created).toBe(1);
    const g2 = await call(owner, 'post', '/crm/tasks/generate-collections', { minDays: 0 });
    expect(g2.body.created).toBe(0);
    expect(g2.body.existing).toBe(1);
    const task = await prisma.crmTask.findFirstOrThrow({ where: { companyId, type: 'PAYMENT_COLLECTION' } });
    expect(task.title).toContain('228.00');
    expect(task.ownerUserId).toBe(sellerA.id);
    expect((await prisma.salesOrder.findUniqueOrThrow({ where: { id: order.id } })).paidAmount).toBe(300);
  });

  it('workflow 6: duplicate leads and customers are matched, then merged without losing orders', async () => {
    // Same phone in another format → matches the existing customer and the open-lead check
    const l1 = await call(sellerB, 'post', '/crm/leads', { name: 'Dara (again)', phone: '+855 12 555 0101' });
    expect(l1.status).toBe(201);
    const existing = await prisma.customer.findFirstOrThrow({ where: { companyId, name: `ABC Trading ${stamp}` } });
    expect(l1.body.matchedCustomer.id).toBe(existing.id);
    const l2 = await call(sellerB, 'post', '/crm/leads', { name: 'Dara third time', phone: '012555 0101' });
    expect(l2.status).toBe(409);
    expect(l2.body.details.duplicateOf.id).toBe(l1.body.lead.id);

    // A duplicate customer profile created on purpose, then merged by the owner
    const dupe = await call(owner, 'post', '/crm/customers', { name: `ABC Trading ${stamp}`, phone: '0125550101' });
    expect(dupe.status).toBe(409);
    const forced = await call(owner, 'post', '/crm/customers', { name: `ABC Trading ${stamp}`, email: `abc-${stamp}@example.com`, allowDuplicate: true });
    expect(forced.status).toBe(201);
    const groups = await call(owner, 'get', '/crm/customers/duplicates');
    expect(groups.body.groups.some((g: { customers: { id: string }[] }) => g.customers.some((c) => c.id === forced.body.customer.id))).toBe(true);
    expect((await call(sellerA, 'post', `/crm/customers/${existing.id}/merge`, { sourceId: forced.body.customer.id })).status).toBe(403);
    const m = await call(owner, 'post', `/crm/customers/${existing.id}/merge`, { sourceId: forced.body.customer.id });
    expect(m.status).toBe(200);
    const after = await prisma.customer.findUniqueOrThrow({ where: { id: forced.body.customer.id } });
    expect(after.status).toBe('MERGED');
    expect(after.mergedIntoId).toBe(existing.id);
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: existing.id } })).emailNormalized).toBe(`abc-${stamp}@example.com`);
    expect(await prisma.salesOrder.count({ where: { companyId, customerId: existing.id } })).toBe(1);
  });

  it('workflow 7: a salesperson only sees their own records (404 for others) and cannot reassign', async () => {
    const mine = await call(sellerB, 'post', '/crm/leads', { name: `Private lead ${stamp}`, email: `private-${stamp}@example.com` });
    expect(mine.status).toBe(201);
    expect((await call(sellerA, 'get', `/crm/leads/${mine.body.lead.id}`)).status).toBe(404);
    const listA = await call(sellerA, 'get', '/crm/leads');
    expect(listA.body.items.some((l: { id: string }) => l.id === mine.body.lead.id)).toBe(false);
    expect((await call(sellerB, 'post', `/crm/leads/${mine.body.lead.id}/assign`, { ownerUserId: sellerA.id })).status).toBe(403);
    expect((await call(sellerB, 'post', '/crm/leads', { name: 'Push to A', ownerUserId: sellerA.id })).status).toBe(403);
    // A manager can reassign; only members with CRM access can receive records
    expect((await call(owner, 'post', `/crm/leads/${mine.body.lead.id}/assign`, { ownerUserId: noCrm.id })).status).toBe(400);
    const re = await call(owner, 'post', `/crm/leads/${mine.body.lead.id}/assign`, { ownerUserId: sellerA.id });
    expect(re.status).toBe(200);
    expect((await call(sellerA, 'get', `/crm/leads/${mine.body.lead.id}`)).status).toBe(200);
    expect((await call(sellerB, 'get', `/crm/leads/${mine.body.lead.id}`)).status).toBe(404);
    // Customer export needs the export permission
    expect((await call(sellerA, 'get', '/crm/customers/export.csv')).status).toBe(403);
    const csv = await call(owner, 'get', '/crm/customers/export.csv');
    expect(csv.status).toBe(200);
    expect(csv.text).toContain(`ABC Trading ${stamp}`);
  });

  it('workflow 2: Sales Inbox conversation → lead (idempotent, keeps the conversation owner)', async () => {
    const team = await call(owner, 'post', '/sales/teams', { name: `FB team ${stamp}`, routingMode: 'ROUND_ROBIN', channels: ['FACEBOOK_COMMENT'] });
    expect(team.status).toBe(201);
    await call(owner, 'put', `/sales/teams/${team.body.team.id}/members`, { members: [{ userId: sellerA.id, role: 'SELLER' }] });
    await prisma.companyMember.update({ where: { companyId_userId: { companyId, userId: sellerA.id } }, data: { modulePermissions: { modules: { sales_commerce: 'WRITE', social_commerce: 'WRITE', crm: 'WRITE' } } } });
    const cm = await call(owner, 'post', '/commerce/social/comments', { platform: 'FACEBOOK', authorName: `Srey ${stamp}`, message: 'តម្លៃប៉ុន្មាន? មានស្តុកទេ?' });
    expect(cm.status).toBe(201);
    const conv = await prisma.salesConversation.findFirstOrThrow({ where: { companyId, customerName: `Srey ${stamp}` } });
    expect(conv.assignedUserId).toBe(sellerA.id);

    expect((await call(sellerB, 'post', `/crm/leads/from-conversation/${conv.id}`, {})).status).toBe(404); // not B's conversation
    const l = await call(sellerA, 'post', `/crm/leads/from-conversation/${conv.id}`, { estimatedValue: 24 });
    expect(l.status).toBe(201);
    expect(l.body.lead.source).toBe('FACEBOOK');
    expect(l.body.lead.ownerUserId).toBe(sellerA.id);
    expect(l.body.lead.interest).toContain('តម្លៃ');
    const replay = await call(sellerA, 'post', `/crm/leads/from-conversation/${conv.id}`, {});
    expect(replay.status).toBe(200);
    expect(replay.body.lead.id).toBe(l.body.lead.id);
  });

  it('workflow 12: webhook/import replays with the same source reference are no-ops', async () => {
    const rows = [
      { name: 'Import One', phone: '097 111 2222', sourceRef: `row-1-${stamp}` },
      { name: 'Import Two', email: `two-${stamp}@example.com`, sourceRef: `row-2-${stamp}` },
      { name: '', phone: '000' },
    ];
    const r1 = await call(owner, 'post', '/crm/leads/import', { rows });
    expect(r1.status).toBe(200);
    expect(r1.body).toMatchObject({ created: 2, replays: 0, skipped: 1 });
    const r2 = await call(owner, 'post', '/crm/leads/import', { rows });
    expect(r2.body).toMatchObject({ created: 0, replays: 2 });
    expect(await prisma.crmLead.count({ where: { companyId, source: 'IMPORT' } })).toBe(2);
    // Unassigned imports are visible to managers only
    const imported = await prisma.crmLead.findFirstOrThrow({ where: { companyId, sourceRef: `row-1-${stamp}` } });
    expect(imported.ownerUserId).toBeNull();
    expect((await call(sellerA, 'get', `/crm/leads/${imported.id}`)).status).toBe(404);
  });

  it('workflow 8: tasks with overdue counts; follow-up date flows to the opportunity', async () => {
    const opp = await prisma.crmOpportunity.findFirstOrThrow({ where: { companyId } });
    const past = new Date(Date.now() - 2 * 86400_000).toISOString();
    const t = await call(sellerA, 'post', '/crm/tasks', { title: 'Call back about delivery', type: 'CALL', dueAt: past, opportunityId: opp.id, priority: 'HIGH' });
    expect(t.status).toBe(201);
    const list = await call(sellerA, 'get', '/crm/tasks?view=overdue');
    expect(list.body.counts.overdue).toBeGreaterThanOrEqual(1);
    expect(list.body.items.find((x: { id: string }) => x.id === t.body.task.id).isOverdue).toBe(true);
    expect((await call(sellerB, 'patch', `/crm/tasks/${t.body.task.id}`, { status: 'DONE' })).status).toBe(404);
    const done = await call(sellerA, 'patch', `/crm/tasks/${t.body.task.id}`, { status: 'DONE' });
    expect(done.body.task.completedAt).toBeTruthy();
  });

  it('workflow 9: overview keeps pipeline, won value and attributed orders/cash as separate KPIs', async () => {
    const ov = await call(owner, 'get', '/crm/overview');
    expect(ov.status).toBe(200);
    expect(ov.body.outcomes.wonCount).toBe(1);
    expect(ov.body.outcomes.wonValue).toBe(528);
    expect(ov.body.attributedSales).toMatchObject({ ordersCount: 1, orderValue: 528, invoicedValue: 528, cashCollected: 300 });
    expect(ov.body.leads.created).toBeGreaterThanOrEqual(5);
    expect(ov.body.formulas.conversionRatePct).toBeTruthy();
    const sellerOv = await call(sellerA, 'get', '/crm/overview');
    expect(sellerOv.body.attributedSales).toBeNull(); // no finance permission
  });

  it('lets managers reconfigure stages but refuses removing a stage that still holds opportunities', async () => {
    const stages = (await call(owner, 'get', '/crm/me')).body.stages as { id: string; name: string; nameKm: string; probabilityPct: number; kind: string; requirement: string }[];
    expect((await call(sellerA, 'put', '/crm/pipeline/stages', { stages })).status).toBe(403);
    const renamed = stages.map((s) => (s.name === 'Negotiation' ? { ...s, name: 'Price negotiation', probabilityPct: 75 } : s));
    const r = await call(owner, 'put', '/crm/pipeline/stages', { stages: renamed });
    expect(r.status).toBe(200);
    expect(r.body.stages.find((s: { id: string }) => s.id === stages[4].id).name).toBe('Price negotiation');
    const withoutWon = stages.filter((s) => s.kind !== 'WON');
    expect((await call(owner, 'put', '/crm/pipeline/stages', { stages: withoutWon })).status).toBe(400);
  });

  it('workflow 11: company isolation — another company cannot read or touch these records', async () => {
    const lead = await prisma.crmLead.findFirstOrThrow({ where: { companyId } });
    const customer = await prisma.customer.findFirstOrThrow({ where: { companyId } });
    expect((await call(outsider, 'get', `/crm/leads/${lead.id}`, undefined, otherCompanyId)).status).toBe(404);
    expect((await call(outsider, 'get', `/crm/customers/${customer.id}`, undefined, otherCompanyId)).status).toBe(404);
    expect((await call(outsider, 'get', '/crm/leads', undefined, companyId)).status).toBe(404); // not a member
    const theirs = await call(outsider, 'get', '/crm/customers', undefined, otherCompanyId);
    expect(theirs.status).toBe(200);
    expect(theirs.body.items).toHaveLength(0);
    // Cannot link another company's customer to an opportunity
    expect((await call(outsider, 'post', '/crm/opportunities', { title: 'Steal', customerId: customer.id }, otherCompanyId)).status).toBe(404);
  });

  it('workflow 10: an expired subscription keeps CRM readable but blocks changes', async () => {
    await prisma.workspaceSubscription.update({ where: { companyId: otherCompanyId }, data: { status: 'EXPIRED', gracePeriodEndsAt: new Date(Date.now() + 10 * 86400_000) } });
    expect((await call(outsider, 'get', '/crm/leads', undefined, otherCompanyId)).status).toBe(200);
    expect((await call(outsider, 'post', '/crm/leads', { name: 'After expiry' }, otherCompanyId)).status).toBe(402);
  });
});
