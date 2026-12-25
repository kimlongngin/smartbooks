import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { cx, relativeTime } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { Icon } from './ui';
import { ORDER_SOUND_EVENT, orderSoundOn, playOrderAlert, setOrderSoundOn } from '@/lib/orderAlertSound';

interface AppNotificationItem {
  id: string;
  companyId: string | null;
  category: string;
  title: string;
  titleKm: string | null;
  body: string | null;
  bodyKm: string | null;
  link: string | null;
  isRead: boolean;
  createdAt: string;
}

const CATEGORY_META: Record<string, { icon: string; tone: string }> = {
  REGISTRATION: { icon: 'person_add', tone: 'text-blue-600 bg-blue-50 border-blue-100' },
  SALE: { icon: 'shopping_bag', tone: 'text-emerald-600 bg-emerald-50 border-emerald-100' },
  PAYMENT: { icon: 'payments', tone: 'text-teal-600 bg-teal-50 border-teal-100' },
  RETURN: { icon: 'assignment_return', tone: 'text-amber-600 bg-amber-50 border-amber-100' },
  INVENTORY: { icon: 'inventory_2', tone: 'text-rose-600 bg-rose-50 border-rose-100' },
  INBOX: { icon: 'forum', tone: 'text-indigo-600 bg-indigo-50 border-indigo-100' },
  ACCOUNTING: { icon: 'account_balance', tone: 'text-blue-700 bg-blue-50 border-blue-100' },
  SYSTEM: { icon: 'notifications', tone: 'text-slate-600 bg-slate-100 border-slate-200' },
};

