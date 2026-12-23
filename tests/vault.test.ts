import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildImportPreview } from '../src/core/import/preview';
import { getProvider } from '../src/core/providers';
import { applyImportToPayload, createEmptyPayload, IMPORT_HISTORY_LIMIT, validateVaultPayload, VaultFormatError } from '../src/core/vault';

const T0 = '2026-02-01T00:00:00.000Z';
const T1 = '2026-02-02T00:00:00.000Z';

function fixture(name: string): string {
  return readFileSync(new URL('../fixtures/' + name, import.meta.url), 'utf8');
}

function applePreview(existingItems: ReturnType<typeof createEmptyPayload>['items'], importedAt = T0) {
  return buildImportPreview({
    text: fixture('apple-sample.csv'),
    fileName: 'apple-sample.csv',
    provider: getProvider('apple')!,
    existingItems,
    batchId: 'batch-' + importedAt,
    importedAt,
  });
}

describe('local vault payload helpers', () => {
  it('creates an empty payload and validates round-tripped data', () => {
    const empty = createEmptyPayload(T0);
    expect(validateVaultPayload(JSON.parse(JSON.stringify(empty)))).toEqual(empty);
    const preview = applePreview([]);
    const payload = applyImportToPayload(empty, preview, T0);
    const restored = validateVaultPayload(structuredClone(payload));
    expect(restored.items).toHaveLength(5);
    expect(restored.lastImport?.providerName).toBe('Apple Passwords');
    expect(restored.items[0]!.password).toBe('synthetic-apple-mail-1');
  });

  it('rejects malformed payloads with VaultFormatError instead of silently trusting stored data', () => {
    expect(() => validateVaultPayload(null)).toThrow(VaultFormatError);
    expect(() => validateVaultPayload({ schemaVersion: 2, items: [] })).toThrow(VaultFormatError);
    expect(() => validateVaultPayload({ ...createEmptyPayload(T0), items: 'oops' })).toThrow(VaultFormatError);
    const payload = applyImportToPayload(createEmptyPayload(T0), applePreview([]), T0);
    const broken = structuredClone(payload) as unknown as { items: Array<Record<string, unknown>> };
    broken.items[0]!.totp = { secret: 'not-base32!' };
    expect(() => validateVaultPayload(broken)).toThrow(VaultFormatError);
    const badSource = structuredClone(payload) as unknown as { items: Array<Record<string, unknown>> };
    badSource.items[0]!.sources = [];
    expect(() => validateVaultPayload(badSource)).toThrow(VaultFormatError);
  });

  it('appends import summaries and caps history at the configured limit', () => {
    let payload = createEmptyPayload(T0);
    for (let index = 0; index < IMPORT_HISTORY_LIMIT + 3; index += 1) {
      const at = new Date(Date.parse(T0) + index * 60_000).toISOString();
      const preview = applePreview(payload.items, at);
      payload = applyImportToPayload(payload, preview, at);
    }
    expect(payload.importHistory).toHaveLength(IMPORT_HISTORY_LIMIT);
    expect(payload.lastImport?.provider).toBe('apple');
    expect(payload.createdAt).toBe(T0);
    expect(payload.updatedAt > T0).toBe(true);
    expect(payload.items).toHaveLength(5);
  });

  it('refuses to apply a blocked preview', () => {
    const preview = buildImportPreview({
      text: 'foo,bar\n1,2\n',
      fileName: 'bad.csv',
      provider: getProvider('apple')!,
      existingItems: [],
      batchId: 'b',
      importedAt: T0,
    });
    expect(preview.canCommit).toBe(false);
    expect(() => applyImportToPayload(createEmptyPayload(T0), preview, T1)).toThrow();
  });
});
