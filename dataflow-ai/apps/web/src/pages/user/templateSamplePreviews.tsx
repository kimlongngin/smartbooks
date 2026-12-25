import { Area, AreaChart, Bar, BarChart, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Icon } from '@/components/ui';
import { cx } from '@/lib/format';

export interface SampleTemplateData {
  icon: string;
  badgeBg: string;
  accent: string;
  accentSoft: string;
  kpis: { label: string; value: string; delta?: string }[];
  primaryChart: {
    title: string;
    kind: 'bar' | 'area' | 'hbar';
    data: { name: string; value: number; value2?: number }[];
  };
  secondaryChart: {
    title: string;
    kind: 'donut' | 'bar';
    data: { name: string; value: number; color: string }[];
  };
  table: {
    columns: string[];
    rows: string[][];
  };
}

export const SAMPLE_BY_CATEGORY: Record<string, SampleTemplateData> = {
  CRM: {
    icon: 'groups',
    badgeBg: 'bg-sky-500 text-white',
    accent: '#0ea5e9',
    accentSoft: '#bae6fd',
    kpis: [
      { label: 'Pipeline', value: '$482K', delta: '+18%' },
      { label: 'Win Rate', value: '34.2%', delta: '+4.1%' },
      { label: 'Deals', value: '128', delta: '+12' },
    ],
    primaryChart: {
      title: 'Pipeline Funnel by Stage',
      kind: 'hbar',
      data: [
        { name: 'Lead', value: 128 },
        { name: 'Qualified', value: 76 },
        { name: 'Proposal', value: 42 },
        { name: 'Won', value: 29 },
      ],
    },
    secondaryChart: {
      title: 'Lead Source Share',
      kind: 'donut',
      data: [
        { name: 'Referral', value: 41, color: '#0ea5e9' },
        { name: 'Website', value: 33, color: '#6366f1' },
        { name: 'Direct', value: 26, color: '#14b8a6' },
      ],
    },
    table: {
      columns: ['Account', 'Stage', 'Value', 'Owner'],
      rows: [
        ['Mekong Retail', 'Won', '$68,400', 'Dara'],
        ['Angkor Logistics', 'Proposal', '$42,000', 'Sokha'],
        ['Phnom Tech', 'Qualified', '$35,500', 'Vanna'],
      ],
    },
  },
  Finance: {
    icon: 'account_balance',
    badgeBg: 'bg-emerald-500 text-white',
    accent: '#10b981',
    accentSoft: '#a7f3d0',
    kpis: [
      { label: 'Revenue', value: '$148.5K', delta: '+14%' },
      { label: 'Expenses', value: '$92.1K', delta: '-3%' },
      { label: 'Net Profit', value: '$56.4K', delta: '38%' },
    ],
    primaryChart: {
      title: 'Monthly Cashflow (Revenue vs Expense)',
      kind: 'area',
      data: [
        { name: 'Jan', value: 21, value2: 14 },
        { name: 'Feb', value: 24, value2: 15 },
        { name: 'Mar', value: 23, value2: 16 },
        { name: 'Apr', value: 27, value2: 15 },
        { name: 'May', value: 26, value2: 16 },
        { name: 'Jun', value: 29, value2: 16 },
      ],
    },
    secondaryChart: {
      title: 'Expense Mix',
      kind: 'donut',
      data: [
        { name: 'Payroll', value: 48, color: '#10b981' },
        { name: 'Ops', value: 31, color: '#0ea5e9' },
        { name: 'Marketing', value: 21, color: '#f59e0b' },
      ],
    },
    table: {
      columns: ['Account', 'Category', 'Amount', 'Status'],
      rows: [
        ['Product Revenue', 'Income', '+$112,400', 'Cleared'],
        ['Staff Payroll', 'Expense', '-$44,200', 'Paid'],
        ['Warehouse Lease', 'Expense', '-$12,800', 'Paid'],
      ],
    },
  },
  'HR & Payroll': {
    icon: 'badge',
    badgeBg: 'bg-pink-500 text-white',
    accent: '#ec4899',
    accentSoft: '#fbcfe8',
    kpis: [
      { label: 'Headcount', value: '84', delta: '+6' },
      { label: 'Payroll', value: '$68.4K', delta: '+4%' },
      { label: 'Retention', value: '96.2%', delta: '+1.2%' },
    ],
    primaryChart: {
      title: 'Headcount by Department',
      kind: 'bar',
      data: [
        { name: 'Sales', value: 26 },
        { name: 'Ops', value: 22 },
        { name: 'Tech', value: 18 },
        { name: 'Fin', value: 10 },
        { name: 'HR', value: 8 },
      ],
    },
    secondaryChart: {
      title: 'Contract Type',
      kind: 'donut',
      data: [
        { name: 'Full-Time', value: 78, color: '#ec4899' },
        { name: 'Contract', value: 15, color: '#8b5cf6' },
        { name: 'Intern', value: 7, color: '#f43f5e' },
      ],
    },
    table: {
      columns: ['Department', 'Staff', 'Monthly Payroll', 'Avg Salary'],
      rows: [
        ['Engineering', '18', '$24,200', '$1,344'],
        ['Sales', '26', '$19,800', '$762'],
        ['Operations', '22', '$14,100', '$641'],
      ],
    },
  },
  Inventory: {
    icon: 'inventory_2',
    badgeBg: 'bg-amber-500 text-white',
    accent: '#f59e0b',
    accentSoft: '#fde68a',
    kpis: [
      { label: 'SKUs', value: '1,420', delta: '+42' },
      { label: 'Stock Value', value: '$318K', delta: '+8%' },
      { label: 'Low Stock', value: '14', delta: 'Alert' },
    ],
    primaryChart: {
      title: 'Stock Units by Warehouse',
      kind: 'bar',
      data: [
        { name: 'PP Main', value: 620 },
        { name: 'Siem Reap', value: 410 },
        { name: 'SHV Port', value: 390 },
      ],
    },
    secondaryChart: {
      title: 'Stock Health',
      kind: 'donut',
      data: [
        { name: 'Healthy', value: 84, color: '#10b981' },
        { name: 'Low', value: 11, color: '#f59e0b' },
        { name: 'Out', value: 5, color: '#ef4444' },
      ],
    },
    table: {
      columns: ['SKU', 'Item', 'Qty', 'Status'],
      rows: [
        ['SKU-104', 'Arabica Beans 1kg', '12', 'Low'],
        ['SKU-218', 'Olive Oil 500ml', '4', 'Critical'],
        ['SKU-309', 'Jasmine Rice 5kg', '240', 'Healthy'],
      ],
    },
  },
  Procurement: {
    icon: 'local_shipping',
    badgeBg: 'bg-teal-500 text-white',
    accent: '#14b8a6',
    accentSoft: '#99f6e4',
    kpis: [
      { label: 'PO Spend', value: '$214K', delta: '+9%' },
      { label: 'Suppliers', value: '36', delta: '+3' },
      { label: 'On-Time', value: '92.5%', delta: '+2%' },
    ],
    primaryChart: {
      title: 'Monthly Purchasing Spend ($K)',
      kind: 'area',
      data: [
        { name: 'Jan', value: 28 },
        { name: 'Feb', value: 32 },
        { name: 'Mar', value: 35 },
        { name: 'Apr', value: 31 },
        { name: 'May', value: 44 },
        { name: 'Jun', value: 41 },
      ],
    },
    secondaryChart: {
      title: 'Top Suppliers ($K)',
      kind: 'bar',
      data: [
        { name: 'Angkor', value: 64, color: '#14b8a6' },
        { name: 'AsiaFood', value: 48, color: '#0d9488' },
        { name: 'KH Pack', value: 39, color: '#2dd4bf' },
      ],
    },
    table: {
      columns: ['PO #', 'Supplier', 'Total', 'Delivery'],
      rows: [
        ['PO-8841', 'Angkor Supply', '$18,400', 'Received'],
        ['PO-8842', 'KH Packaging', '$9,250', 'In Transit'],
        ['PO-8843', 'Asia Foods', '$14,100', 'Approved'],
      ],
    },
  },
  Retail: {
    icon: 'storefront',
    badgeBg: 'bg-violet-500 text-white',
    accent: '#8b5cf6',
    accentSoft: '#ddd6fe',
    kpis: [
      { label: 'Daily POS', value: '$12.8K', delta: '+11%' },
      { label: 'Orders', value: '486', delta: '+38' },
      { label: 'Avg Basket', value: '$26.3', delta: '+5%' },
    ],
    primaryChart: {
      title: 'Revenue by Store Branch ($K)',
      kind: 'bar',
      data: [
        { name: 'BKK1', value: 5.2 },
        { name: 'Toul Kork', value: 4.1 },
        { name: 'Aeon', value: 3.5 },
        { name: 'Sen Sok', value: 2.9 },
      ],
    },
    secondaryChart: {
      title: 'Payment Method',
      kind: 'donut',
      data: [
        { name: 'KHQR', value: 58, color: '#8b5cf6' },
        { name: 'Cash', value: 27, color: '#06b6d4' },
        { name: 'Card', value: 15, color: '#f59e0b' },
      ],
    },
    table: {
      columns: ['Branch', 'Orders', 'Sales', 'Top Method'],
      rows: [
        ['BKK1 Flagship', '194', '$5,210', 'KHQR'],
        ['Toul Kork', '162', '$4,120', 'KHQR'],
        ['Aeon Mall', '130', '$3,470', 'Card'],
      ],
    },
  },
  Sales: {
    icon: 'trending_up',
    badgeBg: 'bg-indigo-500 text-white',
    accent: '#4f46e5',
    accentSoft: '#c7d2fe',
    kpis: [
      { label: 'Total Sales', value: '$1.24M', delta: '+22%' },
      { label: 'Profit', value: '$412K', delta: '+19%' },
      { label: 'Margin', value: '33.2%', delta: '+1.4%' },
    ],
    primaryChart: {
      title: 'Quarterly Sales & Profit ($K)',
      kind: 'area',
      data: [
        { name: 'Q1', value: 240, value2: 78 },
        { name: 'Q2', value: 295, value2: 96 },
        { name: 'Q3', value: 330, value2: 112 },
        { name: 'Q4', value: 375, value2: 126 },
      ],
    },
    secondaryChart: {
      title: 'Sales by Region ($K)',
      kind: 'bar',
      data: [
        { name: 'North', value: 440, color: '#4f46e5' },
        { name: 'South', value: 410, color: '#006a61' },
        { name: 'Central', value: 390, color: '#6366f1' },
      ],
    },
    table: {
      columns: ['Retailer', 'Units', 'Sales', 'Margin'],
      rows: [
        ['Lucky Supermarket', '48,200', '$312,400', '35.8%'],
        ['Makro Cambodia', '41,600', '$264,100', '31.4%'],
        ['Chip Mong Retail', '34,900', '$218,500', '33.1%'],
      ],
    },
  },
  General: {
    icon: 'grid_view',
    badgeBg: 'bg-slate-600 text-white',
    accent: '#475569',
    accentSoft: '#cbd5e1',
    kpis: [
      { label: 'Records', value: '24.5K', delta: '100%' },
      { label: 'Columns', value: '18', delta: 'Auto' },
      { label: 'Quality', value: '98.4%', delta: 'Clean' },
    ],
    primaryChart: {
      title: 'Top Categories Distribution',
      kind: 'bar',
      data: [
        { name: 'Cat A', value: 420 },
        { name: 'Cat B', value: 310 },
        { name: 'Cat C', value: 240 },
        { name: 'Cat D', value: 190 },
      ],
    },
    secondaryChart: {
      title: 'Data Completeness',
      kind: 'donut',
      data: [
        { name: 'Valid', value: 98, color: '#006a61' },
        { name: 'Null', value: 2, color: '#cbd5e1' },
      ],
    },
    table: {
      columns: ['Column', 'Type', 'Fill Rate', 'Distinct'],
      rows: [
        ['order_date', 'DATE', '100%', '365'],
        ['amount_usd', 'NUMERIC', '99.8%', '4,120'],
        ['branch_name', 'TEXT', '100%', '12'],
      ],
    },
  },
};

