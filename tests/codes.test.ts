import { describe, expect, it } from 'vitest';
import {
  countCodeAccounts,
  incrementCodeUsage,
  matchesCodeQuery,
  selectCodeAccounts,
  titleConveysService,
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

describe('code selection', () => {
  it('counts and selects only TOTP accounts in stable title/issuer/username order', () => {
    expect(countCodeAccounts(accounts)).toBe(5);
    expect(selectCodeAccounts(accounts, '').map((a) => a.id)).toEqual(['alpha', 'aws', 'manual', 'only', 'zeta']);
    expect(countCodeAccounts([])).toBe(0);
  });

  it('sorts by copy count, then recency, then title order and increments usage immutably', () => {
    const usage = incrementCodeUsage(
      incrementCodeUsage({ zeta: { count: 1, lastCopiedAt: 100 }, alpha: { count: 1, lastCopiedAt: 300 } }, 'zeta', 400),
      'manual',
      500,
    );
    expect(usage.zeta).toEqual({ count: 2, lastCopiedAt: 400 });
    expect(usage.manual).toEqual({ count: 1, lastCopiedAt: 500 });
    expect(usage.alpha).toEqual({ count: 1, lastCopiedAt: 300 });
    expect(Object.keys(usage).length).toBe(3);
    expect(selectCodeAccounts(accounts, '', usage).map((a) => a.id)).toEqual(['zeta', 'manual', 'alpha', 'aws', 'only']);
    expect(selectCodeAccounts(accounts, '', usage, 'name').map((a) => a.id)).toEqual(['alpha', 'aws', 'manual', 'only', 'zeta']);
    expect(selectCodeAccounts(accounts, '', {})).toEqual(selectCodeAccounts(accounts, ''));
  });

  it('hides issuer badges when the title already conveys the service', () => {
    expect(titleConveysService('github.com', 'GitHub')).toBe(true);
    expect(titleConveysService('accounts.google.com', 'Google')).toBe(true);
    expect(titleConveysService('GitHub', 'GitHub')).toBe(true);
    expect(titleConveysService('Payabli Sandbox', 'Payabli')).toBe(true);
    expect(titleConveysService('Payrent', 'Google')).toBe(false);
    expect(titleConveysService('Aws', 'Amazon Web Services')).toBe(false);
    expect(titleConveysService('任意标题', '')).toBe(true);
  });

  it('searches codes across issuer, account label, username, sites, notes and tags', () => {
    expect(matchesCodeQuery(accounts[4]!, 'aws')).toBe(true);
    expect(matchesCodeQuery(accounts[4]!, 'ops@example.com')).toBe(true);
    expect(matchesCodeQuery(accounts[0]!, 'work')).toBe(true);
    expect(matchesCodeQuery(accounts[2]!, 'recovery')).toBe(true);
    expect(matchesCodeQuery(accounts[1]!, 'mail.zeta')).toBe(false);
    expect(selectCodeAccounts(accounts, 'github').map((a) => a.id)).toEqual(['only']);
    expect(selectCodeAccounts(accounts, 'No Code')).toEqual([]);
    expect(selectCodeAccounts(accounts, 'alpha work')).toEqual([]);
    expect(selectCodeAccounts(accounts, 'alpha finance').map((a) => a.id)).toEqual(['alpha']);
  });
});
