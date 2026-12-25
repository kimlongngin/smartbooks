import { VatChoice } from '@/components/commerce/VatChoice';
import { useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { EmptyState, ErrorState, Icon, Modal, Skeleton, StatusPill } from '@/components/ui';
import { api, downloadUrl, errorMessage } from '@/lib/api';
import { cx, fmtDateTime, fmtInt } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';
import { DocumentPreviewPaper, DocumentStylePicker, useDocumentReportStyle, type DocLayout } from './DocumentPreviewPaper';
import { DocumentShareModal } from '@/components/documents/DocumentShareModal';

interface DocTemplate {
  id: string;
  name: string;
  nameKm: string | null;
  description: string | null;
  docType: string;
  category: string;
  paperSize: string;
  orientation: string;
  language: string;
  status: string;
  currentVersion: number;
  layout: DocLayout;
  _count?: { documents: number; versions: number };
}

interface GeneratedDoc {
  id: string;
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
  counterpartyName: string | null;
  sourceType: string | null;
  snapshotData: Record<string, unknown>;
  snapshotLayout: DocLayout;
  createdAt: string;
  issuedAt: string | null;
  voidReason: string | null;
}

interface PrintJob {
  id: string;
  mode: string;
  paperSize: string;
  copies: number;
  status: string;
  requestedBy: string | null;
  createdAt: string;
  document: { id: string; documentNumber: string; title: string; docType: string };
}

interface AutomationRule {
  id: string;
  name: string;
  triggerEvent: string;
  autoIssue: boolean;
  isActive: boolean;
  runCount: number;
  lastRunAt: string | null;
  template: { id: string; name: string; docType: string; paperSize: string };
}

interface StudioSettings {
  defaultPaperSize: string;
  thermalWidthMm: number;
  defaultLanguage: string;
  defaultCurrency: string;
  exchangeRateKhr: number;
  defaultTaxRatePct: number;
  invoicePrefix: string;
  receiptPrefix: string;
  schoolPrefix: string;
  reportPrefix: string;
  businessRegNo: string | null;
  printerAdapterMode: string;
}

const DOC_TYPE_META: Record<string, { label: string; icon: string; bg: string; text: string }> = {
  INVOICE: { label: 'Sales Invoice', icon: 'receipt_long', bg: 'bg-indigo-100', text: 'text-indigo-700' },
  QUOTATION: { label: 'Quotation', icon: 'request_quote', bg: 'bg-purple-100', text: 'text-purple-700' },
  POS_RECEIPT: { label: 'POS Receipt', icon: 'point_of_sale', bg: 'bg-emerald-100', text: 'text-emerald-700' },
  SCHOOL_REGISTRATION: { label: 'School Reg.', icon: 'school', bg: 'bg-teal-100', text: 'text-teal-700' },
  TUITION_RECEIPT: { label: 'Tuition Receipt', icon: 'payments', bg: 'bg-sky-100', text: 'text-sky-700' },
  DASHBOARD_REPORT: { label: 'BI Report', icon: 'analytics', bg: 'bg-violet-100', text: 'text-violet-700' },
  SMART_FORM_REPORT: { label: 'Form Doc', icon: 'dynamic_form', bg: 'bg-fuchsia-100', text: 'text-fuchsia-700' },
  CERTIFICATE: { label: 'Certificate', icon: 'workspace_premium', bg: 'bg-amber-100', text: 'text-amber-700' },
  CUSTOM: { label: 'Custom', icon: 'description', bg: 'bg-slate-100', text: 'text-slate-700' },
};

type TabKey = 'overview' | 'templates' | 'documents' | 'print_queue' | 'automations' | 'settings';

const STUDIO_TABS: readonly TabKey[] = ['overview', 'templates', 'documents', 'print_queue', 'automations', 'settings'];

export default function DocumentStudioPage() {
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();
  const loc = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const { lang, setLang } = useI18n();
  const km = lang === 'km';
  const rawTab = searchParams.get('tab') as TabKey | null;
  const tab: TabKey = rawTab && STUDIO_TABS.includes(rawTab) ? rawTab : 'overview';
  const setTab = (next: TabKey) => {
    const p = new URLSearchParams(searchParams);
    if (next === 'overview') p.delete('tab');
    else p.set('tab', next);
    setSearchParams(p, { replace: true });
  };
  const returnToParam = encodeURIComponent(`${loc.pathname}${loc.search}`);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('');

  // Generate Document Modal state
  const [genOpen, setGenOpen] = useState(false);
  const [genTemplateId, setGenTemplateId] = useState('');
  const [counterpartyName, setCounterpartyName] = useState('');
  const [counterpartyPhone, setCounterpartyPhone] = useState('');
  const [studentId, setStudentId] = useState('');
  const [studentGrade, setStudentGrade] = useState('');
  const [currency, setCurrency] = useState<'USD' | 'KHR'>('USD');
  const [taxRatePct, setTaxRatePct] = useState('10');
  const [discountAmount, setDiscountAmount] = useState('0');
  const [paidAmount, setPaidAmount] = useState('0');
  const [paymentMethod, setPaymentMethod] = useState('Bakong KHQR');
  const [issueImmediately, setIssueImmediately] = useState(true);
  const [lineItems, setLineItems] = useState<{ name: string; quantity: number; unit_price: number }[]>([
    { name: 'Product / Service Item', quantity: 1, unit_price: 50 },
  ]);

  // Preview / Record Payment / Void / Automation modals
  const [previewDoc, setPreviewDoc] = useState<GeneratedDoc | null>(null);
  const [shareDoc, setShareDoc] = useState<GeneratedDoc | null>(null);
  const [docStyle, setDocStyle] = useDocumentReportStyle();
  const [payDoc, setPayDoc] = useState<GeneratedDoc | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('Bakong KHQR');
  const [payRef, setPayRef] = useState('');
  const [voidDoc, setVoidDoc] = useState<GeneratedDoc | null>(null);
  const [voidReason, setVoidReason] = useState('');

  // Automation form
  const [autoName, setAutoName] = useState('');
  const [autoTrigger, setAutoTrigger] = useState('PAYMENT_CONFIRMED');
  const [autoTplId, setAutoTplId] = useState('');

  const invalidate = () => void qc.invalidateQueries({ queryKey: ['doc-studio'] });

  const overviewQ = useQuery({
    queryKey: ['doc-studio', 'overview', activeCompany?.id],
    queryFn: () =>
      api<{
        metrics: { totalTemplates: number; totalDocuments: number; issuedCount: number; paidCount: number; voidedCount: number; printJobsCount: number; activeAutomations: number };
        recentDocs: GeneratedDoc[];
        recentPrintJobs: PrintJob[];
      }>('/documents/overview'),
  });

  const templatesQ = useQuery({
    queryKey: ['doc-studio', 'templates', activeCompany?.id, typeFilter, search],
    queryFn: () => api<{ items: DocTemplate[] }>('/documents/templates', { query: { docType: typeFilter || undefined, q: search || undefined } }),
  });

  const docsQ = useQuery({
    queryKey: ['doc-studio', 'documents', activeCompany?.id, typeFilter, search],
    queryFn: () => api<{ items: GeneratedDoc[] }>('/documents/documents', { query: { docType: typeFilter || undefined, q: search || undefined } }),
  });

  const printQ = useQuery({
    queryKey: ['doc-studio', 'print-queue', activeCompany?.id],
    queryFn: () => api<{ items: PrintJob[] }>('/documents/print-queue'),
    enabled: tab === 'print_queue',
  });

  const autoQ = useQuery({
    queryKey: ['doc-studio', 'automations', activeCompany?.id],
    queryFn: () => api<{ items: AutomationRule[] }>('/documents/automations'),
    enabled: tab === 'automations',
  });

  const settingsQ = useQuery({
    queryKey: ['doc-studio', 'settings', activeCompany?.id],
    queryFn: () => api<{ setting: StudioSettings }>('/documents/settings'),
    enabled: tab === 'settings',
  });

  const regQ = useQuery({
    queryKey: ['doc-studio', 'registry', activeCompany?.id],
    queryFn: () => api<{ sources: { dashboards: { id: string; title: string }[] } }>('/documents/registry'),
    enabled: tab === 'overview',
  });

  const dupTplMut = useMutation({
    mutationFn: (id: string) => api(`/documents/templates/${id}/duplicate`, { method: 'POST' }),
    onSuccess: () => {
      toast.success('Template duplicated');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createDocMut = useMutation({
    mutationFn: () => {
      const tpl = (templatesQ.data?.items ?? []).find((t) => t.id === genTemplateId);
      const isSchool = tpl?.docType === 'SCHOOL_REGISTRATION' || tpl?.docType === 'TUITION_RECEIPT';
      return api<{ document: GeneratedDoc }>('/documents/documents', {
        method: 'POST',
        body: {
          templateId: genTemplateId,
          issueImmediately,
          currency,
          counterpartyName: counterpartyName.trim() || undefined,
          counterpartyPhone: counterpartyPhone.trim() || undefined,
          taxRatePct: Number(taxRatePct) || 0,
          discountAmount: Number(discountAmount) || 0,
          paidAmount: Number(paidAmount) || 0,
          paymentMethod,
          items: lineItems.filter((i) => i.name.trim()),
          extraData: isSchool
            ? {
                student: {
                  name: counterpartyName.trim() || 'Student Name',
                  id: studentId.trim() || `STU-${Date.now().toString().slice(-4)}`,
                  grade: studentGrade.trim() || 'Grade 10',
                  registration_date: new Date().toISOString().slice(0, 10),
                  guardian: counterpartyPhone.trim() || 'Guardian',
                },
              }
            : undefined,
        },
      });
    },
    onSuccess: (res) => {
      toast.success(`Document ${res.document.documentNumber} generated!`);
      setGenOpen(false);
      setPreviewDoc(res.document);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const recordPayMut = useMutation({
    mutationFn: () =>
      api<{ document: GeneratedDoc; generatedReceiptId: string | null }>(`/documents/documents/${payDoc!.id}/record-payment`, {
        method: 'POST',
        body: { amount: Number(payAmount), paymentMethod: payMethod, paymentReference: payRef.trim() || null, generateReceipt: true },
      }),
    onSuccess: (res) => {
      toast.success(res.generatedReceiptId ? 'Payment recorded & official receipt auto-generated!' : 'Payment recorded!');
      setPayDoc(null);
      setPayAmount('');
      setPayRef('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const voidMut = useMutation({
    mutationFn: () => api(`/documents/documents/${voidDoc!.id}/void`, { method: 'POST', body: { reason: voidReason.trim() } }),
    onSuccess: () => {
      toast.info('Document voided (immutable record preserved)');
      setVoidDoc(null);
      setVoidReason('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const dashReportMut = useMutation({
    mutationFn: (dashboardId: string) => api<{ document: GeneratedDoc }>(`/documents/from-dashboard/${dashboardId}`, { method: 'POST', body: { orientation: 'LANDSCAPE' } }),
    onSuccess: (res) => {
      toast.success(`Executive Report ${res.document.documentNumber} generated!`);
      setPreviewDoc(res.document);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createAutoMut = useMutation({
    mutationFn: () => api('/documents/automations', { method: 'POST', body: { name: autoName.trim(), triggerEvent: autoTrigger, templateId: autoTplId } }),
    onSuccess: () => {
      toast.success('Automation rule created');
      setAutoName('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const deleteAutoMut = useMutation({
    mutationFn: (id: string) => api(`/documents/automations/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.info('Automation removed');
      invalidate();
    },
  });

  const saveSettingsMut = useMutation({
    mutationFn: (patch: Partial<StudioSettings>) => api('/documents/settings', { method: 'PUT', body: patch }),
    onSuccess: () => {
      toast.success('Printing settings saved');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const openGenerator = (tpl?: DocTemplate) => {
    const first = tpl ?? templatesQ.data?.items[0];
    if (first) {
      setGenTemplateId(first.id);
      if (first.docType === 'POS_RECEIPT' || first.docType === 'TUITION_RECEIPT') {
        const sub = lineItems.reduce((s, i) => s + i.quantity * i.unit_price, 0);
        setPaidAmount(String(Number((sub * (1 + (Number(taxRatePct) || 0) / 100)).toFixed(2))));
      }
    }
    setGenOpen(true);
  };

  const m = overviewQ.data?.metrics;
  const templates = templatesQ.data?.items ?? [];
  const docs = docsQ.data?.items ?? [];
  const selectedGenTpl = templates.find((t) => t.id === genTemplateId);

  return (
    <UserShell breadcrumb={km ? 'ស្ទូឌីយោឯកសារ (Document Studio)' : 'Document Studio'}>
      <div className={cx('mx-auto flex w-full max-w-[1440px] flex-col gap-5 px-space-lg py-space-lg', km && 'font-khmer')}>
        <AdminHero
          icon="print"
          title={km ? 'ស្ទូឌីយោឯកសារ AutoBooks' : 'AutoBooks Document Studio'}
          badge={
            <span className="rounded-full bg-indigo-400/25 px-3 py-0.5 font-code-mono text-xs font-bold text-indigo-100">
              A4 · A5 · 80mm · 58mm · PDF
            </span>
          }
          actions={
            <>
              <Link to={`/app/documents/designer/new?returnTo=${returnToParam}`} className="inline-flex h-10 items-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700">
                <Icon name="design_services" className="text-[18px]" /> {km ? 'រចនាគំរូថ្មី' : 'New Template'}
              </Link>
              <button type="button" onClick={() => openGenerator()} className="inline-flex h-10 items-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700">
                <Icon name="add" className="text-[18px]" /> {km ? 'បង្កើតឯកសារ' : 'Generate Document'}
              </button>
            </>
          }
          stats={[
            { icon: 'layers', label: km ? 'គំរូឯកសារ' : 'Templates', value: fmtInt(m?.totalTemplates ?? 0), color: 'bg-sky-500/20 text-sky-300' },
            { icon: 'receipt_long', label: km ? 'ឯកសារបានចេញ' : 'Issued Docs', value: fmtInt(m?.issuedCount ?? 0), color: 'bg-emerald-500/20 text-emerald-300' },
            { icon: 'print', label: km ? 'ប្រវត្តិបោះពុម្ព' : 'Print Jobs', value: fmtInt(m?.printJobsCount ?? 0), color: 'bg-indigo-400/20 text-indigo-200' },
            { icon: 'bolt', label: km ? 'ស្វ័យប្រវត្តិកម្ម' : 'Automations', value: fmtInt(m?.activeAutomations ?? 0), color: 'bg-amber-500/20 text-amber-300' },
          ]}
        />

        {/* Section Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl bg-surface-container-lowest p-2.5 shadow-sm ring-1 ring-outline-variant/15">
          <div className="flex flex-wrap gap-1">
            {(
              [
                { k: 'overview', icon: 'space_dashboard', label: km ? 'ទិដ្ឋភាពទូទៅ' : 'Overview' },
                { k: 'templates', icon: 'layers', label: km ? 'គំរូឯកសារ' : 'Templates' },
                { k: 'documents', icon: 'description', label: km ? 'ឯកសារបានបង្កើត' : 'Generated Documents' },
                { k: 'print_queue', icon: 'print', label: km ? 'ជួរបោះពុម្ព' : 'Print Queue' },
                { k: 'automations', icon: 'bolt', label: km ? 'ស្វ័យប្រវត្តិកម្ម' : 'Automations' },
                { k: 'settings', icon: 'tune', label: km ? 'ការកំណត់បោះពុម្ព' : 'Printing Settings' },
              ] as const
            ).map((t) => (
              <button
                key={t.k}
                type="button"
                onClick={() => setTab(t.k)}
                className={cx(
                  'inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-xs font-bold transition-colors',
                  tab === t.k ? 'bg-primary text-white shadow-xs' : 'text-on-surface-variant hover:bg-surface-container-low',
                )}
              >
                <Icon name={t.icon} className="text-[16px]" />
                {t.label}
              </button>
            ))}
          </div>

          {(tab === 'templates' || tab === 'documents') && (
            <div className="flex items-center gap-2">
              <div className="relative">
                <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-[16px] text-outline" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search…"
                  className="h-9 w-48 rounded-full bg-surface-container-low pl-8 pr-3 text-xs focus:outline-none focus:ring-2 focus:ring-primary/30"
                />
              </div>
              <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="h-9 rounded-full bg-surface-container-low px-3 text-xs font-semibold">
                <option value="">All Types</option>
                {Object.entries(DOC_TYPE_META).map(([k, v]) => (
                  <option key={k} value={k}>{v.label}</option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* TAB 1: OVERVIEW */}
        {tab === 'overview' && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="space-y-5 lg:col-span-8">
              {/* Quick Action Cards */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                {[
                  { type: 'INVOICE', title: 'Sales Invoice', sub: 'A4 Bilingual VAT', icon: 'receipt_long', bg: 'bg-indigo-100 text-indigo-700' },
                  { type: 'POS_RECEIPT', title: 'POS Receipt', sub: '80mm / 58mm Thermal', icon: 'point_of_sale', bg: 'bg-emerald-100 text-emerald-700' },
                  { type: 'SCHOOL_REGISTRATION', title: 'Student Form', sub: 'School Admission A4', icon: 'school', bg: 'bg-teal-100 text-teal-700' },
                  { type: 'TUITION_RECEIPT', title: 'Tuition Receipt', sub: 'A5 Payment Proof', icon: 'payments', bg: 'bg-sky-100 text-sky-700' },
                ].map((c) => (
                  <button
                    key={c.type}
                    type="button"
                    onClick={() => openGenerator(templates.find((t) => t.docType === c.type))}
                    className="flex flex-col items-start gap-2.5 rounded-3xl bg-surface-container-lowest p-4 text-left shadow-sm ring-1 ring-outline-variant/15 transition-all hover:-translate-y-0.5 hover:shadow-md hover:ring-primary/35"
                  >
                    <span className={cx('flex h-10 w-10 items-center justify-center rounded-2xl', c.bg)}>
                      <Icon name={c.icon} className="text-[20px]" />
                    </span>
                    <div>
                      <div className="text-sm font-bold text-on-surface">{c.title}</div>
                      <div className="text-[11px] text-outline">{c.sub}</div>
                    </div>
                  </button>
                ))}
              </div>

              {/* Recent Generated Documents */}
              <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="text-sm font-bold text-on-surface">Recent Generated Documents</h2>
                  <button type="button" onClick={() => setTab('documents')} className="text-xs font-bold text-primary hover:underline">View All</button>
                </div>
                {overviewQ.isPending ? (
                  <Skeleton className="h-36 rounded-2xl" />
                ) : (overviewQ.data?.recentDocs ?? []).length === 0 ? (
                  <EmptyState icon="description" title="No documents generated yet" description="Click any quick action above to create your first invoice, receipt, or registration form." />
                ) : (
                  <div className="divide-y divide-outline-variant/10">
                    {(overviewQ.data?.recentDocs ?? []).map((doc) => {
                      const meta = DOC_TYPE_META[doc.docType] ?? DOC_TYPE_META.CUSTOM;
                      return (
                        <div key={doc.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                          <div className="flex items-center gap-3">
                            <span className={cx('flex h-8 w-8 items-center justify-center rounded-xl', meta.bg, meta.text)}>
                              <Icon name={meta.icon} className="text-[16px]" />
                            </span>
                            <div>
                              <div className="font-bold text-on-surface">{doc.documentNumber} · {doc.counterpartyName || doc.title}</div>
                              <div className="font-code-mono text-[10px] text-outline">{meta.label} · {doc.paperSize} · {fmtDateTime(doc.createdAt)}</div>
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="font-code-mono font-bold text-on-surface">${doc.totalAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                            <StatusPill status={doc.status === 'ISSUED' ? 'READY' : doc.status === 'VOIDED' ? 'FAILED' : 'QUEUED'} label={doc.status} />
                            <button type="button" onClick={() => setPreviewDoc(doc)} className="rounded-full bg-surface-container-low px-2.5 py-1 text-[11px] font-bold hover:bg-surface-container">View</button>
                            <button type="button" onClick={() => downloadUrl(`/documents/documents/${doc.id}/pdf`)} className="rounded-full bg-primary-fixed px-2.5 py-1 text-[11px] font-bold text-primary">PDF</button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* Right: One-Click Dashboard PDF Reports */}
            <div className="space-y-4 lg:col-span-4">
              <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                <div className="mb-3 flex items-center gap-2">
                  <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-violet-100 text-violet-700">
                    <Icon name="analytics" className="text-[18px]" />
                  </span>
                  <div>
                    <h2 className="text-sm font-bold text-on-surface">Dashboard PDF Reports</h2>
                    <p className="text-[11px] text-outline">Generate A4 Landscape reports from live BI</p>
                  </div>
                </div>
                <div className="space-y-2">
                  {(regQ.data?.sources.dashboards ?? []).slice(0, 6).map((db) => (
                    <div key={db.id} className="flex items-center justify-between gap-2 rounded-2xl bg-surface-container-low/70 px-3 py-2 text-xs">
                      <span className="truncate font-semibold text-on-surface">{db.title}</span>
                      <button
                        type="button"
                        disabled={dashReportMut.isPending}
                        onClick={() => dashReportMut.mutate(db.id)}
                        className="shrink-0 rounded-full bg-primary px-3 py-1 text-[10px] font-bold text-white hover:bg-primary-container"
                      >
                        Export A4
                      </button>
                    </div>
                  ))}
                  {(regQ.data?.sources.dashboards ?? []).length === 0 && (
                    <p className="text-xs text-outline">No dashboards available in this workspace yet.</p>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: TEMPLATES GALLERY */}
        {tab === 'templates' && (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {templates.map((tpl) => {
              const meta = DOC_TYPE_META[tpl.docType] ?? DOC_TYPE_META.CUSTOM;
              return (
                <div key={tpl.id} className="flex flex-col justify-between gap-4 rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 transition-all hover:-translate-y-0.5 hover:shadow-md">
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className={cx('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold', meta.bg, meta.text)}>
                        <Icon name={meta.icon} className="text-[14px]" /> {meta.label}
                      </span>
                      <span className="rounded-full bg-surface-container-low px-2.5 py-0.5 font-code-mono text-[10px] font-bold text-outline">
                        {tpl.paperSize} · v{tpl.currentVersion}
                      </span>
                    </div>
                    <h3 className="text-base font-bold text-on-surface">{km && tpl.nameKm ? tpl.nameKm : tpl.name}</h3>
                    {tpl.description && <p className="line-clamp-2 text-xs text-outline">{tpl.description}</p>}
                  </div>
                  <div className="flex items-center justify-between gap-2 border-t border-outline-variant/15 pt-3">
                    <button
                      type="button"
                      onClick={() => openGenerator(tpl)}
                      className="inline-flex h-8 flex-1 items-center justify-center gap-1 rounded-full bg-primary px-3 text-xs font-bold text-white hover:bg-primary-container"
                    >
                      <Icon name="add" className="text-[15px]" /> Use Template
                    </button>
                    <Link
                      to={`/app/documents/designer/${tpl.id}?returnTo=${returnToParam}`}
                      className="inline-flex h-8 items-center gap-1 rounded-full bg-surface-container-low px-3 text-xs font-bold text-on-surface hover:bg-surface-container"
                    >
                      <Icon name="design_services" className="text-[14px]" /> Design
                    </Link>
                    <button
                      type="button"
                      title="Duplicate"
                      onClick={() => dupTplMut.mutate(tpl.id)}
                      className="flex h-8 w-8 items-center justify-center rounded-full text-outline hover:bg-surface-container"
                    >
                      <Icon name="content_copy" className="text-[15px]" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* TAB 3: GENERATED DOCUMENTS */}
        {tab === 'documents' && (
          <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
            {docsQ.isPending ? (
              <div className="p-5"><Skeleton className="h-44 rounded-2xl" /></div>
            ) : docs.length === 0 ? (
              <EmptyState icon="description" title="No documents found" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-outline-variant/15 bg-surface-container-low/60 uppercase text-outline">
                    <tr>
                      <th className="px-4 py-3">Document #</th>
                      <th className="px-3 py-3">Type / Paper</th>
                      <th className="px-3 py-3">Customer / Student</th>
                      <th className="px-3 py-3">Total / Paid</th>
                      <th className="px-3 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline-variant/10">
                    {docs.map((doc) => {
                      const meta = DOC_TYPE_META[doc.docType] ?? DOC_TYPE_META.CUSTOM;
                      return (
                        <tr key={doc.id} className="hover:bg-surface-container-low/40">
                          <td className="px-4 py-3">
                            <div className="font-code-mono font-bold text-primary">{doc.documentNumber}</div>
                            <div className="text-[10px] text-outline">{fmtDateTime(doc.createdAt)}</div>
                          </td>
                          <td className="px-3 py-3">
                            <span className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold', meta.bg, meta.text)}>{meta.label}</span>
                            <div className="mt-0.5 font-code-mono text-[10px] text-outline">{doc.paperSize}</div>
                          </td>
                          <td className="px-3 py-3 font-semibold text-on-surface">{doc.counterpartyName || doc.title}</td>
                          <td className="px-3 py-3 font-code-mono">
                            <div className="font-bold">${doc.totalAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}</div>
                            <div className="text-[10px] text-emerald-700">Paid: ${doc.paidAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })} ({doc.paymentStatus})</div>
                          </td>
                          <td className="px-3 py-3">
                            <StatusPill status={doc.status === 'ISSUED' ? 'READY' : doc.status === 'VOIDED' ? 'FAILED' : 'QUEUED'} label={doc.status} />
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex items-center gap-1">
                              <button type="button" onClick={() => setPreviewDoc(doc)} className="rounded-full bg-surface-container-low px-2.5 py-1 font-bold hover:bg-surface-container">Print</button>
                              <button type="button" onClick={() => downloadUrl(`/documents/documents/${doc.id}/pdf`)} className="rounded-full bg-primary-fixed px-2.5 py-1 font-bold text-primary">PDF</button>
                              {['ISSUED', 'APPROVED', 'DELIVERED'].includes(doc.status) && ['QUOTATION', 'PROPOSAL', 'INVOICE', 'TAX_INVOICE', 'PROFORMA_INVOICE', 'RECEIPT'].includes(doc.docType) && (
                                <button
                                  type="button"
                                  onClick={() => setShareDoc(doc)}
                                  className="rounded-full bg-indigo-50 px-2.5 py-1 font-bold text-indigo-700 hover:bg-indigo-100"
                                  title="Generate secure customer link"
                                >
                                  Share
                                </button>
                              )}
                              {doc.status !== 'VOIDED' && doc.paymentStatus !== 'PAID' && doc.totalAmount > 0 && (
                                <button
                                  type="button"
                                  onClick={() => (setPayDoc(doc), setPayAmount(String(Math.max(0, Number((doc.totalAmount - doc.paidAmount).toFixed(2))))))}
                                  className="rounded-full bg-emerald-100 px-2.5 py-1 font-bold text-emerald-800 hover:bg-emerald-200"
                                >
                                  Record Pay
                                </button>
                              )}
                              {doc.status !== 'VOIDED' && (
                                <button type="button" onClick={() => setVoidDoc(doc)} className="rounded-full p-1 text-error hover:bg-rose-50" title="Void Document">
                                  <Icon name="block" className="text-[16px]" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* TAB 4: PRINT QUEUE */}
        {tab === 'print_queue' && (
          <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
            {printQ.isPending ? (
              <div className="p-5"><Skeleton className="h-36 rounded-2xl" /></div>
            ) : (printQ.data?.items ?? []).length === 0 ? (
              <EmptyState icon="print" title="No print jobs yet" description="Export a PDF or print a document to see print queue history here." />
            ) : (
              <table className="w-full text-left text-xs">
                <thead className="border-b border-outline-variant/15 bg-surface-container-low/60 uppercase text-outline">
                  <tr>
                    <th className="px-4 py-3">Document</th>
                    <th className="px-3 py-3">Mode</th>
                    <th className="px-3 py-3">Paper / Copies</th>
                    <th className="px-3 py-3">Requested By</th>
                    <th className="px-3 py-3">Status</th>
                    <th className="px-4 py-3">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/10">
                  {(printQ.data?.items ?? []).map((pj) => (
                    <tr key={pj.id}>
                      <td className="px-4 py-3 font-code-mono font-bold text-primary">{pj.document.documentNumber} · {pj.document.title}</td>
                      <td className="px-3 py-3 font-semibold">{pj.mode.replace('_', ' ')}</td>
                      <td className="px-3 py-3 font-code-mono">{pj.paperSize} × {pj.copies}</td>
                      <td className="px-3 py-3">{pj.requestedBy || '—'}</td>
                      <td className="px-3 py-3"><StatusPill status={pj.status === 'COMPLETED' ? 'READY' : 'QUEUED'} label={pj.status} /></td>
                      <td className="px-4 py-3 font-code-mono text-outline">{fmtDateTime(pj.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {/* TAB 5: AUTOMATIONS */}
        {tab === 'automations' && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 lg:col-span-5">
              <h2 className="mb-3 text-sm font-bold text-on-surface">Create Event Automation Rule</h2>
              <div className="space-y-3 text-xs">
                <div>
                  <label className="font-bold">Rule Name</label>
                  <input value={autoName} onChange={(e) => setAutoName(e.target.value)} placeholder="e.g. Auto-issue Receipt on Payment" className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3" />
                </div>
                <div>
                  <label className="font-bold">When Event Occurs</label>
                  <select value={autoTrigger} onChange={(e) => setAutoTrigger(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3">
                    <option value="PAYMENT_CONFIRMED">Payment Confirmed → Generate Receipt</option>
                    <option value="INVOICE_ISSUED">Invoice Issued → Generate PDF Invoice</option>
                    <option value="STUDENT_REG_APPROVED">Student Registration Approved → Admission Form</option>
                    <option value="SMART_FORM_APPROVED">Smart Form Approved → Generate Document</option>
                    <option value="DASHBOARD_REPORT_APPROVED">Dashboard Report Approved → PDF Report</option>
                  </select>
                </div>
                <div>
                  <label className="font-bold">Use Document Template</label>
                  <select value={autoTplId} onChange={(e) => setAutoTplId(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3">
                    <option value="">Select template…</option>
                    {templates.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.paperSize})</option>)}
                  </select>
                </div>
                <button
                  type="button"
                  disabled={!autoName.trim() || !autoTplId || createAutoMut.isPending}
                  onClick={() => createAutoMut.mutate()}
                  className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-full bg-primary font-bold text-white hover:bg-primary-container disabled:opacity-40"
                >
                  <Icon name="bolt" className="text-[16px]" /> Save Automation Rule
                </button>
              </div>
            </div>
            <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 lg:col-span-7">
              <h2 className="mb-3 text-sm font-bold text-on-surface">Active Automation Rules</h2>
              {(autoQ.data?.items ?? []).length === 0 ? (
                <EmptyState icon="bolt" title="No automation rules yet" description="Configure an event trigger on the left to auto-generate documents idempotently." />
              ) : (
                <div className="space-y-2.5">
                  {(autoQ.data?.items ?? []).map((r) => (
                    <div key={r.id} className="flex items-center justify-between gap-3 rounded-2xl bg-surface-container-low/70 p-3.5 text-xs">
                      <div>
                        <div className="font-bold text-on-surface">{r.name}</div>
                        <div className="mt-0.5 font-code-mono text-[10px] text-outline">
                          {r.triggerEvent} → {r.template.name} ({r.template.paperSize}) · {r.runCount} run(s)
                        </div>
                      </div>
                      <button type="button" onClick={() => deleteAutoMut.mutate(r.id)} className="rounded-full p-1.5 text-error hover:bg-rose-100">
                        <Icon name="delete" className="text-[16px]" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 6: PRINTING SETTINGS */}
        {tab === 'settings' && settingsQ.data?.setting && (
          <div className="max-w-3xl rounded-3xl bg-surface-container-lowest p-6 shadow-sm ring-1 ring-outline-variant/15">
            <h2 className="mb-4 text-base font-bold text-on-surface">Workspace Printing &amp; Localization Settings</h2>
            <div className="grid grid-cols-1 gap-4 text-xs sm:grid-cols-2">
              <div>
                <label className="font-bold">Default Paper Size</label>
                <select
                  defaultValue={settingsQ.data.setting.defaultPaperSize}
                  onChange={(e) => saveSettingsMut.mutate({ defaultPaperSize: e.target.value })}
                  className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3"
                >
                  <option value="A4">A4</option>
                  <option value="A5">A5</option>
                  <option value="LETTER">Letter</option>
                  <option value="THERMAL_80MM">80mm Thermal</option>
                  <option value="THERMAL_58MM">58mm Thermal</option>
                </select>
              </div>
              <div>
                <label className="font-bold">Thermal Receipt Width</label>
                <select
                  defaultValue={settingsQ.data.setting.thermalWidthMm}
                  onChange={(e) => saveSettingsMut.mutate({ thermalWidthMm: Number(e.target.value) })}
                  className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3"
                >
                  <option value={80}>80mm Standard POS</option>
                  <option value={58}>58mm Compact POS</option>
                </select>
              </div>
              <div>
                <label className="font-bold">NBC Exchange Rate (KHR / USD)</label>
                <input
                  type="number"
                  defaultValue={settingsQ.data.setting.exchangeRateKhr}
                  onBlur={(e) => saveSettingsMut.mutate({ exchangeRateKhr: Number(e.target.value) || 4100 })}
                  className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono"
                />
              </div>
              <div>
                <label className="font-bold">Default VAT / Tax Rate (%)</label>
                <input
                  type="number"
                  defaultValue={settingsQ.data.setting.defaultTaxRatePct}
                  onBlur={(e) => saveSettingsMut.mutate({ defaultTaxRatePct: Number(e.target.value) || 0 })}
                  className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono"
                />
              </div>
              <div>
                <label className="font-bold">Invoice Prefix</label>
                <input
                  defaultValue={settingsQ.data.setting.invoicePrefix}
                  onBlur={(e) => saveSettingsMut.mutate({ invoicePrefix: e.target.value })}
                  className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono uppercase"
                />
              </div>
              <div>
                <label className="font-bold">Receipt Prefix</label>
                <input
                  defaultValue={settingsQ.data.setting.receiptPrefix}
                  onBlur={(e) => saveSettingsMut.mutate({ receiptPrefix: e.target.value })}
                  className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono uppercase"
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* GENERATE DOCUMENT MODAL */}
      <Modal open={genOpen} onClose={() => setGenOpen(false)} title="Generate Document" wide>
        <div className="space-y-4 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="font-bold">Document Template</label>
              <select value={genTemplateId} onChange={(e) => setGenTemplateId(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3">
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>{t.name} ({t.paperSize})</option>
                ))}
              </select>
            </div>
            <div>
              <label className="font-bold">Currency</label>
              <select value={currency} onChange={(e) => setCurrency(e.target.value as 'USD' | 'KHR')} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3">
                <option value="USD">USD ($)</option>
                <option value="KHR">KHR (៛)</option>
              </select>
            </div>
            <div>
              <label className="font-bold">
                {selectedGenTpl?.docType === 'SCHOOL_REGISTRATION' || selectedGenTpl?.docType === 'TUITION_RECEIPT' ? 'Student Full Name' : 'Customer Name'}
              </label>
              <input value={counterpartyName} onChange={(e) => setCounterpartyName(e.target.value)} placeholder="e.g. Sokha Trading / Chan Sreypov" className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3" />
            </div>
            <div>
              <label className="font-bold">Phone / Guardian</label>
              <input value={counterpartyPhone} onChange={(e) => setCounterpartyPhone(e.target.value)} placeholder="+855 12 345 678" className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3" />
            </div>
            {(selectedGenTpl?.docType === 'SCHOOL_REGISTRATION' || selectedGenTpl?.docType === 'TUITION_RECEIPT') && (
              <>
                <div>
                  <label className="font-bold">Student ID</label>
                  <input value={studentId} onChange={(e) => setStudentId(e.target.value)} placeholder="STU-2026-0142" className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3" />
                </div>
                <div>
                  <label className="font-bold">Grade / Class</label>
                  <input value={studentGrade} onChange={(e) => setStudentGrade(e.target.value)} placeholder="Grade 10-A" className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3" />
                </div>
              </>
            )}
          </div>

          {/* Line Items */}
          <div className="space-y-2 rounded-2xl bg-surface-container-low/70 p-3">
            <div className="flex items-center justify-between">
              <span className="font-bold">Line Items</span>
              <button type="button" onClick={() => setLineItems((p) => [...p, { name: '', quantity: 1, unit_price: 0 }])} className="font-bold text-primary hover:underline">+ Add Item</button>
            </div>
            {lineItems.map((it, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2">
                <input
                  value={it.name}
                  onChange={(e) => setLineItems((p) => p.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)))}
                  placeholder="Item description"
                  className="col-span-6 h-8 rounded-lg bg-white px-2.5"
                />
                <input
                  type="number"
                  value={it.quantity}
                  onChange={(e) => setLineItems((p) => p.map((x, i) => (i === idx ? { ...x, quantity: Number(e.target.value) || 0 } : x)))}
                  placeholder="Qty"
                  className="col-span-2 h-8 rounded-lg bg-white px-2 font-code-mono"
                />
                <input
                  type="number"
                  step="any"
                  value={it.unit_price}
                  onChange={(e) => setLineItems((p) => p.map((x, i) => (i === idx ? { ...x, unit_price: Number(e.target.value) || 0 } : x)))}
                  placeholder="Price"
                  className="col-span-3 h-8 rounded-lg bg-white px-2 font-code-mono"
                />
                <button type="button" onClick={() => setLineItems((p) => p.filter((_, i) => i !== idx))} className="col-span-1 text-error">
                  <Icon name="close" className="text-[16px]" />
                </button>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <label className="font-bold">Discount</label>
              <input type="number" value={discountAmount} onChange={(e) => setDiscountAmount(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" />
            </div>
            <div>
              <label className="font-bold">VAT / Tax (%)</label>
              <div className="mt-1">
                <VatChoice value={Number(taxRatePct) || 0} onChange={(n) => setTaxRatePct(String(n))} />
              </div>
            </div>
            <div>
              <label className="font-bold">Paid Amount</label>
              <input type="number" step="any" value={paidAmount} onChange={(e) => setPaidAmount(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" />
            </div>
            <div>
              <label className="font-bold">Payment Method</label>
              <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3">
                <option value="Bakong KHQR">Bakong KHQR</option>
                <option value="Cash">Cash</option>
                <option value="Bank Transfer">Bank Transfer</option>
                <option value="Card">Card</option>
              </select>
            </div>
          </div>

          <div className="flex items-center justify-between pt-2">
            <label className="inline-flex items-center gap-2 font-semibold">
              <input type="checkbox" checked={issueImmediately} onChange={(e) => setIssueImmediately(e.target.checked)} className="h-4 w-4 rounded" />
              Issue immutable document immediately
            </label>
            <div className="flex gap-2">
              <button type="button" onClick={() => setGenOpen(false)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
              <button type="button" disabled={createDocMut.isPending} onClick={() => createDocMut.mutate()} className="h-9 rounded-full bg-primary px-5 font-bold text-white">
                {createDocMut.isPending ? 'Generating…' : 'Generate Document'}
              </button>
            </div>
          </div>
        </div>
      </Modal>

      {/* PRINT PREVIEW & PDF MODAL */}
      <DocumentShareModal
        open={Boolean(shareDoc)}
        onClose={() => setShareDoc(null)}
        targetLabel={shareDoc?.documentNumber ?? ''}
        targetType={shareDoc && ['QUOTATION', 'PROPOSAL'].includes(shareDoc.docType) ? 'QUOTATION' : 'INVOICE'}
        documentId={shareDoc?.id ?? null}
      />
      <Modal open={Boolean(previewDoc)} onClose={() => setPreviewDoc(null)} title={previewDoc ? `${previewDoc.documentNumber} — Print Preview` : ''} wide>
        {previewDoc && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-surface-container-low px-4 py-2.5 text-xs print:hidden">
              <DocumentStylePicker value={docStyle} onChange={setDocStyle} />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void api(`/documents/documents/${previewDoc.id}/print-log`, { method: 'POST', body: { mode: 'BROWSER_PRINT' } }).catch(() => {});
                    window.print();
                  }}
                  className="inline-flex h-8 items-center gap-1 rounded-full bg-slate-900 px-3.5 font-bold text-white hover:bg-slate-800"
                >
                  <Icon name="print" className="text-[15px]" /> Print ({previewDoc.paperSize})
                </button>
                <button
                  type="button"
                  onClick={() => downloadUrl(`/documents/documents/${previewDoc.id}/pdf`, { style: docStyle })}
                  className="inline-flex h-8 items-center gap-1 rounded-full bg-primary px-3.5 font-bold text-white hover:bg-primary-container"
                >
                  <Icon name="picture_as_pdf" className="text-[15px]" /> Download PDF
                </button>
                {['ISSUED', 'APPROVED', 'DELIVERED'].includes(previewDoc.status) && ['QUOTATION', 'PROPOSAL', 'INVOICE', 'TAX_INVOICE', 'PROFORMA_INVOICE', 'RECEIPT'].includes(previewDoc.docType) && (
                  <button
                    type="button"
                    onClick={() => setShareDoc(previewDoc)}
                    className="inline-flex h-8 items-center gap-1 rounded-full bg-indigo-600 px-3.5 font-bold text-white hover:bg-indigo-700"
                  >
                    <Icon name="share" className="text-[15px]" /> Share Link
                  </button>
                )}
              </div>
            </div>
            <div className="max-h-[65vh] overflow-y-auto rounded-2xl bg-slate-100 p-4">
              <DocumentPreviewPaper
                layout={previewDoc.snapshotLayout}
                paperSize={previewDoc.paperSize}
                orientation={previewDoc.orientation}
                data={previewDoc.snapshotData}
                status={previewDoc.status}
                reportStyle={docStyle}
                totals={{
                  subtotal: previewDoc.subtotal,
                  discountAmount: previewDoc.discountAmount,
                  taxAmount: previewDoc.taxAmount,
                  totalAmount: previewDoc.totalAmount,
                  paidAmount: previewDoc.paidAmount,
                  currency: previewDoc.currency,
                  paymentStatus: previewDoc.paymentStatus,
                }}
              />
            </div>
          </div>
        )}
      </Modal>

      {/* RECORD PAYMENT MODAL */}
      <Modal open={Boolean(payDoc)} onClose={() => setPayDoc(null)} title="Record Payment & Auto-Issue Receipt">
        {payDoc && (
          <div className="space-y-3 text-xs">
            <p className="text-outline">Recording payment for <strong>{payDoc.documentNumber}</strong> (Balance: ${(payDoc.totalAmount - payDoc.paidAmount).toFixed(2)}). A verified payment receipt will be generated automatically.</p>
            <div>
              <label className="font-bold">Payment Amount</label>
              <input type="number" step="any" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" />
            </div>
            <div>
              <label className="font-bold">Payment Method</label>
              <select value={payMethod} onChange={(e) => setPayMethod(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3">
                <option value="Bakong KHQR">Bakong KHQR</option>
                <option value="Cash">Cash</option>
                <option value="Bank Transfer">Bank Transfer</option>
                <option value="Card">Card</option>
              </select>
            </div>
            <div>
              <label className="font-bold">Transaction Reference (optional)</label>
              <input value={payRef} onChange={(e) => setPayRef(e.target.value)} placeholder="e.g. KHQR-88219" className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setPayDoc(null)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
              <button type="button" disabled={recordPayMut.isPending || Number(payAmount) <= 0} onClick={() => recordPayMut.mutate()} className="h-9 rounded-full bg-emerald-600 px-5 font-bold text-white">
                Confirm Payment
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* VOID DOCUMENT MODAL */}
      <Modal open={Boolean(voidDoc)} onClose={() => setVoidDoc(null)} title="Void Issued Document">
        {voidDoc && (
          <div className="space-y-3 text-xs">
            <p className="text-outline">Issued document <strong>{voidDoc.documentNumber}</strong> will be marked <strong>VOIDED</strong> (never permanently deleted for audit compliance).</p>
            <div>
              <label className="font-bold">Void Reason *</label>
              <input value={voidReason} onChange={(e) => setVoidReason(e.target.value)} placeholder="e.g. Duplicate invoice / Customer cancelled" className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setVoidDoc(null)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
              <button type="button" disabled={voidReason.trim().length < 3 || voidMut.isPending} onClick={() => voidMut.mutate()} className="h-9 rounded-full bg-error px-5 font-bold text-white">
                Void Document
              </button>
            </div>
          </div>
        )}
      </Modal>
    </UserShell>
  );
}
