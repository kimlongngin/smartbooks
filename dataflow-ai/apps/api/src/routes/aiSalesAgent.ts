import { Router, type Request } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma, ah, parse, HttpError, audit, notFound, forbidden } from '../lib/core';
import { isAdmin } from '../middleware/auth';
import { resolveActiveCompany, assertCompanyRole, type ActiveCompanyContext } from '../middleware/company';
import { config } from '../config';
import { getDiscountPolicy } from '../lib/salesDiscountEngine';
import { canSee, canUpdate, loadViewer } from '../lib/salesInboxEngine';
import {
  AGENT_MODES,
  AGENT_TONES,
  VOICE_MODES,
  agentQueueLength,
  AI_CHANNELS,
  answerConversation,
  answerTestChat,
  compareModels,
  discountCap,
  isAnswering,
  llmStatus,
  loadAgentSettings,
  modelFor,
  preloadModel,
  scriptOf,
  searchKnowledgeBase,
  sendDraft,
  type TestChatMessage,
} from '../lib/aiSalesAgent';
import { newWebChatSlug, revokeWebChat, webChatUrl } from '../lib/webChat';

/** Mounted at /api/v1/sales/ai behind requireAuth + the Sales & Commerce module guard. */
export const aiSalesAgentRouter = Router();

const companyOf = async (req: Request) => (await resolveActiveCompany(req, { required: true }))!;
const isManager = (req: Request, company: ActiveCompanyContext) => {
  try {
    assertCompanyRole(req, company, 'ADMIN');
    return true;
  } catch {
    return false;
  }
};

async function visibleConversation(req: Request, company: ActiveCompanyContext, id: string) {
  const conv = await prisma.salesConversation.findFirst({ where: { id, companyId: company.id } });
  if (!conv) throw notFound('Conversation');
  const viewer = await loadViewer(company.id, req.user!.id, company.role, isAdmin(req));
  if (!canSee(viewer, conv)) throw notFound('Conversation');
  return { conv, viewer };
}

async function stats(companyId: string, days: number) {
  const since = new Date(Date.now() - days * 86400_000);
  const where = { companyId, createdAt: { gte: since }, testChatId: null };
  const [byStatus, orders, latency] = await Promise.all([
    prisma.aiSalesTurn.groupBy({ by: ['status', 'mode'], where, _count: { _all: true } }),
    prisma.aiSalesTurn.findMany({ where: { ...where, orderId: { not: null } }, select: { orderId: true } }),
    prisma.aiSalesTurn.aggregate({ where: { ...where, status: { in: ['SENT', 'DRAFT', 'HANDOFF'] } }, _avg: { latencyMs: true } }),
  ]);
  const count = (status: string, mode?: string) => byStatus.filter((r) => r.status === status && (!mode || r.mode === mode)).reduce((s, r) => s + r._count._all, 0);
  const orderIds = [...new Set(orders.map((o) => o.orderId!))];
  const orderRows = orderIds.length
    ? await prisma.salesOrder.findMany({ where: { id: { in: orderIds }, companyId, status: { not: 'CANCELLED' } }, select: { grandTotal: true, paidAmount: true, paymentStatus: true, currency: true } })
    : [];
  return {
    days,
    answers: byStatus.reduce((s, r) => s + r._count._all, 0),
    autoSent: count('SENT', 'AUTO'),
    draftsSent: count('SENT', 'SUGGEST'),
    draftsWaiting: count('DRAFT'),
    draftsDiscarded: count('DISCARDED'),
    handoffs: count('HANDOFF'),
    failed: count('FAILED'),
    orders: orderRows.length,
    ordersPaid: orderRows.filter((o) => o.paymentStatus === 'PAID').length,
    salesTotal: Math.round(orderRows.filter((o) => o.currency !== 'KHR').reduce((s, o) => s + o.grandTotal, 0) * 100) / 100,
    paidTotal: Math.round(orderRows.filter((o) => o.currency !== 'KHR').reduce((s, o) => s + o.paidAmount, 0) * 100) / 100,
    avgSeconds: latency._avg.latencyMs ? Math.round(latency._avg.latencyMs / 100) / 10 : null,
  };
}

aiSalesAgentRouter.get(
  '/status',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const settings = await loadAgentSettings(company.id);
    const model = modelFor(settings);
    const [llm, cap, policy, summary, handoffsOpen, draftsOpen] = await Promise.all([
      llmStatus(model),
      discountCap(company.id, settings),
      getDiscountPolicy(company.id),
      stats(company.id, 30),
      prisma.salesConversation.count({ where: { companyId: company.id, aiPaused: true, status: { in: ['NEW', 'REPLIED', 'WAITING'] } } }),
      prisma.aiSalesTurn.count({ where: { companyId: company.id, status: 'DRAFT' } }),
    ]);
    res.json({
      settings,
      model,
      defaultModel: config.aiAgent.model,
      llm: { ...llm, url: config.aiAgent.ollamaUrl },
      discountCapPct: cap,
      sellerMaxPct: policy.sellerMaxPct,
      queue: agentQueueLength(),
      stats: { ...summary, handoffsOpen, draftsOpen },
      canManage: isManager(req, company),
      webChatUrl: settings.webChatSlug ? webChatUrl(settings.webChatSlug) : null,
    });
  }),
);

