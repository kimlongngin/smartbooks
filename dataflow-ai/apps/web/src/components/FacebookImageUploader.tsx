import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { toast } from '@/stores';

export type FacebookLayoutKey = 'fb_square' | 'fb_portrait' | 'fb_landscape' | 'fb_story';

export interface FacebookLayoutPreset {
  key: FacebookLayoutKey;
  label: string;
  labelKm: string;
  ratioLabel: string;
  width: number;
  height: number;
  description: string;
}

export const FACEBOOK_POST_LAYOUTS: FacebookLayoutPreset[] = [
  {
    key: 'fb_square',
    label: 'Square Post',
    labelKm: 'ការ៉េ (1:1)',
    ratioLabel: '1:1',
    width: 1080,
    height: 1080,
    description: 'Facebook & IG Feed',
  },
  {
    key: 'fb_portrait',
    label: 'Portrait Feed',
    labelKm: 'បញ្ឈរ (4:5)',
    ratioLabel: '4:5',
    width: 1080,
    height: 1350,
    description: 'Mobile Feed Post',
  },
  {
    key: 'fb_landscape',
    label: 'Landscape / Link',
    labelKm: 'ផ្តេក (1.91:1)',
    ratioLabel: '1.91:1',
    width: 1200,
    height: 630,
    description: 'Link Share & Banner',
  },
  {
    key: 'fb_story',
    label: 'Story / Reel',
    labelKm: 'ស្តូរី (9:16)',
    ratioLabel: '9:16',
    width: 1080,
    height: 1920,
    description: 'Full-Screen Vertical',
  },
];

interface FacebookImageUploaderProps {
  value: string;
  onChange: (url: string) => void;
  defaultLayout?: FacebookLayoutKey;
  km?: boolean;
  label?: string;
}

