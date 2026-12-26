import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Icon, PageLoader } from '@/components/ui';
import { LinkedText } from '@/components/commerce/AiAssist';
import { VoicePlayer, VoiceRecordButton } from '@/components/commerce/VoiceNote';
import { cx } from '@/lib/format';

/**
 * Public web chat with the shop's AI salesperson: /chat/:slug (optional ?product=<id>&src=<code>).
 * No app or account. The browser keeps the chat key; "Save this chat" gives a private link to open it elsewhere
 * (the key travels after "#", which browsers never send to a server). Buying is pay-first: the customer confirms
 * the order summary with name and phone, then pays by KHQR while the items are held.
 */

interface Info {
  shop: { name: string; nameKm: string | null; logoUrl: string | null; phone: string | null };
  agent: { name: string; welcomeMessage: string; language: string };
  product: { id: string; name: string; nameKm: string | null; price: number; currency: string } | null;
  holdMinutes: number;
  /** Set when the platform sends customer chats to an AI provider outside Cambodia: the visitor agrees first. */
  privacy?: { aiOutsideCambodia: boolean; version: string };
}
interface View {
  /** An older chat that has not agreed yet while chats go to an AI provider outside Cambodia. */
  aiConsentNeeded?: boolean;
  chat: { customerName: string; customerPhone: string | null; expiresAt: string; messagesLeft: number; typing: boolean; handedOff: boolean };
  messages: { id: string; from: 'me' | 'shop'; text: string; at: string; by: string | null; voiceSeconds?: number | null }[];
  offer: {
    id: string;
    items: { name: string; quantity: number; unitPrice: number; lineTotal: number }[];
    currency: string;
    subtotal: number;
    discount: number;
    total: number;
    customerName: string;
    customerPhone: string;
    deliveryAddress: string;
  } | null;
  order: {
    orderNumber: string;
    status: string;
    paymentStatus: string;
    currency: string;
    total: number;
    items: { name: string; quantity: number; lineTotal: number }[];
    holdUntil: string | null;
    payUrl: string | null;
    cancelReason: string | null;
  } | null;
}

class ChatError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, opts: { method?: 'GET' | 'POST'; key?: string | null; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.key) headers['X-Chat-Key'] = opts.key;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`/api/v1/public/chat${path}`, { method: opts.method ?? 'GET', headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body), credentials: 'omit' });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ChatError(res.status, data?.error ?? `Request failed (${res.status})`);
  return data as T;
}

const money = (n: number, currency: string) => (currency === 'KHR' ? `${Math.round(n).toLocaleString('en-US')} ៛` : `$${n.toFixed(2)}`);
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const storageKey = (slug: string) => `nexora-chat:${slug}`;

