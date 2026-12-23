import { appleProvider } from './apple';
import { protonProvider } from './proton';
import type { ImportProvider, PlannedProvider } from './types';

export type * from './types';
export { appleProvider, protonProvider };

/** Providers that are available for import, in display order. */
export const PROVIDERS: readonly ImportProvider[] = [appleProvider, protonProvider];

/**
 * Reserved provider roadmap. These are intentionally not selectable yet;
 * add an ImportProvider implementation and register it in PROVIDERS.
 */
export const PLANNED_PROVIDERS: readonly PlannedProvider[] = [
  { id: 'chrome-edge', displayName: 'Chrome / Edge CSV', description: 'Chromium password export (name, url, username, password, note).', status: 'planned' },
  { id: 'firefox', displayName: 'Firefox CSV', description: 'Firefox logins export (url, username, password, httpRealm, formActionOrigin, ...).', status: 'planned' },
  { id: 'bitwarden', displayName: 'Bitwarden CSV', description: 'Bitwarden vault export (folder, favorite, type, name, notes, fields, ...).', status: 'planned' },
  { id: 'keepassxc', displayName: 'KeePassXC CSV', description: 'KeePassXC export (Group, Title, Username, Password, URL, Notes, TOTP, ...).', status: 'planned' },
];

export const AUTO_DETECT_THRESHOLD = 0.6;

export interface ProviderDetection {
  provider: ImportProvider;
  confidence: number;
}

export function getProvider(id: string): ImportProvider | undefined {
  return PROVIDERS.find((provider) => provider.id === id);
}

export function detectProviders(headers: string[], sampleRows: string[][]): ProviderDetection[] {
  return PROVIDERS.map((provider) => ({ provider, confidence: provider.detect(headers, sampleRows) }))
    .filter((entry) => entry.confidence > 0)
    .sort((a, b) => b.confidence - a.confidence || a.provider.id.localeCompare(b.provider.id));
}

/** Picks the highest-confidence provider when it clears the auto-detect threshold. */
export function autoDetectProvider(headers: string[], sampleRows: string[][]): ProviderDetection | null {
  const detected = detectProviders(headers, sampleRows);
  const top = detected[0];
  if (!top || top.confidence < AUTO_DETECT_THRESHOLD) return null;
  return top;
}
