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
}

main().catch(err => { console.error(err); process.exit(1); });
