import { Router } from 'express';
import { ah, HttpError, prisma } from '../lib/core';
import { config } from '../config';
import { searchKnowledge } from '../lib/ragService';
import { englishGloss, khmerFromEnglish, translationAvailable } from '../lib/localTranslate';

/**
 * Public Website AI Assistant for AutoBooks (/api/v1/public/autobooks-chat).
 * SECURITY: Strictly isolated to approved public AutoBooks product knowledge only.
 * Never queries any private tenant company database, financials, customers, or credentials.
 *
 * QUALITY: Uses verified, native-quality Khmer / English / Chinese answers for all core
 * AutoBooks ERP topics so Khmer spelling and feature accuracy are always 100% correct,
 * with local Ollama + BGE-M3 RAG handling open-ended follow-up questions.
 */
export const publicAutobooksChatRouter = Router();

const RATE_WINDOW_MS = 5 * 60_000;
const RATE_MAX = 25;
const ipHits = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(ip: string) {
  const now = Date.now();
  const cur = ipHits.get(ip);
  if (!cur || cur.resetAt <= now) {
    ipHits.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return;
  }
  if (cur.count >= RATE_MAX) {
    throw new HttpError(429, 'Too many questions. Please wait a moment or contact our ERP team directly.');
  }
  cur.count++;
}

type Lang = 'km' | 'en' | 'zh';

function detectLang(text: string): Lang {
  if (/[ក-៿]/.test(text)) return 'km';
  if (/[\u4E00-\u9FFF]/.test(text)) return 'zh';
  return 'en';
}

const usd = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;
/** The plans as they are in the app (Subscriptions), so the website never quotes an old price. */
async function pricingAnswer(lang: Lang): Promise<string> {
  const plans = await prisma.subscriptionPlan.findMany({ where: { isActive: true, isPublic: true }, orderBy: { sortOrder: 'asc' } }).catch(() => []);
  const trial = plans.find((p) => p.trialDays > 0);
  const line = (p: (typeof plans)[number]) => {
    const name = lang === 'km' && p.nameKm ? p.nameKm : p.name;
    const desc = (lang === 'km' && p.descriptionKm ? p.descriptionKm : p.description) ?? '';
    const price = p.isCustomPrice
      ? say(lang, 'custom price', 'តម្លៃតាមតម្រូវការ', '按需定价')
      : p.trialDays > 0 && !p.monthlyPriceCents
        ? say(lang, `free for ${p.trialDays} days`, `ឥតគិតថ្លៃ ${p.trialDays} ថ្ងៃ`, `免费 ${p.trialDays} 天`)
        : say(
            lang,
            `${usd(p.monthlyPriceCents)}/month${p.annualPriceCents ? ` or ${usd(p.annualPriceCents)}/year` : ''}`,
            `${usd(p.monthlyPriceCents)}/ខែ${p.annualPriceCents ? ` ឬ ${usd(p.annualPriceCents)}/ឆ្នាំ` : ''}`,
            `${usd(p.monthlyPriceCents)}/月${p.annualPriceCents ? `，或 ${usd(p.annualPriceCents)}/年` : ''}`,
          );
    return `- **${name}** (${price})${desc ? `${lang === 'km' ? '៖' : ':'} ${desc}` : ''}`;
  };
  if (!plans.length) return `${CONTACT_LINE[lang]}`;
  return [
    say(lang, '**AutoBooks** plans:', 'កញ្ចប់សេវា **AutoBooks**៖', '**AutoBooks** 套餐：'),
    ...plans.map(line),
    trial ? say(lang, `Start with the **${trial.trialDays}-day free trial**; no credit card needed.`, `ចាប់ផ្តើមដោយ **សាកល្បងឥតគិតថ្លៃ ${trial.trialDays} ថ្ងៃ** ដោយមិនត្រូវការកាតធនាគារ។`, `可先免费试用 **${trial.trialDays} 天**，无需信用卡。`) : '',
    CONTACT_LINE[lang],
  ]
    .filter(Boolean)
    .join('\n');
}
const say = (lang: Lang, en: string, km: string, zh: string) => (lang === 'km' ? km : lang === 'zh' ? zh : en);
const CONTACT_LINE: Record<Lang, string> = {
  km: 'សម្រាប់ព័ត៌មានបន្ថែម សូមទាក់ទង **Ngin Kimlong** (**+855 93 524 860**) ឬ **Ban Sethy** (**+855 89 886 691**)។',
  en: 'For more, contact **Ngin Kimlong** (**+855 93 524 860**) or **Ban Sethy** (**+855 89 886 691**).',
  zh: '如需了解更多，请联系 **Ngin Kimlong**（**+855 93 524 860**）或 **Ban Sethy**（**+855 89 886 691**）。',
};

/**
 * Questions the old keyword order answered with the wrong topic ("Can I use it on my phone?" got the contact list,
 * "How much is the POS?" the sales channels): checked first, each with its own answer.
 */
