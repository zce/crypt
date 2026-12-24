#!/usr/bin/env node
// Uploads a packaged extension and submits it for review via Chrome Web Store API v2.
// Usage: node scripts/publish-cws.mjs [--dry-run]
// Required env: CWS_PUBLISHER_ID, CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN,
// CWS_EXTENSION_ID (or derived from public/manifest.json), CWS_ZIP_PATH (unless --dry-run).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dryRun = process.argv.includes('--dry-run');
const API = 'https://chromewebstore.googleapis.com';
const REQUEST_TIMEOUT_MS = 120_000;
const POLL_ATTEMPTS = 30;
const POLL_INTERVAL_MS = 2_000;
const UPLOADING_STATES = new Set(['IN_PROGRESS', 'UPLOAD_IN_PROGRESS']);

function fail(message) {
  console.error(`Chrome Web Store publish failed: ${message}`);
  process.exit(1);
}

function requiredEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) fail(`missing required environment variable ${name}`);
  return value;
}

function deriveExtensionId() {
  const manifest = JSON.parse(readFileSync(path.join(root, 'public/manifest.json'), 'utf8'));
  if (typeof manifest.key !== 'string' || !manifest.key) fail('public/manifest.json has no key field');
  return createHash('sha256')
    .update(Buffer.from(manifest.key, 'base64'))
    .digest('hex')
    .slice(0, 32)
    .replace(/[0-9a-f]/g, (char) => String.fromCharCode(97 + Number.parseInt(char, 16)));
}

function googleErrorMessage(status, text) {
  try {
    const parsed = JSON.parse(text);
    const message = parsed?.error?.message;
    if (typeof message === 'string' && message) return `HTTP ${status}: ${message}`;
  } catch {
    // Fall through to the raw body.
  }
  return `HTTP ${status}: ${text.slice(0, 1000)}`;
}

