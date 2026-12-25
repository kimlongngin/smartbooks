import type { Prisma, SalesConversation, SalesTeam } from '@prisma/client';
import { hasCompanyRole, type CompanyRole } from '@dataflow/shared';
import { prisma } from './core';
import { publishChatEvent } from './chatRealtime';

/** Channels a sales conversation can come from. Comments are grouped per author; chats per thread. */
export const INBOX_CHANNELS = [
  'FACEBOOK_COMMENT',
  'INSTAGRAM_COMMENT',
  'TIKTOK_COMMENT',
  'FACEBOOK_MESSENGER',
  'INSTAGRAM_DM',
  'TELEGRAM',
  'WHATSAPP',
  'WEB_CHAT', // the shop's public chat link (/chat/<slug>): no app or account
] as const;
export type InboxChannel = (typeof INBOX_CHANNELS)[number];

export const CONVERSATION_STATUSES = ['NEW', 'REPLIED', 'WAITING', 'WON', 'LOST'] as const;
export type ConversationStatus = (typeof CONVERSATION_STATUSES)[number];
export const OPEN_STATUSES: ConversationStatus[] = ['NEW', 'REPLIED', 'WAITING'];

export const ROUTING_MODES = ['ROUND_ROBIN', 'LEAST_BUSY', 'MANUAL'] as const;
export const TEAM_ROLES = ['SELLER', 'LEAD', 'MANAGER'] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];
/** Roles that receive auto-assigned leads. Managers oversee but are not in the rotation. */
const RECEIVING_ROLES: TeamRole[] = ['SELLER', 'LEAD'];

const slug = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9ក-៿]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'customer';

/** Comment conversations are one per author per platform, so repeat comments land in the same thread. */
export function commentThread(platform: string, authorName: string, authorHandle?: string | null) {
  const p = platform.toUpperCase();
  const channel = (`${p}_COMMENT` as InboxChannel);
  return { channel: INBOX_CHANNELS.includes(channel) ? channel : ('FACEBOOK_COMMENT' as InboxChannel), threadKey: `${p.toLowerCase()}:${slug(authorHandle || authorName)}` };
}

/**
 * Cambodian numbers arrive as "012 345 678", "+855 12 345 678" or "85512345678".
 * Reduce all of them to the national number without the trunk "0" so they match.
 */
export function normalizePhone(phone?: string | null): string | null {
  let digits = (phone ?? '').replace(/\D/g, '');
  if (digits.startsWith('00855')) digits = digits.slice(5);
  else if (digits.startsWith('855') && digits.length >= 11) digits = digits.slice(3);
  digits = digits.replace(/^0+/, '');
  return digits.length >= 8 ? digits : null;
}

/**
 * Identity used for "sticky owner": a phone number links the customer across every channel;
 * otherwise the handle/name links them within one platform family.
 */
export function customerKeyFor(channel: string, name: string, handle?: string | null, phone?: string | null) {
  const national = normalizePhone(phone);
  if (national) return `phone:${national}`;
  const family = channel.split('_')[0].toLowerCase();
  return `${family}:${slug(handle || name)}`;
}

const preview = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 240);

/** Active company members (business seats) — only they can own leads. */
async function activeMemberIds(companyId: string, userIds: string[]) {
  if (userIds.length === 0) return new Set<string>();
  const rows = await prisma.companyMember.findMany({
    where: { companyId, userId: { in: userIds }, status: 'ACTIVE', seatClass: 'BUSINESS' },
    select: { userId: true },
  });
  return new Set(rows.map((r) => r.userId));
}

async function claimUnassigned(conversationId: string, data: Prisma.SalesConversationUncheckedUpdateManyInput) {
  // Only assigns if still unassigned, so a concurrent claim or manual assignment is never overwritten.
  const r = await prisma.salesConversation.updateMany({ where: { id: conversationId, assignedUserId: null }, data });
  return r.count === 1;
}

function teamHandles(team: Pick<SalesTeam, 'channels'>, channel: string) {
  const ch = Array.isArray(team.channels) ? (team.channels as string[]) : [];
  return ch.length === 0 || ch.includes(channel);
}

/**
 * Picks an owner for an unassigned conversation:
 * 1. Sticky — the customer's previous owner, if still an active seller in an active team.
 * 2. The first active team that handles this channel, using its routing mode.
 * Leaves the conversation unassigned (but on the team) for MANUAL teams or when nobody is eligible.
 */
