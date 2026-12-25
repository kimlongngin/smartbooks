import { Icon } from '@/components/ui';
import { downloadUrl } from '@/lib/api';
import { cleanFilters, type DashboardFilters } from '@/components/dashboard';
import { toast } from '@/stores';
import { Popover } from './Popover';

export function exportDashboard(id: string, format: 'csv' | 'xlsx' | 'pdf' | 'json', filters: DashboardFilters) {
  if (format === 'json') {
    downloadUrl(`/dashboards/${id}/export`, { format });
    toast.info('Downloading dashboard definition (layout, widgets, filters)…');
    return;
  }
  const f = cleanFilters(filters);
  downloadUrl(`/dashboards/${id}/export`, { format, filters: Object.keys(f).length ? JSON.stringify(f) : undefined });
  toast.info(`Preparing ${format.toUpperCase()} export with the current filters…`);
}

const ITEMS: { format: 'pdf' | 'xlsx' | 'csv' | 'json'; label: string; icon: string; cls: string }[] = [
  { format: 'pdf', label: 'Export PDF Summary', icon: 'picture_as_pdf', cls: 'text-error' },
  { format: 'xlsx', label: 'Export Excel workbook', icon: 'table_view', cls: 'text-secondary' },
  { format: 'csv', label: 'Export CSV (records)', icon: 'csv', cls: 'text-primary' },
  { format: 'json', label: 'Export dashboard definition (JSON)', icon: 'data_object', cls: 'text-tertiary' },
];

export function ExportMenu({ id, filters }: { id: string; filters: DashboardFilters }) {
  return (
    <Popover
      align="right"
      panelClassName="w-72"
      trigger={({ toggle, props }) => (
        <button type="button" onClick={toggle} {...props} className="flex items-center gap-1 rounded-lg bg-surface-container-lowest px-space-md py-2 font-body-sm text-body-sm font-medium text-on-surface shadow-sm ring-1 ring-inset ring-outline-variant/30 transition-colors hover:bg-surface-container-low">
          <Icon name="download" className="text-body-md" />
          <span>Export</span>
          <Icon name="expand_more" className="text-body-sm text-outline" />
        </button>
      )}
    >
      {(close) => (
        <div role="menu">
          {ITEMS.map((i) => (
            <button
              key={i.format}
              type="button"
              role="menuitem"
              onClick={() => {
                exportDashboard(id, i.format, filters);
                close();
              }}
              className="flex w-full items-center gap-2 rounded-lg px-space-md py-2 text-left text-body-sm text-on-surface transition-colors hover:bg-surface-container"
            >
              <Icon name={i.icon} className={`text-body-md ${i.cls}`} />
              <span>{i.label}</span>
            </button>
          ))}
          <p className="px-space-md pb-1 pt-1 font-code-mono text-label-sm text-outline">Active filters are applied</p>
        </div>
      )}
    </Popover>
  );
}
