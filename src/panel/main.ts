import {
  accountHosts,
  createEmptyVault,
  groupAccountsBySite,
  primarySiteKey,
  SchemaError,
  validateVault,
} from '../core/schema';
import { detectBrowserLanguage, plural, resolveLocale, setLocale, t } from '../core/i18n';
import type { LocalePreference, MessageKey, Vars } from '../core/i18n';
import type { Account, TotpSecret, Vault } from '../core/schema';
import { generateTotpNow, normalizeTotpConfig, parseOtpAuthUri, parseTotpValue, toOtpAuthUri } from '../core/totp';
import { buildImportPreview } from '../core/import/planner';
import {
  accountsForCodePreset,
  codePresetCounts,
  matchesCodeAlgorithm,
  matchesCodeDigits,
  matchesCodePeriod,
  matchesCodeQuery,
  selectCodeAccounts,
  tallyCodeTraits,
} from '../core/codes';
import type {
  CodeAlgorithmFilter,
  CodeDigitsFilter,
  CodeFilters,
  CodePeriodFilter,
  CodePreset,
} from '../core/codes';
import type { ImportPreview } from '../core/import/planner';
import { EXPORT_FORMATS, PROVIDERS, autoDetectProvider, getExportFormat } from '../core/providers';
import type { ProviderId, VaultProvider } from '../core/providers';
import {
  clearStoredVault,
  readStoredLocalePreference,
  readStoredVault,
  writeStoredLocalePreference,
  writeStoredVault,
} from '../core/storage/idb';
import { icon } from './icons';
import { encodeQr, qrDarkPath } from './qr';
import { decodeQrImageData } from './qr-decode';

type Child = Node | string | number | null | undefined | false;

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') element.className = String(value);
    else if (key === 'dataset' && typeof value === 'object') Object.assign(element.dataset, value as Record<string, string>);
    else if (key === 'value') (element as unknown as { value: string }).value = String(value);
    else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'readOnly' || key === 'autofocus') {
      (element as unknown as Record<string, unknown>)[key] = Boolean(value);
    } else if (key.startsWith('on') && typeof value === 'function') {
      element.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
    } else if (value === true) element.setAttribute(key, '');
    else element.setAttribute(key, String(value));
  }
  append(element, children);
  return element;
}

function append(parent: Node, children: Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (child instanceof Node) parent.appendChild(child);
    else parent.appendChild(document.createTextNode(String(child)));
  }
}

function clear(element: Element): void {
  while (element.firstChild) element.removeChild(element.firstChild);
}

type Filter = { type: 'all' } | { type: 'site'; domain: string | null } | { type: 'tag'; tag: string };

type TotpAlgorithm = TotpSecret['algorithm'];
type TotpDigits = TotpSecret['digits'];

interface AccountDraft {
  title: string;
  username: string;
  password: string;
  urls: string[];
  notes: string;
  tagsText: string;
  totpEnabled: boolean;
  totpSecret: string;
  totpAlgorithm: TotpAlgorithm;
  totpDigits: TotpDigits;
  totpPeriod: string;
  totpIssuer: string;
  totpAccount: string;
}

interface EditorError {
  key: MessageKey;
  vars?: Vars;
}

interface EditorState {
  mode: 'create' | 'edit';
  accountId: string | null;
  draft: AccountDraft;
  dirty: boolean;
  error: EditorError | null;
  showPassword: boolean;
}

interface AppState {
  vault: Vault;
  view: 'accounts' | 'codes';
  filter: Filter;
  codePreset: CodePreset;
  codePeriod: CodePeriodFilter;
  codeDigits: CodeDigitsFilter;
  codeAlgorithm: CodeAlgorithmFilter;
  query: string;
  editor: EditorState | null;
  sidebarOpen: boolean;
  exportMenuOpen: boolean;
}

const CODE_PRESET_TITLE_KEYS: Record<CodePreset, MessageKey> = {
  all: 'codes.preset.all',
  manual: 'codes.preset.manual',
  totpOnly: 'codes.preset.totpOnly',
  nonStandard: 'codes.preset.nonStandard',
};

interface DialogOptions {
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel?: string | null;
  danger?: boolean;
}

let root: HTMLElement;
let appShell: HTMLElement;
let sidebarEl: HTMLElement;
let menuButtonEl: HTMLButtonElement;
let titleEl: HTMLElement;
let subtitleEl: HTMLElement;
let searchInputEl: HTMLInputElement;
let searchClearEl: HTMLButtonElement;
let resultCountEl: HTMLElement;
let accountListEl: HTMLElement;
let listScrollEl: HTMLElement;
let sidebarNavEl: HTMLElement | null = null;
let selectAllWrapEl: HTMLElement;
let selectAllCheckboxEl: HTMLInputElement;
let bulkBarEl: HTMLElement;
let bulkCountEl: HTMLElement;
let bulkDeleteButton: HTMLButtonElement;
let codeFilterBarEl: HTMLElement;
let editorRegionEl: HTMLElement;
let exportWrapEl: HTMLElement;
let exportMenuEl: HTMLElement;
let modalRootEl: HTMLElement;
let toastRootEl: HTMLElement;
let toastTimer: number | undefined;
let totpTicker: number | undefined;
let codesTicker: number | undefined;
let codesTickerRun = 0;
let codesTickInFlight = false;
let localePreference: LocalePreference = 'auto';

const MAX_IMPORT_FILE_BYTES = 20 * 1024 * 1024;
const SCROLL_STORAGE_KEY = 'crypt.panel.scrollTop';
const SIDEBAR_SCROLL_STORAGE_KEY = 'crypt.panel.sidebarScrollTop';
const URL_EDITOR_MODE_KEY = 'crypt.panel.urlEditorMode';
let urlEditorMode: 'list' | 'multiline' = 'list';
let saveInFlight = false;
let visibleAccountIds: string[] = [];
const selectedAccountIds = new Set<string>();
const codeSnapshots = new Map<string, { key: string; counter: number; code: string }>();

const state: AppState = {
  vault: createEmptyVault(),
  view: 'accounts',
  filter: { type: 'all' },
  codePreset: 'all',
  codePeriod: 'all',
  codeDigits: 'all',
  codeAlgorithm: 'all',
  query: '',
  editor: null,
  sidebarOpen: false,
  exportMenuOpen: false,
};

function defaultDraft(): AccountDraft {
  return {
    title: '',
    username: '',
    password: '',
    urls: [''],
    notes: '',
    tagsText: '',
    totpEnabled: false,
    totpSecret: '',
    totpAlgorithm: 'SHA1',
    totpDigits: 6,
    totpPeriod: '30',
    totpIssuer: '',
    totpAccount: '',
  };
}

function draftFromAccount(account: Account): AccountDraft {
  return {
    title: account.title,
    username: account.username,
    password: account.password,
    urls: account.urls.length > 0 ? [...account.urls] : [''],
    notes: account.notes ?? '',
    tagsText: (account.tags ?? []).join(', '),
    totpEnabled: Boolean(account.totp),
    totpSecret: account.totp?.secret ?? '',
    totpAlgorithm: account.totp?.algorithm ?? 'SHA1',
    totpDigits: account.totp?.digits ?? 6,
    totpPeriod: String(account.totp?.period ?? 30),
    totpIssuer: account.totp?.issuer ?? '',
    totpAccount: account.totp?.account ?? '',
  };
}

function uniqueTags(tags: string[]): string[] {
  return [...new Set(tags)];
}

function candidateFromDraft(draft: AccountDraft, id: string): Account {
  const urls = draft.urls.map((url) => url.trim()).filter(Boolean);
  const tags = uniqueTags(draft.tagsText.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean));
  let totp: TotpSecret | undefined;
  if (draft.totpEnabled) {
    const issuer = draft.totpIssuer.trim();
    const accountLabel = draft.totpAccount.trim();
    totp = {
      secret: draft.totpSecret.trim(),
      algorithm: draft.totpAlgorithm,
      digits: draft.totpDigits,
      period: Number(draft.totpPeriod),
      ...(issuer ? { issuer } : {}),
      ...(accountLabel ? { account: accountLabel } : {}),
    };
  }
  return {
    id,
    title: draft.title,
    username: draft.username,
    password: draft.password,
    ...(totp ? { totp } : {}),
    urls,
    ...(draft.notes.trim() !== '' ? { notes: draft.notes } : {}),
    ...(tags.length > 0 ? { tags } : {}),
  };
}

function editorErrorText(error: EditorError): string {
  return t(error.key, error.vars);
}

function friendlySaveError(error: unknown): EditorError {
  const message = error instanceof SchemaError ? error.message : t('errors.invalidInput');
  if (message.includes('.title')) return { key: 'errors.titleRequired' };
  if (message.includes('.urls') && message.includes('duplicate entry')) return { key: 'errors.duplicateUrl' };
  if (message.includes('.totp')) {
    const detail = message.split(': ').slice(1).join(': ') || message;
    return {
      key: 'errors.totpInvalid',
      vars: { detail: detail.replace('secret: expected a non-empty string', t('errors.secretEmpty')) },
    };
  }
  const detail = message.split(': ').slice(1).join(': ');
  return { key: 'errors.saveFailedDetail', vars: { detail: detail || message } };
}

function exportStamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return (
    date.getFullYear() +
    pad(date.getMonth() + 1) +
    pad(date.getDate()) +
    '-' +
    pad(date.getHours()) +
    pad(date.getMinutes()) +
    pad(date.getSeconds())
  );
}

function downloadFile(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function showToast(message: string, kind: 'success' | 'error' = 'success'): void {
  if (toastTimer !== undefined) window.clearTimeout(toastTimer);
  clear(toastRootEl);
  toastRootEl.appendChild(
    h('div', { class: 'toast toast-' + kind, role: 'status' }, icon(kind === 'success' ? 'check' : 'alert', 15), h('span', {}, message)),
  );
  toastTimer = window.setTimeout(() => {
    clear(toastRootEl);
    toastTimer = undefined;
  }, 3600);
}

function openDialog(options: DialogOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const backdrop = h('div', { class: 'modal-backdrop' });
    const close = (value: boolean): void => {
      document.removeEventListener('keydown', onKeyDown, true);
      backdrop.remove();
      if (previousFocus && previousFocus.isConnected) previousFocus.focus();
      resolve(value);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close(false);
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    const cancelButton = options.cancelLabel === null
      ? null
      : h('button', { type: 'button', class: 'btn btn-secondary', onclick: () => close(false) }, options.cancelLabel ?? t('common.cancel'));
    const confirmButton = h(
      'button',
      { type: 'button', class: 'btn ' + (options.danger ? 'btn-danger' : 'btn-primary'), onclick: () => close(true) },
      options.confirmLabel,
    );
    const modal = h(
      'div',
      { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': options.title },
      h('div', { class: 'modal-icon ' + (options.danger ? 'danger' : '') }, icon(options.danger ? 'alert' : 'info', 20)),
      h('h2', { class: 'modal-title' }, options.title),
      h('p', { class: 'modal-body' }, options.body),
      h('div', { class: 'modal-actions' }, cancelButton, confirmButton),
    );
    backdrop.appendChild(modal);
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) close(false);
    });
    modalRootEl.appendChild(backdrop);
    (cancelButton ?? confirmButton).focus();
  });
}

