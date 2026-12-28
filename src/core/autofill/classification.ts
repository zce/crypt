/**
 * Exclusive field-role classification.
 *
 * Every field gets exactly one decision: username, password, otp-single,
 * otp-segment, none, or ambiguous. Ranking and filling consume these decisions
 * instead of re-running cross-role exclusions. The segmented OTP group is
 * discovered by the DOM adapter and accepted/rejected here.
 */

import { evidenceOfText, fieldEvidence, type FieldEvidence, type FieldFacts } from './hints';

export type FieldRole = 'username' | 'password' | 'otp-single' | 'otp-segment';
export type DecisionReason =
  | 'explicit-autocomplete'
  | 'password-type'
  | 'password-evidence'
  | 'username-identity'
  | 'username-type'
  | 'strong-otp'
  | 'weak-otp'
  | 'segmented-group'
  | 'incompatible-autocomplete'
  | 'noisy'
  | 'unsupported-type'
  | 'unsupported-length'
  | 'conflicting-evidence'
  | 'insufficient-evidence';

export type FieldDecision =
  | { role: 'username'; reason: DecisionReason }
  | { role: 'password'; reason: DecisionReason }
  | { role: 'otp-single'; reason: DecisionReason }
  | { role: 'otp-segment'; reason: DecisionReason; group: number; index: number }
  | { role: 'none'; reason: DecisionReason }
  | { role: 'ambiguous'; reason: DecisionReason };

export interface FieldContext {
  /** Rendered and editable; hidden/disabled/read-only fields are false. */
  visible: boolean;
  /** Form ownership key (null for form-less SPA inputs). */
  formKey: number | null;
  formNoisy: boolean;
  active: boolean;
}

export interface FieldSnapshot {
  key: number;
  facts: FieldFacts;
  context: FieldContext;
}

export interface ClassifiedField {
  key: number;
  facts: FieldFacts;
  context: FieldContext;
  evidence: FieldEvidence;
  decision: FieldDecision;
}

export interface SegmentedGroupCandidate {
  keys: readonly number[];
  /** Enclosing container id/aria-label text, already extracted by the DOM adapter. */
  contextHint: string;
}

const USERNAME_TYPES = new Set(['text', 'email', 'tel', 'search']);
const OTP_TYPES = new Set(['text', 'tel', 'number']);
const SEGMENT_TYPES = new Set(['text', 'tel', 'number']);

function fieldType(facts: FieldFacts): string {
  return (facts.type || 'text').toLowerCase();
}

function inputMode(facts: FieldFacts): string {
  return (facts.inputmode || '').trim().toLowerCase();
}

function baseDecision(facts: FieldFacts, evidence: FieldEvidence): FieldDecision {
  const type = fieldType(facts);
  const maxOne = facts.maxLength === 1;
  const ac = evidence.autocomplete;

  if (ac.newPassword || ac.incompatible) return { role: 'none', reason: 'incompatible-autocomplete' };
  if (evidence.noisy) return { role: 'none', reason: 'noisy' };

  // 1. Explicit autocomplete tokens have the highest semantic authority.
  if (ac.oneTimeCode) {
    if (type === 'password') return { role: 'ambiguous', reason: 'conflicting-evidence' };
    if (!OTP_TYPES.has(type)) return { role: 'none', reason: 'unsupported-type' };
    if (maxOne) return { role: 'none', reason: 'unsupported-length' };
    return { role: 'otp-single', reason: 'explicit-autocomplete' };
  }
  if (ac.currentPassword) {
    if (ac.username) return { role: 'ambiguous', reason: 'conflicting-evidence' };
    if (type === 'password' || type === 'text') {
      if (maxOne) return { role: 'none', reason: 'unsupported-length' };
      if (evidence.otpStrong) return { role: 'ambiguous', reason: 'conflicting-evidence' };
      return { role: 'password', reason: 'explicit-autocomplete' };
    }
    return { role: 'none', reason: 'unsupported-type' };
  }
  if (ac.username) {
    if (type === 'password') return { role: 'ambiguous', reason: 'conflicting-evidence' };
    if (maxOne) return { role: 'none', reason: 'unsupported-length' };
    if (USERNAME_TYPES.has(type) || type === 'hidden') return { role: 'username', reason: 'explicit-autocomplete' };
    return { role: 'none', reason: 'unsupported-type' };
  }

  // 2. Structural password inputs. A strong OTP label on a password input is a
  // real conflict, not permission to treat it as an OTP field.
  if (type === 'password') {
    if (maxOne) return { role: 'none', reason: 'unsupported-length' };
    if (evidence.otpStrong) return { role: 'ambiguous', reason: 'conflicting-evidence' };
    return { role: 'password', reason: 'password-type' };
  }

  // 3. Isolated maxlength=1 fields are resolved only as OTP segments later.
  if (maxOne) return { role: 'none', reason: 'unsupported-length' };

  const strongOtp = evidence.identity.otp === 'strong' || evidence.description.otp === 'strong';
  const weakOtp = !strongOtp && (evidence.identity.otp === 'weak' || evidence.description.otp === 'weak');
  const usernameEvidence = evidence.username;
  const passwordEvidence = evidence.password;

  // 4. Strong OTP semantics win over username words in the same field
  // ("Email verification code", "Phone code", "Login code"), but conflict
  // with password evidence. Recognized OTP fields never fall back to username.
  if (strongOtp) {
    if (passwordEvidence) return { role: 'ambiguous', reason: 'conflicting-evidence' };
    if (OTP_TYPES.has(type)) return { role: 'otp-single', reason: 'strong-otp' };
    return { role: 'none', reason: 'unsupported-type' };
  }

  // 5. Password-like text fields (e.g. Google's Passwd input) must be
  // uncontested. A username/password conflict is ambiguous, not username.
  if (passwordEvidence) {
    if (usernameEvidence || weakOtp) return { role: 'ambiguous', reason: 'conflicting-evidence' };
    if (type === 'text') return { role: 'password', reason: 'password-evidence' };
    return { role: 'none', reason: 'unsupported-type' };
  }

  // 6. Username fields, including hidden prefilled identifiers (never fill
  // targets because their context.visible is false).
  if (usernameEvidence || type === 'email') {
    if (USERNAME_TYPES.has(type) || type === 'hidden') {
      const reason = type === 'email' || inputMode(facts) === 'email' || inputMode(facts) === 'tel' ? 'username-type' : 'username-identity';
      return { role: 'username', reason };
    }
    return { role: 'none', reason: 'unsupported-type' };
  }

  // 7. Bare verification words are OTP only when no stronger role exists.
  if (weakOtp) {
    if (OTP_TYPES.has(type)) return { role: 'otp-single', reason: 'weak-otp' };
    return { role: 'none', reason: 'unsupported-type' };
  }

  return { role: 'none', reason: 'insufficient-evidence' };
}

