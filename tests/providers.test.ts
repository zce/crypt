import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseCsv } from '../src/core/csv';
import { buildImportPreview } from '../src/core/import/preview';
import {
  appleProvider,
  autoDetectProvider,
  detectProviders,
  getProvider,
  PLANNED_PROVIDERS,
  protonProvider,
  PROVIDERS,
} from '../src/core/providers';
import { splitUrlList } from '../src/core/providers/helpers';

function fixture(name: string): string {
  return readFileSync(new URL('../fixtures/' + name, import.meta.url), 'utf8');
}

const CONTEXT = {
  batchId: 'batch-test',
  importedAt: '2026-01-02T03:04:05.000Z',
  fileName: 'synthetic.csv',
};

describe('Apple Passwords provider', () => {
  it('auto-detects and parses the synthetic fixture, including multiline notes and quoted fields', () => {
    const table = parseCsv(fixture('apple-sample.csv'));
    expect(table.errors).toEqual([]);
    expect(appleProvider.detect(table.headers, table.sampleRows)).toBe(1);
    expect(protonProvider.detect(table.headers, table.sampleRows)).toBe(0);
    const detection = autoDetectProvider(table.headers, table.sampleRows);
    expect(detection?.provider.id).toBe('apple');

    const result = appleProvider.parse(table.records, { ...CONTEXT, headers: table.headers });
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.skipped).toBe(0);
    expect(result.items).toHaveLength(5);

    const mail = result.items[0]!;
    expect(mail).toMatchObject({
      title: 'Example Mail',
      urls: ['https://mail.example.com/login'],
      username: 'alice@example.com',
      password: 'synthetic-apple-mail-1',
      notes: 'Primary mail account.\nRecovery codes are stored offline.',
      source: { provider: 'apple', batchId: 'batch-test', row: 1, importedAt: CONTEXT.importedAt },
    });
    expect(mail.totp).toEqual({
      secret: 'JBSWY3DPEHPK3PXP',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      issuer: 'Example Mail',
      account: 'alice@example.com',
    });

    const shop = result.items[1]!;
    expect(shop.password).toBe('synthetic-shop-pass,with "quotes"');
    expect(shop.notes).toBe('Multi-line note:\nsecond line, with a comma.');
    expect(shop.totp).toMatchObject({ algorithm: 'SHA256', digits: 8, period: 60, secret: 'MFRGGZDFMZTWQ2LK' });

    expect(result.items[2]!.totp).toBeUndefined();
    expect(result.items[3]).toMatchObject({ title: 'Intranet Legacy', urls: [], notes: 'No URL on purpose; still searchable.\nSecond line.' });
    expect(result.items[4]!.urls).toEqual(['https://alice.github.io/login']);
    expect(result.items.map((item) => item.source.row)).toEqual([1, 2, 3, 4, 5]);
  });

  it('handles BOM and CRLF input through the CSV layer', () => {
    const text = '\uFEFFTitle,URL,Username,Password,Notes,OTPAuth\r\nA,https://a.example.com,u,p,"note",\r\n';
    const table = parseCsv(text);
    const result = appleProvider.parse(table.records, { ...CONTEXT, headers: table.headers });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ title: 'A', username: 'u', password: 'p', notes: 'note' });
  });

  it('emits per-row warnings for bad OTPAuth or URL without blocking other rows or leaking secrets', () => {
    const text = [
      'Title,URL,Username,Password,Notes,OTPAuth',
      'A,https://a.example.com,u,p,,otpauth://hotp/A:u?secret=JBSWY3DPEHPK3PXP&counter=1',
      'B,https://b.example.com,u,p,,otpauth://totp/B:u?secret=NOT!BASE32',
      'C,not a url,u,p,,otpauth://totp/C:u?secret=JBSWY3DPEHPK3PXP',
    ].join('\n');
    const table = parseCsv(text);
    const result = appleProvider.parse(table.records, { ...CONTEXT, headers: table.headers });
    expect(result.items).toHaveLength(3);
    expect(result.skipped).toBe(0);
    expect(result.errors).toEqual([]);
    expect(result.warnings.map((warning) => warning.code)).toEqual(['invalid_totp', 'invalid_totp', 'invalid_url']);
    expect(result.warnings.map((warning) => warning.row)).toEqual([1, 2, 3]);
    expect(result.items[0]!.totp).toBeUndefined();
    expect(result.items[1]!.totp).toBeUndefined();
    expect(result.items[2]!.totp?.secret).toBe('JBSWY3DPEHPK3PXP');
    for (const warning of result.warnings) {
      expect(warning.message).not.toContain('JBSWY3DPEHPK3PXP');
      expect(warning.message).not.toContain('NOT!BASE32');
      expect(warning.message).not.toContain('secret=');
    }
  });

  it('fails clearly when required columns are missing', () => {
    const table = parseCsv('Title,URL,Username\nA,https://a.example.com,u\n');
    expect(appleProvider.detect(table.headers, table.sampleRows)).toBe(0);
    const result = appleProvider.parse(table.records, { ...CONTEXT, headers: table.headers });
    expect(result.items).toEqual([]);
    expect(result.skipped).toBe(1);
    expect(result.errors[0]).toMatchObject({ code: 'missing_columns', level: 'error' });
    expect(result.errors[0]!.message).toContain('password');
    expect(result.errors[0]!.message).toContain('otpauth');
  });
});

