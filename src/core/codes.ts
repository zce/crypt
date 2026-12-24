import { accountHosts, primarySiteKey } from './schema';
import type { Account } from './schema';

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

function compareCodeAccounts(a: Account, b: Account): number {
  return (
    a.title.localeCompare(b.title, 'en', { sensitivity: 'base' }) ||
    (a.totp?.issuer ?? '').localeCompare(b.totp?.issuer ?? '', 'en', { sensitivity: 'base' }) ||
    a.username.localeCompare(b.username, 'en', { sensitivity: 'base' }) ||
    a.id.localeCompare(b.id)
  );
}

/** All TOTP accounts matching the search query, sorted by title/issuer/username. */
export function selectCodeAccounts(accounts: readonly Account[], query: string): Account[] {
  return accounts
    .filter((account) => Boolean(account.totp) && matchesCodeQuery(account, query))
    .sort(compareCodeAccounts);
}
