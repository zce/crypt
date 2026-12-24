import { t } from '../i18n';
import type { LocalePreference } from '../i18n';
import type { CodeSortMode, CodeUsageMap } from '../codes';
import { createEmptyVault, validateVault } from '../schema';
import type { Vault } from '../schema';
import { migrateLegacyPayload } from './legacy';

/**
 * Plaintext local vault store under the extension origin. The previous
 * encrypted database ("crypt") is intentionally not read. The 0.2.x flat
 * payload (schemaVersion 1) is migrated once to schema v3 on first read.
 * The same object store keeps a small `preferences` record (UI language) so
 * the background worker can honor a manual switch before serving autofill UI,
 * plus a local `codeUsage` record for copy-frequency ordering in Codes view.
 */
export const LOCAL_DB_NAME = 'crypt-local';
export const LOCAL_DB_VERSION = 1;
export const LOCAL_STORE_NAME = 'vault';
export const LOCAL_RECORD_KEY = 'data';
export const LOCAL_PREFS_KEY = 'preferences';
export const LOCAL_CODE_USAGE_KEY = 'codeUsage';
export const LOCAL_CODE_SORT_KEY = 'codeSort';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(LOCAL_DB_NAME, LOCAL_DB_VERSION);
    } catch (error) {
      reject(error instanceof Error ? error : new Error(t('core.storage.open_failed')));
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(LOCAL_STORE_NAME)) {
        db.createObjectStore(LOCAL_STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error(t('core.storage.open_failed')));
    request.onblocked = () => reject(new Error(t('core.storage.blocked')));
  });
}

/** Reads the stored vault. Missing data yields an empty v3 vault; legacy v1 payloads are migrated and persisted. */
export async function readStoredVault(): Promise<Vault> {
  const raw = await readStoredVaultRaw();
  if (raw === null || raw === undefined) return createEmptyVault();
  const migrated = migrateLegacyPayload(raw);
  if (migrated) {
    await writeStoredVault(migrated);
    return migrated;
  }
  const vault = validateVault(raw);
  // Persist canonical normalization (e.g. origin-only URLs) once.
  if (JSON.stringify(vault) !== JSON.stringify(raw)) await writeStoredVault(vault);
  return vault;
}

async function readStoredVaultRaw(): Promise<unknown> {
  const db = await openDatabase();
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const tx = db.transaction(LOCAL_STORE_NAME, 'readonly');
      const request = tx.objectStore(LOCAL_STORE_NAME).get(LOCAL_RECORD_KEY);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error ?? new Error(t('core.storage.read_failed')));
      tx.onabort = () => reject(tx.error ?? new Error(t('core.storage.read_failed')));
    });
  } finally {
    db.close();
  }
}

/** Atomically replaces the single local vault record. */
export async function writeStoredVault(vault: Vault): Promise<void> {
  const value = validateVault(vault);
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(LOCAL_STORE_NAME, 'readwrite');
      let settled = false;
      const fail = (error: unknown): void => {
        if (settled) return;
        settled = true;
        reject(error instanceof Error ? error : new Error(t('core.storage.write_failed')));
      };
      tx.oncomplete = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      tx.onerror = () => fail(tx.error ?? new Error(t('core.storage.write_failed')));
      tx.onabort = () => fail(tx.error ?? new Error(t('core.storage.write_aborted')));
      try {
        tx.objectStore(LOCAL_STORE_NAME).put(value, LOCAL_RECORD_KEY);
      } catch (error) {
        fail(error);
        try {
          tx.abort();
        } catch {
          // Transaction already finished.
        }
      }
    });
  } finally {
    db.close();
  }
}

/** Deletes the vault record and local copy usage; UI language preference is preserved. */
export async function clearStoredVault(): Promise<void> {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(LOCAL_STORE_NAME, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error(t('core.storage.clear_failed')));
      tx.onabort = () => reject(tx.error ?? new Error(t('core.storage.clear_failed')));
      const store = tx.objectStore(LOCAL_STORE_NAME);
      store.delete(LOCAL_RECORD_KEY);
      store.delete(LOCAL_CODE_USAGE_KEY);
    });
  } finally {
    db.close();
  }
}

function parseLocalePreference(raw: unknown): LocalePreference {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const locale = (raw as { locale?: unknown }).locale;
    if (locale === 'auto' || locale === 'zh' || locale === 'en') return locale;
  }
  return 'auto';
}

