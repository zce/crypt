// Silent autofill + account chooser content script. It is bundled as a
// standalone classic script (no imports/exports) and injected into http/https
// pages and frames. It never logs credentials and never submits forms.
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

  const USERNAME_HINT = /user|email|e-mail|login|account|identifier|用户名|邮箱|账号|帐号/;
  const OTP_HINT = /one-time-code|otp|totp|2fa|mfa|two.?factor|verif|passcode|security.?code|auth.?code|code|验证码|校验码|动态码|安全码|两步验证|双重验证/;
  const NOISY_HINT = /search|query|coupon|promo|newsletter|subscribe|captcha|country|phone|postal|zip|cvv|cvc|invite|搜索|优惠|订阅|国家|邮编|电话|邀请/;
  const NOISY_FORM = /newsletter|subscribe|search|promo|coupon|sign.?up|register|create.?account|forgot|reset|搜索|订阅|优惠|活动|注册|找回/;

  const CHOOSER_CSS = [
    ':host { all: initial; }',
    '*, *::before, *::after { box-sizing: border-box; }',
    '.wrap { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif; font-size: 13px; line-height: 1.4; color: #10201f; display: flex; flex-direction: column; align-items: flex-end; gap: 8px; }',
    '.panel { width: 272px; max-width: calc(100vw - 32px); display: flex; flex-direction: column; overflow: hidden; background: #ffffff; border: 1px solid #d5e1e0; border-radius: 12px; box-shadow: 0 10px 30px rgba(8, 25, 23, 0.18); }',
    '.panel-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 9px 8px 8px 12px; border-bottom: 1px solid #e8eeee; color: #324a48; font-size: 12px; font-weight: 700; }',
    '.close { width: 24px; height: 24px; display: inline-flex; align-items: center; justify-content: center; padding: 0; border: 0; border-radius: 6px; background: transparent; color: #718684; font: inherit; font-size: 16px; line-height: 1; cursor: pointer; }',
    '.close:hover { background: #f0f6f5; color: #10201f; }',
    '.list { display: flex; flex-direction: column; gap: 2px; max-height: 228px; overflow-y: auto; padding: 4px; }',
    '.option { display: flex; align-items: center; gap: 8px; width: 100%; min-width: 0; padding: 8px; border: 0; border-radius: 8px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }',
    '.option:hover { background: #eef7f6; }',
    '.option:focus-visible { outline: 2px solid #0f766e; outline-offset: -2px; }',
    '.option.selected { background: #e6f4f2; }',
    '.option-main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 1px; }',
    '.title { font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
    '.user { color: #657b79; font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
    '.badge { flex: 0 0 auto; padding: 0 5px; border: 1px solid #d7e2e1; border-radius: 999px; background: #f4f8f8; color: #5e7472; font-size: 10px; font-weight: 600; line-height: 1.55; }',
    '.check { flex: 0 0 auto; color: #0f766e; font-size: 13px; font-weight: 700; }',
    '.hint { padding: 7px 12px 9px; border-top: 1px solid #e8eeee; color: #7b8f8d; font-size: 11px; }',
    '.chip { display: inline-flex; align-items: center; gap: 6px; max-width: 288px; min-height: 34px; padding: 7px 12px; border: 1px solid #b9d9d5; border-radius: 999px; background: #ffffff; color: #10201f; box-shadow: 0 4px 14px rgba(8, 25, 23, 0.14); font: inherit; font-size: 12.5px; font-weight: 600; line-height: 1.2; cursor: pointer; }',
    '.chip:hover { background: #f4fbfa; }',
    '.chip:focus-visible { outline: 2px solid #0f766e; outline-offset: 2px; }',
    '.chip.needs { border-color: #0f766e; background: #0f766e; color: #ffffff; box-shadow: 0 4px 16px rgba(15, 118, 110, 0.28); }',
    '.chip.needs:hover { background: #0d655f; }',
    '.chip-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
    '.dot { flex: 0 0 auto; width: 7px; height: 7px; border-radius: 50%; background: #0f766e; }',
    '.chip.needs .dot { background: #ffffff; }',
    '.chevron { flex: 0 0 auto; font-size: 10px; opacity: 0.7; }',
    '@media (prefers-color-scheme: dark) {',
    '.wrap { color: #e8f1f0; }',
    '.panel { background: #162120; border-color: #2b403d; box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5); }',
    '.panel-head { border-color: #263a37; color: #c3d5d2; }',
    '.close { color: #8fa6a3; } .close:hover { background: #22332f; color: #e8f1f0; }',
    '.hint { border-color: #263a37; color: #8fa6a3; }',
    '.option:hover { background: #1f3431; } .option.selected { background: #123b36; }',
    '.option:focus-visible { outline-color: #2dd4bf; }',
    '.user { color: #93a9a6; }',
    '.badge { background: #1d2f2c; border-color: #2d4541; color: #9fb4b1; }',
    '.check { color: #2dd4bf; }',
    '.chip { background: #162120; border-color: #2b5b55; color: #e8f1f0; box-shadow: 0 4px 14px rgba(0, 0, 0, 0.45); }',
    '.chip:hover { background: #1c2d2a; }',
    '.chip:focus-visible { outline-color: #2dd4bf; }',
    '.chip.needs { background: #2dd4bf; border-color: #2dd4bf; color: #05201d; }',
    '.chip.needs:hover { background: #5eead4; }',
    '.chip.needs .dot { background: #05201d; }',
    '}',
  ].join('\n');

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
  let chooserHost: HTMLElement | null = null;
  let chooserShadow: ShadowRoot | null = null;
  let chooserOpen = false;
  let chooserVisible = false;
  let chooserMatchesKey = '';
  let chooserAutoOpenedKey = '';
  let chooserRenderKey = '';
  let chooserEffectiveId: string | null = null;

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

  function hintOf(input: HTMLInputElement): string {
    const data = input.dataset || {};
    const dataText = Object.keys(data)
      .map((key) => key + ' ' + (data[key] ?? ''))
      .join(' ');
    return [
      input.getAttribute('autocomplete') || '',
      input.name || '',
      input.id || '',
      input.placeholder || '',
      input.getAttribute('aria-label') || '',
      input.getAttribute('title') || '',
      dataText,
      typeof input.className === 'string' ? input.className : '',
    ]
      .join(' ')
      .toLowerCase();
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
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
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
      if (!(type === 'text' || type === 'email' || type === 'tel')) continue;
      if (input.maxLength === 1) continue;
      if (passwordInput) {
        const position = input.compareDocumentPosition(passwordInput);
        if (!(position & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
      }
      const hint = hintOf(input);
      if (NOISY_HINT.test(hint)) continue;
      if (OTP_HINT.test(hint) && !USERNAME_HINT.test(hint)) continue;
      if (!passwordInput && input.form && formLooksNoisy(input.form)) continue;
      const autocomplete = (input.getAttribute('autocomplete') || '').toLowerCase();
      let score = 0;
      if (type === 'email') score += 6;
      if (type === 'tel') score -= 2;
      if (/username|email|e-mail/.test(autocomplete)) score += 5;
      if (USERNAME_HINT.test(hint)) score += 4;
      if (passwordInput) {
        if (input.form && input.form === passwordForm) score += 3;
        const distance = inputsInForm.indexOf(passwordInput) - inputsInForm.indexOf(input);
        if (distance > 0 && distance <= 3) score += 4 - distance;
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

  function currentUsernameValue(inputs: HTMLInputElement[], preferred?: HTMLInputElement): string {
    if (preferred && preferred.value.trim()) return normalizeUsername(preferred.value);
    for (const input of inputs) {
      const type = typeOf(input);
      if (type === 'password' || input.maxLength === 1) continue;
      const hint = hintOf(input);
      const autocomplete = (input.getAttribute('autocomplete') || '').toLowerCase();
      const loginLike =
        type === 'email' ||
        /username|email|e-mail/.test(autocomplete) ||
        (USERNAME_HINT.test(hint) && !NOISY_HINT.test(hint) && !OTP_HINT.test(hint));
      if (loginLike && input.value.trim()) return normalizeUsername(input.value);
    }
    return '';
  }

  function otpSingleCandidates(inputs: HTMLInputElement[], passwords: HTMLInputElement[]): Array<{ input: HTMLInputElement; score: number }> {
    const password = passwords.length === 1 ? passwords[0] : undefined;
    const result: Array<{ input: HTMLInputElement; score: number }> = [];
    for (const input of inputs) {
      const type = typeOf(input);
      if (!(type === 'text' || type === 'tel' || type === 'number')) continue;
      if (input.maxLength === 1) continue;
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
    const passwords = inputs.filter((input) => typeOf(input) === 'password');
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
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    } catch {
      // Ignore pages that reject writes.
    }
    filledFields.delete(input);
  }

  async function fillOtpForCredential(credential: Credential, inputs: HTMLInputElement[], force: boolean): Promise<void> {
    const passwords = inputs.filter((input) => typeOf(input) === 'password');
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
  // Account chooser (only rendered when 2+ credentials match the current site)
  // ---------------------------------------------------------------------------

  function makeElement<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function ensureChooserHost(): HTMLElement {
    if (chooserHost && chooserHost.isConnected && chooserShadow) return chooserHost;
    const host = document.createElement('crypt-autofill-root');
    host.style.cssText =
      'all: initial !important; position: fixed !important; right: 16px !important; bottom: 16px !important; z-index: 2147483647 !important; display: block !important;';
    const shadow = host.attachShadow({ mode: 'open' });
    for (const type of ['click', 'pointerdown', 'mousedown', 'mouseup', 'keydown', 'keyup']) {
      host.addEventListener(type, (event) => event.stopPropagation());
    }
    (document.documentElement || document.body).appendChild(host);
    chooserHost = host;
    chooserShadow = shadow;
    chooserRenderKey = '';
    return host;
  }

  function removeChooser(): void {
    if (chooserHost) chooserHost.remove();
    chooserHost = null;
    chooserShadow = null;
    chooserOpen = false;
    chooserVisible = false;
    chooserEffectiveId = null;
    chooserRenderKey = '';
  }

  function hideChooser(): void {
    if (!chooserVisible && !chooserHost) return;
    removeChooser();
  }

  function focusChooserOption(): void {
    const option = chooserShadow?.querySelector<HTMLButtonElement>('.option.selected, .option');
    if (option) option.focus();
  }

  function setChooserOpen(open: boolean, focusTarget: boolean): void {
    chooserOpen = open;
    chooserRenderKey = '';
    renderChooser(currentMatches, chooserEffectiveId);
    if (open) {
      focusChooserOption();
    } else if (focusTarget && chooserHost) {
      chooserHost.shadowRoot?.querySelector<HTMLButtonElement>('.chip')?.focus();
    }
  }

  async function chooseCredential(id: string): Promise<void> {
    const credential = currentMatches.find((entry) => entry.id === id);
    if (!credential) return;
    selectedCredentialId = id;
    chooserOpen = false;
    const inputs = visibleInputs();
    await fillWithCredential(credential, true, inputs);
    if (!chooserVisible || !chooserHost) {
      // The form disappeared while the OTP request was pending; keep state for later scans.
      chooserEffectiveId = id;
      return;
    }
    updateChooser(currentMatches, id);
  }

  function renderChooser(matches: Credential[], effectiveId: string | null): void {
    if (!chooserShadow || !chooserHost) return;
    const selected = effectiveId ? matches.find((entry) => entry.id === effectiveId) ?? null : null;
    const dataKey = matches
      .map((entry) => [entry.id, entry.title, entry.username, entry.hasTotp ? '1' : '0'].join('\u0001'))
      .join('\u0002');
    const renderKey = dataKey + '\u0003' + (effectiveId ?? '') + '\u0003' + (chooserOpen ? '1' : '0');
    if (renderKey === chooserRenderKey) return;
    chooserRenderKey = renderKey;
    chooserVisible = true;
    chooserEffectiveId = effectiveId;

    const shadow = chooserShadow;
    while (shadow.firstChild) shadow.removeChild(shadow.firstChild);
    const style = document.createElement('style');
    style.textContent = CHOOSER_CSS;
    shadow.appendChild(style);

    const wrap = makeElement('div', 'wrap');
    wrap.setAttribute('data-crypt-chooser', '1');

    if (chooserOpen) {
      const panel = makeElement('div', 'panel');
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', '选择要填充的账号');
      const head = makeElement('div', 'panel-head');
      head.appendChild(makeElement('span', '', '选择要填充的账号'));
      const closeButton = makeElement('button', 'close', '×');
      closeButton.type = 'button';
      closeButton.setAttribute('aria-label', '关闭账号选择器');
      closeButton.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        setChooserOpen(false, true);
      });
      head.appendChild(closeButton);
      panel.appendChild(head);

      const list = makeElement('div', 'list');
      for (const entry of matches) {
        const isSelected = entry.id === effectiveId;
        const option = makeElement('button', 'option' + (isSelected ? ' selected' : ''));
        option.type = 'button';
        option.dataset.credentialId = entry.id;
        option.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
        option.setAttribute('aria-label', (entry.title || '未命名记录') + '，' + (entry.username || '无用户名') + (entry.hasTotp ? '，含 TOTP' : ''));
        const main = makeElement('span', 'option-main');
        main.appendChild(makeElement('span', 'title', entry.title || '未命名记录'));
        main.appendChild(makeElement('span', 'user', entry.username || '无用户名'));
        option.appendChild(main);
        if (entry.hasTotp) option.appendChild(makeElement('span', 'badge', 'TOTP'));
        if (isSelected) option.appendChild(makeElement('span', 'check', '✓'));
        option.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          void chooseCredential(entry.id);
        });
        list.appendChild(option);
      }
      panel.appendChild(list);
      panel.appendChild(makeElement('div', 'hint', '来自 Crypt 本地保险库 · 选择后填入当前表单'));
      wrap.appendChild(panel);
    }

    const chip = makeElement('button', 'chip' + (selected ? '' : ' needs'));
    chip.type = 'button';
    chip.setAttribute('aria-haspopup', 'dialog');
    chip.setAttribute('aria-expanded', chooserOpen ? 'true' : 'false');
    if (selected) {
      chip.title = 'Crypt：当前账号 ' + (selected.title || '未命名记录') + '（' + (selected.username || '无用户名') + '），点击切换';
    } else {
      chip.title = 'Crypt：当前站点匹配到 ' + matches.length + ' 个账号，点击选择要填入的账号';
    }
    chip.appendChild(makeElement('span', 'dot'));
    const chipText = selected ? '已选 ' + (selected.title || selected.username || '账号') : '选择账号 · ' + matches.length + ' 个';
    chip.appendChild(makeElement('span', 'chip-text', chipText));
    chip.appendChild(makeElement('span', 'chevron', '▾'));
    chip.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      setChooserOpen(!chooserOpen, chooserOpen);
    });
    wrap.appendChild(chip);
    shadow.appendChild(wrap);
  }

  function updateChooser(matches: Credential[], effectiveId: string | null): void {
    const signature = matches.map((entry) => entry.id).join('|');
    if (signature !== chooserMatchesKey) {
      chooserMatchesKey = signature;
      chooserAutoOpenedKey = '';
    }
    if (!effectiveId && chooserAutoOpenedKey !== signature) {
      chooserAutoOpenedKey = signature;
      chooserOpen = true;
    }
    ensureChooserHost();
    renderChooser(matches, effectiveId);
  }

  // ---------------------------------------------------------------------------
  // Scanning and filling
  // ---------------------------------------------------------------------------

  async function scanPage(): Promise<void> {
    const inputs = visibleInputs();
    if (inputs.length === 0) {
      hideChooser();
      return;
    }
    const passwords = inputs.filter((input) => typeOf(input) === 'password');
    const passwordMode = passwords.length === 1;
    const usersForPassword = passwordMode ? collectUsernameCandidates(inputs, passwords[0]) : [];
    const usersOnly = passwords.length === 0 ? collectUsernameCandidates(inputs) : [];
    const otpTarget = passwords.length <= 1 ? findOtpTarget(inputs, passwords) : null;
    const hasWork = passwordMode || (passwords.length === 0 && usersOnly.length > 0) || otpTarget !== null;
    if (!hasWork) {
      hideChooser();
      return;
    }
    const userInput = passwordMode ? usersForPassword[0]?.input : passwords.length === 0 ? usersOnly[0]?.input : undefined;
    const forceRefresh = refreshNextScan;
    refreshNextScan = false;
    const matches = await requestCredentials(forceRefresh);
    if (matches.length === 0) {
      hideChooser();
      return;
    }
    currentMatches = matches;
    if (selectedCredentialId && !matches.some((entry) => entry.id === selectedCredentialId)) selectedCredentialId = null;

    const usernameValue = currentUsernameValue(inputs, userInput);
    if (matches.length === 1) {
      hideChooser();
      const only = matches[0]!;
      // A prefilled username that belongs to a different account: do not guess a password.
      if (usernameValue && normalizeUsername(only.username) !== usernameValue) return;
      await fillWithCredential(only, false, inputs);
      return;
    }

    let effective: Credential | null = selectedCredentialId
      ? matches.find((entry) => entry.id === selectedCredentialId) ?? null
      : null;
    if (usernameValue) {
      const usernameMatches = matches.filter((entry) => normalizeUsername(entry.username) === usernameValue);
      if (!effective) {
        effective = usernameMatches[0] ?? null;
      } else if (normalizeUsername(effective.username) !== usernameValue) {
        // The username field now holds a different (or unknown) value than the chosen account.
        effective = usernameMatches[0] ?? null;
      }
    }
    updateChooser(matches, effective?.id ?? null);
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
    'pointerdown',
    (event) => {
      if (!chooserOpen || !chooserHost) return;
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      if (!path.includes(chooserHost)) setChooserOpen(false, false);
    },
    true,
  );
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape' && chooserOpen) {
        event.stopPropagation();
        setChooserOpen(false, true);
      }
    },
    true,
  );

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
