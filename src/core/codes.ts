import { accountHosts, primarySiteKey } from './schema';
import type { Account } from './schema';

/** Smart views shown under the Codes section in the sidebar. */
export type CodePreset = 'all' | 'manual' | 'totpOnly' | 'nonStandard';

export type CodePeriodFilter = 'all' | '30' | '60' | 'custom';
export type CodeDigitsFilter = 'all' | '6' | '7' | '8';
export type CodeAlgorithmFilter = 'all' | 'SHA1' | 'SHA256' | 'SHA512';

export interface CodeFilters {
  preset: CodePreset;
  period: CodePeriodFilter;
  digits: CodeDigitsFilter;
  algorithm: CodeAlgorithmFilter;
  query: string;
}

export interface CodePresetCounts {
  all: number;
  manual: number;
  totpOnly: number;
  nonStandard: number;
}

export interface CodeTraitCounts {
  period: Record<CodePeriodFilter, number>;
  digits: Record<CodeDigitsFilter, number>;
  algorithm: Record<CodeAlgorithmFilter, number>;
}

/** True for a non-default TOTP setup (not 6 digits / 30 seconds / SHA1). */
export function isNonStandardTotp(account: Pick<Account, 'totp'>): boolean {
  const totp = account.totp;
  if (!totp) return false;
  return totp.digits !== 6 || totp.period !== 30 || totp.algorithm !== 'SHA1';
}

export function matchesCodePreset(account: Account, preset: CodePreset): boolean {
  if (!account.totp) return false;
  if (preset === 'all') return true;
  if (preset === 'manual') return primarySiteKey(account) === null;
  if (preset === 'totpOnly') return account.password === '';
  return isNonStandardTotp(account);
}

export function accountsForCodePreset(accounts: readonly Account[], preset: CodePreset): Account[] {
  return accounts.filter((account) => matchesCodePreset(account, preset));
}

export function codePresetCounts(accounts: readonly Account[]): CodePresetCounts {
  let all = 0;
  let manual = 0;
  let totpOnly = 0;
  let nonStandard = 0;
  for (const account of accounts) {
    if (!account.totp) continue;
    all += 1;
    if (matchesCodePreset(account, 'manual')) manual += 1;
    if (account.password === '') totpOnly += 1;
    if (isNonStandardTotp(account)) nonStandard += 1;
  }
  return { all, manual, totpOnly, nonStandard };
}

export function matchesCodePeriod(account: Account, period: CodePeriodFilter): boolean {
  if (period === 'all') return true;
  if (!account.totp) return false;
  if (period === '30') return account.totp.period === 30;
  if (period === '60') return account.totp.period === 60;
  return account.totp.period !== 30 && account.totp.period !== 60;
}

export function matchesCodeDigits(account: Account, digits: CodeDigitsFilter): boolean {
  if (digits === 'all') return true;
  return Boolean(account.totp) && account.totp!.digits === Number(digits);
}

export function matchesCodeAlgorithm(account: Account, algorithm: CodeAlgorithmFilter): boolean {
  if (algorithm === 'all') return true;
  return Boolean(account.totp) && account.totp!.algorithm === algorithm;
}

export function matchesCodeQuery(account: Account, query: string): boolean {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const totp = account.totp;
  const haystack = [
    account.title,
    account.username,
    totp?.issuer ?? '',
    totp?.account ?? '',
    account.urls.join(' '),
    accountHosts(account).join(' '),
    primarySiteKey(account) ?? '',
    account.notes ?? '',
    (account.tags ?? []).join(' '),
  ]
    .join('\n')
    .toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

function compareCodeAccounts(a: Account, b: Account): number {
  return (
    a.title.localeCompare(b.title, 'en', { sensitivity: 'base' }) ||
    (a.totp?.issuer ?? '').localeCompare(b.totp?.issuer ?? '', 'en', { sensitivity: 'base' }) ||
    a.username.localeCompare(b.username, 'en', { sensitivity: 'base' }) ||
    a.id.localeCompare(b.id)
  );
}

/** Applies preset, trait filters and search, then sorts by title/issuer/username. */
export function selectCodeAccounts(accounts: readonly Account[], filters: CodeFilters): Account[] {
  return accounts
    .filter(
      (account) =>
        matchesCodePreset(account, filters.preset) &&
        matchesCodePeriod(account, filters.period) &&
        matchesCodeDigits(account, filters.digits) &&
        matchesCodeAlgorithm(account, filters.algorithm) &&
        matchesCodeQuery(account, filters.query),
    )
    .sort(compareCodeAccounts);
}

/** Option counts for the in-view trait filters (over the already search-scoped base list). */
export function tallyCodeTraits(accounts: readonly Account[]): CodeTraitCounts {
  const counts: CodeTraitCounts = {
    period: { all: 0, '30': 0, '60': 0, custom: 0 },
    digits: { all: 0, '6': 0, '7': 0, '8': 0 },
    algorithm: { all: 0, SHA1: 0, SHA256: 0, SHA512: 0 },
  };
  for (const account of accounts) {
    const totp = account.totp;
    if (!totp) continue;
    counts.period.all += 1;
    if (totp.period === 30) counts.period['30'] += 1;
    else if (totp.period === 60) counts.period['60'] += 1;
    else counts.period.custom += 1;
    counts.digits.all += 1;
    if (totp.digits === 6) counts.digits['6'] += 1;
    else if (totp.digits === 7) counts.digits['7'] += 1;
    else if (totp.digits === 8) counts.digits['8'] += 1;
    counts.algorithm.all += 1;
    counts.algorithm[totp.algorithm] += 1;
  }
  return counts;
}
