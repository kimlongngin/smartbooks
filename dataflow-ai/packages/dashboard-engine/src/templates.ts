export type MetricFormat = 'currency' | 'number' | 'percent' | 'integer';

export interface TemplateKpi {
  key: string;
  title: string;
  metric: string;
  format: MetricFormat;
  icon?: string;
}
export interface TemplateChart {
  key: string;
  type: 'LINE' | 'AREA' | 'BAR' | 'HBAR' | 'DONUT';
  title: string;
  subtitle?: string;
  metrics: string[];
  dimension: string;
  limit?: number;
  sort?: 'metric_desc' | 'dimension_asc';
  layout: { x: number; y: number; w: number; h: number };
}
export interface GenericTemplateHints {
  maxKpis: number;
  maxCategoryCharts: number;
  includeTrend: boolean;
  includeQuality: boolean;
  includeTable: boolean;
  titleSuffix?: string;
  preferredMeasures?: string[];
  preferredDimensions?: string[];
  chartTypes?: ('BAR' | 'HBAR' | 'DONUT')[];
  currencyMeasures?: boolean;
}
export interface TemplateDefinition {
  domain: 'beverage_sales' | 'generic';
  requiredFields: string[];
  optionalFields: string[];
  kpis: TemplateKpi[];
  charts: TemplateChart[];
  table?: { key: string; title: string; columns: string[]; layout: { x: number; y: number; w: number; h: number } };
  filters: { field: string; label: string; type: 'DATE_RANGE' | 'MULTI_SELECT' }[];
  /** generic & SME adaptive templates: generation heuristics */
  generic?: GenericTemplateHints;
}

/** Executive Sales & Profit Analytics — mirrors stitch_reference/executive_sales_profit_analytics_dashboard */
export const EXECUTIVE_SALES_TEMPLATE: TemplateDefinition = {
  domain: 'beverage_sales',
  requiredFields: ['invoice_date', 'retailer', 'region', 'state', 'city', 'beverage_brand', 'price_per_unit', 'units_sold', 'total_sales', 'operating_profit'],
  optionalFields: ['retailer_id', 'operating_margin'],
  kpis: [
    { key: 'kpi_revenue', title: 'Total Revenue', metric: 'total_sales', format: 'currency', icon: 'payments' },
    { key: 'kpi_profit', title: 'Operating Profit', metric: 'operating_profit', format: 'currency', icon: 'account_balance_wallet' },
    { key: 'kpi_margin', title: 'Operating Margin', metric: 'operating_margin', format: 'percent', icon: 'percent' },
    { key: 'kpi_units', title: 'Units Sold', metric: 'units_sold', format: 'integer', icon: 'inventory_2' },
  ],
  charts: [
    {
      key: 'chart_trend',
      type: 'AREA',
      title: 'Revenue & Profit Trend',
      subtitle: 'Monthly total sales vs operating profit',
      metrics: ['total_sales', 'operating_profit'],
      dimension: 'month',
      sort: 'dimension_asc',
      layout: { x: 0, y: 2, w: 8, h: 4 },
    },
    {
      key: 'chart_region',
      type: 'DONUT',
      title: 'Sales by Region',
      subtitle: 'Share of total sales',
      metrics: ['total_sales'],
      dimension: 'region',
      sort: 'metric_desc',
      layout: { x: 8, y: 2, w: 4, h: 4 },
    },
    {
      key: 'chart_brand',
      type: 'BAR',
      title: 'Sales by Beverage Brand',
      subtitle: 'Total sales and operating profit per brand',
      metrics: ['total_sales', 'operating_profit'],
      dimension: 'beverage_brand',
      sort: 'metric_desc',
      limit: 12,
      layout: { x: 0, y: 6, w: 6, h: 4 },
    },
    {
      key: 'chart_retailer',
      type: 'HBAR',
      title: 'Retailer Performance Comparison',
      subtitle: 'Total sales and operating margin by retailer',
      metrics: ['total_sales', 'operating_margin'],
      dimension: 'retailer',
      sort: 'metric_desc',
      limit: 12,
      layout: { x: 6, y: 6, w: 6, h: 4 },
    },
  ],
  table: {
    key: 'table_records',
    title: 'Detailed Sales Records',
    columns: ['invoice_date', 'retailer', 'region', 'state', 'city', 'beverage_brand', 'price_per_unit', 'units_sold', 'total_sales', 'operating_profit', 'operating_margin'],
    layout: { x: 0, y: 10, w: 12, h: 6 },
  },
  filters: [
    { field: 'invoice_date', label: 'Invoice Date', type: 'DATE_RANGE' },
    { field: 'region', label: 'Region', type: 'MULTI_SELECT' },
    { field: 'state', label: 'State', type: 'MULTI_SELECT' },
    { field: 'retailer', label: 'Retailer', type: 'MULTI_SELECT' },
    { field: 'beverage_brand', label: 'Beverage Brand', type: 'MULTI_SELECT' },
  ],
};

