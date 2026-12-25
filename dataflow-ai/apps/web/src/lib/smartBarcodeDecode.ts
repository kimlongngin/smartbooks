import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';

export interface SmartDecodeResult {
  code: string;
  format: string;
  zoomPreviewDataUrl: string | null;
  method: 'native-full' | 'native-zoom' | 'zxing-zoom';
}

interface DetectedBarcode {
  rawValue?: string;
  format?: string;
  boundingBox?: { x: number; y: number; width: number; height: number };
}

interface NativeBarcodeDetectorCtor {
  new (opts?: { formats?: string[] }): {
    detect(source: ImageBitmapSource): Promise<DetectedBarcode[]>;
  };
}

const NATIVE_FORMATS = ['qr_code', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf'];

const HTML5_FORMATS = [
  Html5QrcodeSupportedFormats.QR_CODE,
  Html5QrcodeSupportedFormats.EAN_13,
  Html5QrcodeSupportedFormats.EAN_8,
  Html5QrcodeSupportedFormats.UPC_A,
  Html5QrcodeSupportedFormats.UPC_E,
  Html5QrcodeSupportedFormats.CODE_128,
  Html5QrcodeSupportedFormats.CODE_39,
  Html5QrcodeSupportedFormats.ITF,
];

function getNativeDetector(): InstanceType<NativeBarcodeDetectorCtor> | null {
  try {
    const Ctor = (window as unknown as { BarcodeDetector?: NativeBarcodeDetectorCtor }).BarcodeDetector;
    if (!Ctor) return null;
    return new Ctor({ formats: NATIVE_FORMATS });
  } catch {
    return null;
  }
}

function getSourceDims(src: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement): { w: number; h: number } {
  if (src instanceof HTMLVideoElement) return { w: src.videoWidth, h: src.videoHeight };
  if (src instanceof HTMLImageElement) return { w: src.naturalWidth, h: src.naturalHeight };
  return { w: src.width, h: src.height };
}

/** 3x3 unsharp-mask / deblur convolution to sharpen out-of-focus close-up webcam frames. */
function applyUnsharpDeblur(canvas: HTMLCanvasElement, amount = 1.35): void {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;
  const { width: w, height: h } = canvas;
  if (w < 16 || h < 16 || w * h > 1_200_000) return;
  const src = ctx.getImageData(0, 0, w, h);
  const dst = ctx.createImageData(w, h);
  const s = src.data;
  const d = dst.data;
  const center = 1 + 4 * amount;
  const edge = -amount;

  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = (row + x) * 4;
      for (let c = 0; c < 3; c++) {
        const v =
          s[i + c] * center +
          s[i - 4 + c] * edge +
          s[i + 4 + c] * edge +
          s[i - w * 4 + c] * edge +
          s[i + w * 4 + c] * edge;
        d[i + c] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(dst, 0, 0);
}

/**
 * Produces a tightly cropped, deblurred, high-contrast center strip JPEG blob
 * optimized for server OCR when a barcode/QR is too blurry for direct decoding.
 */
export async function createSharpenedCenterCropBlob(
  src: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
): Promise<{ blob: Blob; previewDataUrl: string } | null> {
  const { w, h } = getSourceDims(src);
  if (w < 32 || h < 32) return null;
  const c = renderCropCanvas(src, 0.14, 0.22, 0.72, 0.56, 2.0, true);
  applyUnsharpDeblur(c, 1.4);
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.92));
  if (!blob) return null;
  return { blob, previewDataUrl: c.toDataURL('image/jpeg', 0.85) };
}

function renderCropCanvas(
  src: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  scale: number,
  enhanceContrast: boolean,
  deblur = false,
): HTMLCanvasElement {
  const { w, h } = getSourceDims(src);
  const sx = Math.max(0, Math.round(rx * w));
  const sy = Math.max(0, Math.round(ry * h));
  const sw = Math.max(32, Math.min(w - sx, Math.round(rw * w)));
  const sh = Math.max(32, Math.min(h - sy, Math.round(rh * h)));

  const outW = Math.min(1400, Math.max(240, Math.round(sw * scale)));
  const outH = Math.min(1400, Math.max(160, Math.round(sh * scale)));

  const c = document.createElement('canvas');
  c.width = outW;
  c.height = outH;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (enhanceContrast) {
      ctx.filter = 'grayscale(1) contrast(1.85) brightness(1.06)';
    }
    ctx.drawImage(src, sx, sy, sw, sh, 0, 0, outW, outH);
    ctx.filter = 'none';
    if (deblur) {
      applyUnsharpDeblur(c, 1.35);
    }
  }
  return c;
}

function cropBoundingBoxPreview(
  src: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
  box: { x: number; y: number; width: number; height: number },
): string | null {
  try {
    const { w, h } = getSourceDims(src);
    const padX = Math.max(20, box.width * 0.25);
    const padY = Math.max(20, box.height * 0.25);
    const sx = Math.max(0, Math.round(box.x - padX));
    const sy = Math.max(0, Math.round(box.y - padY));
    const sw = Math.min(w - sx, Math.round(box.width + padX * 2));
    const sh = Math.min(h - sy, Math.round(box.height + padY * 2));
    if (sw <= 10 || sh <= 10) return null;

    const c = document.createElement('canvas');
    const maxDim = 360;
    const scale = Math.min(2.2, maxDim / Math.max(sw, sh));
    c.width = Math.max(80, Math.round(sw * scale));
    c.height = Math.max(80, Math.round(sh * scale));
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
    // Draw crisp green bounding box highlight on the zoomed preview
    ctx.strokeStyle = '#10b981';
    ctx.lineWidth = 3;
    ctx.strokeRect((box.x - sx) * scale, (box.y - sy) * scale, box.width * scale, box.height * scale);
    return c.toDataURL('image/jpeg', 0.85);
  } catch {
    return null;
  }
}

