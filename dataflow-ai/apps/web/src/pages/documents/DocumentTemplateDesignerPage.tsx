import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { ErrorState, Icon, PageLoader } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { toast } from '@/stores';
import { DocumentPreviewPaper, DocumentStylePicker, useDocumentReportStyle, type DocBlock, type DocLayout } from './DocumentPreviewPaper';

/** Resize an uploaded logo/stamp image to crisp PNG/JPEG data URL (max 420px) so it works offline & in PDF export. */
async function readResizedImageDataUrl(file: File, maxDim = 420): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Invalid image file'));
      el.src = url;
    });
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const c = document.createElement('canvas');
    c.width = Math.max(32, Math.round(img.naturalWidth * scale));
    c.height = Math.max(32, Math.round(img.naturalHeight * scale));
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    ctx.drawImage(img, 0, 0, c.width, c.height);
    // Preserve PNG transparency for logos/stamps
    const mime = file.type === 'image/jpeg' || file.type === 'image/jpg' ? 'image/jpeg' : 'image/png';
    return c.toDataURL(mime, 0.9);
  } finally {
    URL.revokeObjectURL(url);
  }
}

const BLOCK_PALETTE: { type: DocBlock['type']; label: string; icon: string; factory: () => DocBlock }[] = [
  { type: 'HEADER', label: 'Header Banner', icon: 'title', factory: () => ({ id: `b_${Date.now()}`, type: 'HEADER', title: 'DOCUMENT TITLE', content: '{{company.name}} · {{company.phone}} · {{company.address}}', align: 'left', showLogo: true, logoPosition: 'left', logoSize: 48 }) },
  { type: 'IMAGE', label: 'Logo / Image', icon: 'add_photo_alternate', factory: () => ({ id: `b_${Date.now()}`, type: 'IMAGE', title: 'Company Logo / Stamp', align: 'left', logoSize: 64 }) },
  { type: 'TEXT', label: 'Text / Note', icon: 'notes', factory: () => ({ id: `b_${Date.now()}`, type: 'TEXT', content: 'Enter text or {{customer.name}} here…', align: 'left' }) },
  {
    type: 'KEY_VALUE_GRID',
    label: 'Metadata Grid',
    icon: 'grid_view',
    factory: () => ({
      id: `b_${Date.now()}`,
      type: 'KEY_VALUE_GRID',
      title: 'Details',
      fields: [
        { label: 'Number', value: '{{invoice.number}}' },
        { label: 'Date', value: '{{invoice.date}}' },
      ],
    }),
  },
  {
    type: 'ITEMS_TABLE',
    label: 'Repeating Table',
    icon: 'table_chart',
    factory: () => ({
      id: `b_${Date.now()}`,
      type: 'ITEMS_TABLE',
      title: 'Line Items',
      columns: [
        { key: 'name', label: 'Description', align: 'left' },
        { key: 'quantity', label: 'Qty', align: 'right' },
        { key: 'unit_price', label: 'Price', align: 'right' },
        { key: 'total', label: 'Total', align: 'right' },
      ],
    }),
  },
  { type: 'TOTALS_BOX', label: 'Totals & Tax Box', icon: 'calculate', factory: () => ({ id: `b_${Date.now()}`, type: 'TOTALS_BOX', title: 'Summary' }) },
  { type: 'QR_CODE', label: 'QR Code', icon: 'qr_code_2', factory: () => ({ id: `b_${Date.now()}`, type: 'QR_CODE', title: 'Verify QR', qrValue: '{{invoice.number}}|{{invoice.total}}' }) },
  { type: 'SIGNATURE_ROW', label: 'Signatures', icon: 'draw', factory: () => ({ id: `b_${Date.now()}`, type: 'SIGNATURE_ROW', signatures: ['Prepared By', 'Approved By'] }) },
  { type: 'DIVIDER', label: 'Divider Line', icon: 'horizontal_rule', factory: () => ({ id: `b_${Date.now()}`, type: 'DIVIDER' }) },
  { type: 'FOOTER', label: 'Footer Note', icon: 'subtitles', factory: () => ({ id: `b_${Date.now()}`, type: 'FOOTER', content: 'Thank you · សូមអរគុណ', align: 'center' }) },
];

