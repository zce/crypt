/**
 * Pure target ranking and fill planning from classified fields.
 *
 * Classification decides what each field is. This module decides which
 * eligible field receives which value, builds a disjoint FillPlan, and rejects
 * invalid plans before the DOM adapter writes any secret.
 */

import type { ClassifiedField, FieldDecision } from './classification';

export type OtpTargetSelection =
  | { kind: 'single'; field: ClassifiedField }
  | { kind: 'segmented'; fields: ClassifiedField[] };

export interface PlannedTargets {
  hasWork: boolean;
  username?: ClassifiedField;
  password?: ClassifiedField;
  otp?: OtpTargetSelection;
  /** Field that should own the native datalist when multiple accounts match. */
  datalist?: ClassifiedField;
}

export interface FillPlan {
  usernameKey?: number;
  passwordKey?: number;
  otp?: { kind: 'single'; key: number } | { kind: 'segmented'; keys: number[] };
}

const USERNAME_TYPES = new Set(['text', 'email', 'tel', 'search']);

function typeOf(field: ClassifiedField): string {
  return (field.facts.type || 'text').toLowerCase();
}

function inputModeOf(field: ClassifiedField): string {
  return (field.facts.inputmode || '').trim().toLowerCase();
}

function visibleFields(fields: readonly ClassifiedField[]): ClassifiedField[] {
  return fields.filter((field) => field.context.visible);
}

/** Keeps login targets in the password's form when one exists; formless SPAs stay document-scoped. */
function scopedFields(fields: readonly ClassifiedField[], password?: ClassifiedField): ClassifiedField[] {
  if (!password || password.context.formKey === null) return [...fields];
  return fields.filter((field) => field.context.formKey === password.context.formKey);
}

function contextualUsernameFallbackEligible(field: ClassifiedField): boolean {
  const type = typeOf(field);
  if (!USERNAME_TYPES.has(type)) return false;
  if (field.facts.maxLength === 1) return false;
  // Numeric text inputs near a password are too ambiguous (OTP/PIN/phone) to
  // promote without username evidence.
  if (type === 'text' && inputModeOf(field) === 'numeric') return false;
  return true;
}

function usernameScore(
  field: ClassifiedField,
  index: number,
  password: ClassifiedField | undefined,
  passwordIndex: number,
): number {
  const type = typeOf(field);
  const inputmode = inputModeOf(field);
  const evidence = field.evidence;
  let score = 0;
  if (type === 'email') score += 6;
  if (inputmode === 'email') score += 3;
  if (evidence.autocomplete.tokens.some((token) => token === 'username' || token === 'email' || token === 'e-mail')) score += 5;
  if (evidence.username) score += 4;
  if (password) {
    if (field.context.formKey !== null && field.context.formKey === password.context.formKey) score += 3;
    const distance = passwordIndex - index;
    if (distance > 0 && distance <= 3) score += 4 - distance;
    if (index > passwordIndex) score -= 2;
  }
  return score;
}

export function chooseUsernameTarget(
  fields: readonly ClassifiedField[],
  password?: ClassifiedField,
): ClassifiedField | undefined {
  const visible = visibleFields(fields);
  const scope = scopedFields(visible, password);
  const passwordIndex = password ? scope.findIndex((field) => field.key === password.key) : -1;
  const candidates: Array<{ field: ClassifiedField; score: number; index: number }> = [];

  scope.forEach((field, index) => {
    const role = field.decision.role;
    const fallback =
      role === 'none' &&
      field.decision.reason === 'insufficient-evidence' &&
      contextualUsernameFallbackEligible(field);
    if (role !== 'username' && !fallback) return;
    if (!password && field.context.formNoisy) return;
    const score = usernameScore(field, index, password, passwordIndex);
    if (score >= 4) candidates.push({ field, score, index });
  });

  candidates.sort((a, b) => b.score - a.score || a.index - b.index);
  return candidates[0]?.field;
}

function otpScore(
  field: ClassifiedField,
  index: number,
  password: ClassifiedField | undefined,
  passwordIndex: number,
): number {
  const type = typeOf(field);
  const inputmode = inputModeOf(field);
  const evidence = field.evidence;
  let score = 0;
  if (evidence.autocomplete.oneTimeCode) score += 12;
  if (evidence.otpSpecific) score += 8;
  if (evidence.otpGeneric) score += 5;
  if (inputmode === 'numeric' || type === 'number') score += 2;
  if (password) {
    if (field.context.formKey !== null && field.context.formKey === password.context.formKey) score += 3;
    if (passwordIndex >= 0 && index > passwordIndex) score += 1;
  }
  if (field.context.active) score += 1;
  return score;
}