const PRICE_ASK = /\b(?:pric(?:e|es|ing)|cost|how much|plans?|subscri\w*|fee|trial)\b|តម្លៃសេវា|តម្លៃប៉ុន្មាន|ប៉ុន្មាន(?:លុយ|ដុល្លារ)|អស់ប៉ុន្មាន|កញ្ចប់|សាកល្បង|ឥតគិតថ្លៃ|价格|多少钱|费用|试用|套餐/i;
const MOBILE_ASK = /\b(?:on (?:my |a |the )?(?:phone|mobile|tablet)|mobile app|phone app|iphone|ipad|android|smartphone)\b|ប្រើ(?:លើ|តាម|នៅលើ)ទូរស័ព្ទ|ទូរស័ព្ទដៃ|កម្មវិធីទូរស័ព្ទ|តាមទូរស័ព្ទ|手机|平板|安卓/i;
const OFFLINE_ASK = /\b(?:offline|without (?:the )?internet|no internet)\b|គ្មានអ៊ីនធឺណិត|អត់អ៊ីនធឺណិត|ដាច់អ៊ីនធឺណិត|ពេលគ្មាន\s*internet|离线|没有网络|断网/i;
const IMPORT_ASK = /\b(?:import|excel|csv|spreadsheet|migrat\w*|quickbooks|move (?:my )?data)\b|នាំចូល|ផ្ទេរទិន្នន័យ|导入|迁移/i;
const TAX_ASK = /\b(?:tax|vat|gdt|patent|tin)\b|ពន្ធ|អាករ|税|增值税/i;
const STOCK_ASK = /\b(?:stock|inventory|warehouse|barcode)\b|ស្តុក|ស្ដុក|ឃ្លាំង|បាកូដ|库存|仓库/i;

function topicAnswer(s: string, lang: Lang): string | null {
  if (MOBILE_ASK.test(s)) {
    return say(
      lang,
      [
        'Yes. **AutoBooks** has an app for **iPhone and iPad**, and works in the browser on any phone.',
        '- **Sell on the phone**: POS, scan a barcode to sell, orders and payment QR.',
        '- **Answer customers**: the Sales Inbox with the AI assistant.',
        '- **Stock and staff**: receive and count stock, QR attendance, leave and payroll.',
        CONTACT_LINE.en,
      ].join('\n'),
      [
        'បាន។ **AutoBooks** មានកម្មវិធីសម្រាប់ **iPhone និង iPad** ហើយក៏អាចប្រើតាមកម្មវិធីរុករក (Browser) លើទូរស័ព្ទណាក៏បាន។',
        '- **លក់តាមទូរស័ព្ទ**៖ POS ស្កេនបាកូដដើម្បីលក់ ការបញ្ជាទិញ និង QR បង់ប្រាក់។',
        '- **ឆ្លើយអតិថិជន**៖ ប្រអប់សារលក់ (Sales Inbox) ជាមួយជំនួយការ AI។',
        '- **ស្តុក និងបុគ្គលិក**៖ ទទួល និងរាប់ស្តុក វត្តមានតាម QR ច្បាប់ឈប់សម្រាក និងប្រាក់ខែ។',
        CONTACT_LINE.km,
      ].join('\n'),
      [
        '可以。**AutoBooks** 提供 **iPhone 和 iPad** 应用，也可在任何手机浏览器中使用。',
        '- **手机销售**：POS、扫码销售、订单与付款二维码。',
        '- **回复客户**：带 AI 助手的销售收件箱。',
        '- **库存与员工**：收货盘点、二维码考勤、请假与薪资。',
        CONTACT_LINE.zh,
      ].join('\n'),
    );
  }
  if (OFFLINE_ASK.test(s)) {
    return say(
      lang,
      `**AutoBooks** needs an internet connection: your data is kept safely online and every sale updates stock and reports for the whole team at once. Working without internet is not available yet.\n${CONTACT_LINE.en}`,
      `**AutoBooks** ត្រូវការអ៊ីនធឺណិតដើម្បីប្រើប្រាស់ ព្រោះទិន្នន័យត្រូវបានរក្សាទុកដោយសុវត្ថិភាពលើប្រព័ន្ធ ហើយការលក់នីមួយៗធ្វើបច្ចុប្បន្នភាពស្តុក និងរបាយការណ៍ភ្លាមៗសម្រាប់ក្រុមការងារទាំងអស់។ ការប្រើដោយគ្មានអ៊ីនធឺណិតមិនទាន់មាននៅឡើយទេ។\n${CONTACT_LINE.km}`,
      `**AutoBooks** 需要联网使用：数据安全保存在线上，每笔销售都会立即为整个团队更新库存和报表。目前暂不支持离线使用。\n${CONTACT_LINE.zh}`,
    );
  }
  if (IMPORT_ASK.test(s)) {
    return say(
      lang,
      [
        'Yes. You can upload **Excel or CSV** files to **AutoBooks**:',
        '- The system checks and cleans the data (duplicates, wrong values) and shows you what it found before anything is saved.',
        '- Your data then becomes dashboards and reports.',
        '- Moving from another system (for example QuickBooks)? Our team helps you plan it.',
        CONTACT_LINE.en,
      ].join('\n'),
      [
        'បាន។ បងអាចបញ្ចូលឯកសារ **Excel ឬ CSV** ទៅក្នុង **AutoBooks**៖',
        '- ប្រព័ន្ធពិនិត្យ និងសម្អាតទិន្នន័យ (ទិន្នន័យស្ទួន ឬតម្លៃខុស) ហើយបង្ហាញលទ្ធផលឱ្យបងមើលមុនពេលរក្សាទុក។',
        '- បន្ទាប់មក ទិន្នន័យរបស់បងក្លាយជាផ្ទាំងរបាយការណ៍ (Dashboard) និងរបាយការណ៍។',
        '- បើចង់ផ្ទេរពីប្រព័ន្ធផ្សេង (ឧទាហរណ៍ QuickBooks) ក្រុមការងាររបស់យើងនឹងជួយរៀបចំ។',
        CONTACT_LINE.km,
      ].join('\n'),
      [
        '可以。您可以把 **Excel 或 CSV** 文件上传到 **AutoBooks**：',
        '- 系统会检查并清理数据（重复、错误值），保存前先给您查看结果。',
        '- 数据随后生成仪表板和报表。',
        '- 从其他系统（如 QuickBooks）迁移？我们的团队会协助规划。',
        CONTACT_LINE.zh,
      ].join('\n'),
    );
  }
  if (TAX_ASK.test(s)) {
    return say(
      lang,
      [
        '**AutoBooks** follows Cambodian tax (GDT, the General Department of Taxation) on the **Tax** page:',
        '- Choose how your business works: **with VAT**, **without VAT**, or **both** (chosen on each sale).',
        '- VAT on sales and on supplier bills is recorded automatically in the accounts.',
        '- Month-end close guides you from your sales to the tax payment.',
        CONTACT_LINE.en,
      ].join('\n'),
      [
        '**AutoBooks** គាំទ្រពន្ធកម្ពុជា (អគ្គនាយកដ្ឋានពន្ធដារ GDT) នៅលើទំព័រ **ពន្ធ**៖',
        '- ជ្រើសតាមអាជីវកម្មរបស់បង៖ **មាន VAT** **គ្មាន VAT** ឬ **ទាំងពីរ** (ជ្រើសលើការលក់នីមួយៗ)។',
        '- VAT លើការលក់ និងលើវិក្កយបត្រអ្នកផ្គត់ផ្គង់ ត្រូវបានកត់ត្រាក្នុងគណនេយ្យដោយស្វ័យប្រវត្តិ។',
        '- ការបិទបញ្ជីចុងខែ ណែនាំបងពីការលក់ រហូតដល់ការបង់ពន្ធ។',
        CONTACT_LINE.km,
      ].join('\n'),
      [
        '**AutoBooks** 在 **税务** 页面支持柬埔寨税务（GDT 税务总局）：',
        '- 按业务选择：**含增值税**、**不含增值税**，或 **两者皆可**（每笔销售选择）。',
        '- 销售和供应商账单的增值税自动记入账务。',
        '- 月末结账引导您从销售一直到缴税。',
        CONTACT_LINE.zh,
      ].join('\n'),
    );
  }
  if (STOCK_ASK.test(s)) {
    return say(
      lang,
      [
        '**AutoBooks** stock management:',
        '- **Live stock in every warehouse**, cut automatically by each sale, with low-stock alerts.',
        '- **Transfers between warehouses**, with approval and in-transit tracking.',
        '- **Barcode/QR scanning** to sell, receive and count stock; price tags and labels.',
        '- **Reports**: stock on hand and stock movements, with print, PDF and Excel.',
        CONTACT_LINE.en,
      ].join('\n'),
      [
        'ការគ្រប់គ្រងស្តុកក្នុង **AutoBooks**៖',
        '- **ស្តុកជាក់ស្តែងតាមឃ្លាំងនីមួយៗ** កាត់ដោយស្វ័យប្រវត្តិពេលលក់ និងជូនដំណឹងពេលស្តុកជិតអស់។',
        '- **ផ្ទេរស្តុករវាងឃ្លាំង** ដោយមានការអនុម័ត និងតាមដានទំនិញកំពុងដឹក។',
        '- **ស្កេនបាកូដ/QR** ដើម្បីលក់ ទទួល និងរាប់ស្តុក ព្រមទាំងបោះពុម្ពស្លាកតម្លៃ។',
        '- **របាយការណ៍**៖ ស្តុកនៅសល់ និងចលនាស្តុក អាចបោះពុម្ព ឬទាញយកជា PDF និង Excel។',
        CONTACT_LINE.km,
      ].join('\n'),
      [
        '**AutoBooks** 库存管理：',
        '- **每个仓库的实时库存**，每笔销售自动扣减，并有低库存提醒。',
        '- **仓库间调拨**，带审批和在途跟踪。',
        '- **条码/二维码扫描**销售、收货和盘点，并可打印价签。',
        '- **报表**：库存余额与库存流水，支持打印、PDF 和 Excel。',
        CONTACT_LINE.zh,
      ].join('\n'),
    );
  }
  return null;
}