function setSidebarOpen(open: boolean): void {
  state.sidebarOpen = open;
  appShell.classList.toggle('sidebar-open', open);
  menuButtonEl.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function closeExportMenu(): void {
  if (!state.exportMenuOpen) return;
  state.exportMenuOpen = false;
  exportMenuEl.classList.remove('open');
  exportWrapEl.querySelector('.btn-export')?.setAttribute('aria-expanded', 'false');
}

function toggleExportMenu(): void {
  state.exportMenuOpen = !state.exportMenuOpen;
  exportMenuEl.classList.toggle('open', state.exportMenuOpen);
  exportWrapEl.querySelector('.btn-export')?.setAttribute('aria-expanded', state.exportMenuOpen ? 'true' : 'false');
}

function setFilter(filter: Filter): void {
  state.view = 'accounts';
  state.filter = filter;
  selectedAccountIds.clear();
  setSidebarOpen(false);
  closeExportMenu();
  renderSidebar();
  updateHeader();
  renderList('top');
}

function setCodePreset(preset: CodePreset): void {
  state.view = 'codes';
  state.filter = { type: 'all' };
  state.codePreset = preset;
  state.codePeriod = 'all';
  state.codeDigits = 'all';
  state.codeAlgorithm = 'all';
  selectedAccountIds.clear();
  setSidebarOpen(false);
  closeExportMenu();
  renderSidebar();
  updateHeader();
  renderList('top');
}

function resetCodeTraitFilters(): void {
  state.codePeriod = 'all';
  state.codeDigits = 'all';
  state.codeAlgorithm = 'all';
}

function currentCodeFilters(): CodeFilters {
  return {
    preset: state.codePreset,
    period: state.codePeriod,
    digits: state.codeDigits,
    algorithm: state.codeAlgorithm,
    query: state.query,
  };
}

function normalizeFilter(): void {
  const filter = state.filter;
  if (filter.type === 'site') {
    const exists = state.vault.accounts.some((account) => primarySiteKey(account) === filter.domain);
    if (!exists) state.filter = { type: 'all' };
  } else if (filter.type === 'tag') {
    const exists = state.vault.accounts.some((account) => account.tags?.includes(filter.tag));
    if (!exists) state.filter = { type: 'all' };
  }
  if (state.view === 'codes' && state.codePreset === 'nonStandard' && codePresetCounts(state.vault.accounts).nonStandard === 0) {
    state.codePreset = 'all';
  }
}

function tagCounts(accounts: Account[]): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>();
  for (const account of accounts) {
    for (const tag of account.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => a.tag.localeCompare(b.tag, 'en'));
}

function applySearch(scoped: Account[]): Account[] {
  const tokens = state.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return scoped;
  return scoped.filter((account) => {
    const haystack = [
      account.title,
      account.username,
      account.urls.join(' '),
      accountHosts(account).join(' '),
      primarySiteKey(account) ?? '',
      account.notes ?? '',
      (account.tags ?? []).join(' '),
    ]
      .join('\n')
      .toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

function getScopedAccounts(): Account[] {
  const filter = state.filter;
  if (filter.type === 'site') return state.vault.accounts.filter((account) => primarySiteKey(account) === filter.domain);
  if (filter.type === 'tag') return state.vault.accounts.filter((account) => account.tags?.includes(filter.tag));
  return state.vault.accounts;
}

function updateHeader(): void {
  const accounts = state.vault.accounts;
  searchInputEl.placeholder = t(state.view === 'codes' ? 'search.placeholderCodes' : 'search.placeholder');
  searchInputEl.setAttribute('aria-label', t(state.view === 'codes' ? 'search.ariaCodes' : 'search.aria'));
  if (state.view === 'codes') {
    const presetAccounts = accountsForCodePreset(accounts, state.codePreset);
    const visible = selectCodeAccounts(accounts, currentCodeFilters());
    const hasTraitFilter =
      state.codePeriod !== 'all' || state.codeDigits !== 'all' || state.codeAlgorithm !== 'all';
    titleEl.textContent = t(CODE_PRESET_TITLE_KEYS[state.codePreset]);
    subtitleEl.textContent = plural('count.code.one', 'count.code.many', presetAccounts.length);
    resultCountEl.textContent =
      state.query.trim() !== '' || hasTraitFilter
        ? t('codes.showing', { visible: visible.length, total: presetAccounts.length })
        : plural('count.code.one', 'count.code.many', presetAccounts.length);
    searchClearEl.classList.toggle('hidden', state.query === '');
    renderCodeFilters();
    return;
  }

  const scoped = getScopedAccounts();
  const visible = applySearch(scoped);
  let title = t('sidebar.allAccounts');
  let subtitle =
    plural('count.account.one', 'count.account.many', accounts.length) +
    ' · ' +
    plural('count.group.one', 'count.group.many', groupAccountsBySite(accounts).length);
  if (state.filter.type === 'site') {
    title = state.filter.domain ?? t('common.ungrouped');
    subtitle = plural('count.account.one', 'count.account.many', scoped.length);
  } else if (state.filter.type === 'tag') {
    title = '#' + state.filter.tag;
    subtitle = t('tags.subtitle', { accounts: plural('count.account.one', 'count.account.many', scoped.length) });
  }
  titleEl.textContent = title;
  subtitleEl.textContent = subtitle;
  resultCountEl.textContent = state.query.trim() !== ''
    ? t('result.showing', { visible: visible.length, accounts: plural('count.account.one', 'count.account.many', scoped.length) })
    : plural('count.account.one', 'count.account.many', scoped.length);
  searchClearEl.classList.toggle('hidden', state.query === '');
  renderCodeFilters();
}

function renderCodeFilters(): void {
  if (!codeFilterBarEl) return;
  clear(codeFilterBarEl);
  if (state.view !== 'codes') {
    codeFilterBarEl.classList.add('hidden');
    return;
  }
  codeFilterBarEl.classList.remove('hidden');
  const presetAccounts = accountsForCodePreset(state.vault.accounts, state.codePreset);
  if (presetAccounts.length === 0) {
    codeFilterBarEl.classList.add('hidden');
    return;
  }
  const query = state.query.trim();
  const searchScoped = query ? presetAccounts.filter((account) => matchesCodeQuery(account, query)) : presetAccounts;
  const periodCounts = tallyCodeTraits(
    searchScoped.filter((account) => matchesCodeDigits(account, state.codeDigits) && matchesCodeAlgorithm(account, state.codeAlgorithm)),
  ).period;
  const digitsCounts = tallyCodeTraits(
    searchScoped.filter((account) => matchesCodePeriod(account, state.codePeriod) && matchesCodeAlgorithm(account, state.codeAlgorithm)),
  ).digits;
  const algorithmCounts = tallyCodeTraits(
    searchScoped.filter((account) => matchesCodePeriod(account, state.codePeriod) && matchesCodeDigits(account, state.codeDigits)),
  ).algorithm;
  const refresh = (): void => {
    updateHeader();
    renderList('top');
  };

  const appendGroup = (
    groupKey: 'period' | 'digits' | 'algorithm',
    labelKey: MessageKey,
    options: Array<{ value: string; label: string; count: number; active: boolean; onClick: () => void }>,
  ): void => {
    const groupEl = h('div', { class: 'code-filter-group', role: 'group', 'aria-label': t(labelKey) });
    groupEl.appendChild(h('span', { class: 'code-filter-label' }, t(labelKey)));
    for (const option of options) {
      const disabled = option.count === 0 && !option.active;
      groupEl.appendChild(
        h(
          'button',
          {
            type: 'button',
            class: 'code-filter-chip' + (option.active ? ' active' : ''),
            dataset: { codeFilter: groupKey, codeValue: option.value },
            'aria-pressed': option.active ? 'true' : 'false',
            disabled,
            onclick: option.onClick,
          },
          option.label,
          h('span', { class: 'code-filter-count' }, String(option.count)),
        ),
      );
    }
    codeFilterBarEl.appendChild(groupEl);
  };

  const periodOptions: Array<{ value: CodePeriodFilter; label: string }> = [
    { value: 'all', label: t('codes.filterAll') },
    { value: '30', label: t('codes.periodSeconds', { seconds: 30 }) },
    { value: '60', label: t('codes.periodSeconds', { seconds: 60 }) },
    { value: 'custom', label: t('codes.filterCustom') },
  ];
  appendGroup(
    'period',
    'codes.filterPeriod',
    periodOptions.map((option) => ({
      ...option,
      count: periodCounts[option.value],
      active: state.codePeriod === option.value,
      onClick: () => {
        state.codePeriod = option.value;
        refresh();
      },
    })),
  );

  const digitsOptions: Array<{ value: CodeDigitsFilter; label: string }> = [
    { value: 'all', label: t('codes.filterAll') },
    { value: '6', label: t('editor.totpDigitsOption', { count: 6 }) },
    { value: '7', label: t('editor.totpDigitsOption', { count: 7 }) },
    { value: '8', label: t('editor.totpDigitsOption', { count: 8 }) },
  ];
  appendGroup(
    'digits',
    'codes.filterDigits',
    digitsOptions.map((option) => ({
      ...option,
      count: digitsCounts[option.value],
      active: state.codeDigits === option.value,
      onClick: () => {
        state.codeDigits = option.value;
        refresh();
      },
    })),
  );

  const algorithmOptions: Array<{ value: CodeAlgorithmFilter; label: string }> = [
    { value: 'all', label: t('codes.filterAll') },
    { value: 'SHA1', label: 'SHA1' },
    { value: 'SHA256', label: 'SHA256' },
    { value: 'SHA512', label: 'SHA512' },
  ];
  appendGroup(
    'algorithm',
    'codes.filterAlgorithm',
    algorithmOptions.map((option) => ({
      ...option,
      count: algorithmCounts[option.value],
      active: state.codeAlgorithm === option.value,
      onClick: () => {
        state.codeAlgorithm = option.value;
        refresh();
      },
    })),
  );

  if (state.codePeriod !== 'all' || state.codeDigits !== 'all' || state.codeAlgorithm !== 'all') {
    codeFilterBarEl.appendChild(
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn-ghost btn-sm code-filter-reset',
          onclick: () => {
            resetCodeTraitFilters();
            refresh();
          },
        },
        t('codes.clearFilters'),
      ),
    );
  }
}

function renderSidebar(): void {
  const previousScroll = sidebarNavEl?.scrollTop ?? 0;
  clear(sidebarEl);
  const accounts = state.vault.accounts;
  const groups = groupAccountsBySite(accounts);
  const tags = tagCounts(accounts);

  sidebarEl.appendChild(
    h(
      'div',
      { class: 'sidebar-brand' },
      h('span', { class: 'brand-mark' }, icon('shield', 21)),
      h('div', { class: 'brand-text' }, h('div', { class: 'brand-name' }, 'Crypt'), h('div', { class: 'brand-sub' }, t('sidebar.subtitle'))),
    ),
  );

  const nav = h('nav', { class: 'sidebar-nav', 'aria-label': t('sidebar.navAria') });
  const allItem = h(
    'button',
    {
      type: 'button',
      class: 'nav-item' + (state.view === 'accounts' && state.filter.type === 'all' ? ' active' : ''),
      dataset: { filterType: 'all', filterValue: 'all' },
      onclick: () => setFilter({ type: 'all' }),
    },
    h('span', { class: 'nav-icon' }, icon('key', 16)),
    h('span', { class: 'nav-label' }, t('sidebar.allAccounts')),
    h('span', { class: 'nav-count' }, String(accounts.length)),
  );
  nav.appendChild(allItem);

  const codeCounts = codePresetCounts(accounts);
  nav.appendChild(h('div', { class: 'nav-heading' }, t('codes.heading')));
  const codePresets: Array<{ preset: CodePreset; count: number }> = [
    { preset: 'all', count: codeCounts.all },
    { preset: 'manual', count: codeCounts.manual },
    { preset: 'totpOnly', count: codeCounts.totpOnly },
    ...(codeCounts.nonStandard > 0 ? [{ preset: 'nonStandard' as const, count: codeCounts.nonStandard }] : []),
  ];
  for (const entry of codePresets) {
    const active = state.view === 'codes' && state.codePreset === entry.preset;
    const label = t(CODE_PRESET_TITLE_KEYS[entry.preset]);
    nav.appendChild(
      h(
        'button',
        {
          type: 'button',
          class: 'nav-item nav-sub' + (active ? ' active' : ''),
          dataset: { codePreset: entry.preset },
          title: label,
          onclick: () => setCodePreset(entry.preset),
        },
        h('span', { class: 'nav-icon' }, icon('clock', 14)),
        h('span', { class: 'nav-label' }, label),
        h('span', { class: 'nav-count' }, String(entry.count)),
      ),
    );
  }

  nav.appendChild(h('div', { class: 'nav-heading' }, t('sidebar.sites')));
  if (groups.length === 0) nav.appendChild(h('div', { class: 'nav-empty' }, t('sidebar.noSites')));
  for (const group of groups) {
    const domain = group.domain;
    const label = domain ?? t('common.ungrouped');
    const active = state.view === 'accounts' && state.filter.type === 'site' && state.filter.domain === domain;
    nav.appendChild(
      h(
        'button',
        {
          type: 'button',
          class: 'nav-item nav-sub' + (active ? ' active' : ''),
          dataset: { filterType: 'site', filterValue: domain ?? '__ungrouped__' },
          title: label,
          onclick: () => setFilter({ type: 'site', domain }),
        },
        h('span', { class: 'nav-icon' }, icon('globe', 14)),
        h('span', { class: 'nav-label' }, label),
        h('span', { class: 'nav-count' }, String(group.accounts.length)),
      ),
    );
  }

  nav.appendChild(h('div', { class: 'nav-heading' }, t('sidebar.tags')));
  if (tags.length === 0) nav.appendChild(h('div', { class: 'nav-empty' }, t('sidebar.noTags')));
  for (const entry of tags) {
    const active = state.view === 'accounts' && state.filter.type === 'tag' && state.filter.tag === entry.tag;
    nav.appendChild(
      h(
        'button',
        {
          type: 'button',
          class: 'nav-item nav-sub' + (active ? ' active' : ''),
          dataset: { filterType: 'tag', filterValue: entry.tag },
          title: '#' + entry.tag,
          onclick: () => setFilter({ type: 'tag', tag: entry.tag }),
        },
        h('span', { class: 'nav-icon' }, icon('tag', 14)),
        h('span', { class: 'nav-label' }, '#' + entry.tag),
        h('span', { class: 'nav-count' }, String(entry.count)),
      ),
    );
  }
  sidebarEl.appendChild(nav);
  sidebarNavEl = nav;
  nav.addEventListener('scroll', () => {
    try {
      window.sessionStorage.setItem(SIDEBAR_SCROLL_STORAGE_KEY, String(nav.scrollTop));
    } catch {
      // sessionStorage unavailable: sidebar scroll persistence is optional.
    }
  });
  nav.scrollTop = previousScroll;

  const languageSegments = h('div', {
    class: 'language-segments',
    role: 'group',
    'aria-label': t('language.selectAria'),
  });
  const languageChoices: Array<{ value: LocalePreference; label: string; title: string }> = [
    { value: 'auto', label: t('language.autoShort'), title: t('language.auto') },
    { value: 'zh', label: t('language.zh'), title: t('language.zh') },
    { value: 'en', label: t('language.enShort'), title: t('language.en') },
  ];
  for (const choice of languageChoices) {
    const active = localePreference === choice.value;
    languageSegments.appendChild(
      h(
        'button',
        {
          type: 'button',
          class: 'language-segment' + (active ? ' active' : ''),
          dataset: { localePreference: choice.value },
          'aria-pressed': active ? 'true' : 'false',
          'aria-label': choice.title,
          title: choice.title,
          onclick: () => void changeLocalePreference(choice.value),
        },
        choice.label,
      ),
    );
  }

  sidebarEl.appendChild(
    h(
      'div',
      { class: 'sidebar-footer' },
      h(
        'div',
        { class: 'sidebar-utility' },
        h('span', { class: 'language-heading' }, icon('globe', 12), t('language.label')),
        languageSegments,
      ),
      h(
        'div',
        { class: 'sidebar-note-card' },
        h('span', { class: 'sidebar-note-icon' }, icon('shield', 14)),
        h('p', { class: 'sidebar-note' }, t('sidebar.note')),
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'sidebar-clear',
          title: t('sidebar.clearTitle'),
          disabled: state.vault.accounts.length === 0,
          onclick: () => void clearVault(),
        },
        icon('trash', 13),
        h('span', {}, t('sidebar.clear')),
      ),
    ),
  );
}

function buildHostChips(account: Account): HTMLElement {
  const hosts = accountHosts(account);
  const wrap = h('div', { class: 'host-chips', title: account.urls.length > 0 ? account.urls.join('\n') : t('common.noUrl') });
  if (hosts.length === 0) {
    wrap.appendChild(h('span', { class: 'muted' }, t('common.noUrl')));
    return wrap;
  }
  const visible = hosts.length > 2 ? hosts.slice(0, 2) : hosts;
  visible.forEach((host, index) => {
    wrap.appendChild(
      h('span', { class: 'host-chip' + (index === 0 ? ' primary' : '') }, host),
    );
  });
  if (hosts.length > 2) {
    wrap.appendChild(h('span', { class: 'host-chip host-chip-more', title: hosts.slice(2).join('\n') }, '+' + (hosts.length - 2)));
  }
  return wrap;
}

function buildAccountRow(account: Account, selected: boolean): HTMLElement {
  const row = h('div', {
    class: 'account-row' + (selected ? ' selected' : ''),
    role: 'button',
    tabindex: '0',
    dataset: { accountId: account.id },
    'aria-label': t('row.editAria', { title: account.title }),
  });
  const checkbox = h('input', {
    type: 'checkbox',
    class: 'row-check',
    checked: selected,
    'aria-label': t('row.selectAria', { title: account.title }),
    onchange: (event: Event) => {
      setAccountSelected(account.id, (event.target as HTMLInputElement).checked);
    },
  });
  const selectCell = h(
    'label',
    { class: 'row-select', title: t('row.selectTitle'), onclick: (event: Event) => event.stopPropagation() },
    checkbox,
  );
  const open = (): void => {
    void openEditorForAccount(account.id);
  };
  row.addEventListener('click', open);
  row.addEventListener('keydown', (event) => {
    if (event.target !== row) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      open();
    }
  });

  const titleLine = h(
    'div',
    { class: 'row-title-line' },
    h('span', { class: 'row-title', title: account.title }, account.title),
  );
  if (account.tags && account.tags.length > 0) {
    const tagWrap = h('span', { class: 'row-tags' });
    for (const tag of account.tags.slice(0, 2)) tagWrap.appendChild(h('span', { class: 'pill pill-tag' }, '#' + tag));
    if (account.tags.length > 2) {
      tagWrap.appendChild(
        h('span', { class: 'pill pill-tag', title: account.tags.slice(2).join(', ') }, '+' + (account.tags.length - 2)),
      );
    }
    titleLine.appendChild(tagWrap);
  }
  const primary = h('div', { class: 'row-primary' }, titleLine);

  const usernameCell = h(
    'div',
    { class: 'row-cell row-username', title: account.username || t('common.emptyValue') },
    h('span', { class: 'cell-label' }, t('row.usernameLabel')),
    h('span', { class: 'cell-value' + (account.username ? '' : ' muted') }, account.username || t('common.emptyValue')),
  );

  const hostsCell = h(
    'div',
    { class: 'row-cell row-hosts' },
    h('span', { class: 'cell-label' }, t('row.hostsLabel')),
    buildHostChips(account),
  );

  const editButton = h(
    'button',
    {
      type: 'button',
      class: 'icon-button row-edit',
      title: t('row.editTitle'),
      'aria-label': t('row.editAriaShort', { title: account.title }),
      onclick: (event: Event) => {
        event.stopPropagation();
        open();
      },
    },
    icon('edit', 14),
  );
  const deleteButton = h(
    'button',
    {
      type: 'button',
      class: 'icon-button row-delete',
      title: t('row.deleteTitle'),
      'aria-label': t('row.deleteAriaShort', { title: account.title }),
      onclick: (event: Event) => {
        event.stopPropagation();
        void deleteAccountById(account.id);
      },
    },
    icon('trash', 14),
  );
  const side = h(
    'div',
    { class: 'row-side' },
    account.totp ? h('span', { class: 'pill pill-totp', title: t('row.totpTitle') }, 'TOTP') : null,
    editButton,
    deleteButton,
  );

  row.appendChild(selectCell);
  row.appendChild(primary);
  row.appendChild(usernameCell);
  row.appendChild(hostsCell);
  row.appendChild(side);
  return row;
}

