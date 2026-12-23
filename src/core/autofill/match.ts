import { parseUrl } from '../domain';
import type { ParsedUrlInfo } from '../domain';
import type { VaultItem } from '../model';

export interface AutofillMatch {
  id: string;
  title: string;
  username: string;
  password: string;
  hasTotp: boolean;
  /** 3 = exact host, 2 = page host is a subdomain of a saved host. */
  score: number;
}

/**
 * Silent autofill uses stricter host matching than import identity:
 * - exact hostname match (score 3), or
 * - the page hostname is a subdomain of a saved host (score 2), so a saved
 *   example.com covers login.example.com.
 * A saved mail.example.com does NOT cover example.com or another subdomain
 * (forum.example.com); this avoids filling a credential into a different
 * service that merely shares the registrable domain.
 */
function hostMatchStrength(item: Pick<VaultItem, 'hosts'>, page: Pick<ParsedUrlInfo, 'host'>): number {
  let best = 0;
  for (const host of item.hosts) {
    if (host === page.host) return 3;
    if (!host.startsWith('[') && !page.host.startsWith('[') && page.host.endsWith('.' + host)) best = Math.max(best, 2);
  }
  return best;
}

/**
 * Finds credentials whose hosts match the frame URL sent by a content script.
 * TOTP secrets, notes and other vault fields are intentionally not returned.
 */
export function findAutofillMatches(items: VaultItem[], pageUrl: string): AutofillMatch[] {
  const parsed = parseUrl(pageUrl);
  if (!parsed) return [];
  const matched: AutofillMatch[] = [];
  for (const item of items) {
    const score = hostMatchStrength(item, parsed);
    if (score <= 0) continue;
    matched.push({
      id: item.id,
      title: item.title,
      username: item.username,
      password: item.password,
      hasTotp: Boolean(item.totp),
      score,
    });
  }
  matched.sort(
    (a, b) =>
      b.score - a.score ||
      a.title.localeCompare(b.title, 'zh-Hans-CN', { sensitivity: 'base' }) ||
      a.id.localeCompare(b.id),
  );
  return matched;
}
