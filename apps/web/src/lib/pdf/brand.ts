import { rgb, type PDFDocument, type PDFFont, type PDFPage } from 'pdf-lib';

const BRAND = rgb(0.976, 0.773, 0.255);
const INK = rgb(0.08, 0.09, 0.09);
export const LOGO_PDF_URL = '/logo-pdf.png';

let cached: Promise<Uint8Array | null> | null = null;

/** The gym logo as PNG bytes (public/logo-pdf.png), or null when it can't be fetched (offline, tests). */
export function loadLogoPng(fetchImpl: typeof fetch = globalThis.fetch): Promise<Uint8Array | null> {
  if (!cached) {
    cached = (async () => {
      try {
        if (typeof fetchImpl !== 'function' || typeof window === 'undefined') return null;
        const res = await fetchImpl(new URL(LOGO_PDF_URL, window.location.origin).toString());
        if (!res.ok) return null;
        return new Uint8Array(await res.arrayBuffer());
      } catch {
        return null;
      }
    })();
    void cached.then((bytes) => { if (!bytes) cached = null; }); // retry next time if it failed
  }
  return cached;
}

const customCache = new Map<string, Promise<Uint8Array | null>>();

/**
 * The gym's uploaded logo (gyms.logo_url: WebP/PNG/JPEG public URL, or a data: URL in the demo) re-encoded as PNG
 * bytes for pdf-lib (which cannot embed WebP). Null when it cannot be fetched or decoded (offline, tests).
 */
export function loadCustomLogoPng(url: string): Promise<Uint8Array | null> {
  let pending = customCache.get(url);
  if (!pending) {
    pending = (async () => {
      try {
        if (typeof window === 'undefined' || typeof createImageBitmap !== 'function' || typeof document === 'undefined') return null;
        const res = await fetch(url);
        if (!res.ok) return null;
        const bitmap = await createImageBitmap(await res.blob());
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
        return png ? new Uint8Array(await png.arrayBuffer()) : null;
      } catch {
        return null;
      }
    })();
    customCache.set(url, pending);
    void pending.then((bytes) => { if (!bytes) customCache.delete(url); });
  }
  return pending;
}

/**
 * Draws the gym logo in a size×size box (bottom-left x,y): the gym's uploaded logo when `logoUrl` is set and loads
 * (aspect kept, centred), else the built-in logo, else the yellow "R" tile.
 */
export async function drawBrandMark(doc: PDFDocument, page: PDFPage, bold: PDFFont, x: number, y: number, size: number, logoUrl?: string | null): Promise<void> {
  if (logoUrl) {
    const custom = await loadCustomLogoPng(logoUrl);
    if (custom) {
      try {
        const image = await doc.embedPng(custom);
        const scale = Math.min(size / image.width, size / image.height);
        const width = image.width * scale;
        const height = image.height * scale;
        page.drawImage(image, { x: x + (size - width) / 2, y: y + (size - height) / 2, width, height });
        return;
      } catch {
        // fall back to the built-in logo
      }
    }
  }
  const bytes = await loadLogoPng();
  if (bytes) {
    try {
      const image = await doc.embedPng(bytes);
      page.drawImage(image, { x, y, width: size, height: size });
      return;
    } catch {
      // fall through to the text mark
    }
  }
  page.drawRectangle({ x, y, width: size, height: size, color: BRAND });
  const fontSize = size * 0.63;
  page.drawText('R', { x: x + (size - bold.widthOfTextAtSize('R', fontSize)) / 2, y: y + size * 0.26, size: fontSize, font: bold, color: INK });
}

/** Test hook: forget the cached logo. */
export function resetLogoCache(): void {
  cached = null;
  customCache.clear();
}
