import { appleProvider } from './apple';
import { chromeProvider } from './chrome';
import { cryptProvider } from './crypt';
import type { ProviderId, VaultProvider } from './types';

export type * from './types';
export { appleProvider, chromeProvider, cryptProvider };
export { CRYPT_BACKUP_FORMAT, CRYPT_BACKUP_VERSION, createCryptBackup, serializeCryptBackup } from './crypt';

/** Available import/export providers, in display order. */
export const PROVIDERS: readonly VaultProvider[] = [cryptProvider, appleProvider, chromeProvider];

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
