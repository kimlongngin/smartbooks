export type SiteLang = 'en' | 'km';

export interface SiteCopy {
  nav: {
    features: string;
    solutions: string;
    pricing: string;
    faq: string;
    contact: string;
    signIn: string;
    startFree: string;
  };
  hero: {
    badge: string;
    titleStart: string;
    titleHighlight: string;
    titleEnd: string;
    ctaPrimary: string;
    ctaSecondary: string;
    trust: string[];
  };
  previewTabs: {
    key: 'companies' | 'merge' | 'dashboards' | 'api';
    label: string;
    title: string;
    desc: string;
    bullets: string[];
    badge: string;
  }[];
  highlightsTitle: string;
  highlightsSubtitle: string;
  highlights: {
    tag: string;
    title: string;
    desc: string;
    points: string[];
    icon: string;
  }[];
  solutionsEyebrow: string;
  solutionsTitle: string;
  solutionsSubtitle: string;
  solutions: { icon: string; title: string; desc: string }[];
  pricingEyebrow: string;
  pricingTitle: string;
  pricingSubtitle: string;
  plans: {
    name: string;
    price: string;
    period: string;
    desc: string;
    featured?: boolean;
    cta: string;
    features: string[];
  }[];
  faqEyebrow: string;
  faqTitle: string;
  faqs: { q: string; a: string }[];
  about: {
    eyebrow: string;
    title: string;
    ctaStart: string;
    ctaSite: string;
    labels: {
      legal: string;
      industry: string;
      type: string;
      hq: string;
      currency: string;
      timezone: string;
      fiscal: string;
      language: string;
    };
  };
  contact: {
    eyebrow: string;
    title: string;
    subtitle: string;
    hours: string;
    formTitle: string;
    nameLabel: string;
    namePlaceholder: string;
    emailLabel: string;
    emailPlaceholder: string;
    companyLabel: string;
    companyPlaceholder: string;
    messageLabel: string;
    messagePlaceholder: string;
    submit: string;
    thanksTitle: string;
    thanksBody: string;
    sendAnother: string;
  };
  footer: {
    rights: string;
  };
}

