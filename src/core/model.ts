export const VAULT_SCHEMA_VERSION = 1 as const;

export type TotpAlgorithm = 'SHA1' | 'SHA256' | 'SHA512';

export interface TotpConfig {
  /** Normalized uppercase Base32 secret without whitespace or padding. */
  secret: string;
  algorithm: TotpAlgorithm;
  digits: number;
  period: number;
  issuer?: string;
  account?: string;
}

export interface ItemSource {
  provider: string;
  batchId: string;
  row: number;
  importedAt: string;
}

export interface VaultItem {
  id: string;
  title: string;
  /** Original URL strings as imported, trimmed but otherwise untouched. */
  urls: string[];
  /** Lowercase ASCII hostnames derived from parseable URLs (no port). */
  hosts: string[];
  /** eTLD+1 values derived from `hosts`, in first-seen order. */
  registrableDomains: string[];
  username: string;
  password: string;
  totp?: TotpConfig;
  notes?: string;
  vault?: string;
  /** Most recently contributing source (the provider imported last for this item). */
  source: ItemSource;
  /** One source per provider whose latest snapshot contains this item. */
  sources: ItemSource[];
}

export interface ImportStats {
  /** Data records that produced a canonical candidate (before batch dedupe). */
  parsed: number;
  added: number;
  updated: number;
  /** Old items removed because they vanished from the provider's snapshot. */
  deleted: number;
  /** Incoming records merged into an identical item (within batch or existing vault). */
  merged: number;
  /** Incoming records involved in a same-identity, different-secret conflict. */
  conflicts: number;
  /** Rows rejected and therefore not imported. */
  skipped: number;
  /** Count of non-fatal warnings (some do not skip a row). */
  warnings: number;
}

export interface ImportIssue {
  level: 'warning' | 'error';
  code: string;
  message: string;
  /** 1-based data row index (header excluded), when applicable. */
  row?: number;
  /** 1-based physical CSV line where the row starts, when applicable. */
  line?: number;
}

export interface ImportRecord {
  batchId: string;
  provider: string;
  providerName: string;
  fileName: string;
  importedAt: string;
  stats: ImportStats;
  issues: ImportIssue[];
  /** Number of warnings omitted from `issues` to keep the stored summary small. */
  omittedIssues?: number;
}

export interface VaultPayload {
  schemaVersion: typeof VAULT_SCHEMA_VERSION;
  items: VaultItem[];
  lastImport: ImportRecord | null;
  importHistory: ImportRecord[];
  createdAt: string;
  updatedAt: string;
}

export function emptyImportStats(): ImportStats {
  return { parsed: 0, added: 0, updated: 0, deleted: 0, merged: 0, conflicts: 0, skipped: 0, warnings: 0 };
}

/** Identity normalization required by the merge rules: trim + lowercase. */
export function normalizeUsernameForIdentity(username: string): string {
  return username.trim().toLowerCase();
}

export function normalizeTitleKey(title: string): string {
  return title.trim().toLowerCase();
}

/**
 * Identity key for merging: primary registrable domain + normalized username.
 * Items without a registrable domain return null and never merge by identity.
 */
export function makeIdentityKey(registrableDomain: string, username: string): string {
  return `${registrableDomain.trim().toLowerCase()}\u0000${normalizeUsernameForIdentity(username)}`;
}

export function identityKeyForItem(item: Pick<VaultItem, 'registrableDomains' | 'username'>): string | null {
  const domain = item.registrableDomains[0];
  if (!domain) return null;
  return makeIdentityKey(domain, item.username);
}

/** TOTP "secret" equality ignores display-only labels (issuer/account). */
export function totpSignaturesEqual(a?: TotpConfig, b?: TotpConfig): boolean {
  if (!a || !b) return !a && !b;
  return a.secret === b.secret && a.algorithm === b.algorithm && a.digits === b.digits && a.period === b.period;
}

/** Two items are exact duplicates when password and effective TOTP parameters match. */
export function secretsEqual(
  a: Pick<VaultItem, 'password' | 'totp'>,
  b: Pick<VaultItem, 'password' | 'totp'>,
): boolean {
  return a.password === b.password && totpSignaturesEqual(a.totp, b.totp);
}

export function getSourceForProvider(item: VaultItem, providerId: string): ItemSource | undefined {
  return item.sources.find((source) => source.provider === providerId);
}

export interface ConflictGroup {
  identity: string;
  registrableDomain: string;
  username: string;
  items: VaultItem[];
}

/**
 * Returns identity groups that contain more than one item. The reconciler guarantees
 * that items sharing an identity never share the same password/TOTP pair.
 */
export function findConflictGroups(items: VaultItem[]): ConflictGroup[] {
  const groups = new Map<string, VaultItem[]>();
  for (const item of items) {
    const key = identityKeyForItem(item);
    if (key === null) continue;
    const bucket = groups.get(key);
    if (bucket) bucket.push(item);
    else groups.set(key, [item]);
  }
  const conflicts: ConflictGroup[] = [];
  for (const [identity, group] of groups) {
    if (group.length < 2) continue;
    const first = group[0]!;
    conflicts.push({
      identity,
      registrableDomain: first.registrableDomains[0]!,
      username: first.username,
      items: group,
    });
  }
  return conflicts;
}

export function conflictingItemIds(items: VaultItem[]): Set<string> {
  const ids = new Set<string>();
  for (const group of findConflictGroups(items)) {
    for (const item of group.items) ids.add(item.id);
  }
  return ids;
}
