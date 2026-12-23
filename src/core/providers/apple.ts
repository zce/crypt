import type { CsvRecord } from '../csv';
import type { ImportIssue } from '../model';
import {
  fallbackTitle,
  findColumn,
  invalidUrlWarnings,
  makeIssue,
  missingColumnsError,
  optionalText,
  parseOtpAuthField,
  readColumn,
} from './helpers';
import type { ImportProvider, ParsedProviderItem, ProviderContext, ProviderParseResult } from './types';

const FIELD_COLUMNS = {
  title: ['title'],
  url: ['url'],
  username: ['username'],
  password: ['password'],
  notes: ['notes'],
  otpauth: ['otpauth'],
} as const;

const REQUIRED_HEADERS: readonly (keyof typeof FIELD_COLUMNS)[] = ['title', 'url', 'username', 'password', 'notes', 'otpauth'];

function resolveColumns(headers: string[]): Record<keyof typeof FIELD_COLUMNS, string | undefined> {
  return {
    title: findColumn(headers, [...FIELD_COLUMNS.title]),
    url: findColumn(headers, [...FIELD_COLUMNS.url]),
    username: findColumn(headers, [...FIELD_COLUMNS.username]),
    password: findColumn(headers, [...FIELD_COLUMNS.password]),
    notes: findColumn(headers, [...FIELD_COLUMNS.notes]),
    otpauth: findColumn(headers, [...FIELD_COLUMNS.otpauth]),
  };
}

function detect(headers: string[], sampleRows: string[][]): number {
  const normalized = headers.map((header) => header.trim().toLowerCase());
  if (!REQUIRED_HEADERS.every((header) => normalized.includes(header))) return 0;
  let confidence = 0.95;
  const otpauthIndex = normalized.indexOf('otpauth');
  const urlIndex = normalized.indexOf('url');
  const looksLikeApple = sampleRows.some((cells) => {
    const otp = (cells[otpauthIndex] ?? '').trim().toLowerCase();
    const url = (cells[urlIndex] ?? '').trim().toLowerCase();
    return otp.startsWith('otpauth://') || url.startsWith('http://') || url.startsWith('https://') || otp === '';
  });
  if (looksLikeApple) confidence = 1;
  return confidence;
}

function parse(rows: CsvRecord[], context: ProviderContext): ProviderParseResult {
  const items: ParsedProviderItem[] = [];
  const warnings: ImportIssue[] = [];
  const errors: ImportIssue[] = [];
  const columns = resolveColumns(context.headers);
  const missing = REQUIRED_HEADERS.filter((header) => !columns[header]);
  if (missing.length > 0) {
    errors.push(missingColumnsError(missing, rows.length));
    return { items, warnings, errors, skipped: rows.length };
  }

  let skipped = 0;
  for (const row of rows) {
    const rawTitle = readColumn(row, columns.title);
    const rawUrl = readColumn(row, columns.url);
    const rawUsername = readColumn(row, columns.username);
    const rawPassword = readColumn(row, columns.password);
    const rawNotes = readColumn(row, columns.notes);
    const rawOtpAuth = readColumn(row, columns.otpauth);

    if ([rawTitle, rawUrl, rawUsername, rawPassword, rawNotes, rawOtpAuth].every((value) => value.trim() === '')) {
      skipped += 1;
      errors.push(makeIssue('error', 'empty_row', '空记录，已跳过', row));
      continue;
    }

    const urls = rawUrl.trim() ? [rawUrl.trim()] : [];
    const username = rawUsername.trim();
    const parsedOtp = parseOtpAuthField(rawOtpAuth, row);
    if (parsedOtp.warning) warnings.push(parsedOtp.warning);
    warnings.push(...invalidUrlWarnings(urls, row));

    const item: ParsedProviderItem = {
      title: fallbackTitle(rawTitle, urls, username),
      urls,
      username,
      password: rawPassword,
      source: {
        provider: 'apple',
        batchId: context.batchId,
        row: row.row,
        importedAt: context.importedAt,
      },
    };
    if (parsedOtp.totp) item.totp = parsedOtp.totp;
    const notes = optionalText(rawNotes);
    if (notes !== undefined) item.notes = notes;
    items.push(item);
  }

  return { items, warnings, errors, skipped };
}

export const appleProvider: ImportProvider = {
  id: 'apple',
  displayName: 'Apple Passwords',
  version: '1',
  description: 'Apple Passwords CSV export (Title, URL, Username, Password, Notes, OTPAuth).',
  fixture: 'fixtures/apple-sample.csv',
  fields: [
    { field: 'title', columns: ['Title'], required: true, description: 'Item title' },
    { field: 'urls', columns: ['URL'], required: true, description: 'Login URL (may be empty)' },
    { field: 'username', columns: ['Username'], required: true, description: 'Account name' },
    { field: 'password', columns: ['Password'], required: true, description: 'Password' },
    { field: 'notes', columns: ['Notes'], required: true, description: 'Free-form notes' },
    { field: 'totp', columns: ['OTPAuth'], required: true, description: 'otpauth://totp/... URI (may be empty)' },
  ],
  detect,
  parse,
};
