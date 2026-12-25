import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon, UnavailableButton } from '@/components/ui';
import { cx, fmtBytes, fmtInt } from '@/lib/format';
import { toast } from '@/stores';
import {
  MODEL_LABELS,
  MODEL_ORDER,
  READ_ONLY_REASON,
  buildDdl,
  columnFlags,
  kindIcon,
  kindLabel,
  modelOf,
  pgArr,
  tableKey,
  type SchemaResponse,
  type SchemaTable,
} from './types';

// ───────── Left tree (by model / by schema) ─────────

export function SchemaTree({ data, selectedKey, onSelect }: { data: SchemaResponse; selectedKey: string | null; onSelect: (k: string) => void }) {
  const [groupBy, setGroupBy] = useState<'model' | 'schema'>('model');
  const [q, setQ] = useState('');
  const byKey = useMemo(() => new Map(data.tables.map((t) => [tableKey(t), t])), [data]);
  const groups = useMemo(() => {
    const match = (t: SchemaTable) => !q || tableKey(t).toLowerCase().includes(q.toLowerCase());
    if (groupBy === 'schema') {
      const schemas = [...new Set(data.tables.map((t) => t.schema))].sort();
      return schemas.map((s) => ({ id: s, label: s, items: data.tables.filter((t) => t.schema === s && match(t)).sort((a, b) => a.name.localeCompare(b.name)) }));
    }
    const assigned = new Set(MODEL_ORDER.flatMap((m) => data.models[m]));
    const out: { id: string; label: string; items: SchemaTable[] }[] = MODEL_ORDER.map((m) => ({ id: m, label: MODEL_LABELS[m], items: data.models[m].map((k) => byKey.get(k)).filter((t): t is SchemaTable => !!t && match(t)) }));
    const other = data.tables.filter((t) => !assigned.has(tableKey(t)) && match(t)).sort((a, b) => tableKey(a).localeCompare(tableKey(b)));
    if (other.length) out.push({ id: 'other', label: 'Other objects', items: other });
    return out;
  }, [data, groupBy, q, byKey]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="space-y-space-xs p-space-sm">
        <div className="flex items-center rounded-lg bg-surface-container p-0.5 font-label-sm text-label-sm" role="group" aria-label="Group objects by">
          {(['model', 'schema'] as const).map((g) => (
            <button
              key={g}
              type="button"
              aria-pressed={groupBy === g}
              onClick={() => setGroupBy(g)}
              className={cx('flex-1 rounded-md px-2 py-1 transition-all', groupBy === g ? 'bg-surface-container-lowest font-semibold text-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface')}
            >
              By {g}
            </button>
          ))}
        </div>
        <div className="relative">
          <Icon name="search" className="absolute left-2 top-1/2 -translate-y-1/2 text-[16px] text-outline" />
          <input
            aria-label="Filter tables"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Filter tables & views…"
            className="h-8 w-full rounded-lg border-none bg-surface-container-low pl-8 pr-2 font-body-sm text-body-sm text-on-surface placeholder:text-outline focus:outline-none focus:ring-1 focus:ring-primary"
          />
        </div>
      </div>
      <nav className="scroll-thin flex-1 overflow-y-auto px-space-sm pb-space-sm" aria-label="Schema objects">
        {groups.map((g) => (
          <div key={g.id} className="mb-space-sm">
            <div className="flex items-center justify-between px-1 py-1">
              <span className="font-label-sm text-label-sm font-semibold uppercase tracking-wider text-outline">{g.label}</span>
              <span className="font-code-mono text-label-sm text-outline">{g.items.length}</span>
            </div>
            {g.items.length === 0 && <div className="px-1 py-0.5 font-body-sm text-body-sm italic text-outline-variant">None</div>}
            {g.items.map((t) => {
              const k = tableKey(t);
              const active = k === selectedKey;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => onSelect(k)}
                  aria-current={active ? 'true' : undefined}
                  className={cx(
                    'flex w-full items-center justify-between gap-1 rounded-lg px-space-sm py-1 text-left font-code-mono text-[11px] transition-colors',
                    active ? 'bg-primary-fixed font-semibold text-on-primary-fixed' : 'text-on-surface hover:bg-surface-container',
                  )}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Icon name={kindIcon(t, modelOf(k, data.models))} className={cx('text-[15px]', active ? 'text-primary' : t.kind === 'table' ? 'text-tertiary' : 'text-secondary')} />
                    <span className="truncate">{groupBy === 'model' ? k : t.name}</span>
                  </span>
                  <span className="shrink-0 text-outline">{t.rowCount === null ? t.kind === 'view' ? 'view' : '' : fmtInt(t.rowCount)}</span>
                </button>
              );
            })}
          </div>
        ))}
      </nav>
    </div>
  );
}

