import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Icon, Modal } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { toast } from '@/stores';

interface ShareActionItem {
  id: string;
  actionType: string;
  actorName: string | null;
  comment: string | null;
  documentVersion: number;
  createdAt: string;
}

interface ShareLinkItem {
  id: string;
  targetType: 'QUOTATION' | 'INVOICE';
  tokenPrefix: string;
  status: 'ACTIVE' | 'REVOKED' | 'EXPIRED';
  allowPdfDownload: boolean;
  allowCustomerActions: boolean;
  requireOtp: boolean;
  otpRecipient: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  revokeReason: string | null;
  viewCount: number;
  lastViewedAt: string | null;
  downloadCount: number;
  createdByName: string | null;
  createdAt: string;
  actions?: ShareActionItem[];
}

export function DocumentShareModal({
  open,
  onClose,
  targetLabel,
  targetType,
  documentId,
  quotationId,
  defaultOtpRecipient,
}: {
  open: boolean;
  onClose: () => void;
  targetLabel: string;
  targetType: 'QUOTATION' | 'INVOICE';
  documentId?: string | null;
  quotationId?: string | null;
  defaultOtpRecipient?: string | null;
}) {
  const { km } = useI18n();
  const qc = useQueryClient();

  const [expiresInDays, setExpiresInDays] = useState(30);
  const [allowPdfDownload, setAllowPdfDownload] = useState(true);
  const [allowCustomerActions, setAllowCustomerActions] = useState(true);
  const [freshLink, setFreshLink] = useState<{ shareUrl: string; tokenPrefix: string } | null>(null);

  const queryParam = documentId ? `documentId=${encodeURIComponent(documentId)}` : quotationId ? `quotationId=${encodeURIComponent(quotationId)}` : '';

  const listQ = useQuery({
    queryKey: ['document-shares', documentId ?? null, quotationId ?? null],
    queryFn: () => api<{ links: ShareLinkItem[] }>(`/document-shares?${queryParam}`),
    enabled: open && Boolean(queryParam),
  });

  const createMut = useMutation({
    mutationFn: () =>
      api<{ link: ShareLinkItem; shareUrl: string }>('/document-shares', {
        method: 'POST',
        body: {
          documentId: documentId || null,
          quotationId: quotationId || null,
          expiresInDays,
          allowPdfDownload,
          allowCustomerActions: targetType === 'QUOTATION' ? allowCustomerActions : false,
        },
      }),
    onSuccess: (res) => {
      setFreshLink({ shareUrl: res.shareUrl, tokenPrefix: res.link.tokenPrefix });
      qc.invalidateQueries({ queryKey: ['document-shares', documentId ?? null, quotationId ?? null] });
      toast.success(km ? 'បានបង្កើតតំណចែករំលែកសុវត្ថិភាព!' : 'Secure share link generated!');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const revokeMut = useMutation({
    mutationFn: (id: string) =>
      api(`/document-shares/${id}/revoke`, {
        method: 'POST',
        body: { reason: 'Revoked from share modal' },
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['document-shares', documentId ?? null, quotationId ?? null] });
      toast.success(km ? 'បានដកហូតតំណរួចរាល់' : 'Share link revoked');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const regenMut = useMutation({
    mutationFn: (id: string) =>
      api<{ link: ShareLinkItem; shareUrl: string }>(`/document-shares/${id}/regenerate`, {
        method: 'POST',
        body: { expiresInDays, allowPdfDownload, allowCustomerActions },
      }),
    onSuccess: (res) => {
      setFreshLink({ shareUrl: res.shareUrl, tokenPrefix: res.link.tokenPrefix });
      qc.invalidateQueries({ queryKey: ['document-shares', documentId ?? null, quotationId ?? null] });
      toast.success(km ? 'បានបង្កើតតំណថ្មីជំនួសរួចរាល់!' : 'New link regenerated (old link revoked)');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const togglePdfMut = useMutation({
    mutationFn: ({ id, allow }: { id: string; allow: boolean }) =>
      api(`/document-shares/${id}`, {
        method: 'PATCH',
        body: { allowPdfDownload: allow },
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['document-shares', documentId ?? null, quotationId ?? null] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const copyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success(km ? 'បានចម្លងតំណ!' : 'Link copied to clipboard');
    } catch {
      toast.error('Could not copy link');
    }
  };

  const links = listQ.data?.links ?? [];

  return (
    <Modal
      open={open}
      onClose={() => {
        setFreshLink(null);
        onClose();
      }}
      wide
      title={km ? `ចែករំលែកតំណសុវត្ថិភាព — ${targetLabel}` : `Share Secure Link — ${targetLabel}`}
      footer={
        <Button
          variant="secondary"
          onClick={() => {
            setFreshLink(null);
            onClose();
          }}
        >
          {km ? 'បិទ' : 'Close'}
        </Button>
      }
    >
      <div className="space-y-5">
        {/* Freshly generated URL banner (shown once because tokens are stored hashed) */}
        {freshLink && (
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
            <div className="flex items-center gap-2 text-xs font-bold text-emerald-900">
              <Icon name="verified_user" className="text-[18px] text-emerald-600" />
              {km
                ? 'តំណសុវត្ថិភាពថ្មី (សូមចម្លងទុកឥឡូវ — ប្រព័ន្ធមិនរក្សាទុកកូដដើមទេ)'
                : 'New Secure Link Ready (copy now — raw token is hashed and not shown again)'}
            </div>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <input
                readOnly
                value={freshLink.shareUrl}
                onFocus={(e) => e.currentTarget.select()}
                className="h-9 min-w-[220px] flex-1 rounded-xl border border-emerald-200 bg-white px-3 font-code-mono text-xs text-slate-900"
              />
              <Button size="sm" variant="primary" icon="content_copy" onClick={() => void copyUrl(freshLink.shareUrl)}>
                {km ? 'ចម្លងតំណ' : 'Copy Link'}
              </Button>
              <a
                href={freshLink.shareUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Icon name="open_in_new" className="text-[15px]" />
                {km ? 'មើលជាមុន' : 'Open Preview'}
              </a>
            </div>
          </div>
        )}

        {/* Link generation options */}
        <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
          <div className="text-xs font-bold text-slate-900">
            {km ? 'បង្កើតតំណចែករំលែកថ្មី' : 'Generate New Customer Link'}
          </div>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="text-[11px] font-semibold text-slate-600">
                {km ? 'ផុតកំណត់ក្នុង (ថ្ងៃ)' : 'Link Expiration'}
              </label>
              <select
                value={expiresInDays}
                onChange={(e) => setExpiresInDays(Number(e.target.value))}
                className="mt-1 h-9 w-full rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-900"
              >
                <option value={7}>7 days</option>
                <option value={14}>14 days</option>
                <option value={30}>30 days</option>
                <option value={90}>90 days</option>
              </select>
            </div>
            <div className="flex flex-col justify-end gap-2">
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={allowPdfDownload}
                  onChange={(e) => setAllowPdfDownload(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-blue-600"
                />
                {km ? 'អនុញ្ញាតទាញយក PDF' : 'Allow PDF Download'}
              </label>
              {targetType === 'QUOTATION' && (
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={allowCustomerActions}
                    onChange={(e) => setAllowCustomerActions(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                  {km ? 'អនុញ្ញាតអតិថិជនយល់ព្រម / ស្នើសុំកែប្រែ' : 'Allow Accept / Decline / Request Changes'}
                </label>
              )}
            </div>
          </div>

          <div className="mt-4 flex justify-end">
            <Button variant="primary" size="sm" icon="link" loading={createMut.isPending} onClick={() => createMut.mutate()}>
              {km ? 'បង្កើតតំណសុវត្ថិភាព' : 'Generate Secure Link'}
            </Button>
          </div>
        </div>

        {/* Sharing History */}
        <div>
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
              {km ? 'ប្រវត្តិការចែករំលែក' : 'Sharing History'} ({links.length})
            </h3>
          </div>
          {listQ.isPending ? (
            <div className="py-4 text-center text-xs text-slate-400">Loading…</div>
          ) : links.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
              {km ? 'មិនទាន់មានតំណចែករំលែកទេ' : 'No share links generated yet.'}
            </div>
          ) : (
            <div className="space-y-2.5">
              {links.map((l) => {
                const isActive = l.status === 'ACTIVE' && (!l.expiresAt || new Date(l.expiresAt).getTime() > Date.now());
                return (
                  <div key={l.id} className="rounded-2xl border border-slate-200 bg-white p-3.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-code-mono font-bold text-slate-900">{l.tokenPrefix}…</span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            isActive
                              ? 'bg-emerald-50 text-emerald-700'
                              : l.status === 'REVOKED'
                                ? 'bg-rose-50 text-rose-700'
                                : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {isActive ? 'ACTIVE' : l.status}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {isActive && (
                          <>
                            <button
                              type="button"
                              onClick={() => togglePdfMut.mutate({ id: l.id, allow: !l.allowPdfDownload })}
                              className="rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                            >
                              PDF: {l.allowPdfDownload ? 'ON' : 'OFF'}
                            </button>
                            <button
                              type="button"
                              disabled={regenMut.isPending}
                              onClick={() => regenMut.mutate(l.id)}
                              className="rounded-lg border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-100"
                            >
                              {km ? 'បង្កើតថ្មី' : 'Regenerate'}
                            </button>
                            <button
                              type="button"
                              disabled={revokeMut.isPending}
                              onClick={() => revokeMut.mutate(l.id)}
                              className="rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
                            >
                              {km ? 'ដកហូត' : 'Revoke'}
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500">
                      <span>Views: <strong>{l.viewCount}</strong></span>
                      <span>PDF Downloads: <strong>{l.downloadCount}</strong></span>
                      {l.expiresAt && <span>Expires: {new Date(l.expiresAt).toLocaleDateString()}</span>}
                      {l.createdByName && <span>By: {l.createdByName}</span>}
                    </div>

                    {l.actions && l.actions.filter((a) => ['ACCEPTED', 'REJECTED', 'CHANGE_REQUESTED'].includes(a.actionType)).length > 0 && (
                      <div className="mt-2 space-y-1 border-t border-slate-100 pt-2">
                        {l.actions
                          .filter((a) => ['ACCEPTED', 'REJECTED', 'CHANGE_REQUESTED'].includes(a.actionType))
                          .slice(0, 3)
                          .map((a) => (
                            <div key={a.id} className="text-[11px] text-slate-700">
                              <strong className="text-slate-900">{a.actionType}</strong> by {a.actorName || 'Customer'}
                              {a.comment ? ` — "${a.comment}"` : ''} ({new Date(a.createdAt).toLocaleString()})
                            </div>
                          ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
