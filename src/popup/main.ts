import {
  DEFAULT_KDF_PARAMS,
  KdfParamsError,
  MIN_MASTER_PASSPHRASE_LENGTH,
  VaultAuthError,
  assertValidNewPassphrase,
  decryptBytes,
} from '../core/crypto';
import { buildVisibleItems } from '../core/search';
import { applyImportToPayload, createEmptyPayload, deserializePayload, openVaultRecord, reencryptVaultRecord, resealVault, sealNewVault, VaultFormatError, type VaultRecord } from '../core/vault';
import {
  MSG_ACTIVITY,
  MSG_LOCK,
} from '../core/messages';
import {
  conflictingItemIds,
  type ImportIssue,
  type VaultItem,
  type VaultPayload,
} from '../core/model';
import { generateTotpCode, generateTotpNow } from '../core/totp';
import {
  AUTO_LOCK_OPTIONS_MS,
  DEFAULT_SETTINGS,
  createSession,
  isSessionExpired,
  sanitizeSettings,
  sessionKeyBytes,
  touchSession,
  type AppSettings,
  type SessionState,
} from '../core/session';
import {
  clearSession,
  loadSettings,
  readSession,
  restrictSessionAccess,
  saveSettings,
  writeSession,
} from '../core/storage/chrome';
import { clearVaultRecord, readVaultRecord, writeVaultRecord } from '../core/storage/idb';
import { buildImportPreview, detectCsvText, type CsvDetectionResult, type ImportPreview } from '../core/import/preview';
import {
  PLANNED_PROVIDERS,
  PROVIDERS,
  getProvider,
} from '../core/providers';
import {
  appendChildren,
  clearElement,
  confirmDialog,
  copyToClipboard,
  formatDateTime,
  h,
  icon,
  providerLabel,
  toast,
  type Child,
} from './dom';
import { fillPage, type FillPayload, type FillResult } from '../ui/fill';

type View = 'loading' | 'onboarding' | 'locked' | 'vault' | 'import' | 'settings';

interface ActiveTabInfo {
  id?: number;
  url: string;
  title?: string;
}

interface ImportUiState {
  text: string;
  fileName: string;
  sizeBytes: number;
  detection: CsvDetectionResult | null;
  providerId: string;
  preview: ImportPreview | null;
  error: string | null;
}

const MAX_IMPORT_FILE_BYTES = 20 * 1024 * 1024;
const MAX_PREVIEW_ROWS = 30;
let fieldSequence = 0;

function providerDescription(id: string): string {
  switch (id) {
    case 'apple':
      return 'Apple Passwords 导出的 CSV（Title、URL、Username、Password、Notes、OTPAuth）。';
    case 'proton':
      return 'Proton Pass 导出的 CSV；支持 otpauth:// URI 或原始 Base32 TOTP，兼容多 URL。';
    case 'chrome-edge':
      return 'Chromium 密码导出（name、url、username、password、note）。';
    case 'firefox':
      return 'Firefox 登录信息导出（url、username、password、formActionOrigin 等）。';
    case 'bitwarden':
      return 'Bitwarden 保险库 CSV 导出（folder、name、login_uri、login_password 等）。';
    case 'keepassxc':
      return 'KeePassXC CSV 导出（Group、Title、Username、Password、URL、TOTP、Notes 等）。';
    default:
      return '';
  }
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function createPasswordField(
  label: string,
  options: { autocomplete: string; placeholder?: string; autofocus?: boolean; name?: string },
): { field: HTMLDivElement; input: HTMLInputElement } {
  fieldSequence += 1;
  const id = 'pw-field-' + fieldSequence;
  const input = h('input', {
    id,
    class: 'input',
    type: 'password',
    autocomplete: options.autocomplete,
    placeholder: options.placeholder ?? '',
    name: options.name ?? '',
    autofocus: Boolean(options.autofocus),
    spellcheck: 'false',
    autocapitalize: 'off',
  }) as HTMLInputElement;
  const toggle = h(
    'button',
    { type: 'button', class: 'input-action', 'aria-label': '显示主口令', title: '显示主口令' },
    icon('eye', 15),
  );
  toggle.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    const nextLabel = show ? '隐藏主口令' : '显示主口令';
    toggle.title = nextLabel;
    toggle.setAttribute('aria-label', nextLabel);
    clearElement(toggle);
    toggle.appendChild(icon(show ? 'eyeOff' : 'eye', 15));
  });
  const field = h(
    'div',
    { class: 'field' },
    h('label', { class: 'field-label', for: id }, label),
    h('div', { class: 'input-wrap' }, input, toggle),
  );
  return { field, input };
}

function brand(): HTMLElement {
  return h(
    'div',
    { class: 'brand' },
    h('span', { class: 'brand-mark' }, icon('shield', 15)),
    h('span', { class: 'brand-name' }, 'Crypt'),
  );
}

function lockButton(onLock: () => void): HTMLButtonElement {
  return h(
    'button',
    { type: 'button', class: 'icon-button', title: '立即锁定', 'aria-label': '立即锁定', onclick: onLock },
    icon('lock', 16),
  ) as HTMLButtonElement;
}

function topbar(options: { back?: () => void; title?: string; right?: Child[] }): HTMLElement {
  const bar = h('header', { class: 'topbar' });
  if (options.back) {
    bar.appendChild(
      h(
        'button',
        { type: 'button', class: 'icon-button', title: '返回', 'aria-label': '返回', onclick: options.back },
        icon('back', 18),
      ),
    );
    bar.appendChild(h('span', { class: 'topbar-title' }, options.title ?? ''));
  } else {
    bar.appendChild(brand());
  }
  bar.appendChild(h('div', { class: 'topbar-spacer' }));
  if (options.right) appendChildren(bar, options.right);
  return bar;
}

function privacyNote(text: string): HTMLElement {
  return h('p', { class: 'privacy-note' }, text);
}

function setFormError(element: HTMLElement, message: string | null): void {
  element.textContent = message ?? '';
  element.classList.toggle('hidden', !message);
}

function statCell(label: string, value: number, className: string, hasValue = value > 0): HTMLElement {
  return h(
    'div',
    { class: 'stat ' + className + (hasValue ? ' has-value' : '') },
    h('div', { class: 'stat-value' }, String(value)),
    h('div', { class: 'stat-label' }, label),
  );
}

function buildIssues(issues: ImportIssue[], maxRows: number): HTMLElement {
  const wrapper = h('div', { class: 'issues' });
  const sorted = [...issues].sort((a, b) => (a.level === b.level ? 0 : a.level === 'error' ? -1 : 1));
  for (const issue of sorted.slice(0, maxRows)) {
    const loc = issue.row !== undefined ? '第 ' + issue.row + ' 行' : issue.line !== undefined ? '第 ' + issue.line + ' 行' : '';
    wrapper.appendChild(
      h(
        'div',
        { class: 'issue issue-' + issue.level },
        icon(issue.level === 'error' ? 'alert' : 'info', 13),
        loc ? h('span', { class: 'issue-loc' }, loc) : null,
        h('span', { class: 'issue-msg' }, issue.message),
      ),
    );
  }
  if (sorted.length > maxRows) {
    wrapper.appendChild(h('p', { class: 'more-line' }, '另有 ' + (sorted.length - maxRows) + ' 条问题未在此显示。'));
  }
  return wrapper;
}

async function executeFill(payload: FillPayload): Promise<FillResult> {
  let tab: chrome.tabs.Tab | undefined;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch {
    return { ok: false, reason: 'injection-failed' };
  }
  if (!tab?.id || !tab.url || !/^https?:/i.test(tab.url)) {
    return { ok: false, reason: 'restricted-page' };
  }
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: fillPage,
      args: [payload],
    });
    const result = results[0]?.result as FillResult | undefined;
    return result ?? { ok: false, reason: 'no-result' };
  } catch {
    return { ok: false, reason: 'injection-failed' };
  }
}

