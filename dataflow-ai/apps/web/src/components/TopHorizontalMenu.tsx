import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { cx } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { Icon } from "./ui";


/** Menu items that need a plan feature (not a whole module), with the cheapest plan that has it. */
const FEATURE_BY_PATH: Record<string, { feature: string; plan: { en: string; km: string } }> = {
  "/app/commerce?tab=table_qr": { feature: "tableOrdering", plan: { en: "Starter", km: "ចាប់ផ្តើម" } },
  "/app/reports/scheduled": { feature: "scheduledReports", plan: { en: "Business", km: "អាជីវកម្ម" } },
  "/app/reports/statement-writer": { feature: "customReports", plan: { en: "Pro", km: "អាជីវកម្មខ្ពស់" } },
  "/app/reports/combine": { feature: "customReports", plan: { en: "Pro", km: "អាជីវកម្មខ្ពស់" } },
};

/** Cheapest plan that includes a module (shown on locked menu items). */
const MODULE_MIN_PLAN: Record<string, { en: string; km: string }> = {
  social_commerce: { en: "Starter", km: "ចាប់ផ្តើម" },
  accounting_finance: { en: "Business", km: "អាជីវកម្ម" },
  payroll_hr: { en: "Business", km: "អាជីវកម្ម" },
  crm: { en: "Business", km: "អាជីវកម្ម" },
  education: { en: "Business", km: "អាជីវកម្ម" },
  smart_forms: { en: "Business", km: "អាជីវកម្ម" },
  meetings: { en: "Business", km: "អាជីវកម្ម" },
  ai_services: { en: "Business", km: "អាជីវកម្ម" },
  api_integration: { en: "Pro", km: "អាជីវកម្មខ្ពស់" },
};

type TopMenuKey = "lists" | "sales" | "customers" | "vendors" | "banking" | "reports";

interface MenuEntry {
  to: string;
  label: string;
  labelKm: string;
  hint: string;
  hintKm: string;
  icon: string;
  shortcut?: string;
  moduleCode?: string;
}

interface MenuSection {
  heading: string;
  headingKm: string;
  entries: MenuEntry[];
  /** Show under the section before it, in the same column, instead of starting a new column. */
  sameColumn?: boolean;
}

interface TopMenuDef {
  key: TopMenuKey;
  label: string;
  labelKm: string;
  icon: string;
  /** icon tile colours */
  accentCls: string;
  sections: MenuSection[];
}

interface MenuTheme {
  /** button at rest */
  idle: string;
  /** button while its menu is open */
  open: string;
  /** button when the current page is in this menu */
  current: string;
  /** coloured tile behind the button icon */
  tile: string;
  /** panel top bar */
  bar: string;
  /** section headings inside the panel */
  heading: string;
  /** hovered / current item inside the panel */
  itemHover: string;
  itemActive: string;
  itemActiveTile: string;
}

const THEMES: Record<TopMenuKey, MenuTheme> = {
  lists: {
    idle: "text-slate-600 hover:bg-slate-100/90 hover:text-slate-900",
    open: "bg-slate-900 text-white shadow-sm",
    current: "bg-slate-100 text-slate-900 font-bold",
    tile: "text-slate-500",
    bar: "from-slate-800 to-slate-700",
    heading: "text-slate-700 border-slate-200",
    itemHover: "hover:bg-slate-50",
    itemActive: "bg-slate-100 ring-1 ring-slate-200",
    itemActiveTile: "bg-slate-800 text-white",
  },
  sales: {
    idle: "text-slate-600 hover:bg-slate-100/90 hover:text-slate-900",
    open: "bg-slate-900 text-white shadow-sm",
    current: "bg-rose-50 text-rose-700 font-bold",
    tile: "text-rose-500",
    bar: "from-rose-600 to-pink-600",
    heading: "text-rose-700 border-rose-100",
    itemHover: "hover:bg-rose-50/70",
    itemActive: "bg-rose-50 ring-1 ring-rose-200",
    itemActiveTile: "bg-rose-600 text-white",
  },
  customers: {
    idle: "text-slate-600 hover:bg-slate-100/90 hover:text-slate-900",
    open: "bg-slate-900 text-white shadow-sm",
    current: "bg-blue-50 text-blue-700 font-bold",
    tile: "text-blue-600",
    bar: "from-blue-600 to-sky-600",
    heading: "text-blue-700 border-blue-100",
    itemHover: "hover:bg-blue-50/70",
    itemActive: "bg-blue-50 ring-1 ring-blue-200",
    itemActiveTile: "bg-blue-600 text-white",
  },
  vendors: {
    idle: "text-slate-600 hover:bg-slate-100/90 hover:text-slate-900",
    open: "bg-slate-900 text-white shadow-sm",
    current: "bg-amber-50 text-amber-800 font-bold",
    tile: "text-amber-600",
    bar: "from-amber-600 to-orange-500",
    heading: "text-amber-700 border-amber-100",
    itemHover: "hover:bg-amber-50/70",
    itemActive: "bg-amber-50 ring-1 ring-amber-200",
    itemActiveTile: "bg-amber-500 text-white",
  },
  banking: {
    idle: "text-slate-600 hover:bg-slate-100/90 hover:text-slate-900",
    open: "bg-slate-900 text-white shadow-sm",
    current: "bg-indigo-50 text-indigo-700 font-bold",
    tile: "text-indigo-600",
    bar: "from-indigo-600 to-violet-600",
    heading: "text-indigo-700 border-indigo-100",
    itemHover: "hover:bg-indigo-50/70",
    itemActive: "bg-indigo-50 ring-1 ring-indigo-200",
    itemActiveTile: "bg-indigo-600 text-white",
  },
  reports: {
    idle: "text-slate-600 hover:bg-slate-100/90 hover:text-slate-900",
    open: "bg-slate-900 text-white shadow-sm",
    current: "bg-emerald-50 text-emerald-700 font-bold",
    tile: "text-emerald-600",
    bar: "from-emerald-600 to-teal-600",
    heading: "text-emerald-700 border-emerald-100",
    itemHover: "hover:bg-emerald-50/70",
    itemActive: "bg-emerald-50 ring-1 ring-emerald-200",
    itemActiveTile: "bg-emerald-600 text-white",
  },
};

