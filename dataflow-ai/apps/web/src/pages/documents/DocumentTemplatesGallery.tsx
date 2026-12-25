import { useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EmptyState, Icon, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';

export interface GroupedDocTemplate {
  id: string;
  name: string;
  nameKm: string | null;
  docType: string;
  paperSize: string;
  orientation: string;
  language: string;
  description: string | null;
  currentVersion: number;
  isDefault: boolean;
}

const DOC_TYPE_META: Record<string, { label: string; labelKm: string; icon: string; bg: string; text: string }> = {
  INVOICE: { label: 'Sales Invoice', labelKm: 'វិក្កយបត្រលក់', icon: 'receipt_long', bg: 'bg-indigo-100', text: 'text-indigo-700' },
  SALES_INVOICE: { label: 'Sales Invoice', labelKm: 'វិក្កយបត្រលក់', icon: 'receipt_long', bg: 'bg-indigo-100', text: 'text-indigo-700' },
  QUOTATION: { label: 'Quotation', labelKm: 'សម្រង់តម្លៃ', icon: 'request_quote', bg: 'bg-purple-100', text: 'text-purple-700' },
  POS_RECEIPT: { label: 'POS Receipt', labelKm: 'វិក្កយបត្រ POS', icon: 'point_of_sale', bg: 'bg-emerald-100', text: 'text-emerald-700' },
  SCHOOL_REGISTRATION: { label: 'Course Enrollment', labelKm: 'ទម្រង់ចុះឈ្មោះ', icon: 'school', bg: 'bg-teal-100', text: 'text-teal-700' },
  TUITION_RECEIPT: { label: 'Tuition Receipt', labelKm: 'បង្កាន់ដៃថ្លៃសិក្សា', icon: 'payments', bg: 'bg-sky-100', text: 'text-sky-700' },
  DASHBOARD_REPORT: { label: 'BI Report', labelKm: 'របាយការណ៍ BI', icon: 'analytics', bg: 'bg-violet-100', text: 'text-violet-700' },
  SMART_FORM_SUMMARY: { label: 'Smart Form', labelKm: 'ទម្រង់ឆ្លាតវៃ', icon: 'dynamic_form', bg: 'bg-amber-100', text: 'text-amber-700' },
  CUSTOM: { label: 'Custom', labelKm: 'ផ្ទាល់ខ្លួន', icon: 'description', bg: 'bg-slate-100', text: 'text-slate-700' },
};

interface DocumentTemplatesGalleryProps {
  docTypes: string[];
  km?: boolean;
  groupTitle?: string;
  groupDescription?: string;
  onUseTemplate?: (tpl: GroupedDocTemplate) => void;
}

export function DocumentTemplatesGallery({
  docTypes,
  km = false,
  groupTitle,
  groupDescription,
  onUseTemplate,
}: DocumentTemplatesGalleryProps) {
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();
  const loc = useLocation();
  const returnToParam = encodeURIComponent(`${loc.pathname}${loc.search}`);
  const designerNewHref = `/app/documents/designer/new?returnTo=${returnToParam}`;
  const designerEditHref = (tplId: string) => `/app/documents/designer/${tplId}?returnTo=${returnToParam}`;
  const [search, setSearch] = useState('');

  const templatesQ = useQuery({
    queryKey: ['doc-studio', 'templates', activeCompany?.id, 'group', docTypes.join(',')],
    queryFn: () => api<{ items: GroupedDocTemplate[] }>('/documents/templates'),
  });

  const dupTplMut = useMutation({
    mutationFn: (id: string) => api(`/documents/templates/${id}/duplicate`, { method: 'POST' }),
    onSuccess: () => {
      toast.success(km ? 'បានចម្លងគំរូឯកសារ' : 'Template duplicated');
      void qc.invalidateQueries({ queryKey: ['doc-studio'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const items = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (templatesQ.data?.items ?? []).filter((t) => {
      if (!docTypes.includes(t.docType)) return false;
      if (!q) return true;
      return `${t.name} ${t.nameKm ?? ''} ${t.description ?? ''} ${t.paperSize} ${t.docType}`.toLowerCase().includes(q);
    });
  }, [templatesQ.data, docTypes, search]);

  return (
    <div className="space-y-4">
      {/* Group Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
        <div>
          <h3 className="text-sm font-bold text-on-surface">
            {groupTitle ?? (km ? 'គំរូឯកសារ' : 'Document Templates')}
            <span className="ml-2 rounded-full bg-primary/10 px-2.5 py-0.5 font-code-mono text-[11px] font-bold text-primary">
              {items.length}
            </span>
          </h3>
          {groupDescription && <p className="mt-0.5 text-xs text-outline">{groupDescription}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-[16px] text-outline" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={km ? 'ស្វែងរកគំរូឯកសារ…' : 'Search templates…'}
              className="h-9 w-48 rounded-full bg-surface-container-low pl-8 pr-3 text-xs focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
          </div>
          <Link
            to={designerNewHref}
            className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-bold text-white shadow-xs hover:opacity-95"
          >
            <Icon name="design_services" className="text-[16px]" />
            {km ? '+ រចនាគំរូថ្មី' : '+ New Template'}
          </Link>
        </div>
      </div>

      {/* Templates Grid */}
      {templatesQ.isPending ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-44 rounded-3xl" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon="layers"
          title={km ? 'មិនមានគំរូឯកសារក្នុងក្រុមនេះទេ' : 'No templates in this group yet'}
          description={km ? 'បង្កើតគំរូឯកសារថ្មីនៅក្នុង Document Studio Designer ។' : 'Create a new template in the Document Studio Designer.'}
          action={
            <Link to={designerNewHref} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-5 text-xs font-bold text-white">
              <Icon name="design_services" className="text-[16px]" /> {km ? 'បើកកម្មវិធីរចនា' : 'Open Template Designer'}
            </Link>
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {items.map((tpl) => {
            const meta = DOC_TYPE_META[tpl.docType] ?? DOC_TYPE_META.CUSTOM;
            return (
              <div
                key={tpl.id}
                className="flex flex-col justify-between gap-4 rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 transition-all hover:-translate-y-0.5 hover:shadow-md"
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className={cx('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold', meta.bg, meta.text)}>
                      <Icon name={meta.icon} className="text-[14px]" /> {km ? meta.labelKm : meta.label}
                    </span>
                    <span className="rounded-full bg-surface-container-low px-2.5 py-0.5 font-code-mono text-[10px] font-bold text-outline">
                      {tpl.paperSize} · v{tpl.currentVersion}
                    </span>
                  </div>
                  <h3 className="text-base font-bold text-on-surface">{km && tpl.nameKm ? tpl.nameKm : tpl.name}</h3>
                  {tpl.description && <p className="line-clamp-2 text-xs leading-relaxed text-outline">{tpl.description}</p>}
                </div>

                <div className="flex items-center gap-2 pt-1">
                  {onUseTemplate ? (
                    <button
                      type="button"
                      onClick={() => onUseTemplate(tpl)}
                      className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-full bg-primary px-4 text-xs font-bold text-white shadow-xs hover:bg-primary-container"
                    >
                      <Icon name="add" className="text-[16px]" /> {km ? 'ប្រើគំរូនេះ' : 'Use Template'}
                    </button>
                  ) : (
                    <Link
                      to="/app/documents"
                      className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-full bg-primary px-4 text-xs font-bold text-white shadow-xs hover:bg-primary-container"
                    >
                      <Icon name="add" className="text-[16px]" /> {km ? 'ប្រើគំរូនេះ' : 'Use Template'}
                    </Link>
                  )}
                  <Link
                    to={designerEditHref(tpl.id)}
                    className="inline-flex h-9 items-center gap-1 rounded-full bg-surface-container-low px-3.5 text-xs font-bold text-on-surface hover:bg-surface-container"
                  >
                    <Icon name="design_services" className="text-[15px]" /> {km ? 'រចនា' : 'Design'}
                  </Link>
                  <button
                    type="button"
                    title={km ? 'ចម្លងគំរូ' : 'Duplicate template'}
                    disabled={dupTplMut.isPending}
                    onClick={() => dupTplMut.mutate(tpl.id)}
                    className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-surface-container-low text-outline hover:bg-surface-container hover:text-on-surface"
                  >
                    <Icon name="content_copy" className="text-[16px]" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
