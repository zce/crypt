import { normalizeEndpoints } from '../domain';
import {
  emptyImportStats,
  findConflictGroups,
  getSourceForProvider,
  identityKeyForItem,
  normalizeTitleKey,
  normalizeUsernameForIdentity,
  secretsEqual,
} from '../model';
import type { ImportStats, ItemSource, VaultItem } from '../model';
import { mergeNotes, mergeTotpLabels } from './normalize';
import type { IncomingCandidate, IncomingRecord } from './normalize';

export interface ItemDetail {
  itemId: string;
  title: string;
  username: string;
  registrableDomain?: string;
  row?: number;
  provider?: string;
}

export interface UpdatedItemDetail extends ItemDetail {
  changes: string[];
}

export interface ConflictPreviewEntry {
  itemId: string;
  title: string;
  username: string;
  row?: number;
  providers: string[];
  incoming: boolean;
}

export interface ConflictPreviewGroup {
  identity: string;
  registrableDomain: string;
  username: string;
  entries: ConflictPreviewEntry[];
}

export interface ReconcileResult {
  items: VaultItem[];
  stats: ImportStats;
  added: ItemDetail[];
  updated: UpdatedItemDetail[];
  deleted: ItemDetail[];
  conflicts: ConflictPreviewGroup[];
}

interface RetiredEntry {
  item: VaultItem;
  reused: boolean;
}

function cloneTotp(item: VaultItem): VaultItem['totp'] {
  return item.totp ? { ...item.totp } : undefined;
}

export function cloneItem(item: VaultItem): VaultItem {
  const copy: VaultItem = {
    id: item.id,
    title: item.title,
    urls: [...item.urls],
    hosts: [...item.hosts],
    registrableDomains: [...item.registrableDomains],
    username: item.username,
    password: item.password,
    source: { ...item.source },
    sources: (item.sources?.length ? item.sources : [item.source]).map((source) => ({ ...source })),
  };
  const totp = cloneTotp(item);
  if (totp) copy.totp = totp;
  if (item.notes !== undefined) copy.notes = item.notes;
  if (item.vault !== undefined) copy.vault = item.vault;
  return copy;
}

function contentProjection(item: VaultItem): Record<string, unknown> {
  return {
    title: item.title,
    urls: item.urls,
    hosts: item.hosts,
    registrableDomains: item.registrableDomains,
    username: item.username,
    password: item.password,
    totp: item.totp ?? null,
    notes: item.notes ?? null,
    vault: item.vault ?? null,
  };
}

export function contentEquals(a: VaultItem, b: VaultItem): boolean {
  return JSON.stringify(contentProjection(a)) === JSON.stringify(contentProjection(b));
}

export function describeContentChanges(before: VaultItem, after: VaultItem): string[] {
  const changes: string[] = [];
  if (before.title !== after.title) changes.push('标题');
  if (JSON.stringify(before.urls) !== JSON.stringify(after.urls)) changes.push('网址');
  if (before.username !== after.username) changes.push('用户名');
  if (before.password !== after.password) changes.push('密码');
  if (JSON.stringify(before.totp ?? null) !== JSON.stringify(after.totp ?? null)) changes.push('TOTP');
  if ((before.notes ?? '') !== (after.notes ?? '')) changes.push('笔记');
  if ((before.vault ?? '') !== (after.vault ?? '')) changes.push('Vault');
  return changes;
}

function pickLatestSource(sources: ItemSource[]): ItemSource {
  let latest = sources[0]!;
  for (const source of sources) {
    if (source.importedAt > latest.importedAt) latest = source;
  }
  return { ...latest };
}

function upsertProviderSource(sources: ItemSource[], source: ItemSource): ItemSource[] {
  const next: ItemSource[] = [];
  let replaced = false;
  for (const existing of sources) {
    if (existing.provider === source.provider) {
      next.push({ ...source });
      replaced = true;
    } else {
      next.push({ ...existing });
    }
  }
  if (!replaced) next.push({ ...source });
  return next;
}

function itemFromCandidate(item: IncomingRecord, id: string): VaultItem {
  const result: VaultItem = {
    id,
    title: item.title,
    urls: [...item.urls],
    hosts: [...item.hosts],
    registrableDomains: [...item.registrableDomains],
    username: item.username,
    password: item.password,
    source: { ...item.source },
    sources: [{ ...item.source }],
  };
  if (item.totp) result.totp = { ...item.totp };
  if (item.notes !== undefined) result.notes = item.notes;
  if (item.vault !== undefined) result.vault = item.vault;
  return result;
}

