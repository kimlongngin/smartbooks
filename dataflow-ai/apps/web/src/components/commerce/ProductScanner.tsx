import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import { Icon } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { createSharpenedCenterCropBlob, loadImageFile, smartDecodeSource } from '@/lib/smartBarcodeDecode';
import { toast } from '@/stores';

export type ScanContext = 'POS' | 'RECEIVE' | 'COUNT' | 'CATALOG';

export interface ScannedProductMatch {
  id: string;
  sku: string;
  barcode: string | null;
  barcodeFormat: string | null;
  unit: string;
  name: string;
  nameKm: string | null;
  imageUrl: string | null;
  categoryId: string | null;
  categoryName: string | null;
  sellingPrice: number;
  purchaseCost: number | null;
  discountAmount: number;
  currency: string;
  trackInventory: boolean;
  stockQty: number;
  reservedQty: number;
  availableQty: number;
  allowNegativeStock: boolean;
  defaultWarehouse: string;
  taxClass: string;
  lowStockThreshold?: number;
  /** Set when the code identified a variant; variants share the parent's stock. */
  variantSku?: string | null;
  variantLabel?: string | null;
}

interface LookupResponse {
  status: 'FOUND' | 'NOT_FOUND' | 'PAYMENT_QR' | 'AMBIGUOUS';
  normalizedCode: string;
  detectedFormat: string;
  message?: string;
  suggestedSku?: string;
  product?: ScannedProductMatch;
  matches?: ScannedProductMatch[];
  candidates?: { id: string; sku: string; barcode: string | null; name: string; sellingPrice: number; stockQty: number }[];
}

type ScanSource = 'camera' | 'keyboard';

function playBeep(ok = true) {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = ok ? 'sine' : 'triangle';
    osc.frequency.value = ok ? 1040 : 320;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (ok ? 0.09 : 0.18));
    setTimeout(() => void ctx.close(), 250);
  } catch {
    /* audio not available */
  }
}

const SUPPORTED_FORMATS = [
  Html5QrcodeSupportedFormats.QR_CODE,
  Html5QrcodeSupportedFormats.EAN_13,
  Html5QrcodeSupportedFormats.EAN_8,
  Html5QrcodeSupportedFormats.UPC_A,
  Html5QrcodeSupportedFormats.UPC_E,
  Html5QrcodeSupportedFormats.CODE_128,
  Html5QrcodeSupportedFormats.CODE_39,
  Html5QrcodeSupportedFormats.ITF,
];

