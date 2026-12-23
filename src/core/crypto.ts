import { argon2id } from 'hash-wasm';
import { base64ToBytes, bytesToBase64, randomBytes, utf8Decode, utf8Encode } from './encoding';

export { base64ToBytes, bytesToBase64, randomBytes, utf8Decode, utf8Encode };

export const KEY_BYTES = 32;
export const SALT_BYTES = 16;
export const IV_BYTES = 12;
export const MIN_MASTER_PASSPHRASE_LENGTH = 8;
export const KDF_PROFILE_VERSION = 1;

export const AUTH_FAILED_MESSAGE = '认证失败：主口令错误或保险库数据已被篡改。';

export class VaultAuthError extends Error {
  readonly code = 'AUTH_FAILED';

  constructor(message: string = AUTH_FAILED_MESSAGE) {
    super(message);
    this.name = 'VaultAuthError';
  }
}

export class KdfParamsError extends Error {
  readonly code = 'KDF_PARAMS';

  constructor(message: string) {
    super(message);
    this.name = 'KdfParamsError';
  }
}

export class WeakPassphraseError extends Error {
  readonly code = 'WEAK_PASSPHRASE';

  constructor(message: string) {
    super(message);
    this.name = 'WeakPassphraseError';
  }
}

/**
 * Versioned Argon2id profile. Version 1 uses 64 MiB, 3 passes, 1 lane and
 * a 32-byte output. Parameters are stored with every record so profiles can
 * evolve without breaking existing vaults.
 */
export interface Argon2idKdfParams {
  algorithm: 'argon2id';
  version: 1;
  memoryKiB: number;
  iterations: number;
  parallelism: number;
  hashLength: number;
}

export const DEFAULT_KDF_PARAMS: Readonly<Argon2idKdfParams> = Object.freeze({
  algorithm: 'argon2id',
  version: 1,
  memoryKiB: 65536,
  iterations: 3,
  parallelism: 1,
  hashLength: 32,
});

export interface VaultCipher {
  algorithm: 'AES-256-GCM';
  /** Base64 of a fresh random 12-byte IV. */
  iv: string;
  /** Base64 of ciphertext || 16-byte GCM authentication tag. */
  ciphertext: string;
}

export interface VaultEnvelope {
  kdf: Argon2idKdfParams;
  /** Base64 of at least 16 random bytes. */
  salt: string;
  cipher: VaultCipher;
}

const ENVELOPE_AAD = utf8Encode('crypt:vault-envelope:v1');

export function assertValidNewPassphrase(passphrase: string): void {
  if (typeof passphrase !== 'string' || passphrase.length < MIN_MASTER_PASSPHRASE_LENGTH) {
    throw new WeakPassphraseError(`主口令至少需要 ${MIN_MASTER_PASSPHRASE_LENGTH} 个字符。`);
  }
  if (passphrase.length > 1024) {
    throw new WeakPassphraseError('主口令过长（最多 1024 个字符）。');
  }
}

/** Validates stored KDF parameters before spending resources on them. */
export function validateKdfParams(params: Argon2idKdfParams): void {
  if (!params || typeof params !== 'object') throw new KdfParamsError('保险库缺少 KDF 参数。');
  if (params.algorithm !== 'argon2id') {
    throw new KdfParamsError('不支持的 KDF 算法。');
  }
  if (params.version !== KDF_PROFILE_VERSION) {
    throw new KdfParamsError('不支持的 KDF 参数版本。');
  }
  const integer = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);
  if (!integer(params.memoryKiB) || params.memoryKiB < 8 || params.memoryKiB > 1_048_576) {
    throw new KdfParamsError('KDF 内存参数无效。');
  }
  if (!integer(params.iterations) || params.iterations < 1 || params.iterations > 64) {
    throw new KdfParamsError('KDF 迭代参数无效。');
  }
  if (!integer(params.parallelism) || params.parallelism < 1 || params.parallelism > 8) {
    throw new KdfParamsError('KDF 并行参数无效。');
  }
  if (params.memoryKiB < 8 * params.parallelism) {
    throw new KdfParamsError('KDF 内存参数不足。');
  }
  if (params.hashLength !== KEY_BYTES) {
    throw new KdfParamsError('KDF 输出长度无效。');
  }
}

