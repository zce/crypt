export interface FillPayload {
  mode: 'credentials' | 'totp';
  username?: string;
  password?: string;
  totp?: string;
}

export type FillFailureReason =
  | 'no-password-field'
  | 'no-otp-field'
  | 'no-fields'
  | 'invalid-payload'
  | 'no-result'
  | 'restricted-page'
  | 'injection-failed';

export interface FillResult {
  ok: boolean;
  filledUsername?: boolean;
  filledPassword?: boolean;
  filledTotp?: boolean;
  otpMode?: 'single' | 'segmented';
  reason?: FillFailureReason;
}

/**
 * This function is serialized by chrome.scripting.executeScript and executed
 * inside the active tab after an explicit user click. It MUST be fully
 * self-contained (no references to module scope). It never submits forms and
 * never returns field values; the popup only receives the summary below.
 */
export function fillPage(payload: FillPayload): FillResult {
  if (!payload || (payload.mode !== 'credentials' && payload.mode !== 'totp')) {
    return { ok: false, reason: 'invalid-payload' };
  }

  const isVisible = (input: HTMLInputElement): boolean => {
    if (input.disabled || input.readOnly) return false;
    const type = (input.getAttribute('type') || 'text').toLowerCase();
    if (type === 'hidden' || type === 'submit' || type === 'button' || type === 'reset' || type === 'checkbox' || type === 'radio' || type === 'file' || type === 'image') {
      return false;
    }
    if (input.getAttribute('aria-hidden') === 'true') return false;
    const style = window.getComputedStyle(input);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = input.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  const setValue = (input: HTMLInputElement, value: string): void => {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    try {
      input.focus({ preventScroll: false });
    } catch {
      input.focus();
    }
    if (descriptor && descriptor.set) descriptor.set.call(input, value);
    else input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const visibleInputs = Array.from(document.querySelectorAll('input')).filter((input) => isVisible(input)) as HTMLInputElement[];
  if (visibleInputs.length === 0) return { ok: false, reason: payload.mode === 'credentials' ? 'no-password-field' : 'no-otp-field' };

  const typeOf = (input: HTMLInputElement): string => (input.getAttribute('type') || 'text').toLowerCase();
  const hintOf = (input: HTMLInputElement): string => {
    const data = input.dataset || {};
    return [
      input.getAttribute('autocomplete') || '',
      input.name || '',
      input.id || '',
      input.placeholder || '',
      input.getAttribute('aria-label') || '',
      input.getAttribute('title') || '',
      data.otp || '',
      data.testid || '',
      Object.keys(data).join(' '),
      input.className || '',
    ]
      .join(' ')
      .toLowerCase();
  };

  const usernameHint = /user|email|e-mail|login|account|identifier|用户名|邮箱|账号|帐号/;
  const otpHint = /one-time-code|otp|totp|2fa|mfa|two.?factor|verif|passcode|security.?code|auth.?code|code|验证码|校验码|动态码|安全码|两步验证|双重验证/;
  const noisyHint = /search|query|coupon|promo|newsletter|captcha|country|phone|postal|zip|cvv|cvc|invite|搜索|优惠|订阅|国家|邮编|电话|邀请/;

  if (payload.mode === 'credentials') {
    const username = typeof payload.username === 'string' ? payload.username : '';
    const password = typeof payload.password === 'string' ? payload.password : '';
    if (!username && !password) return { ok: false, reason: 'no-fields' };

    const passwordInputs = visibleInputs.filter((input) => typeOf(input) === 'password');
    let passwordInput: HTMLInputElement | undefined;
    if (password) {
      if (passwordInputs.length === 0) return { ok: false, reason: 'no-password-field' };
      const active = document.activeElement;
      passwordInput = passwordInputs.find((input) => input === active) || passwordInputs[0];
    }

    let usernameInput: HTMLInputElement | undefined;
    if (username) {
      let bestScore = -100;
      for (const input of visibleInputs) {
        const type = typeOf(input);
        if (!(type === 'text' || type === 'email' || type === 'tel' || type === '')) continue;
        if (passwordInput) {
          const position = input.compareDocumentPosition(passwordInput);
          if (!(position & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
        }
        const hint = hintOf(input);
        const autocomplete = (input.getAttribute('autocomplete') || '').toLowerCase();
        if (otpHint.test(hint)) continue;
        if (noisyHint.test(hint)) continue;
        if (input.maxLength === 1) continue;
        let score = 0;
        if (type === 'email') score += 6;
        if (type === 'tel') score -= 2;
        if (/username|email|e-mail/.test(autocomplete)) score += 5;
        if (usernameHint.test(hint)) score += 4;
        if (passwordInput) {
          if (input.form && input.form === passwordInput.form) score += 3;
          // Prefer the closest preceding text/email field.
          const inputsInForm = visibleInputs.filter((candidate) => (passwordInput!.form ? candidate.form === passwordInput!.form : true));
          const distance = inputsInForm.indexOf(passwordInput) - inputsInForm.indexOf(input);
          if (distance > 0 && distance <= 3) score += 4 - distance;
        }
        if (score > bestScore) {
          bestScore = score;
          usernameInput = input;
        }
      }
    }

    let filledUsername = false;
    let filledPassword = false;
    if (username && usernameInput) {
      setValue(usernameInput, username);
      filledUsername = true;
    }
    if (password && passwordInput) {
      setValue(passwordInput, password);
      filledPassword = true;
    }
    if (!filledUsername && !filledPassword) {
      return { ok: false, reason: password ? 'no-password-field' : 'no-fields' };
    }
    return { ok: true, filledUsername, filledPassword };
  }

  // mode === 'totp'
  const code = typeof payload.totp === 'string' ? payload.totp.replace(/\D/g, '') : '';
  if (!code) return { ok: false, reason: 'invalid-payload' };

  const passwordInputs = visibleInputs.filter((input) => typeOf(input) === 'password');
  const focusPassword = passwordInputs[0];

  // 1) Prefer a single, clearly hinted OTP input.
  const singleCandidates: Array<{ input: HTMLInputElement; score: number }> = [];
  for (const input of visibleInputs) {
    const type = typeOf(input);
    if (!(type === 'text' || type === 'tel' || type === 'number' || type === '')) continue;
    if (input.maxLength === 1) continue;
    const hint = hintOf(input);
    const autocomplete = (input.getAttribute('autocomplete') || '').toLowerCase();
    if (noisyHint.test(hint)) continue;
    if (usernameHint.test(hint) && !otpHint.test(hint)) continue;
    let score = 0;
    if (autocomplete === 'one-time-code') score += 12;
    if (/one-time-code|otp|totp|2fa|mfa|two.?factor/.test(hint)) score += 8;
    if (/verif|passcode|security.?code|auth.?code|code|验证码|校验码|动态码|安全码|两步验证|双重验证/.test(hint)) score += 5;
    if ((input.getAttribute('inputmode') || '').toLowerCase() === 'numeric' || type === 'number') score += 2;
    if (focusPassword && input.form && input.form === focusPassword.form) score += 3;
    if (focusPassword) {
      const position = focusPassword.compareDocumentPosition(input);
      if (position & Node.DOCUMENT_POSITION_FOLLOWING) score += 1;
    }
    if (input === document.activeElement) score += 1;
    if (score >= 4) singleCandidates.push({ input, score });
  }
  singleCandidates.sort((a, b) => b.score - a.score);
  if (singleCandidates.length > 0) {
    setValue(singleCandidates[0]!.input, code);
    return { ok: true, filledTotp: true, otpMode: 'single' };
  }

  // 2) Best-effort support for segmented single-character OTP boxes.
  const singleCharInputs = visibleInputs.filter((input) => {
    const type = typeOf(input);
    if (!(type === 'text' || type === 'tel' || type === 'number' || type === 'password' || type === '')) return false;
    const max = input.getAttribute('maxlength');
    return max === '1' || input.maxLength === 1;
  });
  const withinAncestors = (first: HTMLInputElement, second: HTMLInputElement): boolean => {
    let node: Element | null = first.parentElement;
    for (let depth = 0; depth < 4 && node; depth += 1) {
      if (node.contains(second)) return true;
      node = node.parentElement;
    }
    return false;
  };
  const clusters: HTMLInputElement[][] = [];
  for (const input of singleCharInputs) {
    const last = clusters[clusters.length - 1];
    if (last && withinAncestors(last[0]!, input)) last.push(input);
    else clusters.push([input]);
  }
  const boxes = clusters
    .filter((cluster) => cluster.length >= 4 && cluster.length <= 10)
    .map((cluster) => {
      const hint = cluster.map((input) => hintOf(input)).join(' ') + ' ' + (cluster[0]!.parentElement?.parentElement?.className || '').toLowerCase();
      let score = 0;
      if (otpHint.test(hint)) score += 5;
      if (focusPassword && cluster[0]!.form && cluster[0]!.form === focusPassword.form) score += 2;
      return { cluster, score };
    })
    .sort((a, b) => b.score - a.score);
  const chosen = boxes.find((entry) => entry.cluster.length >= code.length) || boxes[0];
  if (chosen && chosen.cluster.length >= code.length) {
    for (let index = 0; index < code.length; index += 1) {
      setValue(chosen.cluster[index]!, code[index]!);
    }
    return { ok: true, filledTotp: true, otpMode: 'segmented' };
  }

  // 3) Conservative fallback: a focused numeric input that is not a username field.
  const active = document.activeElement;
  if (active instanceof HTMLInputElement && isVisible(active)) {
    const type = typeOf(active);
    const hint = hintOf(active);
    const numeric = (active.getAttribute('inputmode') || '').toLowerCase() === 'numeric' || type === 'number';
    if ((type === 'text' || type === 'tel' || type === 'number' || type === '') && numeric && !noisyHint.test(hint) && !usernameHint.test(hint)) {
      setValue(active, code);
      return { ok: true, filledTotp: true, otpMode: 'single' };
    }
  }

  return { ok: false, reason: 'no-otp-field' };
}