/** Adapter-side filter: avoids clustering obvious non-OTP boxes before group resolution. */
export function isSegmentedBoxCandidate(snapshot: FieldSnapshot): boolean {
  if (!snapshot.context.visible || snapshot.facts.maxLength !== 1) return false;
  const type = fieldType(snapshot.facts);
  if (!SEGMENT_TYPES.has(type)) return false;
  const evidence = fieldEvidence(snapshot.facts);
  if (evidence.noisy || evidence.autocomplete.newPassword || evidence.autocomplete.incompatible) return false;
  if (evidence.autocomplete.username || evidence.autocomplete.currentPassword) return false;
  if (evidence.password && !evidence.username && !evidence.otpHint) return false;
  return true;
}

function validSegmentBox(snapshot: FieldSnapshot, decision: FieldDecision): boolean {
  if (!isSegmentedBoxCandidate(snapshot)) return false;
  if (decision.role === 'password' || decision.role === 'ambiguous') return false;
  return true;
}

interface EvaluatedGroup {
  keys: number[];
  score: number;
  order: number;
}

function resolveSegmentedGroup(
  snapshots: readonly FieldSnapshot[],
  evidence: readonly FieldEvidence[],
  decisions: readonly FieldDecision[],
  groups: readonly SegmentedGroupCandidate[],
): number[] | null {
  const indexByKey = new Map(snapshots.map((snapshot, index) => [snapshot.key, index]));
  const visiblePasswords = snapshots
    .map((snapshot, index) => ({ snapshot, decision: decisions[index]! }))
    .filter((entry) => entry.snapshot.context.visible && entry.decision.role === 'password')
    .map((entry) => entry.snapshot);
  const password = visiblePasswords.length === 1 ? visiblePasswords[0] : undefined;
  const candidates: EvaluatedGroup[] = [];

  groups.forEach((group, order) => {
    const keys = [...group.keys];
    if (keys.length < 4 || keys.length > 10 || new Set(keys).size !== keys.length) return;
    let otpHint = evidenceOfText(group.contextHint).otp !== 'none';
    let allNumeric = true;
    let formKey: number | null = null;
    for (let member = 0; member < keys.length; member += 1) {
      const index = indexByKey.get(keys[member]!);
      if (index === undefined) return;
      const snapshot = snapshots[index]!;
      const memberEvidence = evidence[index]!;
      const decision = decisions[index]!;
      if (!validSegmentBox(snapshot, decision)) return;
      if (memberEvidence.otpHint) otpHint = true;
      const type = fieldType(snapshot.facts);
      if (!(type === 'number' || inputMode(snapshot.facts) === 'numeric')) allNumeric = false;
      if (member === 0) formKey = snapshot.context.formKey;
    }
    const looksLikeOtp = otpHint || allNumeric;
    if (!looksLikeOtp) return;
    let score = 0;
    if (otpHint) score += 5;
    if (allNumeric) score += 2;
    if (password && formKey !== null && formKey === password.context.formKey) score += 2;
    candidates.push({ keys, score, order });
  });

  candidates.sort((a, b) => b.score - a.score || a.order - b.order);
  return candidates[0]?.keys ?? null;
}

export function classifyFields(
  snapshots: readonly FieldSnapshot[],
  segments: readonly SegmentedGroupCandidate[] = [],
): ClassifiedField[] {
  const evidence = snapshots.map((snapshot) => fieldEvidence(snapshot.facts));
  const baseDecisions = snapshots.map((snapshot, index) => baseDecision(snapshot.facts, evidence[index]!));
  const chosenGroup = resolveSegmentedGroup(snapshots, evidence, baseDecisions, segments);
  const chosenIndex = new Map<number, number>();
  if (chosenGroup) chosenGroup.forEach((key, index) => chosenIndex.set(key, index));

  return snapshots.map((snapshot, index) => {
    const segmentIndex = chosenIndex.get(snapshot.key);
    const decision: FieldDecision =
      segmentIndex !== undefined
        ? { role: 'otp-segment', reason: 'segmented-group', group: 0, index: segmentIndex }
        : baseDecisions[index]!;
    return {
      key: snapshot.key,
      facts: snapshot.facts,
      context: snapshot.context,
      evidence: evidence[index]!,
      decision,
    };
  });
}
