import type { CsvRecord } from '../csv';
import type { ImportIssue } from '../model';
import {
  fallbackTitle,
  findColumn,
  invalidUrlWarnings,
  makeIssue,
  missingColumnsError,
  optionalText,
  optionalTrimmed,
  parseProtonTotpField,
  readColumn,
  splitUrlList,
} from './helpers';
import type { ImportProvider, ParsedProviderItem, ProviderContext, ProviderParseResult } from './types';

const COLUMN_ALIASES = {
  type: ['type'],
  name: ['name'],
  url: ['url'],
  autofillUrls: ['autofillurls', 'autofill_urls'],
  email: ['email'],
  username: ['username'],
  password: ['password'],
  totp: ['totp'],
  note: ['note'],
  vault: ['vault'],
} as const;

type ProtonColumn = keyof typeof COLUMN_ALIASES;

/** Item types that contain login credentials. Other Proton item types are skipped. */
const LOGIN_ITEM_TYPES = new Set(['login', 'password', 'credential']);

function resolveColumns(headers: string[]): Record<ProtonColumn, string | undefined> {
  return {
    type: findColumn(headers, [...COLUMN_ALIASES.type]),
    name: findColumn(headers, [...COLUMN_ALIASES.name]),
    url: findColumn(headers, [...COLUMN_ALIASES.url]),
    autofillUrls: findColumn(headers, [...COLUMN_ALIASES.autofillUrls]),
    email: findColumn(headers, [...COLUMN_ALIASES.email]),
    username: findColumn(headers, [...COLUMN_ALIASES.username]),
    password: findColumn(headers, [...COLUMN_ALIASES.password]),
    totp: findColumn(headers, [...COLUMN_ALIASES.totp]),
    note: findColumn(headers, [...COLUMN_ALIASES.note]),
    vault: findColumn(headers, [...COLUMN_ALIASES.vault]),
  };
}

function missingRequired(columns: Record<ProtonColumn, string | undefined>): string[] {
  const missing: string[] = [];
  if (!columns.name) missing.push('name');
  if (!columns.password) missing.push('password');
  if (!columns.username && !columns.email) missing.push('username/email');
  return missing;
}

function detect(headers: string[], sampleRows: string[][]): number {
  const normalized = headers.map((header) => header.trim().toLowerCase());
  const columns = resolveColumns(normalized);
  const missing = missingRequired(columns);
  if (missing.length > 0) return 0;
  // Apple's exact header set is handled by the Apple provider, not Proton.
  if (normalized.includes('otpauth') && normalized.includes('title')) return 0;
  if (!normalized.includes('name')) return 0;

  const distinctive = [columns.url, columns.totp, columns.note, columns.vault, columns.type, columns.email, columns.autofillUrls].filter(Boolean).length;
  let confidence = 0.6;
  if (columns.type && (columns.email || columns.autofillUrls)) confidence = 0.95;
  else if (normalized.includes('name') && distinctive >= 2) confidence = 0.9;
  else if (normalized.includes('name') && distinctive === 1) confidence = 0.75;
  else if (distinctive >= 2) confidence = 0.65;
  if (sampleRows.some((cells) => cells.some((cell) => /^https?:\/\//i.test(cell.trim())))) {
    confidence = Math.min(1, confidence + 0.05);
  }
  return confidence;
}

/** Extract URLs from Proton's autofillUrls JSON column as a fallback when url is empty. */
function parseAutofillUrls(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      const urls: string[] = [];
      const seen = new Set<string>();
      for (const entry of parsed) {
        let url = '';
        if (typeof entry === 'string') url = entry.trim();
        else if (entry && typeof entry === 'object' && typeof (entry as { url?: unknown }).url === 'string') {
          url = (entry as { url: string }).url.trim();
        }
        if (!url || seen.has(url)) continue;
        seen.add(url);
        urls.push(url);
      }
      return urls;
    }
  } catch {
    // Not JSON: fall back to plain multi-URL parsing below.
  }
  return splitUrlList(trimmed);
}

function safeTypeLabel(value: string): string {
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 30);
  return cleaned || 'unknown';
}