const DEFAULT_LAYOUT: DocLayout = {
  marginMm: 14,
  fontFamily: 'Kantumruy Pro, Inter, sans-serif',
  accentColor: '#4F46E5',
  showPageNumbers: true,
  blocks: [
    { id: 'h1', type: 'HEADER', title: 'TAX INVOICE / វិក្កយបត្រ', content: '{{company.name}} · TIN: {{company.tin}}' },
    {
      id: 'kv1',
      type: 'KEY_VALUE_GRID',
      title: 'Details',
      fields: [
        { label: 'Invoice #', value: '{{invoice.number}}' },
        { label: 'Customer', value: '{{customer.name}}' },
      ],
    },
    { id: 'tb1', type: 'ITEMS_TABLE', title: 'Items' },
    { id: 'tot1', type: 'TOTALS_BOX' },
    { id: 'sig1', type: 'SIGNATURE_ROW', signatures: ['Prepared By', 'Customer'] },
  ],
};

const QUOTATION_DEFAULT_LAYOUT: DocLayout = {
  ...DEFAULT_LAYOUT,
  blocks: DEFAULT_LAYOUT.blocks.map((b) =>
    b.id === 'h1'
      ? { ...b, title: 'QUOTATION / សម្រង់តម្លៃ' }
      : b.id === 'kv1'
        ? {
            ...b,
            fields: [
              { label: 'Quotation #', value: '{{invoice.number}}' },
              { label: 'Customer', value: '{{customer.name}}' },
              { label: 'Date', value: '{{invoice.date}}' },
              { label: 'Valid Until', value: '{{invoice.due_date}}' },
            ],
          }
        : b,
  ),
};

