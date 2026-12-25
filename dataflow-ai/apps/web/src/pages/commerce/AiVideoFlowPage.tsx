import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { Button, Icon, Modal, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { PostVideoModal, ProductPicker, SavePhotoModal, TemplateWizard, stockLabel, type StockProduct, type VideoTemplate } from '@/components/videoflow/VideoFlowDialogs';
import { PlatformBadge } from '@/pages/commerce/SocialSellPanel';

// ───────────────────────── Types ─────────────────────────

type FlowNodeType = 'MEDIA_SOURCE' | 'IMAGE_GEN' | 'VIDEO_GEN' | 'STITCH';

interface FlowNode {
  id: string;
  type: FlowNodeType;
  title: string;
  x: number;
  y: number;
  mediaUrl?: string | null;
  mediaMime?: string | null;
  productId?: string | null;
  prompt?: string;
  model?: string;
  aspectRatio?: '9:16' | '16:9' | '1:1';
  duration?: number;
  resolution?: '360p' | '720p' | '1080p';
  videoTask?: 'auto' | 'image_to_video' | 'reference_to_video' | 'text_to_video';
  status?: 'IDLE' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  outputUrl?: string | null;
  outputMime?: string | null;
  error?: string | null;
  latencyMs?: number | null;
}

interface FlowEdge {
  id: string;
  source: string;
  target: string;
  role?: 'ref' | 'first_frame' | 'last_frame' | 'clip';
}

interface VideoWorkflow {
  id: string;
  name: string;
  templateKey: string;
  aspectRatio: '9:16' | '16:9' | '1:1';
  nodes: FlowNode[];
  edges: FlowEdge[];
  finalVideoUrl: string | null;
  productIds?: string[];
  products?: StockProduct[];
  posts?: { id: string; videoUrl: string | null; status: string; externalPostUrl: string | null; socialAccount: { platform: string; pageName: string } }[];
  updatedAt: string;
}

interface StudioStatus {
  geminiConfigured: boolean;
  imageModels: { id: string; label: string }[];
  videoModels: { id: string; label: string }[];
  templates: VideoTemplate[];
}

const NODE_WIDTH = 280;
const NODE_PORT_Y = 120;

const NODE_STYLE: Record<FlowNodeType, { header: string; badge: string; border: string; icon: string; btnClass: string; btnLabel: string }> = {
  MEDIA_SOURCE: {
    header: 'text-sky-300',
    badge: 'bg-sky-500/20 text-sky-300',
    border: 'border-slate-700 hover:border-sky-500/60',
    icon: 'photo_library',
    btnClass: 'bg-sky-600 hover:bg-sky-500 text-white',
    btnLabel: 'Upload Media',
  },
  IMAGE_GEN: {
    header: 'text-rose-300',
    badge: 'bg-rose-500/20 text-rose-300',
    border: 'border-slate-700 hover:border-rose-500/70',
    icon: 'auto_awesome',
    btnClass: 'bg-rose-600 hover:bg-rose-500 text-white',
    btnLabel: 'Generate Image',
  },
  VIDEO_GEN: {
    header: 'text-amber-300',
    badge: 'bg-amber-500/20 text-amber-300',
    border: 'border-slate-700 hover:border-amber-500/70',
    icon: 'movie_creation',
    btnClass: 'bg-amber-600 hover:bg-amber-500 text-white',
    btnLabel: 'Generate Video',
  },
  STITCH: {
    header: 'text-emerald-300',
    badge: 'bg-emerald-500/20 text-emerald-300',
    border: 'border-slate-700 hover:border-emerald-500/70',
    icon: 'video_library',
    btnClass: 'bg-emerald-600 hover:bg-emerald-500 text-white',
    btnLabel: 'Stitch Final Reel',
  },
};

// ───────────────────────── Page Component ─────────────────────────

export default function AiVideoFlowPage() {
  const { t, km } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();

  const statusQ = useQuery({ queryKey: ['video-flow', 'status', company?.id], queryFn: () => api<StudioStatus>('/sales/video-flow/status') });
  const workflowsQ = useQuery({ queryKey: ['video-flow', 'list', company?.id], queryFn: () => api<{ items: VideoWorkflow[] }>('/sales/video-flow/workflows') });

  const [activeId, setActiveId] = useState<string | null>(null);
  const [nodes, setNodes] = useState<FlowNode[]>([]);
  const [edges, setEdges] = useState<FlowEdge[]>([]);
  const [wfName, setWfName] = useState('Workflow 1');
  const [aspectRatio, setAspectRatio] = useState<'9:16' | '16:9' | '1:1'>('9:16');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [connectingFrom, setConnectingFrom] = useState<string | null>(null);
  const [runningNodeId, setRunningNodeId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(0.82);
  const [pan, setPan] = useState({ x: 30, y: 20 });
  const [dirty, setDirty] = useState(false);
  /** The video that was just generated: shows the "Post to social media" bar. */
  const [justMade, setJustMade] = useState<string | null>(null);

  const [templateModal, setTemplateModal] = useState(false);
  const [wizardKey, setWizardKey] = useState<string | null>(null);
  const [linkPicker, setLinkPicker] = useState(false);
  const [postOpen, setPostOpen] = useState<string | null>(null);
  const [photoNodeId, setPhotoNodeId] = useState<string | null>(null);
  const [catalogPickerNodeId, setCatalogPickerNodeId] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<{ url: string; type: 'image' | 'video'; title: string } | null>(null);

  const dragRef = useRef<{ kind: 'node'; id: string; startX: number; startY: number; origX: number; origY: number } | { kind: 'pan'; startX: number; startY: number; origX: number; origY: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadTargetNodeId = useRef<string | null>(null);

  const workflows = workflowsQ.data?.items ?? [];

  useEffect(() => {
    if (!activeId && workflows.length > 0) {
      setActiveId(workflows[0].id);
    }
  }, [workflows, activeId]);

  const activeWf = useMemo(() => workflows.find((w) => w.id === activeId) ?? null, [workflows, activeId]);

  useEffect(() => {
    if (!activeWf) return;
    setNodes(Array.isArray(activeWf.nodes) ? activeWf.nodes : []);
    setEdges(Array.isArray(activeWf.edges) ? activeWf.edges : []);
    setWfName(activeWf.name);
    setAspectRatio(activeWf.aspectRatio || '9:16');
    setDirty(false);
    setSelectedNodeId(null);
  }, [activeWf?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const createWf = useMutation({
    mutationFn: ({ templateKey, productIds }: { templateKey: string; productIds: string[] }) =>
      api<{ workflow: VideoWorkflow }>('/sales/video-flow/workflows', { method: 'POST', body: { templateKey, productIds } }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ['video-flow', 'list'] });
      setActiveId(r.workflow.id);
      setTemplateModal(false);
      toast.success(t(`Created "${r.workflow.name}"`, `បានបង្កើត "${r.workflow.name}"`));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const saveWf = useMutation({
    mutationFn: async (override?: { nodes?: FlowNode[]; edges?: FlowEdge[]; name?: string; aspectRatio?: '9:16' | '16:9' | '1:1'; productIds?: string[] }) => {
      if (!activeId) return null;
      return api<{ workflow: VideoWorkflow }>(`/sales/video-flow/workflows/${activeId}`, {
        method: 'PUT',
        body: {
          name: override?.name ?? wfName,
          aspectRatio: override?.aspectRatio ?? aspectRatio,
          nodes: override?.nodes ?? nodes,
          edges: override?.edges ?? edges,
          ...(override?.productIds ? { productIds: override.productIds } : {}),
        },
      });
    },
    onSuccess: () => {
      setDirty(false);
      void qc.invalidateQueries({ queryKey: ['video-flow', 'list'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const deleteWf = useMutation({
    mutationFn: (id: string) => api(`/sales/video-flow/workflows/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      setActiveId(null);
      await qc.invalidateQueries({ queryKey: ['video-flow', 'list'] });
      toast.success(t('Workflow deleted', 'បានលុប Workflow'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const runNode = useMutation({
    mutationFn: async (nodeId: string) => {
      if (!activeId) throw new Error('No active workflow');
      if (dirty) await saveWf.mutateAsync({});
      setRunningNodeId(nodeId);
      return api<{ workflow: VideoWorkflow; node: FlowNode }>(`/sales/video-flow/workflows/${activeId}/nodes/${nodeId}/run`, {
        method: 'POST',
      });
    },
    onSuccess: (r) => {
      setNodes(r.workflow.nodes);
      setEdges(r.workflow.edges);
      void qc.invalidateQueries({ queryKey: ['video-flow', 'list'] });
      toast.success(t(`Generated "${r.node.title}"`, `បានបង្កើត "${r.node.title}" រួចរាល់`));
      if ((r.node.type === 'VIDEO_GEN' || r.node.type === 'STITCH') && r.node.outputUrl) setJustMade(r.node.outputUrl);
    },
    onError: (e) => {
      toast.error(errorMessage(e));
      void qc.invalidateQueries({ queryKey: ['video-flow', 'list'] });
    },
    onSettled: () => setRunningNodeId(null),
  });

  const runAll = useMutation({
    mutationFn: async () => {
      if (!activeId) throw new Error('No active workflow');
      if (dirty) await saveWf.mutateAsync({});
      return api<{ workflow: VideoWorkflow; executed: string[] }>(`/sales/video-flow/workflows/${activeId}/run-all`, {
        method: 'POST',
      });
    },
    onSuccess: (r) => {
      setNodes(r.workflow.nodes);
      setEdges(r.workflow.edges);
      void qc.invalidateQueries({ queryKey: ['video-flow', 'list'] });
      toast.success(t(`Completed ${r.executed.length} workflow steps`, `បានដំណើរការ ${r.executed.length} ជំហានរួចរាល់`));
      if (r.workflow.finalVideoUrl) setJustMade(r.workflow.finalVideoUrl);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const savePhoto = useMutation({
    mutationFn: ({ nodeId, productId, as }: { nodeId: string; productId: string; as: 'MAIN' | 'GALLERY' }) =>
      api<{ product: { name: string }; as: 'MAIN' | 'GALLERY' }>(`/sales/video-flow/workflows/${activeId}/nodes/${nodeId}/save-product-photo`, {
        method: 'POST',
        body: { productId, as },
      }),
    onSuccess: (r) => {
      setPhotoNodeId(null);
      void qc.invalidateQueries({ queryKey: ['video-flow'] });
      void qc.invalidateQueries({ queryKey: ['commerce'] });
      toast.success(
        r.as === 'MAIN'
          ? t(`Saved as the main photo of ${r.product.name}`, `បានរក្សាទុកជារូបមេរបស់ ${r.product.name}`)
          : t(`Added to the photos of ${r.product.name}`, `បានបន្ថែមក្នុងរូបរបស់ ${r.product.name}`),
      );
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const uploadMedia = useMutation({
    mutationFn: async ({ file, nodeId }: { file: File; nodeId: string }) => {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/v1/sales/video-flow/upload', { method: 'POST', body: fd, credentials: 'include' });
      if (!res.ok) throw new Error(await res.text());
      const data = (await res.json()) as { url: string; mimeType: string };
      return { ...data, nodeId };
    },
    onSuccess: ({ url, mimeType, nodeId }) => {
      const next = nodes.map((n) => (n.id === nodeId ? { ...n, mediaUrl: url, mediaMime: mimeType, status: 'COMPLETED' as const } : n));
      setNodes(next);
      setDirty(true);
      void saveWf.mutateAsync({ nodes: next });
      toast.success(t('Media uploaded to node', 'បានផ្ទុករូបភាពចូល Node'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  // ───────────────────────── Canvas Interactions ─────────────────────────

  const addNode = (type: FlowNodeType) => {
    const id = `${type.toLowerCase()}-${Date.now().toString(36)}`;
    const count = nodes.filter((n) => n.type === type).length + 1;
    const baseX = type === 'MEDIA_SOURCE' ? 60 : type === 'IMAGE_GEN' ? 440 : type === 'VIDEO_GEN' ? 840 : 1220;
    const baseY = 60 + (count - 1) * 290;
    const node: FlowNode = {
      id,
      type,
      title:
        type === 'MEDIA_SOURCE'
          ? `Media Source ${count}`
          : type === 'IMAGE_GEN'
            ? `Generate Image ${count}`
            : type === 'VIDEO_GEN'
              ? `Generate Video ${count}`
              : `Final Stitch ${count}`,
      x: baseX,
      y: baseY,
      aspectRatio,
      ...(type === 'IMAGE_GEN' ? { model: 'gemini-nano-banana-2.1', prompt: '' } : {}),
      ...(type === 'VIDEO_GEN' ? { model: 'gemini-omni-1.2-flash', duration: 8, resolution: '720p', videoTask: 'auto', prompt: '' } : {}),
      status: 'IDLE',
    };
    setNodes((prev) => [...prev, node]);
    setSelectedNodeId(id);
    setDirty(true);
  };

  const removeNode = (id: string) => {
    setNodes((prev) => prev.filter((n) => n.id !== id));
    setEdges((prev) => prev.filter((e) => e.source !== id && e.target !== id));
    if (selectedNodeId === id) setSelectedNodeId(null);
    setDirty(true);
  };

  const updateNode = (id: string, patch: Partial<FlowNode>) => {
    setNodes((prev) => prev.map((n) => (n.id === id ? { ...n, ...patch } : n)));
    setDirty(true);
  };

  const handlePortClick = (nodeId: string, port: 'in' | 'out') => {
    if (port === 'out') {
      setConnectingFrom(connectingFrom === nodeId ? null : nodeId);
      return;
    }
    if (connectingFrom && connectingFrom !== nodeId) {
      const exists = edges.some((e) => e.source === connectingFrom && e.target === nodeId);
      if (!exists) {
        const targetNode = nodes.find((n) => n.id === nodeId);
        const existingIn = edges.filter((e) => e.target === nodeId).length;
        const role: FlowEdge['role'] =
          targetNode?.type === 'STITCH'
            ? 'clip'
            : targetNode?.type === 'VIDEO_GEN' && targetNode.videoTask === 'image_to_video'
              ? existingIn === 0
                ? 'first_frame'
                : 'last_frame'
              : 'ref';
        setEdges((prev) => [...prev, { id: `e-${Date.now().toString(36)}`, source: connectingFrom, target: nodeId, role }]);
        setDirty(true);
      }
      setConnectingFrom(null);
    }
  };

  const onCanvasMouseMove = (e: React.MouseEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.kind === 'pan') {
      setPan({ x: drag.origX + (e.clientX - drag.startX), y: drag.origY + (e.clientY - drag.startY) });
    } else {
      const dx = (e.clientX - drag.startX) / zoom;
      const dy = (e.clientY - drag.startY) / zoom;
      setNodes((prev) => prev.map((n) => (n.id === drag.id ? { ...n, x: Math.round(drag.origX + dx), y: Math.round(drag.origY + dy) } : n)));
      setDirty(true);
    }
  };

  const onCanvasMouseUp = () => {
    dragRef.current = null;
  };

  const selectedNode = nodes.find((n) => n.id === selectedNodeId) ?? null;
  const linkedProducts = activeWf?.products ?? [];
  const latestVideo =
    nodes.find((n) => n.type === 'STITCH' && n.outputUrl)?.outputUrl ??
    [...nodes].reverse().find((n) => n.type === 'VIDEO_GEN' && n.outputUrl)?.outputUrl ??
    activeWf?.finalVideoUrl ??
    null;
  const posts = activeWf?.posts ?? [];
  const photoNode = nodes.find((n) => n.id === photoNodeId) ?? null;
  /** The stock product whose photo feeds this node (directly or through earlier nodes), to suggest first. */
  const upstreamProductId = (nodeId: string): string | null => {
    const seen = new Set<string>();
    const walk = (id: string): string | null => {
      if (seen.has(id)) return null;
      seen.add(id);
      for (const ed of edges.filter((x) => x.target === id)) {
        const src = byId.get(ed.source);
        if (src?.productId) return src.productId;
        const deeper = src ? walk(src.id) : null;
        if (deeper) return deeper;
      }
      return null;
    };
    return walk(nodeId);
  };
  const openWizard = (key: string | null) => {
    setWizardKey(key);
    setTemplateModal(true);
  };
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  return (
    <UserShell breadcrumb={t('AI Video Flow Studio', 'AI Video Flow Studio')}>
      <div className="shell-full-bleed flex h-[calc(100vh-64px)] flex-col bg-[#0b1120] text-slate-100 md:h-[calc(100vh-120px)]">
        {/* Hidden file uploader */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,video/mp4"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f && uploadTargetNodeId.current) {
              uploadMedia.mutate({ file: f, nodeId: uploadTargetNodeId.current });
            }
            e.target.value = '';
          }}
        />

        {/* TOP BAR (Modeled after AI FLOW Studio) */}
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[#0f172a] px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 to-teal-600 text-white shadow-sm">
                <Icon name="movie_filter" className="text-[19px]" />
              </div>
              <div>
                <div className="text-sm font-extrabold tracking-wide text-white">NEXORA AI FLOW</div>
                <div className="text-[10px] font-semibold text-emerald-400">Gemini Nano Banana 2.1 · Omni 1.2 Flash</div>
              </div>
            </div>

            <div className="h-6 w-px bg-slate-800" />

            {/* Workflow Selector */}
            <select
              value={activeId ?? ''}
              onChange={(e) => setActiveId(e.target.value)}
              className="h-8 rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-xs font-bold text-slate-100 focus:border-emerald-500 focus:outline-none"
            >
              {workflows.length === 0 && <option value="">{t('No workflow yet', 'មិនទាន់មាន Workflow')}</option>}
              {workflows.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => openWizard(null)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 text-xs font-bold text-emerald-300 hover:bg-emerald-500/25"
            >
              <Icon name="add_circle" className="text-[15px]" /> {t('New / Templates', 'គំរូថ្មី')}
            </button>

            {activeId && (
              <select
                value={aspectRatio}
                onChange={(e) => {
                  setAspectRatio(e.target.value as '9:16' | '16:9' | '1:1');
                  setDirty(true);
                }}
                className="h-8 rounded-lg border border-slate-700 bg-slate-900 px-2 text-xs font-bold text-slate-200"
              >
                <option value="9:16">9:16 Vertical (TikTok / Reels)</option>
                <option value="16:9">16:9 Landscape (YouTube / Ad)</option>
                <option value="1:1">1:1 Square</option>
              </select>
            )}

            {activeId && (
              <div className="flex items-center gap-1.5">
                {linkedProducts.slice(0, 3).map((p) => (
                  <span key={p.id} title={`${p.name} · ${stockLabel(p, km)}`} className="flex h-8 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 pl-1 pr-2 text-[11px] font-semibold text-slate-200">
                    {p.imageUrl ? <img src={p.imageUrl} alt="" className="h-6 w-6 rounded object-cover" /> : <Icon name="inventory_2" className="text-[16px] text-slate-500" />}
                    <span className="max-w-[110px] truncate">{p.name}</span>
                  </span>
                ))}
                <button
                  type="button"
                  onClick={() => setLinkPicker(true)}
                  title={t('Link this video to stock products (captions and order link)', 'ភ្ជាប់វីដេអូនេះទៅទំនិញក្នុងស្តុក')}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-dashed border-slate-600 px-2.5 text-[11px] font-bold text-slate-300 hover:border-sky-400 hover:text-sky-300"
                >
                  <Icon name="link" className="text-[15px]" /> {linkedProducts.length ? t('Products', 'ទំនិញ') : t('Link product', 'ភ្ជាប់ទំនិញ')}
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span
              className={cx(
                'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold',
                statusQ.data?.geminiConfigured ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30' : 'bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30',
              )}
            >
              <span className={cx('h-2 w-2 rounded-full', statusQ.data?.geminiConfigured ? 'bg-emerald-400' : 'bg-amber-400')} />
              {statusQ.data?.geminiConfigured ? 'Gemini API Ready' : 'Set GEMINI_API_KEY in .env'}
            </span>

            {activeId && (
              <>
                {posts.length > 0 && (
                  <span className="flex items-center gap-1 text-[11px] font-semibold text-slate-400" title={posts.map((p) => `${p.socialAccount.pageName}: ${p.status}`).join('\n')}>
                    {[...new Set(posts.map((p) => p.socialAccount.platform))].map((pl) => (
                      <PlatformBadge key={pl} platform={pl} small />
                    ))}
                    {t(`${posts.length} posts`, `${posts.length} ការបង្ហោះ`)}
                  </span>
                )}
                <button
                  type="button"
                  disabled={!latestVideo}
                  onClick={() => latestVideo && setPostOpen(latestVideo)}
                  title={latestVideo ? '' : t('Generate a video first', 'បង្កើតវីដេអូជាមុនសិន')}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 text-xs font-extrabold text-white hover:bg-indigo-500 disabled:opacity-40"
                >
                  <Icon name="share" className="text-[15px]" /> {t('Post to social', 'បង្ហោះទៅបណ្តាញសង្គម')}
                </button>
                <button
                  type="button"
                  disabled={!dirty || saveWf.isPending}
                  onClick={() => saveWf.mutate({})}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 text-xs font-bold text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                >
                  <Icon name="save" className="text-[15px]" /> {dirty ? t('Save*', 'រក្សាទុក*') : t('Saved', 'បានរក្សាទុក')}
                </button>
                <button
                  type="button"
                  disabled={runAll.isPending || runningNodeId !== null}
                  onClick={() => runAll.mutate()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-gradient-to-r from-emerald-500 to-teal-500 px-4 text-xs font-extrabold text-slate-950 shadow-sm hover:from-emerald-400 hover:to-teal-400 disabled:opacity-50"
                >
                  <Icon name="play_arrow" className="text-[17px]" /> {runAll.isPending ? t('Running Flow…', 'កំពុងដំណើរការ…') : t('Run All', 'ដំណើរការទាំងអស់')}
                </button>
                <button
                  type="button"
                  title={t('Delete workflow', 'លុប Workflow')}
                  onClick={() => deleteWf.mutate(activeId)}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-800 text-slate-400 hover:border-rose-500/50 hover:text-rose-400"
                >
                  <Icon name="delete" className="text-[16px]" />
                </button>
              </>
            )}
          </div>
        </header>

        {/* MAIN WORKSPACE */}
        <div className="relative flex flex-1 overflow-hidden">
          {/* LEFT FLOATING TOOL DOCK */}
          <aside className="z-20 flex w-14 flex-col items-center gap-2 border-r border-slate-800 bg-[#0f172a]/95 py-3">
            {[
              ['MEDIA_SOURCE', 'photo_library', 'Add Media Source (Upload or Product)', 'text-sky-400 hover:bg-sky-500/20'],
              ['IMAGE_GEN', 'auto_awesome', 'Add Generate Image Node (Nano Banana 2.1)', 'text-rose-400 hover:bg-rose-500/20'],
              ['VIDEO_GEN', 'movie_creation', 'Add Generate Video Node (Omni 1.2 Flash)', 'text-amber-400 hover:bg-amber-500/20'],
              ['STITCH', 'video_library', 'Add Final FFmpeg Reel Stitcher', 'text-emerald-400 hover:bg-emerald-500/20'],
            ].map(([type, icon, title, cls]) => (
              <button
                key={type}
                type="button"
                disabled={!activeId}
                title={title}
                onClick={() => addNode(type as FlowNodeType)}
                className={cx('flex h-10 w-10 items-center justify-center rounded-xl transition disabled:opacity-40', cls)}
              >
                <Icon name={icon} className="text-[21px]" />
              </button>
            ))}

            <div className="my-2 h-px w-8 bg-slate-800" />

            <button type="button" title="Zoom In" onClick={() => setZoom((z) => Math.min(1.4, +(z + 0.1).toFixed(2)))} className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white">
              <Icon name="zoom_in" className="text-[19px]" />
            </button>
            <span className="text-[10px] font-bold text-slate-400">{Math.round(zoom * 100)}%</span>
            <button type="button" title="Zoom Out" onClick={() => setZoom((z) => Math.max(0.4, +(z - 0.1).toFixed(2)))} className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white">
              <Icon name="zoom_out" className="text-[19px]" />
            </button>
            <button
              type="button"
              title="Reset View"
              onClick={() => {
                setZoom(0.82);
                setPan({ x: 30, y: 20 });
              }}
              className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <Icon name="center_focus_strong" className="text-[19px]" />
            </button>
          </aside>

          {/* INFINITE NODE CANVAS */}
          <div
            className="relative flex-1 cursor-grab overflow-hidden active:cursor-grabbing"
            style={{
              backgroundImage: 'radial-gradient(rgba(148,163,184,0.16) 1px, transparent 1px)',
              backgroundSize: `${24 * zoom}px ${24 * zoom}px`,
              backgroundPosition: `${pan.x}px ${pan.y}px`,
            }}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) {
                setConnectingFrom(null);
                dragRef.current = { kind: 'pan', startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y };
              }
            }}
            onMouseMove={onCanvasMouseMove}
            onMouseUp={onCanvasMouseUp}
            onMouseLeave={onCanvasMouseUp}
          >
            {workflowsQ.isLoading ? (
              <div className="p-8">
                <Skeleton className="h-64 rounded-2xl bg-slate-800" />
              </div>
            ) : !activeId ? (
              /* Empty State with 1-Click Templates */
              <div className="flex h-full flex-col items-center justify-center gap-6 p-8 text-center">
                <div className="max-w-lg">
                  <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 text-white shadow-lg">
                    <Icon name="movie_filter" className="text-[30px]" />
                  </div>
                  <h1 className="text-2xl font-extrabold text-white">{t('AutoBooks AI Video Flow Studio', 'AutoBooks AI Video Flow Studio')}</h1>
                  <p className="mt-1.5 text-sm text-slate-400">
                    {t(
                      'Node-based AI video editing powered by Gemini Nano Banana 2.1, Gemini Omni 1.2 Flash & FFmpeg. Pick a ready-made template to start in 1 click.',
                      'កម្មវិធីកាត់តវីដេអូ AI តាម Node ដោយប្រើ Gemini Nano Banana 2.1, Omni 1.2 Flash និង FFmpeg។ ជ្រើសគំរូដើម្បីចាប់ផ្តើមភ្លាម។',
                    )}
                  </p>
                </div>
                <div className="grid max-w-5xl gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {(statusQ.data?.templates ?? []).map((tpl) => (
                    <button
                      key={tpl.key}
                      type="button"
                      onClick={() => openWizard(tpl.key)}
                      className="flex flex-col items-start gap-2 rounded-2xl border border-slate-700 bg-slate-900/90 p-4 text-left transition hover:border-emerald-400 hover:bg-slate-800"
                    >
                      <span className="flex w-full items-center justify-between">
                        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-300">
                          <Icon name={tpl.icon} className="text-[20px]" />
                        </span>
                        <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-bold text-slate-300">{tpl.aspectRatio}</span>
                      </span>
                      <div className="text-sm font-extrabold text-white">{km ? tpl.nameKm : tpl.name}</div>
                      <p className="line-clamp-3 text-xs leading-relaxed text-slate-400">{km ? tpl.descriptionKm : tpl.description}</p>
                      <span className="mt-auto flex w-full items-center justify-between pt-1">
                        <span className="flex gap-1">
                          {tpl.platforms.map((pl) => (
                            <PlatformBadge key={pl} platform={pl} small />
                          ))}
                        </span>
                        <span className="text-xs font-bold text-emerald-400">{t('Use →', 'ប្រើ →')}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div
                className="absolute inset-0 origin-top-left"
                style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
              >
                {/* SVG BEZIER WIRES */}
                <svg className="pointer-events-none absolute inset-0 overflow-visible" width="1" height="1">
                  {edges.map((edge) => {
                    const s = byId.get(edge.source);
                    const tgt = byId.get(edge.target);
                    if (!s || !tgt) return null;
                    const x1 = s.x + NODE_WIDTH;
                    const y1 = s.y + NODE_PORT_Y;
                    const x2 = tgt.x;
                    const y2 = tgt.y + NODE_PORT_Y;
                    const dx = Math.max(80, Math.abs(x2 - x1) * 0.5);
                    const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
                    const midX = (x1 + x2) / 2;
                    const midY = (y1 + y2) / 2;
                    return (
                      <g key={edge.id}>
                        <path d={d} fill="none" stroke="#10b981" strokeWidth="2.5" strokeOpacity="0.85" />
                        <circle
                          cx={midX}
                          cy={midY}
                          r="9"
                          className="pointer-events-auto cursor-pointer fill-slate-900 stroke-emerald-500/70 hover:fill-rose-600 hover:stroke-rose-400"
                          strokeWidth="1.5"
                          onClick={() => {
                            setEdges((prev) => prev.filter((x) => x.id !== edge.id));
                            setDirty(true);
                          }}
                        />
                        <text x={midX} y={midY + 3.5} textAnchor="middle" className="pointer-events-none fill-slate-300 text-[10px] font-bold">
                          ×
                        </text>
                      </g>
                    );
                  })}
                </svg>

                {/* DRAGGABLE NODES */}
                {nodes.map((node) => {
                  const st = NODE_STYLE[node.type];
                  const selected = node.id === selectedNodeId;
                  const isRunning = runningNodeId === node.id || node.status === 'RUNNING';
                  const previewUrl = node.type === 'MEDIA_SOURCE' ? node.mediaUrl : node.outputUrl;
                  const isVideoPreview =
                    node.type === 'VIDEO_GEN' || node.type === 'STITCH' || (previewUrl ?? '').toLowerCase().endsWith('.mp4') || (node.mediaMime ?? '').startsWith('video/');

                  return (
                    <div
                      key={node.id}
                      style={{ left: node.x, top: node.y, width: NODE_WIDTH }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedNodeId(node.id);
                      }}
                      className={cx(
                        'absolute select-none rounded-2xl border bg-[#111827] shadow-xl transition-shadow',
                        selected ? 'border-emerald-400 ring-2 ring-emerald-500/30' : st.border,
                      )}
                    >
                      {/* Input Port (Left) */}
                      {node.type !== 'MEDIA_SOURCE' && (
                        <button
                          type="button"
                          title={connectingFrom ? 'Click to connect here' : 'Input Port'}
                          onClick={(e) => {
                            e.stopPropagation();
                            handlePortClick(node.id, 'in');
                          }}
                          style={{ top: NODE_PORT_Y - 8 }}
                          className={cx(
                            'absolute -left-2.5 z-10 h-4 w-4 rounded-full border-2 border-slate-900 transition',
                            connectingFrom ? 'scale-125 animate-pulse bg-emerald-400' : 'bg-slate-400 hover:bg-emerald-400',
                          )}
                        />
                      )}

                      {/* Output Port (Right) */}
                      {node.type !== 'STITCH' && (
                        <button
                          type="button"
                          title="Click to connect output to another node"
                          onClick={(e) => {
                            e.stopPropagation();
                            handlePortClick(node.id, 'out');
                          }}
                          style={{ top: NODE_PORT_Y - 8 }}
                          className={cx(
                            'absolute -right-2.5 z-10 h-4 w-4 rounded-full border-2 border-slate-900 transition',
                            connectingFrom === node.id ? 'scale-125 bg-emerald-400 ring-4 ring-emerald-400/30' : 'bg-emerald-500 hover:scale-110',
                          )}
                        />
                      )}

                      {/* Node Header (Drag Handle) */}
                      <div
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          setSelectedNodeId(node.id);
                          dragRef.current = { kind: 'node', id: node.id, startX: e.clientX, startY: e.clientY, origX: node.x, origY: node.y };
                        }}
                        className="flex cursor-move items-center justify-between gap-2 rounded-t-2xl border-b border-slate-800 bg-slate-900/90 px-3 py-2"
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          <Icon name={st.icon} className={cx('text-[16px]', st.header)} />
                          <span className="truncate text-xs font-bold text-slate-100">{node.title}</span>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            removeNode(node.id);
                          }}
                          className="text-slate-500 hover:text-rose-400"
                        >
                          <Icon name="close" className="text-[14px]" />
                        </button>
                      </div>

                      {/* Node Body */}
                      <div className="flex flex-col gap-2.5 p-3">
                        {/* Media Preview Box */}
                        <div className="relative flex h-44 items-center justify-center overflow-hidden rounded-xl border border-slate-800 bg-slate-950">
                          {isRunning ? (
                            <div className="flex flex-col items-center gap-2 text-xs font-semibold text-emerald-400">
                              <span className="h-6 w-6 animate-spin rounded-full border-2 border-emerald-400 border-t-transparent" />
                              {t('Generating with Gemini…', 'កំពុងបង្កើតជាមួយ Gemini…')}
                            </div>
                          ) : previewUrl ? (
                            isVideoPreview ? (
                              <video src={previewUrl} controls loop className="h-full w-full object-contain" />
                            ) : (
                              <img
                                src={previewUrl}
                                alt={node.title}
                                onClick={() => setLightbox({ url: previewUrl, type: 'image', title: node.title })}
                                className="h-full w-full cursor-zoom-in object-cover"
                              />
                            )
                          ) : (
                            <div className="flex flex-col items-center gap-1 text-center text-[11px] text-slate-500 px-3">
                              <Icon name={st.icon} className="text-[28px] opacity-40" />
                              <span>
                                {node.type === 'MEDIA_SOURCE'
                                  ? t('Upload photo or pick a product', 'ផ្ទុករូបភាព ឬជ្រើសផលិតផល')
                                  : node.type === 'STITCH'
                                    ? t('Connect video clips & stitch', 'ភ្ជាប់វីដេអូដើម្បីផ្គុំ')
                                    : t('Ready to generate', 'រួចរាល់សម្រាប់បង្កើត')}
                              </span>
                            </div>
                          )}

                          {previewUrl && (
                            <button
                              type="button"
                              onClick={() => setLightbox({ url: previewUrl, type: isVideoPreview ? 'video' : 'image', title: node.title })}
                              className="absolute right-2 top-2 rounded-lg bg-slate-900/80 p-1 text-white hover:bg-slate-800"
                              title="Expand preview"
                            >
                              <Icon name="open_in_full" className="text-[14px]" />
                            </button>
                          )}
                        </div>

                        {/* Prompt preview / status */}
                        {node.prompt && <p className="line-clamp-2 text-[11px] leading-relaxed text-slate-400">{node.prompt}</p>}
                        {node.error && <p className="rounded-lg bg-rose-950/70 p-2 text-[11px] text-rose-300">{node.error}</p>}

                        {/* Node Action Buttons */}
                        {node.type === 'MEDIA_SOURCE' ? (
                          <div className="grid grid-cols-2 gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                uploadTargetNodeId.current = node.id;
                                fileInputRef.current?.click();
                              }}
                              className="inline-flex h-8 items-center justify-center gap-1 rounded-xl bg-sky-600 px-2 text-[11px] font-bold text-white hover:bg-sky-500"
                            >
                              <Icon name="upload" className="text-[14px]" /> {t('Upload', 'ផ្ទុកឡើង')}
                            </button>
                            <button
                              type="button"
                              onClick={() => setCatalogPickerNodeId(node.id)}
                              className="inline-flex h-8 items-center justify-center gap-1 rounded-xl border border-slate-700 bg-slate-800 px-2 text-[11px] font-bold text-slate-200 hover:bg-slate-700"
                            >
                              <Icon name="inventory_2" className="text-[14px]" /> {t('Product', 'ផលិតផល')}
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isRunning || runAll.isPending}
                              onClick={() => runNode.mutate(node.id)}
                              className={cx('inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-extrabold shadow-sm transition disabled:opacity-50', st.btnClass)}
                            >
                              <Icon name={isRunning ? 'hourglass_top' : 'play_arrow'} className="text-[16px]" />
                              {isRunning ? t('Generating…', 'កំពុងបង្កើត…') : st.btnLabel}
                            </button>
                            {previewUrl && (
                              <a
                                href={previewUrl}
                                download
                                className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700"
                                title="Download output"
                              >
                                <Icon name="download" className="text-[15px]" />
                              </a>
                            )}
                            {previewUrl && node.type === 'IMAGE_GEN' && (
                              <button
                                type="button"
                                onClick={() => setPhotoNodeId(node.id)}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-700 bg-slate-800 text-sky-300 hover:bg-slate-700"
                                title={t('Save as product photo', 'រក្សាទុកជារូបទំនិញ')}
                              >
                                <Icon name="add_photo_alternate" className="text-[16px]" />
                              </button>
                            )}
                            {previewUrl && (node.type === 'VIDEO_GEN' || node.type === 'STITCH') && (
                              <button
                                type="button"
                                onClick={() => setPostOpen(previewUrl)}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-600 text-white hover:bg-indigo-500"
                                title={t('Post this video to social media', 'បង្ហោះវីដេអូនេះ')}
                              >
                                <Icon name="share" className="text-[15px]" />
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* The video is ready: post it */}
            {justMade && !connectingFrom && (
              <div className="absolute bottom-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-3 rounded-2xl bg-white px-4 py-2.5 text-slate-900 shadow-2xl ring-1 ring-slate-200">
                <Icon name="check_circle" className="text-[22px] text-emerald-500" />
                <span className="text-sm font-bold">{t('Your video is ready', 'វីដេអូរបស់អ្នករួចរាល់')}</span>
                <button
                  type="button"
                  onClick={() => {
                    setPostOpen(justMade);
                    setJustMade(null);
                  }}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-indigo-600 px-4 text-xs font-extrabold text-white hover:bg-indigo-500"
                >
                  <Icon name="share" className="text-[16px]" /> {t('Post to Facebook · TikTok · Telegram', 'បង្ហោះទៅ Facebook · TikTok · Telegram')}
                </button>
                <button type="button" onClick={() => setJustMade(null)} className="text-slate-400 hover:text-slate-700" title={t('Later', 'ពេលក្រោយ')}>
                  <Icon name="close" className="text-[18px]" />
                </button>
              </div>
            )}

            {/* Wiring helper banner */}
            {connectingFrom && (
              <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-emerald-500 px-4 py-1.5 text-xs font-extrabold text-slate-950 shadow-lg">
                {t('Click any green Input Port (●) on the left of a target node to connect', 'ចុចលើចំណុចបញ្ចូល (●) ខាងឆ្វេងនៃ Node គោលដៅដើម្បីភ្ជាប់')}
              </div>
            )}
          </div>

          {/* RIGHT NODE INSPECTOR */}
          {selectedNode && (
            <aside className="z-20 flex w-80 flex-col gap-3.5 overflow-y-auto border-l border-slate-800 bg-[#0f172a] p-4">
              <div className="flex items-center justify-between">
                <span className={cx('rounded-full px-2.5 py-0.5 text-[10px] font-extrabold', NODE_STYLE[selectedNode.type].badge)}>{selectedNode.type}</span>
                <button type="button" onClick={() => setSelectedNodeId(null)} className="text-slate-400 hover:text-white">
                  <Icon name="close" className="text-[18px]" />
                </button>
              </div>

              <label className="flex flex-col gap-1 text-xs font-bold text-slate-300">
                {t('Node Title', 'ឈ្មោះ Node')}
                <input
                  value={selectedNode.title}
                  onChange={(e) => updateNode(selectedNode.id, { title: e.target.value })}
                  className="h-9 rounded-xl border border-slate-700 bg-slate-900 px-3 text-xs text-white focus:border-emerald-500 focus:outline-none"
                />
              </label>

              {(selectedNode.type === 'IMAGE_GEN' || selectedNode.type === 'VIDEO_GEN') && (
                <>
                  <label className="flex flex-col gap-1 text-xs font-bold text-slate-300">
                    {t('Gemini Model', 'ម៉ូដែល Gemini')}
                    <select
                      value={selectedNode.model || (selectedNode.type === 'IMAGE_GEN' ? 'gemini-nano-banana-2.1' : 'gemini-omni-1.2-flash')}
                      onChange={(e) => updateNode(selectedNode.id, { model: e.target.value })}
                      className="h-9 rounded-xl border border-slate-700 bg-slate-900 px-2.5 text-xs text-white"
                    >
                      {(selectedNode.type === 'IMAGE_GEN' ? statusQ.data?.imageModels ?? [] : statusQ.data?.videoModels ?? []).map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="flex flex-col gap-1 text-xs font-bold text-slate-300">
                    {t('Prompt', 'ពាក្យបញ្ជា (Prompt)')}
                    <textarea
                      rows={6}
                      value={selectedNode.prompt ?? ''}
                      onChange={(e) => updateNode(selectedNode.id, { prompt: e.target.value })}
                      placeholder={t('Describe the shot, product placement, lighting, camera motion or ASMR sounds…', 'ពិពណ៌នាអំពីឈុតឆាក ផលិតផល ពន្លឺ ចលនាកាមេរ៉ា ឬសំឡេង ASMR…')}
                      className="rounded-xl border border-slate-700 bg-slate-900 p-2.5 text-xs leading-relaxed text-white focus:border-emerald-500 focus:outline-none"
                    />
                  </label>

                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex flex-col gap-1 text-xs font-bold text-slate-300">
                      {t('Aspect Ratio', 'សមាមាត្រ')}
                      <select
                        value={selectedNode.aspectRatio || aspectRatio}
                        onChange={(e) => updateNode(selectedNode.id, { aspectRatio: e.target.value as '9:16' | '16:9' | '1:1' })}
                        className="h-9 rounded-xl border border-slate-700 bg-slate-900 px-2 text-xs text-white"
                      >
                        <option value="9:16">9:16</option>
                        <option value="16:9">16:9</option>
                        <option value="1:1">1:1</option>
                      </select>
                    </label>
                    {selectedNode.type === 'VIDEO_GEN' && (
                      <label className="flex flex-col gap-1 text-xs font-bold text-slate-300">
                        {t('Duration (s)', 'រយៈពេល (វិនាទី)')}
                        <input
                          type="number"
                          min={3}
                          max={15}
                          value={selectedNode.duration ?? 8}
                          onChange={(e) => updateNode(selectedNode.id, { duration: Number(e.target.value) })}
                          className="h-9 rounded-xl border border-slate-700 bg-slate-900 px-2.5 text-xs text-white"
                        />
                      </label>
                    )}
                  </div>

                  {selectedNode.type === 'VIDEO_GEN' && (
                    <div className="grid grid-cols-2 gap-2">
                      <label className="flex flex-col gap-1 text-xs font-bold text-slate-300">
                        {t('Resolution', 'គុណភាព')}
                        <select
                          value={selectedNode.resolution || '720p'}
                          onChange={(e) => updateNode(selectedNode.id, { resolution: e.target.value as '360p' | '720p' | '1080p' })}
                          className="h-9 rounded-xl border border-slate-700 bg-slate-900 px-2 text-xs text-white"
                        >
                          <option value="360p">360p (Fast)</option>
                          <option value="720p">720p (Default)</option>
                          <option value="1080p">1080p (HD)</option>
                        </select>
                      </label>
                      <label className="flex flex-col gap-1 text-xs font-bold text-slate-300">
                        {t('Video Mode', 'របៀបវីដេអូ')}
                        <select
                          value={selectedNode.videoTask || 'auto'}
                          onChange={(e) => updateNode(selectedNode.id, { videoTask: e.target.value as FlowNode['videoTask'] })}
                          className="h-9 rounded-xl border border-slate-700 bg-slate-900 px-2 text-xs text-white"
                        >
                          <option value="auto">Auto</option>
                          <option value="image_to_video">First / Last Frame</option>
                          <option value="reference_to_video">Reference / Storyboard</option>
                          <option value="text_to_video">Text to Video</option>
                        </select>
                      </label>
                    </div>
                  )}
                </>
              )}

              {/* Connected Inputs */}
              <div className="border-t border-slate-800 pt-3">
                <div className="mb-1.5 text-[11px] font-bold uppercase text-slate-400">
                  {t('Connected Inputs', 'ការភ្ជាប់បញ្ចូល')} ({edges.filter((e) => e.target === selectedNode.id).length})
                </div>
                <ul className="space-y-1 text-xs">
                  {edges
                    .filter((e) => e.target === selectedNode.id)
                    .map((e) => {
                      const src = byId.get(e.source);
                      return (
                        <li key={e.id} className="flex items-center justify-between rounded-lg bg-slate-900 px-2.5 py-1.5 text-slate-300">
                          <span className="truncate">{src?.title ?? e.source}</span>
                          <button
                            type="button"
                            onClick={() => {
                              setEdges((prev) => prev.filter((x) => x.id !== e.id));
                              setDirty(true);
                            }}
                            className="text-slate-500 hover:text-rose-400"
                          >
                            ×
                          </button>
                        </li>
                      );
                    })}
                </ul>
              </div>
            </aside>
          )}
        </div>
      </div>

      {/* Template → stock products → workflow */}
      <TemplateWizard
        open={templateModal}
        onClose={() => setTemplateModal(false)}
        templates={statusQ.data?.templates ?? []}
        initialKey={wizardKey}
        creating={createWf.isPending}
        onCreate={(templateKey, productIds) => createWf.mutate({ templateKey, productIds })}
      />

      {/* Link the whole video to stock products */}
      <ProductPicker
        open={linkPicker}
        onClose={() => setLinkPicker(false)}
        title={t('Products this video promotes', 'ទំនិញដែលវីដេអូនេះផ្សព្វផ្សាយ')}
        max={5}
        initial={linkedProducts}
        onDone={(picked) => {
          setLinkPicker(false);
          void saveWf.mutateAsync({ productIds: picked.map((p) => p.id) }).then(() => toast.success(t('Products linked', 'បានភ្ជាប់ទំនិញ')));
        }}
      />

      {/* Put one stock product into a media node */}
      <ProductPicker
        open={Boolean(catalogPickerNodeId)}
        onClose={() => setCatalogPickerNodeId(null)}
        title={t('Pick a product from stock', 'ជ្រើសទំនិញពីស្តុក')}
        max={1}
        onDone={([p]) => {
          if (!catalogPickerNodeId || !p) return;
          const next = nodes.map((n) =>
            n.id === catalogPickerNodeId
              ? {
                  ...n,
                  title: p.name,
                  productId: p.id,
                  ...(p.imageUrl ? { mediaUrl: p.imageUrl, mediaMime: /\.png$/i.test(p.imageUrl) ? 'image/png' : 'image/jpeg', status: 'COMPLETED' as const } : {}),
                }
              : n,
          );
          setNodes(next);
          setDirty(true);
          const ids = activeWf?.productIds ?? [];
          void saveWf.mutateAsync({ nodes: next, ...(ids.includes(p.id) ? {} : { productIds: [...ids, p.id].slice(0, 5) }) });
          setCatalogPickerNodeId(null);
          toast.success(
            p.imageUrl
              ? t(`Loaded ${p.name} into node`, `បានបញ្ចូល ${p.name}`)
              : t(`${p.name} has no photo yet: upload one in this node`, `${p.name} មិនទាន់មានរូប៖ សូមផ្ទុករូបក្នុង Node នេះ`),
          );
        }}
      />

      <SavePhotoModal
        open={Boolean(photoNode)}
        onClose={() => setPhotoNodeId(null)}
        imageUrl={photoNode?.outputUrl ?? null}
        candidates={linkedProducts}
        defaultProductId={photoNode ? upstreamProductId(photoNode.id) : null}
        saving={savePhoto.isPending}
        onSave={(p, as) => photoNode && savePhoto.mutate({ nodeId: photoNode.id, productId: p.id, as })}
      />

      <PostVideoModal
        open={Boolean(postOpen)}
        onClose={() => setPostOpen(null)}
        videoUrl={postOpen}
        products={linkedProducts}
        campaignName={wfName}
      />

      {/* Fullscreen Lightbox */}
      <Modal open={Boolean(lightbox)} onClose={() => setLightbox(null)} title={lightbox?.title ?? 'Preview'}>
        {lightbox && (
          <div className="flex flex-col items-center gap-3">
            {lightbox.type === 'video' ? (
              <video src={lightbox.url} controls autoPlay loop className="max-h-[70vh] w-full rounded-xl bg-black" />
            ) : (
              <img src={lightbox.url} alt={lightbox.title} className="max-h-[70vh] rounded-xl object-contain" />
            )}
            <div className="flex w-full justify-end gap-2">
              <a href={lightbox.url} download className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-indigo-600 px-4 text-xs font-bold text-white hover:bg-indigo-700">
                <Icon name="download" className="text-[16px]" /> {t('Download', 'ទាញយក')}
              </a>
              <Button variant="secondary" size="sm" onClick={() => setLightbox(null)}>
                {t('Close', 'បិទ')}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </UserShell>
  );
}
