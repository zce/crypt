import { describe, expect, it } from 'vitest';
import {
  decodeBase32Secret,
  generateTotpCode,
  generateTotpNow,
  normalizeBase32Secret,
  normalizeTotpConfig,
  parseOtpAuthUri,
  parseTotpValue,
  TotpError,
} from '../src/core/totp';

const SEED_SHA1 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const SEED_SHA256 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA';
const SEED_SHA512 =
  'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNA';

describe('Base32 and otpauth:// parsing', () => {
  it('normalizes case, whitespace and missing or valid padding', () => {
    expect(normalizeBase32Secret('jbsw y3dp ehpk 3pxp')).toBe('JBSWY3DPEHPK3PXP');
    expect(normalizeBase32Secret('MZXW6===')).toBe('MZXW6');
    expect(new TextDecoder().decode(decodeBase32Secret('MZXW6==='))).toBe('foo');
    expect(normalizeBase32Secret('MZXW6')).toBe('MZXW6');
  });

  it('rejects invalid secrets without echoing them', () => {
    for (const bad of ['', 'ABC1', 'A', 'MZ=XW6', 'MZXW6====', 'MZXW6=']) {
      try {
        normalizeBase32Secret(bad);
        throw new Error('expected failure for ' + bad);
      } catch (error) {
        expect(error).toBeInstanceOf(TotpError);
        if (bad.length > 3) expect((error as Error).message).not.toContain(bad);
      }
    }
  });

  it('parses an otpauth URI with label issuer/account and explicit parameters', () => {
    const config = parseOtpAuthUri(
      'otpauth://totp/Example%20Shop:alice%40example.com?secret=MFRGGZDFMZTWQ2LK&issuer=Shop%20Issuer&algorithm=SHA256&digits=8&period=60',
    );
    expect(config).toEqual({
      secret: 'MFRGGZDFMZTWQ2LK',
      algorithm: 'SHA256',
      digits: 8,
      period: 60,
      issuer: 'Shop Issuer',
      account: 'alice@example.com',
    });
  });

  it('applies RFC 6238 defaults and accepts lowercase unpadded secrets', () => {
    const config = parseOtpAuthUri('otpauth://totp/alice?secret=jbswy3dpehpk3pxp');
    expect(config).toEqual({ secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30, account: 'alice' });
    const withLabelIssuer = parseOtpAuthUri('otpauth://totp/Example:alice?secret=JBSWY3DPEHPK3PXP');
    expect(withLabelIssuer.issuer).toBe('Example');
    expect(withLabelIssuer.account).toBe('alice');
  });

  it('rejects HOTP, non-otpauth URLs, missing secrets and invalid parameters safely', () => {
    const cases: Array<[string, string]> = [
      ['otpauth://hotp/Example:alice?secret=JBSWY3DPEHPK3PXP&counter=1', 'unsupported_type'],
      ['https://example.com/?secret=JBSWY3DPEHPK3PXP', 'not_otpauth'],
      ['otpauth://totp/Example:alice?issuer=Example', 'missing_secret'],
      ['otpauth://totp/Example:alice?secret=JBSWY3DPEHPK3PXP&algorithm=MD5', 'invalid_algorithm'],
      ['otpauth://totp/Example:alice?secret=JBSWY3DPEHPK3PXP&digits=5', 'invalid_digits'],
      ['otpauth://totp/Example:alice?secret=JBSWY3DPEHPK3PXP&digits=9', 'invalid_digits'],
      ['otpauth://totp/Example:alice?secret=JBSWY3DPEHPK3PXP&period=0', 'invalid_period'],
      ['otpauth://totp/Example:alice?secret=SUPERSECRET!', 'invalid_secret'],
    ];
    for (const [uri, code] of cases) {
      try {
        parseOtpAuthUri(uri);
        throw new Error('expected failure for ' + uri);
      } catch (error) {
        expect(error).toBeInstanceOf(TotpError);
        expect((error as TotpError).code).toBe(code);
        expect((error as Error).message).not.toContain('SUPERSECRET');
        expect((error as Error).message).not.toContain('JBSWY3DPEHPK3PXP');
      }
    }
  });

  it('parses raw Base32 secrets for Proton and rejects arbitrary URLs', () => {
    expect(parseTotpValue('jbswy3dpehpk3pxp')).toEqual({
      secret: 'JBSWY3DPEHPK3PXP',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
    });
    expect(() => parseTotpValue('https://example.com/totp')).toThrow(TotpError);
    expect(normalizeTotpConfig({ secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA512', digits: 7, period: 45 })).toMatchObject({
      algorithm: 'SHA512',
      digits: 7,
      period: 45,
    });
  });
});

describe('TOTP generation (RFC 6238 Appendix B vectors)', () => {
  const times = [59, 1111111109, 1111111111, 1234567890, 2000000000, 20000000000];
  const sha1 = ['94287082', '07081804', '14050471', '89005924', '69279037', '65353130'];
  const sha256 = ['46119246', '68084774', '67062674', '91819424', '90698825', '77737706'];
  const sha512 = ['90693936', '25091201', '99943326', '93441116', '38618901', '47863826'];

  it('matches SHA1 test vectors (8 digits)', async () => {
    for (let index = 0; index < times.length; index += 1) {
      const code = await generateTotpCode({ secret: SEED_SHA1, algorithm: 'SHA1', digits: 8, period: 30 }, times[index]!);
      expect(code).toBe(sha1[index]);
    }
  });

  it('matches SHA256 test vectors (8 digits)', async () => {
    for (let index = 0; index < times.length; index += 1) {
      const code = await generateTotpCode({ secret: SEED_SHA256, algorithm: 'SHA256', digits: 8, period: 30 }, times[index]!);
      expect(code).toBe(sha256[index]);
    }
  });

  it('matches SHA512 test vectors (8 digits)', async () => {
    for (let index = 0; index < times.length; index += 1) {
      const code = await generateTotpCode({ secret: SEED_SHA512, algorithm: 'SHA512', digits: 8, period: 30 }, times[index]!);
      expect(code).toBe(sha512[index]);
    }
  });

  it('uses 6 digits by default (RFC 4226 truncation modulo 10^6)', async () => {
    expect(await generateTotpCode({ secret: SEED_SHA1, algorithm: 'SHA1', digits: 6, period: 30 }, 59)).toBe('287082');
    expect(await generateTotpCode({ secret: SEED_SHA1, algorithm: 'SHA1', digits: 6, period: 30 }, 1111111109)).toBe('081804');
  });

  it('honors SHA256, 8 digits and a 60-second period', async () => {
    const config = { secret: SEED_SHA256, algorithm: 'SHA256' as const, digits: 8, period: 60 };
    // Counter 0 for t=0..59; counter 1 for t=60..119.
    expect(await generateTotpCode(config, 0)).toBe(await generateTotpCode(config, 59));
    expect(await generateTotpCode(config, 60)).toBe(await generateTotpCode(config, 119));
    expect(await generateTotpCode(config, 0)).not.toBe(await generateTotpCode(config, 60));
    expect(await generateTotpCode(config, 60)).toHaveLength(8);
    // With period 60 at t=60 the counter is 1, which is the RFC 6238 vector time 59.
    expect(await generateTotpCode({ secret: SEED_SHA1, algorithm: 'SHA1', digits: 8, period: 60 }, 60)).toBe('94287082');
    expect(await generateTotpCode({ secret: SEED_SHA1, algorithm: 'SHA1', digits: 8, period: 60 }, 119)).toBe('94287082');
    expect(await generateTotpCode({ secret: SEED_SHA1, algorithm: 'SHA1', digits: 8, period: 60 }, 59)).not.toBe('94287082');
  });

  it('generates a fresh snapshot with countdown and switches counters exactly at the period boundary', async () => {
    const config = { secret: SEED_SHA1, algorithm: 'SHA1' as const, digits: 8, period: 30 };
    const before = await generateTotpNow(config, 59_500);
    expect(before).toMatchObject({ code: '94287082', counter: 1, remainingSeconds: 1, period: 30 });
    const atBoundary = await generateTotpNow(config, 60_000);
    expect(atBoundary.counter).toBe(2);
    expect(atBoundary.code).not.toBe(before.code);
    expect(atBoundary.remainingSeconds).toBe(30);
    expect(before.remainingFraction).toBeCloseTo(1 / 30);
  });
});