function visibleRowElements(): HTMLElement[] {
  return Array.from(accountListEl.querySelectorAll<HTMLElement>('.account-row'));
}

function applySelectionToRows(): void {
  for (const row of visibleRowElements()) {
    const id = row.dataset.accountId;
    const selected = id !== undefined && selectedAccountIds.has(id);
    row.classList.toggle('selected', selected);
    const checkbox = row.querySelector<HTMLInputElement>('.row-check');
    if (checkbox) checkbox.checked = selected;
  }
}

function updateSelectionUi(): void {
  if (!bulkBarEl) return;
  if (state.view === 'codes') {
    bulkBarEl.classList.add('hidden');
    selectAllWrapEl.classList.add('hidden');
    bulkDeleteButton.disabled = true;
    return;
  }
  const count = selectedAccountIds.size;
  bulkBarEl.classList.toggle('hidden', count === 0);
  bulkCountEl.textContent = plural('bulk.selected.one', 'bulk.selected.many', count);
  bulkDeleteButton.disabled = count === 0;
  let selectedVisible = 0;
  for (const id of visibleAccountIds) {
    if (selectedAccountIds.has(id)) selectedVisible += 1;
  }
  selectAllWrapEl.classList.toggle('hidden', visibleAccountIds.length === 0);
  selectAllCheckboxEl.checked = visibleAccountIds.length > 0 && selectedVisible === visibleAccountIds.length;
  selectAllCheckboxEl.indeterminate = selectedVisible > 0 && selectedVisible < visibleAccountIds.length;
}

function setAccountSelected(accountId: string, selected: boolean): void {
  if (selected) selectedAccountIds.add(accountId);
  else selectedAccountIds.delete(accountId);
  const row = visibleRowElements().find((element) => element.dataset.accountId === accountId);
  if (row) {
    row.classList.toggle('selected', selected);
    const checkbox = row.querySelector<HTMLInputElement>('.row-check');
    if (checkbox) checkbox.checked = selected;
  }
  updateSelectionUi();
}

function selectAllVisible(selected: boolean): void {
  for (const id of visibleAccountIds) {
    if (selected) selectedAccountIds.add(id);
    else selectedAccountIds.delete(id);
  }
  applySelectionToRows();
  updateSelectionUi();
}

function clearSelection(): void {
  if (selectedAccountIds.size === 0) return;
  selectedAccountIds.clear();
  applySelectionToRows();
  updateSelectionUi();
}

async function bulkDeleteSelected(): Promise<void> {
  if (saveInFlight) return;
  const ids = state.vault.accounts.filter((account) => selectedAccountIds.has(account.id)).map((account) => account.id);
  if (ids.length === 0) return;
  const idSet = new Set(ids);
  const confirmed = await openDialog({
    title: t('dialog.bulkDeleteTitle'),
    body: plural('dialog.bulkDeleteBody.one', 'dialog.bulkDeleteBody.many', ids.length, { count: ids.length }),
    confirmLabel: plural('dialog.bulkDeleteConfirm.one', 'dialog.bulkDeleteConfirm.many', ids.length, { count: ids.length }),
    cancelLabel: t('common.cancel'),
    danger: true,
  });
  if (!confirmed) return;
  let nextVault: Vault;
  try {
    nextVault = validateVault({ schemaVersion: 3, accounts: state.vault.accounts.filter((account) => !idSet.has(account.id)) });
  } catch (error) {
    showToast(editorErrorText(friendlySaveError(error)), 'error');
    return;
  }
  try {
    await writeStoredVault(nextVault);
  } catch (error) {
    showToast(t('toast.deleteFailed', { message: error instanceof Error ? error.message : t('errors.cannotWriteVault') }), 'error');
    return;
  }
  state.vault = nextVault;
  if (state.editor?.accountId && idSet.has(state.editor.accountId)) closeEditorNow();
  for (const id of ids) selectedAccountIds.delete(id);
  normalizeFilter();
  renderSidebar();
  updateHeader();
  renderList();
  showToast(t(ids.length === 1 ? 'toast.bulkDeleted.one' : 'toast.bulkDeleted.many', { count: ids.length }), 'success');
}

function buildCodeCard(account: Account): HTMLElement {
  const totp = account.totp!;
  const issuer = totp.issuer?.trim() ?? '';
  const serviceTag = issuer || primarySiteKey(account) || '';
  const showService = serviceTag !== '' && serviceTag.toLowerCase() !== account.title.trim().toLowerCase();
  const card = h(
    'article',
    { class: 'code-card', dataset: { accountId: account.id } },
    h(
      'button',
      {
        type: 'button',
        class: 'code-copy',
        title: t('editor.copyCodeTitle'),
        'aria-label': t('codes.copyAria', { title: account.title }),
        onclick: () => {
          void copyTotpCode(totp).then((copied) => {
            if (!copied) return;
            card.classList.add('copied');
            window.setTimeout(() => card.classList.remove('copied'), 650);
          });
        },
      },
      h(
        'div',
        { class: 'code-card-head' },
        h(
          'div',
          { class: 'code-title-line' },
          h('span', { class: 'code-title', title: account.title }, account.title),
          showService ? h('span', { class: 'pill pill-service' }, serviceTag) : null,
        ),
        h(
          'div',
          { class: 'code-username' + (account.username.trim() ? '' : ' muted') },
          account.username.trim() || t('common.emptyValue'),
        ),
      ),
      h(
        'div',
        { class: 'code-digits-row' },
        h('span', { class: 'code-digits', 'data-code-digits': '' }, '······'),
        h('span', { class: 'code-copy-hint' }, icon('copy', 13)),
      ),
      h(
        'div',
        { class: 'code-progress-row' },
        h('span', { class: 'code-progress' }, h('span', { class: 'code-progress-fill', 'data-code-fill': '' })),
        h('span', { class: 'code-seconds', 'data-code-seconds': '' }, '--'),
      ),
    ),
    h(
      'button',
      {
        type: 'button',
        class: 'icon-button code-edit',
        title: t('row.editTitle'),
        'aria-label': t('row.editAria', { title: account.title }),
        onclick: (event: Event) => {
          event.stopPropagation();
          void openEditorForAccount(account.id);
        },
      },
      icon('edit', 14),
    ),
  );
  return card;
}

function stopCodesTicker(): void {
  if (codesTicker !== undefined) {
    window.clearInterval(codesTicker);
    codesTicker = undefined;
  }
  codesTickerRun += 1;
  codesTickInFlight = false;
}

function startCodesTicker(): void {
  stopCodesTicker();
  if (state.view !== 'codes') return;
  const run = codesTickerRun;
  const tick = async (): Promise<void> => {
    if (codesTickInFlight || state.view !== 'codes' || run !== codesTickerRun) return;
    codesTickInFlight = true;
    try {
      const accountsById = new Map(state.vault.accounts.map((account) => [account.id, account]));
      const cards = Array.from(accountListEl.querySelectorAll<HTMLElement>('.code-card'));
      if (cards.length === 0) return;
      const now = Date.now();
      const epochSeconds = Math.floor(now / 1000);
      await Promise.all(
        cards.map(async (card) => {
          const id = card.dataset.accountId;
          const account = id ? accountsById.get(id) : undefined;
          const totp = account?.totp;
          if (!id || !totp) return;
          const digitsEl = card.querySelector<HTMLElement>('[data-code-digits]');
          const secondsEl = card.querySelector<HTMLElement>('[data-code-seconds]');
          const fillEl = card.querySelector<HTMLElement>('[data-code-fill]');
          if (!digitsEl || !secondsEl || !fillEl) return;
          const period = totp.period;
          const counter = Math.floor(epochSeconds / period);
          const key = JSON.stringify([totp.secret, totp.algorithm, totp.digits, totp.period]);
          const cached = codeSnapshots.get(id);
          if (!cached || cached.key !== key || cached.counter !== counter) {
            try {
              const snapshot = await generateTotpNow(totp, now);
              if (run !== codesTickerRun || !digitsEl.isConnected) return;
              codeSnapshots.set(id, { key, counter: snapshot.counter, code: snapshot.code });
              digitsEl.textContent = formatTotpCode(snapshot.code);
            } catch {
              if (run !== codesTickerRun || !digitsEl.isConnected) return;
              digitsEl.textContent = t('totp.unknownConfig');
            }
          } else {
            digitsEl.textContent = formatTotpCode(cached.code);
          }
          const elapsed = ((epochSeconds % period) + period) % period;
          const remaining = period - elapsed;
          secondsEl.textContent = remaining + 's';
          fillEl.style.width = ((remaining / period) * 100).toFixed(1) + '%';
          card.classList.toggle('low', remaining <= 5);
        }),
      );
    } finally {
      if (run === codesTickerRun) codesTickInFlight = false;
    }
  };
  void tick();
  codesTicker = window.setInterval(() => void tick(), 500);
}