function parse(rows: CsvRecord[], context: ProviderContext): ProviderParseResult {
  const items: ParsedProviderItem[] = [];
  const warnings: ImportIssue[] = [];
  const errors: ImportIssue[] = [];
  const columns = resolveColumns(context.headers);
  const missing = missingRequired(columns);
  if (missing.length > 0) {
    errors.push(missingColumnsError(missing, rows.length));
    return { items, warnings, errors, skipped: rows.length };
  }

  let skipped = 0;
  for (const row of rows) {
    const rawType = columns.type ? readColumn(row, columns.type).trim().toLowerCase() : '';
    if (rawType && !LOGIN_ITEM_TYPES.has(rawType)) {
      skipped += 1;
      warnings.push(
        makeIssue(
          'warning',
          'unsupported_item_type',
          '已跳过非登录条目（类型：' + safeTypeLabel(rawType) + '）',
          row,
        ),
      );
      continue;
    }

    const rawName = readColumn(row, columns.name);
    const rawUrl = readColumn(row, columns.url);
    const rawAutofillUrls = readColumn(row, columns.autofillUrls);
    const rawEmail = readColumn(row, columns.email);
    const rawUsername = readColumn(row, columns.username);
    const rawPassword = readColumn(row, columns.password);
    const rawTotp = readColumn(row, columns.totp);
    const rawNote = readColumn(row, columns.note);
    const rawVault = readColumn(row, columns.vault);

    if ([rawName, rawUrl, rawAutofillUrls, rawEmail, rawUsername, rawPassword, rawTotp, rawNote, rawVault].every((value) => value.trim() === '')) {
      skipped += 1;
      errors.push(makeIssue('error', 'empty_row', '空记录，已跳过', row));
      continue;
    }

    // Merge url and Proton's autofillUrls JSON (multi-URL entries may keep extra URLs only in the latter).
    const urls = Array.from(new Set([...splitUrlList(rawUrl), ...parseAutofillUrls(rawAutofillUrls)]));
    // Proton stores identity split across username and email; username wins, email is the fallback.
    const username = rawUsername.trim() || rawEmail.trim();
    const parsedTotp = parseProtonTotpField(rawTotp, row);
    if (parsedTotp.warning) warnings.push(parsedTotp.warning);
    warnings.push(...invalidUrlWarnings(urls, row));

    const item: ParsedProviderItem = {
      title: fallbackTitle(rawName, urls, username),
      urls,
      username,
      password: rawPassword,
      source: {
        provider: 'proton',
        batchId: context.batchId,
        row: row.row,
        importedAt: context.importedAt,
      },
    };
    if (parsedTotp.totp) item.totp = parsedTotp.totp;
    const notes = optionalText(rawNote);
    if (notes !== undefined) item.notes = notes;
    const vault = optionalTrimmed(rawVault);
    if (vault !== undefined) item.vault = vault;
    items.push(item);
  }

  return { items, warnings, errors, skipped };
}

export const protonProvider: ImportProvider = {
  id: 'proton',
  displayName: 'Proton Pass',
  version: '2',
  description: 'Proton Pass CSV export (including type,name,url,autofillUrls,email,username,password,note,totp,createTime,modifyTime,vault and older name,url,username,password,totp,note,vault layouts).',
  fixture: 'fixtures/proton-export-sample.csv',
  fields: [
    { field: 'title', columns: ['name'], required: true, description: 'Item name' },
    { field: 'urls', columns: ['url', 'autofillUrls'], required: false, description: 'URL column plus URLs recovered from the autofillUrls JSON column' },
    { field: 'username', columns: ['username', 'email'], required: true, description: 'Username, falling back to email when username is empty' },
    { field: 'password', columns: ['password'], required: true, description: 'Password' },
    { field: 'totp', columns: ['totp'], required: false, description: 'otpauth:// URI or raw Base32 secret' },
    { field: 'notes', columns: ['note'], required: false, description: 'Free-form note' },
    { field: 'vault', columns: ['vault'], required: false, description: 'Vault name' },
  ],
  detect,
  parse,
};