const settingsSchema = z.object({
  enabled: z.boolean(),
  mode: z.enum(AGENT_MODES),
  agentName: z.string().trim().min(1).max(60),
  tone: z.enum(AGENT_TONES),
  defaultLanguage: z.enum(['km', 'en', 'zh']),
  welcomeMessage: z.string().max(1000),
  fallbackMessage: z.string().max(1000),
  customInstructions: z.string().max(2000),
  businessHours: z.string().max(300),
  businessInfo: z.string().max(6000),
  maxDiscountPct: z.number().min(0).max(100),
  allowOrders: z.boolean(),
  allowPayLinks: z.boolean(),
  defaultWarehouseId: z.string().uuid().nullable(),
  handoffKeywords: z.array(z.string().trim().min(2).max(40)).max(40),
  model: z
    .string()
    .trim()
    .max(80)
    .regex(/^[A-Za-z0-9._:/-]*$/, 'Use an Ollama model name such as qwen2.5:7b')
    .nullable(),
  temperature: z.number().min(0).max(1.5),
  maxOutputTokens: z.number().int().min(64).max(2048),
  keepAlive: z.string().trim().min(1).max(20),
  voiceMode: z.enum(VOICE_MODES),
  asrProvider: z.string().trim().min(1).max(40),
  ttsProvider: z.string().trim().min(1).max(40),
  ttsVoice: z.string().trim().min(1).max(60),
  ttsRate: z.number().min(0.5).max(2.0),
  workflowRules: z.record(z.enum(['AUTO', 'APPROVAL', 'MANUAL'])),
  channelRules: z.record(z.enum(AI_CHANNELS), z.object({ enabled: z.boolean(), mode: z.enum(['SUGGEST', 'AUTO']) })),
  webChatEnabled: z.boolean(),
  webChatHoldMinutes: z.number().int().min(5).max(24 * 60),
  webChatMaxOrderTotal: z.number().min(1).max(100_000),
  webChatMaxDiscountPct: z.number().min(0).max(100),
  webChatMaxUnpaid: z.number().int().min(1).max(10),
  webChatMessageLimit: z.number().int().min(5).max(500),
});

aiSalesAgentRouter.put(
  '/settings',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'ADMIN');
    const body = parse(settingsSchema.partial(), req.body);
    const current = await loadAgentSettings(company.id);
    const next = {
      ...current,
      ...body,
      model: body.model === undefined ? current.model : body.model || null,
      defaultWarehouseId: body.defaultWarehouseId === undefined ? current.defaultWarehouseId : body.defaultWarehouseId || null,
    };
    const data = {
      enabled: next.enabled,
      mode: next.mode,
      agentName: next.agentName,
      tone: next.tone,
      defaultLanguage: next.defaultLanguage,
      welcomeMessage: next.welcomeMessage,
      fallbackMessage: next.fallbackMessage,
      customInstructions: next.customInstructions,
      businessHours: next.businessHours,
      businessInfo: next.businessInfo,
      maxDiscountPct: next.maxDiscountPct,
      allowOrders: next.allowOrders,
      allowPayLinks: next.allowPayLinks,
      defaultWarehouseId: next.defaultWarehouseId ?? null,
      handoffKeywords: [...new Set(next.handoffKeywords)] as Prisma.InputJsonValue,
      model: next.model,
      temperature: next.temperature,
      maxOutputTokens: next.maxOutputTokens,
      keepAlive: next.keepAlive,
      voiceMode: next.voiceMode,
      asrProvider: next.asrProvider,
      ttsProvider: next.ttsProvider,
      ttsVoice: next.ttsVoice,
      ttsRate: next.ttsRate,
      workflowRules: next.workflowRules as Prisma.InputJsonValue,
      // Rules sent are merged into the saved ones, so the phone can change one channel at a time.
      channelRules: { ...current.channelRules, ...(body.channelRules ?? {}) } as Prisma.InputJsonValue,
      webChatEnabled: next.webChatEnabled,
      // The link is made the first time web chat is turned on, and kept when it is turned off and on again.
      webChatSlug: next.webChatSlug ?? (next.webChatEnabled ? newWebChatSlug() : null),
      webChatHoldMinutes: next.webChatHoldMinutes,
      webChatMaxOrderTotal: next.webChatMaxOrderTotal,
      webChatMaxDiscountPct: next.webChatMaxDiscountPct,
      webChatMaxUnpaid: next.webChatMaxUnpaid,
      webChatMessageLimit: next.webChatMessageLimit,
      updatedByName: req.user!.name,
    };
    await prisma.aiSalesAgentSettings.upsert({ where: { companyId: company.id }, create: { companyId: company.id, ...data }, update: data });
    await audit(req, 'sales.ai_agent_settings', 'ai_sales_agent_settings', company.id, { companyId: company.id, ...body, businessInfo: body.businessInfo === undefined ? undefined : `${body.businessInfo.length} chars` });
    res.json({ settings: await loadAgentSettings(company.id), discountCapPct: await discountCap(company.id, next) });
  }),
);

/** A new web chat link: the old one stops working at once (for a link shared where it should not be). */
aiSalesAgentRouter.post(
  '/web-chat/new-link',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'ADMIN');
    const slug = newWebChatSlug();
    await prisma.aiSalesAgentSettings.upsert({
      where: { companyId: company.id },
      create: { companyId: company.id, webChatSlug: slug, updatedByName: req.user!.name },
      update: { webChatSlug: slug, updatedByName: req.user!.name },
    });
    await audit(req, 'sales.ai_web_chat_new_link', 'ai_sales_agent_settings', company.id, { companyId: company.id });
    res.json({ webChatUrl: webChatUrl(slug), settings: await loadAgentSettings(company.id) });
  }),
);

/** End one customer's web chat link: their browser and resume link stop working (a new chat is still possible). */
aiSalesAgentRouter.post(
  '/conversations/:id/web-chat/end',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const { conv, viewer } = await visibleConversation(req, company, req.params.id);
    if (!canUpdate(viewer, conv)) throw forbidden('Only the owner, a team lead or a company admin can change this conversation');
    const ended = await revokeWebChat(company.id, conv.id);
    await audit(req, 'sales.ai_web_chat_ended', 'sales_conversation', conv.id, { companyId: company.id });
    res.json({ ended });
  }),
);

aiSalesAgentRouter.post(
  '/models/preload',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const settings = await loadAgentSettings(company.id);
    const { model } = parse(z.object({ model: z.string().trim().max(80).optional() }), req.body ?? {});
    const target = model || modelFor(settings);
    const result = await preloadModel(target, settings.keepAlive || '30m');
    res.json(result);
  }),
);

