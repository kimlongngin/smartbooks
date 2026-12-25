import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import type { Prisma as P } from '@dataflow/database';
import { config } from '../config';
import { prisma, businessPool, HttpError } from './core';
import { COMPANY_ASSETS_DIR } from './payLinks';

const __dir = dirname(fileURLToPath(import.meta.url));
const FONTS_DIR = resolve(__dir, '..', '..', 'assets', 'fonts');

export function resolveKhmerFonts(): { regular: string | null; bold: string | null } {
  const candidatesReg = [
    join(FONTS_DIR, 'Kantumruy-Regular.ttf'),
    '/System/Library/Fonts/Supplemental/Khmer Sangam MN.ttf',
  ];
  const candidatesBold = [
    join(FONTS_DIR, 'Kantumruy-Bold.ttf'),
    join(FONTS_DIR, 'Kantumruy-Regular.ttf'),
    '/System/Library/Fonts/Supplemental/Khmer Sangam MN.ttf',
  ];
  const regular = candidatesReg.find((p) => existsSync(p)) ?? null;
  const bold = candidatesBold.find((p) => existsSync(p)) ?? regular;
  return { regular, bold };
}

export type DocBlockType =
  | 'HEADER'
  | 'IMAGE'
  | 'TEXT'
  | 'KEY_VALUE_GRID'
  | 'ITEMS_TABLE'
  | 'TOTALS_BOX'
  | 'QR_CODE'
  | 'BARCODE'
  | 'SIGNATURE_ROW'
  | 'DIVIDER'
  | 'FOOTER';

export interface DocBlock {
  id: string;
  type: DocBlockType;
  title?: string;
  content?: string;
  align?: 'left' | 'center' | 'right';
  fontSize?: number;
  color?: string;
  bold?: boolean;
  imageUrl?: string | null;
  logoSize?: number;
  logoPosition?: 'left' | 'right' | 'top';
  showLogo?: boolean;
  fields?: { label: string; value: string }[];
  columns?: { key: string; label: string; align?: 'left' | 'right' }[];
  qrValue?: string;
  signatures?: string[];
}

export interface DocLayout {
  marginMm: number;
  fontFamily: string;
  accentColor: string;
  showPageNumbers: boolean;
  logoUrl?: string | null;
  blocks: DocBlock[];
}

export const PAPER_SIZES_PT: Record<string, [number, number]> = {
  A4: [595.28, 841.89],
  A5: [419.53, 595.28],
  LETTER: [612, 792],
  THERMAL_80MM: [226.77, 680],
  THERMAL_58MM: [164.41, 600],
};

/** Strips any unsafe HTML/script tags from template text fields. */
export function sanitizeText(input: unknown): string {
  if (input === null || input === undefined) return '';
  return String(input)
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, '')
    .trim();
}

function sanitizeImageRef(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const s = raw.trim();
  if (!s || s.length > 350_000) return undefined;
  if (/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(s)) return s;
  if (/^(\/api\/v1\/public\/|https?:\/\/)/i.test(s)) return s.slice(0, 500);
  return undefined;
}

export function sanitizeLayout(raw: unknown): DocLayout {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Partial<DocLayout>;
  const blocks: DocBlock[] = Array.isArray(obj.blocks)
    ? obj.blocks.slice(0, 40).map((b, idx) => ({
        id: sanitizeText(b?.id) || `blk_${idx + 1}`,
        type: b?.type || 'TEXT',
        title: b?.title ? sanitizeText(b.title) : undefined,
        content: b?.content ? sanitizeText(b.content) : undefined,
        align: b?.align === 'center' || b?.align === 'right' ? b.align : 'left',
        fontSize: typeof b?.fontSize === 'number' ? Math.max(7, Math.min(36, b.fontSize)) : undefined,
        color: typeof b?.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(b.color) ? b.color : undefined,
        bold: Boolean(b?.bold),
        imageUrl: sanitizeImageRef(b?.imageUrl),
        logoSize: typeof b?.logoSize === 'number' ? Math.max(24, Math.min(160, b.logoSize)) : undefined,
        logoPosition: b?.logoPosition === 'right' || b?.logoPosition === 'top' ? b.logoPosition : b?.logoPosition === 'left' ? 'left' : undefined,
        showLogo: b?.showLogo === undefined ? undefined : Boolean(b.showLogo),
        fields: Array.isArray(b?.fields)
          ? b.fields.slice(0, 20).map((f) => ({ label: sanitizeText(f?.label), value: sanitizeText(f?.value) }))
          : undefined,
        columns: Array.isArray(b?.columns)
          ? b.columns.slice(0, 10).map((c) => ({
              key: sanitizeText(c?.key),
              label: sanitizeText(c?.label),
              align: c?.align === 'right' ? 'right' : 'left',
            }))
          : undefined,
        qrValue: b?.qrValue ? sanitizeText(b.qrValue) : undefined,
        signatures: Array.isArray(b?.signatures) ? b.signatures.slice(0, 4).map((s) => sanitizeText(s)) : undefined,
      }))
    : [];

  return {
    marginMm: typeof obj.marginMm === 'number' ? Math.max(4, Math.min(40, obj.marginMm)) : 14,
    fontFamily: sanitizeText(obj.fontFamily) || 'Kantumruy Pro, Inter, sans-serif',
    accentColor: typeof obj.accentColor === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(obj.accentColor) ? obj.accentColor : '#4F46E5',
    showPageNumbers: obj.showPageNumbers !== false,
    logoUrl: sanitizeImageRef(obj.logoUrl) ?? null,
    blocks,
  };
}

/** Safely resolves {{path.to.field}} placeholders from nested JSON data without eval. */
export function resolveTemplateString(template: string, data: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, path: string) => {
    const parts = path.split('.');
    let cur: unknown = data;
    for (const p of parts) {
      if (cur && typeof cur === 'object' && p in (cur as Record<string, unknown>)) {
        cur = (cur as Record<string, unknown>)[p];
      } else {
        return '';
      }
    }
    if (cur === null || cur === undefined) return '';
    return String(cur);
  });
}

/** Concurrency-safe atomic sequence number generator using PostgreSQL ON CONFLICT DO UPDATE RETURNING. */
export async function nextDocumentNumber(companyId: string, docType: string, customPrefix?: string): Promise<string> {
  const now = new Date();
  const periodKey = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const defaultPrefixes: Record<string, string> = {
    INVOICE: 'INV',
    QUOTATION: 'QT',
    POS_RECEIPT: 'RCP',
    SCHOOL_REGISTRATION: 'REG',
    TUITION_RECEIPT: 'TUI',
    SMART_FORM_REPORT: 'FRM',
    DASHBOARD_REPORT: 'RPT',
    CERTIFICATE: 'CRT',
    CUSTOM: 'DOC',
  };
  const prefix = (customPrefix || defaultPrefixes[docType] || 'DOC').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'DOC';

  const res = await businessPool.query(
    `INSERT INTO "app"."document_number_sequences" ("id", "company_id", "doc_type", "period_key", "prefix", "last_number", "updated_at")
     VALUES ($1::uuid, $2::uuid, $3, $4, $5, 1, NOW())
     ON CONFLICT ("company_id", "doc_type", "period_key")
     DO UPDATE SET "last_number" = "app"."document_number_sequences"."last_number" + 1, "updated_at" = NOW()
     RETURNING "last_number", "prefix"`,
    [randomUUID(), companyId, docType, periodKey, prefix],
  );
  const seq = Number(res.rows[0]?.last_number ?? 1);
  const pfx = String(res.rows[0]?.prefix ?? prefix);
  return `${pfx}-${periodKey}-${String(seq).padStart(4, '0')}`;
}

