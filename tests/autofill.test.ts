import { describe, expect, it } from 'vitest';
import { findAutofillMatches } from '../src/core/autofill/match';
import type { Account } from '../src/core/schema';

function account(id: string, title: string, urls: string[], username = 'alice'): Account {
  return { id, title, username, password: 'pw-' + id, urls };
}

describe('schema v3 host-scope autofill matching', () => {
  const accounts: Account[] = [
    account('apex', 'Example Apex', ['https://example.com/login']),
    account('mail', 'Mail', ['https://mail.example.com/login']),
    account('forum', 'Forum', ['https://forum.example.com/login']),
    account('sso', 'SSO', ['https://example.com/login', 'https://sso.example.net/auth']),
    account('pages', 'Alice Pages', ['https://alice.github.io/login']),
    account('ip', 'Router', ['http://192.168.1.1/admin']),
    account('local', 'Local Dev', ['http://localhost:3000/login']),
    account('nourl', 'No URL', []),
    account('badurl', 'Bad URL', ['not a url at all !!!']),
    account('suffix', 'Public Suffix', ['https://github.io/login']),
  ];

  it('matches exact hosts and subdomains covered by a saved host', () => {
    expect(findAutofillMatches(accounts, 'https://example.com/signin').map((entry) => entry.id)).toEqual(['apex', 'sso']);
    expect(findAutofillMatches(accounts, 'https://login.example.com/').map((entry) => entry.id)).toEqual(['apex', 'sso']);
    expect(findAutofillMatches(accounts, 'https://mail.example.com/login').map((entry) => entry.id)).toEqual(['mail', 'apex', 'sso']);
    expect(findAutofillMatches(accounts, 'https://sso.example.net/auth').map((entry) => entry.id)).toEqual(['sso']);
  });

  it('does not match siblings, unrelated sites, public suffixes or URL-less accounts', () => {
    expect(findAutofillMatches(accounts, 'https://deep.mail.example.com/').map((entry) => entry.id)).toEqual(['mail', 'apex', 'sso']);
    expect(findAutofillMatches(accounts, 'https://other.example.com/').map((entry) => entry.id)).toEqual(['apex', 'sso']);
    expect(findAutofillMatches(accounts, 'https://evil-example.com/')).toEqual([]);
    expect(findAutofillMatches(accounts, 'https://example.com.evil.test/')).toEqual([]);
    expect(findAutofillMatches(accounts, 'https://bob.github.io/')).toEqual([]);
    expect(findAutofillMatches(accounts, 'https://github.io/')).toEqual([]);
    expect(findAutofillMatches(accounts, 'https://alice.github.io/login').map((entry) => entry.id)).toEqual(['pages']);
    expect(findAutofillMatches(accounts, 'file:///etc/passwd')).toEqual([]);
    expect(findAutofillMatches(accounts, 'chrome://extensions')).toEqual([]);
  });

  it('matches IP and localhost scopes strictly and orders exact matches before parents', () => {
    expect(findAutofillMatches(accounts, 'http://192.168.1.1/admin').map((entry) => entry.id)).toEqual(['ip']);
    expect(findAutofillMatches(accounts, 'http://192.168.1.2/admin')).toEqual([]);
    expect(findAutofillMatches(accounts, 'http://localhost:8080/x').map((entry) => entry.id)).toEqual(['local']);
    expect(findAutofillMatches(accounts, 'http://localhost.evil.test/')).toEqual([]);
    const ordered = findAutofillMatches(
      [account('a', 'Zeta', ['https://example.com']), account('b', 'Alpha', ['https://example.com']), account('c', 'Exact', ['https://login.example.com'])],
      'https://login.example.com/',
    );
    expect(ordered.map((entry) => entry.id)).toEqual(['c', 'b', 'a']);
  });

  it('keeps cross-domain multi-URL accounts in every covered host and ignores port/scheme differences', () => {
    const matches = findAutofillMatches(accounts, 'http://sso.example.net:8443/auth');
    expect(matches.map((entry) => entry.id)).toEqual(['sso']);
    expect(findAutofillMatches([], 'https://example.com')).toEqual([]);
  });
});