/** What the AI panel of one conversation shows: its state, recent answers (drafts first) and what it remembers. */
aiSalesAgentRouter.get(
  '/conversations/:id',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const { conv, viewer } = await visibleConversation(req, company, req.params.id);
    const [settings, turns, memories] = await Promise.all([
      loadAgentSettings(company.id),
      prisma.aiSalesTurn.findMany({ where: { companyId: company.id, conversationId: conv.id }, orderBy: { createdAt: 'desc' }, take: 15 }),
      prisma.aiCustomerMemory.findMany({ where: { companyId: company.id, customerKey: conv.customerKey }, orderBy: { createdAt: 'desc' }, take: 30 }),
    ]);
    res.json({
      enabled: settings.enabled,
      mode: settings.mode,
      agentName: settings.agentName,
      aiPaused: conv.aiPaused,
      aiHandoffReason: conv.aiHandoffReason,
      draft: turns.find((t) => t.status === 'DRAFT') ?? null,
      // Only while this server is really writing it, and not for a paused customer (an old PENDING row is a cut-off run).
      pending: !conv.aiPaused && isAnswering(conv.id) && turns.some((t) => t.status === 'PENDING'),
      turns,
      memories,
      canUpdate: canUpdate(viewer, conv),
    });
  }),
);

/** "Ask AI": draft an answer now (even when the agent is off or paused). */
aiSalesAgentRouter.post(
  '/conversations/:id/ask',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const { conv } = await visibleConversation(req, company, req.params.id);
    const wait = req.query.wait === '1' || req.query.wait === 'true';
    const run = answerConversation(conv.id, 'MANUAL');
    if (!wait) {
      void run.catch(() => null);
      return res.status(202).json({ started: true });
    }
    const turn = await run;
    res.json({ turn });
  }),
);

/** Hand the conversation back to the AI, or stop it from answering this customer. */
aiSalesAgentRouter.post(
  '/conversations/:id/pause',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const { paused } = parse(z.object({ paused: z.boolean() }), req.body);
    const { conv, viewer } = await visibleConversation(req, company, req.params.id);
    if (!canUpdate(viewer, conv)) throw forbidden('Only the owner, a team lead or a company admin can change this conversation');
    const updated = await prisma.salesConversation.update({ where: { id: conv.id }, data: { aiPaused: paused, aiHandoffReason: paused ? `Paused by ${req.user!.name}` : null } });
    if (!paused) await prisma.aiSalesTurn.updateMany({ where: { conversationId: conv.id, status: 'DRAFT' }, data: { status: 'SUPERSEDED' } });
    await audit(req, paused ? 'sales.ai_paused' : 'sales.ai_resumed', 'sales_conversation', conv.id, { companyId: company.id });
    res.json({ aiPaused: updated.aiPaused });
  }),
);

aiSalesAgentRouter.delete(
  '/conversations/:id/memories/:memoryId',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const { conv, viewer } = await visibleConversation(req, company, req.params.id);
    if (!canUpdate(viewer, conv)) throw forbidden('Only the owner, a team lead or a company admin can change this conversation');
    const r = await prisma.aiCustomerMemory.deleteMany({ where: { id: req.params.memoryId, companyId: company.id, customerKey: conv.customerKey } });
    if (!r.count) throw notFound('Memory');
    res.status(204).end();
  }),
);

async function draftTurn(req: Request, company: ActiveCompanyContext) {
  const turn = await prisma.aiSalesTurn.findFirst({ where: { id: req.params.id, companyId: company.id, conversationId: { not: null } } });
  if (!turn) throw notFound('AI suggestion');
  await visibleConversation(req, company, turn.conversationId!);
  return turn;
}

/** Send the AI's draft (optionally edited): its proposed order / pay link run now, as the sending seller. */
aiSalesAgentRouter.post(
  '/turns/:id/send',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const { text } = parse(z.object({ text: z.string().trim().min(1).max(2000).optional() }), req.body ?? {});
    const turn = await draftTurn(req, company);
    const saved = await sendDraft({ turnId: turn.id, companyId: company.id, user: { id: req.user!.id, name: req.user!.name, companyRole: company.role, isPlatformAdmin: isAdmin(req) }, text });
    await audit(req, 'sales.ai_draft_sent', 'ai_sales_turn', turn.id, { companyId: company.id, edited: Boolean(text && text !== turn.replyText), orderId: saved.orderId });
    res.json({ turn: saved });
  }),
);

aiSalesAgentRouter.post(
  '/turns/:id/discard',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const turn = await draftTurn(req, company);
    const r = await prisma.aiSalesTurn.updateMany({
      where: { id: turn.id, status: 'DRAFT' },
      data: { status: 'DISCARDED', decidedById: req.user!.id, decidedByName: req.user!.name, decidedAt: new Date() },
    });
    if (!r.count) throw new HttpError(409, 'This suggestion was already sent, discarded or replaced');
    res.json({ ok: true });
  }),
);

/** Everything the agent did lately (not test chats), newest first. */
aiSalesAgentRouter.get(
  '/activity',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const q = parse(z.object({ status: z.enum(['PENDING', 'DRAFT', 'SENT', 'DISCARDED', 'SUPERSEDED', 'HANDOFF', 'FAILED']).optional(), take: z.coerce.number().int().min(1).max(200).default(60) }), req.query);
    const viewer = await loadViewer(company.id, req.user!.id, company.role, isAdmin(req));
    const turns = await prisma.aiSalesTurn.findMany({
      where: { companyId: company.id, conversationId: { not: null }, ...(q.status ? { status: q.status } : {}) },
      orderBy: { createdAt: 'desc' },
      take: q.take,
    });
    const convs = await prisma.salesConversation.findMany({
      where: { companyId: company.id, id: { in: [...new Set(turns.map((t) => t.conversationId!))] } },
      select: { id: true, customerName: true, channel: true, assignedUserId: true, teamId: true },
    });
    const byId = new Map(convs.filter((c) => canSee(viewer, c)).map((c) => [c.id, c]));
    const orderIds = turns.map((t) => t.orderId).filter(Boolean) as string[];
    const orders = orderIds.length ? await prisma.salesOrder.findMany({ where: { id: { in: orderIds }, companyId: company.id }, select: { id: true, orderNumber: true, grandTotal: true, currency: true, paymentStatus: true } }) : [];
    const orderById = new Map(orders.map((o) => [o.id, o]));
    res.json({
      items: turns
        .filter((t) => byId.has(t.conversationId!))
        .map((t) => ({ ...t, conversation: byId.get(t.conversationId!), order: t.orderId ? (orderById.get(t.orderId) ?? null) : null })),
    });
  }),
);

