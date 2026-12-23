import { makeImportRecord } from './import/preview';
import type { ImportPreview } from './import/preview';
import { normalizeTotpConfig, TotpError } from './totp';
import { VAULT_SCHEMA_VERSION } from './model';
import type {
  ImportRecord,
  ItemSource,
  TotpConfig,
  VaultItem,
  VaultPayload,
} from './model';

export const IMPORT_HISTORY_LIMIT = 20;

export class VaultFormatError extends Error {
  readonly code = 'VAULT_FORMAT';

  constructor(message: string) {
    super(message);
    this.name = 'VaultFormatError';
  }
}

export function createEmptyPayload(nowIso: string): VaultPayload {
  return {
    schemaVersion: VAULT_SCHEMA_VERSION,
    items: [],
    lastImport: null,
    importHistory: [],
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function parseSource(value: unknown): ItemSource {
  if (!isRecord(value)) throw new VaultFormatError('保险库来源信息无效。');
  const { provider, batchId, row, importedAt } = value;
  if (typeof provider !== 'string' || !provider) throw new VaultFormatError('保险库来源信息无效。');
  if (typeof batchId !== 'string') throw new VaultFormatError('保险库来源信息无效。');
  if (typeof row !== 'number' || !Number.isInteger(row) || row < 0) throw new VaultFormatError('保险库来源信息无效。');
  if (typeof importedAt !== 'string') throw new VaultFormatError('保险库来源信息无效。');
  return { provider, batchId, row, importedAt };
}

function parseItem(value: unknown): VaultItem {
  if (!isRecord(value)) throw new VaultFormatError('保险库条目格式无效。');
  const id = value.id;
  const title = value.title;
  const urls = value.urls;
  const hosts = value.hosts;
  const registrableDomains = value.registrableDomains;
  const username = value.username;
  const password = value.password;
  if (typeof id !== 'string' || !id) throw new VaultFormatError('保险库条目缺少 id。');
  if (typeof title !== 'string') throw new VaultFormatError('保险库条目缺少标题。');
  if (!isStringArray(urls) || !isStringArray(hosts) || !isStringArray(registrableDomains)) {
    throw new VaultFormatError('保险库条目的网址信息无效。');
  }
  if (typeof username !== 'string' || typeof password !== 'string') {
    throw new VaultFormatError('保险库条目的账号信息无效。');
  }
  const source = parseSource(value.source);
  let sources: ItemSource[];
  if (value.sources === undefined) {
    sources = [{ ...source }];
  } else {
    if (!Array.isArray(value.sources) || value.sources.length === 0) throw new VaultFormatError('保险库来源列表无效。');
    sources = value.sources.map(parseSource);
    const providers = new Set<string>();
    for (const entry of sources) {
      if (providers.has(entry.provider)) throw new VaultFormatError('保险库来源列表存在重复 Provider。');
      providers.add(entry.provider);
    }
    if (!providers.has(source.provider)) throw new VaultFormatError('保险库最新来源不在来源列表中。');
  }
  const item: VaultItem = {
    id,
    title,
    urls: [...urls],
    hosts: [...hosts],
    registrableDomains: [...registrableDomains],
    username,
    password,
    source,
    sources,
  };
  if (value.totp !== undefined) {
    if (!isRecord(value.totp)) throw new VaultFormatError('保险库 TOTP 信息无效。');
    try {
      item.totp = normalizeTotpConfig(value.totp as Partial<TotpConfig> & { secret: string });
    } catch (error) {
      if (error instanceof TotpError) throw new VaultFormatError('保险库 TOTP 信息无效。');
      throw error;
    }
  }
  if (value.notes !== undefined) {
    if (typeof value.notes !== 'string') throw new VaultFormatError('保险库笔记格式无效。');
    item.notes = value.notes;
  }
  if (value.vault !== undefined) {
    if (typeof value.vault !== 'string') throw new VaultFormatError('保险库 Vault 字段格式无效。');
    item.vault = value.vault;
  }
  return item;
}

function parseImportRecord(value: unknown): ImportRecord {
  if (!isRecord(value)) throw new VaultFormatError('导入记录格式无效。');
  if (
    typeof value.batchId !== 'string' ||
    typeof value.provider !== 'string' ||
    typeof value.providerName !== 'string' ||
    typeof value.fileName !== 'string' ||
    typeof value.importedAt !== 'string' ||
    !isRecord(value.stats) ||
    !Array.isArray(value.issues)
  ) {
    throw new VaultFormatError('导入记录格式无效。');
  }
  const stats = value.stats;
  const statKeys = ['parsed', 'added', 'updated', 'deleted', 'merged', 'conflicts', 'skipped', 'warnings'] as const;
  for (const key of statKeys) {
    if (typeof stats[key] !== 'number' || !Number.isFinite(stats[key])) throw new VaultFormatError('导入统计格式无效。');
  }
  return value as unknown as ImportRecord;
}

/** Runtime validation for locally stored vault payloads. Returns a normalized copy. */
export function validateVaultPayload(value: unknown): VaultPayload {
  if (!isRecord(value)) throw new VaultFormatError('保险库内容格式无效。');
  if (value.schemaVersion !== VAULT_SCHEMA_VERSION) throw new VaultFormatError('不支持的保险库内容版本。');
  if (!Array.isArray(value.items)) throw new VaultFormatError('保险库条目列表无效。');
  if (typeof value.createdAt !== 'string' || typeof value.updatedAt !== 'string') throw new VaultFormatError('保险库时间信息无效。');
  const lastImport = value.lastImport === null ? null : parseImportRecord(value.lastImport);
  if (!Array.isArray(value.importHistory)) throw new VaultFormatError('导入历史格式无效。');
  const history = value.importHistory.map(parseImportRecord);
  const items = value.items.map(parseItem);
  return {
    schemaVersion: VAULT_SCHEMA_VERSION,
    items,
    lastImport,
    importHistory: history,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

/** Builds the next payload after a confirmed import. */
export function applyImportToPayload(
  payload: VaultPayload,
  preview: ImportPreview,
  nowIso: string = new Date().toISOString(),
): VaultPayload {
  if (!preview.canCommit || !preview.items) throw new Error('导入预览尚未通过校验，无法写入。');
  const record = makeImportRecord(preview);
  const history = [...payload.importHistory, record].slice(-IMPORT_HISTORY_LIMIT);
  return {
    ...payload,
    items: preview.items,
    lastImport: record,
    importHistory: history,
    updatedAt: nowIso,
  };
}
