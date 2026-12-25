import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Background,
  BackgroundVariant,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useViewport,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Icon } from '@/components/ui';
import { cx, fmtBytes, fmtCompact } from '@/lib/format';
import { columnFlags, kindIcon, modelOf, pgArr, tableKey, type ModelKey, type SchemaResponse, type SchemaTable, type ViewMode } from './types';

const NODE_W = 260;
const COL_GAP = 110;
const ROW_GAP = 36;
const MAX_COLS = 10;

type TableNodeData = { table: SchemaTable; model: ModelKey | null; selected: boolean; dimmed: boolean };
type TableNodeT = Node<TableNodeData, 'table'>;

const TableNode = memo(function TableNode({ data }: NodeProps<TableNodeT>) {
  const { table: t, model, selected, dimmed } = data;
  const flags = useMemo(() => columnFlags(t), [t]);
  const cols = t.columns.slice().sort((a, b) => a.position - b.position);
  const shown = cols.slice(0, MAX_COLS);
  const isView = t.kind !== 'table';
  return (
    <div
      className={cx(
        'w-[260px] rounded-xl bg-surface-container-lowest transition-shadow',
        selected ? 'shadow-xl ring-2 ring-primary' : 'shadow-md hover:shadow-lg',
        isView && !selected && 'ring-1 ring-secondary/40',
        dimmed && 'opacity-60',
      )}
    >
      <Handle type="target" position={Position.Left} className="!h-2 !w-2 !border-0 !bg-outline-variant" />
      <Handle type="source" position={Position.Right} className="!h-2 !w-2 !border-0 !bg-outline-variant" />
      <div className={cx('flex items-center justify-between gap-1 rounded-t-xl p-space-sm', selected ? 'bg-primary text-on-primary' : 'bg-surface-container-high')}>
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon name={kindIcon(t, model)} className={cx('text-[18px]', selected ? '' : isView ? 'text-secondary' : 'text-tertiary')} />
          <span className={cx('truncate font-headline-sm text-headline-sm', selected ? 'font-semibold' : 'text-on-surface')} title={tableKey(t)}>
            {t.name}
          </span>
        </div>
        <span className={cx('shrink-0 font-code-mono text-label-sm font-medium', selected ? 'rounded bg-primary-container px-1.5 py-0.5 text-on-primary-container' : 'text-on-surface-variant')}>
          {t.rowCount === null ? (t.kind === 'view' ? 'view' : '—') : `${t.rowCountExact ? '' : '~'}${fmtCompact(t.rowCount)} rows`}
        </span>
      </div>
      <div className="space-y-0.5 px-space-sm py-1.5 font-code-mono text-[11px]">
        {shown.map((c) => {
          const pk = flags.pk.has(c.name);
          const fk = flags.fk.get(c.name);
          return (
            <div key={c.name} className={cx('flex items-center justify-between gap-2 rounded px-1 py-0.5', pk ? 'bg-primary-fixed/20' : fk ? 'bg-surface-container/60' : '')}>
              <div className={cx('flex min-w-0 items-center gap-1', pk ? 'font-semibold text-primary' : fk ? 'font-medium text-on-surface' : c.nullable ? 'text-outline' : 'text-on-surface')}>
                {pk && <Icon name="key" className="text-[13px] text-primary" />}
                {!pk && fk && <Icon name="link" className="text-[13px] text-primary" />}
                <span className="truncate">{c.name}</span>
                {!pk && flags.unique.has(c.name) && <span className="rounded bg-surface-container px-1 text-[9px] font-semibold text-secondary">UNQ</span>}
                {!pk && !fk && !flags.unique.has(c.name) && flags.indexed.has(c.name) && <span className="rounded bg-surface-container px-1 text-[9px] font-semibold text-on-surface-variant">IDX</span>}
              </div>
              <span className={cx('shrink-0 truncate', pk || fk ? 'font-semibold text-primary' : 'text-on-surface-variant')} style={{ maxWidth: 110 }} title={c.type}>
                {fk && !pk ? 'FK' : c.type}
              </span>
            </div>
          );
        })}
        {cols.length > shown.length && <div className="px-1 pt-0.5 text-[10px] text-outline">+{cols.length - shown.length} more columns</div>}
      </div>
      <div className="flex items-center justify-between rounded-b-xl bg-surface-container-low px-space-sm py-1 font-code-mono text-[10px] text-outline">
        <span>{isView && t.kind === 'view' ? 'Virtual (no storage)' : `Storage: ${fmtBytes(t.sizeBytes)}`}</span>
        <span>Index: {t.indexes.length}</span>
      </div>
    </div>
  );
});

