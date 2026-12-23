import type { CsvRecord } from '../csv';
import type { TotpConfig } from '../model';
import { parseUrl } from '../domain';
import { parseOtpAuthUri, parseTotpValue, TotpError } from '../totp';
import type { ImportIssue } from '../model';

/** Returns the first present header for any alias, or undefined. */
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

export function makeIssue(
  level: 'warning' | 'error',
  code: string,
  message: string,
  row?: Pick<CsvRecord, 'row' | 'line'>,
): ImportIssue {
  const issue: ImportIssue = { level, code, message };
  if (row) {
    issue.row = row.row;
    issue.line = row.line;
  }
  return issue;
}

export function missingColumnsError(missing: string[], rowCount: number): ImportIssue {
  return {
    level: 'error',
    code: 'missing_columns',
    message: '缺少必需列：' + missing.join('、') + '（已跳过 ' + rowCount + ' 行）',
  };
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
  return '未命名条目';
}

export function optionalText(value: string): string | undefined {
  return value.trim() === '' ? undefined : value;
}

export function optionalTrimmed(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** Parses an Apple-style OTPAuth field. Returns a safe warning on failure. */
export function parseOtpAuthField(raw: string, row: CsvRecord): { totp?: TotpConfig; warning?: ImportIssue } {
  const value = raw.trim();
  if (!value) return {};
  try {
    return { totp: parseOtpAuthUri(value) };
  } catch (error) {
    const reason = error instanceof TotpError ? error.message : '格式无效';
    return {
      warning: makeIssue('warning', 'invalid_totp', 'OTPAuth 无法解析：' + reason + '；该条目仍会导入，但不包含 TOTP', row),
    };
  }
}

/** Proton totp column accepts otpauth:// URIs and raw Base32 secrets. */
export function parseProtonTotpField(raw: string, row: CsvRecord): { totp?: TotpConfig; warning?: ImportIssue } {
  const value = raw.trim();
  if (!value) return {};
  try {
    return { totp: parseTotpValue(value) };
  } catch (error) {
    const reason = error instanceof TotpError ? error.message : '格式无效';
    return {
      warning: makeIssue('warning', 'invalid_totp', 'TOTP 无法解析：' + reason + '；该条目仍会导入，但不包含 TOTP', row),
    };
  }
}

/** Splits Proton's multi-URL field on whitespace, commas, semicolons and line breaks. */
export function splitUrlList(raw: string): string[] {
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const token of raw.split(/[\s,;]+/)) {
    const trimmed = token.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    urls.push(trimmed);
  }
  return urls;
}

export function invalidUrlWarnings(urls: string[], row: CsvRecord): ImportIssue[] {
  const warnings: ImportIssue[] = [];
  for (const url of urls) {
    if (!parseUrl(url)) {
      warnings.push(
        makeIssue('warning', 'invalid_url', 'URL 无法解析：该地址会原样保留，但不会参与站点匹配', row),
      );
    }
  }
  return warnings;
}
