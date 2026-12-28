// Silent autofill content script. Bundled as a standalone classic script
// and injected into http/https pages and frames.
// Single matching account: silent fill with zero injected elements.
// Multiple matching accounts: one hidden native <datalist> bound to the login
// field; the browser renders its own autofill-style suggestion dropdown.
// It never logs credentials, never submits forms and never renders passwords.
import {
  classifyFields,
  isSegmentedBoxCandidate,
  type ClassifiedField,
  type FieldContext,
  type FieldSnapshot,
  type SegmentedGroupCandidate,
} from '../core/autofill/classification';
import { isNoisyForm, type FieldFacts } from '../core/autofill/hints';
import { planFieldTargets, type PlannedTargets } from '../core/autofill/plan';

(() => {
  'use strict';

  interface Credential {
    id: string;
    title: string;
    username: string;
    password: string;
    hasTotp: boolean;
  }

  interface PageSnapshot {
    fields: ClassifiedField[];
    elements: HTMLInputElement[];
    targets: PlannedTargets;
  }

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
      .join(' ');
    return isNoisyForm(text);
  }

  function factsOf(input: HTMLInputElement): FieldFacts {
    return {
      type: typeOf(input),
      autocomplete: input.getAttribute('autocomplete') || '',
      inputmode: input.getAttribute('inputmode') || '',
      maxLength: input.getAttribute('maxlength') === '1' || input.maxLength === 1 ? 1 : input.maxLength,
      name: input.name || '',
      id: input.id || '',
      placeholder: input.placeholder || '',
      ariaLabel: input.getAttribute('aria-label') || '',
      title: input.getAttribute('title') || '',
      label: labelHint(input),
    };
  }

  function withinAncestors(first: HTMLInputElement, second: HTMLInputElement): boolean {
    let node: Element | null = first.parentElement;
    for (let depth = 0; depth < 4 && node; depth += 1) {
      if (node.contains(second)) return true;
      node = node.parentElement;
    }
    return false;
  }

  function discoverSegmentedGroups(elements: HTMLInputElement[], snapshots: FieldSnapshot[]): SegmentedGroupCandidate[] {
    const small = snapshots.filter(isSegmentedBoxCandidate);
    const clusters: FieldSnapshot[][] = [];
    for (const snapshot of small) {
      const last = clusters[clusters.length - 1];
      const input = elements[snapshot.key]!;
      if (last && withinAncestors(elements[last[0]!.key]!, input)) last.push(snapshot);
      else clusters.push([snapshot]);
    }
    return clusters.map((cluster) => {
      const boxes = cluster.map((snapshot) => elements[snapshot.key]!);
      let contextHint = '';
      // Container id/aria-label only; arbitrary class/data metadata is ignored.
      for (const element of [boxes[0], boxes[0]?.parentElement, boxes[0]?.parentElement?.parentElement]) {
        if (!element) continue;
        contextHint += ' ' + [element.id, element.getAttribute('aria-label') || ''].join(' ');
      }
      return { keys: cluster.map((snapshot) => snapshot.key), contextHint };
    });
  }

  function buildPageSnapshot(): PageSnapshot {
    const elements = Array.from(document.querySelectorAll('input'));
    const formKeys = new Map<HTMLFormElement, number>();
    const noisyForms = new Map<HTMLFormElement, boolean>();
    let nextFormKey = 0;

    const formKeyOf = (form: HTMLFormElement | null): number | null => {
      if (!form) return null;
      let key = formKeys.get(form);
      if (key === undefined) {
        key = nextFormKey;
        nextFormKey += 1;
        formKeys.set(form, key);
      }
      return key;
    };
    const formNoisyOf = (form: HTMLFormElement | null): boolean => {
      if (!form) return false;
      let noisy = noisyForms.get(form);
      if (noisy === undefined) {
        noisy = formLooksNoisy(form);
        noisyForms.set(form, noisy);
      }
      return noisy;
    };

    const snapshots: FieldSnapshot[] = elements.map((input, key) => {
      const form = input.form;
      const facts = factsOf(input);
      const context: FieldContext = {
        visible: isVisible(input),
        formKey: formKeyOf(form),
        formNoisy: formNoisyOf(form),
        active: input === document.activeElement,
      };
      return { key, facts, context };
    });
    const segments = discoverSegmentedGroups(elements, snapshots);
    const fields = classifyFields(snapshots, segments);
    const targets = planFieldTargets(fields);
    return { fields, elements, targets };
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

  function identifierValue(page: PageSnapshot, field: ClassifiedField): string {
    if (field.decision.role !== 'username') return '';
    const input = page.elements[field.key];
    if (!input) return '';
    return normalizeUsername(input.value);
  }

  function currentUsernameValue(page: PageSnapshot, preferred?: ClassifiedField): string {
    if (preferred) {
      const input = page.elements[preferred.key];
      if (input && input.value.trim()) return normalizeUsername(input.value);
    }
    for (const field of page.fields) {
      if (!field.context.visible) continue;
      const value = identifierValue(page, field);
      if (value) return value;
    }
    return '';
  }

  /** Reads a prefilled identifier from hidden/off-screen step inputs (e.g. Google keeps the previous email around). */
  function hiddenUsernameValue(page: PageSnapshot): string {
    for (const field of page.fields) {
      if (field.context.visible) continue;
      const value = identifierValue(page, field);
      if (value) return value;
    }
    return '';
  }

  function fillCredentials(credential: Credential, page: PageSnapshot, force: boolean): void {
    const passwordInput = page.targets.password ? page.elements[page.targets.password.key] : undefined;
    const userInput = page.targets.username ? page.elements[page.targets.username.key] : undefined;
    if (userInput && credential.username) setField(userInput, credential.username, force);
    if (passwordInput && credential.password) setField(passwordInput, credential.password, force);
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

  async function fillOtpForCredential(credential: Credential, page: PageSnapshot, force: boolean): Promise<void> {
    const otp = page.targets.otp;
    if (!otp) return;
    const targetFields = otp.kind === 'single' ? [otp.field] : otp.fields;
    const fields = targetFields.map((field) => page.elements[field.key]).filter((input): input is HTMLInputElement => Boolean(input));
    if (fields.length !== targetFields.length) return;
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
    if (otp.kind === 'single') {
      setField(fields[0]!, code, force);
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

  async function fillWithCredential(credential: Credential, force: boolean, page: PageSnapshot): Promise<void> {
    fillCredentials(credential, page, force);
    await fillOtpForCredential(credential, page, force);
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
      const initial = buildPageSnapshot();
      const anchorKey = initial.elements.indexOf(input);
      const anchorField = anchorKey >= 0 ? initial.fields[anchorKey] : undefined;
      const isUsernameField = anchorField?.decision.role === 'username' || initial.targets.username?.key === anchorKey;
      if (isUsernameField) {
        if (!credential.username.trim()) setField(input, '', true);
      } else {
        // OTP-only/password-only target: clear the suggestion marker before filling.
        setField(input, '', true);
      }
      await fillWithCredential(credential, true, buildPageSnapshot());
    } finally {
      selectionApplying = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Scanning and filling
  // ---------------------------------------------------------------------------

  async function scanPage(): Promise<void> {
    const page = buildPageSnapshot();
    if (!page.targets.hasWork) {
      currentMatches = [];
      removeDatalist();
      return;
    }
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

    const datalistTarget = matches.length > 1 && page.targets.datalist ? page.elements[page.targets.datalist.key] : undefined;
    if (datalistTarget) ensureDatalist(matches, datalistTarget);
    else removeDatalist();

    const usernameValue = currentUsernameValue(page, page.targets.username);
    const hiddenUsername = usernameValue ? '' : hiddenUsernameValue(page);
    if (matches.length === 1) {
      const only = matches[0]!;
      // A prefilled username that belongs to a different account: do not guess a password.
      if (usernameValue && normalizeUsername(only.username) !== usernameValue) return;
      await fillWithCredential(only, false, page);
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
    if (effective) await fillWithCredential(effective, false, page);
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
