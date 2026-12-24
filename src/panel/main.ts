import {
  accountHosts,
  createEmptyVault,
  groupAccountsBySite,
  primarySiteKey,
  SchemaError,
  UNGROUPED_LABEL,
  validateVault,
} from '../core/schema';
import type { Account, TotpSecret, Vault } from '../core/schema';
import { generateTotpNow, normalizeTotpConfig, parseOtpAuthUri, parseTotpValue, toOtpAuthUri } from '../core/totp';
import { buildImportPreview } from '../core/import/planner';
import type { ImportPreview } from '../core/import/planner';
import { EXPORT_FORMATS, PROVIDERS, autoDetectProvider, getExportFormat } from '../core/providers';
import type { ProviderId, VaultProvider } from '../core/providers';
import { clearStoredVault, readStoredVault, writeStoredVault } from '../core/storage/idb';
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

interface EditorState {
  mode: 'create' | 'edit';
  accountId: string | null;
  draft: AccountDraft;
  dirty: boolean;
  error: string | null;
  showPassword: boolean;
}

interface AppState {
  vault: Vault;
  filter: Filter;
  query: string;
  editor: EditorState | null;
  sidebarOpen: boolean;
  exportMenuOpen: boolean;
}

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
let editorRegionEl: HTMLElement;
let exportWrapEl: HTMLElement;
let exportMenuEl: HTMLElement;
let modalRootEl: HTMLElement;
let toastRootEl: HTMLElement;
let toastTimer: number | undefined;
let totpTicker: number | undefined;

const MAX_IMPORT_FILE_BYTES = 20 * 1024 * 1024;
const SCROLL_STORAGE_KEY = 'crypt.panel.scrollTop';
const SIDEBAR_SCROLL_STORAGE_KEY = 'crypt.panel.sidebarScrollTop';
const URL_EDITOR_MODE_KEY = 'crypt.panel.urlEditorMode';
let urlEditorMode: 'list' | 'multiline' = 'list';
let saveInFlight = false;
let visibleAccountIds: string[] = [];
const selectedAccountIds = new Set<string>();

const state: AppState = {
  vault: createEmptyVault(),
  filter: { type: 'all' },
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

function friendlySaveError(error: unknown): string {
  const message = error instanceof SchemaError ? error.message : '保存失败，请检查输入。';
  if (message.includes('.title')) return '请填写账号标题。';
  if (message.includes('.urls') && message.includes('duplicate entry')) return 'URL 列表里有重复地址，请合并后再保存。';
  if (message.includes('.totp')) {
    const detail = message.split(': ').slice(1).join(': ') || message;
    return 'TOTP 配置有误：' + detail.replace('secret: expected a non-empty string', 'secret 不能为空');
  }
  const detail = message.split(': ').slice(1).join(': ');
  return '保存失败：' + (detail || message);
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
      : h('button', { type: 'button', class: 'btn btn-secondary', onclick: () => close(false) }, options.cancelLabel ?? '取消');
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
  state.filter = filter;
  selectedAccountIds.clear();
  setSidebarOpen(false);
  closeExportMenu();
  renderSidebar();
  updateHeader();
  renderList('top');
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
  const scoped = getScopedAccounts();
  const visible = applySearch(scoped);
  let title = '所有账号';
  let subtitle = accounts.length + ' 个账号 · ' + groupAccountsBySite(accounts).length + ' 个分组';
  if (state.filter.type === 'site') {
    title = state.filter.domain ?? UNGROUPED_LABEL;
    subtitle = scoped.length + ' 个账号';
  } else if (state.filter.type === 'tag') {
    title = '#' + state.filter.tag;
    subtitle = '标签 · ' + scoped.length + ' 个账号';
  }
  titleEl.textContent = title;
  subtitleEl.textContent = subtitle;
  resultCountEl.textContent = state.query.trim() !== '' ? '显示 ' + visible.length + ' / ' + scoped.length + ' 个账号' : scoped.length + ' 个账号';
  searchClearEl.classList.toggle('hidden', state.query === '');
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
      h('div', { class: 'brand-text' }, h('div', { class: 'brand-name' }, 'Crypt'), h('div', { class: 'brand-sub' }, '管理面板')),
    ),
  );

  const nav = h('nav', { class: 'sidebar-nav', 'aria-label': '保险库导航' });
  const allItem = h(
    'button',
    {
      type: 'button',
      class: 'nav-item' + (state.filter.type === 'all' ? ' active' : ''),
      dataset: { filterType: 'all', filterValue: 'all' },
      onclick: () => setFilter({ type: 'all' }),
    },
    h('span', { class: 'nav-icon' }, icon('key', 16)),
    h('span', { class: 'nav-label' }, '所有账号'),
    h('span', { class: 'nav-count' }, String(accounts.length)),
  );
  nav.appendChild(allItem);

  nav.appendChild(h('div', { class: 'nav-heading' }, '站点'));
  if (groups.length === 0) nav.appendChild(h('div', { class: 'nav-empty' }, '暂无站点'));
  for (const group of groups) {
    const domain = group.domain;
    const active = state.filter.type === 'site' && state.filter.domain === domain;
    nav.appendChild(
      h(
        'button',
        {
          type: 'button',
          class: 'nav-item nav-sub' + (active ? ' active' : ''),
          dataset: { filterType: 'site', filterValue: domain ?? '__ungrouped__' },
          title: group.label,
          onclick: () => setFilter({ type: 'site', domain }),
        },
        h('span', { class: 'nav-icon' }, icon('globe', 14)),
        h('span', { class: 'nav-label' }, group.label),
        h('span', { class: 'nav-count' }, String(group.accounts.length)),
      ),
    );
  }

  nav.appendChild(h('div', { class: 'nav-heading' }, '标签'));
  if (tags.length === 0) nav.appendChild(h('div', { class: 'nav-empty' }, '暂无标签'));
  for (const entry of tags) {
    const active = state.filter.type === 'tag' && state.filter.tag === entry.tag;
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

  sidebarEl.appendChild(
    h(
      'div',
      { class: 'sidebar-footer' },
      h('p', { class: 'sidebar-note' }, '数据以明文保存在本地 IndexedDB，不联网；请妥善保管导出的明文文件。'),
      h(
        'button',
        {
          type: 'button',
          class: 'sidebar-clear',
          title: '删除本地保险库中的全部账号（需两次确认）',
          disabled: state.vault.accounts.length === 0,
          onclick: () => void clearVault(),
        },
        icon('trash', 12),
        '清空保险库',
      ),
    ),
  );
}

