import { t } from '../i18n';
import { appleProvider } from './apple';
import { chromeProvider } from './chrome';
import { cryptProvider } from './crypt';
import type { VaultProvider } from './types';
import type { Vault } from '../schema';

export type * from './types';
export { appleProvider, chromeProvider, cryptProvider };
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
    get displayName() {
      return cryptProvider.displayName;
    },
    get description() {
      return t('export.crypt.desc');
    },
    exportFileBase: cryptProvider.exportFileBase,
    exportExtension: cryptProvider.exportExtension,
    serialize: cryptProvider.serialize,
  },
  {
    id: appleProvider.id,
    get displayName() {
      return appleProvider.displayName;
    },
    get description() {
      return t('export.apple.desc');
    },
    exportFileBase: appleProvider.exportFileBase,
    exportExtension: appleProvider.exportExtension,
    serialize: appleProvider.serialize,
  },
  {
    id: chromeProvider.id,
    get displayName() {
      return chromeProvider.displayName;
    },
    get description() {
      return t('export.chrome.desc');
    },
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
