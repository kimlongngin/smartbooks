import { prisma } from './core';

/**
 * The automatic postings (sales, payments, VAT, payroll, stock, tuition, bills) are written against built-in
 * account codes. A company that keeps its own chart of accounts maps each built-in code to its own:
 * { "1200": "11010", "4100": "49020", ... }. postJournalEntry applies the map, and balance readers count both
 * the built-in account (older entries) and the mapped one (newer entries).
 */

export const BUILTIN_ACCOUNTS: { code: string; role: string; roleKm: string }[] = [
  { code: '1010', role: 'Cash received / paid in cash', roleKm: 'សាច់ប្រាក់' },
  { code: '1020', role: 'Bank, KHQR and transfers', roleKm: 'ធនាគារ' },
  { code: '1030', role: 'Bakong KHQR clearing', roleKm: 'ទូទាត់ KHQR' },
  { code: '1200', role: 'Customers owe us (receivables)', roleKm: 'គណនីត្រូវទទួល' },
  { code: '1300', role: 'Stock value (products without their own account)', roleKm: 'ស្តុកទំនិញ' },
  { code: '1400', role: 'VAT on purchases (input VAT)', roleKm: 'អាករធាតុចូល' },
  { code: '1500', role: 'Prepaid expenses', roleKm: 'ចំណាយបង់មុន' },
  { code: '1600', role: 'Property & equipment', roleKm: 'ទ្រព្យអចលនវត្ថុ' },
  { code: '1690', role: 'Accumulated depreciation', roleKm: 'រំលោះបង្គរ' },
  { code: '2100', role: 'We owe suppliers (payables)', roleKm: 'គណនីត្រូវបង់' },
  { code: '2150', role: 'Goods received, bill not yet entered', roleKm: 'ទំនិញបានទទួល មិនទាន់មានវិក្កយបត្រ' },
  { code: '2200', role: 'VAT on sales (output VAT)', roleKm: 'អាករធាតុចេញ' },
  { code: '2300', role: 'Tuition received in advance', roleKm: 'ចំណូលទទួលមុន' },
  { code: '2400', role: 'Salaries & accrued expenses payable', roleKm: 'ប្រាក់ខែត្រូវបង់' },
  { code: '2410', role: 'Tax on salary payable', roleKm: 'ពន្ធលើប្រាក់បៀវត្សត្រូវបង់' },
  { code: '2420', role: 'NSSF payable', roleKm: 'ប.ស.ស. ត្រូវបង់' },
  { code: '3100', role: "Owner's capital / opening stock", roleKm: 'ដើមទុន' },
  { code: '3200', role: 'Retained earnings', roleKm: 'ប្រាក់ចំណេញរក្សាទុក' },
  { code: '4100', role: 'Sales (products without their own account)', roleKm: 'ចំណូលលក់' },
  { code: '4200', role: 'Tuition / service income', roleKm: 'ចំណូលសេវា' },
  { code: '4300', role: 'Other income (e.g. stock found in a count)', roleKm: 'ចំណូលផ្សេងៗ' },
  { code: '5100', role: 'Cost of goods sold (products without their own account)', roleKm: 'ថ្លៃដើមទំនិញលក់' },
  { code: '6100', role: 'Salaries & wages', roleKm: 'ប្រាក់បៀវត្ស' },
  { code: '6110', role: 'Employer NSSF', roleKm: 'ប.ស.ស. និយោជក' },
  { code: '6200', role: 'Rent & utilities', roleKm: 'ថ្លៃជួល និងទឹកភ្លើង' },
  { code: '6300', role: 'Marketing & ads', roleKm: 'ផ្សព្វផ្សាយ' },
  { code: '6400', role: 'Office & other expenses, stock damage', roleKm: 'ចំណាយផ្សេងៗ' },
  { code: '6850', role: 'Depreciation expense', roleKm: 'ចំណាយរំលោះ' },
  { code: '4930', role: 'Gain on selling a fixed asset', roleKm: 'ចំណេញពីការលក់ទ្រព្យសកម្មថេរ' },
  { code: '6840', role: 'Loss on selling a fixed asset', roleKm: 'ខាតពីការលក់ទ្រព្យសកម្មថេរ' },
];

export type AccountMap = Record<string, string>;

export async function getAccountMap(companyId: string): Promise<AccountMap> {
  const s = await prisma.accountingSetting.findUnique({ where: { companyId }, select: { accountMap: true } });
  const m = s?.accountMap;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return {};
  const out: AccountMap = {};
  for (const [k, v] of Object.entries(m as Record<string, unknown>)) if (typeof v === 'string' && v.trim() && v !== k) out[k] = v.trim();
  return out;
}

/** The built-in account plus the company's own one, for balance readers (old entries stay on the built-in code). */
export function codesFor(map: AccountMap, builtIn: string): string[] {
  return map[builtIn] ? [builtIn, map[builtIn]] : [builtIn];
}

/** Sum the balances of these codes in trial-balance rows. */
export function balanceOf(rows: { code: string; balance: number }[], codes: string[]): number {
  return Math.round(rows.filter((r) => codes.includes(r.code)).reduce((s, r) => s + (r.balance ?? 0), 0) * 100) / 100;
}
