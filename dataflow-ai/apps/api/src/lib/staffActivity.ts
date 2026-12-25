// Staff activity for managers: the audit trail, in plain words (English and Khmer), with the actions that move
// money or stock flagged so an owner can check them.

export type ActivityKind = 'SALE' | 'MONEY' | 'STOCK' | 'CUSTOMER' | 'CHAT' | 'STAFF' | 'FORM' | 'DOCUMENT' | 'SIGN_IN' | 'SETTINGS' | 'OTHER';

interface Describe {
  kind: ActivityKind;
  en: string;
  km: string;
  /** Moves money or stock, or changes who can do what: worth a manager's look. */
  sensitive?: boolean;
}

const MAP: Record<string, Describe> = {
  'commerce.pos_checkout': { kind: 'SALE', en: 'Made a sale at the counter', km: 'បានលក់នៅបញ្ជរ' },
  'commerce.order_create': { kind: 'SALE', en: 'Created an order', km: 'បានបង្កើតការបញ្ជាទិញ' },
  'commerce.order_status_update': { kind: 'SALE', en: 'Changed an order status', km: 'បានប្តូរស្ថានភាពការបញ្ជាទិញ' },
  'commerce.order_cancel': { kind: 'SALE', en: 'Cancelled an order', km: 'បានលុបចោលការបញ្ជាទិញ', sensitive: true },
  'commerce.order_archived': { kind: 'SALE', en: 'Archived an order', km: 'បានរក្សាទុកការបញ្ជាទិញ' },
  'commerce.order_return_created': { kind: 'SALE', en: 'Opened a return', km: 'បានបើកការប្រគល់ទំនិញវិញ' },
  'commerce.order_return_inspected': { kind: 'STOCK', en: 'Checked returned goods', km: 'បានពិនិត្យទំនិញប្រគល់វិញ' },
  'commerce.order_return_refunded': { kind: 'MONEY', en: 'Refunded a customer', km: 'បានសងប្រាក់អតិថិជន', sensitive: true },
  'commerce.order_return_rejected': { kind: 'SALE', en: 'Rejected a return', km: 'បានបដិសេធការប្រគល់វិញ' },
  'commerce.payment_record': { kind: 'MONEY', en: 'Recorded a payment', km: 'បានកត់ត្រាការទូទាត់', sensitive: true },
  'commerce.discount_apply': { kind: 'MONEY', en: 'Gave a discount', km: 'បានផ្តល់បញ្ចុះតម្លៃ', sensitive: true },
  'commerce.discount_request': { kind: 'MONEY', en: 'Asked to give a discount', km: 'បានស្នើបញ្ចុះតម្លៃ' },
  'commerce.discount_approve': { kind: 'MONEY', en: 'Approved a discount', km: 'បានអនុម័តបញ្ចុះតម្លៃ', sensitive: true },
  'commerce.discount_reject': { kind: 'MONEY', en: 'Turned down a discount', km: 'បានបដិសេធបញ្ចុះតម្លៃ' },
  'commerce.product_create': { kind: 'STOCK', en: 'Added a product', km: 'បានបន្ថែមផលិតផល' },
  'commerce.product_quick_register': { kind: 'STOCK', en: 'Added a product by scan', km: 'បានបន្ថែមផលិតផលដោយស្កេន' },
  'commerce.product_update': { kind: 'STOCK', en: 'Edited a product', km: 'បានកែផលិតផល', sensitive: true },
  'commerce.product_import': { kind: 'STOCK', en: 'Imported products', km: 'បាននាំចូលផលិតផល' },
  'commerce.stock_count_submit': { kind: 'STOCK', en: 'Sent a stock count', km: 'បានផ្ញើការរាប់ស្តុក' },
  'commerce.stock_count_approve': { kind: 'STOCK', en: 'Approved a stock count', km: 'បានអនុម័តការរាប់ស្តុក', sensitive: true },
  'commerce.goods_receipt_confirm': { kind: 'STOCK', en: 'Received goods', km: 'បានទទួលទំនិញ' },
  'mobile.stock.move': { kind: 'STOCK', en: 'Changed stock from the phone', km: 'បានកែស្តុកពីទូរស័ព្ទ', sensitive: true },
  'inventory.stock_levels_set': { kind: 'STOCK', en: 'Set stock levels', km: 'បានកំណត់កម្រិតស្តុក', sensitive: true },
  'inventory.stocktake_posted': { kind: 'STOCK', en: 'Posted a stocktake', km: 'បានបញ្ចូលការរាប់ស្តុក', sensitive: true },
  'inventory.transfer_create': { kind: 'STOCK', en: 'Started a stock transfer', km: 'បានចាប់ផ្តើមផ្ទេរស្តុក' },
  'inventory.transfer_submit': { kind: 'STOCK', en: 'Sent a stock transfer', km: 'បានផ្ញើការផ្ទេរស្តុក' },
  'inventory.transfer_update': { kind: 'STOCK', en: 'Moved a stock transfer along', km: 'បានធ្វើបច្ចុប្បន្នភាពការផ្ទេរស្តុក' },
  'crm.customer_create': { kind: 'CUSTOMER', en: 'Added a customer', km: 'បានបន្ថែមអតិថិជន' },
  'crm.customer_update': { kind: 'CUSTOMER', en: 'Edited a customer', km: 'បានកែអតិថិជន' },
  'crm.customer_export': { kind: 'CUSTOMER', en: 'Exported the customer list', km: 'បាននាំចេញបញ្ជីអតិថិជន', sensitive: true },
  'crm.lead_create': { kind: 'CUSTOMER', en: 'Added a lead', km: 'បានបន្ថែមអតិថិជនសក្តានុពល' },
  'crm.lead_convert': { kind: 'CUSTOMER', en: 'Won a lead', km: 'បានបំប្លែងអតិថិជនសក្តានុពល' },
  'sales.conversation_reply': { kind: 'CHAT', en: 'Replied to a customer', km: 'បានឆ្លើយតបអតិថិជន' },
  'sales.conversation_claimed': { kind: 'CHAT', en: 'Took a chat', km: 'បានទទួលការសន្ទនា' },
  'sales.conversation_assigned': { kind: 'CHAT', en: 'Handed a chat over', km: 'បានប្រគល់ការសន្ទនា' },
  'sales.ai_draft_sent': { kind: 'CHAT', en: 'Sent an AI reply', km: 'បានផ្ញើចម្លើយ AI' },
  'sales.ai_agent_settings': { kind: 'SETTINGS', en: 'Changed the AI agent settings', km: 'បានប្តូរការកំណត់ AI', sensitive: true },
  'smart_form.submitted': { kind: 'FORM', en: 'Sent a form', km: 'បានផ្ញើទម្រង់' },
  'document.issue': { kind: 'DOCUMENT', en: 'Issued a document', km: 'បានចេញឯកសារ' },
  'document.void': { kind: 'DOCUMENT', en: 'Voided a document', km: 'បានលុបចោលឯកសារ', sensitive: true },
  'document.record_payment': { kind: 'MONEY', en: 'Recorded a payment on a document', km: 'បានកត់ត្រាការទូទាត់លើឯកសារ', sensitive: true },
  'company.member_update': { kind: 'STAFF', en: "Changed someone's access", km: 'បានប្តូរសិទ្ធិបុគ្គលិក', sensitive: true },
  'mobile.staff.update': { kind: 'STAFF', en: "Changed someone's access from the phone", km: 'បានប្តូរសិទ្ធិបុគ្គលិកពីទូរស័ព្ទ', sensitive: true },
  'company.member_remove': { kind: 'STAFF', en: 'Removed a team member', km: 'បានដកបុគ្គលិកចេញ', sensitive: true },
  'company.member_direct_create': { kind: 'STAFF', en: 'Added a team member', km: 'បានបន្ថែមបុគ្គលិក', sensitive: true },
  'company.member_password_reset': { kind: 'STAFF', en: "Reset someone's password", km: 'បានកំណត់ពាក្យសម្ងាត់ឡើងវិញ', sensitive: true },
  'company.invitation_create': { kind: 'STAFF', en: 'Invited someone', km: 'បានអញ្ជើញបុគ្គលិក' },
  'company.update': { kind: 'SETTINGS', en: 'Changed company details', km: 'បានកែព័ត៌មានក្រុមហ៊ុន', sensitive: true },
  'dataset.export': { kind: 'DOCUMENT', en: 'Exported data', km: 'បាននាំចេញទិន្នន័យ', sensitive: true },
  'mobile.auth.login': { kind: 'SIGN_IN', en: 'Signed in on the phone', km: 'បានចូលលើទូរស័ព្ទ' },
  'mobile.auth.logout': { kind: 'SIGN_IN', en: 'Signed out on the phone', km: 'បានចេញពីទូរស័ព្ទ' },
  'auth.login': { kind: 'SIGN_IN', en: 'Signed in', km: 'បានចូលប្រព័ន្ធ' },
  'company.switch': { kind: 'SIGN_IN', en: 'Opened this company', km: 'បានបើកក្រុមហ៊ុននេះ' },
};

