import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import Ajv2020 from 'ajv/dist/2020';
import {
  accountCoversHost,
  createEmptyVault,
  groupAccountsBySite,
  hostCovers,
  normalizeHostScope,
  primarySiteKey,
  SchemaError,
  validateVault,
  VAULT_SCHEMA_VERSION,
} from '../src/prototype/schema';
import type { Account, Vault } from '../src/prototype/schema';

const exampleRaw: unknown = JSON.parse(readFileSync(new URL('../fixtures/vault.example.json', import.meta.url), 'utf8'));
const jsonSchema = JSON.parse(readFileSync(new URL('../schema/vault.schema.json', import.meta.url), 'utf8'));

function cloneExample(): Vault {
  return structuredClone(exampleRaw) as Vault;
}

function account(overrides: Partial<Account> & Pick<Account, 'id'>): Account {
  return {
    title: overrides.id,
    username: 'user',
    password: 'pw',
    urls: [],
    hosts: [],
    ...overrides,
  };
}

function compileSchema() {
  return new Ajv2020({ allErrors: true, strict: true }).compile(jsonSchema);
}

describe('storage schema v2 (accounts-first)', () => {
  it('keeps JSON Schema and run-time validation in agreement on the example vault', () => {
    const validate = compileSchema();
    expect(validate(exampleRaw), JSON.stringify(validate.errors)).toBe(true);
    expect(validateVault(exampleRaw)).toEqual(exampleRaw);
    expect(validateVault(exampleRaw).accounts).toHaveLength(10);
    expect(createEmptyVault()).toEqual({ schemaVersion: VAULT_SCHEMA_VERSION, accounts: [] });
    expect(VAULT_SCHEMA_VERSION).toBe(2);
  });

  it('rejects the previous prototype shape (sites/FillPolicy, schemaVersion 1) and missing fields', () => {
    const validate = compileSchema();
    expect(validate({ schemaVersion: 1, accounts: [] })).toBe(false);
    expect(() => validateVault({ schemaVersion: 1, accounts: [] })).toThrow(SchemaError);

    const missingHosts = cloneExample() as unknown as { accounts: Array<Record<string, unknown>> };
    delete missingHosts.accounts[0]!.hosts;
    expect(validate(missingHosts)).toBe(false);
    expect(() => validateVault(missingHosts)).toThrow(/hosts/);

    const withPolicy = cloneExample() as unknown as { sites: unknown[] };
    withPolicy.sites = [];
    expect(validate(withPolicy)).toBe(false);
    expect(() => validateVault(withPolicy)).toThrow(/unknown property/);
  });

  it('normalizes canonical storage values without changing password bytes', () => {
    const input = cloneExample();
    input.accounts[0]!.title = '  Example Shop Personal  ';
    input.accounts[0]!.username = '  alice@example.com ';
    input.accounts[0]!.email = '  alice@example.com ';
    input.accounts[0]!.urls = ['  https://shop.example.co.uk/account  '];
    input.accounts[0]!.hosts = ['  Shop.Example.CO.UK.  '];
    input.accounts[0]!.tags = [' personal '];
    input.accounts[0]!.password = '  spaced password  ';
    input.accounts[0]!.totp = { secret: 'jbswy3dpehpk3pxp', algorithm: 'sha1' as never, digits: 6, period: 30 };
    const vault = validateVault(input);
    expect(vault.accounts[0]).toMatchObject({
      title: 'Example Shop Personal',
      username: 'alice@example.com',
      email: 'alice@example.com',
      password: '  spaced password  ',
      urls: ['https://shop.example.co.uk/account'],
      hosts: ['shop.example.co.uk'],
      tags: ['personal'],
      totp: { secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30 },
    });
  });

  it('enforces unique ids, required arrays, field types and rejects unknown properties', () => {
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

    const unknownKey = cloneExample() as unknown as { accounts: Array<Record<string, unknown>> };
    unknownKey.accounts[0]!.source = { provider: 'apple' };
    expect(() => validateVault(unknownKey)).toThrow(/unknown property/);

    const emptyEmail = cloneExample();
    emptyEmail.accounts[6]!.email = '   ';
    expect(() => validateVault(emptyEmail)).toThrow(/email/);

    const duplicateUrls = cloneExample();
    duplicateUrls.accounts[0]!.urls = ['https://shop.example.co.uk/account', '  https://shop.example.co.uk/account  '];
    expect(() => validateVault(duplicateUrls)).toThrow(/duplicate entry/);

    const duplicateTags = cloneExample();
    duplicateTags.accounts[0]!.tags = ['work', ' work '];
    expect(() => validateVault(duplicateTags)).toThrow(/duplicate entry/);
  });

  it('validates host match scopes: normalized hosts/subdomains allowed, public suffixes and URLs rejected', () => {
    expect(normalizeHostScope('Mail.Example.COM.')).toBe('mail.example.com');
    expect(normalizeHostScope('example.co.uk')).toBe('example.co.uk');
    expect(normalizeHostScope('alice.github.io')).toBe('alice.github.io');
    expect(normalizeHostScope('localhost')).toBe('localhost');
    expect(normalizeHostScope('192.168.1.1')).toBe('192.168.1.1');
    expect(normalizeHostScope('[::1]')).toBe('[::1]');

    for (const bad of ['co.uk', 'com.cn', 'github.io', 'https://example.com/login', 'example.com/path', 'not a host', 'exa_mple.com', '']) {
      expect(() => normalizeHostScope(bad)).toThrow(SchemaError);
    }

    const duplicateHost = cloneExample();
    duplicateHost.accounts[0]!.hosts = ['shop.example.co.uk', 'SHOP.EXAMPLE.CO.UK.'];
    expect(() => validateVault(duplicateHost)).toThrow(/duplicate entry/);

    const publicSuffixHost = cloneExample();
    publicSuffixHost.accounts[8]!.hosts = ['github.io'];
    expect(() => validateVault(publicSuffixHost)).toThrow(/public suffix/);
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
  });

  it('allows duplicate usernames and titles in storage (dedupe/conflict handling is not a storage concern)', () => {
    const vault = validateVault({
      schemaVersion: 2,
      accounts: [
        account({ id: 'a', title: 'Same', username: 'alice@example.com', password: 'one', hosts: ['shop.example.co.uk'] }),
        account({ id: 'b', title: 'Same', username: 'alice@example.com', password: 'two', hosts: ['shop.example.co.uk'] }),
      ],
    });
    expect(vault.accounts).toHaveLength(2);
    expect(vault.accounts.map((entry) => entry.password)).toEqual(['one', 'two']);
  });
});

