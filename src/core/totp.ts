import type { TotpAlgorithm, TotpConfig } from './model';

export type TotpErrorCode =
  | 'invalid_uri'
  | 'not_otpauth'
  | 'unsupported_type'
  | 'missing_secret'
  | 'invalid_secret'
  | 'invalid_algorithm'
  | 'invalid_digits'
  | 'invalid_period'
  | 'invalid_input';

/** Error messages are safe to display: they never contain secrets or raw URIs. */
export class TotpError extends Error {
  readonly code: TotpErrorCode;

  constructor(code: TotpErrorCode, message: string) {
    super(message);
    this.name = 'TotpError';
    this.code = code;
  }
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const HASH_NAMES: Record<TotpAlgorithm, string> = {
  SHA1: 'SHA-1',
  SHA256: 'SHA-256',
  SHA512: 'SHA-512',
};

export const DEFAULT_TOTP_ALGORITHM: TotpAlgorithm = 'SHA1';
export const DEFAULT_TOTP_DIGITS = 6;
export const DEFAULT_TOTP_PERIOD = 30;

/**
 * Validates and normalizes a Base32 secret: uppercase, whitespace removed,
 * padding optional. Returns the canonical representation (no padding).
 */
export function normalizeBase32Secret(input: string): string {
  const compact = input.replace(/\s+/g, '').toUpperCase();
  if (!compact) throw new TotpError('missing_secret', '缺少 TOTP secret');
  const match = /^([A-Z2-7]+)(=*)$/.exec(compact);
  if (!match) throw new TotpError('invalid_secret', 'TOTP secret 不是有效的 Base32');
  const body = match[1]!;
  const padding = match[2]!;
  if (padding) {
    if (padding.length > 6 || (body.length + padding.length) % 8 !== 0) {
      throw new TotpError('invalid_secret', 'TOTP secret 的 Base32 padding 无效');
    }
  }
  if (body.length % 8 === 1) {
    throw new TotpError('invalid_secret', 'TOTP secret 的 Base32 长度无效');
  }
  return body;
}

/** Decodes a validated Base32 secret into raw key bytes. */
export function decodeBase32Secret(input: string): Uint8Array<ArrayBuffer> {
  const normalized = normalizeBase32Secret(input);
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of normalized) {
    const value = BASE32_ALPHABET.indexOf(char);
    if (value < 0) throw new TotpError('invalid_secret', 'TOTP secret 不是有效的 Base32');
    buffer = (buffer << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  if (bytes.length === 0) throw new TotpError('invalid_secret', 'TOTP secret 太短');
  return Uint8Array.from(bytes);
}

function parseAlgorithm(raw: string | null): TotpAlgorithm {
  if (raw === null || raw.trim() === '') return DEFAULT_TOTP_ALGORITHM;
  const compact = raw.trim().toUpperCase().replaceAll('-', '');
  if (compact === 'SHA1' || compact === 'SHA256' || compact === 'SHA512') return compact;
  throw new TotpError('invalid_algorithm', '不支持的 TOTP 算法（仅支持 SHA1、SHA256、SHA512）');
}

function parseInteger(raw: string | null, fallback: number, min: number, max: number, code: TotpErrorCode, message: string): number {
  if (raw === null || raw.trim() === '') return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) throw new TotpError(code, message);
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new TotpError(code, message);
  return value;
}

/** Validates arbitrary TOTP fields and applies RFC 6238 defaults. */
export function normalizeTotpConfig(input: Partial<TotpConfig> & { secret: string }): TotpConfig {
  const secret = normalizeBase32Secret(input.secret);
  const algorithm = parseAlgorithm(input.algorithm ?? null);
  const digits = input.digits === undefined
    ? DEFAULT_TOTP_DIGITS
    : parseInteger(String(input.digits), DEFAULT_TOTP_DIGITS, 6, 8, 'invalid_digits', 'TOTP digits 必须为 6–8 的整数');
  const period = input.period === undefined
    ? DEFAULT_TOTP_PERIOD
    : parseInteger(String(input.period), DEFAULT_TOTP_PERIOD, 1, 3600, 'invalid_period', 'TOTP period 必须为 1–3600 的整数');
  const config: TotpConfig = { secret, algorithm, digits, period };
  const issuer = input.issuer?.trim();
  const account = input.account?.trim();
  if (issuer) config.issuer = issuer;
  if (account) config.account = account;
  return config;
}

function safeDecodeLabel(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new TotpError('invalid_uri', 'otpauth:// URI 的标签编码无效');
  }
}

/**
 * Parses an otpauth://totp/... URI.
 * Label issuer/account may be written as "Issuer:account"; an explicit issuer
 * query parameter takes precedence over the label prefix.
 */
