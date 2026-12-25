import { createHash } from 'node:crypto';

export interface BakongConfigStatus {
  mode: 'sandbox' | 'live';
  recipientAccountId: string;
  recipientName: string;
  merchantCity: string;
  apiBaseUrl: string;
  tokenConfigured: boolean;
  accountType: 'individual_bkrt' | 'merchant_or_bank';
  liveVerificationReady: boolean;
  eligibilityNote: string;
}

export function getBakongConfig(): BakongConfigStatus {
  const recipientAccountId = (process.env.BAKONG_ACCOUNT_ID ?? 'ngin_kimlong@bkrt').trim();
  const recipientName = (process.env.BAKONG_MERCHANT_NAME ?? 'AutoBooks Co Ltd').trim().slice(0, 25);
  const merchantCity = (process.env.BAKONG_MERCHANT_CITY ?? 'Phnom Penh').trim().slice(0, 15);
  const apiBaseUrl = (process.env.BAKONG_API_BASE_URL ?? 'https://api-bakong.nbc.gov.kh').replace(/\/+$/, '');
  const tokenConfigured = Boolean(process.env.BAKONG_API_TOKEN?.trim());
  const requestedMode = (process.env.BAKONG_MODE ?? 'sandbox').toLowerCase() === 'live' ? 'live' : 'sandbox';
  const accountType = recipientAccountId.toLowerCase().endsWith('@bkrt') ? 'individual_bkrt' : 'merchant_or_bank';
  const liveVerificationReady = requestedMode === 'live' && tokenConfigured;

  const eligibilityNote = liveVerificationReady
    ? 'Live Bakong Open API verification enabled.'
    : accountType === 'individual_bkrt'
      ? 'Running in Sandbox mode. Personal @bkrt accounts require an NBC Bakong Open API token or bank-approved merchant gateway (e.g. ABA PayWay / ACLEDA) for automated live transaction verification.'
      : 'Running in Sandbox mode. Set BAKONG_API_TOKEN and BAKONG_MODE=live to enable live NBC Bakong verification.';

  return {
    mode: liveVerificationReady ? 'live' : 'sandbox',
    recipientAccountId,
    recipientName,
    merchantCity,
    apiBaseUrl,
    tokenConfigured,
    accountType,
    liveVerificationReady,
    eligibilityNote,
  };
}

/** EMVCo TLV encoder: Tag (2 chars) + Length (2 zero-padded digits) + Value */
function tlv(tag: string, value: string): string {
  const len = String(value.length).padStart(2, '0');
  return `${tag}${len}${value}`;
}

