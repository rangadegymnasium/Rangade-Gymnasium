// Generates PWA icons (apps/web/public) and Capacitor source images (assets/*.png) from assets/app-icon.svg.
// Usage (repo root): npm run assets:generate   (then capacitor-assets writes android/ios resources)
import sharp from 'sharp';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const pub = path.join(root, 'apps/web/public');
const YELLOW = '#F9C541';
const INK = '#1A1A1A';

const iconSvg = await readFile(path.join(here, 'app-icon.svg'));
// The "R" glyph alone (transparent), for adaptive-icon foreground and splash.
const glyph = (fill) => Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><path d="M144 368V144h116c56 0 92 30 92 78 0 35-19 60-53 70l62 76h-67l-50-69h-36v69h-64zm64-118h49c23 0 37-10 37-29s-14-29-37-29h-49v58z" fill="${fill}"/></svg>`,
);

const png = (input, size) => sharp(input, { density: 384 }).resize(size, size).png();

async function padded(input, size, scale, background) {
  const inner = Math.round(size * scale);
  const buf = await sharp(input, { density: 384 }).resize(inner, inner).png().toBuffer();
  return sharp({ create: { width: size, height: size, channels: 4, background } })
    .composite([{ input: buf, gravity: 'center' }])
    .png();
}

await mkdir(pub, { recursive: true });

// PWA / web
await png(iconSvg, 192).toFile(path.join(pub, 'pwa-192x192.png'));
await png(iconSvg, 512).toFile(path.join(pub, 'pwa-512x512.png'));
await (await padded(glyph(INK), 512, 0.8, YELLOW)).toFile(path.join(pub, 'maskable-icon-512x512.png'));
await png(iconSvg, 180).toFile(path.join(pub, 'apple-touch-icon.png'));
await png(iconSvg, 48).toFile(path.join(pub, 'favicon-48x48.png'));

// Capacitor assets sources (consumed by @capacitor/assets)
await png(iconSvg, 1024).toFile(path.join(here, 'icon-only.png'));
await (await padded(glyph(INK), 1024, 0.62, { r: 0, g: 0, b: 0, alpha: 0 })).toFile(path.join(here, 'icon-foreground.png'));
await sharp({ create: { width: 1024, height: 1024, channels: 4, background: YELLOW } }).png().toFile(path.join(here, 'icon-background.png'));
await (await padded(glyph(YELLOW), 2732, 0.22, INK)).toFile(path.join(here, 'splash.png'));
await (await padded(glyph(YELLOW), 2732, 0.22, INK)).toFile(path.join(here, 'splash-dark.png'));

console.log('Icons generated.');