function fillResultMessage(result: FillResult, mode: FillPayload['mode']): { text: string; kind: 'success' | 'error' } {
  if (result.ok) {
    if (mode === 'totp') return { text: '已填入验证码', kind: 'success' };
    if (result.filledUsername && result.filledPassword) return { text: '已填充用户名和密码', kind: 'success' };
    if (result.filledUsername) return { text: '已填充用户名', kind: 'success' };
    if (result.filledPassword) return { text: '已填充密码（未找到用户名输入框）', kind: 'success' };
    return { text: '已填充', kind: 'success' };
  }
  switch (result.reason) {
    case 'no-password-field':
      return { text: '当前页面未找到密码输入框。', kind: 'error' };
    case 'no-otp-field':
      return { text: '当前页面未找到验证码输入框。', kind: 'error' };
    case 'restricted-page':
      return { text: '当前页面不支持填充（仅支持 http/https 网页）。', kind: 'error' };
    case 'no-fields':
      return { text: '没有可填充的内容。', kind: 'error' };
    case 'invalid-payload':
    case 'no-result':
    case 'injection-failed':
    default:
      return { text: '无法填充当前页面（页面受限或未授予临时访问权限）。', kind: 'error' };
  }
}

class CryptApp {
  private root: HTMLElement;
  private view: View = 'loading';
  private payload: VaultPayload | null = null;
  private record: VaultRecord | null = null;
  private keyBytes: Uint8Array | null = null;
  private session: SessionState | null = null;
  private settings: AppSettings = { ...DEFAULT_SETTINGS };
  private tab: ActiveTabInfo | null = null;
  private query = '';
  private importReturnView: 'vault' | 'settings' = 'vault';
  private importState: ImportUiState | null = null;
  private changePasswordOpen = false;
  private fatalError: string | null = null;
  private tickerId: number | undefined;
  private lastTouchPersist = 0;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  async init(): Promise<void> {
    this.fatalError = null;
    this.view = 'loading';
    this.render();
    if (this.tickerId === undefined) {
      this.bindGlobalEvents();
      this.tickerId = window.setInterval(() => this.tick(), 1000);
    }
    try {
      await restrictSessionAccess();
      this.settings = await loadSettings();
      const record = await readVaultRecord();
      if (!record) {
        this.view = 'onboarding';
        this.render();
        return;
      }
      const session = await readSession();
      if (session && !isSessionExpired(session, Date.now())) {
        let keyBytes: Uint8Array | null = null;
        try {
          keyBytes = sessionKeyBytes(session);
          const plaintext = await decryptBytes(keyBytes, record.cipher);
          const payload = deserializePayload(plaintext);
          if (payload.createdAt !== record.createdAt) throw new Error('stale session');
          this.record = record;
          this.payload = payload;
          this.keyBytes = keyBytes;
          this.session = session;
          await this.queryActiveTab();
          this.view = 'vault';
          this.render();
          return;
        } catch {
          if (keyBytes) keyBytes.fill(0);
          await clearSession();
        }
      } else if (session) {
        await clearSession();
      }
      this.view = 'locked';
      this.render();
    } catch (error) {
      this.fatalError = error instanceof Error ? error.message : '无法读取本地保险库。';
      this.render();
    }
  }

  private bindGlobalEvents(): void {
    const onActivity = (): void => {
      this.onUserActivity();
    };
    document.addEventListener('pointerdown', onActivity, true);
    document.addEventListener('keydown', onActivity, true);
    window.addEventListener('beforeunload', () => {
      if (this.keyBytes) this.keyBytes.fill(0);
    });
  }

  private isUnlocked(): boolean {
    return Boolean(this.keyBytes && this.payload && this.record && this.session);
  }

  private isUnlockedView(): boolean {
    return this.isUnlocked() && (this.view === 'vault' || this.view === 'import' || this.view === 'settings');
  }

  private onUserActivity(): void {
    if (!this.isUnlockedView() || !this.session) return;
    const now = Date.now();
    if (isSessionExpired(this.session, now)) {
      void this.lock('timeout');
      return;
    }
    if (now - this.lastTouchPersist < 500) return;
    this.lastTouchPersist = now;
    const next = touchSession(this.session, now, this.settings.autoLockMs);
    this.session = next;
    void writeSession(next).catch(() => {});
    void chrome.runtime.sendMessage({ type: MSG_ACTIVITY }).catch(() => {});
  }

  private async startSession(keyBytes: Uint8Array): Promise<void> {
    const now = Date.now();
    const session = createSession(keyBytes, now, this.settings.autoLockMs);
    this.session = session;
    this.lastTouchPersist = now;
    try {
      await writeSession(session);
    } catch {
      // The in-memory session still locks on popup close / timeout.
    }
    void chrome.runtime.sendMessage({ type: MSG_ACTIVITY }).catch(() => {});
  }

  private clearVaultMemory(): void {
    if (this.keyBytes) this.keyBytes.fill(0);
    this.keyBytes = null;
    this.payload = null;
    this.record = null;
    this.session = null;
    this.query = '';
    this.importState = null;
    this.changePasswordOpen = false;
    this.tab = null;
  }

  private async lock(reason: 'manual' | 'timeout' = 'manual'): Promise<void> {
    const wasUnlocked = this.isUnlocked();
    this.clearVaultMemory();
    await clearSession();
    void chrome.runtime.sendMessage({ type: MSG_LOCK }).catch(() => {});
    this.view = 'locked';
    this.render();
    if (wasUnlocked) {
      if (reason === 'timeout') toast('已因空闲自动锁定', 'info', 2600);
      else toast('已锁定', 'info', 1500);
    }
  }

  private tick(): void {
    if (!this.isUnlockedView() || !this.session) return;
    const now = Date.now();
    if (isSessionExpired(this.session, now)) {
      void this.lock('timeout');
      return;
    }
    if (this.view === 'vault') this.updateTotpRows(false, now);
  }

