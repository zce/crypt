import { matchHostStrength, parseUrl } from './domain';
import type { VaultItem } from './model';

export interface TabTarget {
  url: string;
  host: string;
  registrableDomain: string | null;
}

export interface RankedItems {
  tab: TabTarget | null;
  pinned: VaultItem[];
  rest: VaultItem[];
}

/** Searchable fields never include the password or TOTP secret. */
export function searchableText(item: VaultItem): string {
  return [
    item.title,
    item.username,
    item.urls.join(' '),
    item.hosts.join(' '),
    item.registrableDomains.join(' '),
    item.notes ?? '',
    item.vault ?? '',
    item.totp?.issuer ?? '',
    item.totp?.account ?? '',
  ]
    .join('\n')
    .toLowerCase();
}

/** Whitespace-separated tokens must all match (title, username, URLs, domains, notes, vault, TOTP labels). */
export function filterItems(items: VaultItem[], query: string): VaultItem[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [...items];
  return items.filter((item) => {
    const haystack = searchableText(item);
    return tokens.every((token) => haystack.includes(token));
  });
}

function byTitle(a: VaultItem, b: VaultItem): number {
  return a.title.localeCompare(b.title, 'zh-Hans-CN', { sensitivity: 'base' }) || a.id.localeCompare(b.id);
}

/** Splits items into current-tab matches (best host match first) and everything else. */
export function rankItemsForTab(items: VaultItem[], tabUrl: string | undefined | null): RankedItems {
  const parsed = tabUrl ? parseUrl(tabUrl) : null;
  if (!parsed || !tabUrl || !/^https?:/i.test(tabUrl)) {
    return { tab: null, pinned: [], rest: [...items].sort(byTitle) };
  }
  const tab: TabTarget = { url: tabUrl, host: parsed.host, registrableDomain: parsed.registrableDomain };
  const scored: Array<{ item: VaultItem; score: number }> = [];
  const rest: VaultItem[] = [];
  for (const item of items) {
    const score = matchHostStrength(item, parsed);
    if (score > 0) scored.push({ item, score });
    else rest.push(item);
  }
  scored.sort((a, b) => b.score - a.score || byTitle(a.item, b.item));
  rest.sort(byTitle);
  return { tab, pinned: scored.map((entry) => entry.item), rest };
}

/** Applies search first, then pins current-site matches at the top. */
export function buildVisibleItems(items: VaultItem[], query: string, tabUrl: string | undefined | null): RankedItems {
  return rankItemsForTab(filterItems(items, query), tabUrl);
}
