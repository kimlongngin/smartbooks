import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { EmptyState, Icon, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { useTaxMode } from '@/components/commerce/VatChoice';
import { Chip, Label, PageTitle, Panel, btnPrimary, inputCls, money, shortDate, useCustomerList } from './shared';

interface ChargeRow {
  id: string;
  orderNumber: string;
  ref: string | null;
  customerId: string | null;
  customerName: string;
  description: string;
  total: number;
  paid: number;
  balance: number;
  date: string;
  dueDate: string | null;
}

interface Product {
  id: string;
  sku: string;
  name: string;
  nameKm: string | null;
  sellingPrice: number;
}

/** Enter Statement Charges: small recurring charges posted straight to the customer's A/R register (Dr A/R / Cr Income). */
export default function StatementChargesPage() {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const taxMode = useTaxMode();

  const [customerId, setCustomerId] = useState('');
  const [productId, setProductId] = useState('');
  const [description, setDescription] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [unitPrice, setUnitPrice] = useState('');
  const [vat, setVat] = useState<number>(0);
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');

  const customersQ = useCustomerList('');
  const productsQ = useQuery({
    queryKey: ['commerce', 'products', 'stmt-chg', company?.id],
    queryFn: () => api<{ items: Product[] }>('/commerce/products'),
    enabled: Boolean(company?.id),
  });
  const chargesQ = useQuery({
    queryKey: ['customer-tools', 'statement-charges', company?.id],
    queryFn: () => api<{ charges: ChargeRow[] }>('/commerce/customer-tools/statement-charges'),
    enabled: Boolean(company?.id),
  });

  const customers = customersQ.data?.items ?? [];
  const products = productsQ.data?.items ?? [];
  const charges = chargesQ.data?.charges ?? [];
  const vatRate = taxMode.data?.mode === 'NO_VAT' ? 0 : vat;
  const lineTotal = (Number(quantity) || 0) * (Number(unitPrice) || 0) * (1 + vatRate / 100);
  const valid = Boolean(customerId && description.trim() && Number(quantity) >= 1 && Number(unitPrice) > 0);

  const save = useMutation({
    mutationFn: () =>
      api<{ charge: { orderNumber: string; total: number } }>('/commerce/customer-tools/statement-charges', {
        method: 'POST',
        body: {
          customerId,
          productId: productId || null,
          description: description.trim(),
          quantity: Number(quantity) || 1,
          unitPrice: Number(unitPrice),
          taxRatePct: vatRate,
          dueDate: dueDate || null,
          notes: notes.trim() || null,
        },
      }),
    onSuccess: (r) => {
      toast.success(t(`Posted ${r.charge.orderNumber} (${money(r.charge.total)}) to A/R`, `បានកត់ត្រា ${r.charge.orderNumber} (${money(r.charge.total)}) ទៅ A/R`));
      setDescription('');
      setProductId('');
      setQuantity('1');
      setUnitPrice('');
      setNotes('');
      void qc.invalidateQueries({ queryKey: ['customer-tools'] });
      void qc.invalidateQueries({ queryKey: ['commerce'] });
      void qc.invalidateQueries({ queryKey: ['accounting'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <UserShell breadcrumb={t('Statement charges', 'ការគិតថ្លៃរបាយការណ៍')}>
      <div className="flex flex-col gap-4 py-5" style={km ? { fontFamily: "'Kantumruy Pro', Inter, sans-serif" } : undefined}>
        <PageTitle
          icon="post_add"
          gradient="from-sky-500 to-blue-600"
          title={t('Enter Statement Charges', 'បញ្ចូលការគិតថ្លៃរបាយការណ៍')}
          subtitle={t(
            'Post small recurring charges directly to a customer’s account register (Dr A/R / Cr Income) — appears on their next statement.',
            'កត់ត្រាការគិតថ្លៃតូចៗប្រចាំខែដោយផ្ទាល់ទៅគណនីអតិថិជន (Dr A/R / Cr ចំណូល) — នឹងបង្ហាញលើរបាយការណ៍គណនី។',
          )}
          actions={
            <Link to="/app/customers/statements" className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-[13px] font-semibold text-slate-700 hover:bg-slate-50">
              <Icon name="description" className="text-[18px]" /> {t('Create Statements', 'បង្កើតរបាយការណ៍')}
            </Link>
          }
        />

        <div className="grid gap-4 xl:grid-cols-[420px_1fr]">
          <Panel title={t('New statement charge', 'ការគិតថ្លៃថ្មី')} icon="add_card">
            <div className="flex flex-col gap-3">
              <div>
                <Label>{t('Customer', 'អតិថិជន')}</Label>
                <select className={inputCls} value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
                  <option value="">{t('Choose a customer…', 'ជ្រើសអតិថិជន…')}</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                      {c.phone ? ` · ${c.phone}` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label hint={t('optional', 'ស្រេចចិត្ត')}>{t('Item / Service', 'ទំនិញ / សេវា')}</Label>
                <select
                  className={inputCls}
                  value={productId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setProductId(id);
                    const p = products.find((x) => x.id === id);
                    if (p) {
                      setDescription(km && p.nameKm ? p.nameKm : p.name);
                      setUnitPrice(String(p.sellingPrice));
                    }
                  }}
                >
                  <option value="">{t('Custom statement charge (type below)', 'ការគិតថ្លៃផ្ទាល់ (វាយខាងក្រោម)')}</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.sku} · {km && p.nameKm ? p.nameKm : p.name} — {money(p.sellingPrice)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label>{t('Description', 'បរិយាយ')}</Label>
                <input
                  className={inputCls}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t('e.g. Monthly maintenance / delivery fee', 'ឧ. ថ្លៃថែទាំប្រចាំខែ / ដឹកជញ្ជូន')}
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label>{t('Qty', 'ចំនួន')}</Label>
                  <input className={inputCls} inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value.replace(/\D/g, ''))} />
                </div>
                <div>
                  <Label>{t('Amount ($)', 'ទឹកប្រាក់ ($)')}</Label>
                  <input className={inputCls} inputMode="decimal" value={unitPrice} onChange={(e) => setUnitPrice(e.target.value.replace(/[^0-9.]/g, ''))} placeholder="0.00" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label>{t('VAT', 'អាករ')}</Label>
                  {taxMode.data?.mode === 'NO_VAT' ? (
                    <div className="flex h-10 items-center rounded-xl bg-slate-100 px-3 text-[13px] font-semibold text-slate-500">{t('No VAT', 'គ្មានអាករ')}</div>
                  ) : (
                    <select className={inputCls} value={String(vatRate)} onChange={(e) => setVat(Number(e.target.value))}>
                      <option value="0">{t('No VAT (0%)', 'គ្មានអាករ (0%)')}</option>
                      <option value={String(taxMode.data?.defaultVatRate ?? 10)}>{t(`VAT ${taxMode.data?.defaultVatRate ?? 10}%`, `អាករ ${taxMode.data?.defaultVatRate ?? 10}%`)}</option>
                    </select>
                  )}
                </div>
                <div>
                  <Label hint={t('optional', 'ស្រេចចិត្ត')}>{t('Due date', 'ថ្ងៃកំណត់')}</Label>
                  <input type="date" className={inputCls} value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
                </div>
              </div>
              <div>
                <Label hint={t('optional', 'ស្រេចចិត្ត')}>{t('Memo', 'កំណត់ចំណាំ')}</Label>
                <input className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={t('Reference or period…', 'លេខយោង ឬរយៈពេល…')} />
              </div>

              <div className="rounded-xl bg-slate-50 px-3 py-2 text-[12px] text-slate-600">
                <b>{t('Journal entry:', 'កំណត់ត្រាគណនេយ្យ៖')}</b> Dr Accounts Receivable / Cr Income{vatRate > 0 ? ' + Cr VAT' : ''} · <b className="text-slate-900">{money(lineTotal)}</b>
              </div>

              <button type="button" className={cx(btnPrimary, 'w-full justify-center')} disabled={!valid || save.isPending} onClick={() => save.mutate()}>
                <Icon name={save.isPending ? 'progress_activity' : 'check_circle'} className={cx('text-[18px]', save.isPending && 'animate-spin')} />
                {t(`Post Statement Charge (${money(lineTotal)})`, `កត់ត្រាការគិតថ្លៃ (${money(lineTotal)})`)}
              </button>
            </div>
          </Panel>

          <Panel title={t('Recent statement charges', 'ការគិតថ្លៃរបាយការណ៍ថ្មីៗ')} icon="history" bodyClass="p-0">
            {chargesQ.isLoading ? (
              <Skeleton className="m-4 h-48" />
            ) : charges.length === 0 ? (
              <EmptyState
                icon="post_add"
                title={t('No statement charges yet', 'មិនទាន់មានការគិតថ្លៃរបាយការណ៍ទេ')}
                description={t('Charges entered on the left post straight to A/R and appear on Customer Statements.', 'ការគិតថ្លៃដែលបញ្ចូលខាងឆ្វេង នឹងកត់ត្រាទៅ A/R និងបង្ហាញលើរបាយការណ៍អតិថិជន។')}
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-[13px]">
                  <thead>
                    <tr className="border-b border-slate-100 bg-slate-50/70 text-left text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      <th className="px-4 py-2.5">{t('Date', 'ថ្ងៃ')}</th>
                      <th className="px-3 py-2.5">{t('Customer', 'អតិថិជន')}</th>
                      <th className="px-3 py-2.5">{t('Charge', 'បរិយាយ')}</th>
                      <th className="px-3 py-2.5 text-right">{t('Amount', 'ទឹកប្រាក់')}</th>
                      <th className="px-4 py-2.5 text-right">{t('Status', 'ស្ថានភាព')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {charges.map((c) => (
                      <tr key={c.id} className="border-t border-slate-100 hover:bg-slate-50/70">
                        <td className="px-4 py-2.5 text-slate-500">{shortDate(c.date, km)}</td>
                        <td className="px-3 py-2.5">
                          <div className="font-semibold text-slate-900">{c.customerName}</div>
                          <div className="font-code-mono text-[11px] text-slate-400">{c.orderNumber}</div>
                        </td>
                        <td className="px-3 py-2.5 text-slate-700">{c.description}</td>
                        <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-slate-900">{money(c.total)}</td>
                        <td className="px-4 py-2.5 text-right">
                          <Chip tone={c.balance <= 0.009 ? 'green' : 'amber'}>
                            {c.balance <= 0.009 ? t('Paid', 'បានបង់') : `${t('Owed', 'ជំពាក់')} ${money(c.balance)}`}
                          </Chip>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
      </div>
    </UserShell>
  );
}