const KIND_BY_PREFIX: [string, ActivityKind][] = [
  ['commerce.', 'SALE'],
  ['inventory.', 'STOCK'],
  ['crm.', 'CUSTOMER'],
  ['sales.', 'CHAT'],
  ['document', 'DOCUMENT'],
  ['tax.', 'MONEY'],
  ['education.', 'SALE'],
  ['company.', 'STAFF'],
];

export const ACTIVITY_KINDS: ActivityKind[] = ['SALE', 'MONEY', 'STOCK', 'CUSTOMER', 'CHAT', 'STAFF', 'FORM', 'DOCUMENT', 'SIGN_IN', 'SETTINGS', 'OTHER'];

/** Which audit actions belong to a kind, for filtering in the database. */
export function actionsOfKind(kind: ActivityKind): { exact: string[]; prefixes: string[] } {
  return {
    exact: Object.entries(MAP).filter(([, d]) => d.kind === kind).map(([a]) => a),
    prefixes: KIND_BY_PREFIX.filter(([, k]) => k === kind).map(([p]) => p),
  };
}

export function sensitiveActions(): string[] {
  return Object.entries(MAP).filter(([, d]) => d.sensitive).map(([a]) => a);
}

function humanize(action: string) {
  const last = action.split('.').slice(1).join(' ') || action;
  const s = last.replace(/[_.]+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** A short money or count note from the audit details, when there is one. */
function noteOf(details: Record<string, unknown>): string | null {
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const amount = num(details.amount) ?? num(details.grandTotal) ?? num(details.total) ?? num(details.discountAmount);
  const currency = typeof details.currency === 'string' ? details.currency : 'USD';
  const ref = [details.orderNumber, details.returnNumber, details.documentNumber, details.reason]
    .find((v) => typeof v === 'string' && v.trim()) as string | undefined;
  const parts: string[] = [];
  if (ref) parts.push(ref.slice(0, 80));
  if (amount !== null) parts.push(currency === 'KHR' ? `${Math.round(amount).toLocaleString('en-US')}៛` : `$${amount.toFixed(2)}`);
  if (typeof details.role === 'string' && typeof details.status === 'string') parts.push(`${details.role} · ${details.status}`);
  return parts.length ? parts.join(' · ') : null;
}

export function describeActivity(action: string, details: unknown) {
  const d = MAP[action];
  const kind = d?.kind ?? KIND_BY_PREFIX.find(([p]) => action.startsWith(p))?.[1] ?? 'OTHER';
  const text = d ? { en: d.en, km: d.km } : { en: humanize(action), km: humanize(action) };
  const det = details && typeof details === 'object' && !Array.isArray(details) ? (details as Record<string, unknown>) : {};
  return { kind, label: text.en, labelKm: text.km, sensitive: Boolean(d?.sensitive), note: noteOf(det) };
}