const TOP_MENUS: TopMenuDef[] = [
  {
    key: "lists",
    label: "Lists",
    labelKm: "បញ្ជី",
    icon: "list_alt",
    accentCls: "text-slate-700 bg-slate-100",
    sections: [
      {
        heading: "1 · Foundation (set up first)",
        headingKm: "១ · មូលដ្ឋាន (រៀបចំមុនគេ)",
        entries: [
          {
            to: "/app/lists",
            label: "Lists setup checklist",
            labelKm: "បញ្ជីត្រួតពិនិត្យការរៀបចំ",
            hint: "The setup order · what is done, what is missing",
            hintKm: "លំដាប់រៀបចំ · អ្វីរួចហើយ អ្វីនៅខ្វះ",
            icon: "checklist",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/accounting/coa",
            label: "Chart of Accounts",
            labelKm: "តារាងគណនី",
            hint: "Every account: assets, income, expenses…",
            hintKm: "គណនីទាំងអស់៖ ទ្រព្យ ចំណូល ចំណាយ…",
            icon: "account_tree",
            shortcut: "Ctrl+A",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/stock/products",
            label: "Item List",
            labelKm: "បញ្ជីទំនិញ",
            hint: "What you sell and buy, linked to its accounts",
            hintKm: "អ្វីដែលលក់ និងទិញ ភ្ជាប់នឹងគណនី",
            icon: "inventory_2",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/lists/fixed-assets",
            label: "Fixed Asset Item List",
            labelKm: "បញ្ជីទ្រព្យសកម្មថេរ",
            hint: "Asset register · monthly depreciation",
            hintKm: "បញ្ជីទ្រព្យ · រំលោះប្រចាំខែ",
            icon: "domain",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/tax",
            label: "Sales Tax Codes",
            labelKm: "កូដពន្ធលើការលក់",
            hint: "VAT 10% · exempt · zero-rated",
            hintKm: "អាករ 10% · លើកលែង · អត្រាសូន្យ",
            icon: "percent",
            moduleCode: "accounting_finance",
          },
        ],
      },
      {
        heading: "2 · Customers, vendors & pricing",
        headingKm: "២ · អតិថិជន អ្នកផ្គត់ផ្គង់ និងតម្លៃ",
        entries: [
          {
            to: "/app/lists/profiles",
            label: "Customer & Vendor Profile Lists",
            labelKm: "បញ្ជីប្រវត្តិរូបអតិថិជន និងអ្នកផ្គត់ផ្គង់",
            hint: "Types · payment terms · sales reps",
            hintKm: "ប្រភេទ · លក្ខខណ្ឌបង់ប្រាក់ · អ្នកលក់",
            icon: "badge",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/customers/pricing",
            label: "Price Level List",
            labelKm: "បញ្ជីកម្រិតតម្លៃ",
            hint: "Wholesale −10%, VIP prices… by customer type",
            hintKm: "លក់ដុំ −10% តម្លៃ VIP… តាមប្រភេទអតិថិជន",
            icon: "sell",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/lists/billing-rates",
            label: "Billing Rate Level List",
            labelKm: "បញ្ជីអត្រាគិតថ្លៃ",
            hint: "Hourly rate per employee or vendor",
            hintKm: "អត្រាក្នុងមួយម៉ោងតាមបុគ្គលិក ឬអ្នកផ្គត់ផ្គង់",
            icon: "schedule",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/banking/other-names",
            label: "Other Names List",
            labelKm: "បញ្ជីឈ្មោះផ្សេងៗ",
            hint: "Payees that are not customers or vendors",
            hintKm: "អ្នកទទួលប្រាក់ដែលមិនមែនអតិថិជន ឬអ្នកផ្គត់ផ្គង់",
            icon: "contacts",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/templates",
            label: "Templates",
            labelKm: "គំរូឯកសារ",
            hint: "Invoice, estimate and PO layouts",
            hintKm: "ទម្រង់វិក្កយបត្រ សម្រង់តម្លៃ និងបញ្ជាទិញ",
            icon: "description",
            moduleCode: "sales_commerce",
          },
        ],
      },
      {
        heading: "3 · Recurring & bulk",
        headingKm: "៣ · ប្រតិបត្តិការដដែលៗ និងច្រើនក្នុងពេលតែមួយ",
        entries: [
          {
            to: "/app/lists/memorized",
            label: "Memorized Transaction List",
            labelKm: "បញ្ជីប្រតិបត្តិការចងចាំ",
            hint: "Monthly rent, accruals, depreciation…",
            hintKm: "ថ្លៃជួលប្រចាំខែ ការកត់ត្រាបង្គរ រំលោះ…",
            icon: "event_repeat",
            shortcut: "Ctrl+T",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/lists/bulk",
            label: "Add/Edit Multiple List Entries",
            labelKm: "បន្ថែម/កែច្រើនក្នុងពេលតែមួយ",
            hint: "Grid for customers, vendors, items · paste from Excel",
            hintKm: "តារាងសម្រាប់អតិថិជន អ្នកផ្គត់ផ្គង់ ទំនិញ · បិទភ្ជាប់ពី Excel",
            icon: "table_rows",
            moduleCode: "sales_commerce",
          },
        ],
      },
    ],
  },
  {
    key: "sales",
    label: "Sales",
    labelKm: "ការលក់",
    icon: "storefront",
    accentCls: "text-rose-600 bg-rose-50",
    sections: [
      {
        heading: "Sell",
        headingKm: "លក់",
        entries: [
          {
            to: "/app/commerce",
            label: "Sales & Commerce",
            labelKm: "ការលក់ & ពាណិជ្ជកម្ម",
            hint: "Products, stock & orders",
            hintKm: "ផលិតផល ស្តុក & ការបញ្ជាទិញ",
            icon: "storefront",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/sales-invoices?tab=pos",
            label: "Point of sale (POS)",
            labelKm: "លក់នៅបញ្ជរ (POS)",
            hint: "Sell at the counter, scan & print",
            hintKm: "លក់នៅបញ្ជរ ស្កេន & បោះពុម្ព",
            icon: "point_of_sale",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/commerce?tab=table_qr",
            label: "Table QR ordering",
            labelKm: "កុម្ម៉ង់តាម QR តុ",
            hint: "Customers scan to order",
            hintKm: "អតិថិជនស្កេនដើម្បីកុម្ម៉ង់",
            icon: "table_restaurant",
            moduleCode: "sales_commerce",
          },
        ],
      },
      {
        heading: "Chat, social & AI",
        headingKm: "សារ សង្គម & AI",
        entries: [
          {
            to: "/app/sales-inbox",
            label: "Sales inbox",
            labelKm: "ប្រអប់សារលក់",
            hint: "Live chats & comments",
            hintKm: "សារផ្ទាល់ & មតិយោបល់",
            icon: "forum",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/sales/ai-agent",
            label: "AI Sales Studio",
            labelKm: "ស្ទូឌីយោលក់ AI",
            hint: "AI replies, orders & KHQR",
            hintKm: "AI ឆ្លើយតប ការបញ្ជាទិញ & KHQR",
            icon: "smart_toy",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/social",
            label: "Social media posts",
            labelKm: "ការបង្ហោះបណ្តាញសង្គម",
            hint: "Post once to every channel",
            hintKm: "បង្ហោះម្តងទៅគ្រប់បណ្តាញ",
            icon: "campaign",
            moduleCode: "social_commerce",
          },
        ],
      },
    ],
  },
  {
    key: "customers",
    label: "Customers",
    labelKm: "អតិថិជន",
    icon: "groups",
    accentCls: "text-blue-600 bg-blue-50",
    sections: [
      {
        heading: "1 · Master data (set up first)",
        headingKm: "១ · ទិន្នន័យមូលដ្ឋាន (រៀបចំមុន)",
        entries: [
          {
            to: "/app/crm/customers",
            label: "Customer Center",
            labelKm: "មជ្ឈមណ្ឌលអតិថិជន",
            hint: "Contacts, terms, credit limits & history",
            hintKm: "ទំនាក់ទំនង លក្ខខណ្ឌ ដែនកំណត់ & ប្រវត្តិ",
            icon: "groups",
            shortcut: "Ctrl+J",
            moduleCode: "crm",
          },
          {
            to: "/app/crm/leads",
            label: "Lead Center",
            labelKm: "មជ្ឈមណ្ឌលលីដ",
            hint: "Prospects → convert to customer on sale",
            hintKm: "អតិថិជនសក្តានុពល → ក្លាយជាអតិថិជនពេលទិញ",
            icon: "person_search",
            moduleCode: "crm",
          },
          {
            to: "/app/stock/products",
            label: "Item List",
            labelKm: "បញ្ជីទំនិញ & សេវា",
            hint: "Products, services & Income/COGS/Stock GL",
            hintKm: "ផលិតផល សេវា និងគណនីចំណូល/ថ្លៃដើម/ស្តុក",
            icon: "inventory_2",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/customers/pricing",
            label: "Item Prices & Pricing Rules",
            labelKm: "ប្តូរតម្លៃ & ច្បាប់តម្លៃ",
            hint: "Bulk price updates & customer/date discounts",
            hintKm: "ប្តូរតម្លៃច្រើន & បញ្ចុះតម្លៃតាមអតិថិជន/ថ្ងៃ",
            icon: "sell",
            moduleCode: "sales_commerce",
          },
        ],
      },
      {
        heading: "2 · Pre-sale (non-posting)",
        headingKm: "២ · មុនការលក់ (មិនទាន់ចូល GL)",
        entries: [
          {
            to: "/app/commerce?tab=quotations",
            label: "Create Estimates",
            labelKm: "បង្កើតសម្រង់តម្លៃ",
            hint: "Quotation sent to customer (no GL entry)",
            hintKm: "សម្រង់តម្លៃជូនអតិថិជន (មិនទាន់ចូល GL)",
            icon: "request_quote",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/commerce?tab=orders",
            label: "Create Sales Orders",
            labelKm: "បង្កើតការបញ្ជាទិញ",
            hint: "Confirmed order · reserves commitment",
            hintKm: "ការបញ្ជាទិញដែលអតិថិជនបញ្ជាក់",
            icon: "shopping_cart",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/sales/fulfillment",
            label: "Fulfillment Worksheet",
            labelKm: "តារាងរៀបចំដឹកជញ្ជូន",
            hint: "Open orders shippable with stock on hand",
            hintKm: "ការបញ្ជាទិញដែលអាចដឹកជាមួយស្តុកនៅសល់",
            icon: "inventory",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/sales/deliveries",
            label: "Deliveries",
            labelKm: "ការដឹកជញ្ជូន",
            hint: "Send, track & confirm delivered",
            hintKm: "ផ្ញើ តាមដាន និងបញ្ជាក់ថាដល់",
            icon: "local_shipping",
            moduleCode: "sales_commerce",
          },
        ],
      },
      {
        heading: "3 · Billing (posting)",
        headingKm: "៣ · ចេញវិក្កយបត្រ (ចូល GL)",
        entries: [
          {
            to: "/app/sales-invoices?tab=invoices",
            label: "Create Invoices",
            labelKm: "បង្កើតវិក្កយបត្រ",
            hint: "Credit sale · Dr A/R / Cr Sales (+ VAT & COGS)",
            hintKm: "លក់ជំពាក់ · Dr A/R / Cr លក់ (+ VAT & ថ្លៃដើម)",
            icon: "receipt_long",
            shortcut: "Ctrl+I",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/customers/batch-invoices",
            label: "Create Batch Invoices",
            labelKm: "វិក្កយបត្រច្រើន",
            hint: "Same charge to many customers at once",
            hintKm: "គិតថ្លៃដូចគ្នាទៅអតិថិជនច្រើននាក់",
            icon: "library_add",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/sales-invoices?tab=receipts",
            label: "Enter Sales Receipts",
            labelKm: "បង្កាន់ដៃលក់សាច់ប្រាក់",
            hint: "Cash sale paid now · Dr Cash/Bank / Cr Sales",
            hintKm: "លក់បង់ភ្លាម · Dr សាច់ប្រាក់ / Cr លក់",
            icon: "receipt",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/customers/statement-charges",
            label: "Enter Statement Charges",
            labelKm: "ការគិតថ្លៃរបាយការណ៍",
            hint: "Recurring account charges · Dr A/R / Cr Income",
            hintKm: "គិតថ្លៃប្រចាំខែចូលគណនី · Dr A/R / Cr ចំណូល",
            icon: "post_add",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/customers/time-entries",
            label: "Enter Time",
            labelKm: "កត់ត្រាម៉ោងការងារ",
            hint: "Billable hours → invoice (no GL until billed)",
            hintKm: "ម៉ោងការងារ → ចេញវិក្កយបត្រ (មិនចូល GL មុន)",
            icon: "schedule",
            moduleCode: "sales_commerce",
          },
        ],
      },
      {
        heading: "4 · Collection & follow-up",
        headingKm: "៤ · ប្រមូលប្រាក់ & តាមដាន",
        entries: [
          {
            to: "/app/customers/statements",
            label: "Create Statements",
            labelKm: "បង្កើតរបាយការណ៍គណនី",
            hint: "Periodic account statement (non-posting)",
            hintKm: "របាយការណ៍គណនីអតិថិជន (មិនចូល GL)",
            icon: "description",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/customers/finance-charges",
            label: "Assess Finance Charges",
            labelKm: "គិតការប្រាក់យឺត",
            hint: "Overdue interest · Dr A/R / Cr Finance Income",
            hintKm: "ការប្រាក់លើប្រាក់យឺត · Dr A/R / Cr ចំណូលការប្រាក់",
            icon: "percent",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/accounting/ar",
            label: "Receive Payments",
            labelKm: "ទទួលការបង់ប្រាក់",
            hint: "Apply cash to invoices · Dr Bank / Cr A/R",
            hintKm: "ទទួលប្រាក់លើវិក្កយបត្រ · Dr ធនាគារ / Cr A/R",
            icon: "account_balance_wallet",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/commerce?tab=orders",
            label: "Credit Memos / Refunds",
            labelKm: "កំណត់ត្រាឥណទាន / សងប្រាក់",
            hint: "Returns · Dr Sales Returns / Cr A/R → Refund",
            hintKm: "ទំនិញប្រគល់វិញ · Dr ប្រគល់ / Cr A/R → សងប្រាក់",
            icon: "assignment_return",
            moduleCode: "sales_commerce",
          },
        ],
      },
      {
        heading: "5 · Monitoring",
        headingKm: "៥ · តាមដានចំណូល",
        entries: [
          {
            to: "/app/customers/income-tracker",
            label: "Income Tracker",
            labelKm: "តាមដានចំណូល",
            hint: "Unbilled · unpaid · overdue · paid",
            hintKm: "មិនទាន់ចេញ · មិនទាន់បង់ · ហួស · បានបង់",
            icon: "query_stats",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/sales-invoices?tab=unpaid",
            label: "Unpaid Invoices",
            labelKm: "វិក្កយបត្រមិនទាន់បង់",
            hint: "Follow up on open balances",
            hintKm: "តាមដានប្រាក់នៅជំពាក់",
            icon: "pending_actions",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/commerce?tab=payments",
            label: "Payments Received",
            labelKm: "ប្រាក់បានទទួល",
            hint: "Cash, bank & KHQR receipts",
            hintKm: "សាច់ប្រាក់ ធនាគារ & KHQR",
            icon: "payments",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/crm/tasks",
            label: "Follow-ups",
            labelKm: "ការតាមដាន",
            hint: "Calls & reminders",
            hintKm: "ការហៅ & ការរំលឹក",
            icon: "task_alt",
            moduleCode: "crm",
          },
        ],
      },
    ],
  },
  {
    key: "vendors",
    label: "Vendors",
    labelKm: "អ្នកផ្គត់ផ្គង់",
    icon: "local_shipping",
    accentCls: "text-amber-600 bg-amber-50",
    sections: [
      {
        heading: "1 · Vendor Center",
        headingKm: "១ · មជ្ឈមណ្ឌលអ្នកផ្គត់ផ្គង់",
        entries: [
          {
            to: "/app/vendors/center",
            label: "Vendor Center",
            labelKm: "មជ្ឈមណ្ឌលអ្នកផ្គត់ផ្គង់",
            hint: "Vendors, balances, history & terms",
            hintKm: "អ្នកផ្គត់ផ្គង់ សមតុល្យ ប្រវត្តិ & លក្ខខណ្ឌ",
            icon: "storefront",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/vendors/tracker",
            label: "Bill Tracker",
            labelKm: "តាមដានវិក្កយបត្រទិញ",
            hint: "POs, received, open, overdue & paid",
            hintKm: "PO ទទួល មិនទាន់បង់ ហួស & បានបង់",
            icon: "dashboard",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/stock/products",
            label: "Item List",
            labelKm: "បញ្ជីទំនិញ & សេវា",
            hint: "Products, services & their accounts",
            hintKm: "ផលិតផល សេវា និងគណនី",
            icon: "inventory_2",
            moduleCode: "sales_commerce",
          },
        ],
      },
      {
        heading: "2 · Bills & Pay",
        headingKm: "២ · វិក្កយបត្រ & បង់ប្រាក់",
        entries: [
          {
            to: "/app/vendors/enter-bill",
            label: "Enter Bills",
            labelKm: "បញ្ចូលវិក្កយបត្រទិញ",
            hint: "Expenses or items · Dr expense / Cr A/P",
            hintKm: "ចំណាយ ឬទំនិញ · Dr ចំណាយ / Cr A/P",
            icon: "receipt_long",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/vendors/pay-bills",
            label: "Pay Bills",
            labelKm: "បង់វិក្កយបត្រ",
            hint: "Many bills at once · Dr A/P / Cr bank",
            hintKm: "បង់ច្រើនក្នុងពេលតែមួយ · Dr A/P / Cr ធនាគារ",
            icon: "payments",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/vendors/enter-bill?paid=1",
            label: "Write Checks",
            labelKm: "ចេញសែក / បង់ភ្លាម",
            hint: "Bought and paid on the spot",
            hintKm: "ទិញ ហើយបង់ភ្លាម",
            icon: "edit_note",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/tax",
            label: "Sales Tax / VAT",
            labelKm: "ពន្ធលើការលក់ / VAT",
            hint: "Input / output VAT & tax returns",
            hintKm: "VAT ទិញ-លក់ & លិខិតប្រកាសពន្ធ",
            icon: "account_balance",
            moduleCode: "accounting_finance",
          },
        ],
      },
      {
        heading: "3 · Purchase Orders & Receiving",
        headingKm: "៣ · បញ្ជាទិញ & ទទួលទំនិញ",
        entries: [
          {
            to: "/app/vendors/orders",
            label: "Create Purchase Orders",
            labelKm: "បង្កើតប័ណ្ណបញ្ជាទិញ (PO)",
            hint: "No posting · ordered / received / billed",
            hintKm: "មិនចូលបញ្ជី · កុម្ម៉ង់ / ទទួល / វិក្កយបត្រ",
            icon: "shopping_bag",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/vendors/receive-bill",
            label: "Receive Items and Enter Bill",
            labelKm: "ទទួលទំនិញ និងបញ្ចូលវិក្កយបត្រ",
            hint: "Goods and bill arrive together",
            hintKm: "ទំនិញ និងវិក្កយបត្រមកជាមួយគ្នា",
            icon: "add_shopping_cart",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/vendors/receive",
            label: "Receive Items",
            labelKm: "ទទួលទំនិញ",
            hint: "Goods first, bill later",
            hintKm: "ទំនិញមកមុន វិក្កយបត្រមកក្រោយ",
            icon: "move_to_inbox",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/vendors/bill-received",
            label: "Enter Bill for Received Items",
            labelKm: "បញ្ចូលវិក្កយបត្រសម្រាប់ទំនិញទទួល",
            hint: "Bill goods already received · price check",
            hintKm: "វិក្កយបត្រសម្រាប់ទំនិញបានទទួល · ពិនិត្យតម្លៃ",
            icon: "fact_check",
            moduleCode: "accounting_finance",
          },
        ],
      },
      {
        heading: "4 · Inventory & Reports",
        headingKm: "៤ · ស្តុក & របាយការណ៍",
        entries: [
          {
            to: "/app/stock",
            label: "Inventory Activities",
            labelKm: "សកម្មភាពស្តុក",
            hint: "Stock on hand, transfers, counts & adjustments",
            hintKm: "ស្តុក ផ្ទេរ រាប់ និងកែសម្រួល",
            icon: "warehouse",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/vendors/returns",
            label: "Returns & Vendor Credits",
            labelKm: "ប្រគល់ទំនិញ & ឥណទាន",
            hint: "Send goods back · Dr A/P / Cr stock",
            hintKm: "ប្រគល់ទំនិញ · Dr A/P / Cr ស្តុក",
            icon: "assignment_return",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/vendors/ap-reports",
            label: "A/P Aging & Vendor Balance",
            labelKm: "អាយុបំណុល & សមតុល្យអ្នកផ្គត់ផ្គង់",
            hint: "Aging summary / detail, unpaid bills",
            hintKm: "សង្ខេប / លម្អិត វិក្កយបត្រមិនទាន់បង់",
            icon: "bar_chart",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/vendors/requests",
            label: "Purchase Requests & RFQ",
            labelKm: "សំណើទិញ & សម្រង់តម្លៃ",
            hint: "Staff requests & compare quotes",
            hintKm: "សំណើបុគ្គលិក & ប្រៀបធៀបតម្លៃ",
            icon: "assignment",
            moduleCode: "accounting_finance",
          },
        ],
      },
    ],
  },
  {
    key: "banking",
    label: "Banking",
    labelKm: "ធនាគារ",
    icon: "account_balance",
    accentCls: "text-indigo-600 bg-indigo-50",
    sections: [
      {
        heading: "1 · Spend, Cards & Register",
        headingKm: "១ · ចំណាយ ប័ណ្ណ និងបញ្ជីធនាគារ",
        entries: [
          {
            to: "/app/banking",
            label: "Banking Dashboard",
            labelKm: "ផ្ទាំងគ្រប់គ្រងធនាគារ",
            hint: "Cash, banks, wallets & flow overview",
            hintKm: "សាច់ប្រាក់ ធនាគារ កាបូបឌីជីថល និងលំហូរប្រាក់",
            icon: "account_balance",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/banking/checks",
            label: "Write Checks",
            labelKm: "សរសេរមូលប្បទានប័ត្រ / បង់ផ្ទាល់",
            hint: "Pay on the spot · Dr Expense / Cr Bank",
            hintKm: "បង់ប្រាក់ភ្លាមៗ · Dr ចំណាយ / Cr ធនាគារ",
            icon: "edit_document",
            shortcut: "Ctrl+W",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/banking/credit-cards",
            label: "Enter Credit Card Charges",
            labelKm: "កត់ត្រាការចំណាយប័ណ្ណឥណទាន",
            hint: "Company card purchase · Dr Expense / Cr Card",
            hintKm: "ទិញតាមប័ណ្ណក្រុមហ៊ុន · Dr ចំណាយ / Cr ប័ណ្ណ",
            icon: "credit_card",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/banking/register",
            label: "Use Register",
            labelKm: "បញ្ជីចលនាគណនីធនាគារ",
            hint: "Bank ledger with running balance",
            hintKm: "សៀវភៅធនាគារដែលមានសមតុល្យបន្ត",
            icon: "menu_book",
            shortcut: "Ctrl+R",
            moduleCode: "accounting_finance",
          },
        ],
      },
      {
        heading: "2 · Deposits, Transfers & Reconcile",
        headingKm: "២ · ដាក់ប្រាក់ ផ្ទេរប្រាក់ និងផ្ទៀងផ្ទាត់",
        entries: [
          {
            to: "/app/banking/deposits",
            label: "Make Deposits",
            labelKm: "ដាក់ប្រាក់ចូលធនាគារ",
            hint: "Group Undeposited Funds into bank slip",
            hintKm: "ប្រមូលប្រាក់មិនទាន់ដាក់ ចូលធនាគារ",
            icon: "savings",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/banking/transfers",
            label: "Transfer Funds",
            labelKm: "ផ្ទេរប្រាក់រវាងគណនី",
            hint: "Move between own accounts (USD/KHR/Cash)",
            hintKm: "ផ្ទេររវាងគណនីខ្លួនឯង (Dr Bank B / Cr Bank A)",
            icon: "swap_horiz",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/banking/reconcile",
            label: "Reconcile",
            labelKm: "ផ្ទៀងផ្ទាត់របាយការណ៍ធនាគារ",
            hint: "Agree book to statement · Difference = 0.00",
            hintKm: "ផ្ទៀងផ្ទាត់សៀវភៅ និងធនាគារ · ផលសង = 0.00",
            icon: "fact_check",
            moduleCode: "accounting_finance",
          },
        ],
      },
      {
        heading: "3 · Feeds, Loans & Lists",
        headingKm: "៣ · នាំចូល កម្ចី និងឈ្មោះផ្សេងៗ",
        entries: [
          {
            to: "/app/banking/feeds",
            label: "Bank Feeds",
            labelKm: "នាំចូលប្រតិបត្តិការធនាគារ",
            hint: "Import CSV/statement lines & match",
            hintKm: "នាំចូល CSV/របាយការណ៍ធនាគារ និងផ្គូផ្គង",
            icon: "cloud_sync",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/banking/loans",
            label: "Loan Manager",
            labelKm: "គ្រប់គ្រងប្រាក់កម្ចី",
            hint: "Amortization schedule · Principal + Interest",
            hintKm: "កាលវិភាគសង · ប្រាក់ដើម + ការប្រាក់",
            icon: "request_quote",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/banking/other-names",
            label: "Other Names List",
            labelKm: "បញ្ជីឈ្មោះផ្សេងៗ",
            hint: "Owners, partners, lenders & one-off payees",
            hintKm: "ម្ចាស់ ដៃគូ អ្នកផ្តល់កម្ចី ឬអ្នកទទួលផ្សេងៗ",
            icon: "contacts",
            moduleCode: "accounting_finance",
          },
        ],
      },
    ],
  },
  {
    key: "reports",
    label: "Reports",
    labelKm: "របាយការណ៍",
    icon: "bar_chart",
    accentCls: "text-emerald-600 bg-emerald-50",
    sections: [
      {
        heading: "Report tools",
        headingKm: "ឧបករណ៍របាយការណ៍",
        entries: [
          {
            to: "/app/reports/center",
            label: "Report Center",
            labelKm: "មជ្ឈមណ្ឌលរបាយការណ៍",
            hint: "Browse every report by category",
            hintKm: "រកមើលរបាយការណ៍ទាំងអស់តាមប្រភេទ",
            icon: "dashboard_customize",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/reports/memorized",
            label: "Memorized Reports",
            labelKm: "របាយការណ៍ដែលបានចងចាំ",
            hint: "Reports saved with your settings",
            hintKm: "របាយការណ៍ដែលបានរក្សាទុកជាមួយការកំណត់",
            icon: "bookmarks",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/reports/scheduled",
            label: "Scheduled Reports",
            labelKm: "របាយការណ៍តាមកាលវិភាគ",
            hint: "Emailed to you automatically",
            hintKm: "ផ្ញើតាមអ៊ីមែលដោយស្វ័យប្រវត្តិ",
            icon: "schedule_send",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/reports/commented",
            label: "Commented Reports",
            labelKm: "របាយការណ៍មានមតិ",
            hint: "Saved copies with your notes",
            hintKm: "ច្បាប់ចម្លងជាមួយកំណត់សម្គាល់",
            icon: "rate_review",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/reports/snapshot",
            label: "Company Snapshot",
            labelKm: "ទិដ្ឋភាពរួមក្រុមហ៊ុន",
            hint: "Key numbers and trends at a glance",
            hintKm: "តួលេខ និងនិន្នាការសំខាន់ៗ",
            icon: "space_dashboard",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/reports/learn",
            label: "Learn about Advanced Reporting",
            labelKm: "ស្វែងយល់ពីរបាយការណ៍កម្រិតខ្ពស់",
            hint: "Tips: drill down, memorize, export",
            hintKm: "គន្លឹះ៖ មើលលម្អិត ចងចាំ នាំចេញ",
            icon: "school",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/reports/process-multiple",
            label: "Process Multiple Reports",
            labelKm: "ដំណើរការរបាយការណ៍ច្រើន",
            hint: "Print or export several at once",
            hintKm: "បោះពុម្ព ឬនាំចេញច្រើនក្នុងពេលតែមួយ",
            icon: "library_add_check",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/reports/statement-writer",
            label: "Statement Writer",
            labelKm: "កម្មវិធីសរសេររបាយការណ៍ហិរញ្ញវត្ថុ",
            hint: "Financial statements in Excel",
            hintKm: "របាយការណ៍ហិរញ្ញវត្ថុជា Excel",
            icon: "table_view",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/reports/combine",
            label: "Combine Reports from Multiple Companies",
            labelKm: "បញ្ចូលរបាយការណ៍ពីក្រុមហ៊ុនច្រើន",
            hint: "One Excel for several workspaces",
            hintKm: "Excel មួយសម្រាប់ក្រុមហ៊ុនច្រើន",
            icon: "merge_type",
            moduleCode: "accounting_finance",
          },
        ],
      },
      {
        heading: "Report categories",
        headingKm: "ប្រភេទរបាយការណ៍",
        entries: [
          {
            to: "/app/reports/center?cat=company",
            label: "Company & Financial",
            labelKm: "ក្រុមហ៊ុន និងហិរញ្ញវត្ថុ",
            hint: "P&L, balance sheet, cash flows",
            hintKm: "ចំណេញខាត តារាងតុល្យការ លំហូរសាច់ប្រាក់",
            icon: "account_balance",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/reports/center?cat=customers",
            label: "Customers & Receivables",
            labelKm: "អតិថិជន និងបំណុលត្រូវទារ",
            hint: "A/R aging, open invoices",
            hintKm: "អាយុបំណុល វិក្កយបត្រនៅជំពាក់",
            icon: "groups",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/reports/center?cat=sales",
            label: "Sales",
            labelKm: "ការលក់",
            hint: "By customer, item, sales rep",
            hintKm: "តាមអតិថិជន ទំនិញ អ្នកលក់",
            icon: "point_of_sale",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/reports/center?cat=jobs",
            label: "Jobs, Time & Mileage",
            labelKm: "ការងារ ម៉ោង និងចម្ងាយ",
            hint: "Job profit, estimates vs. actuals",
            hintKm: "ចំណេញការងារ សម្រង់តម្លៃធៀបជាក់ស្តែង",
            icon: "work_history",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/reports/center?cat=vendors",
            label: "Vendors & Payables",
            labelKm: "អ្នកផ្គត់ផ្គង់ និងបំណុលត្រូវសង",
            hint: "A/P aging, unpaid bills",
            hintKm: "អាយុបំណុល វិក្កយបត្រមិនទាន់បង់",
            icon: "local_shipping",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/reports/center?cat=purchases",
            label: "Purchases",
            labelKm: "ការទិញ",
            hint: "By vendor, item, open POs",
            hintKm: "តាមអ្នកផ្គត់ផ្គង់ ទំនិញ PO នៅចំហ",
            icon: "shopping_cart",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/reports/center?cat=inventory",
            label: "Inventory",
            labelKm: "ស្តុកទំនិញ",
            hint: "Valuation, stock status",
            hintKm: "តម្លៃស្តុក ស្ថានភាពស្តុក",
            icon: "inventory_2",
            moduleCode: "sales_commerce",
          },
          {
            to: "/app/reports/center?cat=payroll",
            label: "Employees & Payroll",
            labelKm: "បុគ្គលិក និងប្រាក់បៀវត្ស",
            hint: "Payroll summary, earnings",
            hintKm: "សង្ខេបប្រាក់ខែ ចំណូលបុគ្គលិក",
            icon: "badge",
            moduleCode: "payroll_hr",
          },
          {
            to: "/app/reports/center?cat=banking",
            label: "Banking",
            labelKm: "ធនាគារ",
            hint: "Deposits, checks, reconciliation",
            hintKm: "ការដាក់ប្រាក់ មូលប្បទានបត្រ ការផ្ទៀងផ្ទាត់",
            icon: "account_balance_wallet",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/reports/center?cat=accountant",
            label: "Accountant & Taxes",
            labelKm: "គណនេយ្យករ និងពន្ធ",
            hint: "Trial balance, GL, audit trail",
            hintKm: "តុល្យភាពសាកល្បង សៀវភៅធំ ដានសវនកម្ម",
            icon: "calculate",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/reports/center?cat=budgets",
            label: "Budgets & Forecasts",
            labelKm: "ថវិកា និងការព្យាករ",
            hint: "Budget vs. actual, forecast",
            hintKm: "ថវិកាធៀបជាក់ស្តែង ការព្យាករ",
            icon: "savings",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/reports/center?cat=lists",
            label: "List",
            labelKm: "បញ្ជី",
            hint: "Accounts, prices, contacts",
            hintKm: "គណនី តម្លៃ ទំនាក់ទំនង",
            icon: "list_alt",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/reports/center?cat=industry",
            label: "Industry Specific",
            labelKm: "តាមប្រភេទអាជីវកម្ម",
            hint: "Retail, contractor, nonprofit…",
            hintKm: "លក់រាយ ម៉ៅការ អង្គការ…",
            icon: "factory",
            moduleCode: "accounting_finance",
          },
        ],
      },
      {
        heading: "Templates and custom",
        headingKm: "គំរូ និងផ្ទាល់ខ្លួន",
        entries: [
          {
            to: "/app/reports/contributed",
            label: "Contributed Reports",
            labelKm: "របាយការណ៍គំរូ",
            hint: "Ready-made report templates",
            hintKm: "គំរូរបាយការណ៍ស្រាប់",
            icon: "auto_awesome_mosaic",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/reports/custom",
            label: "Custom Reports",
            labelKm: "របាយការណ៍ផ្ទាល់ខ្លួន",
            hint: "Build a summary or detail report",
            hintKm: "បង្កើតរបាយការណ៍សង្ខេប ឬលម្អិត",
            icon: "tune",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/reports/budgets",
            label: "Set Up Budgets & Forecasts",
            labelKm: "រៀបចំថវិកា និងការព្យាករ",
            hint: "Amounts per account per month",
            hintKm: "ចំនួនតាមគណនី តាមខែ",
            icon: "edit_calendar",
            moduleCode: "accounting_finance",
          },
        ],
      },
      {
        heading: "For a selected record",
        sameColumn: true,
        headingKm: "សម្រាប់កំណត់ត្រាដែលបានជ្រើស",
        entries: [
          {
            to: "/app/reports/quick",
            label: "QuickReport",
            labelKm: "របាយការណ៍រហ័ស",
            hint: "All transactions for one record",
            hintKm: "ប្រតិបត្តិការទាំងអស់សម្រាប់កំណត់ត្រាមួយ",
            icon: "bolt",
            shortcut: "Ctrl+Q",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/reports/transaction-history",
            label: "Transaction History",
            labelKm: "ប្រវត្តិប្រតិបត្តិការ",
            hint: "Linked records, e.g. invoice → payments",
            hintKm: "កំណត់ត្រាភ្ជាប់ ឧ. វិក្កយបត្រ → ការបង់",
            icon: "history",
            moduleCode: "accounting_finance",
          },
          {
            to: "/app/reports/transaction-journal",
            label: "Transaction Journal",
            labelKm: "ទិនានុប្បវត្តិប្រតិបត្តិការ",
            hint: "Debits and credits behind it",
            hintKm: "ឥណពន្ធ និងឥណទាន",
            icon: "receipt_long",
            moduleCode: "accounting_finance",
          },
        ],
      },
    ],
  },
];