export const COPY: Record<SiteLang, SiteCopy> = {
  en: {
    nav: {
      features: 'ERP Modules',
      solutions: 'Solutions',
      pricing: 'Pricing',
      faq: 'FAQ',
      contact: 'Contact',
      signIn: 'Sign In',
      startFree: 'Start Free Trial',
    },
    hero: {
      badge: 'SAP-Grade Enterprise ERP & AI Platform for Cambodia & ASEAN',
      titleStart: 'Run Your Entire Enterprise with ',
      titleHighlight: 'AutoBooks SAP-Style ERP & AI',
      titleEnd: '',
      ctaPrimary: 'Start Free 30-Day Trial',
      ctaSecondary: 'Book an ERP Demo',
      trust: ['1-Click Sale → Auto Reports', 'Social, AI & Manual Sales', 'Customer, Stock, Vendor & HR', 'Enterprise Security & Privacy'],
    },
    previewTabs: [
      {
        key: 'companies',
        label: 'FI / CO · Finance & Tax',
        title: 'Double-Entry Accounting, P&L, Balance Sheet & 3-Mode Tax',
        desc: 'Automated SAP-grade financial accounting built on CIFRS for SMEs. Every sale, goods receipt, vendor bill, payment, and payroll run posts balanced journal entries automatically.',
        bullets: [
          'Real-time Profit & Loss, Balance Sheet, Trial Balance, General Ledger & A/R–A/P Aging',
          'Flexible 3-Mode Tax Engine: GDT Tax-Connected (VAT 10% / 1% PToI), No-Tax Internal, or Both',
          'Period locks, audit trails, multi-company consolidation & one-click PDF/Excel statements',
        ],
        badge: 'FI / CO · ACCOUNTING',
      },
      {
        key: 'merge',
        label: 'MM · Vendors & Stock',
        title: 'Smart Procurement, 3-Way Match & Multi-Warehouse Inventory',
        desc: 'Control every dollar spent from Purchase Request to Payment with QuickBooks-simple UX and SAP-level procurement controls across unlimited branches and warehouses.',
        bullets: [
          'Vendor Center, Bill Tracker, Purchase Requests (PR), RFQ comparison & Purchase Orders (PO)',
          'Goods Receipts (GRN) with GRNI accrual, 3-Way Match variance holds & Vendor Credits',
          'Multi-warehouse stock transfers, barcode/QR receiving, shelf counting & low-stock alerts',
        ],
        badge: 'MM · PROCUREMENT & STOCK',
      },
      {
        key: 'dashboards',
        label: 'SD · Social, AI & Manual Sales',
        title: 'Social Media Sales, AI Sales Agent & Manual POS in One Inbox',
        desc: 'Sell everywhere without switching apps — connect Facebook, Telegram & TikTok, let the 24/7 AI Sales Agent convert chats into orders, or run fast Manual/POS sales with KHQR and auto-printed receipts.',
        bullets: [
          'Social Media Sales: Connect Facebook Messenger/Comments, Telegram & TikTok and capture buyers into orders',
          'AI Sales: 24/7 AI salesperson shows real product cards, checks live stock, creates orders & KHQR invoices',
          'Manual & POS Sales: Quick counter checkout, estimates, credit/cash invoices, Table QR & delivery tracking',
        ],
        badge: 'SD · OMNICHANNEL SALES',
      },
      {
        key: 'api',
        label: 'HCM & Voice AI',
        title: 'HR/Payroll, Voice AI (EN / ខ្មែរ / 中文) & AutoBooks Mobile/Tablet',
        desc: 'Empower executives, managers, and staff on Web, iPhone, and iPad with role-based workspaces, QR attendance, automated payroll, and hands-free multilingual Voice AI.',
        bullets: [
          'Speak to Ask Suosdey in Khmer, English, or Chinese with live ERP tables & queued questions',
          'QR door attendance stations, shift schedules, leave/OT approvals & monthly payroll GL posting',
          'Universal AutoBooks iPhone & iPad app for POS, Stock Scan, Approvals, Customers & Vendors',
        ],
        badge: 'HCM · AI · MOBILE ERP',
      },
    ],
    highlightsTitle: 'SAP-Grade Discipline, Designed for Everyday Simplicity',
    highlightsSubtitle: 'Enterprise ERP power for CFOs and operations directors — intuitive enough for cashiers, warehouse staff, and business owners with zero accounting background.',
    highlights: [
      {
        tag: 'One-Click Sale → Automatic Report Generation',
        title: 'One Click of a Sale Automatically Generates Every Business Report',
        desc: 'Zero manual bookkeeping or end-of-day spreadsheet work. The moment you click Complete Sale (POS, Invoice, Table QR, or Social Chat), AutoBooks updates stock, posts balanced double-entry accounting, and generates live reports automatically.',
        points: [
          'Instant Sales Report, Profit & Loss (P&L), Balance Sheet, Trial Balance & A/R Aging updated live',
          'Automatic stock deduction per warehouse + COGS & VAT/Tax calculation in the same click',
          'Clean A4 print-ready reports, branded PDF invoices, KHQR receipts & native Excel exports',
        ],
        icon: 'bolt',
      },
      {
        tag: 'Customer, Invoice, Stock & Vendor Management',
        title: 'All Core SAP-Style Operations Connected in Real Time',
        desc: 'Manage Customer Center, Multi-Warehouse Stock, Vendor Procurement (PR → PO → GRN → 3-Way Match), and Invoice Billing in one unified platform with zero duplicate data entry.',
        points: [
          'Customer & Invoice Management: Leads, Quotations, Credit/Cash Invoices, Batch Billing & KHQR Pay Links',
          'Stock Management: Multi-warehouse balances, transfers, barcode/QR receiving, counts & low-stock alerts',
          'Vendor Management: Vendor Center, Bill Tracker, Purchase Orders, Goods Receipts & Pay Bills',
        ],
        icon: 'local_shipping',
      },
      {
        tag: 'HR Management & Multilingual Voice AI Assistant',
        title: 'Smart HR/Payroll, Voice AI (Khmer / EN / 中文) & iPhone / iPad App',
        desc: 'Manage employees, QR attendance, leave/OT approvals, and automated payroll while asking business questions hands-free by voice or text on Web, iPhone, and iPad.',
        points: [
          'HR Management: Employee directory, QR door attendance, shift schedules, leave/OT & monthly payroll',
          'Voice AI Assistant (Ask Suosdey): Speak in Khmer, English, or Chinese and queue multiple questions',
          'AutoBooks iPhone & iPad App: Role-based portals for Owners, Sales, Accountants & Employees',
        ],
        icon: 'auto_awesome',
      },
      {
        tag: 'Enterprise Data Security & Client Confidentiality',
        title: 'Bank-Grade Data Protection & Encrypted Client Credentials',
        desc: 'Your company’s financial data, customer lists, supplier prices, and credentials stay strictly private and encrypted. AutoBooks enforces multi-tenant isolation, role-based access, and private AI that never leaks or shares client data.',
        points: [
          'Strict multi-tenant isolation & Role-Based Access Control (RBAC) with instant staff session revocation',
          'Encrypted credentials at rest (AES-256, HttpOnly cookies, CSRF guard & iOS/Android Secure Storage)',
          'Full audit trails on every invoice, payment & credential change — client data is never used to train public AI',
        ],
        icon: 'verified_user',
      },
    ],
    solutionsEyebrow: 'Complete ERP Suite',
    solutionsTitle: 'Customer, Stock, Vendor, Invoice, HR & AI — All Automated',
    solutionsSubtitle: 'Every core management module connected so one click of a sale updates your entire company automatically.',
    solutions: [
      { icon: 'bolt', title: '1-Click Auto Reports', desc: 'Every sale automatically updates Sales Reports, P&L, Balance Sheet, Tax & A4 print-ready PDFs.' },
      { icon: 'share', title: 'Social, AI & Manual Sales', desc: 'Sell via Facebook, Telegram & TikTok, 24/7 AI Sales Agent with product cards, or fast Manual POS.' },
      { icon: 'group', title: 'Customer Management', desc: 'Customer Center, CRM Leads, Quotations, balances owed (A/R), statements & purchase history.' },
      { icon: 'warehouse', title: 'Stock Management', desc: 'Multi-warehouse inventory, auto stock deduction, transfers, barcode/QR scan & low-stock alerts.' },
      { icon: 'storefront', title: 'Vendor Management', desc: 'Vendor Center, Bill Tracker, PR/RFQ/PO, Goods Receipts (GRN), 3-Way Match & Pay Bills.' },
      { icon: 'receipt_long', title: 'Invoice Management', desc: 'POS receipts, credit invoices, batch billing, KHQR payment links, auto-print & credit memos.' },
      { icon: 'groups', title: 'HR Management', desc: 'Employee profiles, QR attendance stations, leave & OT approvals, expense claims & payroll.' },
      { icon: 'auto_awesome', title: 'AI Assistant & Accounting', desc: 'Voice AI (Khmer / EN / 中文), double-entry CIFRS accounting & Tax-Connected / No-Tax / Both modes.' },
    ],
    pricingEyebrow: 'Transparent ERP Plans',
    pricingTitle: 'Enterprise ERP Pricing Built to Scale With Your Growth',
    pricingSubtitle: 'Start with a 30-day free trial — no SAP consulting fees or 12-month implementation delays.',
    plans: [
      {
        name: 'Starter ERP',
        price: '$0',
        period: '/ month',
        desc: 'Ideal for small businesses digitizing sales, inventory, and basic accounting.',
        cta: 'Start Free Trial',
        features: [
          '1 Company Workspace & Main Warehouse',
          'POS, Invoices, Customer Center & KHQR',
          'Product Catalog, Stock Tracking & Print Reports',
          'AutoBooks iPhone & iPad App Access',
        ],
      },
      {
        name: 'Business SAP Suite',
        price: '$49',
        period: '/ month',
        desc: 'Full SAP-style ERP for growing SMEs with multi-warehouse, procurement, payroll, and AI.',
        featured: true,
        cta: 'Launch Business ERP',
        features: [
          'Up to 10 Companies & Unlimited Warehouses',
          'Full FI/CO Accounting, 3-Mode Tax & Month-End Close',
          'Smart Procurement (PR, PO, GRN, 3-Way Match & Bill Tracker)',
          'HR, QR Attendance, Leave/OT & Automated Payroll',
          'Multilingual Voice AI (Khmer / EN / 中文) & AI Sales Agent',
        ],
      },
      {
        name: 'Enterprise Cloud / On-Prem',
        price: 'Custom',
        period: '',
        desc: 'Dedicated PostgreSQL, private local AI servers, custom SAP migrations & SLA support.',
        cta: 'Contact ERP Team',
        features: [
          'Unlimited Companies, Branches & Users',
          'Private On-Premise AutoBooks AI Engine (Voice & Knowledge Search)',
          'Legacy Data Migration (Excel, QuickBooks & SAP)',
          'Dedicated Phnom Penh ERP Implementation & Support',
        ],
      },
    ],
    faqEyebrow: 'FAQ',
    faqTitle: 'Frequently Asked Questions',
    faqs: [
      {
        q: 'How does AutoBooks compare to traditional SAP ERP systems?',
        a: 'AutoBooks delivers the core SAP enterprise disciplines — FI/CO double-entry accounting, MM procurement with 3-Way Match & multi-warehouse stock, SD order-to-cash, and HCM payroll — in a fast, modern web and iPhone/iPad experience that teams can deploy in days instead of months.',
      },
      {
        q: 'Does AutoBooks include a mobile and tablet app for managers and staff?',
        a: 'Yes. The AutoBooks app runs natively on both iPhone and iPad with dynamic role-based workspaces: Owners get full KPIs, approvals, Customer Center, Vendor Center, and 6-tab Reports; Sales get POS and Deliveries; Warehouse staff get Barcode/QR receiving and counts; Employees get their own Attendance, Leave, and Payslip portal.',
      },
      {
        q: 'How does the Voice AI assistant work in Khmer, English, and Chinese?',
        a: 'Ask Suosdey (Web & AutoBooks App) lets you speak or type questions in Khmer, English, or Chinese using AutoBooks Private AI. It answers from your company’s live database and approved knowledge base with strict role-based permissions and supports queueing multiple questions.',
      },
      {
        q: 'How does AutoBooks protect our company data and client credentials?',
        a: 'Every company workspace is strictly isolated at the database level so no other tenant can ever access your records. Passwords, bank details, and API tokens are encrypted at rest, web sessions use HttpOnly cookies with CSRF protection, mobile apps use hardware-backed Secure Storage, every sensitive action is audit-logged, and your private business data is never used to train external AI models.',
      },
      {
        q: 'Can we migrate our existing Excel spreadsheets, QuickBooks, or legacy ERP data?',
        a: 'Yes. AutoBooks includes built-in Excel/CSV product import templates, multi-sheet Excel import, and an Enterprise onboarding team in Phnom Penh to migrate customers, vendors, opening balances, and inventory cleanly.',
      },
    ],
    about: {
      eyebrow: 'Company Profile',
      title: 'About',
      ctaStart: 'Launch ERP Workspace',
      ctaSite: 'Visit Website',
      labels: {
        legal: 'Legal Entity',
        industry: 'Industry',
        type: 'Company Type',
        hq: 'Headquarters',
        currency: 'Base Currency',
        timezone: 'Time Zone',
        fiscal: 'Fiscal Year Start',
        language: 'Primary Language',
      },
    },
    contact: {
      eyebrow: 'Contact Our ERP Team',
      title: 'Ready to Modernize Your Enterprise ERP?',
      subtitle: 'Talk to our Phnom Penh ERP specialists about SAP-style deployment, accounting setup, multi-warehouse inventory, or private AI hosting.',
      hours: 'Mon – Fri · 8:00 AM – 6:00 PM (ICT)',
      formTitle: 'Request an ERP Demo',
      nameLabel: 'Your Name *',
      namePlaceholder: 'Full name',
      emailLabel: 'Work Email *',
      emailPlaceholder: 'you@company.com',
      companyLabel: 'Company Name',
      companyPlaceholder: 'Your company or group name',
      messageLabel: 'Message *',
      messagePlaceholder: 'Tell us about your branches, modules needed (Accounting, Procurement, POS, HR), or migration goals…',
      submit: 'Request Demo',
      thanksTitle: 'Thank you for contacting AutoBooks!',
      thanksBody: 'Our ERP implementation team received your request from',
      sendAnother: 'Send another message',
    },
    footer: {
      rights: 'All rights reserved.',
    },
  },

  km: {
    nav: {
      features: 'មុខងារ ERP',
      solutions: 'ដំណោះស្រាយ',
      pricing: 'តម្លៃសេវា',
      faq: 'សំណួរញឹកញាប់',
      contact: 'ទំនាក់ទំនង',
      signIn: 'ចូលគណនី',
      startFree: 'សាកល្បងឥតគិតថ្លៃ',
    },
    hero: {
      badge: 'ប្រព័ន្ធ ERP កម្រិត SAP និង AI ទំនើបសម្រាប់អាជីវកម្មនៅកម្ពុជា',
      titleStart: 'គ្រប់គ្រងអាជីវកម្មទាំងមូលជាមួយ ',
      titleHighlight: 'AutoBooks ERP កម្រិត SAP និង AI',
      titleEnd: '',
      ctaPrimary: 'សាកល្បងឥតគិតថ្លៃ ៣០ ថ្ងៃ',
      ctaSecondary: 'ណាត់ជួបមើលប្រព័ន្ធ',
      trust: ['ចុចលក់ ១ ដង → ចេញរបាយការណ៍ស្វ័យប្រវត្តិ', 'លក់សង្គម AI & លក់ផ្ទាល់ (Manual)', 'អតិថិជន ស្តុក អ្នកផ្គត់ផ្គង់ & HR', 'សុវត្ថិភាពទិន្នន័យ & ការសម្ងាត់អតិថិជន'],
    },
    previewTabs: [
      {
        key: 'companies',
        label: 'FI / CO · គណនេយ្យ & ពន្ធ',
        title: 'គណនេយ្យទ្វេភាគី ចំណេញ-ខាត តារាងតុល្យការ និងពន្ធ ៣ របៀប',
        desc: 'ប្រព័ន្ធគណនេយ្យកម្រិត SAP តាមស្តង់ដារ CIFRS for SMEs។ រាល់ការលក់ ទទួលទំនិញ វិក្កយបត្រទិញ ការទូទាត់ និងប្រាក់ខែ កត់ត្រាចូលសៀវភៅធំដោយស្វ័យប្រវត្តិ និងមានតុល្យភាពជានិច្ច។',
        bullets: [
          'របាយការណ៍ចំណេញ-ខាត (P&L) តារាងតុល្យការ តុល្យការសាកល្បង សៀវភៅធំ និង A/R–A/P Aging ភ្លាមៗ',
          'ជ្រើសរើសរបៀបពន្ធ ៣ យ៉ាង៖ ភ្ជាប់ពន្ធ (VAT 10% / 1% PToI), មិនភ្ជាប់ពន្ធ ឬប្រើទាំងពីរ',
          'ចាក់សោរគ្រាគណនេយ្យ កំណត់ត្រាសវនកម្ម គ្រប់គ្រងក្រុមហ៊ុនច្រើន និងបោះពុម្ព PDF/Excel',
        ],
        badge: 'FI / CO · គណនេយ្យ',
      },
      {
        key: 'merge',
        label: 'MM · អ្នកផ្គត់ផ្គង់ & ស្តុក',
        title: 'ការទិញឆ្លាតវៃ (3-Way Match) និងការគ្រប់គ្រងឃ្លាំងច្រើន',
        desc: 'គ្រប់គ្រងរាល់ការចំណាយចាប់ពីសំណើទិញរហូតដល់ការបង់ប្រាក់ ដោយភាពងាយស្រួលដូច QuickBooks ប៉ុន្តែមានប្រព័ន្ធត្រួតពិនិត្យរឹងមាំកម្រិត SAP។',
        bullets: [
          'មជ្ឈមណ្ឌលអ្នកផ្គត់ផ្គង់ តាមដានវិក្កយបត្រ (Bill Tracker) សំណើទិញ (PR) ប្រៀបធៀបតម្លៃ (RFQ) និង PO',
          'បង្កាន់ដៃទទួលទំនិញ (GRN) ផ្ទៀងផ្ទាត់ 3-Way Match (PO/GRN/Bill) និងប្រគល់ទំនិញ',
          'ផ្ទេរស្តុករវាងឃ្លាំង ស្កេន Barcode/QR ទទួលនិងរាប់ស្តុក និងជូនដំណឹងពេលស្តុកជិតអស់',
        ],
        badge: 'MM · ការទិញ & ស្តុក',
      },
      {
        key: 'dashboards',
        label: 'SD · លក់សង្គម AI & Manual',
        title: 'លក់តាមបណ្តាញសង្គម ភ្នាក់ងារលក់ AI និងលក់ផ្ទាល់ (Manual / POS)',
        desc: 'លក់គ្រប់ឆានែលក្នុងប្រព័ន្ធតែមួយ — ភ្ជាប់ Facebook, Telegram & TikTok ឱ្យ AI ជួយលក់ ២៤/៧ ឬលក់ផ្ទាល់តាម POS/Manual ជាមួយ KHQR និងបោះពុម្ពវិក្កយបត្រស្វ័យប្រវត្តិ។',
        bullets: [
          'លក់តាមបណ្តាញសង្គម៖ ភ្ជាប់ Facebook (សារ & ខំមិន), Telegram និង TikTok ចាប់ការកម្ម៉ង់ស្វ័យប្រវត្តិ',
          'លក់ដោយ AI (AI Sale)៖ AI បង្ហាញកាតផលិតផលពិត ឆែកស្តុក បង្កើតការបញ្ជាទិញ និងវិក្កយបត្រ KHQR ២៤/៧',
          'លក់ផ្ទាល់ (Manual & POS)៖ លក់រហ័សនៅហាង វិក្កយបត្រជឿ/សាច់ប្រាក់ QR តុ និងតាមដានការដឹកជញ្ជូន',
        ],
        badge: 'SD · ការលក់គ្រប់ឆានែល',
      },
      {
        key: 'api',
        label: 'HCM & សំឡេង AI',
        title: 'ធនធានមនុស្ស ប្រាក់ខែ AI សំឡេង (ខ្មែរ/អង់គ្លេស/ចិន) និងកម្មវិធីទូរស័ព្ទ',
        desc: 'ផ្តល់អំណាចដល់ម្ចាស់ក្រុមហ៊ុន អ្នកគ្រប់គ្រង និងបុគ្គលិកទាំងលើវេបសាយ iPhone និង iPad ជាមួយវត្តមាន QR ប្រាក់ខែស្វ័យប្រវត្តិ និងជំនួយការ AI និយាយជាសំឡេង។',
        bullets: [
          'និយាយសួរ AI សួស្តី ជាភាសាខ្មែរ អង់គ្លេស ឬចិន ជាមួយតារាងទិន្នន័យពិត និងការដាក់សំណួរជាជួរ',
          'ស្ថានីយ៍ចុះវត្តមាន QR កាលវិភាគការងារ អនុម័តច្បាប់/ថែមម៉ោង និងបញ្ជីប្រាក់ខែចូលគណនេយ្យ',
          'កម្មវិធី AutoBooks សម្រាប់ iPhone & iPad គ្រប់គ្រង POS ស្តុក អតិថិជន អ្នកផ្គត់ផ្គង់ និងរបាយការណ៍',
        ],
        badge: 'HCM · AI · ទូរស័ព្ទ & ថេប្លេត',
      },
    ],
    highlightsTitle: 'ស្តង់ដាររឹងមាំកម្រិត SAP ប៉ុន្តែងាយស្រួលប្រើប្រចាំថ្ងៃ',
    highlightsSubtitle: 'មានអានុភាពគ្រប់គ្រាន់សម្រាប់ប្រធានហិរញ្ញវត្ថុ និងនាយកប្រតិបត្តិ ហើយងាយស្រួលសម្រាប់បុគ្គលិកលក់ ឃ្លាំង និងម្ចាស់អាជីវកម្ម។',
    highlights: [
      {
        tag: 'ចុចលក់ ១ ដង → បង្កើតរបាយការណ៍ដោយស្វ័យប្រវត្តិ',
        title: 'គ្រាន់តែចុចលក់ ១ ដង របាយការណ៍ទាំងអស់ត្រូវបានបង្កើតដោយស្វ័យប្រវត្តិភ្លាមៗ',
        desc: 'មិនបាច់អង្គុយបូកសរុប Excel នៅចុងថ្ងៃទៀតទេ។ ពេលបុគ្គលិកចុចលក់ (POS, វិក្កយបត្រ, QR តុ ឬឆាត) AutoBooks កាត់ស្តុក កត់ត្រាគណនេយ្យ និងបង្កើតរបាយការណ៍ទាំងអស់ដោយស្វ័យប្រវត្តិ។',
        points: [
          'ធ្វើបច្ចុប្បន្នភាពរបាយការណ៍លក់ ចំណេញ-ខាត (P&L) តារាងតុល្យការ និង A/R ភ្លាមៗ',
          'កាត់ស្តុកតាមឃ្លាំង គណនាថ្លៃដើម (COGS) និងពន្ធ VAT ដោយស្វ័យប្រវត្តិក្នុងពេលតែមួយ',
          'បោះពុម្ពរបាយការណ៍ A4 ស្អាត វិក្កយបត្រ PDF បង្កាន់ដៃ KHQR និងទាញយក Excel ភ្លាមៗ',
        ],
        icon: 'bolt',
      },
      {
        tag: 'គ្រប់គ្រងអតិថិជន វិក្កយបត្រ ស្តុក និងអ្នកផ្គត់ផ្គង់',
        title: 'តភ្ជាប់គ្រប់ផ្នែកសំខាន់ៗកម្រិត SAP ក្នុងពេលជាក់ស្តែង',
        desc: 'គ្រប់គ្រងមជ្ឈមណ្ឌលអតិថិជន ស្តុកឃ្លាំងច្រើន អ្នកផ្គត់ផ្គង់ (PR → PO → GRN → 3-Way Match) និងវិក្កយបត្រក្នុងប្រព័ន្ធតែមួយ ដោយមិនបាច់បញ្ចូលទិន្នន័យដដែលៗ។',
        points: [
          'គ្រប់គ្រងអតិថិជន & វិក្កយបត្រ៖ លីដ សម្រង់តម្លៃ វិក្កយបត្រជឿ/សាច់ប្រាក់ វិក្កយបត្រច្រើន និង KHQR',
          'គ្រប់គ្រងស្តុក៖ ស្តុកតាមឃ្លាំងច្រើន ផ្ទេរស្តុក ស្កេន Barcode/QR រាប់ស្តុក និងជូនដំណឹងជិតអស់',
          'គ្រប់គ្រងអ្នកផ្គត់ផ្គង់៖ មជ្ឈមណ្ឌលអ្នកផ្គត់ផ្គង់ Bill Tracker PO GRN និងបង់វិក្កយបត្រ',
        ],
        icon: 'local_shipping',
      },
      {
        tag: 'គ្រប់គ្រង HR & ជំនួយការ AI ពហុភាសា',
        title: 'ធនធានមនុស្ស ប្រាក់ខែ AI សំឡេង (ខ្មែរ/អង់គ្លេស/ចិន) និងកម្មវិធី iPhone / iPad',
        desc: 'គ្រប់គ្រងបុគ្គលិក វត្តមាន QR អនុម័តច្បាប់/ថែមម៉ោង និងប្រាក់ខែ ព្រមទាំងនិយាយសួរសំណួរអំពីអាជីវកម្មជាសំឡេងជាមួយ AI ទាំងលើវេបសាយ iPhone និង iPad។',
        points: [
          'គ្រប់គ្រង HR៖ បញ្ជីបុគ្គលិក វត្តមាន QR កាលវិភាគ អនុម័តច្បាប់/ថែមម៉ោង និងប្រាក់ខែប្រចាំខែ',
          'ជំនួយការ AI (សួរ សួស្តី)៖ និយាយជាភាសាខ្មែរ អង់គ្លេស ឬចិន និងដាក់សំណួរច្រើនជាជួរ',
          'កម្មវិធី AutoBooks លើ iPhone & iPad៖ បែងចែកសិទ្ធិសម្រាប់ម្ចាស់ លក់ គណនេយ្យ និងបុគ្គលិក',
        ],
        icon: 'auto_awesome',
      },
      {
        tag: 'សុវត្ថិភាពទិន្នន័យ & រក្សាការសម្ងាត់អតិថិជន',
        title: 'ការពារទិន្នន័យកម្រិតធនាគារ និងរក្សាការសម្ងាត់ព័ត៌មានអតិថិជន',
        desc: 'ទិន្នន័យហិរញ្ញវត្ថុ បញ្ជីអតិថិជន តម្លៃអ្នកផ្គត់ផ្គង់ និងលេខសម្ងាត់របស់ក្រុមហ៊ុនអ្នកត្រូវបានអ៊ិនគ្រីប និងបំបែកដាច់ដោយឡែក។ AutoBooks មិនចែករំលែក ឬយកទិន្នន័យក្រុមហ៊ុនអ្នកទៅបង្រៀន AI សាធារណៈឡើយ។',
        points: [
          'បំបែកទិន្នន័យដាច់ដោយឡែកតាមក្រុមហ៊ុន & កំណត់សិទ្ធិតាមតួនាទី (RBAC) ព្រមទាំងដកសិទ្ធិបុគ្គលិកភ្លាមៗ',
          'អ៊ិនគ្រីបព័ត៌មានសម្ងាត់ (AES-256, HttpOnly cookies, CSRF & Secure Storage លើ iOS/Android)',
          'កំណត់ត្រាសវនកម្មពេញលេញលើគ្រប់ប្រតិបត្តិការ — AI ដំណើរការឯកជនក្នុងម៉ាស៊ីនមេផ្ទាល់',
        ],
        icon: 'verified_user',
      },
    ],
    solutionsEyebrow: 'ប្រព័ន្ធគ្រប់គ្រងពេញលេញ',
    solutionsTitle: 'គ្រប់គ្រងអតិថិជន ស្តុក អ្នកផ្គត់ផ្គង់ វិក្កយបត្រ HR & AI ដោយស្វ័យប្រវត្តិ',
    solutionsSubtitle: 'រាល់មុខងារសំខាន់ៗតភ្ជាប់គ្នា — គ្រាន់តែចុចលក់ ១ ដង របាយការណ៍ទាំងអស់ចេញដោយស្វ័យប្រវត្តិ។',
    solutions: [
      { icon: 'bolt', title: 'ចុចលក់ ១ ដង → ចេញរបាយការណ៍', desc: 'រាល់ការលក់បង្កើតរបាយការណ៍លក់ ចំណេញ-ខាត តារាងតុល្យការ ពន្ធ និង PDF A4 ស្វ័យប្រវត្តិ។' },
      { icon: 'share', title: 'លក់សង្គម AI & លក់ផ្ទាល់', desc: 'ភ្ជាប់ Facebook, Telegram, TikTok, ភ្នាក់ងារលក់ AI ២៤/៧ និងលក់ផ្ទាល់ Manual / POS។' },
      { icon: 'group', title: 'គ្រប់គ្រងអតិថិជន', desc: 'មជ្ឈមណ្ឌលអតិថិជន លីដ សម្រង់តម្លៃ តាមដានប្រាក់ជំពាក់ (A/R) និងប្រវត្តិទិញ។' },
      { icon: 'warehouse', title: 'គ្រប់គ្រងស្តុក', desc: 'ស្តុកឃ្លាំងច្រើន កាត់ស្តុកស្វ័យប្រវត្តិ ផ្ទេរស្តុក ស្កេន Barcode/QR និងជូនដំណឹងជិតអស់។' },
      { icon: 'storefront', title: 'គ្រប់គ្រងអ្នកផ្គត់ផ្គង់', desc: 'មជ្ឈមណ្ឌលអ្នកផ្គត់ផ្គង់ Bill Tracker PR/RFQ/PO GRN 3-Way Match និងបង់វិក្កយបត្រ។' },
      { icon: 'receipt_long', title: 'គ្រប់គ្រងវិក្កយបត្រ', desc: 'វិក្កយបត្រ POS វិក្កយបត្រជឿ វិក្កយបត្រច្រើន តំណ KHQR បោះពុម្ពស្វ័យប្រវត្តិ និង Credit Memo។' },
      { icon: 'groups', title: 'គ្រប់គ្រងធនធានមនុស្ស (HR)', desc: 'ប្រវត្តិរូបបុគ្គលិក វត្តមាន QR អនុម័តច្បាប់/ថែមម៉ោង សំណងចំណាយ និងបញ្ជីប្រាក់ខែ។' },
      { icon: 'auto_awesome', title: 'ជំនួយការ AI & គណនេយ្យ', desc: 'AI សំឡេង (ខ្មែរ/EN/中文), គណនេយ្យ CIFRS និងពន្ធ ៣ របៀប (ភ្ជាប់ពន្ធ/មិនភ្ជាប់/ទាំងពីរ)។' },
    ],
    pricingEyebrow: 'កញ្ចប់តម្លៃច្បាស់លាស់',
    pricingTitle: 'តម្លៃប្រព័ន្ធ ERP ដែលរីកចម្រើនជាមួយអាជីវកម្មរបស់អ្នក',
    pricingSubtitle: 'ចាប់ផ្តើមសាកល្បង ៣០ ថ្ងៃដោយឥតគិតថ្លៃ — មិនចាំបាច់ចំណាយពេលដំឡើងរាប់ខែដូចប្រព័ន្ធចាស់ទេ។',
    plans: [
      {
        name: 'Starter ERP',
        price: '$0',
        period: '/ ខែ',
        desc: 'សមស្របសម្រាប់អាជីវកម្មខ្នាតតូចដែលចាប់ផ្តើមគ្រប់គ្រងការលក់ ស្តុក និងគណនេយ្យ។',
        cta: 'សាកល្បងឥតគិតថ្លៃ',
        features: [
          'ក្រុមហ៊ុន ១ និងឃ្លាំងស្តុកមេ',
          'POS វិក្កយបត្រ មជ្ឈមណ្ឌលអតិថិជន និង KHQR',
          'បញ្ជីផលិតផល ស្តុក និងរបាយការណ៍បោះពុម្ព',
          'ប្រើប្រាស់កម្មវិធី AutoBooks លើ iPhone & iPad',
        ],
      },
      {
        name: 'Business SAP Suite',
        price: '$49',
        period: '/ ខែ',
        desc: 'ប្រព័ន្ធ ERP ពេញលេញកម្រិត SAP សម្រាប់ក្រុមហ៊ុនដែលមានសាខាច្រើន ការទិញ ប្រាក់ខែ និង AI។',
        featured: true,
        cta: 'ចាប់ផ្តើមប្រើ Business ERP',
        features: [
          'រហូតដល់ ១០ ក្រុមហ៊ុន និងឃ្លាំងមិនកំណត់',
          'គណនេយ្យ FI/CO ពេញលេញ ពន្ធ ៣ របៀប និងបិទបញ្ជីប្រចាំខែ',
          'ការទិញឆ្លាតវៃ (PR, PO, GRN, 3-Way Match & Bill Tracker)',
          'ធនធានមនុស្ស វត្តមាន QR ច្បាប់/ថែមម៉ោង និងប្រាក់ខែស្វ័យប្រវត្តិ',
          'ជំនួយការ AI សំឡេង (ខ្មែរ / EN / 中文) និងភ្នាក់ងារលក់ AI',
        ],
      },
      {
        name: 'Enterprise Cloud / On-Prem',
        price: 'តាមតម្រូវការ',
        period: '',
        desc: 'ម៉ាស៊ីនមេ PostgreSQL និង AI ឯកជន ផ្ទេរទិន្នន័យពីប្រព័ន្ធចាស់ និងក្រុមគាំទ្រផ្ទាល់។',
        cta: 'ទាក់ទងក្រុម ERP',
        features: [
          'ក្រុមហ៊ុន សាខា និងអ្នកប្រើប្រាស់មិនកំណត់',
          'ដំឡើង AutoBooks AI ឯកជនក្នុងក្រុមហ៊ុន (សំឡេង និងស្វែងរកទិន្នន័យ)',
          'ផ្ទេរទិន្នន័យពី Excel, QuickBooks និងប្រព័ន្ធ SAP ចាស់',
          'ការដំឡើង បណ្តុះបណ្តាល និងគាំទ្រផ្ទាល់នៅភ្នំពេញ',
        ],
      },
    ],
    faqEyebrow: 'សំណួរញឹកញាប់',
    faqTitle: 'សំណួរដែលសួរញឹកញាប់',
    faqs: [
      {
        q: 'តើ AutoBooks ខុសគ្នាដូចម្តេចពីប្រព័ន្ធ SAP ប្រពៃណី?',
        a: 'AutoBooks ផ្តល់នូវមុខងារស្នូលកម្រិត SAP ដូចជា គណនេយ្យ FI/CO ការទិញ MM (3-Way Match) ការលក់ SD និងប្រាក់ខែ HCM ប៉ុន្តែមានរចនាបថទំនើបងាយស្រួលប្រើទាំងលើវេបសាយ iPhone និង iPad ហើយអាចដាក់ដំណើរការបានក្នុងរយៈពេលប៉ុន្មានថ្ងៃប៉ុណ្ណោះ។',
      },
      {
        q: 'តើ AutoBooks មានកម្មវិធីលើទូរស័ព្ទ និងថេប្លេតដែរឬទេ?',
        a: 'មាន។ កម្មវិធី AutoBooks ដំណើរការលើ iPhone និង iPad ដោយបែងចែកសិទ្ធិតាមតួនាទី៖ ម្ចាស់អាជីវកម្មមើលរបាយការណ៍ ៦ ផ្ទាំង អនុម័តការងារ អតិថិជន និងអ្នកផ្គត់ផ្គង់; ផ្នែកលក់ប្រើ POS; ផ្នែកឃ្លាំងស្កេនស្តុក; បុគ្គលិកចុះវត្តមាន សុំច្បាប់ និងមើលប្រាក់ខែ។',
      },
      {
        q: 'តើជំនួយការ AI សំឡេងដំណើរការជាភាសាខ្មែរ អង់គ្លេស និងចិនយ៉ាងដូចម្តេច?',
        a: 'អ្នកអាចចុចមីក្រូហ្វូននិយាយសួរ AI សួស្តី ជាភាសាខ្មែរ អង់គ្លេស ឬចិន ដោយប្រើប្រាស់ AutoBooks AI ឯកជន។ AI ឆ្លើយពីទិន្នន័យពិតរបស់ក្រុមហ៊ុនតាមសិទ្ធិអ្នកប្រើ និងអាចដាក់សំណួរច្រើនជាជួរបាន។',
      },
      {
        q: 'តើ AutoBooks ការពារសុវត្ថិភាពទិន្នន័យ និងការសម្ងាត់របស់អតិថិជនយ៉ាងដូចម្តេច?',
        a: 'ទិន្នន័យរបស់ក្រុមហ៊ុននីមួយៗត្រូវបានបំបែកដាច់ដោយឡែកក្នុងមូលដ្ឋានទិន្នន័យ មិនអាចមើលឆ្លងក្រុមហ៊ុនបានឡើយ។ ពាក្យសម្ងាត់ ព័ត៌មានធនាគារ និង API Token ត្រូវបានអ៊ិនគ្រីប (AES-256 / Secure Storage) មានកំណត់ត្រាសវនកម្មគ្រប់សកម្មភាព និងមិនយកទិន្នន័យឯកជនរបស់អតិថិជនទៅបង្រៀន AI ខាងក្រៅឡើយ។',
      },
      {
        q: 'តើអាចនាំចូលទិន្នន័យពី Excel ឬប្រព័ន្ធចាស់បានទេ?',
        a: 'បាន។ AutoBooks មានគំរូឯកសារ Excel/CSV សម្រាប់នាំចូលផលិតផល អតិថិជន និងស្តុក ព្រមទាំងមានក្រុមការងារនៅភ្នំពេញជួយផ្ទេរទិន្នន័យពី QuickBooks ឬប្រព័ន្ធចាស់ជូនផងដែរ។',
      },
    ],
    about: {
      eyebrow: 'ព័ត៌មានក្រុមហ៊ុន',
      title: 'អំពី',
      ctaStart: 'ចូលប្រព័ន្ធ ERP',
      ctaSite: 'ចូលគេហទំព័រ',
      labels: {
        legal: 'ឈ្មោះផ្លូវការ',
        industry: 'វិស័យ',
        type: 'ប្រភេទក្រុមហ៊ុន',
        hq: 'ទីស្នាក់ការកណ្តាល',
        currency: 'រូបិយប័ណ្ណគោល',
        timezone: 'ល្វែងម៉ោង',
        fiscal: 'ចាប់ផ្តើមឆ្នាំសារពើពន្ធ',
        language: 'ភាសាគោល',
      },
    },
    contact: {
      eyebrow: 'ទាក់ទងក្រុម ERP របស់យើង',
      title: 'ត្រៀមខ្លួនដំឡើងប្រព័ន្ធ ERP កម្រិត SAP សម្រាប់អាជីវកម្មអ្នកហើយឬនៅ?',
      subtitle: 'ពិភាក្សាជាមួយក្រុមជំនាញ ERP នៅភ្នំពេញអំពីការដំឡើងគណនេយ្យ ការទិញ ឃ្លាំងច្រើន POS ប្រាក់ខែ ឬ AI ឯកជន។',
      hours: 'ចន្ទ – សុក្រ · ម៉ោង ៨:០០ ព្រឹក – ៦:០០ ល្ងាច',
      formTitle: 'ស្នើសុំមើលប្រព័ន្ធសាកល្បង (Demo)',
      nameLabel: 'ឈ្មោះរបស់អ្នក *',
      namePlaceholder: 'ឈ្មោះពេញ',
      emailLabel: 'អ៊ីមែលការងារ *',
      emailPlaceholder: 'you@company.com',
      companyLabel: 'ឈ្មោះក្រុមហ៊ុន',
      companyPlaceholder: 'ឈ្មោះក្រុមហ៊ុន ឬស្ថាប័នរបស់អ្នក',
      messageLabel: 'សាររបស់អ្នក *',
      messagePlaceholder: 'ប្រាប់យើងអំពីចំនួនសាខា មុខងារដែលត្រូវការ (គណនេយ្យ ការទិញ POS ប្រាក់ខែ) ឬការផ្ទេរទិន្នន័យ…',
      submit: 'ស្នើសុំ Demo',
      thanksTitle: 'សូមអរគុណសម្រាប់ការទាក់ទង AutoBooks!',
      thanksBody: 'ក្រុមជំនាញ ERP របស់យើងបានទទួលសំណើពី',
      sendAnother: 'ផ្ញើសារម្តងទៀត',
    },
    footer: {
      rights: 'រក្សាសិទ្ធិគ្រប់យ៉ាង។',
    },
  },
};
