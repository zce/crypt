import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { encodeCsvField, parseCsv } from '../src/core/csv';
import {
  applyImportToPayload,
  createEmptyPayload,
} from '../src/core/vault';
import { buildImportPreview } from '../src/core/import/preview';
import type { ImportPreview } from '../src/core/import/preview';
import { getProvider, type ImportProvider } from '../src/core/providers';
import {
  conflictingItemIds,
  findConflictGroups,
  identityKeyForItem,
  normalizeUsernameForIdentity,
} from '../src/core/model';
import type { VaultPayload } from '../src/core/model';

const APPLE = getProvider('apple')!;
const PROTON = getProvider('proton')!;
const T0 = '2026-02-01T00:00:00.000Z';
const T1 = '2026-02-02T00:00:00.000Z';
const T2 = '2026-02-03T00:00:00.000Z';

function fixture(name: string): string {
  return readFileSync(new URL('../fixtures/' + name, import.meta.url), 'utf8');
}

const APPLE_CSV = fixture('apple-sample.csv');
const PROTON_CSV = fixture('proton-sample.csv');

function makePreview(
  provider: ImportProvider,
  text: string,
  existingItems: VaultPayload['items'],
  options: { batchId: string; importedAt: string; fileName?: string },
): ImportPreview {
  return buildImportPreview({
    text,
    fileName: options.fileName ?? 'fixture.csv',
    provider,
    existingItems,
    batchId: options.batchId,
    importedAt: options.importedAt,
  });
}

function reencodeWithout(text: string, titlesToRemove: string[]): string {
  const table = parseCsv(text);
  const header = table.rawHeaders.map(encodeCsvField).join(',');
  const rows = table.records
    .filter((record) => !titlesToRemove.includes(record.values.title ?? ''))
    .map((record) => record.cells.map(encodeCsvField).join(','));
  return [header, ...rows].join('\n') + '\n';
}

function providersOf(item: { sources: Array<{ provider: string }> }): string[] {
  return item.sources.map((source) => source.provider);
}

