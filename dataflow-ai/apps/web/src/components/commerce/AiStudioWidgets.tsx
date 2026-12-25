import { useState } from 'react';
import { Button, Icon, Modal } from '@/components/ui';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast } from '@/stores';
import { money, type ProductCardItem } from './AiAssist';

// ───────────────────────── Interactive Product Cards ─────────────────────────

export function ProductCardGrid({
  items,
  onAddToOrder,
  addingId,
}: {
  items: ProductCardItem[];
  onAddToOrder?: (item: ProductCardItem) => void;
  addingId?: string | null;
}) {
  const { t, lang } = useI18n();
  if (!items.length) return null;
  return (
    <div className="mt-2.5 grid gap-2.5 sm:grid-cols-2">
      {items.map((p) => {
        const outOfStock = p.stock !== null && p.stock <= 0;
        const img = p.images?.[0];
        const title = lang === 'km' && p.nameKm ? p.nameKm : p.name;
        const subTitle = lang === 'km' && p.nameKm ? p.name : p.nameKm;
        return (
          <div
            key={p.productId}
            className="group flex flex-col justify-between overflow-hidden rounded-2xl border border-slate-200 bg-white p-3 shadow-sm transition hover:border-indigo-300 hover:shadow-md"
          >
            <div className="flex gap-3">
              {img ? (
                <img
                  src={img}
                  alt={p.name}
                  loading="lazy"
                  className="h-16 w-16 shrink-0 rounded-xl border border-slate-100 bg-slate-50 object-cover"
                />
              ) : (
                <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-50 to-purple-50 text-indigo-500">
                  <Icon name="inventory_2" className="text-[26px]" />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-1.5">
                  <div className="min-w-0">
                    <h4 className="truncate text-sm font-bold text-slate-900" title={p.name}>
                      {title}
                    </h4>
                    {subTitle && <p className="truncate text-[11px] text-slate-500">{subTitle}</p>}
                  </div>
                  <span
                    className={cx(
                      'shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold',
                      outOfStock ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-700',
                    )}
                  >
                    {outOfStock
                      ? t('Out of stock', 'អស់ស្តុក')
                      : p.stock === null
                        ? t('In stock', 'មានក្នុងស្តុក')
                        : t(`${p.stock} in stock`, `នៅសល់ ${p.stock}`)}
                  </span>
                </div>
                {p.description && <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-slate-500">{p.description}</p>}
                <div className="mt-1.5 flex flex-wrap items-baseline gap-2">
                  <span className="text-sm font-extrabold text-indigo-700">{money(p.price, p.currency)}</span>
                  {p.regularPrice && p.regularPrice > p.price && (
                    <span className="text-[11px] text-slate-400 line-through">{money(p.regularPrice, p.currency)}</span>
                  )}
                  {p.sku && <span className="font-mono text-[10px] text-slate-400">SKU: {p.sku}</span>}
                </div>
              </div>
            </div>
            <div className="mt-2.5 flex items-center gap-2 border-t border-slate-100 pt-2">
              {onAddToOrder && (
                <button
                  type="button"
                  disabled={outOfStock || addingId === p.productId}
                  onClick={() => onAddToOrder(p)}
                  className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-600 to-purple-600 px-3 text-xs font-bold text-white shadow-sm transition hover:from-indigo-700 hover:to-purple-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Icon name="add_shopping_cart" className="text-[15px]" />
                  {addingId === p.productId ? t('Adding…', 'កំពុងបន្ថែម…') : t('Add to order', 'បន្ថែមទៅការបញ្ជាទិញ')}
                </button>
              )}
              <a
                href={p.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-8 items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                <Icon name="open_in_new" className="text-[14px]" />
                {t('View', 'មើល')}
              </a>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ───────────────────────── Browser Voice Helpers (ASR & TTS) ─────────────────────────

export function speakText(text: string, langCode = 'km-KH', rate = 1.0) {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    toast.error('Text-to-speech is not supported in this browser');
    return;
  }
  window.speechSynthesis.cancel();
  const clean = text.replace(/https?:\/\/\S+/g, '').replace(/[•🛍🧾💳]/g, '').trim();
  if (!clean) return;
  const utter = new SpeechSynthesisUtterance(clean);
  utter.lang = langCode;
  utter.rate = Math.min(2, Math.max(0.5, rate));
  const voices = window.speechSynthesis.getVoices();
  const match = voices.find((v) => v.lang.toLowerCase().startsWith(langCode.slice(0, 2).toLowerCase()));
  if (match) utter.voice = match;
  window.speechSynthesis.speak(utter);
}

export function VoiceMicButton({
  langCode,
  disabled,
  onTranscript,
}: {
  langCode: string;
  disabled?: boolean;
  onTranscript: (text: string) => void;
}) {
  const { t } = useI18n();
  const [listening, setListening] = useState(false);

  const toggle = () => {
    const w = window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike; webkitSpeechRecognition?: new () => SpeechRecognitionLike };
    const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Ctor) {
      toast.error(t('Voice input requires Chrome or Edge', 'ការបញ្ចូលសំឡេងត្រូវការ Chrome ឬ Edge'));
      return;
    }
    if (listening) {
      setListening(false);
      return;
    }
    const rec = new Ctor();
    rec.lang = langCode;
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    setListening(true);
    rec.onresult = (ev) => {
      const transcript = ev.results?.[0]?.[0]?.transcript?.trim();
      if (transcript) onTranscript(transcript);
      setListening(false);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
  };

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={toggle}
      title={t('Speak as customer (Voice ASR)', 'និយាយជាអតិថិជន (សំឡេង)')}
      className={cx(
        'inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border transition disabled:opacity-50',
        listening
          ? 'animate-pulse border-rose-400 bg-rose-50 text-rose-600 ring-2 ring-rose-200'
          : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300 hover:text-indigo-600',
      )}
    >
      <Icon name={listening ? 'graphic_eq' : 'mic'} className="text-[19px]" />
    </button>
  );
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((ev: { results?: { [i: number]: { [j: number]: { transcript?: string } } } }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
}

// ───────────────────────── Message Action & Feedback Bar ─────────────────────────

export function TurnFeedbackBar({
  replyText,
  turnId,
  existingRating,
  existingCorrection,
  ttsLang,
  ttsRate,
  onSubmitFeedback,
  submitting,
}: {
  replyText: string;
  turnId: string;
  existingRating?: 'UP' | 'DOWN' | null;
  existingCorrection?: string | null;
  ttsLang: string;
  ttsRate: number;
  onSubmitFeedback: (payload: { turnId: string; rating: 'UP' | 'DOWN'; correctedReply?: string; reason?: string }) => void;
  submitting?: boolean;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [correction, setCorrection] = useState(existingCorrection || replyText);
  const [reason, setReason] = useState('');

  return (
    <div className="mt-1.5 flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
        <button
          type="button"
          onClick={() => speakText(replyText, ttsLang, ttsRate)}
          className="inline-flex items-center gap-1 rounded-lg px-1.5 py-0.5 text-slate-500 hover:bg-slate-100 hover:text-indigo-700"
          title={t('Play voice response', 'ស្តាប់សំឡេងឆ្លើយតប')}
        >
          <Icon name="volume_up" className="text-[14px]" />
          {t('Listen', 'ស្តាប់')}
        </button>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(replyText);
            toast.success(t('Copied reply', 'បានចម្លងចម្លើយ'));
          }}
          className="inline-flex items-center gap-1 rounded-lg px-1.5 py-0.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
        >
          <Icon name="content_copy" className="text-[13px]" />
          {t('Copy', 'ចម្លង')}
        </button>
        <button
          type="button"
          disabled={submitting}
          onClick={() => onSubmitFeedback({ turnId, rating: 'UP' })}
          className={cx(
            'inline-flex items-center gap-0.5 rounded-lg px-1.5 py-0.5 transition',
            existingRating === 'UP' ? 'bg-emerald-50 font-bold text-emerald-700' : 'text-slate-400 hover:bg-slate-100 hover:text-emerald-600',
          )}
          title={t('Good response (approve for AI Training)', 'ចម្លើយល្អ')}
        >
          <Icon name="thumb_up" className="text-[13px]" />
        </button>
        <button
          type="button"
          disabled={submitting}
          onClick={() => setEditing((v) => !v)}
          className={cx(
            'inline-flex items-center gap-0.5 rounded-lg px-1.5 py-0.5 transition',
            existingRating === 'DOWN' ? 'bg-rose-50 font-bold text-rose-700' : 'text-slate-400 hover:bg-slate-100 hover:text-rose-600',
          )}
          title={t('Needs improvement / provide better Khmer or sales reply', 'កែលម្អចម្លើយ')}
        >
          <Icon name="thumb_down" className="text-[13px]" />
        </button>
      </div>
      {editing && (
        <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-2.5 text-xs">
          <div className="mb-1.5 font-bold text-amber-900">
            {t('Suggest better reply (saved to AI Training dataset)', 'ស្នើចម្លើយល្អជាងនេះ (រក្សាទុកក្នុង AI Training)')}
          </div>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={t('What was wrong? e.g. Unnatural Khmer, missed promo…', 'មានបញ្ហាអ្វី? ឧ. ភាសាខ្មែរមិនធម្មជាតិ…')}
            className="mb-1.5 h-8 w-full rounded-lg border border-amber-200 bg-white px-2.5 text-xs text-slate-800 focus:border-indigo-400 focus:outline-none"
          />
          <textarea
            rows={2}
            value={correction}
            onChange={(e) => setCorrection(e.target.value)}
            placeholder={t('Write the ideal salesperson reply…', 'សរសេរចម្លើយអ្នកលក់ដ៏ល្អ…')}
            className="w-full rounded-lg border border-amber-200 bg-white p-2 text-xs text-slate-800 focus:border-indigo-400 focus:outline-none"
          />
          <div className="mt-1.5 flex justify-end gap-1.5">
            <Button size="sm" variant="secondary" onClick={() => setEditing(false)}>
              {t('Cancel', 'បោះបង់')}
            </Button>
            <Button
              size="sm"
              loading={submitting}
              onClick={() => {
                onSubmitFeedback({ turnId, rating: 'DOWN', reason: reason.trim() || undefined, correctedReply: correction.trim() || undefined });
                setEditing(false);
              }}
            >
              {t('Save correction', 'រក្សាទុកការកែ')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── Simulated KHQR Modal (Test Mode Only) ─────────────────────────

export function SimulatedKhqrModal({
  open,
  onClose,
  reference,
  amount,
  currency,
  paymentStatus,
  onMarkPaid,
  loading,
}: {
  open: boolean;
  onClose: () => void;
  reference: string;
  amount: number;
  currency: string;
  paymentStatus: string;
  onMarkPaid: () => void;
  loading?: boolean;
}) {
  const { t } = useI18n();
  const paid = paymentStatus === 'SIMULATED_PAID';
  return (
    <Modal open={open} onClose={onClose} title={t('Simulated KHQR Payment (Test Mode)', 'KHQR សាកល្បង (របៀបសាកល្បង)')}>
      <div className="flex flex-col items-center gap-4 text-center">
        <span className="rounded-full bg-amber-50 px-3 py-1 text-xs font-bold text-amber-800 ring-1 ring-amber-200">
          {t('Test simulation only — no real bank charge or accounting entry', 'សម្រាប់សាកល្បងប៉ុណ្ណោះ — មិនកាត់ប្រាក់ពិត ឬកត់ត្រាគណនេយ្យទេ')}
        </span>
        <div className="flex h-44 w-44 flex-col items-center justify-center rounded-2xl border-2 border-dashed border-indigo-300 bg-indigo-50/40 p-4">
          <Icon name={paid ? 'verified' : 'qr_code_2'} className={cx('text-[84px]', paid ? 'text-emerald-600' : 'text-indigo-700')} />
          <span className="mt-1 font-mono text-[11px] font-bold text-slate-600">{reference}</span>
        </div>
        <div>
          <div className="text-2xl font-extrabold text-slate-900">{money(amount, currency)}</div>
          <div className={cx('mt-1 text-xs font-bold', paid ? 'text-emerald-700' : 'text-amber-700')}>
            {paid ? t('Simulated Bank Verified · Paid', 'បានផ្ទៀងផ្ទាត់ការបង់សាកល្បង · រួចរាល់') : t('Awaiting simulated scan…', 'កំពុងរង់ចាំការស្កេនសាកល្បង…')}
          </div>
        </div>
        <div className="flex w-full gap-2">
          {!paid && (
            <Button className="flex-1" icon="check_circle" loading={loading} onClick={onMarkPaid}>
              {t('Simulate Bank Verified Paid', 'សាកល្បងថាធនាគារបានបញ្ជាក់បង់រួច')}
            </Button>
          )}
          <Button variant="secondary" className={paid ? 'flex-1' : ''} onClick={onClose}>
            {t('Close', 'បិទ')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
