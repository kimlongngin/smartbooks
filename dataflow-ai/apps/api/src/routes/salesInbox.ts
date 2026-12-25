import { Router } from 'express';
import { assertFeatureAllowed } from '../lib/subscriptions';
import multer from 'multer';
import { z } from 'zod';
import QRCode from 'qrcode';
import type { Prisma } from '@prisma/client';
import { prisma, ah, parse, HttpError, audit, notFound, forbidden } from '../lib/core';
import { isAdmin } from '../middleware/auth';
import { resolveActiveCompany, assertCompanyRole, type ActiveCompanyContext } from '../middleware/company';
import { assertPublicModuleActive } from '../lib/entitlements';
import { salesDocLines } from '../lib/salesDiscountEngine';
import { MAX_PROOF_BYTES, ensurePaymentLinkToken, publicWebUrl, readPaymentProof, resolvePaymentQr, savePaymentProof } from '../lib/payLinks';
import { generateDynamicKhqr, getBakongConfig, verifyBakongTransactionByMd5 } from '../lib/bakongKhqr';
import { renderDocumentPdfBuffer } from '../lib/documentStudioEngine';
import { resolvePublicCompanyProfile } from '../lib/documentShareService';
import { publishChatEvent, subscribeChatStream } from '../lib/chatRealtime';
import { emitNotification } from '../lib/notificationsEngine';
import {
  CONVERSATION_STATUSES,
  INBOX_CHANNELS,
  OPEN_STATUSES,
  ROUTING_MODES,
  TEAM_ROLES,
  canReassign,
  canSee,
  canUpdate,
  commentThread,
  customerKeyFor,
  loadTimeline,
  loadViewer,
  sendConversationReply,
  seesEverything,
  visibilityWhere,
  type InboxViewer,
} from '../lib/salesInboxEngine';

/** Mounted at /api/v1/sales behind requireAuth + the Sales & Commerce module guard. */
import { testPayPreview } from '../lib/aiSalesAgent';
import { storeVoice, transcribeVoice, voiceFile, voiceLanguage } from '../lib/voiceMessages';
import { registerKhqrSettler, webChatUrl } from '../lib/webChat';
import { getOrCreateOrderKhqr, settleOrderKhqr } from '../lib/orderKhqr';
export const salesInboxRouter = Router();

async function viewerFor(req: Parameters<typeof isAdmin>[0], company: ActiveCompanyContext): Promise<InboxViewer> {
  return loadViewer(company.id, req.user!.id, company.role, isAdmin(req));
}

/** Business-seat members who can be put on a team or given a lead. */
async function activeBusinessMembers(companyId: string) {
  const rows = await prisma.companyMember.findMany({
    where: { companyId, status: 'ACTIVE', seatClass: 'BUSINESS' },
    include: { user: { select: { id: true, name: true, email: true } } },
    orderBy: { joinedAt: 'asc' },
  });
  return rows.map((r) => ({ userId: r.userId, name: r.user.name, email: r.user.email, companyRole: r.role }));
}

// ───────────────────────── Sales teams ─────────────────────────

const teamSchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(300).optional().nullable(),
  routingMode: z.enum(ROUTING_MODES).default('ROUND_ROBIN'),
  channels: z.array(z.enum(INBOX_CHANNELS)).max(INBOX_CHANNELS.length).default([]),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(999).default(0),
});

salesInboxRouter.get(
  '/teams',
  ah(async (req, res) => {
    const company = (await resolveActiveCompany(req, { required: true }))!;
    const [teams, candidates, loads] = await Promise.all([
      prisma.salesTeam.findMany({
        where: { companyId: company.id },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        include: { members: { orderBy: { createdAt: 'asc' } } },
      }),
      activeBusinessMembers(company.id),
      prisma.salesConversation.groupBy({
        by: ['assignedUserId'],
        where: { companyId: company.id, assignedUserId: { not: null }, status: { in: OPEN_STATUSES } },
        _count: { _all: true },
      }),
    ]);
    res.json({
      teams,
      candidates,
      openLoadByUser: Object.fromEntries(loads.map((l) => [l.assignedUserId, l._count._all])),
      channels: INBOX_CHANNELS,
      canManage: hasManageRights(req, company),
    });
  }),
);

const hasManageRights = (req: Parameters<typeof isAdmin>[0], company: ActiveCompanyContext) => {
  try {
    assertCompanyRole(req, company, 'ADMIN');
    return true;
  } catch {
    return false;
  }
};

salesInboxRouter.post(
  '/teams',
  ah(async (req, res) => {
    const company = (await resolveActiveCompany(req, { required: true }))!;
    assertCompanyRole(req, company, 'ADMIN');
    const body = parse(teamSchema, req.body);
    const dup = await prisma.salesTeam.findUnique({ where: { companyId_name: { companyId: company.id, name: body.name } } });
    if (dup) throw new HttpError(409, `A team called "${body.name}" already exists`);
    const team = await prisma.salesTeam.create({ data: { companyId: company.id, ...body, description: body.description ?? null } });
    await audit(req, 'sales.team_created', 'sales_team', team.id, { companyId: company.id, name: team.name });
    res.status(201).json({ team });
  }),
);

salesInboxRouter.patch(
  '/teams/:id',
  ah(async (req, res) => {
    const company = (await resolveActiveCompany(req, { required: true }))!;
    assertCompanyRole(req, company, 'ADMIN');
    const existing = await prisma.salesTeam.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!existing) throw notFound('Sales team');
    const body = parse(teamSchema.partial(), req.body);
    if (body.name && body.name !== existing.name) {
      const dup = await prisma.salesTeam.findUnique({ where: { companyId_name: { companyId: company.id, name: body.name } } });
      if (dup) throw new HttpError(409, `A team called "${body.name}" already exists`);
    }
    const team = await prisma.salesTeam.update({ where: { id: existing.id }, data: body });
    await audit(req, 'sales.team_updated', 'sales_team', team.id, { companyId: company.id, ...body });
    res.json({ team });
  }),
);

