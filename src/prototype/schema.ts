import { normalizeHost } from '../core/domain';
import { getRegistrableDomain } from '../core/psl';
import { normalizeTotpConfig, TotpError } from '../core/totp';
import type { TotpAlgorithm } from '../core/model';

export const VAULT_SCHEMA_VERSION = 1 as const;
export const FILL_MODES = ['auto', 'choose', 'off'] as const;

export type FillMode = (typeof FILL_MODES)[number];

/** Per-site autofill policy. */
export interface FillPolicy {
  /** auto: fill when hinted, defaulted or unambiguous; choose: always ask; off: never autofill. */
  mode: FillMode;
  /** Account used by mode=auto when no username hint identifies another account. */
  defaultAccountId?: string | null;
}

export interface TotpSecret {
  secret: string;
  algorithm: TotpAlgorithm;
  digits: number;
  period: number;
  issuer?: string;
  account?: string;
}

export interface Account {
  id: string;
  title: string;
  username: string;
  password: string;
  totp?: TotpSecret;
  /** Reference login URLs only; site matching uses Site.domain. */
  urls?: string[];
  notes?: string;
  tags?: string[];
}

export interface Site {
  id: string;
  /** Registrable domain (eTLD+1), exact localhost/IP host, or null for an ungrouped site. */
  domain: string | null;
  /** Required when domain is null; optional display label otherwise. */
  label?: string;
  fill: FillPolicy;
  accounts: Account[];
}

export interface Vault {
  schemaVersion: typeof VAULT_SCHEMA_VERSION;
  sites: Site[];
}

export class SchemaError extends Error {
  readonly code = 'SCHEMA_INVALID';

  constructor(message: string) {
    super(message);
    this.name = 'SchemaError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertKeys(value: Record<string, unknown>, allowed: string[], path: string): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (!allowedSet.has(key)) throw new SchemaError(path + ': unknown property "' + key + '"');
  }
}

function requireNonEmptyString(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new SchemaError(path + ': expected a non-empty string');
  return value;
}

function requireString(value: unknown, path: string): string {
  if (typeof value !== 'string') throw new SchemaError(path + ': expected a string');
  return value;
}

function optionalString(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new SchemaError(path + ': expected a string');
  return value;
}

const IPV4_PATTERN = /^(?:\d{1,3}\.){3}\d{1,3}$/;

function isIpv6Bracket(host: string): boolean {
  return host.startsWith('[') && host.endsWith(']');
}

/** IP literals and bracketed IPv6 hosts never take subdomain matching. */
export function isIpLiteral(host: string): boolean {
  return IPV4_PATTERN.test(host) || isIpv6Bracket(host);
}

/**
 * Normalizes and validates Site.domain:
 * - a registrable domain (eTLD+1), e.g. example.co.uk or alice.github.io;
 * - an exact single-label / localhost / IP host;
 * - or null (ungrouped, never autofilled).
 * Subdomains such as shop.example.co.uk and public suffixes such as co.uk are rejected.
 */
export function normalizeSiteDomain(value: string): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const host = normalizeHost(value);
  if (!host) return null;
  if (isIpLiteral(host) || !host.includes('.')) return host;
  return getRegistrableDomain(host) === host ? host : null;
}

function validateTotp(value: unknown, path: string): TotpSecret {
  if (!isRecord(value)) throw new SchemaError(path + ': expected an object');
  assertKeys(value, ['secret', 'algorithm', 'digits', 'period', 'issuer', 'account'], path);
  requireNonEmptyString(value.secret, path + '.secret');
  requireNonEmptyString(value.algorithm, path + '.algorithm');
  if (typeof value.digits !== 'number') throw new SchemaError(path + '.digits: expected an integer');
  if (typeof value.period !== 'number') throw new SchemaError(path + '.period: expected an integer');
  const issuer = optionalString(value.issuer, path + '.issuer');
  const account = optionalString(value.account, path + '.account');
  try {
    const normalized = normalizeTotpConfig({
      secret: value.secret as string,
      algorithm: value.algorithm as TotpAlgorithm,
      digits: value.digits,
      period: value.period,
      ...(issuer !== undefined ? { issuer } : {}),
      ...(account !== undefined ? { account } : {}),
    });
    return normalized;
  } catch (error) {
    if (error instanceof TotpError) throw new SchemaError(path + '.totp: ' + error.message);
    throw error;
  }
}

function validateStringArray(value: unknown, path: string, options: { unique: boolean }): string[] {
  if (!Array.isArray(value)) throw new SchemaError(path + ': expected an array');
  const result: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < value.length; index += 1) {
    const entry = value[index];
    if (typeof entry !== 'string' || entry.trim() === '') throw new SchemaError(path + '[' + index + ']: expected a non-empty string');
    if (options.unique && seen.has(entry)) throw new SchemaError(path + '[' + index + ']: duplicate entry "' + entry + '"');
    seen.add(entry);
    result.push(entry);
  }
  return result;
}

function validateAccount(value: unknown, path: string): Account {
  if (!isRecord(value)) throw new SchemaError(path + ': expected an object');
  assertKeys(value, ['id', 'title', 'username', 'password', 'totp', 'urls', 'notes', 'tags'], path);
  const account: Account = {
    id: requireNonEmptyString(value.id, path + '.id'),
    title: requireNonEmptyString(value.title, path + '.title'),
    username: requireString(value.username, path + '.username'),
    password: requireString(value.password, path + '.password'),
  };
  if (value.totp !== undefined) account.totp = validateTotp(value.totp, path + '.totp');
  if (value.urls !== undefined) account.urls = validateStringArray(value.urls, path + '.urls', { unique: true });
  if (value.notes !== undefined) account.notes = requireString(value.notes, path + '.notes');
  if (value.tags !== undefined) account.tags = validateStringArray(value.tags, path + '.tags', { unique: true });
  return account;
}