/** Every top-menu page, flat, so the header's "Find a page" box can find them too. */
export const TOP_MENU_PAGES = TOP_MENUS.flatMap((m) =>
  m.sections.flatMap((sec) =>
    sec.entries.map((e) => ({ ...e, menu: m.label, menuKm: m.labelKm })),
  ),
);

const PANEL_WIDTH = 880;

/**
 * Red-badge total for a set of pages: adds up what is waiting, counting each kind of work once (overdue invoices
 * show on Unpaid invoices, Income Tracker, Statements and A/R — that is still one list of invoices).
 */
export function uniqueWork(
  paths: string[],
  parts: Record<string, Record<string, number>>,
  counts: Record<string, number>,
  alerts: Record<string, boolean>,
): number {
  const bySource = new Map<string, number>();
  for (const p of new Set(paths)) {
    if (!alerts[p] || !(counts[p] > 0)) continue;
    const src = parts[p] ?? { [p]: counts[p] };
    for (const [k, v] of Object.entries(src)) bySource.set(k, Math.max(bySource.get(k) ?? 0, v));
  }
  let total = 0;
  for (const v of bySource.values()) total += v;
  return total;
}

const redPill = (n: number, cls = "") => (
  <span
    className={cx(
      "inline-flex min-w-[20px] items-center justify-center rounded-full bg-red-600 px-1.5 font-code-mono text-[11.5px] font-bold leading-[20px] text-white",
      cls,
    )}
  >
    {n > 99 ? "99+" : n}
  </span>
);