function buildHostChips(account: Account): HTMLElement {
  const hosts = accountHosts(account);
  const wrap = h('div', { class: 'host-chips', title: account.urls.length > 0 ? account.urls.join('\n') : '无 URL' });
  if (hosts.length === 0) {
    wrap.appendChild(h('span', { class: 'muted' }, '无 URL'));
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
    'aria-label': '编辑账号 ' + account.title,
  });
  const checkbox = h('input', {
    type: 'checkbox',
    class: 'row-check',
    checked: selected,
    'aria-label': '选择账号 ' + account.title,
    onchange: (event: Event) => {
      setAccountSelected(account.id, (event.target as HTMLInputElement).checked);
    },
  });
  const selectCell = h(
    'label',
    { class: 'row-select', title: '选择账号', onclick: (event: Event) => event.stopPropagation() },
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
    { class: 'row-cell row-username', title: account.username || '（空）' },
    h('span', { class: 'cell-label' }, '用户名'),
    h('span', { class: 'cell-value' + (account.username ? '' : ' muted') }, account.username || '（空）'),
  );

  const hostsCell = h(
    'div',
    { class: 'row-cell row-hosts' },
    h('span', { class: 'cell-label' }, '站点'),
    buildHostChips(account),
  );

  const editButton = h(
    'button',
    {
      type: 'button',
      class: 'icon-button row-edit',
      title: '编辑账号',
      'aria-label': '编辑 ' + account.title,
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
      title: '删除账号',
      'aria-label': '删除 ' + account.title,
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
    account.totp ? h('span', { class: 'pill pill-totp', title: '包含 TOTP 验证码配置' }, 'TOTP') : null,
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
  const count = selectedAccountIds.size;
  bulkBarEl.classList.toggle('hidden', count === 0);
  bulkCountEl.textContent = '已选 ' + count + ' 个账号';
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
    title: '删除所选账号？',
    body: '将删除选中的 ' + ids.length + ' 个账号，此操作不可撤销。',
    confirmLabel: '删除 ' + ids.length + ' 个账号',
    cancelLabel: '取消',
    danger: true,
  });
  if (!confirmed) return;
  let nextVault: Vault;
  try {
    nextVault = validateVault({ schemaVersion: 3, accounts: state.vault.accounts.filter((account) => !idSet.has(account.id)) });
  } catch (error) {
    showToast(friendlySaveError(error), 'error');
    return;
  }
  try {
    await writeStoredVault(nextVault);
  } catch (error) {
    showToast('删除失败：' + (error instanceof Error ? error.message : '无法写入本地保险库'), 'error');
    return;
  }
  state.vault = nextVault;
  if (state.editor?.accountId && idSet.has(state.editor.accountId)) closeEditorNow();
  for (const id of ids) selectedAccountIds.delete(id);
  normalizeFilter();
  renderSidebar();
  updateHeader();
  renderList();
  showToast('已删除 ' + ids.length + ' 个账号', 'success');
}

