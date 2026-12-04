// Generates web/PWA icons + in-app logo images (apps/web/public) and Capacitor source images (assets/*.png)
// from the gym logo assets/logo.png (transparent shield; made from logo-source.png by assets/make-logo.mjs).
// Usage (repo root): npm run assets:generate   (then capacitor-assets writes android/ios resources)
import sharp from 'sharp';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const pub = path.join(root, 'apps/web/public');
const res = path.join(root, 'android/app/src/main/res');
const logo = path.join(here, 'logo.png');
const BG = '#111111'; // icon tile behind the silver shield
const INK = '#1A1A1A'; // app canvas (splash)
const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };

/** Logo scaled to `scale` of a size×size canvas filled with `background`. */
async function tile(size, scale, background) {
  const inner = Math.round(size * scale);
  const buf = await sharp(logo).resize(inner, inner, { kernel: 'lanczos3' }).png().toBuffer();
  return sharp({ create: { width: size, height: size, channels: 4, background } })
    .composite([{ input: buf, gravity: 'center' }])
    .png({ compressionLevel: 9 });
}

await mkdir(pub, { recursive: true });

// In-app logo (BrandLogo component, landing, sign-in, invoices) — transparent.
for (const size of [96, 192, 512]) {
  await sharp(logo).resize(size, size, { kernel: 'lanczos3' }).webp({ quality: 88, alphaQuality: 100 }).toFile(path.join(pub, `logo-${size}.webp`));
}
// PNG for invoice/receipt PDFs (pdf-lib embeds PNG/JPEG only).
await sharp(logo).resize(192, 192, { kernel: 'lanczos3' }).png({ compressionLevel: 9, palette: true, quality: 90 }).toFile(path.join(pub, 'logo-pdf.png'));

// PWA / browser icons.
await (await tile(192, 0.9, BG)).toFile(path.join(pub, 'pwa-192x192.png'));
await (await tile(512, 0.9, BG)).toFile(path.join(pub, 'pwa-512x512.png'));
await (await tile(512, 0.72, BG)).toFile(path.join(pub, 'maskable-icon-512x512.png')); // 80% safe zone
await (await tile(180, 0.86, BG)).toFile(path.join(pub, 'apple-touch-icon.png'));
await (await tile(48, 0.96, CLEAR)).toFile(path.join(pub, 'favicon-48x48.png'));
const fav64 = (await (await tile(64, 0.96, CLEAR)).toBuffer()).toString('base64');
await writeFile(path.join(pub, 'favicon.svg'),
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 64 64"><image width="64" height="64" xlink:href="data:image/png;base64,${fav64}"/></svg>\n`);

// Capacitor assets sources (consumed by @capacitor/assets).
await (await tile(1024, 0.86, BG)).toFile(path.join(here, 'icon-only.png'));
await (await tile(1024, 0.84, CLEAR)).toFile(path.join(here, 'icon-foreground.png'));
await sharp({ create: { width: 1024, height: 1024, channels: 4, background: BG } }).png().toFile(path.join(here, 'icon-background.png'));
await (await tile(2732, 0.3, INK)).toFile(path.join(here, 'splash.png'));
await (await tile(2732, 0.3, INK)).toFile(path.join(here, 'splash-dark.png'));

// Android 12+ SplashScreen icon (styles.xml windowSplashScreenAnimatedIcon = @drawable/splash_icon):
// 288dp canvas, content must fit the centred 192dp circle -> shield ~150dp.
for (const [dir, density] of [['mdpi', 1], ['hdpi', 1.5], ['xhdpi', 2], ['xxhdpi', 3], ['xxxhdpi', 4]]) {
  const folder = path.join(res, `drawable-${dir}`);
  await mkdir(folder, { recursive: true });
  await (await tile(Math.round(288 * density), 150 / 288, CLEAR)).toFile(path.join(folder, 'splash_icon.png'));
}

console.log('Icons generated.');