function renderCodeList(previousScroll: number): void {
  const accounts = state.vault.accounts;
  const presetAccounts = accountsForCodePreset(accounts, state.codePreset);
  const visible = selectCodeAccounts(accounts, currentCodeFilters());
  visibleAccountIds = [];
  if (visible.length === 0) {
    const vaultHasCode = codePresetCounts(accounts).all > 0;
    let title = t('codes.noMatchTitle');
    let text = t('codes.noMatchText');
    let actionLabel = t('codes.clearFilters');
    let action: () => void = () => {
      state.query = '';
      searchInputEl.value = '';
      resetCodeTraitFilters();
      updateHeader();
      renderList('top');
      searchInputEl.focus();
    };
    if (!vaultHasCode) {
      title = t('codes.emptyTitle');
      text = t('codes.emptyText');
      actionLabel = t('codes.emptyAction');
      action = () => setFilter({ type: 'all' });
    } else if (presetAccounts.length === 0) {
      text = t('codes.presetEmptyText');
      actionLabel = t('codes.viewAll');
      action = () => setCodePreset('all');
    }
    accountListEl.appendChild(
      h(
        'div',
        { class: 'empty-state' },
        h('div', { class: 'empty-icon' }, icon(vaultHasCode ? 'search' : 'clock', 24)),
        h('h2', {}, title),
        h('p', {}, text),
        h('div', { class: 'empty-actions' }, h('button', { type: 'button', class: 'btn btn-primary', onclick: action }, actionLabel)),
      ),
    );
    listScrollEl.scrollTop = 0;
    updateSelectionUi();
    return;
  }
  for (const account of visible) accountListEl.appendChild(buildCodeCard(account));
  listScrollEl.scrollTop = previousScroll;
  updateSelectionUi();
  startCodesTicker();
}

function renderList(scrollBehavior: 'preserve' | 'top' = 'preserve'): void {
  stopCodesTicker();
  const previousScroll = scrollBehavior === 'preserve' ? listScrollEl.scrollTop : 0;
  clear(accountListEl);
  accountListEl.classList.toggle('code-grid', state.view === 'codes');
  if (state.view === 'codes') {
    renderCodeList(previousScroll);
    return;
  }
  const scoped = getScopedAccounts();
  const visible = applySearch(scoped);
  const accounts = state.vault.accounts;
  visibleAccountIds = visible.map((account) => account.id);
  const visibleSet = new Set(visibleAccountIds);
  for (const selectedId of [...selectedAccountIds]) {
    if (!visibleSet.has(selectedId)) selectedAccountIds.delete(selectedId);
  }

  if (visible.length === 0) {
    let title = t('empty.defaultTitle');
    let text = t('empty.defaultText');
    let actionLabel = t('empty.defaultAction');
    let action: () => void = () => void openNewEditor();
    if (accounts.length === 0) {
      title = t('empty.vaultTitle');
      text = t('empty.vaultText');
    } else if (state.query.trim() !== '') {
      title = t('empty.noMatchTitle');
      text = t('empty.noMatchText', { query: state.query.trim() });
      actionLabel = t('empty.clearSearch');
      action = () => {
        state.query = '';
        searchInputEl.value = '';
        selectedAccountIds.clear();
        updateHeader();
        renderList('top');
        searchInputEl.focus();
      };
    } else {
      actionLabel = t('empty.viewAll');
      action = () => setFilter({ type: 'all' });
    }
    const actions = h('div', { class: 'empty-actions' });
    if (accounts.length === 0) {
      actions.appendChild(
        h(
          'button',
          { type: 'button', class: 'btn btn-primary empty-import', onclick: openImportModal },
          icon('upload', 14),
          t('header.import'),
        ),
      );
      actions.appendChild(
        h(
          'button',
          { type: 'button', class: 'btn btn-secondary empty-add', onclick: () => void openNewEditor() },
          icon('plus', 14),
          t('header.add'),
        ),
      );
    } else {
      actions.appendChild(
        h(
          'button',
          { type: 'button', class: 'btn ' + (state.query.trim() !== '' ? 'btn-secondary' : 'btn-primary'), onclick: action },
          actionLabel,
        ),
      );
    }
    accountListEl.appendChild(
      h(
        'div',
        { class: 'empty-state' },
        h('div', { class: 'empty-icon' }, icon(accounts.length === 0 ? 'shield' : 'search', 24)),
        h('h2', {}, title),
        h('p', {}, text),
        actions,
      ),
    );
    listScrollEl.scrollTop = 0;
    updateSelectionUi();
    return;
  }

  for (const group of groupAccountsBySite(visible)) {
    const section = h('section', { class: 'site-section', dataset: { site: group.domain ?? '__ungrouped__' } });
    if (state.filter.type !== 'site') {
      section.appendChild(
        h(
          'div',
          { class: 'site-section-head' },
          h('div', { class: 'site-section-title' }, h('span', { class: 'site-domain' }, group.domain ?? t('common.ungrouped'))),
          h('span', { class: 'site-count' }, plural('count.account.one', 'count.account.many', group.accounts.length)),
        ),
      );
    }
    const rows = h('div', { class: 'account-rows' });
    for (const account of group.accounts) rows.appendChild(buildAccountRow(account, selectedAccountIds.has(account.id)));
    section.appendChild(rows);
    accountListEl.appendChild(section);
  }
  listScrollEl.scrollTop = previousScroll;
  updateSelectionUi();
}

function updateDerivedPreview(): void {
  const editor = state.editor;
  const siteEl = document.getElementById('derived-site');
  const hostsEl = document.getElementById('derived-hosts');
  if (!editor || !siteEl || !hostsEl) return;
  const urls = editor.draft.urls.map((url) => url.trim()).filter(Boolean);
  const key = primarySiteKey({ urls });
  siteEl.textContent = key ?? t('common.ungrouped');
  siteEl.classList.toggle('muted', key === null);
  clear(hostsEl);
  const hosts = accountHosts({ urls });
  if (hosts.length === 0) {
    hostsEl.appendChild(
      h('span', { class: 'muted' }, urls.length > 0 ? t('editor.unparseableHost') : t('editor.noHost')),
    );
    return;
  }
  hosts.forEach((host, index) => {
    hostsEl.appendChild(h('span', { class: 'host-chip' + (index === 0 ? ' primary' : '') }, host));
  });
}

function markEditorDirty(): void {
  if (!state.editor) return;
  state.editor.dirty = true;
  const badge = document.getElementById('editor-dirty-badge');
  if (badge) badge.classList.remove('hidden');
}

