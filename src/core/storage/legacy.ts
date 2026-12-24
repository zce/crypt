import { t } from '../i18n';
import type { Account, Vault } from '../schema';
import { VAULT_SCHEMA_VERSION, validateVault } from '../schema';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Converts the 0.2.x flat payload ({ schemaVersion: 1, items: VaultItem[] })
 * into a schema v3 vault. Returns null when the value is not a legacy payload.
 * Throws when it claims to be legacy data but is malformed.
 */
export function migrateLegacyPayload(raw: unknown): Vault | null {
  if (!isRecord(raw) || raw.schemaVersion !== 1 || !Array.isArray(raw.items)) return null;
  const ids = new Set<string>();
  const accounts: Account[] = [];
  raw.items.forEach((entry, index) => {
    if (!isRecord(entry)) throw new Error(t('core.storage.legacy_entry_format'));
    if (typeof entry.title !== 'string' || typeof entry.username !== 'string' || typeof entry.password !== 'string') {
      throw new Error(t('core.storage.legacy_missing'));
    }
    let id = typeof entry.id === 'string' && entry.id.trim() !== '' ? entry.id.trim() : 'legacy-' + (index + 1);
    while (ids.has(id)) id = 'legacy-' + (index + 1) + '-' + Math.random().toString(36).slice(2, 8);
    ids.add(id);
    const urls = Array.isArray(entry.urls)
      ? entry.urls.filter((url): url is string => typeof url === 'string' && url.trim() !== '').map((url) => url.trim())
      : [];
    const account: Record<string, unknown> = {
      id,
      title: entry.title,
      username: entry.username,
      password: entry.password,
      urls,
    };
    if (entry.totp !== undefined) account.totp = entry.totp;
    if (typeof entry.notes === 'string' && entry.notes !== '') account.notes = entry.notes;
    if (typeof entry.vault === 'string' && entry.vault.trim() !== '') account.tags = [entry.vault.trim()];
    accounts.push(account as unknown as Account);
  });
  return validateVault({ schemaVersion: VAULT_SCHEMA_VERSION, accounts });
}
