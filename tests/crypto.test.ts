import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AUTH_FAILED_MESSAGE,
  DEFAULT_KDF_PARAMS,
  KdfParamsError,
  VaultAuthError,
  WeakPassphraseError,
  base64ToBytes,
  bytesToBase64,
  decryptBytes,
  deriveKeyFromPassphrase,
  encryptBytes,
  randomBytes,
  validateKdfParams,
  type Argon2idKdfParams,
} from '../src/core/crypto';
import {
  applyImportToPayload,
  openVaultRecord,
  reencryptVaultRecord,
  resealVault,
  sealNewVault,
  validateVaultPayload,
  VaultFormatError,
  type VaultRecord,
} from '../src/core/vault';
import { buildImportPreview } from '../src/core/import/preview';
import { getProvider } from '../src/core/providers';
import type { VaultPayload } from '../src/core/model';

// Deliberately weak parameters keep unit tests fast; production uses DEFAULT_KDF_PARAMS.
const TEST_KDF: Argon2idKdfParams = {
  algorithm: 'argon2id',
  version: 1,
  memoryKiB: 1024,
  iterations: 1,
  parallelism: 1,
  hashLength: 32,
};

const NOW = '2026-01-02T03:04:05.000Z';
const PASS = 'test passphrase 123';

function fixture(name: string): string {
  return readFileSync(new URL('../fixtures/' + name, import.meta.url), 'utf8');
}

