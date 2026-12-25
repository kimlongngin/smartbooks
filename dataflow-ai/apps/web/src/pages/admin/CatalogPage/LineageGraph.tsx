import { memo, useEffect, useMemo } from 'react';
import { ReactFlow, ReactFlowProvider, Background, MiniMap, Handle, Position, useReactFlow, MarkerType, type Node, type Edge, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Icon } from '@/components/ui';
import { cx } from '@/lib/format';
import { typeMeta, metaSummary, type LineageAsset, type LineageEdgeDto } from './types';

type AssetNodeData = { asset: LineageAsset; selected: boolean; root: boolean; related: boolean; dimmed: boolean };
type LabelNodeData = { label: string; dot: string; active: boolean };
type AssetNodeT = Node<AssetNodeData, 'asset'>;
type LabelNodeT = Node<LabelNodeData, 'tier'>;

const COL_W = 290;
const ROW_H = 118;
const NODE_W = 232;
const PRIMARY = '#3525cd';
const MUTED = '#c7c4d8';

const AssetNodeView = memo(function AssetNodeView({ data }: NodeProps<AssetNodeT>) {
  const { asset, selected, root, related, dimmed } = data;
  const m = typeMeta(asset.assetType);
  return (
    <div
      className={cx(
        'relative rounded-xl bg-surface-container-lowest transition-all cursor-pointer',
        selected ? 'p-4 shadow-xl ring-2 ring-primary' : 'p-3.5 shadow-sm hover:shadow-md',
        related && !selected && 'ring-1 ring-primary/40',
        dimmed && 'opacity-50',
      )}
      style={{ width: NODE_W }}
    >
      <Handle type="target" position={Position.Left} className="!h-2 !w-2 !border-0 !bg-outline-variant" />
      <Handle type="source" position={Position.Right} className="!h-2 !w-2 !border-0 !bg-outline-variant" />
      {selected && (
        <div className="absolute -top-2.5 right-3 rounded-full bg-primary px-2 py-0.5 font-label-sm text-[10px] font-bold uppercase tracking-wider text-on-primary shadow-sm">Selected Asset</div>
      )}
      {root && !selected && (
        <div className="absolute -top-2.5 right-3 rounded-full bg-secondary px-2 py-0.5 font-label-sm text-[10px] font-bold uppercase tracking-wider text-on-secondary shadow-sm">Lineage Root</div>
      )}
      <div className="mb-1.5 flex items-center justify-between">
        <span className={cx('rounded px-1.5 py-0.5 font-code-mono text-[10px] font-semibold', m.badge)}>{m.label}</span>
        <span className={cx('h-2 w-2 rounded-full', m.dot)} />
      </div>
      <div className={cx('flex items-center gap-1.5 font-headline-sm text-on-surface', selected ? 'text-[14px] font-bold' : 'text-[13px] font-semibold')}>
        <Icon name={m.icon} className={cx('text-[16px]', m.iconCls)} />
        <span className="truncate" title={asset.displayName}>
          {asset.displayName}
        </span>
      </div>
      <div className="mt-1 truncate font-code-mono text-[11px] text-on-surface-variant" title={asset.qualifiedName}>
        {asset.qualifiedName}
      </div>
      <div className="mt-2 flex items-center justify-between pt-1 text-[11px] text-on-surface-variant">
        <span className="truncate">{metaSummary(asset)}</span>
      </div>
    </div>
  );
});

function TierLabel({ data }: NodeProps<LabelNodeT>) {
  return (
    <div className={cx('flex items-center gap-1 px-1 font-label-sm text-[10px] font-bold uppercase tracking-wider', data.active ? 'text-primary' : 'text-on-surface-variant')} style={{ width: NODE_W }}>
      <span className={cx('h-2 w-2 rounded-full', data.dot)} />
      {data.label}
    </div>
  );
}

const nodeTypes = { asset: AssetNodeView, tier: TierLabel };

/**
 * Layered left-to-right layout: base column from the asset type (FILE → … → WIDGET), then pushed right so
 * every recorded edge points forward (e.g. a VIEW built on a MATERIALIZED_VIEW sits one column further).
 */