export default function PublicWebChatPage() {
  const { slug = '' } = useParams<{ slug: string }>();
  const [params] = useSearchParams();
  const productId = params.get('product');
  const src = params.get('src');
  const qc = useQueryClient();

  // A resume link (#k=…) moves the key into this browser, then the key leaves the address bar.
  const [key, setKey] = useState<string | null>(() => {
    const fromHash = new URLSearchParams(window.location.hash.slice(1)).get('k');
    if (fromHash && /^[A-Za-z0-9_-]{30,60}$/.test(fromHash)) {
      try {
        localStorage.setItem(storageKey(slug), fromHash);
      } catch {
        /* private mode: keep it in memory */
      }
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      return fromHash;
    }
    try {
      return localStorage.getItem(storageKey(slug));
    } catch {
      return null;
    }
  });
  const forget = () => {
    try {
      localStorage.removeItem(storageKey(slug));
    } catch {
      /* ignore */
    }
    setKey(null);
  };

  const info = useQuery({ queryKey: ['web-chat-info', slug, productId], queryFn: () => call<Info>(`/${slug}${productId ? `?product=${encodeURIComponent(productId)}` : ''}`), retry: false });
  const [lang, setLang] = useState<'en' | 'km'>('km');
  useEffect(() => {
    if (info.data) setLang(info.data.agent.language === 'km' ? 'km' : 'en');
  }, [info.data]);
  const L = (en: string, km: string) => (lang === 'km' ? km : en);

  const [ended, setEnded] = useState<string | null>(null);
  const view = useQuery({
    queryKey: ['web-chat', slug, key],
    enabled: Boolean(key) && info.isSuccess,
    queryFn: async () => {
      try {
        return await call<View>(`/${slug}/session`, { key });
      } catch (e) {
        if (e instanceof ChatError && (e.status === 401 || e.status === 410)) {
          setEnded(e.status === 410 ? e.message : null);
          forget();
        }
        throw e;
      }
    },
    retry: false,
    // Quick while the shop is answering or an order waits for payment; slow otherwise.
    refetchInterval: (q) => {
      const d = q.state.data;
      if (!d) return false;
      if (d.chat.typing) return 2_000;
      if (d.order && d.order.status !== 'CANCELLED' && d.order.paymentStatus !== 'PAID') return 5_000;
      return 8_000;
    },
  });
  const setView = (v: View) => qc.setQueryData(['web-chat', slug, key], v);

  if (info.isLoading) return <PageLoader />;
  if (info.isError || !info.data) {
    return (
      <Shell>
        <div className="m-auto max-w-sm p-8 text-center">
          <Icon name="link_off" className="text-[40px] text-slate-400" />
          <h1 className="mt-2 text-lg font-bold text-slate-900">This chat link is not available</h1>
          <p className="mt-1 text-sm text-slate-500">តំណឆាតនេះមិនអាចប្រើបានទេ។ Please contact the shop for a new link.</p>
        </div>
      </Shell>
    );
  }
  const i = info.data;
  return (
    <Shell>
      <header className="flex items-center gap-3 border-b border-slate-200 bg-white px-4 py-3">
        {i.shop.logoUrl ? <img src={i.shop.logoUrl} alt="" className="h-10 w-10 rounded-full object-cover ring-1 ring-slate-200" /> : <div className="grid h-10 w-10 place-items-center rounded-full bg-indigo-100 text-indigo-700"><Icon name="storefront" /></div>}
        <div className="min-w-0 flex-1">
          <div className="truncate font-bold text-slate-900">{lang === 'km' && i.shop.nameKm ? i.shop.nameKm : i.shop.name}</div>
          <div className="text-xs text-slate-500">
            {i.agent.name} · {L('AI assistant', 'ជំនួយការ AI')}
          </div>
        </div>
        <button type="button" onClick={() => setLang(lang === 'km' ? 'en' : 'km')} className="rounded-lg px-2 py-1 text-xs font-bold text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50">
          {lang === 'km' ? 'EN' : 'ខ្មែរ'}
        </button>
        {key && <SaveChat slug={slug} chatKey={key} L={L} />}
      </header>
      {!key ? (
        <Start info={i} slug={slug} productId={productId} src={src} L={L} ended={ended} onStarted={(k) => { try { localStorage.setItem(storageKey(slug), k); } catch { /* memory only */ } setEnded(null); setKey(k); }} />
      ) : !view.data ? (
        view.isError ? <div className="m-auto p-8 text-sm text-slate-500">{L('Could not open the chat. Please reload.', 'មិនអាចបើកឆាតបានទេ។ សូមផ្ទុកឡើងវិញ។')}</div> : <PageLoader />
      ) : (
        <Chat slug={slug} chatKey={key} info={i} view={view.data} setView={setView} L={L} />
      )}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto flex h-[100dvh] max-w-xl flex-col bg-slate-50 sm:border-x sm:border-slate-200">{children}</div>;
}

type Say = (en: string, km: string) => string;

function Start({ info, slug, productId, src, L, ended, onStarted }: { info: Info; slug: string; productId: string | null; src: string | null; L: Say; ended: string | null; onStarted: (key: string) => void }) {
  const [name, setName] = useState('');
  const [trap, setTrap] = useState('');
  const needsConsent = Boolean(info.privacy?.aiOutsideCambodia);
  const [agreed, setAgreed] = useState(false);
  const start = useMutation({
    mutationFn: async () => {
      const r = await call<{ key: string }>(`/${slug}/sessions`, { method: 'POST', body: { name: name.trim() || null, productId, src, ...(trap ? { website: trap } : {}) } });
      if (needsConsent) await call(`/${slug}/consent`, { method: 'POST', key: r.key });
      return r;
    },
    onSuccess: (r) => onStarted(r.key),
  });
  return (
    <div className="flex flex-1 flex-col justify-center gap-4 p-6">
      {ended && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800 ring-1 ring-amber-200">{L('Your earlier chat has ended. You can start a new one.', 'ឆាតមុនរបស់បងបានបញ្ចប់។ បងអាចចាប់ផ្តើមឆាតថ្មី។')}</p>}
      <div className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
        <p className="whitespace-pre-wrap text-sm text-slate-800">
          {info.agent.welcomeMessage || L(`Hello! I'm ${info.agent.name}. Ask me about our products, prices and stock.`, `សួស្តីបង! ខ្ញុំឈ្មោះ ${info.agent.name}។ សួរខ្ញុំអំពីផលិតផល តម្លៃ និងស្តុកបាន។`)}
        </p>
        {info.product && (
          <div className="mt-3 rounded-xl bg-slate-50 p-3 text-sm ring-1 ring-slate-200">
            <div className="font-semibold text-slate-900">{info.product.name}</div>
            <div className="text-slate-600">{money(info.product.price, info.product.currency)}</div>
          </div>
        )}
      </div>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          start.mutate();
        }}
      >
        <input className="h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm" placeholder={L('Your name (optional)', 'ឈ្មោះរបស់បង (មិនចាំបាច់)')} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        <input tabIndex={-1} autoComplete="off" aria-hidden className="hidden" value={trap} onChange={(e) => setTrap(e.target.value)} name="website" />
        {needsConsent && (
          <label className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-xs text-amber-900 ring-1 ring-amber-200">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-indigo-600" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
            <span>
              {L('I agree that an AI provider outside Cambodia reads my messages to answer me.', 'ខ្ញុំយល់ព្រមឱ្យក្រុមហ៊ុន AI នៅក្រៅប្រទេសកម្ពុជា អានសាររបស់ខ្ញុំដើម្បីឆ្លើយតប។')}{' '}
              <PrivacyLink L={L} />
            </span>
          </label>
        )}
        <button type="submit" disabled={start.isPending || (needsConsent && !agreed)} className="h-11 rounded-xl bg-indigo-600 text-sm font-bold text-white hover:bg-indigo-700 disabled:opacity-60">
          {start.isPending ? '…' : L('Start chat', 'ចាប់ផ្តើមឆាត')}
        </button>
        {start.isError && <p className="text-sm text-rose-700">{(start.error as Error).message}</p>}
        <p className="text-center text-xs text-slate-500">
          {L('You are chatting with an AI assistant. The shop keeps this chat to serve you. No app or account needed.', 'បងកំពុងឆាតជាមួយជំនួយការ AI។ ហាងរក្សាទុកឆាតនេះដើម្បីបម្រើបង។ មិនចាំបាច់មានកម្មវិធី ឬគណនីទេ។')}{' '}
          <PrivacyLink L={L} />
        </p>
      </form>
    </div>
  );
}

