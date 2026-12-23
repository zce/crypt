import { validateVaultPayload } from '../vault';
import type { VaultPayload } from '../model';

/**
 * Plaintext local vault store. The previous encrypted database ("crypt") is
 * intentionally not read; simplified Crypt keeps imported data directly in
 * IndexedDB under the extension origin.
 */
export const LOCAL_DB_NAME = 'crypt-local';
export const LOCAL_DB_VERSION = 1;
export const LOCAL_STORE_NAME = 'vault';
export const LOCAL_RECORD_KEY = 'data';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(LOCAL_DB_NAME, LOCAL_DB_VERSION);
    } catch (error) {
      reject(error instanceof Error ? error : new Error('无法打开本地保险库数据库。'));
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(LOCAL_STORE_NAME)) {
        db.createObjectStore(LOCAL_STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('无法打开本地保险库数据库。'));
    request.onblocked = () => reject(new Error('本地保险库数据库被其他页面占用，请关闭后重试。'));
  });
}

export async function readStoredVault(): Promise<VaultPayload | null> {
  const db = await openDatabase();
  try {
    const raw = await new Promise<unknown>((resolve, reject) => {
      const tx = db.transaction(LOCAL_STORE_NAME, 'readonly');
      const request = tx.objectStore(LOCAL_STORE_NAME).get(LOCAL_RECORD_KEY);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error ?? new Error('读取本地保险库失败。'));
      tx.onabort = () => reject(tx.error ?? new Error('读取本地保险库失败。'));
    });
    if (raw === null || raw === undefined) return null;
    return validateVaultPayload(raw);
  } finally {
    db.close();
  }
}

/** Atomically replaces the single local vault record. */
export async function writeStoredVault(payload: VaultPayload): Promise<void> {
  const value = validateVaultPayload(payload);
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(LOCAL_STORE_NAME, 'readwrite');
      let settled = false;
      const fail = (error: unknown): void => {
        if (settled) return;
        settled = true;
        reject(error instanceof Error ? error : new Error('写入本地保险库失败。'));
      };
      tx.oncomplete = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      tx.onerror = () => fail(tx.error ?? new Error('写入本地保险库失败。'));
      tx.onabort = () => fail(tx.error ?? new Error('写入本地保险库已中止，原数据未改变。'));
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

export async function clearStoredVault(): Promise<void> {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(LOCAL_STORE_NAME, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('清空本地保险库失败。'));
      tx.onabort = () => reject(tx.error ?? new Error('清空本地保险库失败。'));
      tx.objectStore(LOCAL_STORE_NAME).clear();
    });
  } finally {
    db.close();
  }
}
