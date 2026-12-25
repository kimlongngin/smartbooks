import { prisma } from './core';

/**
 * Whether the company charges VAT (GDT registration):
 *  - VAT     every sale charges VAT (default 10%), bills claim input VAT
 *  - NO_VAT  not VAT-registered: sales carry no VAT, VAT paid on bills is part of the cost
 *  - BOTH    each sale chooses "with VAT" (tax invoice) or "no VAT" (commercial invoice)
 */
export type TaxMode = 'VAT' | 'NO_VAT' | 'BOTH';
export const TAX_MODES: TaxMode[] = ['VAT', 'NO_VAT', 'BOTH'];
export const DEFAULT_VAT_RATE = 10;

export async function getTaxMode(companyId: string): Promise<TaxMode> {
  const s = await prisma.accountingSetting.findUnique({ where: { companyId }, select: { taxMode: true } });
  const m = (s?.taxMode ?? 'VAT') as TaxMode;
  return TAX_MODES.includes(m) ? m : 'VAT';
}

/** The VAT rate a new sale may carry: a company without VAT never charges it. */
export function saleVatRate(mode: TaxMode, requested: number | null | undefined): number {
  if (mode === 'NO_VAT') return 0;
  return Math.max(0, Number(requested ?? 0) || 0);
}

export async function resolveSaleVatRate(companyId: string, requested: number | null | undefined) {
  return saleVatRate(await getTaxMode(companyId), requested);
}
