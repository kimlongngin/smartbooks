import { memo, useMemo } from 'react';
import { Background, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider, useReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Icon } from '@/components/ui';
import { cx } from '@/lib/format';

export type NodeState = 'SUCCEEDED' | 'FAILED' | 'RUNNING' | 'PENDING' | 'SKIPPED' | 'CANCELLED' | 'AGG_OK' | 'AGG_WARN' | 'AGG_IDLE';

export interface StageNodeData extends Record<string, unknown> {
  index: number;
  stageKey: string;
  label: string;
  icon: string;
  state: NodeState;
  badge: string;
  line1: string;
  line2: string;
  selected: boolean;
}

type StageNode = Node<StageNodeData, 'stage'>;

const DOT: Record<NodeState, string> = {
  SUCCEEDED: 'bg-[#0D9488]',
  AGG_OK: 'bg-[#0D9488]',
  FAILED: 'bg-[#EF4444]',
  AGG_WARN: 'bg-[#EF4444]',
  RUNNING: 'bg-[#4F46E5] animate-pulse',
  PENDING: 'bg-outline-variant',
  SKIPPED: 'bg-outline-variant',
  CANCELLED: 'bg-tertiary',
  AGG_IDLE: 'bg-outline-variant',
};

const StageNodeView = memo(function StageNodeView({ data }: NodeProps<StageNode>) {
  const s = data.state;
  const failed = s === 'FAILED';
  const running = s === 'RUNNING';
  const ok = s === 'SUCCEEDED' || s === 'AGG_OK';
  const muted = s === 'PENDING' || s === 'SKIPPED' || s === 'AGG_IDLE';
  return (
    <div
      className={cx(
        'w-[220px] cursor-pointer overflow-hidden rounded-lg bg-white text-left shadow-sm transition-shadow hover:shadow-md',
        failed ? 'border-2 border-[#EF4444]' : 'border border-[#E2E8F0]',
        running && 'ring-2 ring-[#4F46E5] ring-offset-1',
        s === 'AGG_WARN' && 'border-[#EF4444]/60',
        data.selected && !failed && 'ring-2 ring-primary/60',
        data.selected && failed && 'ring-2 ring-[#EF4444]/40',
        muted && 'opacity-70',
      )}
    >
      <Handle type="target" position={Position.Left} isConnectable={false} className="!h-2 !w-2 !border-0 !bg-outline-variant" />
      <div className={cx('flex items-center gap-2 px-3 py-2', failed ? 'bg-error-container/60' : 'bg-surface-container-low')}>
        <span className={cx('flex h-6 w-6 items-center justify-center rounded-md', failed ? 'bg-error text-on-error' : ok ? 'bg-[#0D9488]/10 text-[#0D9488]' : running ? 'bg-primary/10 text-primary' : 'bg-surface-container-highest text-tertiary')}>
          <Icon name={data.icon} className="text-[15px]" />
        </span>
        <span className="min-w-0 flex-1 truncate font-headline-sm text-[13px] font-semibold text-on-surface">
          {String(data.index + 1).padStart(2, '0')}. {data.label}
        </span>
        <span className={cx('h-2.5 w-2.5 shrink-0 rounded-full', DOT[s])} aria-hidden />
      </div>
      <div className="px-3 py-2">
        <span
          className={cx(
            'inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-label-sm text-[10px] font-bold uppercase tracking-wide',
            failed || s === 'AGG_WARN' ? 'bg-[#FEE2E2] text-[#991B1B]' : ok ? 'bg-[#CCFBF1] text-[#0D9488]' : running ? 'bg-[#EEF2FF] text-[#4F46E5]' : 'bg-surface-container text-tertiary',
          )}
        >
          {running && <Icon name="progress_activity" className="animate-spin text-[12px]" />}
          {failed && <Icon name="error" className="text-[12px]" />}
          {ok && <Icon name="check_circle" className="text-[12px]" />}
          {data.badge}
        </span>
        <div className="mt-1 truncate font-code-mono text-body-sm text-on-surface-variant">{data.line1}</div>
        <div className={cx('mt-0.5 truncate font-label-sm text-label-sm', failed ? 'font-medium text-error' : 'text-outline')} title={data.line2}>
          {data.line2}
        </div>
        {failed && <div className="mt-1 font-label-sm text-[10px] font-semibold text-error underline">Click to trace →</div>}
      </div>
      <Handle type="source" position={Position.Right} isConnectable={false} className="!h-2 !w-2 !border-0 !bg-outline-variant" />
    </div>
  );
});