  private async queryActiveTab(): Promise<void> {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      this.tab = tab ? { id: tab.id, url: tab.url ?? '', title: tab.title } : null;
    } catch {
      this.tab = null;
    }
  }

  private render(): void {
    clearElement(this.root);
    const app = h('div', { class: 'app' });

    if (this.fatalError) {
      app.appendChild(topbar({}));
      app.appendChild(this.renderFatal());
      this.root.appendChild(app);
      return;
    }

    switch (this.view) {
      case 'loading':
        app.appendChild(topbar({}));
        app.appendChild(h('div', { class: 'loading-view' }, '正在加载本地保险库…'));
        break;
      case 'onboarding':
        app.appendChild(topbar({}));
        app.appendChild(this.renderOnboarding());
        break;
      case 'locked':
        app.appendChild(topbar({}));
        app.appendChild(this.renderLocked());
        break;
      case 'vault':
        this.mountVault(app);
        break;
      case 'import':
        this.mountImport(app);
        break;
      case 'settings':
        app.appendChild(this.renderSettings());
        break;
    }
    this.root.appendChild(app);
    if (this.view === 'onboarding' || this.view === 'locked') {
      const auto = this.root.querySelector<HTMLInputElement>('input[autofocus]');
      if (auto) auto.focus();
    }
    if (this.view === 'vault' && this.isUnlocked()) {
      const list = this.root.querySelector<HTMLElement>('#item-list');
      if (list) this.populateItemList(list);
      this.updateTotpRows(false, Date.now());
    }
  }

  private renderFatal(): HTMLElement {
    return h(
      'div',
      { class: 'content' },
      h(
        'div',
        { class: 'card' },
        h('div', { class: 'notice notice-danger' }, icon('alert', 16), h('div', {}, h('strong', {}, '无法加载保险库'), h('p', {}, this.fatalError ?? '发生未知错误。'))),
        h(
          'button',
          { type: 'button', class: 'btn btn-secondary btn-block', onclick: () => void this.init() },
          icon('refresh', 14),
          '重试',
        ),
      ),
    );
  }

  // ---------------------------------------------------------------------------
  // Onboarding / unlock
  // ---------------------------------------------------------------------------

  private renderOnboarding(): HTMLElement {
    const content = h('div', { class: 'content' });
    content.appendChild(
      h(
        'div',
        { class: 'hero' },
        h('div', { class: 'hero-icon' }, icon('shield', 26)),
        h('h1', {}, 'Crypt'),
        h('p', {}, '本地加密的密码与 TOTP 保险库'),
      ),
    );

    const password = createPasswordField('主口令', { autocomplete: 'new-password', placeholder: '至少 ' + MIN_MASTER_PASSPHRASE_LENGTH + ' 个字符', autofocus: true });
    const confirm = createPasswordField('确认主口令', { autocomplete: 'new-password', placeholder: '再次输入主口令' });
    const error = h('p', { class: 'error-text hidden', role: 'alert' });
    const submit = h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, icon('lock', 14), '创建保险库');

    const form = h(
      'form',
      { novalidate: true },
      password.field,
      confirm.field,
      h('p', { class: 'hint' }, '至少 ' + MIN_MASTER_PASSPHRASE_LENGTH + ' 个字符；建议使用较长的口令短语。'),
      error,
      h('div', { class: 'form-actions' }, submit),
    );
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      setFormError(error, null);
      try {
        assertValidNewPassphrase(password.input.value);
      } catch (err) {
        setFormError(error, err instanceof Error ? err.message : '主口令不符合要求。');
        password.input.focus();
        return;
      }
      if (password.input.value !== confirm.input.value) {
        setFormError(error, '两次输入的主口令不一致。');
        confirm.input.focus();
        return;
      }
      const passphrase = password.input.value;
      submit.disabled = true;
      submit.textContent = '正在创建加密保险库…';
      void (async () => {
        try {
          await this.createVault(passphrase);
        } catch {
          setFormError(error, '创建失败：无法写入本地存储，请重试。');
          submit.disabled = false;
          clearElement(submit);
          appendChildren(submit, [icon('lock', 14), '创建保险库']);
        }
      })();
    });

    const card = h(
      'div',
      { class: 'card' },
      h(
        'ul',
        { class: 'security-points' },
        h('li', {}, icon('shield', 14), h('span', {}, '主口令只在本机用于派生加密密钥，不会离开浏览器。')),
        h('li', {}, icon('lock', 14), h('span', {}, '保险库以 Argon2id + AES-256-GCM 加密后保存。')),
        h('li', {}, icon('alert', 14), h('span', {}, '没有云端备份；忘记主口令将无法恢复数据。')),
      ),
      form,
    );
    content.appendChild(card);
    content.appendChild(privacyNote('仅本机存储 · 无网络请求 · 无遥测'));
    return content;
  }

  private async createVault(passphrase: string): Promise<void> {
    const now = new Date().toISOString();
    const payload = createEmptyPayload(now);
    const sealed = await sealNewVault(payload, passphrase, DEFAULT_KDF_PARAMS, now);
    await new Promise<void>((resolve) => window.setTimeout(resolve, 20));
    try {
      await writeVaultRecord(sealed.record);
    } catch (error) {
      sealed.key.fill(0);
      throw error;
    }
    this.record = sealed.record;
    this.payload = payload;
    this.keyBytes = sealed.key;
    await this.startSession(sealed.key);
    this.importReturnView = 'vault';
    this.importState = null;
    this.view = 'import';
    this.render();
    toast('保险库已创建，请导入 CSV 文件', 'success', 2600);
  }

  private renderLocked(): HTMLElement {
    const content = h('div', { class: 'content' });
    content.appendChild(
      h(
        'div',
        { class: 'hero' },
        h('div', { class: 'hero-icon muted' }, icon('lock', 25)),
        h('h1', {}, '保险库已锁定'),
        h('p', {}, '输入主口令解锁 Crypt。'),
      ),
    );

    const password = createPasswordField('主口令', { autocomplete: 'current-password', autofocus: true });
    const error = h('p', { class: 'error-text hidden', role: 'alert' });
    const submit = h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, icon('unlock', 14), '解锁');
    const form = h('form', { novalidate: true }, password.field, error, h('div', { class: 'form-actions' }, submit));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      setFormError(error, null);
      const passphrase = password.input.value;
      if (!passphrase) {
        setFormError(error, '请输入主口令。');
        password.input.focus();
        return;
      }
      submit.disabled = true;
      submit.textContent = '正在解锁…';
      void (async () => {
        try {
          await this.unlock(passphrase);
        } catch (err) {
          let message = '解锁失败，请重试。';
          if (err instanceof VaultAuthError) message = err.message;
          else if (err instanceof KdfParamsError || err instanceof VaultFormatError) message = err.message;
          else if (err instanceof Error && err.message) message = err.message;
          setFormError(error, message);
          submit.disabled = false;
          clearElement(submit);
          appendChildren(submit, [icon('unlock', 14), '解锁']);
          password.input.focus();
          password.input.select();
        }
      })();
    });

    content.appendChild(h('div', { class: 'card' }, form));
    content.appendChild(
      h(
        'div',
        { class: 'locked-links' },
        h(
          'button',
          { type: 'button', class: 'link-button', onclick: () => void this.confirmResetFromLock() },
          '忘记主口令？清空保险库',
        ),
      ),
    );
    content.appendChild(privacyNote('锁定时不显示任何条目；浏览器重启后需重新解锁。'));
    return content;
  }

  private async unlock(passphrase: string): Promise<void> {
    let record: VaultRecord | null;
    try {
      record = await readVaultRecord();
    } catch {
      throw new Error('无法读取本地保险库，请重试。');
    }
    if (!record) {
      this.view = 'onboarding';
      this.render();
      toast('未找到保险库，请先创建主口令。', 'info');
      return;
    }
    // Give the browser one frame to paint the busy state before Argon2id runs.
    await new Promise<void>((resolve) => window.setTimeout(resolve, 20));
    const opened = await openVaultRecord(record, passphrase);
    this.record = record;
    this.payload = opened.payload;
    this.keyBytes = opened.key;
    await this.startSession(opened.key);
    await this.queryActiveTab();
    this.query = '';
    this.view = 'vault';
    this.render();
    toast('已解锁', 'success', 1400);
  }

  private async confirmResetFromLock(): Promise<void> {
    const ok = await confirmDialog({
      title: '清空保险库？',
      body: '此操作会永久删除本地加密保险库和主口令。所有条目、TOTP 与导入记录都将丢失，且无法恢复。',
      requireAck: true,
      ackLabel: '我明白清空后数据无法恢复',
      confirmLabel: '永久清空',
      danger: true,
    });
    if (ok) await this.resetVault();
  }

  private async resetVault(): Promise<boolean> {
    try {
      await clearVaultRecord();
    } catch (error) {
      toast('清空失败：' + (error instanceof Error ? error.message : '无法访问本地存储'), 'error', 3200);
      return false;
    }
    this.clearVaultMemory();
    await clearSession();
    void chrome.runtime.sendMessage({ type: MSG_LOCK }).catch(() => {});
    this.view = 'onboarding';
    this.render();
    toast('保险库已清空', 'success', 2200);
    return true;
  }

  // ---------------------------------------------------------------------------
  // Vault view
  // ---------------------------------------------------------------------------

  private mountVault(app: HTMLElement): void {
    app.appendChild(
      topbar({
        right: [
          lockButton(() => void this.lock('manual')),
          h(
            'button',
            {
              type: 'button',
              class: 'icon-button',
              title: '设置',
              'aria-label': '设置',
              onclick: () => {
                this.changePasswordOpen = false;
                this.view = 'settings';
                this.render();
              },
            },
            icon('settings', 17),
          ),
        ],
      }),
    );
    const content = h('div', { class: 'content' });
    if ((this.payload?.items.length ?? 0) > 0) {
      const searchInput = h('input', {
        class: 'input search-input',
        type: 'text',
        placeholder: '搜索标题、用户名、域名或笔记',
        'aria-label': '搜索保险库',
        autocomplete: 'off',
        spellcheck: 'false',
        value: this.query,
      }) as HTMLInputElement;
      const clearButton = h(
        'button',
        { type: 'button', class: 'search-clear' + (this.query ? '' : ' hidden'), title: '清除搜索', 'aria-label': '清除搜索' },
        icon('x', 14),
      );
      clearButton.addEventListener('click', () => {
        searchInput.value = '';
        this.query = '';
        clearButton.classList.add('hidden');
        this.refreshVaultList();
        searchInput.focus();
      });
      searchInput.addEventListener('input', () => {
        this.query = searchInput.value;
        clearButton.classList.toggle('hidden', !this.query);
        this.refreshVaultList();
      });
      content.appendChild(h('div', { class: 'search-wrap' }, icon('search', 15), searchInput, clearButton));
    }

    const list = h('div', { id: 'item-list' });
    list.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      const card = target.closest<HTMLElement>('[data-item-id]');
      if (!card) return;
      const itemId = card.dataset.itemId;
      if (!itemId) return;
      const actionButton = target.closest<HTMLElement>('[data-action]');
      if (actionButton?.dataset.action) {
        void this.handleItemAction(actionButton.dataset.action, itemId);
        return;
      }
      if (target.closest('[data-totp-row]')) {
        void this.refreshTotpForItem(itemId, true);
      }
    });
    list.addEventListener('focusin', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target || target.closest('button')) return;
      const card = target.closest<HTMLElement>('[data-item-id]');
      if (card?.dataset.itemId && target.closest('[data-totp-row]')) {
        void this.refreshTotpForItem(card.dataset.itemId, true);
      }
    });
    content.appendChild(list);
    content.appendChild(privacyNote('本地加密 · 无网络请求 · 不自动提交表单'));
    app.appendChild(content);
  }

  private refreshVaultList(): void {
    const list = this.root.querySelector<HTMLElement>('#item-list');
    if (list) this.populateItemList(list);
    const content = this.root.querySelector<HTMLElement>('.content');
    if (content) content.scrollTop = 0;
  }

  private populateItemList(container: HTMLElement): void {
    clearElement(container);
    if (!this.payload) return;
    const allItems = this.payload.items;

    if (allItems.length === 0) {
      container.appendChild(
        h(
          'div',
          { class: 'empty' },
          h('div', { class: 'empty-icon' }, icon('upload', 20)),
          h('h3', {}, '保险库为空'),
          h('p', {}, '选择 Apple Passwords 或 Proton Pass 导出的 CSV 文件，解析预览后再写入加密保险库。'),
          h(
            'button',
            { type: 'button', class: 'btn btn-primary', onclick: () => this.openImport('vault') },
            icon('upload', 14),
            '导入 CSV',
          ),
        ),
      );
      return;
    }

    const conflictIds = conflictingItemIds(allItems);
    const ranked = buildVisibleItems(allItems, this.query, this.tab?.url);
    const totalVisible = ranked.pinned.length + ranked.rest.length;

    if (totalVisible === 0) {
      container.appendChild(
        h(
          'div',
          { class: 'empty' },
          h('div', { class: 'empty-icon' }, icon('search', 19)),
          h('h3', {}, '没有匹配的条目'),
          h('p', {}, '尝试更换关键词；搜索范围包括标题、用户名、域名、网址、笔记和 Vault。'),
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn-secondary btn-sm',
              onclick: () => {
                const input = this.root.querySelector<HTMLInputElement>('.search-input');
                if (input) {
                  input.value = '';
                  input.dispatchEvent(new Event('input'));
                  input.focus();
                }
              },
            },
            '清除搜索',
          ),
        ),
      );
      return;
    }

    const addHeading = (text: string, count: number): void => {
      container.appendChild(h('div', { class: 'list-heading' }, h('span', {}, text), h('span', { class: 'count' }, String(count))));
    };

    if (ranked.pinned.length > 0) {
      const target = ranked.tab?.registrableDomain ?? ranked.tab?.host ?? '';
      addHeading('当前站点 · ' + target, ranked.pinned.length);
      for (const item of ranked.pinned) container.appendChild(this.createItemCard(item, true, conflictIds.has(item.id)));
    }
    if (ranked.rest.length > 0) {
      const heading = ranked.pinned.length > 0 ? '其他条目' : this.query.trim() ? '搜索结果' : '全部条目';
      addHeading(heading, ranked.rest.length);
      for (const item of ranked.rest) container.appendChild(this.createItemCard(item, false, conflictIds.has(item.id)));
    }
  }

  private createItemCard(item: VaultItem, pinned: boolean, conflict: boolean): HTMLElement {
    const card = h('article', {
      class: 'item-card' + (pinned ? ' pinned' : ''),
      dataset: { itemId: item.id },
    });

    const titleRow = h('div', { class: 'item-title-row' }, h('h3', { class: 'item-title', title: item.title }, item.title));
    if (conflict) {
      titleRow.appendChild(
        h('span', { class: 'badge badge-conflict', title: '同注册域与用户名，但密码或 TOTP 不同；已保留多条，不会静默覆盖' }, '冲突'),
      );
    }
    const host = item.hosts[0];
    const domainText = host ? host + (item.hosts.length > 1 ? ' +' + (item.hosts.length - 1) : '') : '无站点';
    const domain = h('span', { class: 'item-domain', title: item.urls.length > 0 ? item.urls.join('\n') : '无 URL（仅可搜索）' }, domainText);

    const sub = h(
      'div',
      { class: 'item-sub' },
      h('span', { class: 'item-username', title: item.username || '无用户名' }, item.username || '无用户名'),
      item.vault ? h('span', { class: 'item-vault', title: 'Vault：' + item.vault }, item.vault) : null,
    );

    card.appendChild(h('div', { class: 'item-head' }, titleRow, domain));
    card.appendChild(sub);

    if (item.totp) {
      const label = item.totp.issuer ? 'TOTP 验证码：' + item.totp.issuer : 'TOTP 验证码';
      const totpRow = h(
        'div',
        { class: 'totp-row', tabindex: '0', role: 'group', 'aria-label': label + '，点击或聚焦以刷新', dataset: { totpRow: '1' } },
        h('span', { class: 'totp-code pending', 'aria-live': 'polite' }, '······'),
        h(
          'span',
          { class: 'totp-timer', 'aria-hidden': 'true' },
          h('span', { class: 'totp-bar' }, h('span', { class: 'totp-fill' })),
          h('span', { class: 'totp-count' }, '--s'),
        ),
        h(
          'span',
          { class: 'totp-actions' },
          h('button', { type: 'button', class: 'btn btn-ghost btn-xs', dataset: { action: 'copy-totp' }, title: '复制当前验证码', 'aria-label': '复制验证码' }, '复制'),
          h('button', { type: 'button', class: 'btn btn-ghost btn-xs', dataset: { action: 'fill-totp' }, title: '填入当前页面的验证码输入框', 'aria-label': '填入验证码' }, '填入'),
        ),
      );
      card.appendChild(totpRow);
    }

    const actions = h(
      'div',
      { class: 'item-actions' },
      h(
        'button',
        { type: 'button', class: 'btn btn-primary btn-xs', dataset: { action: 'fill-credentials' }, title: '填充用户名和密码（不自动提交）' },
        '填充账号',
      ),
      h('button', { type: 'button', class: 'btn btn-ghost btn-xs', dataset: { action: 'copy-username' }, title: '复制用户名' }, '复制用户名'),
      h('button', { type: 'button', class: 'btn btn-ghost btn-xs', dataset: { action: 'copy-password' }, title: '复制密码' }, '复制密码'),
    );
    card.appendChild(actions);
    return card;
  }

  private async handleItemAction(action: string, itemId: string): Promise<void> {
    const item = this.payload?.items.find((entry) => entry.id === itemId);
    if (!item) return;
    if (action === 'copy-username') {
      if (!item.username) {
        toast('该条目没有用户名', 'info');
        return;
      }
      const ok = await copyToClipboard(item.username);
      toast(ok ? '用户名已复制' : '复制失败，请检查剪贴板权限', ok ? 'success' : 'error');
      return;
    }
    if (action === 'copy-password') {
      if (!item.password) {
        toast('该条目没有密码', 'info');
        return;
      }
      const ok = await copyToClipboard(item.password);
      toast(ok ? '密码已复制' : '复制失败，请检查剪贴板权限', ok ? 'success' : 'error');
      return;
    }
    if (action === 'copy-totp') {
      if (!item.totp) return;
      try {
        const snapshot = await generateTotpNow(item.totp);
        const ok = await copyToClipboard(snapshot.code);
        await this.refreshTotpForItem(item.id, true);
        toast(ok ? '验证码已复制' : '复制失败，请检查剪贴板权限', ok ? 'success' : 'error');
      } catch {
        toast('无法生成验证码', 'error');
      }
      return;
    }
    if (action === 'fill-credentials') {
      if (!item.username && !item.password) {
        toast('该条目没有可填充的账号或密码', 'info');
        return;
      }
      const result = await executeFill({ mode: 'credentials', username: item.username, password: item.password });
      const message = fillResultMessage(result, 'credentials');
      toast(message.text, message.kind);
      return;
    }
    if (action === 'fill-totp') {
      if (!item.totp) return;
      try {
        const snapshot = await generateTotpNow(item.totp);
        const result = await executeFill({ mode: 'totp', totp: snapshot.code });
        const message = fillResultMessage(result, 'totp');
        toast(message.text, message.kind);
        if (result.ok) await this.refreshTotpForItem(item.id, true);
      } catch {
        toast('无法生成验证码', 'error');
      }
    }
  }

  private async refreshTotpForItem(itemId: string, force: boolean): Promise<void> {
    if (!this.payload) return;
    const item = this.payload.items.find((entry) => entry.id === itemId);
    if (!item?.totp) return;
    const card = this.root.querySelector<HTMLElement>('.item-card[data-item-id="' + CSS.escape(itemId) + '"]');
    const row = card?.querySelector<HTMLElement>('[data-totp-row]');
    if (!row) return;
    this.updateTotpRow(row, item, Date.now(), force);
  }

  private updateTotpRows(force: boolean, nowMs: number): void {
    if (!this.payload) return;
    const rows = this.root.querySelectorAll<HTMLElement>('[data-totp-row]');
    rows.forEach((row) => {
      const card = row.closest<HTMLElement>('[data-item-id]');
      const itemId = card?.dataset.itemId;
      if (!itemId) return;
      const item = this.payload?.items.find((entry) => entry.id === itemId);
      if (!item?.totp) return;
      this.updateTotpRow(row, item, nowMs, force);
    });
  }

  private updateTotpRow(row: HTMLElement, item: VaultItem, nowMs: number, force: boolean): void {
    const totp = item.totp;
    if (!totp) return;
    const epochSeconds = Math.floor(nowMs / 1000);
    const counter = Math.floor(epochSeconds / totp.period);
    const elapsed = ((epochSeconds % totp.period) + totp.period) % totp.period;
    const remaining = totp.period - elapsed;
    const count = row.querySelector<HTMLElement>('.totp-count');
    if (count) count.textContent = remaining + 's';
    const fill = row.querySelector<HTMLElement>('.totp-fill');
    if (fill) fill.style.width = Math.round((remaining / totp.period) * 100) + '%';
    row.classList.toggle('expiring', remaining <= 5);

    const codeElement = row.querySelector<HTMLElement>('.totp-code');
    if (!codeElement) return;
    if (!force && codeElement.dataset.counter === String(counter)) return;

    const sequence = String(Number(row.dataset.totpSeq ?? '0') + 1);
    row.dataset.totpSeq = sequence;
    codeElement.dataset.counter = String(counter);
    codeElement.classList.add('pending');
    codeElement.textContent = '······';

    void generateTotpCode(totp, epochSeconds)
      .then((code) => {
        if (!row.isConnected || row.dataset.totpSeq !== sequence) return;
        const live = row.querySelector<HTMLElement>('.totp-code');
        if (!live) return;
        live.textContent = code;
        live.dataset.counter = String(counter);
        live.classList.remove('pending');
      })
      .catch(() => {
        if (!row.isConnected || row.dataset.totpSeq !== sequence) return;
        const live = row.querySelector<HTMLElement>('.totp-code');
        if (!live) return;
        live.textContent = '不可用';
        live.dataset.counter = '';
        live.classList.remove('pending');
      });
  }

  // ---------------------------------------------------------------------------
  // Import view
  // ---------------------------------------------------------------------------

  private openImport(returnView: 'vault' | 'settings'): void {
    this.importReturnView = returnView;
    this.importState = null;
    this.view = 'import';
    this.render();
  }

  private leaveImport(): void {
    this.importState = null;
    this.view = this.importReturnView;
    this.render();
  }

  private mountImport(app: HTMLElement): void {
    app.appendChild(
      topbar({
        back: () => this.leaveImport(),
        title: '导入 CSV',
        right: [lockButton(() => void this.lock('manual'))],
      }),
    );
    app.appendChild(this.renderImport());
  }

  private recomputePreview(): void {
    const state = this.importState;
    if (!state || !this.payload) return;
    state.preview = null;
    if (!state.text || !state.providerId) {
      state.error = state.text ? null : state.error;
      return;
    }
    const provider = getProvider(state.providerId);
    if (!provider) return;
    try {
      state.preview = buildImportPreview({
        text: state.text,
        fileName: state.fileName,
        provider,
        existingItems: this.payload.items,
        batchId: globalThis.crypto.randomUUID(),
        importedAt: new Date().toISOString(),
      });
      state.error = null;
    } catch {
      state.error = '解析 CSV 时发生错误，请检查文件内容后重试。';
    }
  }

  private renderImport(): HTMLElement {
    const content = h('div', { class: 'content' });
    content.appendChild(
      h(
        'div',
        { class: 'notice notice-info' },
        icon('shield', 15),
        h('div', {}, h('strong', {}, '仅在本机解析'), h('p', {}, '手动选择 CSV 文件；Crypt 不读取剪贴板，也不会上传或联网。')),
      ),
    );

    const state = this.importState;
    let fileInput: HTMLInputElement | null = null;
    const chooseButton = h(
      'button',
      { type: 'button', class: 'btn btn-secondary file-button', onclick: () => fileInput?.click() },
      icon('upload', 14),
      state ? '更换 CSV 文件' : '选择 CSV 文件',
    );
    fileInput = h('input', {
      type: 'file',
      accept: '.csv,text/csv',
      class: 'hidden',
      'aria-hidden': 'true',
      tabindex: '-1',
    }) as HTMLInputElement;
    fileInput.addEventListener('change', () => {
      const input = fileInput;
      if (!input) return;
      const file = input.files?.[0];
      input.value = '';
      if (!file) return;
      void this.loadImportFile(file);
    });

    const fileMeta = h(
      'div',
      { class: 'file-meta' },
      h('div', { class: 'file-name', title: state?.fileName ?? '' }, state ? state.fileName : '尚未选择文件'),
      h('div', { class: 'file-sub' }, state ? formatFileSize(state.sizeBytes) + ' · 仅保存在内存中' : '支持 Apple Passwords 与 Proton Pass 导出的 CSV'),
    );
    content.appendChild(h('div', { class: 'card' }, h('div', { class: 'file-row' }, chooseButton, fileMeta), fileInput));

    if (!state) {
      content.appendChild(privacyNote('解析 → 预览 → 确认后才会一次性加密写入本地保险库。'));
      return content;
    }

    if (state.error) {
      content.appendChild(h('p', { class: 'error-text', role: 'alert' }, state.error));
    }

    if (!state.text) return content;

    const detection = state.detection;
    const autoId = detection?.autoSelectedProviderId ?? null;
    const selectedConfidence = detection?.detections.find((entry) => entry.provider.id === state.providerId)?.confidence;
    const autoConfidence = autoId ? detection?.detections.find((entry) => entry.provider.id === autoId)?.confidence : undefined;

    const providerCard = h('div', { class: 'card' });
    const select = h('select', { class: 'select', 'aria-label': '选择 Provider' }) as HTMLSelectElement;
    select.appendChild(h('option', { value: '' }, '请选择 Provider'));
    for (const provider of PROVIDERS) {
      const confidence = detection?.detections.find((entry) => entry.provider.id === provider.id)?.confidence;
      const suffix = confidence && confidence >= 0.6 ? '（' + Math.round(confidence * 100) + '%）' : '';
      select.appendChild(h('option', { value: provider.id }, provider.displayName + suffix));
    }
    select.value = state.providerId;
    select.addEventListener('change', () => {
      state.providerId = select.value;
      this.recomputePreview();
      this.render();
    });

    const detectStatus = autoId
      ? state.providerId === autoId
        ? h(
            'div',
            { class: 'detect-row' },
            h('span', { class: 'badge badge-active' }, icon('check', 10), '自动识别'),
            h('span', { class: 'hint', style: 'margin:0' }, providerLabel(autoId) + ' · 置信度 ' + Math.round((autoConfidence ?? 0) * 100) + '%'),
          )
        : h(
            'div',
            { class: 'detect-row' },
            h('span', { class: 'badge badge-neutral' }, '手动选择'),
            h('span', { class: 'hint', style: 'margin:0' }, autoId ? '自动识别结果为 ' + providerLabel(autoId) + '，可随时改回。' : ''),
          )
      : state.providerId
        ? h(
            'div',
            { class: 'detect-row' },
            h('span', { class: 'badge badge-neutral' }, '手动选择'),
            h('span', { class: 'hint', style: 'margin:0' }, '自动识别未通过，已手动选择 ' + providerLabel(state.providerId) + '。'),
          )
        : h(
            'div',
            { class: 'detect-row' },
            h('span', { class: 'badge badge-conflict' }, icon('alert', 10), '需要手动选择'),
            h('span', { class: 'hint', style: 'margin:0' }, detection?.detections.length === 0 ? '无法识别此 CSV 的 Provider，请手动选择。' : '自动识别置信度不足，请手动选择 Provider。'),
          );

    providerCard.appendChild(h('div', { class: 'section-title', style: 'margin-top:0' }, 'Provider'));
    providerCard.appendChild(select);
    providerCard.appendChild(detectStatus);
    if (state.providerId) {
      const confidenceText = selectedConfidence !== undefined ? ' · 匹配置信度 ' + Math.round(selectedConfidence * 100) + '%' : '';
      providerCard.appendChild(h('p', { class: 'hint' }, providerDescription(state.providerId) + confidenceText));
    }
    content.appendChild(providerCard);

    if (!state.preview) {
      if (state.providerId) content.appendChild(h('p', { class: 'hint' }, state.error ? '请修正文件或重新选择 Provider。' : '正在等待解析结果…'));
      return content;
    }

    const preview = state.preview;
    const previewCard = h('div', { class: 'card' });
    if (!preview.canCommit) {
      previewCard.appendChild(
        h(
          'div',
          { class: 'notice notice-danger', style: 'margin-bottom:8px' },
          icon('alert', 16),
          h('div', {}, h('strong', {}, '无法导入此文件'), h('p', {}, '没有写入任何数据。请修正以下问题，或更换文件 / Provider。')),
        ),
      );
      if (preview.issues.length > 0) previewCard.appendChild(buildIssues(preview.issues, 20));
      content.appendChild(previewCard);
      content.appendChild(privacyNote('解析问题未解决前不会改动现有保险库。'));
      return content;
    }

    const stats = preview.stats;
    const grid = h(
      'div',
      { class: 'stats-grid' },
      statCell('新增', stats.added, 'stat-added'),
      statCell('更新', stats.updated, 'stat-updated'),
      statCell('删除', stats.deleted, 'stat-deleted'),
      statCell('重复合并', stats.merged, 'stat-merged', false),
      statCell('冲突', stats.conflicts, 'stat-conflicts'),
      statCell('跳过/失败', stats.skipped, 'stat-skipped'),
    );
    previewCard.appendChild(h('div', { class: 'section-title', style: 'margin-top:0' }, '导入预览', h('span', { class: 'muted', style: 'font-weight:500' }, preview.providerName)));
    previewCard.appendChild(grid);
    previewCard.appendChild(
      h(
        'p',
        { class: 'stats-caption' },
        '解析 ' + stats.parsed + ' 条有效记录 / ' + preview.rowCount + ' 行数据 · 警告 ' + stats.warnings + ' 条',
      ),
    );
    const snapshotNotice = h(
      'div',
      { class: 'notice ' + (stats.deleted > 0 ? 'notice-warn' : 'notice-info'), style: 'margin:9px 0 0' },
      icon(stats.deleted > 0 ? 'alert' : 'info', 15),
      h(
        'div',
        {},
        h('strong', {}, '全量快照替换'),
        h(
          'p',
          {},
          '将以本次文件替换「' + preview.providerName + '」的现有条目；本次导出中不存在的旧条目会被删除' +
            (stats.deleted > 0 ? '（本次删除 ' + stats.deleted + ' 条）。' : '。'),
        ),
      ),
    );
    previewCard.appendChild(snapshotNotice);

    if (preview.conflicts.length > 0) {
      const block = h('div', { class: 'preview-block' });
      block.appendChild(h('h3', {}, '冲突（保留多条，不覆盖）'));
      const list = h('div', { class: 'conflict-list' });
      for (const group of preview.conflicts) {
        const groupEl = h('div', { class: 'conflict-group' });
        groupEl.appendChild(
          h(
            'div',
            { class: 'conflict-head' },
            h('span', { class: 'conflict-domain' }, group.registrableDomain),
            h('span', { class: 'conflict-user' }, group.username || '无用户名'),
          ),
        );
        for (const entry of group.entries) {
          const metaParts = [entry.providers.map(providerLabel).join(' + ')];
          if (entry.row !== undefined) metaParts.push('第 ' + entry.row + ' 行');
          groupEl.appendChild(
            h(
              'div',
              { class: 'conflict-entry' },
              h('span', { class: 'badge ' + (entry.incoming ? 'badge-accent' : 'badge-neutral') }, entry.incoming ? '本次导入' : '已有'),
              h('span', { class: 'conflict-entry-title', title: entry.title }, entry.title),
              h('span', { class: 'conflict-entry-meta' }, metaParts.join(' · ')),
            ),
          );
        }
        list.appendChild(groupEl);
      }
      block.appendChild(list);
      previewCard.appendChild(block);
    }

    if (preview.deleted.length > 0) {
      const block = h('div', { class: 'preview-block' });
      block.appendChild(h('h3', {}, '将删除的旧条目（' + preview.deleted.length + '）'));
      for (const detail of preview.deleted.slice(0, MAX_PREVIEW_ROWS)) {
        const meta = [detail.registrableDomain, detail.username].filter(Boolean).join(' · ');
        block.appendChild(h('div', { class: 'change-row' }, h('span', { class: 'change-title', title: detail.title }, detail.title), h('span', { class: 'change-meta' }, meta)));
      }
      if (preview.deleted.length > MAX_PREVIEW_ROWS) {
        block.appendChild(h('p', { class: 'more-line' }, '另有 ' + (preview.deleted.length - MAX_PREVIEW_ROWS) + ' 条未显示。'));
      }
      previewCard.appendChild(block);
    }

    if (preview.added.length > 0 || preview.updated.length > 0) {
      const details = h('details', { class: 'fold', open: true });
      details.appendChild(
        h('summary', {}, '变更明细（新增 ' + preview.added.length + ' · 更新 ' + preview.updated.length + '）'),
      );
      const body = h('div', { class: 'fold-body' });
      if (preview.added.length > 0) {
        const group = h('div', { class: 'change-group' });
        group.appendChild(h('div', { class: 'change-group-title' }, '新增'));
        for (const detail of preview.added.slice(0, MAX_PREVIEW_ROWS)) {
          const meta = [detail.registrableDomain, detail.username].filter(Boolean).join(' · ') || (detail.provider ? providerLabel(detail.provider) : '');
          group.appendChild(h('div', { class: 'change-row' }, h('span', { class: 'change-title', title: detail.title }, detail.title), h('span', { class: 'change-meta' }, meta || '无站点')));
        }
        if (preview.added.length > MAX_PREVIEW_ROWS) {
          group.appendChild(h('p', { class: 'more-line' }, '另有 ' + (preview.added.length - MAX_PREVIEW_ROWS) + ' 条新增未显示。'));
        }
        body.appendChild(group);
      }
      if (preview.updated.length > 0) {
        const group = h('div', { class: 'change-group' });
        group.appendChild(h('div', { class: 'change-group-title' }, '更新'));
        for (const detail of preview.updated.slice(0, MAX_PREVIEW_ROWS)) {
          const tags = h('span', { class: 'change-tags' });
          for (const change of detail.changes) tags.appendChild(h('span', { class: 'tag' }, change));
          group.appendChild(h('div', { class: 'change-row' }, h('span', { class: 'change-title', title: detail.title }, detail.title), tags));
        }
        if (preview.updated.length > MAX_PREVIEW_ROWS) {
          group.appendChild(h('p', { class: 'more-line' }, '另有 ' + (preview.updated.length - MAX_PREVIEW_ROWS) + ' 条更新未显示。'));
        }
        body.appendChild(group);
      }
      details.appendChild(body);
      previewCard.appendChild(details);
    } else if (preview.issues.length === 0 && preview.deleted.length === 0 && preview.conflicts.length === 0) {
      previewCard.appendChild(h('p', { class: 'hint' }, '没有条目变更；相同的有效记录会被合并为重复项。'));
    }

    if (preview.issues.length > 0) {
      const block = h('div', { class: 'preview-block' });
      block.appendChild(h('h3', {}, '警告与跳过（' + preview.issues.length + '）'));
      block.appendChild(buildIssues(preview.issues, 20));
      previewCard.appendChild(block);
    }

    const commitError = h('p', { class: 'error-text hidden', role: 'alert' });
    const cancelButton = h(
      'button',
      { type: 'button', class: 'btn btn-secondary', onclick: () => this.leaveImport() },
      '取消',
    );
    const confirmButton = h(
      'button',
      {
        type: 'button',
        class: 'btn btn-primary',
        onclick: () => void this.confirmImport(preview, confirmButton, commitError),
      },
      icon('check', 14),
      '确认导入',
    );
    previewCard.appendChild(commitError);
    previewCard.appendChild(h('div', { class: 'preview-actions' }, cancelButton, confirmButton));
    content.appendChild(previewCard);
    content.appendChild(privacyNote('确认后将在内存中完成最终合并，再以新随机 IV 加密并原子替换 IndexedDB 中的单条记录。'));
    return content;
  }

  private async loadImportFile(file: File): Promise<void> {
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      this.importState = {
        text: '',
        fileName: file.name,
        sizeBytes: file.size,
        detection: null,
        providerId: '',
        preview: null,
        error: '文件过大（最大 20 MB），未读取。',
      };
      this.render();
      return;
    }
    try {
      const text = await file.text();
      const detection = detectCsvText(text);
      this.importState = {
        text,
        fileName: file.name,
        sizeBytes: file.size,
        detection,
        providerId: detection.autoSelectedProviderId ?? '',
        preview: null,
        error: null,
      };
      this.recomputePreview();
      this.render();
    } catch {
      this.importState = {
        text: '',
        fileName: file.name,
        sizeBytes: file.size,
        detection: null,
        providerId: '',
        preview: null,
        error: '无法读取此文件，请确认它是 UTF-8 编码的 CSV。',
      };
      this.render();
    }
  }

  private async confirmImport(preview: ImportPreview, button: HTMLButtonElement, errorElement: HTMLElement): Promise<void> {
    if (!this.payload || !this.record || !this.keyBytes) return;
    setFormError(errorElement, null);
    button.disabled = true;
    button.textContent = '正在加密写入…';
    await new Promise<void>((resolve) => window.setTimeout(resolve, 20));
    try {
      const now = new Date().toISOString();
      const nextPayload = applyImportToPayload(this.payload, preview, now);
      const { record: nextRecord, payload: savedPayload } = await resealVault(this.record, nextPayload, this.keyBytes, now);
      await writeVaultRecord(nextRecord);
      // Only update in-memory state after the single-record transaction committed.
      this.record = nextRecord;
      this.payload = savedPayload;
      this.importState = null;
      this.query = '';
      this.view = 'vault';
      this.render();
      const stats = preview.stats;
      toast('导入完成：新增 ' + stats.added + ' · 更新 ' + stats.updated + ' · 删除 ' + stats.deleted, 'success', 3200);
    } catch {
      button.disabled = false;
      button.textContent = '确认导入';
      setFormError(errorElement, '导入失败：无法加密或写入本地存储，原保险库未改变。');
    }
  }

  // ---------------------------------------------------------------------------
  // Settings view
  // ---------------------------------------------------------------------------

  private renderSettings(): DocumentFragment {
    const fragment = document.createDocumentFragment();
    fragment.appendChild(
      topbar({
        back: () => {
          this.changePasswordOpen = false;
          this.view = 'vault';
          this.render();
        },
        title: '设置',
        right: [lockButton(() => void this.lock('manual'))],
      }),
    );
    const content = h('div', { class: 'content' });
    const payload = this.payload;
    if (!payload) return fragment;

    // Last import
    const last = payload.lastImport;
    content.appendChild(h('div', { class: 'section-title' }, '最近一次导入'));
    const importCard = h('div', { class: 'card' });
    if (last) {
      importCard.appendChild(
        h(
          'div',
          { class: 'last-import-head' },
          h(
            'div',
            {},
            h('div', { class: 'last-import-provider' }, last.providerName),
            h('div', { class: 'last-import-time' }, formatDateTime(last.importedAt) + ' · ' + last.fileName),
          ),
          h(
            'button',
            { type: 'button', class: 'btn btn-secondary btn-sm', onclick: () => this.openImport('settings') },
            icon('refresh', 13),
            '重新导入',
          ),
        ),
      );
      importCard.appendChild(
        h(
          'div',
          { class: 'stats-grid' },
          statCell('新增', last.stats.added, 'stat-added'),
          statCell('更新', last.stats.updated, 'stat-updated'),
          statCell('删除', last.stats.deleted, 'stat-deleted'),
          statCell('重复合并', last.stats.merged, 'stat-merged', false),
          statCell('冲突', last.stats.conflicts, 'stat-conflicts'),
          statCell('跳过/失败', last.stats.skipped, 'stat-skipped'),
        ),
      );
      const issueCount = last.issues.length + (last.omittedIssues ?? 0);
      if (issueCount > 0) {
        importCard.appendChild(h('p', { class: 'stats-caption' }, '本次导入包含 ' + issueCount + ' 条警告或跳过记录（敏感内容不会写入导入摘要）。'));
      }
    } else {
      importCard.appendChild(h('p', { class: 'hint', style: 'margin:0 0 9px' }, '尚未导入 CSV 文件。'));
      importCard.appendChild(
        h(
          'button',
          { type: 'button', class: 'btn btn-primary btn-sm', onclick: () => this.openImport('settings') },
          icon('upload', 13),
          '导入 CSV',
        ),
      );
    }
    content.appendChild(importCard);

    // Security
    content.appendChild(h('div', { class: 'section-title' }, '安全'));
    const securityCard = h('div', { class: 'card' });
    const autoLockSelect = h('select', { class: 'select', 'aria-label': '自动锁定时间' }) as HTMLSelectElement;
    for (const ms of AUTO_LOCK_OPTIONS_MS) {
      autoLockSelect.appendChild(h('option', { value: String(ms) }, String(ms / 60000) + ' 分钟'));
    }
    autoLockSelect.value = String(this.settings.autoLockMs);
    autoLockSelect.addEventListener('change', () => {
      void this.updateAutoLock(Number(autoLockSelect.value));
    });
    securityCard.appendChild(
      h(
        'div',
        { class: 'setting-row' },
        h(
          'div',
          { class: 'setting-main' },
          h('div', { class: 'setting-label' }, '自动锁定'),
          h('div', { class: 'setting-desc' }, '空闲超过该时长后自动锁定（默认 5 分钟）。'),
        ),
        h('div', { class: 'setting-control' }, autoLockSelect),
      ),
    );
    securityCard.appendChild(
      h(
        'div',
        { class: 'setting-row' },
        h(
          'div',
          { class: 'setting-main' },
          h('div', { class: 'setting-label' }, '修改主口令'),
          h('div', { class: 'setting-desc' }, '使用新随机 salt 和新密钥原子重加密整个保险库。'),
        ),
        h(
          'div',
          { class: 'setting-control' },
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn-secondary btn-sm',
              onclick: () => {
                this.changePasswordOpen = !this.changePasswordOpen;
                this.render();
              },
            },
            this.changePasswordOpen ? '收起' : '修改',
          ),
        ),
      ),
    );
    if (this.changePasswordOpen) securityCard.appendChild(this.buildChangePasswordForm());
    content.appendChild(securityCard);

    // Data
    content.appendChild(h('div', { class: 'section-title' }, '数据'));
    const dataCard = h(
      'div',
      { class: 'card' },
      h(
        'div',
        { class: 'setting-row' },
        h(
          'div',
          { class: 'setting-main' },
          h('div', { class: 'setting-label' }, '清空保险库'),
          h('div', { class: 'setting-desc' }, '删除本地加密保险库与主口令，包括全部条目和导入记录。无法恢复。'),
        ),
        h(
          'div',
          { class: 'setting-control' },
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn-outline-danger btn-sm',
              onclick: async () => {
                const ok = await confirmDialog({
                  title: '清空保险库？',
                  body: '此操作会永久删除本地加密保险库和主口令。所有条目、TOTP 与导入记录都将丢失，且无法恢复。',
                  requireAck: true,
                  ackLabel: '我明白清空后数据无法恢复',
                  confirmLabel: '永久清空',
                  danger: true,
                });
                if (ok) await this.resetVault();
              },
            },
            '清空…',
          ),
        ),
      ),
    );
    content.appendChild(dataCard);

    // Providers
    content.appendChild(h('div', { class: 'section-title' }, 'Provider'));
    const providerCard = h('div', { class: 'card' });
    const providerList = h('div', { class: 'provider-list' });
    for (const provider of PROVIDERS) {
      providerList.appendChild(
        h(
          'div',
          { class: 'provider-row' },
          h(
            'div',
            {},
            h('div', { class: 'provider-name' }, provider.displayName),
            h('div', { class: 'provider-desc' }, providerDescription(provider.id)),
          ),
          h('span', { class: 'badge badge-active' }, '已支持'),
        ),
      );
    }
    for (const provider of PLANNED_PROVIDERS) {
      providerList.appendChild(
        h(
          'div',
          { class: 'provider-row' },
          h(
            'div',
            {},
            h('div', { class: 'provider-name' }, provider.displayName),
            h('div', { class: 'provider-desc' }, providerDescription(provider.id)),
          ),
          h('span', { class: 'badge badge-planned' }, '预留'),
        ),
      );
    }
    providerCard.appendChild(providerList);
    content.appendChild(providerCard);

    // About
    content.appendChild(h('div', { class: 'section-title' }, '关于'));
    let version = '0.1.0';
    try {
      version = chrome.runtime.getManifest().version;
    } catch {
      // Keep the fallback version.
    }
    content.appendChild(
      h(
        'div',
        { class: 'card' },
        h(
          'div',
          { class: 'about-lines' },
          h('div', {}, 'Crypt ' + version),
          h('div', {}, 'Argon2id v1（64 MiB · 3 次迭代）· AES-256-GCM · IndexedDB'),
          h('div', {}, '数据仅保存在本机；扩展不发起任何网络请求。'),
        ),
      ),
    );

    fragment.appendChild(content);
    return fragment;
  }

  private buildChangePasswordForm(): HTMLElement {
    const oldField = createPasswordField('当前主口令', { autocomplete: 'current-password' });
    const newField = createPasswordField('新主口令', { autocomplete: 'new-password', placeholder: '至少 ' + MIN_MASTER_PASSPHRASE_LENGTH + ' 个字符' });
    const confirmField = createPasswordField('确认新主口令', { autocomplete: 'new-password' });
    const error = h('p', { class: 'error-text hidden', role: 'alert' });
    const submit = h('button', { type: 'submit', class: 'btn btn-primary btn-sm' }, '更新主口令');
    const cancel = h(
      'button',
      {
        type: 'button',
        class: 'btn btn-secondary btn-sm',
        onclick: () => {
          this.changePasswordOpen = false;
          this.render();
        },
      },
      '取消',
    );
    const form = h(
      'form',
      { class: 'inline-form', novalidate: true },
      oldField.field,
      newField.field,
      confirmField.field,
      error,
      h('div', { class: 'form-actions' }, cancel, submit),
    );
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      setFormError(error, null);
      const oldPass = oldField.input.value;
      const newPass = newField.input.value;
      if (!oldPass) {
        setFormError(error, '请输入当前主口令。');
        oldField.input.focus();
        return;
      }
      try {
        assertValidNewPassphrase(newPass);
      } catch (err) {
        setFormError(error, err instanceof Error ? err.message : '新主口令不符合要求。');
        newField.input.focus();
        return;
      }
      if (newPass !== confirmField.input.value) {
        setFormError(error, '两次输入的新主口令不一致。');
        confirmField.input.focus();
        return;
      }
      if (newPass === oldPass) {
        setFormError(error, '新主口令不能与当前主口令相同。');
        newField.input.focus();
        return;
      }
      submit.disabled = true;
      submit.textContent = '正在重加密…';
      void (async () => {
        try {
          await this.changeMasterPassphrase(oldPass, newPass);
        } catch (err) {
          let message = '修改失败：无法加密或写入本地存储，原主口令仍然有效。';
          if (err instanceof VaultAuthError) message = '当前主口令错误，或保险库数据已损坏。';
          else if (err instanceof KdfParamsError || err instanceof VaultFormatError) message = err.message;
          setFormError(error, message);
          submit.disabled = false;
          submit.textContent = '更新主口令';
        }
      })();
    });
    return form;
  }

  private async changeMasterPassphrase(oldPassphrase: string, newPassphrase: string): Promise<void> {
    const current = this.record;
    if (!current) throw new Error('保险库尚未解锁。');
    await new Promise<void>((resolve) => window.setTimeout(resolve, 20));
    const result = await reencryptVaultRecord(current, oldPassphrase, newPassphrase);
    try {
      await writeVaultRecord(result.record);
    } catch (error) {
      result.key.fill(0);
      throw error;
    }
    // Atomic replacement committed: swap in the new key, payload and record.
    if (this.keyBytes) this.keyBytes.fill(0);
    this.record = result.record;
    this.payload = result.payload;
    this.keyBytes = result.key;
    await this.startSession(result.key);
    this.changePasswordOpen = false;
    this.render();
    toast('主口令已更新', 'success', 2200);
  }

  private async updateAutoLock(autoLockMs: number): Promise<void> {
    this.settings = sanitizeSettings({ autoLockMs });
    try {
      await saveSettings(this.settings);
    } catch {
      toast('无法保存自动锁定设置', 'error');
      return;
    }
    if (this.session && this.isUnlocked()) {
      const now = Date.now();
      const next = touchSession(this.session, now, this.settings.autoLockMs);
      this.session = next;
      this.lastTouchPersist = now;
      try {
        await writeSession(next);
      } catch {
        // In-memory timeout still applies while this popup is open.
      }
      void chrome.runtime.sendMessage({ type: MSG_ACTIVITY }).catch(() => {});
    }
    toast('自动锁定已设为 ' + String(this.settings.autoLockMs / 60000) + ' 分钟', 'success', 1600);
  }
}

const root = document.getElementById('app');
if (root) {
  const app = new CryptApp(root);
  void app.init();
}