export const SME_CASHFLOW_FINANCE_TEMPLATE: TemplateDefinition = {
  domain: 'generic',
  requiredFields: [],
  optionalFields: ['date', 'category', 'account', 'revenue', 'income', 'expense', 'cost', 'profit', 'amount', 'tax', 'payment_method'],
  kpis: [],
  charts: [],
  filters: [],
  generic: {
    maxKpis: 3,
    maxCategoryCharts: 3,
    includeTrend: true,
    includeQuality: false,
    includeTable: true,
    titleSuffix: 'Finance & Cashflow',
    preferredMeasures: ['revenue', 'income', 'sales', 'expense', 'cost', 'profit', 'net', 'amount', 'balance', 'tax', 'total'],
    preferredDimensions: ['category', 'account', 'department', 'payment', 'type', 'vendor', 'status', 'branch'],
    chartTypes: ['DONUT', 'BAR', 'HBAR'],
    currencyMeasures: true,
  },
};

export const SME_INVENTORY_STOCK_TEMPLATE: TemplateDefinition = {
  domain: 'generic',
  requiredFields: [],
  optionalFields: ['sku', 'product', 'category', 'warehouse', 'supplier', 'quantity', 'stock', 'unit_cost', 'unit_price', 'value', 'reorder_level'],
  kpis: [],
  charts: [],
  filters: [],
  generic: {
    maxKpis: 3,
    maxCategoryCharts: 3,
    includeTrend: true,
    includeQuality: true,
    includeTable: true,
    titleSuffix: 'Inventory & Stock Health',
    preferredMeasures: ['stock', 'qty', 'quantity', 'on_hand', 'value', 'total_value', 'cost', 'price', 'reorder', 'units'],
    preferredDimensions: ['warehouse', 'category', 'supplier', 'brand', 'location', 'status', 'product'],
    chartTypes: ['BAR', 'DONUT', 'HBAR'],
    currencyMeasures: false,
  },
};

export const SME_RETAIL_POS_TEMPLATE: TemplateDefinition = {
  domain: 'generic',
  requiredFields: [],
  optionalFields: ['order_date', 'store', 'branch', 'product', 'category', 'payment_method', 'quantity', 'total_sales', 'discount', 'profit'],
  kpis: [],
  charts: [],
  filters: [],
  generic: {
    maxKpis: 3,
    maxCategoryCharts: 3,
    includeTrend: true,
    includeQuality: false,
    includeTable: true,
    titleSuffix: 'Retail POS & Store Performance',
    preferredMeasures: ['total', 'sales', 'revenue', 'amount', 'profit', 'qty', 'quantity', 'units', 'discount', 'price'],
    preferredDimensions: ['store', 'branch', 'category', 'product', 'brand', 'payment', 'cashier', 'channel', 'region'],
    chartTypes: ['HBAR', 'DONUT', 'BAR'],
    currencyMeasures: true,
  },
};

export const SME_CRM_PIPELINE_TEMPLATE: TemplateDefinition = {
  domain: 'generic',
  requiredFields: [],
  optionalFields: ['created_date', 'customer', 'stage', 'source', 'channel', 'owner', 'region', 'deal_value', 'amount', 'probability'],
  kpis: [],
  charts: [],
  filters: [],
  generic: {
    maxKpis: 3,
    maxCategoryCharts: 3,
    includeTrend: true,
    includeQuality: false,
    includeTable: true,
    titleSuffix: 'CRM & Sales Pipeline',
    preferredMeasures: ['deal', 'value', 'amount', 'revenue', 'ltv', 'budget', 'contract', 'total', 'score'],
    preferredDimensions: ['stage', 'status', 'source', 'channel', 'owner', 'rep', 'segment', 'region', 'industry', 'country'],
    chartTypes: ['BAR', 'DONUT', 'HBAR'],
    currencyMeasures: true,
  },
};

