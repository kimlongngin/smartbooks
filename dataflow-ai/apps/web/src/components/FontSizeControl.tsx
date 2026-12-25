import { useEffect, useState } from 'react';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { Card, Icon } from './ui';

const STORAGE_KEY = 'nexora_font_scale_v2';

export type FontSizeOption = 'normal' | 'medium' | 'large';

const OPTIONS: { key: FontSizeOption; zoom: string; en: string; km: string; previewCls: string; descEn: string; descKm: string }[] = [
  { key: 'normal', zoom: '', en: 'Normal', km: 'ធម្មតា', previewCls: 'text-[14px]', descEn: 'Default comfortable size (100%)', descKm: 'ទំហំលំនាំដើម (១០០%)' },
  { key: 'medium', zoom: '110%', en: 'Medium', km: 'មធ្យម', previewCls: 'text-[16px]', descEn: 'Slightly larger for easier reading (110%)', descKm: 'ធំជាងបន្តិច ស្រួលអាន (១១០%)' },
  { key: 'large', zoom: '120%', en: 'Large', km: 'ធំ', previewCls: 'text-[18px]', descEn: 'Largest text across all pages (120%)', descKm: 'អក្សរធំជាងគេគ្រប់ទំព័រ (១២០%)' },
];

function readSavedOption(): FontSizeOption {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === 'normal' || raw === 'medium' || raw === 'large') return raw;
  } catch {
    // ignore storage errors
  }
  return 'normal';
}

export function applyFontSize(opt: FontSizeOption) {
  try {
    localStorage.setItem(STORAGE_KEY, opt);
  } catch {
    // ignore storage errors
  }
  const found = OPTIONS.find((o) => o.key === opt) ?? OPTIONS[0];
  document.documentElement.style.zoom = found.zoom;
}

// Apply saved preference immediately when the app loads.
if (typeof window !== 'undefined') {
  applyFontSize(readSavedOption());
}

/** Display font-size selector (Normal / Medium / Large) for the Settings page. */
export function FontSizeSettingsCard() {
  const { km, t } = useI18n();
  const [selected, setSelected] = useState<FontSizeOption>(() => readSavedOption());

  useEffect(() => {
    applyFontSize(selected);
  }, [selected]);

  return (
    <Card className="p-space-xl">
      <div className="mb-space-md flex items-center gap-2.5">
        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
          <Icon name="text_fields" className="text-[20px]" />
        </span>
        <div>
          <h2 className="font-headline-sm text-headline-sm text-on-surface">{t('Display & Font Size', 'ការបង្ហាញ និងទំហំអក្សរ')}</h2>
          <p className="text-xs text-outline">
            {t('Choose how large text appears across the dashboard. Saved automatically.', 'ជ្រើសរើសទំហំអក្សរសម្រាប់គ្រប់ទំព័រ។ រក្សាទុកដោយស្វ័យប្រវត្តិ។')}
          </p>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" role="radiogroup" aria-label={t('Font size', 'ទំហំអក្សរ')}>
        {OPTIONS.map((opt) => {
          const active = selected === opt.key;
          return (
            <button
              key={opt.key}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setSelected(opt.key)}
              className={cx(
                'flex flex-col items-start gap-1.5 rounded-2xl border p-4 text-left transition',
                active
                  ? 'border-blue-600 bg-blue-50/70 ring-2 ring-blue-600/20'
                  : 'border-slate-200 bg-white hover:border-blue-300 hover:bg-slate-50',
              )}
            >
              <div className="flex w-full items-center justify-between">
                <span className={cx('font-bold text-slate-900', opt.previewCls)}>
                  Aa · {km ? opt.km : opt.en}
                </span>
                <Icon
                  name={active ? 'radio_button_checked' : 'radio_button_unchecked'}
                  className={cx('text-[20px]', active ? 'text-blue-600' : 'text-slate-300')}
                />
              </div>
              <span className="text-xs text-slate-500">{km ? opt.descKm : opt.descEn}</span>
            </button>
          );
        })}
      </div>
    </Card>
  );
}