describe('import preview: Apple snapshot, dedupe and deletion propagation', () => {
  it('imports the Apple fixture into an empty vault with canonical fields and no plaintext leaks in the plan envelope', () => {
    const preview = makePreview(APPLE, APPLE_CSV, [], { batchId: 'apple-1', importedAt: T0, fileName: 'apple-sample.csv' });
    expect(preview.canCommit).toBe(true);
    expect(preview.providerId).toBe('apple');
    expect(preview.stats).toMatchObject({ parsed: 5, added: 5, updated: 0, deleted: 0, merged: 0, conflicts: 0, skipped: 0, warnings: 0 });
    expect(preview.issues).toEqual([]);
    expect(preview.items).toHaveLength(5);
    expect(preview.conflicts).toEqual([]);

    const items = preview.items!;
    const shop = items.find((item) => item.title === 'Example Shop')!;
    expect(shop.hosts).toEqual(['shop.example.co.uk']);
    expect(shop.registrableDomains).toEqual(['example.co.uk']);
    expect(shop.urls).toEqual(['https://shop.example.co.uk/account']);
    expect(shop.password).toBe('synthetic-shop-pass,with "quotes"');
    expect(shop.totp).toMatchObject({ algorithm: 'SHA256', digits: 8, period: 60, issuer: 'Example Shop' });
    expect(shop.source).toMatchObject({ provider: 'apple', batchId: 'apple-1', row: 2, importedAt: T0 });
    expect(providersOf(shop)).toEqual(['apple']);

    const forum = items.find((item) => item.title === 'Example Forum')!;
    expect(normalizeUsernameForIdentity(forum.username)).toBe('alice@example.com');
    expect(identityKeyForItem(forum)).toBe('example.org\u0000alice@example.com');

    const intranet = items.find((item) => item.title === 'Intranet Legacy')!;
    expect(intranet).toMatchObject({ urls: [], hosts: [], registrableDomains: [], username: 'alice-local' });
    expect(identityKeyForItem(intranet)).toBeNull();
    expect(intranet.notes).toBe('No URL on purpose; still searchable.\nSecond line.');

    const pages = items.find((item) => item.title === 'GitHub Pages Site')!;
    expect(pages.registrableDomains).toEqual(['alice.github.io']);

    const payload = applyImportToPayload(createEmptyPayload(T0), preview, T0);
    expect(payload.lastImport).toMatchObject({ provider: 'apple', providerName: 'Apple Passwords', fileName: 'apple-sample.csv', batchId: 'apple-1' });
    expect(payload.lastImport!.stats.added).toBe(5);
    expect(payload.importHistory).toHaveLength(1);
    expect(conflictingItemIds(payload.items).size).toBe(0);
  });

  it('re-importing the same Apple CSV is idempotent: no duplicate items and all rows merged', () => {
    const firstPreview = makePreview(APPLE, APPLE_CSV, [], { batchId: 'apple-1', importedAt: T0 });
    const first = applyImportToPayload(createEmptyPayload(T0), firstPreview, T0);
    const secondPreview = makePreview(APPLE, APPLE_CSV, first.items, { batchId: 'apple-2', importedAt: T1 });
    expect(secondPreview.canCommit).toBe(true);
    expect(secondPreview.stats).toMatchObject({ parsed: 5, added: 0, updated: 0, deleted: 0, merged: 5, conflicts: 0, skipped: 0, warnings: 0 });
    expect(secondPreview.items).toHaveLength(5);
    expect(secondPreview.items!.map((item) => item.id).sort()).toEqual(first.items.map((item) => item.id).sort());
    for (const newItem of secondPreview.items!) {
      const oldItem = first.items.find((item) => item.id === newItem.id)!;
      expect(newItem.password).toBe(oldItem.password);
      expect(newItem.totp).toEqual(oldItem.totp);
      expect(newItem.urls).toEqual(oldItem.urls);
      expect(newItem.notes).toBe(oldItem.notes);
      expect(newItem.source).toMatchObject({ provider: 'apple', batchId: 'apple-2', importedAt: T1 });
      expect(providersOf(newItem)).toEqual(['apple']);
    }
    // Re-importing a third time still yields five items.
    const second = applyImportToPayload(first, secondPreview, T1);
    const thirdPreview = makePreview(APPLE, APPLE_CSV, second.items, { batchId: 'apple-3', importedAt: T2 });
    expect(thirdPreview.stats).toMatchObject({ added: 0, updated: 0, deleted: 0, merged: 5 });
    expect(thirdPreview.items).toHaveLength(5);
  });

  it('updates an existing item in place when its password changes for the same provider', () => {
    const first = applyImportToPayload(
      createEmptyPayload(T0),
      makePreview(APPLE, APPLE_CSV, [], { batchId: 'apple-1', importedAt: T0 }),
      T0,
    );
    const changed = APPLE_CSV.replace('synthetic-forum-pass', 'synthetic-forum-pass-v2');
    const preview = makePreview(APPLE, changed, first.items, { batchId: 'apple-2', importedAt: T1 });
    expect(preview.stats).toMatchObject({ parsed: 5, added: 0, updated: 1, deleted: 0, merged: 4, conflicts: 0 });
    expect(preview.updated).toHaveLength(1);
    expect(preview.updated[0]).toMatchObject({ title: 'Example Forum', changes: ['密码'] });
    const oldItem = first.items.find((item) => item.title === 'Example Forum')!;
    const newItem = preview.items!.find((item) => item.title === 'Example Forum')!;
    expect(newItem.id).toBe(oldItem.id);
    expect(newItem.password).toBe('synthetic-forum-pass-v2');
    expect(preview.conflicts).toEqual([]);
    expect(preview.items).toHaveLength(5);
  });

  it('propagates deletions from a re-imported snapshot', () => {
    const first = applyImportToPayload(
      createEmptyPayload(T0),
      makePreview(APPLE, APPLE_CSV, [], { batchId: 'apple-1', importedAt: T0 }),
      T0,
    );
    const withoutForum = reencodeWithout(APPLE_CSV, ['Example Forum']);
    const preview = makePreview(APPLE, withoutForum, first.items, { batchId: 'apple-2', importedAt: T1 });
    expect(preview.stats).toMatchObject({ parsed: 4, added: 0, updated: 0, deleted: 1, merged: 4, conflicts: 0 });
    expect(preview.deleted).toHaveLength(1);
    expect(preview.deleted[0]).toMatchObject({ title: 'Example Forum', username: 'Alice@Example.com', registrableDomain: 'example.org' });
    expect(preview.items).toHaveLength(4);
    expect(preview.items!.some((item) => item.title === 'Example Forum')).toBe(false);
  });
});

