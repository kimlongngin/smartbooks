import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '@/lib/api';
import { Button, EmptyState, ErrorState, Icon, Modal, Skeleton } from '@/components/ui';
import { cx, fmtDateTime, relativeTime } from '@/lib/format';
import { toast } from '@/stores';
import type { SnapshotDiff, SnapshotItem } from './types';

export const SNAPSHOTS_KEY = ['admin', 'schema', 'snapshots'] as const;

export function CaptureSnapshotModal({ open, onClose, schemas, onCaptured }: { open: boolean; onClose: () => void; schemas: string[]; onCaptured: (id: string) => void }) {
  const qc = useQueryClient();
  const [label, setLabel] = useState('');
  useEffect(() => {
    if (open) setLabel(`Manual snapshot ${new Date().toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}`);
  }, [open]);
  const m = useMutation({
    mutationFn: () => api<{ snapshot: { id: string; label: string; createdAt: string } }>('/admin/schema/snapshots', { method: 'POST', body: { label: label.trim(), schemas } }),
    onSuccess: (r) => {
      toast.success(`Snapshot “${r.snapshot.label}” captured`);
      void qc.invalidateQueries({ queryKey: SNAPSHOTS_KEY });
      onCaptured(r.snapshot.id);
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const valid = label.trim().length >= 1 && label.trim().length <= 120;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Capture schema snapshot"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button icon="photo_camera" loading={m.isPending} disabled={!valid} onClick={() => m.mutate()}>
            Capture snapshot
          </Button>
        </>
      }
    >
      <form
        className="space-y-space-md"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) m.mutate();
        }}
      >
        <p className="font-body-sm text-body-sm text-on-surface-variant">
          Stores the current catalog structure (tables, columns, keys, indexes) of <strong className="font-code-mono">{schemas.join(', ')}</strong> so it can be compared with the live database later. This is a metadata copy only — no data is read or changed.
        </p>
        <div className="space-y-1">
          <label htmlFor="snap-label" className="font-label-sm text-label-sm font-semibold uppercase tracking-wider text-on-surface-variant">
            Label
          </label>
          <input
            id="snap-label"
            value={label}
            maxLength={120}
            onChange={(e) => setLabel(e.target.value)}
            className="h-9 w-full rounded-lg border-none bg-surface-container-low px-space-sm font-body-sm text-body-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary"
          />
          {!valid && <p className="text-label-sm text-error">Label is required (max 120 characters).</p>}
        </div>
      </form>
    </Modal>
  );
}

