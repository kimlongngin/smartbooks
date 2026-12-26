import { getSetting, prisma } from './core';
import { publicWebUrl } from './payLinks';

/**
 * Privacy: when the platform admin says customer chats go to an AI provider outside Cambodia
 * (Admin → Settings, privacy.ai_outside_cambodia), a customer must agree before the AI reads their messages.
 * Agreements and notices are kept in the audit log: one row per chat.
 */
export const PRIVACY_NOTICE_VERSION = '2026-12-26';

export async function aiOutsideCambodia(): Promise<boolean> {
  return (await getSetting<boolean>('privacy.ai_outside_cambodia', false).catch(() => false)) === true;
}

type ChatKind = 'web_chat_session' | 'sales_conversation';

export async function hasAiConsent(kind: ChatKind, id: string): Promise<boolean> {
  return Boolean(await prisma.auditLog.findFirst({ where: { entityType: kind, entityId: id, action: 'privacy.ai_consent' }, select: { id: true } }));
}

export async function recordAiConsent(kind: ChatKind, id: string, companyId: string, extra: Record<string, unknown> = {}) {
  if (await hasAiConsent(kind, id)) return;
  await prisma.auditLog.create({
    data: { companyId, action: 'privacy.ai_consent', entityType: kind, entityId: id, details: { noticeVersion: PRIVACY_NOTICE_VERSION, ...extra } },
  });
}

/** Telegram / Facebook: the customer answers the notice with a short yes. */
const AGREE = /^\s*(ok|okay|yes|agree|i agree|យល់ព្រម|ខ្ញុំយល់ព្រម|បាទ|ចាស|ចា៎ស|អូខេ)\s*[.!។]*\s*$/i;
export const isAgreement = (text: string) => AGREE.test(text);

export async function aiNoticeSent(conversationId: string): Promise<boolean> {
  return Boolean(
    await prisma.auditLog.findFirst({ where: { entityType: 'sales_conversation', entityId: conversationId, action: 'privacy.ai_notice_sent' }, select: { id: true } }),
  );
}

export async function recordAiNoticeSent(conversationId: string, companyId: string) {
  await prisma.auditLog.create({
    data: { companyId, action: 'privacy.ai_notice_sent', entityType: 'sales_conversation', entityId: conversationId, details: { noticeVersion: PRIVACY_NOTICE_VERSION } },
  });
}

/** The one-time notice sent to a Telegram or Facebook customer, in Khmer and English. */
export function aiNoticeText() {
  const link = `${publicWebUrl().replace(/\/$/, '')}/privacy`;
  return [
    'ហាងនេះប្រើជំនួយការ AI ដែលដំណើរការនៅក្រៅប្រទេសកម្ពុជា ដើម្បីឆ្លើយសាររបស់បង។ បើបងយល់ព្រម សូមឆ្លើយ «យល់ព្រម»។ បើមិនយល់ព្រម បុគ្គលិកនឹងឆ្លើយបងដោយផ្ទាល់។',
    'This shop uses an AI assistant run outside Cambodia to answer your messages. If you agree, reply "OK". If not, a staff member will answer you.',
    link,
  ].join('\n\n');
}
