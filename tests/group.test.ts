import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { groupItemsByDomain } from '../src/core/group';
import { buildImportPreview } from '../src/core/import/preview';
import { getProvider } from '../src/core/providers';
import type { VaultItem } from '../src/core/model';

function fixture(name: string): string {
  return readFileSync(new URL('../fixtures/' + name, import.meta.url), 'utf8');
}

function buildMergedItems(): VaultItem[] {
  const apple = getProvider('apple')!;
  const proton = getProvider('proton')!;
  const first = buildImportPreview({ text: fixture('apple-sample.csv'), fileName: 'apple.csv', provider: apple, existingItems: [], batchId: 'a', importedAt: '2026-01-01T00:00:00.000Z' });
  const second = buildImportPreview({ text: fixture('proton-sample.csv'), fileName: 'proton.csv', provider: proton, existingItems: first.items!, batchId: 'p', importedAt: '2026-01-02T00:00:00.000Z' });
  return second.items!;
}

describe('vault grouping by registrable domain', () => {
  it('groups multiple accounts under their registrable domain and puts domainless records last', () => {
    const groups = groupItemsByDomain(buildMergedItems());
    expect(groups.map((group) => [group.domain, group.items.map((item) => item.title)])).toEqual([
      ['alice.github.io', ['GitHub Pages Site']],
      ['example.co.uk', ['Example Shop', 'Example Shop (Proton)']],
      ['example.com', ['Example Mail']],
      ['example.net', ['Example Bank']],
      ['example.org', ['Example Forum']],
      [null, ['Intranet Legacy']],
    ]);
  });

  it('places accounts sharing a registrable domain together even when their subdomains differ', () => {
    const now = '2026-01-01T00:00:00.000Z';
    const source = { provider: 'apple', batchId: 'b', row: 1, importedAt: now };
    const make = (id: string, title: string, hosts: string[], registrable: string[]): VaultItem => ({
      id, title, urls: hosts.map((host) => 'https://' + host + '/login'), hosts, registrableDomains: registrable, username: id, password: 'pw', source, sources: [source],
    });
    const groups = groupItemsByDomain([
      make('b', 'Work Mail', ['mail.example.com'], ['example.com']),
      make('a', 'Personal Mail', ['accounts.example.com'], ['example.com']),
      make('c', 'No Site', [], []),
    ]);
    expect(groups).toEqual([
      { domain: 'example.com', items: [expect.objectContaining({ id: 'a' }), expect.objectContaining({ id: 'b' })] },
      { domain: null, items: [expect.objectContaining({ id: 'c' })] },
    ]);
  });

  it('returns no groups for an empty vault', () => {
    expect(groupItemsByDomain([])).toEqual([]);
  });
});
