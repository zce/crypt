import { parseUrl, normalizeHost } from './domain';
import { getRegistrableDomain } from './psl';
import { normalizeTotpConfig, TotpError } from './totp';
import type { TotpAlgorithm } from './model';

export const VAULT_SCHEMA_VERSION = 3 as const;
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
 * Accounts are independent records; host scopes and site grouping are derived from urls[].
 */
export interface Account {
  id: string;
  title: string;
  /** Single primary login identifier; empty allowed for TOTP-only accounts. */
  username: string;
  /** May be empty for TOTP-only accounts. */
  password: string;
  totp?: TotpSecret;
  /** Reference URLs and the single source for derived host scopes/grouping, primary first. May be empty. */
  urls: string[];
  notes?: string;
  /** Optional labels/tags; e.g. Proton vault/folder can map here. */
  tags?: string[];
}

/** Accounts-first vault. Site groups, host scopes, FillPolicy and import metadata are not stored here. */
export interface Vault {
  schemaVersion: typeof VAULT_SCHEMA_VERSION;
  accounts: Account[];
}

/** Derived view: accounts grouped by the registrable domain of their primary parseable URL. */
export interface SiteGroup {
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

function validateTotp(value: unknown, path: string): TotpSecret {
  if (!isRecord(value)) throw new SchemaError(path + ': expected an object');
  assertKeys(value, ['secret', 'algorithm', 'digits', 'period', 'issuer', 'account'], path);
  requireNonEmptyTrimmed(value.secret, path + '.secret');
  requireNonEmptyTrimmed(value.algorithm, path + '.algorithm');
  if (typeof value.digits !== 'number') throw new SchemaError(path + '.digits: expected an integer');
  if (typeof value.period !== 'number') throw new SchemaError(path + '.period: expected an integer');
  const issuer = value.issuer !== undefined ? requireNonEmptyTrimmed(value.issuer, path + '.issuer') : undefined;
  const account = value.account !== undefined ? requireNonEmptyTrimmed(value.account, path + '.account') : undefined;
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

/**
 * Canonical account URL: valid http/https URLs are reduced to their origin
 * (scheme + host + explicit non-default port), dropping userinfo, path, query
 * and fragment. Host scope and grouping already ignore paths; storing origins
 * prevents path-only duplicates. Unparseable values are preserved trimmed.
 */
export function normalizeAccountUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const parsed = parseUrl(trimmed);
  if (!parsed) return trimmed;
  try {
    return new URL(parsed.normalizedUrl).origin;
  } catch {
    return trimmed;
  }
}

function normalizeUrlList(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) throw new SchemaError(path + ': expected an array');
  const result: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < value.length; index += 1) {
    const entry = requireNonEmptyTrimmed(value[index], path + '[' + index + ']');
    const normalized = normalizeAccountUrl(entry);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

function validateStringArray(value: unknown, path: string, normalize: (entry: unknown, path: string) => string): string[] {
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
  assertKeys(value, ['id', 'title', 'username', 'password', 'totp', 'urls', 'notes', 'tags'], path);

  const id = requireNonEmptyTrimmed(value.id, path + '.id');
  const title = requireNonEmptyTrimmed(value.title, path + '.title');
  const username = requireString(value.username, path + '.username').trim();
  const password = requireString(value.password, path + '.password');
  const urls = normalizeUrlList(value.urls, path + '.urls');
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
    password,
    ...(totp !== undefined ? { totp } : {}),
    urls,
    ...(notes !== undefined ? { notes } : {}),
    ...(tags !== undefined ? { tags } : {}),
  };
}

/** Validates and normalizes an unknown value into a Vault v3. Throws SchemaError on violations. */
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

/** Derived normalized hosts from urls[], in URL order (primary first), deduplicated. */
export function accountHosts(account: Pick<Account, 'urls'>): string[] {
  const hosts: string[] = [];
  const seen = new Set<string>();
  for (const url of account.urls) {
    const parsed = parseUrl(url);
    if (!parsed) continue;
    if (seen.has(parsed.host)) continue;
    seen.add(parsed.host);
    hosts.push(parsed.host);
  }
  return hosts;
}

function isUsableDnsScope(scope: string): boolean {
  if (isIpLiteral(scope) || !scope.includes('.')) return true;
  return getRegistrableDomain(scope) !== null;
}

/**
 * Host scope semantics derived from URLs:
 * a saved URL host covers itself and its subdomains; IP scopes match exactly.
 * Public suffixes (e.g. github.io, co.uk) are never usable match scopes.
 *   example.com      -> example.com, login.example.com
 *   mail.example.com -> mail.example.com, login.mail.example.com (not example.com / forum.example.com)
 */
export function hostCovers(scope: string, hostname: string): boolean {
  const normalizedScope = normalizeHost(scope);
  const host = normalizeHost(hostname);
  if (!normalizedScope || !host) return false;
  if (!isUsableDnsScope(normalizedScope)) return false;
  if (host === normalizedScope) return true;
  if (isIpLiteral(normalizedScope) || isIpLiteral(host)) return false;
  return host.endsWith('.' + normalizedScope);
}

export function accountCoversHost(account: Pick<Account, 'urls'>, hostname: string): boolean {
  return accountHosts(account).some((scope) => hostCovers(scope, hostname));
}

/**
 * Primary group key: registrable domain of the first parseable URL host;
 * exact localhost/IP hosts are used as-is; no parseable/usable host -> ungrouped (null).
 */
export function primarySiteKey(account: Pick<Account, 'urls'>): string | null {
  const host = accountHosts(account)[0];
  if (!host) return null;
  if (isIpLiteral(host) || !host.includes('.')) return host;
  return getRegistrableDomain(host);
}

function byTitle(a: Account, b: Account): number {
  return a.title.localeCompare(b.title, 'en', { sensitivity: 'base' }) || a.id.localeCompare(b.id);
}

/** Derived grouping for the management UI. Domains sort alphabetically; ungrouped come last as 无站点. */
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
