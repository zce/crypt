import { normalizeEndpoints } from '../domain';
import {
  identityKeyForItem,
  makeIdentityKey,
  normalizeTitleKey,
  normalizeUsernameForIdentity,
  secretsEqual,
  totpSignaturesEqual,
} from '../model';
import type { TotpConfig, VaultItem } from '../model';
import type { ParsedProviderItem } from '../providers/types';

/** Provider output with endpoints resolved, before within-batch dedupe. */
export interface IncomingRecord {
  title: string;
  urls: string[];
  hosts: string[];
  registrableDomains: string[];
  username: string;
  password: string;
  totp?: TotpConfig;
  notes?: string;
  vault?: string;
  source: VaultItem['source'];
}

export interface IncomingCandidate {
  item: IncomingRecord;
  /** Total rows folded into this candidate (representative included). */
  mergedRowCount: number;
  rowNumbers: number[];
  /** True when the batch contains another candidate with the same identity but a different secret. */
  batchConflict: boolean;
}

export interface BatchReconciliation {
  candidates: IncomingCandidate[];
  /** Exact duplicate rows merged within the batch (excluding representatives). */
  batchDuplicatesMerged: number;
  totalRecords: number;
}

export function mergeNotes(first?: string, second?: string): string | undefined {
  if (!first) return second || undefined;
  if (!second) return first;
  if (first === second) return first;
  if (first.includes(second)) return first;
  return first + '\n\n' + second;
}

export function mergeTotpLabels(first?: TotpConfig, second?: TotpConfig): TotpConfig | undefined {
  if (!first) return second ? { ...second } : undefined;
  const merged: TotpConfig = { ...first };
  if (!merged.issuer && second?.issuer) merged.issuer = second.issuer;
  if (!merged.account && second?.account) merged.account = second.account;
  return merged;
}

export function normalizeParsedItem(parsed: ParsedProviderItem): IncomingRecord {
  const endpoints = normalizeEndpoints(parsed.urls);
  const record: IncomingRecord = {
    title: parsed.title.trim() || '未命名条目',
    urls: endpoints.urls,
    hosts: endpoints.hosts,
    registrableDomains: endpoints.registrableDomains,
    username: parsed.username.trim(),
    password: parsed.password,
    source: { ...parsed.source },
  };
  if (parsed.totp) {
    record.totp = {
      secret: parsed.totp.secret,
      algorithm: parsed.totp.algorithm,
      digits: parsed.totp.digits,
      period: parsed.totp.period,
      ...(parsed.totp.issuer ? { issuer: parsed.totp.issuer } : {}),
      ...(parsed.totp.account ? { account: parsed.totp.account } : {}),
    };
  }
  if (parsed.notes !== undefined && parsed.notes !== '') record.notes = parsed.notes;
  if (parsed.vault !== undefined && parsed.vault !== '') record.vault = parsed.vault;
  return record;
}

function mergeRecordInto(existing: IncomingRecord, incoming: IncomingRecord): void {
  const endpoints = normalizeEndpoints([...existing.urls, ...incoming.urls]);
  existing.urls = endpoints.urls;
  existing.hosts = endpoints.hosts;
  existing.registrableDomains = endpoints.registrableDomains;
  if (!existing.username && incoming.username) existing.username = incoming.username;
  if (!existing.vault && incoming.vault) existing.vault = incoming.vault;
  existing.notes = mergeNotes(existing.notes, incoming.notes);
  if (incoming.totp) existing.totp = mergeTotpLabels(existing.totp, incoming.totp);
}

/**
 * Applies the same-batch identity rules:
 * - same identity + same password/TOTP -> one candidate (duplicate merged);
 * - same identity + different password/TOTP -> separate candidates (conflict);
 * - no registrable domain -> unique candidate (never merged by identity).
 */
export function reconcileBatch(records: IncomingRecord[]): BatchReconciliation {
  const candidates: IncomingCandidate[] = [];
  const byIdentity = new Map<string, IncomingCandidate[]>();
  let batchDuplicatesMerged = 0;

  for (const record of records) {
    const identity = identityKeyForItem(record);
    if (identity === null) {
      candidates.push({
        item: record,
        mergedRowCount: 1,
        rowNumbers: [record.source.row],
        batchConflict: false,
      });
      continue;
    }
    const bucket = byIdentity.get(identity);
    if (!bucket) {
      const candidate: IncomingCandidate = {
        item: record,
        mergedRowCount: 1,
        rowNumbers: [record.source.row],
        batchConflict: false,
      };
      byIdentity.set(identity, [candidate]);
      candidates.push(candidate);
      continue;
    }
    const existing = bucket.find((candidate) => secretsEqual(candidate.item, record));
    if (existing) {
      mergeRecordInto(existing.item, record);
      existing.mergedRowCount += 1;
      existing.rowNumbers.push(record.source.row);
      batchDuplicatesMerged += 1;
      continue;
    }
    const candidate: IncomingCandidate = {
      item: record,
      mergedRowCount: 1,
      rowNumbers: [record.source.row],
      batchConflict: false,
    };
    bucket.push(candidate);
    candidates.push(candidate);
  }

  for (const bucket of byIdentity.values()) {
    if (bucket.length > 1) {
      for (const candidate of bucket) candidate.batchConflict = true;
    }
  }

  return { candidates, batchDuplicatesMerged, totalRecords: records.length };
}

export function normalizeProviderItems(items: ParsedProviderItem[]): IncomingRecord[] {
  return items.map(normalizeParsedItem);
}

export { makeIdentityKey, normalizeTitleKey, normalizeUsernameForIdentity, totpSignaturesEqual };