salesInboxRouter.delete(
  '/teams/:id',
  ah(async (req, res) => {
    const company = (await resolveActiveCompany(req, { required: true }))!;
    assertCompanyRole(req, company, 'ADMIN');
    const existing = await prisma.salesTeam.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!existing) throw notFound('Sales team');
    // Conversations keep their owner; only the team link is cleared (FK ON DELETE SET NULL).
    await prisma.salesTeam.delete({ where: { id: existing.id } });
    await audit(req, 'sales.team_deleted', 'sales_team', existing.id, { companyId: company.id, name: existing.name });
    res.status(204).end();
  }),
);

/** Replaces the team's member list in one go (simpler for the UI than per-member calls). */
salesInboxRouter.put(
  '/teams/:id/members',
  ah(async (req, res) => {
    const company = (await resolveActiveCompany(req, { required: true }))!;
    assertCompanyRole(req, company, 'ADMIN');
    const team = await prisma.salesTeam.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!team) throw notFound('Sales team');
    const { members } = parse(
      z.object({ members: z.array(z.object({ userId: z.string().uuid(), role: z.enum(TEAM_ROLES).default('SELLER') })).max(200) }),
      req.body,
    );
    const unique = [...new Map(members.map((m) => [m.userId, m])).values()];
    const candidates = new Map((await activeBusinessMembers(company.id)).map((c) => [c.userId, c]));
    const invalid = unique.filter((m) => !candidates.has(m.userId));
    if (invalid.length) throw new HttpError(400, 'Every team member must be an active member of this company');

    await prisma.$transaction(async (tx) => {
      await tx.salesTeamMember.deleteMany({ where: { teamId: team.id, userId: { notIn: unique.map((m) => m.userId) } } });
      for (const m of unique) {
        const name = candidates.get(m.userId)!.name;
        await tx.salesTeamMember.upsert({
          where: { teamId_userId: { teamId: team.id, userId: m.userId } },
          create: { companyId: company.id, teamId: team.id, userId: m.userId, userName: name, role: m.role },
          update: { role: m.role, userName: name, isActive: true },
        });
      }
    });
    const updated = await prisma.salesTeam.findUniqueOrThrow({ where: { id: team.id }, include: { members: { orderBy: { createdAt: 'asc' } } } });
    await audit(req, 'sales.team_members_set', 'sales_team', team.id, { companyId: company.id, members: unique });
    res.json({ team: updated });
  }),
);

// ───────────────────────── Unified inbox ─────────────────────────

/**
 * Creates conversations for comments/chats recorded before the inbox existed (once per workspace).
 * They are NOT auto-assigned, so turning the inbox on never mass-assigns old threads.
 */
async function backfillConversations(companyId: string) {
  const [comments, messages] = await Promise.all([
    prisma.socialComment.findMany({ where: { companyId }, orderBy: { createdAt: 'asc' }, take: 2000 }),
    prisma.socialMessage.findMany({ where: { companyId }, orderBy: { createdAt: 'asc' }, take: 5000 }),
  ]);
  if (comments.length === 0 && messages.length === 0) return;
  const rows = new Map<string, Prisma.SalesConversationCreateManyInput>();
  for (const c of comments) {
    const { channel, threadKey } = commentThread(c.platform, c.authorName, c.authorHandle);
    const key = `${channel}|${threadKey}`;
    const at = c.repliedAt && c.repliedAt > c.createdAt ? c.repliedAt : c.createdAt;
    const prev = rows.get(key);
    rows.set(key, {
      companyId,
      channel,
      threadKey,
      customerName: c.authorName,
      customerHandle: c.authorHandle,
      customerPhone: c.authorPhone ?? (prev?.customerPhone as string | null | undefined) ?? null,
      customerKey: customerKeyFor(channel, c.authorName, c.authorHandle, c.authorPhone),
      productId: c.productId ?? (prev?.productId as string | null | undefined) ?? null,
      status: c.status === 'CONVERTED' ? 'WON' : c.status === 'REPLIED' ? 'REPLIED' : 'NEW',
      firstInboundAt: (prev?.firstInboundAt as Date | undefined) ?? c.createdAt,
      firstResponseAt: (prev?.firstResponseAt as Date | null | undefined) ?? c.repliedAt ?? null,
      lastMessageAt: at,
      lastPreview: (c.replyText ?? c.message).slice(0, 240),
      lastDirection: c.replyText ? 'OUTBOUND' : 'INBOUND',
      linkedOrderId: c.linkedOrderId ?? (prev?.linkedOrderId as string | null | undefined) ?? null,
    });
  }
  for (const m of messages) {
    if (!INBOX_CHANNELS.includes(m.channel as (typeof INBOX_CHANNELS)[number])) continue;
    const key = `${m.channel}|${m.threadKey}`;
    const prev = rows.get(key);
    rows.set(key, {
      companyId,
      channel: m.channel,
      threadKey: m.threadKey,
      customerName: m.customerName,
      customerPhone: m.customerPhone ?? (prev?.customerPhone as string | null | undefined) ?? null,
      customerKey: customerKeyFor(m.channel, m.customerName, null, m.customerPhone ?? (prev?.customerPhone as string | null | undefined)),
      productId: m.productId ?? (prev?.productId as string | null | undefined) ?? null,
      status: m.status === 'CONVERTED' ? 'WON' : m.status === 'REPLIED' ? 'REPLIED' : 'NEW',
      firstInboundAt: (prev?.firstInboundAt as Date | undefined) ?? m.createdAt,
      firstResponseAt: (prev?.firstResponseAt as Date | null | undefined) ?? (m.direction === 'OUTBOUND' ? m.createdAt : null),
      lastMessageAt: m.createdAt,
      lastPreview: m.body.slice(0, 240),
      lastDirection: m.direction,
      linkedOrderId: m.linkedOrderId ?? (prev?.linkedOrderId as string | null | undefined) ?? null,
    });
  }
  await prisma.salesConversation.createMany({ data: [...rows.values()], skipDuplicates: true });
}