/** Reads the persisted UI language preference; missing/invalid data falls back to auto. */
export async function readStoredLocalePreference(): Promise<LocalePreference> {
  const db = await openDatabase();
  try {
    const raw = await new Promise<unknown>((resolve, reject) => {
      const tx = db.transaction(LOCAL_STORE_NAME, 'readonly');
      const request = tx.objectStore(LOCAL_STORE_NAME).get(LOCAL_PREFS_KEY);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error ?? new Error(t('core.storage.read_failed')));
      tx.onabort = () => reject(tx.error ?? new Error(t('core.storage.read_failed')));
    });
    return parseLocalePreference(raw);
  } finally {
    db.close();
  }
}

export async function writeStoredLocalePreference(preference: LocalePreference): Promise<void> {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(LOCAL_STORE_NAME, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error(t('core.storage.write_failed')));
      tx.onabort = () => reject(tx.error ?? new Error(t('core.storage.write_aborted')));
      tx.objectStore(LOCAL_STORE_NAME).put({ locale: preference }, LOCAL_PREFS_KEY);
    });
  } finally {
    db.close();
  }
}

function parseCodeUsage(raw: unknown): CodeUsageMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: CodeUsageMap = {};
  for (const [accountId, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!accountId || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const count = (entry as { count?: unknown }).count;
    const lastCopiedAt = (entry as { lastCopiedAt?: unknown }).lastCopiedAt;
    if (typeof count !== 'number' || !Number.isFinite(count) || count < 1) continue;
    if (typeof lastCopiedAt !== 'number' || !Number.isFinite(lastCopiedAt) || lastCopiedAt < 0) continue;
    result[accountId] = { count: Math.floor(count), lastCopiedAt: Math.floor(lastCopiedAt) };
  }
  return result;
}

/** Reads local copy statistics used for Codes ordering; invalid/missing data yields an empty map. */
export async function readStoredCodeUsage(): Promise<CodeUsageMap> {
  const db = await openDatabase();
  try {
    const raw = await new Promise<unknown>((resolve, reject) => {
      const tx = db.transaction(LOCAL_STORE_NAME, 'readonly');
      const request = tx.objectStore(LOCAL_STORE_NAME).get(LOCAL_CODE_USAGE_KEY);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error ?? new Error(t('core.storage.read_failed')));
      tx.onabort = () => reject(tx.error ?? new Error(t('core.storage.read_failed')));
    });
    return parseCodeUsage(raw);
  } finally {
    db.close();
  }
}

export async function writeStoredCodeUsage(usage: CodeUsageMap): Promise<void> {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(LOCAL_STORE_NAME, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error(t('core.storage.write_failed')));
      tx.onabort = () => reject(tx.error ?? new Error(t('core.storage.write_aborted')));
      tx.objectStore(LOCAL_STORE_NAME).put(usage, LOCAL_CODE_USAGE_KEY);
    });
  } finally {
    db.close();
  }
}

function parseCodeSort(raw: unknown): CodeSortMode {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const mode = (raw as { mode?: unknown }).mode;
    if (mode === 'frequent' || mode === 'name') return mode;
  }
  return 'frequent';
}

/** Reads the persisted Codes sort mode; missing/invalid data falls back to frequent. */
export async function readStoredCodeSort(): Promise<CodeSortMode> {
  const db = await openDatabase();
  try {
    const raw = await new Promise<unknown>((resolve, reject) => {
      const tx = db.transaction(LOCAL_STORE_NAME, 'readonly');
      const request = tx.objectStore(LOCAL_STORE_NAME).get(LOCAL_CODE_SORT_KEY);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error ?? new Error(t('core.storage.read_failed')));
      tx.onabort = () => reject(tx.error ?? new Error(t('core.storage.read_failed')));
    });
    return parseCodeSort(raw);
  } finally {
    db.close();
  }
}

export async function writeStoredCodeSort(mode: CodeSortMode): Promise<void> {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(LOCAL_STORE_NAME, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error(t('core.storage.write_failed')));
      tx.onabort = () => reject(tx.error ?? new Error(t('core.storage.write_aborted')));
      tx.objectStore(LOCAL_STORE_NAME).put({ mode }, LOCAL_CODE_SORT_KEY);
    });
  } finally {
    db.close();
  }
}
