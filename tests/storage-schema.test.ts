import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import Ajv2020 from 'ajv/dist/2020';
import {
  accountCoversHost,
  accountHosts,
  createEmptyVault,
  groupAccountsBySite,
  hostCovers,
  normalizeAccountUrl,
  primarySiteKey,
  SchemaError,
  validateVault,
  VAULT_SCHEMA_VERSION,
} from '../src/core/schema';
import type { Account, Vault } from '../src/core/schema';

const exampleRaw: unknown = JSON.parse(readFileSync(new URL('../fixtures/vault.example.json', import.meta.url), 'utf8'));
const jsonSchema = JSON.parse(readFileSync(new URL('../schema/vault.schema.json', import.meta.url), 'utf8'));

function cloneExample(): Vault {
  return structuredClone(exampleRaw) as Vault;
}

function account(overrides: Partial<Account> & Pick<Account, 'id'>): Account {
  return { title: overrides.id, username: 'user', password: 'pw', urls: [], ...overrides };
}

function compileSchema() {
  return new Ajv2020({ allErrors: true, strict: true }).compile(jsonSchema);
}

describe('storage schema v3 (accounts-first, urls-derived scope)', () => {
  it('keeps JSON Schema and run-time validation in agreement on the 10-account example vault', () => {
    const validate = compileSchema();
    expect(validate(exampleRaw), JSON.stringify(validate.errors)).toBe(true);
    expect(validateVault(exampleRaw)).toEqual(exampleRaw);
    expect(validateVault(exampleRaw).accounts).toHaveLength(10);
    expect(createEmptyVault()).toEqual({ schemaVersion: VAULT_SCHEMA_VERSION, accounts: [] });
    expect(VAULT_SCHEMA_VERSION).toBe(3);
  });

  it('rejects previous prototype shapes: sites/FillPolicy, schemaVersion 2, email and hosts fields', () => {
    const validate = compileSchema();
    expect(validate({ schemaVersion: 2, accounts: [] })).toBe(false);
    expect(() => validateVault({ schemaVersion: 2, accounts: [] })).toThrow(SchemaError);
    expect(() => validateVault({ schemaVersion: 1, accounts: [], sites: [] })).toThrow(/unknown property/);

    for (const field of ['email', 'hosts'] as const) {
      const legacy = cloneExample() as unknown as { accounts: Array<Record<string, unknown>>; };
      legacy.accounts[0]![field] = field === 'email' ? 'alice@example.com' : ['shop.example.co.uk'];
      expect(validate(legacy)).toBe(false);
      expect(() => validateVault(legacy)).toThrow(/unknown property/);
    }

    const missingUrls = cloneExample() as unknown as { accounts: Array<Record<string, unknown>> };
    delete missingUrls.accounts[0]!.urls;
    expect(validate(missingUrls)).toBe(false);
    expect(() => validateVault(missingUrls)).toThrow(/urls/);
  });

  it('normalizes canonical storage values without changing password bytes', () => {
    const input = cloneExample();
    input.accounts[0]!.title = '  Example Shop Personal  ';
    input.accounts[0]!.username = '  alice@example.com ';
    input.accounts[0]!.urls = ['  https://shop.example.co.uk/account  '];
    input.accounts[0]!.tags = [' personal '];
    input.accounts[0]!.password = '  spaced password  ';
    input.accounts[0]!.totp = { secret: 'jbswy3dpehpk3pxp', algorithm: 'sha1' as never, digits: 6, period: 30 };
    const vault = validateVault(input);
    expect(vault.accounts[0]).toMatchObject({
      title: 'Example Shop Personal',
      username: 'alice@example.com',
      password: '  spaced password  ',
      urls: ['https://shop.example.co.uk'],
      tags: ['personal'],
      totp: { secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30 },
    });
    expect(vault.accounts[0]).not.toHaveProperty('email');
    expect(vault.accounts[0]).not.toHaveProperty('hosts');
  });

  it('enforces unique ids, required arrays, field types, duplicate detection and unknown-property rejection', () => {
    const duplicate = cloneExample();
    duplicate.accounts[1]!.id = duplicate.accounts[0]!.id;
    expect(() => validateVault(duplicate)).toThrow(/duplicate account id/);

    const emptyTitle = cloneExample();
    emptyTitle.accounts[0]!.title = '   ';
    expect(() => validateVault(emptyTitle)).toThrow(/title/);

    const badUsername = cloneExample() as unknown as { accounts: Array<Record<string, unknown>> };
    badUsername.accounts[0]!.username = 42;
    expect(() => validateVault(badUsername)).toThrow(/username/);

    const badUrls = cloneExample() as unknown as { accounts: Array<Record<string, unknown>> };
    badUrls.accounts[0]!.urls = 'https://shop.example.co.uk/';
    expect(() => validateVault(badUrls)).toThrow(/urls/);

    const emptyUrl = cloneExample();
    emptyUrl.accounts[0]!.urls = ['   '];
    expect(() => validateVault(emptyUrl)).toThrow(/non-empty/);

    const duplicateUrls = cloneExample();
    duplicateUrls.accounts[0]!.urls = ['https://shop.example.co.uk/account', '  https://shop.example.co.uk/other?x=1#frag  '];
    expect(validateVault(duplicateUrls).accounts[0]!.urls).toEqual(['https://shop.example.co.uk']);

    const duplicateTags = cloneExample();
    duplicateTags.accounts[0]!.tags = ['work', ' work '];
    expect(() => validateVault(duplicateTags)).toThrow(/duplicate entry/);

    const unknownKey = cloneExample() as unknown as { accounts: Array<Record<string, unknown>> };
    unknownKey.accounts[0]!.source = { provider: 'apple' };
    expect(() => validateVault(unknownKey)).toThrow(/unknown property/);
  });

  it('rejects invalid TOTP values and accepts empty username/password for TOTP-only accounts', () => {
    const invalid = cloneExample();
    invalid.accounts[0]!.totp = { secret: 'not base32!', algorithm: 'SHA1', digits: 6, period: 30 };
    expect(() => validateVault(invalid)).toThrow(SchemaError);

    const vault = validateVault(exampleRaw);
    const otpOnly = vault.accounts.find((entry) => entry.id === 'acct-otp-only')!;
    expect(otpOnly.username).toBe('');
    expect(otpOnly.password).toBe('');
    expect(otpOnly.totp?.secret).toBe('JBSWY3DPEHPK3PXP');
    expect(otpOnly.urls).toEqual(['https://otp.example']);
  });

  it('allows duplicate usernames/titles and duplicate URLs across different accounts', () => {
    const vault = validateVault({
      schemaVersion: 3,
      accounts: [
        account({ id: 'a', title: 'Same', username: 'alice@example.com', password: 'one', urls: ['https://shop.example.co.uk/login'] }),
        account({ id: 'b', title: 'Same', username: 'alice@example.com', password: 'two', urls: ['https://shop.example.co.uk/login'] }),
      ],
    });
    expect(vault.accounts).toHaveLength(2);
    expect(vault.accounts.map((entry) => entry.password)).toEqual(['one', 'two']);
  });
});

