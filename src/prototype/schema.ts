import { normalizeHost } from '../core/domain';
import { getRegistrableDomain } from '../core/psl';
import { normalizeTotpConfig, TotpError } from '../core/totp';
import type { TotpAlgorithm } from '../core/model';

export const VAULT_SCHEMA_VERSION = 2 as const;
export const UNGROUPED_LABEL = '无站点';

export interface TotpSecret {
  secret: string;
  algorithm: TotpAlgorithm;
  digits: number;
  period: number;
  issuer?: string;
  account?: string;
}

/**
 * Primary stored entity: one login credential.
 * Accounts are independent records; grouping under a site is derived from hosts[0].
 */
export interface Account {
  id: string;
  title: string;
  /** Primary login identifier; empty allowed for TOTP-only accounts. */
  username: string;
  /** Optional secondary email retained when a source has a distinct email (e.g. Proton). */
  email?: string;
  /** May be empty for TOTP-only accounts. */
  password: string;
  totp?: TotpSecret;
  /** Original login URLs for reference, primary first. May be empty. */
  urls: string[];
  /**
   * Normalized host match scopes, primary first. May be empty.
   * A scope covers itself and its subdomains (DNS host); public suffixes are rejected.
   */
  hosts: string[];
  notes?: string;
  tags?: string[];
}

/** Accounts-first vault. Site groups, FillPolicy and import metadata are not stored here. */
export interface Vault {
  schemaVersion: typeof VAULT_SCHEMA_VERSION;
  accounts: Account[];
}

/** Derived view: accounts grouped by primary host's registrable domain. */
export interface SiteGroup {
  /** Registrable domain, exact localhost/IP host, or null for ungrouped accounts. */
  domain: string | null;
  label: string;
  accounts: Account[];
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

function requireNonEmptyTrimmed(value: unknown, path: string): string {
  if (typeof value !== 'string') throw new SchemaError(path + ': expected a string');
  const trimmed = value.trim();
  if (trimmed === '') throw new SchemaError(path + ': expected a non-empty string');
  return trimmed;
}

function requireString(value: unknown, path: string): string {
  if (typeof value !== 'string') throw new SchemaError(path + ': expected a string');
  return value;
}

const IPV4_PATTERN = /^(?:\d{1,3}\.){3}\d{1,3}$/;

function isIpv6Bracket(host: string): boolean {
  return host.startsWith('[') && host.endsWith(']');
}

export function isIpLiteral(host: string): boolean {
  return IPV4_PATTERN.test(host) || isIpv6Bracket(host);
}

/**
 * Normalizes one match-scope host:
 * - lowercase ASCII / punycode, no trailing dot or port;
 * - public suffixes such as co.uk or github.io are rejected;
 * - subdomains (mail.example.com), registrable domains (example.com), localhost and IP literals are allowed.
 */
export function normalizeHostScope(value: unknown, path = 'host'): string {
  if (typeof value !== 'string' || value.trim() === '') throw new SchemaError(path + ': expected a non-empty hostname');
  const host = normalizeHost(value);
  if (!host) throw new SchemaError(path + ': "' + value + '" is not a valid hostname');
  if (isIpLiteral(host) || !host.includes('.')) return host;
  if (getRegistrableDomain(host) === null) {
    throw new SchemaError(path + ': "' + value + '" is a public suffix and cannot be used as a match scope');
  }
  return host;
}

function validateTotp(value: unknown, path: string): TotpSecret {
  if (!isRecord(value)) throw new SchemaError(path + ': expected an object');
  assertKeys(value, ['secret', 'algorithm', 'digits', 'period', 'issuer', 'account'], path);
  requireNonEmptyTrimmed(value.secret, path + '.secret');
  requireNonEmptyTrimmed(value.algorithm, path + '.algorithm');
  if (typeof value.digits !== 'number') throw new SchemaError(path + '.digits: expected an integer');
  if (typeof value.period !== 'number') throw new SchemaError(path + '.period: expected an integer');
  let issuer: string | undefined;
  if (value.issuer !== undefined) issuer = requireNonEmptyTrimmed(value.issuer, path + '.issuer');
  let account: string | undefined;
  if (value.account !== undefined) account = requireNonEmptyTrimmed(value.account, path + '.account');
  try {
    return normalizeTotpConfig({
      secret: value.secret as string,
      algorithm: value.algorithm as TotpAlgorithm,
      digits: value.digits,
      period: value.period,
      ...(issuer !== undefined ? { issuer } : {}),
      ...(account !== undefined ? { account } : {}),
    });
  } catch (error) {
    if (error instanceof TotpError) throw new SchemaError(path + ': ' + error.message);
    throw error;
  }
}

function validateStringArray(
  value: unknown,
  path: string,
  normalize: (entry: unknown, path: string) => string,
): string[] {
  if (!Array.isArray(value)) throw new SchemaError(path + ': expected an array');
  const result: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < value.length; index += 1) {
    const entry = normalize(value[index], path + '[' + index + ']');
    if (seen.has(entry)) throw new SchemaError(path + '[' + index + ']: duplicate entry "' + entry + '"');
    seen.add(entry);
    result.push(entry);
  }
  return result;
}

