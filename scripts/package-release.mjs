#!/usr/bin/env node
// Validates release metadata and packages dist/ into a store-ready extension zip.
// Usage: node scripts/package-release.mjs [--tag vX.Y.Z]
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const tagIndex = args.indexOf('--tag');
const providedTag = tagIndex >= 0 ? args[tagIndex + 1] : undefined;

function fail(message) {
  console.error('Release packaging failed:', message);
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(path.join(root, 'public/manifest.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = manifest.version;
if (typeof version !== 'string' || !/^\d+(?:\.\d+){0,3}$/.test(version)) fail(`invalid manifest version: ${String(version)}`);
if (pkg.version !== version) fail(`package.json version (${pkg.version}) does not match manifest version (${version})`);
const tag = `v${version}`;
if (providedTag !== undefined && providedTag !== tag) fail(`tag ${providedTag} does not match ${tag}`);

const distDir = path.join(root, 'dist');
const requiredFiles = [
  'manifest.json',
  'panel.html',
  'background.js',
  'content.js',
  '_locales/en/messages.json',
  '_locales/zh_CN/messages.json',
  'icons/icon-16.png',
  'icons/icon-32.png',
  'icons/icon-48.png',
  'icons/icon-128.png',
];
for (const file of requiredFiles) {
  if (!existsSync(path.join(distDir, file))) fail(`missing dist/${file}; run npm run build first`);
}
const distManifest = JSON.parse(readFileSync(path.join(distDir, 'manifest.json'), 'utf8'));
if (distManifest.version !== version) fail(`dist/manifest.json version (${distManifest.version}) does not match ${version}; rebuild first`);
if (typeof manifest.key !== 'string' || !manifest.key) fail('public/manifest.json has no key field');
const extensionId = createHash('sha256')
  .update(Buffer.from(manifest.key, 'base64'))
  .digest('hex')
  .slice(0, 32)
  .replace(/[0-9a-f]/g, (char) => String.fromCharCode(97 + Number.parseInt(char, 16)));

const releaseDir = path.join(root, 'release');
rmSync(releaseDir, { recursive: true, force: true });
mkdirSync(releaseDir, { recursive: true });
const zipName = `crypt-${tag}.zip`;
const checksumName = `${zipName}.sha256`;
const zipPath = path.join(releaseDir, zipName);
try {
  execFileSync('zip', ['-qr', '-X', zipPath, '.'], { cwd: distDir, stdio: 'inherit' });
} catch (error) {
  fail(`zip failed (is the zip CLI installed?): ${error instanceof Error ? error.message : String(error)}`);
}
const zipBytes = readFileSync(zipPath);
const sha256 = createHash('sha256').update(zipBytes).digest('hex');
writeFileSync(path.join(releaseDir, checksumName), `${sha256}  ${zipName}\n`);

const outputs = {
  version,
  tag,
  zip_name: zipName,
  zip_path: `release/${zipName}`,
  sha256_path: `release/${checksumName}`,
  sha256,
  extension_id: extensionId,
};
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    Object.entries(outputs)
      .map(([key, value]) => `${key}=${value}`)
      .join('\n') + '\n',
  );
}
console.log(`Packaged Crypt ${tag}`);
console.log(`  file:         release/${zipName} (${zipBytes.length} bytes)`);
console.log(`  sha256:       ${sha256}`);
console.log(`  checksum:     release/${checksumName}`);
console.log(`  extension id: ${extensionId}`);
