import jsQR from 'jsqr';

interface DetectedBarcodeLike {
  rawValue?: string;
}

interface BarcodeDetectorLike {
  detect(source: ImageBitmapSource): Promise<DetectedBarcodeLike[]>;
}

interface BarcodeDetectorConstructorLike {
  new (options?: { formats?: string[] }): BarcodeDetectorLike;
  getSupportedFormats?: () => Promise<string[]>;
}

const maxScanDimension = 3200;
const maxCodesPerPass = 6;

let cachedDetectorPromise: Promise<BarcodeDetectorLike | null> | undefined;

function getNativeQrDetector(): Promise<BarcodeDetectorLike | null> {
  if (cachedDetectorPromise) return cachedDetectorPromise;
  cachedDetectorPromise = (async () => {
    const ctor = (globalThis as { BarcodeDetector?: BarcodeDetectorConstructorLike }).BarcodeDetector;
    if (typeof ctor !== 'function') return null;
    try {
      if (typeof ctor.getSupportedFormats === 'function') {
        const formats = await ctor.getSupportedFormats();
        if (!formats.includes('qr_code')) return null;
      }
      return new ctor({ formats: ['qr_code'] });
    } catch {
      return null;
    }
  })();
  return cachedDetectorPromise;
}

function addUnique(target: string[], value: string | undefined) {
  if (!value) return;
  if (!target.includes(value)) target.push(value);
}

function computeScanDimensions(width: number, height: number): Array<{ width: number; height: number }> {
  const maxSide = Math.max(width, height);
  if (maxSide <= 0) return [];
  const candidates: number[] = [];
  if (maxSide > 1600) {
    candidates.push(1600, 960, Math.min(maxSide, maxScanDimension));
  } else {
    candidates.push(maxSide);
    if (maxSide > 800) candidates.push(800);
  }
  const seen = new Set<string>();
  const dims: Array<{ width: number; height: number }> = [];
  for (const limit of candidates) {
    const scale = Math.min(1, limit / maxSide);
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const key = `${w}x${h}`;
    if (seen.has(key)) continue;
    seen.add(key);
    dims.push({ width: w, height: h });
  }
  return dims;
}

function scanCanvasWithJsQr(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, results: string[]) {
  const { width, height } = canvas;
  for (let pass = 0; pass < maxCodesPerPass; pass += 1) {
    const imageData = ctx.getImageData(0, 0, width, height);
    const decoded = jsQR(imageData.data, width, height, { inversionAttempts: 'attemptBoth' });
    if (!decoded?.data) break;
    addUnique(results, decoded.data);

    // Mask out the detected QR polygon so a follow-up pass can locate additional QR codes in the same image.
    const { topLeftCorner, topRightCorner, bottomRightCorner, bottomLeftCorner } = decoded.location;
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(topLeftCorner.x, topLeftCorner.y);
    ctx.lineTo(topRightCorner.x, topRightCorner.y);
    ctx.lineTo(bottomRightCorner.x, bottomRightCorner.y);
    ctx.lineTo(bottomLeftCorner.x, bottomLeftCorner.y);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}

function decodeBitmapWithJsQr(bitmap: ImageBitmap): string[] {
  const dims = computeScanDimensions(bitmap.width, bitmap.height);
  if (dims.length === 0) return [];

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];

  const results: string[] = [];
  for (const { width, height } of dims) {
    canvas.width = width;
    canvas.height = height;
    // Fill opaque white first so transparent-background QR PNGs keep proper module contrast.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    scanCanvasWithJsQr(canvas, ctx, results);
    if (results.length > 0) break;
  }
  return results;
}

/** Decodes one or more QR code payloads from raw image bytes. */
export async function decodeQrCodesFromImage(data: Uint8Array, mimeType: string): Promise<string[]> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const blob = new Blob([copy], { type: mimeType });
  const bitmap = await createImageBitmap(blob);
  try {
    const detector = await getNativeQrDetector();
    if (detector) {
      try {
        const detected = await detector.detect(bitmap);
        const nativeResults: string[] = [];
        for (const item of detected) {
          addUnique(nativeResults, item.rawValue);
        }
        if (nativeResults.length > 0) return nativeResults;
      } catch {
        // Fall through to pure-JS decoder when native detection fails on a given frame.
      }
    }
    return decodeBitmapWithJsQr(bitmap);
  } finally {
    bitmap.close();
  }
}

/** Returns a normalized `http:` / `https:` URL if the QR payload is a web link, or `null` otherwise. */
export function parseHttpUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}