aiSalesAgentRouter.get(
  '/analytics',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const { days } = parse(z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }), req.query);
    res.json(await stats(company.id, days));
  }),
);

// ───────────────────────── Test chat ─────────────────────────

export interface TestCartItem {
  productId: string;
  sku?: string | null;
  name: string;
  price: number;
  currency: string;
  quantity: number;
  imageUrl?: string | null;
}

const chatView = (c: {
  id: string;
  customerName: string;
  channel: string;
  preferredLang: string;
  budget: string;
  interests: unknown;
  pipelineStage: string;
  cartItems: unknown;
  paymentStatus: string;
  customerSummary: string;
  messages: unknown;
  createdAt: Date;
  updatedAt: Date;
}) => ({
  id: c.id,
  customerName: c.customerName,
  channel: c.channel || 'TEST_STUDIO',
  preferredLang: c.preferredLang || 'km',
  budget: c.budget || '',
  interests: Array.isArray(c.interests) ? (c.interests as unknown[]).filter((x): x is string => typeof x === 'string') : [],
  pipelineStage: c.pipelineStage || 'NEW_LEAD',
  cartItems: (Array.isArray(c.cartItems) ? c.cartItems : []) as TestCartItem[],
  paymentStatus: c.paymentStatus || 'UNPAID',
  customerSummary: c.customerSummary || '',
  messages: (Array.isArray(c.messages) ? c.messages : []) as TestChatMessage[],
  createdAt: c.createdAt,
  updatedAt: c.updatedAt,
});

async function ownChat(req: Request, company: ActiveCompanyContext) {
  const chat = await prisma.aiTestChat.findFirst({ where: { id: req.params.id, companyId: company.id, userId: req.user!.id } });
  if (!chat) throw notFound('Test chat');
  return chat;
}

aiSalesAgentRouter.get(
  '/test-chats',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const chats = await prisma.aiTestChat.findMany({ where: { companyId: company.id, userId: req.user!.id }, orderBy: { updatedAt: 'desc' }, take: 30 });
    res.json({ items: chats.map(chatView) });
  }),
);

aiSalesAgentRouter.post(
  '/test-chats',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const { customerName } = parse(z.object({ customerName: z.string().trim().min(1).max(80).default('Customer') }), req.body ?? {});
    const chat = await prisma.aiTestChat.create({ data: { companyId: company.id, userId: req.user!.id, customerName } });
    res.status(201).json({ chat: chatView(chat) });
  }),
);

aiSalesAgentRouter.get(
  '/test-chats/:id',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const chat = await ownChat(req, company);
    const [turns, memories] = await Promise.all([
      prisma.aiSalesTurn.findMany({ where: { companyId: company.id, testChatId: chat.id }, orderBy: { createdAt: 'asc' } }),
      prisma.aiCustomerMemory.findMany({ where: { companyId: company.id, customerKey: `test:${chat.id}` }, orderBy: { createdAt: 'desc' }, take: 30 }),
    ]);
    const turnIds = turns.map((t) => t.id);
    const feedbacks = turnIds.length
      ? await prisma.aiTurnFeedback.findMany({ where: { companyId: company.id, turnId: { in: turnIds } } })
      : [];
    const feedbackByTurn = Object.fromEntries(feedbacks.map((f) => [f.turnId, f]));
    res.json({ chat: chatView(chat), turns, memories, feedbackByTurn });
  }),
);

aiSalesAgentRouter.patch(
  '/test-chats/:id/profile',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const chat = await ownChat(req, company);
    const body = parse(
      z.object({
        customerName: z.string().trim().min(1).max(80).optional(),
        preferredLang: z.enum(['km', 'en', 'zh']).optional(),
        budget: z.string().max(80).optional(),
        interests: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
        pipelineStage: z.enum(['NEW_LEAD', 'QUALIFIED', 'PRODUCT_SELECTED', 'AWAITING_PAYMENT', 'COMPLETED']).optional(),
        customerSummary: z.string().max(1000).optional(),
      }),
      req.body ?? {},
    );
    const updated = await prisma.aiTestChat.update({
      where: { id: chat.id },
      data: {
        ...(body.customerName !== undefined ? { customerName: body.customerName } : {}),
        ...(body.preferredLang !== undefined ? { preferredLang: body.preferredLang } : {}),
        ...(body.budget !== undefined ? { budget: body.budget } : {}),
        ...(body.interests !== undefined ? { interests: body.interests as Prisma.InputJsonValue } : {}),
        ...(body.pipelineStage !== undefined ? { pipelineStage: body.pipelineStage } : {}),
        ...(body.customerSummary !== undefined ? { customerSummary: body.customerSummary } : {}),
      },
    });
    res.json({ chat: chatView(updated) });
  }),
);

aiSalesAgentRouter.put(
  '/test-chats/:id/cart',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const chat = await ownChat(req, company);
    const body = parse(
      z.object({
        items: z.array(z.object({ productId: z.string().uuid(), quantity: z.number().int().min(1).max(99) })).max(20),
      }),
      req.body ?? {},
    );
    const ids = [...new Set(body.items.map((i) => i.productId))];
    const products = ids.length
      ? await prisma.product.findMany({ where: { companyId: company.id, id: { in: ids } } })
      : [];
    const byId = new Map(products.map((p) => [p.id, p]));
    const cartItems: TestCartItem[] = [];
    for (const item of body.items) {
      const p = byId.get(item.productId);
      if (!p) continue;
      const unitPrice = Math.round(Math.max(0, p.sellingPrice - p.discountAmount) * 100) / 100;
      cartItems.push({
        productId: p.id,
        sku: p.sku,
        name: p.name,
        price: unitPrice,
        currency: p.currency,
        quantity: item.quantity,
        imageUrl: p.imageUrl ?? null,
      });
    }
    const nextStage = cartItems.length > 0 && ['NEW_LEAD', 'QUALIFIED'].includes(chat.pipelineStage) ? 'PRODUCT_SELECTED' : chat.pipelineStage;
    const updated = await prisma.aiTestChat.update({
      where: { id: chat.id },
      data: {
        cartItems: cartItems as unknown as Prisma.InputJsonValue,
        pipelineStage: nextStage,
        ...(cartItems.length === 0 ? { paymentStatus: 'UNPAID' } : {}),
      },
    });
    res.json({ chat: chatView(updated) });
  }),
);