export function SnapshotsPanel({ selectedA, setSelectedA, onCapture }: { selectedA: string | null; setSelectedA: (id: string | null) => void; onCapture: () => void }) {
  const [b, setB] = useState<string>('live');
  const list = useQuery({ queryKey: SNAPSHOTS_KEY, queryFn: () => api<{ items: SnapshotItem[] }>('/admin/schema/snapshots') });
  const items = list.data?.items ?? [];
  useEffect(() => {
    if (!selectedA && items.length) setSelectedA(items[0].id);
  }, [items, selectedA, setSelectedA]);
  const a = selectedA && items.some((i) => i.id === selectedA) ? selectedA : null;
  const cmp = useQuery({
    queryKey: ['admin', 'schema', 'compare', a, b],
    queryFn: () => api<{ a: string; b: string; diff: SnapshotDiff }>('/admin/schema/snapshots/compare', { query: { a: a!, b } }),
    enabled: !!a && a !== b,
  });
  const diff = cmp.data?.diff;
  const changes = diff ? diff.addedTables.length + diff.removedTables.length + diff.changedTables.length : 0;
  const selectCls = 'h-9 rounded-lg border-none bg-surface-container-low px-space-sm font-body-sm text-body-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary';

  return (
    <section className="overflow-hidden rounded-xl bg-surface-container-lowest shadow-sm" aria-labelledby="snap-title">
      <div className="flex flex-wrap items-center justify-between gap-space-sm bg-surface-container-low p-space-md">
        <div className="flex items-center gap-space-sm">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-secondary-container text-on-secondary-container">
            <Icon name="difference" className="text-[18px]" />
          </div>
          <div className="flex flex-col">
            <h2 id="snap-title" className="font-headline-sm text-headline-sm text-on-surface">
              Schema Snapshots &amp; Drift
            </h2>
            <span className="font-body-sm text-body-sm text-on-surface-variant">Capture catalog snapshots and compare them against each other or the live database.</span>
          </div>
        </div>
        <Button size="sm" icon="photo_camera" onClick={onCapture}>
          Capture snapshot
        </Button>
      </div>
      {list.isLoading ? (
        <div className="space-y-2 p-space-md">
          <Skeleton className="h-8" />
          <Skeleton className="h-8" />
        </div>
      ) : list.isError ? (
        <div className="p-space-md">
          <ErrorState error={list.error} onRetry={() => void list.refetch()} title="Could not load snapshots" />
        </div>
      ) : items.length === 0 ? (
        <EmptyState icon="photo_camera" title="No snapshots yet" description="Capture a snapshot to start tracking schema drift over time." action={<Button size="sm" icon="photo_camera" onClick={onCapture}>Capture snapshot</Button>} />
      ) : (
        <div className="grid grid-cols-1 gap-space-lg p-space-md xl:grid-cols-12">
          <div className="xl:col-span-5">
            <div className="mb-space-xs font-label-sm text-label-sm font-semibold uppercase tracking-wider text-on-surface-variant">Captured snapshots ({items.length})</div>
            <ul className="scroll-thin max-h-72 space-y-1 overflow-y-auto">
              {items.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedA(s.id)}
                    aria-pressed={a === s.id}
                    className={cx('flex w-full items-center justify-between gap-space-sm rounded-lg px-space-sm py-1.5 text-left transition-colors', a === s.id ? 'bg-primary-fixed text-on-primary-fixed' : 'bg-surface-container-low hover:bg-surface-container')}
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-body-sm text-body-sm font-semibold">{s.label}</span>
                      <span className="font-code-mono text-[10px] text-on-surface-variant">
                        {s.schemas.join(', ')} · {fmtDateTime(s.createdAt)}
                      </span>
                    </span>
                    <span className="shrink-0 font-code-mono text-[10px] text-outline">{relativeTime(s.createdAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
          <div className="xl:col-span-7">
            <div className="flex flex-wrap items-end gap-space-sm">
              <div className="flex flex-col gap-1">
                <label htmlFor="cmp-a" className="font-label-sm text-label-sm font-semibold uppercase tracking-wider text-on-surface-variant">
                  Baseline (A)
                </label>
                <select id="cmp-a" className={selectCls} value={a ?? ''} onChange={(e) => setSelectedA(e.target.value)}>
                  {items.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
              <Icon name="arrow_forward" className="mb-2 text-outline" />
              <div className="flex flex-col gap-1">
                <label htmlFor="cmp-b" className="font-label-sm text-label-sm font-semibold uppercase tracking-wider text-on-surface-variant">
                  Compare with (B)
                </label>
                <select id="cmp-b" className={selectCls} value={b} onChange={(e) => setB(e.target.value)}>
                  <option value="live">Live database</option>
                  {items
                    .filter((s) => s.id !== a)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                </select>
              </div>
              <Button size="sm" variant="secondary" icon="refresh" loading={cmp.isFetching} onClick={() => void cmp.refetch()} disabled={!a || a === b}>
                Re-compare
              </Button>
            </div>
            <div className="mt-space-md">
              {!a || a === b ? (
                <p className="font-body-sm text-body-sm text-on-surface-variant">Select two different sources to compare.</p>
              ) : cmp.isLoading ? (
                <Skeleton className="h-24" />
              ) : cmp.isError ? (
                <ErrorState error={cmp.error} onRetry={() => void cmp.refetch()} title="Comparison failed" />
              ) : diff ? (
                changes === 0 ? (
                  <div className="flex items-center gap-space-sm rounded-lg bg-secondary-fixed/50 p-space-md font-body-sm text-body-sm text-on-secondary-fixed">
                    <Icon name="check_circle" className="text-secondary" />
                    No structural differences between “{cmp.data!.a}” and “{cmp.data!.b === 'live' ? 'live database' : cmp.data!.b}”.
                  </div>
                ) : (
                  <div className="space-y-space-sm">
                    <div className="font-body-sm text-body-sm text-on-surface">
                      <strong>{changes}</strong> object{changes === 1 ? '' : 's'} differ between “{cmp.data!.a}” and “{cmp.data!.b === 'live' ? 'live database' : cmp.data!.b}”.
                    </div>
                    {diff.addedTables.length > 0 && <DiffChips label="Added objects" tone="add" items={diff.addedTables} />}
                    {diff.removedTables.length > 0 && <DiffChips label="Removed objects" tone="remove" items={diff.removedTables} />}
                    {diff.changedTables.length > 0 && (
                      <div className="overflow-x-auto rounded-lg bg-surface-container-low">
                        <table className="w-full text-left font-body-sm text-body-sm">
                          <thead className="bg-surface-container font-label-sm text-label-sm uppercase tracking-wider text-on-surface-variant">
                            <tr>
                              <th className="px-space-md py-2">Object</th>
                              <th className="px-space-md py-2">Added columns</th>
                              <th className="px-space-md py-2">Removed columns</th>
                              <th className="px-space-md py-2">Type changes</th>
                              <th className="px-space-md py-2">Nullability</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-surface-container font-code-mono text-[11px]">
                            {diff.changedTables.map((c) => (
                              <tr key={c.table}>
                                <td className="px-space-md py-2 font-semibold text-on-surface">{c.table}</td>
                                <td className="px-space-md py-2 text-secondary">{c.addedColumns.join(', ') || '—'}</td>
                                <td className="px-space-md py-2 text-error">{c.removedColumns.join(', ') || '—'}</td>
                                <td className="px-space-md py-2 text-on-surface-variant">{c.typeChanges.map((t) => `${t.column}: ${t.from} → ${t.to}`).join('; ') || '—'}</td>
                                <td className="px-space-md py-2 text-on-surface-variant">{c.nullabilityChanges.join(', ') || '—'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )
              ) : null}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function DiffChips({ label, items, tone }: { label: string; items: string[]; tone: 'add' | 'remove' }) {
  return (
    <div>
      <div className="mb-1 font-label-sm text-label-sm font-semibold uppercase tracking-wider text-on-surface-variant">{label}</div>
      <div className="flex flex-wrap gap-1">
        {items.map((t) => (
          <span key={t} className={cx('rounded px-2 py-0.5 font-code-mono text-[11px] font-semibold', tone === 'add' ? 'bg-secondary-container/50 text-on-secondary-container' : 'bg-error-container text-on-error-container')}>
            {tone === 'add' ? '+ ' : '− '}
            {t}
          </span>
        ))}
      </div>
    </div>
  );
}
