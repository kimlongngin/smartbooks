import { prisma, HttpError } from './core';
import { matchCustomer, normalizeEmail, normalizePhone } from './crmEngine';
import { createVendor } from './procurementService';
import { previewOrCommitProductImport } from './scanPosService';
import { customerTypeCodes, profileList } from './lists';

/**
 * Add/Edit Multiple List Entries: a spreadsheet grid for customers, vendors and items. Rows are checked first
 * (preview: what will be created, updated or refused, row by row), then saved with the same rules as the normal
 * forms: customers are matched by phone/email so a person is not added twice, vendors get their code, items go
 * through the product import (SKU / barcode matching, short codes, accounts).
 */

export type BulkEntity = 'customers' | 'vendors' | 'items';
export interface RowResult {
  row: number;
  action: 'create' | 'update' | 'error' | 'skip';
  id?: string;
  name?: string;
  error?: string;
}
const text = (v: unknown, max = 300) => (v === null || v === undefined ? '' : String(v).trim().slice(0, max));
const num = (v: unknown) => {
  const s = text(v).replace(/[$,៛\s]/g, '');
  if (!s) return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
};

export async function bulkRows(companyId: string, entity: BulkEntity) {
  if (entity === 'customers') {
    const rows = await prisma.customer.findMany({
      where: { companyId, status: { not: 'MERGED' } },
      orderBy: { name: 'asc' },
      take: 2000,
      select: { id: true, name: true, nameKm: true, phone: true, email: true, address: true, customerType: true, creditTermsDays: true, creditLimit: true, notes: true },
    });
    return { rows, options: { customerType: (await profileList(companyId, 'CUSTOMER_TYPE')).filter((x) => x.active).map((x) => ({ code: x.code, name: x.name })), terms: (await profileList(companyId, 'PAYMENT_TERM')).filter((x) => x.active).map((x) => ({ days: x.days, name: x.name })) } };
  }
  if (entity === 'vendors') {
    const rows = await prisma.vendor.findMany({
      where: { companyId },
      orderBy: { companyName: 'asc' },
      take: 2000,
      select: { id: true, vendorCode: true, companyName: true, nameKm: true, contactPerson: true, phone: true, email: true, address: true, taxId: true, paymentTermsDays: true, vendorType: true, currency: true, notes: true },
    });
    return { rows, options: { vendorType: (await profileList(companyId, 'VENDOR_TYPE')).filter((x) => x.active).map((x) => ({ code: x.code, name: x.name })), terms: (await profileList(companyId, 'PAYMENT_TERM')).filter((x) => x.active).map((x) => ({ days: x.days, name: x.name })) } };
  }
  const items = await prisma.product.findMany({
    where: { companyId, status: { not: 'ARCHIVED' } },
    orderBy: { name: 'asc' },
    take: 3000,
    select: { id: true, sku: true, barcode: true, name: true, nameKm: true, sellingPrice: true, purchaseCost: true, unit: true, taxClass: true, supplierName: true, category: { select: { name: true } } },
  });
  return { rows: items.map(({ category, ...p }) => ({ ...p, category: category?.name ?? null })), options: { taxClass: ['STANDARD_10', 'EXEMPT', 'ZERO_RATED'] } };
}

async function saveCustomers(companyId: string, rows: Record<string, unknown>[], commit: boolean): Promise<RowResult[]> {
  const types = await customerTypeCodes(companyId);
  const existing = new Map((await prisma.customer.findMany({ where: { companyId }, select: { id: true, name: true } })).map((c) => [c.id, c]));
  const out: RowResult[] = [];
  for (const [i, r] of rows.entries()) {
    const id = text(r.id) || undefined;
    const name = text(r.name, 160);
    const res: RowResult = { row: i + 1, action: id ? 'update' : 'create', id, name };
    try {
      if (!name) throw new Error('Name is required');
      if (id && !existing.has(id)) throw new Error('This customer is not in this company');
      const customerType = text(r.customerType, 30).toUpperCase() || 'RETAIL';
      if (!types.includes(customerType)) throw new Error(`Customer type "${customerType}" is not in the Customer Type list`);
      const creditTermsDays = num(r.creditTermsDays);
      const creditLimit = num(r.creditLimit);
      if (Number.isNaN(creditTermsDays) || Number.isNaN(creditLimit)) throw new Error('Terms days and credit limit must be numbers');
      const phone = text(r.phone, 40) || null;
      const email = text(r.email, 160) || null;
      if (!id) {
        const dup = await matchCustomer(companyId, phone, email);
        if (dup) throw new Error(`Already a customer: ${dup.name} (same phone or email)`);
      }
      const data = {
        name,
        nameKm: text(r.nameKm, 160) || null,
        phone,
        phoneNormalized: normalizePhone(phone),
        email,
        emailNormalized: normalizeEmail(email),
        address: text(r.address, 500) || null,
        customerType,
        creditTermsDays: creditTermsDays ?? null,
        creditLimit: creditLimit ?? null,
        notes: text(r.notes, 1000) || null,
      };
      if (commit) {
        const saved = id ? await prisma.customer.update({ where: { id }, data }) : await prisma.customer.create({ data: { companyId, ...data } });
        res.id = saved.id;
      }
    } catch (e) {
      res.action = 'error';
      res.error = (e as Error).message;
    }
    out.push(res);
  }
  return out;
}

