import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

/** One entry of a Customer & Vendor Profile List (Lists → Customer & Vendor Profile Lists). */
export interface ProfileItem {
  id: string;
  listType: 'CUSTOMER_TYPE' | 'VENDOR_TYPE' | 'PAYMENT_TERM' | 'SHIP_VIA';
  code: string;
  name: string;
  nameKm: string | null;
  days: number | null;
  isDefault: boolean;
  active: boolean;
}

/** The company's own list (seeded with the usual entries); falls back to the built-in customer types while loading. */
export function useProfileList(listType: ProfileItem['listType']) {
  return useQuery({
    queryKey: ['lists', 'profiles', listType],
    queryFn: () => api<{ items: ProfileItem[] }>(`/lists/profiles/${listType}`).then((r) => r.items),
    staleTime: 60_000,
  });
}

const FALLBACK_TYPES: ProfileItem[] = [
  { id: 'RETAIL', listType: 'CUSTOMER_TYPE', code: 'RETAIL', name: 'Retail', nameKm: 'លក់រាយ', days: null, isDefault: true, active: true },
  { id: 'WHOLESALE', listType: 'CUSTOMER_TYPE', code: 'WHOLESALE', name: 'Wholesale', nameKm: 'លក់ដុំ', days: null, isDefault: false, active: true },
  { id: 'CORPORATE', listType: 'CUSTOMER_TYPE', code: 'CORPORATE', name: 'Corporate', nameKm: 'ក្រុមហ៊ុន', days: null, isDefault: false, active: true },
];

/** Customer types for selects and price rules: active ones, plus `keep` (a customer's current type even if switched off). */
export function useCustomerTypes(keep?: string | null) {
  const q = useProfileList('CUSTOMER_TYPE');
  const all = q.data ?? FALLBACK_TYPES;
  return all.filter((x) => x.active || x.code === keep);
}

export function CustomerTypeOptions({ km, keep }: { km?: boolean; keep?: string | null }) {
  const types = useCustomerTypes(keep);
  return (
    <>
      {types.map((t) => (
        <option key={t.code} value={t.code}>
          {km && t.nameKm ? t.nameKm : t.name}
        </option>
      ))}
    </>
  );
}