function validateFillPolicy(value: unknown, domain: string | null, accounts: Account[], path: string): FillPolicy {
  if (!isRecord(value)) throw new SchemaError(path + ': expected an object');
  assertKeys(value, ['mode', 'defaultAccountId'], path);
  if (typeof value.mode !== 'string' || !(FILL_MODES as readonly string[]).includes(value.mode)) {
    throw new SchemaError(path + '.mode: expected one of ' + FILL_MODES.join(', '));
  }
  const mode = value.mode as FillMode;
  let defaultAccountId: string | null = null;
  if (value.defaultAccountId !== undefined && value.defaultAccountId !== null) {
    if (typeof value.defaultAccountId !== 'string' || value.defaultAccountId.trim() === '') {
      throw new SchemaError(path + '.defaultAccountId: expected a non-empty string or null');
    }
    defaultAccountId = value.defaultAccountId;
  }
  if (domain === null && mode !== 'off') {
    throw new SchemaError(path + '.mode: a site without a domain must use mode "off"');
  }
  if (mode === 'off' && defaultAccountId !== null) {
    throw new SchemaError(path + '.defaultAccountId: mode "off" cannot have a default account');
  }
  if (defaultAccountId !== null && !accounts.some((account) => account.id === defaultAccountId)) {
    throw new SchemaError(path + '.defaultAccountId: refers to an account not in this site');
  }
  return { mode, defaultAccountId };
}

function validateSite(value: unknown, path: string): Site {
  if (!isRecord(value)) throw new SchemaError(path + ': expected an object');
  assertKeys(value, ['id', 'domain', 'label', 'fill', 'accounts'], path);
  const id = requireNonEmptyString(value.id, path + '.id');

  let domain: string | null = null;
  if (value.domain !== null) {
    if (typeof value.domain !== 'string') throw new SchemaError(path + '.domain: expected a string or null');
    domain = normalizeSiteDomain(value.domain);
    if (!domain) {
      throw new SchemaError(path + '.domain: must be a registrable domain (eTLD+1), an exact local/IP host, or null');
    }
  }

  let label: string | undefined;
  if (value.label !== undefined) label = requireNonEmptyString(value.label, path + '.label');
  if (domain === null && label === undefined) throw new SchemaError(path + '.label: required when domain is null');

  if (!Array.isArray(value.accounts) || value.accounts.length === 0) {
    throw new SchemaError(path + '.accounts: expected a non-empty array');
  }
  const accounts: Account[] = [];
  const accountIds = new Set<string>();
  value.accounts.forEach((entry, index) => {
    const account = validateAccount(entry, path + '.accounts[' + index + ']');
    if (accountIds.has(account.id)) throw new SchemaError(path + '.accounts: duplicate account id "' + account.id + '"');
    accountIds.add(account.id);
    accounts.push(account);
  });

  const fill = validateFillPolicy(value.fill, domain, accounts, path + '.fill');
  const site: Site = { id, domain, fill, accounts };
  if (label !== undefined) site.label = label;
  return site;
}

/** Validates and normalizes an unknown value into a Vault. Throws SchemaError on any violation. */
export function validateVault(value: unknown): Vault {
  if (!isRecord(value)) throw new SchemaError('vault: expected an object');
  assertKeys(value, ['schemaVersion', 'sites'], 'vault');
  if (value.schemaVersion !== VAULT_SCHEMA_VERSION) throw new SchemaError('vault.schemaVersion: expected ' + VAULT_SCHEMA_VERSION);
  if (!Array.isArray(value.sites)) throw new SchemaError('vault.sites: expected an array');
  const sites: Site[] = [];
  const siteIds = new Set<string>();
  const domains = new Set<string>();
  const accountIds = new Set<string>();
  value.sites.forEach((entry, index) => {
    const site = validateSite(entry, 'vault.sites[' + index + ']');
    if (siteIds.has(site.id)) throw new SchemaError('vault.sites: duplicate site id "' + site.id + '"');
    siteIds.add(site.id);
    if (site.domain !== null) {
      if (domains.has(site.domain)) throw new SchemaError('vault.sites: duplicate site domain "' + site.domain + '"');
      domains.add(site.domain);
    }
    for (const account of site.accounts) {
      if (accountIds.has(account.id)) throw new SchemaError('vault: duplicate account id "' + account.id + '" across sites');
      accountIds.add(account.id);
    }
    sites.push(site);
  });
  return { schemaVersion: VAULT_SCHEMA_VERSION, sites };
}

export function createEmptyVault(): Vault {
  return { schemaVersion: VAULT_SCHEMA_VERSION, sites: [] };
}

export function hostMatchesSite(hostname: string, domain: string | null): boolean {
  if (domain === null) return false;
  const host = normalizeHost(hostname);
  if (!host) return false;
  if (host === domain) return true;
  if (isIpLiteral(domain) || isIpLiteral(host)) return false;
  return host.endsWith('.' + domain);
}

/**
 * Finds the site group for a page hostname. Site.domain is the registrable domain,
 * so any subdomain matches (shop.example.co.uk -> example.co.uk). Public suffix
 * boundaries are preserved because Site.domain is validated as eTLD+1
 * (alice.github.io does not match bob.github.io or github.io). If several sites
 * match, the most specific (longest) domain wins.
 */
export function matchSiteByHost(sites: Site[], hostname: string): Site | null {
  const host = normalizeHost(hostname);
  if (!host) return null;
  let best: Site | null = null;
  for (const site of sites) {
    if (!hostMatchesSite(host, site.domain)) continue;
    if (!best || (site.domain?.length ?? 0) > (best.domain?.length ?? 0)) best = site;
  }
  return best;
}
