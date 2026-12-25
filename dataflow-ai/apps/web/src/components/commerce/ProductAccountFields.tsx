import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { useActiveCompany } from '@/stores';
import { Icon } from '@/components/ui';

export interface ProductAccounts {
  salesAccountId: string;
  inventoryAccountId: string;
  cogsAccountId: string;
}
export const EMPTY_PRODUCT_ACCOUNTS: ProductAccounts = { salesAccountId: '', inventoryAccountId: '', cogsAccountId: '' };

type Choice = { id: string; code: string; name: string; nameKm: string | null };
interface Choices {
  sales: Choice[];
  inventory: Choice[];
  cogs: Choice[];
  defaults: { salesAccountId: string | null; inventoryAccountId: string | null; cogsAccountId: string | null };
}

/** The product's Chart of Accounts links. Empty = the company's general account (shown as the first option). */
export function ProductAccountFields({ value, onChange }: { value: ProductAccounts; onChange: (v: ProductAccounts) => void }) {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const q = useQuery({
    queryKey: ['commerce', 'product-accounts', company?.id],
    queryFn: () => api<Choices>('/commerce/product-accounts'),
    enabled: Boolean(company?.id),
    staleTime: 60_000,
  });
  const label = (c: Choice) => `${c.code} · ${km && c.nameKm ? c.nameKm : c.name}`;
  const generalName = (list: Choice[], id: string | null, fallback: string) => {
    const c = list.find((x) => x.id === id);
    return c ? label(c) : fallback;
  };

  const field = (key: keyof ProductAccounts, title: string, hint: string, list: Choice[], fallback: string) => (
    <div>
      <label className="font-bold">{title}</label>
      <select
        value={value[key]}
        onChange={(e) => onChange({ ...value, [key]: e.target.value })}
        className="mt-1 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm focus:border-blue-500 focus:outline-none"
      >
        <option value="">{t('General', 'ទូទៅ')}: {generalName(list, q.data?.defaults[key] ?? null, fallback)}</option>
        {list
          .filter((c) => c.id !== q.data?.defaults[key])
          .map((c) => (
            <option key={c.id} value={c.id}>
              {label(c)}
            </option>
          ))}
      </select>
      <p className="mt-0.5 text-[10px] text-slate-500">{hint}</p>
    </div>
  );

  return (
    <div className="space-y-2 rounded-2xl border border-indigo-100 bg-indigo-50/50 p-3 text-xs">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 font-bold text-indigo-900">
          <Icon name="account_tree" className="text-[16px]" />
          {t('Chart of Accounts', 'តារាងគណនី')}
        </div>
        <Link to="/app/accounting/coa" target="_blank" className="text-[11px] font-semibold text-indigo-700 hover:underline">
          {t('Add an account', 'បន្ថែមគណនី')} ↗
        </Link>
      </div>
      {q.isError ? (
        <p className="text-[11px] text-slate-500">{t('Accounts could not be loaded; the general accounts will be used.', 'មិនអាចផ្ទុកគណនីបាន៖ នឹងប្រើគណនីទូទៅ។')}</p>
      ) : (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {field('salesAccountId', t('Sales account', 'គណនីលក់'), t('Income when it is sold', 'ចំណូលពេលលក់'), q.data?.sales ?? [], '4100 Sales Revenue')}
          {field('inventoryAccountId', t('Inventory account', 'គណនីស្តុក'), t('Value of the stock on hand', 'តម្លៃស្តុកក្នុងឃ្លាំង'), q.data?.inventory ?? [], '1300 Merchandise Inventory')}
          {field('cogsAccountId', t('Cost account (COGS)', 'គណនីថ្លៃដើម'), t('Cost when it is sold', 'ថ្លៃដើមពេលលក់'), q.data?.cogs ?? [], '5100 Cost of Goods Sold')}
        </div>
      )}
    </div>
  );
}
