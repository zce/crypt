import { appleProvider, serializeAppleCsvSplit } from './apple';
import { chromeProvider } from './chrome';
import { cryptProvider } from './crypt';
import type { ProviderId, VaultProvider } from './types';
import type { Vault } from '../schema';

export type * from './types';
export { appleProvider, chromeProvider, cryptProvider, serializeAppleCsvSplit };
export { CRYPT_BACKUP_FORMAT, CRYPT_BACKUP_VERSION, createCryptBackup, serializeCryptBackup } from './crypt';

/** Available import/export providers, in display order. */
export const PROVIDERS: readonly VaultProvider[] = [cryptProvider, appleProvider, chromeProvider];

export interface ExportFormat {
  id: string;
  displayName: string;
  description: string;
  exportFileBase: string;
  exportExtension: 'json' | 'csv';
  serialize(vault: Vault): string;
}

/** Export choices shown in the panel menu. */
export const EXPORT_FORMATS: readonly ExportFormat[] = [
  {
    id: cryptProvider.id,
    displayName: cryptProvider.displayName,
    description: '完整保留 Vault v3 的明文备份',
    exportFileBase: cryptProvider.exportFileBase,
    exportExtension: cryptProvider.exportExtension,
    serialize: cryptProvider.serialize,
  },
  {
    id: appleProvider.id,
    displayName: appleProvider.displayName,
    description: 'Title, URL, Username, Password, Notes, OTPAuth',
    exportFileBase: appleProvider.exportFileBase,
    exportExtension: appleProvider.exportExtension,
    serialize: appleProvider.serialize,
  },
  {
    id: 'apple-split',
    displayName: 'Apple Passwords CSV（按 URL 拆分）',
    description: '每个 URL 一行，重复其余字段',
    exportFileBase: 'crypt-apple-passwords-split',
    exportExtension: 'csv',
    serialize: serializeAppleCsvSplit,
  },
  {
    id: chromeProvider.id,
    displayName: chromeProvider.displayName,
    description: 'name, url, username, password, note（不含 TOTP）',
    exportFileBase: chromeProvider.exportFileBase,
    exportExtension: chromeProvider.exportExtension,
    serialize: chromeProvider.serialize,
  },
];

export function getExportFormat(id: string): ExportFormat | undefined {
  return EXPORT_FORMATS.find((format) => format.id === id);
}

export const AUTO_DETECT_THRESHOLD = 0.6;

export interface ProviderDetection {
  provider: VaultProvider;
  confidence: number;
}

export function getProvider(id: string): VaultProvider | undefined {
  return PROVIDERS.find((provider) => provider.id === id);
}

export function detectProviders(input: string): ProviderDetection[] {
  return PROVIDERS.map((provider) => ({ provider, confidence: provider.detect(input) }))
    .filter((entry) => entry.confidence > 0)
    .sort((a, b) => b.confidence - a.confidence || a.provider.id.localeCompare(b.provider.id));
}

export function autoDetectProvider(input: string): ProviderDetection | null {
  const top = detectProviders(input)[0];
  if (!top || top.confidence < AUTO_DETECT_THRESHOLD) return null;
  return top;
}

/** Picks a provider by explicit id, or auto-detects; falls back to the given provider when requested. */
export function resolveImportProvider(input: string, preferredId?: ProviderId | 'auto'): { provider: VaultProvider; detected: boolean } | null {
  if (preferredId && preferredId !== 'auto') {
    const provider = getProvider(preferredId);
    return provider ? { provider, detected: false } : null;
  }
  const detected = autoDetectProvider(input);
  return detected ? { provider: detected.provider, detected: true } : null;
}