export function NotificationsMenu() {
  const { km, t } = useI18n();
  const nav = useNavigate();
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<string>('');
  const [live, setLive] = useState(false);
  const [soundOn, setSoundOn] = useState(orderSoundOn);
  useEffect(() => {
    const h = () => setSoundOn(orderSoundOn());
    window.addEventListener(ORDER_SOUND_EVENT, h);
    return () => window.removeEventListener(ORDER_SOUND_EVENT, h);
  }, []);
  const ref = useRef<HTMLDivElement>(null);

  const listQ = useQuery({
    queryKey: ['notifications', activeCompany?.id, category],
    queryFn: () =>
      api<{ items: AppNotificationItem[]; unreadCount: number }>('/notifications', {
        query: { category: category || undefined, limit: 30 },
      }),
    refetchInterval: 30_000,
    retry: false,
  });

  // Real-time SSE stream for instant notification badge + toast updates
  useEffect(() => {
    const qs = activeCompany?.id ? `?companyId=${encodeURIComponent(activeCompany.id)}` : '';
    const es = new EventSource(`/api/v1/notifications/stream${qs}`, { withCredentials: true });
    es.addEventListener('connected', () => setLive(true));
    es.addEventListener('notification.created', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as AppNotificationItem;
        toast.info(km && data.titleKm ? data.titleKm : data.title);
      } catch {
        /* ignore */
      }
      void qc.invalidateQueries({ queryKey: ['notifications'] });
      // A new order rings and turns the sales menu badge red straight away (not at the next 15-second check).
      void qc.invalidateQueries({ queryKey: ['me', 'nav-counts'] });
    });
    es.onerror = () => setLive(false);
    return () => {
      setLive(false);
      es.close();
    };
  }, [activeCompany?.id, km, qc]);

  useEffect(() => {
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);

  const markReadMut = useMutation({
    mutationFn: (id: string) => api(`/notifications/${id}/read`, { method: 'POST', body: {} }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['notifications'] }),
  });

  const markAllMut = useMutation({
    mutationFn: () => api('/notifications/read-all', { method: 'POST', body: { category: category || undefined } }),
    onMutate: () => {
      // Immediately clear the unread badge when the user opens/views notifications
      qc.setQueriesData<{ items: AppNotificationItem[]; unreadCount: number }>({ queryKey: ['notifications'] }, (old) =>
        old ? { ...old, unreadCount: 0 } : old,
      );
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['notifications'] }),
  });

  const items = listQ.data?.items ?? [];
  const unreadCount = listQ.data?.unreadCount ?? 0;

  const filters = [
    { key: '', label: t('All', 'ទាំងអស់') },
    { key: 'SALE', label: t('Sales', 'ការលក់') },
    { key: 'PAYMENT', label: t('Payments', 'ការទូទាត់') },
    { key: 'REGISTRATION', label: t('Registrations', 'ចុះឈ្មោះ') },
    { key: 'RETURN', label: t('Returns', 'ប្រគល់វិញ') },
    { key: 'ACCOUNTING', label: t('Accounting', 'គណនេយ្យ') },
  ];

  const handleOpenItem = (item: AppNotificationItem) => {
    if (!item.isRead) markReadMut.mutate(item.id);
    setOpen(false);
    if (item.link) nav(item.link);
  };

  const handleToggleOpen = () => {
    const next = !open;
    setOpen(next);
    if (next && unreadCount > 0 && !markAllMut.isPending) {
      markAllMut.mutate();
    }
  };

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        aria-label={t('Notifications', 'ការជូនដំណឹង')}
        aria-expanded={open}
        onClick={handleToggleOpen}
        className="relative flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900"
      >
        <Icon name="notifications" className="text-[19px]" />
        {unreadCount > 0 && (
          <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-red-600 px-1 text-[9px] font-bold leading-none text-white">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-full z-50 mt-1.5 w-[360px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-tier1">
          <div className="flex items-center justify-between border-b border-slate-200 px-3.5 py-2.5">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-slate-900">{t('Notifications', 'ការជូនដំណឹង')}</span>
              {unreadCount > 0 && (
                <span className="rounded bg-blue-50 px-1.5 py-0.5 font-code-mono text-[10px] font-semibold text-blue-700">
                  {unreadCount}
                </span>
              )}
              <span
                className={cx('h-1.5 w-1.5 rounded-full', live ? 'bg-emerald-500' : 'bg-slate-300')}
                title={live ? 'Live' : 'Polling'}
              />
            </div>
            <button
              type="button"
              onClick={() => {
                const next = !soundOn;
                setOrderSoundOn(next);
                if (next) playOrderAlert('ORDER');
              }}
              title={soundOn ? t('New-order sound is on', 'សំឡេងការបញ្ជាទិញថ្មី បើក') : t('New-order sound is off', 'សំឡេងការបញ្ជាទិញថ្មី បិទ')}
              className={cx('ml-auto mr-2 flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium', soundOn ? 'text-emerald-700 hover:bg-emerald-50' : 'text-slate-500 hover:bg-slate-100')}
            >
              <Icon name={soundOn ? 'volume_up' : 'volume_off'} className="text-[15px]" />
              {t('Order sound', 'សំឡេង')}
            </button>
            {unreadCount > 0 && (
              <button
                type="button"
                disabled={markAllMut.isPending}
                onClick={() => markAllMut.mutate()}
                className="text-[11px] font-medium text-blue-600 hover:text-blue-700 disabled:opacity-50"
              >
                {t('Mark all read', 'អានទាំងអស់')}
              </button>
            )}
          </div>

          <div className="flex gap-1 overflow-x-auto border-b border-slate-100 bg-slate-50/70 px-2.5 py-1.5">
            {filters.map((f) => (
              <button
                key={f.key || 'all'}
                type="button"
                onClick={() => setCategory(f.key)}
                className={cx(
                  'shrink-0 rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
                  category === f.key
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 hover:bg-white hover:text-slate-900',
                )}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="scroll-thin max-h-96 divide-y divide-slate-100 overflow-y-auto">
            {listQ.isLoading ? (
              <div className="p-6 text-center text-xs text-slate-400">{t('Loading…', 'កំពុងផ្ទុក…')}</div>
            ) : items.length === 0 ? (
              <div className="flex flex-col items-center gap-1.5 p-8 text-center">
                <Icon name="notifications_none" className="text-[24px] text-slate-300" />
                <span className="text-xs text-slate-400">{t('No notifications yet', 'មិនទាន់មានការជូនដំណឹងទេ')}</span>
              </div>
            ) : (
              items.map((n) => {
                const meta = CATEGORY_META[n.category] ?? CATEGORY_META.SYSTEM;
                const title = km && n.titleKm ? n.titleKm : n.title;
                const body = km && n.bodyKm ? n.bodyKm : n.body;
                return (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => handleOpenItem(n)}
                    className={cx(
                      'flex w-full items-start gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-slate-50',
                      !n.isRead && 'bg-blue-50/35',
                    )}
                  >
                    <span className={cx('mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border', meta.tone)}>
                      <Icon name={meta.icon} className="text-[15px]" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className={cx('truncate text-xs', n.isRead ? 'font-medium text-slate-700' : 'font-semibold text-slate-900')}>
                          {title}
                        </span>
                        {!n.isRead && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-blue-600" />}
                      </span>
                      {body && <span className="mt-0.5 block truncate text-[11px] text-slate-500">{body}</span>}
                      <span className="mt-0.5 block font-code-mono text-[10px] text-slate-400">{relativeTime(n.createdAt)}</span>
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
