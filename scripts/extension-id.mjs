#!/usr/bin/env node
// Computes the deterministic Chromium extension id from manifest.json's "key".
// Usage: node scripts/extension-id.mjs [path/to/manifest.json]
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = path.resolve(root, process.argv[2] ?? 'public/manifest.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
if (typeof manifest.key !== 'string' || !manifest.key) {
  console.error('manifest.json has no "key" field');
  process.exit(1);
}
const digest = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex');
const id = digest.slice(0, 32).replace(/[0-9a-f]/g, (char) => String.fromCharCode(97 + Number.parseInt(char, 16)));
console.log(id);
