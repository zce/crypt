import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseCsv } from '../src/core/csv';
import { appleProvider } from '../src/core/providers';
import { parseOtpAuthUri } from '../src/core/totp';
import {
  APPLE_CSV_HEADERS,
  createCryptBackup,
  CRYPT_BACKUP_FORMAT,
  CRYPT_BACKUP_VERSION,
  serializeCryptBackup,
  toApplePasswordsCsv,
  toOtpAuthUri,
} from '../src/prototype/export';
import { validateVault } from '../src/prototype/schema';
import type { Vault } from '../src/prototype/schema';

const exampleRaw: unknown = JSON.parse(readFileSync(new URL('../fixtures/vault.example.json', import.meta.url), 'utf8'));
const vault: Vault = validateVault(exampleRaw);

describe('Apple Passwords CSV export', () => {
  it('builds otpauth URIs that parse back to the same TOTP parameters', () => {
    const totp = { secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA256' as const, digits: 8, period: 60, issuer: 'Example Shop', account: 'alice@example.com' };
    const uri = toOtpAuthUri(totp);
    expect(uri.startsWith('otpauth://totp/Example%20Shop:alice%40example.com?')).toBe(true);
    expect(parseOtpAuthUri(uri)).toEqual(totp);

    const withoutLabels = { secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1' as const, digits: 6, period: 30 };
    expect(parseOtpAuthUri(toOtpAuthUri(withoutLabels, 'octocat'))).toEqual({ ...withoutLabels, account: 'octocat' });
  });

  it('emits the Apple header and RFC 4180 rows with CRLF line endings', () => {
    const csv = toApplePasswordsCsv(vault);
    expect(csv.endsWith('\r\n')).toBe(true);
    const table = parseCsv(csv);
    expect(table.errors).toEqual([]);
    expect(table.headers).toEqual(APPLE_CSV_HEADERS.map((header) => header.toLowerCase()));
    expect(table.rawHeaders).toEqual([...APPLE_CSV_HEADERS]);
    expect(table.records).toHaveLength(vault.accounts.length);

    const shop = table.records.find((record) => record.values.title === 'Example Shop Personal')!;
    expect(shop.values.url).toBe('https://shop.example.co.uk/account');
    expect(shop.values.username).toBe('alice@example.com');
    expect(shop.values.password).toBe('synthetic-shop-personal-pass');
    expect(shop.values.otpauth).toContain('issuer=Example+Shop');
    expect(shop.values.otpauth).toContain('secret=JBSWY3DPEHPK3PXP');
  });

  it('quotes commas, quotes and newlines in passwords and notes', () => {
    const tricky: Vault = validateVault({
      schemaVersion: 3,
      accounts: [
        {
          id: 'tricky',
          title: 'Comma, "Quote" Shop',
          username: 'user,name',
          password: 'p@ss,"word"\nline2',
          notes: 'line1, with comma\nline2 "quoted"',
          urls: ['https://example.com/login'],
        },
      ],
    });
    const csv = toApplePasswordsCsv(tricky);
    const table = parseCsv(csv);
    expect(table.errors).toEqual([]);
    const row = table.records[0]!;
    expect(row.values.title).toBe('Comma, "Quote" Shop');
    expect(row.values.username).toBe('user,name');
    expect(row.values.password).toBe('p@ss,"word"\nline2');
    expect(row.values.notes).toBe('line1, with comma\nline2 "quoted"');
  });

  it('puts extra URLs in Notes and omits TOTP when absent', () => {
    const table = parseCsv(toApplePasswordsCsv(vault));
    const sso = table.records.find((record) => record.values.title === 'Example SSO')!;
    expect(sso.values.url).toBe('https://example.com/login');
    expect(sso.values.notes).toContain('One login used across example.com');
    expect(sso.values.notes).toContain('Other URLs:\nhttps://sso.example.net/auth');
    expect(sso.values.otpauth).toBe('');

    const pages = table.records.find((record) => record.values.title === 'GitHub Pages')!;
    expect(pages.values.otpauth).toBe('');

    const intranet = table.records.find((record) => record.values.title === 'Intranet Legacy')!;
    expect(intranet.values.url).toBe('');
    expect(intranet.values.otpauth).toBe('');
  });

  it('round-trips through the existing Apple provider: title, primary URL, username, password and TOTP survive', () => {
    const table = parseCsv(toApplePasswordsCsv(vault));
    expect(appleProvider.detect(table.headers, table.sampleRows)).toBe(1);
    const parsed = appleProvider.parse(table.records, {
      batchId: 'export-roundtrip',
      importedAt: '2026-02-01T00:00:00.000Z',
      fileName: 'crypt-apple-passwords.csv',
      headers: table.headers,
    });
    expect(parsed.errors).toEqual([]);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.items).toHaveLength(vault.accounts.length);

    for (const account of vault.accounts) {
      const item = parsed.items.find((entry) => entry.title === account.title)!;
      expect(item.username).toBe(account.username);
      expect(item.password).toBe(account.password);
      expect(item.urls).toEqual(account.urls.length > 0 ? [account.urls[0]] : []);
      if (account.totp) {
        expect(item.totp).toBeDefined();
        expect(item.totp!.secret).toBe(account.totp.secret);
        expect(item.totp!.algorithm).toBe(account.totp.algorithm);
        expect(item.totp!.digits).toBe(account.totp.digits);
        expect(item.totp!.period).toBe(account.totp.period);
        if (account.totp.issuer) expect(item.totp!.issuer).toBe(account.totp.issuer);
      } else {
        expect(item.totp).toBeUndefined();
      }
    }
    // Apple CSV is lossy for extra URLs and tags; extra URLs remain visible in notes.
    const ssoItem = parsed.items.find((entry) => entry.title === 'Example SSO')!;
    expect(ssoItem.urls).toEqual(['https://example.com/login']);
    expect(ssoItem.notes).toContain('https://sso.example.net/auth');
  });

  it('handles an empty vault and rejects invalid input via schema validation', () => {
    expect(toApplePasswordsCsv({ schemaVersion: 3, accounts: [] })).toBe('Title,URL,Username,Password,Notes,OTPAUTH\r\n');
    expect(() => toApplePasswordsCsv({ schemaVersion: 2, accounts: [] } as never)).toThrow();
  });
});

describe('Crypt JSON backup export', () => {
  it('creates a versioned lossless backup envelope', () => {
    const exportedAt = '2026-02-01T12:34:56.000Z';
    const backup = createCryptBackup(vault, exportedAt);
    expect(backup.format).toBe(CRYPT_BACKUP_FORMAT);
    expect(backup.formatVersion).toBe(CRYPT_BACKUP_VERSION);
    expect(backup.exportedAt).toBe(exportedAt);
    expect(backup.vault).toEqual(vault);
    expect(backup.vault).not.toBe(vault);

    const text = serializeCryptBackup(backup);
    expect(text.endsWith('\n')).toBe(true);
    const parsed = JSON.parse(text);
    expect(parsed).toEqual(backup);
    // Lossless: multi-URL SSO account, tags, empty URLs, TOTP-only and notes are all preserved.
    const sso = parsed.vault.accounts.find((account: { id: string }) => account.id === 'acct-sso');
    expect(sso.urls).toEqual(['https://example.com/login', 'https://sso.example.net/auth']);
    expect(sso.tags).toEqual(['work']);
    const intranet = parsed.vault.accounts.find((account: { id: string }) => account.id === 'acct-intranet-legacy');
    expect(intranet.urls).toEqual([]);
    const otpOnly = parsed.vault.accounts.find((account: { id: string }) => account.id === 'acct-otp-only');
    expect(otpOnly.username).toBe('');
    expect(otpOnly.password).toBe('');
    expect(otpOnly.totp.secret).toBe('JBSWY3DPEHPK3PXP');
  });

  it('defaults exportedAt to an ISO timestamp and rejects invalid vaults', () => {
    const backup = createCryptBackup(vault);
    expect(Number.isNaN(Date.parse(backup.exportedAt))).toBe(false);
    expect(() => createCryptBackup({ schemaVersion: 2, accounts: [] } as never)).toThrow();
  });
});
