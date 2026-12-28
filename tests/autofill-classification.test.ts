import { describe, expect, it } from 'vitest';
import {
  classifyFields,
  type FieldContext,
  type FieldSnapshot,
  type SegmentedGroupCandidate,
} from '../src/core/autofill/classification';
import type { FieldFacts } from '../src/core/autofill/hints';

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

function context(overrides: Partial<FieldContext> = {}): FieldContext {
  return { visible: true, formKey: 1, formNoisy: false, active: false, ...overrides };
}

function snap(key: number, overrides: Partial<FieldFacts> = {}, contextOverrides: Partial<FieldContext> = {}): FieldSnapshot {
  return { key, facts: facts(overrides), context: context(contextOverrides) };
}

function classifyOne(overrides: Partial<FieldFacts> = {}, contextOverrides: Partial<FieldContext> = {}) {
  return classifyFields([snap(0, overrides, contextOverrides)])[0]!;
}

describe('autofill field-role classification', () => {
  it('classifies the React Aria one-time-code input as otp-single, never username', () => {
    const field = classifyOne({
      autocomplete: 'one-time-code',
      inputmode: 'numeric',
      maxLength: 6,
      name: 'code',
      id: '_r_5_-code',
      placeholder: '代码',
      label: 'Code',
    });
    expect(field.decision).toMatchObject({ role: 'otp-single', reason: 'explicit-autocomplete' });
  });

  it('strong OTP labels beat username words, while weak verification words leave username fields intact', () => {
    for (const label of ['Email verification code', 'Phone verification code', 'Login code', 'Two-factor authentication code', '动态验证码']) {
      expect(classifyOne({ label }).decision).toMatchObject({ role: 'otp-single', reason: 'strong-otp' });
    }
    expect(classifyOne({ label: 'Email for verification' }).decision).toMatchObject({ role: 'username' });
    expect(classifyOne({ label: 'Code' }).decision).toMatchObject({ role: 'otp-single', reason: 'strong-otp' });
  });

  it('classifies username inputs from explicit autocomplete, type, inputmode, labels and hidden prefills', () => {
    expect(
      classifyOne({ type: 'email', autocomplete: 'username', name: 'identifier', label: 'Email or phone' }).decision,
    ).toMatchObject({ role: 'username', reason: 'explicit-autocomplete' });
    expect(classifyOne({ type: 'tel', name: 'phone', label: '手机号' }).decision).toMatchObject({ role: 'username' });
    expect(classifyOne({ inputmode: 'email' }).decision).toMatchObject({ role: 'username', reason: 'username-type' });
    expect(classifyOne({ type: 'email' }).decision).toMatchObject({ role: 'username', reason: 'username-type' });
    expect(classifyOne({ type: 'hidden', name: 'identifier' }, { visible: false }).decision).toMatchObject({
      role: 'username',
    });
    expect(classifyOne({ autocomplete: 'off', label: 'Username' }).decision).toMatchObject({ role: 'username' });
  });

  it('classifies real, labelled-text and current-password inputs as password and rejects new-password', () => {
    expect(classifyOne({ type: 'password' }).decision).toMatchObject({ role: 'password', reason: 'password-type' });
    expect(classifyOne({ name: 'Passwd', ariaLabel: '输入您的密码' }).decision).toMatchObject({
      role: 'password',
      reason: 'password-evidence',
    });
    expect(classifyOne({ autocomplete: 'current-password', label: 'Password' }).decision).toMatchObject({
      role: 'password',
      reason: 'explicit-autocomplete',
    });
    expect(classifyOne({ type: 'password', autocomplete: 'new-password' }).decision).toMatchObject({
      role: 'none',
      reason: 'incompatible-autocomplete',
    });
    expect(classifyOne({ autocomplete: 'postal-code', label: 'Code' }).decision).toMatchObject({
      role: 'none',
      reason: 'incompatible-autocomplete',
    });
  });

  it('returns ambiguous for competing role evidence instead of guessing', () => {
    expect(classifyOne({ name: 'login-password', label: 'Password' }).decision).toMatchObject({
      role: 'ambiguous',
      reason: 'conflicting-evidence',
    });
    expect(classifyOne({ type: 'password', label: 'Verification code' }).decision).toMatchObject({
      role: 'ambiguous',
      reason: 'conflicting-evidence',
    });
    expect(classifyOne({ type: 'password', autocomplete: 'one-time-code' }).decision).toMatchObject({
      role: 'ambiguous',
      reason: 'conflicting-evidence',
    });
    expect(classifyOne({ type: 'password', autocomplete: 'username' }).decision).toMatchObject({
      role: 'ambiguous',
      reason: 'conflicting-evidence',
    });
  });

  it('recognized OTP fields with unsupported structure never fall back to username', () => {
    expect(classifyOne({ type: 'email', autocomplete: 'one-time-code' }).decision).toMatchObject({
      role: 'none',
      reason: 'unsupported-type',
    });
    expect(classifyOne({ type: 'email', label: 'Verification code' }).decision).toMatchObject({
      role: 'none',
      reason: 'unsupported-type',
    });
    expect(classifyOne({ type: 'hidden', name: 'code' }, { visible: false }).decision).toMatchObject({
      role: 'none',
      reason: 'unsupported-type',
    });
    expect(classifyOne({ maxLength: 1, name: 'code', label: 'Code' }).decision).toMatchObject({
      role: 'none',
      reason: 'unsupported-length',
    });
  });

  it('does not invent an OTP or username role from numeric shape or noisy hints alone', () => {
    expect(classifyOne({ inputmode: 'numeric' }).decision).toMatchObject({
      role: 'none',
      reason: 'insufficient-evidence',
    });
    expect(classifyOne({ type: 'number' }).decision).toMatchObject({ role: 'none', reason: 'insufficient-evidence' });
    expect(classifyOne({ type: 'search', label: 'Search' }).decision).toMatchObject({ role: 'none', reason: 'noisy' });
    expect(classifyOne({ type: 'text', label: 'Phone number', inputmode: 'numeric' }).decision).toMatchObject({
      role: 'username',
    });
  });

  it('accepts explicit, container-hinted and all-numeric segmented OTP groups', () => {
    const boxes = Array.from({ length: 6 }, (_, index) =>
      snap(index, { maxLength: 1, inputmode: 'numeric', name: 'digit' + index }),
    );
    const hinted = classifyFields(boxes, [{ keys: boxes.map((b) => b.key), contextHint: 'Verification code' }]);
    hinted.forEach((field, index) => {
      expect(field.decision).toEqual({ role: 'otp-segment', reason: 'segmented-group', group: 0, index });
    });

    const numericOnly = classifyFields(boxes.slice(0, 4), [
      { keys: [0, 1, 2, 3], contextHint: '' },
    ]);
    expect(numericOnly.every((field) => field.decision.role === 'otp-segment')).toBe(true);

    const tooShort = classifyFields(boxes.slice(0, 3), [{ keys: [0, 1, 2], contextHint: 'Verification code' }]);
    expect(tooShort.every((field) => field.decision.role === 'none')).toBe(true);

    const tooLong = Array.from({ length: 11 }, (_, index) => snap(index, { maxLength: 1, inputmode: 'numeric' }));
    const rejected = classifyFields(tooLong, [{ keys: tooLong.map((b) => b.key), contextHint: 'Verification code' }]);
    expect(rejected.every((field) => field.decision.role === 'none')).toBe(true);
  });

  it('rejects invalid segmented groups and picks the strongest valid group', () => {
    const passwordLike = [
      snap(0, { maxLength: 1 }),
      snap(1, { maxLength: 1 }),
      snap(2, { maxLength: 1 }),
      snap(3, { maxLength: 1, label: 'Password' }),
    ];
    const rejected = classifyFields(passwordLike, [{ keys: [0, 1, 2, 3], contextHint: 'Verification code' }]);
    expect(rejected.every((field) => field.decision.role === 'none')).toBe(true);

    const snapshots = Array.from({ length: 8 }, (_, index) =>
      snap(index, { maxLength: 1, inputmode: 'numeric' }),
    );
    const groups: SegmentedGroupCandidate[] = [
      { keys: [0, 1, 2, 3], contextHint: 'Verification code' },
      { keys: [4, 5, 6, 7], contextHint: '' },
    ];
    const result = classifyFields(snapshots, groups);
    expect(result.slice(0, 4).every((field) => field.decision.role === 'otp-segment')).toBe(true);
    expect(result.slice(4).every((field) => field.decision.role === 'none')).toBe(true);
  });
});