function SaveChat({ slug, chatKey, L }: { slug: string; chatKey: string; L: Say }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const link = `${window.location.origin}/chat/${slug}#k=${chatKey}`;
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen(!open)} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-bold text-indigo-700 ring-1 ring-indigo-200 hover:bg-indigo-50">
        <Icon name="bookmark" className="text-[16px]" /> {L('Save chat', 'រក្សាឆាត')}
      </button>
      {open && (
        <div className="absolute right-0 top-9 z-10 w-72 rounded-xl bg-white p-3 text-xs shadow-lg ring-1 ring-slate-200">
          <p className="text-slate-700">{L('Open this link to continue the chat on another phone or browser.', 'បើកតំណនេះ ដើម្បីបន្តឆាតនៅលើទូរស័ព្ទ ឬកម្មវិធីរុករកផ្សេង។')}</p>
          <p className="mt-1 font-semibold text-amber-700">{L('Keep it private: anyone with this link can read this chat.', 'រក្សាវាជាការសម្ងាត់៖ អ្នកណាមានតំណនេះ អាចអានឆាតនេះបាន។')}</p>
          <button
            type="button"
            className="mt-2 w-full rounded-lg bg-indigo-600 py-2 font-bold text-white hover:bg-indigo-700"
            onClick={() => {
              void navigator.clipboard.writeText(link).then(() => setCopied(true));
            }}
          >
            {copied ? L('Copied ✓', 'បានចម្លង ✓') : L('Copy my chat link', 'ចម្លងតំណឆាតរបស់ខ្ញុំ')}
          </button>
        </div>
      )}
    </div>
  );
}