export async function autoAssign(conv: SalesConversation): Promise<SalesConversation> {
  if (conv.assignedUserId) return conv;
  const now = new Date();

  // 1. Sticky owner
  const previous = await prisma.salesConversation.findFirst({
    where: { companyId: conv.companyId, customerKey: conv.customerKey, id: { not: conv.id }, assignedUserId: { not: null } },
    orderBy: { lastMessageAt: 'desc' },
  });
  if (previous?.assignedUserId) {
    const membership = await prisma.salesTeamMember.findFirst({
      where: { companyId: conv.companyId, userId: previous.assignedUserId, isActive: true, role: { in: RECEIVING_ROLES }, team: { isActive: true } },
      include: { team: true },
    });
    if (membership && (await activeMemberIds(conv.companyId, [membership.userId])).has(membership.userId)) {
      await claimUnassigned(conv.id, {
        assignedUserId: membership.userId,
        assignedUserName: membership.userName,
        teamId: membership.teamId,
        assignedAt: now,
        assignmentReason: 'STICKY',
      });
      return prisma.salesConversation.findUniqueOrThrow({ where: { id: conv.id } });
    }
  }

  // 2. Team routing
  const teams = await prisma.salesTeam.findMany({
    where: { companyId: conv.companyId, isActive: true },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    include: { members: { where: { isActive: true, role: { in: RECEIVING_ROLES } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
  });
  const team = teams.find((t) => teamHandles(t, conv.channel));
  if (!team) return conv;

  const active = await activeMemberIds(conv.companyId, team.members.map((m) => m.userId));
  const eligible = team.members.filter((m) => active.has(m.userId));
  if (team.routingMode === 'MANUAL' || eligible.length === 0) {
    await prisma.salesConversation.updateMany({ where: { id: conv.id, assignedUserId: null }, data: { teamId: team.id } });
    return prisma.salesConversation.findUniqueOrThrow({ where: { id: conv.id } });
  }

  let pick = eligible[0];
  let reason: 'ROUND_ROBIN' | 'LEAST_BUSY' = 'ROUND_ROBIN';
  if (team.routingMode === 'LEAST_BUSY') {
    reason = 'LEAST_BUSY';
    const loads = await prisma.salesConversation.groupBy({
      by: ['assignedUserId'],
      where: { companyId: conv.companyId, assignedUserId: { in: eligible.map((m) => m.userId) }, status: { in: OPEN_STATUSES } },
      _count: { _all: true },
    });
    const load = new Map(loads.map((l) => [l.assignedUserId, l._count._all]));
    pick = eligible.reduce((best, m) => ((load.get(m.userId) ?? 0) < (load.get(best.userId) ?? 0) ? m : best), eligible[0]);
  } else {
    // Atomic cursor bump so concurrent leads spread evenly instead of all landing on the same seller.
    const [{ rr_cursor }] = await prisma.$queryRaw<{ rr_cursor: number }[]>`
      UPDATE "app"."sales_teams" SET "rr_cursor" = "rr_cursor" + 1 WHERE "id" = ${team.id}::uuid RETURNING "rr_cursor"`;
    pick = eligible[(rr_cursor - 1) % eligible.length];
  }

  await claimUnassigned(conv.id, { assignedUserId: pick.userId, assignedUserName: pick.userName, teamId: team.id, assignedAt: now, assignmentReason: reason });
  return prisma.salesConversation.findUniqueOrThrow({ where: { id: conv.id } });
}

/**
 * Called after every customer message (comment or chat) is recorded, without waiting: the AI Sales Agent registers
 * here, so every way a message enters the inbox reaches it, and the inbox never depends on the AI module.
 */
type InboundListener = (conversation: SalesConversation, text: string) => void | Promise<void>;
const inboundListeners: InboundListener[] = [];
export function onInbound(listener: InboundListener) {
  inboundListeners.push(listener);
}

/** A customer wrote in (comment or chat). Creates/reopens the conversation and routes it if unowned. */
export async function recordInbound(params: {
  companyId: string;
  channel: InboxChannel;
  threadKey: string;
  customerName: string;
  customerHandle?: string | null;
  customerPhone?: string | null;
  productId?: string | null;
  text: string;
  at?: Date;
}) {
  const at = params.at ?? new Date();
  const customerKey = customerKeyFor(params.channel, params.customerName, params.customerHandle, params.customerPhone);
  const where = { companyId_channel_threadKey: { companyId: params.companyId, channel: params.channel, threadKey: params.threadKey } };
  const base = {
    customerName: params.customerName,
    lastMessageAt: at,
    lastPreview: preview(params.text),
    lastDirection: 'INBOUND',
    ...(params.customerHandle ? { customerHandle: params.customerHandle } : {}),
    ...(params.customerPhone ? { customerPhone: params.customerPhone } : {}),
    ...(params.productId ? { productId: params.productId } : {}),
  };
  let conv: SalesConversation;
  try {
    conv = await prisma.salesConversation.upsert({
      where,
      create: { companyId: params.companyId, channel: params.channel, threadKey: params.threadKey, customerKey, firstInboundAt: at, status: 'NEW', ...base },
      update: { ...base, customerKey },
    });
  } catch (err) {
    // Two first messages raced on the unique key — the row exists now, so just update it.
    if ((err as { code?: string }).code !== 'P2002') throw err;
    conv = await prisma.salesConversation.update({ where, data: { ...base, customerKey } });
  }
  // A closed or replied conversation becomes active again when the customer writes back.
  if (conv.status !== 'NEW') {
    conv = await prisma.salesConversation.update({ where: { id: conv.id }, data: { status: 'NEW', lostReason: null } });
  }
  const assigned = await autoAssign(conv);
  publishChatEvent({
    type: 'message.created',
    companyId: params.companyId,
    conversationId: assigned.id,
    direction: 'INBOUND',
    channel: params.channel,
    customerName: params.customerName,
    preview: preview(params.text),
    at: at.toISOString(),
  });
  for (const listener of inboundListeners) {
    void Promise.resolve()
      .then(() => listener(assigned, params.text))
      .catch(() => {});
  }
  return assigned;
}

/** A seller replied. Marks it REPLIED, records first response time, and gives an unowned lead to the replier. */
export async function recordOutbound(params: {
  companyId: string;
  channel: InboxChannel;
  threadKey: string;
  userId: string | null;
  userName: string;
  text: string;
  /** Give an unowned lead to whoever replied (false for the AI agent, which never owns leads). */
  claim?: boolean;
}) {
  const conv = await prisma.salesConversation.findUnique({
    where: { companyId_channel_threadKey: { companyId: params.companyId, channel: params.channel, threadKey: params.threadKey } },
  });
  if (!conv) return null;
  const now = new Date();
  await prisma.salesConversation.update({
    where: { id: conv.id },
    data: {
      status: conv.status === 'WON' || conv.status === 'LOST' ? conv.status : 'REPLIED',
      lastMessageAt: now,
      lastPreview: preview(params.text),
      lastDirection: 'OUTBOUND',
      ...(conv.firstResponseAt ? {} : { firstResponseAt: now }),
    },
  });
  if (!conv.assignedUserId && params.userId && params.claim !== false) {
    await claimUnassigned(conv.id, { assignedUserId: params.userId, assignedUserName: params.userName, assignedAt: now, assignmentReason: 'REPLY' });
  }
  const updated = await prisma.salesConversation.findUnique({ where: { id: conv.id } });
  if (updated) {
    publishChatEvent({
      type: 'message.created',
      companyId: params.companyId,
      conversationId: updated.id,
      direction: 'OUTBOUND',
      channel: params.channel,
      customerName: updated.customerName,
      preview: preview(params.text),
      at: now.toISOString(),
    });
  }
  return updated;
}

/** Look up the conversation for a thread (used to credit the order to the lead's owner). */
export function findConversation(companyId: string, channel: InboxChannel, threadKey: string) {
  return prisma.salesConversation.findUnique({ where: { companyId_channel_threadKey: { companyId, channel, threadKey } } });
}

export async function markWon(conversationId: string, orderId: string) {
  const updated = await prisma.salesConversation.update({ where: { id: conversationId }, data: { status: 'WON', linkedOrderId: orderId, lostReason: null } });
  publishChatEvent({
    type: 'conversation.updated',
    companyId: updated.companyId,
    conversationId: updated.id,
    status: 'WON',
    assignedUserId: updated.assignedUserId,
    assignedUserName: updated.assignedUserName,
    at: new Date().toISOString(),
  });
}

// ───────────────────────── Visibility & permissions ─────────────────────────

export interface InboxViewer {
  userId: string;
  companyRole: CompanyRole | null;
  isPlatformAdmin: boolean;
  teamsEnabled: boolean;
  /** teamId -> my role in that team */
  myTeams: Map<string, TeamRole>;
}

export async function loadViewer(companyId: string, userId: string, companyRole: CompanyRole | null, isPlatformAdmin: boolean): Promise<InboxViewer> {
  const [teamCount, memberships] = await Promise.all([
    prisma.salesTeam.count({ where: { companyId, isActive: true } }),
    prisma.salesTeamMember.findMany({ where: { companyId, userId, isActive: true, team: { isActive: true } }, select: { teamId: true, role: true } }),
  ]);
  return { userId, companyRole, isPlatformAdmin, teamsEnabled: teamCount > 0, myTeams: new Map(memberships.map((m) => [m.teamId, m.role as TeamRole])) };
}

/** Company admins see everything; so does everyone until a team exists (keeps today's behaviour). */
export const seesEverything = (v: InboxViewer) => v.isPlatformAdmin || !v.teamsEnabled || hasCompanyRole(v.companyRole, 'ADMIN');

const supervisedTeams = (v: InboxViewer) => [...v.myTeams.entries()].filter(([, r]) => r === 'LEAD' || r === 'MANAGER').map(([id]) => id);

/**
 * Sellers see their own leads plus unassigned leads in their teams (or unassigned leads with no team);
 * leads/managers also see everything in the teams they supervise.
 */
export function visibilityWhere(v: InboxViewer): Prisma.SalesConversationWhereInput {
  if (seesEverything(v)) return {};
  const myTeamIds = [...v.myTeams.keys()];
  const supervised = supervisedTeams(v);
  return {
    OR: [
      { assignedUserId: v.userId },
      { assignedUserId: null, OR: [{ teamId: null }, { teamId: { in: myTeamIds } }] },
      ...(supervised.length ? [{ teamId: { in: supervised } }] : []),
    ],
  };
}

export function canSee(v: InboxViewer, c: Pick<SalesConversation, 'assignedUserId' | 'teamId'>) {
  if (seesEverything(v)) return true;
  if (c.assignedUserId === v.userId) return true;
  if (!c.assignedUserId && (!c.teamId || v.myTeams.has(c.teamId))) return true;
  return Boolean(c.teamId && supervisedTeams(v).includes(c.teamId));
}

/** Who may (re)assign a conversation to someone else: admins, or a lead/manager of its team (or of any team if it has none). */
export function canReassign(v: InboxViewer, c: Pick<SalesConversation, 'teamId'>) {
  if (seesEverything(v)) return true;
  const supervised = supervisedTeams(v);
  return c.teamId ? supervised.includes(c.teamId) : supervised.length > 0;
}

/** Who may change status: the owner, or anyone who may reassign it. */
export const canUpdate = (v: InboxViewer, c: Pick<SalesConversation, 'teamId' | 'assignedUserId'>) => c.assignedUserId === v.userId || canReassign(v, c);

export interface TimelineEntry {
  id: string;
  direction: 'INBOUND' | 'OUTBOUND';
  text: string;
  at: Date;
  by: string | null;
  /** Replies on Telegram/Facebook: SENT, or FAILED with the reason. */
  delivery?: string | null;
  deliveryError?: string | null;
  /** A voice message: its length; played from /sales-inbox/messages/:id/audio. The text is what was said. */
  voiceSeconds?: number | null;
}

/** A conversation's messages, oldest first: comments and their replies, or chat messages. */
export async function loadTimeline(conv: Pick<SalesConversation, 'companyId' | 'channel' | 'threadKey' | 'customerName' | 'customerHandle'>, take = 300) {
  const timeline: TimelineEntry[] = [];
  if (conv.channel.endsWith('_COMMENT')) {
    const platform = conv.channel.replace('_COMMENT', '');
    const comments = await prisma.socialComment.findMany({
      where: { companyId: conv.companyId, platform, OR: [{ authorName: conv.customerName }, ...(conv.customerHandle ? [{ authorHandle: conv.customerHandle }] : [])] },
      orderBy: { createdAt: 'asc' },
      take: 200,
    });
    for (const c of comments.filter((c) => commentThread(c.platform, c.authorName, c.authorHandle).threadKey === conv.threadKey)) {
      timeline.push({ id: c.id, direction: 'INBOUND', text: c.message, at: c.createdAt, by: c.authorName });
      if (c.replyText && c.repliedAt) timeline.push({ id: `${c.id}:reply`, direction: 'OUTBOUND', text: c.replyText, at: c.repliedAt, by: c.repliedByName, delivery: c.deliveryStatus, deliveryError: c.deliveryError });
    }
  } else {
    const msgs = await prisma.socialMessage.findMany({ where: { companyId: conv.companyId, threadKey: conv.threadKey, channel: conv.channel }, orderBy: { createdAt: 'desc' }, take });
    for (const m of msgs.reverse()) {
      timeline.push({
        id: m.id,
        direction: m.direction === 'OUTBOUND' ? 'OUTBOUND' : 'INBOUND',
        text: m.body,
        at: m.createdAt,
        by: m.sentByName,
        delivery: m.deliveryStatus,
        deliveryError: m.deliveryError,
        voiceSeconds: m.audioPath ? (m.audioSeconds ?? 0) : null,
      });
    }
  }
  return timeline.sort((a, b) => a.at.getTime() - b.at.getTime());
}

/**
 * Sends a reply in a conversation the same way a seller's reply is recorded: a chat message, or the reply to the
 * customer's latest comment (added below an earlier reply when there is one).
 */
export async function sendConversationReply(params: {
  conversation: SalesConversation;
  text: string;
  byName: string;
  userId: string | null;
  claim?: boolean;
  /** A seller's recording: sent as a voice note (Telegram, Messenger, web chat); text holds what was said. */
  voice?: { audioPath: string; audioMime: string; audioSeconds: number } | null;
}) {
  const conv = params.conversation;
  const channel = conv.channel as InboxChannel;
  const voice = params.voice && !channel.endsWith('_COMMENT') ? params.voice : null;
  const saved: { messageId?: string; commentId?: string } = {};
  if (channel.endsWith('_COMMENT')) {
    const platform = channel.replace('_COMMENT', '');
    const comments = await prisma.socialComment.findMany({
      where: { companyId: conv.companyId, platform, OR: [{ authorName: conv.customerName }, ...(conv.customerHandle ? [{ authorHandle: conv.customerHandle }] : [])] },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    const latest = comments.find((c) => commentThread(c.platform, c.authorName, c.authorHandle).threadKey === conv.threadKey);
    if (!latest) return null;
    saved.commentId = latest.id;
    await prisma.socialComment.update({
      where: { id: latest.id },
      data: {
        replyText: latest.replyText ? `${latest.replyText}\n\n${params.text}` : params.text,
        repliedAt: new Date(),
        repliedByName: params.byName,
        status: latest.status === 'CONVERTED' ? 'CONVERTED' : 'REPLIED',
      },
    });
  } else {
    const msg = await prisma.socialMessage.create({
      data: {
        companyId: conv.companyId,
        channel,
        threadKey: conv.threadKey,
        customerName: conv.customerName,
        customerPhone: conv.customerPhone,
        direction: 'OUTBOUND',
        body: params.text,
        status: 'REPLIED',
        sentByName: params.byName,
        ...(voice ?? {}),
      },
    });
    saved.messageId = msg.id;
    await prisma.socialMessage.updateMany({ where: { companyId: conv.companyId, threadKey: conv.threadKey, status: 'OPEN' }, data: { status: 'REPLIED' } });
  }
  // Out to Telegram / Facebook when the conversation came from there (a failure is kept on the message, not thrown).
  const { deliverReply, deliverVoice } = await import('./socialInbox');
  let delivery: Awaited<ReturnType<typeof deliverReply>> = null;
  if (voice && saved.messageId) await deliverVoice(conv, saved.messageId, { ...voice, audioMime: 'audio/mpeg' });
  else delivery = await deliverReply(conv, params.text, saved);
  const updated = await recordOutbound({
    companyId: conv.companyId,
    channel,
    threadKey: conv.threadKey,
    userId: params.userId,
    userName: params.byName,
    text: voice ? `🎤 ${params.text}` : params.text,
    claim: params.claim,
  });
  return updated ? Object.assign(updated, { delivery, messageId: saved.messageId ?? null }) : updated;
}