const nodeTypes = { table: TableNode };

function nodeHeight(t: SchemaTable) {
  const n = Math.min(MAX_COLS, t.columns.length);
  return 40 + n * 21 + (t.columns.length > MAX_COLS ? 18 : 0) + 12 + 22;
}

/** Keys of the objects shown for a diagram mode (reporting mode also includes direct sources). */
export function diagramKeys(data: SchemaResponse, mode: ViewMode): string[] {
  const present = new Set(data.tables.map(tableKey));
  if (mode === 'all') return [...present];
  if (mode === '3nf') return data.models.normalized3nf.filter((k) => present.has(k));
  const rep = data.models.reporting.filter((k) => present.has(k));
  const set = new Set(rep);
  for (const d of data.dependencies) if (set.has(d.dependent) && present.has(d.source)) set.add(d.source);
  return [...set];
}

interface Graph {
  nodes: TableNodeT[];
  edges: Edge[];
}
function buildGraph(data: SchemaResponse, mode: ViewMode): Graph {
  const keys = new Set(diagramKeys(data, mode));
  const byKey = new Map(data.tables.map((t) => [tableKey(t), t]));
  const reportingCore = new Set(data.models.reporting);
  // parents: objects a node depends on (FK targets / view sources)
  const parents = new Map<string, Set<string>>();
  const edges: Edge[] = [];
  const addParent = (child: string, parent: string) => {
    if (!parents.has(child)) parents.set(child, new Set());
    parents.get(child)!.add(parent);
  };
  for (const k of keys) {
    const t = byKey.get(k)!;
    for (const f of t.foreignKeys) {
      const ref = `${f.refSchema}.${f.refTable}`;
      if (!keys.has(ref) || ref === k) continue;
      addParent(k, ref);
      edges.push({
        id: `fk:${k}:${f.name}`,
        source: ref,
        target: k,
        type: 'smoothstep',
        label: pgArr(f.columns).join(', '),
        labelStyle: { fontSize: 10, fontFamily: 'JetBrains Mono, monospace', fill: '#464555' },
        labelBgStyle: { fill: '#eff4ff' },
        style: { stroke: '#4f46e5', strokeWidth: 1.5 },
        markerEnd: { type: MarkerType.ArrowClosed, color: '#4f46e5' },
        data: { kind: 'fk' },
      });
    }
  }
  const depSeen = new Set<string>();
  for (const d of data.dependencies) {
    if (!keys.has(d.dependent) || !keys.has(d.source) || d.dependent === d.source) continue;
    const id = `dep:${d.source}->${d.dependent}`;
    if (depSeen.has(id)) continue;
    depSeen.add(id);
    addParent(d.dependent, d.source);
    edges.push({
      id,
      source: d.source,
      target: d.dependent,
      type: 'smoothstep',
      style: { stroke: '#777587', strokeWidth: 1.5, strokeDasharray: '6 4' },
      markerEnd: { type: MarkerType.ArrowClosed, color: '#777587' },
      data: { kind: 'dependency' },
    });
  }
  // Column layout: level = 1 + max(level of parents)
  const level = new Map<string, number>();
  const visiting = new Set<string>();
  const lvl = (k: string): number => {
    if (level.has(k)) return level.get(k)!;
    if (visiting.has(k)) return 0;
    visiting.add(k);
    const ps = [...(parents.get(k) ?? [])];
    const v = ps.length ? 1 + Math.max(...ps.map(lvl)) : 0;
    visiting.delete(k);
    level.set(k, v);
    return v;
  };
  const columns = new Map<number, string[]>();
  for (const k of keys) {
    const l = lvl(k);
    if (!columns.has(l)) columns.set(l, []);
    columns.get(l)!.push(k);
  }
  const nodes: TableNodeT[] = [];
  for (const [l, ks] of [...columns.entries()].sort((a, b) => a[0] - b[0])) {
    ks.sort((a, b) => a.localeCompare(b));
    let y = 0;
    for (const k of ks) {
      const t = byKey.get(k)!;
      nodes.push({
        id: k,
        type: 'table',
        position: { x: l * (NODE_W + COL_GAP), y },
        data: { table: t, model: modelOf(k, data.models), selected: false, dimmed: mode === 'reporting' && !reportingCore.has(k) },
      });
      y += nodeHeight(t) + ROW_GAP;
    }
  }
  return { nodes, edges };
}