export default function DocumentTemplateDesignerPage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const isNew = !id || id === 'new';
  const nav = useNavigate();
  const qc = useQueryClient();
  const rawReturnTo = searchParams.get('returnTo') ?? '';
  const returnTo = rawReturnTo.startsWith('/app/') || rawReturnTo.startsWith('/admin/') ? rawReturnTo : '/app/documents?tab=templates';

  const initialDocType = searchParams.get('docType') || 'INVOICE';
  const starterLayout = initialDocType === 'QUOTATION' ? QUOTATION_DEFAULT_LAYOUT : DEFAULT_LAYOUT;
  const [name, setName] = useState(initialDocType === 'QUOTATION' ? 'Custom Quotation Template' : 'Custom Sales Invoice');
  const [docType, setDocType] = useState(initialDocType);
  const [paperSize, setPaperSize] = useState('A4');
  const [orientation, setOrientation] = useState('PORTRAIT');
  const [language, setLanguage] = useState('bilingual');
  const [layout, setLayout] = useState<DocLayout>(starterLayout);
  const [history, setHistory] = useState<DocLayout[]>([starterLayout]);
  const [historyIdx, setHistoryIdx] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(starterLayout.blocks[0]?.id ?? null);
  const [previewStyle, setPreviewStyle] = useDocumentReportStyle();
  const templateLogoInputRef = useRef<HTMLInputElement>(null);
  const blockImageInputRef = useRef<HTMLInputElement>(null);

  const brandingQ = useQuery({
    queryKey: ['doc-designer-branding'],
    queryFn: () =>
      api<{ branding?: { logoUrl?: string | null; brandName?: string | null; contactPhone?: string | null; contactEmail?: string | null }; companyFallback?: { name?: string; phone?: string | null; logoUrl?: string | null } }>(
        '/commerce/payment-branding',
      ).catch(() => null),
  });
  const companySavedLogo = brandingQ.data?.branding?.logoUrl || brandingQ.data?.companyFallback?.logoUrl || null;

  const duplicateBlock = (blkId: string) => {
    const idx = layout.blocks.findIndex((b) => b.id === blkId);
    if (idx < 0) return;
    const orig = layout.blocks[idx];
    const copy: DocBlock = { ...JSON.parse(JSON.stringify(orig)), id: `b_${Date.now()}` };
    const next = [...layout.blocks];
    next.splice(idx + 1, 0, copy);
    commitLayout({ ...layout, blocks: next });
    setSelectedId(copy.id);
  };

  const handleUploadTemplateLogo = async (file: File | undefined) => {
    if (!file) return;
    try {
      const dataUrl = await readResizedImageDataUrl(file, 420);
      commitLayout({ ...layout, logoUrl: dataUrl });
      toast.success('Logo added to template');
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const handleUploadBlockImage = async (blkId: string, file: File | undefined) => {
    if (!file) return;
    try {
      const dataUrl = await readResizedImageDataUrl(file, 420);
      updateBlock(blkId, { imageUrl: dataUrl, showLogo: true });
      toast.success('Image uploaded to block');
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const tplQ = useQuery({
    queryKey: ['doc-template', id],
    queryFn: () => api<{ template: { id: string; name: string; docType: string; paperSize: string; orientation: string; language: string; layout: DocLayout } }>(`/documents/templates/${id}`),
    enabled: !isNew,
  });

  const regQ = useQuery({
    queryKey: ['doc-registry'],
    queryFn: () => api<{ groups: { key: string; label: string; fields: string[] }[] }>('/documents/registry'),
  });

  useEffect(() => {
    if (tplQ.data?.template) {
      const t = tplQ.data.template;
      setName(t.name);
      setDocType(t.docType);
      setPaperSize(t.paperSize);
      setOrientation(t.orientation);
      setLanguage(t.language);
      const l = t.layout?.blocks ? t.layout : DEFAULT_LAYOUT;
      setLayout(l);
      setHistory([l]);
      setHistoryIdx(0);
      setSelectedId(l.blocks[0]?.id ?? null);
    }
  }, [tplQ.data]);

  const commitLayout = (next: DocLayout) => {
    const sliced = history.slice(0, historyIdx + 1);
    sliced.push(next);
    setHistory(sliced);
    setHistoryIdx(sliced.length - 1);
    setLayout(next);
  };

  const undo = () => {
    if (historyIdx <= 0) return;
    const nextIdx = historyIdx - 1;
    setHistoryIdx(nextIdx);
    setLayout(history[nextIdx]);
  };

  const redo = () => {
    if (historyIdx >= history.length - 1) return;
    const nextIdx = historyIdx + 1;
    setHistoryIdx(nextIdx);
    setLayout(history[nextIdx]);
  };

  const updateBlock = (blkId: string, patch: Partial<DocBlock>) => {
    commitLayout({
      ...layout,
      blocks: layout.blocks.map((b) => (b.id === blkId ? { ...b, ...patch } : b)),
    });
  };

  const moveBlock = (blkId: string, dir: -1 | 1) => {
    const idx = layout.blocks.findIndex((b) => b.id === blkId);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= layout.blocks.length) return;
    const arr = [...layout.blocks];
    [arr[idx], arr[target]] = [arr[target], arr[idx]];
    commitLayout({ ...layout, blocks: arr });
  };

  const removeBlock = (blkId: string) => {
    const next = layout.blocks.filter((b) => b.id !== blkId);
    commitLayout({ ...layout, blocks: next });
    if (selectedId === blkId) setSelectedId(next[0]?.id ?? null);
  };

  const saveMut = useMutation({
    mutationFn: () => {
      const body = { name, docType, paperSize, orientation, language, layout };
      if (isNew) return api<{ template: { id: string } }>('/documents/templates', { method: 'POST', body });
      return api<{ template: { id: string } }>(`/documents/templates/${id}`, { method: 'PATCH', body });
    },
    onSuccess: (res) => {
      toast.success(isNew ? 'Template created!' : 'Template version saved!');
      void qc.invalidateQueries({ queryKey: ['doc-studio'] });
      if (isNew) {
        const qs = rawReturnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : '';
        nav(`/app/documents/designer/${res.template.id}${qs}`, { replace: true });
      }
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (!isNew && tplQ.isPending) return <UserShell breadcrumb="Template Designer"><PageLoader label="Loading template…" /></UserShell>;
  if (!isNew && tplQ.isError) return <UserShell breadcrumb="Template Designer"><div className="p-8"><ErrorState error={tplQ.error} onRetry={() => tplQ.refetch()} /></div></UserShell>;

  const selectedBlock = layout.blocks.find((b) => b.id === selectedId) ?? null;

  return (
    <UserShell breadcrumb="Document Template Designer">
      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-4 px-space-lg py-space-md">
        {/* Top Designer Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl bg-surface-container-lowest px-5 py-3 shadow-sm ring-1 ring-outline-variant/15">
          <div className="flex flex-wrap items-center gap-2.5">
            <Link
              to={returnTo}
              title="Back to previous page"
              aria-label="Back to previous page"
              className="flex h-9 w-9 items-center justify-center rounded-full bg-surface-container-low text-on-surface transition-colors hover:bg-surface-container"
            >
              <Icon name="arrow_back" className="text-[18px]" />
            </Link>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="h-9 min-w-[220px] rounded-xl bg-surface-container-low px-3 text-sm font-bold text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/40"
              placeholder="Template name…"
            />
            <select value={docType} onChange={(e) => setDocType(e.target.value)} className="h-9 rounded-full bg-surface-container-low px-3 text-xs font-bold">
              <option value="INVOICE">Sales Invoice</option>
              <option value="QUOTATION">Quotation / សម្រង់តម្លៃ</option>
              <option value="POS_RECEIPT">POS Receipt</option>
              <option value="SCHOOL_REGISTRATION">School Registration</option>
              <option value="TUITION_RECEIPT">Tuition Receipt</option>
              <option value="DASHBOARD_REPORT">Dashboard Report</option>
              <option value="SMART_FORM_REPORT">Smart Form Report</option>
              <option value="CERTIFICATE">Certificate</option>
              <option value="CUSTOM">Custom</option>
            </select>
            <select value={paperSize} onChange={(e) => setPaperSize(e.target.value)} className="h-9 rounded-full bg-surface-container-low px-3 text-xs font-bold">
              <option value="A4">A4 (210×297mm)</option>
              <option value="A5">A5 (148×210mm)</option>
              <option value="LETTER">Letter</option>
              <option value="THERMAL_80MM">80mm Thermal</option>
              <option value="THERMAL_58MM">58mm Thermal</option>
            </select>
            <select value={orientation} onChange={(e) => setOrientation(e.target.value)} className="h-9 rounded-full bg-surface-container-low px-3 text-xs font-bold">
              <option value="PORTRAIT">Portrait</option>
              <option value="LANDSCAPE">Landscape</option>
            </select>
            <input
              type="color"
              title="Accent color"
              value={layout.accentColor}
              onChange={(e) => commitLayout({ ...layout, accentColor: e.target.value })}
              className="h-8 w-8 cursor-pointer rounded-full border-none bg-transparent"
            />
            <button
              type="button"
              onClick={() => templateLogoInputRef.current?.click()}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-indigo-50 px-3 text-xs font-bold text-indigo-700 hover:bg-indigo-100"
              title="Upload custom logo for this template"
            >
              <Icon name="add_photo_alternate" className="text-[16px]" />
              {layout.logoUrl ? 'Change Logo' : 'Add Logo'}
            </button>
            {companySavedLogo && !layout.logoUrl && (
              <button
                type="button"
                onClick={() => (commitLayout({ ...layout, logoUrl: companySavedLogo }), toast.success('Applied company logo'))}
                className="inline-flex h-9 items-center gap-1 rounded-full bg-slate-100 px-3 text-xs font-bold text-slate-700 hover:bg-slate-200"
              >
                Use Company Logo
              </button>
            )}
            <input
              ref={templateLogoInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => {
                void handleUploadTemplateLogo(e.target.files?.[0]);
                e.currentTarget.value = '';
              }}
            />
          </div>

          <div className="flex items-center gap-2">
            <button type="button" onClick={undo} disabled={historyIdx <= 0} title="Undo" className="flex h-9 w-9 items-center justify-center rounded-full bg-surface-container-low text-on-surface hover:bg-surface-container disabled:opacity-35">
              <Icon name="undo" className="text-[18px]" />
            </button>
            <button type="button" onClick={redo} disabled={historyIdx >= history.length - 1} title="Redo" className="flex h-9 w-9 items-center justify-center rounded-full bg-surface-container-low text-on-surface hover:bg-surface-container disabled:opacity-35">
              <Icon name="redo" className="text-[18px]" />
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-surface-container-low px-3.5 text-xs font-bold text-on-surface hover:bg-surface-container"
            >
              <Icon name="print" className="text-[16px]" /> Print Test
            </button>
            <button
              type="button"
              disabled={saveMut.isPending}
              onClick={() => saveMut.mutate()}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-5 text-xs font-bold text-white shadow-sm hover:bg-primary-container disabled:opacity-50"
            >
              <Icon name="save" className="text-[16px]" /> {saveMut.isPending ? 'Saving…' : 'Save Template'}
            </button>
          </div>
        </div>

        {/* 3-Pane Visual Designer */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left: Elements Palette + Dynamic Variables */}
          <aside className="space-y-4 lg:col-span-3">
            <div className="rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
              <div className="mb-2.5 text-[11px] font-bold uppercase tracking-wider text-outline">Add Elements</div>
              <div className="grid grid-cols-2 gap-1.5">
                {BLOCK_PALETTE.map((item) => (
                  <button
                    key={item.type}
                    type="button"
                    onClick={() => {
                      const blk = item.factory();
                      commitLayout({ ...layout, blocks: [...layout.blocks, blk] });
                      setSelectedId(blk.id);
                    }}
                    className="flex flex-col items-center gap-1 rounded-2xl bg-surface-container-low p-2.5 text-[11px] font-bold text-on-surface transition-colors hover:bg-primary-fixed hover:text-primary"
                  >
                    <Icon name={item.icon} className="text-[19px]" />
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
              <div className="mb-2 text-[11px] font-bold uppercase tracking-wider text-outline">Dynamic Variables (Click to Copy)</div>
              <div className="max-h-[280px] space-y-2.5 overflow-y-auto pr-1 text-xs">
                {(regQ.data?.groups ?? []).map((g) => (
                  <div key={g.key}>
                    <div className="mb-1 text-[10px] font-bold text-primary">{g.label}</div>
                    <div className="flex flex-wrap gap-1">
                      {g.fields.map((f) => (
                        <button
                          key={f}
                          type="button"
                          onClick={() => {
                            void navigator.clipboard.writeText(f);
                            toast.info(`Copied ${f}`);
                          }}
                          className="rounded-md bg-surface-container-low px-2 py-0.5 font-code-mono text-[10px] text-on-surface-variant hover:bg-primary-fixed hover:text-primary"
                        >
                          {f}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </aside>

          {/* Center: Live Paper Preview Canvas */}
          <div className="rounded-3xl bg-slate-100/80 p-5 ring-1 ring-outline-variant/15 lg:col-span-6">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-outline">
              <span className="font-bold uppercase tracking-wider">Live {paperSize} {orientation} Preview</span>
              <DocumentStylePicker value={previewStyle} onChange={setPreviewStyle} />
            </div>
            <DocumentPreviewPaper
              layout={layout}
              paperSize={paperSize}
              orientation={orientation}
              reportStyle={previewStyle}
              selectedBlockId={selectedId}
              onSelectBlock={setSelectedId}
            />
          </div>

          {/* Right: Block Properties Inspector */}
          <aside className="rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15 lg:col-span-3">
            {selectedBlock ? (
              <div className="space-y-3 text-xs">
                <div className="flex items-center justify-between border-b border-outline-variant/15 pb-2.5">
                  <span className="font-bold uppercase tracking-wider text-primary">{selectedBlock.type.replace('_', ' ')}</span>
                  <div className="flex items-center gap-1">
                    <button type="button" onClick={() => duplicateBlock(selectedBlock.id)} title="Duplicate block" className="rounded-full p-1 hover:bg-surface-container">
                      <Icon name="content_copy" className="text-[14px]" />
                    </button>
                    <button type="button" onClick={() => moveBlock(selectedBlock.id, -1)} title="Move up" className="rounded-full p-1 hover:bg-surface-container">
                      <Icon name="arrow_upward" className="text-[15px]" />
                    </button>
                    <button type="button" onClick={() => moveBlock(selectedBlock.id, 1)} title="Move down" className="rounded-full p-1 hover:bg-surface-container">
                      <Icon name="arrow_downward" className="text-[15px]" />
                    </button>
                    <button type="button" onClick={() => removeBlock(selectedBlock.id)} title="Delete block" className="rounded-full p-1 text-error hover:bg-rose-50">
                      <Icon name="delete" className="text-[15px]" />
                    </button>
                  </div>
                </div>

                {selectedBlock.type !== 'DIVIDER' && (
                  <div>
                    <label className="font-bold text-on-surface-variant">Title / Heading</label>
                    <input
                      value={selectedBlock.title ?? ''}
                      onChange={(e) => updateBlock(selectedBlock.id, { title: e.target.value })}
                      className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3"
                    />
                  </div>
                )}

                {(selectedBlock.type === 'HEADER' || selectedBlock.type === 'IMAGE') && (
                  <div className="space-y-2.5 rounded-2xl border border-slate-200 bg-slate-50/70 p-3">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-800">Logo / Image</span>
                      {selectedBlock.type === 'HEADER' && (
                        <label className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600">
                          <input
                            type="checkbox"
                            checked={selectedBlock.showLogo !== false}
                            onChange={(e) => updateBlock(selectedBlock.id, { showLogo: e.target.checked })}
                            className="h-3.5 w-3.5 rounded"
                          />
                          Show Logo
                        </label>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => blockImageInputRef.current?.click()}
                        className="inline-flex h-8 items-center gap-1 rounded-lg bg-blue-600 px-2.5 text-[11px] font-bold text-white hover:bg-blue-700"
                      >
                        <Icon name="upload" className="text-[14px]" /> Upload PNG/JPG
                      </button>
                      {companySavedLogo && (
                        <button
                          type="button"
                          onClick={() => updateBlock(selectedBlock.id, { imageUrl: companySavedLogo, showLogo: true })}
                          className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          Company Logo
                        </button>
                      )}
                      {(selectedBlock.imageUrl || layout.logoUrl) && (
                        <button
                          type="button"
                          onClick={() => {
                            if (selectedBlock.imageUrl) updateBlock(selectedBlock.id, { imageUrl: null });
                            else commitLayout({ ...layout, logoUrl: null });
                          }}
                          className="h-8 rounded-lg border border-rose-200 bg-rose-50 px-2 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
                        >
                          Remove
                        </button>
                      )}
                      <input
                        ref={blockImageInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="hidden"
                        onChange={(e) => {
                          void handleUploadBlockImage(selectedBlock.id, e.target.files?.[0]);
                          e.currentTarget.value = '';
                        }}
                      />
                    </div>
                    {selectedBlock.type === 'HEADER' && (
                      <div>
                        <label className="text-[11px] font-semibold text-slate-600">Logo Position</label>
                        <div className="mt-1 flex gap-1">
                          {(['left', 'top', 'right'] as const).map((pos) => (
                            <button
                              key={pos}
                              type="button"
                              onClick={() => updateBlock(selectedBlock.id, { logoPosition: pos })}
                              className={cx('flex-1 rounded-lg py-1 text-[11px] font-bold capitalize', (selectedBlock.logoPosition ?? 'left') === pos ? 'bg-primary text-white' : 'bg-white border border-slate-200')}
                            >
                              {pos}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    <div>
                      <label className="text-[11px] font-semibold text-slate-600">
                        Logo Height: {selectedBlock.logoSize ?? (selectedBlock.type === 'IMAGE' ? 64 : 48)}px
                      </label>
                      <input
                        type="range"
                        min={28}
                        max={120}
                        value={selectedBlock.logoSize ?? (selectedBlock.type === 'IMAGE' ? 64 : 48)}
                        onChange={(e) => updateBlock(selectedBlock.id, { logoSize: Number(e.target.value) })}
                        className="mt-1 w-full accent-blue-600"
                      />
                    </div>
                    {selectedBlock.type === 'IMAGE' && (
                      <div>
                        <label className="text-[11px] font-semibold text-slate-600">Alignment</label>
                        <div className="mt-1 flex gap-1">
                          {(['left', 'center', 'right'] as const).map((al) => (
                            <button
                              key={al}
                              type="button"
                              onClick={() => updateBlock(selectedBlock.id, { align: al })}
                              className={cx('flex-1 rounded-lg py-1 text-[11px] font-bold capitalize', (selectedBlock.align ?? 'left') === al ? 'bg-primary text-white' : 'bg-white border border-slate-200')}
                            >
                              {al}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {['HEADER', 'TEXT', 'FOOTER'].includes(selectedBlock.type) && (
                  <>
                    <div>
                      <label className="font-bold text-on-surface-variant">Content (supports {'{{variables}}'})</label>
                      <textarea
                        rows={3}
                        value={selectedBlock.content ?? ''}
                        onChange={(e) => updateBlock(selectedBlock.id, { content: e.target.value })}
                        className="mt-1 w-full rounded-xl bg-surface-container-low p-2.5 font-code-mono text-[11px]"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="font-bold text-on-surface-variant">Font Size (px)</label>
                        <input
                          type="number"
                          min={8}
                          max={32}
                          value={selectedBlock.fontSize ?? (selectedBlock.type === 'HEADER' ? 20 : 12)}
                          onChange={(e) => updateBlock(selectedBlock.id, { fontSize: Number(e.target.value) || undefined })}
                          className="mt-1 h-8 w-full rounded-lg bg-surface-container-low px-2 font-code-mono"
                        />
                      </div>
                      <div>
                        <label className="font-bold text-on-surface-variant">Text Color</label>
                        <div className="mt-1 flex items-center gap-2">
                          <input
                            type="color"
                            value={selectedBlock.color || layout.accentColor}
                            onChange={(e) => updateBlock(selectedBlock.id, { color: e.target.value })}
                            className="h-8 w-9 cursor-pointer rounded border border-slate-200"
                          />
                          <label className="flex items-center gap-1 text-[11px] font-bold">
                            <input
                              type="checkbox"
                              checked={Boolean(selectedBlock.bold)}
                              onChange={(e) => updateBlock(selectedBlock.id, { bold: e.target.checked })}
                            />
                            Bold
                          </label>
                        </div>
                      </div>
                    </div>
                    <div>
                      <label className="font-bold text-on-surface-variant">Alignment</label>
                      <div className="mt-1 flex gap-1">
                        {(['left', 'center', 'right'] as const).map((al) => (
                          <button
                            key={al}
                            type="button"
                            onClick={() => updateBlock(selectedBlock.id, { align: al })}
                            className={cx('flex-1 rounded-xl py-1.5 font-bold capitalize', (selectedBlock.align ?? 'left') === al ? 'bg-primary text-white' : 'bg-surface-container-low')}
                          >
                            {al}
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                )}

                {selectedBlock.type === 'SIGNATURE_ROW' && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="font-bold text-on-surface-variant">Signature Lines</label>
                      {(selectedBlock.signatures?.length ?? 0) < 4 && (
                        <button
                          type="button"
                          onClick={() => updateBlock(selectedBlock.id, { signatures: [...(selectedBlock.signatures ?? []), 'Approved By'] })}
                          className="text-[11px] font-bold text-primary hover:underline"
                        >
                          + Add Line
                        </button>
                      )}
                    </div>
                    {(selectedBlock.signatures ?? []).map((sig, i) => (
                      <div key={i} className="flex items-center gap-1">
                        <input
                          value={sig}
                          onChange={(e) => {
                            const next = [...(selectedBlock.signatures ?? [])];
                            next[i] = e.target.value;
                            updateBlock(selectedBlock.id, { signatures: next });
                          }}
                          className="h-8 flex-1 rounded-lg bg-surface-container-low px-2 text-[11px]"
                        />
                        <button
                          type="button"
                          onClick={() => updateBlock(selectedBlock.id, { signatures: (selectedBlock.signatures ?? []).filter((_, idx) => idx !== i) })}
                          className="rounded p-1 text-rose-600 hover:bg-rose-50"
                        >
                          <Icon name="close" className="text-[14px]" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {selectedBlock.type === 'QR_CODE' && (
                  <div>
                    <label className="font-bold text-on-surface-variant">QR Payload Formula</label>
                    <input
                      value={selectedBlock.qrValue ?? ''}
                      onChange={(e) => updateBlock(selectedBlock.id, { qrValue: e.target.value })}
                      className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono text-[11px]"
                    />
                  </div>
                )}

                {selectedBlock.type === 'KEY_VALUE_GRID' && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="font-bold text-on-surface-variant">Fields</label>
                      <button
                        type="button"
                        onClick={() => updateBlock(selectedBlock.id, { fields: [...(selectedBlock.fields ?? []), { label: 'Field', value: '{{customer.name}}' }] })}
                        className="text-[11px] font-bold text-primary hover:underline"
                      >
                        + Add Field
                      </button>
                    </div>
                    {(selectedBlock.fields ?? []).map((f, i) => (
                      <div key={i} className="grid grid-cols-2 gap-1.5">
                        <input
                          value={f.label}
                          onChange={(e) => {
                            const next = [...(selectedBlock.fields ?? [])];
                            next[i] = { ...next[i], label: e.target.value };
                            updateBlock(selectedBlock.id, { fields: next });
                          }}
                          className="h-8 rounded-lg bg-surface-container-low px-2 text-[11px]"
                        />
                        <input
                          value={f.value}
                          onChange={(e) => {
                            const next = [...(selectedBlock.fields ?? [])];
                            next[i] = { ...next[i], value: e.target.value };
                            updateBlock(selectedBlock.id, { fields: next });
                          }}
                          className="h-8 rounded-lg bg-surface-container-low px-2 font-code-mono text-[10px]"
                        />
                      </div>
                    ))}
                  </div>
                )}

                {selectedBlock.type === 'SIGNATURE_ROW' && (
                  <div>
                    <label className="font-bold text-on-surface-variant">Signatures (comma-separated)</label>
                    <input
                      value={(selectedBlock.signatures ?? []).join(', ')}
                      onChange={(e) => updateBlock(selectedBlock.id, { signatures: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })}
                      className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3"
                    />
                  </div>
                )}
              </div>
            ) : (
              <div className="py-10 text-center text-xs text-outline">Select a block on the paper preview to edit its properties.</div>
            )}
          </aside>
        </div>
      </div>
    </UserShell>
  );
}