async function decodeCanvasWithHtml5(canvas: HTMLCanvasElement, tempRegionId: string): Promise<{ code: string; format: string } | null> {
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.92));
  if (!blob) return null;
  const file = new File([blob], 'zoom-crop.jpg', { type: 'image/jpeg' });
  let tempEl = document.getElementById(tempRegionId);
  if (!tempEl) {
    tempEl = document.createElement('div');
    tempEl.id = tempRegionId;
    tempEl.style.display = 'none';
    document.body.appendChild(tempEl);
  }
  const scanner = new Html5Qrcode(tempRegionId, {
    formatsToSupport: HTML5_FORMATS,
    experimentalFeatures: { useBarCodeDetectorIfSupported: true },
    verbose: false,
  });
  try {
    const res = await scanner.scanFileV2(file, false);
    return { code: res.decodedText, format: res.result?.format?.formatName ?? 'IMAGE' };
  } catch {
    return null;
  } finally {
    try {
      scanner.clear();
    } catch {
      /* ignore */
    }
  }
}

/**
 * Intelligent multi-scale auto-zoom barcode & QR decoder.
 * 1) Full-frame native BarcodeDetector with auto bounding-box zoom preview.
 * 2) Multi-scale center & quadrant auto-zoom crops with high-contrast grayscale sharpening.
 * 3) ZXing / html5-qrcode fallback on the zoomed regions (for Safari/Firefox or difficult 1D codes).
 */
export async function smartDecodeSource(
  src: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
  tempRegionId: string,
  opts?: { fastLiveMode?: boolean },
): Promise<SmartDecodeResult | null> {
  const { w, h } = getSourceDims(src);
  if (w < 32 || h < 32) return null;

  const detector = getNativeDetector();

  // Pass 1: Full-frame native detector (instant)
  if (detector) {
    try {
      const hits = await detector.detect(src);
      const hit = hits.find((x) => x.rawValue?.trim());
      if (hit?.rawValue) {
        return {
          code: hit.rawValue.trim(),
          format: (hit.format || 'BARCODE').toUpperCase(),
          zoomPreviewDataUrl: hit.boundingBox ? cropBoundingBoxPreview(src, hit.boundingBox) : null,
          method: 'native-full',
        };
      }
    } catch {
      /* continue to zoomed passes */
    }
  }

  // Multi-scale auto-zoom regions: center focus, tight center, horizontal 1D strip, and 4 quadrants
  const zoomRegions: { rx: number; ry: number; rw: number; rh: number; scale: number; contrast: boolean }[] = opts?.fastLiveMode
    ? [
        { rx: 0.175, ry: 0.22, rw: 0.65, rh: 0.56, scale: 2.0, contrast: true },
        { rx: 0.25, ry: 0.3, rw: 0.5, rh: 0.4, scale: 2.5, contrast: true },
      ]
    : [
        { rx: 0.0, ry: 0.0, rw: 1.0, rh: 1.0, scale: 1.5, contrast: true },
        { rx: 0.175, ry: 0.2, rw: 0.65, rh: 0.6, scale: 2.0, contrast: true },
        { rx: 0.275, ry: 0.275, rw: 0.45, rh: 0.45, scale: 2.6, contrast: true },
        // Horizontal strip for curved pen/bottle 1D barcodes
        { rx: 0.1, ry: 0.32, rw: 0.8, rh: 0.36, scale: 2.5, contrast: true },
        // 4 quadrant tiles for off-center QR codes on packaging
        { rx: 0.0, ry: 0.0, rw: 0.58, rh: 0.58, scale: 2.0, contrast: true },
        { rx: 0.42, ry: 0.0, rw: 0.58, rh: 0.58, scale: 2.0, contrast: true },
        { rx: 0.0, ry: 0.42, rw: 0.58, rh: 0.58, scale: 2.0, contrast: true },
        { rx: 0.42, ry: 0.42, rw: 0.58, rh: 0.58, scale: 2.0, contrast: true },
      ];

  // Pass 2: Native detector on zoomed + contrast-sharpened + deblurred crops
  if (detector) {
    for (const r of zoomRegions) {
      const crop = renderCropCanvas(src, r.rx, r.ry, r.rw, r.rh, r.scale, r.contrast, !opts?.fastLiveMode);
      try {
        const hits = await detector.detect(crop);
        const hit = hits.find((x) => x.rawValue?.trim());
        if (hit?.rawValue) {
          return {
            code: hit.rawValue.trim(),
            format: (hit.format || 'BARCODE').toUpperCase(),
            zoomPreviewDataUrl: hit.boundingBox ? cropBoundingBoxPreview(crop, hit.boundingBox) : crop.toDataURL('image/jpeg', 0.85),
            method: 'native-zoom',
          };
        }
      } catch {
        /* continue */
      }
    }
  }

  // Pass 3 (photo/snap mode): ZXing / html5-qrcode on zoomed high-contrast + deblurred crops
  if (!opts?.fastLiveMode) {
    for (const r of zoomRegions.slice(0, 5)) {
      const crop = renderCropCanvas(src, r.rx, r.ry, r.rw, r.rh, r.scale, r.contrast, true);
      const hit = await decodeCanvasWithHtml5(crop, tempRegionId);
      if (hit?.code) {
        return {
          code: hit.code.trim(),
          format: hit.format,
          zoomPreviewDataUrl: crop.toDataURL('image/jpeg', 0.85),
          method: 'zxing-zoom',
        };
      }
    }
  }

  return null;
}

export function loadImageFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not read image'));
    };
    img.src = url;
  });
}