function PrivacyLink({ L }: { L: Say }) {
  return (
    <a href="/privacy" target="_blank" rel="noreferrer" className="font-semibold text-indigo-700 underline">
      {L('Privacy notice', 'សេចក្តីជូនដំណឹងអំពីឯកជនភាព')}
    </a>
  );
}

function Chat({ slug, chatKey, info, view, setView, L }: { slug: string; chatKey: string; info: Info; view: View; setView: (v: View) => void; L: Say }) {
  const [text, setText] = useState(() => (info.product && view.messages.length === 0 ? L(`Hi, I'm interested in ${info.product.name}.`, `សួស្តី ខ្ញុំចាប់អារម្មណ៍ ${info.product.nameKm || info.product.name}។`) : ''));
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  // Braces: new Chrome returns a Promise from scrollIntoView, and an effect that returns it crashes React (white screen).
  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: 'smooth' });
  }, [view.messages.length, view.chat.typing, Boolean(view.offer), view.order?.paymentStatus]);

  const send = useMutation({
    mutationFn: (body: string) => call<View>(`/${slug}/messages`, { method: 'POST', key: chatKey, body: { text: body } }),
    onSuccess: (v) => {
      setText('');
      setError(null);
      setView({ ...v, chat: { ...v.chat, typing: true } });
    },
    onError: (e) => setError((e as Error).message),
  });
  const out = view.chat.messagesLeft <= 0;
  const agree = useMutation({
    mutationFn: () => call<View>(`/${slug}/consent`, { method: 'POST', key: chatKey }),
    onSuccess: (v) => {
      setError(null);
      setView(v);
    },
    onError: (e) => setError((e as Error).message),
  });
  // The visitor speaks instead of typing: the shop hears it and the AI answers (with voice too).
  const sendVoice = useMutation({
    mutationFn: async (audio: Blob) => {
      const form = new FormData();
      form.append('audio', audio, audio.type.includes('mp4') ? 'voice.m4a' : 'voice.webm');
      const res = await fetch(`/api/v1/public/chat/${slug}/voice`, { method: 'POST', headers: { 'X-Chat-Key': chatKey, Accept: 'application/json' }, body: form, credentials: 'omit' });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new ChatError(res.status, data?.error ?? `Request failed (${res.status})`);
      return data as View;
    },
    onSuccess: (v) => {
      setError(null);
      setView({ ...v, chat: { ...v.chat, typing: true } });
    },
    onError: (e) => setError((e as Error).message),
  });
  const loadAudio = (id: string) => async () => {
    const res = await fetch(`/api/v1/public/chat/${slug}/messages/${id}/audio`, { headers: { 'X-Chat-Key': chatKey }, credentials: 'omit' });
    if (!res.ok) throw new Error('Voice message not available');
    return res.blob();
  };

  return (
    <>
      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {view.messages.map((m) => (
          <div key={m.id} className={cx('flex', m.from === 'me' ? 'justify-end' : 'justify-start')}>
            <div className={cx('max-w-[85%] whitespace-pre-wrap rounded-2xl px-3.5 py-2 text-sm shadow-sm', m.from === 'me' ? 'rounded-br-md bg-indigo-600 text-white' : 'rounded-bl-md bg-white text-slate-800 ring-1 ring-slate-200')}>
              {m.voiceSeconds != null && <VoicePlayer load={loadAudio(m.id)} seconds={m.voiceSeconds} tone={m.from === 'me' ? 'dark' : 'light'} />}
              {!(m.voiceSeconds != null && m.text === '🎤') && <LinkedText text={m.text} linkClassName={m.from === 'me' ? 'text-white' : 'text-indigo-700'} />}
              <div className={cx('mt-1 text-[10px]', m.from === 'me' ? 'text-indigo-200' : 'text-slate-400')}>
                {m.from === 'shop' && m.by ? `${m.by} · ` : ''}
                {clock(m.at)}
              </div>
            </div>
          </div>
        ))}
        {view.chat.typing && (
          <div className="flex justify-start">
            <div className="rounded-2xl rounded-bl-md bg-white px-4 py-2 text-sm text-slate-400 ring-1 ring-slate-200">{L('Typing…', 'កំពុងសរសេរ…')}</div>
          </div>
        )}
        {view.chat.handedOff && (
          <p className="text-center text-xs text-slate-500">{L('A staff member will reply to you here.', 'បុគ្គលិកនឹងឆ្លើយតបបងនៅទីនេះ។')}</p>
        )}
        {view.order && <OrderCard order={view.order} L={L} />}
        {view.offer && <OfferCard slug={slug} chatKey={chatKey} offer={view.offer} holdMinutes={info.holdMinutes} setView={setView} L={L} />}
        <div ref={bottom} />
      </div>
      <form
        className="border-t border-slate-200 bg-white p-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim() && !send.isPending) send.mutate(text.trim());
        }}
      >
        {error && <p className="mb-2 text-xs text-rose-700">{error}</p>}
        {view.aiConsentNeeded ? (
          <div className="flex flex-col gap-2 rounded-xl bg-amber-50 p-3 text-xs text-amber-900 ring-1 ring-amber-200">
            <span>
              {L('This shop now uses an AI provider outside Cambodia to answer. Please agree before you send a message.', 'ហាងនេះឥឡូវប្រើក្រុមហ៊ុន AI នៅក្រៅប្រទេសកម្ពុជាដើម្បីឆ្លើយ។ សូមយល់ព្រមមុនពេលផ្ញើសារ។')}{' '}
              <PrivacyLink L={L} />
            </span>
            <button type="button" disabled={agree.isPending} onClick={() => agree.mutate()} className="h-9 rounded-lg bg-indigo-600 font-bold text-white hover:bg-indigo-700 disabled:opacity-60">
              {L('I agree', 'ខ្ញុំយល់ព្រម')}
            </button>
          </div>
        ) : out ? (
          <p className="text-center text-xs text-slate-500">{L('This chat has reached its message limit. A staff member will contact you.', 'ឆាតនេះដល់ចំនួនសារកំណត់ហើយ។ បុគ្គលិកនឹងទាក់ទងបង។')}</p>
        ) : (
          <div className="flex items-end gap-2">
            <textarea
              rows={1}
              value={text}
              maxLength={1000}
              placeholder={L('Write a message…', 'សរសេរសារ…')}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  if (text.trim() && !send.isPending) send.mutate(text.trim());
                }
              }}
              className="max-h-32 min-h-[44px] flex-1 resize-none rounded-xl border border-slate-300 px-3 py-2.5 text-sm"
            />
            <VoiceRecordButton
              busy={sendVoice.isPending}
              disabled={send.isPending}
              onRecorded={(audio) => sendVoice.mutate(audio)}
              label={{ start: L('Send a voice message', 'ផ្ញើសារជាសំឡេង'), stop: L('Stop and send', 'បញ្ឈប់ ហើយផ្ញើ'), denied: L('Allow the microphone to send voice', 'សូមអនុញ្ញាតមីក្រូហ្វូន ដើម្បីផ្ញើសំឡេង') }}
            />
            <button type="submit" disabled={!text.trim() || send.isPending} aria-label={L('Send', 'ផ្ញើ')} className="grid h-11 w-11 place-items-center rounded-xl bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">
              <Icon name="send" />
            </button>
          </div>
        )}
        {!out && view.chat.messagesLeft <= 5 && <p className="mt-1 text-[11px] text-slate-400">{L(`${view.chat.messagesLeft} messages left in this chat`, `នៅសល់ ${view.chat.messagesLeft} សារក្នុងឆាតនេះ`)}</p>}
      </form>
    </>
  );
}