salesInboxRouter.get(
  '/inbox',
  ah(async (req, res) => {
    const company = (await resolveActiveCompany(req, { required: true }))!;
    const q = parse(
      z.object({
        view: z.enum(['all', 'mine', 'unassigned']).default('all'),
        status: z.enum(['open', 'all', ...CONVERSATION_STATUSES]).default('open'),
        channel: z.enum(INBOX_CHANNELS).optional(),
        teamId: z.string().uuid().optional(),
        q: z.string().trim().max(80).optional(),
      }),
      req.query,
    );
    if ((await prisma.salesConversation.count({ where: { companyId: company.id } })) === 0) await backfillConversations(company.id);

    const viewer = await viewerFor(req, company);
    const visible: Prisma.SalesConversationWhereInput = { companyId: company.id, ...visibilityWhere(viewer) };
    const filters: Prisma.SalesConversationWhereInput[] = [visible];
    if (q.view === 'mine') filters.push({ assignedUserId: viewer.userId });
    if (q.view === 'unassigned') filters.push({ assignedUserId: null });
    if (q.status === 'open') filters.push({ status: { in: OPEN_STATUSES } });
    else if (q.status !== 'all') filters.push({ status: q.status });
    if (q.channel) filters.push({ channel: q.channel });
    if (q.teamId) filters.push({ teamId: q.teamId });
    if (q.q) filters.push({ OR: [{ customerName: { contains: q.q, mode: 'insensitive' } }, { customerPhone: { contains: q.q } }, { lastPreview: { contains: q.q, mode: 'insensitive' } }] });

    const open = { status: { in: OPEN_STATUSES } };
    const [items, mine, unassigned, openTotal, won, lost, teams] = await Promise.all([
      prisma.salesConversation.findMany({
        where: { AND: filters },
        orderBy: [{ lastMessageAt: 'desc' }],
        take: 300,
        include: { team: { select: { id: true, name: true } } },
      }),
      prisma.salesConversation.count({ where: { AND: [visible, open, { assignedUserId: viewer.userId }] } }),
      prisma.salesConversation.count({ where: { AND: [visible, open, { assignedUserId: null }] } }),
      prisma.salesConversation.count({ where: { AND: [visible, open] } }),
      prisma.salesConversation.count({ where: { AND: [visible, { status: 'WON' }] } }),
      prisma.salesConversation.count({ where: { AND: [visible, { status: 'LOST' }] } }),
      prisma.salesTeam.findMany({
        where: { companyId: company.id, isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        select: { id: true, name: true, members: { where: { isActive: true }, select: { userId: true, userName: true, role: true } } },
      }),
    ]);

    res.json({
      items: items.map((c) => ({ ...c, canReassign: canReassign(viewer, c), canUpdate: canUpdate(viewer, c) })),
      counts: { mine, unassigned, open: openTotal, won, lost },
      teams,
      me: { userId: viewer.userId, seesEverything: seesEverything(viewer), teamsEnabled: viewer.teamsEnabled, myTeams: Object.fromEntries(viewer.myTeams) },
    });
  }),
);

/** Real-time Server-Sent Events stream for Sales Inbox (messages, assignments, status changes, typing). */
salesInboxRouter.get(
  '/inbox/stream',
  ah(async (req, res) => {
    const company = (await resolveActiveCompany(req, { required: true }))!;
    const unsubscribe = subscribeChatStream(company.id, res);
    req.on('close', () => {
      unsubscribe();
    });
  }),
);

/** Broadcast typing indicator to teammates viewing the same conversation. */
salesInboxRouter.post(
  '/inbox/:id/typing',
  ah(async (req, res) => {
    const company = (await resolveActiveCompany(req, { required: true }))!;
    const { isTyping } = parse(z.object({ isTyping: z.boolean() }), req.body ?? {});
    const conv = await prisma.salesConversation.findFirst({ where: { id: req.params.id, companyId: company.id }, select: { id: true, assignedUserId: true, teamId: true } });
    if (!conv) throw notFound('Conversation');
    const viewer = await viewerFor(req, company);
    if (!canSee(viewer, conv)) throw notFound('Conversation');
    publishChatEvent({
      type: 'typing',
      companyId: company.id,
      conversationId: conv.id,
      userId: req.user!.id,
      userName: req.user!.name,
      isTyping,
      at: new Date().toISOString(),
    });
    res.json({ ok: true });
  }),
);

/** One conversation with its message timeline (comments + replies, or chat messages). */
salesInboxRouter.get(
  '/inbox/:id',
  ah(async (req, res) => {
    const company = (await resolveActiveCompany(req, { required: true }))!;
    const conv = await prisma.salesConversation.findFirst({ where: { id: req.params.id, companyId: company.id }, include: { team: { select: { id: true, name: true } } } });
    if (!conv) throw notFound('Conversation');
    const viewer = await viewerFor(req, company);
    if (!canSee(viewer, conv)) throw notFound('Conversation');

    const timeline = await loadTimeline(conv);
    res.json({ conversation: { ...conv, canReassign: canReassign(viewer, conv), canUpdate: canUpdate(viewer, conv) }, timeline });
  }),
);

salesInboxRouter.post(
  '/inbox/:id/assign',
  ah(async (req, res) => {
    const company = (await resolveActiveCompany(req, { required: true }))!;
    assertCompanyRole(req, company, 'MEMBER');
    const { userId } = parse(z.object({ userId: z.string().uuid().nullable() }), req.body);
    const conv = await prisma.salesConversation.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!conv) throw notFound('Conversation');
    const viewer = await viewerFor(req, company);
    if (!canSee(viewer, conv)) throw notFound('Conversation');
    if (!canReassign(viewer, conv)) throw forbidden('Only a team lead, manager or company admin can assign conversations');

    let data: Prisma.SalesConversationUncheckedUpdateInput = { assignedUserId: null, assignedUserName: null, assignedAt: null, assignmentReason: null };
    if (userId) {
      const member = (await activeBusinessMembers(company.id)).find((m) => m.userId === userId);
      if (!member) throw new HttpError(400, 'The assignee must be an active member of this company');
      // Keep the conversation on its team when the assignee belongs to it; otherwise move it to the assignee's team.
      const memberships = await prisma.salesTeamMember.findMany({ where: { companyId: company.id, userId, isActive: true }, select: { teamId: true } });
      const teamId = conv.teamId && memberships.some((m) => m.teamId === conv.teamId) ? conv.teamId : (memberships[0]?.teamId ?? conv.teamId);
      data = { assignedUserId: userId, assignedUserName: member.name, assignedAt: new Date(), assignmentReason: 'MANUAL', teamId };
    }
    const updated = await prisma.salesConversation.update({ where: { id: conv.id }, data });
    await audit(req, 'sales.conversation_assigned', 'sales_conversation', conv.id, { companyId: company.id, from: conv.assignedUserId, to: userId });
    publishChatEvent({
      type: 'conversation.updated',
      companyId: company.id,
      conversationId: updated.id,
      status: updated.status,
      assignedUserId: updated.assignedUserId,
      assignedUserName: updated.assignedUserName,
      at: new Date().toISOString(),
    });
    res.json({ conversation: updated });
  }),
);

