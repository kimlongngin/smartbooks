import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { Icon, Modal, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { StatementImport, StatementMatches } from '@/components/banking/StatementMatching';

type BankingTab =
  | 'overview'
  | 'register'
  | 'checks'
  | 'credit-cards'
  | 'deposits'
  | 'transfers'
  | 'reconcile'
  | 'feeds'
  | 'loans'
  | 'other-names';

interface BankAccountItem {
  id: string;
  name: string;
  bankName: string;
  accountNumber: string | null;
  currency: string;
  accountType: string;
  branchName: string | null;
  ledgerAccountCode: string;
  ledgerAccountName: string;
  openingBalance: number;
  creditLimit: number;
  bookBalance: number;
  clearedBalance: number;
  unreconciledCount: number;
  lastReconciledAt: string | null;
  lastReconciledBalance: number;
  isActive: boolean;
  /** Other bank accounts on the same ledger line: their sales and payments cannot be split. */
  sharesLedgerWith?: string[];
}

interface CoaOption {
  id: string;
  code: string;
  name: string;
  nameKm: string | null;
  accountType: string;
  subType: string;
}

interface DashboardResponse {
  kpis: {
    totalBookBalance: number;
    clearedBalance: number;
    availableCash: number;
    cashOnHand: number;
    bankBalance: number;
    digitalWalletBalance: number;
    creditCardLiability: number;
    undepositedFundsBalance: number;
    undepositedCount: number;
    unreconciledCount: number;
    monthlyInflows: number;
    monthlyOutflows: number;
    upcomingVendorPayables: number;
    upcomingVendorBillsCount: number;
    activeLoanBalance: number;
    activeLoansCount: number;
  };
  accounts: BankAccountItem[];
  recentTransactions: Array<{
    id: string;
    bankAccountId: string;
    accountName: string;
    txDate: string;
    description: string;
    reference: string | null;
    amount: number;
    txType: string;
    payeeName: string | null;
    reconciled: boolean;
    status: string;
    currency: string;
    journalEntryNumber: string | null;
  }>;
  chartOfAccounts: CoaOption[];
  settings?: { cashToUndeposited: boolean };
}

interface RegisterResponse {
  account: BankAccountItem;
  endingBalance: number;
  totalCount: number;
  entries: Array<{
    id: string;
    txDate: string;
    description: string;
    reference: string | null;
    moneyIn: number;
    moneyOut: number;
    amount: number;
    runningBalance: number;
    txType: string;
    payeeName: string | null;
    reconciled: boolean;
    status: string;
    currency: string;
    journalEntryNumber: string | null;
    sourceModule?: string;
  }>;
}

interface UndepositedReceipt {
  id: string;
  receiptNumber: string;
  receiptDate: string;
  sourceType: string;
  payerName: string;
  paymentMethod: string;
  reference: string | null;
  memo: string | null;
  currency: string;
  amount: number;
  creditAccountCode: string;
  status: string;
  journalEntryNumber: string | null;
}

interface LoanItem {
  id: string;
  loanNumber: string;
  lenderName: string;
  loanType: string;
  currency: string;
  principalAmount: number;
  remainingPrincipal: number;
  annualInterestRate: number;
  termMonths: number;
  startDate: string;
  monthlyPayment: number;
  status: string;
  schedule: Array<{
    installmentNo: number;
    dueDate: string;
    payment: number;
    principal: number;
    interest: number;
    remainingBalance: number;
  }>;
}

interface OtherNameItem {
  id: string;
  name: string;
  category: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  taxId: string | null;
  bankInfo: string | null;
  notes: string | null;
}

const fmtMoney = (n: number, currency = 'USD') => {
  const abs = Math.abs(Number(n) || 0);
  const formatted =
    currency === 'KHR'
      ? `៛${Math.round(abs).toLocaleString('en-US')}`
      : `$${abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return n < 0 ? `-${formatted}` : formatted;
};

const TABS: Array<{ key: BankingTab; label: string; labelKm: string; icon: string; shortcut?: string }> = [
  { key: 'overview', label: 'Overview', labelKm: 'ទិដ្ឋភាពរួម', icon: 'account_balance' },
  { key: 'register', label: 'Use Register', labelKm: 'បញ្ជីធនាគារ', icon: 'menu_book', shortcut: 'Ctrl+R' },
  { key: 'checks', label: 'Write Checks', labelKm: 'សរសេរសែក / បង់ផ្ទាល់', icon: 'edit_document', shortcut: 'Ctrl+W' },
  { key: 'credit-cards', label: 'Credit Cards', labelKm: 'ប័ណ្ណឥណទាន', icon: 'credit_card' },
  { key: 'deposits', label: 'Make Deposits', labelKm: 'ដាក់ប្រាក់ចូលធនាគារ', icon: 'savings' },
  { key: 'transfers', label: 'Transfer Funds', labelKm: 'ផ្ទេរប្រាក់', icon: 'swap_horiz' },
  { key: 'reconcile', label: 'Reconcile', labelKm: 'ផ្ទៀងផ្ទាត់', icon: 'fact_check' },
  { key: 'feeds', label: 'Bank Feeds', labelKm: 'នាំចូលធនាគារ', icon: 'cloud_sync' },
  { key: 'loans', label: 'Loan Manager', labelKm: 'ប្រាក់កម្ចី', icon: 'request_quote' },
  { key: 'other-names', label: 'Other Names', labelKm: 'ឈ្មោះផ្សេងៗ', icon: 'contacts' },
];

export default function BankingManagementPage() {
  const { tab } = useParams<{ tab?: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { lang } = useI18n();
  const km = lang === 'km';
  const company = useActiveCompany();
  const companyId = company?.id;

  const activeTab: BankingTab = (TABS.some((t) => t.key === tab) ? tab : 'overview') as BankingTab;
  const setTab = (next: BankingTab) => navigate(next === 'overview' ? '/app/banking' : `/app/banking/${next}`);

  const [selectedAccountId, setSelectedAccountId] = useState<string>('');
  const [showNewAccount, setShowNewAccount] = useState(false);

  // Dashboard query
  const dashQ = useQuery({
    queryKey: ['banking', 'dashboard', companyId],
    queryFn: () => api<DashboardResponse>('/banking/dashboard'),
    enabled: Boolean(companyId),
  });

  const accounts = dashQ.data?.accounts ?? [];
  const coa = dashQ.data?.chartOfAccounts ?? [];

  const operatingAccounts = useMemo(
    () => accounts.filter((a) => a.isActive && a.accountType !== 'UNDEPOSITED_FUNDS' && a.accountType !== 'CREDIT_CARD'),
    [accounts],
  );
  const creditCardAccounts = useMemo(
    () => accounts.filter((a) => a.isActive && a.accountType === 'CREDIT_CARD'),
    [accounts],
  );

  useEffect(() => {
    if (!selectedAccountId && operatingAccounts.length > 0) {
      setSelectedAccountId(operatingAccounts[0].id);
    }
  }, [operatingAccounts, selectedAccountId]);

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ['banking'] });
  };

  // QuickBooks "Use Undeposited Funds": cash sales wait here until they are deposited.
  const cashToUndeposited = Boolean(dashQ.data?.settings?.cashToUndeposited);
  const settingsMut = useMutation({
    mutationFn: (on: boolean) => api('/banking/settings', { method: 'PUT', body: { cashToUndeposited: on } }),
    onSuccess: (_r, on) => {
      toast.success(
        on
          ? km ? 'ការលក់ជាសាច់ប្រាក់នឹងរង់ចាំក្នុង Undeposited Funds រហូតដល់ដាក់ប្រាក់' : 'Cash sales now wait in Undeposited Funds until you deposit them'
          : km ? 'ការលក់ជាសាច់ប្រាក់ចូលគណនីសាច់ប្រាក់ផ្ទាល់' : 'Cash sales now go straight into Cash',
      );
      invalidateAll();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  // Register query
  const [regSearch, setRegSearch] = useState('');
  const [regRecFilter, setRegRecFilter] = useState<'all' | 'yes' | 'no'>('all');
  const regQ = useQuery({
    queryKey: ['banking', 'register', companyId, selectedAccountId, regSearch, regRecFilter],
    queryFn: () =>
      api<RegisterResponse>(
        `/banking/register/${selectedAccountId}?reconciled=${regRecFilter}&search=${encodeURIComponent(regSearch)}`,
      ),
    enabled: Boolean(companyId && selectedAccountId && (activeTab === 'register' || activeTab === 'reconcile')),
  });

  // Undeposited receipts query
  const undepQ = useQuery({
    queryKey: ['banking', 'undeposited', companyId],
    queryFn: () => api<{ receipts: UndepositedReceipt[] }>('/banking/undeposited-funds?status=HELD'),
    enabled: Boolean(companyId && activeTab === 'deposits'),
  });

  // Reconciliations history
  const recHistQ = useQuery({
    queryKey: ['banking', 'reconciliations', companyId, selectedAccountId],
    queryFn: () => api<{ reconciliations: Array<Record<string, unknown>> }>(`/banking/reconciliations?bankAccountId=${selectedAccountId}`),
    enabled: Boolean(companyId && selectedAccountId && activeTab === 'reconcile'),
  });

  // Loans query
  const loansQ = useQuery({
    queryKey: ['banking', 'loans', companyId],
    queryFn: () => api<{ loans: LoanItem[] }>('/banking/loans'),
    enabled: Boolean(companyId && activeTab === 'loans'),
  });

  // Other names query
  const otherNamesQ = useQuery({
    queryKey: ['banking', 'other-names', companyId],
    queryFn: () => api<{ items: OtherNameItem[] }>('/banking/other-names'),
    enabled: Boolean(companyId),
  });

  // ── New Bank / Cash / Card Account Form ──
  const [newAcc, setNewAcc] = useState({
    name: '',
    bankName: '',
    accountNumber: '',
    currency: 'USD',
    accountType: 'BANK',
    branchName: '',
    openingBalance: '0',
    creditLimit: '0',
  });
  const createAccMut = useMutation({
    mutationFn: () =>
      api('/banking/accounts', {
        method: 'POST',
        body: {
          name: newAcc.name,
          bankName: newAcc.bankName,
          accountNumber: newAcc.accountNumber || null,
          currency: newAcc.currency,
          accountType: newAcc.accountType,
          branchName: newAcc.branchName || null,
          openingBalance: Number(newAcc.openingBalance) || 0,
          creditLimit: Number(newAcc.creditLimit) || 0,
        },
      }),
    onSuccess: () => {
      toast.success(km ? 'បានបង្កើតគណនីធនាគារដោយជោគជ័យ' : 'Bank/cash account created');
      setShowNewAccount(false);
      setNewAcc({ name: '', bankName: '', accountNumber: '', currency: 'USD', accountType: 'BANK', branchName: '', openingBalance: '0', creditLimit: '0' });
      invalidateAll();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  // ── Write Checks / Direct Payment Form ──
  const [checkForm, setCheckForm] = useState({
    paymentKind: 'WRITE_CHECK',
    bankAccountId: '',
    paymentDate: new Date().toISOString().slice(0, 10),
    payeeType: 'OTHER_NAME',
    payeeName: '',
    debitAccountCode: '6400',
    paymentMethod: 'CHECK',
    checkNumber: '',
    memo: '',
    amount: '',
  });
  const writeCheckMut = useMutation({
    mutationFn: () =>
      api<{ voucherNumber: string; journalEntryNumber: string }>('/banking/checks', {
        method: 'POST',
        body: {
          ...checkForm,
          bankAccountId: checkForm.bankAccountId || selectedAccountId,
          amount: Number(checkForm.amount),
        },
      }),
    onSuccess: (res) => {
      toast.success(
        km
          ? `បានកត់ត្រា ${res.voucherNumber} (${res.journalEntryNumber})`
          : `Posted ${res.voucherNumber} · Journal ${res.journalEntryNumber}`,
      );
      setCheckForm((f) => ({ ...f, payeeName: '', checkNumber: '', memo: '', amount: '' }));
      invalidateAll();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  // ── Credit Card Charge / Payment Form ──
  const [ccForm, setCcForm] = useState({
    mode: 'CREDIT_CARD_CHARGE' as 'CREDIT_CARD_CHARGE' | 'CREDIT_CARD_PAYMENT',
    cardAccountId: '',
    payFromBankId: '',
    payeeName: '',
    debitAccountCode: '6400',
    paymentDate: new Date().toISOString().slice(0, 10),
    reference: '',
    memo: '',
    amount: '',
  });
  const ccMut = useMutation({
    mutationFn: () => {
      const card = creditCardAccounts.find((c) => c.id === (ccForm.cardAccountId || creditCardAccounts[0]?.id));
      if (!card) throw new Error('Create a Corporate Credit Card account first.');
      if (ccForm.mode === 'CREDIT_CARD_CHARGE') {
        return api('/banking/checks', {
          method: 'POST',
          body: {
            paymentKind: 'CREDIT_CARD_CHARGE',
            bankAccountId: card.id,
            paymentDate: ccForm.paymentDate,
            payeeType: 'VENDOR',
            payeeName: ccForm.payeeName,
            debitAccountCode: ccForm.debitAccountCode,
            paymentMethod: 'CREDIT_CARD',
            reference: ccForm.reference || null,
            memo: ccForm.memo || null,
            amount: Number(ccForm.amount),
          },
        });
      }
      return api('/banking/checks', {
        method: 'POST',
        body: {
          paymentKind: 'CREDIT_CARD_PAYMENT',
          bankAccountId: ccForm.payFromBankId || operatingAccounts[0]?.id,
          paymentDate: ccForm.paymentDate,
          payeeType: 'OTHER_NAME',
          payeeName: card.name,
          debitAccountCode: card.ledgerAccountCode,
          paymentMethod: 'BANK_TRANSFER',
          reference: ccForm.reference || null,
          memo: ccForm.memo || `Credit card repayment — ${card.name}`,
          amount: Number(ccForm.amount),
        },
      });
    },
    onSuccess: () => {
      toast.success(km ? 'បានកត់ត្រាប្រតិបត្តិការប័ណ្ណឥណទាន' : 'Credit card transaction posted');
      setCcForm((f) => ({ ...f, payeeName: '', reference: '', memo: '', amount: '' }));
      invalidateAll();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  // ── Undeposited Receipt & Make Deposit ──
  const [rcptForm, setRcptForm] = useState({
    payerName: '',
    sourceType: 'CUSTOMER_PAYMENT',
    paymentMethod: 'CASH',
    creditAccountCode: '1200',
    reference: '',
    memo: '',
    amount: '',
  });
  const recUndepMut = useMutation({
    mutationFn: () =>
      api('/banking/undeposited-funds', {
        method: 'POST',
        body: {
          ...rcptForm,
          amount: Number(rcptForm.amount),
        },
      }),
    onSuccess: () => {
      toast.success(km ? 'បានទទួលប្រាក់ចូល Undeposited Funds' : 'Receipt held in Undeposited Funds');
      setRcptForm((f) => ({ ...f, payerName: '', reference: '', memo: '', amount: '' }));
      invalidateAll();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const [selectedReceipts, setSelectedReceipts] = useState<string[]>([]);
  const [depositForm, setDepositForm] = useState({
    bankAccountId: '',
    depositDate: new Date().toISOString().slice(0, 10),
    reference: '',
    memo: '',
    providerFee: '0',
    extraFrom: '',
    extraAccount: '3100',
    extraAmount: '',
  });
  const makeDepositMut = useMutation({
    mutationFn: () => {
      const extraLines =
        Number(depositForm.extraAmount) > 0 && depositForm.extraFrom.trim()
          ? [
              {
                receivedFrom: depositForm.extraFrom.trim(),
                creditAccountCode: depositForm.extraAccount,
                amount: Number(depositForm.extraAmount),
              },
            ]
          : [];
      return api<{ depositNumber: string; netAmount: number }>('/banking/deposits', {
        method: 'POST',
        body: {
          bankAccountId: depositForm.bankAccountId || operatingAccounts[0]?.id,
          depositDate: depositForm.depositDate,
          reference: depositForm.reference || null,
          memo: depositForm.memo || null,
          providerFee: Number(depositForm.providerFee) || 0,
          receiptIds: selectedReceipts,
          extraLines,
        },
      });
    },
    onSuccess: (res) => {
      toast.success(km ? `បានដាក់ប្រាក់ ${res.depositNumber} ដោយជោគជ័យ` : `Deposit ${res.depositNumber} posted (${fmtMoney(res.netAmount)})`);
      setSelectedReceipts([]);
      setDepositForm((f) => ({ ...f, reference: '', memo: '', providerFee: '0', extraFrom: '', extraAmount: '' }));
      invalidateAll();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  // ── Transfer Funds ──
  const [xfrForm, setXfrForm] = useState({
    fromAccountId: '',
    toAccountId: '',
    transferDate: new Date().toISOString().slice(0, 10),
    amount: '',
    exchangeRate: '1',
    transferFee: '0',
    reference: '',
    memo: '',
  });
  const xfrMut = useMutation({
    mutationFn: () =>
      api<{ transferNumber: string }>('/banking/transfers', {
        method: 'POST',
        body: {
          fromAccountId: xfrForm.fromAccountId || operatingAccounts[0]?.id,
          toAccountId: xfrForm.toAccountId || operatingAccounts[1]?.id,
          transferDate: xfrForm.transferDate,
          amount: Number(xfrForm.amount),
          exchangeRate: Number(xfrForm.exchangeRate) || 1,
          transferFee: Number(xfrForm.transferFee) || 0,
          reference: xfrForm.reference || null,
          memo: xfrForm.memo || null,
        },
      }),
    onSuccess: (res) => {
      toast.success(km ? `បានផ្ទេរប្រាក់ ${res.transferNumber}` : `Transfer ${res.transferNumber} posted`);
      setXfrForm((f) => ({ ...f, amount: '', transferFee: '0', reference: '', memo: '' }));
      invalidateAll();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  // ── Reconcile ──
  const [recForm, setRecForm] = useState({
    statementDate: new Date().toISOString().slice(0, 10),
    statementEndingBalance: '',
    serviceCharge: '0',
    interestEarned: '0',
    notes: '',
  });
  const [clearedIds, setClearedIds] = useState<string[]>([]);
  const unreconciledEntries = useMemo(
    // Book entries only: bank statement lines are what the entries are checked against, not something to tick.
    () => (regQ.data?.entries ?? []).filter((e) => !e.reconciled && e.txType !== 'BANK_FEED'),
    [regQ.data?.entries],
  );
  const recCalc = useMemo(() => {
    const beginning = regQ.data?.account?.lastReconciledBalance ?? 0;
    let deposits = 0;
    let payments = 0;
    for (const e of unreconciledEntries) {
      if (!clearedIds.includes(e.id)) continue;
      if (e.amount >= 0) deposits += e.amount;
      else payments += Math.abs(e.amount);
    }
    const chg = Number(recForm.serviceCharge) || 0;
    const intr = Number(recForm.interestEarned) || 0;
    const clearedEnding = Math.round((beginning + deposits - payments - chg + intr) * 100) / 100;
    const stmtEnding = Number(recForm.statementEndingBalance) || 0;
    const diff = Math.round((stmtEnding - clearedEnding) * 100) / 100;
    return { beginning, deposits, payments, clearedEnding, diff };
  }, [regQ.data?.account?.lastReconciledBalance, unreconciledEntries, clearedIds, recForm]);

  const reconcileMut = useMutation({
    mutationFn: () =>
      api('/banking/reconciliations', {
        method: 'POST',
        body: {
          bankAccountId: selectedAccountId,
          statementDate: recForm.statementDate,
          statementEndingBalance: Number(recForm.statementEndingBalance),
          clearedTransactionIds: clearedIds,
          serviceCharge: Number(recForm.serviceCharge) || 0,
          interestEarned: Number(recForm.interestEarned) || 0,
          notes: recForm.notes || null,
        },
      }),
    onSuccess: () => {
      toast.success(km ? 'បានផ្ទៀងផ្ទាត់ធនាគារជោគជ័យ (ផលសង = $0.00)' : 'Reconciliation completed (Difference = $0.00)');
      setClearedIds([]);
      setRecForm((f) => ({ ...f, serviceCharge: '0', interestEarned: '0', notes: '' }));
      invalidateAll();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  // Reconcile: tick the entries the imported statement already matched, and use the bank's ending balance.
  const recHelpQ = useQuery({
    queryKey: ['banking', 'reconcile-help', selectedAccountId],
    queryFn: () => api<{ matchedEntryIds: string[]; statementEndingBalance: number | null; statementDate: string | null }>(`/banking/feeds/reconcile-help/${selectedAccountId}`),
    enabled: Boolean(selectedAccountId && activeTab === 'reconcile'),
  });

  // ── Loan Manager ──
  const [loanForm, setLoanForm] = useState({
    lenderName: '',
    loanType: 'BANK_LOAN',
    depositAccountId: '',
    principalAmount: '',
    annualInterestRate: '8.5',
    termMonths: '24',
    startDate: new Date().toISOString().slice(0, 10),
    recordDisbursement: true,
  });
  const createLoanMut = useMutation({
    mutationFn: () =>
      api('/banking/loans', {
        method: 'POST',
        body: {
          ...loanForm,
          depositAccountId: loanForm.depositAccountId || operatingAccounts[0]?.id || null,
          principalAmount: Number(loanForm.principalAmount),
          annualInterestRate: Number(loanForm.annualInterestRate),
          termMonths: Number(loanForm.termMonths),
        },
      }),
    onSuccess: () => {
      toast.success(km ? 'បានបង្កើតប្រាក់កម្ចី និងកាលវិភាគសង' : 'Loan created with amortization schedule');
      setLoanForm((f) => ({ ...f, lenderName: '', principalAmount: '' }));
      invalidateAll();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const [repayLoan, setRepayLoan] = useState<LoanItem | null>(null);
  const [repayForm, setRepayForm] = useState({ bankAccountId: '', principalPaid: '', interestPaid: '', feePaid: '0', reference: '' });
  const repayMut = useMutation({
    mutationFn: () =>
      api(`/banking/loans/${repayLoan!.id}/repayments`, {
        method: 'POST',
        body: {
          bankAccountId: repayForm.bankAccountId || operatingAccounts[0]?.id,
          principalPaid: Number(repayForm.principalPaid) || 0,
          interestPaid: Number(repayForm.interestPaid) || 0,
          feePaid: Number(repayForm.feePaid) || 0,
          reference: repayForm.reference || null,
        },
      }),
    onSuccess: () => {
      toast.success(km ? 'បានកត់ត្រាការសងប្រាក់កម្ចី' : 'Loan repayment posted (Principal + Interest split)');
      setRepayLoan(null);
      invalidateAll();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  // ── Other Names List ──
  const [otherForm, setOtherForm] = useState({ name: '', category: 'OWNER', phone: '', email: '', notes: '' });
  const createOtherMut = useMutation({
    mutationFn: () => api('/banking/other-names', { method: 'POST', body: otherForm }),
    onSuccess: () => {
      toast.success(km ? 'បានបន្ថែមឈ្មោះថ្មី' : 'Added to Other Names List');
      setOtherForm({ name: '', category: 'OWNER', phone: '', email: '', notes: '' });
      invalidateAll();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const kpis = dashQ.data?.kpis;
  const heldReceipts = undepQ.data?.receipts ?? [];
  const selectedReceiptsSum = heldReceipts
    .filter((r) => selectedReceipts.includes(r.id))
    .reduce((s, r) => s + r.amount, 0);

  return (
    <UserShell>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">
            {km ? 'ធនាគារ និងការគ្រប់គ្រងរតនាគារ' : 'Banking & Treasury Management'}
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setTab('checks')}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700"
          >
            <Icon name="edit_document" className="text-[18px]" />
            <span>{km ? 'សរសេរសែក / បង់ផ្ទាល់' : 'Write Check'}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowNewAccount(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Icon name="add_circle" className="text-[18px] text-indigo-600" />
            <span>{km ? 'បន្ថែមគណនីធនាគារ' : 'New Account'}</span>
          </button>
        </div>
      </div>
      {/* Top Tab Bar */}
      <div className="mb-5 flex flex-wrap gap-1.5 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-sm">
        {TABS.map((t) => {
          const active = activeTab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={cx(
                'inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-sm font-semibold transition-all',
                active
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
              )}
            >
              <Icon name={t.icon} className="text-[18px]" />
              <span>{km ? t.labelKm : t.label}</span>
              {t.shortcut && (
                <kbd
                  className={cx(
                    'hidden rounded px-1 py-0.5 text-[10px] font-bold sm:inline',
                    active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500',
                  )}
                >
                  {t.shortcut}
                </kbd>
              )}
            </button>
          );
        })}
      </div>

      {dashQ.isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-28 rounded-2xl" />
          ))}
        </div>
      ) : (
        <>
          {/* ═══════════════════ OVERVIEW TAB ═══════════════════ */}
          {activeTab === 'overview' && kpis && (
            <div className="space-y-6">
              {/* KPI Strip */}
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-2xl border border-indigo-100 bg-gradient-to-br from-indigo-600 to-violet-600 p-5 text-white shadow-sm">
                  <div className="flex items-center justify-between text-indigo-100">
                    <span className="text-xs font-semibold uppercase tracking-wide">
                      {km ? 'សមតុល្យសរុបក្នុងសៀវភៅ' : 'Total Book Balance'}
                    </span>
                    <Icon name="account_balance_wallet" className="text-[22px]" />
                  </div>
                  <div className="mt-2 text-2xl font-extrabold">{fmtMoney(kpis.totalBookBalance)}</div>
                  <div className="mt-1 text-xs text-indigo-100">
                    {km ? 'សាច់ប្រាក់ក្នុងដៃ' : 'Cash'}: {fmtMoney(kpis.cashOnHand)} · {km ? 'ធនាគារ' : 'Banks'}: {fmtMoney(kpis.bankBalance)}
                  </div>
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <div className="flex items-center justify-between text-slate-500">
                    <span className="text-xs font-semibold uppercase tracking-wide">
                      {km ? 'ប្រាក់មិនទាន់ដាក់ចូលធនាគារ' : 'Undeposited Funds'}
                    </span>
                    <Icon name="savings" className="text-[22px] text-emerald-600" />
                  </div>
                  <div className="mt-2 text-2xl font-extrabold text-slate-900">{fmtMoney(kpis.undepositedFundsBalance)}</div>
                  <button
                    type="button"
                    onClick={() => setTab('deposits')}
                    className="mt-1 text-xs font-semibold text-emerald-700 hover:underline"
                  >
                    {kpis.undepositedCount} {km ? 'បង្កាន់ដៃរង់ចាំដាក់ចូលធនាគារ →' : 'receipt(s) waiting to deposit →'}
                  </button>
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <div className="flex items-center justify-between text-slate-500">
                    <span className="text-xs font-semibold uppercase tracking-wide">
                      {km ? 'លំហូរប្រាក់ខែនេះ (ចូល / ចេញ)' : 'Monthly Cash Flow'}
                    </span>
                    <Icon name="trending_up" className="text-[22px] text-blue-600" />
                  </div>
                  <div className="mt-2 flex items-baseline gap-3">
                    <span className="text-lg font-bold text-emerald-600">+{fmtMoney(kpis.monthlyInflows)}</span>
                    <span className="text-lg font-bold text-rose-600">-{fmtMoney(kpis.monthlyOutflows)}</span>
                  </div>
                  <div className="mt-1 text-xs text-slate-500">
                    {kpis.unreconciledCount} {km ? 'ប្រតិបត្តិការមិនទាន់ផ្ទៀងផ្ទាត់' : 'unreconciled transactions'}
                  </div>
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <div className="flex items-center justify-between text-slate-500">
                    <span className="text-xs font-semibold uppercase tracking-wide">
                      {km ? 'បំណុលកម្ចី & ប័ណ្ណឥណទាន' : 'Loans & Card Liabilities'}
                    </span>
                    <Icon name="credit_score" className="text-[22px] text-amber-600" />
                  </div>
                  <div className="mt-2 text-2xl font-extrabold text-slate-900">
                    {fmtMoney(kpis.activeLoanBalance + kpis.creditCardLiability)}
                  </div>
                  <div className="mt-1 text-xs text-slate-500">
                    {km ? 'វិក្កយបត្រអ្នកផ្គត់ផ្គង់ត្រូវបង់' : 'Upcoming AP'}: {fmtMoney(kpis.upcomingVendorPayables)} ({kpis.upcomingVendorBillsCount})
                  </div>
                </div>
              </div>

              {/* Interactive Banking Workflow Map */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <h2 className="mb-3 text-sm font-bold uppercase tracking-wide text-slate-700">
                  {km ? 'លំហូរការងារធនាគារ (QuickBooks Control Flow)' : 'Controlled Banking Workflow'}
                </h2>
                <div className="grid gap-3 md:grid-cols-3">
                  <button
                    type="button"
                    onClick={() => setTab('deposits')}
                    className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 text-left transition hover:bg-emerald-100/70"
                  >
                    <div className="text-xs font-bold uppercase text-emerald-700">
                      {km ? '១ · ប្រាក់ចូល (២ ជំហាន)' : '1 · Money In (2-Step)'}
                    </div>
                    <div className="mt-1 font-bold text-slate-900">
                      {km ? 'ទទួលប្រាក់ → Undeposited Funds → ដាក់ចូលធនាគារ' : 'Receive → Undeposited Funds → Make Deposits'}
                    </div>
                    <div className="mt-1 text-xs text-slate-600">Dr Bank · Cr Undeposited Funds</div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setTab('checks')}
                    className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 text-left transition hover:bg-amber-100/70"
                  >
                    <div className="text-xs font-bold uppercase text-amber-700">
                      {km ? '២ · ប្រាក់ចេញ & ផ្ទេរ' : '2 · Money Out & Transfers'}
                    </div>
                    <div className="mt-1 font-bold text-slate-900">
                      {km ? 'សរសេរសែក · ប័ណ្ណឥណទាន · ផ្ទេរប្រាក់ · កម្ចី' : 'Write Checks · Credit Cards · Transfers · Loans'}
                    </div>
                    <div className="mt-1 text-xs text-slate-600">Dr Expense/Asset/Bank B · Cr Bank A</div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setTab('reconcile')}
                    className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5 text-left transition hover:bg-indigo-100/70"
                  >
                    <div className="text-xs font-bold uppercase text-indigo-700">
                      {km ? '៣ · ផ្ទៀងផ្ទាត់ចុងក្រោយ' : '3 · Final Control Check'}
                    </div>
                    <div className="mt-1 font-bold text-slate-900">
                      {km ? 'Bank Feeds & Reconcile (ផលសង = 0.00)' : 'Bank Feeds & Reconcile (Difference = 0.00)'}
                    </div>
                    <div className="mt-1 text-xs text-slate-600">Dr Bank Charges · Cr Bank / Cr Interest</div>
                  </button>
                </div>
              </div>

              {/* Accounts Grid */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="text-base font-bold text-slate-900">
                    {km ? 'គណនីធនាគារ សាច់ប្រាក់ និងប័ណ្ណឥណទាន' : 'Bank, Cash, Wallet & Credit Card Accounts'}
                  </h2>
                  <button
                    type="button"
                    onClick={() => setShowNewAccount(true)}
                    className="text-sm font-semibold text-indigo-600 hover:underline"
                  >
                    + {km ? 'បន្ថែមគណនី' : 'Add Account'}
                  </button>
                </div>
                <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
                  {accounts.map((acc) => (
                    <div
                      key={acc.id}
                      className="flex flex-col justify-between rounded-xl border border-slate-200 p-4 transition hover:border-indigo-300"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-600">
                            {acc.accountType} · {acc.currency}
                          </span>
                          <span className="font-code-mono text-xs text-slate-400">COA {acc.ledgerAccountCode}</span>
                        </div>
                        <div className="mt-2 text-base font-bold text-slate-900">{acc.name}</div>
                        <div className="text-xs text-slate-500">
                          {acc.bankName}
                          {acc.accountNumber ? ` · ${acc.accountNumber}` : ''}
                        </div>
                        {(acc.sharesLedgerWith?.length ?? 0) > 0 && (
                          <p className="mt-2 rounded-lg bg-amber-50 px-2 py-1.5 text-[11px] text-amber-800 ring-1 ring-amber-200">
                            {km
                              ? `ប្រើគណនី COA ${acc.ledgerAccountCode} ដូចគ្នានឹង ${acc.sharesLedgerWith!.join(', ')}៖ ការលក់ និងការទូទាត់មិនអាចបែងចែកតាមធនាគារបានទេ។ សូមផ្ដល់គណនី COA ផ្ទាល់ខ្លួនដល់គណនីនីមួយៗ។`
                              : `Shares ledger line ${acc.ledgerAccountCode} with ${acc.sharesLedgerWith!.join(', ')}: sales and payments posted there can't be split between them, so this register shows only what was entered in Banking. Give each account its own line.`}
                          </p>
                        )}
                      </div>
                      <div className="mt-4 flex items-end justify-between border-t border-slate-100 pt-3">
                        <div>
                          <div className="text-[11px] text-slate-500">{km ? 'សមតុល្យសៀវភៅ' : 'Book Balance'}</div>
                          <div className="text-lg font-extrabold text-slate-900">{fmtMoney(acc.bookBalance, acc.currency)}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedAccountId(acc.id);
                            setTab('register');
                          }}
                          className="rounded-lg bg-indigo-50 px-2.5 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                        >
                          {km ? 'បើកបញ្ជី' : 'Register →'}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Recent Transactions */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <h2 className="mb-3 text-base font-bold text-slate-900">
                  {km ? 'ប្រតិបត្តិការធនាគារថ្មីៗ' : 'Recent Banking Transactions'}
                </h2>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                      <tr>
                        <th className="py-2 pr-3">{km ? 'ថ្ងៃខែ' : 'Date'}</th>
                        <th className="py-2 pr-3">{km ? 'គណនី' : 'Account'}</th>
                        <th className="py-2 pr-3">{km ? 'បរិយាយ' : 'Description'}</th>
                        <th className="py-2 pr-3">{km ? 'ប្រភេទ' : 'Type'}</th>
                        <th className="py-2 pr-3 text-right">{km ? 'ចំនួនទឹកប្រាក់' : 'Amount'}</th>
                        <th className="py-2 text-right">{km ? 'ទិនានុប្បវត្តិ' : 'Journal'}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(dashQ.data?.recentTransactions ?? []).length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-8 text-center text-slate-400">
                            {km ? 'មិនទាន់មានប្រតិបត្តិការធនាគារនៅឡើយទេ' : 'No banking transactions yet. Use Write Checks, Make Deposits, or Transfer Funds to get started.'}
                          </td>
                        </tr>
                      ) : (
                        dashQ.data!.recentTransactions.map((t) => (
                          <tr key={t.id} className="hover:bg-slate-50">
                            <td className="py-2.5 pr-3 whitespace-nowrap text-slate-600">{t.txDate.slice(0, 10)}</td>
                            <td className="py-2.5 pr-3 font-medium text-slate-800">{t.accountName}</td>
                            <td className="py-2.5 pr-3 text-slate-700">{t.description}</td>
                            <td className="py-2.5 pr-3">
                              <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                                {t.txType}
                              </span>
                            </td>
                            <td
                              className={cx(
                                'py-2.5 pr-3 text-right font-code-mono font-bold',
                                t.amount >= 0 ? 'text-emerald-600' : 'text-rose-600',
                              )}
                            >
                              {t.amount >= 0 ? '+' : ''}
                              {fmtMoney(t.amount, t.currency)}
                            </td>
                            <td className="py-2.5 text-right font-code-mono text-xs text-indigo-600">
                              {t.journalEntryNumber ?? '—'}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ═══════════════════ USE REGISTER (Ctrl+R) ═══════════════════ */}
          {activeTab === 'register' && (
            <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={selectedAccountId}
                    onChange={(e) => setSelectedAccountId(e.target.value)}
                    className="rounded-xl border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-800"
                  >
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.currency}) — {fmtMoney(a.bookBalance, a.currency)}
                      </option>
                    ))}
                  </select>
                  <input
                    value={regSearch}
                    onChange={(e) => setRegSearch(e.target.value)}
                    placeholder={km ? 'ស្វែងរកបរិយាយ លេខយោង ឬអ្នកទទួល...' : 'Search description, ref, payee...'}
                    className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                  <select
                    value={regRecFilter}
                    onChange={(e) => setRegRecFilter(e.target.value as 'all' | 'yes' | 'no')}
                    className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  >
                    <option value="all">{km ? 'ទាំងអស់' : 'All items'}</option>
                    <option value="yes">{km ? 'បានផ្ទៀងផ្ទាត់' : 'Reconciled'}</option>
                    <option value="no">{km ? 'មិនទាន់ផ្ទៀងផ្ទាត់' : 'Unreconciled'}</option>
                  </select>
                </div>
                <div className="text-right">
                  <div className="text-xs text-slate-500">{km ? 'សមតុល្យចុងគ្រា' : 'Ending Register Balance'}</div>
                  <div className="text-lg font-extrabold text-indigo-700">
                    {fmtMoney(regQ.data?.endingBalance ?? 0, regQ.data?.account?.currency ?? 'USD')}
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                    <tr>
                      <th className="px-3 py-2.5">{km ? 'ថ្ងៃខែ' : 'Date'}</th>
                      <th className="px-3 py-2.5">{km ? 'លេខយោង' : 'Ref'}</th>
                      <th className="px-3 py-2.5">{km ? 'អ្នកទទួល & បរិយាយ' : 'Payee & Memo'}</th>
                      <th className="px-3 py-2.5 text-right">{km ? 'ប្រាក់ចូល' : 'Money In'}</th>
                      <th className="px-3 py-2.5 text-right">{km ? 'ប្រាក់ចេញ' : 'Money Out'}</th>
                      <th className="px-3 py-2.5 text-right">{km ? 'សមតុល្យបន្ត' : 'Running Bal.'}</th>
                      <th className="px-3 py-2.5 text-center">{km ? 'ផ្ទៀងផ្ទាត់' : 'Clr'}</th>
                      <th className="px-3 py-2.5 text-right">GL</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(regQ.data?.entries ?? []).length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-10 text-center text-slate-400">
                          {km ? 'មិនមានប្រតិបត្តិការក្នុងគណនីនេះទេ' : 'No register entries found for this account.'}
                        </td>
                      </tr>
                    ) : (
                      regQ.data!.entries.map((row) => (
                        <tr key={row.id} className="hover:bg-slate-50">
                          <td className="px-3 py-2.5 whitespace-nowrap text-slate-600">{row.txDate.slice(0, 10)}</td>
                          <td className="px-3 py-2.5 font-code-mono text-xs text-slate-600">{row.reference ?? '—'}</td>
                          <td className="px-3 py-2.5">
                            <div className="font-semibold text-slate-800">{row.payeeName || row.txType}</div>
                            <div className="text-xs text-slate-500">{row.description}</div>
                            {row.txType === 'BANK_FEED' && (
                              <div className="text-[11px] font-semibold text-amber-700">
                                {km ? 'បន្ទាត់ពីរបាយការណ៍ធនាគារ — មិនរាប់ក្នុងសមតុល្យសៀវភៅ' : 'Bank statement line — to match, not counted in the book balance'}
                              </div>
                            )}
                            {row.txType === 'LEDGER' && (
                              <div className="text-[11px] text-slate-400">{km ? 'ពីបញ្ជីគណនេយ្យ' : 'From the books'} · {row.sourceModule}</div>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right font-code-mono font-semibold text-emerald-600">
                            {row.moneyIn > 0 ? fmtMoney(row.moneyIn, row.currency) : ''}
                          </td>
                          <td className="px-3 py-2.5 text-right font-code-mono font-semibold text-rose-600">
                            {row.moneyOut > 0 ? fmtMoney(row.moneyOut, row.currency) : ''}
                          </td>
                          <td className="px-3 py-2.5 text-right font-code-mono font-bold text-slate-900">
                            {fmtMoney(row.runningBalance, row.currency)}
                          </td>
                          <td className="px-3 py-2.5 text-center">
                            {row.reconciled ? (
                              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-emerald-100 text-xs font-bold text-emerald-700">
                                ✓
                              </span>
                            ) : (
                              <span className="text-slate-300">○</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right font-code-mono text-xs text-indigo-600">
                            {row.journalEntryNumber ?? '—'}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ═══════════════════ WRITE CHECKS / SMART PAYMENT (Ctrl+W) ═══════════════════ */}
          {activeTab === 'checks' && (
            <div className="grid gap-6 lg:grid-cols-3">
              <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-2">
                <h2 className="text-base font-bold text-slate-900">
                  {km ? 'សរសេរមូលប្បទានប័ត្រ / បង់ចំណាយផ្ទាល់ (Ctrl+W)' : 'Write Checks & Smart Direct Payment (Ctrl+W)'}
                </h2>
                <p className="text-xs text-slate-500">
                  {km
                    ? 'ប្រើសម្រាប់បង់ប្រាក់ភ្លាមៗដោយគ្មានវិក្កយបត្រជំពាក់ (ចំណាយប្រចាំថ្ងៃ ការដកប្រាក់ម្ចាស់ ពន្ធ ឬទិញទ្រព្យសកម្ម)។ បើមានវិក្កយបត្រអ្នកផ្គត់ផ្គង់ សូមប្រើ Pay Bills។'
                    : 'Use for on-the-spot payments without a vendor bill (petty expenses, owner drawings, tax, asset purchases). For entered vendor bills, use Pay Bills.'}
                </p>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'ប្រភេទការបង់ប្រាក់' : 'Payment Type'}</label>
                    <select
                      value={checkForm.paymentKind}
                      onChange={(e) => {
                        const k = e.target.value;
                        const defaultCoa =
                          k === 'OWNER_DRAWING' ? '3300' : k === 'ASSET_PURCHASE' ? '1600' : k === 'TAX_PAYMENT' ? '2200' : '6400';
                        setCheckForm((f) => ({ ...f, paymentKind: k, debitAccountCode: defaultCoa }));
                      }}
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    >
                      <option value="WRITE_CHECK">Write Check / Direct Payment</option>
                      <option value="DIRECT_EXPENSE">Direct Business Expense</option>
                      <option value="OWNER_DRAWING">Owner Drawing / Distribution (3300)</option>
                      <option value="ASSET_PURCHASE">Fixed Asset Purchase (1600)</option>
                      <option value="TAX_PAYMENT">Tax Liability Payment (2200)</option>
                      <option value="REIMBURSEMENT">Employee Reimbursement</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'បង់ចេញពីគណនី' : 'Pay From Account'}</label>
                    <select
                      value={checkForm.bankAccountId || selectedAccountId}
                      onChange={(e) => setCheckForm((f) => ({ ...f, bankAccountId: e.target.value }))}
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    >
                      {operatingAccounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} ({fmtMoney(a.bookBalance, a.currency)})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'បង់ជូន (អ្នកទទួល)' : 'Pay To (Payee Name)'}</label>
                    <input
                      list="other-names-datalist"
                      value={checkForm.payeeName}
                      onChange={(e) => setCheckForm((f) => ({ ...f, payeeName: e.target.value }))}
                      placeholder={km ? 'ឈ្មោះអ្នកទទួល ឬជ្រើសពីបញ្ជី' : 'Enter or pick payee name'}
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    />
                    <datalist id="other-names-datalist">
                      {(otherNamesQ.data?.items ?? []).map((o) => (
                        <option key={o.id} value={o.name} />
                      ))}
                    </datalist>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'គណនីចំណាយ / ទ្រព្យ (Debit)' : 'Expense / Asset Account (Debit)'}</label>
                    <select
                      value={checkForm.debitAccountCode}
                      onChange={(e) => setCheckForm((f) => ({ ...f, debitAccountCode: e.target.value }))}
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    >
                      {coa.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.code} — {km && c.nameKm ? c.nameKm : c.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'ចំនួនទឹកប្រាក់' : 'Amount'}</label>
                    <input
                      type="number"
                      step="0.01"
                      value={checkForm.amount}
                      onChange={(e) => setCheckForm((f) => ({ ...f, amount: e.target.value }))}
                      placeholder="0.00"
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'ថ្ងៃខែ & លេខសែក' : 'Date & Check / Ref #'}</label>
                    <div className="flex gap-2">
                      <input
                        type="date"
                        value={checkForm.paymentDate}
                        onChange={(e) => setCheckForm((f) => ({ ...f, paymentDate: e.target.value }))}
                        className="w-1/2 rounded-xl border border-slate-300 px-2.5 py-2 text-sm"
                      />
                      <input
                        value={checkForm.checkNumber}
                        onChange={(e) => setCheckForm((f) => ({ ...f, checkNumber: e.target.value }))}
                        placeholder="CHK-001"
                        className="w-1/2 rounded-xl border border-slate-300 px-2.5 py-2 text-sm"
                      />
                    </div>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'កំណត់ចំណាំ (Memo)' : 'Memo'}</label>
                  <input
                    value={checkForm.memo}
                    onChange={(e) => setCheckForm((f) => ({ ...f, memo: e.target.value }))}
                    placeholder={km ? 'ឧ. ថ្លៃភ្លើង ទឹក ឬសម្ភារៈការិយាល័យ' : 'e.g., Office supplies or utility bill'}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>

                <button
                  type="button"
                  disabled={writeCheckMut.isPending || !checkForm.payeeName.trim() || !(Number(checkForm.amount) > 0)}
                  onClick={() => writeCheckMut.mutate()}
                  className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  <Icon name="check_circle" className="text-[18px]" />
                  <span>{writeCheckMut.isPending ? 'Posting...' : km ? 'កត់ត្រាការបង់ប្រាក់' : 'Post Direct Payment'}</span>
                </button>
              </div>

              {/* Live Double-Entry Preview */}
              <div className="rounded-2xl border border-indigo-100 bg-indigo-50/50 p-5">
                <h3 className="text-sm font-bold uppercase tracking-wide text-indigo-800">
                  {km ? 'មើលជាមុននូវទិនានុប្បវត្តិ (Double-Entry Preview)' : 'Double-Entry Journal Preview'}
                </h3>
                <div className="mt-4 space-y-2 rounded-xl bg-white p-4 text-sm shadow-sm">
                  <div className="flex justify-between">
                    <span className="font-semibold text-emerald-700">Dr {checkForm.debitAccountCode}</span>
                    <span className="font-code-mono font-bold">{fmtMoney(Number(checkForm.amount) || 0)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="font-semibold text-rose-700">
                      Cr {operatingAccounts.find((a) => a.id === (checkForm.bankAccountId || selectedAccountId))?.ledgerAccountCode ?? '1020'}
                    </span>
                    <span className="font-code-mono font-bold">{fmtMoney(Number(checkForm.amount) || 0)}</span>
                  </div>
                  <div className="mt-2 border-t border-slate-100 pt-2 text-xs text-slate-500">
                    {km ? 'ទិនានុប្បវត្តិនេះមានតុល្យភាព (Debit = Credit) ដោយស្វ័យប្រវត្តិ។' : 'Automatically balanced (Debit = Credit) and locked to the accounting period.'}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ═══════════════════ CREDIT CARDS ═══════════════════ */}
          {activeTab === 'credit-cards' && (
            <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    {km ? 'ប័ណ្ណឥណទានក្រុមហ៊ុន (Credit Card Charges & Payments)' : 'Enter Credit Card Charges & Repayments'}
                  </h2>
                  <p className="text-xs text-slate-500">
                    {km
                      ? 'ទិញតាមប័ណ្ណឥណទាន → Dr ចំណាយ · Cr បំណុលប័ណ្ណ (2150)។ សងប័ណ្ណ → Dr បំណុលប័ណ្ណ · Cr ធនាគារ (មិនកត់ចំណាយស្ទួនទេ)។'
                      : 'Charge → Dr Expense · Cr Credit Card Liability (2150). Pay Card → Dr Card Liability · Cr Bank (never double-counts expense).'}
                  </p>
                </div>
                {creditCardAccounts.length === 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setNewAcc((f) => ({ ...f, accountType: 'CREDIT_CARD', name: 'Company Visa Card', bankName: 'ABA Visa' }));
                      setShowNewAccount(true);
                    }}
                    className="rounded-xl bg-amber-500 px-3.5 py-2 text-sm font-bold text-white hover:bg-amber-600"
                  >
                    + {km ? 'បង្កើតគណនីប័ណ្ណឥណទាន' : 'Create Credit Card Account'}
                  </button>
                )}
              </div>

              {creditCardAccounts.length > 0 && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'ប្រភេទប្រតិបត្តិការ' : 'Action'}</label>
                    <select
                      value={ccForm.mode}
                      onChange={(e) => setCcForm((f) => ({ ...f, mode: e.target.value as 'CREDIT_CARD_CHARGE' | 'CREDIT_CARD_PAYMENT' }))}
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    >
                      <option value="CREDIT_CARD_CHARGE">Enter Credit Card Charge (Dr Expense / Cr Card)</option>
                      <option value="CREDIT_CARD_PAYMENT">Pay Credit Card Balance (Dr Card / Cr Bank)</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'គណនីប័ណ្ណឥណទាន' : 'Credit Card Account'}</label>
                    <select
                      value={ccForm.cardAccountId || creditCardAccounts[0]?.id}
                      onChange={(e) => setCcForm((f) => ({ ...f, cardAccountId: e.target.value }))}
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    >
                      {creditCardAccounts.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} (Liability: {fmtMoney(Math.abs(c.bookBalance), c.currency)})
                        </option>
                      ))}
                    </select>
                  </div>
                  {ccForm.mode === 'CREDIT_CARD_CHARGE' ? (
                    <>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'ហាង / អ្នកលក់' : 'Merchant / Vendor'}</label>
                        <input
                          value={ccForm.payeeName}
                          onChange={(e) => setCcForm((f) => ({ ...f, payeeName: e.target.value }))}
                          placeholder="e.g., Meta Ads / AWS / Fuel Station"
                          className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'គណនីចំណាយ' : 'Expense Account'}</label>
                        <select
                          value={ccForm.debitAccountCode}
                          onChange={(e) => setCcForm((f) => ({ ...f, debitAccountCode: e.target.value }))}
                          className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                        >
                          {coa.map((c) => (
                            <option key={c.code} value={c.code}>
                              {c.code} — {c.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </>
                  ) : (
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'បង់ចេញពីធនាគារ' : 'Pay From Bank Account'}</label>
                      <select
                        value={ccForm.payFromBankId || operatingAccounts[0]?.id}
                        onChange={(e) => setCcForm((f) => ({ ...f, payFromBankId: e.target.value }))}
                        className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                      >
                        {operatingAccounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name} ({fmtMoney(a.bookBalance, a.currency)})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'ចំនួនទឹកប្រាក់' : 'Amount'}</label>
                    <input
                      type="number"
                      step="0.01"
                      value={ccForm.amount}
                      onChange={(e) => setCcForm((f) => ({ ...f, amount: e.target.value }))}
                      placeholder="0.00"
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <button
                      type="button"
                      disabled={ccMut.isPending || !(Number(ccForm.amount) > 0)}
                      onClick={() => ccMut.mutate()}
                      className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
                    >
                      {ccMut.isPending ? 'Posting...' : km ? 'កត់ត្រាប្រតិបត្តិការប័ណ្ណ' : 'Post Credit Card Transaction'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ═══════════════════ MAKE DEPOSITS (UNDEPOSITED FUNDS) ═══════════════════ */}
          {activeTab === 'deposits' && (
            <div className="grid gap-6 lg:grid-cols-2">
              <label className="flex items-start gap-3 rounded-2xl border border-indigo-200 bg-indigo-50/60 p-4 text-sm lg:col-span-2">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4"
                  checked={cashToUndeposited}
                  disabled={settingsMut.isPending || !dashQ.data}
                  onChange={(e) => settingsMut.mutate(e.target.checked)}
                />
                <span>
                  <b className="text-slate-900">
                    {km ? 'ដាក់ការលក់ជាសាច់ប្រាក់ទៅ Undeposited Funds សិន' : 'Put cash sales in Undeposited Funds until deposited'}
                  </b>
                  <span className="block text-xs text-slate-600">
                    {km
                      ? 'ការលក់ជាសាច់ប្រាក់ (POS និងវិក្កយបត្រ) ដែលមិនបានជ្រើសគណនី នឹងរង់ចាំនៅទីនេះ រួចបងដាក់ចូលធនាគារជាមួយគ្នាតាមថ្ងៃ ឬអ្នកគិតលុយ។ មិនប៉ះពាល់ការលក់ដែលបានជ្រើសគណនីធនាគាររួចហើយទេ។'
                      : 'Cash taken at POS or on invoices with no account chosen waits here; then deposit it to the bank together, by day or by cashier. Sales where a bank account was chosen are not affected. Admins only.'}
                  </span>
                </span>
              </label>
              {/* Step 1: Receive into Undeposited Funds */}
              <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <h2 className="text-base font-bold text-slate-900">
                  {km ? 'ជំហាន ១ · ទទួលប្រាក់ចូល Undeposited Funds (1040)' : 'Step 1 · Receive Payment into Undeposited Funds'}
                </h2>
                <div className="grid gap-3 sm:grid-cols-2">
                  <input
                    value={rcptForm.payerName}
                    onChange={(e) => setRcptForm((f) => ({ ...f, payerName: e.target.value }))}
                    placeholder={km ? 'ឈ្មោះអតិថិជន' : 'Customer / Payer Name'}
                    className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                  <input
                    type="number"
                    step="0.01"
                    value={rcptForm.amount}
                    onChange={(e) => setRcptForm((f) => ({ ...f, amount: e.target.value }))}
                    placeholder="Amount ($)"
                    className="rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold"
                  />
                  <select
                    value={rcptForm.paymentMethod}
                    onChange={(e) => setRcptForm((f) => ({ ...f, paymentMethod: e.target.value }))}
                    className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  >
                    <option value="CASH">Cash</option>
                    <option value="CHECK">Check</option>
                    <option value="KHQR">Bakong KHQR</option>
                    <option value="CARD">Card / POS</option>
                  </select>
                  <select
                    value={rcptForm.creditAccountCode}
                    onChange={(e) => setRcptForm((f) => ({ ...f, creditAccountCode: e.target.value }))}
                    className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  >
                    <option value="1200">1200 — Accounts Receivable</option>
                    <option value="4100">4100 — Sales Revenue (Cash Sale)</option>
                    <option value="4300">4300 — Other Income</option>
                  </select>
                </div>
                <button
                  type="button"
                  disabled={recUndepMut.isPending || !rcptForm.payerName.trim() || !(Number(rcptForm.amount) > 0)}
                  onClick={() => recUndepMut.mutate()}
                  className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {km ? 'ទទួលប្រាក់ចូលគណនីរង់ចាំ' : 'Record Receipt (Dr 1040 Undeposited)'}
                </button>

                <div className="border-t border-slate-100 pt-4">
                  <div className="mb-2 text-xs font-bold uppercase text-slate-500">
                    {km ? 'បង្កាន់ដៃដែលកំពុងរង់ចាំដាក់ចូលធនាគារ' : 'Held Receipts Ready to Deposit'} ({heldReceipts.length})
                  </div>
                  <div className="max-h-72 space-y-2 overflow-y-auto">
                    {heldReceipts.length === 0 ? (
                      <div className="rounded-xl bg-slate-50 p-4 text-center text-xs text-slate-400">
                        {km ? 'មិនមានប្រាក់រង់ចាំដាក់ចូលធនាគារទេ' : 'No held receipts in Undeposited Funds.'}
                      </div>
                    ) : (
                      heldReceipts.map((r) => {
                        const checked = selectedReceipts.includes(r.id);
                        return (
                          <label
                            key={r.id}
                            className={cx(
                              'flex cursor-pointer items-center justify-between rounded-xl border p-3 text-sm',
                              checked ? 'border-indigo-400 bg-indigo-50/70' : 'border-slate-200 hover:bg-slate-50',
                            )}
                          >
                            <div className="flex items-center gap-2.5">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  setSelectedReceipts((prev) =>
                                    prev.includes(r.id) ? prev.filter((x) => x !== r.id) : [...prev, r.id],
                                  )
                                }
                              />
                              <div>
                                <div className="font-semibold text-slate-800">{r.payerName}</div>
                                <div className="text-xs text-slate-500">
                                  {r.receiptNumber} · {r.paymentMethod} · {r.receiptDate.slice(0, 10)}
                                </div>
                              </div>
                            </div>
                            <span className="font-code-mono font-bold text-emerald-700">{fmtMoney(r.amount, r.currency)}</span>
                          </label>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>

              {/* Step 2: Make Deposit Slip */}
              <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <h2 className="text-base font-bold text-slate-900">
                  {km ? 'ជំហាន ២ · ដាក់ប្រាក់ចូលធនាគារ (Make Deposit)' : 'Step 2 · Create Bank Deposit Slip'}
                </h2>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'ដាក់ចូលគណនីធនាគារ' : 'Deposit To Account'}</label>
                    <select
                      value={depositForm.bankAccountId || operatingAccounts[0]?.id}
                      onChange={(e) => setDepositForm((f) => ({ ...f, bankAccountId: e.target.value }))}
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    >
                      {operatingAccounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} ({a.currency})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'ថ្ងៃដាក់ប្រាក់' : 'Deposit Date'}</label>
                    <input
                      type="date"
                      value={depositForm.depositDate}
                      onChange={(e) => setDepositForm((f) => ({ ...f, depositDate: e.target.value }))}
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'កម្រៃធនាគារ/Provider (បើមាន)' : 'Provider / Bank Fee'}</label>
                    <input
                      type="number"
                      step="0.01"
                      value={depositForm.providerFee}
                      onChange={(e) => setDepositForm((f) => ({ ...f, providerFee: e.target.value }))}
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'លេខស្លីបធនាគារ' : 'Bank Slip Ref #'}</label>
                    <input
                      value={depositForm.reference}
                      onChange={(e) => setDepositForm((f) => ({ ...f, reference: e.target.value }))}
                      placeholder="SLIP-2026-01"
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                </div>

                {/* Optional Extra Funds (Capital / Loan / Other Income) */}
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <div className="mb-2 text-xs font-bold uppercase text-slate-600">
                    {km ? 'ប្រាក់បន្ថែមផ្ទាល់ (ឧ. ដើមទុនម្ចាស់ ឬកម្ចី)' : 'Optional Direct Funds (Capital / Loan / Income)'}
                  </div>
                  <div className="grid gap-2 sm:grid-cols-3">
                    <input
                      value={depositForm.extraFrom}
                      onChange={(e) => setDepositForm((f) => ({ ...f, extraFrom: e.target.value }))}
                      placeholder="Received From"
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                    <select
                      value={depositForm.extraAccount}
                      onChange={(e) => setDepositForm((f) => ({ ...f, extraAccount: e.target.value }))}
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    >
                      <option value="3100">3100 — Owner's Capital</option>
                      <option value="2500">2500 — Loan Payable</option>
                      <option value="4300">4300 — Other Income</option>
                    </select>
                    <input
                      type="number"
                      step="0.01"
                      value={depositForm.extraAmount}
                      onChange={(e) => setDepositForm((f) => ({ ...f, extraAmount: e.target.value }))}
                      placeholder="Amount ($)"
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold"
                    />
                  </div>
                </div>

                <div className="rounded-xl bg-indigo-50 p-4 text-sm">
                  <div className="flex justify-between">
                    <span>{km ? 'បង្កាន់ដៃដែលបានជ្រើស' : 'Selected Undeposited Receipts'} ({selectedReceipts.length})</span>
                    <span className="font-code-mono font-bold">{fmtMoney(selectedReceiptsSum)}</span>
                  </div>
                  <div className="mt-1 flex justify-between">
                    <span>{km ? 'ប្រាក់បន្ថែមផ្ទាល់' : 'Direct Funds'}</span>
                    <span className="font-code-mono font-bold">{fmtMoney(Number(depositForm.extraAmount) || 0)}</span>
                  </div>
                  <div className="mt-2 flex justify-between border-t border-indigo-200 pt-2 text-base font-extrabold text-indigo-800">
                    <span>{km ? 'ទឹកប្រាក់សុទ្ធចូលធនាគារ' : 'Net Bank Deposit'}</span>
                    <span className="font-code-mono">
                      {fmtMoney(Math.max(0, selectedReceiptsSum + (Number(depositForm.extraAmount) || 0) - (Number(depositForm.providerFee) || 0)))}
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={
                    makeDepositMut.isPending ||
                    (selectedReceipts.length === 0 && !(Number(depositForm.extraAmount) > 0 && depositForm.extraFrom.trim()))
                  }
                  onClick={() => makeDepositMut.mutate()}
                  className="w-full rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {makeDepositMut.isPending ? 'Posting...' : km ? 'បញ្ជាក់ការដាក់ប្រាក់ចូលធនាគារ' : 'Post Deposit Slip (Dr Bank / Cr Undeposited)'}
                </button>
              </div>
            </div>
          )}

          {/* ═══════════════════ TRANSFER FUNDS ═══════════════════ */}
          {activeTab === 'transfers' && (
            <div className="max-w-2xl space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
              <h2 className="text-base font-bold text-slate-900">
                {km ? 'ផ្ទេរប្រាក់រវាងគណនីខ្លួនឯង (Transfer Funds)' : 'Internal Fund Transfer (Balance Sheet Only)'}
              </h2>
              <p className="text-xs text-slate-500">
                {km
                  ? 'ផ្ទេររវាងធនាគារ និងសាច់ប្រាក់ ឬ USD ↔ KHR ដោយមិនប៉ះពាល់ចំណូល/ចំណាយ (Dr Bank B · Cr Bank A)។'
                  : 'Move funds between your own accounts (Bank ↔ Petty Cash, USD ↔ KHR). Never hits Revenue or Expense except optional transfer fees.'}
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'ផ្ទេរចេញពី (From)' : 'Transfer From'}</label>
                  <select
                    value={xfrForm.fromAccountId || operatingAccounts[0]?.id}
                    onChange={(e) => setXfrForm((f) => ({ ...f, fromAccountId: e.target.value }))}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  >
                    {operatingAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({fmtMoney(a.bookBalance, a.currency)})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'ផ្ទេរចូលទៅ (To)' : 'Transfer To'}</label>
                  <select
                    value={xfrForm.toAccountId || operatingAccounts[1]?.id || operatingAccounts[0]?.id}
                    onChange={(e) => setXfrForm((f) => ({ ...f, toAccountId: e.target.value }))}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  >
                    {operatingAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({fmtMoney(a.bookBalance, a.currency)})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'ចំនួនទឹកប្រាក់' : 'Amount'}</label>
                  <input
                    type="number"
                    step="0.01"
                    value={xfrForm.amount}
                    onChange={(e) => setXfrForm((f) => ({ ...f, amount: e.target.value }))}
                    placeholder="0.00"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'កម្រៃផ្ទេរ (បើមាន)' : 'Transfer Fee (optional)'}</label>
                  <input
                    type="number"
                    step="0.01"
                    value={xfrForm.transferFee}
                    onChange={(e) => setXfrForm((f) => ({ ...f, transferFee: e.target.value }))}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'ថ្ងៃផ្ទេរ' : 'Date'}</label>
                  <input
                    type="date"
                    value={xfrForm.transferDate}
                    onChange={(e) => setXfrForm((f) => ({ ...f, transferDate: e.target.value }))}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'កំណត់ចំណាំ' : 'Memo / Ref'}</label>
                  <input
                    value={xfrForm.memo}
                    onChange={(e) => setXfrForm((f) => ({ ...f, memo: e.target.value }))}
                    placeholder="e.g., Replenish petty cash"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <button
                type="button"
                disabled={xfrMut.isPending || !(Number(xfrForm.amount) > 0)}
                onClick={() => xfrMut.mutate()}
                className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {xfrMut.isPending ? 'Transferring...' : km ? 'បញ្ជាក់ការផ្ទេរប្រាក់' : 'Post Fund Transfer'}
              </button>
            </div>
          )}

          {/* ═══════════════════ RECONCILE ═══════════════════ */}
          {activeTab === 'reconcile' && (
            <div className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    {km ? 'ផ្ទៀងផ្ទាត់របាយការណ៍ធនាគារ (Reconcile)' : 'Bank Statement Reconciliation'}
                  </h2>
                  <p className="text-xs text-slate-500">
                    Beginning Balance + Cleared Deposits − Cleared Payments − Service Charge + Interest = Statement Ending (Difference = 0.00)
                  </p>
                </div>
                <select
                  value={selectedAccountId}
                  onChange={(e) => {
                    setSelectedAccountId(e.target.value);
                    setClearedIds([]);
                  }}
                  className="rounded-xl border border-slate-300 px-3 py-2 text-sm font-semibold"
                >
                  {accounts.filter((a) => a.accountType !== 'UNDEPOSITED_FUNDS').map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.currency})
                    </option>
                  ))}
                </select>
              </div>
              {(recHelpQ.data?.matchedEntryIds.length ?? 0) > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-900 ring-1 ring-emerald-200">
                  <span>
                    {km
                      ? `របាយការណ៍ធនាគារបានបញ្ជាក់ ${recHelpQ.data!.matchedEntryIds.length} ប្រតិបត្តិការ${recHelpQ.data!.statementEndingBalance !== null ? ` · សមតុល្យចុងក្រោយ ${fmtMoney(recHelpQ.data!.statementEndingBalance!)}` : ''}`
                      : `The bank statement confirmed ${recHelpQ.data!.matchedEntryIds.length} entries${recHelpQ.data!.statementEndingBalance !== null ? ` · ending balance ${fmtMoney(recHelpQ.data!.statementEndingBalance!)}` : ''}`}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const ids = new Set(unreconciledEntries.map((e) => e.id));
                      setClearedIds(recHelpQ.data!.matchedEntryIds.filter((id) => ids.has(id)));
                      setRecForm((f) => ({
                        ...f,
                        ...(recHelpQ.data!.statementEndingBalance !== null && !f.statementEndingBalance ? { statementEndingBalance: String(recHelpQ.data!.statementEndingBalance) } : {}),
                        ...(recHelpQ.data!.statementDate ? { statementDate: recHelpQ.data!.statementDate } : {}),
                      }));
                    }}
                    className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700"
                  >
                    {km ? 'ធីកអ្វីដែលរបាយការណ៍បានផ្គូផ្គង' : 'Tick what the statement matched'}
                  </button>
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-4">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'ថ្ងៃរបាយការណ៍' : 'Statement Date'}</label>
                  <input
                    type="date"
                    value={recForm.statementDate}
                    onChange={(e) => setRecForm((f) => ({ ...f, statementDate: e.target.value }))}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'សមតុល្យចុងគ្រាធនាគារ' : 'Statement Ending Balance'}</label>
                  <input
                    type="number"
                    step="0.01"
                    value={recForm.statementEndingBalance}
                    onChange={(e) => setRecForm((f) => ({ ...f, statementEndingBalance: e.target.value }))}
                    placeholder="0.00"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'កម្រៃសេវាធនាគារ' : 'Service Charge (6810)'}</label>
                  <input
                    type="number"
                    step="0.01"
                    value={recForm.serviceCharge}
                    onChange={(e) => setRecForm((f) => ({ ...f, serviceCharge: e.target.value }))}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'ការប្រាក់ទទួលបាន' : 'Interest Earned (4910)'}</label>
                  <input
                    type="number"
                    step="0.01"
                    value={recForm.interestEarned}
                    onChange={(e) => setRecForm((f) => ({ ...f, interestEarned: e.target.value }))}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              {/* Live Difference Control Bar */}
              <div className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm sm:grid-cols-5">
                <div>
                  <div className="text-xs text-slate-500">Beginning</div>
                  <div className="font-code-mono font-bold">{fmtMoney(recCalc.beginning)}</div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">+ Cleared Deposits</div>
                  <div className="font-code-mono font-bold text-emerald-600">{fmtMoney(recCalc.deposits)}</div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">− Cleared Payments</div>
                  <div className="font-code-mono font-bold text-rose-600">{fmtMoney(recCalc.payments)}</div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">= Cleared Ending</div>
                  <div className="font-code-mono font-bold text-slate-900">{fmtMoney(recCalc.clearedEnding)}</div>
                </div>
                <div className="text-right">
                  <div className="text-xs text-slate-500">Difference</div>
                  <div
                    className={cx(
                      'font-code-mono text-base font-extrabold',
                      Math.abs(recCalc.diff) < 0.01 ? 'text-emerald-600' : 'text-rose-600',
                    )}
                  >
                    {fmtMoney(recCalc.diff)}
                  </div>
                </div>
              </div>

              {/* Unreconciled Checklist */}
              <div className="max-h-72 overflow-y-auto rounded-xl border border-slate-200">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                    <tr>
                      <th className="px-3 py-2 w-10">Clr</th>
                      <th className="px-3 py-2">Date</th>
                      <th className="px-3 py-2">Description</th>
                      <th className="px-3 py-2 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {unreconciledEntries.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-6 text-center text-slate-400">
                          {km ? 'ប្រតិបត្តិការទាំងអស់ត្រូវបានផ្ទៀងផ្ទាត់រួចហើយ!' : 'All transactions in this account are reconciled!'}
                        </td>
                      </tr>
                    ) : (
                      unreconciledEntries.map((e) => (
                        <tr key={e.id} className="hover:bg-slate-50">
                          <td className="px-3 py-2">
                            <input
                              type="checkbox"
                              checked={clearedIds.includes(e.id)}
                              onChange={() =>
                                setClearedIds((prev) => (prev.includes(e.id) ? prev.filter((x) => x !== e.id) : [...prev, e.id]))
                              }
                            />
                          </td>
                          <td className="px-3 py-2 text-slate-600">{e.txDate.slice(0, 10)}</td>
                          <td className="px-3 py-2 text-slate-800">{e.description}</td>
                          <td className={cx('px-3 py-2 text-right font-code-mono font-bold', e.amount >= 0 ? 'text-emerald-600' : 'text-rose-600')}>
                            {fmtMoney(e.amount, e.currency)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-500">
                  {recHistQ.data?.reconciliations?.length ?? 0} {km ? 'ប្រវត្តិផ្ទៀងផ្ទាត់កន្លងមក' : 'past completed reconciliation(s)'}
                </span>
                <button
                  type="button"
                  disabled={reconcileMut.isPending || recForm.statementEndingBalance === '' || Math.abs(recCalc.diff) >= 0.01}
                  onClick={() => reconcileMut.mutate()}
                  className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {km ? 'បញ្ចប់ការផ្ទៀងផ្ទាត់ (Diff = $0.00)' : 'Finish Reconciliation (Diff = $0.00)'}
                </button>
              </div>
            </div>
          )}

          {/* ═══════════════════ BANK FEEDS ═══════════════════ */}
          {activeTab === 'feeds' && (
            <div className="space-y-5">
              <StatementImport
                accounts={operatingAccounts}
                accountId={selectedAccountId}
                setAccountId={setSelectedAccountId}
                km={km}
                onImported={invalidateAll}
              />
              <StatementMatches
                accountId={selectedAccountId}
                currency={operatingAccounts.find((a) => a.id === selectedAccountId)?.currency ?? 'USD'}
                coa={coa}
                km={km}
              />
            </div>
          )}

          {/* ═══════════════════ LOAN MANAGER ═══════════════════ */}
          {activeTab === 'loans' && (
            <div className="grid gap-6 lg:grid-cols-3">
              <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <h2 className="text-base font-bold text-slate-900">{km ? 'បង្កើតប្រាក់កម្ចីថ្មី' : 'New Business Loan'}</h2>
                <div className="space-y-3">
                  <input
                    value={loanForm.lenderName}
                    onChange={(e) => setLoanForm((f) => ({ ...f, lenderName: e.target.value }))}
                    placeholder={km ? 'ឈ្មោះធនាគារ / អ្នកផ្តល់កម្ចី' : 'Lender Name (e.g., ABA Bank)'}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="number"
                      step="0.01"
                      value={loanForm.principalAmount}
                      onChange={(e) => setLoanForm((f) => ({ ...f, principalAmount: e.target.value }))}
                      placeholder="Principal ($)"
                      className="rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold"
                    />
                    <input
                      type="number"
                      step="0.1"
                      value={loanForm.annualInterestRate}
                      onChange={(e) => setLoanForm((f) => ({ ...f, annualInterestRate: e.target.value }))}
                      placeholder="Annual Rate (%)"
                      className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="number"
                      value={loanForm.termMonths}
                      onChange={(e) => setLoanForm((f) => ({ ...f, termMonths: e.target.value }))}
                      placeholder="Term (Months)"
                      className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    />
                    <input
                      type="date"
                      value={loanForm.startDate}
                      onChange={(e) => setLoanForm((f) => ({ ...f, startDate: e.target.value }))}
                      className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <label className="flex items-center gap-2 text-xs text-slate-600">
                    <input
                      type="checkbox"
                      checked={loanForm.recordDisbursement}
                      onChange={(e) => setLoanForm((f) => ({ ...f, recordDisbursement: e.target.checked }))}
                    />
                    <span>{km ? 'កត់ត្រាប្រាក់ចូលធនាគារភ្លាម (Dr Bank / Cr 2500)' : 'Post loan proceeds to bank (Dr Bank / Cr 2500)'}</span>
                  </label>
                  <button
                    type="button"
                    disabled={createLoanMut.isPending || !loanForm.lenderName.trim() || !(Number(loanForm.principalAmount) > 0)}
                    onClick={() => createLoanMut.mutate()}
                    className="w-full rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    {km ? 'បង្កើតកម្ចី' : 'Create Loan'}
                  </button>
                </div>
              </div>

              <div className="space-y-4 lg:col-span-2">
                {(loansQ.data?.loans ?? []).length === 0 ? (
                  <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-slate-400">
                    {km ? 'មិនទាន់មានប្រាក់កម្ចីនៅឡើយទេ' : 'No loans tracked yet.'}
                  </div>
                ) : (
                  loansQ.data!.loans.map((loan) => (
                    <div key={loan.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-base font-bold text-slate-900">
                            {loan.lenderName} <span className="font-code-mono text-xs text-slate-400">({loan.loanNumber})</span>
                          </div>
                          <div className="text-xs text-slate-500">
                            {loan.annualInterestRate}% p.a. · {loan.termMonths} months · Monthly Est. {fmtMoney(loan.monthlyPayment)}
                          </div>
                        </div>
                        <div className="flex items-center gap-3">
                          <div className="text-right">
                            <div className="text-xs text-slate-500">{km ? 'ប្រាក់ដើមនៅសល់' : 'Remaining Principal'}</div>
                            <div className="text-lg font-extrabold text-rose-600">{fmtMoney(loan.remainingPrincipal)}</div>
                          </div>
                          {loan.status === 'ACTIVE' && (
                            <button
                              type="button"
                              onClick={() => {
                                const nextInst = loan.schedule[0];
                                setRepayLoan(loan);
                                setRepayForm({
                                  bankAccountId: operatingAccounts[0]?.id ?? '',
                                  principalPaid: String(nextInst?.principal ?? 0),
                                  interestPaid: String(nextInst?.interest ?? 0),
                                  feePaid: '0',
                                  reference: '',
                                });
                              }}
                              className="rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-700"
                            >
                              {km ? 'សងប្រាក់កម្ចី' : 'Record Payment'}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* ═══════════════════ OTHER NAMES LIST ═══════════════════ */}
          {activeTab === 'other-names' && (
            <div className="grid gap-6 lg:grid-cols-3">
              <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <h2 className="text-base font-bold text-slate-900">{km ? 'បន្ថែមឈ្មោះផ្សេងៗ' : 'Add Other Name'}</h2>
                <p className="text-xs text-slate-500">
                  {km ? 'ម្ចាស់អាជីវកម្ម ដៃគូ ពន្ធដារ ឬអ្នកទទួលប្រាក់ម្តងម្កាល (មិនប៉ះពាល់ GL ទេ)។' : 'Owners, partners, lenders, or one-off payees (master data, non-posting).'}
                </p>
                <input
                  value={otherForm.name}
                  onChange={(e) => setOtherForm((f) => ({ ...f, name: e.target.value }))}
                  placeholder={km ? 'ឈ្មោះពេញ' : 'Full Name'}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
                <select
                  value={otherForm.category}
                  onChange={(e) => setOtherForm((f) => ({ ...f, category: e.target.value }))}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="OWNER">Owner</option>
                  <option value="PARTNER">Partner / Shareholder</option>
                  <option value="GOVERNMENT">Government / Tax</option>
                  <option value="LENDER">Lender / Bank</option>
                  <option value="UTILITY">Utility</option>
                  <option value="OTHER">Other</option>
                </select>
                <input
                  value={otherForm.phone}
                  onChange={(e) => setOtherForm((f) => ({ ...f, phone: e.target.value }))}
                  placeholder={km ? 'លេខទូរស័ព្ទ' : 'Phone'}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
                <button
                  type="button"
                  disabled={createOtherMut.isPending || !otherForm.name.trim()}
                  onClick={() => createOtherMut.mutate()}
                  className="w-full rounded-xl bg-indigo-600 px-4 py-2 text-sm font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {km ? 'រក្សាទុកឈ្មោះ' : 'Save Name'}
                </button>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-2">
                <h2 className="mb-3 text-base font-bold text-slate-900">{km ? 'បញ្ជីឈ្មោះផ្សេងៗ' : 'Other Names Directory'}</h2>
                <div className="divide-y divide-slate-100">
                  {(otherNamesQ.data?.items ?? []).length === 0 ? (
                    <div className="py-8 text-center text-sm text-slate-400">
                      {km ? 'មិនទាន់មានឈ្មោះនៅក្នុងបញ្ជីទេ' : 'No other names added yet.'}
                    </div>
                  ) : (
                    otherNamesQ.data!.items.map((item) => (
                      <div key={item.id} className="flex items-center justify-between py-3 text-sm">
                        <div>
                          <div className="font-semibold text-slate-900">{item.name}</div>
                          <div className="text-xs text-slate-500">
                            {item.category} {item.phone ? `· ${item.phone}` : ''}
                          </div>
                        </div>
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">
                          {item.category}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* New Bank/Cash/Card Account Modal */}
      <Modal
        open={showNewAccount}
        onClose={() => setShowNewAccount(false)}
        title={km ? 'បង្កើតគណនីធនាគារ / សាច់ប្រាក់ / ប័ណ្ណថ្មី' : 'New Bank, Cash, Wallet or Card Account'}
      >
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'ប្រភេទគណនី' : 'Account Type'}</label>
              <select
                value={newAcc.accountType}
                onChange={(e) => setNewAcc((f) => ({ ...f, accountType: e.target.value }))}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="BANK">Bank Account (1020)</option>
                <option value="CASH">Cash Register (1010)</option>
                <option value="PETTY_CASH">Petty Cash (1015)</option>
                <option value="DIGITAL_WALLET">Digital Wallet / KHQR (1020)</option>
                <option value="CREDIT_CARD">Corporate Credit Card (2150)</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">{km ? 'រូបិយប័ណ្ណ' : 'Currency'}</label>
              <select
                value={newAcc.currency}
                onChange={(e) => setNewAcc((f) => ({ ...f, currency: e.target.value }))}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="USD">USD ($)</option>
                <option value="KHR">KHR (៛)</option>
              </select>
            </div>
          </div>
          <input
            value={newAcc.name}
            onChange={(e) => setNewAcc((f) => ({ ...f, name: e.target.value }))}
            placeholder={km ? 'ឈ្មោះគណនី (ឧ. ABA Business USD)' : 'Account Name (e.g., ABA Business USD)'}
            className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
          />
          <div className="grid grid-cols-2 gap-3">
            <input
              value={newAcc.bankName}
              onChange={(e) => setNewAcc((f) => ({ ...f, bankName: e.target.value }))}
              placeholder={km ? 'ឈ្មោះធនាគារ (ឧ. ABA Bank)' : 'Bank / Institution'}
              className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              value={newAcc.accountNumber}
              onChange={(e) => setNewAcc((f) => ({ ...f, accountNumber: e.target.value }))}
              placeholder={km ? 'លេខគណនី (ស្រេចចិត្ត)' : 'Account # (optional)'}
              className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">
              {km ? 'សមតុល្យដើមគ្រា (បង្កើតទិនានុប្បវត្តិស្វ័យប្រវត្តិ)' : 'Opening Balance (posts balanced GL entry)'}
            </label>
            <input
              type="number"
              step="0.01"
              value={newAcc.openingBalance}
              onChange={(e) => setNewAcc((f) => ({ ...f, openingBalance: e.target.value }))}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowNewAccount(false)}
              className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600"
            >
              {km ? 'បោះបង់' : 'Cancel'}
            </button>
            <button
              type="button"
              disabled={createAccMut.isPending || !newAcc.name.trim() || !newAcc.bankName.trim()}
              onClick={() => createAccMut.mutate()}
              className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {createAccMut.isPending ? 'Saving...' : km ? 'បង្កើតគណនី' : 'Create Account'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Loan Repayment Modal */}
      <Modal
        open={Boolean(repayLoan)}
        onClose={() => setRepayLoan(null)}
        title={repayLoan ? `${km ? 'សងប្រាក់កម្ចី' : 'Record Loan Repayment'} — ${repayLoan.lenderName}` : ''}
      >
        <div className="space-y-3">
          <div className="text-xs text-slate-500">
            Posts: <strong>Dr 2500 Loan Payable</strong> (Principal) + <strong>Dr 6820 Interest Expense</strong> · <strong>Cr Bank</strong>
          </div>
          <select
            value={repayForm.bankAccountId}
            onChange={(e) => setRepayForm((f) => ({ ...f, bankAccountId: e.target.value }))}
            className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
          >
            {operatingAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({fmtMoney(a.bookBalance, a.currency)})
              </option>
            ))}
          </select>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">Principal</label>
              <input
                type="number"
                step="0.01"
                value={repayForm.principalPaid}
                onChange={(e) => setRepayForm((f) => ({ ...f, principalPaid: e.target.value }))}
                className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-sm font-bold"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">Interest</label>
              <input
                type="number"
                step="0.01"
                value={repayForm.interestPaid}
                onChange={(e) => setRepayForm((f) => ({ ...f, interestPaid: e.target.value }))}
                className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-sm font-bold"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">Fee</label>
              <input
                type="number"
                step="0.01"
                value={repayForm.feePaid}
                onChange={(e) => setRepayForm((f) => ({ ...f, feePaid: e.target.value }))}
                className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-sm"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setRepayLoan(null)}
              className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={repayMut.isPending}
              onClick={() => repayMut.mutate()}
              className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {repayMut.isPending ? 'Posting...' : 'Post Repayment'}
            </button>
          </div>
        </div>
      </Modal>
    </UserShell>
  );
}