function OfferCard({ slug, chatKey, offer, holdMinutes, setView, L }: { slug: string; chatKey: string; offer: NonNullable<View['offer']>; holdMinutes: number; setView: (v: View) => void; L: Say }) {
  const [name, setName] = useState(offer.customerName);
  const [phone, setPhone] = useState(offer.customerPhone);
  const [address, setAddress] = useState(offer.deliveryAddress);
  const [trap, setTrap] = useState('');
  useEffect(() => {
    setName(offer.customerName);
    setPhone(offer.customerPhone);
    setAddress(offer.deliveryAddress);
  }, [offer.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const confirm = useMutation({
    mutationFn: () => call<View>(`/${slug}/order`, { method: 'POST', key: chatKey, body: { offerId: offer.id, name: name.trim(), phone: phone.trim(), address: address.trim() || null, ...(trap ? { website: trap } : {}) } }),
    onSuccess: setView,
  });
  const ready = name.trim().length >= 2 && phone.replace(/\D/g, '').length >= 8;
  return (
    <div className="rounded-2xl bg-white p-4 shadow-sm ring-2 ring-indigo-200">
      <div className="mb-2 flex items-center gap-2 font-bold text-slate-900">
        <Icon name="receipt_long" className="text-indigo-600" /> {L('Your order', 'ការបញ្ជាទិញរបស់បង')}
      </div>
      <ul className="space-y-1 text-sm">
        {offer.items.map((it, idx) => (
          <li key={idx} className="flex justify-between gap-2">
            <span>
              {it.quantity}× {it.name}
            </span>
            <span className="text-slate-600">{money(it.lineTotal, offer.currency)}</span>
          </li>
        ))}
        {offer.discount > 0 && (
          <li className="flex justify-between text-emerald-700">
            <span>{L('Discount', 'បញ្ចុះតម្លៃ')}</span>
            <span>−{money(offer.discount, offer.currency)}</span>
          </li>
        )}
        <li className="flex justify-between border-t border-slate-100 pt-1 font-bold">
          <span>{L('Total', 'សរុប')}</span>
          <span>{money(offer.total, offer.currency)}</span>
        </li>
      </ul>
      <form
        className="mt-3 grid gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) confirm.mutate();
        }}
      >
        <input className="h-10 rounded-lg border border-slate-300 px-3 text-sm" placeholder={L('Your name', 'ឈ្មោះ')} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        <input className="h-10 rounded-lg border border-slate-300 px-3 text-sm" placeholder={L('Phone number', 'លេខទូរស័ព្ទ')} inputMode="tel" value={phone} maxLength={40} onChange={(e) => setPhone(e.target.value)} />
        <input className="h-10 rounded-lg border border-slate-300 px-3 text-sm" placeholder={L('Delivery address (if delivery)', 'អាសយដ្ឋានដឹកជញ្ជូន (បើដឹក)')} value={address} maxLength={300} onChange={(e) => setAddress(e.target.value)} />
        <input tabIndex={-1} autoComplete="off" aria-hidden className="hidden" value={trap} onChange={(e) => setTrap(e.target.value)} name="website" />
        <button type="submit" disabled={!ready || confirm.isPending} className="h-11 rounded-xl bg-indigo-600 text-sm font-bold text-white hover:bg-indigo-700 disabled:opacity-50">
          {confirm.isPending ? '…' : L('Confirm order', 'បញ្ជាក់ការបញ្ជាទិញ')}
        </button>
        {confirm.isError && <p className="text-sm text-rose-700">{(confirm.error as Error).message}</p>}
        <p className="text-xs text-slate-500">
          {L(
            `Next you pay by KHQR. We hold your items for ${holdMinutes} minutes; an unpaid order is then cancelled.`,
            `បន្ទាប់មក បងបង់ប្រាក់តាម KHQR។ យើងរក្សាទំនិញឱ្យបង ${holdMinutes} នាទី បន្ទាប់មកការបញ្ជាទិញមិនទាន់បង់ត្រូវលុបចោល។`,
          )}
        </p>
      </form>
    </div>
  );
}

