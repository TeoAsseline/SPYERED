/**
 * scripts/build-icons.js — génère le logo SVG et toutes les icônes PNG depuis scripts/logo.js.
 *
 *   npm run icons
 *
 * Les fichiers produits sont versionnés (ils ne changent que si le logo change).
 */
'use strict';

const fs    = require('fs');
const path  = require('path');
const sharp = require('sharp');
const { logoSvg } = require('./logo');

const PUBLIC = path.join(__dirname, '..', 'public');
const ICONS  = path.join(PUBLIC, 'icons');

const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  console.log('  ✓ ' + path.relative(PUBLIC, file));
};

async function png(svg, size, file) {
  const buf = await sharp(Buffer.from(svg), { density: Math.ceil(72 * size / 512) * 2 })
    .resize(size, size)
    .png({ compressionLevel: 9 })
    .toBuffer();
  write(path.join(ICONS, file), buf);
}

async function main() {
  const rounded = logoSvg({ background: 'rounded' });
  const square  = logoSvg({ background: 'square' });
  const mark    = logoSvg({ background: 'none' });
  const small   = logoSvg({ background: 'rounded', small: true, glow: false });

  write(path.join(PUBLIC, 'img', 'logo.svg'), rounded);
  write(path.join(PUBLIC, 'img', 'logo-mark.svg'), mark);
  write(path.join(PUBLIC, 'favicon.svg'), small);

  await png(small, 32,  'favicon-32.png');
  await png(rounded, 192, 'icon-192.png');
  await png(rounded, 512, 'icon-512.png');
  // Android (maskable) et iOS découpent eux-mêmes : fond plein, sans coins arrondis.
  await png(square, 192, 'icon-maskable-192.png');
  await png(square, 512, 'icon-maskable-512.png');
  await png(square, 180, 'apple-touch-icon.png');
  await ogImage(mark);
}

/** Vignette de partage (WhatsApp, Discord…) : 1200×630. */
async function ogImage(mark) {
  const inner = mark.replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '').replace(/<title>.*?<\/title>/, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630">
  <defs><radialGradient id="bg" cx="30%" cy="50%" r="70%"><stop offset="0" stop-color="#2a0a14"/><stop offset="1" stop-color="#09090B"/></radialGradient></defs>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <rect x="0" y="0" width="1200" height="6" fill="#E11D48"/>
  <svg x="70" y="95" width="440" height="440" viewBox="0 0 512 512">${inner}</svg>
  <text x="560" y="250" fill="#E11D48" font-family="Consolas, Menlo, monospace" font-size="26" letter-spacing="8" font-weight="700">AGENCE SPYERED</text>
  <text x="556" y="350" fill="#FAFAFA" font-family="Consolas, Menlo, monospace" font-size="104" letter-spacing="18" font-weight="800">SPYE<tspan fill="#E11D48">RED</tspan></text>
  <text x="560" y="420" fill="#A1A1AA" font-family="Segoe UI, Arial, sans-serif" font-size="32">Jeux d’enquête et d’espionnage</text>
  <text x="560" y="465" fill="#A1A1AA" font-family="Segoe UI, Arial, sans-serif" font-size="32">pour vos soirées</text>
  <g transform="translate(940 520) rotate(-8)"><rect x="-120" y="-34" width="240" height="64" rx="6" fill="none" stroke="#E11D48" stroke-width="5"/>
  <text x="0" y="12" fill="#E11D48" font-family="Consolas, Menlo, monospace" font-size="32" font-weight="800" letter-spacing="6" text-anchor="middle">TOP SECRET</text></g>
</svg>`;
  const buf = await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toBuffer();
  write(path.join(PUBLIC, 'og.png'), buf);
}

main().catch(err => { console.error(err); process.exit(1); });
