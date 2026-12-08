/**
 * Client-side image compression for the gym logo and profile photos (master SQL 11.14). Images are shrunk on the
 * phone/browser before upload so Storage holds small WebP files (photo ≤ 60 KB, logo ≤ 120 KB, never over the
 * 512 KB bucket limit).
 *
 *   photo: centre-cropped square, 384×384, WebP (JPEG where the browser cannot encode WebP).
 *   logo:  fitted inside 512×512 keeping aspect ratio and transparency, WebP (PNG fallback).
 *
 * The size maths (`drawPlan`) and the quality step-down loop (`encodeWithinBudget`, with an injectable encoder) are
 * pure and unit-tested; `compressImage` wires them to createImageBitmap + <canvas>.
 */

export type ImagePreset = 'photo' | 'logo';

export type CompressedType = 'image/webp' | 'image/jpeg' | 'image/png';

export interface PresetConfig {
  /** Output box: photos are exactly size×size, logos fit inside it. */
  size: number;
  /** Centre-crop to a square (photos) instead of fitting (logos). */
  square: boolean;
  /** Aim for at most this many bytes. */
  targetBytes: number;
  /** Used when the browser returns PNG for 'image/webp' (old Safari). */
  fallbackType: 'image/jpeg' | 'image/png';
}

export const IMAGE_PRESETS: Record<ImagePreset, PresetConfig> = {
  photo: { size: 384, square: true, targetBytes: 60 * 1024, fallbackType: 'image/jpeg' },
  logo: { size: 512, square: false, targetBytes: 120 * 1024, fallbackType: 'image/png' },
};

/** Storage bucket limit (file_size_limit 524288 in 11.14): never upload anything bigger. */
export const HARD_LIMIT_BYTES = 512 * 1024;
/** Inputs bigger than this are refused before decoding (a phone camera photo is 2–12 MB). */
export const MAX_INPUT_BYTES = 25 * 1024 * 1024;

export const QUALITY_START = 0.82;
export const QUALITY_STEP = 0.08;
export const QUALITY_MIN = 0.4;

export type ImageCompressErrorCode = 'not-image' | 'too-large' | 'decode' | 'encode' | 'output-too-large';

export class ImageCompressError extends Error {
  readonly code: ImageCompressErrorCode;
  constructor(code: ImageCompressErrorCode, message: string) {
    super(message);
    this.name = 'ImageCompressError';
    this.code = code;
  }
}

export function isImageCompressError(error: unknown): error is ImageCompressError {
  return error instanceof ImageCompressError;
}

export interface CompressedImage {
  blob: Blob;
  width: number;
  height: number;
  originalBytes: number;
  bytes: number;
  type: CompressedType;
}

export interface DrawPlan {
  /** Source rectangle (crop) in image pixels. */
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  /** Output canvas size. */
  width: number;
  height: number;
}

/**
 * Where to read from the source and how big the output is. Photos: the largest centred square, scaled to
 * `size` (never upscaled). Logos: the whole image scaled to fit inside size×size (never upscaled).
 * `scale` (0–1] shrinks the output further when an encode is still too big.
 */
export function drawPlan(sourceWidth: number, sourceHeight: number, preset: ImagePreset, scale = 1): DrawPlan {
  const w = Math.max(1, Math.round(sourceWidth));
  const h = Math.max(1, Math.round(sourceHeight));
  const { size, square } = IMAGE_PRESETS[preset];
  const box = Math.max(1, Math.round(size * Math.min(1, Math.max(0.05, scale))));
  if (square) {
    const side = Math.min(w, h);
    const out = Math.max(1, Math.min(box, side));
    return { sx: Math.floor((w - side) / 2), sy: Math.floor((h - side) / 2), sw: side, sh: side, width: out, height: out };
  }
  const ratio = Math.min(1, box / w, box / h);
  return { sx: 0, sy: 0, sw: w, sh: h, width: Math.max(1, Math.round(w * ratio)), height: Math.max(1, Math.round(h * ratio)) };
}

/** Quality steps tried in order: 0.82, 0.74, … down to QUALITY_MIN. */
export function qualitySteps(start = QUALITY_START, step = QUALITY_STEP, min = QUALITY_MIN): number[] {
  const steps: number[] = [];
  for (let q = start; q >= min - 1e-9; q -= step) steps.push(Math.round(q * 100) / 100);
  return steps.length ? steps : [min];
}

export type Encoder = (type: CompressedType, quality: number) => Promise<Blob | null>;

export interface EncodeResult {
  blob: Blob;
  type: CompressedType;
  quality: number;
  /** True when the smallest attempt is still above the target (but within the hard limit). */
  overTarget: boolean;
}

/**
 * Encodes WebP at decreasing quality until the result is at most `targetBytes`. If the browser hands back PNG for a
 * WebP request (no WebP encoder), switches to `fallbackType`: JPEG keeps stepping quality down; PNG is lossless, so
 * one attempt. Returns the first attempt within the target, else the smallest one. Returns null when nothing fits
 * under `hardLimit` (the caller then shrinks the image and tries again).
 */
