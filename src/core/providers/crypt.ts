import { t } from '../i18n';
import { SchemaError, validateVault, VAULT_SCHEMA_VERSION } from '../schema';
import type { Vault } from '../schema';
import type { ImportedAccount, ProviderIssue, ProviderParseResult, VaultProvider } from './types';

export const CRYPT_BACKUP_FORMAT = 'crypt-backup' as const;
export const CRYPT_BACKUP_VERSION = 1 as const;

export interface CryptBackup {
  format: typeof CRYPT_BACKUP_FORMAT;
  formatVersion: typeof CRYPT_BACKUP_VERSION;
  exportedAt: string;
  vault: Vault;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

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

function detect(input: string): number {
  const trimmed = input.trim();
  if (!trimmed.startsWith('{')) return 0;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return 0;
  }
  if (!isRecord(parsed)) return 0;
  if (parsed.format === CRYPT_BACKUP_FORMAT && parsed.formatVersion === CRYPT_BACKUP_VERSION && isRecord(parsed.vault)) {
    return 1;
  }
  if (parsed.schemaVersion === VAULT_SCHEMA_VERSION && Array.isArray(parsed.accounts)) return 0.9;
  return 0;
}

function parse(input: string): ProviderParseResult {
  const accounts: ImportedAccount[] = [];
  const errors: ProviderIssue[] = [];
  const warnings: ProviderIssue[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    errors.push({ level: 'error', code: 'invalid_json', message: t('core.provider.invalid_json') });
    return { accounts, warnings, errors, skipped: 0, rowCount: 0 };
  }
  if (!isRecord(parsed)) {
    errors.push({ level: 'error', code: 'not_crypt', message: t('core.provider.not_crypt') });
    return { accounts, warnings, errors, skipped: 0, rowCount: 0 };
  }
  let vaultRaw: unknown;
  if (parsed.format !== undefined || parsed.formatVersion !== undefined) {
    if (parsed.format !== CRYPT_BACKUP_FORMAT) {
      errors.push({ level: 'error', code: 'not_crypt', message: t('core.provider.not_crypt_format') });
      return { accounts, warnings, errors, skipped: 0, rowCount: 0 };
    }
    if (parsed.formatVersion !== CRYPT_BACKUP_VERSION) {
      errors.push({ level: 'error', code: 'unsupported_version', message: t('core.provider.unsupported_version') });
      return { accounts, warnings, errors, skipped: 0, rowCount: 0 };
    }
    vaultRaw = parsed.vault;
  } else {
    vaultRaw = parsed;
  }
  let vault: Vault;
  try {
    vault = validateVault(vaultRaw);
  } catch (error) {
    const detail = error instanceof SchemaError ? error.message : t('common.invalidFormat');
    errors.push({ level: 'error', code: 'invalid_vault', message: t('core.provider.invalid_vault', { detail }) });
    return { accounts, warnings, errors, skipped: 0, rowCount: 0 };
  }
  for (const account of vault.accounts) {
    const entry: ImportedAccount = {
      id: account.id,
      title: account.title,
      username: account.username,
      password: account.password,
      urls: [...account.urls],
    };
    if (account.totp) entry.totp = { ...account.totp };
    if (account.notes !== undefined) entry.notes = account.notes;
    if (account.tags !== undefined) entry.tags = [...account.tags];
    accounts.push(entry);
  }
  return { accounts, warnings, errors, skipped: 0, rowCount: vault.accounts.length };
}

function serialize(vault: Vault): string {
  return serializeCryptBackup(createCryptBackup(vault));
}

export const cryptProvider: VaultProvider = {
  id: 'crypt',
  get displayName() {
    return t('provider.crypt.name');
  },
  get description() {
    return t('provider.crypt.desc');
  },
  kind: 'json',
  accept: '.json,application/json',
  exportFileBase: 'crypt-backup',
  exportExtension: 'json',
  importsTotp: true,
  importsTags: true,
  detect,
  parse,
  serialize,
};
