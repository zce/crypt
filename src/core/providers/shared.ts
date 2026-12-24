import { t } from '../i18n';
import { encodeCsvField, parseCsv } from '../csv';
import type { CsvRecord, CsvTable } from '../csv';
import { parseUrl } from '../domain';
import { parseOtpAuthUri, parseTotpValue, TotpError } from '../totp';
import type { ImportedAccount, ProviderIssue } from './types';

export function issue(level: 'warning' | 'error', code: string, message: string, row?: Pick<CsvRecord, 'row' | 'line'>): ProviderIssue {
  const result: ProviderIssue = { level, code, message };
  if (row) {
    result.row = row.row;
    result.line = row.line;
  }
  return result;
}

export function missingColumnsError(missing: string[], rowCount: number): ProviderIssue {
  return {
    level: 'error',
    code: 'missing_columns',
    message: t('core.provider.missing_columns', { columns: missing.join(t('list.separator')), rows: rowCount }),
  };
}

export function findColumn(headers: string[], aliases: string[]): string | undefined {
  for (const alias of aliases) {
    if (headers.includes(alias)) return alias;
  }
  return undefined;
}

export function readColumn(row: CsvRecord, column: string | undefined): string {
  if (!column) return '';
  return row.values[column] ?? '';
}

export function parseCsvForProvider(input: string): { table: CsvTable; errors: ProviderIssue[]; warnings: ProviderIssue[] } {
  const table = parseCsv(input);
  const errors: ProviderIssue[] = table.errors.map((entry) => ({
    level: 'error',
    code: entry.code,
    message: entry.message,
    line: entry.line,
  }));
  const warnings: ProviderIssue[] = table.warnings.map((entry) => ({
    level: 'warning',
    code: entry.code,
    message: entry.message,
    line: entry.line,
  }));
  return { table, errors, warnings };
}

export function fallbackTitle(rawTitle: string, urls: string[], username: string): string {
  const title = rawTitle.trim();
  if (title) return title;
  for (const url of urls) {
    const parsed = parseUrl(url);
    if (parsed) return parsed.host;
  }
  const user = username.trim();
  if (user) return user;
  return t('core.provider.untitled');
}

export function optionalText(value: string): string | undefined {
  return value.trim() === '' ? undefined : value;
}

export function invalidUrlWarnings(urls: string[], row: CsvRecord): ProviderIssue[] {
  const warnings: ProviderIssue[] = [];
  for (const url of urls) {
    if (!parseUrl(url)) {
      warnings.push(issue('warning', 'invalid_url', t('core.provider.invalid_url_warning'), row));
    }
  }
  return warnings;
}

export function parseOtpAuthWarning(raw: string, row: CsvRecord): { totp?: ImportedAccount['totp']; warning?: ProviderIssue } {
  const value = raw.trim();
  if (!value) return {};
  try {
    return { totp: parseOtpAuthUri(value) };
  } catch (error) {
    const reason = error instanceof TotpError ? error.message : t('common.invalidFormat');
    return { warning: issue('warning', 'invalid_totp', t('core.provider.invalid_otpauth', { reason }), row) };
  }
}

export function parseTotpValueWarning(raw: string, row: CsvRecord): { totp?: ImportedAccount['totp']; warning?: ProviderIssue } {
  const value = raw.trim();
  if (!value) return {};
  try {
    return { totp: parseTotpValue(value) };
  } catch (error) {
    const reason = error instanceof TotpError ? error.message : t('common.invalidFormat');
    return { warning: issue('warning', 'invalid_totp', t('core.provider.invalid_totp', { reason }), row) };
  }
}

/** Builds notes for CSV exports by appending extra URLs that single-URL formats cannot store. */
export function csvNotes(notes: string | undefined, urls: readonly string[]): string {
  let result = notes ?? '';
  const extra = urls.slice(1);
  if (extra.length > 0) {
    if (result) result += '\n\n';
    result += 'Other URLs:\n' + extra.join('\n');
  }
  return result;
}

/** Serializes a header row plus data rows with RFC 4180 quoting and CRLF endings. */
export function serializeCsv(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  const lines: string[] = [headers.map((header) => encodeCsvField(header)).join(',')];
  for (const row of rows) lines.push(row.map((value) => encodeCsvField(value)).join(','));
  return lines.join('\r\n') + '\r\n';
}
