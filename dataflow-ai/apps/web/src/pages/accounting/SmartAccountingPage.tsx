import { Fragment, useMemo, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { EmptyState, Icon, Modal, Skeleton, StatusPill } from '@/components/ui';
import { DocumentStylePicker, useDocumentReportStyle } from '@/pages/documents/DocumentPreviewPaper';
import { api, downloadUrl, errorMessage } from '@/lib/api';
import { cx, fmtDateTime, fmtInt } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';
import { MonthEndClosePanel } from './MonthEndClosePanel';
import { FinancialReportsPanel } from './FinancialReportsPanel';
import { PostingGapsBanner } from './PostingGapsBanner';
import { PostingAccountsPanel, useAccountMap } from './PostingAccountsPanel';
import { CollectPaymentModal, type CollectTarget } from '@/components/commerce/CollectPaymentModal';
import { MakeInvoiceModal, type InvoiceOrder } from '@/components/commerce/MakeInvoiceModal';
import { OrderDetailDrawer } from '@/components/commerce/OrderDetailDrawer';

type AcctSection = 'overview' | 'close' | 'coa' | 'journals' | 'ar' | 'ap' | 'bank' | 'expenses' | 'ledger' | 'reports' | 'periods' | 'settings';

interface AccountRow {
  id: string;
  code: string;
  name: string;
  nameKm: string | null;
  nameZh?: string | null;
  parentId?: string | null;
  isActive?: boolean;
  accountType: string;
  subType: string;
  normalBalance: string;
  isSystem: boolean;
  totalDebit: number;
  totalCredit: number;
  balance: number;
}

interface JournalEntryRow {
  id: string;
  entryNumber: string;
  entryDate: string;
  description: string;
  reference: string | null;
  status: string;
  sourceType: string;
  currency: string;
  totalDebit: number;
  totalCredit: number;
  postedByName: string | null;
  journal: { code: string; name: string };
  lines: { id: string; debit: number; credit: number; description: string | null; partnerName: string | null; account: { code: string; name: string; nameKm: string | null } }[];
}

interface SupplierBillRow {
  id: string;
  billNumber: string;
  supplierName: string;
  billDate: string;
  dueDate: string | null;
  category: string;
  subtotal: number;
  taxAmount: number;
  totalAmount: number;
  paidAmount: number;
  status: string;
  expenseAccount: { code: string; name: string };
}

export default function SmartAccountingPage() {
  const { section: rawSection } = useParams<{ section?: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();
  const { lang, setLang } = useI18n();
  const km = lang === 'km';
  const [docStyle, setDocStyle] = useDocumentReportStyle();

  const validSections: AcctSection[] = ['overview', 'close', 'coa', 'journals', 'ar', 'ap', 'bank', 'expenses', 'ledger', 'reports', 'periods', 'settings'];
  const section: AcctSection = validSections.includes(rawSection as AcctSection) ? (rawSection as AcctSection) : 'overview';

  const [reportTab, setReportTab] = useState<'pnl' | 'balance-sheet' | 'trial-balance' | 'cash-flow'>('pnl');
  // '' = all time; otherwise YYYY-MM
  const [pnlPeriod, setPnlPeriod] = useState(() => new Date().toISOString().slice(0, 7));
  const [ledgerAccountId, setLedgerAccountId] = useState('');

  // Journal Entries search, filter & clean expandable rows
  const [jeSearch, setJeSearch] = useState('');
  const [jeStatusFilter, setJeStatusFilter] = useState<'ALL' | 'ACTIVE' | 'REVERSED'>('ALL');
  const [jeSourceFilter, setJeSourceFilter] = useState<string>('ALL');
  const [jeMonthFilter, setJeMonthFilter] = useState<string>('');
  const [expandedJeIds, setExpandedJeIds] = useState<Record<string, boolean>>({});

  // Chart of Accounts search & filter
  const [coaSearch, setCoaSearch] = useState('');
  // Accounts Receivable: collect what is owed (invoiced), invoice first (not invoiced yet), or open the order
  const [collectTarget, setCollectTarget] = useState<CollectTarget | null>(null);
  const [invoiceTarget, setInvoiceTarget] = useState<InvoiceOrder | null>(null);
  const [arOrderId, setArOrderId] = useState<string | null>(null);
  const [coaTypeFilter, setCoaTypeFilter] = useState<string>('ALL');
  const [coaNonZeroOnly, setCoaNonZeroOnly] = useState(false);

  // Manual Journal Entry Modal
  const [jeModal, setJeModal] = useState(false);
  const [jeDesc, setJeDesc] = useState('');
  const [jeRef, setJeRef] = useState('');
  const [jeDate, setJeDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [jeLines, setJeLines] = useState<{ accountCode: string; debit: string; credit: string; description: string }[]>([
    { accountCode: '1020', debit: '100', credit: '0', description: '' },
    { accountCode: '3100', debit: '0', credit: '100', description: '' },
  ]);

  // Reverse Journal Modal
  const [revEntry, setRevEntry] = useState<JournalEntryRow | null>(null);
  const [revReason, setRevReason] = useState('');

  // Add Account Modal
  const [coaModal, setCoaModal] = useState(false);
  const [accCode, setAccCode] = useState('');
  const [accName, setAccName] = useState('');
  const [accNameKm, setAccNameKm] = useState('');
  const [accNameZh, setAccNameZh] = useState('');
  const [editAcc, setEditAcc] = useState<{ id: string; code: string; name: string; nameKm: string; nameZh: string; isSystem: boolean; isActive: boolean } | null>(null);
  const [accType, setAccType] = useState<'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE'>('EXPENSE');

  // Supplier Bill / Expense Modal
  const [billModal, setBillModal] = useState(false);
  const [billSupplier, setBillSupplier] = useState('');
  const [billCat, setBillCat] = useState<'EXPENSE' | 'INVENTORY' | 'UTILITY' | 'RENT' | 'SERVICE'>('EXPENSE');
  const [billAccId, setBillAccId] = useState('');
  const [billSub, setBillSub] = useState('');
  const [billTax, setBillTax] = useState('0');
  const [payBill, setPayBill] = useState<SupplierBillRow | null>(null);
  const [payBillAmt, setPayBillAmt] = useState('');
  const [payBillMethod, setPayBillMethod] = useState<'BANK_TRANSFER' | 'CASH' | 'KHQR'>('BANK_TRANSFER');

  // Bank Tx Modal
  const [bankTxModal, setBankTxModal] = useState(false);
  const [bankAccId, setBankAccId] = useState('');
  const [bankTxDesc, setBankTxDesc] = useState('');
  const [bankTxAmt, setBankTxAmt] = useState('');
  const [bankTxRef, setBankTxRef] = useState('');

  // Period Modal
  const [newPeriodKey, setNewPeriodKey] = useState(() => new Date().toISOString().slice(0, 7));

  const invalidate = () => void qc.invalidateQueries({ queryKey: ['accounting'] });

  const overviewQ = useQuery({
    queryKey: ['accounting', 'overview', activeCompany?.id],
    queryFn: () =>
      api<{
        kpis: {
          cashAndBankBalance: number;
          accountsReceivable: number;
          accountsPayable: number;
          vatPayable: number;
          totalRevenue: number;
          grossProfit: number;
          netIncome: number;
          totalAssets: number;
          isTrialBalanceBalanced: boolean;
          isBalanceSheetBalanced: boolean;
          unmatchedBankTransactions: number;
          arOverdueCount: number;
          apOpenCount: number;
        };
        setting: { framework: string; functionalCurrency: string; defaultExchangeRateKhr: number; autoPostSales: boolean; autoPostPayments: boolean; autoPostCogs: boolean; autoPostTuition: boolean; tuitionRecognition: string; accountantReviewed: boolean } | null;
        currentPeriod: { id: string; periodKey: string; status: string } | null;
        recentEntries: JournalEntryRow[];
      }>('/accounting/overview'),
  });

  const [ledgerSearch, setLedgerSearch] = useState('');
  type SortState = { key: string; dir: 'asc' | 'desc' };
  const [coaSort, setCoaSort] = useState<SortState>({ key: 'code', dir: 'asc' });
  const [jeSort, setJeSort] = useState<SortState>({ key: 'entryDate', dir: 'desc' });
  const [apSort, setApSort] = useState<SortState>({ key: 'billNumber', dir: 'desc' });
  const [ledgerSort, setLedgerSort] = useState<SortState>({ key: 'entryDate', dir: 'desc' });

  const flipSort = (cur: SortState, key: string): SortState =>
    cur.key === key ? { key, dir: cur.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' };

  const SortTh = ({
    label,
    colKey,
    sort,
    onSort,
    align = 'left',
    className,
  }: {
    label: string;
    colKey: string;
    sort: SortState;
    onSort: (k: string) => void;
    align?: 'left' | 'right' | 'center';
    className?: string;
  }) => {
    const active = sort.key === colKey;
    return (
      <th className={cx('select-none', className)}>
        <button
          type="button"
          onClick={() => onSort(colKey)}
          className={cx(
            'group inline-flex w-full items-center gap-1 font-bold uppercase tracking-wider transition-colors hover:text-blue-700',
            align === 'right' ? 'justify-end' : align === 'center' ? 'justify-center' : 'justify-start',
            active ? 'text-blue-700' : 'text-slate-500',
          )}
        >
          <span>{label}</span>
          <Icon
            name={active ? (sort.dir === 'asc' ? 'arrow_upward' : 'arrow_downward') : 'unfold_more'}
            className={cx('text-[14px] transition-opacity', active ? 'text-blue-600 opacity-100' : 'opacity-40 group-hover:opacity-90')}
          />
        </button>
      </th>
    );
  };
  const fmtMoney = (n: number) => {
    const abs = Math.abs(Number(n) || 0);
    const s = `$${abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    return n < 0 ? `-${s}` : s;
  };
  const coaTypeCls = (t: string) => {
    switch (t) {
      case 'ASSET': return 'bg-sky-50 text-sky-700 ring-sky-200/80';
      case 'LIABILITY': return 'bg-amber-50 text-amber-800 ring-amber-200/80';
      case 'EQUITY': return 'bg-violet-50 text-violet-700 ring-violet-200/80';
      case 'REVENUE': return 'bg-emerald-50 text-emerald-700 ring-emerald-200/80';
      case 'EXPENSE': return 'bg-rose-50 text-rose-700 ring-rose-200/80';
      default: return 'bg-slate-100 text-slate-700 ring-slate-200';
    }
  };
  const exportCsv = (filename: string, headers: string[], rows: (string | number)[][]) => {
    const escCsv = (v: string | number) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = [headers.map(escCsv).join(','), ...rows.map((r) => r.map(escCsv).join(','))].join('\n');
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const accountsQ = useQuery({
    queryKey: ['accounting', 'accounts', activeCompany?.id],
    queryFn: () => api<{ items: AccountRow[] }>('/accounting/accounts'),
  });

  const journalsQ = useQuery({
    queryKey: ['accounting', 'journals', activeCompany?.id],
    queryFn: () => api<{ items: JournalEntryRow[] }>('/accounting/journals'),
    enabled: section === 'journals' || section === 'bank',
  });

  const ledgerQ = useQuery({
    queryKey: ['accounting', 'ledger', activeCompany?.id, ledgerAccountId],
    queryFn: () =>
      api<{
        items: {
          id: string;
          entryNumber: string;
          entryDate: string;
          status: string;
          sourceType: string;
          accountCode: string;
          accountName: string;
          description: string;
          partnerName: string | null;
          debit: number;
          credit: number;
          runningBalance: number;
        }[];
      }>('/accounting/ledger', { query: { accountId: ledgerAccountId || undefined } }),
    enabled: section === 'ledger',
  });

  const agingQ = useQuery({
    queryKey: ['accounting', 'aging', activeCompany?.id],
    queryFn: () =>
      api<{
        arTotal: number;
        arItems: {
          id: string;
          orderNumber: string;
          customerName: string;
          orderDate: string;
          grandTotal: number;
          paidAmount: number;
          balance: number;
          bucket: string;
          status?: string;
          deposit?: number;
          credited?: number;
          payState?: 'OWED' | 'DEPOSIT';
          invoiced?: boolean;
          quoteNumber?: string | null;
          currency?: string;
          taxAmount?: number;
          stockDeducted?: boolean;
        }[];
        arDepositTotal?: number;
        quoteTotal?: number;
        quoteItems?: { id: string; quoteNumber: string; customerName: string; status: string; createdAt: string; expired: boolean; grandTotal: number; deposit: number; balance: number; payState: 'OWED' }[];
        apTotal: number;
        apItems: { id: string; billNumber: string; supplierName: string; billDate: string; totalAmount: number; paidAmount: number; balance: number; account: string; bucket: string }[];
      }>('/accounting/reports/aging'),
    enabled: section === 'ar' || section === 'ap',
  });

  const billsQ = useQuery({
    queryKey: ['accounting', 'bills', activeCompany?.id],
    queryFn: () => api<{ items: SupplierBillRow[] }>('/accounting/bills'),
    enabled: section === 'ap' || section === 'expenses',
  });

  const bankQ = useQuery({
    queryKey: ['accounting', 'bank', activeCompany?.id],
    queryFn: () =>
      api<{
        accounts: { id: string; name: string; bankName: string; currency: string; ledgerBalance: number; ledgerAccount: { code: string; name: string } }[];
        transactions: { id: string; txDate: string; description: string; reference: string | null; amount: number; status: string; bankAccount: { name: string } }[];
      }>('/accounting/bank-accounts'),
    enabled: section === 'bank',
  });

  const pnlQ = useQuery({
    queryKey: ['accounting', 'pnl', activeCompany?.id, pnlPeriod],
    queryFn: () =>
      api<{
        revenues: AccountRow[];
        cogs: AccountRow[];
        operatingExpenses: AccountRow[];
        totalRevenue: number;
        totalCogs: number;
        grossProfit: number;
        totalOperatingExpenses: number;
        netIncome: number;
        grossMarginPct: number;
        profitBeforeTax: number;
        taxOnProfitRate: number;
        estimatedTaxOnProfit: number;
        profitAfterTax: number;
        netMarginPct: number;
        range: string;
      }>('/accounting/reports/pnl', { query: pnlPeriod ? { period: pnlPeriod } : undefined }),
    enabled: section === 'reports' && reportTab === 'pnl',
  });

  const bsQ = useQuery({
    queryKey: ['accounting', 'bs', activeCompany?.id],
    queryFn: () =>
      api<{
        assets: AccountRow[];
        liabilities: AccountRow[];
        equity: AccountRow[];
        currentPeriodNetIncome: number;
        totalAssets: number;
        totalLiabilities: number;
        totalEquity: number;
        totalLiabilitiesAndEquity: number;
        isBalanced: boolean;
      }>('/accounting/reports/balance-sheet'),
    enabled: section === 'reports' && reportTab === 'balance-sheet',
  });

  const tbQ = useQuery({
    queryKey: ['accounting', 'tb', activeCompany?.id],
    queryFn: () => api<{ activeRows: AccountRow[]; totalDebits: number; totalCredits: number; isBalanced: boolean }>('/accounting/reports/trial-balance'),
    enabled: section === 'reports' && reportTab === 'trial-balance',
  });

  const cfQ = useQuery({
    queryKey: ['accounting', 'cf', activeCompany?.id],
    queryFn: () => api<{ cashAccounts: AccountRow[]; totalInflows: number; totalOutflows: number; netCashBalance: number }>('/accounting/reports/cash-flow'),
    enabled: section === 'reports' && reportTab === 'cash-flow',
  });

  const periodsQ = useQuery({
    queryKey: ['accounting', 'periods', activeCompany?.id],
    queryFn: () => api<{ items: { id: string; periodKey: string; startDate: string; endDate: string; status: string; closedByName: string | null; closedAt: string | null; _count: { entries: number } }[] }>('/accounting/periods'),
    enabled: section === 'periods',
  });

  const settingsQ = useQuery({
    queryKey: ['accounting', 'settings', activeCompany?.id],
    queryFn: () =>
      api<{
        setting: { framework: string; functionalCurrency: string; defaultExchangeRateKhr: number; autoPostSales: boolean; autoPostPayments: boolean; autoPostCogs: boolean; autoPostTuition: boolean; tuitionRecognition: string; accountantReviewed: boolean };
        rules: { id: string; triggerEvent: string; name: string; nameKm: string | null; debitAccountCode: string; creditAccountCode: string; isActive: boolean }[];
        auditEvents: { id: string; action: string; entityType: string; actorName: string | null; createdAt: string }[];
      }>('/accounting/settings'),
    enabled: section === 'settings',
  });

  // Mutations
  const postJeMut = useMutation({
    mutationFn: () =>
      api('/accounting/journals', {
        method: 'POST',
        body: {
          entryDate: jeDate,
          description: jeDesc.trim(),
          reference: jeRef.trim() || null,
          lines: jeLines
            .filter((l) => Number(l.debit) > 0 || Number(l.credit) > 0)
            .map((l) => ({ accountCode: l.accountCode, debit: Number(l.debit) || 0, credit: Number(l.credit) || 0, description: l.description.trim() || undefined })),
        },
      }),
    onSuccess: () => {
      toast.success('Double-entry journal posted to General Ledger!');
      setJeModal(false);
      setJeDesc('');
      setJeRef('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const revJeMut = useMutation({
    mutationFn: () => api(`/accounting/journals/${revEntry!.id}/reverse`, { method: 'POST', body: { reason: revReason.trim() } }),
    onSuccess: () => {
      toast.info('Immutable reversal journal posted');
      setRevEntry(null);
      setRevReason('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createAccMut = useMutation({
    mutationFn: () => api('/accounting/accounts', { method: 'POST', body: { code: accCode.trim(), name: accName.trim(), nameKm: accNameKm.trim() || null, nameZh: accNameZh.trim() || null, accountType: accType } }),
    onSuccess: () => {
      toast.success('Account added to Chart of Accounts');
      setCoaModal(false);
      setAccCode('');
      setAccName('');
      setAccNameKm('');
      setAccNameZh('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const editAccMut = useMutation({
    mutationFn: (body: { name?: string; nameKm?: string | null; nameZh?: string | null; isActive?: boolean }) => api(`/accounting/accounts/${editAcc!.id}`, { method: 'PATCH', body }),
    onSuccess: () => {
      toast.success('Account updated');
      setEditAcc(null);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createBillMut = useMutation({
    mutationFn: () =>
      api('/accounting/bills', {
        method: 'POST',
        body: {
          supplierName: billSupplier.trim(),
          category: billCat,
          expenseAccountId: billAccId,
          subtotal: Number(billSub),
          taxAmount: Number(billTax) || 0,
          approveImmediately: true,
        },
      }),
    onSuccess: () => {
      toast.success('Supplier bill approved & AP journal posted!');
      setBillModal(false);
      setBillSupplier('');
      setBillSub('');
      setBillTax('0');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const decideBillMut = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'approve' | 'reject' }) =>
      api(`/accounting/bills/${id}/${action}`, { method: 'POST', body: action === 'reject' ? { reason: 'Rejected on web' } : {} }),
    onSuccess: (_d, v) => {
      toast.success(v.action === 'approve' ? 'Bill approved and posted (Dr Expense, Cr AP)' : 'Bill rejected');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const payBillMut = useMutation({
    mutationFn: () => api(`/accounting/bills/${payBill!.id}/pay`, { method: 'POST', body: { amount: Number(payBillAmt), method: payBillMethod } }),
    onSuccess: () => {
      toast.success('Supplier payment posted (Dr AP, Cr Cash/Bank)!');
      setPayBill(null);
      setPayBillAmt('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const addBankTxMut = useMutation({
    mutationFn: () => api('/accounting/bank-transactions', { method: 'POST', body: { bankAccountId: bankAccId, description: bankTxDesc.trim(), amount: Number(bankTxAmt), reference: bankTxRef.trim() || null } }),
    onSuccess: () => {
      toast.success('Bank transaction recorded');
      setBankTxModal(false);
      setBankTxDesc('');
      setBankTxAmt('');
      setBankTxRef('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const matchBankMut = useMutation({
    mutationFn: ({ txId, journalEntryId }: { txId: string; journalEntryId: string }) => api(`/accounting/bank-transactions/${txId}/match`, { method: 'POST', body: { journalEntryId } }),
    onSuccess: () => {
      toast.success('Bank transaction matched & reconciled!');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const closePeriodMut = useMutation({
    mutationFn: (id: string) => api(`/accounting/periods/${id}/close`, { method: 'POST' }),
    onSuccess: () => {
      toast.success('Accounting period closed & locked');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const reopenPeriodMut = useMutation({
    mutationFn: (id: string) => api(`/accounting/periods/${id}/reopen`, { method: 'POST', body: { reason: 'Authorized accountant adjustment' } }),
    onSuccess: () => {
      toast.info('Accounting period reopened');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const updateSettingsMut = useMutation({
    mutationFn: (patch: Record<string, unknown>) => api('/accounting/settings', { method: 'PUT', body: patch }),
    onSuccess: () => {
      toast.success('Accounting settings updated');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const jeTotals = useMemo(() => {
    const d = jeLines.reduce((s, l) => s + (Number(l.debit) || 0), 0);
    const c = jeLines.reduce((s, l) => s + (Number(l.credit) || 0), 0);
    return { d, c, balanced: d > 0 && Math.abs(d - c) < 0.01 };
  }, [jeLines]);

  const k = overviewQ.data?.kpis;
  const accounts = accountsQ.data?.items ?? [];
  const expenseAccounts = accounts.filter((a) => a.accountType === 'EXPENSE' || a.subType === 'INVENTORY');

  const allJournals = journalsQ.data?.items ?? [];
  const journalSources = useMemo(() => {
    const set = new Set<string>();
    allJournals.forEach((j) => {
      if (j.sourceType) set.add(j.sourceType);
    });
    return Array.from(set).sort();
  }, [allJournals]);

  const filteredJournals = useMemo(() => {
    const q = jeSearch.trim().toLowerCase();
    return allJournals.filter((e) => {
      const isReversalEntry = e.sourceType === 'REVERSAL';
      const isActiveEntry = e.status === 'POSTED' && !isReversalEntry;
      if (jeStatusFilter === 'ACTIVE' && !isActiveEntry) return false;
      if (jeStatusFilter === 'REVERSED' && isActiveEntry) return false;
      if (jeSourceFilter !== 'ALL' && e.sourceType !== jeSourceFilter) return false;
      if (jeMonthFilter) {
        const ymd = new Date(e.entryDate).toISOString().slice(0, 7);
        if (ymd !== jeMonthFilter) return false;
      }
      if (!q) return true;
      const inHeader =
        e.entryNumber.toLowerCase().includes(q) ||
        e.description.toLowerCase().includes(q) ||
        (e.reference || '').toLowerCase().includes(q) ||
        e.sourceType.toLowerCase().includes(q) ||
        (e.postedByName || '').toLowerCase().includes(q) ||
        e.journal.code.toLowerCase().includes(q);
      if (inHeader) return true;
      return e.lines.some(
        (l) =>
          l.account.code.toLowerCase().includes(q) ||
          l.account.name.toLowerCase().includes(q) ||
          (l.account.nameKm || '').toLowerCase().includes(q) ||
          (l.description || '').toLowerCase().includes(q),
      );
    });
  }, [allJournals, jeSearch, jeStatusFilter, jeSourceFilter, jeMonthFilter]);

  const journalStats = useMemo(() => {
    const activeCount = allJournals.filter((j) => j.status === 'POSTED' && j.sourceType !== 'REVERSAL').length;
    const reversedCount = allJournals.length - activeCount;
    const shownDebit = filteredJournals
      .filter((j) => j.status === 'POSTED' && j.sourceType !== 'REVERSAL')
      .reduce((s, j) => s + j.totalDebit, 0);
    return { total: allJournals.length, activeCount, reversedCount, shownDebit };
  }, [allJournals, filteredJournals]);

  const allExpanded = filteredJournals.length > 0 && filteredJournals.every((e) => expandedJeIds[e.id]);
  const toggleExpandJe = (id: string) => setExpandedJeIds((prev) => ({ ...prev, [id]: !prev[id] }));
  const toggleExpandAllJe = () => {
    if (allExpanded) {
      setExpandedJeIds({});
    } else {
      const next: Record<string, boolean> = {};
      filteredJournals.forEach((e) => {
        next[e.id] = true;
      });
      setExpandedJeIds(next);
    }
  };

  const accountMapQ = useAccountMap(section === 'coa');
  const mappedTo = useMemo(() => new Map((accountMapQ.data?.items ?? []).filter((i) => i.mappedTo).map((i) => [i.code, i.mappedTo!])), [accountMapQ.data]);

  const filteredAccounts = useMemo(() => {
    const q = coaSearch.trim().toLowerCase();
    const list = accounts.filter((a) => {
      if (coaTypeFilter !== 'ALL' && a.accountType !== coaTypeFilter) return false;
      if (coaNonZeroOnly && Math.abs(a.balance) < 0.005 && a.totalDebit === 0 && a.totalCredit === 0) return false;
      if (!q) return true;
      return (
        a.code.toLowerCase().includes(q) ||
        a.name.toLowerCase().includes(q) ||
        (a.nameKm || '').toLowerCase().includes(q) ||
        (a.nameZh || '').toLowerCase().includes(q) ||
        a.accountType.toLowerCase().includes(q)
      );
    });
    const m = coaSort.dir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      switch (coaSort.key) {
        case 'name': return a.name.localeCompare(b.name) * m;
        case 'accountType': return a.accountType.localeCompare(b.accountType) * m;
        case 'totalDebit': return (a.totalDebit - b.totalDebit) * m;
        case 'totalCredit': return (a.totalCredit - b.totalCredit) * m;
        case 'balance': return (a.balance - b.balance) * m;
        case 'code':
        default: return a.code.localeCompare(b.code) * m;
      }
    });
  }, [accounts, coaSearch, coaTypeFilter, coaNonZeroOnly, coaSort]);

  const sortedJournals = useMemo(() => {
    const m = jeSort.dir === 'asc' ? 1 : -1;
    return [...filteredJournals].sort((a, b) => {
      switch (jeSort.key) {
        case 'entryNumber': return a.entryNumber.localeCompare(b.entryNumber) * m;
        case 'description': return a.description.localeCompare(b.description) * m;
        case 'lines': return (a.lines.length - b.lines.length) * m;
        case 'totalDebit': return (a.totalDebit - b.totalDebit) * m;
        case 'status': return a.status.localeCompare(b.status) * m;
        case 'entryDate':
        default: return (new Date(a.entryDate).getTime() - new Date(b.entryDate).getTime()) * m;
      }
    });
  }, [filteredJournals, jeSort]);

  const formatSourceLabel = (src: string) =>
    src
      .toLowerCase()
      .split('_')
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');

  return (
    <UserShell breadcrumb={km ? 'គណនេយ្យឆ្លាតវៃ' : 'Smart Accounting'}>
      <div className={cx('mx-auto flex w-full max-w-[1440px] flex-col gap-5 px-space-lg py-space-lg', km && 'font-khmer')}>
        <AdminHero
          icon="account_balance_wallet"
          title={km ? 'គណនេយ្យឆ្លាតវៃ' : 'Smart Accounting'}
          actions={
            <>
              <button
                type="button"
                onClick={() => (setBillAccId(expenseAccounts[0]?.id ?? ''), setBillModal(true))}
                className="inline-flex h-10 items-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700"
              >
                <Icon name="receipt" className="text-[18px]" /> {km ? '+ កត់ត្រាចំណាយ' : '+ Record Expense'}
              </button>
              <button type="button" onClick={() => setJeModal(true)} className="inline-flex h-10 items-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700">
                <Icon name="post_add" className="text-[18px]" /> {km ? '+ បញ្ចូលទិនានុប្បវត្តិ' : '+ Journal Entry'}
              </button>
            </>
          }
          stats={[
            { icon: 'account_balance', label: km ? 'សាច់ប្រាក់ និងធនាគារ' : 'Cash & Bank', value: `$${(k?.cashAndBankBalance ?? 0).toLocaleString()}`, color: 'bg-emerald-500/20 text-emerald-300' },
            { icon: 'call_received', label: km ? 'គណនីត្រូវទទួល (AR)' : 'Receivables (AR)', value: `$${(k?.accountsReceivable ?? 0).toLocaleString()}`, color: 'bg-sky-500/20 text-sky-300' },
            { icon: 'call_made', label: km ? 'គណនីត្រូវសង (AP)' : 'Payables (AP)', value: `$${(k?.accountsPayable ?? 0).toLocaleString()}`, color: 'bg-amber-500/20 text-amber-300' },
            { icon: 'trending_up', label: km ? 'ប្រាក់ចំណេញសុទ្ធ' : 'Net Income', value: `$${(k?.netIncome ?? 0).toLocaleString()}`, color: 'bg-indigo-400/20 text-indigo-200' },
          ]}
        />

        <PostingGapsBanner />

        {/* Section Tabs */}
        <div className="flex flex-wrap items-center gap-1.5 rounded-3xl bg-surface-container-lowest p-2.5 shadow-sm ring-1 ring-outline-variant/15">
          {(
            [
              ['overview', 'grid_view', km ? 'ទិដ្ឋភាពហិរញ្ញវត្ថុ' : 'Overview'],
              ['close', 'bolt', km ? 'បិទខែ (A→Z)' : 'Month-End Close'],
              ['coa', 'menu_book', km ? 'ប្លង់គណនេយ្យ' : 'Chart of Accounts'],
              ['journals', 'edit_note', km ? 'ទិនានុប្បវត្តិ' : 'Journal Entries'],
              ['ar', 'groups', km ? 'ត្រូវទទួល (AR)' : 'Receivables'],
              ['ap', 'request_quote', km ? 'ត្រូវសង (AP)' : 'Payables'],
              ['bank', 'account_balance', km ? 'សាច់ប្រាក់ & ធនាគារ' : 'Cash & Bank'],
              ['expenses', 'receipt_long', km ? 'ការចំណាយ' : 'Expenses'],
              ['ledger', 'library_books', km ? 'សៀវភៅធំ (GL)' : 'General Ledger'],
              ['reports', 'bar_chart', km ? 'របាយការណ៍ហិរញ្ញវត្ថុ' : 'Financial Reports'],
              ['periods', 'event_available', km ? 'បិទបញ្ជី' : 'Period Closing'],
              ['settings', 'tune', km ? 'ការកំណត់' : 'Settings'],
            ] as [AcctSection, string, string][]
          ).map(([sec, icon, lbl]) => (
            <button
              key={sec}
              type="button"
              onClick={() => navigate(sec === 'overview' ? '/app/accounting' : `/app/accounting/${sec}`)}
              className={cx('inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-bold transition-colors', section === sec ? 'bg-primary text-white shadow-xs' : 'text-on-surface-variant hover:bg-surface-container-low')}
            >
              <Icon name={icon} className="text-[15px]" /> {lbl}
            </button>
          ))}
        </div>

        {section === 'close' && <MonthEndClosePanel km={km} />}

        {/* ═══════════════ OVERVIEW ═══════════════ */}
        {section === 'overview' && (
          <div className="space-y-5">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
              {[
                { lbl: 'Trial Balance Status', val: k?.isTrialBalanceBalanced ? 'BALANCED' : 'CHECK', sub: 'Double-entry Dr = Cr verified', color: k?.isTrialBalanceBalanced ? 'text-emerald-700' : 'text-rose-700' },
                { lbl: 'Total Revenue (GL)', val: `$${(k?.totalRevenue ?? 0).toLocaleString()}`, sub: `Gross Profit: $${(k?.grossProfit ?? 0).toLocaleString()}`, color: 'text-indigo-700' },
                { lbl: 'Output VAT Liability', val: `$${(k?.vatPayable ?? 0).toLocaleString()}`, sub: 'Account 2200 · Linked to GDT Tax', color: 'text-amber-700' },
                { lbl: 'Active Fiscal Period', val: overviewQ.data?.currentPeriod?.periodKey ?? '—', sub: `Status: ${overviewQ.data?.currentPeriod?.status ?? 'OPEN'} · ${k?.unmatchedBankTransactions ?? 0} unmatched bank tx`, color: 'text-sky-700' },
              ].map((c) => (
                <div key={c.lbl} className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                  <div className="text-[11px] font-bold uppercase text-outline">{c.lbl}</div>
                  <div className={cx('mt-1 font-metric-display text-2xl font-black', c.color)}>{c.val}</div>
                  <div className="mt-1 text-[11px] text-outline">{c.sub}</div>
                </div>
              ))}
            </div>

            <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-bold">Recent Automated &amp; Manual Journal Entries</h3>
                <Link to="/app/accounting/journals" className="text-xs font-bold text-primary hover:underline">View All Journals →</Link>
              </div>
              {(overviewQ.data?.recentEntries ?? []).length === 0 ? (
                <EmptyState
                  icon="post_add"
                  title="No journal entries posted yet"
                  description="Issue a Sales Invoice, collect a payment, record a supplier bill, or post a manual journal entry — AutoBooks automatically generates balanced double-entry records."
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-outline-variant/15 text-outline uppercase">
                      <tr>
                        <th className="py-2">Entry #</th>
                        <th className="py-2">Date</th>
                        <th className="py-2">Description</th>
                        <th className="py-2">Source</th>
                        <th className="py-2 text-right">Debit / Credit</th>
                        <th className="py-2 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-outline-variant/10">
                      {overviewQ.data!.recentEntries.map((e) => (
                        <tr key={e.id}>
                          <td className="py-2.5 font-code-mono font-bold text-primary">{e.entryNumber}</td>
                          <td className="py-2.5 font-code-mono text-outline">{new Date(e.entryDate).toISOString().slice(0, 10)}</td>
                          <td className="py-2.5 font-semibold">{e.description}</td>
                          <td className="py-2.5 font-code-mono text-[10px] text-outline">{e.sourceType}</td>
                          <td className="py-2.5 text-right font-code-mono font-bold">${e.totalDebit.toFixed(2)}</td>
                          <td className="py-2.5 text-right"><StatusPill status={e.status === 'POSTED' ? 'READY' : 'FAILED'} label={e.status} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ═══════════════ CHART OF ACCOUNTS ═══════════════ */}
        {section === 'coa' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
              <div className="flex flex-1 flex-wrap items-center gap-2.5">
                <div className="relative min-w-[220px] flex-1 max-w-sm">
                  <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[17px] text-outline" />
                  <input
                    value={coaSearch}
                    onChange={(e) => setCoaSearch(e.target.value)}
                    placeholder={km ? 'ស្វែងរកលេខកូដ ឬ ឈ្មោះគណនី...' : 'Search account code or name...'}
                    className="h-9 w-full rounded-full bg-surface-container-low pl-9 pr-8 text-xs font-medium text-on-surface ring-1 ring-outline-variant/25 focus:bg-white focus:outline-none focus:ring-2 focus:ring-primary/40"
                  />
                  {coaSearch && (
                    <button type="button" onClick={() => setCoaSearch('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-outline hover:text-on-surface">
                      <Icon name="close" className="text-[15px]" />
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {(['ALL', 'ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setCoaTypeFilter(t)}
                      className={cx(
                        'h-8 rounded-full px-3 text-[11px] font-bold transition-colors',
                        coaTypeFilter === t ? 'bg-primary text-white' : 'bg-surface-container-low text-on-surface-variant hover:bg-surface-container',
                      )}
                    >
                      {t === 'ALL' ? (km ? 'ទាំងអស់' : 'All') : t}
                    </button>
                  ))}
                </div>
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-surface-container-low px-3 py-1.5 text-[11px] font-semibold text-on-surface-variant">
                  <input type="checkbox" checked={coaNonZeroOnly} onChange={(e) => setCoaNonZeroOnly(e.target.checked)} className="rounded accent-primary" />
                  {km ? 'តែមានសមតុល្យ' : 'Active only'}
                </label>
              </div>
              <div className="flex items-center gap-2">
                <span className="font-code-mono text-[11px] text-outline">
                  {filteredAccounts.length} / {accounts.length}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    exportCsv(
                      'chart-of-accounts.csv',
                      ['Code', 'Account Name', 'Khmer Name', 'Type', 'Total Debit', 'Total Credit', 'Balance'],
                      filteredAccounts.map((a) => [a.code, a.name, a.nameKm ?? '', a.accountType, a.totalDebit.toFixed(2), a.totalCredit.toFixed(2), a.balance.toFixed(2)]),
                    )
                  }
                  className="inline-flex h-9 items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                >
                  <Icon name="download" className="text-[16px]" /> CSV
                </button>
                <button type="button" onClick={() => setCoaModal(true)} className="h-9 rounded-full bg-primary px-4 text-xs font-bold text-white shadow-xs hover:bg-primary/90">
                  + {km ? 'បន្ថែមគណនី' : 'Add Account'}
                </button>
              </div>
            </div>
            <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-sm">
              <div className="scroll-thin max-h-[62vh] overflow-auto">
                <table className="w-full min-w-[780px] border-collapse text-left text-xs">
                  <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50/95 text-[11px] font-bold uppercase tracking-wider text-slate-500 backdrop-blur">
                    <tr>
                      <SortTh label={km ? 'កូដ' : 'Code'} colKey="code" sort={coaSort} onSort={(k) => setCoaSort((s) => flipSort(s, k))} className="w-24 px-4 py-3" />
                      <SortTh label={km ? 'ឈ្មោះគណនី (EN / ខ្មែរ)' : 'Account Name (EN / ខ្មែរ)'} colKey="name" sort={coaSort} onSort={(k) => setCoaSort((s) => flipSort(s, k))} className="px-3 py-3" />
                      <SortTh label={km ? 'ប្រភេទ' : 'Type'} colKey="accountType" sort={coaSort} onSort={(k) => setCoaSort((s) => flipSort(s, k))} className="w-28 px-3 py-3" />
                      <SortTh label={km ? 'សរុបឥណពន្ធ' : 'Total Debit'} colKey="totalDebit" sort={coaSort} onSort={(k) => setCoaSort((s) => flipSort(s, k))} align="right" className="w-32 px-3 py-3" />
                      <SortTh label={km ? 'សរុបឥណទាន' : 'Total Credit'} colKey="totalCredit" sort={coaSort} onSort={(k) => setCoaSort((s) => flipSort(s, k))} align="right" className="w-32 px-3 py-3" />
                      <SortTh label={km ? 'សមតុល្យ' : 'Balance'} colKey="balance" sort={coaSort} onSort={(k) => setCoaSort((s) => flipSort(s, k))} align="right" className="w-36 px-4 py-3" />
                      <th className="w-20 px-3 py-3 text-right">{km ? 'សកម្មភាព' : 'Actions'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredAccounts.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-12 text-center text-slate-400">
                          {km ? 'រកមិនឃើញគណនីដែលត្រូវគ្នាទេ' : 'No matching accounts found.'}
                        </td>
                      </tr>
                    ) : (
                      filteredAccounts.map((a) => (
                        <tr
                          key={a.id}
                          onClick={() => {
                            setLedgerAccountId(a.id);
                            navigate('/app/accounting/ledger');
                          }}
                          className={cx(
                            'group cursor-pointer transition-colors even:bg-slate-50/40 hover:bg-blue-50/50',
                            a.isActive === false && 'opacity-45',
                          )}
                        >
                          <td className={cx('whitespace-nowrap px-4 py-2.5 font-code-mono font-bold text-blue-700', a.parentId && 'pl-8')}>{a.code}</td>
                          <td className={cx('px-3 py-2.5', a.parentId && 'pl-6')}>
                            <div className={cx('text-slate-900 group-hover:text-blue-700', a.parentId ? 'font-semibold' : 'font-bold')}>
                              {a.name}
                              {mappedTo.get(a.code) && (
                                <span className="ml-2 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-700 ring-1 ring-amber-200">
                                  {km ? 'ទៅ' : '→'} {mappedTo.get(a.code)}
                                </span>
                              )}
                              {a.isActive === false && <span className="ml-2 text-[10px] font-bold text-slate-400">{km ? 'បិទ' : 'off'}</span>}
                            </div>
                            {a.nameKm && <div className="font-khmer text-[11px] text-slate-500">{a.nameKm}</div>}
                            {a.nameZh && <div className="text-[11px] text-slate-500">{a.nameZh}</div>}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5">
                            <span className={cx('inline-flex rounded-full px-2.5 py-0.5 font-code-mono text-[10px] font-bold ring-1', coaTypeCls(a.accountType))}>
                              {a.accountType}
                            </span>
                          </td>
                          <td className={cx('whitespace-nowrap px-3 py-2.5 text-right font-code-mono tabular-nums', a.totalDebit === 0 ? 'text-slate-300' : 'text-slate-700')}>
                            {fmtMoney(a.totalDebit)}
                          </td>
                          <td className={cx('whitespace-nowrap px-3 py-2.5 text-right font-code-mono tabular-nums', a.totalCredit === 0 ? 'text-slate-300' : 'text-slate-700')}>
                            {fmtMoney(a.totalCredit)}
                          </td>
                          <td
                            className={cx(
                              'whitespace-nowrap px-4 py-2.5 text-right font-code-mono font-bold tabular-nums',
                              a.balance < 0 ? 'text-rose-600' : a.balance === 0 ? 'text-slate-400' : 'text-slate-900',
                            )}
                          >
                            {fmtMoney(a.balance)}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right" onClick={(ev) => ev.stopPropagation()}>
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                title={km ? 'មើលសៀវភៅធំ' : 'View General Ledger'}
                                onClick={() => {
                                  setLedgerAccountId(a.id);
                                  navigate('/app/accounting/ledger');
                                }}
                                className="rounded-lg p-1.5 text-slate-400 transition hover:bg-blue-50 hover:text-blue-600"
                              >
                                <Icon name="library_books" className="text-[15px]" />
                              </button>
                              <button
                                type="button"
                                title={km ? 'កែឈ្មោះ' : 'Edit account'}
                                onClick={() => setEditAcc({ id: a.id, code: a.code, name: a.name, nameKm: a.nameKm ?? '', nameZh: a.nameZh ?? '', isSystem: a.isSystem, isActive: a.isActive !== false })}
                                className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-800"
                              >
                                <Icon name="edit" className="text-[15px]" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                  {filteredAccounts.length > 0 && (
                    <tfoot className="sticky bottom-0 z-10 border-t-2 border-slate-200 bg-slate-50/95 font-bold backdrop-blur">
                      <tr>
                        <td colSpan={3} className="px-4 py-2.5 text-slate-700">
                          {km ? `សរុប (${filteredAccounts.length} គណនី)` : `Total (${filteredAccounts.length} accounts)`}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right font-code-mono text-slate-900 tabular-nums">
                          {fmtMoney(filteredAccounts.reduce((s, a) => s + a.totalDebit, 0))}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right font-code-mono text-slate-900 tabular-nums">
                          {fmtMoney(filteredAccounts.reduce((s, a) => s + a.totalCredit, 0))}
                        </td>
                        <td className="px-4 py-2.5 text-right font-code-mono text-slate-500">—</td>
                        <td />
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ═══════════════ JOURNAL ENTRIES ═══════════════ */}
        {section === 'journals' && (
          <div className="space-y-4">
            {/* Clean Search & Filter Toolbar */}
            <div className="rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="relative min-w-[240px] flex-1 max-w-md">
                  <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[17px] text-outline" />
                  <input
                    value={jeSearch}
                    onChange={(e) => setJeSearch(e.target.value)}
                    placeholder={km ? 'ស្វែងរក JE #, បរិយាយ, គណនី, ប្រភព ឬ អ្នកកត់ត្រា...' : 'Search JE #, description, account, memo, source...'}
                    className="h-9 w-full rounded-full bg-surface-container-low pl-10 pr-8 text-xs font-medium text-on-surface ring-1 ring-outline-variant/25 focus:bg-white focus:outline-none focus:ring-2 focus:ring-primary/40"
                  />
                  {jeSearch && (
                    <button type="button" onClick={() => setJeSearch('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-outline hover:text-on-surface">
                      <Icon name="close" className="text-[15px]" />
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {/* Status Filter Pills */}
                  <div className="inline-flex rounded-full bg-surface-container-low p-0.5 ring-1 ring-outline-variant/15">
                    {(
                      [
                        ['ALL', km ? `ទាំងអស់ (${journalStats.total})` : `All (${journalStats.total})`],
                        ['ACTIVE', km ? `សកម្ម (${journalStats.activeCount})` : `Active (${journalStats.activeCount})`],
                        ['REVERSED', km ? `បានត្រឡប់ (${journalStats.reversedCount})` : `Reversed / Audit (${journalStats.reversedCount})`],
                      ] as const
                    ).map(([st, lbl]) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setJeStatusFilter(st)}
                        className={cx(
                          'h-7 rounded-full px-3 text-[11px] font-bold transition-colors',
                          jeStatusFilter === st ? 'bg-primary text-white shadow-xs' : 'text-on-surface-variant hover:text-on-surface',
                        )}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>

                  {/* Source Filter */}
                  <select
                    value={jeSourceFilter}
                    onChange={(e) => setJeSourceFilter(e.target.value)}
                    className="h-8 rounded-full bg-surface-container-low px-3 text-[11px] font-bold text-on-surface ring-1 ring-outline-variant/25 focus:outline-none focus:ring-2 focus:ring-primary/40"
                  >
                    <option value="ALL">{km ? 'ប្រភពទាំងអស់' : 'All Sources'}</option>
                    {journalSources.map((src) => (
                      <option key={src} value={src}>
                        {formatSourceLabel(src)}
                      </option>
                    ))}
                  </select>

                  {/* Month Filter */}
                  <input
                    type="month"
                    value={jeMonthFilter}
                    onChange={(e) => setJeMonthFilter(e.target.value)}
                    className="h-8 rounded-full bg-surface-container-low px-3 font-code-mono text-[11px] font-bold text-on-surface ring-1 ring-outline-variant/25 focus:outline-none focus:ring-2 focus:ring-primary/40"
                  />
                  {(jeSearch || jeStatusFilter !== 'ALL' || jeSourceFilter !== 'ALL' || jeMonthFilter) && (
                    <button
                      type="button"
                      onClick={() => {
                        setJeSearch('');
                        setJeStatusFilter('ALL');
                        setJeSourceFilter('ALL');
                        setJeMonthFilter('');
                      }}
                      className="h-8 rounded-full px-2.5 text-[11px] font-bold text-rose-600 hover:bg-rose-50"
                    >
                      {km ? 'សម្អាត' : 'Reset'}
                    </button>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-outline-variant/10 pt-2.5 text-[11px] text-outline">
                <div className="flex flex-wrap items-center gap-3">
                  <span>
                    {km ? 'បង្ហាញ' : 'Showing'} <strong className="text-on-surface">{filteredJournals.length}</strong> / {allJournals.length} {km ? 'ប្រតិបត្តិការ' : 'entries'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {filteredJournals.length > 0 && (
                    <button
                      type="button"
                      onClick={toggleExpandAllJe}
                      className="inline-flex h-7 items-center gap-1 rounded-full bg-surface-container-low px-3 text-[11px] font-bold text-on-surface-variant hover:bg-surface-container"
                    >
                      <Icon name={allExpanded ? 'unfold_less' : 'unfold_more'} className="text-[14px]" />
                      {allExpanded ? (km ? 'បង្រួមទាំងអស់' : 'Collapse All') : (km ? 'ពង្រីកទាំងអស់' : 'Expand All')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setJeModal(true)}
                    className="inline-flex h-7 items-center gap-1 rounded-full bg-primary px-3.5 text-[11px] font-bold text-white shadow-xs hover:bg-primary/90"
                  >
                    <Icon name="add" className="text-[14px]" />
                    {km ? 'បញ្ចូលទិនានុប្បវត្តិ' : 'New Entry'}
                  </button>
                </div>
              </div>
            </div>

            {allJournals.length === 0 ? (
              <EmptyState icon="edit_note" title="No journal entries yet" action={<button type="button" onClick={() => setJeModal(true)} className="h-9 rounded-full bg-primary px-5 text-xs font-bold text-white">+ New Journal Entry</button>} />
            ) : filteredJournals.length === 0 ? (
              <EmptyState
                icon="search_off"
                title={km ? 'រកមិនឃើញទិនានុប្បវត្តិដែលត្រូវគ្នាទេ' : 'No journal entries match your search'}
                action={
                  <button
                    type="button"
                    onClick={() => {
                      setJeSearch('');
                      setJeStatusFilter('ALL');
                      setJeSourceFilter('ALL');
                      setJeMonthFilter('');
                    }}
                    className="h-9 rounded-full bg-surface-container-low px-5 text-xs font-bold text-on-surface hover:bg-surface-container"
                  >
                    {km ? 'បង្ហាញទាំងអស់វិញ' : 'Clear Filters'}
                  </button>
                }
              />
            ) : (
              <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-sm">
                <div className="scroll-thin max-h-[64vh] overflow-auto">
                  <table className="w-full min-w-[820px] border-collapse text-left text-xs">
                    <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50/95 text-[11px] font-bold uppercase tracking-wider text-slate-500 backdrop-blur">
                      <tr>
                        <th className="w-9 px-3 py-3" />
                        <SortTh label={km ? 'លេខ JE' : 'Journal #'} colKey="entryNumber" sort={jeSort} onSort={(k) => setJeSort((s) => flipSort(s, k))} className="px-3 py-3" />
                        <SortTh label={km ? 'កាលបរិច្ឆេទ' : 'Date'} colKey="entryDate" sort={jeSort} onSort={(k) => setJeSort((s) => flipSort(s, k))} className="px-3 py-3" />
                        <SortTh label={km ? 'បរិយាយ & ប្រភព' : 'Description & Source'} colKey="description" sort={jeSort} onSort={(k) => setJeSort((s) => flipSort(s, k))} className="px-3 py-3" />
                        <SortTh label={km ? 'ជួរ' : 'Lines'} colKey="lines" sort={jeSort} onSort={(k) => setJeSort((s) => flipSort(s, k))} align="center" className="px-3 py-3" />
                        <SortTh label={km ? 'ចំនួនទឹកប្រាក់' : 'Amount'} colKey="totalDebit" sort={jeSort} onSort={(k) => setJeSort((s) => flipSort(s, k))} align="right" className="px-3 py-3" />
                        <SortTh label={km ? 'ស្ថានភាព' : 'Status'} colKey="status" sort={jeSort} onSort={(k) => setJeSort((s) => flipSort(s, k))} align="center" className="px-3 py-3" />
                        <th className="px-4 py-3 text-right">{km ? 'សកម្មភាព' : 'Action'}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-outline-variant/10">
                      {sortedJournals.map((e) => {
                        const isOpen = !!expandedJeIds[e.id];
                        const isReversal = e.sourceType === 'REVERSAL';
                        const isReversed = e.status === 'REVERSED';
                        const canReverse = e.status === 'POSTED' && !isReversal;
                        return (
                          <Fragment key={e.id}>
                            <tr
                              onClick={() => toggleExpandJe(e.id)}
                              className={cx(
                                'cursor-pointer transition-colors hover:bg-primary/[0.04]',
                                isOpen && 'bg-primary/[0.03]',
                                (isReversed || isReversal) && 'opacity-70',
                              )}
                            >
                              <td className="px-3 py-3 text-center text-outline">
                                <Icon name={isOpen ? 'expand_more' : 'chevron_right'} className="text-[18px]" />
                              </td>
                              <td className="whitespace-nowrap px-3 py-3">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-code-mono font-black text-primary">{e.entryNumber}</span>
                                  <span className="rounded bg-surface-container-low px-1.5 py-0.5 font-code-mono text-[10px] font-bold text-on-surface-variant">{e.journal.code}</span>
                                </div>
                              </td>
                              <td className="whitespace-nowrap px-3 py-3 font-code-mono text-outline">
                                {new Date(e.entryDate).toISOString().slice(0, 10)}
                              </td>
                              <td className="px-3 py-3">
                                <div className="font-bold text-on-surface line-clamp-1">{e.description}</div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-outline">
                                  <span className="rounded-full bg-surface-container-low px-2 py-0.5 font-semibold text-on-surface-variant">
                                    {formatSourceLabel(e.sourceType)}
                                  </span>
                                  <span>· {e.postedByName || 'System'}</span>
                                </div>
                              </td>
                              <td className="whitespace-nowrap px-3 py-3 text-center font-code-mono text-outline">
                                {e.lines.length}
                              </td>
                              <td className="whitespace-nowrap px-3 py-3 text-right font-code-mono font-bold text-on-surface">
                                ${e.totalDebit.toFixed(2)}
                              </td>
                              <td className="whitespace-nowrap px-3 py-3 text-center">
                                {isReversal ? (
                                  <span className="inline-flex items-center rounded-full bg-amber-50 px-2.5 py-0.5 font-code-mono text-[10px] font-bold text-amber-800 ring-1 ring-amber-200/70">
                                    {km ? 'ត្រឡប់ (REVERSAL)' : 'REVERSAL'}
                                  </span>
                                ) : (
                                  <StatusPill status={e.status === 'POSTED' ? 'READY' : 'FAILED'} label={e.status} />
                                )}
                              </td>
                              <td className="whitespace-nowrap px-4 py-3 text-right" onClick={(ev) => ev.stopPropagation()}>
                                {canReverse ? (
                                  <button
                                    type="button"
                                    onClick={() => setRevEntry(e)}
                                    className="rounded-full bg-rose-50 px-3 py-1 text-[11px] font-bold text-rose-700 hover:bg-rose-100"
                                  >
                                    {km ? 'ត្រឡប់' : 'Reverse'}
                                  </button>
                                ) : (
                                  <span className="text-[11px] text-outline">—</span>
                                )}
                              </td>
                            </tr>

                            {isOpen && (
                              <tr className="bg-surface-container-low/40">
                                <td colSpan={8} className="px-6 py-3">
                                  <div className="overflow-hidden rounded-2xl bg-surface-container-lowest ring-1 ring-outline-variant/15">
                                    <table className="w-full text-left text-xs">
                                      <thead className="border-b border-outline-variant/10 bg-surface-container-low/50 text-[10px] uppercase text-outline">
                                        <tr>
                                          <th className="px-4 py-2">{km ? 'គណនី' : 'Account'}</th>
                                          <th className="px-3 py-2">{km ? 'កំណត់ចំណាំ' : 'Memo'}</th>
                                          <th className="px-3 py-2 text-right">Debit</th>
                                          <th className="px-4 py-2 text-right">Credit</th>
                                        </tr>
                                      </thead>
                                      <tbody className="divide-y divide-outline-variant/10">
                                        {e.lines.map((l) => (
                                          <tr key={l.id} className="hover:bg-surface-container-low/30">
                                            <td className="px-4 py-2 font-semibold">
                                              <span className="font-code-mono font-bold text-primary">{l.account.code}</span>{' '}
                                              <span>{l.account.name}</span>
                                              {km && l.account.nameKm && <span className="ml-1.5 font-khmer text-[11px] text-outline">({l.account.nameKm})</span>}
                                            </td>
                                            <td className="px-3 py-2 text-outline">{l.description || '—'}</td>
                                            <td className="px-3 py-2 text-right font-code-mono">{l.debit > 0 ? `$${l.debit.toFixed(2)}` : '—'}</td>
                                            <td className="px-4 py-2 text-right font-code-mono">{l.credit > 0 ? `$${l.credit.toFixed(2)}` : '—'}</td>
                                          </tr>
                                        ))}
                                      </tbody>
                                      <tfoot className="border-t border-outline-variant/15 bg-surface-container-low/40 font-code-mono font-bold">
                                        <tr>
                                          <td colSpan={2} className="px-4 py-2 text-[11px] text-outline">
                                            {km ? 'សរុបតុល្យភាព (Dr = Cr)' : 'Balanced Total (Dr = Cr)'}
                                          </td>
                                          <td className="px-3 py-2 text-right text-on-surface">${e.totalDebit.toFixed(2)}</td>
                                          <td className="px-4 py-2 text-right text-on-surface">${e.totalCredit.toFixed(2)}</td>
                                        </tr>
                                      </tfoot>
                                    </table>
                                  </div>
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ═══════════════ ACCOUNTS RECEIVABLE (AR) ═══════════════ */}
        {section === 'ar' && (
          <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-outline-variant/15 p-4">
              <div>
                <h3 className="text-sm font-bold">
                  {km ? 'អតិថិជនជំពាក់' : 'Accounts Receivable — customers owe'}:{' '}
                  <span className="font-code-mono text-rose-700">${(agingQ.data?.arTotal ?? 0).toFixed(2)}</span>
                </h3>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-outline">
                  <span>
                    {km ? 'ប្រាក់កក់បានទទួល' : 'Deposits received'}: <b className="font-code-mono text-emerald-700">${(agingQ.data?.arDepositTotal ?? 0).toFixed(2)}</b>
                  </span>
                  <span>
                    {km ? 'សម្រង់តម្លៃមិនទាន់លក់' : 'Quotations not sold yet'}: <b className="font-code-mono text-amber-700">${(agingQ.data?.quoteTotal ?? 0).toFixed(2)}</b>
                  </span>
                </div>
              </div>
              <Link to="/app/sales-invoices" className="text-xs font-bold text-primary hover:underline">
                {km ? 'ទទួលការបង់ប្រាក់ →' : 'Collect Payments →'}
              </Link>
            </div>
            {(agingQ.data?.arItems ?? []).length === 0 && (agingQ.data?.quoteItems ?? []).length === 0 ? (
              <EmptyState icon="verified" title={km ? 'អតិថិជនបានបង់គ្រប់ហើយ!' : 'All customer invoices are paid in full!'} />
            ) : (
              <table className="w-full text-left text-xs">
                <thead className="bg-surface-container-low/60 uppercase text-outline">
                  <tr>
                    <th className="px-4 py-3">{km ? 'ការបញ្ជាទិញ / សម្រង់តម្លៃ' : 'Order / Quotation'}</th>
                    <th className="px-3 py-3">{km ? 'អតិថិជន' : 'Customer'}</th>
                    <th className="px-3 py-3">{km ? 'ស្ថានភាព' : 'Status'}</th>
                    <th className="px-3 py-3">{km ? 'រយៈពេល' : 'Age'}</th>
                    <th className="px-3 py-3 text-right">{km ? 'សរុប' : 'Total'}</th>
                    <th className="px-3 py-3 text-right">{km ? 'ប្រាក់កក់' : 'Deposit'}</th>
                    <th className="px-3 py-3 text-right">{km ? 'នៅជំពាក់' : 'Still owed'}</th>
                    <th className="px-4 py-3 text-right" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/10">
                  {(agingQ.data?.arItems ?? []).map((i) => {
                    const deposit = i.deposit ?? i.paidAmount;
                    const isDeposit = (i.payState ?? (deposit > 0 ? 'DEPOSIT' : 'OWED')) === 'DEPOSIT';
                    return (
                      <tr key={i.id}>
                        <td className="px-4 py-2.5">
                          <button type="button" onClick={() => setArOrderId(i.id)} className="font-code-mono font-bold text-primary hover:underline" title={km ? 'បើកការបញ្ជាទិញ' : 'Open the order'}>
                            {i.orderNumber}
                          </button>
                          {i.quoteNumber && <div className="font-code-mono text-[10px] text-outline">{km ? 'ពីសម្រង់' : 'from'} {i.quoteNumber}</div>}
                        </td>
                        <td className="px-3 py-2.5 font-semibold">{i.customerName}</td>
                        <td className="px-3 py-2.5">
                          {isDeposit ? (
                            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[10px] font-bold text-amber-900">
                              {km ? 'កក់' : 'Deposit'} ${deposit.toFixed(2)}
                            </span>
                          ) : (
                            <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-[10px] font-bold text-rose-800">{km ? 'ជំពាក់' : 'Owe (ជំពាក់)'}</span>
                          )}
                          {i.status === 'PENDING' || i.invoiced === false ? (
                            <span className="ml-1.5 text-[10px] font-semibold text-outline">{km ? 'មិនទាន់ចេញវិក្កយបត្រ' : 'not invoiced yet'}</span>
                          ) : null}
                          {(i.credited ?? 0) > 0 && (
                            <span className="ml-1.5 text-[10px] font-semibold text-outline">
                              {km ? 'ឥណទាន' : 'credit note'} ${(i.credited ?? 0).toFixed(2)}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          <span className="rounded-full bg-surface-container-low px-2.5 py-0.5 font-code-mono text-[10px] font-bold text-on-surface-variant">
                            {i.bucket} {km ? 'ថ្ងៃ' : 'days'}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right font-code-mono">${i.grandTotal.toFixed(2)}</td>
                        <td className="px-3 py-2.5 text-right font-code-mono text-emerald-700">{deposit > 0 ? `$${deposit.toFixed(2)}` : '—'}</td>
                        <td className="px-3 py-2.5 text-right font-code-mono font-bold text-rose-700">${i.balance.toFixed(2)}</td>
                        <td className="px-4 py-2.5 text-right">
                          {i.invoiced === false ? (
                            <button
                              type="button"
                              onClick={() =>
                                setInvoiceTarget({
                                  id: i.id,
                                  orderNumber: i.orderNumber,
                                  customerName: i.customerName,
                                  currency: i.currency ?? 'USD',
                                  grandTotal: i.grandTotal,
                                  paidAmount: i.paidAmount,
                                  taxAmount: i.taxAmount ?? 0,
                                  stockDeducted: i.stockDeducted,
                                })
                              }
                              className="inline-flex h-7 items-center gap-1 rounded-full bg-indigo-600 px-3 text-[11px] font-bold text-white hover:bg-indigo-700"
                            >
                              <Icon name="receipt_long" className="text-[14px]" /> {km ? 'ចេញវិក្កយបត្រ' : 'Invoice & collect'}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setCollectTarget({ id: i.id, orderNumber: i.orderNumber, customerName: i.customerName, grandTotal: i.grandTotal, deposit, balance: i.balance })}
                              className="inline-flex h-7 items-center gap-1 rounded-full bg-emerald-600 px-3 text-[11px] font-bold text-white hover:bg-emerald-700"
                            >
                              <Icon name="payments" className="text-[14px]" /> {km ? 'ទទួលប្រាក់' : 'Collect'}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {(agingQ.data?.quoteItems ?? []).length > 0 && (
                    <tr className="bg-surface-container-low/50">
                      <td colSpan={8} className="px-4 py-2 text-[11px] font-bold text-on-surface-variant">
                        {km
                          ? 'សម្រង់តម្លៃថ្មី មិនទាន់លក់ និងមិនទាន់បង់ (មិនទាន់ចូលបញ្ជី)'
                          : 'New quotations — not sold and not paid yet (not in the books until invoiced)'}
                      </td>
                    </tr>
                  )}
                  {(agingQ.data?.quoteItems ?? []).map((q) => (
                    <tr key={q.id} className={cx(q.expired && 'opacity-50')}>
                      <td className="px-4 py-2.5">
                        <Link to={`/app/commerce?tab=quotations&quote=${q.id}`} className="font-code-mono font-bold text-primary hover:underline">
                          {q.quoteNumber}
                        </Link>
                      </td>
                      <td className="px-3 py-2.5 font-semibold">{q.customerName}</td>
                      <td className="px-3 py-2.5">
                        <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-[10px] font-bold text-rose-800">{km ? 'ជំពាក់' : 'Owe (ជំពាក់)'}</span>
                        <span className="ml-1.5 text-[10px] font-semibold text-outline">
                          {q.expired ? (km ? 'ផុតកំណត់' : 'expired') : q.status === 'ACCEPTED' ? (km ? 'យល់ព្រម' : 'accepted') : q.status === 'SENT' ? (km ? 'បានផ្ញើ' : 'sent') : km ? 'ព្រាង' : 'draft'}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-[10px] text-outline">{fmtDateTime(q.createdAt)}</td>
                      <td className="px-3 py-2.5 text-right font-code-mono">${q.grandTotal.toFixed(2)}</td>
                      <td className="px-3 py-2.5 text-right font-code-mono text-outline">—</td>
                      <td className="px-3 py-2.5 text-right font-code-mono font-bold text-rose-700">${q.balance.toFixed(2)}</td>
                      <td className="px-4 py-2.5 text-right">
                        <Link
                          to={`/app/commerce?tab=quotations&quote=${q.id}`}
                          className="inline-flex h-7 items-center gap-1 rounded-full bg-primary px-3 text-[11px] font-bold text-white hover:bg-primary/90"
                        >
                          <Icon name="request_quote" className="text-[14px]" /> {km ? 'លក់ / ទទួលកក់' : 'Sell / take deposit'}
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {/* ═══════════════ ACCOUNTS PAYABLE & EXPENSES ═══════════════ */}
        {(section === 'ap' || section === 'expenses') && (
          <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
            <div className="flex items-center justify-between border-b border-outline-variant/15 p-4">
              <h3 className="text-sm font-bold">{section === 'ap' ? 'Accounts Payable & Supplier Bills' : 'Expense Management & Approvals'}</h3>
              <button type="button" onClick={() => (setBillAccId(expenseAccounts[0]?.id ?? ''), setBillModal(true))} className="h-8 rounded-full bg-primary px-4 text-xs font-bold text-white">+ New Bill / Expense</button>
            </div>
            {(billsQ.data?.items ?? []).length === 0 ? (
              <EmptyState icon="receipt_long" title="No supplier bills or expenses recorded yet" description="Record supplier bills or operating expenses — AutoBooks automatically posts Dr Expense/Inventory + Input VAT and Cr Accounts Payable." />
            ) : (
              <div className="scroll-thin max-h-[62vh] overflow-auto">
                <table className="w-full min-w-[760px] border-collapse text-left text-xs">
                  <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50/95 text-[11px] font-bold uppercase tracking-wider text-slate-500 backdrop-blur">
                    <tr>
                      <SortTh label="Bill #" colKey="billNumber" sort={apSort} onSort={(k) => setApSort((s) => flipSort(s, k))} className="px-4 py-3" />
                      <SortTh label="Supplier & Account" colKey="supplierName" sort={apSort} onSort={(k) => setApSort((s) => flipSort(s, k))} className="px-3 py-3" />
                      <SortTh label="Total" colKey="totalAmount" sort={apSort} onSort={(k) => setApSort((s) => flipSort(s, k))} align="right" className="px-3 py-3" />
                      <SortTh label="Paid" colKey="paidAmount" sort={apSort} onSort={(k) => setApSort((s) => flipSort(s, k))} align="right" className="px-3 py-3" />
                      <SortTh label="Status" colKey="status" sort={apSort} onSort={(k) => setApSort((s) => flipSort(s, k))} className="px-3 py-3" />
                      <th className="px-4 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {[...billsQ.data!.items]
                      .sort((a, b) => {
                        const m = apSort.dir === 'asc' ? 1 : -1;
                        switch (apSort.key) {
                          case 'supplierName': return a.supplierName.localeCompare(b.supplierName) * m;
                          case 'totalAmount': return (a.totalAmount - b.totalAmount) * m;
                          case 'paidAmount': return (a.paidAmount - b.paidAmount) * m;
                          case 'status': return a.status.localeCompare(b.status) * m;
                          default: return a.billNumber.localeCompare(b.billNumber) * m;
                        }
                      })
                      .map((b) => (
                      <tr key={b.id} className="transition-colors even:bg-slate-50/40 hover:bg-blue-50/50">
                        <td className="whitespace-nowrap px-4 py-2.5 font-code-mono font-bold text-blue-700">{b.billNumber}</td>
                        <td className="px-3 py-2.5"><div className="font-bold text-slate-900">{b.supplierName}</div><div className="font-code-mono text-[10px] text-slate-500">{b.expenseAccount.code} {b.expenseAccount.name}</div></td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right font-code-mono font-bold tabular-nums">{fmtMoney(b.totalAmount)}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right font-code-mono text-emerald-700 tabular-nums">{fmtMoney(b.paidAmount)}</td>
                        <td className="px-3 py-2.5"><StatusPill status={b.status === 'PAID' ? 'READY' : b.status === 'PARTIAL' || b.status === 'DRAFT' ? 'QUEUED' : 'FAILED'} label={b.status === 'DRAFT' ? 'WAITING APPROVAL' : b.status} /></td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-right">
                          {b.status === 'DRAFT' && (
                            <span className="inline-flex gap-1">
                              <button type="button" disabled={decideBillMut.isPending} onClick={() => decideBillMut.mutate({ id: b.id, action: 'approve' })} className="rounded-full bg-blue-100 px-3 py-1 font-bold text-blue-800 hover:bg-blue-200">Approve</button>
                              <button type="button" disabled={decideBillMut.isPending} onClick={() => decideBillMut.mutate({ id: b.id, action: 'reject' })} className="rounded-full bg-rose-100 px-3 py-1 font-bold text-rose-800 hover:bg-rose-200">Reject</button>
                            </span>
                          )}
                          {b.status !== 'PAID' && b.status !== 'VOIDED' && b.status !== 'DRAFT' && (
                            <button type="button" onClick={() => (setPayBill(b), setPayBillAmt(String(Math.max(0, Number((b.totalAmount - b.paidAmount).toFixed(2))))))} className="rounded-full bg-emerald-100 px-3 py-1 font-bold text-emerald-800 hover:bg-emerald-200">Pay Bill</button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ═══════════════ CASH & BANK RECONCILIATION ═══════════════ */}
        {section === 'bank' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {(bankQ.data?.accounts ?? []).map((ba) => (
                <div key={ba.id} className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-sm font-bold">{ba.name}</div>
                      <div className="font-code-mono text-[10px] text-outline">{ba.bankName} · GL {ba.ledgerAccount.code}</div>
                    </div>
                    <div className="font-metric-display text-2xl font-black text-emerald-700">${ba.ledgerBalance.toLocaleString()}</div>
                  </div>
                </div>
              ))}
            </div>
            <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
              <div className="flex items-center justify-between border-b border-outline-variant/15 p-4">
                <h3 className="text-sm font-bold">Bank Statement Transactions &amp; Reconciliation</h3>
                <button type="button" onClick={() => (setBankAccId(bankQ.data?.accounts[0]?.id ?? ''), setBankTxModal(true))} className="h-8 rounded-full bg-primary px-4 text-xs font-bold text-white">+ Import / Add Bank Tx</button>
              </div>
              {(bankQ.data?.transactions ?? []).length === 0 ? (
                <EmptyState icon="account_balance" title="No bank statement lines imported yet" />
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-surface-container-low/60 uppercase text-outline">
                    <tr>
                      <th className="px-4 py-3">Date / Account</th>
                      <th className="px-3 py-3">Description</th>
                      <th className="px-3 py-3 text-right">Amount</th>
                      <th className="px-3 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Match to Ledger</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline-variant/10">
                    {bankQ.data!.transactions.map((t) => (
                      <tr key={t.id}>
                        <td className="px-4 py-2.5"><div className="font-bold">{t.bankAccount.name}</div><div className="font-code-mono text-[10px] text-outline">{new Date(t.txDate).toISOString().slice(0, 10)}</div></td>
                        <td className="px-3 py-2.5">{t.description}</td>
                        <td className={cx('px-3 py-2.5 text-right font-code-mono font-bold', t.amount >= 0 ? 'text-emerald-700' : 'text-rose-700')}>{t.amount >= 0 ? `+$${t.amount.toFixed(2)}` : `-$${Math.abs(t.amount).toFixed(2)}`}</td>
                        <td className="px-3 py-2.5"><StatusPill status={t.status === 'MATCHED' ? 'READY' : 'QUEUED'} label={t.status} /></td>
                        <td className="px-4 py-2.5 text-right">
                          {t.status === 'UNMATCHED' && (journalsQ.data?.items ?? []).length > 0 && (
                            <select
                              defaultValue=""
                              onChange={(e) => e.target.value && matchBankMut.mutate({ txId: t.id, journalEntryId: e.target.value })}
                              className="h-8 rounded-lg bg-surface-container-low px-2 text-[11px]"
                            >
                              <option value="">Match journal…</option>
                              {(journalsQ.data?.items ?? []).filter((j) => j.status === 'POSTED').map((j) => (
                                <option key={j.id} value={j.id}>{j.entryNumber} (${j.totalDebit.toFixed(2)})</option>
                              ))}
                            </select>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {/* ═══════════════ GENERAL LEDGER ═══════════════ */}
        {section === 'ledger' && (() => {
          const allLedger = ledgerQ.data?.items ?? [];
          const q = ledgerSearch.trim().toLowerCase();
          const filteredLedgerBase = q
            ? allLedger.filter(
                (l) =>
                  l.entryNumber.toLowerCase().includes(q) ||
                  l.accountCode.toLowerCase().includes(q) ||
                  l.accountName.toLowerCase().includes(q) ||
                  l.description.toLowerCase().includes(q),
              )
            : allLedger;
          const lm = ledgerSort.dir === 'asc' ? 1 : -1;
          const filteredLedger = [...filteredLedgerBase].sort((a, b) => {
            switch (ledgerSort.key) {
              case 'accountCode': return a.accountCode.localeCompare(b.accountCode) * lm;
              case 'description': return a.description.localeCompare(b.description) * lm;
              case 'debit': return (a.debit - b.debit) * lm;
              case 'credit': return (a.credit - b.credit) * lm;
              case 'runningBalance': return (a.runningBalance - b.runningBalance) * lm;
              case 'entryDate':
              default: return (new Date(a.entryDate).getTime() - new Date(b.entryDate).getTime()) * lm;
            }
          });
          const totalLedgerDr = filteredLedger.reduce((s, l) => s + l.debit, 0);
          const totalLedgerCr = filteredLedger.reduce((s, l) => s + l.credit, 0);
          return (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-sm">
                <div className="flex flex-wrap items-center gap-2.5">
                  <select value={ledgerAccountId} onChange={(e) => setLedgerAccountId(e.target.value)} className="h-9 w-72 rounded-xl border border-slate-200 bg-slate-50/70 px-3 text-xs font-semibold text-slate-800 focus:border-blue-400 focus:bg-white focus:outline-none">
                    <option value="">{km ? 'គណនីសៀវភៅធំទាំងអស់' : 'All Ledger Accounts'}</option>
                    {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}
                  </select>
                  <div className="relative">
                    <Icon name="search" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[16px] text-slate-400" />
                    <input
                      value={ledgerSearch}
                      onChange={(e) => setLedgerSearch(e.target.value)}
                      placeholder={km ? 'ស្វែងរក JE, គណនី ឬបរិយាយ…' : 'Search JE #, account, memo…'}
                      className="h-9 w-60 rounded-xl border border-slate-200 bg-slate-50/70 pl-8 pr-3 text-xs text-slate-800 focus:border-blue-400 focus:bg-white focus:outline-none"
                    />
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-code-mono text-xs text-slate-500">{filteredLedger.length} {km ? 'ជួរ' : 'rows'}</span>
                  <button
                    type="button"
                    disabled={filteredLedger.length === 0}
                    onClick={() =>
                      exportCsv(
                        'general-ledger.csv',
                        ['Entry #', 'Date', 'Account Code', 'Account Name', 'Description', 'Debit', 'Credit', 'Running Balance'],
                        filteredLedger.map((l) => [l.entryNumber, new Date(l.entryDate).toISOString().slice(0, 10), l.accountCode, l.accountName, l.description, l.debit.toFixed(2), l.credit.toFixed(2), l.runningBalance.toFixed(2)]),
                      )
                    }
                    className="inline-flex h-9 items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-45"
                  >
                    <Icon name="download" className="text-[16px]" /> CSV
                  </button>
                </div>
              </div>
              <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-sm">
                {ledgerQ.isPending ? (
                  <div className="p-5"><Skeleton className="h-44 rounded-2xl" /></div>
                ) : filteredLedger.length === 0 ? (
                  <EmptyState icon="library_books" title={km ? 'គ្មានទិន្នន័យសៀវភៅធំទេ' : 'General Ledger is empty'} />
                ) : (
                  <div className="scroll-thin max-h-[64vh] overflow-auto">
                    <table className="w-full min-w-[780px] border-collapse text-left text-xs">
                      <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50/95 text-[11px] font-bold uppercase tracking-wider text-slate-500 backdrop-blur">
                        <tr>
                          <SortTh label={km ? 'លេខ JE / ថ្ងៃ' : 'Date / Entry #'} colKey="entryDate" sort={ledgerSort} onSort={(k) => setLedgerSort((s) => flipSort(s, k))} className="w-36 px-4 py-3" />
                          <SortTh label={km ? 'គណនី' : 'Account'} colKey="accountCode" sort={ledgerSort} onSort={(k) => setLedgerSort((s) => flipSort(s, k))} className="w-56 px-3 py-3" />
                          <SortTh label={km ? 'បរិយាយ' : 'Description'} colKey="description" sort={ledgerSort} onSort={(k) => setLedgerSort((s) => flipSort(s, k))} className="px-3 py-3" />
                          <SortTh label={km ? 'ឥណពន្ធ' : 'Debit'} colKey="debit" sort={ledgerSort} onSort={(k) => setLedgerSort((s) => flipSort(s, k))} align="right" className="w-28 px-3 py-3" />
                          <SortTh label={km ? 'ឥណទាន' : 'Credit'} colKey="credit" sort={ledgerSort} onSort={(k) => setLedgerSort((s) => flipSort(s, k))} align="right" className="w-28 px-3 py-3" />
                          <SortTh label={km ? 'សមតុល្យបន្ត' : 'Running Bal.'} colKey="runningBalance" sort={ledgerSort} onSort={(k) => setLedgerSort((s) => flipSort(s, k))} align="right" className="w-32 px-4 py-3" />
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredLedger.map((l) => (
                          <tr key={l.id} className="transition-colors even:bg-slate-50/40 hover:bg-blue-50/50">
                            <td className="whitespace-nowrap px-4 py-2.5">
                              <div className="font-code-mono font-bold text-blue-700">{l.entryNumber}</div>
                              <div className="text-[10.5px] text-slate-400">{new Date(l.entryDate).toISOString().slice(0, 10)}</div>
                            </td>
                            <td className="px-3 py-2.5 font-semibold text-slate-800">
                              <span className="font-code-mono text-blue-700">{l.accountCode}</span> {l.accountName}
                            </td>
                            <td className="px-3 py-2.5 text-slate-600">{l.description}</td>
                            <td className={cx('whitespace-nowrap px-3 py-2.5 text-right font-code-mono tabular-nums', l.debit > 0 ? 'font-semibold text-slate-800' : 'text-slate-300')}>
                              {l.debit > 0 ? fmtMoney(l.debit) : '—'}
                            </td>
                            <td className={cx('whitespace-nowrap px-3 py-2.5 text-right font-code-mono tabular-nums', l.credit > 0 ? 'font-semibold text-slate-800' : 'text-slate-300')}>
                              {l.credit > 0 ? fmtMoney(l.credit) : '—'}
                            </td>
                            <td className={cx('whitespace-nowrap px-4 py-2.5 text-right font-code-mono font-bold tabular-nums', l.runningBalance < 0 ? 'text-rose-600' : 'text-slate-900')}>
                              {fmtMoney(l.runningBalance)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="sticky bottom-0 z-10 border-t-2 border-slate-200 bg-slate-50/95 font-bold backdrop-blur">
                        <tr>
                          <td colSpan={3} className="px-4 py-2.5 text-slate-700">
                            {km ? `សរុប (${filteredLedger.length} ប្រតិបត្តិការ)` : `Total (${filteredLedger.length} entries)`}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right font-code-mono text-slate-900 tabular-nums">{fmtMoney(totalLedgerDr)}</td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right font-code-mono text-slate-900 tabular-nums">{fmtMoney(totalLedgerCr)}</td>
                          <td className="whitespace-nowrap px-4 py-2.5 text-right font-code-mono text-blue-700 tabular-nums">
                            {fmtMoney(filteredLedger[filteredLedger.length - 1]?.runningBalance ?? 0)}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </div>
            </div>
          );
        })()}

        {/* ═══════════════ FINANCIAL REPORTS (P&L, BS, TB, CF + PDF) ═══════════════ */}
        {section === 'reports' && (
          <FinancialReportsPanel
            companyName={activeCompany?.name || 'Company'}
            framework={overviewQ.data?.setting?.framework || 'CIFRS for SMEs'}
            exchangeRateKhr={overviewQ.data?.setting?.defaultExchangeRateKhr || 4100}
            km={km}
            reportTab={reportTab}
            setReportTab={setReportTab}
            pnlPeriod={pnlPeriod}
            setPnlPeriod={setPnlPeriod}
            docStyle={docStyle}
            setDocStyle={setDocStyle}
            pnl={pnlQ.data}
            bs={bsQ.data}
            tb={tbQ.data}
            cf={cfQ.data}
            onDrillAccount={(accountId) => {
              setLedgerAccountId(accountId);
              navigate('/app/accounting/ledger');
            }}
            onOpenClose={() => navigate('/app/accounting/close')}
          />
        )}

        {/* ═══════════════ PERIOD CLOSING ═══════════════ */}
        {section === 'periods' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15 text-xs">
              <div className="font-bold">{km ? 'ការបិទការិយបរិច្ឆេទគណនេយ្យ' : 'Accounting Periods'}</div>
              <div className="flex gap-2">
                <input value={newPeriodKey} onChange={(e) => setNewPeriodKey(e.target.value)} placeholder="YYYY-MM" className="h-8 w-28 rounded-xl bg-surface-container-low px-2.5 font-code-mono" />
                <button type="button" onClick={() => void api('/accounting/periods', { method: 'POST', body: { periodKey: newPeriodKey } }).then(() => (toast.success('Period ready'), invalidate())).catch((e) => toast.error(errorMessage(e)))} className="h-8 rounded-full bg-primary px-3.5 font-bold text-white">+ Add Period</button>
              </div>
            </div>
            <div className="overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
              <table className="w-full text-left text-xs">
                <thead className="bg-surface-container-low/60 uppercase text-outline">
                  <tr>
                    <th className="px-4 py-3">Period</th>
                    <th className="px-3 py-3">Journal Entries</th>
                    <th className="px-3 py-3">Status</th>
                    <th className="px-3 py-3">Closed By</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/10">
                  {(periodsQ.data?.items ?? []).map((p) => (
                    <tr key={p.id}>
                      <td className="px-4 py-3 font-code-mono font-bold text-primary">{p.periodKey}</td>
                      <td className="px-3 py-3 font-code-mono">{p._count.entries}</td>
                      <td className="px-3 py-3"><StatusPill status={p.status === 'OPEN' ? 'READY' : 'FAILED'} label={p.status} /></td>
                      <td className="px-3 py-3 text-outline">{p.closedByName ? `${p.closedByName} (${fmtDateTime(p.closedAt!)})` : '—'}</td>
                      <td className="px-4 py-3 text-right">
                        {p.status === 'OPEN' ? (
                          <button type="button" onClick={() => closePeriodMut.mutate(p.id)} className="rounded-full bg-amber-100 px-3 py-1 font-bold text-amber-900">Close &amp; Lock Period</button>
                        ) : (
                          <button type="button" onClick={() => reopenPeriodMut.mutate(p.id)} className="rounded-full bg-surface-container px-3 py-1 font-bold">Reopen</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ═══════════════ SETTINGS & POSTING RULES ═══════════════ */}
        {section === 'settings' && settingsQ.data && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="space-y-4 rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 lg:col-span-5 text-xs">
              <h3 className="text-sm font-bold">Cambodia Accounting Policy &amp; Automation</h3>
              <div className="space-y-3">
                <div>
                  <label className="font-bold">Accounting Framework</label>
                  <select
                    value={settingsQ.data.setting.framework}
                    onChange={(e) => updateSettingsMut.mutate({ framework: e.target.value })}
                    className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3"
                  >
                    <option value="CIFRS_SME">CIFRS for SMEs (Cambodia ACAR)</option>
                    <option value="CIFRS">Full CIFRS</option>
                    <option value="CASH_BASIS">Simplified Cash Basis</option>
                  </select>
                </div>
                <div>
                  <label className="font-bold">Tuition Recognition Policy</label>
                  <select
                    value={settingsQ.data.setting.tuitionRecognition}
                    onChange={(e) => updateSettingsMut.mutate({ tuitionRecognition: e.target.value })}
                    className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3"
                  >
                    <option value="EARNED_IMMEDIATELY">Recognize Tuition Revenue Immediately (4200)</option>
                    <option value="DEFERRED_REVENUE">Record as Deferred Tuition Revenue (2300)</option>
                  </select>
                </div>
                {(
                  [
                    ['autoPostSales', 'Auto-post Sales Invoices (AR + Revenue + Output VAT)'],
                    ['autoPostPayments', 'Auto-post Verified Customer Payments (Cash/Bank -> AR)'],
                    ['autoPostCogs', 'Auto-post Inventory COGS on Order Dispatch'],
                    ['autoPostTuition', 'Auto-post Short Course Tuition Enrollments'],
                  ] as const
                ).map(([field, lbl]) => (
                  <label key={field} className="flex items-center justify-between rounded-2xl bg-surface-container-low/70 px-3 py-2.5 font-semibold">
                    <span>{lbl}</span>
                    <input
                      type="checkbox"
                      checked={Boolean(settingsQ.data!.setting[field])}
                      onChange={(e) => updateSettingsMut.mutate({ [field]: e.target.checked })}
                      className="h-4 w-4 accent-primary"
                    />
                  </label>
                ))}
              </div>
            </div>
            <div className="space-y-4 rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 lg:col-span-7 text-xs">
              <h3 className="text-sm font-bold">Deterministic Posting Rules</h3>
              <div className="space-y-2">
                {settingsQ.data.rules.map((r) => (
                  <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-surface-container-low/60 px-3.5 py-2.5">
                    <div>
                      <div className="font-bold text-on-surface">{km && r.nameKm ? r.nameKm : r.name}</div>
                      <div className="font-code-mono text-[10px] text-outline">{r.triggerEvent}</div>
                    </div>
                    <div className="font-code-mono text-[11px] font-bold">
                      <span className="text-indigo-700">Dr {r.debitAccountCode}</span> · <span className="text-emerald-700">Cr {r.creditAccountCode}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <PostingAccountsPanel km={km} />
          </div>
        )}
      </div>

      <CollectPaymentModal target={collectTarget} onClose={() => setCollectTarget(null)} onDone={invalidate} />
      <MakeInvoiceModal order={invoiceTarget} onClose={() => setInvoiceTarget(null)} onDone={invalidate} />
      <OrderDetailDrawer orderId={arOrderId} onClose={() => (setArOrderId(null), invalidate())} />

      {/* Edit account names */}
      <Modal open={Boolean(editAcc)} onClose={() => setEditAcc(null)} title={editAcc ? `${editAcc.code} — ${km ? 'កែឈ្មោះគណនី' : 'Edit account'}` : ''}>
        {editAcc && (
          <div className="space-y-3 text-xs">
            <input value={editAcc.name} onChange={(e) => setEditAcc({ ...editAcc, name: e.target.value })} placeholder="Account Name (EN) *" className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
            <input value={editAcc.nameKm} onChange={(e) => setEditAcc({ ...editAcc, nameKm: e.target.value })} placeholder="ឈ្មោះគណនី (ខ្មែរ)" className="h-9 w-full rounded-xl bg-surface-container-low px-3 font-khmer" />
            <input value={editAcc.nameZh} onChange={(e) => setEditAcc({ ...editAcc, nameZh: e.target.value })} placeholder="账户名称（中文）" className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
            {!editAcc.isSystem && (
              <label className="flex items-center gap-2 font-semibold">
                <input type="checkbox" checked={editAcc.isActive} onChange={(e) => setEditAcc({ ...editAcc, isActive: e.target.checked })} className="h-4 w-4 accent-primary" />
                {km ? 'កំពុងប្រើ' : 'In use (untick to hide it from pickers)'}
              </label>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditAcc(null)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
              <button
                type="button"
                disabled={editAcc.name.trim().length < 2 || editAccMut.isPending}
                onClick={() => editAccMut.mutate({ name: editAcc.name.trim(), nameKm: editAcc.nameKm.trim() || null, nameZh: editAcc.nameZh.trim() || null, ...(editAcc.isSystem ? {} : { isActive: editAcc.isActive }) })}
                className="h-9 rounded-full bg-primary px-5 font-bold text-white disabled:opacity-45"
              >
                Save
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Manual Double-Entry Journal Modal */}
      <Modal open={jeModal} onClose={() => setJeModal(false)} title="Post Manual Double-Entry Journal" wide>
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <input type="date" value={jeDate} onChange={(e) => setJeDate(e.target.value)} className="h-9 rounded-xl bg-surface-container-low px-3" />
            <input value={jeDesc} onChange={(e) => setJeDesc(e.target.value)} placeholder="Journal description *" className="h-9 rounded-xl bg-surface-container-low px-3 sm:col-span-2" />
          </div>
          <div className="space-y-2 rounded-2xl bg-surface-container-low/60 p-3">
            <div className="flex items-center justify-between">
              <span className="font-bold">Debit &amp; Credit Lines (Must Balance)</span>
              <button type="button" onClick={() => setJeLines((p) => [...p, { accountCode: '6400', debit: '0', credit: '0', description: '' }])} className="font-bold text-primary">+ Add Line</button>
            </div>
            {jeLines.map((l, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2">
                <select value={l.accountCode} onChange={(e) => setJeLines((p) => p.map((x, i) => (i === idx ? { ...x, accountCode: e.target.value } : x)))} className="col-span-5 h-8 rounded-lg bg-white px-2">
                  {accounts.map((a) => <option key={a.code} value={a.code}>{a.code} — {a.name}</option>)}
                </select>
                <input type="number" step="any" value={l.debit} onChange={(e) => setJeLines((p) => p.map((x, i) => (i === idx ? { ...x, debit: e.target.value } : x)))} placeholder="Debit" className="col-span-3 h-8 rounded-lg bg-white px-2 font-code-mono" />
                <input type="number" step="any" value={l.credit} onChange={(e) => setJeLines((p) => p.map((x, i) => (i === idx ? { ...x, credit: e.target.value } : x)))} placeholder="Credit" className="col-span-3 h-8 rounded-lg bg-white px-2 font-code-mono" />
                <button type="button" onClick={() => setJeLines((p) => p.filter((_, i) => i !== idx))} className="col-span-1 text-error"><Icon name="close" className="text-[16px]" /></button>
              </div>
            ))}
            <div className="flex items-center justify-between border-t pt-2 font-code-mono font-bold">
              <span>Dr: ${jeTotals.d.toFixed(2)} · Cr: ${jeTotals.c.toFixed(2)}</span>
              <span className={jeTotals.balanced ? 'text-emerald-700' : 'text-rose-700'}>{jeTotals.balanced ? '✓ BALANCED' : '✗ UNBALANCED'}</span>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setJeModal(false)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
            <button type="button" disabled={!jeTotals.balanced || !jeDesc.trim() || postJeMut.isPending} onClick={() => postJeMut.mutate()} className="h-9 rounded-full bg-primary px-5 font-bold text-white disabled:opacity-45">Post to General Ledger</button>
          </div>
        </div>
      </Modal>

      {/* Reverse Journal Modal */}
      <Modal open={Boolean(revEntry)} onClose={() => setRevEntry(null)} title="Reverse Posted Journal Entry">
        {revEntry && (
          <div className="space-y-3 text-xs">
            <p className="text-outline">Posted entries are immutable. Reversing <strong>{revEntry.entryNumber}</strong> creates an equal and opposite mirror entry.</p>
            <input value={revReason} onChange={(e) => setRevReason(e.target.value)} placeholder="Reason for reversal *" className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRevEntry(null)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
              <button type="button" disabled={revReason.trim().length < 3 || revJeMut.isPending} onClick={() => revJeMut.mutate()} className="h-9 rounded-full bg-rose-600 px-5 font-bold text-white">Post Reversal</button>
            </div>
          </div>
        )}
      </Modal>

      {/* Add Account Modal */}
      <Modal open={coaModal} onClose={() => setCoaModal(false)} title="Add Account to Chart of Accounts">
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-2">
            <input value={accCode} onChange={(e) => setAccCode(e.target.value)} placeholder="Code (e.g. 6500) *" className="h-9 rounded-xl bg-surface-container-low px-3 font-code-mono" />
            <select value={accType} onChange={(e) => setAccType(e.target.value as typeof accType)} className="h-9 rounded-xl bg-surface-container-low px-3">
              <option value="ASSET">Asset</option>
              <option value="LIABILITY">Liability</option>
              <option value="EQUITY">Equity</option>
              <option value="REVENUE">Revenue</option>
              <option value="EXPENSE">Expense</option>
            </select>
          </div>
          <input value={accName} onChange={(e) => setAccName(e.target.value)} placeholder="Account Name (EN) *" className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
          <input value={accNameKm} onChange={(e) => setAccNameKm(e.target.value)} placeholder="Account Name (Khmer)" className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
          <input value={accNameZh} onChange={(e) => setAccNameZh(e.target.value)} placeholder="账户名称（中文）/ Account Name (Chinese)" className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setCoaModal(false)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
            <button type="button" disabled={!accCode.trim() || !accName.trim() || createAccMut.isPending} onClick={() => createAccMut.mutate()} className="h-9 rounded-full bg-primary px-5 font-bold text-white">Save Account</button>
          </div>
        </div>
      </Modal>

      {/* Record Supplier Bill / Expense Modal */}
      <Modal open={billModal} onClose={() => setBillModal(false)} title="Record Supplier Bill / Operating Expense">
        <div className="space-y-3 text-xs">
          <input value={billSupplier} onChange={(e) => setBillSupplier(e.target.value)} placeholder="Supplier / Vendor Name *" className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
          <div className="grid grid-cols-2 gap-2">
            <select value={billCat} onChange={(e) => setBillCat(e.target.value as typeof billCat)} className="h-9 rounded-xl bg-surface-container-low px-3">
              <option value="EXPENSE">General Expense</option>
              <option value="INVENTORY">Inventory Purchase</option>
              <option value="RENT">Rent</option>
              <option value="UTILITY">Utilities</option>
              <option value="SERVICE">Service</option>
            </select>
            <select value={billAccId} onChange={(e) => setBillAccId(e.target.value)} className="h-9 rounded-xl bg-surface-container-low px-3">
              {expenseAccounts.map((a) => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <input type="number" step="any" value={billSub} onChange={(e) => setBillSub(e.target.value)} placeholder="Subtotal ($) *" className="h-9 rounded-xl bg-surface-container-low px-3 font-code-mono" />
            <input type="number" step="any" value={billTax} onChange={(e) => setBillTax(e.target.value)} placeholder="Input VAT ($)" className="h-9 rounded-xl bg-surface-container-low px-3 font-code-mono" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setBillModal(false)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
            <button type="button" disabled={!billSupplier.trim() || !billSub || !billAccId || createBillMut.isPending} onClick={() => createBillMut.mutate()} className="h-9 rounded-full bg-primary px-5 font-bold text-white">Approve &amp; Post AP Journal</button>
          </div>
        </div>
      </Modal>

      {/* Pay Supplier Bill Modal */}
      <Modal open={Boolean(payBill)} onClose={() => setPayBill(null)} title="Pay Supplier Bill (Clear AP)">
        {payBill && (
          <div className="space-y-3 text-xs">
            <p className="text-outline">Paying <strong>{payBill.billNumber}</strong> ({payBill.supplierName}) — Balance: <strong>${(payBill.totalAmount - payBill.paidAmount).toFixed(2)}</strong></p>
            <input type="number" step="any" value={payBillAmt} onChange={(e) => setPayBillAmt(e.target.value)} className="h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" />
            <select value={payBillMethod} onChange={(e) => setPayBillMethod(e.target.value as typeof payBillMethod)} className="h-9 w-full rounded-xl bg-surface-container-low px-3">
              <option value="BANK_TRANSFER">Bank Transfer</option>
              <option value="KHQR">Bakong KHQR</option>
              <option value="CASH">Cash</option>
            </select>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setPayBill(null)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
              <button type="button" disabled={payBillMut.isPending} onClick={() => payBillMut.mutate()} className="h-9 rounded-full bg-emerald-600 px-5 font-bold text-white">Confirm Payment</button>
            </div>
          </div>
        )}
      </Modal>

      {/* Add Bank Transaction Modal */}
      <Modal open={bankTxModal} onClose={() => setBankTxModal(false)} title="Record Bank Statement Transaction">
        <div className="space-y-3 text-xs">
          <select value={bankAccId} onChange={(e) => setBankAccId(e.target.value)} className="h-9 w-full rounded-xl bg-surface-container-low px-3">
            {(bankQ.data?.accounts ?? []).map((a) => <option key={a.id} value={a.id}>{a.name} ({a.bankName})</option>)}
          </select>
          <input value={bankTxDesc} onChange={(e) => setBankTxDesc(e.target.value)} placeholder="Statement description *" className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
          <input type="number" step="any" value={bankTxAmt} onChange={(e) => setBankTxAmt(e.target.value)} placeholder="Amount (+ inflow, - outflow) *" className="h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" />
          <input value={bankTxRef} onChange={(e) => setBankTxRef(e.target.value)} placeholder="Bank reference" className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setBankTxModal(false)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
            <button type="button" disabled={!bankAccId || !bankTxDesc.trim() || !bankTxAmt || addBankTxMut.isPending} onClick={() => addBankTxMut.mutate()} className="h-9 rounded-full bg-primary px-5 font-bold text-white">Save Transaction</button>
          </div>
        </div>
      </Modal>
    </UserShell>
  );
}
