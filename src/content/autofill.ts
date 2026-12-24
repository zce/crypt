// Silent autofill content script. Bundled as a standalone classic script
// (no imports/exports) and injected into http/https pages and frames.
// Single matching account: silent fill with zero injected elements.
// Multiple matching accounts: one hidden native <datalist> bound to the login
// field; the browser renders its own autofill-style suggestion dropdown.
// It never logs credentials, never submits forms and never renders passwords.
(() => {
  'use strict';

  interface Credential {
    id: string;
    title: string;
    username: string;
    password: string;
    hasTotp: boolean;
  }

  interface UsernameCandidate {
    input: HTMLInputElement;
    score: number;
  }

  type OtpTarget =
    | { kind: 'single'; input: HTMLInputElement }
    | { kind: 'segmented'; boxes: HTMLInputElement[] };

  const MSG_GET_MATCHES = 'CRYPT_GET_MATCHES';
  const MSG_GET_OTP = 'CRYPT_GET_OTP';

  type UiLocale = 'zh' | 'en';

  function initialUiLocale(): UiLocale {
    try {
      const uiLanguage = chrome.i18n?.getUILanguage?.() ?? '';
      if (uiLanguage.trim() !== '') return uiLanguage.trim().toLowerCase().startsWith('zh') ? 'zh' : 'en';
    } catch {
      // Fall through to navigator languages outside an extension context.
    }
    const language = navigator.languages?.[0] || navigator.language || 'en';
    return language.trim().toLowerCase().startsWith('zh') ? 'zh' : 'en';
  }

  let uiLocale: UiLocale = initialUiLocale();
  function tr(zh: string, en: string): string {
    return uiLocale === 'zh' ? zh : en;
  }

  const USERNAME_HINT = /user|email|e-mail|login|account|identifier|phone|mobile|telephone|\btel\b|用户名|邮箱|账号|帐号|手机|电话/;
  const OTP_HINT = /one-time-code|otp|totp|2fa|mfa|two.?factor|verif|passcode|security.?code|auth.?code|code|验证码|校验码|动态码|安全码|两步验证|双重验证/;
  const NOISY_HINT = /search|query|coupon|promo|newsletter|subscribe|captcha|country|postal|zip|cvv|cvc|invite|搜索|优惠|订阅|国家|邮编|邀请/;
  const NOISY_FORM = /newsletter|subscribe|search|promo|coupon|sign.?up|register|create.?account|forgot|reset|搜索|订阅|优惠|活动|注册|找回/;
  const PASSWORD_HINT = /passw|passwd|pwd|密码|密碼|パスワード|비밀번호/;

  // Zero-width prefix distinguishes a native datalist selection from manual typing.
  const DATALIST_MARKER = '\u200B';
  const DATALIST_ID = 'crypt-autofill-' + Math.random().toString(36).slice(2, 10);

  const filledFields = new WeakSet<HTMLInputElement>();
  let credentialPromise: Promise<Credential[]> | null = null;
  let credentialCount = 0;
  let credentialFetchedAt = 0;
  let refreshNextScan = false;
  let scanTimer: number | undefined;
  let scanInFlight = false;
  let rescanRequested = false;

  let currentMatches: Credential[] = [];
  let selectedCredentialId: string | null = null;

  let datalistEl: HTMLDataListElement | null = null;
  let datalistInput: HTMLInputElement | null = null;
  let datalistPreviousList: string | null = null;
  let datalistOwnerKey = '';
  let datalistOptionMap = new Map<string, string>();
  let selectionApplying = false;

  function typeOf(input: HTMLInputElement): string {
    return (input.getAttribute('type') || 'text').toLowerCase();
  }

  function isVisible(input: HTMLInputElement): boolean {
    if (input.disabled || input.readOnly) return false;
    const type = typeOf(input);
    if (type === 'hidden' || type === 'submit' || type === 'button' || type === 'reset' || type === 'checkbox' || type === 'radio' || type === 'file' || type === 'image' || type === 'range' || type === 'color') {
      return false;
    }
    if (input.getAttribute('aria-hidden') === 'true') return false;
    const style = window.getComputedStyle(input);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = input.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || rect.right <= 0 || rect.bottom <= 0) return false;
    return true;
  }

  function visibleInputs(): HTMLInputElement[] {
    return Array.from(document.querySelectorAll('input')).filter((input) => isVisible(input));
  }

  function labelHint(input: HTMLInputElement): string {
    const parts: string[] = [];
    if (input.labels) {
      for (const label of Array.from(input.labels)) {
        const text = (label.textContent || '').replace(/\s+/g, ' ').trim();
        if (text) parts.push(text.slice(0, 80));
      }
    }
    const labelledBy = (input.getAttribute('aria-labelledby') || '').trim();
    if (labelledBy) {
      const root = input.getRootNode();
      const lookupRoot = root instanceof ShadowRoot ? root : document;
      for (const id of labelledBy.split(/\s+/)) {
        const element = id ? lookupRoot.getElementById(id) : null;
        const text = (element?.textContent || '').replace(/\s+/g, ' ').trim();
        if (text) parts.push(text.slice(0, 80));
      }
    }
    return parts.join(' ');
  }

  function hintOf(input: HTMLInputElement): string {
    const data = input.dataset || {};
    const dataText = Object.keys(data)
      .map((key) => key + ' ' + (data[key] ?? ''))
      .join(' ');
    return [
      input.getAttribute('autocomplete') || '',
      input.getAttribute('inputmode') || '',
      input.name || '',
      input.id || '',
      input.placeholder || '',
      input.getAttribute('aria-label') || '',
      input.getAttribute('title') || '',
      labelHint(input),
      dataText,
      typeof input.className === 'string' ? input.className : '',
    ]
      .join(' ')
      .toLowerCase();
  }

  function passwordHintOf(input: HTMLInputElement): string {
    return [
      input.getAttribute('autocomplete') || '',
      input.name || '',
      input.id || '',
      input.placeholder || '',
      input.getAttribute('aria-label') || '',
      input.getAttribute('title') || '',
      labelHint(input),
    ]
      .join(' ')
      .toLowerCase();
  }

  /** Treats real password inputs and text inputs explicitly labelled as passwords (e.g. Google's Passwd field) alike. */
  function isPasswordLike(input: HTMLInputElement): boolean {
    const type = typeOf(input);
    if (type === 'password') return true;
    if (type !== 'text') return false;
    const hint = passwordHintOf(input);
    if (!PASSWORD_HINT.test(hint)) return false;
    if (USERNAME_HINT.test(hint) || OTP_HINT.test(hint)) return false;
    return true;
  }

  function formLooksNoisy(form: HTMLFormElement): boolean {
    const controls = Array.from(form.querySelectorAll('button, input[type=submit], a'))
      .slice(0, 20)
      .map((element) => (element.textContent || (element as HTMLInputElement).value || '').trim())
      .join(' ');
    const text = [
      form.id,
      typeof form.className === 'string' ? form.className : '',
      form.getAttribute('action') || '',
      form.getAttribute('aria-label') || '',
      controls,
    ]
      .join(' ')
      .toLowerCase();
    return NOISY_FORM.test(text);
  }

  function isFillable(input: HTMLInputElement): boolean {
    return !filledFields.has(input) && input.value.trim() === '';
  }

  /** Sets a field natively and fires input/change. force=true is used only after an explicit account choice. */
  function setField(input: HTMLInputElement, value: string, force = false): void {
    if (!force) {
      if (filledFields.has(input) || input.value.trim() !== '') return;
    }
    try {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(input, value);
      else input.value = value;
      filledFields.add(input);
      input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    } catch {
      // Leave the field alone if the page rejects writes.
    }
  }

  function normalizeUsername(value: string): string {
    return value.trim().toLowerCase();
  }

  function requestCredentials(force = false): Promise<Credential[]> {
    const now = Date.now();
    const stale = force || (credentialCount === 0 && now - credentialFetchedAt > 3000);
    if (!credentialPromise || (stale && now - credentialFetchedAt > 1000)) {
      credentialFetchedAt = now;
      credentialPromise = Promise.resolve()
        .then(() => chrome.runtime.sendMessage({ type: MSG_GET_MATCHES }))
        .then((response: unknown) => {
          const raw =
            response && typeof response === 'object' && Array.isArray((response as { matches?: unknown }).matches)
              ? (response as { matches: unknown[] }).matches
              : [];
          const matches: Credential[] = [];
          for (const entry of raw) {
            if (!entry || typeof entry !== 'object') continue;
            const record = entry as Record<string, unknown>;
            if (typeof record.id !== 'string' || typeof record.username !== 'string' || typeof record.password !== 'string') continue;
            matches.push({
              id: record.id,
              title: typeof record.title === 'string' ? record.title : '',
              username: record.username,
              password: record.password,
              hasTotp: Boolean(record.hasTotp),
            });
          }
          const requestedLocale = (response as { locale?: unknown } | null)?.locale;
          if (requestedLocale === 'zh' || requestedLocale === 'en') uiLocale = requestedLocale;
          credentialCount = matches.length;
          return matches;
        })
        .catch(() => {
          credentialCount = 0;
          return [] as Credential[];
        });
    }
    return credentialPromise;
  }

  function requestOtp(id: string): Promise<string | null> {
    return Promise.resolve()
      .then(() => chrome.runtime.sendMessage({ type: MSG_GET_OTP, id }))
      .then((response: unknown) => {
        if (!response || typeof response !== 'object') return null;
        const code = (response as { code?: unknown }).code;
        return typeof code === 'string' && /^\d+$/.test(code) ? code : null;
      })
      .catch(() => null);
  }

  function collectUsernameCandidates(inputs: HTMLInputElement[], passwordInput?: HTMLInputElement): UsernameCandidate[] {
    const candidates: UsernameCandidate[] = [];
    const passwordForm = passwordInput?.form ?? null;
    const inputsInForm = passwordInput
      ? inputs.filter((candidate) => (passwordForm ? candidate.form === passwordForm : true))
      : [];
    for (const input of inputs) {
      const type = typeOf(input);
      if (!(type === 'text' || type === 'email' || type === 'tel' || type === 'search')) continue;
      if (input.maxLength === 1 || isPasswordLike(input)) continue;
      const hint = hintOf(input);
      if (NOISY_HINT.test(hint)) continue;
      if (OTP_HINT.test(hint) && !USERNAME_HINT.test(hint)) continue;
      if (!passwordInput && input.form && formLooksNoisy(input.form)) continue;
      const autocomplete = (input.getAttribute('autocomplete') || '').toLowerCase();
      const inputmode = (input.getAttribute('inputmode') || '').toLowerCase();
      // A username input normally precedes the password field, but some
      // DOM layouts/portals reverse the order; allow it with a small penalty.
      const afterPassword = Boolean(
        passwordInput && !(input.compareDocumentPosition(passwordInput) & Node.DOCUMENT_POSITION_FOLLOWING),
      );
      let score = 0;
      if (type === 'email') score += 6;
      if (inputmode === 'email') score += 3;
      if (/username|email|e-mail/.test(autocomplete)) score += 5;
      if (USERNAME_HINT.test(hint)) score += 4;
      if (passwordInput) {
        if (input.form && input.form === passwordForm) score += 3;
        const distance = inputsInForm.indexOf(passwordInput) - inputsInForm.indexOf(input);
        if (distance > 0 && distance <= 3) score += 4 - distance;
        if (afterPassword) score -= 2;
      }
      if (score >= 4) candidates.push({ input, score });
    }
    candidates.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const position = a.input.compareDocumentPosition(b.input);
      if (position & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
      if (position & Node.DOCUMENT_POSITION_PRECEDING) return 1;
      return 0;
    });
    return candidates;
  }

  function loginLikeValue(input: HTMLInputElement): string {
    if (isPasswordLike(input) || input.maxLength === 1) return '';
    const value = normalizeUsername(input.value);
    if (!value) return '';
    const type = typeOf(input);
    const hint = hintOf(input);
    if (NOISY_HINT.test(hint)) return '';
    const autocomplete = (input.getAttribute('autocomplete') || '').toLowerCase();
    const loginLike =
      type === 'email' ||
      /username|email|e-mail/.test(autocomplete) ||
      (USERNAME_HINT.test(hint) && !OTP_HINT.test(hint) && !PASSWORD_HINT.test(hint));
    return loginLike ? value : '';
  }

  function currentUsernameValue(inputs: HTMLInputElement[], preferred?: HTMLInputElement): string {
    if (preferred && preferred.value.trim()) return normalizeUsername(preferred.value);
    for (const input of inputs) {
      const value = loginLikeValue(input);
      if (value) return value;
    }
    return '';
  }

  /** Reads a prefilled identifier from hidden/off-screen step inputs (e.g. Google keeps the previous email around). */
  function hiddenUsernameValue(visible: HTMLInputElement[]): string {
    const visibleSet = new Set(visible);
    for (const input of Array.from(document.querySelectorAll('input'))) {
      if (visibleSet.has(input)) continue;
      const value = loginLikeValue(input);
      if (value) return value;
    }
    return '';
  }

  function otpSingleCandidates(inputs: HTMLInputElement[], passwords: HTMLInputElement[]): Array<{ input: HTMLInputElement; score: number }> {
    const password = passwords.length === 1 ? passwords[0] : undefined;
    const result: Array<{ input: HTMLInputElement; score: number }> = [];
    for (const input of inputs) {
      const type = typeOf(input);
      if (!(type === 'text' || type === 'tel' || type === 'number')) continue;
      if (input.maxLength === 1 || isPasswordLike(input)) continue;
      const hint = hintOf(input);
      if (NOISY_HINT.test(hint)) continue;
      if (USERNAME_HINT.test(hint) && !OTP_HINT.test(hint)) continue;
      const autocomplete = (input.getAttribute('autocomplete') || '').toLowerCase();
      let score = 0;
      if (autocomplete === 'one-time-code') score += 12;
      if (/one-time-code|otp|totp|2fa|mfa|two.?factor/.test(hint)) score += 8;
      if (/verif|passcode|security.?code|auth.?code|code|验证码|校验码|动态码|安全码|两步验证|双重验证/.test(hint)) score += 5;
      if ((input.getAttribute('inputmode') || '').toLowerCase() === 'numeric' || type === 'number') score += 2;
      if (password) {
        if (input.form && input.form === password.form) score += 3;
        if (password.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING) score += 1;
      }
      if (input === document.activeElement) score += 1;
      if (score >= 4) result.push({ input, score });
    }
    result.sort((a, b) => b.score - a.score);
    return result;
  }

  function withinAncestors(first: HTMLInputElement, second: HTMLInputElement): boolean {
    let node: Element | null = first.parentElement;
    for (let depth = 0; depth < 4 && node; depth += 1) {
      if (node.contains(second)) return true;
      node = node.parentElement;
    }
    return false;
  }

  function clusterHint(boxes: HTMLInputElement[]): string {
    let extra = '';
    for (const element of [boxes[0], boxes[0]?.parentElement, boxes[0]?.parentElement?.parentElement]) {
      if (!element) continue;
      extra +=
        ' ' +
        [element.id, typeof element.className === 'string' ? element.className : '', element.getAttribute('aria-label') || ''].join(' ');
    }
    return (boxes.map((box) => hintOf(box)).join(' ') + extra).toLowerCase();
  }

  function findOtpTarget(inputs: HTMLInputElement[], passwords: HTMLInputElement[]): OtpTarget | null {
    const singles = otpSingleCandidates(inputs, passwords);
    if (singles.length > 0) return { kind: 'single', input: singles[0]!.input };

    const smallInputs = inputs.filter((input) => {
      const type = typeOf(input);
      if (!(type === 'text' || type === 'tel' || type === 'number' || type === 'password')) return false;
      if (isPasswordLike(input)) return false;
      return input.getAttribute('maxlength') === '1' || input.maxLength === 1;
    });
    const clusters: HTMLInputElement[][] = [];
    for (const input of smallInputs) {
      const last = clusters[clusters.length - 1];
      if (last && withinAncestors(last[0]!, input)) last.push(input);
      else clusters.push([input]);
    }
    const password = passwords.length === 1 ? passwords[0] : undefined;
    const candidates = clusters
      .filter((cluster) => cluster.length >= 4 && cluster.length <= 10)
      .map((cluster) => {
        const hint = clusterHint(cluster);
        const allNumeric = cluster.every(
          (box) => (box.getAttribute('inputmode') || '').toLowerCase() === 'numeric' || typeOf(box) === 'number',
        );
        const looksLikeOtp = OTP_HINT.test(hint) || allNumeric;
        let score = 0;
        if (OTP_HINT.test(hint)) score += 5;
        if (allNumeric) score += 2;
        if (password && cluster[0]!.form && cluster[0]!.form === password.form) score += 2;
        return { cluster, score, looksLikeOtp };
      })
      .filter((entry) => entry.looksLikeOtp)
      .sort((a, b) => b.score - a.score);
    const chosen = candidates[0];
    if (!chosen) return null;
    return { kind: 'segmented', boxes: chosen.cluster };
  }

  function fillCredentials(credential: Credential, inputs: HTMLInputElement[], force: boolean): void {
    const passwords = inputs.filter(isPasswordLike);
    if (passwords.length > 1) return;
    if (passwords.length === 1) {
      const passwordInput = passwords[0]!;
      const userInput = collectUsernameCandidates(inputs, passwordInput)[0]?.input;
      if (userInput && credential.username) setField(userInput, credential.username, force);
      if (credential.password) setField(passwordInput, credential.password, force);
      return;
    }
    const userInput = collectUsernameCandidates(inputs)[0]?.input;
    if (userInput && credential.username) setField(userInput, credential.username, force);
  }

  function clearAutofilledField(input: HTMLInputElement): void {
    if (!filledFields.has(input)) return;
    try {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(input, '');
      else input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    } catch {
      // Ignore pages that reject writes.
    }
    filledFields.delete(input);
  }

  async function fillOtpForCredential(credential: Credential, inputs: HTMLInputElement[], force: boolean): Promise<void> {
    const passwords = inputs.filter(isPasswordLike);
    if (passwords.length > 1) return;
    const target = findOtpTarget(inputs, passwords);
    if (!target) return;
    const fields = target.kind === 'single' ? [target.input] : target.boxes;
    // Switching to an account without TOTP: clear only OTP fields that Crypt filled itself.
    if (!credential.hasTotp) {
      if (force) for (const field of fields) clearAutofilledField(field);
      return;
    }
    if (!force && !fields.every((field) => isFillable(field))) return;
    const code = await requestOtp(credential.id);
    if (!fields.every((field) => field.isConnected)) return;
    if (!force && !fields.every((field) => isFillable(field))) return;
    if (!code) {
      // Never leave a previous account's code behind after an explicit switch.
      if (force) for (const field of fields) clearAutofilledField(field);
      return;
    }
    if (target.kind === 'single') {
      setField(target.input, code, force);
      return;
    }
    if (code.length > fields.length) {
      if (force) for (const field of fields) clearAutofilledField(field);
      return;
    }
    for (let index = 0; index < code.length; index += 1) {
      setField(fields[index]!, code[index]!, force);
    }
    if (force) {
      for (let index = code.length; index < fields.length; index += 1) clearAutofilledField(fields[index]!);
    }
  }

  async function fillWithCredential(credential: Credential, force: boolean, inputs: HTMLInputElement[]): Promise<void> {
    fillCredentials(credential, inputs, force);
    await fillOtpForCredential(credential, inputs, force);
  }

  // ---------------------------------------------------------------------------
  // Native datalist suggestions (only when 2+ credentials match the site)
  // ---------------------------------------------------------------------------

  function detachDatalistInput(): void {
    if (!datalistInput) return;
    if (datalistInput.getAttribute('list') === DATALIST_ID) {
      if (datalistPreviousList === null) datalistInput.removeAttribute('list');
      else datalistInput.setAttribute('list', datalistPreviousList);
    }
    datalistInput = null;
    datalistPreviousList = null;
  }

  function removeDatalist(): void {
    detachDatalistInput();
    if (datalistEl) datalistEl.remove();
    datalistEl = null;
    datalistOwnerKey = '';
    datalistOptionMap = new Map();
  }

  function ensureDatalist(matches: Credential[], target: HTMLInputElement): void {
    const renderKey = uiLocale + '\u0003' + matches
      .map((entry) => [entry.id, entry.title, entry.username, entry.hasTotp ? '1' : '0'].join('\u0001'))
      .join('\u0002');
    if (datalistEl && datalistEl.isConnected && datalistInput === target && datalistOwnerKey === renderKey) return;
    if (!datalistEl || !datalistEl.isConnected) {
      datalistEl = document.createElement('datalist');
      datalistEl.id = DATALIST_ID;
      (document.documentElement || document.body).appendChild(datalistEl);
    } else if (datalistInput !== target) {
      detachDatalistInput();
    }
    if (datalistInput !== target) {
      datalistPreviousList = target.getAttribute('list');
      datalistInput = target;
      target.setAttribute('list', DATALIST_ID);
    }
    datalistOwnerKey = renderKey;
    while (datalistEl.firstChild) datalistEl.removeChild(datalistEl.firstChild);
    datalistOptionMap = new Map();
    const used = new Set<string>();
    for (const credential of matches) {
      const title = credential.title.trim() || credential.username.trim() || tr('未命名账号', 'Untitled account');
      let display = title;
      if (used.has(display.toLowerCase())) {
        const suffix = credential.username.trim() || tr('无用户名', 'No username');
        display = title + ' · ' + suffix;
        let suffixIndex = 2;
        while (used.has(display.toLowerCase())) {
          display = title + ' · ' + suffix + ' #' + suffixIndex;
          suffixIndex += 1;
        }
      }
      used.add(display.toLowerCase());
      const value = DATALIST_MARKER + display;
      const option = document.createElement('option');
      option.value = value;
      option.label = credential.username.trim()
        ? credential.username + (credential.hasTotp ? ' · TOTP' : '')
        : credential.hasTotp
          ? 'TOTP'
          : tr('无用户名', 'No username');
      datalistEl.appendChild(option);
      datalistOptionMap.set(value, credential.id);
    }
  }

  async function selectCredential(credential: Credential, input: HTMLInputElement): Promise<void> {
    if (selectionApplying) return;
    selectionApplying = true;
    try {
      selectedCredentialId = credential.id;
      const inputs = visibleInputs();
      const passwords = inputs.filter(isPasswordLike);
      const usernameCandidates = passwords.length === 1 ? collectUsernameCandidates(inputs, passwords[0]) : collectUsernameCandidates(inputs);
      const isUsernameField = usernameCandidates.some((entry) => entry.input === input);
      if (isUsernameField) {
        if (!credential.username.trim()) setField(input, '', true);
      } else {
        // OTP-only target: clear the suggestion marker before filling the code.
        setField(input, '', true);
      }
      await fillWithCredential(credential, true, visibleInputs());
    } finally {
      selectionApplying = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Scanning and filling
  // ---------------------------------------------------------------------------

  async function scanPage(): Promise<void> {
    const inputs = visibleInputs();
    if (inputs.length === 0) {
      currentMatches = [];
      removeDatalist();
      return;
    }
    const passwords = inputs.filter(isPasswordLike);
    const passwordMode = passwords.length === 1;
    const usersForPassword = passwordMode ? collectUsernameCandidates(inputs, passwords[0]) : [];
    const usersOnly = passwords.length === 0 ? collectUsernameCandidates(inputs) : [];
    const otpTarget = passwords.length <= 1 ? findOtpTarget(inputs, passwords) : null;
    const hasWork = passwordMode || (passwords.length === 0 && usersOnly.length > 0) || otpTarget !== null;
    if (!hasWork) {
      currentMatches = [];
      removeDatalist();
      return;
    }
    const userInput = passwordMode ? usersForPassword[0]?.input : passwords.length === 0 ? usersOnly[0]?.input : undefined;
    const forceRefresh = refreshNextScan;
    refreshNextScan = false;
    const matches = await requestCredentials(forceRefresh);
    if (matches.length === 0) {
      currentMatches = [];
      selectedCredentialId = null;
      removeDatalist();
      return;
    }
    currentMatches = matches;
    if (selectedCredentialId && !matches.some((entry) => entry.id === selectedCredentialId)) selectedCredentialId = null;

    // Password-only steps have no username input; attach the native datalist
    // directly to a text password field so native suggestions still work.
    const passwordListTarget =
      passwords.length === 1 && typeOf(passwords[0]!) !== 'password' ? passwords[0] : undefined;
    const datalistTarget =
      matches.length > 1
        ? userInput ??
          (otpTarget && otpTarget.kind === 'single' ? otpTarget.input : undefined) ??
          passwordListTarget
        : undefined;
    if (datalistTarget) ensureDatalist(matches, datalistTarget);
    else removeDatalist();

    const usernameValue = currentUsernameValue(inputs, userInput);
    const hiddenUsername = usernameValue ? '' : hiddenUsernameValue(inputs);
    if (matches.length === 1) {
      const only = matches[0]!;
      // A prefilled username that belongs to a different account: do not guess a password.
      if (usernameValue && normalizeUsername(only.username) !== usernameValue) return;
      await fillWithCredential(only, false, inputs);
      return;
    }

    // Multiple matches: fill automatically only when the current username value
    // identifies one saved account (or a datalist choice was already made).
    let effective: Credential | null = selectedCredentialId
      ? matches.find((entry) => entry.id === selectedCredentialId) ?? null
      : null;
    if (usernameValue) {
      const usernameMatches = matches.filter((entry) => normalizeUsername(entry.username) === usernameValue);
      if (effective) {
        if (normalizeUsername(effective.username) !== usernameValue) effective = usernameMatches[0] ?? null;
      } else {
        effective = usernameMatches[0] ?? null;
      }
    } else if (!effective && hiddenUsername) {
      effective = matches.find((entry) => normalizeUsername(entry.username) === hiddenUsername) ?? null;
    }
    if (effective) await fillWithCredential(effective, false, inputs);
  }

  async function runScan(): Promise<void> {
    if (scanInFlight) {
      rescanRequested = true;
      return;
    }
    scanInFlight = true;
    try {
      await scanPage();
    } catch {
      // Silent by design: a failed scan must never disturb the page.
    } finally {
      scanInFlight = false;
      if (rescanRequested) {
        rescanRequested = false;
        scheduleScan(80);
      }
    }
  }

  function scheduleScan(delay = 100, refresh = false): void {
    if (refresh) refreshNextScan = true;
    if (scanTimer !== undefined) return;
    scanTimer = window.setTimeout(() => {
      scanTimer = undefined;
      void runScan();
    }, delay);
  }

  document.addEventListener(
    'input',
    (event) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement) || target !== datalistInput) return;
      const value = target.value;
      if (value.indexOf(DATALIST_MARKER) !== 0) return;
      const credentialId = datalistOptionMap.get(value);
      const credential = credentialId ? currentMatches.find((entry) => entry.id === credentialId) : undefined;
      if (!credential) return;
      // Swallow the synthetic suggestion value so page scripts only see the
      // real username/code events dispatched by setField().
      event.stopPropagation();
      event.preventDefault();
      void selectCredential(credential, target);
    },
    true,
  );

  document.addEventListener('input', (event) => {
    if (event.target instanceof HTMLInputElement) scheduleScan(140);
  });

  const observer = new MutationObserver(() => scheduleScan(140));
  observer.observe(document.documentElement || document, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['type', 'autocomplete', 'name', 'id', 'style', 'class', 'hidden', 'maxlength', 'aria-hidden'],
  });

  document.addEventListener(
    'focusin',
    (event) => {
      if (event.target instanceof HTMLInputElement) {
        const stale = Date.now() - credentialFetchedAt > 3000;
        scheduleScan(60, stale);
      }
    },
    true,
  );
  window.addEventListener('pageshow', () => scheduleScan(80));
  window.addEventListener('focus', () => scheduleScan(100, Date.now() - credentialFetchedAt > 3000));

  scheduleScan(80);
})();