salesInboxRouter.post(
  '/inbox/:id/claim',
  ah(async (req, res) => {
    const company = (await resolveActiveCompany(req, { required: true }))!;
    assertCompanyRole(req, company, 'MEMBER');
    const conv = await prisma.salesConversation.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!conv) throw notFound('Conversation');
    const viewer = await viewerFor(req, company);
    if (!canSee(viewer, conv)) throw notFound('Conversation');
    if (conv.assignedUserId === viewer.userId) return res.json({ conversation: conv });
    if (conv.assignedUserId && !canReassign(viewer, conv)) throw new HttpError(409, `Already handled by ${conv.assignedUserName ?? 'another seller'}`);
    const r = await prisma.salesConversation.updateMany({
      // Unassigned → first claimer wins; already assigned → only a lead/admin reaches here and may take it over.
      where: { id: conv.id, ...(conv.assignedUserId ? {} : { assignedUserId: null }) },
      data: { assignedUserId: viewer.userId, assignedUserName: req.user!.name, assignedAt: new Date(), assignmentReason: 'CLAIM' },
    });
    if (r.count === 0) throw new HttpError(409, 'Someone else just claimed this conversation');
    const updated = await prisma.salesConversation.findUniqueOrThrow({ where: { id: conv.id } });
    await audit(req, 'sales.conversation_claimed', 'sales_conversation', conv.id, { companyId: company.id });
    publishChatEvent({
      type: 'conversation.updated',
      companyId: company.id,
      conversationId: updated.id,
      status: updated.status,
      assignedUserId: updated.assignedUserId,
      assignedUserName: updated.assignedUserName,
      at: new Date().toISOString(),
    });
    res.json({ conversation: updated });
  }),
);

salesInboxRouter.post(
  '/inbox/:id/status',
  ah(async (req, res) => {
    const company = (await resolveActiveCompany(req, { required: true }))!;
    assertCompanyRole(req, company, 'MEMBER');
    const body = parse(
      z.object({ status: z.enum(['NEW', 'REPLIED', 'WAITING', 'LOST']), lostReason: z.string().trim().max(200).optional().nullable() }),
      req.body,
    );
    const conv = await prisma.salesConversation.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!conv) throw notFound('Conversation');
    const viewer = await viewerFor(req, company);
    if (!canSee(viewer, conv)) throw notFound('Conversation');
    if (!canUpdate(viewer, conv)) throw forbidden('Only the owner, a team lead or a company admin can change this conversation');
    if (conv.status === 'WON') throw new HttpError(409, 'This conversation already became an order');
    const updated = await prisma.salesConversation.update({
      where: { id: conv.id },
      data: { status: body.status, lostReason: body.status === 'LOST' ? (body.lostReason ?? null) : null },
    });
    publishChatEvent({
      type: 'conversation.updated',
      companyId: company.id,
      conversationId: updated.id,
      status: updated.status,
      assignedUserId: updated.assignedUserId,
      assignedUserName: updated.assignedUserName,
      at: new Date().toISOString(),
    });
    res.json({ conversation: updated });
  }),
);

/**
 * A seller's reply from the inbox (mobile app): a chat message, or the reply under the customer's latest comment.
 * Same rule as sending an AI draft: the conversation must be visible to them. Replying to an unassigned customer
 * claims them; someone else's customer needs a lead, manager or admin.
 */