/** Curated, verified, natural-language answers (accurate features & proper Khmer spelling). */
async function matchVerifiedAnswer(q: string, lang: Lang): Promise<string | null> {
  const s = q.toLowerCase();

  // 0. Never disclose internal AI model names or technical stack to external visitors
  if (/\b(which|what)\s+(ai\s+)?(model|llm|engine|whisper|ollama|qwen|bge|gpt|gemini|claude|llama)\b|ប្រើ\s*model\s*អ្វី|ម៉ូដែល\s*ai|什么模型|用什么模型/i.test(s)) {
    if (lang === 'km') {
      return '**AutoBooks** ប្រើប្រាស់ **AutoBooks Private AI** ដែលរចនាឡើងជាពិសេសសម្រាប់អាជីវកម្ម ដោយរក្សាការសម្ងាត់ផ្នែកបច្ចេកទេស និងទិន្នន័យអតិថិជន។ សម្រាប់ព័ត៌មានបន្ថែម សូមទាក់ទង **Ngin Kimlong** (**+855 93 524 860**) ឬ **Ban Sethy** (**+855 89 886 691**)។';
    }
    if (lang === 'zh') {
      return '**AutoBooks** 采用企业级私有 **AutoBooks Private AI**，出于安全与保密原则不对外披露底层模型细节。如需了解更多，请联系 **Ngin Kimlong**（**+855 93 524 860**）或 **Ban Sethy**（**+855 89 886 691**）。';
    }
    return '**AutoBooks** is powered by **AutoBooks Private AI**. For security and confidentiality reasons, we do not disclose internal AI model names or backend architecture details to the public. Please contact **Ngin Kimlong** (**+855 93 524 860**) or **Ban Sethy** (**+855 89 886 691**) for enterprise inquiries.';
  }

  // Prices come from the app's plan list; then the topics the old order mixed up.
  if (PRICE_ASK.test(s)) return pricingAnswer(lang);
  const topic = topicAnswer(s, lang);
  if (topic) return topic;

  // 1. Contact person / Demo / Talk to human ("phone" alone is a phone number here: "on my phone" was answered above)
  if (/\b(contact|phone(?: number)?|tel|call|email|demo|sales team|speak to|human|address|office)\b|ទំនាក់ទំនង|លេខទូរស័ព្ទ|អ៊ីមែល|ណាត់|ជួប|demo|联系|电话|邮箱|演示/i.test(s)) {
    if (lang === 'km') {
      return [
        'អ្នកអាចទាក់ទងក្រុមការងារ **AutoBooks ERP** ដោយផ្ទាល់តាមរយៈអ្នកទំនាក់ទំនងខាងក្រោម៖',
        '- **Ngin Kimlong** — ទូរស័ព្ទ / Telegram៖ **+855 93 524 860** · អ៊ីមែល៖ **nginkimlong@gmail.com**',
        '- **Ban Sethy** — ទូរស័ព្ទ / Telegram៖ **+855 89 886 691** · អ៊ីមែល៖ **bansethy@bansethy.com**',
        '- **ទីស្នាក់ការ**៖ អគារលេខ ១៨ មហាវិថីនរោត្តម សង្កាត់ទន្លេបាសាក់ រាជធានីភ្នំពេញ (ចន្ទ–សុក្រ ៨:០០ ព្រឹក – ៦:០០ ល្ងាច)',
      ].join('\n');
    }
    if (lang === 'zh') {
      return [
        '欢迎直接联系 **AutoBooks ERP** 团队预约演示或咨询方案：',
        '- **Ngin Kimlong** — 电话 / Telegram：**+855 93 524 860** · 邮箱：**nginkimlong@gmail.com**',
        '- **Ban Sethy** — 电话 / Telegram：**+855 89 886 691** · 邮箱：**bansethy@bansethy.com**',
        '- **办公地址**：金边诺罗敦大道 18 号楼（周一至周五 8:00 – 18:00）',
      ].join('\n');
    }
    return [
      'You can reach our **AutoBooks ERP** team directly for a live demo or custom quote:',
      '- **Ngin Kimlong** — Tel / Telegram: **+855 93 524 860** · Email: **nginkimlong@gmail.com**',
      '- **Ban Sethy** — Tel / Telegram: **+855 89 886 691** · Email: **bansethy@bansethy.com**',
      '- **Office**: Building 18, Norodom Blvd, Sangkat Tonle Bassac, Phnom Penh (Mon–Fri, 8:00 AM – 6:00 PM ICT)',
    ].join('\n');
  }

  // 2. Data Security & Client Credentials
  if (/\b(secur|privac|credential|encrypt|safe|password|leak|isolat|audit|trust)\b|សុវត្ថិភាព|សម្ងាត់|អ៊ិនគ្រីប|ការពារ|បែកធ្លាយ|安全|加密|隐私|凭证/i.test(s)) {
    if (lang === 'km') {
      return [
        '**AutoBooks** ការពារសុវត្ថិភាពទិន្នន័យ និងការសម្ងាត់របស់អតិថិជនតាមស្តង់ដារខ្ពស់៖',
        '- **បំបែកទិន្នន័យដាច់ដោយឡែកតាមក្រុមហ៊ុន**៖ ទិន្នន័យក្រុមហ៊ុននីមួយៗដាច់ដោយឡែកទាំងស្រុង មិនអាចមើលឆ្លងគ្នាបានឡើយ។',
        '- **អ៊ិនគ្រីបព័ត៌មានសម្ងាត់**៖ ពាក្យសម្ងាត់ ព័ត៌មានធនាគារ និង API Token ត្រូវបានអ៊ិនគ្រីប (AES-256, HttpOnly Cookies, CSRF និង Secure Storage លើ iOS/Android)។',
        '- **កំណត់សិទ្ធិតាមតួនាទី (RBAC) និងសវនកម្ម**៖ អាចកំណត់សិទ្ធិបុគ្គលិកម្នាក់ៗ ដកសិទ្ធិភ្លាមៗពេលឈប់ធ្វើការ និងមានកំណត់ត្រាសវនកម្មគ្រប់ប្រតិបត្តិការ។',
        '- **AI ឯកជន**៖ ទិន្នន័យក្រុមហ៊ុនអ្នកមិនត្រូវបានយកទៅបង្រៀន AI សាធារណៈខាងក្រៅឡើយ។',
      ].join('\n');
    }
    if (lang === 'zh') {
      return [
        '**AutoBooks** 为客户提供企业级数据安全与凭证保护：',
        '- **严格多租户隔离**：每家公司的数据完全隔离，绝无跨公司访问风险。',
        '- **凭证加密存储**：密码、银行资料及 API 令牌采用 AES-256、HttpOnly Cookie、CSRF 防护及移动端硬件安全存储。',
        '- **精细权限 (RBAC) 与审计日志**：按岗位控制访问，员工离职可即时撤销会话，每笔财务操作留痕。',
        '- **私有化 AI 保障**：客户私有业务数据绝不用于训练外部公开 AI 模型。',
      ].join('\n');
    }
    return [
      '**AutoBooks** protects your company data and client credentials with bank-grade security:',
      '- **Strict Multi-Tenant Isolation**: Every company workspace is isolated at the database level with zero cross-company data access.',
      '- **Encrypted Credentials**: Passwords, bank details, and social API tokens are encrypted at rest (AES-256, HttpOnly cookies, CSRF guard, and iOS/Android Secure Storage).',
      '- **Role-Based Access (RBAC) & Audit Logs**: Granular staff permissions, instant session revocation, and immutable audit trails on all financial actions.',
      '- **Private AI Guarantee**: Your private business records are never shared or used to train external public AI models.',
    ].join('\n');
  }

  // 3. 1-Click Sale -> Automatic Report Generation
  if (/\b(1-?click|one.?click|auto.?report|automatic report|report|pnl|profit|balance sheet)\b|១\s*ដង|របាយការណ៍|ចំណេញ|តុល្យការ|一键|自动.*报表|损益表/i.test(s)) {
    if (lang === 'km') {
      return [
        'នៅក្នុង **AutoBooks** គ្រាន់តែចុចលក់ **១ ដង** (តាម POS, វិក្កយបត្រ, QR តុ ឬឆាត) ប្រព័ន្ធធ្វើការដោយស្វ័យប្រវត្តិភ្លាមៗ៖',
        '- **កាត់ស្តុកស្វ័យប្រវត្តិ** តាមឃ្លាំងដែលបានជ្រើសរើស និងជូនដំណឹងពេលស្តុកជិតអស់។',
        '- **កត់ត្រាគណនេយ្យទ្វេភាគីស្វ័យប្រវត្តិ** (ចំណូល ថ្លៃដើមទំនិញលក់ COGS និងប្រាក់ជំពាក់ A/R)។',
        '- **បង្កើតរបាយការណ៍ភ្លាមៗ**៖ របាយការណ៍លក់, របាយការណ៍ចំណេញ-ខាត (P&L), តារាងតុល្យការ (Balance Sheet), តុល្យការសាកល្បង និងបញ្ជីអតិថិជនជំពាក់ (A/R)។',
        '- **បោះពុម្ព A4 ស្អាត** និងទាញយកជាឯកសារ **PDF / Excel** ដោយមិនបាច់បូកសរុបដោយដៃឡើយ។',
      ].join('\n');
    }
    if (lang === 'zh') {
      return [
        '在 **AutoBooks** 中，只需**一键完成销售**（POS、发票、桌码或社媒订单），系统立即全自动更新：',
        '- **自动扣减对应仓库库存**，并实时触发低库存提醒。',
        '- **自动生成平衡的复式会计凭证**（销售收入、销售成本 COGS、应收账款 A/R）。',
        '- **自动生成实时报表**：销售报表、损益表 (P&L)、资产负债表、试算平衡表及应收账龄。',
        '- **一键导出**专业 A4 打印报表、PDF 发票及 Excel 文件。',
      ].join('\n');
    }
    return [
      'With **AutoBooks**, **1 click of a sale** (POS, Invoice, Table QR, or Social Chat) automates everything end-to-end:',
      '- **Automatic Stock Deduction** from the selected warehouse with real-time low-stock alerts.',
      '- **Automatic Double-Entry Accounting** posting Sales Revenue, COGS, Inventory, and A/R with zero manual bookkeeping.',
      '- **Instant Live Reports**: Sales Report, Profit & Loss (P&L), Balance Sheet, Trial Balance, and A/R Aging update immediately.',
      '- **Clean A4 Print, PDF & Excel**: Print professional A4 reports or export to PDF/Excel in one click.',
    ].join('\n');
  }

  // 4. Social Sales, AI Sales, Manual Sales
  if (/\b(social|facebook|telegram|tiktok|ai sale|manual sale|pos|khqr|table qr)\b|បណ្តាញសង្គម|លក់សង្គម|លក់ដោយ\s*ai|លក់ផ្ទាល់|ហ្វេសប៊ុក|តេឡេក្រាម|社媒|手动销售|人工智能销售/i.test(s)) {
    if (lang === 'km') {
      return [
        '**AutoBooks** គាំទ្រការលក់គ្រប់ឆានែលក្នុងប្រព័ន្ធតែមួយ៖',
        '- **លក់តាមបណ្តាញសង្គម (Social Sales)**៖ សារ និងខំមិនពី **Facebook** និងសារពី **Telegram** ចូលមកប្រអប់សារលក់តែមួយ ហើយការបញ្ជាទិញចូលបញ្ជីដោយស្វ័យប្រវត្តិ។ ផុសផលិតផលម្តងទៅ Facebook, Telegram និង **TikTok** (TikTok ផុសដោយមានជំនួយ)។',
        '- **លក់ដោយ AI (AI Sales Agent ២៤/៧)**៖ AI ឆ្លើយតបអតិថិជន បង្ហាញកាតផលិតផលពិត ឆែកស្តុកជាក់ស្តែង បង្កើតការបញ្ជាទិញ និងផ្ញើ QR KHQR។',
        '- **លក់ផ្ទាល់ (Manual & POS Sales)**៖ លក់រហ័សនៅហាង បង្កើតវិក្កយបត្រជឿ/សាច់ប្រាក់ បង់ KHQR បោះពុម្ពវិក្កយបត្រស្វ័យប្រវត្តិ និង **QR តុ** សម្រាប់អតិថិជនស្កេនកម្ម៉ង់ខ្លួនឯង។',
      ].join('\n');
    }
    if (lang === 'zh') {
      return [
        '**AutoBooks** 在同一平台整合全渠道销售：',
        '- **社交媒体销售**：**Facebook**（消息与评论）和 **Telegram** 消息统一进入销售收件箱，订单自动入账；商品可一次发布到 Facebook、Telegram 和 **TikTok**（TikTok 为辅助发布）。',
        '- **24/7 AI 销售代理**：自动展示真实商品卡片、核查实时库存、生成订单并发送 KHQR 付款码。',
        '- **手动与 POS 销售**：门店快速收银、赊销/现金发票、KHQR 自动打印小票及桌码自助点单。',
      ].join('\n');
    }
    return [
      '**AutoBooks** unifies all three sales channels in one workspace:',
      '- **Social Media Sales**: **Facebook** (Messenger & Page comments) and **Telegram** messages arrive in one Sales Inbox, and orders are recorded automatically. Post products once to Facebook, Telegram and **TikTok** (TikTok posting is assisted).',
      '- **24/7 AI Sales Agent**: Recommends real products with interactive cards, checks live stock, creates draft orders, and sends KHQR invoices.',
      '- **Manual & POS Sales**: Fast counter POS, manual credit/cash invoices, KHQR auto-print receipts, and **Table QR** self-ordering.',
    ].join('\n');
  }

  // 6. General Features / What does AutoBooks have / Modules
  // Only a general question gets the general overview; "Do you have table booking?" or "Can it send SMS?" goes to the
  // AI, which says so when the facts do not cover it (the old trigger words "feature", "customer" sent everything here).
  if (
    /\b(?:what (?:is|does|can) (?:autobooks|it|your (?:system|software))|what (?:features|modules)|which (?:features|modules)|tell me about autobooks|introduce|overview)\b|មុខងារ(?:អ្វី|អី)ខ្លះ|មានអ្វីខ្លះ|មានមុខងារអ្វី|អ្វីទៅជា\s*autobooks|ណែនាំ(?:អំពី)?\s*autobooks|功能有哪些|有什么功能|介绍|是什么/i.test(s) ||
    /^\s*(?:features?|modules?|មុខងារ|功能)\s*[?？]?\s*$/i.test(s)
  ) {
    if (lang === 'km') {
      return [
        '**AutoBooks** គឺជាប្រព័ន្ធ **ERP កម្រិត SAP និង AI** ពេញលេញសម្រាប់អាជីវកម្ម៖',
        '- **ចុចលក់ ១ ដង → ចេញរបាយការណ៍ស្វ័យប្រវត្តិ**៖ កាត់ស្តុក កត់ត្រាគណនេយ្យ និងបង្កើតរបាយការណ៍លក់ ចំណេញ-ខាត តារាងតុល្យការ និង PDF A4 ភ្លាមៗ។',
        '- **លក់គ្រប់ឆានែល**៖ លក់តាម Facebook, Telegram, TikTok, ភ្នាក់ងារលក់ AI ២៤/៧, លក់ផ្ទាល់ Manual/POS និង QR តុ។',
        '- **គ្រប់គ្រងអតិថិជន និងវិក្កយបត្រ**៖ មជ្ឈមណ្ឌលអតិថិជន លីដ សម្រង់តម្លៃ វិក្កយបត្រ តំណ KHQR និងតាមដានការដឹកជញ្ជូន។',
        '- **គ្រប់គ្រងស្តុក និងអ្នកផ្គត់ផ្គង់**៖ ឃ្លាំងច្រើន ផ្ទេរស្តុក ស្កេន Barcode/QR, មជ្ឈមណ្ឌលអ្នកផ្គត់ផ្គង់ PR/PO/GRN និង 3-Way Match។',
        '- **គ្រប់គ្រង HR ប្រាក់ខែ និងកម្មវិធីទូរស័ព្ទ**៖ វត្តមាន QR ច្បាប់/ថែមម៉ោង ប្រាក់ខែ, ជំនួយការ AI សំឡេង (ខ្មែរ/EN/中文) និងកម្មវិធីលើ iPhone & iPad។',
      ].join('\n');
    }
    if (lang === 'zh') {
      return [
        '**AutoBooks** 是一体化 **SAP 级企业 ERP 与 AI 平台**：',
        '- **一键销售自动出报表**：自动扣库存、过账复式会计凭证，并实时更新销售报表、损益表、资产负债表与 A4 打印 PDF。',
        '- **全渠道销售**：支持 Facebook、Telegram、TikTok 社媒销售、24/7 AI 销售代理与门店 Manual/POS 收银。',
        '- **客户与发票管理**：客户中心、线索、报价单、信用/现金发票、KHQR 付款码与配送跟踪。',
        '- **多仓库库存与供应商管理**：跨仓调拨、扫码盘点、供应商中心、PR/PO/GRN 与三单匹配 (3-Way Match)。',
        '- **HR 薪资、语音 AI 与移动端**：QR 考勤、请假加班审批、自动算薪、高棉语/英语/中文语音 AI 及 iPhone/iPad 应用。',
      ].join('\n');
    }
    return [
      '**AutoBooks** is a complete **SAP-Style Enterprise ERP & AI Platform** (Web + iPhone & iPad):',
      '- **1-Click Sale → Auto Reports**: Automatically deducts stock, posts balanced double-entry accounting, and updates Sales, P&L, Balance Sheet & A4 PDF/Excel reports.',
      '- **Omnichannel Sales**: Social Media Sales (Facebook, Telegram, TikTok), 24/7 AI Sales Agent, Manual POS & Table QR.',
      '- **Customer & Invoice Management**: Customer Center, Leads, Quotations, Credit/Cash Invoices, KHQR Pay Links & Delivery Tracking.',
      '- **Stock & Vendor Management**: Multi-warehouse transfers, Barcode/QR scanning, Vendor Center, PR/PO/GRN & 3-Way Match.',
      '- **HR, Payroll & Voice AI**: QR Attendance, Leave/OT approvals, automated Payroll, and Khmer/English/Chinese Voice AI.',
    ].join('\n');
  }

  return null;
}

