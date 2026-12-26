import { Link } from 'react-router-dom';
import { Icon } from '@/components/ui';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';

/** Version of this notice; sign-up and the web chat record it with each agreement. */
export const PRIVACY_NOTICE_VERSION = '2026-12-26';

type Section = { en: { title: string; body: string[] }; km: { title: string; body: string[] } };

const SECTIONS: Section[] = [
  {
    en: {
      title: 'What we collect',
      body: [
        'Your account: name, email and a protected (hashed) password.',
        'Business records your company enters: sales, stock, customers, suppliers, accounting, tax and payroll.',
        'Customer chats: messages, voice messages, and the name, phone and address a customer gives to place an order.',
        'Payments: KHQR (Bakong) payment references and amounts. AutoBooks does not collect card numbers.',
        'Technical data: the sign-in cookie, IP address and activity logs that keep accounts safe.',
      ],
    },
    km: {
      title: 'ព័ត៌មានដែលយើងប្រមូល',
      body: [
        'គណនីរបស់អ្នក៖ ឈ្មោះ អ៊ីមែល និងពាក្យសម្ងាត់ដែលបានការពារ (hash)។',
        'កំណត់ត្រាអាជីវកម្មដែលក្រុមហ៊ុនអ្នកបញ្ចូល៖ ការលក់ ស្តុក អតិថិជន អ្នកផ្គត់ផ្គង់ គណនេយ្យ ពន្ធ និងប្រាក់ខែ។',
        'ការជជែកជាមួយអតិថិជន៖ សារ សារសំឡេង និងឈ្មោះ លេខទូរស័ព្ទ អាសយដ្ឋាន ដែលអតិថិជនផ្តល់ដើម្បីកុម្ម៉ង់។',
        'ការបង់ប្រាក់៖ លេខយោង និងចំនួនទឹកប្រាក់ KHQR (Bakong)។ AutoBooks មិនប្រមូលលេខកាតទេ។',
        'ទិន្នន័យបច្ចេកទេស៖ cookie ចូលគណនី អាសយដ្ឋាន IP និងកំណត់ហេតុសកម្មភាព ដើម្បីការពារគណនី។',
      ],
    },
  },
  {
    en: {
      title: 'How we use it',
      body: [
        'To run AutoBooks for your company: selling, stock, books, tax reports, payroll and support.',
        'To bill your plan and send reminders about your trial, renewal and payments.',
        'We do not sell personal data, and we do not use your business records for advertising.',
      ],
    },
    km: {
      title: 'របៀបដែលយើងប្រើ',
      body: [
        'ដើម្បីដំណើរការ AutoBooks សម្រាប់ក្រុមហ៊ុនអ្នក៖ ការលក់ ស្តុក បញ្ជីគណនេយ្យ របាយការណ៍ពន្ធ ប្រាក់ខែ និងជំនួយ។',
        'ដើម្បីគិតថ្លៃគម្រោង និងផ្ញើការរំលឹកអំពីការសាកល្បង ការបន្ត និងការបង់ប្រាក់។',
        'យើងមិនលក់ទិន្នន័យផ្ទាល់ខ្លួនទេ ហើយមិនប្រើកំណត់ត្រាអាជីវកម្មរបស់អ្នកសម្រាប់ការផ្សាយពាណិជ្ជកម្មទេ។',
      ],
    },
  },
  {
    en: {
      title: 'AI in AutoBooks',
      body: [
        'Ask Suosdey and the AI sales agent read the messages and records they need to answer.',
        'Today these AI models run on servers that AutoBooks operates itself.',
        'If AutoBooks uses an AI provider outside Cambodia, we tell you first, and customers are asked to agree before their chat messages are sent there.',
        'Each shop chooses whether the AI only suggests replies or answers customers by itself.',
      ],
    },
    km: {
      title: 'AI ក្នុង AutoBooks',
      body: [
        'Ask Suosdey និងភ្នាក់ងារលក់ AI អានសារ និងកំណត់ត្រាដែលត្រូវការដើម្បីឆ្លើយ។',
        'បច្ចុប្បន្ន ម៉ូដែល AI ទាំងនេះដំណើរការលើម៉ាស៊ីនមេដែល AutoBooks គ្រប់គ្រងដោយខ្លួនឯង។',
        'បើ AutoBooks ប្រើក្រុមហ៊ុន AI នៅក្រៅប្រទេសកម្ពុជា យើងនឹងប្រាប់អ្នកជាមុន ហើយអតិថិជនត្រូវយល់ព្រមមុនពេលសារជជែករបស់ពួកគេត្រូវបានផ្ញើទៅទីនោះ។',
        'ហាងនីមួយៗជ្រើសរើសថា AI គ្រាន់តែស្នើចម្លើយ ឬឆ្លើយអតិថិជនដោយខ្លួនឯង។',
      ],
    },
  },
  {
    en: {
      title: 'Who else sees it',
      body: [
        'Bakong (National Bank of Cambodia), to confirm KHQR payments.',
        'Telegram, Facebook or TikTok, only when a shop connects them to send and receive messages or posts.',
        'An AI provider outside Cambodia, only after the agreement described above.',
        'Authorities, only when the law requires it.',
      ],
    },
    km: {
      title: 'អ្នកផ្សេងដែលឃើញទិន្នន័យ',
      body: [
        'Bakong (ធនាគារជាតិនៃកម្ពុជា) ដើម្បីបញ្ជាក់ការបង់ប្រាក់ KHQR។',
        'Telegram Facebook ឬ TikTok តែពេលហាងភ្ជាប់វា ដើម្បីផ្ញើ និងទទួលសារ ឬការបង្ហោះ។',
        'ក្រុមហ៊ុន AI នៅក្រៅប្រទេសកម្ពុជា តែក្រោយការយល់ព្រមដូចបានរៀបរាប់ខាងលើ។',
        'អាជ្ញាធរ តែពេលច្បាប់តម្រូវ។',
      ],
    },
  },
  {
    en: {
      title: 'Your choices',
      body: [
        'Export your data at any time, on every plan, including Free.',
        'Ask us to correct or delete your personal data. Records the law requires a business to keep, such as tax records, stay for the time the law sets.',
        'When a paid plan ends, its records stay readable and exportable; nothing is deleted.',
      ],
    },
    km: {
      title: 'ជម្រើសរបស់អ្នក',
      body: [
        'នាំចេញទិន្នន័យរបស់អ្នកបានគ្រប់ពេល លើគ្រប់គម្រោង រួមទាំងគម្រោងឥតគិតថ្លៃ។',
        'ស្នើឱ្យយើងកែ ឬលុបទិន្នន័យផ្ទាល់ខ្លួនរបស់អ្នក។ កំណត់ត្រាដែលច្បាប់តម្រូវឱ្យរក្សា ដូចជាកំណត់ត្រាពន្ធ នៅរក្សាតាមរយៈពេលដែលច្បាប់កំណត់។',
        'ពេលគម្រោងបង់ប្រាក់បញ្ចប់ កំណត់ត្រារបស់វានៅអាចមើល និងនាំចេញបាន គ្មានអ្វីត្រូវលុបទេ។',
      ],
    },
  },
  {
    en: {
      title: 'Cambodian law',
      body: [
        'Cambodia’s personal data protection law is still a draft. AutoBooks asks for your agreement now and will update this notice when the law starts.',
        'We show the date of this notice at the top; when it changes, we ask you to agree again.',
      ],
    },
    km: {
      title: 'ច្បាប់កម្ពុជា',
      body: [
        'ច្បាប់ការពារទិន្នន័យផ្ទាល់ខ្លួនរបស់កម្ពុជានៅជាសេចក្តីព្រាង។ AutoBooks សុំការយល់ព្រមរបស់អ្នកឥឡូវនេះ ហើយនឹងកែប្រែសេចក្តីជូនដំណឹងនេះពេលច្បាប់ចូលជាធរមាន។',
        'យើងបង្ហាញកាលបរិច្ឆេទនៃសេចក្តីជូនដំណឹងនេះនៅខាងលើ។ ពេលវាផ្លាស់ប្តូរ យើងនឹងសុំឱ្យអ្នកយល់ព្រមម្ដងទៀត។',
      ],
    },
  },
];