function renderEditor(): void {
  stopTotpTicker();
  clear(editorRegionEl);
  appShell.classList.toggle('editing', Boolean(state.editor));
  const editor = state.editor;
  if (!editor) return;
  const draft = editor.draft;
  const isCreate = editor.mode === 'create';

  const heading = h('h2', { id: 'editor-heading' }, isCreate ? t('editor.newTitle') : draft.title.trim() || t('common.untitledAccount'));
  editorRegionEl.appendChild(
    h(
      'div',
      { class: 'editor-head' },
      h(
        'div',
        { class: 'editor-title-wrap' },
        h(
          'div',
          { class: 'eyebrow' },
          isCreate ? t('editor.eyebrowNew') : t('editor.eyebrowEdit'),
          h('span', { class: 'dirty-pill' + (editor.dirty ? '' : ' hidden'), id: 'editor-dirty-badge' }, t('editor.unsaved')),
        ),
        heading,
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'icon-button',
          'aria-label': t('editor.closeAria'),
          title: t('common.close'),
          onclick: () => void attemptCloseEditor(),
        },
        icon('close', 18),
      ),
    ),
  );

  const form = h('form', { class: 'editor-form', novalidate: true });
  if (editor.error) {
    form.appendChild(
      h('div', { class: 'editor-error', role: 'alert' }, icon('alert', 16), h('span', {}, editorErrorText(editor.error))),
    );
  }

  // Basic info
  const titleInput = h('input', {
    class: 'input',
    id: 'field-title',
    type: 'text',
    value: draft.title,
    placeholder: t('editor.placeholderTitle'),
    autocomplete: 'off',
    oninput: (event: Event) => {
      draft.title = (event.target as HTMLInputElement).value;
      markEditorDirty();
      if (!isCreate) heading.textContent = draft.title.trim() || t('common.untitledAccount');
    },
  });
  const usernameInput = h('input', {
    class: 'input',
    id: 'field-username',
    type: 'text',
    value: draft.username,
    placeholder: t('editor.placeholderUsername'),
    autocomplete: 'off',
    spellcheck: 'false',
    oninput: (event: Event) => {
      draft.username = (event.target as HTMLInputElement).value;
      markEditorDirty();
    },
  });
  const passwordInput = h('input', {
    class: 'input',
    id: 'field-password',
    type: editor.showPassword ? 'text' : 'password',
    value: draft.password,
    placeholder: t('editor.placeholderPassword'),
    autocomplete: 'new-password',
    spellcheck: 'false',
    oninput: (event: Event) => {
      draft.password = (event.target as HTMLInputElement).value;
      markEditorDirty();
    },
  }) as HTMLInputElement;
  const passwordToggle = h(
    'button',
    {
      type: 'button',
      class: 'input-action',
      'aria-label': editor.showPassword ? t('editor.hidePassword') : t('editor.showPassword'),
      title: editor.showPassword ? t('editor.hidePassword') : t('editor.showPassword'),
      onclick: () => {
        editor.showPassword = !editor.showPassword;
        passwordInput.type = editor.showPassword ? 'text' : 'password';
        const label = editor.showPassword ? t('editor.hidePassword') : t('editor.showPassword');
        passwordToggle.title = label;
        passwordToggle.setAttribute('aria-label', label);
        clear(passwordToggle);
        passwordToggle.appendChild(icon(editor.showPassword ? 'eyeOff' : 'eye', 16));
      },
    },
    icon(editor.showPassword ? 'eyeOff' : 'eye', 16),
  );

  form.appendChild(
    h(
      'section',
      { class: 'form-section' },
      h('h3', {}, t('editor.sectionBasic')),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('editor.fieldTitle')), titleInput),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('editor.fieldUsername')), usernameInput),
      h(
        'div',
        { class: 'field' },
        h('label', { class: 'field-label', for: 'field-password' }, t('editor.fieldPassword')),
        h('div', { class: 'input-wrap' }, passwordInput, passwordToggle),
      ),
    ),
  );

  // URLs section
  if (draft.urls.length === 0) draft.urls = [''];
  const urlModeButton = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-ghost btn-sm url-mode-toggle',
      title: urlEditorMode === 'list' ? t('editor.urlModeToMultiline') : t('editor.urlModeToList'),
      onclick: () => {
        urlEditorMode = urlEditorMode === 'list' ? 'multiline' : 'list';
        try {
          window.sessionStorage.setItem(URL_EDITOR_MODE_KEY, urlEditorMode);
        } catch {
          // sessionStorage unavailable: preference is session-only.
        }
        renderEditor();
        window.requestAnimationFrame(() => {
          if (urlEditorMode === 'multiline') document.getElementById('field-urls-multiline')?.focus();
          else editorRegionEl.querySelector<HTMLInputElement>('.url-list-editor input')?.focus();
        });
      },
    },
    urlEditorMode === 'list' ? t('editor.urlModeMultiline') : t('editor.urlModeList'),
  );
  let urlEditor: HTMLElement;
  if (urlEditorMode === 'multiline') {
    const urlTextarea = h('textarea', {
      class: 'textarea mono url-multiline',
      id: 'field-urls-multiline',
      rows: '5',
      placeholder: t('editor.urlsPlaceholder'),
      spellcheck: 'false',
      autocomplete: 'off',
      'aria-label': t('editor.urlsAria'),
      oninput: (event: Event) => {
        const lines = (event.target as HTMLTextAreaElement).value
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean);
        draft.urls = lines.length > 0 ? lines : [''];
        markEditorDirty();
        updateDerivedPreview();
      },
    }) as HTMLTextAreaElement;
    urlTextarea.value = draft.urls.filter((url) => url.trim() !== '').join('\n');
    urlEditor = h(
      'div',
      { class: 'url-multiline-wrap' },
      urlTextarea,
      h('p', { class: 'url-multiline-hint' }, t('editor.urlsMultilineHint')),
    );
  } else {
    const urlRows = h('div', { class: 'url-list-editor' });
    draft.urls.forEach((url, index) => {
      const urlInput = h('input', {
        class: 'input',
        type: 'text',
        value: url,
        placeholder: 'https://example.com',
        spellcheck: 'false',
        autocomplete: 'off',
        'aria-label': t('editor.urlAria', { n: index + 1 }),
        oninput: (event: Event) => {
          draft.urls[index] = (event.target as HTMLInputElement).value;
          markEditorDirty();
          updateDerivedPreview();
        },
      });
      const removeUrl = h(
        'button',
        {
          type: 'button',
          class: 'icon-button url-remove',
          title: t('editor.removeUrlTitle'),
          'aria-label': t('editor.removeUrlAria', { n: index + 1 }),
          disabled: draft.urls.length <= 1,
          onclick: () => {
            if (draft.urls.length <= 1) return;
            draft.urls.splice(index, 1);
            markEditorDirty();
            renderEditor();
          },
        },
        icon('close', 15),
      );
      urlRows.appendChild(h('div', { class: 'url-row' }, urlInput, removeUrl));
    });
    const addUrlButton = h(
      'button',
      {
        type: 'button',
        class: 'btn btn-ghost btn-sm add-url-btn',
        onclick: () => {
          draft.urls.push('');
          markEditorDirty();
          renderEditor();
          window.requestAnimationFrame(() => {
            const inputs = editorRegionEl.querySelectorAll<HTMLInputElement>('.url-list-editor input');
            inputs[inputs.length - 1]?.focus();
          });
        },
      },
      icon('plus', 14),
      t('editor.addUrl'),
    );
    urlEditor = h('div', { class: 'url-list-wrap' }, urlRows, addUrlButton);
  }
  const derivedBox = h(
    'div',
    { class: 'derived-box' },
    h('div', { class: 'derived-row' }, h('span', { class: 'derived-label' }, t('editor.derivedSite')), h('strong', { class: 'derived-site', id: 'derived-site' }, '')),
    h('div', { class: 'derived-row' }, h('span', { class: 'derived-label' }, t('editor.derivedHosts')), h('div', { class: 'derived-hosts', id: 'derived-hosts' })),
  );
  form.appendChild(
    h(
      'section',
      { class: 'form-section' },
      h(
        'div',
        { class: 'section-head section-head-tools' },
        h('h3', {}, t('editor.sectionUrls')),
        h(
          'div',
          { class: 'section-tools' },
          h('span', { class: 'section-hint' }, t('editor.urlsHint')),
          urlModeButton,
        ),
      ),
      urlEditor,
      derivedBox,
    ),
  );

  // TOTP section
  const totpSection = h(
    'section',
    { class: 'form-section' },
    h(
      'div',
      { class: 'section-head' },
      h('h3', {}, t('editor.sectionTotp')),
      h('span', { class: 'section-hint' }, t('common.optional')),
    ),
  );
  const createImageInput = (): HTMLInputElement => {
    const input = h('input', {
      type: 'file',
      accept: 'image/*',
      class: 'hidden',
      id: 'totp-image-input',
      'aria-hidden': 'true',
      tabindex: '-1',
      onchange: () => {
        const file = input.files?.[0];
        input.value = '';
        if (file) void importTotpFromQrFile(file);
      },
    }) as HTMLInputElement;
    return input;
  };
  if (!draft.totpEnabled) {
    const imageInput = createImageInput();
    totpSection.appendChild(h('p', { class: 'section-note' }, t('editor.totpNone')));
    totpSection.appendChild(
      h(
        'div',
        { class: 'totp-add-actions' },
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-secondary btn-sm totp-clipboard-btn',
            title: t('editor.clipboardTitle'),
            onclick: () => void readTotpFromClipboard(),
          },
          icon('clipboard', 14),
          t('editor.clipboard'),
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-ghost btn-sm add-totp-btn',
            onclick: () => {
              draft.totpEnabled = true;
              markEditorDirty();
              renderEditor();
              window.requestAnimationFrame(() => document.getElementById('field-totp-secret')?.focus());
            },
          },
          icon('plus', 14),
          t('editor.addTotp'),
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-ghost btn-sm totp-image-btn',
            title: t('editor.imageTitle'),
            onclick: () => imageInput.click(),
          },
          icon('qr', 14),
          t('editor.imageImport'),
        ),
      ),
    );
    totpSection.appendChild(imageInput);
    totpSection.appendChild(h('p', { class: 'totp-import-hint' }, t('editor.totpImportHint')));
  } else {
    const secretInput = h('input', {
      class: 'input mono',
      id: 'field-totp-secret',
      type: 'text',
      value: draft.totpSecret,
      placeholder: t('editor.secretPlaceholder'),
      autocomplete: 'off',
      spellcheck: 'false',
    });
    const algorithmSelect = h('select', {
      class: 'select',
      'aria-label': t('editor.totpAlgorithmAria'),
      onchange: (event: Event) => {
        draft.totpAlgorithm = (event.target as HTMLSelectElement).value as TotpAlgorithm;
        markEditorDirty();
      },
    }) as HTMLSelectElement;
    for (const algorithm of ['SHA1', 'SHA256', 'SHA512'] as TotpAlgorithm[]) {
      algorithmSelect.appendChild(h('option', { value: algorithm, selected: draft.totpAlgorithm === algorithm }, algorithm));
    }
    const digitsSelect = h('select', {
      class: 'select',
      'aria-label': t('editor.totpDigitsAria'),
      onchange: (event: Event) => {
        draft.totpDigits = Number((event.target as HTMLSelectElement).value) as TotpDigits;
        markEditorDirty();
      },
    }) as HTMLSelectElement;
    for (const digits of [6, 7, 8] as TotpDigits[]) {
      digitsSelect.appendChild(h('option', { value: String(digits), selected: draft.totpDigits === digits }, t('editor.totpDigitsOption', { count: digits })));
    }
    const periodInput = h('input', {
      class: 'input',
      type: 'number',
      min: '1',
      max: '3600',
      step: '1',
      value: draft.totpPeriod,
      'aria-label': t('editor.totpPeriodAria'),
      oninput: (event: Event) => {
        draft.totpPeriod = (event.target as HTMLInputElement).value;
        markEditorDirty();
      },
    });
    const issuerInput = h('input', {
      class: 'input',
      type: 'text',
      value: draft.totpIssuer,
      placeholder: t('editor.totpIssuerPlaceholder'),
      autocomplete: 'off',
      oninput: (event: Event) => {
        draft.totpIssuer = (event.target as HTMLInputElement).value;
        markEditorDirty();
      },
    });
    const totpAccountInput = h('input', {
      class: 'input',
      type: 'text',
      value: draft.totpAccount,
      placeholder: t('editor.totpAccountPlaceholder'),
      autocomplete: 'off',
      oninput: (event: Event) => {
        draft.totpAccount = (event.target as HTMLInputElement).value;
        markEditorDirty();
      },
    });
    const parseHint = (): string => t('editor.totpParseHint');
    const parseNote = h('p', { class: 'totp-parse-note', id: 'totp-parse-note', role: 'status' }, parseHint());
    const resetParseNote = (): void => {
      parseNote.textContent = parseHint();
      parseNote.classList.remove('success', 'error');
    };
    secretInput.addEventListener('input', () => {
      const raw = secretInput.value;
      const trimmed = raw.trim();
      if (/^otpauth:/i.test(trimmed)) {
        try {
          const parsed = parseOtpAuthUri(trimmed);
          writeTotpDraft(draft, parsed);
          secretInput.value = parsed.secret;
          algorithmSelect.value = parsed.algorithm;
          digitsSelect.value = String(parsed.digits);
          periodInput.value = String(parsed.period);
          issuerInput.value = draft.totpIssuer;
          totpAccountInput.value = draft.totpAccount;
          parseNote.textContent = t('editor.totpParsedLink', { summary: totpSummary(parsed) });
          parseNote.classList.remove('error');
          parseNote.classList.add('success');
        } catch (error) {
          draft.totpSecret = raw;
          if (!trimmed.includes('?')) {
            resetParseNote();
          } else {
            parseNote.textContent = t('editor.totpParseFailed', {
              reason: error instanceof Error ? error.message : t('common.invalidFormat'),
            });
            parseNote.classList.remove('success');
            parseNote.classList.add('error');
          }
        }
      } else {
        draft.totpSecret = raw;
        resetParseNote();
      }
      markEditorDirty();
    });

    const liveBox = h(
      'div',
      { class: 'totp-live', id: 'totp-live' },
      h(
        'div',
        { class: 'totp-live-main' },
        h('span', { class: 'totp-code', id: 'totp-code' }, '······'),
        h(
          'div',
          { class: 'totp-meta' },
          h('span', { class: 'totp-progress' }, h('span', { class: 'totp-progress-fill', id: 'totp-progress-fill' })),
          h('span', { class: 'totp-seconds', id: 'totp-seconds' }, '--'),
        ),
      ),
      h(
        'div',
        { class: 'totp-live-actions' },
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-secondary btn-sm totp-copy',
            title: t('editor.copyCodeTitle'),
            onclick: () => {
              try {
                void copyTotpCode(draftTotpConfig(draft));
              } catch {
                showToast(t('toast.totpIncomplete'), 'error');
              }
            },
          },
          icon('copy', 12),
          t('editor.copy'),
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-secondary btn-sm totp-qr-btn',
            title: t('editor.qrTitle'),
            onclick: () => {
              try {
                openTotpQrDialog(draftTotpConfig(draft), draft);
              } catch {
                showToast(t('toast.totpIncomplete'), 'error');
              }
            },
          },
          icon('qr', 12),
          t('editor.qr'),
        ),
      ),
    );
    totpSection.appendChild(liveBox);
    totpSection.appendChild(
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('editor.secretLabel')), secretInput),
    );
    totpSection.appendChild(parseNote);
    const imageInput = createImageInput();
    totpSection.appendChild(imageInput);
    totpSection.appendChild(
      h(
        'div',
        { class: 'totp-image-row' },
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-secondary btn-sm totp-clipboard-btn',
            title: t('editor.clipboardTitle'),
            onclick: () => void readTotpFromClipboard(),
          },
          icon('clipboard', 12),
          t('editor.clipboard'),
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-ghost btn-sm totp-image-btn',
            title: t('editor.imageTitle'),
            onclick: () => imageInput.click(),
          },
          icon('qr', 12),
          t('editor.imageImport'),
        ),
        h('span', { class: 'totp-image-hint' }, t('editor.orPasteScreenshot')),
      ),
    );
    totpSection.appendChild(
      h(
        'div',
        { class: 'field-grid field-grid-3' },
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('editor.fieldAlgorithm')), algorithmSelect),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('editor.fieldDigits')), digitsSelect),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('editor.fieldPeriod')), periodInput),
      ),
    );
    totpSection.appendChild(
      h(
        'div',
        { class: 'field-grid field-grid-2' },
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('editor.fieldIssuer')), issuerInput),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('editor.fieldAccountLabel')), totpAccountInput),
      ),
    );
    totpSection.appendChild(
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn-ghost btn-sm remove-totp-btn',
          onclick: () => {
            draft.totpEnabled = false;
            markEditorDirty();
            renderEditor();
          },
        },
        icon('trash', 14),
        t('editor.removeTotp'),
      ),
    );
  }
  form.appendChild(totpSection);

  // Notes and tags
  const tagsInput = h('input', {
    class: 'input',
    id: 'field-tags',
    type: 'text',
    value: draft.tagsText,
    placeholder: t('editor.tagsPlaceholder'),
    autocomplete: 'off',
    oninput: (event: Event) => {
      draft.tagsText = (event.target as HTMLInputElement).value;
      markEditorDirty();
    },
  });
  const notesInput = h('textarea', {
    class: 'textarea',
    id: 'field-notes',
    rows: '4',
    placeholder: t('editor.notesPlaceholder'),
    oninput: (event: Event) => {
      draft.notes = (event.target as HTMLTextAreaElement).value;
      markEditorDirty();
    },
  }) as HTMLTextAreaElement;
  notesInput.value = draft.notes;
  form.appendChild(
    h(
      'section',
      { class: 'form-section' },
      h('h3', {}, t('editor.sectionNotes')),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('editor.fieldTags')), tagsInput),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('editor.fieldNotes')), notesInput),
    ),
  );

  // Footer
  const saveButton = h(
    'button',
    { type: 'submit', class: 'btn btn-primary editor-save' },
    icon('check', 15),
    isCreate ? t('editor.create') : t('editor.save'),
  );
  const cancelButton = h(
    'button',
    { type: 'button', class: 'btn btn-secondary', onclick: () => void attemptCloseEditor() },
    t('common.cancel'),
  );
  const footer = h('div', { class: 'editor-footer' }, saveButton, cancelButton);
  if (!isCreate) {
    footer.appendChild(
      h(
        'button',
        { type: 'button', class: 'btn btn-ghost-danger editor-delete', onclick: () => void deleteCurrentAccount() },
        icon('trash', 15),
        t('editor.delete'),
      ),
    );
  }
  form.appendChild(footer);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void saveEditor();
  });
  editorRegionEl.appendChild(form);
  updateDerivedPreview();
  if (draft.totpEnabled) startTotpTicker();
}

type TotpConfigLike = {
  secret: string;
  algorithm: TotpAlgorithm;
  digits: number;
  period: number;
  issuer?: string;
  account?: string;
};

function totpSummary(config: TotpConfigLike): string {
  return [
    config.issuer,
    config.algorithm,
    t('editor.unitDigits', { count: config.digits }),
    t('editor.unitSeconds', { count: config.period }),
  ]
    .filter(Boolean)
    .join(' · ');
}

