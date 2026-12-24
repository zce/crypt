import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseCsv } from '../src/core/csv';
import { parseOtpAuthUri } from '../src/core/totp';
import { autoDetectProvider, detectProviders, EXPORT_FORMATS, getProvider, PROVIDERS } from '../src/core/providers';
import { appleProvider, serializeAppleCsvSplit } from '../src/core/providers/apple';
import { chromeProvider } from '../src/core/providers/chrome';
import { CRYPT_BACKUP_FORMAT, CRYPT_BACKUP_VERSION, createCryptBackup, cryptProvider, serializeCryptBackup } from '../src/core/providers/crypt';
import { validateVault } from '../src/core/schema';
import type { Vault } from '../src/core/schema';

const appleCsv = readFileSync(new URL('../fixtures/apple-sample.csv', import.meta.url), 'utf8');
const chromeCsv = readFileSync(new URL('../fixtures/chrome-sample.csv', import.meta.url), 'utf8');
const exampleVault: Vault = validateVault(JSON.parse(readFileSync(new URL('../fixtures/vault.example.json', import.meta.url), 'utf8')));

const trickyVault: Vault = validateVault({
  schemaVersion: 3,
  accounts: [
    {
      id: 'tricky',
      title: 'Comma, "Quote" Shop',
      username: 'user,name',
      password: 'p@ss,"word"\nline2',
      notes: 'line1, with comma\nline2 "quoted"',
      urls: ['https://example.com/login', 'https://sso.example.net/auth'],
      tags: ['work'],
      totp: { secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA256', digits: 8, period: 60, issuer: 'Example Shop', account: 'alice@example.com' },
    },
    { id: 'empty-urls', title: 'Intranet', username: 'alice-local', password: '', urls: [] },
  ],
});

describe('provider registry and detection', () => {
  it('registers Crypt, Apple and Chrome providers only', () => {
    expect(PROVIDERS.map((provider) => provider.id)).toEqual(['crypt', 'apple', 'chrome']);
    expect(getProvider('apple')?.displayName).toBe('Apple Passwords CSV');
    expect(getProvider('chrome')?.displayName).toBe('Chrome / Edge CSV');
    expect(getProvider('crypt')?.displayName).toBe('Crypt 备份（JSON）');
    expect(getProvider('proton')).toBeUndefined();
    expect(EXPORT_FORMATS.map((format) => format.id)).toEqual(['crypt', 'apple', 'apple-split', 'chrome']);
    expect(EXPORT_FORMATS.find((format) => format.id === 'apple-split')?.displayName).toContain('按 URL 拆分');
  });

  it('auto-detects Crypt backup JSON, raw Vault JSON, Apple CSV and Chrome CSV', () => {
    const backup = serializeCryptBackup(createCryptBackup(exampleVault, '2026-02-01T00:00:00.000Z'));
    expect(autoDetectProvider(backup)?.provider.id).toBe('crypt');
    expect(autoDetectProvider(JSON.stringify(exampleVault))?.provider.id).toBe('crypt');
    expect(autoDetectProvider(appleCsv)?.provider.id).toBe('apple');
    expect(autoDetectProvider(chromeCsv)?.provider.id).toBe('chrome');
    expect(autoDetectProvider('foo,bar\n1,2\n')).toBeNull();
    expect(detectProviders('not json').map((entry) => entry.provider.id)).toEqual([]);
  });
});

describe('Apple Passwords CSV provider', () => {
  it('parses the synthetic fixture with TOTP, notes, URL-less row and multi-line fields', () => {
    const result = appleProvider.parse(appleCsv);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.skipped).toBe(0);
    expect(result.rowCount).toBe(5);
    expect(result.accounts).toHaveLength(5);

    const mail = result.accounts.find((account) => account.title === 'Example Mail')!;
    expect(mail.username).toBe('alice@example.com');
    expect(mail.password).toBe('synthetic-apple-mail-1');
    expect(mail.urls).toEqual(['https://mail.example.com']);
    expect(mail.notes).toContain('Recovery codes are stored offline.');
    expect(mail.totp?.secret).toBe('JBSWY3DPEHPK3PXP');
    expect(mail.totp?.issuer).toBe('Example Mail');

    const shop = result.accounts.find((account) => account.title === 'Example Shop')!;
    expect(shop.password).toBe('synthetic-shop-pass,with "quotes"');
    expect(shop.notes).toContain('second line, with a comma.');
    expect(shop.totp?.algorithm).toBe('SHA256');

    const forum = result.accounts.find((account) => account.title === 'Example Forum')!;
    expect(forum.totp).toBeUndefined();
    const legacy = result.accounts.find((account) => account.title === 'Intranet Legacy')!;
    expect(legacy.urls).toEqual([]);
    expect(legacy.notes).toContain('No URL on purpose; still searchable.');
  });

  it('warns on invalid OTPAuth/URL without leaking secrets and keeps the row', () => {
    const csv = 'Title,URL,Username,Password,Notes,OTPAUTH\nBad,not a url,alice,secret-pass,note,otpauth://totp/Bad?secret=INVALIDSECRET!\n, https://ok.example.com ,bob,pw,,\n';
    const result = appleProvider.parse(csv);
    expect(result.errors).toEqual([]);
    expect(result.accounts).toHaveLength(2);
    expect(result.warnings.map((warning) => warning.code).sort()).toEqual(['invalid_totp', 'invalid_url']);
    const messages = result.warnings.map((warning) => warning.message).join('\n');
    expect(messages).not.toContain('INVALIDSECRET');
    expect(messages).not.toContain('secret-pass');
    expect(result.accounts[0]!.totp).toBeUndefined();
    expect(result.accounts[1]!.urls).toEqual(['https://ok.example.com']);
    expect(result.accounts[1]!.title).toBe('ok.example.com');
  });

  it('reports missing columns and malformed CSV as errors', () => {
    const missing = appleProvider.parse('Title,URL,Username,Password\nA,https://a.example.com,u,super-secret-value\n');
    expect(missing.accounts).toEqual([]);
    expect(missing.errors[0]?.code).toBe('missing_columns');
    expect(missing.errors[0]?.message).toContain('notes');
    expect(missing.errors[0]?.message).not.toContain('super-secret-value');
    const malformed = appleProvider.parse('Title,URL,Username,Password,Notes,OTPAUTH\n"unterminated,https://a.example.com,u,p,,\n');
    expect(malformed.errors.some((error) => error.code === 'unterminated_quote')).toBe(true);
  });

  it('skips completely empty rows and counts them', () => {
    const csv = 'Title,URL,Username,Password,Notes,OTPAUTH\n,,,,,\nOk,https://ok.example.com,u,p,,\n';
    const result = appleProvider.parse(csv);
    expect(result.accounts).toHaveLength(1);
    expect(result.skipped).toBe(0);
    expect(result.rowCount).toBe(1);
  });

  it('exports RFC 4180 CSV with Apple headers, CRLF, extra URLs in Notes and otpauth URIs', () => {
    const csv = appleProvider.serialize(trickyVault);
    expect(csv.endsWith('\r\n')).toBe(true);
    const table = parseCsv(csv);
    expect(table.errors).toEqual([]);
    expect(table.rawHeaders).toEqual(['Title', 'URL', 'Username', 'Password', 'Notes', 'OTPAUTH']);
    expect(table.records).toHaveLength(2);
    const shop = table.records.find((record) => record.values.title === 'Comma, "Quote" Shop')!;
    expect(shop.values.url).toBe('https://example.com');
    expect(shop.values.username).toBe('user,name');
    expect(shop.values.password).toBe('p@ss,"word"\nline2');
    expect(shop.values.notes).toContain('line1, with comma\nline2 "quoted"');
    expect(shop.values.notes).toContain('Other URLs:\nhttps://sso.example.net');
    expect(parseOtpAuthUri(shop.values.otpauth!)).toEqual({
      secret: 'JBSWY3DPEHPK3PXP',
      algorithm: 'SHA256',
      digits: 8,
      period: 60,
      issuer: 'Example Shop',
      account: 'alice@example.com',
    });
    const empty = table.records.find((record) => record.values.title === 'Intranet')!;
    expect(empty.values.url).toBe('');
    expect(empty.values.otpauth).toBe('');
    expect(appleProvider.serialize({ schemaVersion: 3, accounts: [] })).toBe('Title,URL,Username,Password,Notes,OTPAUTH\r\n');
  });

  it('round-trips exported Apple CSV: title, primary URL, username, password and TOTP survive', () => {
    const parsed = appleProvider.parse(appleProvider.serialize(exampleVault));
    expect(parsed.errors).toEqual([]);
    expect(parsed.accounts).toHaveLength(exampleVault.accounts.length);
    for (const original of exampleVault.accounts) {
      const imported = parsed.accounts.find((account) => account.title === original.title)!;
      expect(imported.username).toBe(original.username);
      expect(imported.password).toBe(original.password);
      expect(imported.urls).toEqual(original.urls.length > 0 ? [original.urls[0]] : []);
      if (original.totp) {
        expect(imported.totp).toBeDefined();
        expect(imported.totp!.secret).toBe(original.totp.secret);
        expect(imported.totp!.algorithm).toBe(original.totp.algorithm);
        expect(imported.totp!.digits).toBe(original.totp.digits);
        expect(imported.totp!.period).toBe(original.totp.period);
        if (original.totp.issuer) expect(imported.totp!.issuer).toBe(original.totp.issuer);
      } else {
        expect(imported.totp).toBeUndefined();
      }
    }
    const sso = parsed.accounts.find((account) => account.title === 'Example SSO')!;
    expect(sso.urls).toEqual(['https://example.com']);
    expect(sso.notes).toContain('Other URLs:\nhttps://sso.example.net');
  });

  it('split export emits one row per URL with repeated fields and no Other URLs note', () => {
    const csv = serializeAppleCsvSplit(trickyVault);
    const table = parseCsv(csv);
    expect(table.errors).toEqual([]);
    expect(table.rawHeaders).toEqual(['Title', 'URL', 'Username', 'Password', 'Notes', 'OTPAUTH']);
    expect(table.records).toHaveLength(3);
    const shopRows = table.records.filter((record) => record.values.title === 'Comma, "Quote" Shop');
    expect(shopRows.map((record) => record.values.url)).toEqual(['https://example.com', 'https://sso.example.net']);
    for (const row of shopRows) {
      expect(row.values.username).toBe('user,name');
      expect(row.values.password).toBe('p@ss,"word"\nline2');
      expect(row.values.notes).toBe('line1, with comma\nline2 "quoted"');
      expect(parseOtpAuthUri(row.values.otpauth!)).toEqual({
        secret: 'JBSWY3DPEHPK3PXP',
        algorithm: 'SHA256',
        digits: 8,
        period: 60,
        issuer: 'Example Shop',
        account: 'alice@example.com',
      });
    }
    expect(csv).not.toContain('Other URLs:');
    const intranet = table.records.find((record) => record.values.title === 'Intranet')!;
    expect(intranet.values.url).toBe('');
    expect(intranet.values.notes).toBe('');
    const splitExample = parseCsv(serializeAppleCsvSplit(exampleVault));
    expect(splitExample.records).toHaveLength(exampleVault.accounts.reduce((count, account) => count + Math.max(1, account.urls.length), 0));
    expect(serializeAppleCsvSplit({ schemaVersion: 3, accounts: [] })).toBe('Title,URL,Username,Password,Notes,OTPAUTH\r\n');
  });
});