export function chooseOtpTarget(
  fields: readonly ClassifiedField[],
  password?: ClassifiedField,
): OtpTargetSelection | undefined {
  const visible = visibleFields(fields);
  const scope = scopedFields(visible, password);
  const passwordIndex = password ? scope.findIndex((field) => field.key === password.key) : -1;

  const singles: Array<{ field: ClassifiedField; score: number; index: number }> = [];
  scope.forEach((field, index) => {
    if (field.decision.role !== 'otp-single') return;
    const score = otpScore(field, index, password, passwordIndex);
    if (score >= 4) singles.push({ field, score, index });
  });
  singles.sort((a, b) => b.score - a.score || a.index - b.index);
  if (singles.length > 0) return { kind: 'single', field: singles[0]!.field };

  const segments = scope
    .filter((field) => field.decision.role === 'otp-segment')
    .sort((a, b) => {
      const da = a.decision as Extract<FieldDecision, { role: 'otp-segment' }>;
      const db = b.decision as Extract<FieldDecision, { role: 'otp-segment' }>;
      return da.group - db.group || da.index - db.index;
    });
  if (segments.length === 0) return undefined;
  const group = (segments[0]!.decision as Extract<FieldDecision, { role: 'otp-segment' }>).group;
  return {
    kind: 'segmented',
    fields: segments.filter((field) => (field.decision as Extract<FieldDecision, { role: 'otp-segment' }>).group === group),
  };
}

export function fillPlanOf(targets: PlannedTargets): FillPlan {
  const plan: FillPlan = {};
  if (targets.username) plan.usernameKey = targets.username.key;
  if (targets.password) plan.passwordKey = targets.password.key;
  if (targets.otp) {
    plan.otp =
      targets.otp.kind === 'single'
        ? { kind: 'single', key: targets.otp.field.key }
        : { kind: 'segmented', keys: targets.otp.fields.map((field) => field.key) };
  }
  return plan;
}

/** Returns null when valid; otherwise an English invariant violation description. */
export function validateFillPlan(plan: FillPlan, fields: readonly ClassifiedField[]): string | null {
  const byKey = new Map(fields.map((field) => [field.key, field]));
  const claimed = new Map<number, string>();

  const claim = (key: number, label: string): string | null => {
    if (!byKey.has(key)) return label + ' target ' + key + ' does not exist';
    const existing = claimed.get(key);
    if (existing) return label + ' target ' + key + ' collides with ' + existing;
    claimed.set(key, label);
    return null;
  };

  if (plan.usernameKey !== undefined) {
    const field = byKey.get(plan.usernameKey);
    const error = claim(plan.usernameKey, 'username');
    if (error) return error;
    const contextualFallback =
      field?.decision.role === 'none' &&
      field.decision.reason === 'insufficient-evidence' &&
      plan.passwordKey !== undefined &&
      contextualUsernameFallbackEligible(field);
    if (field?.decision.role !== 'username' && !contextualFallback) {
      return 'username target ' + plan.usernameKey + ' is not a username field';
    }
  }
  if (plan.passwordKey !== undefined) {
    const field = byKey.get(plan.passwordKey);
    const error = claim(plan.passwordKey, 'password');
    if (error) return error;
    if (field?.decision.role !== 'password') return 'password target ' + plan.passwordKey + ' is not a password field';
  }
  if (plan.otp) {
    if (plan.otp.kind === 'single') {
      const field = byKey.get(plan.otp.key);
      const error = claim(plan.otp.key, 'otp');
      if (error) return error;
      if (field?.decision.role !== 'otp-single') return 'otp target ' + plan.otp.key + ' is not an OTP field';
    } else {
      if (plan.otp.keys.length === 0) return 'segmented otp plan has no keys';
      let group: number | undefined;
      for (const key of plan.otp.keys) {
        const field = byKey.get(key);
        const error = claim(key, 'otp segment');
        if (error) return error;
        if (field?.decision.role !== 'otp-segment') return 'otp segment target ' + key + ' is not an OTP segment';
        if (group === undefined) group = field.decision.group;
        else if (field.decision.group !== group) return 'otp segment target ' + key + ' belongs to a different group';
      }
    }
  }
  return null;
}

export function planFieldTargets(fields: readonly ClassifiedField[]): PlannedTargets {
  const visible = visibleFields(fields);
  const passwords = visible.filter((field) => field.decision.role === 'password');
  if (passwords.length > 1) return { hasWork: false };
  const password = passwords.length === 1 ? passwords[0] : undefined;
  const passwordCount = passwords.length;
  const username = chooseUsernameTarget(visible, password);
  const otp = chooseOtpTarget(visible, password);
  const hasWork = passwordCount === 1 || (passwordCount === 0 && username !== undefined) || otp !== undefined;
  if (!hasWork) return { hasWork: false };

  const passwordListTarget =
    passwordCount === 1 && password && typeOf(password) !== 'password' ? password : undefined;
  const datalist = username ?? (otp?.kind === 'single' ? otp.field : undefined) ?? passwordListTarget;
  const targets: PlannedTargets = { hasWork, username, password, otp, datalist };
  if (validateFillPlan(fillPlanOf(targets), fields) !== null) return { hasWork: false };
  return targets;
}
