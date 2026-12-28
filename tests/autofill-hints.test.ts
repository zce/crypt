import { describe, expect, it } from 'vitest';
import { fieldHint, isOtpField, isPasswordField, type FieldSignals } from '../src/content/hints';

function field(overrides: Partial<FieldSignals> = {}): FieldSignals {
  return {
    type: 'text',
    autocomplete: '',
    inputmode: '',
    name: '',
    id: '',
    placeholder: '',
    ariaLabel: '',
    title: '',
    label: '',
    data: '',
    className: '',
    ...overrides,
  };
}

describe('autofill field-role hints', () => {
  it('treats the one-time-code input with login metadata as OTP, not username', () => {
    const otp = field({
      id: '_r_5_-code',
      name: 'code',
      autocomplete: 'one-time-code',
      inputmode: 'numeric',
      placeholder: '代码',
      label: 'Code',
      data: 'loginWebAuthControl true rac ',
      className: '_input_1kwl2_1 _target_1dwi4_152',
    });
    expect(fieldHint(otp)).toContain('loginwebauthcontrol');
    expect(isOtpField(otp)).toBe(true);
    expect(isPasswordField(otp)).toBe(false);
  });

  it('keeps strong OTP labels out of username handling even when they mention a login identifier', () => {
    for (const label of ['Email verification code', 'Phone verification code', 'Login code', 'Two-factor authentication code', '动态验证码']) {
      expect(isOtpField(field({ label, data: 'loginWebAuthControl true' }))).toBe(true);
    }
  });

  it('does not classify username, phone or verification-email fields as OTP inputs', () => {
    expect(
      isOtpField(
        field({
          type: 'email',
          autocomplete: 'username',
          name: 'identifier',
          label: 'Email or phone',
          data: 'loginWebAuthControl true',
        }),
      ),
    ).toBe(false);
    expect(isOtpField(field({ type: 'tel', name: 'phone', autocomplete: 'tel', label: 'Phone number' }))).toBe(false);
    expect(isOtpField(field({ name: 'user', label: 'Email for verification' }))).toBe(false);
    expect(isOtpField(field({ autocomplete: 'username', label: 'Username' }))).toBe(false);
  });

  it('detects OTP fields without autocomplete and keeps password-like text fields intact', () => {
    expect(isOtpField(field({ label: 'Verification code', inputmode: 'numeric' }))).toBe(true);
    expect(isOtpField(field({ label: 'Enter code' }))).toBe(true);
    expect(isOtpField(field({ data: 'testid otp-input' }))).toBe(true);
    expect(isPasswordField(field({ type: 'password', name: 'Passwd' }))).toBe(true);
    expect(isPasswordField(field({ name: 'Passwd', ariaLabel: '输入您的密码' }))).toBe(true);
    expect(isPasswordField(field({ type: 'email', name: 'Passwd' }))).toBe(false);
  });
});
