import { buildImportPreview, detectCsvText } from '../core/import/preview';
import type { CsvDetectionResult, ImportPreview } from '../core/import/preview';
import { groupItemsByDomain } from '../core/group';
import { conflictingItemIds, type ImportIssue, type VaultItem, type VaultPayload } from '../core/model';
import { getProvider, PROVIDERS } from '../core/providers';
import { clearStoredVault, readStoredVault, writeStoredVault } from '../core/storage/idb';
import { applyImportToPayload, createEmptyPayload, VaultFormatError } from '../core/vault';
import {
  clearElement,
  formatDateTime,
  h,
  icon,
  providerLabel,
} from './dom';

const MAX_IMPORT_FILE_BYTES = 20 * 1024 * 1024;
const MAX_VISIBLE_ISSUES = 30;

interface ImportUiState {
  text: string;
  fileName: string;
  sizeBytes: number;
  detection: CsvDetectionResult | null;
  providerId: string;
  preview: ImportPreview | null;
  error: string | null;
  busy: boolean;
}

interface StatusMessage {
  kind: 'success' | 'error';
  text: string;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function issueLocation(issue: ImportIssue): string {
  if (issue.row !== undefined) return '第 ' + issue.row + ' 行';
  if (issue.line !== undefined) return '第 ' + issue.line + ' 行';
  return '';
}

class PanelApp {
  private root: HTMLElement;
  private payload: VaultPayload | null = null;
  private importState: ImportUiState | null = null;
  private status: StatusMessage | null = null;
  private fatalError: string | null = null;
  private fileInput: HTMLInputElement;

