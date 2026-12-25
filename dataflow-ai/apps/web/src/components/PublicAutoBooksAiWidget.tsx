import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from './ui';
import { cx } from '@/lib/format';
import type { SiteLang } from '@/pages/public/nexoraI18n';

interface Msg {
  role: 'user' | 'assistant';
  content: string;
  followUps?: string[];
}

function SimpleRich({ text }: { text: string }) {
  const inline = (s: string) =>
    s.split(/(\*\*[^*]+\*\*)/g).map((part, idx) =>
      part.startsWith('**') && part.endsWith('**') ? <strong key={idx}>{part.slice(2, -2)}</strong> : <span key={idx}>{part}</span>,
    );
  return (
    <div className="space-y-1">
      {text.split('\n').map((line, i) => {
        const trimmed = line.trim();
        if (!trimmed) return null;
        if (/^[-*•]\s+/.test(trimmed)) {
          return (
            <div key={i} className="flex items-start gap-1.5 pl-1">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-500" />
              <span>{inline(trimmed.replace(/^[-*•]\s+/, ''))}</span>
            </div>
          );
        }
        return <p key={i}>{inline(trimmed)}</p>;
      })}
    </div>
  );
}

const STARTERS: Record<SiteLang, string[]> = {
  en: [
    'How does 1-click sale auto-reporting work?',
    'Tell me about Social, AI & Manual Sales',
    'How do you protect our company data & credentials?',
    'Pricing plans, free trial & contact person',
  ],
  km: [
    'តើចុចលក់ ១ ដង ចេញរបាយការណ៍អ្វីខ្លះ?',
    'ប្រាប់អំពីការលក់សង្គម AI និងលក់ផ្ទាល់ (Manual)',
    'តើ AutoBooks ការពារសុវត្ថិភាពទិន្នន័យយ៉ាងដូចម្តេច?',
    'តម្លៃសេវា ការសាកល្បង និងអ្នកទំនាក់ទំនង',
  ],
};