describe('Chrome / Edge CSV provider', () => {
  it('parses Chrome CSV fixture and exports the same header layout', () => {
    const result = chromeProvider.parse(chromeCsv);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.accounts).toHaveLength(3);
    const mail = result.accounts.find((account) => account.title === 'Example Mail')!;
    expect(mail.username).toBe('alice@example.com');
    expect(mail.password).toBe('synthetic-chrome-mail');
    expect(mail.urls).toEqual(['https://mail.example.com']);
    expect(mail.notes).toBe('Primary mail account.');
    expect(mail.totp).toBeUndefined();
    const forum = result.accounts.find((account) => account.title === 'Example Forum')!;
    expect(forum.password).toBe('synthetic-chrome-pass, with "quotes"');
    expect(forum.notes).toBeUndefined();
    const legacy = result.accounts.find((account) => account.title === 'Intranet Legacy')!;
    expect(legacy.urls).toEqual([]);
  });

  it('exports name,url,username,password,note CSV and notes extra URLs without TOTP', () => {
    const csv = chromeProvider.serialize(trickyVault);
    expect(csv).toContain('name,url,username,password,note\r\n');
    const table = parseCsv(csv);
    expect(table.errors).toEqual([]);
    expect(table.rawHeaders).toEqual(['name', 'url', 'username', 'password', 'note']);
    const shop = table.records.find((record) => record.values.name === 'Comma, "Quote" Shop')!;
    expect(shop.values.url).toBe('https://example.com');
    expect(shop.values.note).toContain('Other URLs:\nhttps://sso.example.net');
    expect(shop.values).not.toHaveProperty('otpauth');
    const reparsed = chromeProvider.parse(csv);
    expect(reparsed.errors).toEqual([]);
    expect(reparsed.accounts).toHaveLength(2);
    expect(reparsed.accounts[0]!.totp).toBeUndefined();
  });

  it('reports missing columns and tolerates a title/urls header alias', () => {
    const missing = chromeProvider.parse('name,url,password\nA,https://a.example.com,p\n');
    expect(missing.errors[0]?.code).toBe('missing_columns');
    expect(missing.errors[0]?.message).toContain('username');
    const alt = chromeProvider.parse('name,url,username,password\nAlt,https://alt.example.com,u,p\n');
    expect(alt.errors).toEqual([]);
    expect(alt.accounts[0]!.title).toBe('Alt');
  });

  it('warns on unparseable URL rows and skips empty rows', () => {
    const csv = 'name,url,username,password,note\n,,,, \nBad,not-a-url,u,p,\nGood,https://good.example.com,u,p,note\n';
    const result = chromeProvider.parse(csv);
    expect(result.warnings.map((warning) => warning.code)).toEqual(['invalid_url']);
    expect(result.skipped).toBe(0);
    expect(result.accounts).toHaveLength(2);
    expect(result.accounts[0]!.urls).toEqual(['not-a-url']);
  });
});