export function sampleForTemplate(category: string): SampleTemplateData {
  return SAMPLE_BY_CATEGORY[category] ?? SAMPLE_BY_CATEGORY.General;
}

/** Compact real-data Recharts preview rendered directly inside each TemplateCard. */
export function MiniSampleDashboard({ category }: { category: string }) {
  const s = sampleForTemplate(category);
  return (
    <div className="flex flex-col gap-2 rounded-xl bg-surface-container-low/80 p-2.5 ring-1 ring-outline-variant/15">
      {/* Real Sample KPI Row */}
      <div className="grid grid-cols-3 gap-1.5">
        {s.kpis.map((k) => (
          <div key={k.label} className="rounded-lg bg-surface-container-lowest px-2 py-1.5 shadow-sm">
            <div className="truncate text-[10px] font-medium text-outline">{k.label}</div>
            <div className="truncate font-metric-display text-xs font-bold text-on-surface">{k.value}</div>
          </div>
        ))}
      </div>

      {/* Distinct Real Recharts Mini Visuals */}
      <div className="grid grid-cols-12 gap-1.5">
        <div className="col-span-8 h-20 rounded-lg bg-surface-container-lowest p-1.5 shadow-sm">
          <ResponsiveContainer width="100%" height="100%">
            {s.primaryChart.kind === 'area' ? (
              <AreaChart data={s.primaryChart.data} margin={{ top: 4, right: 4, left: 4, bottom: 0 }}>
                <Area type="monotone" dataKey="value" stroke={s.accent} fill={s.accentSoft} strokeWidth={2} isAnimationActive={false} />
                {s.primaryChart.data[0]?.value2 !== undefined && (
                  <Area type="monotone" dataKey="value2" stroke="#94a3b8" fill="transparent" strokeWidth={1.5} strokeDasharray="3 3" isAnimationActive={false} />
                )}
              </AreaChart>
            ) : s.primaryChart.kind === 'hbar' ? (
              <BarChart data={s.primaryChart.data} layout="vertical" margin={{ top: 2, right: 6, left: 2, bottom: 2 }}>
                <XAxis type="number" hide />
                <YAxis type="category" dataKey="name" width={42} tick={{ fontSize: 9, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <Bar dataKey="value" fill={s.accent} radius={[0, 3, 3, 0]} barSize={8} isAnimationActive={false} />
              </BarChart>
            ) : (
              <BarChart data={s.primaryChart.data} margin={{ top: 4, right: 4, left: 4, bottom: 0 }}>
                <XAxis dataKey="name" tick={{ fontSize: 9, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <Bar dataKey="value" fill={s.accent} radius={[3, 3, 0, 0]} maxBarSize={18} isAnimationActive={false} />
              </BarChart>
            )}
          </ResponsiveContainer>
        </div>

        <div className="col-span-4 h-20 rounded-lg bg-surface-container-lowest p-1 shadow-sm">
          <ResponsiveContainer width="100%" height="100%">
            {s.secondaryChart.kind === 'donut' ? (
              <PieChart>
                <Pie data={s.secondaryChart.data} dataKey="value" nameKey="name" innerRadius={16} outerRadius={28} stroke="none" isAnimationActive={false}>
                  {s.secondaryChart.data.map((d) => (
                    <Cell key={d.name} fill={d.color} />
                  ))}
                </Pie>
              </PieChart>
            ) : (
              <BarChart data={s.secondaryChart.data} margin={{ top: 4, right: 2, left: 2, bottom: 0 }}>
                <Bar dataKey="value" radius={[3, 3, 0, 0]} maxBarSize={14} isAnimationActive={false}>
                  {s.secondaryChart.data.map((d) => (
                    <Cell key={d.name} fill={d.color} />
                  ))}
                </Bar>
              </BarChart>
            )}
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}

/** Full-size interactive Sample-Data Dashboard Preview inside the Preview Modal. */
export function FullSampleDashboard({ category }: { category: string }) {
  const s = sampleForTemplate(category);
  return (
    <div className="flex flex-col gap-4 rounded-2xl bg-surface-container-low/70 p-4 ring-1 ring-outline-variant/20 sm:p-5">
      <div className="flex items-center justify-between text-xs">
        <span className="inline-flex items-center gap-1.5 font-semibold text-primary">
          <Icon name="visibility" className="text-[16px]" /> Live Sample Preview
        </span>
        <span className="rounded-full bg-surface-container-lowest px-2.5 py-0.5 font-code-mono text-[11px] text-outline">Sample Data</span>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-3 gap-3">
        {s.kpis.map((k) => (
          <div key={k.label} className="rounded-2xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
            <div className="text-xs font-semibold text-outline">{k.label}</div>
            <div className="mt-1 flex items-baseline justify-between gap-2">
              <span className="font-metric-display text-2xl font-bold text-on-surface">{k.value}</span>
              {k.delta && <span className="rounded-full bg-secondary-fixed/70 px-2 py-0.5 font-code-mono text-[11px] font-bold text-on-secondary-fixed">{k.delta}</span>}
            </div>
          </div>
        ))}
      </div>

      {/* Interactive Recharts Charts */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
        <div className="rounded-2xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15 md:col-span-7">
          <div className="mb-3 text-xs font-bold text-on-surface">{s.primaryChart.title}</div>
          <div className="h-48 w-full">
            <ResponsiveContainer width="100%" height="100%">
              {s.primaryChart.kind === 'area' ? (
                <AreaChart data={s.primaryChart.data}>
                  <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} width={34} />
                  <Tooltip />
                  <Area type="monotone" dataKey="value" stroke={s.accent} fill={s.accentSoft} strokeWidth={2.5} />
                  {s.primaryChart.data[0]?.value2 !== undefined && (
                    <Area type="monotone" dataKey="value2" stroke="#64748b" fill="transparent" strokeWidth={2} strokeDasharray="4 4" />
                  )}
                </AreaChart>
              ) : s.primaryChart.kind === 'hbar' ? (
                <BarChart data={s.primaryChart.data} layout="vertical">
                  <XAxis type="number" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                  <YAxis type="category" dataKey="name" width={68} tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                  <Tooltip />
                  <Bar dataKey="value" fill={s.accent} radius={[0, 6, 6, 0]} barSize={18} />
                </BarChart>
              ) : (
                <BarChart data={s.primaryChart.data}>
                  <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} width={34} />
                  <Tooltip />
                  <Bar dataKey="value" fill={s.accent} radius={[6, 6, 0, 0]} maxBarSize={32} />
                </BarChart>
              )}
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-2xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15 md:col-span-5">
          <div className="mb-3 text-xs font-bold text-on-surface">{s.secondaryChart.title}</div>
          <div className="h-36 w-full">
            <ResponsiveContainer width="100%" height="100%">
              {s.secondaryChart.kind === 'donut' ? (
                <PieChart>
                  <Tooltip />
                  <Pie data={s.secondaryChart.data} dataKey="value" nameKey="name" innerRadius={34} outerRadius={56} stroke="none">
                    {s.secondaryChart.data.map((d) => (
                      <Cell key={d.name} fill={d.color} />
                    ))}
                  </Pie>
                </PieChart>
              ) : (
                <BarChart data={s.secondaryChart.data}>
                  <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                  <Tooltip />
                  <Bar dataKey="value" radius={[6, 6, 0, 0]} maxBarSize={28}>
                    {s.secondaryChart.data.map((d) => (
                      <Cell key={d.name} fill={d.color} />
                    ))}
                  </Bar>
                </BarChart>
              )}
            </ResponsiveContainer>
          </div>
          <div className="mt-2 flex flex-wrap justify-center gap-2.5 text-[11px]">
            {s.secondaryChart.data.map((d) => (
              <span key={d.name} className="inline-flex items-center gap-1 font-semibold text-on-surface-variant">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: d.color }} />
                {d.name} ({d.value})
              </span>
            ))}
          </div>
        </div>
      </div>

      {/* Sample Table */}
      <div className="overflow-hidden rounded-2xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-outline-variant/15 bg-surface-container-low/60 font-semibold uppercase text-outline">
            <tr>
              {s.table.columns.map((c) => (
                <th key={c} className="px-4 py-2.5">{c}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-outline-variant/10">
            {s.table.rows.map((r, i) => (
              <tr key={i}>
                {r.map((cell, ci) => (
                  <td key={ci} className={cx('px-4 py-2.5', ci === 0 ? 'font-semibold text-on-surface' : 'font-code-mono text-on-surface-variant')}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