export function ProductScanner({
  context,
  onFound,
  onNotFound,
  autoFocusInput = true,
  compact = false,
  className,
}: {
  context: ScanContext;
  onFound: (product: ScannedProductMatch, meta: { code: string; format: string }) => void;
  onNotFound?: (info: { code: string; format: string; suggestedSku?: string }) => void;
  autoFocusInput?: boolean;
  compact?: boolean;
  className?: string;
}) {
  const { km } = useI18n();
  const regionId = `nx-scan-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const inputRef = useRef<HTMLInputElement>(null);
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const lastScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const busyRef = useRef(false);
  // Keyboard-wedge (USB/Bluetooth) scans are queued so a fast second scan of the same item is never lost.
  const queueRef = useRef<Promise<void>>(Promise.resolve());

  const [manualCode, setManualCode] = useState('');
  const [lookingUp, setLookingUp] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameras, setCameras] = useState<{ id: string; label: string }[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string>('');
  const [continuous, setContinuous] = useState(true);
  const [torchOn, setTorchOn] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [smartScanning, setSmartScanning] = useState(false);
  const [zoomPreview, setZoomPreview] = useState<{ dataUrl: string; code: string; format: string } | null>(null);
  const [lastFeedback, setLastFeedback] = useState<{ kind: 'ok' | 'warn' | 'err'; text: string } | null>(null);
  const [ambiguous, setAmbiguous] = useState<ScannedProductMatch[] | null>(null);

  const stopCamera = useCallback(async () => {
    const inst = scannerRef.current;
    scannerRef.current = null;
    setCameraActive(false);
    setTorchOn(false);
    setTorchSupported(false);
    if (inst) {
      try {
        if (inst.isScanning) await inst.stop();
      } catch {
        /* ignore stop error */
      }
      try {
        inst.clear();
      } catch {
        /* ignore clear error */
      }
    }
  }, []);

  useEffect(() => {
    return () => {
      void stopCamera();
    };
  }, [stopCamera]);

  useEffect(() => {
    if (autoFocusInput) {
      inputRef.current?.focus();
    }
  }, [autoFocusInput]);

  const runLookup = useCallback(
    async (code: string, format: string | null | undefined) => {
      busyRef.current = true;
      setLookingUp(true);
      setAmbiguous(null);

      try {
        const res = await api<LookupResponse>('/commerce/scan/lookup', {
          method: 'POST',
          body: { code, format: format ?? null, context },
        });

        if (res.status === 'FOUND' && res.product) {
          playBeep(true);
          setLastFeedback({ kind: 'ok', text: `${res.product.name} (${res.product.sku})` });
          onFound(res.product, { code: res.normalizedCode, format: res.detectedFormat });
          if (!continuous && cameraActive) {
            await stopCamera();
            setCameraOpen(false);
          }
        } else if (res.status === 'PAYMENT_QR') {
          playBeep(false);
          const msg = km ? 'នេះជា QR ទូទាត់ (KHQR) មិនមែនជាកូដផលិតផលទេ' : (res.message ?? 'Payment QR cannot be scanned as a product');
          setLastFeedback({ kind: 'err', text: msg });
          toast.error(msg);
        } else if (res.status === 'AMBIGUOUS' && res.matches) {
          playBeep(false);
          setAmbiguous(res.matches);
          setLastFeedback({ kind: 'warn', text: km ? 'រកឃើញផលិតផលច្រើន សូមជ្រើសរើស' : 'Multiple products matched — pick one' });
        } else {
          playBeep(false);
          setLastFeedback({ kind: 'warn', text: km ? `រកមិនឃើញកូដ "${res.normalizedCode}"` : `Unknown code "${res.normalizedCode}"` });
          onNotFound?.({ code: res.normalizedCode, format: res.detectedFormat, suggestedSku: res.suggestedSku });
        }
      } catch (e) {
        playBeep(false);
        const msg = errorMessage(e);
        setLastFeedback({ kind: 'err', text: msg });
        toast.error(msg);
      } finally {
        busyRef.current = false;
        setLookingUp(false);
        if (autoFocusInput) inputRef.current?.focus();
      }
    },
    [autoFocusInput, cameraActive, context, continuous, km, onFound, onNotFound, stopCamera],
  );

  const handleLookup = useCallback(
    (rawCode: string, format: string | null | undefined, source: ScanSource) => {
      const code = rawCode.replace(/[\r\n\t]/g, '').trim();
      if (!code) return;
      if (source === 'camera') {
        // The camera re-reads the same barcode many times a second: drop repeats for 1.4 s and while busy.
        const now = Date.now();
        if (busyRef.current || (lastScanRef.current.code === code && now - lastScanRef.current.at < 1400)) return;
        lastScanRef.current = { code, at: now };
        void runLookup(code, format);
        return;
      }
      // Typed / scanner-gun input: every Enter is a deliberate scan (scan twice = quantity 2).
      queueRef.current = queueRef.current.then(() => runLookup(code, format)).catch(() => {});
    },
    [runLookup],
  );

  const startCamera = useCallback(
    async (explicitCameraId?: string) => {
      setCameraError(null);
      setCameraOpen(true);
      await stopCamera();
      if (typeof window !== 'undefined' && !window.isSecureContext) {
        setCameraError(km ? 'កាមេរ៉ាត្រូវការ HTTPS។ សូមបើកទំព័រតាម https:// ឬប្រើម៉ាស៊ីនស្កេន USB / វាយកូដ។' : 'The camera needs a secure (HTTPS) page. Open AutoBooks over https:// or use a USB scanner / manual entry.');
        return;
      }

      // Wait one frame for the DOM node to mount
      await new Promise((r) => requestAnimationFrame(r));
      const el = document.getElementById(regionId);
      if (!el) return;

      try {
        const list = await Html5Qrcode.getCameras();
        const mapped = list.map((c) => ({ id: c.id, label: c.label || `Camera ${c.id.slice(0, 6)}` }));
        setCameras(mapped);

        const rear = mapped.find((c) => /back|rear|environment/i.test(c.label));
        const chosenId = explicitCameraId || selectedCameraId || rear?.id || mapped[0]?.id;
        if (!chosenId) {
          setCameraError(km ? 'រកមិនឃើញកាមេរ៉ាទេ សូមប្រើម៉ាស៊ីនស្កេន USB ឬវាយកូដដោយដៃ។' : 'No camera detected. Use a USB/Bluetooth scanner or manual SKU input.');
          return;
        }
        setSelectedCameraId(chosenId);

        const html5Qr = new Html5Qrcode(regionId, {
          formatsToSupport: SUPPORTED_FORMATS,
          experimentalFeatures: { useBarCodeDetectorIfSupported: true },
          verbose: false,
        });
        scannerRef.current = html5Qr;

        await html5Qr.start(
          { deviceId: { exact: chosenId } },
          {
            fps: 15,
            qrbox: (viewfinderWidth: number, viewfinderHeight: number) => ({
              width: Math.min(380, Math.max(220, Math.floor(viewfinderWidth * 0.8))),
              height: Math.min(240, Math.max(140, Math.floor(viewfinderHeight * 0.65))),
            }),
            videoConstraints: {
              deviceId: { exact: chosenId },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
          },
          (decodedText, decodedResult) => {
            const fmt = decodedResult?.result?.format?.formatName ?? null;
            handleLookup(decodedText, fmt, 'camera');
          },
          () => {
            /* ignore per-frame decode misses */
          },
        );
        setCameraActive(true);

        // Check flashlight/torch support safely
        try {
          const caps = html5Qr.getRunningTrackCameraCapabilities();
          setTorchSupported(Boolean(caps?.torchFeature?.()?.isSupported?.()));
        } catch {
          setTorchSupported(false);
        }
      } catch (err) {
        const msg = `${(err as Error)?.name ?? ''} ${(err as Error)?.message || String(err ?? '')}`;
        if (/notreadable|could not start|in use/i.test(msg)) {
          setCameraError(km ? 'កាមេរ៉ាកំពុងប្រើដោយកម្មវិធីផ្សេង។ សូមបិទកម្មវិធីនោះ ហើយព្យាយាមម្តងទៀត។' : 'The camera is in use by another app or tab. Close it and try again.');
        } else if (/notsupported|not supported|getusermedia/i.test(msg)) {
          setCameraError(km ? 'កម្មវិធីរុករកនេះមិនអាចបើកកាមេរ៉ាបានទេ។ សូមប្រើ Chrome/Safari តាម HTTPS ឬប្រើម៉ាស៊ីនស្កេន USB / វាយកូដ។' : "This browser can't open a camera here. Use Chrome or Safari over HTTPS, or a USB scanner / manual entry.");
        } else if (/notfound|no camera|overconstrained/i.test(msg)) {
          setCameraError(km ? 'រកមិនឃើញកាមេរ៉ាទេ សូមប្រើម៉ាស៊ីនស្កេន USB ឬវាយកូដដោយដៃ។' : 'No camera detected. Use a USB/Bluetooth scanner or manual SKU input.');
        } else if (/permission|denied|notallowed/i.test(msg)) {
          setCameraError(km ? 'ត្រូវបានបដិសេធសិទ្ធិប្រើកាមេរ៉ា។ សូមអនុញ្ញាតកាមេរ៉ា ឬប្រើការវាយកូដដោយដៃ។' : 'Camera permission denied. Allow camera access in browser settings or use manual/USB input.');
        } else {
          setCameraError(msg || (km ? 'មិនអាចបើកកាមេរ៉ាបានទេ' : 'Unable to start camera'));
        }
      }
    },
    [handleLookup, km, regionId, selectedCameraId, stopCamera],
  );

  const toggleTorch = async () => {
    const inst = scannerRef.current;
    if (!inst || !torchSupported) return;
    try {
      const next = !torchOn;
      await inst.applyVideoConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] });
      setTorchOn(next);
    } catch {
      toast.error(km ? 'ឧបករណ៍នេះមិនគាំទ្រពិលទេ' : 'Flashlight not supported on this device');
    }
  };

  // Background intelligent auto-zoom frame assist while live camera is open (helps decode small/curved barcodes on webcams)
  useEffect(() => {
    if (!cameraActive) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      if (cancelled || busyRef.current) return;
      const video = document.querySelector<HTMLVideoElement>(`#${regionId} video`);
      if (!video || video.readyState < 2 || !video.videoWidth) return;
      const hit = await smartDecodeSource(video, `${regionId}-live`, { fastLiveMode: true });
      if (hit && !cancelled) {
        if (hit.zoomPreviewDataUrl) {
          setZoomPreview({ dataUrl: hit.zoomPreviewDataUrl, code: hit.code, format: hit.format });
        }
        handleLookup(hit.code, hit.format, 'camera');
      }
    }, 850);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [cameraActive, handleLookup, regionId]);

  const runSmartOcrBarcodeFallback = async (
    src: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  ): Promise<{ code: string; format: string; previewDataUrl: string } | null> => {
    try {
      const cropped = await createSharpenedCenterCropBlob(src);
      if (!cropped) return null;
      const fd = new FormData();
      fd.append('image', cropped.blob, 'barcode-snap.jpg');
      fd.append('languages', 'eng');
      const res = await api<{ fields?: { barcode?: string | null } }>('/commerce/products/ocr-label', {
        method: 'POST',
        form: fd,
      });
      if (res.fields?.barcode) {
        return { code: res.fields.barcode, format: 'OCR_BARCODE', previewDataUrl: cropped.previewDataUrl };
      }
    } catch {
      /* OCR fallback optional */
    }
    return null;
  };

  const handleSmartSnapFromCamera = async () => {
    const video = document.querySelector<HTMLVideoElement>(`#${regionId} video`);
    if (!video || !video.videoWidth) return;
    setSmartScanning(true);
    try {
      const hit = await smartDecodeSource(video, `${regionId}-snap`, { fastLiveMode: false });
      if (hit) {
        if (hit.zoomPreviewDataUrl) {
          setZoomPreview({ dataUrl: hit.zoomPreviewDataUrl, code: hit.code, format: hit.format });
        }
        handleLookup(hit.code, hit.format, 'keyboard');
        return;
      }
      // Fallback: tightly crop, deblur & contrast-sharpen center region and let OCR read printed digits / QR number
      const ocrHit = await runSmartOcrBarcodeFallback(video);
      if (ocrHit) {
        setZoomPreview({ dataUrl: ocrHit.previewDataUrl, code: ocrHit.code, format: ocrHit.format });
        handleLookup(ocrHit.code, ocrHit.format, 'keyboard');
        return;
      }
      playBeep(false);
      const msg = km
        ? 'រូបភាពព្រិលពេក — សូមដាក់ចម្ងាយ ២០–៣០ សង់ទីម៉ែត្រ ហើយចុច "ពង្រីក & អានកូដ" ម្តងទៀត'
        : 'Too blurry to read — hold 20–30 cm away so the webcam focuses, then tap Smart Zoom Read again';
      setLastFeedback({ kind: 'warn', text: msg });
      toast.error(msg);
    } finally {
      setSmartScanning(false);
    }
  };

  const handleScanImageFile = async (file: File) => {
    setSmartScanning(true);
    setZoomPreview(null);
    try {
      const img = await loadImageFile(file);
      const hit = await smartDecodeSource(img, `${regionId}-file`, { fastLiveMode: false });
      if (hit) {
        if (hit.zoomPreviewDataUrl) {
          setZoomPreview({ dataUrl: hit.zoomPreviewDataUrl, code: hit.code, format: hit.format });
        }
        handleLookup(hit.code, hit.format, 'keyboard');
        return;
      }
      // Fallback to OCR digits for blurry/curved printed barcodes in uploaded photos
      const c = document.createElement('canvas');
      const scale = Math.min(1, 1200 / Math.max(img.naturalWidth, img.naturalHeight));
      c.width = Math.round(img.naturalWidth * scale);
      c.height = Math.round(img.naturalHeight * scale);
      c.getContext('2d')?.drawImage(img, 0, 0, c.width, c.height);
      const ocrHit = await runSmartOcrBarcodeFallback(c);
      if (ocrHit) {
        setZoomPreview({ dataUrl: c.toDataURL('image/jpeg', 0.85), code: ocrHit.code, format: ocrHit.format });
        handleLookup(ocrHit.code, ocrHit.format, 'keyboard');
        return;
      }
      playBeep(false);
      const msg = km ? 'រកមិនឃើញ Barcode ឬ QR ក្នុងរូបភាពនេះទេ។ សូមថតឱ្យច្បាស់ជាងនេះ។' : 'No readable barcode or QR code found in this image. Try a clearer photo.';
      setLastFeedback({ kind: 'warn', text: msg });
      toast.error(msg);
    } catch {
      playBeep(false);
      const msg = km ? 'មិនអាចអានរូបភាពនេះបានទេ' : 'Could not read image file';
      setLastFeedback({ kind: 'err', text: msg });
      toast.error(msg);
    } finally {
      setSmartScanning(false);
    }
  };

  return (
    <div className={cx('rounded-2xl border border-slate-200 bg-white', compact ? 'p-3' : 'p-4', className)}>
      {/* Top Bar: USB / Keyboard Scanner Input + Camera Trigger */}
      <div className="flex flex-wrap items-center gap-2">
        <form
          className="relative min-w-[210px] flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            handleLookup(manualCode, 'MANUAL', 'keyboard');
            setManualCode(''); // clear at once so the next scan starts in an empty field
          }}
        >
          <Icon name="barcode_scanner" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[20px] text-blue-600" />
          <input
            ref={inputRef}
            type="text"
            value={manualCode}
            onChange={(e) => setManualCode(e.target.value)}
            placeholder={km ? 'ស្កេន Barcode / QR ឬវាយ SKU រួចចុច Enter…' : 'Scan Barcode / QR (USB/Bluetooth) or type SKU + Enter…'}
            className="h-11 w-full rounded-xl border-2 border-blue-200 bg-blue-50/40 pl-10 pr-24 text-sm font-medium text-slate-900 placeholder:text-slate-500 focus:border-blue-600 focus:bg-white focus:outline-none"
          />
          <button
            type="submit"
            disabled={!manualCode.trim()}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex h-8 items-center gap-1 rounded-lg bg-blue-600 px-3 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-40"
          >
            {lookingUp ? <Icon name="progress_activity" className="animate-spin text-[15px]" /> : <Icon name="search" className="text-[15px]" />}
            {km ? 'ស្វែងរក' : 'Find'}
          </button>
        </form>

        <button
          type="button"
          onClick={() => (cameraOpen ? (void stopCamera(), setCameraOpen(false)) : void startCamera())}
          className={cx(
            'inline-flex h-11 items-center gap-2 rounded-xl px-4 text-sm font-semibold transition-colors',
            cameraOpen ? 'bg-red-600 text-white hover:bg-red-700' : 'bg-blue-600 text-white hover:bg-blue-700',
          )}
        >
          <Icon name={cameraOpen ? 'videocam_off' : 'photo_camera'} className="text-[20px]" />
          {cameraOpen ? (km ? 'បិទកាមេរ៉ា' : 'Stop Camera') : (km ? 'ស្កេនដោយកាមេរ៉ា' : 'Scan Camera')}
        </button>

        <label className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3.5 text-sm font-semibold text-blue-700 transition-colors hover:bg-blue-100">
          <Icon name={smartScanning ? 'progress_activity' : 'image_search'} className={cx('text-[19px]', smartScanning && 'animate-spin')} />
          {smartScanning ? (km ? 'កំពុងពង្រីក & ស្កេន…' : 'Auto-Zooming…') : (km ? 'ស្កេនពីរូបភាព' : 'Scan Photo')}
          <input
            type="file"
            accept="image/*"
            capture="environment"
            disabled={smartScanning}
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleScanImageFile(f);
              e.target.value = '';
            }}
          />
        </label>
      </div>

      {/* Auto-Zoomed QR / Barcode Detection Preview */}
      {zoomPreview && (
        <div className="mt-2.5 flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 p-2.5">
          <div className="flex min-w-0 items-center gap-3">
            <img src={zoomPreview.dataUrl} alt="Auto-zoomed code" className="h-14 w-20 shrink-0 rounded-lg border border-emerald-300 bg-white object-contain" />
            <div className="min-w-0">
              <div className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800">
                <Icon name="zoom_in" className="text-[15px]" />
                {km ? 'បានពង្រីក & ស្កេនដោយស្វ័យប្រវត្តិ' : 'Auto-Zoomed & Decoded'} ({zoomPreview.format})
              </div>
              <div className="truncate font-code-mono text-sm font-bold text-slate-900">{zoomPreview.code}</div>
            </div>
          </div>
          <button type="button" onClick={() => setZoomPreview(null)} className="rounded-lg p-1 text-emerald-700 hover:bg-emerald-100">
            <Icon name="close" className="text-[16px]" />
          </button>
        </div>
      )}

      {/* Status feedback strip */}
      {lastFeedback && (
        <div
          className={cx(
            'mt-2.5 flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs font-semibold',
            lastFeedback.kind === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : lastFeedback.kind === 'warn'
                ? 'border-amber-200 bg-amber-50 text-amber-800'
                : 'border-red-200 bg-red-50 text-red-700',
          )}
        >
          <span className="flex items-center gap-1.5 truncate">
            <Icon name={lastFeedback.kind === 'ok' ? 'check_circle' : lastFeedback.kind === 'warn' ? 'help' : 'error'} className="text-[16px]" />
            <span className="truncate">{lastFeedback.text}</span>
          </span>
          <button type="button" onClick={() => setLastFeedback(null)} className="text-current opacity-60 hover:opacity-100">
            <Icon name="close" className="text-[15px]" />
          </button>
        </div>
      )}

      {/* Ambiguous match picker */}
      {ambiguous && ambiguous.length > 0 && (
        <div className="mt-2.5 rounded-xl border border-amber-200 bg-amber-50/70 p-3">
          <div className="mb-2 text-xs font-bold text-amber-900">{km ? 'ជ្រើសរើសផលិតផលត្រឹមត្រូវ៖' : 'Select the exact product:'}</div>
          <div className="flex flex-wrap gap-2">
            {ambiguous.map((c) => (
              <button
                key={`${c.id}:${c.variantSku ?? ''}`}
                type="button"
                onClick={() => {
                  setAmbiguous(null);
                  playBeep(true);
                  onFound(c, { code: c.barcode || c.sku, format: c.barcodeFormat || 'MANUAL' });
                }}
                className="inline-flex items-center gap-2 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-blue-50 hover:text-blue-700"
              >
                <span>{c.name}</span>
                <span className="font-code-mono text-[11px] text-slate-500">{c.sku}</span>
                <span className="font-code-mono text-emerald-700">${c.sellingPrice.toFixed(2)}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Camera Preview Region (only active after user clicks Scan Camera) */}
      {cameraOpen && (
        <div className="mt-3 space-y-2.5 rounded-xl border border-slate-200 bg-slate-950 p-3 text-white">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {cameras.length > 1 && (
                <select
                  value={selectedCameraId}
                  onChange={(e) => void startCamera(e.target.value)}
                  className="h-8 rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-xs text-white"
                >
                  {cameras.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              )}
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-200">
                <input type="checkbox" checked={continuous} onChange={(e) => setContinuous(e.target.checked)} className="rounded" />
                {km ? 'ស្កេនបន្តបន្ទាប់' : 'Continuous scan'}
              </label>
              {cameraActive && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                  {km ? 'កំពុងស្កេន… ដាក់ Barcode/QR ក្នុងប្រអប់' : 'Scanning… hold Barcode/QR steady'}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {cameraActive && (
                <button
                  type="button"
                  disabled={smartScanning}
                  onClick={() => void handleSmartSnapFromCamera()}
                  className="inline-flex h-8 items-center gap-1 rounded-lg bg-blue-600 px-3 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  <Icon name={smartScanning ? 'progress_activity' : 'center_focus_strong'} className={cx('text-[16px]', smartScanning && 'animate-spin')} />
                  {smartScanning ? (km ? 'កំពុងពង្រីក…' : 'Zooming…') : (km ? 'ពង្រីក & អានកូដ' : 'Smart Zoom Read')}
                </button>
              )}
              {torchSupported && (
                <button
                  type="button"
                  onClick={() => void toggleTorch()}
                  className={cx(
                    'inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-semibold',
                    torchOn ? 'bg-amber-400 text-slate-950' : 'bg-slate-800 text-white hover:bg-slate-700',
                  )}
                >
                  <Icon name={torchOn ? 'flash_on' : 'flash_off'} className="text-[16px]" />
                  {km ? 'ពិល' : 'Flash'}
                </button>
              )}
              <button
                type="button"
                onClick={() => (void stopCamera(), setCameraOpen(false))}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-slate-800 px-2.5 text-xs font-semibold text-white hover:bg-slate-700"
              >
                <Icon name="close" className="text-[15px]" /> {km ? 'បិទ' : 'Close'}
              </button>
            </div>
          </div>

          {cameraError ? (
            <div className="rounded-lg border border-red-500/40 bg-red-950/60 p-4 text-center text-xs text-red-200 space-y-3">
              <Icon name="videocam_off" className="mb-1 text-[24px] text-red-400" />
              <div>{cameraError}</div>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700">
                  <Icon name="photo_camera" className="text-[16px]" />
                  {km ? 'ថតរូបស្កេនភ្លាម (ដំណើរការលើ Wi-Fi)' : 'Snap Camera Photo (Works on Wi-Fi)'}
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) {
                        setCameraOpen(false);
                        void handleScanImageFile(f);
                      }
                      e.target.value = '';
                    }}
                  />
                </label>
                {typeof window !== 'undefined' && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1' && (
                  <a
                    href={`http://localhost:${window.location.port || '5173'}${window.location.pathname}${window.location.search}`}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-700"
                  >
                    <Icon name="laptop_mac" className="text-[16px]" />
                    {km ? 'បើកតាម localhost (កាមេរ៉ាកុំព្យូទ័រ)' : 'Open on localhost (Mac Webcam)'}
                  </a>
                )}
              </div>
            </div>
          ) : (
            <div id={regionId} className="mx-auto max-w-md overflow-hidden rounded-lg bg-black" />
          )}
        </div>
      )}
    </div>
  );
}