export function parseOtpAuthUri(uri: string): TotpConfig {
  const trimmed = uri.trim();
  if (!trimmed) throw new TotpError('invalid_uri', 'otpauth:// URI 为空');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new TotpError('invalid_uri', 'otpauth:// URI 格式无效');
  }
  if (url.protocol.toLowerCase() !== 'otpauth:') {
    throw new TotpError('not_otpauth', 'TOTP 值不是 otpauth:// URI');
  }
  const type = url.hostname.toLowerCase();
  if (type !== 'totp') {
    throw new TotpError('unsupported_type', '仅支持 otpauth://totp/，不支持 HOTP 或其他类型');
  }

  const rawLabel = safeDecodeLabel(url.pathname.replace(/^\/+/, ''));
  let labelIssuer: string | undefined;
  let account: string | undefined;
  const colonIndex = rawLabel.indexOf(':');
  if (colonIndex >= 0) {
    labelIssuer = rawLabel.slice(0, colonIndex).trim() || undefined;
    account = rawLabel.slice(colonIndex + 1).trim() || undefined;
  } else {
    account = rawLabel.trim() || undefined;
  }

  const queryIssuer = url.searchParams.get('issuer')?.trim() || undefined;
  const secretRaw = url.searchParams.get('secret');
  if (!secretRaw) throw new TotpError('missing_secret', 'otpauth:// URI 缺少 secret 参数');

  const algorithm = parseAlgorithm(url.searchParams.get('algorithm'));
  const digits = parseInteger(
    url.searchParams.get('digits'),
    DEFAULT_TOTP_DIGITS,
    6,
    8,
    'invalid_digits',
    'TOTP digits 必须为 6–8 的整数',
  );
  const period = parseInteger(
    url.searchParams.get('period'),
    DEFAULT_TOTP_PERIOD,
    1,
    3600,
    'invalid_period',
    'TOTP period 必须为 1–3600 的整数',
  );
  const secret = normalizeBase32Secret(secretRaw);

  const config: TotpConfig = { secret, algorithm, digits, period };
  const issuer = queryIssuer ?? labelIssuer;
  if (issuer) config.issuer = issuer;
  if (account) config.account = account;
  return config;
}

/** Accepts an otpauth:// URI or a raw Base32 secret (Proton Pass compatibility). */
export function parseTotpValue(value: string): TotpConfig {
  const trimmed = value.trim();
  if (!trimmed) throw new TotpError('invalid_input', 'TOTP 值为空');
  if (/^otpauth:/i.test(trimmed)) return parseOtpAuthUri(trimmed);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    throw new TotpError('invalid_input', 'TOTP 值不是 otpauth:// URI 或 Base32 secret');
  }
  return normalizeTotpConfig({ secret: normalizeBase32Secret(trimmed) });
}

/** Builds an otpauth://totp/... provisioning URI from a stored TOTP configuration. */
export function toOtpAuthUri(
  totp: Pick<TotpConfig, 'secret' | 'algorithm' | 'digits' | 'period'> & { issuer?: string; account?: string },
  fallbackAccount = '',
): string {
  const labelAccount = totp.account?.trim() || fallbackAccount.trim() || 'account';
  const label = totp.issuer
    ? encodeURIComponent(totp.issuer) + ':' + encodeURIComponent(labelAccount)
    : encodeURIComponent(labelAccount);
  const params = new URLSearchParams();
  params.set('secret', totp.secret);
  if (totp.issuer) params.set('issuer', totp.issuer);
  params.set('algorithm', totp.algorithm);
  params.set('digits', String(totp.digits));
  params.set('period', String(totp.period));
  return 'otpauth://totp/' + label + '?' + params.toString();
}

export interface TotpSnapshot {
  code: string;
  counter: number;
  period: number;
  digits: number;
  /** Whole seconds until the current code expires (1..period). */
  remainingSeconds: number;
  /** Fraction of the period still remaining (0..1). */
  remainingFraction: number;
}

function counterToBytes(counter: bigint): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(8);
  let value = counter;
  for (let index = 7; index >= 0; index -= 1) {
    bytes[index] = Number(value & 0xffn);
    value >>= 8n;
  }
  return bytes;
}

/**
 * Generates an RFC 6238 TOTP code using WebCrypto HMAC at the supplied Unix
 * epoch second. The caller must pass the current time for live codes; nothing
 * is cached here, so a new period always produces a code from its own counter.
 */
export async function generateTotpCode(
  totp: Pick<TotpConfig, 'secret' | 'algorithm' | 'digits' | 'period'>,
  epochSeconds: number,
  cryptoImpl: Crypto = globalThis.crypto,
): Promise<string> {
  const config = normalizeTotpConfig(totp);
  if (!Number.isFinite(epochSeconds) || epochSeconds < 0) {
    throw new TotpError('invalid_period', 'TOTP 时间戳无效');
  }
  const counter = BigInt(Math.floor(epochSeconds / config.period));
  const key = await cryptoImpl.subtle.importKey(
    'raw',
    decodeBase32Secret(config.secret),
    { name: 'HMAC', hash: { name: HASH_NAMES[config.algorithm] } },
    false,
    ['sign'],
  );
  const signature = new Uint8Array(await cryptoImpl.subtle.sign('HMAC', key, counterToBytes(counter)));
  const offset = signature[signature.length - 1]! & 0x0f;
  const binary =
    ((signature[offset]! & 0x7f) << 24) |
    ((signature[offset + 1]! & 0xff) << 16) |
    ((signature[offset + 2]! & 0xff) << 8) |
    (signature[offset + 3]! & 0xff);
  const modulus = 10 ** config.digits;
  return (binary % modulus).toString().padStart(config.digits, '0');
}

/** Generates a live snapshot for the current instant (never uses a cached code). */
export async function generateTotpNow(
  totp: Pick<TotpConfig, 'secret' | 'algorithm' | 'digits' | 'period'>,
  nowMs: number = Date.now(),
  cryptoImpl: Crypto = globalThis.crypto,
): Promise<TotpSnapshot> {
  const epochSeconds = Math.floor(nowMs / 1000);
  const code = await generateTotpCode(totp, epochSeconds, cryptoImpl);
  const period = totp.period;
  const elapsed = ((epochSeconds % period) + period) % period;
  const remaining = period - elapsed;
  return {
    code,
    counter: Math.floor(epochSeconds / period),
    period,
    digits: totp.digits,
    remainingSeconds: remaining,
    remainingFraction: remaining / period,
  };
}