salesInboxRouter.post(
  '/inbox/:id/reply',
  ah(async (req, res) => {
    const company = (await resolveActiveCompany(req, { required: true }))!;
    assertCompanyRole(req, company, 'MEMBER');
    const { text } = parse(z.object({ text: z.string().trim().min(1).max(2000) }), req.body);
    const conv = await prisma.salesConversation.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!conv) throw notFound('Conversation');
    const viewer = await viewerFor(req, company);
    if (!canSee(viewer, conv)) throw notFound('Conversation');
    if (conv.assignedUserId && conv.assignedUserId !== viewer.userId && !canUpdate(viewer, conv)) {
      throw new HttpError(409, `This customer is handled by ${conv.assignedUserName ?? 'another seller'}`);
    }
    const sent = await sendConversationReply({ conversation: conv, text, byName: req.user!.name, userId: req.user!.id, claim: !conv.assignedUserId });
    if (sent === null) throw new HttpError(409, 'There is no customer comment to reply to yet');
    await audit(req, 'sales.conversation_reply', 'sales_conversation', conv.id, { companyId: company.id, channel: conv.channel });
    const fresh = await prisma.salesConversation.findUniqueOrThrow({ where: { id: conv.id } });
    res.status(201).json({ conversation: { ...fresh, canReassign: canReassign(viewer, fresh), canUpdate: canUpdate(viewer, fresh) }, timeline: await loadTimeline(fresh) });
  }),
);

const voiceUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 2 } });

/**
 * A seller's voice reply (the mic in the Sales Inbox): sent to the customer as a voice note on Telegram, Messenger and
 * the web chat; what was said (local Whisper) is the message text in the inbox. Comment threads get the text only.
 */
salesInboxRouter.post(
  '/inbox/:id/voice',
  voiceUpload.single('audio'),
  ah(async (req, res) => {
    const company = (await resolveActiveCompany(req, { required: true }))!;
    assertCompanyRole(req, company, 'MEMBER');
    await assertFeatureAllowed(company.id, 'voiceInbox');
    const conv = await prisma.salesConversation.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!conv) throw notFound('Conversation');
    const viewer = await viewerFor(req, company);
    if (!canSee(viewer, conv)) throw notFound('Conversation');
    if (conv.assignedUserId && conv.assignedUserId !== viewer.userId && !canUpdate(viewer, conv)) {
      throw new HttpError(409, `This customer is handled by ${conv.assignedUserName ?? 'another seller'}`);
    }
    if (!req.file?.buffer?.length) throw new HttpError(400, 'No recording was received');
    const voice = await storeVoice(company.id, req.file.buffer).catch(() => {
      throw new HttpError(422, 'This recording could not be read. Please try again.');
    });
    if (voice.audioSeconds < 0.5) throw new HttpError(422, 'The recording is too short.');
    const heard = await transcribeVoice(voice.audioPath, await voiceLanguage(company.id));
    const text = heard?.text || '🎤';
    const sent = await sendConversationReply({ conversation: conv, text, byName: req.user!.name, userId: req.user!.id, claim: !conv.assignedUserId, voice });
    if (sent === null) throw new HttpError(409, 'There is no customer comment to reply to yet');
    await audit(req, 'sales.conversation_voice_reply', 'sales_conversation', conv.id, { companyId: company.id, channel: conv.channel, seconds: voice.audioSeconds });
    const fresh = await prisma.salesConversation.findUniqueOrThrow({ where: { id: conv.id } });
    res.status(201).json({ conversation: { ...fresh, canReassign: canReassign(viewer, fresh), canUpdate: canUpdate(viewer, fresh) }, timeline: await loadTimeline(fresh) });
  }),
);

/** Plays a voice message of a conversation the seller can see (<audio src> with ?companyId=). */
salesInboxRouter.get(
  '/inbox/messages/:messageId/audio',
  ah(async (req, res) => {
    const company = (await resolveActiveCompany(req, { required: true }))!;
    const msg = /^[0-9a-f-]{36}$/.test(req.params.messageId)
      ? await prisma.socialMessage.findFirst({ where: { id: req.params.messageId, companyId: company.id }, select: { audioPath: true, channel: true, threadKey: true } })
      : null;
    const conv = msg ? await prisma.salesConversation.findFirst({ where: { companyId: company.id, channel: msg.channel, threadKey: msg.threadKey } }) : null;
    if (!msg?.audioPath || !conv || !canSee(await viewerFor(req, company), conv)) throw notFound('Voice message');
    const file = voiceFile(msg.audioPath);
    if (!file) throw notFound('Voice message');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.type('audio/mpeg').sendFile(file);
  }),
);

// ───────────────────────── Order payment links ─────────────────────────

salesInboxRouter.post(
  '/orders/:id/payment-link',
  ah(async (req, res) => {
    const company = (await resolveActiveCompany(req, { required: true }))!;
    assertCompanyRole(req, company, 'MEMBER');
    const order = await prisma.salesOrder.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!order) throw notFound('Order');
    if (order.status === 'CANCELLED') throw new HttpError(409, 'Cancelled orders cannot be paid');
    const token = await ensurePaymentLinkToken(order.id);
    res.json({ token, path: `/pay/${token}`, url: `${publicWebUrl()}/pay/${token}` });
  }),
);

/** Proof-of-payment files the customer uploaded on the pay page (staff only). */
salesInboxRouter.get(
  '/orders/:id/payment-proofs',
  ah(async (req, res) => {
    const company = (await resolveActiveCompany(req, { required: true }))!;
    const order = await prisma.salesOrder.findFirst({ where: { id: req.params.id, companyId: company.id }, select: { id: true } });
    if (!order) throw notFound('Order');
    const items = await prisma.salesPaymentProof.findMany({
      where: { orderId: order.id, companyId: company.id },
      orderBy: { createdAt: 'desc' },
      select: { id: true, originalName: true, mimeType: true, sizeBytes: true, payerName: true, reference: true, createdAt: true },
    });
    res.json({ items });
  }),
);

