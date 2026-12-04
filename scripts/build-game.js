'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { brotliDecompressSync } = require('node:zlib');

const publicDir = path.join(__dirname, '..', 'public');
const compressedPath = path.join(publicDir, 'index.html.br.b64');
const outputPath = path.join(publicDir, 'index.html');
const compressedBase64 = fs.readFileSync(compressedPath, 'utf8').replace(/\\s+/g, '');
const compressed = Buffer.from(compressedBase64, 'base64');
const html = brotliDecompressSync(compressed);
if (!html.toString('utf8').includes('<!DOCTYPE html>')) {
  throw new Error('Decoded game file does not look like an HTML document.');
}
fs.writeFileSync(outputPath, html);
process.stdout.write(`Built public/index.html (${html.length} bytes) from compressed source.\n`);