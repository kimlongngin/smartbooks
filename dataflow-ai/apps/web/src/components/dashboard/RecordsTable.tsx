import { useEffect, useMemo, useRef, useState } from 'react';
import { flexRender, getCoreRowModel, useReactTable, type ColumnDef, type SortingState, type VisibilityState } from '@tanstack/react-table';
import { EmptyState, ErrorState, Icon, Skeleton } from '@/components/ui';
import { cx, fmtDate, fmtInt, formatMetric } from '@/lib/format';
import { columnMeta, PALETTE, type LabelContext } from './labels';
import type { DashboardFilters, DashboardWidget } from './types';
import { useRecords } from './useDashboardData';

const PAGE_SIZES = [10, 25, 50, 100];

function pageList(page: number, pages: number): (number | '…')[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const out: (number | '…')[] = [1];
  const start = Math.max(2, page - 1);
  const end = Math.min(pages - 1, page + 1);
  if (start > 2) out.push('…');
  for (let i = start; i <= end; i++) out.push(i);
  if (end < pages - 1) out.push('…');
  out.push(pages);
  return out;
}

/**
 * Server-side paginated + sorted records table (TanStack Table) backed by POST /dashboards/:id/records.
 * Mirrors the Stitch "Verified Transaction Registry" table.
 */