/** Standard EMVCo CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF) */
export function crc16Ccitt(input: string): string {
  let crc = 0xffff;
  for (let i = 0; i < input.length; i++) {
    crc ^= input.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

export interface KhqrBuildInput {
  recipientAccountId: string;
  recipientName: string;
  merchantCity?: string;
  amountCents: number;
  currency: 'USD' | 'KHR';
  paymentReference: string;
  createdAtMs: number;
  expiresAtMs: number;
}

/**
 * Generates an official EMVCo / NBC Bakong Dynamic KHQR string and its MD5 lookup hash.
 * Tag 29 = Individual Bakong Account; Tag 01 = 12 (Dynamic single-use QR); Tag 63 = CRC-16.
 */
export function generateDynamicKhqr(input: KhqrBuildInput): { khqrPayload: string; khqrMd5: string } {
  const currencyNumeric = input.currency === 'KHR' ? '116' : '840';
  const formattedAmount = input.currency === 'KHR' ? String(Math.round(input.amountCents / 100)) : (input.amountCents / 100).toFixed(2);
  const safeName = input.recipientName.replace(/[^\x20-\x7E]/g, '').slice(0, 25) || 'AutoBooks';
  const safeCity = (input.merchantCity ?? 'Phnom Penh').replace(/[^\x20-\x7E]/g, '').slice(0, 15) || 'Phnom Penh';
  const safeRef = input.paymentReference.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 25);

  const merchantAccountInfo = tlv('00', input.recipientAccountId);
  const additionalData = tlv('01', safeRef) + tlv('07', 'NEXORA');
  const timestampTag = tlv('00', String(input.createdAtMs)) + tlv('01', String(input.expiresAtMs));

  const withoutCrc =
    tlv('00', '01') + // Payload Format Indicator
    tlv('01', '12') + // Point of Initiation: 12 = Dynamic QR
    tlv('29', merchantAccountInfo) + // Bakong Individual Account Info
    tlv('52', '5999') + // Merchant Category Code
    tlv('53', currencyNumeric) + // Transaction Currency (840=USD, 116=KHR)
    tlv('54', formattedAmount) + // Exact Transaction Amount
    tlv('58', 'KH') + // Country Code
    tlv('59', safeName) + // Merchant Name
    tlv('60', safeCity) + // Merchant City
    tlv('62', additionalData) + // Bill Number / Reference
    tlv('99', timestampTag) + // Bakong Creation & Expiration Timestamp
    '6304';

  const khqrPayload = withoutCrc + crc16Ccitt(withoutCrc);
  const khqrMd5 = createHash('md5').update(khqrPayload).digest('hex');
  return { khqrPayload, khqrMd5 };
}

export interface BakongVerificationResult {
  paid: boolean;
  externalTxHash?: string;
  fromAccountId?: string;
  toAccountId?: string;
  amountCents?: number;
  currency?: string;
  rawResponse: Record<string, unknown>;
  error?: string;
}

/**
 * In-memory sandbox settlement registry (ONLY populated by backend sandbox-settle endpoint when BAKONG_MODE=sandbox).
 * Never reachable in live mode.
 */
const sandboxSettlements = new Map<string, BakongVerificationResult>();

export function recordSandboxSettlement(khqrMd5: string, result: BakongVerificationResult) {
  sandboxSettlements.set(khqrMd5, result);
}

/**
 * Modular Bakong verification adapter.
 * - Live mode: calls NBC Bakong Open API POST /v1/check_transaction_by_md5 with Bearer token.
 * - Sandbox mode: checks backend sandbox settlements.
 */
export async function verifyBakongTransactionByMd5(khqrMd5: string): Promise<BakongVerificationResult> {
  const cfg = getBakongConfig();

  if (cfg.mode === 'sandbox') {
    const settled = sandboxSettlements.get(khqrMd5);
    if (!settled) {
      return { paid: false, rawResponse: { mode: 'sandbox', responseCode: 1, responseMessage: 'Transaction not found yet' } };
    }
    return settled;
  }

  const token = process.env.BAKONG_API_TOKEN?.trim();
  if (!token) {
    return { paid: false, rawResponse: {}, error: 'BAKONG_API_TOKEN is not configured' };
  }

  const res = await fetch(`${cfg.apiBaseUrl}/v1/check_transaction_by_md5`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ md5: khqrMd5 }),
    signal: AbortSignal.timeout(10000),
  });

  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || json.responseCode !== 0 || !json.data || typeof json.data !== 'object') {
    return { paid: false, rawResponse: json };
  }

  const d = json.data as Record<string, unknown>;
  const rawAmount = Number(d.amount ?? 0);
  const currency = String(d.currency ?? 'USD').toUpperCase();
  const amountCents = currency === 'KHR' ? Math.round(rawAmount * 100) : Math.round(rawAmount * 100);

  return {
    paid: true,
    externalTxHash: String(d.hash ?? d.externalRef ?? `bk_${khqrMd5}`),
    fromAccountId: d.fromAccountId ? String(d.fromAccountId) : undefined,
    toAccountId: d.toAccountId ? String(d.toAccountId) : undefined,
    amountCents,
    currency,
    rawResponse: json,
  };
}
