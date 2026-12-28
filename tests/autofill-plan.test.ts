import { describe, expect, it } from 'vitest';
import {
  classifyFields,
  type ClassifiedField,
  type FieldContext,
  type FieldSnapshot,
} from '../src/core/autofill/classification';
import type { FieldFacts } from '../src/core/autofill/hints';
import {
  fillPlanOf,
  planFieldTargets,
  validateFillPlan,
} from '../src/core/autofill/plan';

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

function classified(snapshots: FieldSnapshot[]): ClassifiedField[] {
  return classifyFields(snapshots);
}

function otpFacts(overrides: Partial<FieldFacts> = {}): Partial<FieldFacts> {
  return {
    autocomplete: 'one-time-code',
    inputmode: 'numeric',
    maxLength: 6,
    name: 'code',
    id: '_r_5_-code',
    placeholder: '代码',
    label: 'Code',
    ...overrides,
  };
}

describe('autofill fill planning', () => {
  it('plans only OTP for the React Aria one-time-code input and never assigns username to it', () => {
    const fields = classified([snap(0, otpFacts())]);
    const targets = planFieldTargets(fields);
    expect(targets.hasWork).toBe(true);
    expect(targets.username).toBeUndefined();
    expect(targets.password).toBeUndefined();
    expect(targets.otp?.kind).toBe('single');
    if (targets.otp?.kind === 'single') expect(targets.otp.field.key).toBe(0);
    expect(targets.datalist?.key).toBe(0);
    const plan = fillPlanOf(targets);
    expect(plan).toEqual({ otp: { kind: 'single', key: 0 } });
    expect(validateFillPlan(plan, fields)).toBeNull();
  });

  it('plans disjoint username and password targets on a login form', () => {
    const fields = classified([
      snap(0, { name: 'username', autocomplete: 'username', placeholder: 'Username' }),
      snap(1, { type: 'password', name: 'password', autocomplete: 'current-password' }),
    ]);
    const targets = planFieldTargets(fields);
    expect(targets.username?.key).toBe(0);
    expect(targets.password?.key).toBe(1);
    expect(targets.otp).toBeUndefined();
    expect(targets.datalist?.key).toBe(0);
    const plan = fillPlanOf(targets);
    expect(plan).toEqual({ usernameKey: 0, passwordKey: 1 });
    expect(validateFillPlan(plan, fields)).toBeNull();
  });

  it('plans password-only steps and only uses a text password field as datalist anchor', () => {
    const realPassword = classified([snap(0, { type: 'password', name: 'password' })]);
    const realTargets = planFieldTargets(realPassword);
    expect(realTargets.hasWork).toBe(true);
    expect(realTargets.password?.key).toBe(0);
    expect(realTargets.datalist).toBeUndefined();

    const textPassword = classified([snap(0, { name: 'Passwd', ariaLabel: '输入您的密码' })]);
    const textTargets = planFieldTargets(textPassword);
    expect(textTargets.password?.key).toBe(0);
    expect(textTargets.datalist?.key).toBe(0);
  });

  it('leaves pages with two visible password fields untouched', () => {
    const fields = classified([
      snap(0, { type: 'password', name: 'password' }),
      snap(1, { type: 'password', name: 'confirm' }),
    ]);
    expect(planFieldTargets(fields)).toEqual({ hasWork: false });
  });

  it('plans username and OTP together on passwordless email + code forms', () => {
    const fields = classified([
      snap(0, { type: 'email', name: 'email', label: 'Email' }),
      snap(1, otpFacts()),
    ]);
    const targets = planFieldTargets(fields);
    expect(targets.username?.key).toBe(0);
    expect(targets.otp?.kind).toBe('single');
    if (targets.otp?.kind === 'single') expect(targets.otp.field.key).toBe(1);
    expect(targets.datalist?.key).toBe(0);
    const plan = fillPlanOf(targets);
    expect(plan).toEqual({ usernameKey: 0, otp: { kind: 'single', key: 1 } });
    expect(validateFillPlan(plan, fields)).toBeNull();
  });

  it('ranks email usernames ahead of plain text username hints', () => {
    const fields = classified([
      snap(0, { label: 'Username' }),
      snap(1, { type: 'email', name: 'email' }),
    ]);
    expect(planFieldTargets(fields).username?.key).toBe(1);
  });

  it('uses an explicit contextual username fallback inside the password form and rejects numeric guesses', () => {
    const fallback = classified([
      snap(0, {}, { formKey: 1 }),
      snap(1, { type: 'password', name: 'password' }, { formKey: 1 }),
      snap(2, { label: 'Username' }, { formKey: 2 }),
    ]);
    const fallbackTargets = planFieldTargets(fallback);
    expect(fallbackTargets.username?.key).toBe(0);
    expect(fallbackTargets.password?.key).toBe(1);
    expect(validateFillPlan(fillPlanOf(fallbackTargets), fallback)).toBeNull();
    expect(validateFillPlan({ usernameKey: 0 }, fallback)).toContain('not a username field');

    const numeric = classified([
      snap(0, { inputmode: 'numeric' }, { formKey: 1 }),
      snap(1, { type: 'password', name: 'password' }, { formKey: 1 }),
    ]);
    const numericTargets = planFieldTargets(numeric);
    expect(numericTargets.username).toBeUndefined();
    expect(numericTargets.otp).toBeUndefined();
    expect(numericTargets.password?.key).toBe(1);

    const formless = classified([
      snap(0, {}, { formKey: null }),
      snap(1, { type: 'password', name: 'password' }, { formKey: null }),
    ]);
    const formlessTargets = planFieldTargets(formless);
    expect(formlessTargets.hasWork).toBe(true);
    expect(formlessTargets.username).toBeUndefined();
    expect(formlessTargets.password?.key).toBe(1);
  });

  it('keeps username and OTP targets inside the password form scope', () => {
    const fields = classified([
      snap(0, { type: 'password', name: 'password' }, { formKey: 1 }),
      snap(1, { label: 'Username' }, { formKey: 2 }),
      snap(2, otpFacts(), { formKey: 2 }),
    ]);
    const targets = planFieldTargets(fields);
    expect(targets.hasWork).toBe(true);
    expect(targets.username).toBeUndefined();
    expect(targets.otp).toBeUndefined();
    expect(targets.password?.key).toBe(0);
  });

  it('keeps a labelled username after a password in DOM order', () => {
    const fields = classified([
      snap(0, { type: 'password', name: 'password' }),
      snap(1, { label: 'Username' }),
    ]);
    expect(planFieldTargets(fields).username?.key).toBe(1);
  });

  it('skips username hints in noisy forms when there is no password context', () => {
    const fields = classified([snap(0, { label: 'Username' }, { formNoisy: true })]);
    expect(planFieldTargets(fields)).toEqual({ hasWork: false });
  });

  it('does not treat a numeric input near a password as OTP without OTP evidence', () => {
    const fields = classified([
      snap(0, { inputmode: 'numeric' }, { formKey: 1 }),
      snap(1, { type: 'password', name: 'password' }, { formKey: 1 }),
    ]);
    const targets = planFieldTargets(fields);
    expect(targets.otp).toBeUndefined();
    expect(targets.username).toBeUndefined();
    expect(targets.password?.key).toBe(1);
  });

  it('ranks explicit one-time-code OTP ahead of a generic Code hint', () => {
    const fields = classified([
      snap(0, { name: 'code', label: 'Code', inputmode: 'numeric', maxLength: 6 }),
      snap(1, otpFacts()),
    ]);
    const targets = planFieldTargets(fields);
    expect(targets.otp?.kind).toBe('single');
    if (targets.otp?.kind === 'single') expect(targets.otp.field.key).toBe(1);
  });

  it('plans a segmented OTP group without a datalist anchor', () => {
    const snapshots = Array.from({ length: 6 }, (_, index) =>
      snap(index, { maxLength: 1, inputmode: 'numeric', name: 'digit' + index }),
    );
    const fields = classifyFields(snapshots, [{ keys: [0, 1, 2, 3, 4, 5], contextHint: 'Verification code' }]);
    const targets = planFieldTargets(fields);
    expect(targets.otp?.kind).toBe('segmented');
    if (targets.otp?.kind === 'segmented') {
      expect(targets.otp.fields.map((field) => field.key)).toEqual([0, 1, 2, 3, 4, 5]);
    }
    expect(targets.datalist).toBeUndefined();
    const plan = fillPlanOf(targets);
    expect(plan).toEqual({ otp: { kind: 'segmented', keys: [0, 1, 2, 3, 4, 5] } });
    expect(validateFillPlan(plan, fields)).toBeNull();
  });

  it('ignores hidden prefilled identifier fields as fill targets', () => {
    const fields = classified([
      snap(0, { type: 'hidden', name: 'identifier' }, { visible: false }),
      snap(1, { type: 'password', name: 'password' }, { visible: true }),
    ]);
    const targets = planFieldTargets(fields);
    expect(targets.hasWork).toBe(true);
    expect(targets.username).toBeUndefined();
    expect(targets.password?.key).toBe(1);
  });

  it('validates disjoint plans and rejects role, membership and duplicate-key violations', () => {
    const fields = classified([
      snap(0, { label: 'Username' }),
      snap(1, { type: 'password', name: 'password' }),
      snap(2, otpFacts()),
    ]);
    expect(validateFillPlan({ usernameKey: 0, passwordKey: 1, otp: { kind: 'single', key: 2 } }, fields)).toBeNull();
    expect(validateFillPlan({ usernameKey: 9 }, fields)).toContain('does not exist');
    expect(validateFillPlan({ usernameKey: 1 }, fields)).toContain('not a username field');
    expect(validateFillPlan({ passwordKey: 0 }, fields)).toContain('not a password field');
    expect(validateFillPlan({ otp: { kind: 'single', key: 0 } }, fields)).toContain('not an OTP field');
    expect(validateFillPlan({ otp: { kind: 'segmented', keys: [] } }, fields)).toContain('no keys');

    const segmentFields = classifyFields(
      Array.from({ length: 6 }, (_, index) => snap(index, { maxLength: 1, inputmode: 'numeric' })),
      [{ keys: [0, 1, 2, 3, 4, 5], contextHint: 'Verification code' }],
    );
    expect(validateFillPlan({ otp: { kind: 'segmented', keys: [0, 1, 2, 3] } }, segmentFields)).toBeNull();
    expect(validateFillPlan({ otp: { kind: 'segmented', keys: [0, 0] } }, segmentFields)).toContain('collides');
    expect(validateFillPlan({ otp: { kind: 'segmented', keys: [0, 1] }, usernameKey: 2 }, segmentFields)).toContain(
      'not a username field',
    );
  });
});