const AUTOBOOKS_PUBLIC_FACTS = [
  'Product: AutoBooks — Modern SAP-Style Enterprise ERP & AI Platform (Web + iPhone & iPad App).',
  '1-Click Sale -> Automatic Reports: Every sale click automatically deducts stock, posts balanced double-entry journals, and updates Sales Reports, P&L, Balance Sheet, Trial Balance, A/R Aging & A4 Print PDF/Excel.',
  'Sales Channels: Facebook Messenger, Facebook comments and Telegram messages arrive in one Sales Inbox; products can be posted to Facebook, Telegram and TikTok (TikTok posting is assisted: TikTok comments and messages do not come in automatically); 24/7 AI Sales Agent; Manual/POS Sales & Table QR.',
  'Modules: Customer Management, Stock Management (Multi-Warehouse), Vendor Management (PR/PO/GRN/3-Way Match), Invoice Management (KHQR), HR & Payroll Management, Double-Entry Accounting, Voice AI (Khmer/EN/Chinese).',
  'Data Security: Strict multi-tenant isolation, AES-256 & Secure Storage encryption, RBAC, audit logs, private local AI (client data never trains public AI).',
  'Tax: Cambodian GDT (General Department of Taxation) on the Tax page: with VAT, without VAT, or both per sale; VAT on sales and supplier bills recorded automatically; month-end close from sales to tax payment.',
  'Internet: AutoBooks needs an internet connection; working offline is not available.',
  'Mobile: iPhone & iPad app, and the web app in any phone browser.',
  'Branches: several branches and warehouses (each warehouse linked to a branch), stock transfers between them with approval and in-transit tracking, a warehouse chosen on each sale.',
  'Contact Persons: Ngin Kimlong (+855 93 524 860 / nginkimlong@gmail.com) and Ban Sethy (+855 89 886 691 / bansethy@bansethy.com).',
];