export const SME_HR_PAYROLL_TEMPLATE: TemplateDefinition = {
  domain: 'generic',
  requiredFields: [],
  optionalFields: ['pay_date', 'department', 'role', 'location', 'employment_type', 'salary', 'gross_pay', 'net_pay', 'bonus', 'overtime', 'hours'],
  kpis: [],
  charts: [],
  filters: [],
  generic: {
    maxKpis: 3,
    maxCategoryCharts: 3,
    includeTrend: true,
    includeQuality: true,
    includeTable: true,
    titleSuffix: 'HR & Payroll Overview',
    preferredMeasures: ['salary', 'gross', 'net', 'pay', 'payroll', 'bonus', 'overtime', 'allowance', 'hours', 'days', 'leave'],
    preferredDimensions: ['department', 'role', 'position', 'title', 'location', 'branch', 'employment', 'status', 'gender'],
    chartTypes: ['BAR', 'DONUT', 'HBAR'],
    currencyMeasures: true,
  },
};

export const SME_PROCUREMENT_SUPPLIER_TEMPLATE: TemplateDefinition = {
  domain: 'generic',
  requiredFields: [],
  optionalFields: ['po_date', 'supplier', 'vendor', 'category', 'warehouse', 'status', 'spend', 'amount', 'cost', 'quantity', 'lead_time'],
  kpis: [],
  charts: [],
  filters: [],
  generic: {
    maxKpis: 3,
    maxCategoryCharts: 3,
    includeTrend: true,
    includeQuality: false,
    includeTable: true,
    titleSuffix: 'Procurement & Supplier Spend',
    preferredMeasures: ['spend', 'amount', 'total', 'cost', 'price', 'quantity', 'qty', 'lead_time', 'tax'],
    preferredDimensions: ['supplier', 'vendor', 'category', 'status', 'warehouse', 'department', 'currency', 'buyer'],
    chartTypes: ['HBAR', 'DONUT', 'BAR'],
    currencyMeasures: true,
  },
};

export const GENERIC_OVERVIEW_TEMPLATE: TemplateDefinition = {
  domain: 'generic',
  requiredFields: [],
  optionalFields: [],
  kpis: [],
  charts: [],
  filters: [],
  generic: { maxKpis: 3, maxCategoryCharts: 2, includeTrend: true, includeQuality: true, includeTable: true },
};

export const BUILTIN_TEMPLATES = [
  {
    key: 'executive_sales',
    name: 'Executive Sales & Profit Analytics',
    description: 'Revenue, profit, margin and units KPIs with trend, region, brand and retailer breakdowns for beverage sales data.',
    category: 'Sales',
    definition: EXECUTIVE_SALES_TEMPLATE,
  },
  {
    key: 'sme_cashflow_finance',
    name: 'SME Finance & Cashflow Tracker',
    description: 'Track revenue, operating expenses, net profit, and monthly cashflow trends across accounts, categories, and payment methods.',
    category: 'Finance',
    definition: SME_CASHFLOW_FINANCE_TEMPLATE,
  },
  {
    key: 'sme_inventory_stock',
    name: 'Inventory, Stock & Warehouse Health',
    description: 'Monitor stock quantities, inventory valuation, warehouse distribution, supplier share, and data quality across SKUs.',
    category: 'Inventory',
    definition: SME_INVENTORY_STOCK_TEMPLATE,
  },
  {
    key: 'sme_retail_pos',
    name: 'Retail POS & Store Performance',
    description: 'Compare store/branch revenue, product category mix, payment channels, and monthly sales velocity for retail SMEs.',
    category: 'Retail',
    definition: SME_RETAIL_POS_TEMPLATE,
  },
  {
    key: 'sme_crm_pipeline',
    name: 'CRM & Customer Sales Pipeline',
    description: 'Analyze deal value by pipeline stage, lead source share, sales rep performance, and monthly revenue momentum.',
    category: 'CRM',
    definition: SME_CRM_PIPELINE_TEMPLATE,
  },
  {
    key: 'sme_hr_payroll',
    name: 'HR Headcount & Payroll Overview',
    description: 'Visualize salary and payroll totals by department, headcount distribution by role/location, and monthly payroll trends.',
    category: 'HR & Payroll',
    definition: SME_HR_PAYROLL_TEMPLATE,
  },
  {
    key: 'sme_procurement_suppliers',
    name: 'Procurement & Supplier Spend',
    description: 'Track purchase order spend by supplier, category share, order status, and monthly purchasing trends.',
    category: 'Procurement',
    definition: SME_PROCUREMENT_SUPPLIER_TEMPLATE,
  },
  {
    key: 'generic_overview',
    name: 'Generic Dataset Overview',
    description: 'Record counts, numeric summaries, category distributions, optional date trend and data-quality statistics for any tabular dataset.',
    category: 'General',
    definition: GENERIC_OVERVIEW_TEMPLATE,
  },
];