/** Customers / Vendors / Reports: big buttons in the header, each opening a 3-column panel. */
export function TopHorizontalMenu({
  modules,
  entitlementsLoaded,
  canUpgrade = false,
  features,
  counts = {},
  alerts = {},
  parts = {},
}: {
  modules?: Record<string, { userPermission?: string; canRead?: boolean; enabled?: boolean; readAllowed?: boolean }>;
  entitlementsLoaded: boolean;
  /** Owner/Admin: a locked item opens Billing & Plan. */
  canUpgrade?: boolean;
  /** The plan's on/off features (entitlement quotas). */
  features?: Record<string, unknown>;
  /** Red badges from /me/nav-counts (work waiting for this person, by page). */
  counts?: Record<string, number>;
  alerts?: Record<string, boolean>;
  parts?: Record<string, Record<string, number>>;
}) {
  const workAt = (to: string) => (alerts[to] && (counts[to] ?? 0) > 0 ? counts[to] : 0);
  const { km } = useI18n();
  const loc = useLocation();
  const navigate = useNavigate();
  const [openKey, setOpenKey] = useState<TopMenuKey | null>(null);
  const [panelPos, setPanelPos] = useState<{
    left: number;
    top: number;
    width: number;
  }>({ left: 16, top: 72, width: PANEL_WIDTH });
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef<
    Partial<Record<TopMenuKey, HTMLButtonElement | null>>
  >({});

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node))
        setOpenKey(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenKey(null);
      if (e.ctrlKey && !e.metaKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === "j") {
          e.preventDefault();
          setOpenKey(null);
          navigate("/app/crm/customers");
        } else if (k === "i") {
          e.preventDefault();
          setOpenKey(null);
          navigate("/app/sales-invoices?tab=invoices");} else if (k === "a" || k === "t") {
          // QuickBooks: Ctrl+A Chart of Accounts, Ctrl+T Memorized Transactions. Never while typing (Ctrl+A selects
          // text in a box), and on Windows the browser keeps Ctrl+T for a new tab.
          const el = e.target as HTMLElement | null;
          if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) return;
          e.preventDefault();
          setOpenKey(null);
          navigate(k === "a" ? "/app/accounting/coa" : "/app/lists/memorized");
        } else if (k === "q") {
          // QuickBooks: Ctrl+Q QuickReport. A report table with a selected line handles it first (for that line).
          const el = e.target as HTMLElement | null;
          if (e.defaultPrevented || (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)))) return;
          e.preventDefault();
          setOpenKey(null);
          navigate("/app/reports/quick");
        }
      }
    };
    const onResize = () => setOpenKey(null);
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  // Close when the page changes
  useEffect(() => {
    setOpenKey(null);
  }, [loc.pathname, loc.search]);

  // Every company gets the full menu. Items the plan does not include stay visible with a lock (and open
  // Billing & Plan for the owner); only items an admin took away from this member are hidden.
  const entryState = (code?: string): "open" | "locked" | "hidden" => {
    if (!code || !entitlementsLoaded || !modules) return "open";
    const mod = modules[code];
    if (!mod) return "locked";
    const planLocked = mod.enabled === false && mod.readAllowed === false;
    if (planLocked) return "locked";
    if ((mod.userPermission ?? "NONE") === "NONE") return "hidden";
    return mod.canRead === false ? "locked" : "open";
  };
  const canUseModule = (code?: string) => entryState(code) !== "hidden";

  /** Opens a menu under its button, kept inside the window even when CSS zoom (Medium/Large font) is active. */
  const open = (key: TopMenuKey) => {
    const btn = buttonRefs.current[key];
    if (btn) {
      const r = btn.getBoundingClientRect();
      const rawZoom = parseFloat(getComputedStyle(document.documentElement).zoom || "1");
      const zoom = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
      const vw = Math.min(document.documentElement.clientWidth || window.innerWidth, window.innerWidth / zoom);
      const btnLeft = r.left / zoom;
      const btnBottom = r.bottom / zoom;
      const cols = TOP_MENUS.find((m) => m.key === key)?.sections.length ?? 3;
      // ~290px per column, so a 2-column menu is not stretched wide
      const width = Math.min(cols >= 3 ? PANEL_WIDTH : cols * 300, Math.max(280, vw - 32));
      const left = Math.max(
        16,
        Math.min(btnLeft, vw - width - 16),
      );
      setPanelPos({ left, top: btnBottom + 10, width });
    }
    setOpenKey(key);
  };

  const fullPath = `${loc.pathname}${loc.search}`;
  const isEntryActive = (to: string) =>
    to.includes("?")
      ? fullPath === to
      : loc.pathname === to || loc.pathname.startsWith(`${to}/`);

  return (
    <nav
      ref={rootRef}
      aria-label="Top menu"
      className="hidden shrink-0 items-center gap-1.5 md:flex"
    >
      {TOP_MENUS.map((menu) => {
        const visibleSections = menu.sections
          .map((sec) => ({
            ...sec,
            entries: sec.entries.filter((e) => canUseModule(e.moduleCode)),
          }))
          .filter((sec) => sec.entries.length > 0);
        if (visibleSections.length === 0) return null;
        const columns: (typeof visibleSections)[] = [];
        for (const sec of visibleSections) {
          if (sec.sameColumn && columns.length) columns[columns.length - 1].push(sec);
          else columns.push([sec]);
        }

        const isOpen = openKey === menu.key;
        const theme = THEMES[menu.key];
        const hasActiveRoute = visibleSections.some((sec) =>
          sec.entries.some((e) => isEntryActive(e.to)),
        );
        const menuWork = uniqueWork(
          visibleSections.flatMap((sec) => sec.entries.map((e) => e.to)),
          parts,
          counts,
          alerts,
        );

        return (
          <div key={menu.key}>
            <button
              ref={(el) => {
                buttonRefs.current[menu.key] = el;
              }}
              type="button"
              aria-haspopup="menu"
              aria-expanded={isOpen}
              onClick={() => (isOpen ? setOpenKey(null) : open(menu.key))}
              // While one menu is open, pointing at another switches to it
              onMouseEnter={() => openKey && !isOpen && open(menu.key)}
              className={cx(
                "relative inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[13px] font-semibold transition-all duration-150",
                isOpen
                  ? theme.open
                  : hasActiveRoute
                    ? theme.current
                    : theme.idle,
              )}
            >
              <Icon
                name={menu.icon}
                className={cx("text-[18px] transition-colors", isOpen ? "text-white" : theme.tile)}
              />
              <span>{km ? menu.labelKm : menu.label}</span>
              <Icon
                name="expand_more"
                className={cx(
                  "text-[15px] opacity-60 transition-transform duration-150",
                  isOpen && "rotate-180 opacity-100",
                )}
              />
            </button>

            {isOpen && (
              <div
                role="menu"
                className={cx(
                  "fixed left-4 right-4 top-[70px] z-50 flex max-h-[calc(100vh-92px)] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl ring-1 ring-slate-900/5 lg:left-[116px] lg:right-6",
                  columns.length >= 3 ? "max-w-[920px]" : columns.length === 2 ? "max-w-[640px]" : "max-w-[360px]",
                )}
              >
                <div
                  className={cx(
                    "flex shrink-0 items-center justify-between gap-2.5 rounded-t-2xl bg-gradient-to-r px-4 py-3 text-white",
                    theme.bar,
                  )}
                >
                  <div className="flex items-center gap-2.5">
                    <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/20">
                      <Icon name={menu.icon} className="text-[19px]" />
                    </span>
                    <span className="text-[16px] font-bold uppercase tracking-wide">
                      {km ? menu.labelKm : menu.label}
                    </span>
                  </div>
                  <button
                    type="button"
                    aria-label="Close menu"
                    onClick={() => setOpenKey(null)}
                    className="flex h-7 w-7 items-center justify-center rounded-lg bg-white/15 text-white/90 hover:bg-white/25"
                  >
                    <Icon name="close" className="text-[16px]" />
                  </button>
                </div>
                <div className="scroll-thin min-h-0 flex-1 overflow-y-auto overflow-x-auto p-4">
                  <div
                    className={cx(
                      "grid gap-4",
                      columns.length >= 3
                        ? "md:grid-cols-3"
                        : columns.length === 2
                          ? "md:grid-cols-2"
                          : "grid-cols-1",
                    )}
                  >
                    {columns.map((col) => (
                    <div key={col[0].heading} className="flex min-w-0 flex-col gap-4">
                    {col.map((sec) => {
                      const secWork = uniqueWork(
                        sec.entries.map((e) => e.to),
                        parts,
                        counts,
                        alerts,
                      );
                      return (
                      <div key={sec.heading} className="min-w-0">
                        <div
                          className={cx(
                            "mb-1.5 flex items-center justify-between gap-2 border-b px-2 pb-2 text-[13px] font-bold uppercase tracking-wide",
                            theme.heading,
                          )}
                        >
                          <span className="truncate">{km ? sec.headingKm : sec.heading}</span>
                        </div>
                        <div className="space-y-1">
                          {sec.entries.map((entry) => {
                            const active = isEntryActive(entry.to);
                            const moduleLocked = entryState(entry.moduleCode) === "locked";
                            const feat = FEATURE_BY_PATH[entry.to];
                            const featureLocked = !moduleLocked && Boolean(feat && features && features[feat.feature] === false);
                            const locked = moduleLocked || featureLocked;
                            const needPlan = moduleLocked ? MODULE_MIN_PLAN[entry.moduleCode ?? ""] : featureLocked ? feat?.plan : undefined;
                            return (
                              <Link
                                key={`${sec.heading}-${entry.to}-${entry.label}`}
                                role="menuitem"
                                to={locked && canUpgrade ? "/app/billing" : entry.to}
                                title={km ? entry.hintKm : entry.hint}
                                onClick={() => setOpenKey(null)}
                                className={cx(
                                  "flex items-center gap-2.5 rounded-xl px-2.5 py-2 transition-colors",
                                  active ? theme.itemActive : theme.itemHover,
                                )}
                              >
                                <span
                                  className={cx(
                                    "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg",
                                    active
                                      ? theme.itemActiveTile
                                      : menu.accentCls,
                                  )}
                                >
                                  <Icon
                                    name={entry.icon}
                                    className="text-[18px]"
                                  />
                                </span>
                                <span className="min-w-0 flex-1">
                                  <span className="flex items-center gap-1.5">
                                    <span
                                      className={cx(
                                        "truncate text-[13.5px] font-semibold",
                                        active
                                          ? "text-blue-700"
                                          : "text-slate-800",
                                      )}
                                    >
                                      {km ? entry.labelKm : entry.label}
                                    </span>
                                    {locked && (
                                      <span
                                        className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800"
                                        title={km ? "មិនមានក្នុងគម្រោងរបស់អ្នក — ដំឡើងគម្រោង" : "Not in your plan — upgrade to use it"}
                                      >
                                        <Icon name="lock" className="text-[11px]" />
                                        {needPlan ? (km ? needPlan.km : needPlan.en) : km ? "ដំឡើង" : "Upgrade"}
                                      </span>
                                    )}
                                    {!locked && entry.shortcut && (
                                      <kbd className="shrink-0 rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-code-mono text-[10px] font-bold text-slate-500">
                                        {entry.shortcut}
                                      </kbd>
                                    )}
                                  </span>
                                </span>
                              </Link>
                            );
                          })}
                        </div>
                      </div>
                      );
                    })}
                    </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </nav>
  );
}
