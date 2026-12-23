import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { findAutofillMatches } from '../src/core/autofill/match';
import { buildImportPreview } from '../src/core/import/preview';
import { getProvider } from '../src/core/providers';
import { applyImportToPayload, createEmptyPayload } from '../src/core/vault';
import type { VaultItem } from '../src/core/model';

function fixture(name: string): string {
  return readFileSync(new URL('../fixtures/' + name, import.meta.url), 'utf8');
}

function buildItems(): VaultItem[] {
  const apple = getProvider('apple')!;
  const proton = getProvider('proton')!;
  const first = buildImportPreview({ text: fixture('apple-sample.csv'), fileName: 'apple.csv', provider: apple, existingItems: [], batchId: 'a', importedAt: '2026-01-01T00:00:00.000Z' });
  const payload = applyImportToPayload(createEmptyPayload('2026-01-01T00:00:00.000Z'), first, '2026-01-01T00:00:00.000Z');
  const second = buildImportPreview({ text: fixture('proton-sample.csv'), fileName: 'proton.csv', provider: proton, existingItems: payload.items, batchId: 'p', importedAt: '2026-01-02T00:00:00.000Z' });
  return second.items!;
}

describe('silent autofill matching', () => {
  const items = buildItems();

  it('returns only non-secret autofill fields for an exact host match', () => {
    const matches = findAutofillMatches(items, 'https://mail.example.com/login?next=/inbox');
    expect(matches.map((match) => match.title)).toEqual(['Example Mail']);
    expect(matches[0]).toMatchObject({
      username: 'alice@example.com',
      password: 'synthetic-apple-mail-1',
      hasTotp: true,
      score: 3,
    });
    expect(matches[0]).not.toHaveProperty('totp');
    expect(matches[0]).not.toHaveProperty('notes');
    expect(JSON.stringify(matches)).not.toContain('JBSWY3DPEHPK3PXP');
  });

  it('matches any host of a merged multi-URL item and subdomains of a saved host', () => {
    expect(findAutofillMatches(items, 'https://login.mail.example.com/signin').map((m) => [m.title, m.score])).toEqual([['Example Mail', 2]]);
    const forum = findAutofillMatches(items, 'https://www.example.community/welcome');
    expect(forum.map((m) => m.title)).toEqual(['Example Forum']);
    expect(forum[0]).toMatchObject({ score: 3, hasTotp: false });
    expect(findAutofillMatches(items, 'https://forum.example.org/login').map((m) => m.title)).toEqual(['Example Forum']);
    expect(findAutofillMatches(items, 'https://mail.example.com/login')[0]!.score).toBe(3);
  });

  it('returns both sides of a stored conflict in deterministic order', () => {
    const matches = findAutofillMatches(items, 'https://shop.example.co.uk/account');
    expect(matches.map((m) => m.title)).toEqual(['Example Shop', 'Example Shop (Proton)']);
    expect(matches.map((m) => m.score)).toEqual([3, 3]);
    expect(matches.map((m) => m.password)).toEqual(['synthetic-shop-pass,with "quotes"', 'synthetic-proton-shop-2']);
    expect(matches.every((m) => m.hasTotp)).toBe(true);
  });

  it('respects PSL boundaries for private suffixes such as github.io', () => {
    expect(findAutofillMatches(items, 'https://alice.github.io/login').map((m) => m.title)).toEqual(['GitHub Pages Site']);
    expect(findAutofillMatches(items, 'https://sub.alice.github.io/login').map((m) => m.title)).toEqual(['GitHub Pages Site']);
    expect(findAutofillMatches(items, 'https://bob.github.io/login')).toEqual([]);
    expect(findAutofillMatches(items, 'https://github.io/login')).toEqual([]);
  });

  it('never matches items without hosts, unsupported schemes, unrelated sites or looser sibling/parent domains', () => {
    expect(findAutofillMatches(items, 'https://intranet.other.example/')).toEqual([]);
    // Saved mail.example.com must not auto-fill on the apex or on a sibling subdomain.
    expect(findAutofillMatches(items, 'https://example.com/login')).toEqual([]);
    expect(findAutofillMatches(items, 'https://forum.example.com/login')).toEqual([]);
    expect(findAutofillMatches(items, 'https://shop.example.co.uk.attacker.test/')).toEqual([]);
    expect(findAutofillMatches(items, 'chrome://settings')).toEqual([]);
    expect(findAutofillMatches(items, 'about:blank')).toEqual([]);
    expect(findAutofillMatches(items, 'https://unrelated.example/')).toEqual([]);
  });

  it('matches exact IP/localhost hosts without a registrable domain', () => {
    const localItem: VaultItem = {
      id: 'router',
      title: 'Router',
      urls: ['http://192.168.1.1/login'],
      hosts: ['192.168.1.1'],
      registrableDomains: [],
      username: 'admin',
      password: 'pw',
      source: { provider: 'apple', batchId: 'b', row: 1, importedAt: '2026-01-01T00:00:00.000Z' },
      sources: [{ provider: 'apple', batchId: 'b', row: 1, importedAt: '2026-01-01T00:00:00.000Z' }],
    };
    expect(findAutofillMatches([localItem], 'http://192.168.1.1/login')).toEqual([
      { id: 'router', title: 'Router', username: 'admin', password: 'pw', hasTotp: false, score: 3 },
    ]);
    expect(findAutofillMatches([localItem], 'http://192.168.1.2/login')).toEqual([]);
  });

  it('prefers exact-host matches over parent-domain matches', () => {
    const base = { urls: [], registrableDomains: ['example.com'], password: 'pw', sources: [] as VaultItem['sources'], source: { provider: 'apple', batchId: 'b', row: 1, importedAt: '2026-01-01T00:00:00.000Z' } };
    const broad: VaultItem = { ...base, id: 'broad', title: 'Broad', hosts: ['example.com'], username: 'a' };
    const exact: VaultItem = { ...base, id: 'exact', title: 'Exact', hosts: ['login.example.com'], username: 'b' };
    expect(findAutofillMatches([broad, exact], 'https://login.example.com/').map((m) => [m.title, m.score])).toEqual([
      ['Exact', 3],
      ['Broad', 2],
    ]);
    expect(findAutofillMatches([exact], 'https://example.com/')).toEqual([]);
  });
});
