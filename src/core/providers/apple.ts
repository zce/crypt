import { toOtpAuthUri } from '../totp';
import type { ImportedAccount, ProviderIssue, ProviderParseResult, VaultProvider } from './types';
import {
  csvNotes,
  fallbackTitle,
  findColumn,
  invalidUrlWarnings,
  issue,
  missingColumnsError,
  optionalText,
  parseCsvForProvider,
  parseOtpAuthWarning,
  readColumn,
  serializeCsv,
} from './shared';
import { normalizeAccountUrl } from '../schema';
import type { Vault } from '../schema';

const HEADERS = ['Title', 'URL', 'Username', 'Password', 'Notes', 'OTPAUTH'] as const;
const COLUMNS = {
  title: ['title'],
  url: ['url'],
  username: ['username'],
  password: ['password'],
  notes: ['notes'],
  otpauth: ['otpauth'],
} as const;
const REQUIRED = ['title', 'url', 'username', 'password', 'notes', 'otpauth'] as const;

function resolveColumns(headers: string[]): Record<keyof typeof COLUMNS, string | undefined> {
  return {
    title: findColumn(headers, [...COLUMNS.title]),
    url: findColumn(headers, [...COLUMNS.url]),
    username: findColumn(headers, [...COLUMNS.username]),
    password: findColumn(headers, [...COLUMNS.password]),
    notes: findColumn(headers, [...COLUMNS.notes]),
    otpauth: findColumn(headers, [...COLUMNS.otpauth]),
  };
}

function detect(input: string): number {
  const { table } = parseCsvForProvider(input);
  const headers = table.headers;
  if (!REQUIRED.every((header) => headers.includes(header))) return 0;
  return 0.95;
}

function parse(input: string): ProviderParseResult {
  const { table, errors: csvErrors, warnings: csvWarnings } = parseCsvForProvider(input);
  const errors: ProviderIssue[] = [...csvErrors];
  const warnings: ProviderIssue[] = [...csvWarnings];
  const accounts: ImportedAccount[] = [];
  if (table.headers.length === 0) {
    if (csvErrors.length === 0) errors.push(issue('error', 'empty_file', '文件为空。'));
    return { accounts, warnings, errors, skipped: 0, rowCount: table.rowCount };
  }
  const columns = resolveColumns(table.headers);
  const missing = REQUIRED.filter((header) => !columns[header]);
  if (missing.length > 0) {
    errors.push(missingColumnsError(missing, table.records.length));
    return { accounts, warnings, errors, skipped: table.records.length, rowCount: table.rowCount };
  }
  let skipped = 0;
  for (const row of table.records) {
    const rawTitle = readColumn(row, columns.title);
    const rawUrl = readColumn(row, columns.url);
    const rawUsername = readColumn(row, columns.username);
    const rawPassword = readColumn(row, columns.password);
    const rawNotes = readColumn(row, columns.notes);
    const rawOtpAuth = readColumn(row, columns.otpauth);
    if ([rawTitle, rawUrl, rawUsername, rawPassword, rawNotes, rawOtpAuth].every((value) => value.trim() === '')) {
      skipped += 1;
      continue;
    }
    const urls = rawUrl.trim() ? [normalizeAccountUrl(rawUrl)] : [];
    const username = rawUsername.trim();
    const parsedOtp = parseOtpAuthWarning(rawOtpAuth, row);
    if (parsedOtp.warning) warnings.push(parsedOtp.warning);
    warnings.push(...invalidUrlWarnings(urls, row));
    const account: ImportedAccount = {
      title: fallbackTitle(rawTitle, urls, username),
      username,
      password: rawPassword,
      urls,
    };
    if (parsedOtp.totp) account.totp = parsedOtp.totp;
    const notes = optionalText(rawNotes);
    if (notes !== undefined) account.notes = notes;
    accounts.push(account);
  }
  return { accounts, warnings, errors, skipped, rowCount: table.rowCount };
}

function serializeRows(vault: Vault, splitUrls: boolean): string {
  const rows: string[][] = [];
  for (const account of vault.accounts) {
    const otp = account.totp ? toOtpAuthUri(account.totp, account.username || account.title) : '';
    if (splitUrls && account.urls.length > 1) {
      for (const url of account.urls) {
        rows.push([account.title, url, account.username, account.password, account.notes ?? '', otp]);
      }
    } else {
      rows.push([
        account.title,
        account.urls[0] ?? '',
        account.username,
        account.password,
        splitUrls ? account.notes ?? '' : csvNotes(account.notes, account.urls),
        otp,
      ]);
    }
  }
  return serializeCsv(HEADERS, rows);
}

function serialize(vault: Vault): string {
  return serializeRows(vault, false);
}

/**
 * Split variant for testing multi-website imports: emits one row per URL with
 * Title/Username/Password/Notes/OTPAUTH repeated (notes are not augmented with
 * an Other URLs section). Accounts without URLs still emit one row with an
 * empty URL.
 */
export function serializeAppleCsvSplit(vault: Vault): string {
  return serializeRows(vault, true);
}

export const appleProvider: VaultProvider = {
  id: 'apple',
  displayName: 'Apple Passwords CSV',
  description: 'Apple Passwords 导出的 CSV（Title, URL, Username, Password, Notes, OTPAuth）。',
  kind: 'csv',
  accept: '.csv,text/csv',
  exportFileBase: 'crypt-apple-passwords',
  exportExtension: 'csv',
  importsTotp: true,
  importsTags: false,
  detect,
  parse,
  serialize,
};
