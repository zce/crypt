/**
 * Lexical field evidence for autofill.
 *
 * Rules live only in this module: text normalization, vocabulary and parsing
 * of explicit autocomplete tokens. Role arbitration lives in classification.ts
 * and ranking/planning lives in plan.ts. DOM extraction stays in
 * src/content/autofill.ts so every rule here can be tested without a browser.
 */

export interface FieldFacts {
  /** Lower-case input type, or "text" when the attribute is absent. */
  type: string;
  autocomplete: string;
  inputmode: string;
  /** Parsed maxlength; 1 also covers non-text inputs whose attribute says 1. */
  maxLength: number;
  name: string;
  id: string;
  placeholder: string;
  ariaLabel: string;
  title: string;
  label: string;
}

export type OtpStrength = 'strong' | 'weak' | 'none';

export interface TextEvidence {
  username: boolean;
  password: boolean;
  otp: OtpStrength;
  otpSpecific: boolean;
  otpGeneric: boolean;
  noisy: boolean;
}

export interface AutocompleteEvidence {
  tokens: readonly string[];
  oneTimeCode: boolean;
  /** Standard tokens identifying a login identifier field. */
  username: boolean;
  currentPassword: boolean;
  newPassword: boolean;
  incompatible: boolean;
}

export interface FieldEvidence {
  autocomplete: AutocompleteEvidence;
  identity: TextEvidence;
  description: TextEvidence;
  noisy: boolean;
  username: boolean;
  password: boolean;
  otpStrong: boolean;
  otpHint: boolean;
  otpSpecific: boolean;
  otpGeneric: boolean;
}

// Keep every term boundary-aware. normalizeText() splits camelCase and common
// separators first, so "one-time-code" -> "one time code" and "code" never
// matches inside "barcode" or "postcode".
const USERNAME_HINT = /(?:^|\s)(?:user\w*|login\w*|account\w*|identifier\w*|phone\w*|mobile\w*|telephone|tel|e ?mail\w*)(?=$|\s)|用户名|邮箱|账号|帐号|手机|电话/;
const PASSWORD_HINT = /(?:^|\s)(?:passw\w*|\w*pwd\w*)(?=$|\s)|密码|密碼|パスワード|비밀번호/;

// Specific authenticator vocabulary (used for ranking and strong evidence).
const OTP_SPECIFIC_HINT = /(?:^|\s)(?:one ?time ?code|otp|totp|2fa|mfa|two ?factor)(?=$|\s)/;
// Generic code vocabulary (still OTP when no competing purpose).
const OTP_GENERIC_HINT = /(?:^|\s)(?:verif\w*|passcode|security ?code|auth(?:entication)? ?code|code)(?=$|\s)|验证码|校验码|动态码|安全码|两步验证|双重验证/;
// Strong OTP terms beat username words such as "email" or "login" in the same
// label ("Email verification code", "Login code", "Phone verification code").
const OTP_STRONG_HINT = /(?:^|\s)(?:code|otp|totp|2fa|mfa|passcode|two ?factor|one ?time ?code|security ?code|auth(?:entication)? ?code|verif\w* ?code|(?:email|sms|phone|login|access|backup|recovery|otp|totp)\w*code)(?=$|\s)|验证码|校验码|动态码|安全码|两步验证|双重验证/;
// Bare "verify"/"verification" without "code" is weak: "Email for verification"
// is a username field, not an OTP field.
const OTP_WEAK_HINT = /(?:^|\s)verif\w*(?=$|\s)/;

const NOISY_HINT = /(?:^|\s)(?:search\w*|query\w*|coupon\w*|promo\w*|newsletter\w*|subscribe\w*|captcha\w*|country\w*|postal\w*|postcode|zip\w*|barcode|cvv|cvc|invite\w*)(?=$|\s)|搜索|优惠|订阅|国家|邮编|邀请/;
const NOISY_FORM_HINT = /(?:^|\s)(?:newsletter\w*|subscribe\w*|search\w*|promo\w*|coupon\w*|sign ?up|register\w*|create ?account|forgot\w*|reset\w*)(?=$|\s)|搜索|订阅|优惠|活动|注册|找回/;

const INCOMPATIBLE_AUTOCOMPLETE = new Set([
  'postal-code',
  'country',
  'cc-number',
  'cc-exp',
  'cc-exp-month',
  'cc-exp-year',
  'cc-csc',
  'cc-type',
  'cc-name',
  'bday',
  'bday-day',
  'bday-month',
  'bday-year',
  'sex',
  'url',
  'photo',
]);

const EMPTY_TEXT_EVIDENCE: TextEvidence = Object.freeze({
  username: false,
  password: false,
  otp: 'none',
  otpSpecific: false,
  otpGeneric: false,
  noisy: false,
});

/** Normalizes field text: camelCase boundaries, separators, whitespace and case. */
export function normalizeText(raw: string): string {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-./]+/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function evidenceOfText(raw: string): TextEvidence {
  const text = normalizeText(raw);
  if (!text) return EMPTY_TEXT_EVIDENCE;
  const strong = OTP_STRONG_HINT.test(text);
  const weak = !strong && OTP_WEAK_HINT.test(text);
  return {
    username: USERNAME_HINT.test(text),
    password: PASSWORD_HINT.test(text),
    otp: strong ? 'strong' : weak ? 'weak' : 'none',
    otpSpecific: OTP_SPECIFIC_HINT.test(text),
    otpGeneric: OTP_GENERIC_HINT.test(text),
    noisy: NOISY_HINT.test(text),
  };
}

export function parseAutocomplete(raw: string): AutocompleteEvidence {
  const tokens = raw.toLowerCase().split(/\s+/).filter(Boolean);
  const has = (token: string) => tokens.includes(token);
  const oneTimeCode = has('one-time-code');
  const currentPassword = has('current-password');
  const newPassword = has('new-password');
  const username = has('username') || has('email') || has('tel');
  const incompatible = tokens.some((token) => INCOMPATIBLE_AUTOCOMPLETE.has(token) || token.startsWith('cc-'));
  return { tokens, oneTimeCode, username, currentPassword, newPassword, incompatible };
}

export function fieldEvidence(facts: FieldFacts): FieldEvidence {
  const autocomplete = parseAutocomplete(facts.autocomplete || '');
  const identity = evidenceOfText([facts.name, facts.id].join(' '));
  const description = evidenceOfText([facts.placeholder, facts.ariaLabel, facts.title, facts.label].join(' '));
  const inputmode = normalizeText(facts.inputmode || '');
  const inputModeUsername = inputmode === 'email' || inputmode === 'tel';
  const username = autocomplete.username || inputModeUsername || identity.username || description.username;
  const password = autocomplete.currentPassword || identity.password || description.password;
  const otpStrong = autocomplete.oneTimeCode || identity.otp === 'strong' || description.otp === 'strong';
  const otpHint = otpStrong || identity.otp === 'weak' || description.otp === 'weak';
  const otpSpecific = autocomplete.oneTimeCode || identity.otpSpecific || description.otpSpecific;
  const otpGeneric = autocomplete.oneTimeCode || identity.otpGeneric || description.otpGeneric;
  const noisy = identity.noisy || description.noisy;
  return { autocomplete, identity, description, noisy, username, password, otpStrong, otpHint, otpSpecific, otpGeneric };
}

export function isNoisyForm(text: string): boolean {
  return NOISY_FORM_HINT.test(normalizeText(text));
}
