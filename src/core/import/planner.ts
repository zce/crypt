import { t } from '../i18n';
import { accountHosts, primarySiteKey, SchemaError, validateVault } from '../schema';
import type { Account, Vault } from '../schema';
import { normalizeAccountUrl } from '../schema';
import type { ImportedAccount, ProviderId, ProviderIssue, VaultProvider } from '../providers/types';

export interface ImportPreviewOptions {
  text: string;
  fileName: string;
  provider: VaultProvider;
  existingVault: Vault;
  generateId?: () => string;
}

export interface ImportPreview {
  providerId: ProviderId;
  providerName: string;
  fileName: string;
  rowCount: number;
  added: number;
  updated: number;
  unchanged: number;
  skipped: number;
  issues: ProviderIssue[];
  addedTitles: string[];
  updatedTitles: string[];
  nextVault: Vault | null;
  canCommit: boolean;
  blockReason: string | null;
}

function normalizeIncoming(account: ImportedAccount): ImportedAccount {
  return { ...account, urls: unique(account.urls.map(normalizeAccountUrl)) };
}

/** Dedupe identity: derived primary site + lowercased username. */
function identityKey(account: Pick<ImportedAccount, 'username' | 'urls'>): string {
  return (primarySiteKey(account) ?? '') + '\u0000' + account.username.trim().toLowerCase();
}

/** True when a title looks auto-generated from the site/username rather than human-chosen. */
function isGenericTitle(account: Pick<ImportedAccount, 'title' | 'urls' | 'username'>): boolean {
  const title = account.title.trim().toLowerCase();
  if (!title) return true;
  if (title === account.username.trim().toLowerCase()) return true;
  const site = primarySiteKey(account);
  if (site && title === site.toLowerCase()) return true;
  return accountHosts(account).some((host) => host.toLowerCase() === title);
}

function totpEqual(a: ImportedAccount['totp'], b: Account['totp']): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.secret === b.secret &&
    a.algorithm === b.algorithm &&
    a.digits === b.digits &&
    a.period === b.period &&
    (a.issuer ?? '') === (b.issuer ?? '') &&
    (a.account ?? '') === (b.account ?? '')
  );
}

function arrayEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function unique(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function mergeTitle(existing: Account, incoming: ImportedAccount): string {
  const existingTitle = existing.title.trim();
  const incomingTitle = incoming.title.trim();
  if (existingTitle.toLowerCase() === incomingTitle.toLowerCase()) return existingTitle;
  // Prefer a human title over an auto-generated host/username title; otherwise
  // keep the existing title to avoid churn when syncing across sources.
  if (isGenericTitle(existing) && !isGenericTitle(incoming)) return incomingTitle;
  return existingTitle;
}

function mergeAccount(existing: Account, incoming: ImportedAccount, provider: VaultProvider): Account {
  const urls = unique([...incoming.urls, ...existing.urls].map(normalizeAccountUrl));
  const merged: Account = {
    id: existing.id,
    title: mergeTitle(existing, incoming),
    username: incoming.username,
    password: incoming.password,
    urls,
  };
  const totp = provider.importsTotp ? incoming.totp : existing.totp;
  if (totp) merged.totp = { ...totp };
  if (incoming.notes !== undefined) merged.notes = incoming.notes;
  const tags = provider.importsTags ? incoming.tags : existing.tags;
  if (tags !== undefined) merged.tags = [...tags];
  return merged;
}

function accountsEqual(a: Account, b: Account): boolean {
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.username === b.username &&
    a.password === b.password &&
    totpEqual(a.totp, b.totp) &&
    arrayEqual(a.urls, b.urls) &&
    (a.notes ?? '') === (b.notes ?? '') &&
    arrayEqual(a.tags ?? [], b.tags ?? [])
  );
}

function sameImportedContent(incoming: ImportedAccount, existing: Account, provider: VaultProvider): boolean {
  if (incoming.title.trim().toLowerCase() !== existing.title.trim().toLowerCase()) return false;
  if (incoming.username !== existing.username) return false;
  if (incoming.password !== existing.password) return false;
  if (!arrayEqual(incoming.urls, existing.urls)) return false;
  if ((incoming.notes ?? '') !== (existing.notes ?? '')) return false;
  const incomingTotp = provider.importsTotp ? incoming.totp : existing.totp;
  if (!totpEqual(incomingTotp, existing.totp)) return false;
  const incomingTags = provider.importsTags ? incoming.tags ?? [] : existing.tags ?? [];
  return arrayEqual(incomingTags, existing.tags ?? []);
}

/**
 * Parses provider text and plans how it merges into the existing vault without
 * touching storage. Accounts are grouped by derived primary site + lowercased
 * username. Within that identity group the planner picks an existing account
 * by exact content, then same title, then same TOTP secret, then same non-empty
 * password; a single remaining candidate is also updated when either title
 * looks auto-generated (browser/domain fallback title). Accounts sharing
 * site+username but with distinct human titles and distinct credentials stay
 * separate. URLs are canonicalized to their origin.
 */
