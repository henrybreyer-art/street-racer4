'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const htmlPath = path.join(__dirname, '..', 'public', 'index.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const importMap = html.match(/<script\s+type=["']importmap["'][^>]*>([\s\S]*?)<\/script>/i);
const moduleScript = html.match(/<script\s+type=["']module["'][^>]*>([\s\S]*?)<\/script>/i);

if (!importMap || !moduleScript) throw new Error('Expected import map and module script in public/index.html');
JSON.parse(importMap[1]);

const tempFile = path.join(os.tmpdir(), `mini-tokyo-${process.pid}.mjs`);
try {
  fs.writeFileSync(tempFile, moduleScript[1]);
  const result = spawnSync(process.execPath, ['--check', tempFile], { encoding: 'utf8' });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || result.stdout || 'Game module syntax check failed.\n');
    process.exitCode = result.status || 1;
  } else {
    process.stdout.write('Game HTML import map and module syntax OK.\n');
  }
} finally {
  try { fs.unlinkSync(tempFile); } catch { /* best-effort temporary-file cleanup */ }
}