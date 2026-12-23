import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import Ajv2020 from 'ajv/dist/2020';
import {
  createEmptyVault,
  hostMatchesSite,
  matchSiteByHost,
  normalizeSiteDomain,
  SchemaError,
  validateVault,
  VAULT_SCHEMA_VERSION,
} from '../src/prototype/schema';
import type { Vault } from '../src/prototype/schema';

const exampleRaw: unknown = JSON.parse(readFileSync(new URL('../fixtures/vault.example.json', import.meta.url), 'utf8'));
const jsonSchema = JSON.parse(readFileSync(new URL('../schema/vault.schema.json', import.meta.url), 'utf8'));

function cloneExample(): Vault {
  return structuredClone(exampleRaw) as Vault;
}

describe('Vault Schema v1 (JSON Schema + runtime validation)', () => {
  it('keeps the JSON Schema and the runtime validator in agreement on the example vault', () => {
    const ajv = new Ajv2020({ allErrors: true, strict: true });
    const validate = ajv.compile(jsonSchema);
    expect(validate(exampleRaw), JSON.stringify(validate.errors)).toBe(true);
    expect(validateVault(exampleRaw)).toEqual(exampleRaw);
    expect(createEmptyVault()).toEqual({ schemaVersion: VAULT_SCHEMA_VERSION, sites: [] });
  });

  it('rejects missing required fields and invalid enum values in both validators', () => {
    const ajv = new Ajv2020({ allErrors: true, strict: true });
    const validate = ajv.compile(jsonSchema);
    const missingMode = cloneExample() as unknown as { sites: Array<{ fill: Record<string, unknown> }> };
    delete missingMode.sites[0]!.fill.mode;
    expect(validate(missingMode)).toBe(false);
    expect(() => validateVault(missingMode)).toThrow(SchemaError);

    const badMode = cloneExample();
    badMode.sites[0]!.fill.mode = 'sometimes' as never;
    expect(validate(badMode)).toBe(false);
    expect(() => validateVault(badMode)).toThrow(SchemaError);
  });

  it('normalizes canonical inputs (domain casing/trailing dot, TOTP formatting, omitted defaultAccountId)', () => {
    const input = cloneExample();
    input.sites[0]!.domain = 'Example.CO.UK.';
    input.sites[0]!.fill.defaultAccountId = undefined;
    input.sites[0]!.accounts[0]!.totp = { secret: 'jbswy3dpehpk3pxp', algorithm: 'sha1' as never, digits: 6, period: 30 };
    const vault = validateVault(input);
    expect(vault.sites[0]!.domain).toBe('example.co.uk');
    expect(vault.sites[0]!.fill).toEqual({ mode: 'auto', defaultAccountId: null });
    expect(vault.sites[0]!.accounts[0]!.totp).toEqual({ secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30 });
  });

  it('enforces unique site ids, unique domains, unique account ids and valid defaultAccountId references', () => {
    const duplicateSite = cloneExample();
    duplicateSite.sites[1]!.id = duplicateSite.sites[0]!.id;
    expect(() => validateVault(duplicateSite)).toThrow(/duplicate site id/);

    const duplicateDomain = cloneExample();
    duplicateDomain.sites.push(structuredClone(duplicateDomain.sites[1]!));
    duplicateDomain.sites[duplicateDomain.sites.length - 1]!.id = 'site-copy';
    duplicateDomain.sites[duplicateDomain.sites.length - 1]!.accounts[0]!.id = 'acct-copy';
    expect(() => validateVault(duplicateDomain)).toThrow(/duplicate site domain/);

    const duplicateAccount = cloneExample();
    duplicateAccount.sites[1]!.accounts[0]!.id = duplicateAccount.sites[0]!.accounts[0]!.id;
    expect(() => validateVault(duplicateAccount)).toThrow(/duplicate account id/);

    const badDefault = cloneExample();
    badDefault.sites[0]!.fill.defaultAccountId = 'acct-missing';
    expect(() => validateVault(badDefault)).toThrow(/not in this site/);
  });

  it('rejects site domains that are not registrable domains / exact local hosts', () => {
    for (const bad of ['co.uk', 'com.cn', 'github.io', 'shop.example.co.uk', 'mail.example.com', 'not a host']) {
      expect(normalizeSiteDomain(bad)).toBeNull();
    }
    expect(normalizeSiteDomain('example.co.uk')).toBe('example.co.uk');
    expect(normalizeSiteDomain('alice.github.io')).toBe('alice.github.io');
    expect(normalizeSiteDomain('192.168.1.1')).toBe('192.168.1.1');
    expect(normalizeSiteDomain('[::1]')).toBe('[::1]');
    expect(normalizeSiteDomain('localhost')).toBe('localhost');
  });

  it('requires ungrouped sites (domain: null) to carry a label and use fill.mode "off"', () => {
    const auto = cloneExample();
    auto.sites[auto.sites.length - 1]!.fill.mode = 'auto';
    expect(() => validateVault(auto)).toThrow(/mode "off"/);

    const offWithDefault = cloneExample();
    offWithDefault.sites[0]!.fill = { mode: 'off', defaultAccountId: 'acct-shop-work' };
    expect(() => validateVault(offWithDefault)).toThrow(/cannot have a default account/);

    const noLabel = cloneExample() as unknown as { sites: Array<Record<string, unknown>> };
    delete noLabel.sites[noLabel.sites.length - 1]!.label;
    expect(() => validateVault(noLabel)).toThrow(/label: required/);
  });

  it('rejects empty sites, empty account lists, invalid TOTP values and unknown properties', () => {
    const emptyAccounts = cloneExample() as unknown as { sites: Array<{ accounts: unknown[] }> };
    emptyAccounts.sites[0]!.accounts = [];
    expect(() => validateVault(emptyAccounts)).toThrow(/non-empty array/);

    const badTotp = cloneExample();
    badTotp.sites[0]!.accounts[0]!.totp = { secret: 'not base32!', algorithm: 'SHA1', digits: 6, period: 30 };
    expect(() => validateVault(badTotp)).toThrow(SchemaError);

    const extraKey = cloneExample() as unknown as { sites: Array<Record<string, unknown>> };
    extraKey.sites[0]!.vault = 'Personal';
    expect(() => validateVault(extraKey)).toThrow(/unknown property/);

    const emptyVault = createEmptyVault();
    expect(validateVault(emptyVault)).toEqual(emptyVault);
  });
});