export const SYSTEM_PRESETS: {
  name: string;
  nameKm: string;
  description: string;
  docType: string;
  category: string;
  paperSize: string;
  orientation: string;
  language: string;
  layout: DocLayout;
}[] = [
  {
    name: 'Cambodia Sales Invoice (A4 Bilingual)',
    nameKm: 'វិក្កយបត្រលក់ (A4 ខ្មែរ-អង់គ្លេស)',
    description: 'Professional A4 tax invoice with VAT 10%, USD/KHR dual currency, line items, and QR verification.',
    docType: 'INVOICE',
    category: 'Sales',
    paperSize: 'A4',
    orientation: 'PORTRAIT',
    language: 'bilingual',
    layout: {
      marginMm: 14,
      fontFamily: 'Kantumruy Pro, Inter, sans-serif',
      accentColor: '#4F46E5',
      showPageNumbers: true,
      blocks: [
        { id: 'b1', type: 'HEADER', title: 'TAX INVOICE / វិក្កយបត្រអាករ', content: '{{company.name}} · TIN: {{company.tin}}' },
        {
          id: 'b2',
          type: 'KEY_VALUE_GRID',
          title: 'Invoice & Customer Details',
          fields: [
            { label: 'Invoice No / លេខវិក្កយបត្រ', value: '{{invoice.number}}' },
            { label: 'Date / កាលបរិច្ឆេទ', value: '{{invoice.date}}' },
            { label: 'Customer / អតិថិជន', value: '{{customer.name}}' },
            { label: 'Phone / ទូរស័ព្ទ', value: '{{customer.phone}}' },
            { label: 'Address / អាសយដ្ឋាន', value: '{{customer.address}}' },
            { label: 'Due Date / ថ្ងៃផុតកំណត់', value: '{{invoice.due_date}}' },
          ],
        },
        {
          id: 'b3',
          type: 'ITEMS_TABLE',
          title: 'Line Items / បញ្ជីទំនិញ និងសេវាកម្ម',
          columns: [
            { key: 'name', label: 'Description / បរិយាយ', align: 'left' },
            { key: 'quantity', label: 'Qty / ចំនួន', align: 'right' },
            { key: 'unit_price', label: 'Unit Price / តម្លៃរាយ', align: 'right' },
            { key: 'total', label: 'Amount / សរុប', align: 'right' },
          ],
        },
        { id: 'b4', type: 'TOTALS_BOX', title: 'Summary / សរុបទឹកប្រាក់' },
        { id: 'b5', type: 'QR_CODE', title: 'Verify / Payment QR', qrValue: '{{invoice.number}}|{{invoice.total}}|{{company.name}}' },
        { id: 'b6', type: 'SIGNATURE_ROW', signatures: ['Prepared By / អ្នករៀបចំ', 'Customer Signature / ហត្ថលេខាអតិថិជន'] },
        { id: 'b7', type: 'FOOTER', content: 'Thank you for your business · សូមអរគុណសម្រាប់ការគាំទ្រ', align: 'center' },
      ],
    },
  },
  {
    name: 'Retail POS Thermal Receipt (80mm)',
    nameKm: 'វិក្កយបត្របង់ប្រាក់ POS (80mm)',
    description: '80mm thermal POS receipt with cashier, items, discount, VAT, amount received, change, and QR code.',
    docType: 'POS_RECEIPT',
    category: 'Retail POS',
    paperSize: 'THERMAL_80MM',
    orientation: 'PORTRAIT',
    language: 'bilingual',
    layout: {
      marginMm: 5,
      fontFamily: 'Kantumruy Pro, Inter, sans-serif',
      accentColor: '#0F172A',
      showPageNumbers: false,
      blocks: [
        { id: 'r1', type: 'HEADER', title: '{{company.name}}', content: 'Branch: {{receipt.branch}} · Tel: {{company.phone}}', align: 'center' },
        { id: 'r2', type: 'DIVIDER' },
        {
          id: 'r3',
          type: 'KEY_VALUE_GRID',
          fields: [
            { label: 'Receipt #', value: '{{invoice.number}}' },
            { label: 'Date/Time', value: '{{invoice.date}}' },
            { label: 'Cashier', value: '{{receipt.cashier}}' },
            { label: 'Payment', value: '{{payment.method}}' },
          ],
        },
        {
          id: 'r4',
          type: 'ITEMS_TABLE',
          columns: [
            { key: 'name', label: 'Item', align: 'left' },
            { key: 'quantity', label: 'Qty', align: 'right' },
            { key: 'total', label: 'Total', align: 'right' },
          ],
        },
        { id: 'r5', type: 'TOTALS_BOX' },
        { id: 'r6', type: 'QR_CODE', title: 'Receipt Verification', qrValue: '{{invoice.number}}|PAID|{{invoice.total}}' },
        { id: 'r7', type: 'FOOTER', content: 'Thank you! Please come again · សូមអរគុណ!', align: 'center' },
      ],
    },
  },
  {
    name: 'Compact Thermal Receipt (58mm)',
    nameKm: 'វិក្កយបត្រខ្នាតតូច (58mm)',
    description: 'Compact 58mm thermal printer layout for cafes, mini-marts, and mobile POS printers.',
    docType: 'POS_RECEIPT',
    category: 'Retail POS',
    paperSize: 'THERMAL_58MM',
    orientation: 'PORTRAIT',
    language: 'en',
    layout: {
      marginMm: 4,
      fontFamily: 'Inter, sans-serif',
      accentColor: '#0F172A',
      showPageNumbers: false,
      blocks: [
        { id: 'c1', type: 'HEADER', title: '{{company.name}}', content: 'RCP {{invoice.number}} · {{invoice.date}}', align: 'center' },
        {
          id: 'c2',
          type: 'ITEMS_TABLE',
          columns: [
            { key: 'name', label: 'Item', align: 'left' },
            { key: 'quantity', label: 'Q', align: 'right' },
            { key: 'total', label: 'Amt', align: 'right' },
          ],
        },
        { id: 'c3', type: 'TOTALS_BOX' },
        { id: 'c4', type: 'FOOTER', content: 'Paid via {{payment.method}} · Thank you!', align: 'center' },
      ],
    },
  },
  {
    name: 'School Student Registration Form (A4)',
    nameKm: 'ទម្រង់ចុះឈ្មោះសិស្ស (A4)',
    description: 'Official bilingual student registration & admission form with guardian details and approval signatures.',
    docType: 'SCHOOL_REGISTRATION',
    category: 'Education',
    paperSize: 'A4',
    orientation: 'PORTRAIT',
    language: 'bilingual',
    layout: {
      marginMm: 14,
      fontFamily: 'Kantumruy Pro, Inter, sans-serif',
      accentColor: '#059669',
      showPageNumbers: true,
      blocks: [
        { id: 's1', type: 'HEADER', title: 'STUDENT REGISTRATION / ពាក្យសុំចុះឈ្មោះសិស្ស', content: '{{company.name}} · Academic Admission Office' },
        {
          id: 's2',
          type: 'KEY_VALUE_GRID',
          title: 'Student Information / ព័ត៌មានសិស្ស',
          fields: [
            { label: 'Registration No / លេខចុះឈ្មោះ', value: '{{invoice.number}}' },
            { label: 'Student ID / អត្តលេខសិស្ស', value: '{{student.id}}' },
            { label: 'Full Name / ឈ្មោះពេញ', value: '{{student.name}}' },
            { label: 'Grade / ថ្នាក់', value: '{{student.grade}}' },
            { label: 'Registration Date / ថ្ងៃចុះឈ្មោះ', value: '{{student.registration_date}}' },
            { label: 'Guardian / អាណាព្យាបាល', value: '{{student.guardian}}' },
          ],
        },
        {
          id: 's3',
          type: 'ITEMS_TABLE',
          title: 'Registration & Tuition Fees / តម្លៃសិក្សា',
          columns: [
            { key: 'name', label: 'Fee Item / បរិយាយ', align: 'left' },
            { key: 'quantity', label: 'Term', align: 'right' },
            { key: 'total', label: 'Amount', align: 'right' },
          ],
        },
        { id: 's4', type: 'TOTALS_BOX', title: 'Total Fee Summary' },
        { id: 's5', type: 'QR_CODE', title: 'Student ID Verification', qrValue: 'STUDENT|{{student.id}}|{{student.name}}|{{student.grade}}' },
        { id: 's6', type: 'SIGNATURE_ROW', signatures: ['Parent / Guardian', 'Registrar / ការិយាល័យសិក្សា', 'Principal / នាយកសាលា'] },
      ],
    },
  },
  {
    name: 'Tuition Payment Receipt (A5 Bilingual)',
    nameKm: 'បង្កាន់ដៃបង់ថ្លៃសិក្សា (A5)',
    description: 'Compact A5 official tuition receipt issued only after tuition payment is recorded or verified.',
    docType: 'TUITION_RECEIPT',
    category: 'Education',
    paperSize: 'A5',
    orientation: 'PORTRAIT',
    language: 'bilingual',
    layout: {
      marginMm: 10,
      fontFamily: 'Kantumruy Pro, Inter, sans-serif',
      accentColor: '#0284C7',
      showPageNumbers: false,
      blocks: [
        { id: 't1', type: 'HEADER', title: 'TUITION RECEIPT / បង្កាន់ដៃបង់ថ្លៃសិក្សា', content: '{{company.name}}' },
        {
          id: 't2',
          type: 'KEY_VALUE_GRID',
          fields: [
            { label: 'Receipt No', value: '{{invoice.number}}' },
            { label: 'Date', value: '{{invoice.date}}' },
            { label: 'Student Name', value: '{{student.name}}' },
            { label: 'Student ID / Grade', value: '{{student.id}} · {{student.grade}}' },
            { label: 'Payment Method', value: '{{payment.method}}' },
            { label: 'Reference', value: '{{payment.reference}}' },
          ],
        },
        {
          id: 't3',
          type: 'ITEMS_TABLE',
          columns: [
            { key: 'name', label: 'Tuition Item', align: 'left' },
            { key: 'total', label: 'Paid', align: 'right' },
          ],
        },
        { id: 't4', type: 'TOTALS_BOX' },
        { id: 't5', type: 'SIGNATURE_ROW', signatures: ['Cashier / បេឡាធិការ', 'Payer / អ្នកបង់ប្រាក់'] },
      ],
    },
  },
  {
    name: 'Executive BI Dashboard Report (A4 Landscape)',
    nameKm: 'របាយការណ៍ផ្ទាំងវិភាគ (A4 ផ្តេក)',
    description: 'Multi-section printable BI report with company branding, reporting period, KPIs, and summary table.',
    docType: 'DASHBOARD_REPORT',
    category: 'Analytics',
    paperSize: 'A4',
    orientation: 'LANDSCAPE',
    language: 'bilingual',
    layout: {
      marginMm: 12,
      fontFamily: 'Kantumruy Pro, Inter, sans-serif',
      accentColor: '#4F46E5',
      showPageNumbers: true,
      blocks: [
        { id: 'd1', type: 'HEADER', title: '{{report.title}}', content: '{{company.name}} · Period: {{report.period}} · Generated {{invoice.date}}' },
        {
          id: 'd2',
          type: 'KEY_VALUE_GRID',
          title: 'Key Performance Indicators',
          fields: [
            { label: 'Dashboard', value: '{{report.title}}' },
            { label: 'Dataset', value: '{{report.dataset}}' },
            { label: 'Rows Analyzed', value: '{{report.rows}}' },
            { label: 'Generated By', value: '{{report.author}}' },
          ],
        },
        {
          id: 'd3',
          type: 'ITEMS_TABLE',
          title: 'Metric Summary',
          columns: [
            { key: 'name', label: 'KPI / Metric', align: 'left' },
            { key: 'unit_price', label: 'Value', align: 'right' },
            { key: 'total', label: 'Status / Period', align: 'right' },
          ],
        },
        { id: 'd4', type: 'FOOTER', content: 'Generated by AutoBooks Document Studio · Confidential Business Report', align: 'center' },
      ],
    },
  },
  {
    name: 'Standard Bilingual Quotation (A4)',
    nameKm: 'សម្រង់តម្លៃស្តង់ដារ (A4)',
    description: 'Clean bilingual Khmer/English A4 quotation with validity date, itemized pricing, USD/KHR total, and dual approval signatures.',
    docType: 'QUOTATION',
    category: 'Sales & Quotation',
    paperSize: 'A4',
    orientation: 'PORTRAIT',
    language: 'bilingual',
    layout: {
      marginMm: 14,
      fontFamily: 'Kantumruy Pro, Inter, sans-serif',
      accentColor: '#4F46E5',
      showPageNumbers: true,
      blocks: [
        { id: 'q1', type: 'HEADER', title: 'QUOTATION / សម្រង់តម្លៃ', content: '{{company.name}} · Tel: {{company.phone}} · TIN: {{company.tin}}' },
        {
          id: 'q2',
          type: 'KEY_VALUE_GRID',
          title: 'Quotation & Customer Details / ព័ត៌មានសម្រង់តម្លៃ និងអតិថិជន',
          fields: [
            { label: 'Quotation No / លេខសម្រង់តម្លៃ', value: '{{invoice.number}}' },
            { label: 'Date / កាលបរិច្ឆេទ', value: '{{invoice.date}}' },
            { label: 'Customer / អតិថិជន', value: '{{customer.name}}' },
            { label: 'Phone / ទូរស័ព្ទ', value: '{{customer.phone}}' },
            { label: 'Address / អាសយដ្ឋាន', value: '{{customer.address}}' },
            { label: 'Valid Until / សុពលភាពដល់', value: '{{invoice.due_date}}' },
          ],
        },
        {
          id: 'q3',
          type: 'ITEMS_TABLE',
          title: 'Quoted Items / បញ្ជីទំនិញ និងសេវាកម្ម',
          columns: [
            { key: 'name', label: 'Description / បរិយាយ', align: 'left' },
            { key: 'quantity', label: 'Qty / ចំនួន', align: 'right' },
            { key: 'unit_price', label: 'Unit Price / តម្លៃរាយ', align: 'right' },
            { key: 'total', label: 'Amount / សរុប', align: 'right' },
          ],
        },
        { id: 'q4', type: 'TOTALS_BOX', title: 'Summary / សរុបទឹកប្រាក់' },
        { id: 'q5', type: 'TEXT', content: 'Terms: Prices are valid until the date shown above. Please confirm to proceed with order fulfillment.' },
        { id: 'q6', type: 'SIGNATURE_ROW', signatures: ['Prepared By / អ្នករៀបចំ', 'Accepted By / អ្នកយល់ព្រម'] },
        { id: 'q7', type: 'FOOTER', content: 'Thank you for your business · សូមអរគុណសម្រាប់ការគាំទ្រ', align: 'center' },
      ],
    },
  },
  {
    name: 'Executive Corporate Proposal Quote (A4)',
    nameKm: 'សម្រង់តម្លៃសាជីវកម្ម (A4)',
    description: 'Formal corporate B2B quotation with dark navy header, project scope section, payment schedule, and executive sign-off.',
    docType: 'QUOTATION',
    category: 'Sales & Quotation',
    paperSize: 'A4',
    orientation: 'PORTRAIT',
    language: 'bilingual',
    layout: {
      marginMm: 14,
      fontFamily: 'Kantumruy Pro, Inter, sans-serif',
      accentColor: '#1E293B',
      showPageNumbers: true,
      blocks: [
        { id: 'qc1', type: 'HEADER', title: 'COMMERCIAL PROPOSAL & QUOTATION', content: '{{company.name}} · {{company.address}} · {{company.phone}}' },
        {
          id: 'qc2',
          type: 'KEY_VALUE_GRID',
          title: 'Proposal Reference',
          fields: [
            { label: 'Proposal #', value: '{{invoice.number}}' },
            { label: 'Issue Date', value: '{{invoice.date}}' },
            { label: 'Prepared For', value: '{{customer.name}}' },
            { label: 'Valid Until', value: '{{invoice.due_date}}' },
          ],
        },
        { id: 'qc3', type: 'TEXT', content: 'We are pleased to submit this commercial quotation for your review. All pricing includes standard support and delivery coordination.' },
        {
          id: 'qc4',
          type: 'ITEMS_TABLE',
          title: 'Deliverables & Pricing',
          columns: [
            { key: 'name', label: 'Deliverable / Item', align: 'left' },
            { key: 'quantity', label: 'Qty', align: 'right' },
            { key: 'unit_price', label: 'Unit Rate', align: 'right' },
            { key: 'total', label: 'Line Total', align: 'right' },
          ],
        },
        { id: 'qc5', type: 'TOTALS_BOX', title: 'Commercial Summary' },
        { id: 'qc6', type: 'TEXT', content: 'Payment Terms: 50% deposit upon confirmation, 50% upon delivery. Bank / KHQR details provided on invoice.' },
        { id: 'qc7', type: 'SIGNATURE_ROW', signatures: ['Authorized Representative', 'Client Approval & Stamp'] },
        { id: 'qc8', type: 'FOOTER', content: '{{company.name}} · Confidential Commercial Proposal', align: 'center' },
      ],
    },
  },
  {
    name: 'Retail & Wholesale Product Quote (A4)',
    nameKm: 'សម្រង់តម្លៃលក់រាយ និងបោះដុំ (A4)',
    description: 'Emerald-accent product price quote tailored for wholesale & retail shops with stock lead time and delivery terms.',
    docType: 'QUOTATION',
    category: 'Sales & Quotation',
    paperSize: 'A4',
    orientation: 'PORTRAIT',
    language: 'bilingual',
    layout: {
      marginMm: 14,
      fontFamily: 'Kantumruy Pro, Inter, sans-serif',
      accentColor: '#059669',
      showPageNumbers: true,
      blocks: [
        { id: 'qw1', type: 'HEADER', title: 'WHOLESALE PRICE QUOTE / តារាងតម្លៃបោះដុំ', content: '{{company.name}} · Tel: {{company.phone}}' },
        {
          id: 'qw2',
          type: 'KEY_VALUE_GRID',
          title: 'Buyer & Quote Info',
          fields: [
            { label: 'Quote # / លេខកូដ', value: '{{invoice.number}}' },
            { label: 'Date / ថ្ងៃទី', value: '{{invoice.date}}' },
            { label: 'Buyer / អតិថិជន', value: '{{customer.name}}' },
            { label: 'Phone / ទូរស័ព្ទ', value: '{{customer.phone}}' },
          ],
        },
        {
          id: 'qw3',
          type: 'ITEMS_TABLE',
          title: 'Products & Pricing / ផលិតផល និងតម្លៃ',
          columns: [
            { key: 'name', label: 'Product / ផលិតផល', align: 'left' },
            { key: 'quantity', label: 'Qty / ចំនួន', align: 'right' },
            { key: 'unit_price', label: 'Price / តម្លៃ', align: 'right' },
            { key: 'total', label: 'Subtotal / សរុប', align: 'right' },
          ],
        },
        { id: 'qw4', type: 'TOTALS_BOX', title: 'Grand Total / សរុបរួម' },
        { id: 'qw5', type: 'TEXT', content: 'Delivery: 1–2 business days within Phnom Penh. Provinces via Virak Buntham / J&T Express.' },
        { id: 'qw6', type: 'SIGNATURE_ROW', signatures: ['Sales Team / ផ្នែកលក់', 'Customer / អតិថិជន'] },
        { id: 'qw7', type: 'FOOTER', content: 'Thank you for shopping with {{company.name}} · សូមអរគុណ!', align: 'center' },
      ],
    },
  },
  {
    name: 'Service & Project Estimate (A4)',
    nameKm: 'ការប៉ាន់ស្មានសេវាកម្ម និងគម្រោង (A4)',
    description: 'Teal-accent estimate template for agencies, contractors, and service SMEs with milestone terms.',
    docType: 'QUOTATION',
    category: 'Sales & Quotation',
    paperSize: 'A4',
    orientation: 'PORTRAIT',
    language: 'bilingual',
    layout: {
      marginMm: 14,
      fontFamily: 'Kantumruy Pro, Inter, sans-serif',
      accentColor: '#0D9488',
      showPageNumbers: true,
      blocks: [
        { id: 'qs1', type: 'HEADER', title: 'SERVICE ESTIMATE / ការប៉ាន់ស្មានសេវាកម្ម', content: '{{company.name}} · {{company.phone}}' },
        {
          id: 'qs2',
          type: 'KEY_VALUE_GRID',
          fields: [
            { label: 'Estimate #', value: '{{invoice.number}}' },
            { label: 'Client', value: '{{customer.name}}' },
            { label: 'Issued On', value: '{{invoice.date}}' },
            { label: 'Valid Until', value: '{{invoice.due_date}}' },
          ],
        },
        {
          id: 'qs3',
          type: 'ITEMS_TABLE',
          title: 'Service Breakdown',
          columns: [
            { key: 'name', label: 'Service Scope', align: 'left' },
            { key: 'quantity', label: 'Units/Hrs', align: 'right' },
            { key: 'unit_price', label: 'Rate', align: 'right' },
            { key: 'total', label: 'Amount', align: 'right' },
          ],
        },
        { id: 'qs4', type: 'TOTALS_BOX' },
        { id: 'qs5', type: 'TEXT', content: 'Milestones: 50% upfront to begin work · 50% upon final handover and sign-off.' },
        { id: 'qs6', type: 'SIGNATURE_ROW', signatures: ['Project Lead', 'Client Acceptance'] },
        { id: 'qs7', type: 'FOOTER', content: 'Estimate prepared by {{company.name}}', align: 'center' },
      ],
    },
  },
  {
    name: 'Quick Chat Quotation (A5 Compact)',
    nameKm: 'សម្រង់តម្លៃសង្ខេប (A5)',
    description: 'Compact half-page A5 quotation designed for fast sending in Messenger, Telegram, and WhatsApp.',
    docType: 'QUOTATION',
    category: 'Sales & Quotation',
    paperSize: 'A5',
    orientation: 'PORTRAIT',
    language: 'bilingual',
    layout: {
      marginMm: 10,
      fontFamily: 'Kantumruy Pro, Inter, sans-serif',
      accentColor: '#4F46E5',
      showPageNumbers: false,
      blocks: [
        { id: 'qa1', type: 'HEADER', title: 'QUICK QUOTE / សម្រង់តម្លៃ', content: '{{company.name}} · {{company.phone}}', align: 'center' },
        {
          id: 'qa2',
          type: 'KEY_VALUE_GRID',
          fields: [
            { label: 'Quote #', value: '{{invoice.number}}' },
            { label: 'Customer', value: '{{customer.name}}' },
            { label: 'Date', value: '{{invoice.date}}' },
            { label: 'Valid Until', value: '{{invoice.due_date}}' },
          ],
        },
        {
          id: 'qa3',
          type: 'ITEMS_TABLE',
          columns: [
            { key: 'name', label: 'Item', align: 'left' },
            { key: 'quantity', label: 'Qty', align: 'right' },
            { key: 'total', label: 'Total', align: 'right' },
          ],
        },
        { id: 'qa4', type: 'TOTALS_BOX' },
        { id: 'qa5', type: 'FOOTER', content: 'Reply in chat to confirm your order · សូមអរគុណ!', align: 'center' },
      ],
    },
  },
];

