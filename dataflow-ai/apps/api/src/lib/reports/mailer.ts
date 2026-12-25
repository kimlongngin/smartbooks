/** The company's outgoing mail account (for example Gmail with an app password), used for scheduled reports. */
import nodemailer from 'nodemailer';
import { prisma, HttpError } from '../core';
import { decryptToken, encryptToken } from '../commerceEngine';

export interface MailSettingsInput {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  password?: string;
  fromName?: string | null;
  fromEmail: string;
}

export async function getMailSettings(companyId: string) {
  const s = await prisma.companyMailSetting.findUnique({ where: { companyId } });
  if (!s) return null;
  return { host: s.host, port: s.port, secure: s.secure, username: s.username, fromName: s.fromName, fromEmail: s.fromEmail, hasPassword: !!s.passwordEnc, updatedAt: s.updatedAt };
}

export async function saveMailSettings(companyId: string, userId: string, input: MailSettingsInput) {
  const cur = await prisma.companyMailSetting.findUnique({ where: { companyId } });
  if (!cur && !input.password) throw new HttpError(400, 'Enter the mail password (for Gmail, an app password).');
  const passwordEnc = input.password ? encryptToken(input.password) : cur!.passwordEnc;
  const data = { host: input.host.trim(), port: input.port, secure: input.secure, username: input.username.trim(), passwordEnc, fromName: input.fromName?.trim() || null, fromEmail: input.fromEmail.trim(), updatedById: userId };
  await prisma.companyMailSetting.upsert({ where: { companyId }, create: { companyId, ...data }, update: data });
  return getMailSettings(companyId);
}

export async function deleteMailSettings(companyId: string) {
  await prisma.companyMailSetting.deleteMany({ where: { companyId } });
}

async function transport(companyId: string) {
  const s = await prisma.companyMailSetting.findUnique({ where: { companyId } });
  if (!s) throw new HttpError(409, 'No mail account set up. Add one in Reports → Scheduled Reports → Mail settings.');
  const t = nodemailer.createTransport({ host: s.host, port: s.port, secure: s.secure, auth: { user: s.username, pass: decryptToken(s.passwordEnc) }, connectionTimeout: 15_000, greetingTimeout: 10_000, socketTimeout: 30_000 });
  return { t, from: s.fromName ? `"${s.fromName.replace(/"/g, '')}" <${s.fromEmail}>` : s.fromEmail };
}

export async function sendCompanyMail(companyId: string, msg: { to: string[]; subject: string; text: string; html?: string; attachments?: Array<{ filename: string; content: Buffer; contentType?: string }> }) {
  const { t, from } = await transport(companyId);
  const info = await t.sendMail({ from, to: msg.to.join(', '), subject: msg.subject, text: msg.text, html: msg.html, attachments: msg.attachments });
  return { messageId: info.messageId, accepted: info.accepted };
}

export async function verifyMail(companyId: string) {
  const { t } = await transport(companyId);
  await t.verify();
  return true;
}