export function FacebookImageUploader({
  value,
  onChange,
  defaultLayout = 'fb_square',
  km = false,
  label,
}: FacebookImageUploaderProps) {
  const [layoutKey, setLayoutKey] = useState<FacebookLayoutKey>(defaultLayout);
  const [showUrlInput, setShowUrlInput] = useState(false);
  const [uploading, setUploading] = useState(false);

  // Camera capture state
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // Cropper state
  const [draftSrc, setDraftSrc] = useState<string | null>(null);
  const [draftImg, setDraftImg] = useState<HTMLImageElement | null>(null);
  const [fitMode, setFitMode] = useState<'cover' | 'contain'>('cover');
  const [bgColor, setBgColor] = useState<'#ffffff' | '#f3f4f6' | '#111827'>('#ffffff');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);

  const preset = FACEBOOK_POST_LAYOUTS.find((l) => l.key === layoutKey) ?? FACEBOOK_POST_LAYOUTS[0];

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
      setShowUrlInput(false);
      stopCamera();
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(km ? 'កម្មវិធីរុករកនេះមិនគាំទ្រកាមេរ៉ាទេ សូមផ្ទុកឡើងរូបភាពជំនួស។' : 'Camera not available in this browser. Please upload an image file instead.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: mode }, width: { ideal: 1280 }, height: { ideal: 1280 } },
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
              : 'Camera permission denied. Allow camera access or upload an image file.'
            : msg || (km ? 'មិនអាចបើកកាមេរ៉ាបានទេ' : 'Unable to start camera'),
        );
      }
    },
    [facingMode, km, stopCamera],
  );

  // Clean up object URLs and camera tracks on unmount
  useEffect(() => {
    return () => {
      if (draftSrc) URL.revokeObjectURL(draftSrc);
    };
  }, [draftSrc]);

  useEffect(() => () => stopCamera(), [stopCamera]);

  const drawToCanvas = useCallback(
    (canvas: HTMLCanvasElement, img: HTMLImageElement, targetW: number, targetH: number) => {
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.fillStyle = bgColor;
      ctx.fillRect(0, 0, targetW, targetH);

      const scaleBase =
        fitMode === 'cover'
          ? Math.max(targetW / img.naturalWidth, targetH / img.naturalHeight)
          : Math.min(targetW / img.naturalWidth, targetH / img.naturalHeight);
      const scale = scaleBase * zoom;
      const drawW = img.naturalWidth * scale;
      const drawH = img.naturalHeight * scale;

      // pan is normalized in [-1, 1] relative to target dimensions
      const dx = (targetW - drawW) / 2 + pan.x * targetW * 0.5;
      const dy = (targetH - drawH) / 2 + pan.y * targetH * 0.5;

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, dx, dy, drawW, drawH);
    },
    [bgColor, fitMode, pan.x, pan.y, zoom],
  );

  // Re-render live preview canvas whenever crop parameters change
  useEffect(() => {
    if (!draftImg || !previewCanvasRef.current) return;
    // Preview at half-res (max 540px wide) for crisp, fast interactive rendering
    const previewScale = Math.min(1, 540 / preset.width);
    const pw = Math.round(preset.width * previewScale);
    const ph = Math.round(preset.height * previewScale);
    drawToCanvas(previewCanvasRef.current, draftImg, pw, ph);
  }, [draftImg, preset.width, preset.height, drawToCanvas]);

  const handleCapturePhoto = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const c = document.createElement('canvas');
    c.width = video.videoWidth;
    c.height = video.videoHeight;
    c.getContext('2d')?.drawImage(video, 0, 0);
    stopCamera();
    c.toBlob(
      (blob) => {
        if (!blob) return;
        const file = new File([blob], `camera-photo-${Date.now()}.jpg`, { type: 'image/jpeg' });
        handleFileSelected(file);
      },
      'image/jpeg',
      0.92,
    );
  };

  const handleFileSelected = (file: File | null) => {
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      toast.error('Please choose a JPEG, PNG, or WebP image.');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      toast.error('Source image must be under 15 MB.');
      return;
    }
    if (draftSrc) URL.revokeObjectURL(draftSrc);
    const objUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      setDraftSrc(objUrl);
      setDraftImg(img);
      setZoom(1);
      setPan({ x: 0, y: 0 });
      setFitMode('cover');
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      toast.error('Could not read the selected image.');
    };
    img.src = objUrl;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    dragStartRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragging || !dragStartRef.current) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const dx = ((e.clientX - dragStartRef.current.x) / rect.width) * 2;
    const dy = ((e.clientY - dragStartRef.current.y) / rect.height) * 2;
    setPan({
      x: Math.max(-1.5, Math.min(1.5, dragStartRef.current.panX + dx)),
      y: Math.max(-1.5, Math.min(1.5, dragStartRef.current.panY + dy)),
    });
  };

  const handlePointerUp = () => {
    setDragging(false);
    dragStartRef.current = null;
  };

  const handleCropAndUpload = async () => {
    if (!draftImg) return;
    setUploading(true);
    try {
      const exportCanvas = document.createElement('canvas');
      drawToCanvas(exportCanvas, draftImg, preset.width, preset.height);

      const blob = await new Promise<Blob>((resolve, reject) => {
        exportCanvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('Failed to encode cropped image'))),
          'image/jpeg',
          0.9,
        );
      });

      const form = new FormData();
      form.append('file', blob, `${preset.key}-${preset.width}x${preset.height}.jpg`);
      form.append('layout', preset.key);
      form.append('width', String(preset.width));
      form.append('height', String(preset.height));

      const res = await api<{ url: string; width: number; height: number }>('/commerce/media/upload', {
        method: 'POST',
        form,
      });

      onChange(res.url);
      if (draftSrc) URL.revokeObjectURL(draftSrc);
      setDraftSrc(null);
      setDraftImg(null);
      toast.success(
        km
          ? `បានផ្ទុកឡើងរូបភាពទំហំ ${preset.width}×${preset.height} px`
          : `Uploaded fixed ${preset.width}×${preset.height} px (${preset.label}) image`,
      );
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setUploading(false);
    }
  };

  const cancelDraft = () => {
    if (draftSrc) URL.revokeObjectURL(draftSrc);
    setDraftSrc(null);
    setDraftImg(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="text-xs font-bold text-on-surface">
          {label ?? (km ? 'រូបភាពផលិតផល (ទំហំស្តង់ដារ Facebook Post)' : 'Product Image (Facebook Post Fixed Size)')}
        </label>
        <button
          type="button"
          onClick={() => setShowUrlInput((s) => !s)}
          className="text-[11px] font-semibold text-primary hover:underline"
        >
          {showUrlInput ? (km ? 'ផ្ទុកឡើងពីកុំព្យូទ័រ' : 'Upload from device') : (km ? 'ឬបញ្ចូលតំណ URL' : 'Or paste image URL')}
        </button>
      </div>

      {/* Facebook Layout Presets */}
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        {FACEBOOK_POST_LAYOUTS.map((l) => {
          const active = l.key === layoutKey;
          return (
            <button
              key={l.key}
              type="button"
              onClick={() => setLayoutKey(l.key)}
              className={cx(
                'flex flex-col items-start rounded-xl border px-2.5 py-1.5 text-left transition-all',
                active
                  ? 'border-primary bg-primary/10 text-primary ring-1 ring-primary/30'
                  : 'border-outline-variant/25 bg-surface-container-low/60 text-on-surface-variant hover:bg-surface-container-low',
              )}
            >
              <div className="flex w-full items-center justify-between gap-1">
                <span className="text-[11px] font-bold">{km ? l.labelKm : l.label}</span>
                <span className="rounded bg-white/80 px-1 py-0.5 font-code-mono text-[9px] font-bold text-primary">{l.ratioLabel}</span>
              </div>
              <span className="font-code-mono text-[10px] opacity-80">
                {l.width}×{l.height} px
              </span>
            </button>
          );
        })}
      </div>

      {/* Hidden file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => handleFileSelected(e.target.files?.[0] ?? null)}
      />

      {cameraError && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900">
          <span className="flex items-center gap-1.5">
            <Icon name="videocam_off" className="text-[16px] text-amber-700" />
            {cameraError}
          </span>
          <button type="button" onClick={() => setCameraError(null)} className="text-amber-700 hover:text-amber-950">
            <Icon name="close" className="text-[15px]" />
          </button>
        </div>
      )}

      {cameraActive ? (
        /* Live Camera Photo Capture */
        <div className="space-y-2.5 rounded-2xl border border-slate-200 bg-slate-950 p-3 text-center">
          <video ref={videoRef} playsInline muted className="mx-auto max-h-64 w-full rounded-xl object-contain" />
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => {
                const next = facingMode === 'environment' ? 'user' : 'environment';
                setFacingMode(next);
                void startCamera(next);
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-slate-800 px-3 text-xs font-semibold text-white hover:bg-slate-700"
            >
              <Icon name="cameraswitch" className="text-[17px]" />
              {km ? 'ប្តូរកាមេរ៉ា' : 'Switch Camera'}
            </button>
            <button
              type="button"
              onClick={handleCapturePhoto}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-blue-600 px-4 text-xs font-semibold text-white hover:bg-blue-700"
            >
              <Icon name="photo_camera" className="text-[17px]" />
              {km ? 'ថតរូបឥឡូវនេះ' : 'Capture Photo'}
            </button>
            <button
              type="button"
              onClick={stopCamera}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-slate-800 px-3 text-xs font-semibold text-slate-200 hover:bg-slate-700"
            >
              <Icon name="close" className="text-[16px]" />
              {km ? 'បោះបង់' : 'Cancel'}
            </button>
          </div>
        </div>
      ) : showUrlInput ? (
        <div className="flex gap-2">
          <input
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder="https://…"
            className="h-9 flex-1 rounded-xl bg-surface-container-low px-3 text-xs"
          />
          {value && (
            <button
              type="button"
              onClick={() => onChange('')}
              className="h-9 rounded-xl bg-surface-container px-3 text-xs font-bold text-outline hover:text-error"
            >
              Clear
            </button>
          )}
        </div>
      ) : draftImg ? (
        /* Interactive Fixed-Size Facebook Frame Cropper */
        <div className="rounded-2xl border border-primary/25 bg-surface-container-low/60 p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1 font-bold text-primary">
              <Icon name="crop" className="text-[15px]" />
              Fixed Facebook Output: <span className="font-code-mono">{preset.width} × {preset.height} px ({preset.ratioLabel})</span>
            </span>
            <span className="text-outline">Drag image to reposition</span>
          </div>

          <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
            <div className="relative flex w-full max-w-[260px] shrink-0 items-center justify-center overflow-hidden rounded-xl border border-outline-variant/30 bg-white shadow-sm">
              <canvas
                ref={previewCanvasRef}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                className={cx(
                  'max-h-[260px] w-full touch-none select-none object-contain',
                  dragging ? 'cursor-grabbing' : 'cursor-grab',
                )}
              />
              {/* Subtle rule-of-thirds overlay */}
              <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3 opacity-25">
                <div className="border-r border-b border-white/80" />
                <div className="border-r border-b border-white/80" />
                <div className="border-b border-white/80" />
                <div className="border-r border-b border-white/80" />
                <div className="border-r border-b border-white/80" />
                <div className="border-b border-white/80" />
                <div className="border-r border-white/80" />
                <div className="border-r border-white/80" />
                <div />
              </div>
            </div>

            <div className="flex flex-1 flex-col gap-2.5 text-xs">
              <div>
                <div className="mb-1 flex items-center justify-between text-[11px] font-semibold">
                  <span>Zoom</span>
                  <span className="font-code-mono text-outline">{zoom.toFixed(2)}×</span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={3}
                  step={0.05}
                  value={zoom}
                  onChange={(e) => setZoom(Number(e.target.value))}
                  className="w-full accent-primary"
                />
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-semibold text-outline">Fit:</span>
                <button
                  type="button"
                  onClick={() => (setFitMode('cover'), setZoom(1), setPan({ x: 0, y: 0 }))}
                  className={cx('rounded-full px-2.5 py-1 text-[11px] font-bold', fitMode === 'cover' ? 'bg-primary text-white' : 'bg-white text-on-surface-variant')}
                >
                  Fill Frame
                </button>
                <button
                  type="button"
                  onClick={() => (setFitMode('contain'), setZoom(1), setPan({ x: 0, y: 0 }))}
                  className={cx('rounded-full px-2.5 py-1 text-[11px] font-bold', fitMode === 'contain' ? 'bg-primary text-white' : 'bg-white text-on-surface-variant')}
                >
                  Fit Entire Product
                </button>
                <button
                  type="button"
                  onClick={() => (setZoom(1), setPan({ x: 0, y: 0 }))}
                  className="rounded-full bg-white px-2.5 py-1 text-[11px] font-semibold text-outline hover:text-on-surface"
                >
                  Center
                </button>
              </div>

              {fitMode === 'contain' && (
                <div className="flex items-center gap-1.5 text-[11px]">
                  <span className="font-semibold text-outline">Backdrop:</span>
                  {(
                    [
                      { hex: '#ffffff', name: 'White' },
                      { hex: '#f3f4f6', name: 'Soft Gray' },
                      { hex: '#111827', name: 'Dark' },
                    ] as const
                  ).map((c) => (
                    <button
                      key={c.hex}
                      type="button"
                      onClick={() => setBgColor(c.hex)}
                      className={cx(
                        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold',
                        bgColor === c.hex ? 'border-primary text-primary' : 'border-outline-variant/30 text-outline',
                      )}
                    >
                      <span className="h-2.5 w-2.5 rounded-full border border-black/15" style={{ background: c.hex }} />
                      {c.name}
                    </button>
                  ))}
                </div>
              )}

              <div className="mt-1 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={uploading}
                  onClick={handleCropAndUpload}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-bold text-white shadow-xs hover:opacity-95 disabled:opacity-50"
                >
                  <Icon name="cloud_upload" className="text-[15px]" />
                  {uploading ? 'Uploading…' : `Crop & Upload (${preset.width}×${preset.height})`}
                </button>
                <button
                  type="button"
                  disabled={uploading}
                  onClick={cancelDraft}
                  className="h-8 rounded-full bg-white px-3 text-xs font-bold text-on-surface-variant hover:bg-surface-container"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : value ? (
        /* Uploaded Image Preview */
        <div className="flex flex-col gap-3 rounded-2xl border border-outline-variant/20 bg-surface-container-low/50 p-3 sm:flex-row sm:items-center">
          <div className="relative h-28 w-28 shrink-0 overflow-hidden rounded-xl border border-outline-variant/20 bg-white">
            <img src={value} alt="Product preview" className="h-full w-full object-contain" />
          </div>
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[10px] font-bold text-emerald-800">
              <Icon name="check_circle" className="text-[13px]" />
              Ready for Facebook &amp; Catalog
            </div>
            <div className="truncate font-code-mono text-[10px] text-outline">{value}</div>
            <div className="flex flex-wrap gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => void startCamera(facingMode)}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-blue-600 px-3 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <Icon name="photo_camera" className="text-[15px]" />
                {km ? 'ថតរូបថ្មី' : 'Take Photo'}
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-blue-50 px-3 text-xs font-semibold text-blue-700 hover:bg-blue-100"
              >
                <Icon name="upload" className="text-[15px]" />
                {km ? 'ប្តូររូបភាព' : 'Replace Image'}
              </button>
              <button
                type="button"
                onClick={() => onChange('')}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-rose-50 px-3 text-xs font-semibold text-rose-700 hover:bg-rose-100"
              >
                <Icon name="delete" className="text-[15px]" />
                {km ? 'លុបចេញ' : 'Remove'}
              </button>
            </div>
          </div>
        </div>
      ) : (
        /* Empty Drop Zone + Take Photo Button */
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            handleFileSelected(e.dataTransfer.files?.[0] ?? null);
          }}
          className="flex flex-col items-center justify-center gap-2.5 rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50/70 px-4 py-5 text-center transition-colors hover:border-blue-400 hover:bg-blue-50/30"
        >
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => void startCamera(facingMode)}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-blue-600 px-4 text-xs font-semibold text-white hover:bg-blue-700"
            >
              <Icon name="photo_camera" className="text-[17px]" />
              {km ? 'ថតរូបដោយកាមេរ៉ា' : 'Take Photo'}
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-blue-200 bg-white px-4 text-xs font-semibold text-blue-700 hover:bg-blue-50"
            >
              <Icon name="add_photo_alternate" className="text-[17px]" />
              {km ? 'ជ្រើសរើសរូបភាព' : 'Upload Image'}
            </button>
          </div>
          <div className="text-[11px] text-slate-500">
            {km ? 'ឬអូសរូបភាពដាក់ទីនេះ · ' : 'Or drag & drop here · '}
            Auto-sized to <span className="font-code-mono font-bold text-blue-600">{preset.width} × {preset.height} px</span> ({preset.ratioLabel})
          </div>
        </div>
      )}
    </div>
  );
}