/** Lazily ensures a workspace has default Document Studio presets & settings (including new Quotation presets). */
export async function ensureWorkspaceDocumentPresets(companyId: string, createdById?: string) {
  const [existing, setting] = await Promise.all([
    prisma.documentTemplate.findMany({ where: { companyId }, select: { name: true, docType: true } }),
    prisma.documentStudioSetting.findUnique({ where: { companyId } }),
  ]);

  if (!setting) {
    await prisma.documentStudioSetting.create({ data: { companyId } }).catch(() => {});
  }

  const existingNames = new Set(existing.map((e) => e.name));
  const hasQuotation = existing.some((e) => e.docType === 'QUOTATION');
  const toSeed =
    existing.length === 0
      ? SYSTEM_PRESETS
      : !hasQuotation
        ? SYSTEM_PRESETS.filter((p) => p.docType === 'QUOTATION' && !existingNames.has(p.name))
        : [];

  for (const p of toSeed) {
    await prisma.documentTemplate
      .create({
        data: {
          companyId,
          createdById: createdById ?? null,
          name: p.name,
          nameKm: p.nameKm,
          description: p.description,
          docType: p.docType,
          category: p.category,
          paperSize: p.paperSize,
          orientation: p.orientation,
          language: p.language,
          layout: p.layout as unknown as P.InputJsonValue,
          isSystemPreset: true,
          status: 'PUBLISHED',
          versions: {
            create: {
              version: 1,
              layout: p.layout as unknown as P.InputJsonValue,
              changelog: 'Initial system preset',
              createdById: createdById ?? null,
            },
          },
        },
      })
      .catch(() => {});
  }
}