export function PublicAutoBooksAiWidget({ lang }: { lang: SiteLang }) {
  const km = lang === 'km';
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [turns, setTurns] = useState<Msg[]>([]);
  const [busy, setBusy] = useState(false);
  const [queued, setQueued] = useState<string[]>([]);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [turns, busy, open]);

  const runQuestion = async (q: string) => {
    setBusy(true);
    setTurns((prev) => [...prev, { role: 'user', content: q }]);
    try {
      const res = await fetch('/api/v1/public/autobooks-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: q,
          history: turns.slice(-4).map((t) => ({ role: t.role, content: t.content })),
        }),
      });
      const data = (await res.json()) as { reply?: string; error?: string; followUps?: string[] };
      if (!res.ok) throw new Error(data.error || 'Unable to respond right now');
      setTurns((prev) => [...prev, { role: 'assistant', content: data.reply || '', followUps: data.followUps }]);
    } catch (err) {
      setTurns((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: km
            ? `សូមអភ័យទោស៖ ${(err as Error).message}។ សូមទាក់ទង **Ngin Kimlong** តាមលេខ **+855 93 524 860**។`
            : `Sorry: ${(err as Error).message}. You can reach **Ngin Kimlong** directly at **+855 93 524 860**.`,
        },
      ]);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!busy && queued.length > 0) {
      const [next, ...rest] = queued;
      setQueued(rest);
      void runQuestion(next);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, queued]);

  const send = (preset?: string) => {
    const q = (preset ?? input).trim();
    if (!q) return;
    if (!preset) setInput('');
    if (busy) {
      setQueued((prev) => [...prev, q]);
      return;
    }
    void runQuestion(q);
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="fixed bottom-5 right-5 z-[120] inline-flex items-center gap-2.5 rounded-full bg-gradient-to-r from-indigo-600 to-violet-600 px-5 py-3.5 text-sm font-bold text-white shadow-xl ring-2 ring-white/40 transition hover:scale-[1.03] hover:brightness-110"
      >
        <Icon name="auto_awesome" className="text-[20px]" />
        <span>{km ? 'សួរ AutoBooks AI' : 'Ask AutoBooks AI'}</span>
      </button>
    );
  }

  return (
    <div
      role="dialog"
      aria-label="Ask AutoBooks AI"
      className="fixed bottom-5 right-5 z-[130] flex h-[min(640px,calc(100vh-40px))] w-[min(420px,calc(100vw-24px))] flex-col overflow-hidden rounded-3xl bg-white shadow-2xl ring-1 ring-slate-200"
    >
      {/* Header */}
      <div className="flex items-center justify-between bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-3.5 text-white">
        <div className="flex items-center gap-2.5">
          <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-white/15 ring-1 ring-white/25">
            <Icon name="auto_awesome" className="text-[22px]" />
          </span>
          <div>
            <div className="flex items-center gap-2 text-[15px] font-bold">
              {km ? 'AutoBooks AI ជំនួយការអតិថិជន' : 'Ask AutoBooks AI'}
              <span className="inline-flex items-center gap-1 rounded-full bg-white/15 px-2 py-0.5 text-[10px] font-semibold">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-300" /> 24/7
              </span>
            </div>
            <div className="text-[11px] text-indigo-100">{km ? 'ឆ្លើយជាភាសាខ្មែរ អង់គ្លេស និងចិន' : 'Khmer · English · 中文 · SAP-Style ERP'}</div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label="Close"
          className="flex h-8 w-8 items-center justify-center rounded-xl text-white/85 hover:bg-white/15 hover:text-white"
        >
          <Icon name="close" className="text-[20px]" />
        </button>
      </div>

      {/* Contact Persons Strip */}
      <div className="space-y-1.5 border-b border-slate-100 bg-slate-50 px-4 py-2 text-[11.5px]">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <span className="inline-flex items-center gap-1.5 text-slate-700">
            <Icon name="support_agent" className="text-[16px] text-indigo-600" />
            <strong>Ngin Kimlong</strong>
          </span>
          <div className="flex items-center gap-1">
            <a href="tel:+85593524860" className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2 py-0.5 text-[10.5px] font-bold text-white hover:bg-emerald-700">
              <Icon name="call" className="text-[12px]" /> 093 524 860
            </a>
            <a href="mailto:nginkimlong@gmail.com" className="inline-flex items-center rounded-md bg-white px-1.5 py-0.5 text-[10.5px] font-bold text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100">
              <Icon name="mail" className="text-[12px]" />
            </a>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <span className="inline-flex items-center gap-1.5 text-slate-700">
            <Icon name="support_agent" className="text-[16px] text-indigo-600" />
            <strong>Ban Sethy</strong>
          </span>
          <div className="flex items-center gap-1">
            <a href="tel:+85589886691" className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2 py-0.5 text-[10.5px] font-bold text-white hover:bg-emerald-700">
              <Icon name="call" className="text-[12px]" /> 089 886 691
            </a>
            <a href="mailto:bansethy@bansethy.com" className="inline-flex items-center rounded-md bg-white px-1.5 py-0.5 text-[10.5px] font-bold text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100">
              <Icon name="mail" className="text-[12px]" />
            </a>
          </div>
        </div>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto bg-slate-50/60 p-4">
        {turns.length === 0 ? (
          <div className="space-y-3">
            <div className="rounded-2xl bg-white p-3.5 text-[13.5px] leading-relaxed text-slate-700 shadow-sm ring-1 ring-slate-200/70">
              {km
                ? 'សួស្តី! ខ្ញុំជាជំនួយការ AI របស់ **AutoBooks**។ សួរខ្ញុំអំពីការលក់ ១ ចុចចេញរបាយការណ៍ស្វ័យប្រវត្តិ ការលក់សង្គម/AI/POS ស្តុក គណនេយ្យ HR សុវត្ថិភាពទិន្នន័យ ឬតម្លៃសេវា!'
                : 'Hi! I am **AutoBooks AI**. Ask me anything about 1-click auto reports, Social/AI/Manual Sales, Customer, Stock, Vendor, Invoice, HR, Security, or Pricing!'}
            </div>
            <div className="space-y-1.5">
              {STARTERS[lang].map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => send(q)}
                  className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-left text-[12.5px] font-semibold text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50/60"
                >
                  <span>{q}</span>
                  <Icon name="arrow_forward" className="shrink-0 text-[16px] text-indigo-400" />
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {turns.map((m, i) =>
              m.role === 'user' ? (
                <div key={i} className="ml-10 self-end rounded-2xl rounded-br-md bg-indigo-600 px-3.5 py-2 text-[13.5px] text-white shadow-sm">
                  {m.content}
                </div>
              ) : (
                <div key={i} className="space-y-2">
                  <div className="mr-4 rounded-2xl rounded-tl-md bg-white px-3.5 py-2.5 text-[13.5px] leading-relaxed text-slate-800 shadow-sm ring-1 ring-slate-200/70">
                    <SimpleRich text={m.content} />
                    <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-slate-100 pt-2">
                      <Link
                        to="/register"
                        className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-indigo-700"
                      >
                        {km ? 'សាកល្បងឥតគិតថ្លៃ' : 'Start Free Trial'}
                      </Link>
                      <a
                        href="tel:+85593524860"
                        className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-200"
                      >
                        <Icon name="call" className="text-[13px]" /> 093 524 860
                      </a>
                      <a
                        href="tel:+85589886691"
                        className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-200"
                      >
                        <Icon name="call" className="text-[13px]" /> 089 886 691
                      </a>
                    </div>
                  </div>
                  {i === turns.length - 1 && m.followUps && m.followUps.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {m.followUps.map((f) => (
                        <button
                          key={f}
                          type="button"
                          onClick={() => send(f)}
                          className="rounded-full border border-indigo-200 bg-white px-2.5 py-1 text-[11.5px] font-semibold text-indigo-700 hover:bg-indigo-50"
                        >
                          {f}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ),
            )}
            {busy && (
              <div className="inline-flex w-fit items-center gap-2 rounded-2xl bg-white px-3.5 py-2 text-[13px] text-slate-500 shadow-sm ring-1 ring-slate-200/70">
                <span className="h-2 w-2 animate-bounce rounded-full bg-indigo-500" />
                {km ? 'កំពុងរៀបចំចម្លើយ…' : 'AutoBooks AI is typing…'}
              </div>
            )}
            <div ref={endRef} />
          </div>
        )}
      </div>

      {/* Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
        className="border-t border-slate-200 bg-white p-3"
      >
        {queued.length > 0 && (
          <div className="mb-2 flex flex-wrap items-center gap-1 rounded-xl bg-indigo-50 px-2.5 py-1.5 text-[11px] font-semibold text-indigo-700">
            <span>{km ? `រង់ចាំ (${queued.length}):` : `Queued (${queued.length}):`}</span>
            {queued.map((q, idx) => (
              <span key={idx} className="max-w-[140px] truncate rounded-full bg-white px-2 py-0.5 ring-1 ring-indigo-200">
                {q}
              </span>
            ))}
          </div>
        )}
        <div className="flex items-center gap-2 rounded-2xl border border-slate-200 bg-slate-50 p-1.5 pl-3 focus-within:border-indigo-400 focus-within:bg-white">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            maxLength={600}
            placeholder={km ? 'សួរជាភាសាខ្មែរ អង់គ្លេស ឬចិន…' : 'Ask in English, ខ្មែរ or 中文…'}
            className="flex-1 bg-transparent text-[13.5px] text-slate-800 placeholder:text-slate-400 focus:outline-none"
          />
          <button
            type="submit"
            disabled={!input.trim()}
            className={cx(
              'flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white transition hover:bg-indigo-700 disabled:bg-slate-300',
            )}
            aria-label={busy ? 'Queue question' : 'Send'}
          >
            <Icon name={busy ? 'playlist_add' : 'arrow_upward'} className="text-[19px]" />
          </button>
        </div>
      </form>
    </div>
  );
}