export function validateSalt(saltBase64: string): Uint8Array {
  let salt: Uint8Array;
  try {
    salt = base64ToBytes(saltBase64);
  } catch {
    throw new KdfParamsError('保险库 salt 编码无效。');
  }
  if (salt.length < SALT_BYTES || salt.length > 64) throw new KdfParamsError('保险库 salt 长度无效。');
  return salt;
}

/**
 * Derives a 32-byte vault key with Argon2id (WASM bundled locally).
 * The same salt and parameters always produce the same bytes.
 */
export async function deriveKeyFromPassphrase(
  passphrase: string,
  salt: Uint8Array,
  params: Argon2idKdfParams,
): Promise<Uint8Array> {
  validateKdfParams(params);
  if (salt.length < SALT_BYTES || salt.length > 64) throw new KdfParamsError('保险库 salt 长度无效。');
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new VaultAuthError();
  }
  const key = await argon2id({
    password: utf8Encode(passphrase),
    salt,
    iterations: params.iterations,
    parallelism: params.parallelism,
    memorySize: params.memoryKiB,
    hashLength: params.hashLength,
    outputType: 'binary',
  });
  if (key.length !== KEY_BYTES) throw new KdfParamsError('KDF 输出长度无效。');
  return key;
}

async function importAesKey(keyBytes: Uint8Array, usages: KeyUsage[]): Promise<CryptoKey> {
  if (keyBytes.length !== KEY_BYTES) throw new KdfParamsError('保险库密钥长度无效。');
  return globalThis.crypto.subtle.importKey('raw', new Uint8Array(keyBytes), { name: 'AES-GCM' }, false, usages);
}

/**
 * Encrypts bytes with AES-256-GCM and a fresh random 12-byte IV.
 * AAD binds the envelope format version.
 */
export async function encryptBytes(keyBytes: Uint8Array, plaintext: Uint8Array): Promise<VaultCipher> {
  const iv = randomBytes(IV_BYTES);
  const key = await importAesKey(keyBytes, ['encrypt']);
  const encrypted = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: ENVELOPE_AAD, tagLength: 128 },
    key,
    new Uint8Array(plaintext),
  );
  return {
    algorithm: 'AES-256-GCM',
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(encrypted)),
  };
}

/**
 * Decrypts an AES-256-GCM envelope. Every failure (wrong key, modified IV,
 * modified ciphertext/tag, malformed base64) is reported as VaultAuthError.
 */
export async function decryptBytes(keyBytes: Uint8Array, cipher: VaultCipher): Promise<Uint8Array> {
  try {
    if (!cipher || cipher.algorithm !== 'AES-256-GCM') throw new VaultAuthError();
    const iv = base64ToBytes(cipher.iv);
    const ciphertext = base64ToBytes(cipher.ciphertext);
    if (iv.length !== IV_BYTES || ciphertext.length < 16) throw new VaultAuthError();
    const key = await importAesKey(keyBytes, ['decrypt']);
    const plaintext = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: ENVELOPE_AAD, tagLength: 128 },
      key,
      ciphertext,
    );
    return new Uint8Array(plaintext);
  } catch {
    throw new VaultAuthError();
  }
}

/** Copies parameters into a plain object safe for storing in the vault record. */
export function cloneKdfParams(params: Argon2idKdfParams): Argon2idKdfParams {
  validateKdfParams(params);
  return {
    algorithm: params.algorithm,
    version: params.version,
    memoryKiB: params.memoryKiB,
    iterations: params.iterations,
    parallelism: params.parallelism,
    hashLength: params.hashLength,
  };
}