aiSalesAgentRouter.post(
  '/test-chats/:id/simulate-khqr',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const chat = await ownChat(req, company);
    const { action } = parse(z.object({ action: z.enum(['generate', 'mark_paid', 'reset']).default('generate') }), req.body ?? {});
    const items = (Array.isArray(chat.cartItems) ? chat.cartItems : []) as unknown as TestCartItem[];
    const total = Math.round(items.reduce((s, i) => s + i.price * i.quantity, 0) * 100) / 100;
    const currency = items[0]?.currency ?? 'USD';
    if (action === 'generate' && items.length === 0) {
      throw new HttpError(400, 'Add at least one product to the test order before generating a simulated KHQR');
    }
    const nextPaymentStatus = action === 'mark_paid' ? 'SIMULATED_PAID' : action === 'reset' ? 'UNPAID' : 'AWAITING_PAYMENT';
    const nextStage = action === 'mark_paid' ? 'COMPLETED' : action === 'reset' ? 'PRODUCT_SELECTED' : 'AWAITING_PAYMENT';
    const updated = await prisma.aiTestChat.update({
      where: { id: chat.id },
      data: { paymentStatus: nextPaymentStatus, pipelineStage: nextStage },
    });
    res.json({
      chat: chatView(updated),
      simulated: true,
      khqr: {
        reference: `SIM-${chat.id.slice(0, 8).toUpperCase()}`,
        amount: total,
        currency,
        status: nextPaymentStatus,
        note: 'Simulated KHQR for Test Studio only — no real bank transaction or ledger entry is created.',
      },
    });
  }),
);

/** The customer (you) writes; the agent answers with the real catalogue. Orders and pay links are simulated. */
aiSalesAgentRouter.post(
  '/test-chats/:id/messages',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const { text } = parse(z.object({ text: z.string().trim().min(1).max(1500) }), req.body);
    const chat = await ownChat(req, company);
    const messages: TestChatMessage[] = [...chatView(chat).messages, { role: 'customer' as const, text, at: new Date().toISOString() }].slice(-60);
    await prisma.aiTestChat.update({ where: { id: chat.id }, data: { messages: messages as unknown as Prisma.InputJsonValue } });
    const result = await answerTestChat({ companyId: company.id, chatId: chat.id, customerName: chat.customerName, messages });
    if (result.text) messages.push({ role: 'agent', text: result.text, at: new Date().toISOString(), turnId: result.turn.id });
    const saved = await prisma.aiTestChat.update({ where: { id: chat.id }, data: { messages: messages as unknown as Prisma.InputJsonValue } });
    res.json({ chat: chatView(saved), turn: result.turn, error: result.error ?? null });
  }),
);

aiSalesAgentRouter.delete(
  '/test-chats/:id',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const chat = await ownChat(req, company);
    await prisma.$transaction([
      prisma.aiSalesTurn.deleteMany({ where: { companyId: company.id, testChatId: chat.id } }),
      prisma.aiCustomerMemory.deleteMany({ where: { companyId: company.id, customerKey: `test:${chat.id}` } }),
      prisma.aiTestChat.delete({ where: { id: chat.id } }),
    ]);
    res.status(204).end();
  }),
);

// ───────────────────────── Studio Overview Analytics ─────────────────────────