function samplePayload(): VaultPayload {
  return {
    schemaVersion: 1,
    items: [
      {
        id: 'item-1',
        title: 'Sensitive Title',
        urls: ['https://secret.example.co.uk/login'],
        hosts: ['secret.example.co.uk'],
        registrableDomains: ['example.co.uk'],
        username: 'alice@secret.example',
        password: 'correct horse battery staple',
        totp: { secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30, issuer: 'Sensitive Issuer' },
        notes: 'SUPERSECRETNOTES',
        vault: 'Private Vault',
        source: { provider: 'apple', batchId: 'b1', row: 1, importedAt: NOW },
        sources: [{ provider: 'apple', batchId: 'b1', row: 1, importedAt: NOW }],
      },
    ],
    lastImport: null,
    importHistory: [],
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function flipBase64(value: string, index = 0): string {
  const bytes = base64ToBytes(value);
  bytes[index] = bytes[index]! ^ 0x01;
  return bytesToBase64(bytes);
}

async function expectAuthFailure(promise: Promise<unknown>): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(VaultAuthError);
  await expect(promise).rejects.toThrow(AUTH_FAILED_MESSAGE);
}

describe('Argon2id + AES-256-GCM envelope', () => {
  it('defines the versioned production KDF profile', () => {
    expect(DEFAULT_KDF_PARAMS).toEqual({
      algorithm: 'argon2id',
      version: 1,
      memoryKiB: 65536,
      iterations: 3,
      parallelism: 1,
      hashLength: 32,
    });
    expect(() => validateKdfParams(DEFAULT_KDF_PARAMS)).not.toThrow();
    expect(() => validateKdfParams({ ...DEFAULT_KDF_PARAMS, version: 2 as unknown as 1 })).toThrow(KdfParamsError);
    expect(() => validateKdfParams({ ...DEFAULT_KDF_PARAMS, algorithm: 'pbkdf2' as unknown as 'argon2id' })).toThrow(KdfParamsError);
    expect(() => validateKdfParams({ ...DEFAULT_KDF_PARAMS, memoryKiB: 4 })).toThrow(KdfParamsError);
    expect(() => validateKdfParams({ ...DEFAULT_KDF_PARAMS, iterations: 0 })).toThrow(KdfParamsError);
    expect(() => validateKdfParams({ ...DEFAULT_KDF_PARAMS, parallelism: 9 })).toThrow(KdfParamsError);
    expect(() => validateKdfParams({ ...DEFAULT_KDF_PARAMS, hashLength: 16 })).toThrow(KdfParamsError);
  });

  it('derives deterministic 32-byte keys bound to passphrase and salt', async () => {
    const salt = randomBytes(16);
    const first = await deriveKeyFromPassphrase(PASS, salt, TEST_KDF);
    const second = await deriveKeyFromPassphrase(PASS, salt, TEST_KDF);
    const otherPass = await deriveKeyFromPassphrase(PASS + '!', salt, TEST_KDF);
    const otherSalt = await deriveKeyFromPassphrase(PASS, randomBytes(16), TEST_KDF);
    expect(first).toHaveLength(32);
    expect(Array.from(first)).toEqual(Array.from(second));
    expect(Array.from(first)).not.toEqual(Array.from(otherPass));
    expect(Array.from(first)).not.toEqual(Array.from(otherSalt));
  });

  it('round-trips a vault and keeps IndexedDB record fields free of plaintext', async () => {
    const payload = samplePayload();
    const { record, key } = await sealNewVault(payload, PASS, TEST_KDF, NOW);
    expect(key).toHaveLength(32);
    expect(Object.keys(record).sort()).toEqual(['cipher', 'createdAt', 'kdf', 'salt', 'schemaVersion', 'updatedAt']);
    expect(Object.keys(record.cipher).sort()).toEqual(['algorithm', 'ciphertext', 'iv']);
    expect(record.schemaVersion).toBe(1);
    expect(record.kdf).toEqual(TEST_KDF);
    expect(base64ToBytes(record.salt)).toHaveLength(16);
    expect(base64ToBytes(record.cipher.iv)).toHaveLength(12);
    expect(base64ToBytes(record.cipher.ciphertext).length).toBeGreaterThan(16);

    const serialized = JSON.stringify(record);
    const plaintextValues = [
      'Sensitive Title',
      'secret.example.co.uk',
      'https://secret.example.co.uk/login',
      'example.co.uk',
      'alice@secret.example',
      'correct horse battery staple',
      'JBSWY3DPEHPK3PXP',
      'Sensitive Issuer',
      'SUPERSECRETNOTES',
      'Private Vault',
      'apple',
    ];
    for (const value of plaintextValues) expect(serialized).not.toContain(value);
    expect(serialized).not.toContain(PASS);

    const opened = await openVaultRecord(record, PASS);
    expect(opened.payload).toEqual(payload);
    expect(Array.from(opened.key)).toEqual(Array.from(key));
  });

  it('rejects a wrong passphrase with an explicit authentication error', async () => {
    const { record } = await sealNewVault(samplePayload(), PASS, TEST_KDF, NOW);
    await expectAuthFailure(openVaultRecord(record, 'wrong passphrase'));
  });

  it('rejects tampered ciphertext, IV, tag, salt and truncated data', async () => {
    const { record } = await sealNewVault(samplePayload(), PASS, TEST_KDF, NOW);

    const badCiphertext: VaultRecord = { ...record, cipher: { ...record.cipher, ciphertext: flipBase64(record.cipher.ciphertext, 0) } };
    await expectAuthFailure(openVaultRecord(badCiphertext, PASS));

    const badTag: VaultRecord = {
      ...record,
      cipher: { ...record.cipher, ciphertext: flipBase64(record.cipher.ciphertext, base64ToBytes(record.cipher.ciphertext).length - 1) },
    };
    await expectAuthFailure(openVaultRecord(badTag, PASS));

    const badIv: VaultRecord = { ...record, cipher: { ...record.cipher, iv: flipBase64(record.cipher.iv, 0) } };
    await expectAuthFailure(openVaultRecord(badIv, PASS));

    const otherSalt = bytesToBase64(randomBytes(16));
    // Make sure the random salt differs from the original before asserting.
    expect(otherSalt).not.toBe(record.salt);
    const badSalt: VaultRecord = { ...record, salt: otherSalt };
    await expectAuthFailure(openVaultRecord(badSalt, PASS));

    const truncated: VaultRecord = {
      ...record,
      cipher: { ...record.cipher, ciphertext: bytesToBase64(base64ToBytes(record.cipher.ciphertext).subarray(0, 8)) },
    };
    await expectAuthFailure(openVaultRecord(truncated, PASS));

    const badVersion: VaultRecord = { ...record, kdf: { ...record.kdf, version: 2 as unknown as 1 } };
    await expect(openVaultRecord(badVersion, PASS)).rejects.toBeInstanceOf(KdfParamsError);
  });

  it('uses a fresh random IV and salt on every encryption', async () => {
    const first = await sealNewVault(samplePayload(), PASS, TEST_KDF, NOW);
    const second = await sealNewVault(samplePayload(), PASS, TEST_KDF, NOW);
    expect(first.record.salt).not.toBe(second.record.salt);
    expect(first.record.cipher.iv).not.toBe(second.record.cipher.iv);
    expect(first.record.cipher.ciphertext).not.toBe(second.record.cipher.ciphertext);

    const plaintext = new TextEncoder().encode('same plaintext');
    const key = randomBytes(32);
    const c1 = await encryptBytes(key, plaintext);
    const c2 = await encryptBytes(key, plaintext);
    expect(c1.iv).not.toBe(c2.iv);
    expect(c1.ciphertext).not.toBe(c2.ciphertext);
    const d1 = await decryptBytes(key, c1);
    expect(new TextDecoder().decode(d1)).toBe('same plaintext');
    expect(c1.iv).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    expect(base64ToBytes(c1.iv)).toHaveLength(12);
  });

  it('reseals imports with a new IV while preserving the key and envelope metadata', async () => {
    const { record, key } = await sealNewVault(samplePayload(), PASS, TEST_KDF, NOW);
    const opened = await openVaultRecord(record, PASS);
    const later = '2026-01-02T04:00:00.000Z';
    const { record: next, payload: nextPayload } = await resealVault(record, { ...opened.payload, items: [] }, opened.key, later);
    expect(next.cipher.iv).not.toBe(record.cipher.iv);
    expect(next.salt).toBe(record.salt);
    expect(next.kdf).toEqual(record.kdf);
    expect(next.createdAt).toBe(NOW);
    expect(next.updatedAt).toBe(later);
    expect(nextPayload.updatedAt).toBe(later);
    const reopened = await openVaultRecord(next, PASS);
    expect(reopened.payload.items).toEqual([]);
    expect(Array.from(reopened.key)).toEqual(Array.from(key));
    await expectAuthFailure(openVaultRecord(record, 'wrong'));

    const third = await resealVault(next, reopened.payload, reopened.key, '2026-01-02T05:00:00.000Z');
    expect(third.record.cipher.iv).not.toBe(next.cipher.iv);
  });

  it('changes the master passphrase atomically in memory with a new salt and rejects the old passphrase afterwards', async () => {
    const { record } = await sealNewVault(samplePayload(), PASS, TEST_KDF, NOW);
    const snapshot = JSON.stringify(record);
    const later = '2026-01-03T00:00:00.000Z';
    const nextPass = 'a brand new passphrase';
    const result = await reencryptVaultRecord(record, PASS, nextPass, TEST_KDF, later);
    expect(result.record.salt).not.toBe(record.salt);
    expect(result.record.cipher.iv).not.toBe(record.cipher.iv);
    expect(result.record.cipher.ciphertext).not.toBe(record.cipher.ciphertext);
    expect(result.record.createdAt).toBe(NOW);
    expect(result.record.updatedAt).toBe(later);
    expect(result.payload.items).toEqual(samplePayload().items);
    expect(JSON.stringify(record)).toBe(snapshot);

    await expectAuthFailure(openVaultRecord(result.record, PASS));
    const reopened = await openVaultRecord(result.record, nextPass);
    expect(reopened.payload.items).toEqual(samplePayload().items);

    await expect(reencryptVaultRecord(record, 'wrong old pass', nextPass, TEST_KDF, later)).rejects.toBeInstanceOf(VaultAuthError);
    await expect(reencryptVaultRecord(record, PASS, 'short', TEST_KDF, later)).rejects.toBeInstanceOf(WeakPassphraseError);
    await expect(sealNewVault(samplePayload(), '1234567', TEST_KDF, NOW)).rejects.toBeInstanceOf(WeakPassphraseError);
  });

  it('keeps imported plaintext out of the serialized record after applying an import', async () => {
    const provider = getProvider('apple')!;
    const empty: VaultPayload = { schemaVersion: 1, items: [], lastImport: null, importHistory: [], createdAt: NOW, updatedAt: NOW };
    const preview = buildImportPreview({
      text: fixture('apple-sample.csv'),
      fileName: 'apple-sample.csv',
      provider,
      existingItems: [],
      batchId: 'batch-crypto',
      importedAt: NOW,
    });
    const payload = applyImportToPayload(empty, preview, NOW);
    const { record, key } = await sealNewVault(payload, PASS, TEST_KDF, NOW);
    const reopened = await openVaultRecord(record, PASS);
    const resealed = await resealVault(record, reopened.payload, key, NOW);
    const serialized = JSON.stringify(resealed.record);
    for (const needle of [
      'Example Mail',
      'mail.example.com',
      'alice@example.com',
      'synthetic-apple-mail-1',
      'synthetic-shop-pass',
      'JBSWY3DPEHPK3PXP',
      'MFRGGZDFMZTWQ2LK',
      'Intranet Legacy',
      'example.co.uk',
      'alice.github.io',
      'Recovery codes',
      'apple-sample.csv',
      'batch-crypto',
    ]) {
      expect(serialized).not.toContain(needle);
    }
  });

  it('validates decrypted payload shape and reports format errors separately from auth errors', async () => {
    expect(() => validateVaultPayload(null)).toThrow(VaultFormatError);
    expect(() => validateVaultPayload({ schemaVersion: 2, items: [] })).toThrow(VaultFormatError);
    expect(() => validateVaultPayload({ ...samplePayload(), schemaVersion: 2 })).toThrow(VaultFormatError);
    const broken = samplePayload();
    (broken.items[0] as unknown as Record<string, unknown>).totp = { secret: 'not-base32!' };
    expect(() => validateVaultPayload(broken)).toThrow(VaultFormatError);

    // A correctly authenticated but structurally invalid payload is a format error, not an auth error.
    const key = randomBytes(32);
    const cipher = await encryptBytes(key, new TextEncoder().encode(JSON.stringify({ schemaVersion: 1, items: 'oops' })));
    const record: VaultRecord = {
      schemaVersion: 1,
      kdf: TEST_KDF,
      salt: bytesToBase64(randomBytes(16)),
      cipher,
      createdAt: NOW,
      updatedAt: NOW,
    };
    // Re-encrypt with a key derived from PASS so authentication succeeds before validation fails.
    const salt = randomBytes(16);
    const derived = await deriveKeyFromPassphrase(PASS, salt, TEST_KDF);
    const badPayloadCipher = await encryptBytes(derived, new TextEncoder().encode(JSON.stringify({ schemaVersion: 1, items: 'oops' })));
    await expect(openVaultRecord({ ...record, salt: bytesToBase64(salt), cipher: badPayloadCipher }, PASS)).rejects.toBeInstanceOf(VaultFormatError);
  });
});