function layout(nodes: LineageAsset[], edges: LineageEdgeDto[]) {
  const rank = new Map(nodes.map((n) => [n.id, typeMeta(n.assetType).layer]));
  for (let i = 0; i < nodes.length; i++) {
    let changed = false;
    for (const e of edges) {
      const s = rank.get(e.source);
      const t = rank.get(e.target);
      if (s === undefined || t === undefined) continue;
      if (t <= s) {
        rank.set(e.target, s + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }
  // compact empty columns
  const used = [...new Set(rank.values())].sort((a, b) => a - b);
  const colOf = new Map(used.map((r, i) => [r, i]));
  const cols = new Map<number, LineageAsset[]>();
  for (const n of nodes) {
    const c = colOf.get(rank.get(n.id)!)!;
    if (!cols.has(c)) cols.set(c, []);
    cols.get(c)!.push(n);
  }
  const maxRows = Math.max(1, ...[...cols.values()].map((c) => c.length));
  const pos = new Map<string, { x: number; y: number }>();
  const labels: { col: number; label: string; dot: string; ids: string[] }[] = [];
  for (const [c, list] of cols) {
    list.sort((a, b) => typeMeta(a.assetType).layer - typeMeta(b.assetType).layer || a.assetType.localeCompare(b.assetType) || a.displayName.localeCompare(b.displayName));
    const offset = ((maxRows - list.length) * ROW_H) / 2;
    list.forEach((n, i) => pos.set(n.id, { x: c * COL_W, y: 40 + offset + i * ROW_H }));
    const tiers = [...new Set(list.map((n) => typeMeta(n.assetType).tier))];
    labels.push({ col: c, label: `Tier ${c + 1} • ${tiers.join(' / ')}`, dot: typeMeta(list[0].assetType).dot, ids: list.map((n) => n.id) });
  }
  return { pos, labels };
}

interface Props {
  nodes: LineageAsset[];
  edges: LineageEdgeDto[];
  selectedId: string | null;
  rootId: string | null;
  related: Set<string>;
  onSelect: (id: string) => void;
}

function Canvas({ nodes, edges, selectedId, rootId, related, onSelect }: Props) {
  const rf = useReactFlow();
  const { pos, labels } = useMemo(() => layout(nodes, edges), [nodes, edges]);

  const rfNodes = useMemo<(AssetNodeT | LabelNodeT)[]>(() => {
    const selCol = labels.find((l) => selectedId && l.ids.includes(selectedId))?.col;
    return [
      ...labels.map<LabelNodeT>((l) => ({
        id: `tier-${l.col}`,
        type: 'tier',
        position: { x: l.col * COL_W, y: 0 },
        data: { label: l.label, dot: l.dot, active: l.col === selCol },
        draggable: false,
        selectable: false,
        focusable: false,
      })),
      ...nodes.map<AssetNodeT>((n) => ({
        id: n.id,
        type: 'asset',
        position: pos.get(n.id) ?? { x: 0, y: 0 },
        data: { asset: n, selected: n.id === selectedId, root: n.id === rootId, related: related.has(n.id), dimmed: !!selectedId && n.id !== selectedId && !related.has(n.id) },
        draggable: false,
        ariaLabel: `${typeMeta(n.assetType).label} ${n.displayName}`,
      })),
    ];
  }, [nodes, pos, labels, selectedId, rootId, related]);

  const rfEdges = useMemo<Edge[]>(
    () =>
      edges.map((e) => {
        const hot = !!selectedId && (e.source === selectedId || e.target === selectedId || (related.has(e.source) && related.has(e.target)) || (e.source === selectedId && related.has(e.target)));
        return {
          id: e.id,
          source: e.source,
          target: e.target,
          type: 'smoothstep',
          label: e.type.replace(/_/g, ' ').toLowerCase(),
          labelStyle: { fontSize: 10, fill: hot ? PRIMARY : '#777587', fontFamily: 'JetBrains Mono, monospace' },
          labelBgStyle: { fill: '#f7f9fb' },
          style: { stroke: hot ? PRIMARY : MUTED, strokeWidth: hot ? 2 : 1.25 },
          markerEnd: { type: MarkerType.ArrowClosed, color: hot ? PRIMARY : MUTED, width: 16, height: 16 },
          animated: hot,
        };
      }),
    [edges, selectedId, related],
  );

  // Re-fit when the lineage scope (node set) changes
  const sig = nodes.map((n) => n.id).join(',');
  useEffect(() => {
    const t = setTimeout(() => rf.fitView({ padding: 0.15, duration: 300 }), 50);
    return () => clearTimeout(t);
  }, [sig, rf]);

  const centerSelected = () => {
    const p = selectedId ? pos.get(selectedId) : null;
    if (p) rf.setCenter(p.x + NODE_W / 2, p.y + 50, { zoom: 1.1, duration: 400 });
    else rf.fitView({ padding: 0.15, duration: 300 });
  };

  return (
    <>
      <div className="absolute right-4 top-4 z-20 flex flex-col gap-1.5">
        <div className="flex flex-col rounded-xl bg-surface-container-lowest/90 p-1 shadow-md backdrop-blur-md">
          {[
            { icon: 'add', label: 'Zoom in', fn: () => rf.zoomIn({ duration: 200 }) },
            { icon: 'remove', label: 'Zoom out', fn: () => rf.zoomOut({ duration: 200 }) },
            { icon: 'fit_screen', label: 'Fit to screen', fn: () => rf.fitView({ padding: 0.15, duration: 300 }) },
            { icon: 'filter_center_focus', label: 'Center on selected asset', fn: centerSelected },
          ].map((b) => (
            <button
              key={b.icon}
              type="button"
              onClick={b.fn}
              title={b.label}
              aria-label={b.label}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-on-surface-variant hover:bg-surface-container hover:text-on-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <Icon name={b.icon} className="text-[18px]" />
            </button>
          ))}
        </div>
      </div>
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={nodeTypes}
        onNodeClick={(_, n) => n.type === 'asset' && onSelect(n.id)}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable
        fitView
        fitViewOptions={{ padding: 0.15 }}
        minZoom={0.2}
        maxZoom={1.75}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={20} size={1} color="#c3c6d7" />
        <MiniMap
          pannable
          zoomable
          ariaLabel="Lineage minimap"
          className="!bottom-2 !right-2 hidden !rounded-lg !bg-surface-container-lowest/90 !shadow-md md:block"
          style={{ width: 176, height: 96 }}
          nodeColor={(n) => (n.type === 'tier' ? 'transparent' : n.id === selectedId ? PRIMARY : MUTED)}
        />
      </ReactFlow>
    </>
  );
}

export default function LineageGraph(props: Props) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}
