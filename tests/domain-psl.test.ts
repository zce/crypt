import { describe, expect, it } from 'vitest';
import {
  getRegistrableDomain,
  isPublicSuffix,
  PSL_COMMIT,
  PSL_VERSION,
  resolvePublicSuffix,
  toAsciiHostname,
} from '../src/core/psl';
import { matchHostStrength, normalizeEndpoints, parseUrl } from '../src/core/domain';

describe('offline Public Suffix List', () => {
  it('bundles a versioned PSL snapshot', () => {
    expect(PSL_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}/);
    expect(PSL_COMMIT).toMatch(/^[0-9a-f]{40}$/);
  });

  it.each([
    ['www.example.com', 'example.com'],
    ['EXAMPLE.COM.', 'example.com'],
    ['a.b.example.com', 'example.com'],
    ['shop.example.co.uk', 'example.co.uk'],
    ['example.co.uk', 'example.co.uk'],
    ['www.example.com.cn', 'example.com.cn'],
    ['www.bbc.co.uk', 'bbc.co.uk'],
    ['alice.github.io', 'alice.github.io'],
    ['sub.alice.github.io', 'alice.github.io'],
    ['foo.blogspot.com', 'foo.blogspot.com'],
    ['bucket.s3.amazonaws.com', 'bucket.s3.amazonaws.com'],
    ['www.ck', 'www.ck'],
    ['a.b.ck', 'a.b.ck'],
    ['www.city.kawasaki.jp', 'city.kawasaki.jp'],
    ['city.kawasaki.jp', 'city.kawasaki.jp'],
    ['xn--85x722f.com.cn', 'xn--85x722f.com.cn'],
    ['www.example.xn--fiqs8s', 'example.xn--fiqs8s'],
  ])('computes eTLD+1 for %s', (host, expected) => {
    expect(getRegistrableDomain(host)).toBe(expected);
  });

  it.each(['co.uk', 'com.cn', 'github.io', 'blogspot.com', 's3.amazonaws.com', 'b.ck', 'a.ck', 'ck', 'foo.kawasaki.jp', 'localhost'])(
    'treats %s as a public suffix or non-registrable name',
    (host) => {
      expect(getRegistrableDomain(host)).toBeNull();
      expect(isPublicSuffix(host)).toBe(true);
    },
  );

  it('returns null for IPs and malformed hostnames', () => {
    for (const host of ['192.168.1.1', '10.0.0.1', '[::1]', '::1', 'exa mple.com', '-bad.example.com', 'bad-.example.com', '', 'http://example.com']) {
      expect(resolvePublicSuffix(host)).toBeNull();
    }
  });

  it('converts Unicode hostnames to punycode before matching', () => {
    expect(toAsciiHostname('www.食狮.com.cn')).toBe('www.xn--85x722f.com.cn');
    expect(getRegistrableDomain('www.食狮.com.cn')).toBe('xn--85x722f.com.cn');
  });

  it('exposes the public suffix separately', () => {
    expect(resolvePublicSuffix('shop.example.co.uk')).toEqual({
      hostname: 'shop.example.co.uk',
      publicSuffix: 'co.uk',
      registrableDomain: 'example.co.uk',
    });
    expect(resolvePublicSuffix('alice.github.io')?.publicSuffix).toBe('github.io');
  });
});

describe('URL normalization and host matching', () => {
  it('preserves the original URL while normalizing hostname and removing default ports', () => {
    const raw = 'HTTPS://Mail.Example.com:443/Login?x=1';
    const parsed = parseUrl(raw);
    expect(parsed).not.toBeNull();
    expect(parsed!.raw).toBe(raw);
    expect(parsed!.host).toBe('mail.example.com');
    expect(parsed!.registrableDomain).toBe('example.com');
    expect(parsed!.normalizedUrl).not.toContain(':443');
  });

  it('handles HTTP default port, non-default ports, scheme-less URLs and IP hosts', () => {
    expect(parseUrl('http://Example.COM:80/path')?.host).toBe('example.com');
    expect(parseUrl('http://localhost:8080/x')).toMatchObject({ host: 'localhost', registrableDomain: null });
    expect(parseUrl('shop.example.co.uk/cart')).toMatchObject({ raw: 'shop.example.co.uk/cart', host: 'shop.example.co.uk', registrableDomain: 'example.co.uk' });
    expect(parseUrl('http://192.168.1.1:8080/admin')).toMatchObject({ host: '192.168.1.1', registrableDomain: null });
  });

  it('rejects unsupported schemes and unparseable values', () => {
    for (const raw of ['javascript:alert(1)', 'data:text/html,hi', 'ftp://example.com', 'not a url', '']) {
      expect(parseUrl(raw)).toBeNull();
    }
  });

  it('deduplicates multi-URL endpoints and keeps first-seen order', () => {
    const endpoints = normalizeEndpoints([
      'https://forum.example.com/login',
      'https://forum.example.com/login',
      'https://www.example.community/login',
      'https://sub.forum.example.com/x',
      'not a url',
    ]);
    expect(endpoints.urls).toEqual([
      'https://forum.example.com/login',
      'https://www.example.community/login',
      'https://sub.forum.example.com/x',
      'not a url',
    ]);
    expect(endpoints.hosts).toEqual(['forum.example.com', 'www.example.community', 'sub.forum.example.com']);
    expect(endpoints.registrableDomains).toEqual(['example.com', 'example.community']);
  });

  it('scores tab matches by host and respects PSL boundaries', () => {
    const item = { hosts: ['accounts.example.com', 'login.example.co.uk'], registrableDomains: ['example.com', 'example.co.uk'] };
    expect(matchHostStrength(item, parseUrl('https://accounts.example.com/signin')!)).toBe(3);
    expect(matchHostStrength(item, parseUrl('https://mail.example.com/')!)).toBe(1);
    expect(matchHostStrength({ hosts: ['example.com'], registrableDomains: ['example.com'] }, parseUrl('https://login.example.com/')!)).toBe(2);
    const alice = { hosts: ['alice.github.io'], registrableDomains: ['alice.github.io'] };
    expect(matchHostStrength(alice, parseUrl('https://alice.github.io/login')!)).toBe(3);
    expect(matchHostStrength(alice, parseUrl('https://bob.github.io/login')!)).toBe(0);
    expect(matchHostStrength({ hosts: [], registrableDomains: [] }, parseUrl('https://alice.github.io/')!)).toBe(0);
  });
});