function writeTotpDraft(draft: AccountDraft, config: TotpConfigLike): void {
  draft.totpSecret = config.secret;
  draft.totpAlgorithm = config.algorithm;
  draft.totpDigits = config.digits as TotpDigits;
  draft.totpPeriod = String(config.period);
  draft.totpIssuer = config.issuer ?? '';
  draft.totpAccount = config.account ?? '';
}

function setTotpNote(text: string, kind: 'hint' | 'success' | 'error' = 'hint'): void {
  const note = document.getElementById('totp-parse-note');
  if (!note) return;
  note.textContent = text;
  note.classList.toggle('success', kind === 'success');
  note.classList.toggle('error', kind === 'error');
}

async function decodeQrImageBlob(blob: Blob): Promise<string> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    throw new Error(t('errors.unsupportedImage'));
  }
  try {
    const maxSide = 1600;
    const longest = Math.max(bitmap.width, bitmap.height);
    const attempts: Array<{ width: number; height: number }> = [];
    if (longest > maxSide) {
      const scale = maxSide / longest;
      attempts.push({
        width: Math.max(1, Math.round(bitmap.width * scale)),
        height: Math.max(1, Math.round(bitmap.height * scale)),
      });
    }
    if (bitmap.width * bitmap.height <= 16_000_000) {
      const last = attempts[attempts.length - 1];
      if (!last || last.width !== bitmap.width || last.height !== bitmap.height) {
        attempts.push({ width: bitmap.width, height: bitmap.height });
      }
    }
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error(t('errors.canvasUnavailable'));
    for (const size of attempts) {
      canvas.width = size.width;
      canvas.height = size.height;
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, size.width, size.height);
      context.drawImage(bitmap, 0, 0, size.width, size.height);
      const image = context.getImageData(0, 0, size.width, size.height);
      const text = decodeQrImageData(image.data, image.width, image.height);
      if (text) return text;
    }
    throw new Error(t('errors.noQrInImage'));
  } finally {
    bitmap.close();
  }
}

function applyImportedTotp(
  editor: EditorState,
  config: TotpConfigLike,
  note: string,
  toastMessage: string,
): void {
  if (state.editor !== editor) return;
  if (!editor.draft.totpEnabled) {
    editor.draft.totpEnabled = true;
    markEditorDirty();
  }
  writeTotpDraft(editor.draft, config);
  markEditorDirty();
  renderEditor();
  setTotpNote(note, 'success');
  showToast(toastMessage, 'success');
}

async function importTotpFromQrFile(file: Blob): Promise<void> {
  const editor = state.editor;
  if (!editor) return;
  if (!editor.draft.totpEnabled) {
    editor.draft.totpEnabled = true;
    markEditorDirty();
    renderEditor();
  }
  setTotpNote(t('totp.readingImage'));
  try {
    const text = await decodeQrImageBlob(file);
    if (state.editor !== editor) return;
    const config = parseTotpValue(text);
    applyImportedTotp(
      editor,
      config,
      t('totp.parsedQr', { summary: totpSummary(config) }),
      t('totp.qrImported'),
    );
  } catch (error) {
    if (state.editor !== editor) return;
    setTotpNote(
      t('totp.qrFailed', { message: error instanceof Error ? error.message : t('errors.invalidImage') }),
      'error',
    );
  }
}

function parseTotpClipboardText(text: string): TotpConfigLike {
  const trimmed = text.trim();
  if (!trimmed) throw new Error(t('errors.clipboardTextEmpty'));
  const match = /otpauth:\/\/[^\s"'<>]+/i.exec(trimmed);
  if (!match) {
    // Avoid turning arbitrary clipboard prose into a raw Base32 secret.
    if (trimmed.replace(/\s+/g, '').length < 16) throw new Error(t('errors.clipboardBase32Min'));
    return parseTotpValue(trimmed);
  }
  const candidate = match[0].replace(/[),.;，。；）]+$/, '');
  return parseTotpValue(candidate);
}

function clipboardErrorMessage(error: unknown): string {
  if (error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError')) {
    return t('errors.clipboardPermission');
  }
  const detail = error instanceof Error && error.message
    ? t('errors.clipboardDetailSuffix', { message: error.message })
    : '';
  return t('errors.clipboardRead', { detail });
}

async function readTotpFromClipboard(): Promise<void> {
  const editor = state.editor;
  if (!editor) return;
  setTotpNote(t('totp.readingClipboard'));
  const showError = (message: string): void => {
    if (state.editor !== editor) return;
    if (editor.draft.totpEnabled) setTotpNote(t('editor.clipboardParseFailed', { reason: message }), 'error');
    showToast(message, 'error');
  };
  if (!navigator.clipboard) {
    showError(t('errors.clipboardUnsupported'));
    return;
  }
  let readError: unknown = null;
  let sawImage = false;
  let imageError: string | null = null;
  let sawText = false;
  let textError: string | null = null;

  const tryText = (text: string): TotpConfigLike | null => {
    if (!text.trim()) return null;
    sawText = true;
    try {
      return parseTotpClipboardText(text);
    } catch (error) {
      textError = error instanceof Error ? error.message : t('errors.invalidText');
      return null;
    }
  };
  const succeed = (config: TotpConfigLike): void => {
    applyImportedTotp(
      editor,
      config,
      t('totp.parsedClipboard', { summary: totpSummary(config) }),
      t('totp.clipboardImported'),
    );
  };

  if (typeof navigator.clipboard.read === 'function') {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imageType = item.types.find((type) => type.startsWith('image/'));
        if (imageType) {
          sawImage = true;
          try {
            const blob = await item.getType(imageType);
            const decoded = await decodeQrImageBlob(blob);
            const config = parseTotpValue(decoded);
            if (state.editor !== editor) return;
            succeed(config);
            return;
          } catch (error) {
            imageError = error instanceof Error ? error.message : t('errors.invalidImage');
          }
        }
        if (item.types.includes('text/plain')) {
          try {
            const blob = await item.getType('text/plain');
            const config = tryText(await blob.text());
            if (config) {
              if (state.editor !== editor) return;
              succeed(config);
              return;
            }
          } catch (error) {
            textError = error instanceof Error ? error.message : t('errors.invalidText');
          }
        }
      }
    } catch (error) {
      readError = error;
    }
  }
  if (typeof navigator.clipboard.readText === 'function') {
    try {
      const text = await navigator.clipboard.readText();
      const config = tryText(text);
      if (config) {
        if (state.editor !== editor) return;
        succeed(config);
        return;
      }
    } catch (error) {
      readError = readError ?? error;
    }
  }
  if (state.editor !== editor) return;
  if (readError && !sawImage && !sawText) {
    showError(clipboardErrorMessage(readError));
    return;
  }
  if (sawImage && !sawText) {
    const detail = imageError && imageError !== t('errors.noQrInImage')
      ? t('errors.clipboardDetailSuffix', { message: imageError })
      : '';
    showError(t('errors.clipboardImageNoQr') + detail);
    return;
  }
  if (sawText && !sawImage) {
    showError(t('errors.clipboardTextInvalid', { detail: textError ?? t('errors.needOtpAuthOrBase32') }));
    return;
  }
  if (sawImage && sawText) {
    showError(t('errors.clipboardContentInvalid'));
    return;
  }
  showError(t('errors.clipboardEmpty'));
}

function draftTotpConfig(draft: AccountDraft): TotpSecret {
  const normalized = normalizeTotpConfig({
    secret: draft.totpSecret.trim(),
    algorithm: draft.totpAlgorithm,
    digits: draft.totpDigits,
    period: Number(draft.totpPeriod),
  });
  const issuer = draft.totpIssuer.trim();
  const accountLabel = draft.totpAccount.trim();
  return {
    secret: normalized.secret,
    algorithm: normalized.algorithm,
    digits: normalized.digits,
    period: normalized.period,
    ...(issuer ? { issuer } : {}),
    ...(accountLabel ? { account: accountLabel } : {}),
  };
}

function formatTotpCode(code: string): string {
  const split = Math.ceil(code.length / 2);
  return code.slice(0, split) + ' ' + code.slice(split);
}

function stopTotpTicker(): void {
  if (totpTicker !== undefined) {
    window.clearInterval(totpTicker);
    totpTicker = undefined;
  }
}

async function copyTotpCode(totp: TotpSecret): Promise<boolean> {
  try {
    const snapshot = await generateTotpNow(totp);
    if (!navigator.clipboard?.writeText) throw new Error(t('errors.clipboardUnavailable'));
    await navigator.clipboard.writeText(snapshot.code);
    showToast(t('toast.copiedCode'), 'success');
    return true;
  } catch (error) {
    showToast(
      t('toast.copyFailed', { message: error instanceof Error ? error.message : t('errors.clipboardUnavailable') }),
      'error',
    );
    return false;
  }
}

function openTotpQrDialog(totp: TotpSecret, draft: AccountDraft): void {
  const fallback = draft.username.trim() || draft.title.trim();
  let matrix;
  try {
    matrix = encodeQr(toOtpAuthUri(totp, fallback));
  } catch (error) {
    showToast(
      t('toast.qrFailed', { message: error instanceof Error ? error.message : t('errors.dataTooLong') }),
      'error',
    );
    return;
  }
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const backdrop = h('div', { class: 'modal-backdrop' });
  const close = (): void => {
    document.removeEventListener('keydown', onKeyDown, true);
    backdrop.remove();
    if (previousFocus && previousFocus.isConnected) previousFocus.focus();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKeyDown, true);

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const border = 4;
  const extent = matrix.size + border * 2;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 ' + extent + ' ' + extent);
  svg.setAttribute('class', 'qr-svg');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', t('qr.aria'));
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.dataset.version = String(matrix.version);
  svg.dataset.modules = String(matrix.size);
  const background = document.createElementNS(SVG_NS, 'rect');
  background.setAttribute('width', String(extent));
  background.setAttribute('height', String(extent));
  background.setAttribute('fill', '#ffffff');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', qrDarkPath(matrix));
  path.setAttribute('transform', 'translate(' + border + ' ' + border + ')');
  path.setAttribute('fill', '#000000');
  svg.appendChild(background);
  svg.appendChild(path);

  const identity = [draft.title.trim() || t('common.untitledAccount'), draft.username.trim()].filter(Boolean).join(' · ');
  const modal = h(
    'div',
    { class: 'modal qr-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('qr.title') },
    h(
      'div',
      { class: 'qr-modal-head' },
      h('h2', { class: 'modal-title' }, t('qr.title')),
      h(
        'button',
        { type: 'button', class: 'icon-button', 'aria-label': t('qr.closeAria'), title: t('common.close'), onclick: close },
        icon('close', 16),
      ),
    ),
    h('p', { class: 'qr-identity' }, identity),
    h('div', { class: 'qr-sheet' }, svg),
    h('p', { class: 'qr-hint' }, t('qr.hint')),
    h('p', { class: 'qr-warning' }, t('qr.warning')),
    h(
      'div',
      { class: 'modal-actions qr-actions' },
      h('button', { type: 'button', class: 'btn btn-secondary', onclick: close }, t('qr.close')),
    ),
  );
  backdrop.appendChild(modal);
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });
  modalRootEl.appendChild(backdrop);
  modal.querySelector<HTMLButtonElement>('.qr-actions .btn')?.focus();
}

function startTotpTicker(): void {
  stopTotpTicker();
  const codeEl = document.getElementById('totp-code');
  const secondsEl = document.getElementById('totp-seconds');
  const fillEl = document.getElementById('totp-progress-fill');
  const liveEl = document.getElementById('totp-live');
  const copyButton = document.querySelector<HTMLButtonElement>('.totp-copy');
  const qrButton = document.querySelector<HTMLButtonElement>('.totp-qr-btn');
  if (!codeEl || !secondsEl || !fillEl || !liveEl || !copyButton || !qrButton) return;
  let lastKey = '';
  let lastCounter = -1;

  const markInvalid = (): void => {
    lastKey = '';
    lastCounter = -1;
    codeEl.textContent = t('editor.waitingTotp');
    secondsEl.textContent = '--';
    fillEl.style.width = '0%';
    liveEl.classList.add('invalid');
    liveEl.classList.remove('low');
    copyButton.disabled = true;
    qrButton.disabled = true;
  };

  const tick = async (): Promise<void> => {
    const editor = state.editor;
    if (!editor || document.getElementById('totp-code') !== codeEl) return;
    let config: TotpSecret;
    try {
      config = draftTotpConfig(editor.draft);
    } catch {
      markInvalid();
      return;
    }
    if (liveEl.classList.contains('invalid')) {
      liveEl.classList.remove('invalid');
      copyButton.disabled = false;
      qrButton.disabled = false;
    }
    const nowMs = Date.now();
    const epochSeconds = Math.floor(nowMs / 1000);
    const counter = Math.floor(epochSeconds / config.period);
    const key = JSON.stringify(config);
    if (key !== lastKey || counter !== lastCounter) {
      try {
        const snapshot = await generateTotpNow(config, nowMs);
        if (document.getElementById('totp-code') !== codeEl) return;
        lastKey = key;
        lastCounter = snapshot.counter;
        codeEl.textContent = formatTotpCode(snapshot.code);
      } catch {
        markInvalid();
        return;
      }
    }
    const elapsed = ((epochSeconds % config.period) + config.period) % config.period;
    const remaining = config.period - elapsed;
    secondsEl.textContent = remaining + 's';
    fillEl.style.width = ((remaining / config.period) * 100).toFixed(1) + '%';
    liveEl.classList.toggle('low', remaining <= 5);
  };

  void tick();
  totpTicker = window.setInterval(() => void tick(), 500);
}