describe('import preview: Proton over Apple, merge/conflict/snapshot interplay', () => {
  function buildAppleThenProton() {
    const applePreview = makePreview(APPLE, APPLE_CSV, [], { batchId: 'apple-1', importedAt: T0 });
    const afterApple = applyImportToPayload(createEmptyPayload(T0), applePreview, T0);
    const protonPreview = makePreview(PROTON, PROTON_CSV, afterApple.items, { batchId: 'proton-1', importedAt: T1 });
    const afterProton = applyImportToPayload(afterApple, protonPreview, T1);
    return { applePreview, afterApple, protonPreview, afterProton };
  }

  it('merges identical cross-provider logins, keeps conflicting logins separate and folds batch duplicates', () => {
    const { applePreview, protonPreview, afterProton } = buildAppleThenProton();
    expect(protonPreview.canCommit).toBe(true);
    expect(protonPreview.stats).toMatchObject({
      parsed: 6,
      added: 2,
      updated: 3,
      deleted: 0,
      merged: 1,
      conflicts: 1,
      skipped: 0,
      warnings: 0,
    });
    expect(protonPreview.items).toHaveLength(7);
    expect(afterProton.items).toHaveLength(7);
    expect(protonPreview.added.map((detail) => detail.title).sort()).toEqual(['Example Bank', 'Example Shop (Proton)']);
    expect(protonPreview.updated.map((detail) => detail.title).sort()).toEqual([
      'Example Forum',
      'Example Mail',
      'GitHub Pages Site',
    ]);
    expect(protonPreview.updated.find((detail) => detail.title === 'Example Mail')?.changes).toEqual(['笔记', 'Vault']);
    expect(protonPreview.updated.find((detail) => detail.title === 'Example Forum')?.changes).toEqual(['网址', 'Vault']);
    expect(protonPreview.updated.find((detail) => detail.title === 'GitHub Pages Site')?.changes).toEqual(['Vault']);
    expect(protonPreview.deleted).toEqual([]);

    const items = protonPreview.items!;
    const mails = items.filter((item) => identityKeyForItem(item) === 'example.com\u0000alice@example.com');
    expect(mails).toHaveLength(1);
    const mail = mails[0]!;
    expect(providersOf(mail)).toEqual(['apple', 'proton']);
    expect(mail.source.provider).toBe('proton');
    expect(mail.title).toBe('Example Mail');
    expect(mail.urls).toEqual(['https://mail.example.com/login']);
    expect(mail.notes).toContain('Primary mail account.');
    expect(mail.notes).toContain('Same login as Apple.');
    expect(mail.vault).toBe('Personal');
    expect(mail.totp?.secret).toBe('JBSWY3DPEHPK3PXP');
    expect(mail.id).toBe(applePreview.items!.find((item) => item.title === 'Example Mail')!.id);

    const forum = items.find((item) => item.title === 'Example Forum')!;
    expect(forum.urls).toEqual(['https://forum.example.org/login', 'https://www.example.community/login']);
    expect(forum.hosts).toEqual(['forum.example.org', 'www.example.community']);
    expect(forum.registrableDomains).toEqual(['example.org', 'example.community']);
    expect(forum.username).toBe('Alice@Example.com');
    expect(providersOf(forum)).toEqual(['apple', 'proton']);
    expect(forum.vault).toBe('Personal');

    // Conflict: both the Apple and Proton logins survive untouched.
    const shopItems = items.filter((item) => item.registrableDomains[0] === 'example.co.uk');
    expect(shopItems).toHaveLength(2);
    const appleShop = shopItems.find((item) => item.title === 'Example Shop')!;
    const protonShop = shopItems.find((item) => item.title === 'Example Shop (Proton)')!;
    expect(appleShop.password).toBe('synthetic-shop-pass,with "quotes"');
    expect(appleShop.totp).toMatchObject({ algorithm: 'SHA256', digits: 8, period: 60 });
    expect(protonShop.password).toBe('synthetic-proton-shop-2');
    expect(protonShop.totp).toMatchObject({ algorithm: 'SHA1', digits: 6, period: 30, secret: 'JBSWY3DPEHPK3PXP' });
    expect(providersOf(appleShop)).toEqual(['apple']);
    expect(providersOf(protonShop)).toEqual(['proton']);
    expect(findConflictGroups(items)).toHaveLength(1);
    expect(conflictingItemIds(items)).toEqual(new Set([appleShop.id, protonShop.id]));

    expect(protonPreview.conflicts).toHaveLength(1);
    const group = protonPreview.conflicts[0]!;
    expect(group).toMatchObject({ registrableDomain: 'example.co.uk', username: 'alice@example.com' });
    expect(group.entries).toHaveLength(2);
    expect(group.entries.find((entry) => entry.title === 'Example Shop')).toMatchObject({ incoming: false, providers: ['apple'] });
    expect(group.entries.find((entry) => entry.title === 'Example Shop (Proton)')).toMatchObject({ incoming: true, providers: ['proton'] });

    // Proton's duplicate bank rows were folded within the batch.
    const banks = items.filter((item) => item.title.startsWith('Example Bank'));
    expect(banks).toHaveLength(1);
    expect(banks[0]).toMatchObject({ title: 'Example Bank', username: 'alice@example.com', vault: 'Finance' });
    expect(banks[0]!.totp?.secret).toBe('JBSWY3DPEHPK3PXP');
    expect(banks[0]!.source.row).toBe(4);
  });

  it('re-importing Apple over the merged/conflicting vault keeps one item per login and no duplicates', () => {
    const { applePreview, afterProton, protonPreview } = buildAppleThenProton();
    const preview = makePreview(APPLE, APPLE_CSV, afterProton.items, { batchId: 'apple-2', importedAt: T2 });
    expect(preview.canCommit).toBe(true);
    expect(preview.stats).toMatchObject({
      parsed: 5,
      added: 0,
      updated: 0,
      deleted: 0,
      merged: 5,
      conflicts: 1,
      skipped: 0,
      warnings: 0,
    });
    expect(preview.items).toHaveLength(7);

    // Only the shop identity conflicts; the incoming Apple row still does not overwrite Proton's.
    expect(preview.conflicts).toHaveLength(1);
    expect(preview.conflicts[0]!.entries).toHaveLength(2);
    expect(preview.conflicts[0]!.entries.find((entry) => entry.providers.includes('apple'))).toMatchObject({ incoming: true });
    expect(preview.conflicts[0]!.entries.find((entry) => entry.providers.includes('proton'))).toMatchObject({ incoming: false });

    const mail = preview.items!.find((item) => item.title === 'Example Mail')!;
    expect(providersOf(mail).sort()).toEqual(['apple', 'proton']);
    expect(mail.source.provider).toBe('apple');
    expect(mail.notes).toContain('Primary mail account.');
    expect(mail.notes).toContain('Same login as Apple.');
    expect(mail.vault).toBe('Personal');

    const forum = preview.items!.find((item) => item.title === 'Example Forum')!;
    expect(providersOf(forum).sort()).toEqual(['apple', 'proton']);
    expect(forum.urls).toHaveLength(2);
    expect(forum.vault).toBe('Personal');

    // Apple-side IDs survive both the conflict and the merge cycle.
    const appleIds = new Set(applePreview.items!.map((item) => item.id));
    for (const appleItem of applePreview.items!) {
      expect(preview.items!.some((item) => item.id === appleItem.id)).toBe(true);
    }
    expect(appleIds.size).toBe(5);
    const oldShopIds = afterProton.items.filter((item) => item.registrableDomains[0] === 'example.co.uk').map((item) => item.id);
    expect(new Set(preview.items!.filter((item) => item.registrableDomains[0] === 'example.co.uk').map((item) => item.id))).toEqual(new Set(oldShopIds));
    expect(protonPreview.items!.filter((item) => item.title === 'Example Shop (Proton)')).toHaveLength(1);
  });

  it('propagates Apple deletions while keeping items still supplied by Proton', () => {
    const { afterProton } = buildAppleThenProton();
    const withoutForumAndIntranet = reencodeWithout(APPLE_CSV, ['Example Forum', 'Intranet Legacy']);
    const preview = makePreview(APPLE, withoutForumAndIntranet, afterProton.items, { batchId: 'apple-2', importedAt: T2 });
    expect(preview.stats).toMatchObject({ parsed: 3, added: 0, updated: 0, deleted: 1, merged: 3, conflicts: 1 });
    expect(preview.deleted.map((detail) => detail.title)).toEqual(['Intranet Legacy']);
    expect(preview.items).toHaveLength(6);
    expect(preview.items!.some((item) => item.title === 'Intranet Legacy')).toBe(false);

    // The forum login was shared with Proton, so removing it from Apple only drops Apple's membership.
    const forum = preview.items!.find((item) => item.title === 'Example Forum')!;
    expect(providersOf(forum)).toEqual(['proton']);
    expect(forum.source.provider).toBe('proton');
    expect(forum.urls).toHaveLength(2);

    // Conflict remains after Apple's snapshot replacement: Apple's row was reused, Proton's untouched.
    expect(preview.conflicts).toHaveLength(1);
    const shops = preview.items!.filter((item) => item.registrableDomains[0] === 'example.co.uk');
    expect(shops).toHaveLength(2);
    expect(new Set(shops.map((item) => item.source.provider))).toEqual(new Set(['apple', 'proton']));
  });

  it('treats an absent TOTP and a present TOTP for the same identity/password as a conflict', () => {
    const appleCsv = 'Title,URL,Username,Password,Notes,OTPAUTH\nA,https://x.example.com/login,u,pass,,';
    const protonCsv = 'name,url,username,password,totp,note,vault\nA,https://x.example.com/login,u,pass,JBSWY3DPEHPK3PXP,,';
    const first = applyImportToPayload(createEmptyPayload(T0), makePreview(APPLE, appleCsv, [], { batchId: 'a', importedAt: T0 }), T0);
    const preview = makePreview(PROTON, protonCsv, first.items, { batchId: 'p', importedAt: T1 });
    expect(preview.stats).toMatchObject({ parsed: 1, added: 1, merged: 0, conflicts: 1, updated: 0, deleted: 0 });
    expect(preview.items).toHaveLength(2);
    expect(preview.conflicts).toHaveLength(1);
    expect(preview.conflicts[0]!.entries).toHaveLength(2);
    const original = preview.items!.find((item) => item.id === first.items[0]!.id)!;
    expect(original.totp).toBeUndefined();
    expect(providersOf(original)).toEqual(['apple']);
  });
});

