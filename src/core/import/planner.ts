import { SchemaError, validateVault } from '../schema';
import type { Account, Vault } from '../schema';
import type { ImportedAccount, ProviderId, ProviderIssue, VaultProvider } from '../providers/types';
import { primarySiteKey } from '../schema';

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

function matchKey(account: Pick<ImportedAccount, 'title' | 'username' | 'urls'>): string {
  return (primarySiteKey(account) ?? '') + '\u0000' + account.username.trim().toLowerCase() + '\u0000' + account.title.trim().toLowerCase();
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

function mergeAccount(existing: Account, incoming: ImportedAccount, provider: VaultProvider): Account {
  const urls = unique([...incoming.urls, ...existing.urls]);
  const merged: Account = {
    id: existing.id,
    title: incoming.title,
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
  if (incoming.title !== existing.title) return false;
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
 * touching storage. Matching key: derived primary site + lowercased username +
 * lowercased title; same key updates in place, identical rows count as
 * unchanged, and different titles at the same site/username stay separate.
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
    return blocked('文件存在错误，无法导入。');
  }
  if (parsed.accounts.length === 0) {
    return blocked('没有可导入的有效账号。');
  }

  const generateId = options.generateId ?? (() => 'acct-' + globalThis.crypto.randomUUID());
  const accounts: Account[] = [...options.existingVault.accounts];
  const usedIds = new Set(accounts.map((account) => account.id));
  const existingByKey = new Map<string, number[]>();
  accounts.forEach((account, index) => {
    const key = matchKey(account);
    const list = existingByKey.get(key);
    if (list) list.push(index);
    else existingByKey.set(key, [index]);
  });
  const batchByKey = new Map<string, number[]>();
  const addedIds = new Set<string>();
  const updatedIds = new Set<string>();
  const addedTitles: string[] = [];
  const updatedTitles: string[] = [];
  let unchanged = 0;
  let blockedReason: string | null = null;

  try {
    for (const incoming of parsed.accounts) {
      const key = matchKey(incoming);
      const existingIndices = existingByKey.get(key) ?? [];
      // Exact/unchanged match among existing accounts with the same key.
      const exactExisting = existingIndices.find((index) => sameImportedContent(incoming, accounts[index]!, options.provider));
      if (exactExisting !== undefined) {
        unchanged += 1;
        continue;
      }
      if (existingIndices.length > 0) {
        const index = existingIndices[0]!;
        const existing = accounts[index]!;
        const merged = mergeAccount(existing, incoming, options.provider);
        if (accountsEqual(merged, existing)) {
          unchanged += 1;
        } else {
          accounts[index] = merged;
          if (!updatedIds.has(merged.id)) {
            updatedIds.add(merged.id);
            updatedTitles.push(merged.title);
          }
        }
        continue;
      }
      const batchIndices = batchByKey.get(key) ?? [];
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
      const list = batchByKey.get(key);
      if (list) list.push(nextIndex);
      else batchByKey.set(key, [nextIndex]);
    }
  } catch (error) {
    blockedReason = error instanceof Error ? error.message : '合并导入内容时出错。';
  }
  if (blockedReason) return blocked(blockedReason);

  let nextVault: Vault;
  try {
    nextVault = validateVault({ schemaVersion: 3, accounts });
  } catch (error) {
    const detail = error instanceof SchemaError ? error.message : '格式无效';
    return blocked('导入后的保险库校验失败：' + detail);
  }
  const added = addedIds.size;
  const updated = updatedIds.size;
  if (added === 0 && updated === 0) {
    const reason = unchanged > 0 ? '所有账号均已存在，没有需要新增或更新的内容。' : '没有可导入的账号。';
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