salesInboxRouter.get(
  '/payment-proofs/:proofId/file',
  ah(async (req, res) => {
    const company = (await resolveActiveCompany(req, { required: true }))!;
    const proof = await prisma.salesPaymentProof.findFirst({ where: { id: req.params.proofId, companyId: company.id } });
    if (!proof) throw notFound('Payment proof');
    res.setHeader('Content-Type', proof.mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${proof.originalName.replace(/"/g, '')}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(readPaymentProof(proof));
  }),
);

// ───────────────────────── Public checkout (/api/v1/public/pay) ─────────────────────────

export const publicPayRouter = Router();

async function webChatLinkFor(companyId: string) {
  const s = await prisma.aiSalesAgentSettings.findUnique({ where: { companyId }, select: { webChatEnabled: true, webChatSlug: true } });
  return s?.webChatEnabled && s.webChatSlug ? webChatUrl(s.webChatSlug) : null;
}

const TOKEN_RE = /^[A-Za-z0-9_-]{20,40}$/;
async function orderByToken(token: string) {
  if (!TOKEN_RE.test(token)) throw notFound('Payment link');
  const order = await prisma.salesOrder.findUnique({
    where: { paymentLinkToken: token },
    include: { items: true, company: { select: { id: true, name: true, displayName: true, phone: true } } },
  });
  if (!order) throw notFound('Payment link');
  await assertPublicModuleActive(order.companyId, 'sales_commerce', 'This payment link');
  return order;
}

publicPayRouter.get(
  '/:token',
  ah(async (req, res) => {
    // Simulated orders from the AI Sales Agent's test chat: a read-only preview, no QR.
    if (req.params.token.startsWith('test-')) {
      res.json(await testPayPreview(req.params.token));
      return;
    }
    const order = await orderByToken(req.params.token);
    const [branding, companyMethods] = await Promise.all([
      prisma.salesStoreBranding.findUnique({ where: { companyId: order.companyId } }),
      prisma.companyPaymentMethod.findMany({
        where: { companyId: order.companyId, isActive: true },
        orderBy: [{ isDefaultForInvoices: 'desc' }, { isPrimary: 'desc' }, { sortOrder: 'asc' }],
      }),
    ]);
    const balance = Math.max(0, Number((order.grandTotal - order.paidAmount).toFixed(2)));
    const merchantName = branding?.brandName || order.company.displayName || order.company.name;

    let payment: Record<string, unknown> = { mode: 'NONE' };
    // A web chat order whose hold ended is about to be cancelled: no new QR for it.
    const holdEnded = order.stockHeld && order.stockHoldUntil !== null && order.stockHoldUntil < new Date();
    if (balance > 0 && order.status !== 'CANCELLED' && !holdEnded) {
      const currency: 'USD' | 'KHR' = order.currency === 'KHR' ? 'KHR' : 'USD';
      const dynMethod = companyMethods.find((m) => m.methodType === 'BAKONG_KHQR' && m.bakongAccountId);
      const bakongId = branding?.bakongAccountId || dynMethod?.bakongAccountId || null;

      if (bakongId) {
        const session = await getOrCreateOrderKhqr({
          companyId: order.companyId,
          orderId: order.id,
          orderNumber: order.orderNumber,
          balance,
          currency,
          recipientAccountId: bakongId,
          accountName: branding?.accountName || dynMethod?.accountOwnerName || dynMethod?.accountDisplayName || merchantName,
          bank: branding?.bankName || dynMethod?.providerName || 'Bakong KHQR',
        });
        payment = {
          mode: 'DYNAMIC_KHQR',
          khqrPayload: session.khqrPayload,
          khqrMd5: session.khqrMd5,
          qrDataUrl: session.qrDataUrl,
          expiresAt: new Date(session.expiresAtMs),
          accountName: session.accountName,
          bank: session.bank,
          autoVerifyEnabled: Boolean(process.env.BAKONG_API_TOKEN?.trim() || getBakongConfig().mode === 'sandbox'),
        };
      } else if (branding?.qrImageUrl) {
        payment = {
          mode: 'STATIC_QR',
          staticQrUrl: branding.qrImageUrl,
          accountName: branding.accountName || merchantName,
          bank: branding.bankName || 'Bank Transfer / QR',
        };
      } else {
        const qr = await resolvePaymentQr(order, balance, merchantName, 15 * 60 * 1000);
        if (qr.mode === 'DYNAMIC_KHQR') {
          const qrDataUrl = await QRCode.toDataURL(qr.khqrPayload, { errorCorrectionLevel: 'M', margin: 2, width: 300 }).catch(() => null);
          payment = { mode: 'DYNAMIC_KHQR', khqrPayload: qr.khqrPayload, qrDataUrl, expiresAt: qr.expiresAt, accountName: qr.accountName, bank: qr.bank };
        } else if (qr.mode === 'STATIC_QR') {
          payment = { mode: 'STATIC_QR', staticQrUrl: qr.staticQrUrl, accountName: qr.accountName, bank: qr.bank };
        }
      }
    }
    const proofsReceived = await prisma.salesPaymentProof.count({ where: { orderId: order.id } });

    // Expose merchant's authorized Bank Transfer & Card (Visa/Mastercard/ABA PayWay) options
    const extraMethods = companyMethods
      .filter((m) => m.methodType === 'BANK_TRANSFER' || m.methodType === 'CARD_PROVIDER')
      .map((m) => ({
        id: m.id,
        methodType: m.methodType,
        providerName: m.providerName,
        accountDisplayName: m.accountDisplayName,
        accountOwnerName: m.accountOwnerName,
        maskedAccountRef: m.maskedAccountRef,
        currency: m.currency,
        notes: m.notes,
      }));

    // Same lines as the invoice: discount shown with its label, or net prices only
    const lines = salesDocLines(order);
    res.json({
      merchant: {
        name: merchantName,
        nameKm: branding?.brandNameKm ?? null,
        logoUrl: branding?.logoUrl ?? null,
        contactName: branding?.contactName ?? null,
        phone: branding?.contactPhone || order.company.phone,
        email: branding?.contactEmail ?? null,
        paymentNote: branding?.paymentNote ?? null,
        socials: {
          telegramGroupUrl: branding?.telegramGroupUrl ?? null,
          telegramContactUrl: branding?.telegramContactUrl ?? null,
          facebookPageUrl: branding?.facebookPageUrl ?? null,
          facebookGroupUrl: branding?.facebookGroupUrl ?? null,
          messengerUrl: branding?.messengerUrl ?? null,
          whatsappUrl: branding?.whatsappUrl ?? null,
          tiktokUrl: branding?.tiktokUrl ?? null,
          websiteUrl: branding?.websiteUrl ?? null,
        },
      },
      order: {
        orderNumber: order.orderNumber,
        status: order.status,
        paymentStatus: order.paymentStatus,
        currency: order.currency,
        customerName: order.customerName,
        items: lines.items.map((i) => ({ name: i.name, quantity: i.quantity, unitPrice: i.unit_price, lineTotal: i.total })),
        subtotal: lines.grossSubtotal,
        discountAmount: lines.hideDiscount ? 0 : lines.totalDiscount,
        discountLabel: lines.discountLabel,
        taxAmount: order.taxAmount,
        grandTotal: order.grandTotal,
        paidAmount: order.paidAmount,
        balance,
        paymentClaimedAt: order.paymentClaimedAt,
        proofsReceived,
        // Web chat: pay before this time or the order is cancelled and the items released.
        holdUntil: order.stockHeld ? order.stockHoldUntil : null,
      },
      delivery:
        order.channel === 'POS' || order.channel === 'QR_TABLE'
          ? null
          : {
              status: order.status,
              fulfillmentStatus: order.fulfillmentStatus,
              method: order.deliveryMethod ?? null,
              courierName: order.courierName ?? null,
              trackingNumber: order.trackingNumber ?? null,
              driverName: order.driverName ?? null,
              driverPhone: order.driverPhone ?? null,
              sentAt: order.sentAt ?? null,
              expectedAt: order.expectedAt ?? null,
              deliveredAt: order.deliveredAt ?? null,
              deliveryIssue: order.deliveryIssue ?? null,
            },
      // Back to the web chat it came from (the customer's own browser reopens their chat).
      chatUrl: order.channel === 'WEB_CHAT' ? await webChatLinkFor(order.companyId) : null,
      ...(holdEnded ? { notice: 'The time to pay for this order has ended. Please go back to the chat to order again.' } : {}),
      documents: {
        invoice: true,
        receipts: [],
      },
      payment,
      extraMethods,
    });
  }),
);

// The web chat hold sweeper asks here before cancelling an unpaid order: a payment just made is still found.
registerKhqrSettler(async (orderId) => {
  const order = await prisma.salesOrder.findUnique({ where: { id: orderId } });
  if (!order) return 'NONE';
  const r = await settleOrderKhqr(order);
  return r.paid ? 'PAID' : r.live ? 'LIVE' : 'NONE';
});

/** Poll Bakong KHQR verification for this order's active QR code (the pay page calls this every few seconds). */
publicPayRouter.post(
  '/:token/check-status',
  ah(async (req, res) => {
    const order = await orderByToken(req.params.token);
    const balance = Math.max(0, Number((order.grandTotal - order.paidAmount).toFixed(2)));
    if (balance <= 0 || order.paymentStatus === 'PAID') {
      return res.json({ paid: true, alreadyPaid: true });
    }
    if (order.status === 'CANCELLED') {
      return res.json({ paid: false, cancelled: true });
    }
    const r = await settleOrderKhqr(order);
    if (!r.paid) return res.json({ paid: false, pending: true, error: r.error });
    return res.json({ paid: true, verified: true, txHash: r.txHash });
  }),
);

/** Authorized customer Invoice PDF download / print directly from the /pay/:token page. */
publicPayRouter.get(
  '/:token/invoice.pdf',
  ah(async (req, res) => {
    const order = await orderByToken(req.params.token);
    const company = await resolvePublicCompanyProfile(order.companyId);

    let doc = order.invoiceDocumentId
      ? await prisma.generatedDocument.findFirst({ where: { id: order.invoiceDocumentId, companyId: order.companyId } })
      : null;

    const lines = salesDocLines(order);
    const fallbackLayout = {
      marginMm: 14,
      fontFamily: 'Kantumruy Pro, Inter, sans-serif',
      accentColor: company.primaryColor || '#2563eb',
      showPageNumbers: true,
      logoUrl: company.logoUrl,
      blocks: [
        {
          id: 'h1',
          type: 'HEADER',
          title: order.paymentStatus === 'PAID' ? 'INVOICE / RECEIPT · វិក្កយបត្រ' : 'INVOICE / វិក្កយបត្រ',
          content: '{{company.name}}',
          showLogo: true,
          logoPosition: 'left',
          logoSize: 44,
        },
        {
          id: 'kv1',
          type: 'KEY_VALUE_GRID',
          title: 'Order & Customer Details',
          fields: [
            { label: 'Order / Invoice #', value: '{{invoice.number}}' },
            { label: 'Date', value: '{{invoice.date}}' },
            { label: 'Customer', value: '{{customer.name}}' },
            { label: 'Phone', value: '{{customer.phone}}' },
          ],
        },
        {
          id: 'tbl1',
          type: 'ITEMS_TABLE',
          title: 'Items / មុខទំនិញ',
          columns: [
            { key: 'name', label: 'Item', align: 'left' },
            { key: 'quantity', label: 'Qty', align: 'right' },
            { key: 'unit_price', label: 'Price', align: 'right' },
            { key: 'total', label: 'Total', align: 'right' },
          ],
        },
        { id: 'tot1', type: 'TOTALS_BOX', showKhrEquivalent: true },
        { id: 'sig1', type: 'SIGNATURE_ROW', signatures: ['Prepared By', 'Customer'] },
      ],
    };

    const moneyStr = (n: number) => `${order.currency === 'KHR' ? 'KHR ' : '$'}${n.toFixed(2)}`;
    const enrichedSnap = {
      company: {
        name: company.name,
        nameKm: company.nameKm,
        tin: company.taxIdentifier || '',
        phone: company.phone || '',
        email: company.email || '',
        website: company.website || '',
        address: company.address || '',
        contactName: company.contactName || '',
        logoUrl: company.logoUrl || null,
        currency: order.currency,
        exchangeRateKhr: 4100,
      },
      customer: {
        name: order.customerName,
        phone: order.customerPhone || '',
        address: order.customerAddress || '',
      },
      invoice: {
        number: doc?.documentNumber || order.orderNumber,
        date: order.orderDate.toISOString().slice(0, 10),
        due_date: '',
        total: moneyStr(order.grandTotal),
        currency: order.currency,
      },
      items: lines.items.map((i) => ({
        name: i.name,
        quantity: i.quantity,
        unit_price: moneyStr(i.unit_price),
        total: moneyStr(i.total),
      })),
    };

    const existingLayout = doc?.snapshotLayout as { blocks?: unknown[] } | null;
    const renderDoc = doc
      ? {
          ...doc,
          paidAmount: Math.max(doc.paidAmount, order.paidAmount),
          paymentStatus: order.paymentStatus,
          snapshotLayout: existingLayout?.blocks?.length ? doc.snapshotLayout : fallbackLayout,
          snapshotData: {
            ...(doc.snapshotData && typeof doc.snapshotData === 'object' ? (doc.snapshotData as Record<string, unknown>) : {}),
            company: enrichedSnap.company,
          },
          snapshotBranding: {
            ...(doc.snapshotBranding && typeof doc.snapshotBranding === 'object' ? (doc.snapshotBranding as Record<string, unknown>) : {}),
            logoUrl: company.logoUrl,
            phone: company.phone,
            email: company.email,
            address: company.address,
            contactName: company.contactName,
          },
        }
      : {
          documentNumber: order.orderNumber,
          docType: 'INVOICE',
          title: `Invoice ${order.orderNumber}`,
          status: 'ISSUED',
          paymentStatus: order.paymentStatus,
          paperSize: 'A4',
          orientation: 'PORTRAIT',
          currency: order.currency,
          subtotal: lines.grossSubtotal,
          discountAmount: lines.hideDiscount ? 0 : lines.totalDiscount,
          taxAmount: order.taxAmount,
          totalAmount: order.grandTotal,
          paidAmount: order.paidAmount,
          paymentMethod: 'KHQR',
          snapshotData: enrichedSnap,
          snapshotLayout: fallbackLayout,
          snapshotBranding: {
            logoUrl: company.logoUrl,
            phone: company.phone,
            email: company.email,
            address: company.address,
            contactName: company.contactName,
          },
        };

    const pdfBuf = await renderDocumentPdfBuffer(renderDoc, 'modern');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${order.orderNumber}.pdf"`);
    res.send(pdfBuf);
  }),
);

/** Customer says they paid. The seller still confirms it by recording the payment on the order. */
const proofUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_PROOF_BYTES, files: 1, fields: 5 } });