function renderList(scrollBehavior: 'preserve' | 'top' = 'preserve'): void {
  const previousScroll = scrollBehavior === 'preserve' ? listScrollEl.scrollTop : 0;
  clear(accountListEl);
  const scoped = getScopedAccounts();
  const visible = applySearch(scoped);
  const accounts = state.vault.accounts;
  visibleAccountIds = visible.map((account) => account.id);
  const visibleSet = new Set(visibleAccountIds);
  for (const selectedId of [...selectedAccountIds]) {
    if (!visibleSet.has(selectedId)) selectedAccountIds.delete(selectedId);
  }

  if (visible.length === 0) {
    let title = '这里还没有账号';
    let text = '点击右上角“新增账号”开始整理你的登录信息。';
    let actionLabel = '新增账号';
    let action: () => void = () => void openNewEditor();
    if (accounts.length === 0) {
      title = '保险库为空';
      text = '从 Crypt 备份、Apple Passwords 或 Chrome / Edge 导入，或手动新增账号。';
    } else if (state.query.trim() !== '') {
      title = '没有匹配的账号';
      text = '没有找到与“' + state.query.trim() + '”匹配的账号，可尝试更换关键词或清除搜索。';
      actionLabel = '清除搜索';
      action = () => {
        state.query = '';
        searchInputEl.value = '';
        selectedAccountIds.clear();
        updateHeader();
        renderList('top');
        searchInputEl.focus();
      };
    } else {
      actionLabel = '查看所有账号';
      action = () => setFilter({ type: 'all' });
    }
    const actions = h('div', { class: 'empty-actions' });
    if (accounts.length === 0) {
      actions.appendChild(
        h(
          'button',
          { type: 'button', class: 'btn btn-primary empty-import', onclick: openImportModal },
          icon('upload', 14),
          '导入',
        ),
      );
      actions.appendChild(
        h(
          'button',
          { type: 'button', class: 'btn btn-secondary empty-add', onclick: () => void openNewEditor() },
          icon('plus', 14),
          '新增账号',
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
          h('div', { class: 'site-section-title' }, h('span', { class: 'site-domain' }, group.label)),
          h('span', { class: 'site-count' }, group.accounts.length + ' 个账号'),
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
  siteEl.textContent = key ?? UNGROUPED_LABEL;
  siteEl.classList.toggle('muted', key === null);
  clear(hostsEl);
  const hosts = accountHosts({ urls });
  if (hosts.length === 0) {
    hostsEl.appendChild(h('span', { class: 'muted' }, urls.length > 0 ? 'URL 无法解析出有效主机' : '无（不参与网站匹配）'));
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

  const heading = h('h2', { id: 'editor-heading' }, isCreate ? '新建账号' : draft.title.trim() || '未命名账号');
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
          isCreate ? '新增账号' : '编辑账号',
          h('span', { class: 'dirty-pill' + (editor.dirty ? '' : ' hidden'), id: 'editor-dirty-badge' }, '未保存'),
        ),
        heading,
      ),
      h(
        'button',
        { type: 'button', class: 'icon-button', 'aria-label': '关闭编辑面板', title: '关闭', onclick: () => void attemptCloseEditor() },
        icon('close', 18),
      ),
    ),
  );

  const form = h('form', { class: 'editor-form', novalidate: true });
  if (editor.error) {
    form.appendChild(
      h('div', { class: 'editor-error', role: 'alert' }, icon('alert', 16), h('span', {}, editor.error)),
    );
  }

  // Basic info
  const titleInput = h('input', {
    class: 'input',
    id: 'field-title',
    type: 'text',
    value: draft.title,
    placeholder: '例如 GitHub Work',
    autocomplete: 'off',
    oninput: (event: Event) => {
      draft.title = (event.target as HTMLInputElement).value;
      markEditorDirty();
      if (!isCreate) heading.textContent = draft.title.trim() || '未命名账号';
    },
  });
  const usernameInput = h('input', {
    class: 'input',
    id: 'field-username',
    type: 'text',
    value: draft.username,
    placeholder: '用户名或邮箱，可留空',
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
    placeholder: '可留空（例如仅 TOTP 的账号）',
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
      'aria-label': editor.showPassword ? '隐藏密码' : '显示密码',
      title: editor.showPassword ? '隐藏密码' : '显示密码',
      onclick: () => {
        editor.showPassword = !editor.showPassword;
        passwordInput.type = editor.showPassword ? 'text' : 'password';
        const label = editor.showPassword ? '隐藏密码' : '显示密码';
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
      h('h3', {}, '基本信息'),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, '标题'), titleInput),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, '用户名'), usernameInput),
      h(
        'div',
        { class: 'field' },
        h('label', { class: 'field-label', for: 'field-password' }, '密码'),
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
      title: urlEditorMode === 'list' ? '切换到多行文本编辑' : '切换到逐条编辑',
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
    urlEditorMode === 'list' ? '多行编辑' : '逐条编辑',
  );
  let urlEditor: HTMLElement;
  if (urlEditorMode === 'multiline') {
    const urlTextarea = h('textarea', {
      class: 'textarea mono url-multiline',
      id: 'field-urls-multiline',
      rows: '5',
      placeholder: '每行一条 URL，例如：\nhttps://example.com\nhttps://sso.example.net',
      spellcheck: 'false',
      autocomplete: 'off',
      'aria-label': '登录 URL（每行一条）',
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
      h('p', { class: 'url-multiline-hint' }, '每行一条 URL；可直接粘贴多行，空行会被忽略。'),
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
        'aria-label': '登录 URL ' + (index + 1),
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
          title: '移除此 URL',
          'aria-label': '移除 URL ' + (index + 1),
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
      '添加 URL',
    );
    urlEditor = h('div', { class: 'url-list-wrap' }, urlRows, addUrlButton);
  }
  const derivedBox = h(
    'div',
    { class: 'derived-box' },
    h('div', { class: 'derived-row' }, h('span', { class: 'derived-label' }, '派生站点'), h('strong', { class: 'derived-site', id: 'derived-site' }, '')),
    h('div', { class: 'derived-row' }, h('span', { class: 'derived-label' }, '派生主机范围'), h('div', { class: 'derived-hosts', id: 'derived-hosts' })),
  );
  form.appendChild(
    h(
      'section',
      { class: 'form-section' },
      h(
        'div',
        { class: 'section-head section-head-tools' },
        h('h3', {}, '登录地址'),
        h(
          'div',
          { class: 'section-tools' },
          h('span', { class: 'section-hint' }, '第一条 URL 决定站点分组'),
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
      h('h3', {}, '验证码（TOTP）'),
      h('span', { class: 'section-hint' }, '可选'),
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
    totpSection.appendChild(h('p', { class: 'section-note' }, '该账号当前没有 TOTP 验证码配置。'));
    totpSection.appendChild(
      h(
        'div',
        { class: 'totp-add-actions' },
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-secondary btn-sm totp-clipboard-btn',
            title: '读取剪贴板中的二维码图片或 otpauth 链接',
            onclick: () => void readTotpFromClipboard(),
          },
          icon('clipboard', 14),
          '读取剪贴板',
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
          '添加 TOTP',
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-ghost btn-sm totp-image-btn',
            title: '选择网站二维码截图或图片文件',
            onclick: () => imageInput.click(),
          },
          icon('qr', 14),
          '从二维码图片导入',
        ),
      ),
    );
    totpSection.appendChild(imageInput);
    totpSection.appendChild(h('p', { class: 'totp-import-hint' }, '可直接读取剪贴板、粘贴截图（Ctrl+V），或选择二维码图片。'));
  } else {
    const secretInput = h('input', {
      class: 'input mono',
      id: 'field-totp-secret',
      type: 'text',
      value: draft.totpSecret,
      placeholder: 'Base32 secret，或粘贴 otpauth:// 链接',
      autocomplete: 'off',
      spellcheck: 'false',
    });
    const algorithmSelect = h('select', {
      class: 'select',
      'aria-label': 'TOTP 算法',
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
      'aria-label': 'TOTP 位数',
      onchange: (event: Event) => {
        draft.totpDigits = Number((event.target as HTMLSelectElement).value) as TotpDigits;
        markEditorDirty();
      },
    }) as HTMLSelectElement;
    for (const digits of [6, 7, 8] as TotpDigits[]) {
      digitsSelect.appendChild(h('option', { value: String(digits), selected: draft.totpDigits === digits }, digits + ' 位'));
    }
    const periodInput = h('input', {
      class: 'input',
      type: 'number',
      min: '1',
      max: '3600',
      step: '1',
      value: draft.totpPeriod,
      'aria-label': 'TOTP 周期（秒）',
      oninput: (event: Event) => {
        draft.totpPeriod = (event.target as HTMLInputElement).value;
        markEditorDirty();
      },
    });
    const issuerInput = h('input', {
      class: 'input',
      type: 'text',
      value: draft.totpIssuer,
      placeholder: '例如 GitHub',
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
      placeholder: '用于 TOTP 标签，可留空',
      autocomplete: 'off',
      oninput: (event: Event) => {
        draft.totpAccount = (event.target as HTMLInputElement).value;
        markEditorDirty();
      },
    });
    const parseNote = h(
      'p',
      { class: 'totp-parse-note', id: 'totp-parse-note', role: 'status' },
      TOTP_PARSE_HINT,
    );
    const resetParseNote = (): void => {
      parseNote.textContent = TOTP_PARSE_HINT;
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
          parseNote.textContent = '已从 otpauth 链接解析：' + totpSummary(parsed);
          parseNote.classList.remove('error');
          parseNote.classList.add('success');
        } catch (error) {
          draft.totpSecret = raw;
          if (!trimmed.includes('?')) {
            resetParseNote();
          } else {
            parseNote.textContent = '无法解析 otpauth 链接：' + (error instanceof Error ? error.message : '格式无效');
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
            title: '复制当前验证码',
            onclick: () => {
              try {
                void copyTotpCode(draftTotpConfig(draft));
              } catch {
                showToast('TOTP 配置不完整', 'error');
              }
            },
          },
          icon('copy', 12),
          '复制',
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-secondary btn-sm totp-qr-btn',
            title: '显示用于手机扫码的二维码',
            onclick: () => {
              try {
                openTotpQrDialog(draftTotpConfig(draft), draft);
              } catch {
                showToast('TOTP 配置不完整', 'error');
              }
            },
          },
          icon('qr', 12),
          '二维码',
        ),
      ),
    );
    totpSection.appendChild(liveBox);
    totpSection.appendChild(
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Secret 或链接'), secretInput),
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
            title: '读取剪贴板中的二维码图片或 otpauth 链接',
            onclick: () => void readTotpFromClipboard(),
          },
          icon('clipboard', 12),
          '读取剪贴板',
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-ghost btn-sm totp-image-btn',
            title: '选择网站二维码截图或图片文件',
            onclick: () => imageInput.click(),
          },
          icon('qr', 12),
          '从二维码图片导入',
        ),
        h('span', { class: 'totp-image-hint' }, '或直接粘贴截图'),
      ),
    );
    totpSection.appendChild(
      h(
        'div',
        { class: 'field-grid field-grid-3' },
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, '算法'), algorithmSelect),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, '位数'), digitsSelect),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, '周期（秒）'), periodInput),
      ),
    );
    totpSection.appendChild(
      h(
        'div',
        { class: 'field-grid field-grid-2' },
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Issuer'), issuerInput),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Account 标签'), totpAccountInput),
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
        '移除 TOTP',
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
    placeholder: '用逗号分隔，例如 work, personal',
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
    placeholder: '恢复码、备用联系方式或其他备注',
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
      h('h3', {}, '备注与标签'),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, '标签'), tagsInput),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, '备注'), notesInput),
    ),
  );

  // Footer
  const saveButton = h(
    'button',
    { type: 'submit', class: 'btn btn-primary editor-save' },
    icon('check', 15),
    isCreate ? '创建账号' : '保存修改',
  );
  const cancelButton = h(
    'button',
    { type: 'button', class: 'btn btn-secondary', onclick: () => void attemptCloseEditor() },
    '取消',
  );
  const footer = h('div', { class: 'editor-footer' }, saveButton, cancelButton);
  if (!isCreate) {
    footer.appendChild(
      h(
        'button',
        { type: 'button', class: 'btn btn-ghost-danger editor-delete', onclick: () => void deleteCurrentAccount() },
        icon('trash', 15),
        '删除账号',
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

const TOTP_PARSE_HINT = '可粘贴 otpauth:// 链接或二维码截图，自动填充 TOTP 设置';

function totpSummary(config: TotpConfigLike): string {
  return [config.issuer, config.algorithm, config.digits + ' 位', config.period + ' 秒'].filter(Boolean).join(' · ');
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
    throw new Error('图片格式不受支持');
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
    if (!context) throw new Error('画布不可用');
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
    throw new Error('图片中没有识别到二维码');
  } finally {
    bitmap.close();
  }
}

function applyImportedTotp(
  editor: EditorState,
  config: TotpConfigLike,
  notePrefix: string,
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
  setTotpNote(notePrefix + totpSummary(config), 'success');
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
  setTotpNote('正在识别二维码图片…');
  try {
    const text = await decodeQrImageBlob(file);
    if (state.editor !== editor) return;
    const config = parseTotpValue(text);
    applyImportedTotp(editor, config, '已从二维码解析：', '已从二维码识别 TOTP 设置');
  } catch (error) {
    if (state.editor !== editor) return;
    setTotpNote('无法识别二维码：' + (error instanceof Error ? error.message : '图片无效'), 'error');
  }
}

function parseTotpClipboardText(text: string): TotpConfigLike {
  const trimmed = text.trim();
  if (!trimmed) throw new Error('剪贴板文本为空');
  const match = /otpauth:\/\/[^\s"'<>]+/i.exec(trimmed);
  if (!match) {
    // Avoid turning arbitrary clipboard prose into a raw Base32 secret.
    if (trimmed.replace(/\s+/g, '').length < 16) throw new Error('需要 otpauth:// 链接或至少 16 位的 Base32 密钥');
    return parseTotpValue(trimmed);
  }
  const candidate = match[0].replace(/[),.;，。；）]+$/, '');
  return parseTotpValue(candidate);
}

function clipboardErrorMessage(error: unknown): string {
  if (error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError')) {
    return '无法读取剪贴板，请允许剪贴板访问权限后重试';
  }
  return '无法读取剪贴板' + (error instanceof Error && error.message ? '：' + error.message : '');
}

async function readTotpFromClipboard(): Promise<void> {
  const editor = state.editor;
  if (!editor) return;
  setTotpNote('正在读取剪贴板…');
  const showError = (message: string): void => {
    if (state.editor !== editor) return;
    if (editor.draft.totpEnabled) setTotpNote('无法从剪贴板解析：' + message, 'error');
    showToast(message, 'error');
  };
  if (!navigator.clipboard) {
    showError('当前环境不支持读取剪贴板');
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
      textError = error instanceof Error ? error.message : '文本无效';
      return null;
    }
  };
  const succeed = (config: TotpConfigLike): void => {
    applyImportedTotp(editor, config, '已从剪贴板解析：', '已从剪贴板读取 TOTP 设置');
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
            imageError = error instanceof Error ? error.message : '图片无效';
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
            textError = error instanceof Error ? error.message : '文本无效';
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
    const detail = imageError && imageError !== '图片中没有识别到二维码' ? '：' + imageError : '';
    showError('剪贴板图片中没有识别到二维码' + detail);
    return;
  }
  if (sawText && !sawImage) {
    showError('剪贴板文本不是可用的 TOTP 设置：' + (textError ?? '需要 otpauth:// 链接或 Base32 密钥'));
    return;
  }
  if (sawImage && sawText) {
    showError('剪贴板内容不是可用的 TOTP 设置');
    return;
  }
  showError('剪贴板为空或没有可用的 TOTP 设置');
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

async function copyTotpCode(totp: TotpSecret): Promise<void> {
  try {
    const snapshot = await generateTotpNow(totp);
    if (!navigator.clipboard?.writeText) throw new Error('剪贴板不可用');
    await navigator.clipboard.writeText(snapshot.code);
    showToast('已复制当前验证码', 'success');
  } catch (error) {
    showToast('复制失败：' + (error instanceof Error ? error.message : '剪贴板不可用'), 'error');
  }
}

function openTotpQrDialog(totp: TotpSecret, draft: AccountDraft): void {
  const fallback = draft.username.trim() || draft.title.trim();
  let matrix;
  try {
    matrix = encodeQr(toOtpAuthUri(totp, fallback));
  } catch (error) {
    showToast('无法生成二维码：' + (error instanceof Error ? error.message : '数据过长'), 'error');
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
  svg.setAttribute('aria-label', 'TOTP 设置二维码');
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

  const identity = [draft.title.trim() || '未命名账号', draft.username.trim()].filter(Boolean).join(' · ');
  const modal = h(
    'div',
    { class: 'modal qr-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'TOTP 二维码' },
    h(
      'div',
      { class: 'qr-modal-head' },
      h('h2', { class: 'modal-title' }, 'TOTP 二维码'),
      h(
        'button',
        { type: 'button', class: 'icon-button', 'aria-label': '关闭二维码', title: '关闭', onclick: close },
        icon('close', 16),
      ),
    ),
    h('p', { class: 'qr-identity' }, identity),
    h('div', { class: 'qr-sheet' }, svg),
    h('p', { class: 'qr-hint' }, '用手机验证器扫描此二维码，即可添加该 TOTP。'),
    h('p', { class: 'qr-warning' }, '二维码包含 TOTP secret，请勿分享、截图外传或在公用屏幕上展示。'),
    h(
      'div',
      { class: 'modal-actions qr-actions' },
      h('button', { type: 'button', class: 'btn btn-secondary', onclick: close }, '关闭'),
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
    codeEl.textContent = '等待有效的 TOTP 配置';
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
    title: '放弃未保存的修改？',
    body: '当前账号的修改尚未保存，切换或关闭后将丢失这些修改。',
    confirmLabel: '放弃修改',
    cancelLabel: '继续编辑',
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
      editor.error = '保存失败：' + (error instanceof Error ? error.message : '无法写入本地保险库');
      renderEditor();
      editorRegionEl.scrollTop = 0;
    }
    showToast('保存失败', 'error');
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
  showToast(wasCreate ? '已创建账号“' + candidate.title.trim() + '”' : '已保存修改', 'success');
}

async function clearVault(): Promise<void> {
  if (saveInFlight) return;
  const count = state.vault.accounts.length;
  if (count === 0) return;
  const first = await openDialog({
    title: '清空保险库？',
    body: '将删除本地保险库中的全部 ' + count + ' 个账号，且不会自动备份。',
    confirmLabel: '继续',
    cancelLabel: '取消',
    danger: true,
  });
  if (!first) return;
  const second = await openDialog({
    title: '再次确认清空',
    body: '此操作不可撤销。清空后需要重新导入 Crypt 备份或 CSV 文件才能恢复。',
    confirmLabel: '确认清空',
    cancelLabel: '取消',
    danger: true,
  });
  if (!second) return;
  try {
    await clearStoredVault();
  } catch (error) {
    showToast('清空失败：' + (error instanceof Error ? error.message : '无法清空本地保险库'), 'error');
    return;
  }
  state.vault = createEmptyVault();
  state.filter = { type: 'all' };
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
  showToast('已清空保险库', 'success');
}

async function deleteAccountById(accountId: string): Promise<void> {
  if (saveInFlight) return;
  const account = state.vault.accounts.find((entry) => entry.id === accountId);
  if (!account) return;
  const confirmed = await openDialog({
    title: '删除这个账号？',
    body: '“' + account.title + '”将从本地保险库中移除，此操作不可撤销。',
    confirmLabel: '删除账号',
    cancelLabel: '取消',
    danger: true,
  });
  if (!confirmed) return;
  let nextVault: Vault;
  try {
    nextVault = validateVault({ schemaVersion: 3, accounts: state.vault.accounts.filter((entry) => entry.id !== account.id) });
  } catch (error) {
    showToast(friendlySaveError(error), 'error');
    return;
  }
  try {
    await writeStoredVault(nextVault);
  } catch (error) {
    showToast('删除失败：' + (error instanceof Error ? error.message : '无法写入本地保险库'), 'error');
    return;
  }
  state.vault = nextVault;
  selectedAccountIds.delete(account.id);
  if (state.editor && state.editor.accountId === account.id) closeEditorNow();
  normalizeFilter();
  renderSidebar();
  updateHeader();
  renderList();
  showToast('已删除“' + account.title + '”', 'success');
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
    if (!format) throw new Error('未知的导出格式');
    const content = format.serialize(state.vault);
    const mime = format.exportExtension === 'json' ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8';
    downloadFile(format.exportFileBase + '-' + exportStamp(new Date()) + '.' + format.exportExtension, content, mime);
    showToast('已导出 ' + format.displayName + '（明文文件，请妥善保管）', 'success');
  } catch (error) {
    showToast('导出失败：' + (error instanceof Error ? error.message : '未知错误'), 'error');
  }
}

function summarizeTitles(titles: string[]): string {
  const shown = titles.slice(0, 5).join('、');
  return titles.length > 5 ? shown + ' 等 ' + titles.length + ' 个' : shown;
}

function openImportModal(): void {
  closeExportMenu();
  if (state.editor) {
    showToast('请先关闭编辑面板后再导入。', 'error');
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
    'aria-label': '导入格式',
  }) as HTMLSelectElement;
  providerSelect.appendChild(h('option', { value: 'auto' }, '自动识别格式'));
  for (const provider of PROVIDERS) {
    providerSelect.appendChild(h('option', { value: provider.id }, provider.displayName));
  }
  const fileInput = h('input', {
    type: 'file',
    id: 'import-file',
    class: 'hidden',
    accept: '.csv,.json,text/csv,application/json',
  }) as HTMLInputElement;
  const fileNameEl = h('span', { class: 'import-file-name', id: 'import-file-name' }, '尚未选择文件');
  const pickButton = h(
    'button',
    { type: 'button', class: 'btn btn-secondary', onclick: () => fileInput.click() },
    icon('upload', 14),
    '选择文件',
  );
  const previewEl = h('div', { class: 'import-preview', id: 'import-preview' });
  const confirmButton = h(
    'button',
    { type: 'button', class: 'btn btn-primary import-confirm', id: 'import-confirm', disabled: true },
    icon('check', 14),
    '确认导入',
  ) as HTMLButtonElement;

  const renderPreview = (message?: string, isError = false): void => {
    clear(previewEl);
    if (message) {
      previewEl.appendChild(h('p', { class: 'import-message' + (isError ? ' error' : '') }, message));
      confirmButton.disabled = true;
      return;
    }
    if (!preview) {
      previewEl.appendChild(h('p', { class: 'import-message' }, '选择文件后在此预览导入结果。'));
      confirmButton.disabled = true;
      return;
    }
    previewEl.appendChild(h('p', { class: 'import-detected' }, preview.providerName + ' · ' + preview.fileName));
    previewEl.appendChild(
      h(
        'div',
        { class: 'import-stats' },
        h('span', { class: 'import-stat stat-added' }, '新增 ' + preview.added),
        h('span', { class: 'import-stat stat-updated' }, '更新 ' + preview.updated),
        h('span', { class: 'import-stat' }, '未变化 ' + preview.unchanged),
        h('span', { class: 'import-stat' }, '跳过 ' + preview.skipped),
      ),
    );
    if (preview.addedTitles.length > 0) {
      previewEl.appendChild(h('p', { class: 'import-titles' }, '新增：' + summarizeTitles(preview.addedTitles)));
    }
    if (preview.updatedTitles.length > 0) {
      previewEl.appendChild(h('p', { class: 'import-titles' }, '更新：' + summarizeTitles(preview.updatedTitles)));
    }
    if (preview.issues.length > 0) {
      const list = h('ul', { class: 'import-issues' });
      const shown = preview.issues.slice(0, 20);
      for (const entry of shown) {
        const where =
          entry.row !== undefined ? '第 ' + entry.row + ' 行：' : entry.line !== undefined ? '第 ' + entry.line + ' 行：' : '';
        list.appendChild(h('li', { class: 'import-issue import-issue-' + entry.level }, where + entry.message));
      }
      previewEl.appendChild(list);
      if (preview.issues.length > shown.length) {
        previewEl.appendChild(h('p', { class: 'import-titles' }, '另有 ' + (preview.issues.length - shown.length) + ' 条提示未显示。'));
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
        renderPreview('无法自动识别文件格式，请在上方手动选择导入格式。', true);
        return;
      }
      provider = detected.provider;
    } else {
      provider = PROVIDERS.find((entry) => entry.id === providerChoice) ?? null;
    }
    if (!provider) {
      renderPreview('未知的导入格式。', true);
      return;
    }
    try {
      preview = buildImportPreview({ text: fileText, fileName, provider, existingVault: state.vault });
    } catch (error) {
      renderPreview('解析文件失败：' + (error instanceof Error ? error.message : '未知错误'), true);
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
      renderPreview('文件超过 20 MB 限制。', true);
      return;
    }
    renderPreview('正在读取文件…');
    void file.text().then(
      (text) => {
        fileText = text;
        recomputePreview();
      },
      (error: unknown) => {
        fileText = null;
        renderPreview('读取文件失败：' + (error instanceof Error ? error.message : '未知错误'), true);
      },
    );
  });
  confirmButton.addEventListener('click', () => {
    if (!preview?.canCommit || !preview.nextVault || confirmButton.disabled) return;
    const nextVault = preview.nextVault;
    const summary = '已导入：新增 ' + preview.added + ' 个，更新 ' + preview.updated + ' 个';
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
        renderPreview('写入本地保险库失败：' + (error instanceof Error ? error.message : '未知错误'), true);
      },
    );
  });

  const modal = h(
    'div',
    { class: 'modal import-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': '导入保险库' },
    h(
      'div',
      { class: 'import-head' },
      h('h2', { class: 'modal-title' }, '导入保险库'),
      h(
        'button',
        { type: 'button', class: 'icon-button', 'aria-label': '关闭导入对话框', title: '关闭', onclick: close },
        icon('close', 16),
      ),
    ),
    h('p', { class: 'import-desc' }, '支持 Crypt 备份、Apple Passwords、Chrome / Edge；文件只在本机解析。'),
    h('div', { class: 'import-controls' }, providerSelect, pickButton, fileNameEl, fileInput),
    previewEl,
    h(
      'div',
      { class: 'import-actions' },
      h('button', { type: 'button', class: 'btn btn-secondary', onclick: close }, '取消'),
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
  appShell = h('div', { class: 'manager', id: 'manager' });

  const sidebarBackdrop = h('div', { class: 'sidebar-backdrop', onclick: () => setSidebarOpen(false) });
  sidebarEl = h('aside', { class: 'sidebar', id: 'sidebar', 'aria-label': '保险库导航' });
  menuButtonEl = h(
    'button',
    {
      type: 'button',
      class: 'icon-button menu-button',
      title: '打开导航',
      'aria-label': '打开导航',
      'aria-expanded': 'false',
      onclick: () => setSidebarOpen(!state.sidebarOpen),
    },
    icon('menu', 20),
  ) as HTMLButtonElement;
  titleEl = h('h1', { id: 'view-title' }, '所有账号');
  subtitleEl = h('p', { id: 'view-subtitle' }, '');
  const headerActions = h('div', { class: 'header-actions' });
  const importButton = h(
    'button',
    { type: 'button', class: 'btn btn-secondary import-button', onclick: openImportModal },
    icon('upload', 15),
    '导入',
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
    '导出',
    icon('chevronDown', 13),
  );
  exportMenuEl = h(
    'div',
    { class: 'export-menu', role: 'menu', 'aria-label': '导出选项' },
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
    h('div', { class: 'export-menu-note' }, '导出文件均为明文，请妥善保管'),
  );
  exportWrapEl.appendChild(exportButton);
  exportWrapEl.appendChild(exportMenuEl);
  const addButton = h(
    'button',
    { type: 'button', class: 'btn btn-primary add-account-button', onclick: () => void openNewEditor() },
    icon('plus', 16),
    '新增账号',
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
    placeholder: '搜索标题、用户名、URL、备注或标签',
    autocomplete: 'off',
    spellcheck: 'false',
    'aria-label': '搜索账号',
  }) as HTMLInputElement;
  searchClearEl = h(
    'button',
    { type: 'button', class: 'search-clear hidden', title: '清除搜索', 'aria-label': '清除搜索' },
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
    { class: 'select-all', for: 'select-all', title: '全选当前列表中的账号' },
    selectAllCheckboxEl,
    '全选',
  );
  const toolbar = h(
    'div',
    { class: 'toolbar' },
    h('div', { class: 'search-wrap' }, icon('search', 16), searchInputEl, searchClearEl),
    resultCountEl,
    selectAllWrapEl,
  );
  bulkCountEl = h('span', { class: 'bulk-count', id: 'bulk-count' }, '已选 0 个账号');
  bulkDeleteButton = h(
    'button',
    { type: 'button', class: 'btn btn-ghost-danger btn-sm bulk-delete', onclick: () => void bulkDeleteSelected() },
    icon('trash', 12),
    '批量删除',
  ) as HTMLButtonElement;
  bulkBarEl = h(
    'div',
    { class: 'bulk-bar hidden', id: 'bulk-bar', role: 'region', 'aria-label': '批量操作' },
    bulkCountEl,
    h('button', { type: 'button', class: 'btn btn-ghost btn-sm bulk-clear', onclick: clearSelection }, '取消选择'),
    bulkDeleteButton,
  );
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
  const mainColumn = h('div', { class: 'main-column' }, h('div', { class: 'main-top' }, contentHeader, toolbar, bulkBarEl), listScrollEl);

  editorRegionEl = h('aside', { class: 'editor-region', id: 'editor-region', 'aria-label': '账号编辑面板' });
  const editorBackdrop = h('div', { class: 'editor-backdrop', onclick: () => void attemptCloseEditor() });

  append(appShell, [sidebarBackdrop, sidebarEl, mainColumn, editorBackdrop, editorRegionEl]);
  modalRootEl = h('div', { id: 'modal-root' });
  toastRootEl = h('div', { class: 'toast-root', id: 'toast-root' });
  append(root, [appShell, modalRootEl, toastRootEl]);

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

async function init(): Promise<void> {
  buildShell();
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
    showToast('读取本地保险库失败：' + (loadError instanceof Error ? loadError.message : '未知错误'), 'error');
  }
}

void init();
