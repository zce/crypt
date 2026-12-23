import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildVisibleItems, filterItems, rankItemsForTab, searchableText } from '../src/core/search';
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

describe('vault search', () => {
  const items = buildMergedItems();

  it('searches titles, usernames, URLs, hosts, registrable domains, notes, vault and TOTP labels', () => {
    expect(filterItems(items, 'intranet legacy').map((i) => i.title)).toEqual(['Intranet Legacy']);
    expect(filterItems(items, 'alice-local').map((i) => i.title)).toEqual(['Intranet Legacy']);
    expect(filterItems(items, 'example.community').map((i) => i.title)).toEqual(['Example Forum']);
    expect(filterItems(items, 'finance').map((i) => i.title)).toEqual(['Example Bank']);
    expect(filterItems(items, 'recovery codes').map((i) => i.title)).toEqual(['Example Mail']);
    expect(filterItems(items, 'alice mail').map((i) => i.title)).toEqual(['Example Mail']);
    expect(filterItems(items, 'github pages').map((i) => i.title)).toEqual(['GitHub Pages Site']);
    expect(filterItems(items, 'no-such-entry')).toEqual([]);
  });

  it('never exposes passwords or TOTP secrets to search', () => {
    for (const item of items) {
      expect(searchableText(item)).not.toContain(item.password);
      if (item.totp) expect(searchableText(item)).not.toContain(item.totp.secret);
    }
    expect(filterItems(items, 'synthetic-apple-mail-1')).toEqual([]);
    expect(filterItems(items, 'synthetic-forum-pass')).toEqual([]);
    expect(filterItems(items, 'JBSWY3DPEHPK3PXP')).toEqual([]);
    expect(filterItems(items, 'MFRGGZDFMZTWQ2LK')).toEqual([]);
  });

  it('returns all items for a blank query', () => {
    expect(filterItems(items, '   ')).toHaveLength(items.length);
  });
});

describe('current-tab ranking', () => {
  const items = buildMergedItems();

  it('pins exact-host matches above same-registrable-domain matches and keeps the rest sorted', () => {
    const ranked = rankItemsForTab(items, 'https://mail.example.com/login');
    expect(ranked.tab).toMatchObject({ host: 'mail.example.com', registrableDomain: 'example.com' });
    expect(ranked.pinned.map((i) => i.title)).toEqual(['Example Mail']);
    expect(ranked.rest).toHaveLength(items.length - 1);
    expect(ranked.rest.some((i) => i.title === 'Intranet Legacy')).toBe(true);
  });

  it('matches by registrable domain and by any host of a multi-URL item', () => {
    expect(rankItemsForTab(items, 'https://example.com/other').pinned.map((i) => i.title)).toEqual(['Example Mail']);
    expect(rankItemsForTab(items, 'https://www.example.community/welcome').pinned.map((i) => i.title)).toEqual(['Example Forum']);
    expect(rankItemsForTab(items, 'https://forum.example.org/').pinned.map((i) => i.title)).toEqual(['Example Forum']);
  });

  it('respects PSL boundaries and public suffixes (github.io)', () => {
    expect(rankItemsForTab(items, 'https://bob.github.io/login').pinned).toEqual([]);
    expect(rankItemsForTab(items, 'https://github.io/login').pinned).toEqual([]);
    expect(rankItemsForTab(items, 'https://sub.alice.github.io/login').pinned.map((i) => i.title)).toEqual(['GitHub Pages Site']);
    expect(rankItemsForTab(items, 'https://alice.github.io/login').pinned.map((i) => i.title)).toEqual(['GitHub Pages Site']);
  });

  it('never pins items without URLs and ignores non-http tabs', () => {
    const rankedNoUrl = rankItemsForTab(items, 'https://intranet.example.com/');
    expect(rankedNoUrl.pinned.some((i) => i.title === 'Intranet Legacy')).toBe(false);
    expect(rankItemsForTab(items, 'chrome://settings').pinned).toEqual([]);
    expect(rankItemsForTab(items, undefined).pinned).toEqual([]);
    expect(rankItemsForTab(items, 'chrome://extensions').rest).toHaveLength(items.length);
  });

  it('applies search before pinning matches to the active site', () => {
    const filtered = buildVisibleItems(items, 'bank', 'https://mail.example.com/login');
    expect(filtered.pinned).toEqual([]);
    expect(filtered.rest.map((i) => i.title)).toEqual(['Example Bank']);
    const mail = buildVisibleItems(items, 'mail', 'https://mail.example.com/login');
    expect(mail.pinned.map((i) => i.title)).toEqual(['Example Mail']);
  });
});
