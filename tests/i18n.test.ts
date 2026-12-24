import { afterEach, describe, expect, it } from 'vitest';
import { getLocale, plural, resolveLocale, setLocale, t } from '../src/core/i18n';
import { EXPORT_FORMATS, appleProvider, getProvider } from '../src/core/providers';
import { parseCsv } from '../src/core/csv';
import { parseOtpAuthUri, TotpError } from '../src/core/totp';
import { buildImportPreview } from '../src/core/import/planner';
import { createEmptyVault } from '../src/core/schema';

afterEach(() => {
  setLocale('zh');
});

describe('locale resolution and dictionaries', () => {
  it('defaults to the browser language and maps zh-* to Chinese, everything else to English', () => {
    expect(resolveLocale('auto', 'zh-CN')).toBe('zh');
    expect(resolveLocale('auto', 'zh-TW')).toBe('zh');
    expect(resolveLocale('auto', 'zh')).toBe('zh');
    expect(resolveLocale('auto', 'en-US')).toBe('en');
    expect(resolveLocale('auto', 'fr-FR')).toBe('en');
    expect(resolveLocale('auto', '')).toBe('en');
    expect(resolveLocale('zh', 'en-US')).toBe('zh');
    expect(resolveLocale('en', 'zh-CN')).toBe('en');
  });

  it('switches translations, interpolation and plurals at runtime', () => {
    expect(getLocale()).toBe('zh');
    expect(t('count.account.one', { count: 1 })).toBe('1 个账号');
    setLocale('en');
    expect(getLocale()).toBe('en');
    expect(t('count.account.one', { count: 1 })).toBe('1 account');
    expect(plural('count.account.one', 'count.account.many', 1)).toBe('1 account');
    expect(plural('count.account.one', 'count.account.many', 2)).toBe('2 accounts');
    expect(t('empty.noMatchText', { query: 'github' })).toContain('github');
    expect(t('result.showing', { visible: 2, accounts: plural('count.account.one', 'count.account.many', 5) })).toBe('Showing 2 / 5 accounts');
    expect(t('result.showing', { visible: 1, accounts: plural('count.account.one', 'count.account.many', 1) })).toBe('Showing 1 / 1 account');
  });

  it('localizes provider names, export descriptions and parser diagnostics', () => {
    expect(getProvider('apple')?.displayName).toBe('Apple Passwords');
    expect(getProvider('chrome')?.displayName).toBe('Chrome / Edge');
    expect(getProvider('crypt')?.displayName).toBe('Crypt 备份');
    expect(EXPORT_FORMATS.map((format) => format.description)).toEqual([
      '完整保留 Vault v3 的明文备份（JSON）',
      'Title, URL, Username, Password, Notes, OTPAuth；多 URL 按行拆分',
      'name, url, username, password, note；不含 TOTP',
    ]);
    expect(parseCsv('').errors[0]?.message).toBe('CSV 文件为空');

    setLocale('en');
    expect(getProvider('apple')?.displayName).toBe('Apple Passwords');
    expect(getProvider('crypt')?.displayName).toBe('Crypt Backup');
    expect(getProvider('apple')?.description).toContain('split into rows');
    expect(EXPORT_FORMATS.map((format) => format.description)).toEqual([
      'Lossless plaintext backup of Vault v3 (JSON)',
      'Title, URL, Username, Password, Notes, OTPAuth; multi-URL accounts split into rows',
      'name, url, username, password, note; no TOTP',
    ]);
    expect(parseCsv('').errors[0]?.message).toBe('CSV file is empty');
    expect(appleProvider.parse('Title\nFoo').errors[0]?.message).toContain('Missing required columns');

    const preview = buildImportPreview({
      text: appleProvider.serialize(createEmptyVault()),
      fileName: 'empty.csv',
      provider: appleProvider,
      existingVault: createEmptyVault(),
    });
    expect(preview.blockReason).toBe('No valid accounts to import.');
  });

  it('keeps TOTP error messages current when the locale changes', () => {
    let error: TotpError | null = null;
    try {
      parseOtpAuthUri('otpauth://totp/Example:alice?secret=JBSWY3DPEHPK3PXP&algorithm=MD5');
    } catch (caught) {
      error = caught as TotpError;
    }
    expect(error).toBeInstanceOf(TotpError);
    expect(error!.code).toBe('invalid_algorithm');
    expect(error!.message).toBe('不支持的 TOTP 算法（仅支持 SHA1、SHA256、SHA512）');
    setLocale('en');
    expect(error!.message).toBe('Unsupported TOTP algorithm (only SHA1, SHA256 and SHA512 are supported)');
  });
});
