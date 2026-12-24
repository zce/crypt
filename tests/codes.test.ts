import { describe, expect, it } from 'vitest';
import {
  accountsForCodePreset,
  codePresetCounts,
  isNonStandardTotp,
  matchesCodeAlgorithm,
  matchesCodeDigits,
  matchesCodePeriod,
  matchesCodeQuery,
  selectCodeAccounts,
  tallyCodeTraits,
} from '../src/core/codes';
import type { Account, TotpSecret } from '../src/core/schema';

const sha1: TotpSecret = { secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30 };
const sha256: TotpSecret = { secret: 'MFRGGZDFMZTWQ2LK', algorithm: 'SHA256', digits: 8, period: 60, issuer: 'AWS' };

const accounts: Account[] = [
  { id: 'zeta', title: 'Zeta Mail', username: 'zeta@example.com', password: 'pw', totp: { ...sha1, issuer: 'Zeta' }, urls: ['https://mail.zeta.example'], tags: ['work'] },
  { id: 'alpha', title: 'Alpha Bank', username: 'alice', password: 'pw', totp: { ...sha1, issuer: 'Alpha' }, urls: ['https://alpha.example/login'], tags: ['finance'] },
  { id: 'manual', title: 'Manual Code', username: '', password: 'pw', totp: { ...sha1, issuer: 'Manual' }, urls: [], notes: 'recovery' },
  { id: 'only', title: 'TOTP Only', username: 'otp-only', password: '', totp: { ...sha1, issuer: 'GitHub' }, urls: ['https://github.com'] },
  { id: 'aws', title: 'AWS Console', username: 'ops@example.com', password: 'pw', urls: ['https://aws.amazon.com'], totp: sha256 },
  { id: 'plain', title: 'No Code', username: 'plain@example.com', password: 'pw', urls: ['https://no-code.example'] },
];

describe('code presets and filters', () => {
  it('counts and filters TOTP accounts by preset', () => {
    expect(codePresetCounts(accounts)).toEqual({ all: 5, manual: 1, totpOnly: 1, nonStandard: 1 });
    expect(accountsForCodePreset(accounts, 'all').map((a) => a.id)).toEqual(['zeta', 'alpha', 'manual', 'only', 'aws']);
    expect(accountsForCodePreset(accounts, 'manual').map((a) => a.id)).toEqual(['manual']);
    expect(accountsForCodePreset(accounts, 'totpOnly').map((a) => a.id)).toEqual(['only']);
    expect(accountsForCodePreset(accounts, 'nonStandard').map((a) => a.id)).toEqual(['aws']);
    expect(isNonStandardTotp({ totp: sha1 })).toBe(false);
    expect(isNonStandardTotp({ totp: { ...sha1, digits: 8 } })).toBe(true);
    expect(isNonStandardTotp({ totp: { ...sha1, period: 60 } })).toBe(true);
    expect(isNonStandardTotp({ totp: { ...sha1, algorithm: 'SHA512' } })).toBe(true);
    expect(isNonStandardTotp({})).toBe(false);
  });

  it('applies period, digits and algorithm filters individually and in combination', () => {
    const aws = accounts.find((a) => a.id === 'aws')!;
    expect(matchesCodePeriod(aws, '60')).toBe(true);
    expect(matchesCodePeriod(aws, '30')).toBe(false);
    expect(matchesCodePeriod(aws, 'custom')).toBe(false);
    expect(matchesCodeDigits(aws, '8')).toBe(true);
    expect(matchesCodeDigits(aws, '6')).toBe(false);
    expect(matchesCodeAlgorithm(aws, 'SHA256')).toBe(true);
    expect(matchesCodeAlgorithm(aws, 'SHA1')).toBe(false);
    expect(selectCodeAccounts(accounts, { preset: 'all', period: '30', digits: '6', algorithm: 'SHA1', query: '' }).map((a) => a.id)).toEqual(['alpha', 'manual', 'only', 'zeta']);
    expect(selectCodeAccounts(accounts, { preset: 'all', period: '60', digits: '8', algorithm: 'SHA256', query: '' }).map((a) => a.id)).toEqual(['aws']);
    expect(selectCodeAccounts(accounts, { preset: 'manual', period: 'all', digits: 'all', algorithm: 'all', query: '' }).map((a) => a.id)).toEqual(['manual']);
    expect(selectCodeAccounts(accounts, { preset: 'nonStandard', period: 'all', digits: 'all', algorithm: 'all', query: '' }).map((a) => a.id)).toEqual(['aws']);
  });

  it('searches codes across issuer, account label, username, sites, notes and tags', () => {
    expect(matchesCodeQuery(accounts[4]!, 'aws')).toBe(true);
    expect(matchesCodeQuery(accounts[4]!, 'ops@example.com')).toBe(true);
    expect(matchesCodeQuery(accounts[0]!, 'work')).toBe(true);
    expect(matchesCodeQuery(accounts[2]!, 'recovery')).toBe(true);
    expect(matchesCodeQuery(accounts[1]!, 'mail.zeta')).toBe(false);
    expect(selectCodeAccounts(accounts, { preset: 'all', period: 'all', digits: 'all', algorithm: 'all', query: 'No Code' })).toEqual([]);
    expect(selectCodeAccounts(accounts, { preset: 'all', period: 'all', digits: 'all', algorithm: 'all', query: 'github' }).map((a) => a.id)).toEqual(['only']);
    expect(selectCodeAccounts(accounts, { preset: 'all', period: 'all', digits: 'all', algorithm: 'all', query: '' }).map((a) => a.id)).toEqual(['alpha', 'aws', 'manual', 'only', 'zeta']);
  });

  it('tallies trait option counts only for accounts with TOTP', () => {
    expect(tallyCodeTraits(accounts)).toEqual({
      period: { all: 5, '30': 4, '60': 1, custom: 0 },
      digits: { all: 5, '6': 4, '7': 0, '8': 1 },
      algorithm: { all: 5, SHA1: 4, SHA256: 1, SHA512: 0 },
    });
  });
});
