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
  name: ['name'],
  url: ['url'],
  username: ['username'],
  password: ['password'],
  totp: ['totp'],
  note: ['note'],
  vault: ['vault'],
} as const;

type ProtonColumn = keyof typeof COLUMN_ALIASES;

function resolveColumns(headers: string[]): Record<ProtonColumn, string | undefined> {
  return {
    name: findColumn(headers, [...COLUMN_ALIASES.name]),
    url: findColumn(headers, [...COLUMN_ALIASES.url]),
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
  if (!columns.username) missing.push('username');
  if (!columns.password) missing.push('password');
  return missing;
}

function detect(headers: string[], sampleRows: string[][]): number {
  const normalized = headers.map((header) => header.trim().toLowerCase());
  const columns = resolveColumns(normalized);
  const missing = missingRequired(columns);
  if (missing.length > 0) return 0;
  // Apple's exact header set is handled by the Apple provider, not Proton.
  if (normalized.includes('otpauth') && normalized.includes('title')) return 0;

  const distinctive = [columns.url, columns.totp, columns.note, columns.vault].filter(Boolean).length;
  let confidence = 0.6;
  if (normalized.includes('name') && distinctive >= 2) confidence = 0.9;
  else if (normalized.includes('name') && distinctive === 1) confidence = 0.75;
  else if (distinctive >= 2) confidence = 0.65;
  if (sampleRows.some((cells) => cells.some((cell) => /^https?:\/\//i.test(cell.trim())))) {
    confidence = Math.min(1, confidence + 0.05);
  }
  return confidence;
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
    const rawName = readColumn(row, columns.name);
    const rawUrl = readColumn(row, columns.url);
    const rawUsername = readColumn(row, columns.username);
    const rawPassword = readColumn(row, columns.password);
    const rawTotp = readColumn(row, columns.totp);
    const rawNote = readColumn(row, columns.note);
    const rawVault = readColumn(row, columns.vault);

    if ([rawName, rawUrl, rawUsername, rawPassword, rawTotp, rawNote, rawVault].every((value) => value.trim() === '')) {
      skipped += 1;
      errors.push(makeIssue('error', 'empty_row', '空记录，已跳过', row));
      continue;
    }

    const urls = splitUrlList(rawUrl);
    const username = rawUsername.trim();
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
  version: '1',
  description: 'Proton Pass CSV export (name, url, username, password, totp, note, vault; column order may vary).',
  fixture: 'fixtures/proton-sample.csv',
  fields: [
    { field: 'title', columns: ['name'], required: true, description: 'Item name' },
    { field: 'urls', columns: ['url'], required: false, description: 'One or more URLs' },
    { field: 'username', columns: ['username'], required: true, description: 'Account name' },
    { field: 'password', columns: ['password'], required: true, description: 'Password' },
    { field: 'totp', columns: ['totp'], required: false, description: 'otpauth:// URI or raw Base32 secret' },
    { field: 'notes', columns: ['note'], required: false, description: 'Free-form note' },
    { field: 'vault', columns: ['vault'], required: false, description: 'Vault name' },
  ],
  detect,
  parse,
};