describe('import preview: within-batch rules, domainless items and blocked files', () => {
  it('merges exact duplicates within one batch using normalized identity (trim + lowercase username)', () => {
    const csv = [
      'Title,URL,Username,Password,Notes,OTPAUTH',
      'Login,https://app.example.com/login, Alice@Example.com ,same-pass,first note,',
      'Login duplicate,https://app.example.com/signup,alice@example.com,same-pass,second note,',
    ].join('\n');
    const preview = makePreview(APPLE, csv, [], { batchId: 'b', importedAt: T0 });
    expect(preview.stats).toMatchObject({ parsed: 2, added: 1, updated: 0, deleted: 0, merged: 1, conflicts: 0 });
    expect(preview.items).toHaveLength(1);
    expect(preview.items![0]!.urls).toEqual(['https://app.example.com/login', 'https://app.example.com/signup']);
    expect(preview.items![0]!.username).toBe('Alice@Example.com');
    expect(preview.items![0]!.notes).toContain('first note');
    expect(preview.items![0]!.notes).toContain('second note');
  });

  it('keeps conflicting rows in the same batch separate and reports them in the preview', () => {
    const csv = [
      'Title,URL,Username,Password,Notes,OTPAUTH',
      'One,https://app.example.com/login,alice,pass-one,,',
      'One duplicate,https://app.example.com/other,Alice,pass-one,,',
      'Two,https://app.example.com/login,alice,pass-two,,',
    ].join('\n');
    const preview = makePreview(APPLE, csv, [], { batchId: 'b', importedAt: T0 });
    expect(preview.stats).toMatchObject({ parsed: 3, added: 2, updated: 0, deleted: 0, merged: 1, conflicts: 2 });
    expect(preview.batchConflictCount).toBe(2);
    expect(preview.items).toHaveLength(2);
    expect(preview.items!.map((item) => item.password).sort()).toEqual(['pass-one', 'pass-two']);
    expect(preview.conflicts).toHaveLength(1);
    expect(preview.conflicts[0]!.entries).toHaveLength(2);
    expect(preview.conflicts[0]!.entries.every((entry) => entry.incoming)).toBe(true);
  });

  it('retains no-URL items, keeps them out of site identity matching, and updates them in place on re-import', () => {
    const appleNoUrl = [
      'Title,URL,Username,Password,Notes,OTPAUTH',
      'Offline Note,,local-user,local-pass,"searchable note text",',
    ].join('\n');
    const protonNoUrl = [
      'name,url,username,password,totp,note,vault',
      'Offline Note,,local-user,local-pass,,,Personal',
    ].join('\n');
    const first = applyImportToPayload(createEmptyPayload(T0), makePreview(APPLE, appleNoUrl, [], { batchId: 'a', importedAt: T0 }), T0);
    expect(first.items[0]).toMatchObject({ hosts: [], registrableDomains: [] });
    expect(identityKeyForItem(first.items[0]!)).toBeNull();

    // A different provider's domainless item with the same title/username/secret does not merge.
    const crossProvider = makePreview(PROTON, protonNoUrl, first.items, { batchId: 'p1', importedAt: T1 });
    expect(crossProvider.stats).toMatchObject({ added: 1, merged: 0, conflicts: 0, deleted: 0 });
    expect(crossProvider.items).toHaveLength(2);
    expect(crossProvider.conflicts).toEqual([]);
    const afterCross = applyImportToPayload(first, crossProvider, T1);
    const protonItem = crossProvider.items!.find((item) => item.source.provider === 'proton')!;

    // Re-importing Proton keeps its domainless item in place.
    const protonAgain = makePreview(PROTON, protonNoUrl, afterCross.items, { batchId: 'p2', importedAt: T2 });
    expect(protonAgain.stats).toMatchObject({ parsed: 1, added: 0, updated: 0, deleted: 0, merged: 1 });
    expect(protonAgain.items).toHaveLength(2);
    expect(protonAgain.items!.find((item) => item.source.provider === 'proton')!.id).toBe(protonItem.id);
  });

  it('blocks malformed CSV, wrong-provider selections and empty files without proposing deletions', () => {
    const applePreview = makePreview(APPLE, APPLE_CSV, [], { batchId: 'apple-1', importedAt: T0 });
    const existing = applePreview.items!;

    const wrongProvider = makePreview(PROTON, APPLE_CSV, existing, { batchId: 'p', importedAt: T1 });
    expect(wrongProvider.canCommit).toBe(false);
    expect(wrongProvider.items).toBeNull();
    expect(wrongProvider.stats.added).toBe(0);
    expect(wrongProvider.stats.deleted).toBe(0);
    expect(wrongProvider.stats.skipped).toBe(5);
    expect(wrongProvider.issues.some((issue) => issue.code === 'missing_columns' && issue.level === 'error')).toBe(true);

    const malformed = 'Title,URL,Username,Password,Notes,OTPAUTH\nA,https://a.example.com,u,p,"unterminated,';
    const broken = makePreview(APPLE, malformed, existing, { batchId: 'b', importedAt: T1 });
    expect(broken.canCommit).toBe(false);
    expect(broken.items).toBeNull();
    expect(broken.stats.deleted).toBe(0);
    expect(broken.issues.some((issue) => issue.code === 'unterminated_quote' && issue.level === 'error')).toBe(true);

    const headersOnly = 'Title,URL,Username,Password,Notes,OTPAUTH\n';
    const empty = makePreview(APPLE, headersOnly, existing, { batchId: 'e', importedAt: T1 });
    expect(empty.canCommit).toBe(false);
    expect(empty.items).toBeNull();
    expect(empty.issues.some((issue) => issue.code === 'no_items' && issue.level === 'error')).toBe(true);
    expect(empty.stats.deleted).toBe(0);
  });

  it('keeps importing a row with an invalid TOTP as a warning and exposes issue details', () => {
    const csv = [
      'Title,URL,Username,Password,Notes,OTPAUTH',
      'Broken OTP,https://otp.example.com/login,alice,pass,,otpauth://hotp/Broken:alice?secret=JBSWY3DPEHPK3PXP&counter=1',
    ].join('\n');
    const preview = makePreview(APPLE, csv, [], { batchId: 'b', importedAt: T0 });
    expect(preview.canCommit).toBe(true);
    expect(preview.stats).toMatchObject({ parsed: 1, added: 1, warnings: 1, skipped: 0 });
    expect(preview.issues).toHaveLength(1);
    expect(preview.issues[0]).toMatchObject({ level: 'warning', code: 'invalid_totp', row: 1 });
    expect(preview.issues[0]!.message).not.toContain('JBSWY3DPEHPK3PXP');
    expect(preview.items![0]!.totp).toBeUndefined();
  });

  it('tracks last import and encrypted history payload fields after applying imports', () => {
    const applePreview = makePreview(APPLE, APPLE_CSV, [], { batchId: 'apple-1', importedAt: T0 });
    const first = applyImportToPayload(createEmptyPayload(T0), applePreview, T0);
    const protonPreview = makePreview(PROTON, PROTON_CSV, first.items, { batchId: 'proton-1', importedAt: T1 });
    const second = applyImportToPayload(first, protonPreview, T1);
    expect(second.lastImport).toMatchObject({ provider: 'proton', providerName: 'Proton Pass', batchId: 'proton-1', importedAt: T1 });
    expect(second.lastImport!.stats).toMatchObject({ added: 2, updated: 3, merged: 1, conflicts: 1, deleted: 0 });
    expect(second.importHistory.map((record) => record.provider)).toEqual(['apple', 'proton']);
    expect(second.updatedAt).toBe(T1);
    // Preview plaintext issues are summarized in the import record without credentials.
    expect(JSON.stringify(second.lastImport)).not.toContain('synthetic-');
  });
});