function validateAccount(value: unknown, path: string): Account {
  if (!isRecord(value)) throw new SchemaError(path + ': expected an object');
  assertKeys(value, ['id', 'title', 'username', 'email', 'password', 'totp', 'urls', 'hosts', 'notes', 'tags'], path);

  const id = requireNonEmptyTrimmed(value.id, path + '.id');
  const title = requireNonEmptyTrimmed(value.title, path + '.title');
  const username = requireString(value.username, path + '.username').trim();
  const password = requireString(value.password, path + '.password');
  const urls = validateStringArray(value.urls, path + '.urls', (entry, entryPath) => requireNonEmptyTrimmed(entry, entryPath));
  const hosts = validateStringArray(value.hosts, path + '.hosts', (entry, entryPath) => normalizeHostScope(entry, entryPath));
  const email = value.email !== undefined ? requireNonEmptyTrimmed(value.email, path + '.email') : undefined;
  const totp = value.totp !== undefined ? validateTotp(value.totp, path + '.totp') : undefined;
  const notes = value.notes !== undefined ? requireString(value.notes, path + '.notes') : undefined;
  const tags = value.tags !== undefined
    ? validateStringArray(value.tags, path + '.tags', (entry, entryPath) => requireNonEmptyTrimmed(entry, entryPath))
    : undefined;

  // Canonical property order for readable JSON and deterministic snapshots.
  return {
    id,
    title,
    username,
    ...(email !== undefined ? { email } : {}),
    password,
    ...(totp !== undefined ? { totp } : {}),
    urls,
    hosts,
    ...(notes !== undefined ? { notes } : {}),
    ...(tags !== undefined ? { tags } : {}),
  };
}

/** Validates and normalizes an unknown value into a Vault v2. Throws SchemaError on violations. */
export function validateVault(value: unknown): Vault {
  if (!isRecord(value)) throw new SchemaError('vault: expected an object');
  assertKeys(value, ['schemaVersion', 'accounts'], 'vault');
  if (value.schemaVersion !== VAULT_SCHEMA_VERSION) {
    throw new SchemaError('vault.schemaVersion: expected ' + VAULT_SCHEMA_VERSION);
  }
  if (!Array.isArray(value.accounts)) throw new SchemaError('vault.accounts: expected an array');
  const accounts: Account[] = [];
  const ids = new Set<string>();
  value.accounts.forEach((entry, index) => {
    const account = validateAccount(entry, 'vault.accounts[' + index + ']');
    if (ids.has(account.id)) throw new SchemaError('vault.accounts: duplicate account id "' + account.id + '"');
    ids.add(account.id);
    accounts.push(account);
  });
  return { schemaVersion: VAULT_SCHEMA_VERSION, accounts };
}

export function createEmptyVault(): Vault {
  return { schemaVersion: VAULT_SCHEMA_VERSION, accounts: [] };
}

/**
 * Host scope semantics (storage definition, not a fill policy):
 * a saved scope covers itself and its subdomains. IP scopes match exactly.
 *   example.com       -> example.com, login.example.com
 *   mail.example.com  -> mail.example.com, login.mail.example.com (not example.com or forum.example.com)
 *   alice.github.io   -> alice.github.io and subdomains (never bob.github.io or github.io)
 */
export function hostCovers(scope: string, hostname: string): boolean {
  const host = normalizeHost(hostname);
  if (!host) return false;
  if (host === scope) return true;
  if (isIpLiteral(scope) || isIpLiteral(host)) return false;
  return host.endsWith('.' + scope);
}

export function accountCoversHost(account: Pick<Account, 'hosts'>, hostname: string): boolean {
  return account.hosts.some((scope) => hostCovers(scope, hostname));
}

/**
 * Primary group key for an account: the registrable domain of its first host
 * (hosts[0]); exact localhost/IP hosts are used as-is; accounts without hosts are ungrouped (null).
 */
export function primarySiteKey(account: Pick<Account, 'hosts'>): string | null {
  const primary = account.hosts[0];
  if (!primary) return null;
  if (isIpLiteral(primary) || !primary.includes('.')) return primary;
  return getRegistrableDomain(primary) ?? primary;
}

function byTitle(a: Account, b: Account): number {
  return a.title.localeCompare(b.title, 'en', { sensitivity: 'base' }) || a.id.localeCompare(b.id);
}

/**
 * Derived grouping for the management UI. Accounts remain the stored source of truth.
 * Domains are sorted alphabetically; ungrouped accounts come last under "无站点".
 */
export function groupAccountsBySite(accounts: Account[]): SiteGroup[] {
  const buckets = new Map<string | null, Account[]>();
  for (const account of accounts) {
    const key = primarySiteKey(account);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(account);
    else buckets.set(key, [account]);
  }
  const groups: SiteGroup[] = [];
  const domains = [...buckets.keys()].filter((key): key is string => key !== null).sort((a, b) => a.localeCompare(b, 'en'));
  for (const domain of domains) {
    groups.push({ domain, label: domain, accounts: buckets.get(domain)!.slice().sort(byTitle) });
  }
  const ungrouped = buckets.get(null);
  if (ungrouped) groups.push({ domain: null, label: UNGROUPED_LABEL, accounts: ungrouped.slice().sort(byTitle) });
  return groups;
}