function OrderCard({ order, L }: { order: NonNullable<View['order']>; L: Say }) {
  const paid = order.paymentStatus === 'PAID';
  const cancelled = order.status === 'CANCELLED';
  const holdLeft = useMemo(() => (order.holdUntil ? new Date(order.holdUntil) : null), [order.holdUntil]);
  return (
    <div className={cx('rounded-2xl bg-white p-4 shadow-sm ring-2', paid ? 'ring-emerald-200' : cancelled ? 'ring-slate-200' : 'ring-amber-200')}>
      <div className="flex items-center justify-between gap-2">
        <div className="font-bold text-slate-900">
          {L('Order', 'ការបញ្ជាទិញ')} {order.orderNumber}
        </div>
        <span className={cx('rounded-full px-2 py-0.5 text-xs font-bold', paid ? 'bg-emerald-100 text-emerald-800' : cancelled ? 'bg-slate-100 text-slate-600' : 'bg-amber-100 text-amber-800')}>
          {paid ? L('Paid', 'បានបង់') : cancelled ? L('Cancelled', 'បានលុបចោល') : L('Waiting for payment', 'រង់ចាំការបង់ប្រាក់')}
        </span>
      </div>
      <div className="mt-1 text-sm text-slate-600">
        {order.items.map((it) => `${it.quantity}× ${it.name}`).join(', ')} · <b className="text-slate-900">{money(order.total, order.currency)}</b>
      </div>
      {!paid && !cancelled && order.payUrl && (
        <>
          <a href={order.payUrl} target="_blank" rel="noopener noreferrer" className="mt-3 flex h-11 items-center justify-center gap-2 rounded-xl bg-emerald-600 text-sm font-bold text-white hover:bg-emerald-700">
            <Icon name="qr_code_2" /> {L('Pay now by KHQR', 'បង់ប្រាក់ឥឡូវតាម KHQR')}
          </a>
          {holdLeft && <p className="mt-1 text-center text-xs text-slate-500">{L(`Items held until ${clock(holdLeft.toISOString())}`, `ទំនិញរក្សាទុករហូតដល់ ${clock(holdLeft.toISOString())}`)}</p>}
        </>
      )}
      {cancelled && order.cancelReason && <p className="mt-1 text-xs text-slate-500">{order.cancelReason}</p>}
    </div>
  );
}