function mergeCandidateIntoShared(existing: VaultItem, candidate: IncomingCandidate): VaultItem {
  const incoming = candidate.item;
  const endpoints = normalizeEndpoints([...existing.urls, ...incoming.urls]);
  const merged: VaultItem = {
    id: existing.id,
    title: existing.title || incoming.title,
    urls: endpoints.urls,
    hosts: endpoints.hosts,
    registrableDomains: endpoints.registrableDomains,
    username: existing.username || incoming.username,
    // Secrets are equal by construction; keep the existing canonical password.
    password: existing.password,
    source: { ...incoming.source },
    sources: upsertProviderSource(existing.sources, incoming.source),
  };
  const totp = mergeTotpLabels(existing.totp, incoming.totp);
  if (totp) merged.totp = totp;
  const notes = mergeNotes(existing.notes, incoming.notes);
  if (notes !== undefined) merged.notes = notes;
  const vault = existing.vault || incoming.vault;
  if (vault !== undefined) merged.vault = vault;
  return merged;
}

function detailFor(item: VaultItem, source?: ItemSource): ItemDetail {
  return {
    itemId: item.id,
    title: item.title,
    username: item.username,
    registrableDomain: item.registrableDomains[0],
    provider: source?.provider ?? item.source.provider,
    row: source?.row ?? item.source.row,
  };
}

function matchesDomainlessRetired(retired: VaultItem, candidate: IncomingRecord): boolean {
  return (
    identityKeyForItem(retired) === null &&
    normalizeTitleKey(retired.title) === normalizeTitleKey(candidate.title) &&
    normalizeUsernameForIdentity(retired.username) === normalizeUsernameForIdentity(candidate.username)
  );
}

/**
 * Reconciles a batch-reconciled import for one provider against the existing vault.
 *
 * Snapshot replacement semantics:
 * 1. The provider's old memberships are stripped from existing items. Items that
 *    keep other-provider memberships remain as base items; provider-only items
 *    become "retired" and are deleted unless reused below.
 * 2. Each incoming candidate is merged into a base item with the same identity
 *    and the same password/TOTP when one exists. If no base item shares the
 *    identity and a single provider-only item can be carried forward, that item
 *    is updated in place (so unchanged re-imports and password changes keep the
 *    same item id and do not self-conflict). Otherwise a new item is added.
 * 3. Same identity with a different password/TOTP never overwrites anything:
 *    existing items stay and the incoming record becomes an additional item,
 *    reported in the conflict list.
 * 4. Unused provider-only items are deleted (deletion propagation).
 */
