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

/** Draws the gym logo in a size×size box (bottom-left x,y). Falls back to the yellow "R" tile. */
export async function drawBrandMark(doc: PDFDocument, page: PDFPage, bold: PDFFont, x: number, y: number, size: number): Promise<void> {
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
}