/** Public privacy notice in Khmer and English. No sign-in needed. */
export default function PrivacyPage() {
  const { lang, setLang } = useI18n();
  const km = lang === 'km';
  const switchLang = (next: 'en' | 'km') => {
    setLang(next);
    window.localStorage.setItem('nexora-lang', next);
  };
  return (
    <div className={cx('min-h-screen bg-surface', km && 'font-khmer')}>
      <header className="sticky top-0 z-20 border-b border-outline-variant/20 bg-surface/90 backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-5 py-3">
          <Link to="/autobooks" className="flex items-center gap-2 text-lg font-black text-primary">
            <Icon name="menu_book" className="text-[24px]" /> AutoBooks
          </Link>
          <div className="inline-flex rounded-full bg-surface-container-low p-0.5 text-xs font-bold">
            {(['km', 'en'] as const).map((l) => (
              <button key={l} type="button" onClick={() => switchLang(l)} className={cx('rounded-full px-3 py-1', lang === l ? 'bg-primary text-white' : 'text-on-surface-variant')}>
                {l === 'km' ? 'ខ្មែរ' : 'English'}
              </button>
            ))}
          </div>
        </div>
      </header>
      <main className="mx-auto flex max-w-3xl flex-col gap-6 px-5 py-10">
        <div>
          <h1 className="text-3xl font-black text-on-surface">{km ? 'សេចក្តីជូនដំណឹងអំពីឯកជនភាព' : 'Privacy notice'}</h1>
          <p className="mt-2 text-sm text-on-surface-variant">
            {km
              ? 'របៀបដែល AutoBooks ប្រមូល ប្រើ និងការពារទិន្នន័យរបស់អ្នក និងរបស់អតិថិជនអ្នក។'
              : 'How AutoBooks collects, uses and protects your data and your customers’ data.'}
          </p>
          <p className="mt-1 text-xs text-outline">
            {km ? 'កាលបរិច្ឆេទ' : 'Dated'} {PRIVACY_NOTICE_VERSION}
          </p>
        </div>
        {SECTIONS.map((s) => {
          const t = km ? s.km : s.en;
          return (
            <section key={s.en.title} className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
              <h2 className="text-base font-bold text-on-surface">{t.title}</h2>
              <ul className="mt-2 space-y-1.5 text-sm text-on-surface-variant">
                {t.body.map((b) => (
                  <li key={b} className="flex items-start gap-2">
                    <Icon name="check" className="mt-0.5 text-[16px] text-primary" />
                    <span>{b}</span>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
        <p className="text-xs text-outline">
          {km ? 'សំណួរ? ទាក់ទងផ្នែកជំនួយ AutoBooks តាមរយៈទំព័រ AutoBooks។' : 'Questions? Contact AutoBooks support through the AutoBooks page.'}{' '}
          <Link to="/autobooks" className="font-semibold text-primary hover:underline">
            AutoBooks
          </Link>
        </p>
      </main>
    </div>
  );
}