export function RecordsTable({
  widget,
  dashboardId,
  filters,
  ctx,
  onExportCsv,
  publicToken,
}: {
  widget: DashboardWidget;
  dashboardId: string;
  filters: DashboardFilters;
  ctx: LabelContext;
  onExportCsv?: () => void;
  publicToken?: string;
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [sorting, setSorting] = useState<SortingState>([]);
  const [visibility, setVisibility] = useState<VisibilityState>({});
  const [colMenu, setColMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const filterKey = JSON.stringify(filters);
  useEffect(() => setPage(1), [filterKey]);
  useEffect(() => {
    if (!colMenu) return;
    const h = (e: MouseEvent) => !menuRef.current?.contains(e.target as Node) && setColMenu(false);
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setColMenu(false);
    document.addEventListener('mousedown', h);
    document.addEventListener('keydown', k);
    return () => {
      document.removeEventListener('mousedown', h);
      document.removeEventListener('keydown', k);
    };
  }, [colMenu]);

  const sort = sorting[0];
  const q = useRecords(dashboardId, filters, { page, pageSize, sort: sort?.id, dir: sort ? (sort.desc ? 'desc' : 'asc') : undefined }, true, publicToken);
  const idCol = ctx.sourceKind === 'sales_3nf' ? 'sale_id' : 'source_row_number';
  const configured = widget.config?.columns;
  const colIds = useMemo(() => {
    const fromServer = q.data?.columns;
    const base = configured?.length ? configured : fromServer?.filter((c) => c !== idCol) ?? [];
    const valid = fromServer ? base.filter((c) => fromServer.includes(c)) : base;
    return [idCol, ...valid.filter((c) => c !== idCol)];
  }, [configured, q.data?.columns, idCol]);

  const columns = useMemo<ColumnDef<Record<string, unknown>>[]>(
    () =>
      colIds.map((id) => {
        const meta = columnMeta(ctx, id);
        return {
          id,
          accessorFn: (r) => r[id],
          header: meta.label,
          // The id column is not a server-sortable key (records are always tie-broken by it).
          enableSorting: id !== idCol,
          meta,
          cell: (info) => {
            const v = info.getValue();
            if (v === null || v === undefined || v === '') return <span className="text-outline">—</span>;
            if (id === idCol) return <span className="font-code-mono font-medium text-primary">{String(v)}</span>;
            if (meta.format === 'date') return <span className="font-code-mono text-outline">{typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : fmtDate(String(v))}</span>;
            if (meta.format === 'percent') return <span className="rounded bg-secondary-fixed/20 px-2 py-0.5 font-semibold text-on-secondary-fixed">{formatMetric(Number(v), 'percent')}</span>;
            if (meta.numeric) {
              const n = Number(v);
              return (
                <span className={cx('font-code-mono', id === 'total_sales' && 'font-semibold', id === 'operating_profit' && 'font-semibold text-secondary')}>
                  {Number.isFinite(n) ? formatMetric(n, meta.format as 'currency' | 'integer' | 'number') : String(v)}
                </span>
              );
            }
            if (ctx.sourceKind === 'sales_3nf' && id === 'region') return <span className="rounded-full bg-surface-container px-2 py-0.5 font-label-sm text-label-sm font-medium">{String(v)}</span>;
            if (ctx.sourceKind === 'sales_3nf' && id === 'beverage_brand') {
              const h = [...String(v)].reduce((a, c) => a + c.charCodeAt(0), 0);
              return (
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: PALETTE[h % 4] }} />
                  {String(v)}
                </span>
              );
            }
            if (ctx.sourceKind === 'sales_3nf' && id === 'retailer') return <span className="font-semibold">{String(v)}</span>;
            return <span>{String(v)}</span>;
          },
        } satisfies ColumnDef<Record<string, unknown>>;
      }),
    [colIds, ctx, idCol],
  );

  const table = useReactTable({
    data: q.data?.rows ?? [],
    columns,
    state: { sorting, columnVisibility: visibility },
    onSortingChange: (u) => {
      setSorting(u);
      setPage(1);
    },
    onColumnVisibilityChange: setVisibility,
    manualSorting: true,
    manualPagination: true,
    enableSortingRemoval: true,
    getCoreRowModel: getCoreRowModel(),
    rowCount: q.data?.total ?? 0,
  });

  const total = q.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  const visibleCount = table.getVisibleLeafColumns().length;

  return (
    <section className="flex h-full min-w-0 flex-col overflow-hidden rounded-xl bg-surface-container-lowest shadow-sm">
      <div className="flex flex-col justify-between gap-space-md bg-surface-container-lowest p-space-lg md:flex-row md:items-center">
        <div>
          <div className="flex flex-wrap items-center gap-space-sm">
            <h2 className="font-headline-sm text-headline-sm text-on-surface">{widget.title}</h2>
            {q.data && (
              <span className="rounded-full bg-secondary-fixed/30 px-2 py-0.5 font-code-mono text-label-sm font-semibold text-on-secondary-fixed">PostgreSQL: {fmtInt(total)} rows</span>
            )}
            {q.isFetching && q.data && <Icon name="progress_activity" className="animate-spin text-[16px] text-primary" label="Refreshing records" />}
          </div>
          <p className="mt-0.5 font-body-sm text-body-sm text-on-surface-variant">
            {widget.config?.subtitle ?? 'Row-level records with the active filters applied. Sorting and paging run on the server.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-space-sm">
          <div className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => setColMenu((o) => !o)}
              aria-expanded={colMenu}
              aria-haspopup="true"
              className="flex items-center gap-1 rounded-lg bg-surface-container-low px-space-md py-1.5 font-medium text-body-sm text-on-surface transition-colors hover:bg-surface-container"
            >
              <Icon name="view_column" className="text-body-md text-outline" />
              <span>Columns ({visibleCount})</span>
            </button>
            {colMenu && (
              <div className="absolute right-0 top-full z-30 mt-1 max-h-72 w-56 overflow-auto rounded-xl bg-surface-container-lowest p-1 shadow-xl">
                {table.getAllLeafColumns().map((c) => (
                  <label key={c.id} className="flex cursor-pointer items-center gap-2 rounded-lg px-space-sm py-1.5 text-body-sm text-on-surface hover:bg-surface-container">
                    <input type="checkbox" className="rounded text-primary focus:ring-primary" checked={c.getIsVisible()} onChange={c.getToggleVisibilityHandler()} disabled={c.getIsVisible() && visibleCount <= 1} />
                    {String(c.columnDef.header)}
                  </label>
                ))}
              </div>
            )}
          </div>
          {onExportCsv && (
            <button type="button" onClick={onExportCsv} className="flex items-center gap-1 rounded-lg bg-surface-container-low px-space-md py-1.5 font-medium text-body-sm text-on-surface transition-colors hover:bg-surface-container">
              <Icon name="file_download" className="text-body-md text-outline" />
              <span>CSV</span>
            </button>
          )}
        </div>
      </div>

      {q.isError ? (
        <div className="p-space-lg">
          <ErrorState error={q.error} onRetry={() => q.refetch()} title="Could not load records" />
        </div>
      ) : (
        <div className="w-full overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              {table.getHeaderGroups().map((hg) => (
                <tr key={hg.id} className="bg-surface-container-low/70 font-label-sm text-label-sm uppercase tracking-wider text-outline">
                  {hg.headers.map((h, i) => {
                    const meta = h.column.columnDef.meta as { numeric?: boolean } | undefined;
                    const s = h.column.getIsSorted();
                    return (
                      <th key={h.id} scope="col" aria-sort={s === 'asc' ? 'ascending' : s === 'desc' ? 'descending' : 'none'} className={cx('whitespace-nowrap py-3 font-semibold', i === 0 ? 'px-space-lg' : 'px-space-md', meta?.numeric && 'text-right')}>
                        {h.column.getCanSort() ? (
                          <button type="button" onClick={h.column.getToggleSortingHandler()} className={cx('inline-flex items-center gap-1 uppercase hover:text-on-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-primary', s && 'text-on-surface')}>
                            {flexRender(h.column.columnDef.header, h.getContext())}
                            <Icon name={s === 'asc' ? 'arrow_upward' : s === 'desc' ? 'arrow_downward' : 'swap_vert'} className="text-[13px]" />
                          </button>
                        ) : (
                          flexRender(h.column.columnDef.header, h.getContext())
                        )}
                      </th>
                    );
                  })}
                </tr>
              ))}
            </thead>
            <tbody className={cx('divide-y divide-surface-container font-body-sm text-body-sm text-on-surface', q.isFetching && q.data && 'opacity-60')}>
              {q.isPending
                ? Array.from({ length: 6 }).map((_, i) => (
                    <tr key={i}>
                      <td colSpan={visibleCount} className="px-space-lg py-3">
                        <Skeleton className="h-4 w-full" />
                      </td>
                    </tr>
                  ))
                : table.getRowModel().rows.map((row) => (
                    <tr key={row.id} className="transition-colors hover:bg-surface-container-low/50">
                      {row.getVisibleCells().map((cell, i) => {
                        const meta = cell.column.columnDef.meta as { numeric?: boolean } | undefined;
                        return (
                          <td key={cell.id} className={cx('whitespace-nowrap py-3.5', i === 0 ? 'px-space-lg' : 'px-space-md', meta?.numeric && 'text-right')}>
                            {flexRender(cell.column.columnDef.cell, cell.getContext())}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
            </tbody>
          </table>
          {q.data && q.data.rows.length === 0 && <EmptyState icon="filter_alt_off" title="No records match the current filters" />}
        </div>
      )}

      <div className="flex flex-col items-center justify-between gap-space-sm border-t border-surface-container bg-surface-container-lowest px-space-lg py-space-md sm:flex-row">
        <div className="flex flex-wrap items-center gap-space-sm font-body-sm text-body-sm text-outline">
          <span>
            Showing <strong className="text-on-surface">{fmtInt(from)} - {fmtInt(to)}</strong> of <strong className="text-on-surface">{fmtInt(total)}</strong> records
          </span>
          <span className="font-code-mono text-outline-variant">|</span>
          <label className="flex items-center gap-space-sm">
            <span>Page size:</span>
            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              className="rounded border-none bg-surface-container-low px-2 py-1 font-medium text-body-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary"
            >
              {PAGE_SIZES.map((s) => (
                <option key={s} value={s}>
                  {s} rows
                </option>
              ))}
            </select>
          </label>
        </div>
        <nav className="flex items-center gap-1" aria-label={`${widget.title} pagination`}>
          <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} className="flex items-center rounded-lg bg-surface-container-low px-3 py-1.5 text-body-sm text-on-surface transition-colors hover:bg-surface-container disabled:text-outline disabled:opacity-40">
            <Icon name="chevron_left" className="text-body-md" />
            <span>Prev</span>
          </button>
          {pageList(page, pages).map((p, i) =>
            p === '…' ? (
              <span key={`e${i}`} className="px-1 font-code-mono text-outline">
                ...
              </span>
            ) : (
              <button
                key={p}
                type="button"
                onClick={() => setPage(p)}
                aria-current={p === page ? 'page' : undefined}
                className={cx('h-8 min-w-8 rounded-lg px-1.5 text-body-sm font-semibold transition-colors', p === page ? 'bg-primary text-on-primary' : 'text-on-surface hover:bg-surface-container-low')}
              >
                {fmtInt(p)}
              </button>
            ),
          )}
          <button type="button" disabled={page >= pages} onClick={() => setPage(page + 1)} className="flex items-center rounded-lg bg-surface-container-low px-3 py-1.5 text-body-sm text-on-surface transition-colors hover:bg-surface-container disabled:text-outline disabled:opacity-40">
            <span>Next</span>
            <Icon name="chevron_right" className="text-body-md" />
          </button>
        </nav>
      </div>
    </section>
  );
}