aiSalesAgentRouter.get(
  '/analytics/studio',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const { days, channel } = parse(
      z.object({
        days: z.coerce.number().int().min(1).max(365).default(30),
        channel: z.string().trim().max(40).optional(),
      }),
      req.query,
    );
    const since = new Date(Date.now() - days * 86400_000);
    const convWhere: Prisma.SalesConversationWhereInput = {
      companyId: company.id,
      createdAt: { gte: since },
      ...(channel ? { channel } : {}),
    };
    const [
      baseStats,
      conversations,
      turns,
      feedbacks,
      knowledgeCount,
      trainingApprovedCount,
      productsCount,
    ] = await Promise.all([
      stats(company.id, days),
      prisma.salesConversation.findMany({
        where: convWhere,
        select: { id: true, status: true, channel: true, aiPaused: true, linkedOrderId: true, createdAt: true },
      }),
      prisma.aiSalesTurn.findMany({
        where: { companyId: company.id, createdAt: { gte: since }, testChatId: null },
        select: { id: true, status: true, customerText: true, latencyMs: true, orderId: true, createdAt: true, model: true },
        orderBy: { createdAt: 'asc' },
      }),
      prisma.aiTurnFeedback.findMany({
        where: { companyId: company.id, createdAt: { gte: since } },
        select: { rating: true, approvedForTraining: true },
      }),
      prisma.aiKnowledgeEntry.count({ where: { companyId: company.id, isActive: true } }),
      prisma.aiTurnFeedback.count({ where: { companyId: company.id, approvedForTraining: true } }),
      prisma.product.count({ where: { companyId: company.id, status: 'PUBLISHED' } }),
    ]);

    const linkedOrderIds = [...new Set([...conversations.map((c) => c.linkedOrderId), ...turns.map((t) => t.orderId)].filter(Boolean) as string[])];
    const linkedOrders = linkedOrderIds.length
      ? await prisma.salesOrder.findMany({
          where: { companyId: company.id, id: { in: linkedOrderIds }, status: { not: 'CANCELLED' } },
          select: { id: true, grandTotal: true, paidAmount: true, paymentStatus: true, currency: true, createdAt: true },
        })
      : [];

    const totalConversations = conversations.length;
    const activeConversations = conversations.filter((c) => ['NEW', 'REPLIED', 'WAITING'].includes(c.status)).length;
    const newLeads = conversations.filter((c) => c.status === 'NEW').length;
    const qualifiedLeads = conversations.filter((c) => ['REPLIED', 'WAITING', 'WON'].includes(c.status)).length;
    const convertedOrders = linkedOrders.length;
    const aiRevenue = Math.round(linkedOrders.filter((o) => o.currency !== 'KHR').reduce((s, o) => s + o.grandTotal, 0) * 100) / 100;
    const avgOrderValue = convertedOrders > 0 ? Math.round((aiRevenue / convertedOrders) * 100) / 100 : 0;
    const conversionRate = totalConversations > 0 ? Math.round((convertedOrders / totalConversations) * 1000) / 10 : 0;
    const upCount = feedbacks.filter((f) => f.rating === 'UP').length;
    const satisfactionPct = feedbacks.length > 0 ? Math.round((upCount / feedbacks.length) * 100) : null;
    const handoffRatePct = baseStats.answers > 0 ? Math.round((baseStats.handoffs / baseStats.answers) * 1000) / 10 : 0;
    const pendingPayments = linkedOrders.filter((o) => o.paymentStatus !== 'PAID').length;
    const completedPayments = linkedOrders.filter((o) => o.paymentStatus === 'PAID').length;

    // Language distribution from real customer messages
    const langCounts = { km: 0, en: 0, zh: 0 };
    for (const t of turns) {
      langCounts[scriptOf(t.customerText)]++;
    }

    // Channel breakdown
    const channelMap = new Map<string, number>();
    for (const c of conversations) {
      channelMap.set(c.channel, (channelMap.get(c.channel) ?? 0) + 1);
    }
    const channelBreakdown = [...channelMap.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);

    // 14-day trend
    const trendDays = Math.min(days, 14);
    const dailyMap = new Map<string, { date: string; conversations: number; answers: number; orders: number }>();
    for (let i = trendDays - 1; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10);
      dailyMap.set(d, { date: d, conversations: 0, answers: 0, orders: 0 });
    }
    for (const c of conversations) {
      const key = c.createdAt.toISOString().slice(0, 10);
      const bucket = dailyMap.get(key);
      if (bucket) bucket.conversations++;
    }
    for (const t of turns) {
      const key = t.createdAt.toISOString().slice(0, 10);
      const bucket = dailyMap.get(key);
      if (bucket) bucket.answers++;
    }
    for (const o of linkedOrders) {
      const key = o.createdAt.toISOString().slice(0, 10);
      const bucket = dailyMap.get(key);
      if (bucket) bucket.orders++;
    }

    res.json({
      days,
      kpis: {
        totalConversations,
        activeConversations,
        newLeads,
        qualifiedLeads,
        convertedOrders,
        aiRevenue,
        avgOrderValue,
        conversionRate,
        avgResponseSec: baseStats.avgSeconds,
        satisfactionPct,
        feedbackTotal: feedbacks.length,
        handoffRatePct,
        failedRequests: baseStats.failed,
        pendingPayments,
        completedPayments,
        knowledgeCount,
        trainingApprovedCount,
        productsCount,
      },
      dailyTrend: [...dailyMap.values()],
      languageDistribution: langCounts,
      channelBreakdown,
      funnel: [
        { stage: 'Conversations', count: totalConversations },
        { stage: 'Qualified', count: qualifiedLeads },
        { stage: 'Orders', count: convertedOrders },
        { stage: 'Paid', count: completedPayments },
      ],
    });
  }),
);

// ───────────────────────── Knowledge Base (RAG) ─────────────────────────

const knowledgeSchema = z.object({
  category: z.enum(['FAQ', 'POLICY', 'DELIVERY', 'RETURN', 'DISCOUNT', 'COMPANY', 'PRODUCT_GUIDE', 'DOCUMENT']).default('FAQ'),
  title: z.string().trim().min(2).max(160),
  content: z.string().trim().min(4).max(12000),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  sourceName: z.string().trim().max(120).nullable().optional(),
  isActive: z.boolean().default(true),
});

aiSalesAgentRouter.get(
  '/knowledge',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const { category, q } = parse(z.object({ category: z.string().optional(), q: z.string().optional() }), req.query);
    const [items, productsCount] = await Promise.all([
      prisma.aiKnowledgeEntry.findMany({
        where: {
          companyId: company.id,
          ...(category ? { category } : {}),
          ...(q ? { OR: [{ title: { contains: q, mode: 'insensitive' } }, { content: { contains: q, mode: 'insensitive' } }] } : {}),
        },
        orderBy: { updatedAt: 'desc' },
        take: 200,
      }),
      prisma.product.count({ where: { companyId: company.id, status: 'PUBLISHED' } }),
    ]);
    res.json({ items, productsCount });
  }),
);

aiSalesAgentRouter.post(
  '/knowledge',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'ADMIN');
    const body = parse(knowledgeSchema, req.body);
    const chunkCount = Math.max(1, Math.ceil(body.content.length / 600));
    const entry = await prisma.aiKnowledgeEntry.create({
      data: {
        companyId: company.id,
        category: body.category,
        title: body.title,
        content: body.content,
        tags: body.tags as Prisma.InputJsonValue,
        sourceName: body.sourceName ?? null,
        isActive: body.isActive,
        chunkCount,
        indexedAt: new Date(),
        createdByName: req.user!.name,
      },
    });
    await audit(req, 'sales.ai_knowledge_created', 'ai_knowledge_entry', entry.id, { companyId: company.id, category: entry.category, title: entry.title });
    res.status(201).json({ item: entry });
  }),
);