publicPayRouter.post(
  '/:token/claim',
  (req, res, next) =>
    proofUpload.single('proof')(req, res, (err?: unknown) => {
      if (err && (err as { code?: string }).code === 'LIMIT_FILE_SIZE') return next(new HttpError(413, 'The file is too large (maximum 5 MB).'));
      next(err);
    }),
  ah(async (req, res) => {
    const order = await orderByToken(req.params.token);
    const body = parse(z.object({ payerName: z.string().trim().max(120).optional(), reference: z.string().trim().max(120).optional() }), req.body ?? {});
    if (order.status === 'CANCELLED') throw new HttpError(409, 'This order was cancelled');
    if (order.paidAmount + 0.01 >= order.grandTotal) throw new HttpError(409, 'This order is already paid');
    // Proof of payment (photo or PDF of the bank transfer / receipt), kept private for the shop's staff
    let proofId: string | null = null;
    if (req.file) {
      const proof = await savePaymentProof(order, { buffer: req.file.buffer, originalname: req.file.originalname }, { payerName: body.payerName ?? null, reference: body.reference ?? null });
      proofId = proof.id;
    }
    const note = [body.payerName && `Payer: ${body.payerName}`, body.reference && `Ref: ${body.reference}`, proofId && 'Proof attached'].filter(Boolean).join(' · ') || order.paymentClaimNote || null;
    await prisma.salesOrder.update({ where: { id: order.id }, data: { paymentClaimedAt: new Date(), paymentClaimNote: note } });
    void emitNotification({
      companyId: order.companyId,
      category: 'PAYMENT',
      title: `Customer claimed payment: ${order.orderNumber}`,
      titleKm: `អតិថិជនបានផ្ញើភស្តុតាងបង់ប្រាក់៖ ${order.orderNumber}`,
      body: note || order.customerName,
      bodyKm: note || order.customerName,
      link: '/app/commerce?tab=orders',
      entityType: 'sales_order',
      entityId: order.id,
    });
    res.json({ ok: true, proofAttached: Boolean(proofId) });
  }),
);
