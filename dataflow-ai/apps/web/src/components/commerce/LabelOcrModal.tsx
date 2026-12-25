import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Icon, Modal } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { smartDecodeSource } from '@/lib/smartBarcodeDecode';
import { toast } from '@/stores';

export interface OcrExtractedFields {
  nameEn: string | null;
  nameKm: string | null;
  brand: string | null;
  size: string | null;
  unit: string | null;
  expiryDate: string | null;
  barcode: string | null;
  description: string | null;
}

interface OcrApiResponse {
  engine: string;
  languages: string[];
  confidence: number;
  rawText: string;
  warnings: string[];
  fields: OcrExtractedFields;
}

export function LabelOcrModal({
  open,
  initialMode,
  onClose,
  onApply,
}: {
  open: boolean;
  initialMode: 'camera' | 'upload';
  onClose: () => void;
  onApply: (fields: OcrExtractedFields) => void;
}) {
  const { km } = useI18n();

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');

  const [sourceImg, setSourceImg] = useState<HTMLImageElement | null>(null);
  const [rotation, setRotation] = useState<0 | 90 | 180 | 270>(0);
  const [cropX, setCropX] = useState(0); // 0..35% inset left/right
  const [cropY, setCropY] = useState(0); // 0..35% inset top/bottom
  const [ocrLang, setOcrLang] = useState<'eng+khm' | 'eng' | 'khm'>('eng+khm');

  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<OcrApiResponse | null>(null);
  const [showRaw, setShowRaw] = useState(false);

  const stopCamera = useCallback(() => {
    const s = streamRef.current;
    streamRef.current = null;
    setCameraActive(false);
    if (s) {
      for (const track of s.getTracks()) track.stop();
    }
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  const startCamera = useCallback(
    async (mode: 'environment' | 'user' = facingMode) => {
      setCameraError(null);
      stopCamera();
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(km ? 'កម្មវិធីរុករកនេះមិនគាំទ្រកាមេរ៉ាទេ សូមផ្ទុកឡើងរូបភាពជំនួស។' : 'Camera API not available in this browser. Please upload a label image instead.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: mode }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        streamRef.current = stream;
        setCameraActive(true);
        await new Promise((r) => requestAnimationFrame(r));
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
      } catch (err) {
        const msg = (err as Error)?.message || '';
        setCameraError(
          /denied|notallowed|permission/i.test(msg)
            ? km
              ? 'ត្រូវបានបដិសេធសិទ្ធិប្រើកាមេរ៉ា។ សូមអនុញ្ញាតកាមេរ៉ា ឬផ្ទុកឡើងរូបភាពជំនួស។'
              : 'Camera permission denied. Allow camera access or upload a label photo instead.'
            : msg || (km ? 'មិនអាចបើកកាមេរ៉ាបានទេ' : 'Could not open camera'),
        );
      }
    },
    [facingMode, km, stopCamera],
  );

  // Reset state when modal opens/closes
  useEffect(() => {
    if (!open) {
      stopCamera();
      setSourceImg(null);
      setResult(null);
      setCameraError(null);
      setRotation(0);
      setCropX(0);
      setCropY(0);
      return;
    }
    if (initialMode === 'camera') {
      void startCamera('environment');
    }
  }, [open, initialMode, startCamera, stopCamera]);

  useEffect(() => () => stopCamera(), [stopCamera]);

  // Render rotated + cropped image onto canvas whenever transform changes
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas || !sourceImg) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const iw = sourceImg.naturalWidth;
    const ih = sourceImg.naturalHeight;
    const rotated = rotation === 90 || rotation === 270;
    const rotW = rotated ? ih : iw;
    const rotH = rotated ? iw : ih;

    // First draw rotated full image to an offscreen canvas
    const off = document.createElement('canvas');
    off.width = rotW;
    off.height = rotH;
    const octx = off.getContext('2d')!;
    octx.translate(rotW / 2, rotH / 2);
    octx.rotate((rotation * Math.PI) / 180);
    octx.drawImage(sourceImg, -iw / 2, -ih / 2);

    // Apply symmetric crop inset (percentage)
    const sx = Math.round((cropX / 100) * rotW);
    const sy = Math.round((cropY / 100) * rotH);
    const sw = Math.max(40, rotW - sx * 2);
    const sh = Math.max(40, rotH - sy * 2);

    // Scale down to max 1400px for crisp & fast OCR
    const maxDim = 1400;
    const scale = Math.min(1, maxDim / Math.max(sw, sh));
    canvas.width = Math.round(sw * scale);
    canvas.height = Math.round(sh * scale);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(off, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  }, [sourceImg, rotation, cropX, cropY]);

  const loadBlobAsImage = (blob: Blob) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      setSourceImg(img);
      setRotation(0);
      setCropX(0);
      setCropY(0);
      setResult(null);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      toast.error(km ? 'ឯកសាររូបភាពមិនត្រឹមត្រូវទេ' : 'Could not read image file');
    };
    img.src = url;
  };

  const handleCaptureFrame = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const c = document.createElement('canvas');
    c.width = video.videoWidth;
    c.height = video.videoHeight;
    c.getContext('2d')?.drawImage(video, 0, 0);
    stopCamera();
    c.toBlob((blob) => {
      if (blob) loadBlobAsImage(blob);
    }, 'image/jpeg', 0.92);
  };

  const handleFilePicked = (file: File) => {
    if (!/^image\/(jpeg|jpg|png|webp)$/i.test(file.type)) {
      toast.error(km ? 'គាំទ្រតែរូបភាព JPEG, PNG និង WebP ប៉ុណ្ណោះ' : 'Only JPEG, PNG, and WebP images are supported');
      return;
    }
    stopCamera();
    loadBlobAsImage(file);
  };

  const handleRunOcr = async () => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    setRunning(true);
    setResult(null);
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
      if (!blob) throw new Error('Failed to prepare label image');
      const fd = new FormData();
      fd.append('image', blob, 'product-label.jpg');
      fd.append('languages', ocrLang);

      // Run visual auto-zoom QR/Barcode decode AND server Tesseract OCR in parallel so OCR also captures QR & Barcode numbers
      const [ocrData, qrHit] = await Promise.all([
        api<OcrApiResponse>('/commerce/products/ocr-label', {
          method: 'POST',
          form: fd,
        }),
        smartDecodeSource(canvas, 'label-ocr-qr-decode', { fastLiveMode: false }).catch(() => null),
      ]);

      const merged: OcrApiResponse = {
        ...ocrData,
        fields: {
          ...ocrData.fields,
          barcode: qrHit?.code || ocrData.fields.barcode || null,
        },
      };
      if (qrHit?.code) {
        toast.success(km ? `រកឃើញកូដ QR/Barcode: ${qrHit.code}` : `QR / Barcode detected: ${qrHit.code}`);
      }
      setResult(merged);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setRunning(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title={km ? 'ស្កេនស្លាកផលិតផល (OCR — ខ្មែរ / English)' : 'Scan Product Label (OCR — Khmer & English)'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {km ? 'បោះបង់' : 'Cancel'}
          </Button>
          {result && (
            <Button
              variant="primary"
              icon="check"
              onClick={() => {
                onApply(result.fields);
                onClose();
              }}
            >
              {km ? 'បំពេញចូលទម្រង់ផលិតផល' : 'Apply to Product Form'}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        {/* Source mode buttons */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant={cameraActive ? 'destructive' : 'primary'}
              size="sm"
              icon={cameraActive ? 'videocam_off' : 'photo_camera'}
              onClick={() => (cameraActive ? stopCamera() : void startCamera(facingMode))}
            >
              {cameraActive ? (km ? 'បិទកាមេរ៉ា' : 'Stop Camera') : (km ? 'ថតរូបស្លាក' : 'Capture Photo')}
            </Button>
            <Button variant="secondary" size="sm" icon="upload_file" onClick={() => fileInputRef.current?.click()}>
              {km ? 'ផ្ទុកឡើងរូបភាព (JPEG/PNG/WebP)' : 'Upload Label Image'}
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleFilePicked(f);
                e.target.value = '';
              }}
            />
          </div>

          <select
            value={ocrLang}
            onChange={(e) => setOcrLang(e.target.value as typeof ocrLang)}
            className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700"
          >
            <option value="eng+khm">English + ខ្មែរ (Bilingual)</option>
            <option value="eng">English only (Faster)</option>
            <option value="khm">ខ្មែរ only (Khmer)</option>
          </select>
        </div>

        {/* Camera capture view */}
        {cameraError && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-medium text-amber-900">
            <div className="flex items-center gap-2">
              <Icon name="videocam_off" className="text-[18px] text-amber-700" />
              <span>{cameraError}</span>
            </div>
          </div>
        )}

        {cameraActive && (
          <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-950 p-3 text-center">
            <video ref={videoRef} playsInline muted className="mx-auto max-h-72 w-full rounded-lg object-contain" />
            <div className="flex items-center justify-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                icon="cameraswitch"
                onClick={() => {
                  const next = facingMode === 'environment' ? 'user' : 'environment';
                  setFacingMode(next);
                  void startCamera(next);
                }}
              >
                {km ? 'ប្តូរកាមេរ៉ា' : 'Switch Camera'}
              </Button>
              <Button variant="primary" size="sm" icon="camera" onClick={handleCaptureFrame}>
                {km ? 'ថតរូបឥឡូវនេះ' : 'Take Photo'}
              </Button>
            </div>
          </div>
        )}

        {/* Image Preview + Rotate + Crop + Run OCR */}
        {sourceImg && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="space-y-3 lg:col-span-7">
              <div className="flex items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-slate-100 p-2">
                <canvas ref={previewCanvasRef} className="max-h-72 max-w-full rounded-lg" />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 p-2.5">
                <div className="flex items-center gap-1.5">
                  <Button variant="secondary" size="sm" icon="rotate_left" onClick={() => setRotation((r) => (((r + 270) % 360) as 0 | 90 | 180 | 270))}>
                    90°
                  </Button>
                  <Button variant="secondary" size="sm" icon="rotate_right" onClick={() => setRotation((r) => (((r + 90) % 360) as 0 | 90 | 180 | 270))}>
                    90°
                  </Button>
                  <Button variant="ghost" size="sm" icon="refresh" onClick={() => (setRotation(0), setCropX(0), setCropY(0))}>
                    {km ? 'កំណត់ឡើងវិញ' : 'Reset'}
                  </Button>
                </div>
                <Button variant="teal" size="sm" icon="document_scanner" loading={running} onClick={() => void handleRunOcr()}>
                  {running ? (km ? 'កំពុងអានអក្សរ…' : 'Reading Label…') : (km ? 'អានស្លាក (Run OCR)' : 'Extract Label Text')}
                </Button>
              </div>

              <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-white p-3 text-xs">
                <label className="block">
                  <span className="flex justify-between font-semibold text-slate-600">
                    <span>{km ? 'កាត់សងខាង' : 'Crop Left / Right'}</span>
                    <span className="font-code-mono">{cropX}%</span>
                  </span>
                  <input type="range" min={0} max={35} value={cropX} onChange={(e) => setCropX(Number(e.target.value))} className="mt-1 w-full" />
                </label>
                <label className="block">
                  <span className="flex justify-between font-semibold text-slate-600">
                    <span>{km ? 'កាត់លើ / ក្រោម' : 'Crop Top / Bottom'}</span>
                    <span className="font-code-mono">{cropY}%</span>
                  </span>
                  <input type="range" min={0} max={35} value={cropY} onChange={(e) => setCropY(Number(e.target.value))} className="mt-1 w-full" />
                </label>
              </div>
            </div>

            {/* OCR Extraction Result Panel */}
            <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 lg:col-span-5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-500">{km ? 'លទ្ធផល OCR' : 'OCR Result'}</span>
                {result && (
                  <span
                    className={cx(
                      'rounded-md px-2 py-0.5 font-code-mono text-[11px] font-bold',
                      result.confidence >= 70 ? 'bg-emerald-100 text-emerald-800' : result.confidence >= 45 ? 'bg-amber-100 text-amber-800' : 'bg-red-100 text-red-700',
                    )}
                  >
                    {Math.round(result.confidence)}% conf
                  </span>
                )}
              </div>

              {!result ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  <Icon name="document_scanner" className="mb-1 text-[28px] text-slate-300" />
                  <p>{km ? 'កែតម្រូវការបង្វិល/កាត់រូប រួចចុច "អានស្លាក (Run OCR)"' : 'Adjust crop or rotation, then click "Extract Label Text".'}</p>
                </div>
              ) : (
                <div className="space-y-2.5 text-xs">
                  {result.warnings.map((w, i) => (
                    <div key={i} className="flex items-start gap-1.5 rounded-lg border border-amber-200 bg-amber-50 p-2 text-[11px] font-medium text-amber-900">
                      <Icon name="warning" className="mt-0.5 shrink-0 text-[15px] text-amber-700" />
                      <span>{w}</span>
                    </div>
                  ))}

                  <dl className="space-y-1.5 rounded-lg border border-slate-200 bg-white p-2.5">
                    {[
                      [km ? 'ឈ្មោះ (EN)' : 'Name (EN)', result.fields.nameEn],
                      [km ? 'ឈ្មោះ (ខ្មែរ)' : 'Name (KH)', result.fields.nameKm],
                      [km ? 'ម៉ាក' : 'Brand', result.fields.brand],
                      [km ? 'ទំហំ / ឯកតា' : 'Size / Unit', [result.fields.size, result.fields.unit].filter(Boolean).join(' · ') || null],
                      [km ? 'ថ្ងៃផុតកំណត់' : 'Expiry Date', result.fields.expiryDate],
                      ['Barcode', result.fields.barcode],
                    ].map(([lbl, val]) => (
                      <div key={String(lbl)} className="flex items-baseline justify-between gap-2 border-b border-slate-100 pb-1 last:border-0 last:pb-0">
                        <dt className="shrink-0 font-semibold text-slate-500">{lbl}</dt>
                        <dd className="truncate font-medium text-slate-900">{val || '—'}</dd>
                      </div>
                    ))}
                  </dl>

                  <p className="text-[11px] text-slate-500">
                    {km
                      ? 'ចំណាំ៖ តម្លៃលក់ និងតម្លៃដើមមិនត្រូវបានបង្កើតស្វ័យប្រវត្តិទេ — សូមបញ្ចូលដោយដៃ។'
                      : 'Note: Selling price & cost are never invented — please enter them manually after applying.'}
                  </p>

                  <button type="button" onClick={() => setShowRaw((s) => !s)} className="text-[11px] font-semibold text-blue-600 hover:underline">
                    {showRaw ? (km ? 'លាក់អក្សរដើម' : 'Hide raw OCR text') : (km ? 'មើលអក្សរដើម' : 'Show raw OCR text')}
                  </button>
                  {showRaw && (
                    <pre className="max-h-28 overflow-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-white p-2 font-code-mono text-[10px] text-slate-700">
                      {result.rawText || '(empty)'}
                    </pre>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {!cameraActive && !sourceImg && (
          <div
            onClick={() => fileInputRef.current?.click()}
            className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50 py-10 text-center transition-colors hover:border-blue-400 hover:bg-blue-50/40"
          >
            <Icon name="add_photo_alternate" className="text-[36px] text-blue-500" />
            <div className="text-sm font-semibold text-slate-800">{km ? 'ចុចដើម្បីជ្រើសរើសរូបស្លាកផលិតផល' : 'Click to choose a product label image'}</div>
            <div className="text-xs text-slate-500">JPEG, PNG, WebP · Khmer &amp; English OCR (Tesseract.js)</div>
          </div>
        )}
      </div>
    </Modal>
  );
}
