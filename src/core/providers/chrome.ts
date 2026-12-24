import { t } from '../i18n';
import { normalizeAccountUrl } from '../schema';
import type { Account, Vault } from '../schema';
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
  readColumn,
  serializeCsv,
} from './shared';

const HEADERS = ['name', 'url', 'username', 'password', 'note'] as const;
const REQUIRED = ['name', 'url', 'username', 'password'] as const;

function resolveColumns(headers: string[]) {
  return {
    name: findColumn(headers, ['name', 'title']),
    url: findColumn(headers, ['url', 'website']),
    username: findColumn(headers, ['username']),
    password: findColumn(headers, ['password']),
    note: findColumn(headers, ['note', 'notes']),
  };
}

function detect(input: string): number {
  const { table } = parseCsvForProvider(input);
  const headers = table.headers;
  if (!REQUIRED.every((header) => headers.includes(header))) return 0;
  // Apple's export uses title/notes/otpauth; Chrome uses name/url/username/password/note.
  if (headers.includes('otpauth')) return 0;
  return headers.includes('note') || headers.includes('notes') ? 1 : 0.85;
}

function parse(input: string): ProviderParseResult {
  const { table, errors: csvErrors, warnings: csvWarnings } = parseCsvForProvider(input);
  const errors: ProviderIssue[] = [...csvErrors];
  const warnings: ProviderIssue[] = [...csvWarnings];
  const accounts: ImportedAccount[] = [];
  if (table.headers.length === 0) {
    if (csvErrors.length === 0) errors.push(issue('error', 'empty_file', t('core.provider.empty_file')));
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
    const rawName = readColumn(row, columns.name);
    const rawUrl = readColumn(row, columns.url);
    const rawUsername = readColumn(row, columns.username);
    const rawPassword = readColumn(row, columns.password);
    const rawNote = readColumn(row, columns.note);
    if ([rawName, rawUrl, rawUsername, rawPassword, rawNote].every((value) => value.trim() === '')) {
      skipped += 1;
      continue;
    }
    const urls = rawUrl.trim() ? [normalizeAccountUrl(rawUrl)] : [];
    const username = rawUsername.trim();
    warnings.push(...invalidUrlWarnings(urls, row));
    const account: ImportedAccount = {
      title: fallbackTitle(rawName, urls, username),
      username,
      password: rawPassword,
      urls,
    };
    const notes = optionalText(rawNote);
    if (notes !== undefined) account.notes = notes;
    accounts.push(account);
  }
  return { accounts, warnings, errors, skipped, rowCount: table.rowCount };
}

function serialize(vault: Vault): string {
  const rows = vault.accounts.map((account: Account) => [
    account.title,
    account.urls[0] ?? '',
    account.username,
    account.password,
    csvNotes(account.notes, account.urls),
  ]);
  return serializeCsv(HEADERS, rows);
}

export const chromeProvider: VaultProvider = {
  id: 'chrome',
  get displayName() {
    return t('provider.chrome.name');
  },
  get description() {
    return t('provider.chrome.desc');
  },
  kind: 'csv',
  accept: '.csv,text/csv',
  exportFileBase: 'crypt-chrome-passwords',
  exportExtension: 'csv',
  importsTotp: false,
  importsTags: false,
  detect,
  parse,
  serialize,
};
