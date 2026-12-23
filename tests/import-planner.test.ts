import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildImportPreview } from '../src/core/import/planner';
import { appleProvider } from '../src/core/providers/apple';
import { chromeProvider } from '../src/core/providers/chrome';
import { cryptProvider } from '../src/core/providers/crypt';
import { createEmptyVault, validateVault } from '../src/core/schema';
import type { Vault } from '../src/core/schema';

const appleCsv = readFileSync(new URL('../fixtures/apple-sample.csv', import.meta.url), 'utf8');
const chromeCsv = readFileSync(new URL('../fixtures/chrome-sample.csv', import.meta.url), 'utf8');
const exampleVault: Vault = validateVault(JSON.parse(readFileSync(new URL('../fixtures/vault.example.json', import.meta.url), 'utf8')));

function ids() {
  let n = 0;
  return () => 'new-' + (++n);
}
function preview(text: string, provider: typeof appleProvider, existingVault: Vault, generateId = ids()) {
  return buildImportPreview({ text, fileName: 'test', provider, existingVault, generateId });
}

describe('import planner (schema v3 accounts)', () => {
  it('adds parsed accounts to an empty vault and returns a validated next vault', () => {
    const plan = preview(appleCsv, appleProvider, createEmptyVault());
    expect(plan.canCommit).toBe(true);
    expect(plan.added).toBe(5);
    expect(plan.updated).toBe(0);
    expect(plan.unchanged).toBe(0);
    expect(plan.skipped).toBe(0);
    expect(plan.addedTitles).toHaveLength(5);
    expect(plan.nextVault?.accounts).toHaveLength(5);
    expect(plan.nextVault?.accounts.every((account) => account.id.startsWith('new-'))).toBe(true);
    expect(plan.nextVault?.accounts.find((account) => account.title === 'Example Mail')?.totp?.secret).toBe('JBSWY3DPEHPK3PXP');
  });

  it('treats re-importing identical data as unchanged and blocks a no-op commit', () => {
    const first = preview(appleCsv, appleProvider, createEmptyVault());
    const second = preview(appleCsv, appleProvider, first.nextVault!);
    expect(second.canCommit).toBe(false);
    expect(second.added).toBe(0);
    expect(second.updated).toBe(0);
    expect(second.unchanged).toBe(5);
    expect(second.blockReason).toContain('所有账号均已存在');
    expect(second.nextVault).toBeNull();
  });

  it('updates an existing account matched by site+username+title in place, preserving id, tags and extra URLs', () => {
    const existing: Vault = validateVault({
      schemaVersion: 3,
      accounts: [
        {
          id: 'keep-id',
          title: 'Example Mail',
          username: 'alice@example.com',
          password: 'old-password',
          urls: ['https://mail.example.com/login', 'https://webmail.example.com/'],
          tags: ['personal'],
          totp: { secret: 'OLDOLDOLDOLDOLDOLD', algorithm: 'SHA1', digits: 6, period: 30 },
        },
      ],
    });
    const plan = preview(appleCsv, appleProvider, existing);
    expect(plan.canCommit).toBe(true);
    expect(plan.added).toBe(4);
    expect(plan.updated).toBe(1);
    expect(plan.updatedTitles).toEqual(['Example Mail']);
    const mail = plan.nextVault!.accounts.find((account) => account.id === 'keep-id')!;
    expect(mail.password).toBe('synthetic-apple-mail-1');
    expect(mail.totp?.secret).toBe('JBSWY3DPEHPK3PXP');
    expect(mail.tags).toEqual(['personal']);
    expect(mail.urls).toEqual(['https://mail.example.com', 'https://webmail.example.com']);
    expect(mail.notes).toContain('Recovery codes are stored offline.');
  });

  it('keeps accounts with the same site and username but a different title as separate records', () => {
    const existing: Vault = validateVault({
      schemaVersion: 3,
      accounts: [{ id: 'shop-a', title: 'Example Shop Work', username: 'alice@example.com', password: 'work-pass', urls: ['https://shop.example.co.uk/account'] }],
    });
    const plan = preview(appleCsv, appleProvider, existing);
    expect(plan.added).toBe(5);
    expect(plan.updated).toBe(0);
    expect(plan.nextVault?.accounts.some((account) => account.id === 'shop-a' && account.password === 'work-pass')).toBe(true);
    expect(plan.nextVault?.accounts.some((account) => account.title === 'Example Shop' && account.password === 'synthetic-shop-pass,with "quotes"')).toBe(true);
  });

  it('Chrome CSV updates an existing account without erasing TOTP or tags', () => {
    const existing: Vault = validateVault({
      schemaVersion: 3,
      accounts: [
        {
          id: 'mail-id',
          title: 'Example Mail',
          username: 'alice@example.com',
          password: 'old-password',
          urls: ['https://mail.example.com/login'],
          tags: ['personal'],
          totp: { secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30, issuer: 'Old' },
          notes: 'old note',
        },
      ],
    });
    const plan = preview(chromeCsv, chromeProvider, existing);
    expect(plan.updated).toBe(1);
    expect(plan.added).toBe(2);
    const mail = plan.nextVault!.accounts.find((account) => account.id === 'mail-id')!;
    expect(mail.password).toBe('synthetic-chrome-mail');
    expect(mail.notes).toBe('Primary mail account.');
    expect(mail.totp?.secret).toBe('JBSWY3DPEHPK3PXP');
    expect(mail.tags).toEqual(['personal']);
  });

  it('Crypt backup import preserves ids in an empty vault and updates TOTP/tags when merging', () => {
    const emptyPlan = preview(cryptProvider.serialize(exampleVault), cryptProvider, createEmptyVault());
    expect(emptyPlan.added).toBe(10);
    expect(emptyPlan.nextVault).toEqual(exampleVault);

    const modified: Vault = validateVault({
      schemaVersion: 3,
      accounts: [
        {
          id: 'acct-sso',
          title: 'Example SSO',
          username: 'alice',
          password: 'stale',
          urls: ['https://example.com/login'],
          tags: ['old-tag'],
        },
      ],
    });
    const mergePlan = preview(cryptProvider.serialize(exampleVault), cryptProvider, modified, ids());
    expect(mergePlan.updated).toBe(1);
    expect(mergePlan.added).toBe(9);
    const sso = mergePlan.nextVault!.accounts.find((account) => account.id === 'acct-sso')!;
    expect(sso.password).toBe(exampleVault.accounts.find((account) => account.id === 'acct-sso')!.password);
    expect(sso.urls).toEqual(['https://example.com', 'https://sso.example.net']);
    expect(sso.tags).toEqual(['work']);
  });

  it('deduplicates identical rows inside one batch but keeps differing duplicates', () => {
    const header = 'Title,URL,Username,Password,Notes,OTPAUTH\n';
    const duplicate = preview(header + 'Dup,https://dup.example.com,u,p,,\nDup,https://dup.example.com,u,p,,\n', appleProvider, createEmptyVault());
    expect(duplicate.added).toBe(1);
    expect(duplicate.unchanged).toBe(1);
    const conflict = preview(header + 'Dup,https://dup.example.com,u,pass-1,,\nDup,https://dup.example.com,u,pass-2,,\n', appleProvider, createEmptyVault());
    expect(conflict.added).toBe(2);
    expect(conflict.nextVault?.accounts.map((account) => account.password)).toEqual(['pass-1', 'pass-2']);
  });

  it('generates a fresh id when a Crypt backup id collides with a different existing account', () => {
    const existing: Vault = validateVault({
      schemaVersion: 3,
      accounts: [{ id: 'acct-mail', title: 'Other Mail', username: 'bob', password: 'pw', urls: ['https://other.example.com'] }],
    });
    const backup = cryptProvider.serialize(exampleVault);
    const plan = preview(backup, cryptProvider, existing, ids());
    const importedMail = plan.nextVault!.accounts.find((account) => account.title === 'Example Mail')!;
    expect(importedMail.id).not.toBe('acct-mail');
    expect(importedMail.id.startsWith('new-')).toBe(true);
    expect(plan.nextVault!.accounts.filter((account) => account.id === 'acct-mail')).toHaveLength(1);
    expect(plan.nextVault!.accounts.find((account) => account.id === 'acct-mail')?.title).toBe('Other Mail');
  });

  it('dedupes by site + username across sources even when human titles differ and password/TOTP match', () => {
    const existing: Vault = validateVault({
      schemaVersion: 3,
      accounts: [
        {
          id: 'mail-1',
          title: 'Example Mail',
          username: 'alice@example.com',
          password: 'shared-pass',
          urls: ['https://mail.example.com'],
          tags: ['personal'],
          totp: { secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30, issuer: 'Example Mail' },
        },
      ],
    });
    const csv = 'Title,URL,Username,Password,Notes,OTPAUTH\nExample Mail Account,https://mail.example.com/inbox?ref=import,alice@example.com,shared-pass,"Updated via Apple",otpauth://totp/Example%20Mail:alice%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Example%20Mail&algorithm=SHA1&digits=6&period=30\n';
    const plan = preview(csv, appleProvider, existing, ids());
    expect(plan.added).toBe(0);
    expect(plan.updated).toBe(1);
    expect(plan.nextVault!.accounts).toHaveLength(1);
    const mail = plan.nextVault!.accounts[0]!;
    expect(mail.id).toBe('mail-1');
    expect(mail.title).toBe('Example Mail');
    expect(mail.notes).toBe('Updated via Apple');
    expect(mail.urls).toEqual(['https://mail.example.com']);
    expect(mail.tags).toEqual(['personal']);
  });

  it('updates a single existing account from a Chrome generic host title even when the password changed', () => {
    const existing: Vault = validateVault({
      schemaVersion: 3,
      accounts: [
        {
          id: 'mail-1',
          title: 'Example Mail',
          username: 'alice@example.com',
          password: 'old-pass',
          urls: ['https://mail.example.com'],
          tags: ['personal'],
          totp: { secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30 },
        },
      ],
    });
    const csv = 'name,url,username,password,note\nmail.example.com,https://mail.example.com/login?next=inbox,alice@example.com,new-pass,From Chrome\n';
    const plan = preview(csv, chromeProvider, existing, ids());
    expect(plan.added).toBe(0);
    expect(plan.updated).toBe(1);
    const mail = plan.nextVault!.accounts[0]!;
    expect(mail.id).toBe('mail-1');
    expect(mail.title).toBe('Example Mail');
    expect(mail.password).toBe('new-pass');
    expect(mail.notes).toBe('From Chrome');
    expect(mail.totp?.secret).toBe('JBSWY3DPEHPK3PXP');
    expect(mail.tags).toEqual(['personal']);
    expect(mail.urls).toEqual(['https://mail.example.com']);
  });

  it('adopts a human Apple title when the existing account only has a generic host title', () => {
    const existing: Vault = validateVault({
      schemaVersion: 3,
      accounts: [{ id: 'mail-1', title: 'mail.example.com', username: 'alice@example.com', password: 'old-pass', urls: ['https://mail.example.com'] }],
    });
    const csv = 'Title,URL,Username,Password,Notes,OTPAUTH\nExample Mail,https://mail.example.com/login,alice@example.com,new-pass,,\n';
    const plan = preview(csv, appleProvider, existing, ids());
    expect(plan.added).toBe(0);
    expect(plan.updated).toBe(1);
    expect(plan.nextVault!.accounts).toHaveLength(1);
    expect(plan.nextVault!.accounts[0]!.title).toBe('Example Mail');
    expect(plan.nextVault!.accounts[0]!.urls).toEqual(['https://mail.example.com']);
  });

  it('blocks previews with provider errors or no rows and never returns a next vault', () => {
    const badCsv = preview('foo,bar\n1,2\n', appleProvider, createEmptyVault());
    expect(badCsv.canCommit).toBe(false);
    expect(badCsv.nextVault).toBeNull();
    expect(badCsv.issues.some((entry) => entry.code === 'missing_columns')).toBe(true);
    const badJson = preview('{', cryptProvider, createEmptyVault());
    expect(badJson.canCommit).toBe(false);
    expect(badJson.issues[0]?.code).toBe('invalid_json');
    const blank = preview('Title,URL,Username,Password,Notes,OTPAUTH\n,,,,,\n', appleProvider, createEmptyVault());
    expect(blank.canCommit).toBe(false);
    expect(blank.blockReason).toBe('没有可导入的有效账号。');
  });
});