export async function encodeWithinBudget(
  encode: Encoder,
  options: { targetBytes: number; fallbackType: 'image/jpeg' | 'image/png'; hardLimit?: number; qualities?: number[] },
): Promise<EncodeResult | null> {
  const hardLimit = options.hardLimit ?? HARD_LIMIT_BYTES;
  const qualities = options.qualities ?? qualitySteps();
  let type: CompressedType = 'image/webp';
  let best: { blob: Blob; type: CompressedType; quality: number } | null = null;
  for (let i = 0; i < qualities.length; i++) {
    const quality = qualities[i]!;
    let blob = await encode(type, quality);
    if (type === 'image/webp' && blob && blob.type !== 'image/webp') {
      // No WebP encoder (the canvas fell back to PNG): use the preset's fallback format from now on.
      type = options.fallbackType;
      blob = await encode(type, quality);
    }
    if (!blob) throw new ImageCompressError('encode', 'This image could not be converted.');
    const actualType: CompressedType = blob.type === 'image/png' || blob.type === 'image/jpeg' || blob.type === 'image/webp' ? blob.type : type;
    if (!best || blob.size < best.blob.size) best = { blob, type: actualType, quality };
    if (blob.size <= options.targetBytes) break;
    if (actualType === 'image/png') break; // lossless: quality changes nothing
  }
  if (!best || best.blob.size > hardLimit) return null;
  return { ...best, overTarget: best.blob.size > options.targetBytes };
}

/** "3.4 MB", "41 KB", "900 B" (1 KB = 1024 bytes). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb >= 10 ? Math.round(mb) : Math.round(mb * 10) / 10} MB`;
}

/** File extension for an uploaded compressed image (the SQL file-name rule allows webp/jpg/jpeg/png). */
export function extensionFor(type: string): 'webp' | 'jpg' | 'png' {
  if (type === 'image/jpeg') return 'jpg';
  if (type === 'image/png') return 'png';
  return 'webp';
}

/** Refuses non-images and huge files before any decoding. An empty type (some pickers) is allowed through. */
export function checkInputFile(file: { type: string; size: number }): void {
  if (file.type && !file.type.startsWith('image/')) {
    throw new ImageCompressError('not-image', 'Choose a photo (JPG, PNG, WebP or HEIC).');
  }
  if (file.size > MAX_INPUT_BYTES) {
    throw new ImageCompressError('too-large', 'This file is too big. Choose an image under 25 MB.');
  }
  if (file.size === 0) throw new ImageCompressError('decode', 'This image could not be read.');
}

/* Browser wiring ------------------------------------------------------ */

interface Decoded {
  source: CanvasImageSource;
  width: number;
  height: number;
  close(): void;
}

async function decodeWithImageBitmap(file: Blob): Promise<Decoded> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
}

function decodeWithImg(file: Blob): Promise<Decoded> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve({ source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('decode failed'));
    };
    img.src = url;
  });
}

async function decode(file: Blob): Promise<Decoded> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await decodeWithImageBitmap(file);
    } catch {
      // Older Safari: no options support or format not handled; try <img>.
    }
  }
  try {
    return await decodeWithImg(file);
  } catch {
    throw new ImageCompressError('decode', 'This image could not be read. Try a JPG or PNG photo.');
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

function render(decoded: Decoded, plan: DrawPlan, opaque: boolean): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = plan.width;
  canvas.height = plan.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new ImageCompressError('encode', 'This image could not be converted.');
  if (opaque) {
    // JPEG has no transparency: paint white instead of black behind transparent pixels.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, plan.width, plan.height);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(decoded.source, plan.sx, plan.sy, plan.sw, plan.sh, 0, 0, plan.width, plan.height);
  return canvas;
}

/** Compresses a picked file for upload. Throws ImageCompressError with a friendly message. */
export async function compressImage(file: File | Blob, preset: ImagePreset): Promise<CompressedImage> {
  checkInputFile(file);
  const config = IMAGE_PRESETS[preset];
  const decoded = await decode(file);
  try {
    if (!decoded.width || !decoded.height) throw new ImageCompressError('decode', 'This image could not be read.');
    for (const scale of [1, 0.75, 0.5]) {
      const plan = drawPlan(decoded.width, decoded.height, preset, scale);
      const plain = render(decoded, plan, false);
      let opaque: HTMLCanvasElement | null = null;
      const encode: Encoder = (type, quality) => {
        if (type === 'image/jpeg') {
          opaque ??= render(decoded, plan, true);
          return canvasToBlob(opaque, type, quality);
        }
        return canvasToBlob(plain, type, quality);
      };
      const result = await encodeWithinBudget(encode, { targetBytes: config.targetBytes, fallbackType: config.fallbackType });
      if (result) {
        return {
          blob: result.blob,
          width: plan.width,
          height: plan.height,
          originalBytes: file.size,
          bytes: result.blob.size,
          type: result.type,
        };
      }
    }
    throw new ImageCompressError('output-too-large', 'This image is too detailed to save. Try another one.');
  } finally {
    decoded.close();
  }
}
