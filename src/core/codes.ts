import { accountHosts, primarySiteKey } from './schema';
import type { Account } from './schema';

export interface CodeUsageEntry {
  count: number;
  lastCopiedAt: number;
}

/** Local copy statistics keyed by account id; never exported or sent anywhere. */
export type CodeUsageMap = Record<string, CodeUsageEntry>;
export type CodeSortMode = 'frequent' | 'name';

export function incrementCodeUsage(usage: CodeUsageMap, accountId: string, now = Date.now()): CodeUsageMap {
  const previous = usage[accountId];
  return {
    ...usage,
    [accountId]: {
      count: Math.min((previous?.count ?? 0) + 1, 999_999),
      lastCopiedAt: Math.floor(now),
    },
  };
}

/** Live-code views include only accounts that actually have TOTP configured. */
export function countCodeAccounts(accounts: readonly Account[]): number {
  let count = 0;
  for (const account of accounts) {
    if (account.totp) count += 1;
  }
  return count;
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

function compareCodeAccounts(a: Account, b: Account, usage: CodeUsageMap): number {
  const aUsage = usage[a.id];
  const bUsage = usage[b.id];
  const countDiff = (bUsage?.count ?? 0) - (aUsage?.count ?? 0);
  if (countDiff !== 0) return countDiff;
  const recentDiff = (bUsage?.lastCopiedAt ?? 0) - (aUsage?.lastCopiedAt ?? 0);
  if (recentDiff !== 0) return recentDiff;
  return (
    a.title.localeCompare(b.title, 'en', { sensitivity: 'base' }) ||
    (a.totp?.issuer ?? '').localeCompare(b.totp?.issuer ?? '', 'en', { sensitivity: 'base' }) ||
    a.username.localeCompare(b.username, 'en', { sensitivity: 'base' }) ||
    a.id.localeCompare(b.id)
  );
}

function normalizeServiceLabel(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9\u4e00-\u9fff]/g, '');
}

/** True when the account title already identifies the issuer/site (e.g. github.com vs GitHub). */
export function titleConveysService(title: string, service: string): boolean {
  const serviceLabel = normalizeServiceLabel(service);
  if (!serviceLabel) return true;
  const titleLabel = normalizeServiceLabel(title);
  return titleLabel === serviceLabel || titleLabel.includes(serviceLabel);
}

/** All TOTP accounts matching the query, sorted by usage (default) or by name. */
export function selectCodeAccounts(
  accounts: readonly Account[],
  query: string,
  usage: CodeUsageMap = {},
  sort: CodeSortMode = 'frequent',
): Account[] {
  const activeUsage = sort === 'name' ? {} : usage;
  return accounts
    .filter((account) => Boolean(account.totp) && matchesCodeQuery(account, query))
    .sort((a, b) => compareCodeAccounts(a, b, activeUsage));
}