// ───────── Table inspector ─────────

type Tab = 'columns' | 'keys' | 'constraints' | 'deps';

export function TableInspector({ data, table, onSelect }: { data: SchemaResponse; table: SchemaTable; onSelect: (k: string) => void }) {
  const [tab, setTab] = useState<Tab>('columns');
  const [filterOpen, setFilterOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const k = tableKey(table);
  const flags = useMemo(() => columnFlags(table), [table]);
  const model = modelOf(k, data.models);
  const cols = table.columns
    .slice()
    .sort((a, b) => a.position - b.position)
    .filter((c) => !filter || c.name.toLowerCase().includes(filter.toLowerCase()) || c.type.toLowerCase().includes(filter.toLowerCase()));
  const dependsOn = data.dependencies.filter((d) => d.dependent === k);
  const usedBy = data.dependencies.filter((d) => d.source === k);
  const referencedBy = data.tables.flatMap((t) => t.foreignKeys.filter((f) => `${f.refSchema}.${f.refTable}` === k).map((f) => ({ table: tableKey(t), fk: f })));
  const constraintCount = table.foreignKeys.length + table.uniques.length + table.checks.length + (pgArr(table.primaryKey).length ? 1 : 0);
  const tabs: { id: Tab; icon: string; label: string }[] = [
    { id: 'columns', icon: 'format_list_bulleted', label: `Columns & Types (${table.columns.length})` },
    { id: 'keys', icon: 'fingerprint', label: `Indices & Keys (${table.indexes.length})` },
    { id: 'constraints', icon: 'rule', label: `Constraints (${constraintCount})` },
    { id: 'deps', icon: 'account_tree', label: `Dependencies (${dependsOn.length + usedBy.length + referencedBy.length + table.foreignKeys.length})` },
  ];
  const th = 'px-space-md py-2.5';
  const td = 'px-space-md py-2.5';

  return (
    <div className="flex flex-col overflow-hidden rounded-xl bg-surface-container-lowest shadow-sm xl:col-span-7">
      <div className="flex flex-wrap items-center justify-between gap-space-sm bg-surface-container-low p-space-md">
        <div className="flex min-w-0 items-center gap-space-sm">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary-fixed font-bold text-on-primary-fixed">
            <Icon name={kindIcon(table, model)} className="text-[18px]" />
          </div>
          <div className="flex min-w-0 flex-col">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate font-headline-sm text-headline-sm text-on-surface">{k}</h2>
              <span className="rounded-full bg-surface-container px-2 py-0.5 font-code-mono text-label-sm text-on-surface-variant">{kindLabel(table.kind)} Inspector</span>
              {model && <span className="rounded-full bg-primary-fixed px-2 py-0.5 font-label-sm text-label-sm font-semibold text-on-primary-fixed-variant">{MODEL_LABELS[model]}</span>}
            </div>
            <span className="font-body-sm text-body-sm text-on-surface-variant">
              {table.rowCount === null ? 'Row count n/a (virtual view)' : `${table.rowCountExact ? '' : '≈ '}${fmtInt(table.rowCount)} rows${table.rowCountExact ? '' : ' (planner estimate)'}`} ·{' '}
              {table.kind === 'view' ? 'no storage' : fmtBytes(table.sizeBytes)} · {table.indexes.length} indexes
              {table.comment ? ` · ${table.comment}` : ''}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          {table.kind === 'materialized_view' && (
            <Link to={`/admin/materialized-views/${k}`} className="flex h-8 items-center gap-1 rounded bg-surface-container px-2.5 font-label-md text-label-md font-medium text-on-surface shadow-sm transition-colors hover:bg-surface-container-high">
              <Icon name="view_timeline" className="text-[16px]" /> Manage view
            </Link>
          )}
          <UnavailableButton icon="add" reason={READ_ONLY_REASON}>
            Add Column
          </UnavailableButton>
          <button
            type="button"
            aria-pressed={filterOpen}
            onClick={() => {
              setFilterOpen((o) => !o);
              setTab('columns');
            }}
            className={cx('flex h-8 items-center gap-1 rounded px-2.5 font-label-md text-label-md font-medium shadow-sm transition-colors', filterOpen ? 'bg-primary-fixed text-on-primary-fixed' : 'bg-surface-container text-on-surface hover:bg-surface-container-high')}
          >
            <Icon name="filter_alt" className="text-[16px]" />
            <span>Filter Columns</span>
          </button>
        </div>
      </div>
      {filterOpen && (
        <div className="bg-surface-container-low px-space-md pb-space-sm">
          <input
            autoFocus
            aria-label="Filter columns by name or type"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter by column name or type…"
            className="h-8 w-full rounded-lg border-none bg-surface-container-lowest px-space-sm font-code-mono text-code-mono text-on-surface placeholder:text-outline focus:outline-none focus:ring-1 focus:ring-primary"
          />
        </div>
      )}
      <div className="scroll-thin flex items-center gap-space-md overflow-x-auto bg-surface-container px-space-md" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={cx(
              'flex items-center gap-1.5 whitespace-nowrap border-b-2 px-1 py-2.5 font-label-md text-label-md',
              tab === t.id ? 'border-primary font-semibold text-primary' : 'border-transparent font-medium text-on-surface-variant hover:text-on-surface',
            )}
          >
            <Icon name={t.icon} className="text-[16px]" />
            <span>{t.label}</span>
          </button>
        ))}
      </div>
      <div className="max-h-[520px] flex-1 overflow-auto" role="tabpanel">
        {tab === 'columns' && (
          <table className="w-full text-left font-body-sm text-body-sm">
            <thead className="sticky top-0 bg-surface-container-low font-label-sm text-label-sm uppercase tracking-wider text-on-surface-variant">
              <tr>
                <th className={th}>Column Name</th>
                <th className={th}>PostgreSQL Type</th>
                <th className={th}>Nullable</th>
                <th className={th}>Default / Identity</th>
                <th className={th}>Constraints</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-surface-container font-code-mono text-code-mono">
              {cols.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-space-md py-space-lg text-center text-on-surface-variant">
                    No columns match “{filter}”.
                  </td>
                </tr>
              )}
              {cols.map((c) => {
                const pk = flags.pk.has(c.name);
                const fk = flags.fk.get(c.name);
                return (
                  <tr key={c.name} className="transition-colors hover:bg-surface-container-low/70">
                    <td className={cx(td, pk ? 'font-semibold' : 'font-medium', c.nullable && !pk && !fk ? 'text-outline' : 'text-on-surface')}>
                      <span className="flex items-center gap-1.5">
                        {pk ? <Icon name="key" className="text-[15px] text-primary" /> : fk ? <Icon name="link" className="text-[15px] text-primary" /> : <span className="w-[15px]" />}
                        {c.name}
                      </span>
                    </td>
                    <td className={td}>
                      <span className={cx('rounded px-2 py-0.5 text-[11px] font-semibold', pk ? 'bg-primary-fixed text-on-primary-fixed' : 'bg-surface-container-high text-on-surface')}>{c.type}</span>
                    </td>
                    <td className={cx(td, c.nullable ? 'font-semibold text-secondary' : 'text-outline')}>{c.nullable ? 'YES' : 'NO'}</td>
                    <td className={cx(td, 'max-w-[220px] truncate text-[11px]', c.default ? 'text-on-surface-variant' : 'text-outline')} title={c.default ?? undefined}>
                      {c.default ?? (c.nullable ? 'NULL' : '-')}
                    </td>
                    <td className={td}>
                      <span className="flex flex-wrap items-center gap-1">
                        {pk && <span className="rounded bg-primary-container px-2 py-0.5 text-[10px] font-bold text-on-primary">PK</span>}
                        {fk && (
                          <span className="rounded bg-surface-container px-2 py-0.5 text-[10px] font-bold text-primary" title={`References ${fk}`}>
                            FK → {fk}
                          </span>
                        )}
                        {flags.unique.has(c.name) && <span className="rounded bg-secondary-container/40 px-1.5 py-0.5 text-[10px] font-semibold text-on-secondary-container">UNIQUE</span>}
                        {flags.indexed.has(c.name) && !pk && <span className="rounded bg-secondary-container/40 px-1.5 py-0.5 text-[10px] font-semibold text-on-secondary-container">INDEX</span>}
                        {!pk && !fk && !flags.indexed.has(c.name) && !flags.unique.has(c.name) && <span className="text-outline">-</span>}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {tab === 'keys' && (
          <div className="space-y-space-sm p-space-md">
            <div className="flex flex-wrap items-center gap-space-xs font-code-mono text-code-mono">
              <span className="font-label-sm text-label-sm font-semibold uppercase tracking-wider text-on-surface-variant">Primary key</span>
              {pgArr(table.primaryKey).length ? (
                pgArr(table.primaryKey).map((c) => (
                  <span key={c} className="rounded bg-primary-container px-2 py-0.5 text-[11px] font-bold text-on-primary">
                    {c}
                  </span>
                ))
              ) : (
                <span className="text-outline">none</span>
              )}
            </div>
            {table.indexes.length === 0 && <p className="font-body-sm text-body-sm text-on-surface-variant">No indexes on this object.</p>}
            <ul className="space-y-space-xs">
              {table.indexes.map((i) => (
                <li key={i.name} className="rounded-lg bg-surface-container-low p-space-sm">
                  <div className="flex items-center gap-space-xs">
                    <span className="font-code-mono text-code-mono font-semibold text-on-surface">{i.name}</span>
                    {i.unique && <span className="rounded bg-secondary-container/40 px-1.5 py-0.5 font-code-mono text-[10px] font-semibold text-on-secondary-container">UNIQUE</span>}
                    <span className="font-code-mono text-[10px] text-outline">({definitionCols(i.definition)})</span>
                  </div>
                  <code className="mt-1 block whitespace-pre-wrap break-all font-code-mono text-[11px] text-on-surface-variant">{i.definition}</code>
                </li>
              ))}
            </ul>
          </div>
        )}
        {tab === 'constraints' && (
          <div className="space-y-space-sm p-space-md">
            {constraintCount === 0 && <p className="font-body-sm text-body-sm text-on-surface-variant">No constraints (views and materialized views carry none).</p>}
            {pgArr(table.primaryKey).length > 0 && <ConstraintRow kind="PK" name="primary key" def={`PRIMARY KEY (${pgArr(table.primaryKey).join(', ')})`} />}
            {table.foreignKeys.map((f) => (
              <ConstraintRow key={f.name} kind="FK" name={f.name} def={f.definition} onOpen={() => onSelect(`${f.refSchema}.${f.refTable}`)} />
            ))}
            {table.uniques.map((u) => (
              <ConstraintRow key={u.name} kind="UNQ" name={u.name} def={u.definition} />
            ))}
            {table.checks.map((c) => (
              <ConstraintRow key={c.name} kind="CHECK" name={c.name} def={c.definition} />
            ))}
          </div>
        )}
        {tab === 'deps' && (
          <div className="grid grid-cols-1 gap-space-md p-space-md md:grid-cols-2">
            <DepList
              title="Depends on"
              empty="No upstream objects."
              items={[
                ...table.foreignKeys.map((f) => ({ key: `${f.refSchema}.${f.refTable}`, detail: `FK ${pgArr(f.columns).join(', ')}` })),
                ...dependsOn.map((d) => ({ key: d.source, detail: `uses ${pgArr(d.columns).join(', ')}` })),
              ]}
              onSelect={onSelect}
            />
            <DepList
              title="Used by"
              empty="No downstream objects."
              items={[
                ...referencedBy.map((r) => ({ key: r.table, detail: `FK ${pgArr(r.fk.columns).join(', ')}` })),
                ...usedBy.map((d) => ({ key: d.dependent, detail: `${d.dependentKind.replace('_', ' ')} uses ${pgArr(d.columns).join(', ')}` })),
              ]}
              onSelect={onSelect}
            />
          </div>
        )}
      </div>
    </div>
  );
}

function definitionCols(def: string) {
  const m = /\(([^()]*)\)\s*$/.exec(def);
  return m ? m[1] : '';
}

function ConstraintRow({ kind, name, def, onOpen }: { kind: string; name: string; def: string; onOpen?: () => void }) {
  return (
    <div className="flex items-start gap-space-sm rounded-lg bg-surface-container-low p-space-sm">
      <span className={cx('mt-0.5 shrink-0 rounded px-2 py-0.5 font-code-mono text-[10px] font-bold', kind === 'PK' ? 'bg-primary-container text-on-primary' : kind === 'FK' ? 'bg-surface-container text-primary' : 'bg-secondary-container/40 text-on-secondary-container')}>{kind}</span>
      <div className="min-w-0 flex-1">
        <div className="font-code-mono text-code-mono font-semibold text-on-surface">{name}</div>
        <code className="block whitespace-pre-wrap break-all font-code-mono text-[11px] text-on-surface-variant">{def}</code>
      </div>
      {onOpen && (
        <button type="button" onClick={onOpen} className="shrink-0 rounded px-2 py-0.5 font-label-sm text-label-sm font-semibold text-primary hover:bg-surface-container">
          Open
        </button>
      )}
    </div>
  );
}

function DepList({ title, items, empty, onSelect }: { title: string; items: { key: string; detail: string }[]; empty: string; onSelect: (k: string) => void }) {
  return (
    <div>
      <div className="mb-space-xs font-label-sm text-label-sm font-semibold uppercase tracking-wider text-on-surface-variant">{title}</div>
      {items.length === 0 && <p className="font-body-sm text-body-sm text-outline">{empty}</p>}
      <ul className="space-y-1">
        {items.map((i, n) => (
          <li key={`${i.key}-${n}`}>
            <button type="button" onClick={() => onSelect(i.key)} className="flex w-full flex-col rounded-lg bg-surface-container-low px-space-sm py-1.5 text-left hover:bg-surface-container">
              <span className="font-code-mono text-code-mono font-semibold text-primary">{i.key}</span>
              <span className="truncate font-code-mono text-[10px] text-on-surface-variant">{i.detail}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ───────── DDL console (read-only) ─────────

const KW = /\b(CREATE OR REPLACE VIEW|CREATE MATERIALIZED VIEW|CREATE UNIQUE INDEX|CREATE INDEX|CREATE TABLE|ALTER TABLE|ADD CONSTRAINT|PRIMARY KEY|FOREIGN KEY|REFERENCES|CONSTRAINT|UNIQUE|CHECK|NOT NULL|DEFAULT|USING|ON DELETE|CASCADE|SELECT|FROM|LEFT JOIN|JOIN|WHERE|GROUP BY|ORDER BY|AS|ON)\b/g;

function highlight(line: string) {
  if (line.trimStart().startsWith('--')) return <span className="text-tertiary-fixed-dim">{line}</span>;
  const parts = line.split(KW);
  return parts.map((p, i) => (i % 2 === 1 ? <span key={i} className="font-semibold text-secondary-fixed">{p}</span> : <span key={i}>{p}</span>));
}

export function DdlConsole({ table, workers }: { table: SchemaTable; workers: number | null }) {
  const ddl = useMemo(() => buildDdl(table), [table]);
  return (
    <div className="flex flex-col overflow-hidden rounded-xl bg-inverse-surface text-inverse-on-surface shadow-md xl:col-span-5">
      <div className="flex h-12 items-center justify-between bg-on-background/40 px-space-md">
        <div className="flex min-w-0 items-center gap-space-sm">
          <span className="inline-block h-3 w-3 rounded-full bg-error" />
          <span className="inline-block h-3 w-3 rounded-full bg-secondary-fixed" />
          <span className="inline-block h-3 w-3 rounded-full bg-secondary" />
          <span className="ml-1 truncate font-code-mono text-label-sm font-semibold text-tertiary-fixed">{table.kind === 'table' ? 'Reconstructed DDL (read-only)' : 'View definition (read-only)'}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() =>
              navigator.clipboard.writeText(ddl).then(
                () => toast.success('DDL copied to clipboard'),
                () => toast.error('Clipboard is not available in this browser'),
              )
            }
            className="flex h-7 items-center gap-1 rounded bg-tertiary px-2.5 font-code-mono text-[11px] font-medium text-on-tertiary transition-colors hover:bg-tertiary-container"
          >
            <Icon name="content_copy" className="text-[14px]" />
            <span>Copy</span>
          </button>
          <Link to="/admin/schema-migrations" className="flex h-7 items-center gap-1 rounded bg-primary px-2.5 font-code-mono text-[11px] font-semibold text-on-primary shadow-sm transition-colors hover:bg-primary-container" title="Analyze a proposed change without executing it">
            <Icon name="play_arrow" className="text-[14px]" />
            <span>Simulate change</span>
          </Link>
        </div>
      </div>
      <pre className="scroll-thin max-h-[520px] flex-1 select-text overflow-auto bg-[#1b2636] p-space-md font-code-mono text-[11px] leading-relaxed text-surface-container-high">
        {ddl.split('\n').map((l, i) => (
          <div key={i}>{highlight(l) }{l === '' ? '\u00a0' : null}</div>
        ))}
      </pre>
      <div className="flex flex-wrap items-center justify-between gap-space-xs bg-on-background/60 p-space-sm font-code-mono text-[11px]">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-secondary-fixed" />
          <span className="font-semibold text-secondary-fixed">Source: pg_catalog introspection</span>
          <span className="text-outline-variant">•</span>
          <span className="text-inverse-on-surface">No DDL executed</span>
        </div>
        <span className="font-medium text-tertiary-fixed">Workers: {workers === null ? '…' : workers ? `${workers} active` : 'offline'}</span>
      </div>
    </div>
  );
}
