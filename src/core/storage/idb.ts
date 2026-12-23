import type { VaultRecord } from '../vault';

export const VAULT_DB_NAME = 'crypt';
export const VAULT_DB_VERSION = 1;
export const VAULT_STORE_NAME = 'vault';
/** Out-of-line key of the single vault record; the record itself has no id field. */
export const VAULT_RECORD_KEY = 'vault';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(VAULT_DB_NAME, VAULT_DB_VERSION);
    } catch (error) {
      reject(error instanceof Error ? error : new Error('无法打开本地保险库数据库。'));
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(VAULT_STORE_NAME)) {
        db.createObjectStore(VAULT_STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('无法打开本地保险库数据库。'));
    request.onblocked = () => reject(new Error('保险库数据库被其他页面占用，请关闭后重试。'));
  });
}

/** Reads the single raw vault record (ciphertext envelope only). */
export async function readVaultRecord(): Promise<VaultRecord | null> {
  const db = await openDatabase();
  try {
    return await new Promise<VaultRecord | null>((resolve, reject) => {
      const tx = db.transaction(VAULT_STORE_NAME, 'readonly');
      const request = tx.objectStore(VAULT_STORE_NAME).get(VAULT_RECORD_KEY);
      request.onsuccess = () => resolve((request.result as VaultRecord | undefined) ?? null);
      request.onerror = () => reject(request.error ?? new Error('读取保险库失败。'));
      tx.onabort = () => reject(tx.error ?? new Error('读取保险库失败。'));
    });
  } finally {
    db.close();
  }
}

/**
 * Atomically replaces the single vault record. Encryption must already have
 * succeeded before this is called; if the put or commit fails, IndexedDB
 * rolls back and the previous record remains intact.
 */
export async function writeVaultRecord(record: VaultRecord): Promise<void> {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(VAULT_STORE_NAME, 'readwrite');
      let settled = false;
      const fail = (error: unknown): void => {
        if (settled) return;
        settled = true;
        reject(error instanceof Error ? error : new Error('写入保险库失败。'));
      };
      tx.oncomplete = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      tx.onerror = () => fail(tx.error ?? new Error('写入保险库失败。'));
      tx.onabort = () => fail(tx.error ?? new Error('写入保险库已中止，原数据未改变。'));
      try {
        tx.objectStore(VAULT_STORE_NAME).put(record, VAULT_RECORD_KEY);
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

/** Deletes the vault record and its database (used by explicit vault reset). */
export async function clearVaultRecord(): Promise<void> {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(VAULT_STORE_NAME, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('清空保险库失败。'));
      tx.onabort = () => reject(tx.error ?? new Error('清空保险库失败。'));
      tx.objectStore(VAULT_STORE_NAME).clear();
    });
  } finally {
    db.close();
  }
}
