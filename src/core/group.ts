import type { VaultItem } from './model';

export interface DomainGroup {
  /** Primary registrable domain (eTLD+1), or null for records without URLs/hosts. */
  domain: string | null;
  items: VaultItem[];
}

function byTitle(a: VaultItem, b: VaultItem): number {
  return a.title.localeCompare(b.title, 'zh-Hans-CN', { sensitivity: 'base' }) || a.id.localeCompare(b.id);
}

/**
 * Groups records by primary registrable domain so all accounts under the same
 * site appear together (e.g. example.co.uk -> personal + work logins).
 * Records without a registrable domain are grouped last under domain: null.
 */
export function groupItemsByDomain(items: VaultItem[]): DomainGroup[] {
  const groups = new Map<string | null, VaultItem[]>();
  for (const item of items) {
    const domain = item.registrableDomains[0] ?? null;
    const bucket = groups.get(domain);
    if (bucket) bucket.push(item);
    else groups.set(domain, [item]);
  }
  const result: DomainGroup[] = [];
  const domains = [...groups.keys()].filter((domain): domain is string => domain !== null).sort((a, b) => a.localeCompare(b, 'en'));
  for (const domain of domains) {
    result.push({ domain, items: groups.get(domain)!.slice().sort(byTitle) });
  }
  const withoutDomain = groups.get(null);
  if (withoutDomain) result.push({ domain: null, items: withoutDomain.slice().sort(byTitle) });
  return result;
}