function StripButton({ label, icon, onClick, active }: { label: string; icon: string; onClick: () => void; active?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      onClick={onClick}
      className={cx('flex h-7 w-7 items-center justify-center rounded transition-colors hover:bg-surface-container hover:text-on-surface', active && 'font-bold text-primary')}
    >
      <Icon name={icon} className="text-[16px]" />
    </button>
  );
}

export function SchemaWorkbench({
  data,
  mode,
  selectedKey,
  focusNonce,
  onSelect,
  tree,
  activeLabel,
  mobileSelect,
}: {
  data: SchemaResponse;
  mode: ViewMode;
  selectedKey: string | null;
  focusNonce: number;
  onSelect: (key: string) => void;
  tree: ReactNode;
  activeLabel: string;
  mobileSelect: ReactNode;
}) {
  const graph = useMemo(() => buildGraph(data, mode), [data, mode]);
  const [nodes, setNodes, onNodesChange] = useNodesState<TableNodeT>(graph.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(graph.edges);
  const [minimap, setMinimap] = useState(true);
  const rf = useReactFlow();
  const { zoom } = useViewport();

  const resetLayout = useCallback(() => {
    setNodes(graph.nodes.map((n) => ({ ...n, data: { ...n.data, selected: n.id === selectedKey } })));
    setEdges(graph.edges);
    requestAnimationFrame(() => void rf.fitView({ padding: 0.15, duration: 300 }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, rf, setEdges, setNodes]);

  // New graph (mode / schema change) → fresh auto layout.
  useEffect(() => {
    resetLayout();
  }, [resetLayout]);

  // Selection highlight (keeps user-dragged positions).
  useEffect(() => {
    setNodes((ns) => ns.map((n) => (n.data.selected === (n.id === selectedKey) ? n : { ...n, data: { ...n.data, selected: n.id === selectedKey } })));
    setEdges((es) =>
      es.map((e) => {
        const on = !!selectedKey && (e.source === selectedKey || e.target === selectedKey);
        const dep = (e.data as { kind?: string } | undefined)?.kind === 'dependency';
        const base = dep ? '#777587' : '#4f46e5';
        return {
          ...e,
          animated: on,
          style: { ...e.style, stroke: on ? '#3525cd' : base, strokeWidth: on ? 2.5 : 1.5 },
          markerEnd: { type: MarkerType.ArrowClosed, color: on ? '#3525cd' : base },
        };
      }),
    );
  }, [selectedKey, setNodes, setEdges, graph]);

  // Focus requests from the tree / inspector.
  useEffect(() => {
    if (!focusNonce || !selectedKey) return;
    const n = rf.getNode(selectedKey);
    if (n) void rf.setCenter(n.position.x + NODE_W / 2, n.position.y + 120, { zoom: Math.max(rf.getZoom(), 0.9), duration: 400 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusNonce]);

  const fkCount = edges.filter((e) => (e.data as { kind?: string } | undefined)?.kind === 'fk').length;
  const depCount = edges.length - fkCount;

  return (
    <div className="flex flex-col overflow-hidden rounded-xl bg-surface-container-lowest shadow-sm">
      <div className="flex min-h-12 flex-wrap items-center justify-between gap-space-sm bg-surface-container px-space-lg py-space-xs">
        <div className="flex flex-wrap items-center gap-space-md">
          <div className="flex items-center gap-2 font-headline-sm text-headline-sm text-on-surface">
            <Icon name="account_tree" className="text-[20px] text-primary" />
            <span>Relational Canvas Lineage</span>
          </div>
          <span className="font-code-mono text-xs text-outline-variant">•</span>
          <span className="font-code-mono text-body-sm text-on-surface-variant">
            Model: <strong className="text-on-surface">{activeLabel}</strong>
          </span>
          <span className="rounded bg-surface-container-lowest px-2 py-0.5 font-label-sm text-label-sm font-medium text-on-surface-variant shadow-sm">Scale {Math.round(zoom * 100)}%</span>
          <span className="hidden items-center gap-space-sm font-code-mono text-label-sm text-on-surface-variant md:flex">
            <span className="flex items-center gap-1">
              <span className="inline-block h-0.5 w-5 bg-primary-container" /> FK ({fkCount})
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block w-5 border-t-2 border-dashed border-outline" /> view dependency ({depCount})
            </span>
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <div className="lg:hidden">{mobileSelect}</div>
          <div className="flex items-center rounded-lg bg-surface-container-lowest p-0.5 text-on-surface-variant shadow-sm">
            <StripButton label="Zoom in" icon="zoom_in" onClick={() => void rf.zoomIn({ duration: 200 })} />
            <StripButton label="Zoom out" icon="zoom_out" onClick={() => void rf.zoomOut({ duration: 200 })} />
            <StripButton label="Fit to screen" icon="fit_screen" onClick={() => void rf.fitView({ padding: 0.15, duration: 300 })} />
            <div className="mx-0.5 h-4 w-px bg-outline-variant" />
            <StripButton label="Auto layout" icon="reorder" onClick={resetLayout} />
            <StripButton label="Toggle minimap" icon="map" active={minimap} onClick={() => setMinimap((m) => !m)} />
          </div>
        </div>
      </div>
      <div className="flex">
        <div className="hidden h-[580px] w-64 shrink-0 flex-col bg-surface-container-lowest lg:flex">{tree}</div>
        <div className="relative h-[580px] min-w-0 flex-1 bg-surface-container-low">
          {nodes.length === 0 ? (
            <div className="flex h-full items-center justify-center p-space-xl text-center font-body-sm text-body-sm text-on-surface-variant">No objects of this model exist in the selected schemas.</div>
          ) : (
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onNodeClick={(_, n) => onSelect(n.id)}
              nodesConnectable={false}
              edgesFocusable={false}
              deleteKeyCode={null}
              fitView
              fitViewOptions={{ padding: 0.15 }}
              minZoom={0.15}
              maxZoom={2}
              proOptions={{ hideAttribution: true }}
            >
              <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="#c7c4d8" />
              {minimap && (
                <MiniMap
                  pannable
                  zoomable
                  ariaLabel="Cluster minimap"
                  className="!rounded-lg !bg-surface-container-lowest/90 !shadow-lg"
                  nodeColor={(n) => ((n.data as TableNodeData).selected ? '#3525cd' : (n.data as TableNodeData).table.kind !== 'table' ? '#86f2e4' : '#d5e3fd')}
                  maskColor="rgba(239,244,255,0.6)"
                />
              )}
            </ReactFlow>
          )}
        </div>
      </div>
    </div>
  );
}
