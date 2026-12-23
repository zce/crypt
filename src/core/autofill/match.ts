import { accountCoversHost, accountHosts } from '../schema';
import type { Account } from '../schema';
import { parseUrl } from '../domain';

interface ScoredAccount {
  account: Account;
  specificity: number;
  exact: boolean;
}

/**
 * Returns accounts whose saved URL hosts cover the page URL host.
 * Semantics: a saved host covers itself and its subdomains; IPs match exactly;
 * public suffixes never match; cross-domain secondary URLs participate.
 * Ordering: exact host match first, then longest matched host, then title/id.
 */
export function findAutofillMatches(accounts: readonly Account[], pageUrl: string): Account[] {
  const page = parseUrl(pageUrl);
  if (!page) return [];
  const scored: ScoredAccount[] = [];
  for (const account of accounts) {
    if (!accountCoversHost(account, page.host)) continue;
    let specificity = 0;
    let exact = false;
    for (const scope of accountHosts(account)) {
      if (scope === page.host) {
        exact = true;
        specificity = Math.max(specificity, scope.length);
      } else if (page.host.endsWith('.' + scope)) {
        specificity = Math.max(specificity, scope.length);
      }
    }
    scored.push({ account, specificity, exact });
  }
  scored.sort((a, b) => {
    if (a.exact !== b.exact) return a.exact ? -1 : 1;
    if (a.specificity !== b.specificity) return b.specificity - a.specificity;
    const title = a.account.title.localeCompare(b.account.title, 'en', { sensitivity: 'base' });
    if (title !== 0) return title;
    return a.account.id.localeCompare(b.account.id);
  });
  return scored.map((entry) => entry.account);
}
