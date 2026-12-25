/**
 * Customer screen: a second window (drag it to a monitor facing the customer) that shows the cart, the total in
 * $ and ៛, the KHQR to scan, the change, and "Thank you". The POS renders straight into that window, so it needs no
 * network and keeps working when the internet is down. Text is shown in Khmer and English together.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface CustomerDisplayLine {
  name: string;
  qty: number;
  price: number;
  total: number;
  note?: string;
}

export interface CustomerDisplayState {
  mode: 'idle' | 'cart' | 'pay' | 'qr' | 'thanks';
  company: string;
  items: CustomerDisplayLine[];
  subtotal: number;
  discount: number;
  tax: number;
  taxPct: number;
  total: number;
  totalKhr: number;
  /** Payments taken so far (split payment) and the change for cash. */
  paid: number;
  change: number;
  remaining: number;
  qrImage?: string | null;
  qrAmount?: number;
  qrAmountKhr?: number;
  orderNumber?: string;
  offline: boolean;
}

const WIN_NAME = 'autobooks-customer-display';
const FLAG = 'autobooks.pos.customerDisplay';

function prepare(win: Window) {
  const doc = win.document;
  if (doc.getElementById('cd-root')) return doc.getElementById('cd-root')!;
  doc.title = 'AutoBooks · Customer screen';
  doc.head.innerHTML = '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">';
  // The POS page's styles (Tailwind + fonts), copied now and whenever a new style sheet is added.
  const copy = (n: Node) => doc.head.appendChild(doc.importNode(n, true));
  document.head.querySelectorAll('style, link[rel="stylesheet"]').forEach(copy);
  const mo = new MutationObserver((muts) => muts.forEach((m) => m.addedNodes.forEach((n) => (n.nodeName === 'STYLE' || (n as HTMLLinkElement).rel === 'stylesheet') && copy(n))));
  mo.observe(document.head, { childList: true });
  win.addEventListener('unload', () => mo.disconnect());
  doc.body.style.margin = '0';
  doc.body.style.background = '#0b1b3a';
  const root = doc.createElement('div');
  root.id = 'cd-root';
  doc.body.appendChild(root);
  return root;
}

/** Open / re-find the customer window. Returns the container to portal into. */
export function useCustomerDisplay() {
  const [win, setWin] = useState<Window | null>(null);
  const [root, setRoot] = useState<HTMLElement | null>(null);

  const attach = useCallback((w: Window | null) => {
    if (!w || w.closed) return false;
    setWin(w);
    setRoot(prepare(w));
    try {
      sessionStorage.setItem(FLAG, '1');
    } catch {
      /* private mode */
    }
    return true;
  }, []);

  const open = useCallback(() => {
    const w = window.open('', WIN_NAME, 'popup=yes,width=1100,height=720');
    if (!attach(w)) return false;
    w!.focus();
    return true;
  }, [attach]);

  const close = useCallback(() => {
    try {
      sessionStorage.removeItem(FLAG);
    } catch {
      /* ignore */
    }
    win?.close();
    setWin(null);
    setRoot(null);
  }, [win]);

  // After a reload of the POS, pick the open customer window up again (window.open with '' does not reload it).
  useEffect(() => {
    let flag = false;
    try {
      flag = sessionStorage.getItem(FLAG) === '1';
    } catch {
      /* ignore */
    }
    if (flag) attach(window.open('', WIN_NAME));
  }, [attach]);

  // Notice when the cashier or customer closes the window.
  useEffect(() => {
    if (!win) return;
    const t = setInterval(() => {
      if (win.closed) {
        setWin(null);
        setRoot(null);
        try {
          sessionStorage.removeItem(FLAG);
        } catch {
          /* ignore */
        }
      }
    }, 1000);
    return () => clearInterval(t);
  }, [win]);

  return { isOpen: !!root, root, win, open, close };
}

const usd = (n: number) => `$${(Number.isFinite(n) ? n : 0).toFixed(2)}`;
const khr = (n: number) => `${Math.round(n).toLocaleString('en-US')} ៛`;

function Clock({ win }: { win: Window }) {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const t = win.setInterval(() => setNow(new Date()), 10_000);
    return () => win.clearInterval(t);
  }, [win]);
  return <span>{now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</span>;
}

