import { describe, expect, it } from 'vitest';
import {
  evidenceOfText,
  fieldEvidence,
  isNoisyForm,
  normalizeText,
  parseAutocomplete,
  type FieldFacts,
} from '../src/core/autofill/hints';

function facts(overrides: Partial<FieldFacts> = {}): FieldFacts {
  return {
    type: 'text',
    autocomplete: '',
    inputmode: '',
    maxLength: -1,
    name: '',
    id: '',
    placeholder: '',
    ariaLabel: '',
    title: '',
    label: '',
    ...overrides,
  };
}

describe('autofill lexical field evidence', () => {
  it('normalizes camelCase, separators, case and whitespace before matching terms', () => {
    expect(normalizeText('loginCode')).toBe('login code');
    expect(normalizeText('one_time-code')).toBe('one time code');
    expect(normalizeText(' E-mail ')).toBe('e mail');
    expect(normalizeText('验证码')).toBe('验证码');
  });

  it('parses standard autocomplete tokens without treating unrelated tokens as login hints', () => {
    expect(parseAutocomplete('section-login username webauthn')).toMatchObject({
      oneTimeCode: false,
      username: true,
      currentPassword: false,
      newPassword: false,
      incompatible: false,
    });
    expect(parseAutocomplete('one-time-code')).toMatchObject({ oneTimeCode: true, username: false });
    expect(parseAutocomplete('current-password')).toMatchObject({ currentPassword: true, username: false });
    expect(parseAutocomplete('new-password')).toMatchObject({ newPassword: true });
    expect(parseAutocomplete('postal-code')).toMatchObject({ incompatible: true });
    expect(parseAutocomplete('cc-number')).toMatchObject({ incompatible: true });
    expect(parseAutocomplete('off')).toMatchObject({
      oneTimeCode: false,
      username: false,
      currentPassword: false,
      newPassword: false,
      incompatible: false,
    });
  });

  it('marks explicit one-time-code as strong OTP evidence independent of other attributes', () => {
    const evidence = fieldEvidence(
      facts({
        autocomplete: 'one-time-code',
        inputmode: 'numeric',
        maxLength: 6,
        name: 'code',
        id: '_r_5_-code',
        placeholder: '代码',
        label: 'Code',
      }),
    );
    expect(evidence.autocomplete.oneTimeCode).toBe(true);
    expect(evidence.otpStrong).toBe(true);
    expect(evidence.otpHint).toBe(true);
    expect(evidence.username).toBe(false);
    expect(evidence.password).toBe(false);
    expect(evidence.noisy).toBe(false);
  });

  it('separates strong OTP phrases from weak verification words and username collisions', () => {
    const strong = ['Email verification code', 'Phone verification code', 'Login code', 'Two-factor authentication code', '动态验证码'];
    for (const label of strong) {
      expect(fieldEvidence(facts({ label })).otpStrong).toBe(true);
    }
    for (const label of ['Email verification code', 'Phone verification code', 'Login code']) {
      expect(fieldEvidence(facts({ label })).username).toBe(true);
    }
    expect(fieldEvidence(facts({ label: 'Two-factor authentication code' })).username).toBe(false);
    const weak = fieldEvidence(facts({ label: 'Email for verification' }));
    expect(weak.username).toBe(true);
    expect(weak.otpStrong).toBe(false);
    expect(weak.description.otp).toBe('weak');
    expect(weak.otpHint).toBe(true);
  });

  it('does not match "code" inside barcode/postcode and marks non-auth code fields noisy', () => {
    for (const label of ['Barcode', 'Postal code', 'Coupon code', 'Search', 'Zip code', 'Country code']) {
      expect(fieldEvidence(facts({ label })).noisy).toBe(true);
    }
    for (const label of ['Barcode', 'Search']) {
      expect(fieldEvidence(facts({ label })).otpStrong).toBe(false);
    }
    expect(evidenceOfText('verification code').otp).toBe('strong');
    expect(evidenceOfText('verify email').otp).toBe('weak');
  });

  it('recognizes username, phone, password and multilingual labels', () => {
    expect(fieldEvidence(facts({ name: 'identifier', label: 'Email or phone' })).username).toBe(true);
    expect(fieldEvidence(facts({ label: '手机号' })).username).toBe(true);
    expect(fieldEvidence(facts({ inputmode: 'email' })).username).toBe(true);
    expect(fieldEvidence(facts({ inputmode: 'tel' })).username).toBe(true);
    expect(fieldEvidence(facts({ name: 'Passwd', ariaLabel: '输入您的密码' })).password).toBe(true);
    expect(fieldEvidence(facts({ autocomplete: 'current-password' })).password).toBe(true);
  });

  it('recognizes noisy forms after normalization', () => {
    expect(isNoisyForm('Sign up for newsletter')).toBe(true);
    expect(isNoisyForm('注册 账号')).toBe(true);
    expect(isNoisyForm('Login form')).toBe(false);
  });
});
