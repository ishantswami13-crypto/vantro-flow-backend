'use strict';
// scripts/build-file-check.js — makes lib/domain/modelInventory/halvor-file-check.html,
// the one page that checks a signed file with no account and no network.
//
// Run after a change of signedFile.js or scripts/file-check/:
//   ESBUILD=/path/to/esbuild node scripts/build-file-check.js
// esbuild is not a dependency of Halvor. Any copy of it will do.
// tests/modelInventory.signed.test.js fails when the page is older than its sources.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..'), at = (...p) => path.join(root, ...p);
const OUT = at('lib/domain/modelInventory/halvor-file-check.html');
const SOURCES = ['scripts/file-check/page.mjs', 'scripts/file-check/page.html', 'lib/domain/modelInventory/signedFile.js'];
const source = () => crypto.createHash('sha256').update(SOURCES.map((f) => fs.readFileSync(at(f), 'utf8').replace(/\r\n/g, '\n')).join('\n')).digest('hex');

if (require.main === module) {
  const js = execFileSync(process.env.ESBUILD || 'esbuild', [at(SOURCES[0]), '--bundle', '--minify', '--format=iife', '--target=es2020', '--legal-comments=inline'], { cwd: root, maxBuffer: 1 << 26 }).toString();
  if (/<\/script/i.test(js)) throw new Error('The script would end the page early');
  fs.writeFileSync(OUT, fs.readFileSync(at(SOURCES[1]), 'utf8').replace('@SOURCE@', source()).replace('@SCRIPT@', () => js));
  console.log(`${path.relative(root, OUT)}: ${Math.round(fs.statSync(OUT).size / 1024)} KB`);
}

module.exports = { source, OUT };