describe('Crypt backup JSON provider', () => {
  it('creates a versioned lossless backup envelope and serializes readable JSON', () => {
    const exportedAt = '2026-02-01T12:34:56.000Z';
    const backup = createCryptBackup(exampleVault, exportedAt);
    expect(backup.format).toBe(CRYPT_BACKUP_FORMAT);
    expect(backup.formatVersion).toBe(CRYPT_BACKUP_VERSION);
    expect(backup.exportedAt).toBe(exportedAt);
    expect(backup.vault).toEqual(exampleVault);
    const text = serializeCryptBackup(backup);
    expect(text.endsWith('\n')).toBe(true);
    const parsed = JSON.parse(text) as { vault: Vault };
    expect(parsed.vault.accounts).toHaveLength(10);
    expect(parsed.vault.accounts.find((account) => account.id === 'acct-sso')?.urls).toEqual([
      'https://example.com',
      'https://sso.example.net',
    ]);
    expect(parsed.vault.accounts.find((account) => account.id === 'acct-sso')?.tags).toEqual(['work']);
    expect(parsed.vault.accounts.find((account) => account.id === 'acct-otp-only')?.totp?.secret).toBe('JBSWY3DPEHPK3PXP');
  });

  it('round-trips the example vault through export and import (lossless, ids kept)', () => {
    const text = cryptProvider.serialize(exampleVault);
    const result = cryptProvider.parse(text);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.accounts).toHaveLength(exampleVault.accounts.length);
    const restored = validateVault({
      schemaVersion: 3,
      accounts: result.accounts.map((account, index) => ({ ...account, id: account.id ?? 'fallback-' + index })),
    });
    expect(restored).toEqual(exampleVault);
  });

  it('accepts raw Vault v3 JSON, rejects invalid JSON/shape/version with safe errors', () => {
    const raw = cryptProvider.parse(JSON.stringify(exampleVault));
    expect(raw.errors).toEqual([]);
    expect(raw.accounts).toHaveLength(10);
    expect(cryptProvider.detect(JSON.stringify(exampleVault))).toBeGreaterThan(0.6);

    const badJson = cryptProvider.parse('{not json');
    expect(badJson.errors[0]?.code).toBe('invalid_json');
    const notCrypt = cryptProvider.parse('{"hello":"world"}');
    expect(notCrypt.errors[0]?.code).toBe('invalid_vault');
    const wrongFormat = cryptProvider.parse(JSON.stringify({ format: 'other', formatVersion: 1, vault: exampleVault }));
    expect(wrongFormat.errors[0]?.code).toBe('not_crypt');
    const wrongVersion = cryptProvider.parse(JSON.stringify({ format: 'crypt-backup', formatVersion: 2, vault: exampleVault }));
    expect(wrongVersion.errors[0]?.code).toBe('unsupported_version');
    const badVault = cryptProvider.parse(JSON.stringify({
      format: 'crypt-backup',
      formatVersion: 1,
      vault: { schemaVersion: 3, accounts: [{ id: 'x', title: 'X', username: '', password: 'super-secret-password', urls: [], totp: { secret: 'INVALID!', algorithm: 'SHA1', digits: 6, period: 30 } }] },
    }));
    expect(badVault.errors[0]?.code).toBe('invalid_vault');
    expect(badVault.errors[0]?.message).not.toContain('super-secret-password');
    expect(badVault.errors[0]?.message).not.toContain('INVALID!');
  });
});