aiSalesAgentRouter.put(
  '/knowledge/:id',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'ADMIN');
    const existing = await prisma.aiKnowledgeEntry.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!existing) throw notFound('Knowledge entry');
    const body = parse(knowledgeSchema.partial(), req.body);
    const nextContent = body.content ?? existing.content;
    const entry = await prisma.aiKnowledgeEntry.update({
      where: { id: existing.id },
      data: {
        ...(body.category !== undefined ? { category: body.category } : {}),
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.content !== undefined ? { content: body.content, chunkCount: Math.max(1, Math.ceil(nextContent.length / 600)) } : {}),
        ...(body.tags !== undefined ? { tags: body.tags as Prisma.InputJsonValue } : {}),
        ...(body.sourceName !== undefined ? { sourceName: body.sourceName } : {}),
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        indexedAt: new Date(),
      },
    });
    res.json({ item: entry });
  }),
);

aiSalesAgentRouter.delete(
  '/knowledge/:id',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'ADMIN');
    const r = await prisma.aiKnowledgeEntry.deleteMany({ where: { id: req.params.id, companyId: company.id } });
    if (!r.count) throw notFound('Knowledge entry');
    res.status(204).end();
  }),
);

aiSalesAgentRouter.post(
  '/knowledge/search-preview',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const { query } = parse(z.object({ query: z.string().trim().min(1).max(300) }), req.body ?? {});
    const hits = await searchKnowledgeBase(company.id, query, 6);
    res.json({ query, hits });
  }),
);

// ───────────────────────── Customer Intelligence ─────────────────────────

aiSalesAgentRouter.get(
  '/customers',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const [memories, conversations] = await Promise.all([
      prisma.aiCustomerMemory.findMany({ where: { companyId: company.id }, orderBy: { createdAt: 'desc' }, take: 300 }),
      prisma.salesConversation.findMany({
        where: { companyId: company.id },
        orderBy: { lastMessageAt: 'desc' },
        take: 100,
        select: { id: true, customerKey: true, customerName: true, customerPhone: true, channel: true, status: true, aiPaused: true, linkedOrderId: true, lastMessageAt: true },
      }),
    ]);
    const byKey = new Map<
      string,
      {
        customerKey: string;
        customerName: string;
        customerPhone: string | null;
        channel: string;
        status: string;
        conversationId: string | null;
        lastMessageAt: Date | null;
        memories: typeof memories;
      }
    >();
    for (const c of conversations) {
      if (!byKey.has(c.customerKey)) {
        byKey.set(c.customerKey, {
          customerKey: c.customerKey,
          customerName: c.customerName,
          customerPhone: c.customerPhone,
          channel: c.channel,
          status: c.status,
          conversationId: c.id,
          lastMessageAt: c.lastMessageAt,
          memories: [],
        });
      }
    }
    for (const m of memories) {
      let row = byKey.get(m.customerKey);
      if (!row) {
        row = {
          customerKey: m.customerKey,
          customerName: m.customerKey.startsWith('test:') ? 'Test Studio Customer' : m.customerKey,
          customerPhone: m.customerKey.startsWith('phone:') ? m.customerKey.slice(6) : null,
          channel: m.customerKey.startsWith('test:') ? 'TEST_STUDIO' : 'INBOX',
          status: 'ACTIVE',
          conversationId: null,
          lastMessageAt: m.createdAt,
          memories: [],
        };
        byKey.set(m.customerKey, row);
      }
      row.memories.push(m);
    }
    res.json({ items: [...byKey.values()] });
  }),
);

aiSalesAgentRouter.post(
  '/customers/memories',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const body = parse(
      z.object({
        customerKey: z.string().trim().min(1).max(160),
        kind: z.enum(['PREFERENCE', 'BUDGET', 'INTEREST', 'NOTE']).default('NOTE'),
        fact: z.string().trim().min(2).max(240),
        confirmed: z.boolean().default(true),
      }),
      req.body,
    );
    const created = await prisma.aiCustomerMemory.create({
      data: {
        companyId: company.id,
        customerKey: body.customerKey,
        kind: body.kind,
        fact: body.fact,
        confirmed: body.confirmed,
      },
    });
    res.status(201).json({ memory: created });
  }),
);

aiSalesAgentRouter.patch(
  '/customers/memories/:memoryId',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const existing = await prisma.aiCustomerMemory.findFirst({ where: { id: req.params.memoryId, companyId: company.id } });
    if (!existing) throw notFound('Memory');
    const body = parse(
      z.object({
        fact: z.string().trim().min(2).max(240).optional(),
        kind: z.enum(['PREFERENCE', 'BUDGET', 'INTEREST', 'NOTE']).optional(),
        confirmed: z.boolean().optional(),
      }),
      req.body,
    );
    const updated = await prisma.aiCustomerMemory.update({
      where: { id: existing.id },
      data: {
        ...(body.fact !== undefined ? { fact: body.fact } : {}),
        ...(body.kind !== undefined ? { kind: body.kind } : {}),
        ...(body.confirmed !== undefined ? { confirmed: body.confirmed } : {}),
      },
    });
    res.json({ memory: updated });
  }),
);

aiSalesAgentRouter.delete(
  '/customers/memories/:memoryId',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const r = await prisma.aiCustomerMemory.deleteMany({ where: { id: req.params.memoryId, companyId: company.id } });
    if (!r.count) throw notFound('Memory');
    res.status(204).end();
  }),
);

// ───────────────────────── Live Inbox Feed ─────────────────────────