export function buildImportPreview(options: ImportPreviewOptions): ImportPreview {
  const parsed = options.provider.parse(options.text);
  const issues: ProviderIssue[] = [...parsed.warnings, ...parsed.errors];
  const base = {
    providerId: options.provider.id,
    providerName: options.provider.displayName,
    fileName: options.fileName,
    rowCount: parsed.rowCount,
    issues,
    skipped: parsed.skipped,
  };
  const blocked = (reason: string, nextVault: Vault | null = null): ImportPreview => ({
    ...base,
    added: 0,
    updated: 0,
    unchanged: 0,
    addedTitles: [],
    updatedTitles: [],
    nextVault,
    canCommit: false,
    blockReason: reason,
  });
  if (parsed.errors.some((entry) => entry.level === 'error')) {
    return blocked(t('core.planner.file_errors'));
  }
  if (parsed.accounts.length === 0) {
    return blocked(t('core.planner.no_valid_accounts'));
  }

  const generateId = options.generateId ?? (() => 'acct-' + globalThis.crypto.randomUUID());
  const accounts: Account[] = [...options.existingVault.accounts];
  const usedIds = new Set(accounts.map((account) => account.id));
  const existingByIdentity = new Map<string, number[]>();
  accounts.forEach((account, index) => {
    const key = identityKey(account);
    const list = existingByIdentity.get(key);
    if (list) list.push(index);
    else existingByIdentity.set(key, [index]);
  });
  const batchByIdentity = new Map<string, number[]>();
  const addedIds = new Set<string>();
  const updatedIds = new Set<string>();
  const addedTitles: string[] = [];
  const updatedTitles: string[] = [];
  let unchanged = 0;
  let blockedReason: string | null = null;

  try {
    for (const rawIncoming of parsed.accounts) {
      const incoming = normalizeIncoming(rawIncoming);
      const identity = identityKey(incoming);
      const existingIndices = existingByIdentity.get(identity) ?? [];
      const normalizedTitle = incoming.title.trim().toLowerCase();

      // 1. Exact content match anywhere in the identity group -> unchanged.
      if (existingIndices.some((index) => sameImportedContent(incoming, accounts[index]!, options.provider))) {
        unchanged += 1;
        continue;
      }

      // 2. Pick which account in the identity group this row refers to.
      let matchIndex: number | undefined;
      matchIndex = existingIndices.find((index) => accounts[index]!.title.trim().toLowerCase() === normalizedTitle);
      if (matchIndex === undefined) {
        matchIndex = existingIndices.find((index) => incoming.totp && accounts[index]!.totp && totpEqual(incoming.totp, accounts[index]!.totp));
      }
      if (matchIndex === undefined && incoming.password !== '') {
        matchIndex = existingIndices.find((index) => accounts[index]!.password === incoming.password);
      }
      if (matchIndex === undefined && existingIndices.length === 1) {
        const existing = accounts[existingIndices[0]!]!;
        if (isGenericTitle(incoming) || isGenericTitle(existing)) matchIndex = existingIndices[0];
      }

      if (matchIndex !== undefined) {
        const existing = accounts[matchIndex]!;
        const merged = mergeAccount(existing, incoming, options.provider);
        if (accountsEqual(merged, existing)) {
          unchanged += 1;
        } else {
          accounts[matchIndex] = merged;
          if (!updatedIds.has(merged.id)) {
            updatedIds.add(merged.id);
            updatedTitles.push(merged.title);
          }
        }
        continue;
      }

      // 3. No existing match: dedupe identical rows inside this batch, otherwise
      // keep a new separate account (e.g. same site+username, different title).
      const batchIndices = batchByIdentity.get(identity) ?? [];
      const duplicateInBatch = batchIndices.some((index) => sameImportedContent(incoming, accounts[index]!, options.provider));
      if (duplicateInBatch) {
        unchanged += 1;
        continue;
      }
      let id = incoming.id;
      if (!id || usedIds.has(id)) {
        do {
          id = generateId();
        } while (usedIds.has(id));
      }
      usedIds.add(id);
      const account: Account = {
        id,
        title: incoming.title,
        username: incoming.username,
        password: incoming.password,
        urls: unique(incoming.urls),
      };
      if (incoming.totp) account.totp = { ...incoming.totp };
      if (incoming.notes !== undefined) account.notes = incoming.notes;
      if (incoming.tags !== undefined) account.tags = unique(incoming.tags);
      const nextIndex = accounts.length;
      accounts.push(account);
      addedIds.add(id);
      addedTitles.push(account.title);
      const list = batchByIdentity.get(identity);
      if (list) list.push(nextIndex);
      else batchByIdentity.set(identity, [nextIndex]);
    }
  } catch (error) {
    blockedReason = error instanceof Error ? error.message : t('core.planner.merge_error');
  }
  if (blockedReason) return blocked(blockedReason);

  let nextVault: Vault;
  try {
    nextVault = validateVault({ schemaVersion: 3, accounts });
  } catch (error) {
    const detail = error instanceof SchemaError ? error.message : t('common.invalidFormat');
    return blocked(t('core.planner.invalid_vault', { detail }));
  }
  const added = addedIds.size;
  const updated = updatedIds.size;
  if (added === 0 && updated === 0) {
    const reason = unchanged > 0 ? t('core.planner.no_changes') : t('core.planner.no_accounts');
    return {
      ...base,
      added,
      updated,
      unchanged,
      addedTitles,
      updatedTitles,
      nextVault: null,
      canCommit: false,
      blockReason: reason,
    };
  }
  return {
    ...base,
    added,
    updated,
    unchanged,
    addedTitles,
    updatedTitles,
    nextVault,
    canCommit: true,
    blockReason: null,
  };
}