export function reconcileImport(
  existingItems: VaultItem[],
  candidates: IncomingCandidate[],
  providerId: string,
): ReconcileResult {
  const baseItems: VaultItem[] = [];
  const retired: RetiredEntry[] = [];
  const stats: ImportStats = emptyImportStats();
  stats.parsed = candidates.reduce((sum, candidate) => sum + candidate.mergedRowCount, 0);
  stats.merged = candidates.reduce((sum, candidate) => sum + (candidate.mergedRowCount - 1), 0);

  for (const original of existingItems) {
    const item = cloneItem(original);
    const providerSource = getSourceForProvider(item, providerId);
    if (!providerSource) {
      baseItems.push(item);
      continue;
    }
    const remainingSources = item.sources.filter((source) => source.provider !== providerId);
    if (remainingSources.length === 0) {
      retired.push({ item, reused: false });
    } else {
      // Shared item: remove this provider's membership, keep the other providers' data.
      item.sources = remainingSources;
      item.source = pickLatestSource(remainingSources);
      baseItems.push(item);
    }
  }

  const added: ItemDetail[] = [];
  const updated: UpdatedItemDetail[] = [];
  const candidateFinalIds: Array<{ candidate: IncomingCandidate; itemId: string }> = [];

  const reuseRetired = (entry: RetiredEntry, candidate: IncomingCandidate): VaultItem => {
    entry.reused = true;
    const before = entry.item;
    const reused = itemFromCandidate(candidate.item, before.id);
    if (contentEquals(before, reused)) {
      stats.merged += 1;
    } else {
      stats.updated += 1;
      const changes = describeContentChanges(before, reused);
      updated.push({ ...detailFor(reused, candidate.item.source), changes: changes.length > 0 ? changes : ['内容'] });
    }
    return reused;
  };

  const addNew = (candidate: IncomingCandidate): VaultItem => {
    const created = itemFromCandidate(candidate.item, globalThis.crypto.randomUUID());
    stats.added += 1;
    added.push(detailFor(created, candidate.item.source));
    return created;
  };

  for (const candidate of candidates) {
    const identity = identityKeyForItem(candidate.item);
    let finalItem: VaultItem;

    if (identity !== null) {
      const sameSecretPeer = baseItems.find(
        (item) => identityKeyForItem(item) === identity && secretsEqual(item, candidate.item),
      );
      if (sameSecretPeer) {
        const before = cloneItem(sameSecretPeer);
        const merged = mergeCandidateIntoShared(sameSecretPeer, candidate);
        const index = baseItems.indexOf(sameSecretPeer);
        baseItems[index] = merged;
        if (contentEquals(before, merged)) {
          stats.merged += 1;
        } else {
          stats.updated += 1;
          updated.push({ ...detailFor(merged, candidate.item.source), changes: describeContentChanges(before, merged) });
        }
        finalItem = merged;
      } else {
        // No base item has this password/TOTP pair. Carry forward a matching (or the
        // only) retired provider-only item, otherwise add a new item. If base items
        // share the identity with a different secret, both are kept as a conflict.
        const retiredHere = retired.filter(
          (entry) => !entry.reused && identityKeyForItem(entry.item) === identity,
        );
        const sameSecretRetired = retiredHere.find((entry) => secretsEqual(entry.item, candidate.item));
        if (sameSecretRetired) {
          finalItem = reuseRetired(sameSecretRetired, candidate);
          baseItems.push(finalItem);
        } else if (retiredHere.length === 1) {
          finalItem = reuseRetired(retiredHere[0]!, candidate);
          baseItems.push(finalItem);
        } else {
          finalItem = addNew(candidate);
          baseItems.push(finalItem);
        }
      }
    } else {
      const retiredHere = retired.filter((entry) => !entry.reused && matchesDomainlessRetired(entry.item, candidate.item));
      const sameSecretRetired = retiredHere.find((entry) => secretsEqual(entry.item, candidate.item));
      if (sameSecretRetired) {
        finalItem = reuseRetired(sameSecretRetired, candidate);
        baseItems.push(finalItem);
      } else if (retiredHere.length === 1) {
        finalItem = reuseRetired(retiredHere[0]!, candidate);
        baseItems.push(finalItem);
      } else {
        finalItem = addNew(candidate);
        baseItems.push(finalItem);
      }
    }

    candidateFinalIds.push({ candidate, itemId: finalItem.id });
  }

  const deleted: ItemDetail[] = [];
  for (const entry of retired) {
    if (entry.reused) continue;
    stats.deleted += 1;
    deleted.push(detailFor(entry.item, getSourceForProvider(entry.item, providerId)));
  }

  const incomingIds = new Set(candidateFinalIds.map((entry) => entry.itemId));
  const incomingByItemId = new Map<string, IncomingCandidate>();
  for (const entry of candidateFinalIds) incomingByItemId.set(entry.itemId, entry.candidate);
  const conflictGroups = findConflictGroups(baseItems);
  const conflicts: ConflictPreviewGroup[] = [];
  let conflictCandidates = 0;

  for (const group of conflictGroups) {
    const touchesIncoming = group.items.some((item) => incomingIds.has(item.id));
    if (!touchesIncoming) continue;
    for (const entry of candidateFinalIds) {
      if (group.items.some((item) => item.id === entry.itemId)) conflictCandidates += 1;
    }
    conflicts.push({
      identity: group.identity,
      registrableDomain: group.registrableDomain,
      username: group.username,
      entries: group.items.map((item) => {
        const incoming = incomingByItemId.get(item.id);
        const pSource = getSourceForProvider(item, providerId);
        return {
          itemId: item.id,
          title: item.title,
          username: item.username,
          providers: item.sources.map((source) => source.provider),
          incoming: incomingIds.has(item.id),
          row: incoming?.item.source.row ?? pSource?.row,
        };
      }),
    });
  }

  stats.conflicts = conflictCandidates;

  return { items: baseItems, stats, added, updated, deleted, conflicts };
}