aiSalesAgentRouter.get(
  '/inbox-feed',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const viewer = await loadViewer(company.id, req.user!.id, company.role, isAdmin(req));
    const { channel, status } = parse(z.object({ channel: z.string().optional(), status: z.string().optional() }), req.query);
    const convs = await prisma.salesConversation.findMany({
      where: {
        companyId: company.id,
        ...(channel ? { channel } : {}),
        ...(status ? { status } : {}),
      },
      orderBy: { lastMessageAt: 'desc' },
      take: 60,
    });
    const visible = convs.filter((c) => canSee(viewer, c));
    const convIds = visible.map((c) => c.id);
    const orderIds = visible.map((c) => c.linkedOrderId).filter(Boolean) as string[];
    const [turns, orders] = await Promise.all([
      convIds.length
        ? prisma.aiSalesTurn.findMany({
            where: { companyId: company.id, conversationId: { in: convIds } },
            orderBy: { createdAt: 'desc' },
            take: 150,
          })
        : [],
      orderIds.length
        ? prisma.salesOrder.findMany({
            where: { companyId: company.id, id: { in: orderIds } },
            select: { id: true, orderNumber: true, grandTotal: true, paidAmount: true, paymentStatus: true, status: true, currency: true },
          })
        : [],
    ]);
    const latestTurnByConv = new Map<string, (typeof turns)[number]>();
    for (const t of turns) {
      if (t.conversationId && !latestTurnByConv.has(t.conversationId)) latestTurnByConv.set(t.conversationId, t);
    }
    const orderById = new Map(orders.map((o) => [o.id, o]));
    res.json({
      items: visible.map((c) => ({
        id: c.id,
        customerKey: c.customerKey,
        customerName: c.customerName,
        customerPhone: c.customerPhone,
        channel: c.channel,
        status: c.status,
        aiPaused: c.aiPaused,
        aiHandoffReason: c.aiHandoffReason,
        lastMessageText: c.lastPreview,
        lastMessageAt: c.lastMessageAt,
        unreadCount: c.lastDirection === 'INBOUND' && c.status !== 'WON' && c.status !== 'LOST' ? 1 : 0,
        assignedUserName: c.assignedUserName,
        latestTurn: latestTurnByConv.get(c.id) ?? null,
        order: c.linkedOrderId ? (orderById.get(c.linkedOrderId) ?? null) : null,
      })),
    });
  }),
);

// ───────────────────────── Feedback, AI Training & JSONL Export ─────────────────────────

aiSalesAgentRouter.post(
  '/turns/:id/feedback',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const turn = await prisma.aiSalesTurn.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!turn) throw notFound('AI turn');
    const body = parse(
      z.object({
        rating: z.enum(['UP', 'DOWN']),
        reason: z.string().trim().max(400).nullable().optional(),
        correctedReply: z.string().trim().max(2000).nullable().optional(),
        approvedForTraining: z.boolean().optional(),
      }),
      req.body,
    );
    const saved = await prisma.aiTurnFeedback.upsert({
      where: { turnId: turn.id },
      create: {
        companyId: company.id,
        turnId: turn.id,
        rating: body.rating,
        reason: body.reason ?? null,
        customerPrompt: turn.customerText,
        originalReply: turn.sentText || turn.replyText,
        correctedReply: body.correctedReply ?? null,
        approvedForTraining: body.approvedForTraining ?? body.rating === 'UP',
        reviewedByName: req.user!.name,
      },
      update: {
        rating: body.rating,
        ...(body.reason !== undefined ? { reason: body.reason } : {}),
        ...(body.correctedReply !== undefined ? { correctedReply: body.correctedReply } : {}),
        ...(body.approvedForTraining !== undefined ? { approvedForTraining: body.approvedForTraining } : {}),
        reviewedByName: req.user!.name,
      },
    });
    res.json({ feedback: saved });
  }),
);

aiSalesAgentRouter.get(
  '/training',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const items = await prisma.aiTurnFeedback.findMany({
      where: { companyId: company.id },
      orderBy: { updatedAt: 'desc' },
      take: 200,
    });
    res.json({
      items,
      summary: {
        total: items.length,
        up: items.filter((i) => i.rating === 'UP').length,
        down: items.filter((i) => i.rating === 'DOWN').length,
        approved: items.filter((i) => i.approvedForTraining).length,
      },
    });
  }),
);

aiSalesAgentRouter.patch(
  '/training/:id',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'ADMIN');
    const existing = await prisma.aiTurnFeedback.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!existing) throw notFound('Training example');
    const body = parse(
      z.object({
        correctedReply: z.string().trim().max(2000).nullable().optional(),
        approvedForTraining: z.boolean().optional(),
        datasetName: z.string().trim().min(1).max(60).optional(),
      }),
      req.body,
    );
    const updated = await prisma.aiTurnFeedback.update({
      where: { id: existing.id },
      data: {
        ...(body.correctedReply !== undefined ? { correctedReply: body.correctedReply } : {}),
        ...(body.approvedForTraining !== undefined ? { approvedForTraining: body.approvedForTraining } : {}),
        ...(body.datasetName !== undefined ? { datasetName: body.datasetName } : {}),
        reviewedByName: req.user!.name,
      },
    });
    res.json({ item: updated });
  }),
);

aiSalesAgentRouter.get(
  '/training/export.jsonl',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'ADMIN');
    const settings = await loadAgentSettings(company.id);
    const rows = await prisma.aiTurnFeedback.findMany({
      where: { companyId: company.id, approvedForTraining: true },
      orderBy: { createdAt: 'asc' },
      take: 5000,
    });
    const lines = rows
      .filter((r) => r.customerPrompt && (r.correctedReply || r.originalReply))
      .map((r) =>
        JSON.stringify({
          messages: [
            { role: 'system', content: `You are ${settings.agentName}, a helpful AI salesperson.` },
            { role: 'user', content: r.customerPrompt },
            { role: 'assistant', content: (r.correctedReply || r.originalReply).trim() },
          ],
          metadata: { id: r.id, rating: r.rating, dataset: r.datasetName, reviewedBy: r.reviewedByName },
        }),
      );
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="nexora-ai-sales-training.jsonl"');
    res.send(lines.join('\n') + (lines.length ? '\n' : ''));
  }),
);

// ───────────────────────── AI Playground (Model Comparison) ─────────────────────────

aiSalesAgentRouter.post(
  '/playground/compare',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const body = parse(
      z.object({
        prompt: z.string().trim().min(1).max(1500),
        models: z.array(z.string().trim().min(1).max(80)).min(1).max(3),
        temperature: z.number().min(0).max(1.5).optional(),
      }),
      req.body,
    );
    const results = await compareModels({
      companyId: company.id,
      prompt: body.prompt,
      models: body.models,
      temperature: body.temperature,
    });
    res.json({ prompt: body.prompt, results });
  }),
);