describe('host scope semantics (storage definition)', () => {
  it('a saved host scope covers itself and its subdomains, not its parent or siblings', () => {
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

  it('checks any saved host, including multiple hosts from one account', () => {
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

  it('does not derive match scope from urls when hosts is empty', () => {
    const vault = validateVault({
      schemaVersion: 2,
      accounts: [account({ id: 'url-only', urls: ['https://example.com/login'], hosts: [] })],
    });
    expect(accountCoversHost(vault.accounts[0]!, 'example.com')).toBe(false);
    expect(primarySiteKey(vault.accounts[0]!)).toBeNull();
  });
});

describe('derived site grouping', () => {
  it('groups accounts by primary host registrable domain with ungrouped accounts last', () => {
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

  it('groups a multi-host account under the registrable domain of its first host only', () => {
    const vault = validateVault(exampleRaw);
    const sso = vault.accounts.find((entry) => entry.id === 'acct-sso')!;
    expect(primarySiteKey(sso)).toBe('example.com');
    expect(groupAccountsBySite([sso]).map((group) => group.label)).toEqual(['example.com']);
    // sso.example.net is a secondary scope, not a separate group or duplicate account.
    expect(groupAccountsBySite(vault.accounts).some((group) => group.label === 'sso.example.net')).toBe(false);
  });

  it('uses exact hosts as group keys for localhost/IP and keeps URL-only accounts ungrouped', () => {
    const accounts = [
      account({ id: 'router', hosts: ['192.168.1.1'], urls: ['http://192.168.1.1/'] }),
      account({ id: 'local', hosts: ['localhost'], urls: ['http://localhost:8080/'] }),
      account({ id: 'url-only', hosts: [], urls: ['https://example.com/'] }),
    ];
    const groups = groupAccountsBySite(accounts);
    expect(groups.map((group) => group.label)).toEqual(['192.168.1.1', 'localhost', '无站点']);
    expect(groupAccountsBySite([])).toEqual([]);
  });
});
