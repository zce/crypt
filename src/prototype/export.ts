import { encodeCsvField } from '../core/csv';
import { validateVault } from './schema';
import type { Account, TotpSecret, Vault } from './schema';

export const APPLE_CSV_HEADERS = ['Title', 'URL', 'Username', 'Password', 'Notes', 'OTPAUTH'] as const;

export const CRYPT_BACKUP_FORMAT = 'crypt-backup' as const;
export const CRYPT_BACKUP_VERSION = 1 as const;

/** Lossless plaintext backup format for Crypt's own vaults. */
export interface CryptBackup {
  format: typeof CRYPT_BACKUP_FORMAT;
  formatVersion: typeof CRYPT_BACKUP_VERSION;
  exportedAt: string;
  vault: Vault;
}

/** Builds an otpauth://totp/... provisioning URI from a stored TOTP configuration. */
export function toOtpAuthUri(totp: TotpSecret, fallbackAccount = ''): string {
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

function appleNotes(account: Account): string {
  let notes = account.notes ?? '';
  const extraUrls = account.urls.slice(1);
  if (extraUrls.length > 0) {
    if (notes) notes += '\n\n';
    notes += 'Other URLs:\n' + extraUrls.join('\n');
  }
  return notes;
}

/**
 * Exports the current vault in Apple Passwords CSV format
 * (Title, URL, Username, Password, Notes, OTPAUTH), RFC 4180 quoted, CRLF rows.
 *
 * Apple's CSV has a single URL column, so only urls[0] goes into URL. Extra URLs
 * are appended to Notes under "Other URLs:" for reference. Tags cannot be
 * represented and are intentionally omitted. Use the JSON backup for lossless
 * export.
 */
export function toApplePasswordsCsv(input: Vault): string {
  const vault = validateVault(input);
  const lines: string[] = [APPLE_CSV_HEADERS.map((header) => encodeCsvField(header)).join(',')];
  for (const account of vault.accounts) {
    const otp = account.totp ? toOtpAuthUri(account.totp, account.username || account.title) : '';
    const row = [
      account.title,
      account.urls[0] ?? '',
      account.username,
      account.password,
      appleNotes(account),
      otp,
    ];
    lines.push(row.map((value) => encodeCsvField(value)).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

/** Creates a lossless plaintext Crypt backup of the current vault. */
export function createCryptBackup(input: Vault, exportedAt: string = new Date().toISOString()): CryptBackup {
  return {
    format: CRYPT_BACKUP_FORMAT,
    formatVersion: CRYPT_BACKUP_VERSION,
    exportedAt,
    vault: validateVault(input),
  };
}

export function serializeCryptBackup(backup: CryptBackup): string {
  const normalized: CryptBackup = {
    format: CRYPT_BACKUP_FORMAT,
    formatVersion: CRYPT_BACKUP_VERSION,
    exportedAt: backup.exportedAt,
    vault: validateVault(backup.vault),
  };
  return JSON.stringify(normalized, null, 2) + '\n';
}
