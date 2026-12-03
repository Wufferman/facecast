// Makes the "Buy me a coffee" QR code (public/support-qr.svg, docs/support-qr.svg) from
// SUPPORT_URL in src/support.ts. Run again after changing the link: node scripts/support-qr.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { encode } from 'uqr';

const root = new URL('../', import.meta.url);
const url = /SUPPORT_URL = '([^']+)'/.exec(readFileSync(new URL('src/support.ts', root), 'utf8'))?.[1];
if (!url) throw new Error('SUPPORT_URL not found in src/support.ts');

const { size, data, types } = encode(url, { ecc: 'M', border: 0 });
const M = 10; // module size
const PAD = 3 * M;
const W = size * M + PAD * 2;
const INK = '#0e1015';
const ACCENT = '#3d8bff';
const isEye = (x, y) => (x < 7 && y < 7) || (x >= size - 7 && y < 7) || (x < 7 && y >= size - 7);
let dots = '';
for (let y = 0; y < size; y++) {
  for (let x = 0; x < size; x++) {
    if (!data[y][x] || isEye(x, y)) continue;
    const cx = PAD + x * M + M / 2;
    const cy = PAD + y * M + M / 2;
    // Timing and alignment patterns stay square for reliable scanning; data modules are dots.
    dots += types[y][x] === 0 ? `<circle cx="${cx}" cy="${cy}" r="${M * 0.46}"/>` : `<rect x="${cx - M / 2}" y="${cy - M / 2}" width="${M}" height="${M}"/>`;
  }
}
const eye = (x, y) => {
  const px = PAD + x * M;
  const py = PAD + y * M;
  return (
    `<rect x="${px + M / 2}" y="${py + M / 2}" width="${6 * M}" height="${6 * M}" rx="${1.6 * M}" fill="none" stroke="${INK}" stroke-width="${M}"/>` +
    `<rect x="${px + 2 * M}" y="${py + 2 * M}" width="${3 * M}" height="${3 * M}" rx="${0.8 * M}" fill="${ACCENT}"/>`
  );
};
const svg =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${W}" width="${W}" height="${W}" role="img" aria-label="QR code: ${url}">` +
  `<rect width="${W}" height="${W}" rx="${2 * M}" fill="#fff"/>` +
  `<g fill="${INK}">${dots}</g>${eye(0, 0)}${eye(size - 7, 0)}${eye(0, size - 7)}</svg>\n`;
writeFileSync(new URL('public/support-qr.svg', root), svg);
writeFileSync(new URL('docs/support-qr.svg', root), svg);
console.log(`support QR for ${url}: version ${Math.round((size - 17) / 4)}, ${size}×${size}, ${svg.length} bytes`);