export type DocumentReportStyle = 'modern' | 'classic' | 'corporate' | 'minimal';

export const KHMER_RUN_SPLIT_RE = /([\u1780-\u17FF\u19E0-\u19FF]+)/g;
export const KHMER_CHAR_RE = /[\u1780-\u17FF\u19E0-\u19FF]/;

/** Renders a generated document snapshot into a real PDF buffer using pdfkit + qrcode. */
export async function renderDocumentPdfBuffer(
  doc: {
    documentNumber: string;
    docType: string;
    title: string;
    status: string;
    paymentStatus: string;
    paperSize: string;
    orientation: string;
    currency: string;
    subtotal: number;
    discountAmount: number;
    taxAmount: number;
    totalAmount: number;
    paidAmount: number;
    paymentMethod: string | null;
    snapshotData: unknown;
    snapshotLayout: unknown;
    snapshotBranding?: unknown;
    /** When given, Free-plan companies get a small "Powered by AutoBooks" line. */
    companyId?: string;
  },
  style: DocumentReportStyle = 'modern',
  extras: {
    /** "Scan to pay" QR for an unpaid sales invoice: a KHQR / pay-link text, or the shop's own QR image. */
    payQr?: { qrText?: string; imagePath?: string; title: string; lines: string[] };
  } = {},
): Promise<Buffer> {
  let poweredBy = false;
  if (doc.companyId) {
    const { getPlanEntitlements } = await import('./subscriptions');
    poweredBy = Boolean((await getPlanEntitlements(doc.companyId).catch(() => null))?.entitlements.poweredByBranding);
  }
  const baseSize = PAPER_SIZES_PT[doc.paperSize] ?? PAPER_SIZES_PT.A4;
  const isThermal = doc.paperSize === 'THERMAL_58MM' || doc.paperSize === 'THERMAL_80MM';
  const size: [number, number] =
    doc.orientation === 'LANDSCAPE' && !isThermal ? [baseSize[1], baseSize[0]] : [baseSize[0], baseSize[1]];

  const layout = sanitizeLayout(doc.snapshotLayout);
  const margin = isThermal ? 12 : Math.round(layout.marginMm * 2.834);
  const rawData = (doc.snapshotData && typeof doc.snapshotData === 'object' ? doc.snapshotData : {}) as Record<string, unknown>;
  const compObj = (rawData.company && typeof rawData.company === 'object' ? rawData.company : {}) as Record<string, unknown>;
  const ordObj = (rawData.order && typeof rawData.order === 'object' ? rawData.order : {}) as Record<string, unknown>;
  const rcpObj = (rawData.receipt && typeof rawData.receipt === 'object' ? rawData.receipt : {}) as Record<string, unknown>;
  const data: Record<string, unknown> = {
    ...rawData,
    receipt: {
      branch: rcpObj.branch || compObj.name || 'Main Branch',
      cashier: rcpObj.cashier || ordObj.seller || 'Cashier',
      ...rcpObj,
    },
  };
  const items = Array.isArray(data.items) ? (data.items as Record<string, unknown>[]) : [];
  const exchangeRate = Number((data.company as Record<string, unknown> | undefined)?.exchangeRateKhr ?? 4100) || 4100;

  // Pre-generate QR code buffers if any QR block exists
  const qrBuffers = new Map<string, Buffer>();
  for (const blk of layout.blocks) {
    if (blk.type === 'QR_CODE') {
      const qrText = resolveTemplateString(blk.qrValue || doc.documentNumber, data) || doc.documentNumber;
      const buf = await QRCode.toBuffer(qrText, { width: isThermal ? 110 : 140, margin: 1 });
      qrBuffers.set(blk.id, buf);
    }
  }
  let payQrBuf: Buffer | null = null;
  if (extras.payQr?.qrText) payQrBuf = await QRCode.toBuffer(extras.payQr.qrText, { width: 260, margin: 1, errorCorrectionLevel: 'M' });
  else if (extras.payQr?.imagePath && existsSync(extras.payQr.imagePath)) payQrBuf = readFileSync(extras.payQr.imagePath);
  let payQrDrawn = false;
  const layoutHasQr = layout.blocks.some((b) => b.type === 'QR_CODE');

  return new Promise<Buffer>((resolve, reject) => {
    const pdf = new PDFDocument({
      size,
      margins: { top: margin, bottom: isThermal ? 12 : 24, left: margin, right: margin },
      bufferPages: true,
    });
    const chunks: Buffer[] = [];
    pdf.on('data', (c: Buffer) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);

    const contentWidth = pdf.page.width - margin * 2;
    const rawAccent = layout.accentColor || '#4F46E5';
    const accent = style === 'minimal' ? '#0F172A' : style === 'classic' ? '#1E3A5F' : rawAccent;
    const curSym = doc.currency === 'KHR' ? 'KHR ' : '$';

    // Register Khmer TTF fonts separately from Helvetica so BOTH English and Khmer render crisply
    const khmerFonts = resolveKhmerFonts();
    let khmerReg = 'Helvetica';
    let khmerBold = 'Helvetica-Bold';
    if (khmerFonts.regular) {
      try {
        pdf.registerFont('NexoraKhmerReg', khmerFonts.regular);
        pdf.registerFont('NexoraKhmerBold', khmerFonts.bold ?? khmerFonts.regular);
        khmerReg = 'NexoraKhmerReg';
        khmerBold = 'NexoraKhmerBold';
      } catch {
        khmerReg = 'Helvetica';
        khmerBold = 'Helvetica-Bold';
      }
    }

    /** Draws mixed Latin + Khmer text cleanly without overlap by measuring runs explicitly. */
    const drawText = (
      raw: string,
      x: number,
      y: number,
      opts: { width: number; size: number; bold?: boolean; color?: string; align?: 'left' | 'center' | 'right'; lineBreak?: boolean },
    ) => {
      const text = String(raw ?? '');
      const latinFont = opts.bold ? 'Helvetica-Bold' : 'Helvetica';
      const kmFont = opts.bold ? khmerBold : khmerReg;
      const hasKhmer = KHMER_CHAR_RE.test(text);
      const lineStep = Math.ceil(opts.size * (hasKhmer ? 1.55 : 1.35));
      pdf.fillColor(opts.color ?? '#0F172A').fontSize(opts.size);

      const parts = text.split(KHMER_RUN_SPLIT_RE).filter((p) => p.length > 0);
      if (parts.length <= 1) {
        const f = hasKhmer ? kmFont : latinFont;
        pdf.font(f).text(text, x, y, { width: opts.width, align: opts.align ?? 'left', lineBreak: opts.lineBreak ?? true });
        if (pdf.y < y + lineStep) pdf.y = y + lineStep;
        return;
      }

      // Measure each script run explicitly so left, center, and right alignment NEVER overlap
      const measured = parts.map((seg) => {
        const f = KHMER_CHAR_RE.test(seg) ? kmFont : latinFont;
        const w = pdf.font(f).fontSize(opts.size).widthOfString(seg);
        return { seg, f, w };
      });
      const totalW = measured.reduce((sum, m) => sum + m.w, 0);

      // Single-line fit (or explicit no lineBreak): draw runs side-by-side at exact X coordinates
      if (totalW <= opts.width + 1 || opts.lineBreak === false) {
        let cursorX = x;
        if (opts.align === 'right') cursorX = x + Math.max(0, opts.width - totalW);
        else if (opts.align === 'center') cursorX = x + Math.max(0, (opts.width - totalW) / 2);

        for (const m of measured) {
          // Slight vertical optical nudge (-0.6pt) aligns Khmer baseline cleanly with Helvetica
          const segY = KHMER_CHAR_RE.test(m.seg) ? y - 0.6 : y;
          pdf.font(m.f).fontSize(opts.size).text(m.seg, cursorX, segY, { lineBreak: false });
          cursorX += m.w;
        }
        pdf.x = x;
        pdf.y = y + lineStep;
        return;
      }

      // Multi-line mixed script: wrap by words/runs onto clean lines, then render each line with exact alignment
      const tokens: { seg: string; f: string; w: number }[] = [];
      for (const m of measured) {
        if (KHMER_CHAR_RE.test(m.seg)) {
          tokens.push(m);
        } else {
          for (const piece of m.seg.split(/(\s+)/).filter((p) => p.length > 0)) {
            tokens.push({ seg: piece, f: m.f, w: pdf.font(m.f).fontSize(opts.size).widthOfString(piece) });
          }
        }
      }
      const lines: { seg: string; f: string; w: number }[][] = [];
      let curLine: { seg: string; f: string; w: number }[] = [];
      let curW = 0;
      for (const tok of tokens) {
        if (curLine.length > 0 && curW + tok.w > opts.width) {
          lines.push(curLine);
          curLine = tok.seg.trim() ? [tok] : [];
          curW = tok.seg.trim() ? tok.w : 0;
        } else {
          curLine.push(tok);
          curW += tok.w;
        }
      }
      if (curLine.length > 0) lines.push(curLine);

      let lineY = y;
      for (const line of lines) {
        const lw = line.reduce((s, t) => s + t.w, 0);
        let cursorX = x;
        if (opts.align === 'right') cursorX = x + Math.max(0, opts.width - lw);
        else if (opts.align === 'center') cursorX = x + Math.max(0, (opts.width - lw) / 2);
        for (const t of line) {
          const segY = KHMER_CHAR_RE.test(t.seg) ? lineY - 0.6 : lineY;
          pdf.font(t.f).fontSize(opts.size).text(t.seg, cursorX, segY, { lineBreak: false });
          cursorX += t.w;
        }
        lineY += lineStep;
      }
      pdf.x = x;
      pdf.y = lineY;
    };

    // Voided watermark
    if (doc.status === 'VOIDED') {
      pdf.save();
      pdf.font('Helvetica-Bold').fontSize(isThermal ? 20 : 48).fillColor('#DC2626').opacity(0.18).text('VOIDED', margin, pdf.page.height / 2 - 30, { align: 'center', width: contentWidth });
      pdf.restore();
    }

    // "Scan to pay" panel: QR on the left, how to pay on the right
    const drawPayQr = () => {
      if (!payQrBuf || !extras.payQr || payQrDrawn) return;
      payQrDrawn = true;
      const sz = 104;
      const panelH = sz + 12;
      if (pdf.y + panelH + 10 > pdf.page.height - 40) pdf.addPage();
      const top = pdf.y;
      pdf.roundedRect(margin, top, contentWidth, panelH, 8).fill('#F1F5F9');
      pdf.image(payQrBuf, margin + 6, top + 6, { fit: [sz, sz] });
      const tx = margin + sz + 20;
      const tw = contentWidth - sz - 30;
      drawText(extras.payQr.title, tx, top + 12, { width: tw, size: 11, bold: true, color: '#0F172A' });
      let ly = top + 34;
      for (const line of extras.payQr.lines) {
        drawText(line, tx, ly, { width: tw, size: 8.5, color: '#334155' });
        ly = Math.max(ly + 14, pdf.y + 3);
      }
      pdf.x = margin;
      pdf.y = top + panelH + 10;
    };

    const resolveLogoBuffer = (rawUrl: unknown): Buffer | null => {
      if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
      const u = rawUrl.trim();
      try {
        if (u.startsWith('data:image/png;base64,') || u.startsWith('data:image/jpeg;base64,') || u.startsWith('data:image/jpg;base64,')) {
          return Buffer.from(u.split(',')[1] || '', 'base64');
        }
        const assetMatch = u.match(/company-assets\/([0-9a-f-]{36})\/([A-Za-z0-9._-]+)$/i);
        if (assetMatch) {
          const p = join(COMPANY_ASSETS_DIR, assetMatch[1], basename(assetMatch[2]));
          if (existsSync(p)) return readFileSync(p);
        }
        const mediaMatch = u.match(/commerce\/media\/([0-9a-f-]{36})\/([A-Za-z0-9._-]+)$/i);
        if (mediaMatch) {
          const p = join(config.uploadDir, 'commerce-media', mediaMatch[1], basename(mediaMatch[2]));
          if (existsSync(p)) return readFileSync(p);
        }
      } catch {
        return null;
      }
      return null;
    };

    const brandingObj = (doc.snapshotBranding && typeof doc.snapshotBranding === 'object' ? doc.snapshotBranding : {}) as Record<string, unknown>;
    const companyObj = (data.company && typeof data.company === 'object' ? data.company : {}) as Record<string, unknown>;
    const defaultHeaderLogoBuf = !isThermal ? resolveLogoBuffer(layout.logoUrl ?? brandingObj.logoUrl ?? companyObj.logoUrl) : null;

    for (const blk of layout.blocks) {
      if (blk.type === 'IMAGE') {
        const imgBuf = resolveLogoBuffer(blk.imageUrl ?? layout.logoUrl ?? brandingObj.logoUrl ?? companyObj.logoUrl);
        if (imgBuf) {
          const boxH = Math.min(140, Math.max(28, blk.logoSize ?? 56));
          const boxW = Math.min(contentWidth, boxH * 2.5);
          const imgX =
            blk.align === 'center'
              ? margin + (contentWidth - boxW) / 2
              : blk.align === 'right'
                ? margin + contentWidth - boxW
                : margin;
          try {
            const pdfAlign = blk.align === 'center' || blk.align === 'right' ? blk.align : undefined;
            pdf.image(imgBuf, imgX, pdf.y, { fit: [boxW, boxH], align: pdfAlign, valign: 'center' });
            pdf.y += boxH + 6;
            pdf.x = margin;
          } catch {
            /* skip unsupported image format */
          }
        }
      } else if (blk.type === 'HEADER') {
        const headerLogoBuf = blk.showLogo === false ? null : resolveLogoBuffer(blk.imageUrl) ?? defaultHeaderLogoBuf;
        const logoBox = Math.min(72, Math.max(30, blk.logoSize ?? 44));
        const logoPos = blk.logoPosition ?? 'left';
        const title = resolveTemplateString(blk.title || doc.title, data);
        const sub = resolveTemplateString(blk.content || '', data);

        // Build clean company contact & address details line (phone, email, website, contact person, address)
        const cPhone = String(companyObj.phone ?? brandingObj.phone ?? '').trim();
        const cEmail = String(companyObj.email ?? brandingObj.email ?? '').trim();
        const cWebsite = String(companyObj.website ?? brandingObj.website ?? '').trim();
        const cAddress = String(companyObj.address ?? brandingObj.address ?? '').trim();
        const cContact = String(companyObj.contactName ?? brandingObj.contactName ?? '').trim();
        const contactParts = [
          cContact ? `Contact: ${cContact}` : '',
          cPhone && !sub.includes(cPhone) ? `Tel: ${cPhone}` : '',
          cEmail && !sub.includes(cEmail) ? cEmail : '',
          cWebsite && !sub.includes(cWebsite) ? cWebsite : '',
        ].filter(Boolean);
        const contactLine = contactParts.join('  ·  ');
        const addressLine = cAddress && !sub.includes(cAddress) ? cAddress : '';

        if (style === 'corporate' && !isThermal) {
          const bannerY = pdf.y;
          const extraLines = (contactLine ? 12 : 0) + (addressLine ? 12 : 0);
          const bannerH = (sub ? 52 : 36) + extraLines;
          pdf.roundedRect(margin, bannerY, contentWidth, bannerH, 6).fill('#141B2D');
          let textX = margin + 14;
          let textW = contentWidth - 28;
          if (headerLogoBuf) {
            try {
              pdf.roundedRect(margin + 12, bannerY + 10, 42, 42, 6).fill('#FFFFFF');
              pdf.image(headerLogoBuf, margin + 15, bannerY + 13, { fit: [36, 36], align: 'center', valign: 'center' });
              textX = margin + 64;
              textW = contentWidth - 78;
            } catch {
              /* ignore unsupported image formats like webp */
            }
          }
          drawText(title, textX, bannerY + 10, { width: textW, size: 15, bold: true, color: '#FFFFFF', align: blk.align ?? 'left' });
          let curY = bannerY + 30;
          if (sub) {
            drawText(sub, textX, curY, { width: textW, size: 8.5, color: '#CBD5E1', align: blk.align ?? 'left' });
            curY += 12;
          }
          if (contactLine) {
            drawText(contactLine, textX, curY, { width: textW, size: 8, color: '#E2E8F0', align: blk.align ?? 'left' });
            curY += 12;
          }
          if (addressLine) {
            drawText(addressLine, textX, curY, { width: textW, size: 8, color: '#94A3B8', align: blk.align ?? 'left' });
          }
          pdf.x = margin;
          pdf.y = bannerY + bannerH + 12;
        } else {
          const startY = pdf.y;
          let textX = margin;
          let textW = contentWidth;
          let textStartY = startY;
          if (headerLogoBuf && !isThermal) {
            try {
              if (logoPos === 'top') {
                const lx =
                  blk.align === 'center'
                    ? margin + (contentWidth - logoBox) / 2
                    : blk.align === 'right'
                      ? margin + contentWidth - logoBox
                      : margin;
                const pdfAlign = blk.align === 'center' || blk.align === 'right' ? blk.align : undefined;
                pdf.image(headerLogoBuf, lx, startY, { fit: [logoBox * 2, logoBox], align: pdfAlign, valign: 'center' });
                textStartY = startY + logoBox + 6;
              } else if (logoPos === 'right') {
                pdf.image(headerLogoBuf, margin + contentWidth - logoBox, startY, { fit: [logoBox, logoBox], align: 'center', valign: 'center' });
                textW = contentWidth - logoBox - 12;
              } else {
                pdf.image(headerLogoBuf, margin, startY, { fit: [logoBox, logoBox], align: 'center', valign: 'center' });
                textX = margin + logoBox + 12;
                textW = contentWidth - logoBox - 12;
              }
            } catch {
              /* ignore unsupported image formats like webp */
            }
          }
          drawText(title, textX, textStartY, { width: textW, size: isThermal ? 10 : (blk.fontSize ?? 15), bold: true, color: blk.color || accent, align: blk.align ?? 'left' });
          if (sub) {
            drawText(sub, textX, pdf.y + 2, { width: textW, size: isThermal ? 7 : 9, color: '#334155', align: blk.align ?? 'left' });
          }
          if (contactLine) {
            drawText(contactLine, textX, pdf.y + 2, { width: textW, size: isThermal ? 6.5 : 8.5, color: '#475569', align: blk.align ?? 'left' });
          }
          if (addressLine) {
            drawText(addressLine, textX, pdf.y + 1, { width: textW, size: isThermal ? 6.5 : 8, color: '#64748B', align: blk.align ?? 'left' });
          }
          const lineY = Math.max(pdf.y, headerLogoBuf && !isThermal && logoPos !== 'top' ? startY + logoBox + 2 : pdf.y) + 6;
          if (style === 'classic') {
            pdf.moveTo(margin, lineY).lineTo(margin + contentWidth, lineY).lineWidth(1.5).strokeColor(accent).stroke();
            pdf.moveTo(margin, lineY + 3).lineTo(margin + contentWidth, lineY + 3).lineWidth(0.5).strokeColor(accent).stroke();
            pdf.y = lineY + 12;
          } else {
            pdf.moveTo(margin, lineY).lineTo(margin + contentWidth, lineY).lineWidth(style === 'minimal' ? 0.6 : 1.2).strokeColor(accent).stroke();
            pdf.y = lineY + 10;
          }
          pdf.x = margin;
        }
      } else if (blk.type === 'DIVIDER') {
        const dy = pdf.y + 4;
        pdf.moveTo(margin, dy).lineTo(margin + contentWidth, dy).lineWidth(0.5).strokeColor('#CBD5E1').stroke();
        pdf.x = margin;
        pdf.y = dy + 8;
      } else if (blk.type === 'TEXT') {
        const txt = resolveTemplateString(blk.content || blk.title || '', data);
        if (txt) {
          drawText(txt, margin, pdf.y, { width: contentWidth, size: blk.fontSize ?? (isThermal ? 7.5 : 9.5), bold: blk.bold, color: blk.color || '#1E293B', align: blk.align ?? 'left' });
          pdf.x = margin;
          pdf.y += 6;
        }
      } else if (blk.type === 'KEY_VALUE_GRID' && blk.fields?.length) {
        if (blk.title) {
          drawText(blk.title, margin, pdf.y, { width: contentWidth, size: isThermal ? 8 : 9.5, bold: true, color: '#0F172A' });
          pdf.y += 4;
        }
        const colsPerRow = isThermal ? 1 : 2;
        const gap = isThermal ? 0 : 8;
        const colW = (contentWidth - gap * (colsPerRow - 1)) / colsPerRow;
        for (let i = 0; i < blk.fields.length; i += colsPerRow) {
          const rowY = pdf.y;
          const cardH = isThermal ? 26 : 36;
          let maxRowBottom = rowY + cardH;
          for (let j = 0; j < colsPerRow && i + j < blk.fields.length; j++) {
            const f = blk.fields[i + j];
            const val = resolveTemplateString(f.value, data) || '—';
            const x = margin + j * (colW + gap);
            if (style === 'modern' && !isThermal) {
              pdf.roundedRect(x, rowY, colW, cardH - 2, 4).fill('#F8FAFC');
            } else if (style === 'classic' && !isThermal) {
              pdf.rect(x, rowY, colW, cardH - 2).lineWidth(0.4).strokeColor('#CBD5E1').stroke();
            }
            const padX = style === 'modern' || style === 'classic' ? 6 : 0;
            drawText(`${f.label}:`, x + padX, rowY + 4, { width: colW - padX * 2, size: isThermal ? 6.5 : 7.5, color: '#64748B' });
            drawText(val, x + padX, Math.max(rowY + (isThermal ? 13 : 18), pdf.y + 1), { width: colW - padX * 2, size: isThermal ? 7.5 : 9, bold: true, color: '#0F172A' });
            if (pdf.y + 6 > maxRowBottom) maxRowBottom = pdf.y + 6;
          }
          pdf.x = margin;
          pdf.y = maxRowBottom + 2;
        }
        pdf.y += 6;
      } else if (blk.type === 'ITEMS_TABLE') {
        pdf.x = margin;
        if (blk.title) {
          drawText(blk.title, margin, pdf.y, { width: contentWidth, size: isThermal ? 8 : 9.5, bold: true, color: '#0F172A' });
          pdf.y += 5;
        }
        const cols = blk.columns?.length
          ? blk.columns
          : [
              { key: 'name', label: 'Item', align: 'left' as const },
              { key: 'quantity', label: 'Qty', align: 'right' as const },
              { key: 'unit_price', label: 'Price', align: 'right' as const },
              { key: 'total', label: 'Total', align: 'right' as const },
            ];
        const colWidths =
          cols.length === 4
            ? [contentWidth * 0.44, contentWidth * 0.14, contentWidth * 0.21, contentWidth * 0.21]
            : cols.length === 3
              ? [contentWidth * 0.56, contentWidth * 0.18, contentWidth * 0.26]
              : cols.length === 2
                ? [contentWidth * 0.7, contentWidth * 0.3]
                : [contentWidth];

        // Table Header
        const headerY = pdf.y;
        const headerH = isThermal ? 17 : 22;
        if (style === 'corporate') {
          pdf.rect(margin, headerY, contentWidth, headerH).fill('#1E293B');
        } else if (style === 'minimal') {
          pdf.moveTo(margin, headerY + headerH).lineTo(margin + contentWidth, headerY + headerH).lineWidth(0.8).strokeColor('#0F172A').stroke();
        } else {
          pdf.rect(margin, headerY, contentWidth, headerH).fill('#F1F5F9');
          if (style === 'classic') {
            pdf.rect(margin, headerY, contentWidth, headerH).lineWidth(0.5).strokeColor('#94A3B8').stroke();
          }
        }
        let cx = margin;
        cols.forEach((c, idx) => {
          const w = colWidths[idx] ?? contentWidth / cols.length;
          drawText(c.label, cx + 4, headerY + (isThermal ? 3 : 6), {
            width: w - 8,
            size: isThermal ? 6.5 : 8,
            bold: true,
            color: style === 'corporate' ? '#FFFFFF' : '#334155',
            align: c.align ?? 'left',
            lineBreak: false,
          });
          cx += w;
        });
        pdf.x = margin;
        pdf.y = headerY + headerH + 4;

        // Rows
        for (const item of items) {
          if (pdf.y > pdf.page.height - 90) {
            pdf.addPage();
          }
          const ry = pdf.y;
          let rx = margin;
          let rowBottom = ry + (isThermal ? 15 : 19);
          cols.forEach((c, idx) => {
            const w = colWidths[idx] ?? contentWidth / cols.length;
            const rawVal = item[c.key];
            const txt =
              typeof rawVal === 'number' && (c.key === 'unit_price' || c.key === 'total')
                ? `${curSym}${rawVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                : String(rawVal ?? '—');
            drawText(txt, rx + 4, ry + 1, { width: w - 8, size: isThermal ? 7 : 8.5, color: '#0F172A', align: c.align ?? 'left' });
            if (pdf.y + 4 > rowBottom) rowBottom = pdf.y + 4;
            rx += w;
          });
          pdf.x = margin;
          pdf.y = rowBottom;
          pdf.moveTo(margin, pdf.y - 2).lineTo(margin + contentWidth, pdf.y - 2).lineWidth(0.35).strokeColor(style === 'classic' ? '#94A3B8' : '#E2E8F0').stroke();
        }
        pdf.y += 8;
      } else if (blk.type === 'TOTALS_BOX') {
        const boxW = isThermal ? contentWidth : Math.min(240, contentWidth * 0.48);
        const boxX = margin + contentWidth - boxW;
        // Sales discounts: a labelled row ("Discount 10% (Loyal customer)"), or net prices only when hidden
        const invMeta = (rawData.invoice && typeof rawData.invoice === 'object' ? rawData.invoice : {}) as Record<string, unknown>;
        const hideDiscount = invMeta.hide_discount === true;
        const discountLabel = typeof invMeta.discount_label === 'string' && invMeta.discount_label ? invMeta.discount_label : 'Discount';
        const rows: [string, string, boolean][] = [
          ['Subtotal', `${curSym}${doc.subtotal.toLocaleString(undefined, { minimumFractionDigits: 2 })}`, false],
        ];
        if (doc.discountAmount > 0 && !hideDiscount) rows.push([discountLabel, `-${curSym}${doc.discountAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}`, false]);
        if (doc.taxAmount > 0) rows.push(['Tax / VAT', `${curSym}${doc.taxAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}`, false]);
        rows.push(['TOTAL', `${curSym}${doc.totalAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}`, true]);
        if (doc.currency === 'USD') {
          rows.push(['Total (KHR)', `${Math.round(doc.totalAmount * exchangeRate).toLocaleString()} KHR`, false]);
        }
        if (doc.paidAmount > 0) {
          rows.push(['Paid', `${curSym}${doc.paidAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })} (${doc.paymentStatus})`, false]);
        }

        for (const [lbl, val, bold] of rows) {
          const y = pdf.y;
          drawText(lbl, boxX, y, { width: boxW * 0.48, size: bold ? (isThermal ? 8.5 : 10.5) : isThermal ? 7 : 8.5, bold, color: bold ? accent : '#475569', lineBreak: false });
          drawText(val, boxX + boxW * 0.48, y, { width: boxW * 0.52, size: bold ? (isThermal ? 8.5 : 10.5) : isThermal ? 7 : 8.5, bold, color: bold ? accent : '#0F172A', align: 'right', lineBreak: false });
          pdf.y = y + (bold ? (isThermal ? 15 : 19) : isThermal ? 12 : 15);
        }
        pdf.x = margin;
        pdf.y += 8;
        if (!layoutHasQr) drawPayQr();
      } else if (blk.type === 'QR_CODE' && payQrBuf && !payQrDrawn) {
        drawPayQr();
      } else if (blk.type === 'QR_CODE') {
        const buf = qrBuffers.get(blk.id);
        if (buf) {
          const sz = isThermal ? 62 : 70;
          const x = isThermal ? margin + (contentWidth - sz) / 2 : margin;
          if (pdf.y + sz + 20 > pdf.page.height - 32) pdf.addPage();
          pdf.image(buf, x, pdf.y, { width: sz, height: sz });
          pdf.y += sz + 4;
          if (blk.title) {
            drawText(blk.title, x, pdf.y, { width: isThermal ? sz : 180, size: 7.5, color: '#64748B', align: isThermal ? 'center' : 'left', lineBreak: false });
            pdf.y += 12;
          }
          pdf.x = margin;
          pdf.y += 4;
        }
      } else if (blk.type === 'SIGNATURE_ROW' && blk.signatures?.length && !isThermal) {
        if (pdf.y + 52 > pdf.page.height - 36) pdf.addPage();
        const sigY = pdf.y + 24;
        const w = contentWidth / blk.signatures.length;
        blk.signatures.forEach((sig, i) => {
          const sx = margin + i * w;
          pdf.moveTo(sx + 8, sigY).lineTo(sx + w - 12, sigY).lineWidth(0.7).strokeColor('#94A3B8').stroke();
          drawText(sig, sx + 8, sigY + 5, { width: w - 20, size: 7.5, color: '#475569', align: 'center', lineBreak: false });
        });
        pdf.x = margin;
        pdf.y = sigY + 24;
      } else if (blk.type === 'FOOTER') {
        const ft = resolveTemplateString(blk.content || '', data);
        if (ft) {
          pdf.x = margin;
          const fy = Math.min(pdf.y + 6, pdf.page.height - 42);
          drawText(ft, margin, fy, { width: contentWidth, size: isThermal ? 7 : 8, color: '#64748B', align: blk.align ?? 'center', lineBreak: false });
          pdf.y = fy + 14;
        }
      }
    }

    if (poweredBy) {
      pdf.moveDown(0.6);
      pdf.font('Helvetica').fillColor('#94A3B8').fontSize(isThermal ? 6.5 : 7.5).text('Powered by AutoBooks', margin, pdf.y, { width: contentWidth, align: 'center' });
    }

    if (layout.showPageNumbers && !isThermal) {
      const range = pdf.bufferedPageRange();
      for (let i = 0; i < range.count; i++) {
        pdf.switchToPage(i);
        // The footer sits inside the bottom margin; lift the margin while drawing it, or pdfkit starts an empty extra page
        const bottomMargin = pdf.page.margins.bottom;
        pdf.page.margins.bottom = 0;
        pdf.font('Helvetica').fillColor('#94A3B8').fontSize(7.5).text(`Page ${i + 1} of ${range.count} · ${doc.documentNumber}`, margin, pdf.page.height - 20, { width: contentWidth, align: 'right', lineBreak: false });
        pdf.page.margins.bottom = bottomMargin;
      }
    }

    pdf.end();
  });
}

/** Triggers active Document Automation rules idempotently (prevents duplicate documents on retries). */
export async function triggerDocumentAutomation(
  companyId: string,
  triggerEvent: string,
  opts: {
    sourceType: string;
    sourceId: string;
    title: string;
    counterpartyName?: string;
    snapshotData: Record<string, unknown>;
    subtotal?: number;
    taxAmount?: number;
    totalAmount?: number;
    paidAmount?: number;
    paymentStatus?: string;
    createdById?: string;
    createdByName?: string;
  },
) {
  const rules = await prisma.documentAutomationRule.findMany({
    where: { companyId, triggerEvent, isActive: true },
    include: { template: true },
  });

  const created: string[] = [];
  if (rules.length === 0) return created;

  // Automations are a Document Studio feature: they pause when the module is not in the plan,
  // and each generated document counts against the monthly document limit.
  const { resolveWorkspaceEntitlements } = await import('./entitlements');
  const { withQuota } = await import('./subscriptions');
  const ent = await resolveWorkspaceEntitlements(companyId);
  if (!ent.modules.document_studio?.enabled) {
    await prisma.documentAutomationRule.updateMany({
      where: { id: { in: rules.map((r) => r.id) } },
      data: { lastError: 'Paused: Document Studio is not active on your subscription.' },
    });
    return created;
  }

  for (const rule of rules) {
    if (rule.sourceId && rule.sourceId !== opts.sourceId) continue;
    const idempotencyKey = `auto:${rule.id}:${opts.sourceId}`;
    const existing = await prisma.generatedDocument.findUnique({
      where: { companyId_idempotencyKey: { companyId, idempotencyKey } },
    });
    if (existing) continue;

    try {
      const docNumber = await nextDocumentNumber(companyId, rule.template.docType);
      const doc = await withQuota(companyId, 'documents', () => prisma.generatedDocument.create({
        data: {
          companyId,
          templateId: rule.templateId,
          templateVersion: rule.template.currentVersion,
          documentNumber: docNumber,
          docType: rule.template.docType,
          title: opts.title,
          status: rule.autoIssue ? 'ISSUED' : 'DRAFT',
          paymentStatus: opts.paymentStatus ?? 'NOT_APPLICABLE',
          paperSize: rule.template.paperSize,
          orientation: rule.template.orientation,
          language: rule.template.language,
          subtotal: opts.subtotal ?? 0,
          taxAmount: opts.taxAmount ?? 0,
          totalAmount: opts.totalAmount ?? 0,
          paidAmount: opts.paidAmount ?? 0,
          counterpartyName: opts.counterpartyName ?? null,
          sourceType: opts.sourceType,
          sourceId: opts.sourceId,
          idempotencyKey,
          snapshotData: {
            ...opts.snapshotData,
            invoice: { ...((opts.snapshotData.invoice as object) ?? {}), number: docNumber },
          } as P.InputJsonValue,
          snapshotLayout: rule.template.layout as P.InputJsonValue,
          snapshotBranding: rule.template.branding as P.InputJsonValue,
          createdById: opts.createdById ?? null,
          createdByName: opts.createdByName ?? 'Automation Engine',
          issuedAt: rule.autoIssue ? new Date() : null,
        },
      }));
      await prisma.documentAutomationRule.update({
        where: { id: rule.id },
        data: { runCount: { increment: 1 }, lastRunAt: new Date(), lastError: null },
      });
      created.push(doc.id);
    } catch (err) {
      await prisma.documentAutomationRule.update({
        where: { id: rule.id },
        data: { lastError: err instanceof Error ? err.message : String(err) },
      });
    }
  }
  return created;
}

export function assertValidDocReceiptPayment(docType: string, paymentStatus: string, paidAmount: number) {
  if ((docType === 'POS_RECEIPT' || docType === 'TUITION_RECEIPT') && paymentStatus === 'UNPAID' && paidAmount <= 0) {
    throw new HttpError(400, 'Payment receipts can only be generated after payment is recorded or verified (paidAmount > 0).');
  }
}
