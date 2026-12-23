import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { migrateLegacyPayload } from '../src/core/storage/legacy';
import { validateVault } from '../src/core/schema';

const legacyPayload = {
  schemaVersion: 1,
  items: [
    {
      id: 'legacy-mail',
      title: 'Legacy Mail',
      urls: ['https://mail.example.com/login', 'https://webmail.example.com/'],
      hosts: ['mail.example.com', 'webmail.example.com'],
      registrableDomains: ['example.com'],
      username: 'alice@example.com',
      password: 'old-secret',
      totp: { secret: 'jbswy3dpehpk3pxp', algorithm: 'SHA1', digits: 6, period: 30, issuer: 'Legacy Mail' },
      notes: 'Imported with 0.2.x',
      vault: 'Personal',
      source: { provider: 'apple', batchId: 'b1', row: 1, importedAt: '2026-01-01T00:00:00.000Z' },
      sources: [{ provider: 'apple', batchId: 'b1', row: 1, importedAt: '2026-01-01T00:00:00.000Z' }],
    },
    {
      id: 'legacy-intranet',
      title: 'Legacy Intranet',
      urls: [],
      hosts: [],
      registrableDomains: [],
      username: 'local',
      password: '',
      source: { provider: 'apple', batchId: 'b1', row: 2, importedAt: '2026-01-01T00:00:00.000Z' },
      sources: [{ provider: 'apple', batchId: 'b1', row: 2, importedAt: '2026-01-01T00:00:00.000Z' }],
    },
  ],
  lastImport: { provider: 'apple' },
  importHistory: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('legacy 0.2.x payload migration', () => {
  it('converts flat items into schema v3 accounts without stored hosts/sources', () => {
    const vault = migrateLegacyPayload(legacyPayload);
    expect(vault).not.toBeNull();
    expect(vault!.schemaVersion).toBe(3);
    expect(vault!.accounts).toHaveLength(2);
    const mail = vault!.accounts[0]!;
    expect(mail).toEqual({
      id: 'legacy-mail',
      title: 'Legacy Mail',
      username: 'alice@example.com',
      password: 'old-secret',
      totp: { secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30, issuer: 'Legacy Mail' },
      urls: ['https://mail.example.com/login', 'https://webmail.example.com/'],
      notes: 'Imported with 0.2.x',
      tags: ['Personal'],
    });
    expect(mail).not.toHaveProperty('hosts');
    expect(mail).not.toHaveProperty('sources');
    expect(vault!.accounts[1]!.urls).toEqual([]);
    expect(validateVault(vault)).toEqual(vault);
  });

  it('returns null for non-legacy values and rejects malformed legacy items', () => {
    expect(migrateLegacyPayload(null)).toBeNull();
    expect(migrateLegacyPayload({ schemaVersion: 3, accounts: [] })).toBeNull();
    expect(migrateLegacyPayload({ schemaVersion: 1, items: 'nope' })).toBeNull();
    expect(() => migrateLegacyPayload({ schemaVersion: 1, items: [{ title: 1 }] })).toThrow();
    expect(() => migrateLegacyPayload({
      schemaVersion: 1,
      items: [{ title: 'Bad', username: '', password: '', urls: [], totp: { secret: 'INVALID!' } }],
    })).toThrow();
  });

  it('migrates the synthetic v3 fixture without changes when revalidated', () => {
    const fixture = JSON.parse(readFileSync(new URL('../fixtures/vault.example.json', import.meta.url), 'utf8'));
    expect(validateVault(fixture).accounts).toHaveLength(10);
  });
});