describe('derived host scopes from urls[]', () => {
  it('derives normalized unique hosts in URL order, primary first', () => {
    expect(accountHosts({ urls: ['https://mail.example.com/login', 'https://MAIL.example.com:443/other', 'http://192.168.1.1/admin', 'not a url'] })).toEqual([
      'mail.example.com',
      '192.168.1.1',
    ]);
    expect(accountHosts({ urls: [] })).toEqual([]);
  });

  it('a derived host covers itself and its subdomains, not its parent or siblings', () => {
    expect(hostCovers('example.com', 'example.com')).toBe(true);
    expect(hostCovers('example.com', 'login.example.com')).toBe(true);
    expect(hostCovers('example.com', 'deep.login.example.com')).toBe(true);
    expect(hostCovers('mail.example.com', 'login.mail.example.com')).toBe(true);
    expect(hostCovers('mail.example.com', 'example.com')).toBe(false);
    expect(hostCovers('mail.example.com', 'forum.example.com')).toBe(false);
    expect(hostCovers('example.com', 'example.com.evil.test')).toBe(false);
    expect(hostCovers('alice.github.io', 'sub.alice.github.io')).toBe(true);
    expect(hostCovers('alice.github.io', 'bob.github.io')).toBe(false);
    expect(hostCovers('192.168.1.1', '192.168.1.1')).toBe(true);
    expect(hostCovers('192.168.1.1', '10.192.168.1.1')).toBe(false);
  });

  it('checks any URL-derived host of an account', () => {
    const vault = validateVault(exampleRaw);
    const byId = (id: string) => vault.accounts.find((entry) => entry.id === id)!;
    expect(accountCoversHost(byId('acct-sso'), 'example.com')).toBe(true);
    expect(accountCoversHost(byId('acct-sso'), 'app.example.com')).toBe(true);
    expect(accountCoversHost(byId('acct-sso'), 'sso.example.net')).toBe(true);
    expect(accountCoversHost(byId('acct-sso'), 'sub.sso.example.net')).toBe(true);
    expect(accountCoversHost(byId('acct-sso'), 'example.co.uk')).toBe(false);
    expect(accountCoversHost(byId('acct-mail'), 'example.com')).toBe(false);
    expect(accountCoversHost(byId('acct-mail'), 'login.mail.example.com')).toBe(true);
    expect(accountCoversHost(byId('acct-pages'), 'bob.github.io')).toBe(false);
    expect(accountCoversHost(byId('acct-intranet-legacy'), 'anything.example')).toBe(false);
  });

  it('never uses public suffixes as match scopes even if a URL points at one', () => {
    const vault = validateVault({
      schemaVersion: 3,
      accounts: [account({ id: 'bad-url', urls: ['https://github.io/login', 'https://co.uk/'] })],
    });
    expect(accountHosts(vault.accounts[0]!)).toEqual(['github.io', 'co.uk']);
    expect(accountCoversHost(vault.accounts[0]!, 'github.io')).toBe(false);
    expect(accountCoversHost(vault.accounts[0]!, 'alice.github.io')).toBe(false);
    expect(accountCoversHost(vault.accounts[0]!, 'co.uk')).toBe(false);
    expect(primarySiteKey(vault.accounts[0]!)).toBeNull();
  });

  it('keeps URLs with no parseable host as stored reference without granting a scope', () => {
    const vault = validateVault({
      schemaVersion: 3,
      accounts: [account({ id: 'bad-only', urls: ['not a url', 'javascript:alert(1)'] })],
    });
    expect(vault.accounts[0]!.urls).toEqual(['not a url', 'javascript:alert(1)']);
    expect(accountHosts(vault.accounts[0]!)).toEqual([]);
    expect(accountCoversHost(vault.accounts[0]!, 'anything.example')).toBe(false);
    expect(primarySiteKey(vault.accounts[0]!)).toBeNull();
  });
});