describe('site matching by hostname', () => {
  const vault = validateVault(exampleRaw);

  it('matches page subdomains to their registrable-domain site group', () => {
    expect(matchSiteByHost(vault.sites, 'shop.example.co.uk')?.id).toBe('site-example-co-uk');
    expect(matchSiteByHost(vault.sites, 'example.co.uk')?.id).toBe('site-example-co-uk');
    expect(matchSiteByHost(vault.sites, 'mail.example.com')?.id).toBe('site-example-com');
    expect(matchSiteByHost(vault.sites, 'deep.mail.example.com')?.id).toBe('site-example-com');
    expect(matchSiteByHost(vault.sites, 'forum.example.org')?.id).toBe('site-example-org');
    expect(matchSiteByHost(vault.sites, 'alice.github.io')?.id).toBe('site-alice-github-io');
    expect(matchSiteByHost(vault.sites, 'sub.alice.github.io')?.id).toBe('site-alice-github-io');
  });

  it('respects PSL boundaries, never matches ungrouped sites, and ignores invalid hosts', () => {
    expect(matchSiteByHost(vault.sites, 'bob.github.io')).toBeNull();
    expect(matchSiteByHost(vault.sites, 'github.io')).toBeNull();
    expect(matchSiteByHost(vault.sites, 'example.com.evil.test')).toBeNull();
    expect(matchSiteByHost(vault.sites, 'intranet.local')).toBeNull();
    expect(matchSiteByHost(vault.sites, 'not a host')).toBeNull();
    expect(hostMatchesSite('intranet.local', null)).toBe(false);
  });

  it('matches IP/localhost sites only by exact host', () => {
    const local = validateVault({
      schemaVersion: 1,
      sites: [
        {
          id: 'site-router',
          domain: '192.168.1.1',
          fill: { mode: 'auto' },
          accounts: [{ id: 'acct-router', title: 'Router', username: 'admin', password: 'pw' }],
        },
        {
          id: 'site-local',
          domain: 'localhost',
          fill: { mode: 'auto' },
          accounts: [{ id: 'acct-local', title: 'Local', username: 'dev', password: 'pw' }],
        },
      ],
    });
    expect(matchSiteByHost(local.sites, '192.168.1.1')?.id).toBe('site-router');
    expect(matchSiteByHost(local.sites, 'x.192.168.1.1')).toBeNull();
    expect(matchSiteByHost(local.sites, 'localhost')?.id).toBe('site-local');
  });
});
