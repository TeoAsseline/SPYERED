/**
 * scripts/check.js — vérifie la syntaxe de tous les fichiers JS (node --check), sans les exécuter.
 *   npm run check
 */
'use strict';

const fs   = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SKIP = new Set(['node_modules', '.git', 'data', 'backups', 'logs']);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

let failed = 0;
const files = walk(ROOT);
for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    failed++;
    console.error('✗ ' + path.relative(ROOT, file) + '\n' + err.stderr.toString());
  }
}
console.log(failed ? `\n${failed} fichier(s) en erreur.` : `✓ ${files.length} fichiers JS valides.`);
process.exit(failed ? 1 : 0);