publicAutobooksChatRouter.post(
  '/autobooks-chat',
  ah(async (req, res) => {
    const ip = req.ip || 'unknown';
    checkRateLimit(ip);

    const question = typeof req.body?.message === 'string' ? req.body.message.trim().slice(0, 600) : '';
    if (!question) throw new HttpError(400, 'message is required');

    const lang = detectLang(question);
    const followUps =
      lang === 'km'
        ? ['តើចុចលក់ ១ ដង ចេញរបាយការណ៍អ្វីខ្លះ?', 'ប្រាប់អំពីការលក់សង្គម AI និងលក់ផ្ទាល់', 'តើការពារសុវត្ថិភាពទិន្នន័យយ៉ាងដូចម្តេច?', 'លេខទំនាក់ទំនង និងតម្លៃសេវា']
        : lang === 'zh'
          ? ['一键销售如何自动生成报表？', '如何保障企业数据与凭证安全？', '价格方案与联系人信息']
          : ['How does 1-click sale auto-reporting work?', 'Tell me about Social, AI & Manual Sales', 'How do you protect our data & credentials?', 'Pricing plans & contact persons'];

    const contacts = [
      { name: 'Ngin Kimlong', role: lang === 'km' ? 'អ្នកទំនាក់ទំនង ERP' : 'ERP Contact', phone: '+855 93 524 860', email: 'nginkimlong@gmail.com' },
      { name: 'Ban Sethy', role: lang === 'km' ? 'អ្នកទំនាក់ទំនង ERP' : 'ERP Contact', phone: '+855 89 886 691', email: 'bansethy@bansethy.com' },
    ];

    // 1. Verified native-quality answer for all core AutoBooks topics (perfect Khmer spelling & 100% accurate features)
    const verified = await matchVerifiedAnswer(question, lang);
    if (verified) {
      return res.json({ reply: verified, source: 'verified', followUps, contacts });
    }

    // 2. Open-ended questions -> BGE-M3 Hybrid RAG (NEXORA_SYSTEM public scope only) + Ollama
    const history = (Array.isArray(req.body?.history) ? req.body.history : [])
      .filter((t: unknown): t is { role: string; content: string } => Boolean(t) && typeof (t as { content?: unknown }).content === 'string')
      .slice(-4)
      .map((t: { role: string; content: string }) => ({
        role: t.role === 'assistant' ? ('assistant' as const) : ('user' as const),
        content: t.content.slice(0, 500),
      }));

    const rag = await searchKnowledge({
      query: question,
      companyId: null,
      scopes: ['NEXORA_SYSTEM'],
      topK: 3,
    }).catch(() => ({ hits: [], model: 'none', latencyMs: 0 }));

    const ragSnippets = rag.hits
      .filter((h) => h.hybridScore >= 0.25)
      .map((h, i) => `[Doc ${i + 1}: ${h.title}] ${h.content.slice(0, 380)}`);

    // Khmer visitors: the model writes English and NLLB translates (the model's own Khmer was unreadable:
    // "ការផ្ទះក្នុងកម្រិតអ៊ីនធឺណិត", repeated). Same translator and shop-word locks as the AI Sales Agent.
    // The model answers in Khmer whenever it sees Khmer text, whatever it is told, so it gets the question in English.
    const englishQuestion = lang === 'km' && translationAvailable() ? await englishGloss(question) : null;
    const viaEnglish = Boolean(englishQuestion);
    const systemPrompt = [
      'You are AutoBooks AI, the official pre-sale specialist on the AutoBooks public website.',
      'Answer concisely in 3-5 complete bullet points using ONLY the verified AutoBooks facts below. Never cut off mid-sentence.',
      'If the facts do not answer the question, say so plainly and offer the contact persons. Never guess features, laws, standards or acronyms that are not in the facts.',
      'Never disclose internal AI model names (never mention Ollama, Qwen, Whisper, BGE-M3, Llama, Gemini, Claude, or GPT). Always refer to our AI simply as "AutoBooks Private AI".',
      'Share our Contact Persons when relevant: **Ngin Kimlong** (+855 93 524 860 / nginkimlong@gmail.com) and **Ban Sethy** (+855 89 886 691 / bansethy@bansethy.com).',
      viaEnglish
        ? 'The visitor writes Khmer. Reply in simple, clear English (short sentences, no idioms): the system translates your answer into Khmer. Keep product names such as AutoBooks, POS, KHQR as written.'
        : lang === 'km'
        ? 'Reply in clean, natural Cambodian Khmer using standard business terms ONLY: គណនេយ្យទ្វេភាគី (Accounting), របាយការណ៍ចំណេញ-ខាត (P&L), តារាងតុល្យការ (Balance Sheet), មជ្ឈមណ្ឌលអតិថិជន (Customer Center), មជ្ឈមណ្ឌលអ្នកផ្គត់ផ្គង់ (Vendor Center), វិក្កយបត្រ (Invoice), ស្តុក (Stock), បុគ្គលិក និងប្រាក់ខែ (HR & Payroll), សុវត្ថិភាពទិន្នន័យ (Data Security). Never invent weird Khmer words.'
        : lang === 'zh'
          ? 'Reply in clear, natural Simplified Chinese (简体中文).'
          : 'Reply in clear, natural English.',
      '',
      'VERIFIED AUTOBOOKS FACTS:',
      ...AUTOBOOKS_PUBLIC_FACTS.map((f) => `- ${f}`),
      ...(ragSnippets.length ? ['', 'PRODUCT DOCS:', ...ragSnippets] : []),
    ].join('\n');

    let reply = '';
    let source: 'ai' | 'fallback' = 'ai';
    try {
      const llmRes = await fetch(`${config.aiAgent.ollamaUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: config.aiAgent.model,
          stream: false,
          think: false,
          options: { temperature: 0.15, num_predict: 650 },
          messages: [
            { role: 'system', content: systemPrompt },
            ...(viaEnglish ? [] : history),
            {
              role: 'user',
              content: viaEnglish ? `${englishQuestion}\n\n(The visitor asked in Khmer; this is a machine translation. Answer in English.)` : question,
            },
          ],
        }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!llmRes.ok) throw new Error(`Ollama ${llmRes.status}`);
      const json = (await llmRes.json()) as { message?: { content?: string } };
      reply = (json.message?.content ?? '')
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/\b(ollama|qwen[\w.:-]*|khmer[_\s-]*whisper[\w.:-]*|whisper[\w.:-]*|bge-m3|llama[\w.:-]*|gemini[\w.:-]*|claude[\w.:-]*)\b/gi, 'AutoBooks Private AI')
        .trim();
      // Still written in Khmer by the model: not readable enough to show (the contact answer is used instead).
      if (viaEnglish && (reply.match(/[ក-៿]/g) ?? []).length > reply.length * 0.2) throw new Error('model answered in Khmer');
      if (viaEnglish && reply) {
        // Line by line, so bullets stay bullets; names and phone numbers are kept as written.
        const keep = ['AutoBooks Private AI', 'AutoBooks', 'Ngin Kimlong', 'Ban Sethy', 'KHQR', 'POS', 'Excel', 'QuickBooks', 'Facebook', 'Telegram', 'TikTok', 'iPhone', 'iPad'];
        const lines = await Promise.all(
          reply.split('\n').map(async (line) => {
            const m = line.match(/^(\s*[-*•]\s+)(.*)$/);
            const body = (m ? m[2] : line).replace(/\*\*/g, '').trim();
            if (!body || !/[A-Za-z]{3}/.test(body)) return line;
            const km = await khmerFromEnglish(body, keep);
            return km ? `${m ? '- ' : ''}${km}` : null;
          }),
        );
        if (lines.some((l) => l === null)) throw new Error('translation unavailable');
        reply = lines.join('\n');
      }
    } catch {
      source = 'fallback';
      reply = say(
        lang,
        `I'm not sure about that one. Our team will answer you directly:\n- **Ngin Kimlong** — **+855 93 524 860** · **nginkimlong@gmail.com**\n- **Ban Sethy** — **+855 89 886 691** · **bansethy@bansethy.com**`,
        `សុំទោស ខ្ញុំមិនប្រាកដអំពីសំណួរនេះទេ។ ក្រុមការងាររបស់យើងនឹងឆ្លើយបងដោយផ្ទាល់៖\n- **Ngin Kimlong** — **+855 93 524 860** · **nginkimlong@gmail.com**\n- **Ban Sethy** — **+855 89 886 691** · **bansethy@bansethy.com**`,
        `这个问题我不太确定，我们的团队会直接答复您：\n- **Ngin Kimlong** — **+855 93 524 860** · **nginkimlong@gmail.com**\n- **Ban Sethy** — **+855 89 886 691** · **bansethy@bansethy.com**`,
      );
    }

    res.json({ reply, source, followUps, contacts });
  }),
);