async function request(url, options = {}) {
  let response;
  try {
    response = await fetch(url, {
      ...options,
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    fail(`request failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (response.status >= 300 && response.status < 400) {
    fail(`unexpected redirect (HTTP ${response.status}) from ${new URL(url).host}`);
  }
  const text = await response.text();
  if (!response.ok) fail(googleErrorMessage(response.status, text));
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    fail(`response was not JSON: ${text.slice(0, 500)}`);
  }
}

function versionsOf(revision) {
  return (revision?.distributionChannels ?? [])
    .map((channel) => channel?.crxVersion)
    .filter((version) => typeof version === 'string');
}

function parseVersion(value) {
  const parts = String(value).split('.').map((part) => Number.parseInt(part, 10));
  return parts.length >= 1 && parts.every((part) => Number.isInteger(part) && part >= 0) ? parts : null;
}

function compareVersions(a, b) {
  const left = parseVersion(a) ?? [];
  const right = parseVersion(b) ?? [];
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const publisherId = requiredEnv('CWS_PUBLISHER_ID');
  const extensionId = process.env.CWS_EXTENSION_ID?.trim() || deriveExtensionId();
  const clientId = requiredEnv('CWS_CLIENT_ID');
  const clientSecret = requiredEnv('CWS_CLIENT_SECRET');
  const refreshToken = requiredEnv('CWS_REFRESH_TOKEN');
  const zipPath = process.env.CWS_ZIP_PATH?.trim() || '';
  if (!dryRun && !zipPath) fail('missing required environment variable CWS_ZIP_PATH');

  const token = await request('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  if (typeof token.access_token !== 'string' || !token.access_token) fail('OAuth response did not contain an access token');
  const authHeaders = { Authorization: `Bearer ${token.access_token}` };
  const itemPath = `publishers/${encodeURIComponent(publisherId)}/items/${encodeURIComponent(extensionId)}`;
  const storeUrl = `${API}/v2/${itemPath}`;
  const logStatus = (status) => {
    const published = versionsOf(status.publishedItemRevisionStatus);
    const submitted = versionsOf(status.submittedItemRevisionStatus);
    console.log(
      `Chrome Web Store status: published=${published.join(',') || 'none'} submitted=${submitted.join(',') || 'none'}${status.submittedItemRevisionStatus?.state ? ` (${status.submittedItemRevisionStatus.state})` : ''} warned=${Boolean(status.warned)} takenDown=${Boolean(status.takenDown)}`,
    );
  };

  let status = await request(`${storeUrl}:fetchStatus`, { headers: authHeaders });
  logStatus(status);
  if (status.takenDown === true) console.warn('Warning: the store reports this item as taken down.');
  if (status.warned === true) console.warn('Warning: the store reports a policy warning on this item.');
  if (dryRun) {
    console.log('Dry run complete: credentials and store access work; nothing was uploaded or published.');
    return;
  }

  const manifest = JSON.parse(readFileSync(path.join(root, 'public/manifest.json'), 'utf8'));
  const version = manifest.version;
  const publishedVersions = versionsOf(status.publishedItemRevisionStatus);
  const submittedVersions = versionsOf(status.submittedItemRevisionStatus);
  if (publishedVersions.includes(version)) {
    console.log(`Version ${version} is already published. Nothing to upload.`);
    return;
  }
  if (submittedVersions.includes(version)) {
    if (status.submittedItemRevisionStatus?.state !== 'REJECTED' && status.submittedItemRevisionStatus?.state !== 'CANCELLED') {
      console.log(`Version ${version} is already ${status.submittedItemRevisionStatus?.state ?? 'submitted'}. Nothing to upload.`);
      return;
    }
  }
  const highestPublished = publishedVersions.filter((value) => parseVersion(value)).sort(compareVersions).at(-1);
  if (highestPublished && compareVersions(version, highestPublished) <= 0) {
    fail(`version ${version} is not higher than the published version ${highestPublished}; bump the manifest version`);
  }
  if (status.submittedItemRevisionStatus?.state === 'PENDING_REVIEW') {
    fail(`version ${submittedVersions.join(', ') || 'unknown'} is still pending review; wait for review or cancel it before releasing`);
  }
  if (status.submittedItemRevisionStatus?.state === 'STAGED') {
    fail(`submitted version ${submittedVersions.join(', ') || 'unknown'} is staged and not published; publish or cancel it in the dashboard`);
  }
  if (UPLOADING_STATES.has(status.lastAsyncUploadState ?? '')) {
    for (let attempt = 1; UPLOADING_STATES.has(status.lastAsyncUploadState ?? '') && attempt <= POLL_ATTEMPTS; attempt += 1) {
      console.log(`Previous upload is still processing (${status.lastAsyncUploadState}); waiting ${POLL_INTERVAL_MS / 1000}s...`);
      await sleep(POLL_INTERVAL_MS);
      status = await request(`${storeUrl}:fetchStatus`, { headers: authHeaders });
    }
    if (UPLOADING_STATES.has(status.lastAsyncUploadState ?? '')) fail('previous upload is still processing; try again later');
    if (status.lastAsyncUploadState === 'FAILED') fail('previous upload failed in the store');
  }

  const zipBytes = readFileSync(zipPath);
  console.log(`Uploading ${path.basename(zipPath)} (${zipBytes.length} bytes) for version ${version}...`);
  const upload = await request(`${API}/upload/v2/${itemPath}:upload`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/zip' },
    body: zipBytes,
  });
  if (upload.uploadState === 'SUCCEEDED' && typeof upload.crxVersion === 'string' && upload.crxVersion !== version) {
    fail(`the store accepted version ${upload.crxVersion}, not ${version}; another upload may have replaced the draft`);
  }
  let uploadState = upload.uploadState;
  for (let attempt = 1; UPLOADING_STATES.has(uploadState ?? '') && attempt <= POLL_ATTEMPTS; attempt += 1) {
    console.log(`Upload is processing (${uploadState}); waiting ${POLL_INTERVAL_MS / 1000}s...`);
    await sleep(POLL_INTERVAL_MS);
    const latest = await request(`${storeUrl}:fetchStatus`, { headers: authHeaders });
    uploadState = latest.lastAsyncUploadState;
  }
  if (UPLOADING_STATES.has(uploadState ?? '')) fail('upload is still processing; it was not submitted for review');
  if (uploadState !== 'SUCCEEDED') fail(`upload ended in state ${uploadState ?? 'unknown'}`);
  console.log(`Uploaded version ${version}.`);

  const publish = await request(`${storeUrl}:publish`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  const warnings = publish.warningInfo?.warnings;
  if (Array.isArray(warnings)) {
    for (const warning of warnings.slice(0, 20)) {
      console.warn(`Chrome Web Store warning: ${JSON.stringify(warning)}`);
    }
  }
  console.log(`Submitted version ${version} for review. Store state: ${publish.state ?? 'unknown'}`);
}

main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