async function saveVendors(companyId: string, rows: Record<string, unknown>[], commit: boolean, actor: { id: string; name: string }): Promise<RowResult[]> {
  const types = (await profileList(companyId, 'VENDOR_TYPE')).filter((x) => x.active).map((x) => x.code);
  const existing = new Map((await prisma.vendor.findMany({ where: { companyId }, select: { id: true, vendorCode: true, companyName: true } })).map((v) => [v.id, v]));
  const names = new Set([...existing.values()].map((v) => v.companyName.trim().toLowerCase()));
  const out: RowResult[] = [];
  for (const [i, r] of rows.entries()) {
    const id = text(r.id) || undefined;
    const companyName = text(r.companyName, 200);
    const res: RowResult = { row: i + 1, action: id ? 'update' : 'create', id, name: companyName };
    try {
      if (!companyName) throw new Error('Vendor name is required');
      if (id && !existing.has(id)) throw new Error('This vendor is not in this company');
      if (!id && names.has(companyName.toLowerCase())) throw new Error(`Already a vendor: ${companyName}`);
      const vendorType = text(r.vendorType, 30).toUpperCase() || null;
      if (vendorType && !types.includes(vendorType)) throw new Error(`Vendor type "${vendorType}" is not in the Vendor Type list`);
      const terms = num(r.paymentTermsDays);
      if (Number.isNaN(terms) || (terms !== undefined && (terms < 0 || terms > 365))) throw new Error('Payment terms must be 0–365 days');
      const fields = {
        nameKm: text(r.nameKm, 200) || null,
        contactPerson: text(r.contactPerson, 160) || null,
        phone: text(r.phone, 40) || null,
        email: text(r.email, 160) || null,
        address: text(r.address, 500) || null,
        taxId: text(r.taxId, 60) || null,
        notes: text(r.notes, 1000) || null,
      };
      if (commit) {
        if (id) {
          await prisma.vendor.update({ where: { id }, data: { companyName, ...fields, vendorType, ...(terms !== undefined ? { paymentTermsDays: terms } : {}), ...(text(r.currency) ? { currency: text(r.currency, 3).toUpperCase() } : {}) } });
        } else {
          const v = await createVendor(companyId, { vendorCode: text(r.vendorCode, 30) || null, companyName, ...fields, paymentTermsDays: terms, currency: text(r.currency, 3).toUpperCase() || undefined }, { ...actor, isManager: false });
          await prisma.vendor.update({ where: { id: (v as { id: string }).id }, data: { vendorType } });
          res.id = (v as { id: string }).id;
          names.add(companyName.toLowerCase());
        }
      } else if (!id) names.add(companyName.toLowerCase());
    } catch (e) {
      res.action = 'error';
      res.error = (e as Error).message;
    }
    out.push(res);
  }
  return out;
}

/** Checks (commit = false) or saves the grid's rows. Items use the product import, which matches by SKU or barcode. */
export async function saveBulkRows(companyId: string, entity: BulkEntity, rows: Record<string, unknown>[], commit: boolean, actor: { id: string; name: string }) {
  if (rows.length > 1000) throw new HttpError(422, 'At most 1,000 rows at a time');
  if (entity === 'customers') return { results: await saveCustomers(companyId, rows, commit) };
  if (entity === 'vendors') return { results: await saveVendors(companyId, rows, commit, actor) };
  const mapping = { sku: 'sku', barcode: 'barcode', name: 'name', nameKm: 'nameKm', category: 'category', sellingPrice: 'sellingPrice', purchaseCost: 'purchaseCost', unit: 'unit', taxClass: 'taxClass', supplierName: 'supplierName' };
  const r = await previewOrCommitProductImport({ companyId, rows, mapping, commit });
  return { items: r };
}