function applyEditorShell(): void {
  const editing = Boolean(state.editor);
  appShell.classList.toggle('editing', editing);
  if (editing) setSidebarOpen(false);
}

function focusEditorTitle(): void {
  window.requestAnimationFrame(() => {
    const input = document.getElementById('field-title') as HTMLInputElement | null;
    if (input) input.focus();
  });
}

async function confirmDiscardIfDirty(): Promise<boolean> {
  if (!state.editor?.dirty) return true;
  return openDialog({
    title: t('dialog.discardTitle'),
    body: t('dialog.discardBody'),
    confirmLabel: t('dialog.discardConfirm'),
    cancelLabel: t('dialog.discardCancel'),
    danger: true,
  });
}

async function openEditorForAccount(accountId: string): Promise<void> {
  if (state.editor?.mode === 'edit' && state.editor.accountId === accountId) return;
  if (!(await confirmDiscardIfDirty())) return;
  const account = state.vault.accounts.find((entry) => entry.id === accountId);
  if (!account) return;
  closeExportMenu();
  state.editor = {
    mode: 'edit',
    accountId: account.id,
    draft: draftFromAccount(account),
    dirty: false,
    error: null,
    showPassword: false,
  };
  applyEditorShell();
  renderEditor();
  editorRegionEl.scrollTop = 0;
  focusEditorTitle();
}

async function openNewEditor(): Promise<void> {
  if (!(await confirmDiscardIfDirty())) return;
  closeExportMenu();
  state.editor = {
    mode: 'create',
    accountId: null,
    draft: defaultDraft(),
    dirty: false,
    error: null,
    showPassword: false,
  };
  applyEditorShell();
  renderEditor();
  editorRegionEl.scrollTop = 0;
  focusEditorTitle();
}

function closeEditorNow(): void {
  state.editor = null;
  applyEditorShell();
  renderEditor();
}

async function attemptCloseEditor(): Promise<void> {
  if (!state.editor) return;
  if (!(await confirmDiscardIfDirty())) return;
  closeEditorNow();
}

async function saveEditor(): Promise<void> {
  const editor = state.editor;
  if (!editor || saveInFlight) return;
  const id = editor.mode === 'edit' && editor.accountId ? editor.accountId : 'acct-' + globalThis.crypto.randomUUID();
  const candidate = candidateFromDraft(editor.draft, id);
  const accounts = editor.mode === 'edit'
    ? state.vault.accounts.map((account) => (account.id === id ? candidate : account))
    : [...state.vault.accounts, candidate];
  let nextVault: Vault;
  try {
    nextVault = validateVault({ schemaVersion: 3, accounts });
  } catch (error) {
    editor.error = friendlySaveError(error);
    renderEditor();
    editorRegionEl.scrollTop = 0;
    return;
  }
  saveInFlight = true;
  try {
    await writeStoredVault(nextVault);
  } catch (error) {
    saveInFlight = false;
    if (state.editor === editor) {
      editor.error = {
        key: 'errors.saveFailedDetail',
        vars: { detail: error instanceof Error ? error.message : t('errors.cannotWriteVault') },
      };
      renderEditor();
      editorRegionEl.scrollTop = 0;
    }
    showToast(t('toast.saveFailed'), 'error');
    return;
  }
  saveInFlight = false;
  state.vault = nextVault;
  const wasCreate = editor.mode === 'create';
  closeEditorNow();
  normalizeFilter();
  renderSidebar();
  updateHeader();
  renderList();
  showToast(
    wasCreate ? t('toast.created', { title: candidate.title.trim() }) : t('toast.saved'),
    'success',
  );
}

async function clearVault(): Promise<void> {
  if (saveInFlight) return;
  const count = state.vault.accounts.length;
  if (count === 0) return;
  const first = await openDialog({
    title: t('dialog.clearTitle'),
    body: plural('dialog.clearBody.one', 'dialog.clearBody.many', count, { count }),
    confirmLabel: t('dialog.clearContinue'),
    cancelLabel: t('common.cancel'),
    danger: true,
  });
  if (!first) return;
  const second = await openDialog({
    title: t('dialog.clearSecondTitle'),
    body: t('dialog.clearSecondBody'),
    confirmLabel: t('dialog.clearConfirm'),
    cancelLabel: t('common.cancel'),
    danger: true,
  });
  if (!second) return;
  try {
    await clearStoredVault();
  } catch (error) {
    showToast(t('toast.clearFailed', { message: error instanceof Error ? error.message : t('errors.cannotClearVault') }), 'error');
    return;
  }
  state.vault = createEmptyVault();
  state.view = 'accounts';
  state.filter = { type: 'all' };
  state.codePreset = 'all';
  resetCodeTraitFilters();
  codeSnapshots.clear();
  state.query = '';
  searchInputEl.value = '';
  selectedAccountIds.clear();
  state.editor = null;
  closeExportMenu();
  setSidebarOpen(false);
  applyEditorShell();
  renderEditor();
  renderSidebar();
  updateHeader();
  renderList('top');
  showToast(t('toast.cleared'), 'success');
}

async function deleteAccountById(accountId: string): Promise<void> {
  if (saveInFlight) return;
  const account = state.vault.accounts.find((entry) => entry.id === accountId);
  if (!account) return;
  const confirmed = await openDialog({
    title: t('dialog.deleteTitle'),
    body: t('dialog.deleteBody', { title: account.title }),
    confirmLabel: t('dialog.deleteConfirm'),
    cancelLabel: t('common.cancel'),
    danger: true,
  });
  if (!confirmed) return;
  let nextVault: Vault;
  try {
    nextVault = validateVault({ schemaVersion: 3, accounts: state.vault.accounts.filter((entry) => entry.id !== account.id) });
  } catch (error) {
    showToast(editorErrorText(friendlySaveError(error)), 'error');
    return;
  }
  try {
    await writeStoredVault(nextVault);
  } catch (error) {
    showToast(t('toast.deleteFailed', { message: error instanceof Error ? error.message : t('errors.cannotWriteVault') }), 'error');
    return;
  }
  state.vault = nextVault;
  selectedAccountIds.delete(account.id);
  if (state.editor && state.editor.accountId === account.id) closeEditorNow();
  normalizeFilter();
  renderSidebar();
  updateHeader();
  renderList();
  showToast(t('toast.deleted', { title: account.title }), 'success');
}

async function deleteCurrentAccount(): Promise<void> {
  const editor = state.editor;
  if (!editor || editor.mode !== 'edit' || !editor.accountId) return;
  await deleteAccountById(editor.accountId);
}

function exportVaultWithFormat(formatId: string): void {
  closeExportMenu();
  try {
    const format = getExportFormat(formatId);
    if (!format) throw new Error(t('errors.unknownExport'));
    const content = format.serialize(state.vault);
    const mime = format.exportExtension === 'json' ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8';
    downloadFile(format.exportFileBase + '-' + exportStamp(new Date()) + '.' + format.exportExtension, content, mime);
    showToast(t('toast.exported', { name: format.displayName }), 'success');
  } catch (error) {
    showToast(
      t('toast.exportFailed', { message: error instanceof Error ? error.message : t('common.unknownError') }),
      'error',
    );
  }
}

function summarizeTitles(titles: string[]): string {
  const shown = titles.slice(0, 5).join(t('list.separator'));
  return titles.length > 5 ? t('import.titlesMore', { shown, total: titles.length }) : shown;
}

function openImportModal(): void {
  closeExportMenu();
  if (state.editor) {
    showToast(t('toast.closeEditorFirst'), 'error');
    return;
  }
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const backdrop = h('div', { class: 'modal-backdrop' });
  const close = (): void => {
    document.removeEventListener('keydown', onKeyDown, true);
    backdrop.remove();
    if (previousFocus && previousFocus.isConnected) previousFocus.focus();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKeyDown, true);

  let fileText: string | null = null;
  let fileName = '';
  let providerChoice: ProviderId | 'auto' = 'auto';
  let preview: ImportPreview | null = null;

  const providerSelect = h('select', {
    class: 'select import-provider',
    id: 'import-provider',
    'aria-label': t('import.providerAria'),
  }) as HTMLSelectElement;
  providerSelect.appendChild(h('option', { value: 'auto' }, t('import.providerAuto')));
  for (const provider of PROVIDERS) {
    providerSelect.appendChild(h('option', { value: provider.id }, provider.displayName));
  }
  const fileInput = h('input', {
    type: 'file',
    id: 'import-file',
    class: 'hidden',
    accept: '.csv,.json,text/csv,application/json',
  }) as HTMLInputElement;
  const fileNameEl = h('span', { class: 'import-file-name', id: 'import-file-name' }, t('import.noFile'));
  const pickButton = h(
    'button',
    { type: 'button', class: 'btn btn-secondary', onclick: () => fileInput.click() },
    icon('upload', 14),
    t('import.chooseFile'),
  );
  const previewEl = h('div', { class: 'import-preview', id: 'import-preview' });
  const confirmButton = h(
    'button',
    { type: 'button', class: 'btn btn-primary import-confirm', id: 'import-confirm', disabled: true },
    icon('check', 14),
    t('import.confirm'),
  ) as HTMLButtonElement;

  const renderPreview = (message?: string, isError = false): void => {
    clear(previewEl);
    if (message) {
      previewEl.appendChild(h('p', { class: 'import-message' + (isError ? ' error' : '') }, message));
      confirmButton.disabled = true;
      return;
    }
    if (!preview) {
      previewEl.appendChild(h('p', { class: 'import-message' }, t('import.previewPlaceholder')));
      confirmButton.disabled = true;
      return;
    }
    previewEl.appendChild(h('p', { class: 'import-detected' }, preview.providerName + ' · ' + preview.fileName));
    previewEl.appendChild(
      h(
        'div',
        { class: 'import-stats' },
        h('span', { class: 'import-stat stat-added' }, t('import.statAdded', { count: preview.added })),
        h('span', { class: 'import-stat stat-updated' }, t('import.statUpdated', { count: preview.updated })),
        h('span', { class: 'import-stat' }, t('import.statUnchanged', { count: preview.unchanged })),
        h('span', { class: 'import-stat' }, t('import.statSkipped', { count: preview.skipped })),
      ),
    );
    if (preview.addedTitles.length > 0) {
      previewEl.appendChild(
        h('p', { class: 'import-titles' }, t('import.addedTitles', { titles: summarizeTitles(preview.addedTitles) })),
      );
    }
    if (preview.updatedTitles.length > 0) {
      previewEl.appendChild(
        h('p', { class: 'import-titles' }, t('import.updatedTitles', { titles: summarizeTitles(preview.updatedTitles) })),
      );
    }
    if (preview.issues.length > 0) {
      const list = h('ul', { class: 'import-issues' });
      const shown = preview.issues.slice(0, 20);
      for (const entry of shown) {
        const where =
          entry.row !== undefined
            ? t('import.rowPrefix', { row: entry.row })
            : entry.line !== undefined
              ? t('import.linePrefix', { line: entry.line })
              : '';
        list.appendChild(h('li', { class: 'import-issue import-issue-' + entry.level }, where + entry.message));
      }
      previewEl.appendChild(list);
      if (preview.issues.length > shown.length) {
        previewEl.appendChild(
          h(
            'p',
            { class: 'import-titles' },
            plural('import.moreIssues.one', 'import.moreIssues.many', preview.issues.length - shown.length, {
              count: preview.issues.length - shown.length,
            }),
          ),
        );
      }
    }
    if (!preview.canCommit && preview.blockReason) {
      previewEl.appendChild(h('p', { class: 'import-blocked' }, preview.blockReason));
    }
    confirmButton.disabled = !preview.canCommit;
  };

  const recomputePreview = (): void => {
    preview = null;
    if (fileText === null) {
      renderPreview();
      return;
    }
    let provider: VaultProvider | null = null;
    if (providerChoice === 'auto') {
      const detected = autoDetectProvider(fileText);
      if (!detected) {
        renderPreview(t('import.detectFailed'), true);
        return;
      }
      provider = detected.provider;
    } else {
      provider = PROVIDERS.find((entry) => entry.id === providerChoice) ?? null;
    }
    if (!provider) {
      renderPreview(t('import.unknownFormat'), true);
      return;
    }
    try {
      preview = buildImportPreview({ text: fileText, fileName, provider, existingVault: state.vault });
    } catch (error) {
      renderPreview(
        t('import.parseFailed', { message: error instanceof Error ? error.message : t('common.unknownError') }),
        true,
      );
      return;
    }
    renderPreview();
  };

  providerSelect.addEventListener('change', () => {
    providerChoice = providerSelect.value as ProviderId | 'auto';
    recomputePreview();
  });
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    fileName = file.name;
    fileNameEl.textContent = file.name;
    fileText = null;
    preview = null;
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      renderPreview(t('import.tooLarge'), true);
      return;
    }
    renderPreview(t('import.reading'));
    void file.text().then(
      (text) => {
        fileText = text;
        recomputePreview();
      },
      (error: unknown) => {
        fileText = null;
        renderPreview(
          t('import.readFailed', { message: error instanceof Error ? error.message : t('common.unknownError') }),
          true,
        );
      },
    );
  });
  confirmButton.addEventListener('click', () => {
    if (!preview?.canCommit || !preview.nextVault || confirmButton.disabled) return;
    const nextVault = preview.nextVault;
    const summary = t('toast.imported', { added: preview.added, updated: preview.updated });
    confirmButton.disabled = true;
    void writeStoredVault(nextVault).then(
      () => {
        state.vault = nextVault;
        selectedAccountIds.clear();
        close();
        normalizeFilter();
        renderSidebar();
        updateHeader();
        renderList();
        showToast(summary, 'success');
      },
      (error: unknown) => {
        renderPreview(
          t('import.writeFailed', { message: error instanceof Error ? error.message : t('common.unknownError') }),
          true,
        );
      },
    );
  });

  const modal = h(
    'div',
    { class: 'modal import-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('import.aria') },
    h(
      'div',
      { class: 'import-head' },
      h('h2', { class: 'modal-title' }, t('import.title')),
      h(
        'button',
        { type: 'button', class: 'icon-button', 'aria-label': t('import.closeAria'), title: t('common.close'), onclick: close },
        icon('close', 16),
      ),
    ),
    h('p', { class: 'import-desc' }, t('import.desc')),
    h('div', { class: 'import-controls' }, providerSelect, pickButton, fileNameEl, fileInput),
    previewEl,
    h(
      'div',
      { class: 'import-actions' },
      h('button', { type: 'button', class: 'btn btn-secondary', onclick: close }, t('common.cancel')),
      confirmButton,
    ),
  );
  renderPreview();
  backdrop.appendChild(modal);
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });
  modalRootEl.appendChild(backdrop);
  providerSelect.focus();
}

