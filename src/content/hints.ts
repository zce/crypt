/**
 * Pure field-hint heuristics shared by the autofill content script and tests.
 * DOM access stays in autofill.ts; these functions classify extracted signals
 * so the rules can be unit-tested without a browser.
 */

export interface FieldSignals {
  type: string;
  autocomplete: string;
  inputmode: string;
  name: string;
  id: string;
  placeholder: string;
  ariaLabel: string;
  title: string;
  label: string;
  data: string;
  className: string;
}

export const USERNAME_HINT = /user|email|e-mail|login|account|identifier|phone|mobile|telephone|\btel\b|用户名|邮箱|账号|帐号|手机|电话/;
export const OTP_HINT = /one.?time.?code|otp|totp|2fa|mfa|two.?factor|verif|passcode|security.?code|auth.?code|code|验证码|校验码|动态码|安全码|两步验证|双重验证/;
// OTP signals strong enough to keep a field out of username handling even
// when framework metadata (data-*, class) also contains words like "login".
export const STRONG_OTP_HINT = /one.?time.?code|otp|totp|2fa|mfa|two.?factor|passcode|security.?code|auth.?code|code|验证码|校验码|动态码|安全码|两步验证|双重验证/;
export const NOISY_HINT = /search|query|coupon|promo|newsletter|subscribe|captcha|country|postal|zip|cvv|cvc|invite|搜索|优惠|订阅|国家|邮编|邀请/;
export const NOISY_FORM = /newsletter|subscribe|search|promo|coupon|sign.?up|register|create.?account|forgot|reset|搜索|订阅|优惠|活动|注册|找回/;
export const PASSWORD_HINT = /passw|passwd|pwd|密码|密碼|パスワード|비밀번호/;

export function identityHint(field: FieldSignals): string {
  return [
    field.autocomplete,
    field.name,
    field.id,
    field.placeholder,
    field.ariaLabel,
    field.title,
    field.label,
  ]
    .join(' ')
    .toLowerCase();
}

export function primaryFieldHint(field: FieldSignals): string {
  return [field.autocomplete, field.inputmode, field.name, field.id, field.placeholder, field.ariaLabel, field.title, field.label]
    .join(' ')
    .toLowerCase();
}

export function fieldHint(field: FieldSignals): string {
  return [primaryFieldHint(field), field.data, field.className].join(' ').toLowerCase();
}

/** An unambiguous OTP field is never treated as a username field, even if data/class metadata says "login". */
export function isOtpField(field: FieldSignals): boolean {
  const autocompleteTokens = field.autocomplete.toLowerCase().split(/\s+/);
  if (autocompleteTokens.includes('one-time-code')) return true;
  const primary = primaryFieldHint(field);
  if (STRONG_OTP_HINT.test(primary)) return true;
  if (USERNAME_HINT.test(primary)) return false;
  const full = [primary, field.data, field.className].join(' ').toLowerCase();
  if (STRONG_OTP_HINT.test(full)) return true;
  return OTP_HINT.test(full) && !USERNAME_HINT.test(full);
}

export function isPasswordField(field: FieldSignals): boolean {
  if (field.type === 'password') return true;
  if (field.type !== 'text') return false;
  const hint = identityHint(field);
  if (!PASSWORD_HINT.test(hint)) return false;
  if (USERNAME_HINT.test(hint) || OTP_HINT.test(hint)) return false;
  return true;
}