const nodeTypes = { stage: StageNodeView };

const X_GAP = 270;

function edgeColor(a: NodeState, b: NodeState) {
  if (b === 'FAILED') return '#EF4444';
  if (b === 'RUNNING') return '#4F46E5';
  if ((a === 'SUCCEEDED' || a === 'AGG_OK' || a === 'AGG_WARN') && b !== 'PENDING' && b !== 'SKIPPED') return '#0D9488';
  return '#c7c4d8';
}

function Toolbar({ latency }: { latency?: number | null }) {
  const rf = useReactFlow();
  const btn = 'flex h-6 w-6 items-center justify-center rounded text-tertiary transition-colors hover:bg-surface-container-high';
  return (
    <div className="flex items-center gap-space-sm">
      {latency !== undefined && <span className="font-code-mono text-label-sm text-outline">PostgreSQL latency: {latency === null ? '—' : `${latency}ms`}</span>}
      <div className="flex items-center gap-1 rounded-lg bg-surface-container px-2 py-1">
        <button type="button" className={btn} title="Fit DAG canvas" aria-label="Fit DAG canvas" onClick={() => rf.fitView({ padding: 0.15, duration: 300 })}>
          <Icon name="fit_screen" className="text-[16px]" />
        </button>
        <button type="button" className={btn} title="Zoom in" aria-label="Zoom in" onClick={() => rf.zoomIn({ duration: 200 })}>
          <Icon name="add" className="text-[16px]" />
        </button>
        <button type="button" className={btn} title="Zoom out" aria-label="Zoom out" onClick={() => rf.zoomOut({ duration: 200 })}>
          <Icon name="remove" className="text-[16px]" />
        </button>
      </div>
    </div>
  );
}

export function PipelineDag({
  nodes: data,
  onSelect,
  subtitle,
  latency,
}: {
  nodes: StageNodeData[];
  onSelect: (stage: string) => void;
  subtitle: string;
  latency?: number | null;
}) {
  const nodes = useMemo<StageNode[]>(
    () => data.map((d, i) => ({ id: d.stageKey, type: 'stage', position: { x: i * X_GAP, y: 0 }, data: d, draggable: false, connectable: false, selectable: true, ariaLabel: `${d.label}: ${d.badge}` })),
    [data],
  );
  const edges = useMemo<Edge[]>(
    () =>
      data.slice(1).map((d, i) => {
        const prev = data[i];
        const color = edgeColor(prev.state, d.state);
        return {
          id: `${prev.stageKey}-${d.stageKey}`,
          source: prev.stageKey,
          target: d.stageKey,
          type: 'smoothstep',
          animated: d.state === 'RUNNING',
          style: { stroke: color, strokeWidth: 2 },
          markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
        };
      }),
    [data],
  );
  return (
    <ReactFlowProvider>
      <div className="flex w-full flex-col gap-space-md rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
        <div className="flex flex-col justify-between gap-space-sm sm:flex-row sm:items-center">
          <div className="flex items-center gap-space-sm">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-surface-container text-primary">
              <Icon name="account_tree" className="text-[18px]" />
            </div>
            <div>
              <h2 className="font-headline-sm text-headline-sm text-on-surface">Execution Graph Topology (DAG)</h2>
              <p className="font-body-sm text-body-sm text-on-surface-variant">{subtitle}</p>
            </div>
          </div>
          <Toolbar latency={latency} />
        </div>
        <div className="h-[230px] w-full overflow-hidden rounded-lg bg-surface-container-low/50">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            fitView
            fitViewOptions={{ padding: 0.15 }}
            nodesDraggable={false}
            nodesConnectable={false}
            elementsSelectable
            panOnScroll={false}
            zoomOnScroll={false}
            preventScrolling={false}
            minZoom={0.4}
            maxZoom={1.6}
            onNodeClick={(_, n) => onSelect(n.id)}
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={16} size={1} color="#dde9ff" />
          </ReactFlow>
        </div>
      </div>
    </ReactFlowProvider>
  );
}
