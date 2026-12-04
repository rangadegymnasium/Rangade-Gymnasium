// One-off: turns the owner's logo (assets/logo-source.png, shield on a black square) into assets/logo.png —
// the black surround made transparent (flood fill from the edges, soft edge), trimmed and centred on a square.
// Usage (repo root): node assets/make-logo.mjs   (then npm run assets:generate)
import sharp from 'sharp';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// The source has a faint grey 2px frame on the right edge: crop 4px off every side first.
const src = sharp(path.join(here, 'logo-source.png'));
const meta = await src.metadata();
const { data, info } = await src.extract({ left: 4, top: 4, width: meta.width - 8, height: meta.height - 8 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const { width: w, height: h } = info;
const lum = (i) => 0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2];
const LOW = 10, HIGH = 46; // below LOW: background; LOW..HIGH: anti-aliased edge (partial alpha)
const seen = new Uint8Array(w * h);
const stack = [];
for (let x = 0; x < w; x++) stack.push(x, (h - 1) * w + x);
for (let y = 0; y < h; y++) stack.push(y * w, y * w + w - 1);
while (stack.length) {
  const i = stack.pop();
  if (seen[i]) continue;
  const l = lum(i);
  if (l >= HIGH) continue;
  seen[i] = 1;
  data[i * 4 + 3] = l <= LOW ? 0 : Math.round(((l - LOW) / (HIGH - LOW)) * 255);
  if (l > LOW + 8) continue; // stop growing once we are on the edge ramp
  const x = i % w, y = (i / w) | 0;
  if (x > 0) stack.push(i - 1);
  if (x < w - 1) stack.push(i + 1);
  if (y > 0) stack.push(i - w);
  if (y < h - 1) stack.push(i + w);
}
const trimmed = await sharp(data, { raw: { width: w, height: h, channels: 4 } }).trim({ threshold: 1 }).png().toBuffer({ resolveWithObject: true });
const side = Math.max(trimmed.info.width, trimmed.info.height);
await sharp({ create: { width: side, height: side, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
  .composite([{ input: trimmed.data, gravity: 'center' }])
  .png({ compressionLevel: 9 })
  .toFile(path.join(here, 'logo.png'));
console.log(`assets/logo.png ${side}x${side} (trimmed from ${w}x${h})`);