  constructor(root: HTMLElement) {
    this.root = root;
    this.fileInput = h('input', {
      type: 'file',
      accept: '.csv,text/csv',
      class: 'hidden',
      'aria-hidden': 'true',
      tabindex: '-1',
    }) as HTMLInputElement;
    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      this.fileInput.value = '';
      if (file) void this.loadImportFile(file);
    });
    document.body.appendChild(this.fileInput);
  }

  async init(): Promise<void> {
    clearElement(this.root);
    this.root.appendChild(h('div', { class: 'loading-view' }, '正在加载…'));
    this.fatalError = null;
    try {
      this.payload = await readStoredVault();
    } catch (error) {
      this.fatalError = error instanceof VaultFormatError ? error.message : '无法读取本地保险库数据。';
    }
    this.render();
  }

  private render(): void {
    clearElement(this.root);
    if (this.fatalError) {
      this.root.appendChild(this.buildFatal());
      return;
    }
    const page = h('div', { class: 'page' });
    page.appendChild(this.buildHeader());
    page.appendChild(h('main', { class: 'layout' }, this.buildImportCard(), this.buildVaultCard()));
    page.appendChild(
      h('footer', { class: 'page-footer' }, '仅保存在本机浏览器，未加密，不会联网。卸载扩展或清除扩展数据会丢失。'),
    );
    this.root.appendChild(page);
  }

  private buildHeader(): HTMLElement {
    const hasItems = (this.payload?.items.length ?? 0) > 0;
    return h(
      'header',
      { class: 'page-header' },
      h(
        'div',
        { class: 'brand-block' },
        h('span', { class: 'brand-mark' }, icon('shield', 22)),
        h('div', { class: 'brand-text' }, h('h1', {}, 'Crypt'), h('p', {}, '本地密码与验证码自动填充')),
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn-ghost-danger btn-sm',
          disabled: !hasItems,
          title: '清空已导入的全部记录',
          onclick: () => void this.clearVault(),
        },
        icon('trash', 14),
        '清空数据',
      ),
    );
  }

  private buildFatal(): HTMLElement {
    const page = h('div', { class: 'page' });
    page.appendChild(this.buildHeader());
    page.appendChild(
      h(
        'div',
        { class: 'card error-card' },
        h(
          'div',
          { class: 'note note-danger', style: 'margin-top:0' },
          icon('alert', 16),
          h('div', {}, h('strong', {}, '无法读取本地保险库数据'), h('div', {}, this.fatalError ?? '发生未知错误。')),
        ),
        h(
          'div',
          { class: 'error-actions' },
          h(
            'button',
            { type: 'button', class: 'btn btn-secondary btn-sm', onclick: () => void this.init() },
            icon('refresh', 14),
            '重试',
          ),
          h(
            'button',
            { type: 'button', class: 'btn btn-ghost-danger btn-sm', onclick: () => void this.clearVault() },
            icon('trash', 14),
            '清空数据',
          ),
        ),
      ),
    );
    return page;
  }

  private pickFile(): void {
    if (this.importState?.busy) return;
    this.fileInput.value = '';
    this.fileInput.click();
  }

  private async loadImportFile(file: File): Promise<void> {
    this.status = null;
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      this.importState = {
        text: '',
        fileName: file.name,
        sizeBytes: file.size,
        detection: null,
        providerId: '',
        preview: null,
        error: '文件过大（最大 20 MB），未读取。',
        busy: false,
      };
      this.render();
      return;
    }
    try {
      const text = await file.text();
      if (text.trim() === '') {
        this.importState = {
          text: '',
          fileName: file.name,
          sizeBytes: file.size,
          detection: null,
          providerId: '',
          preview: null,
          error: 'CSV 文件为空。',
          busy: false,
        };
        this.render();
        return;
      }
      const detection = detectCsvText(text);
      this.importState = {
        text,
        fileName: file.name,
        sizeBytes: file.size,
        detection,
        providerId: detection.autoSelectedProviderId ?? '',
        preview: null,
        error: null,
        busy: false,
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
        busy: false,
      };
      this.render();
    }
  }

  private recomputePreview(): void {
    const state = this.importState;
    if (!state) return;
    state.preview = null;
    if (!state.text || !state.providerId) {
      if (state.text) state.error = null;
      return;
    }
    const provider = getProvider(state.providerId);
    if (!provider) return;
    try {
      state.preview = buildImportPreview({
        text: state.text,
        fileName: state.fileName,
        provider,
        existingItems: this.payload?.items ?? [],
        batchId: globalThis.crypto.randomUUID(),
        importedAt: new Date().toISOString(),
      });
      state.error = null;
    } catch {
      state.preview = null;
      state.error = '解析 CSV 时发生错误，请检查文件内容。';
    }
  }

  private changeProvider(providerId: string): void {
    const state = this.importState;
    if (!state || state.busy) return;
    state.providerId = providerId;
    this.recomputePreview();
    this.render();
  }

  private cancelImport(): void {
    if (this.importState?.busy) return;
    this.importState = null;
    this.render();
  }

  private buildImportCard(): HTMLElement {
    const state = this.importState;
    const card = h('section', { class: 'card import-card' });

    if (this.status) {
      card.appendChild(
        h('div', { class: 'status status-' + this.status.kind, role: 'status' }, this.status.text),
      );
    }

    card.appendChild(
      h(
        'div',
        { class: 'card-head' },
        h('h2', {}, '导入 CSV'),
        h('span', { class: 'card-hint' }, 'Apple Passwords / Proton Pass'),
      ),
    );
    card.appendChild(
      h(
        'p',
        { class: 'lead' },
        '选择导出的 CSV 文件。文件只在本机解析，确认后才会写入浏览器本地保险库。',
      ),
    );

    card.appendChild(
      h(
        'div',
        { class: 'file-row' },
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-secondary',
            disabled: Boolean(state?.busy),
            onclick: () => this.pickFile(),
          },
          icon('upload', 15),
          state ? '更换 CSV 文件' : '选择 CSV 文件',
        ),
        h(
          'div',
          { class: 'file-meta' },
          h('div', { class: 'file-name', title: state?.fileName ?? '' }, state ? state.fileName : '尚未选择文件'),
          h(
            'div',
            { class: 'file-sub' },
            state ? formatFileSize(state.sizeBytes) : '仅支持 .csv，最大 20 MB',
          ),
        ),
      ),
    );

    if (!state) return card;

    if (state.error) {
      card.appendChild(
        h('div', { class: 'note note-danger' }, icon('alert', 16), h('div', {}, state.error)),
      );
    }

    if (!state.text) return card;

    const detection = state.detection;
    const autoId = detection?.autoSelectedProviderId ?? null;
    const selectId = 'provider-select';
    const select = h('select', { id: selectId, class: 'select' }) as HTMLSelectElement;
    select.appendChild(h('option', { value: '' }, '请选择 Provider'));
    for (const provider of PROVIDERS) {
      select.appendChild(h('option', { value: provider.id }, provider.displayName));
    }
    select.value = state.providerId;
    select.disabled = state.busy;
    select.addEventListener('change', () => this.changeProvider(select.value));

    let noteText: string;
    let noteClass = 'detect-note';
    if (autoId && state.providerId === autoId) {
      noteText = '已自动识别';
      noteClass += ' ok';
    } else if (autoId && state.providerId) {
      noteText = '已手动选择';
    } else if (autoId && !state.providerId) {
      noteText = '请选择 Provider';
      noteClass += ' warn';
    } else if (state.providerId) {
      noteText = '自动识别未通过，已手动选择';
    } else {
      noteText = '未识别，请手动选择';
      noteClass += ' warn';
    }

    card.appendChild(
      h(
        'div',
        { class: 'provider-row' },
        h('label', { for: selectId }, 'Provider'),
        select,
        h('span', { class: noteClass }, noteText),
      ),
    );

    if (state.preview) {
      card.appendChild(this.buildPreview(state, state.preview));
    } else if (state.providerId && !state.error) {
      card.appendChild(h('p', { class: 'preview-caption' }, '正在等待解析结果…'));
    }

    return card;
  }

  private stat(label: string, value: number, className: string): HTMLElement {
    return h(
      'span',
      { class: 'stat ' + className + (value === 0 ? ' sum-zero' : '') },
      h('b', {}, String(value)),
      label,
    );
  }

  private buildIssueRow(issue: ImportIssue): HTMLElement {
    const loc = issueLocation(issue);
    return h(
      'div',
      { class: 'issue issue-' + issue.level },
      icon(issue.level === 'error' ? 'alert' : 'info', 13),
      loc ? h('span', { class: 'issue-loc' }, loc) : null,
      h('span', { class: 'issue-msg' }, issue.message),
    );
  }

  private buildPreview(state: ImportUiState, preview: ImportPreview): HTMLElement {
    const wrap = h('div', { class: 'preview' });
    if (!preview.canCommit) {
      wrap.appendChild(
        h(
          'div',
          { class: 'note note-danger' },
          icon('alert', 16),
          h('div', {}, h('strong', {}, '无法导入此文件'), h('div', {}, '没有写入任何数据。请修正以下问题或更换文件。')),
        ),
      );
      const issues = [...preview.issues].sort((a, b) => (a.level === b.level ? 0 : a.level === 'error' ? -1 : 1));
      if (issues.length > 0) {
        const list = h('div', { class: 'details-list' });
        for (const issue of issues.slice(0, MAX_VISIBLE_ISSUES)) list.appendChild(this.buildIssueRow(issue));
        if (issues.length > MAX_VISIBLE_ISSUES) {
          list.appendChild(h('div', { class: 'preview-caption' }, '另有 ' + (issues.length - MAX_VISIBLE_ISSUES) + ' 条未显示。'));
        }
        wrap.appendChild(list);
      }
      return wrap;
    }

    const stats = preview.stats;
    const summary = h(
      'div',
      { class: 'import-summary' },
      this.stat('新增', stats.added, 'sum-added'),
      this.stat('更新', stats.updated, 'sum-updated'),
      this.stat('删除', stats.deleted, 'sum-deleted'),
      this.stat('冲突', stats.conflicts, 'sum-conflicts'),
      this.stat('合并', stats.merged, 'sum-merged'),
      stats.skipped > 0 ? this.stat('跳过/失败', stats.skipped, 'sum-skipped') : null,
    );
    wrap.appendChild(summary);
    wrap.appendChild(
      h(
        'p',
        { class: 'preview-caption' },
        preview.providerName +
          ' · 共解析 ' +
          stats.parsed +
          ' 条记录' +
          (stats.warnings > 0 ? ' · 提示 ' + stats.warnings + ' 条' : ''),
      ),
    );

    if (stats.deleted > 0) {
      wrap.appendChild(
        h(
          'div',
          { class: 'note note-warn' },
          icon('alert', 15),
          h(
            'div',
            {},
            preview.providerName +
              ' 按全量快照替换：本次导出中不存在的旧记录将被删除（' +
              stats.deleted +
              ' 条）。',
          ),
        ),
      );
    }

    if (preview.conflicts.length > 0) {
      const box = h('div', { class: 'conflict-box' });
      box.appendChild(
        h(
          'h3',
          { class: 'conflict-title' },
          icon('alert', 14),
          '冲突 ' + stats.conflicts + ' 条（保留多条，不会覆盖）',
        ),
      );
      for (const group of preview.conflicts) {
        const groupEl = h('div', { class: 'conflict-group' });
        groupEl.appendChild(
          h('div', { class: 'conflict-id' }, group.registrableDomain + ' · ' + (group.username || '无用户名')),
        );
        for (const entry of group.entries) {
          const meta = [entry.providers.map(providerLabel).join(' + ')];
          if (entry.row !== undefined) meta.push('第 ' + entry.row + ' 行');
          groupEl.appendChild(
            h(
              'div',
              { class: 'conflict-entry' },
              h('span', { class: 'pill ' + (entry.incoming ? 'pill-incoming' : 'pill-existing') }, entry.incoming ? '本次导入' : '已有'),
              h('span', { class: 'entry-title', title: entry.title }, entry.title),
              h('span', { class: 'entry-meta' }, meta.join(' · ')),
            ),
          );
        }
        box.appendChild(groupEl);
      }
      wrap.appendChild(box);
    }

    if (preview.deleted.length > 0) {
      const details = h('details', { class: 'details', open: true });
      details.appendChild(h('summary', {}, '将删除的旧记录（' + preview.deleted.length + '）'));
      const list = h('ul', { class: 'details-list' });
      for (const detail of preview.deleted) {
        const meta = [detail.registrableDomain, detail.username].filter(Boolean).join(' · ');
        list.appendChild(h('li', {}, detail.title + (meta ? ' — ' + meta : '')));
      }
      details.appendChild(list);
      wrap.appendChild(details);
    }

    if (preview.issues.length > 0) {
      const details = h('details', { class: 'details' });
      details.appendChild(h('summary', {}, '提示与跳过（' + preview.issues.length + '）'));
      const body = h('div', {});
      const issues = [...preview.issues].sort((a, b) => (a.level === b.level ? 0 : a.level === 'error' ? -1 : 1));
      for (const issue of issues.slice(0, MAX_VISIBLE_ISSUES)) body.appendChild(this.buildIssueRow(issue));
      if (issues.length > MAX_VISIBLE_ISSUES) {
        body.appendChild(h('div', { class: 'preview-caption' }, '另有 ' + (issues.length - MAX_VISIBLE_ISSUES) + ' 条未显示。'));
      }
      details.appendChild(body);
      wrap.appendChild(details);
    }

    const cancelButton = h(
      'button',
      { type: 'button', class: 'btn btn-secondary', disabled: state.busy, onclick: () => this.cancelImport() },
      '取消',
    );
    const confirmButton = h(
      'button',
      {
        type: 'button',
        class: 'btn btn-primary',
        disabled: state.busy,
        onclick: () => void this.confirmImport(preview),
      },
      icon('check', 15),
      state.busy ? '正在写入…' : '确认导入',
    );
    wrap.appendChild(h('div', { class: 'actions' }, cancelButton, confirmButton));
    return wrap;
  }

  private buildVaultCard(): HTMLElement {
    const items = this.payload?.items ?? [];
    const card = h('section', { class: 'card vault-card' });
    card.appendChild(
      h(
        'div',
        { class: 'card-head' },
        h('h2', {}, '保险库'),
        h('span', { class: 'count' }, '共 ' + items.length + ' 项'),
      ),
    );
    const last = this.payload?.lastImport ?? null;
    if (last) {
      card.appendChild(
        h('p', { class: 'last-import' }, '最近导入：' + last.providerName + ' · ' + formatDateTime(last.importedAt)),
      );
    }

    if (items.length === 0) {
      card.appendChild(
        h(
          'div',
          { class: 'empty' },
          h('div', { class: 'empty-icon' }, icon('shield', 20)),
          h('h3', {}, '尚未导入任何记录'),
          h('p', {}, '从左侧选择 CSV 文件并确认导入，之后在对应网站会自动填充。'),
        ),
      );
      return card;
    }

    const conflictIds = conflictingItemIds(items);
    const list = h('div', { class: 'item-list' });
    list.dataset.groups = '1';
    for (const group of groupItemsByDomain(items)) {
      const domainLabel = group.domain ?? '无站点';
      const groupEl = h('div', { class: 'domain-group', dataset: { domain: domainLabel } });
      groupEl.appendChild(
        h(
          'div',
          { class: 'domain-head' },
          h('span', { class: 'domain-name', title: group.domain ? '注册域（eTLD+1）：' + domainLabel : '没有 URL 或无法解析出注册域的记录' }, domainLabel),
          h('span', { class: 'domain-count' }, group.items.length + ' 个账号'),
        ),
      );
      const itemsEl = h('div', { class: 'domain-items' });
      for (const item of group.items) {
        itemsEl.appendChild(this.buildItemRow(item, conflictIds.has(item.id)));
      }
      groupEl.appendChild(itemsEl);
      list.appendChild(groupEl);
    }
    card.appendChild(list);
    return card;
  }

  private buildItemRow(item: VaultItem, conflict: boolean): HTMLElement {
    const hostText = item.hosts[0]
      ? item.hosts[0] + (item.hosts.length > 1 ? ' +' + (item.hosts.length - 1) : '')
      : '无站点';
    const titleRow = h('div', { class: 'item-title' }, h('span', { class: 'name', title: item.title }, item.title));
    if (conflict) {
      titleRow.appendChild(
        h('span', { class: 'pill pill-conflict', title: '同注册域与用户名，但密码或 TOTP 不同；可在网页账号选择器中切换' }, '冲突'),
      );
    }
    return h(
      'div',
      { class: 'item-row' },
      h(
        'div',
        { class: 'item-info' },
        titleRow,
        h(
          'div',
          { class: 'item-meta', title: item.username + ' · ' + hostText },
          item.username || '无用户名',
          h('span', { class: 'sep' }, '·'),
          hostText,
        ),
      ),
      item.totp ? h('span', { class: 'pill pill-totp', title: '包含 TOTP，匹配的验证码输入框会自动填入' }, 'TOTP') : null,
    );
  }

  private async confirmImport(preview: ImportPreview): Promise<void> {
    const state = this.importState;
    if (!state || state.busy) return;
    state.busy = true;
    this.status = null;
    this.render();
    await new Promise<void>((resolve) => window.setTimeout(resolve, 20));
    try {
      const now = new Date().toISOString();
      const base = this.payload ?? createEmptyPayload(now);
      const next = applyImportToPayload(base, preview, now);
      await writeStoredVault(next);
      this.payload = next;
      this.importState = null;
      const stats = preview.stats;
      this.status = {
        kind: 'success',
        text:
          '导入完成：新增 ' +
          stats.added +
          '、更新 ' +
          stats.updated +
          '、删除 ' +
          stats.deleted +
          (stats.conflicts > 0 ? '、冲突 ' + stats.conflicts : '') +
          (stats.skipped > 0 ? '、跳过 ' + stats.skipped : '') +
          '。',
      };
    } catch {
      state.busy = false;
      this.status = { kind: 'error', text: '导入失败：无法写入本地存储，原数据未改变。' };
    }
    this.render();
  }

  private async clearVault(): Promise<void> {
    const hasData = (this.payload?.items.length ?? 0) > 0 || this.fatalError !== null;
    if (!hasData) return;
    const confirmed = window.confirm('确定清空保险库？所有已导入的记录都会被删除，且无法恢复。');
    if (!confirmed) return;
    try {
      await clearStoredVault();
      this.fatalError = null;
      this.payload = null;
      this.importState = null;
      this.status = { kind: 'success', text: '保险库已清空。' };
    } catch (error) {
      this.status = {
        kind: 'error',
        text: '清空失败：' + (error instanceof Error ? error.message : '无法访问本地存储'),
      };
    }
    this.render();
  }
}

const root = document.getElementById('app');
if (root) {
  const app = new PanelApp(root);
  void app.init();
}