export function CustomerDisplayPortal({ root, win, state }: { root: HTMLElement | null; win: Window | null; state: CustomerDisplayState }) {
  const fsRef = useRef<HTMLButtonElement | null>(null);
  // React click handlers do not reach another window, so the full-screen button uses a plain listener.
  useEffect(() => {
    const b = fsRef.current;
    if (!b || !win) return;
    const on = () => {
      const d = win.document;
      if (d.fullscreenElement) void d.exitFullscreen?.();
      else void d.documentElement.requestFullscreen?.();
    };
    b.addEventListener('click', on);
    return () => b.removeEventListener('click', on);
  });
  if (!root || !win) return null;
  const s = state;
  const kh = { fontFamily: "'Kantumruy Pro', 'Noto Sans Khmer', sans-serif" };
  return createPortal(
    <div className="flex h-screen flex-col bg-gradient-to-br from-[#0b1b3a] via-[#10285a] to-[#0b1b3a] text-white" style={{ fontFamily: "Inter, 'Kantumruy Pro', sans-serif" }}>
      <header className="flex items-center justify-between px-8 py-4">
        <div className="text-[22px] font-black tracking-tight">{s.company}</div>
        <div className="flex items-center gap-4 text-[15px] text-white/70">
          {s.offline && <span className="rounded-full bg-amber-400/20 px-3 py-1 text-[12px] font-bold text-amber-200">Offline · ក្រៅបណ្តាញ</span>}
          <Clock win={win} />
          <button ref={fsRef} type="button" className="rounded-lg bg-white/10 px-3 py-1 text-[12px] font-semibold hover:bg-white/20">
            ⛶ Full screen
          </button>
        </div>
      </header>

      {s.mode === 'idle' ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
          <div className="text-[64px] font-black leading-none" style={kh}>
            សូមស្វាគមន៍
          </div>
          <div className="text-[34px] font-light text-white/80">Welcome</div>
          <div className="mt-6 text-[18px] text-white/50">{s.company}</div>
        </div>
      ) : s.mode === 'thanks' ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center">
          <div className="flex h-28 w-28 items-center justify-center rounded-full bg-emerald-500 text-[64px]">✓</div>
          <div className="text-[56px] font-black leading-tight" style={kh}>
            អរគុណច្រើន!
          </div>
          <div className="text-[30px] font-light text-white/80">Thank you!</div>
          {s.change > 0.004 && (
            <div className="mt-4 rounded-2xl bg-white/10 px-8 py-4 text-[26px]">
              <span style={kh}>ប្រាក់អាប់</span> / Change: <b className="text-emerald-300">{usd(s.change)}</b> <span className="text-white/60">· {khr(s.change * 4100)}</span>
            </div>
          )}
          {s.orderNumber && <div className="text-[16px] text-white/50">{s.orderNumber}</div>}
        </div>
      ) : (
        <div className="grid flex-1 grid-cols-[1.35fr_1fr] gap-6 overflow-hidden px-8 pb-8">
          <section className="flex min-h-0 flex-col rounded-3xl bg-white text-slate-900 shadow-2xl">
            <div className="grid grid-cols-[1fr_70px_110px_120px] border-b border-slate-200 px-6 py-3 text-[13px] font-bold uppercase tracking-wide text-slate-400">
              <span>
                <span style={kh}>ទំនិញ</span> / Item
              </span>
              <span className="text-center">Qty</span>
              <span className="text-right">
                <span style={kh}>តម្លៃ</span> / Price
              </span>
              <span className="text-right">
                <span style={kh}>សរុប</span> / Total
              </span>
            </div>
            <div className="min-h-0 flex-1 overflow-hidden px-6">
              {s.items.slice(-12).map((l, i) => (
                <div key={i} className="grid grid-cols-[1fr_70px_110px_120px] items-center border-b border-slate-100 py-3 text-[19px]">
                  <span className="min-w-0 truncate font-semibold" style={kh}>
                    {l.name}
                    {l.note && <span className="ml-2 text-[14px] font-normal text-rose-500">{l.note}</span>}
                  </span>
                  <span className="text-center font-bold">{l.qty}</span>
                  <span className="text-right tabular-nums text-slate-500">{usd(l.price)}</span>
                  <span className="text-right font-bold tabular-nums">{usd(l.total)}</span>
                </div>
              ))}
              {s.items.length > 12 && <div className="py-2 text-center text-[14px] text-slate-400">+{s.items.length - 12} more above</div>}
            </div>
          </section>

          <section className="flex flex-col gap-4">
            <div className="rounded-3xl bg-white/10 p-6 text-[20px]">
              <Row label="សរុបរង" en="Subtotal" value={usd(s.subtotal)} />
              {s.discount > 0.004 && <Row label="បញ្ចុះតម្លៃ" en="Discount" value={`−${usd(s.discount)}`} cls="text-rose-300" />}
              {s.tax > 0.004 && <Row label={`អាករ ${s.taxPct}%`} en="VAT" value={usd(s.tax)} />}
              <div className="mt-3 border-t border-white/20 pt-4">
                <div className="text-[16px] font-semibold text-white/70">
                  <span style={kh}>សរុបត្រូវបង់</span> / Total to pay
                </div>
                <div className="text-[64px] font-black leading-none tabular-nums text-emerald-300">{usd(s.total)}</div>
                <div className="mt-1 text-[28px] font-bold tabular-nums text-white/80">{khr(s.totalKhr)}</div>
              </div>
              {s.paid > 0.004 && (
                <div className="mt-4 space-y-1 border-t border-white/20 pt-3 text-[18px]">
                  <Row label="បានបង់" en="Paid" value={usd(s.paid)} />
                  {s.remaining > 0.004 ? <Row label="នៅសល់" en="Still to pay" value={usd(s.remaining)} cls="text-amber-300" /> : <Row label="ប្រាក់អាប់" en="Change" value={usd(s.change)} cls="text-emerald-300" />}
                </div>
              )}
            </div>
            {s.mode === 'qr' && (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-3xl bg-white p-5 text-slate-900">
                {s.qrImage ? <img src={s.qrImage} alt="KHQR" className="h-[260px] w-[260px] object-contain" /> : <div className="text-[18px] text-slate-500">KHQR</div>}
                <div className="text-center text-[20px] font-bold" style={kh}>
                  ស្កេនដើម្បីបង់ប្រាក់ <span className="font-normal text-slate-500">· Scan to pay</span>
                </div>
                {s.qrAmount !== undefined && (
                  <div className="text-[24px] font-black tabular-nums">
                    {usd(s.qrAmount)} <span className="text-[18px] font-semibold text-slate-500">· {khr(s.qrAmountKhr ?? s.qrAmount * 4100)}</span>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      )}
    </div>,
    root,
  );
}

function Row({ label, en, value, cls }: { label: string; en: string; value: string; cls?: string }) {
  return (
    <div className={`flex items-baseline justify-between py-1 ${cls ?? ''}`}>
      <span className="text-white/75">
        <span style={{ fontFamily: "'Kantumruy Pro', sans-serif" }}>{label}</span> / {en}
      </span>
      <span className="font-bold tabular-nums">{value}</span>
    </div>
  );
}