describe('Proton Pass provider', () => {
  it('auto-detects and parses the synthetic fixture, including URI and raw Base32 TOTP values', () => {
    const table = parseCsv(fixture('proton-sample.csv'));
    expect(table.errors).toEqual([]);
    expect(appleProvider.detect(table.headers, table.sampleRows)).toBe(0);
    expect(protonProvider.detect(table.headers, table.sampleRows)).toBeGreaterThanOrEqual(0.9);
    expect(autoDetectProvider(table.headers, table.sampleRows)?.provider.id).toBe('proton');

    const result = protonProvider.parse(table.records, { ...CONTEXT, headers: table.headers });
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.skipped).toBe(0);
    expect(result.items).toHaveLength(6);

    expect(result.items[0]).toMatchObject({
      title: 'Example Mail (Proton)',
      urls: ['https://mail.example.com/login'],
      username: 'alice@example.com',
      password: 'synthetic-apple-mail-1',
      notes: 'Same login as Apple.',
      vault: 'Personal',
      source: { provider: 'proton', batchId: 'batch-test', row: 1 },
    });
    expect(result.items[0]!.totp).toMatchObject({ issuer: 'Example Mail', account: 'alice@example.com', algorithm: 'SHA1', digits: 6, period: 30 });

    // Raw Base32 secret gets RFC 6238 defaults.
    expect(result.items[1]!.totp).toEqual({ secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30 });

    // Proton's URL field can contain multiple URLs.
    expect(result.items[2]!.urls).toEqual(['https://forum.example.org/login', 'https://www.example.community/login']);

    // Lowercase Base32 is normalized; the trailing duplicate row remains a separate parsed row.
    expect(result.items[3]!.totp?.secret).toBe('JBSWY3DPEHPK3PXP');
    expect(result.items[3]!.vault).toBe('Finance');
    expect(result.items[5]).toMatchObject({ title: 'Example Bank (duplicate row)', password: 'synthetic-bank-pass-4', vault: 'Finance' });
  });

  it('supports reordered columns, extra unknown columns, case-insensitive headers and spaces around usernames', () => {
    const text = [
      'Unknown,VAULT,TOTP,Password,Note,URL,UserName,Name',
      'x,Work,jbswy3dpehpk3pxp,secret,"a note",https://a.example.com/login, Alice ,A Login',
    ].join('\n');
    const table = parseCsv(text);
    expect(protonProvider.detect(table.headers, table.sampleRows)).toBeGreaterThanOrEqual(0.6);
    expect(autoDetectProvider(table.headers, table.sampleRows)?.provider.id).toBe('proton');
    const result = protonProvider.parse(table.records, { ...CONTEXT, headers: table.headers });
    expect(result.errors).toEqual([]);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      title: 'A Login',
      urls: ['https://a.example.com/login'],
      username: 'Alice',
      password: 'secret',
      notes: 'a note',
      vault: 'Work',
    });
    expect(result.items[0]!.totp?.secret).toBe('JBSWY3DPEHPK3PXP');
  });

  it('splits multi-URL values on commas, whitespace, semicolons and line breaks', () => {
    expect(
      splitUrlList(
        'https://a.example.com/x, https://b.example.com/y;https://c.example.com/z\nhttps://d.example.com/w https://a.example.com/x',
      ),
    ).toEqual(['https://a.example.com/x', 'https://b.example.com/y', 'https://c.example.com/z', 'https://d.example.com/w']);
    expect(splitUrlList('')).toEqual([]);
  });

  it('warns on invalid TOTP/URL values without dropping the item or leaking secrets', () => {
    const text = [
      'name,url,username,password,totp,note,vault',
      'A,https://a.example.com,u,p,NOT-BASE32!,,Work',
      'B,https://,u,p,,,Work',
    ].join('\n');
    const table = parseCsv(text);
    const result = protonProvider.parse(table.records, { ...CONTEXT, headers: table.headers });
    expect(result.items).toHaveLength(2);
    expect(result.warnings.map((warning) => warning.code)).toEqual(['invalid_totp', 'invalid_url']);
    expect(result.items[0]!.totp).toBeUndefined();
    for (const warning of result.warnings) expect(warning.message).not.toContain('NOT-BASE32');
  });

  it('parses the real 12-column Proton export layout: login filtering, email fallback and autofillUrls fallback', () => {
    const table = parseCsv(fixture('proton-export-sample.csv'));
    expect(table.errors).toEqual([]);
    expect(protonProvider.detect(table.headers, table.sampleRows)).toBeGreaterThanOrEqual(0.9);
    expect(autoDetectProvider(table.headers, table.sampleRows)?.provider.id).toBe('proton');
    const result = protonProvider.parse(table.records, { ...CONTEXT, headers: table.headers });
    expect(result.errors).toEqual([]);
    expect(result.skipped).toBe(2);
    expect(result.items).toHaveLength(3);
    expect(result.warnings.map((warning) => warning.code)).toEqual(['unsupported_item_type', 'unsupported_item_type']);
    expect(result.warnings.map((warning) => warning.message)).toEqual([
      '已跳过非登录条目（类型：creditcard）',
      '已跳过非登录条目（类型：note）',
    ]);
    for (const warning of result.warnings) expect(warning.message).not.toContain('411111');

    const github = result.items[0]!;
    expect(github).toMatchObject({
      title: 'GitHub',
      urls: ['https://github.com/login'],
      username: 'octocat',
      password: 'synthetic-proton-github-pass',
      notes: 'Personal account\nSecond line',
      vault: 'Personal',
      source: { provider: 'proton', row: 1 },
    });
    expect(github.totp).toMatchObject({ issuer: 'GitHub', account: 'octocat', secret: 'JBSWY3DPEHPK3PXP' });

    // When username is empty, Proton's separate email column becomes the login identifier.
    expect(result.items[1]).toMatchObject({
      title: 'Email Login',
      urls: ['https://mail.example.net/login'],
      username: 'bob@example.net',
      password: 'synthetic-proton-email-pass',
      vault: 'Personal',
    });

    // When url is empty, URLs are recovered from the autofillUrls JSON column.
    expect(result.items[2]).toMatchObject({
      title: 'Autofill URLs Only',
      urls: ['https://forum.example.org/login', 'https://www.example.community/login'],
      username: 'carol',
      password: 'synthetic-proton-autofill-pass',
      vault: 'Work',
    });
  });

  it('accepts Proton exports that have an email column but no username column', () => {
    const text = 'type,name,url,email,password,totp,note,vault\nlogin,Email Only,https://mail.example.net/login,bob@example.net,secret,,,Personal';
    const table = parseCsv(text);
    expect(protonProvider.detect(table.headers, table.sampleRows)).toBeGreaterThanOrEqual(0.9);
    const result = protonProvider.parse(table.records, { ...CONTEXT, headers: table.headers });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ username: 'bob@example.net', password: 'secret', vault: 'Personal' });
  });

  it('skips non-login Proton items in an import preview while keeping login rows importable', () => {
    const text = fixture('proton-export-sample.csv');
    const preview = buildImportPreview({
      text,
      fileName: 'proton-export-sample.csv',
      provider: protonProvider,
      existingItems: [],
      batchId: 'b',
      importedAt: '2026-01-02T03:04:05.000Z',
    });
    expect(preview.canCommit).toBe(true);
    expect(preview.stats).toMatchObject({ parsed: 3, added: 3, skipped: 2, warnings: 2 });
    expect(preview.issues.map((issue) => issue.code)).toEqual(['unsupported_item_type', 'unsupported_item_type']);
  });

  it('rejects header sets missing required Proton columns', () => {
    const table = parseCsv('url,totp\nhttps://a.example.com,ABC\n');
    expect(protonProvider.detect(table.headers, table.sampleRows)).toBe(0);
    const result = protonProvider.parse(table.records, { ...CONTEXT, headers: table.headers });
    expect(result.items).toEqual([]);
    expect(result.skipped).toBe(1);
    expect(result.errors[0]).toMatchObject({ code: 'missing_columns' });
    expect(result.errors[0]!.message).toContain('name');
    expect(result.errors[0]!.message).toContain('password');
    expect(result.errors[0]!.message).toContain('username/email');
  });
});

describe('provider registry', () => {
  it('registers Apple and Proton as active providers and keeps the roadmap visible', () => {
    expect(PROVIDERS.map((provider) => provider.id)).toEqual(['apple', 'proton']);
    expect(getProvider('apple')?.displayName).toBe('Apple Passwords');
    expect(getProvider('proton')?.displayName).toBe('Proton Pass');
    expect(getProvider('missing')).toBeUndefined();
    expect(PLANNED_PROVIDERS.map((provider) => provider.displayName)).toEqual([
      'Chrome / Edge CSV',
      'Firefox CSV',
      'Bitwarden CSV',
      'KeePassXC CSV',
    ]);
    for (const provider of PROVIDERS) {
      expect(provider.fixture).toMatch(/^fixtures\/.*\.csv$/);
      expect(provider.fields.length).toBeGreaterThan(0);
      expect(provider.version).toBeTruthy();
    }
  });

  it('returns no auto-detection for unknown headers', () => {
    expect(detectProviders(['foo', 'bar'], [['1', '2']])).toEqual([]);
    expect(autoDetectProvider(['foo', 'bar'], [['1', '2']])).toBeNull();
  });
});