function buildShell(): void {
  root = document.getElementById('app') as HTMLElement;
  clear(root);
  state.exportMenuOpen = false;
  appShell = h('div', { class: 'manager', id: 'manager' });

  const sidebarBackdrop = h('div', { class: 'sidebar-backdrop', onclick: () => setSidebarOpen(false) });
  sidebarEl = h('aside', { class: 'sidebar', id: 'sidebar', 'aria-label': t('sidebar.navAria') });
  menuButtonEl = h(
    'button',
    {
      type: 'button',
      class: 'icon-button menu-button',
      title: t('header.menuOpen'),
      'aria-label': t('header.menuOpen'),
      'aria-expanded': 'false',
      onclick: () => setSidebarOpen(!state.sidebarOpen),
    },
    icon('menu', 20),
  ) as HTMLButtonElement;
  titleEl = h('h1', { id: 'view-title' }, t('sidebar.allAccounts'));
  subtitleEl = h('p', { id: 'view-subtitle' }, '');
  const headerActions = h('div', { class: 'header-actions' });
  const importButton = h(
    'button',
    { type: 'button', class: 'btn btn-secondary import-button', onclick: openImportModal },
    icon('upload', 15),
    t('header.import'),
  );
  exportWrapEl = h('div', { class: 'menu-wrap' });
  const exportButton = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-secondary btn-export',
      'aria-haspopup': 'menu',
      'aria-expanded': 'false',
      onclick: (event: Event) => {
        event.stopPropagation();
        toggleExportMenu();
      },
    },
    icon('download', 15),
    t('header.export'),
    icon('chevronDown', 13),
  );
  exportMenuEl = h(
    'div',
    { class: 'export-menu', role: 'menu', 'aria-label': t('header.exportMenuAria') },
    ...EXPORT_FORMATS.map((format) =>
      h(
        'button',
        {
          type: 'button',
          class: 'export-item',
          role: 'menuitem',
          dataset: { exportProvider: format.id },
          onclick: () => exportVaultWithFormat(format.id),
        },
        h('span', { class: 'export-item-icon' }, icon(format.id === 'crypt' ? 'key' : 'download', 16)),
        h(
          'span',
          { class: 'export-item-text' },
          h('span', { class: 'export-item-title' }, format.displayName),
          h('span', { class: 'export-item-desc' }, format.description),
        ),
      ),
    ),
    h('div', { class: 'export-menu-note' }, t('header.exportPlaintextNote')),
  );
  exportWrapEl.appendChild(exportButton);
  exportWrapEl.appendChild(exportMenuEl);
  const addButton = h(
    'button',
    { type: 'button', class: 'btn btn-primary add-account-button', onclick: () => void openNewEditor() },
    icon('plus', 16),
    t('header.add'),
  );
  append(headerActions, [importButton, exportWrapEl, addButton]);

  const contentHeader = h(
    'header',
    { class: 'content-header' },
    h('div', { class: 'title-block' }, h('div', { class: 'title-line' }, menuButtonEl, titleEl), subtitleEl),
    headerActions,
  );

  searchInputEl = h('input', {
    id: 'search-input',
    class: 'input search-input',
    type: 'text',
    value: state.query,
    placeholder: t(state.view === 'codes' ? 'search.placeholderCodes' : 'search.placeholder'),
    autocomplete: 'off',
    spellcheck: 'false',
    'aria-label': t(state.view === 'codes' ? 'search.ariaCodes' : 'search.aria'),
  }) as HTMLInputElement;
  searchClearEl = h(
    'button',
    { type: 'button', class: 'search-clear hidden', title: t('search.clear'), 'aria-label': t('search.clear') },
    icon('close', 15),
  ) as HTMLButtonElement;
  searchInputEl.addEventListener('input', () => {
    state.query = searchInputEl.value;
    selectedAccountIds.clear();
    searchClearEl.classList.toggle('hidden', state.query === '');
    updateHeader();
    renderList('top');
  });
  searchClearEl.addEventListener('click', () => {
    state.query = '';
    searchInputEl.value = '';
    selectedAccountIds.clear();
    searchClearEl.classList.add('hidden');
    updateHeader();
    renderList('top');
    searchInputEl.focus();
  });
  resultCountEl = h('span', { class: 'result-count', id: 'result-count' }, '');
  selectAllCheckboxEl = h('input', {
    type: 'checkbox',
    id: 'select-all',
    onchange: (event: Event) => selectAllVisible((event.target as HTMLInputElement).checked),
  }) as HTMLInputElement;
  selectAllWrapEl = h(
    'label',
    { class: 'select-all', for: 'select-all', title: t('selectAll.title') },
    selectAllCheckboxEl,
    t('selectAll.label'),
  );
  const toolbar = h(
    'div',
    { class: 'toolbar' },
    h('div', { class: 'search-wrap' }, icon('search', 16), searchInputEl, searchClearEl),
    resultCountEl,
    selectAllWrapEl,
  );
  bulkCountEl = h('span', { class: 'bulk-count', id: 'bulk-count' }, plural('bulk.selected.one', 'bulk.selected.many', 0));
  bulkDeleteButton = h(
    'button',
    { type: 'button', class: 'btn btn-ghost-danger btn-sm bulk-delete', onclick: () => void bulkDeleteSelected() },
    icon('trash', 12),
    t('bulk.delete'),
  ) as HTMLButtonElement;
  bulkBarEl = h(
    'div',
    { class: 'bulk-bar hidden', id: 'bulk-bar', role: 'region', 'aria-label': t('bulk.aria') },
    bulkCountEl,
    h('button', { type: 'button', class: 'btn btn-ghost btn-sm bulk-clear', onclick: clearSelection }, t('bulk.clear')),
    bulkDeleteButton,
  );
  codeFilterBarEl = h('div', { class: 'code-filters hidden', id: 'code-filters' });
  accountListEl = h('div', { class: 'account-list', id: 'account-list' });
  listScrollEl = h('main', { class: 'list-scroll', id: 'list-scroll' }, accountListEl);
  let scrollSaveQueued = false;
  listScrollEl.addEventListener('scroll', () => {
    if (scrollSaveQueued) return;
    scrollSaveQueued = true;
    window.requestAnimationFrame(() => {
      scrollSaveQueued = false;
      try {
        window.sessionStorage.setItem(SCROLL_STORAGE_KEY, String(listScrollEl.scrollTop));
      } catch {
        // sessionStorage unavailable: scroll persistence is optional.
      }
    });
  });
  const mainColumn = h('div', { class: 'main-column' }, h('div', { class: 'main-top' }, contentHeader, toolbar, codeFilterBarEl, bulkBarEl), listScrollEl);

  editorRegionEl = h('aside', { class: 'editor-region', id: 'editor-region', 'aria-label': t('editor.regionAria') });
  const editorBackdrop = h('div', { class: 'editor-backdrop', onclick: () => void attemptCloseEditor() });

  append(appShell, [sidebarBackdrop, sidebarEl, mainColumn, editorBackdrop, editorRegionEl]);
  modalRootEl = h('div', { id: 'modal-root' });
  toastRootEl = h('div', { class: 'toast-root', id: 'toast-root' });
  append(root, [appShell, modalRootEl, toastRootEl]);
}

function installGlobalListeners(): void {
  document.addEventListener('paste', (event) => {
    if (!state.editor || modalRootEl.childElementCount > 0) return;
    const items = event.clipboardData?.items;
    if (!items) return;
    let imageFile: File | null = null;
    for (const item of Array.from(items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        imageFile = item.getAsFile();
        if (imageFile) break;
      }
    }
    if (!imageFile) return;
    event.preventDefault();
    void importTotpFromQrFile(imageFile);
  });

  document.addEventListener('click', (event) => {
    if (!state.exportMenuOpen) return;
    const target = event.target instanceof Node ? event.target : null;
    if (!target || !exportWrapEl.contains(target)) closeExportMenu();
  });
  document.addEventListener('keydown', (event) => {
    if (modalRootEl.childElementCount > 0) return;
    if (event.key === 'Escape') {
      if (state.exportMenuOpen) {
        closeExportMenu();
        return;
      }
      if (state.sidebarOpen) {
        setSidebarOpen(false);
        return;
      }
      if (state.editor) void attemptCloseEditor();
    }
  });
  window.addEventListener('resize', () => {
    if (window.innerWidth > 860 && state.sidebarOpen) setSidebarOpen(false);
  });
}

function applyLocale(locale: 'zh' | 'en'): void {
  setLocale(locale);
  document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
  document.title = t('app.title');
}

function rerenderForLanguage(): void {
  const listScroll = listScrollEl?.scrollTop ?? 0;
  const sidebarScroll = sidebarNavEl?.scrollTop ?? 0;
  const editorScroll = editorRegionEl?.scrollTop ?? 0;
  const focusedPreference =
    document.activeElement instanceof HTMLElement && document.activeElement.classList.contains('language-segment')
      ? document.activeElement.dataset.localePreference ?? null
      : null;
  stopTotpTicker();
  stopCodesTicker();
  if (toastTimer !== undefined) {
    window.clearTimeout(toastTimer);
    toastTimer = undefined;
  }
  buildShell();
  if (state.sidebarOpen) setSidebarOpen(true);
  renderSidebar();
  if (sidebarNavEl) sidebarNavEl.scrollTop = sidebarScroll;
  updateHeader();
  renderList('top');
  listScrollEl.scrollTop = listScroll;
  renderEditor();
  editorRegionEl.scrollTop = editorScroll;
  if (focusedPreference) {
    window.requestAnimationFrame(() => {
      const selector = '.language-segment[data-locale-preference="' + focusedPreference + '"]';
      document.querySelector<HTMLButtonElement>(selector)?.focus();
    });
  }
}

async function changeLocalePreference(preference: LocalePreference): Promise<void> {
  if (preference === localePreference) return;
  localePreference = preference;
  applyLocale(resolveLocale(preference, detectBrowserLanguage()));
  rerenderForLanguage();
  try {
    await writeStoredLocalePreference(preference);
  } catch (error) {
    showToast(
      t('toast.localeSaveFailed', { message: error instanceof Error ? error.message : t('common.unknownError') }),
      'error',
    );
  }
}

async function init(): Promise<void> {
  root = document.getElementById('app') as HTMLElement;
  let storedPreference: LocalePreference = 'auto';
  try {
    storedPreference = await readStoredLocalePreference();
  } catch {
    storedPreference = 'auto';
  }
  localePreference = storedPreference;
  applyLocale(resolveLocale(localePreference, detectBrowserLanguage()));
  buildShell();
  installGlobalListeners();
  try {
    if (window.sessionStorage.getItem(URL_EDITOR_MODE_KEY) === 'multiline') urlEditorMode = 'multiline';
  } catch {
    // Ignore unavailable sessionStorage.
  }
  let loadError: unknown = null;
  try {
    state.vault = await readStoredVault();
  } catch (error) {
    loadError = error;
    state.vault = createEmptyVault();
  }
  renderSidebar();
  updateHeader();
  renderList();
  renderEditor();
  try {
    const savedScroll = Number(window.sessionStorage.getItem(SCROLL_STORAGE_KEY));
    if (Number.isFinite(savedScroll) && savedScroll > 0) listScrollEl.scrollTop = savedScroll;
    const savedSidebarScroll = Number(window.sessionStorage.getItem(SIDEBAR_SCROLL_STORAGE_KEY));
    if (Number.isFinite(savedSidebarScroll) && savedSidebarScroll > 0 && sidebarNavEl) sidebarNavEl.scrollTop = savedSidebarScroll;
  } catch {
    // Ignore unavailable sessionStorage.
  }
  if (loadError) {
    showToast(
      t('toast.loadFailed', { message: loadError instanceof Error ? loadError.message : t('common.unknownError') }),
      'error',
    );
  }
}

void init();