describe('derived site grouping', () => {
  it('groups accounts by the registrable domain of the primary URL, ungrouped last', () => {
    const vault = validateVault(exampleRaw);
    const groups = groupAccountsBySite(vault.accounts);
    expect(groups.map((group) => [group.label, group.accounts.map((entry) => entry.title)])).toEqual([
      ['alice.github.io', ['GitHub Pages']],
      ['example.co.uk', ['Example Shop Personal', 'Example Shop Work']],
      ['example.com', ['Example Mail', 'Example SSO']],
      ['example.org', ['Example Forum 2024', 'Example Forum Old']],
      ['github.com', ['GitHub Work']],
      ['otp.example', ['OTP Only']],
      ['无站点', ['Intranet Legacy']],
    ]);
  });

  it('groups a multi-URL account under the registrable domain of its first URL only', () => {
    const vault = validateVault(exampleRaw);
    const sso = vault.accounts.find((entry) => entry.id === 'acct-sso')!;
    expect(primarySiteKey(sso)).toBe('example.com');
    expect(groupAccountsBySite([sso]).map((group) => group.label)).toEqual(['example.com']);
    expect(groupAccountsBySite(vault.accounts).some((group) => group.label === 'sso.example.net')).toBe(false);
    // URL order matters: putting the sso.example.net URL first moves the account to example.net for grouping.
    expect(primarySiteKey({ urls: ['https://sso.example.net/auth', 'https://example.com/login'] })).toBe('example.net');
  });

  it('canonicalizes valid URLs to their origin and dedupes path-only variants', () => {
    const vault = validateVault({
      schemaVersion: 3,
      accounts: [
        {
          id: 'urls',
          title: 'URLs',
          username: 'u',
          password: 'p',
          urls: [
            '  https://Example.com:443/account?x=1#frag ',
            'https://user:pass@example.com/other',
            'http://localhost:3000/login',
            'https://example.com:8443/a/b',
            'not a url',
          ],
        },
      ],
    });
    expect(vault.accounts[0]!.urls).toEqual([
      'https://example.com',
      'http://localhost:3000',
      'https://example.com:8443',
      'not a url',
    ]);
    expect(normalizeAccountUrl('example.com/very/deep/login?x=1')).toBe('https://example.com');
    expect(normalizeAccountUrl('   ')).toBe('');
  });

  it('uses exact hosts as group keys for localhost/IP and keeps URL-less accounts ungrouped', () => {
    const accounts = [
      account({ id: 'router', urls: ['http://192.168.1.1/admin'] }),
      account({ id: 'local', urls: ['http://localhost:8080/'] }),
      account({ id: 'no-url', urls: [] }),
    ];
    const groups = groupAccountsBySite(accounts);
    expect(groups.map((group) => group.label)).toEqual(['192.168.1.1', 'localhost', '无站点']);
    expect(groupAccountsBySite([])).toEqual([]);
  });
});
