import type { Request } from 'express';
import { prisma, HttpError } from './core';

/** One office network the owner saved while connected to it. */
export type AttendanceNetwork = { key: string; ip: string; label: string; addedAt: string };

/** The address this request came from, as the server sees it (the office router's public address in production). */
export function requestIp(req: Request): string {
  const raw = (req.ip || req.socket.remoteAddress || '').trim();
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

/**
 * What identifies "the same WiFi": the exact IPv4 address, or the first half (/64) of an IPv6 address,
 * because phones on one IPv6 network get different addresses inside the same /64.
 */
export function networkKey(ip: string): string {
  if (!ip.includes(':')) {
    // A private address means the server is on the same local network (each phone gets its own 192.168.1.x):
    // treat the whole /24 as one WiFi. Public addresses (the office router seen from the internet) match exactly.
    const p = ip.split('.').map(Number);
    const isPrivate = p.length === 4 && (p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168));
    return isPrivate ? `${p[0]}.${p[1]}.${p[2]}.0/24` : ip;
  }
  const [head, tail] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail !== undefined && tail ? tail.split(':') : [];
  const missing = tail !== undefined ? 8 - left.length - right.length : 0;
  const full = [...left, ...Array(Math.max(missing, 0)).fill('0'), ...right].map((h) => (h || '0').toLowerCase().replace(/^0+(?=.)/, ''));
  return `${full.slice(0, 4).join(':')}::/64`;
}

export function readNetworks(value: unknown): AttendanceNetwork[] {
  if (!Array.isArray(value)) return [];
  return value.filter((n): n is AttendanceNetwork => Boolean(n && typeof n === 'object' && typeof (n as AttendanceNetwork).key === 'string'));
}

/** Whether attendance is locked to the office WiFi, and whether this request is on it. */
export async function workNetworkStatus(req: Request, companyId: string) {
  const c = await prisma.company.findUnique({ where: { id: companyId }, select: { attendanceWifiOnly: true, attendanceNetworks: true } });
  const networks = readNetworks(c?.attendanceNetworks);
  const ip = requestIp(req);
  const key = networkKey(ip);
  const match = networks.find((n) => n.key === key) ?? null;
  return { wifiOnly: Boolean(c?.attendanceWifiOnly && networks.length), networks, ip, key, onWorkNetwork: Boolean(match), networkLabel: match?.label ?? null };
}

/** Staff check-in/out (button or QR) only from the office WiFi, when the owner turned that on. Managers can still fix records. */
export async function assertOnWorkNetwork(req: Request, companyId: string) {
  const s = await workNetworkStatus(req, companyId);
  if (!s.wifiOnly || s.onWorkNetwork) return;
  throw new HttpError(403, 'Connect to the office WiFi to check in or out. Your phone is on a different network.', {
    code: 'WRONG_NETWORK',
    messageKm: 'សូមភ្ជាប់ WiFi ការិយាល័យ ដើម្បីចុះវត្តមាន។ ទូរស័ព្ទរបស់អ្នកកំពុងប្រើបណ្តាញផ្សេង។',
  });
}
