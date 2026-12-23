import exampleVaultJson from '../../fixtures/vault.example.json';
import { generateTotpNow } from '../core/totp';
import { resolveFill, FILL_FIELDS } from './fill-engine';
import type { FillDecision, FillField } from './fill-engine';
import { matchSiteByHost, SchemaError, validateVault } from './schema';
import type { Account, FillMode, Site, Vault } from './schema';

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
    else if (key === 'value') (element as unknown as { value: string }).value = String(value);
    else if (key === 'checked' || key === 'disabled' || key === 'selected') {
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

function shieldSvg(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '22');
  svg.setAttribute('height', '22');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M12 3 4.5 6v5.5c0 4.6 3.1 7.6 7.5 9 4.4-1.4 7.5-4.4 7.5-9V6L12 3Z');
  svg.appendChild(path);
  return svg;
}

const FIELD_LABELS: Record<FillField, string> = {
  username: '用户名',
  password: '密码',
  otp: '验证码',
};

const MODE_LABELS: Record<FillMode, string> = {
  auto: '自动（auto）',
  choose: '每次选择（choose）',
  off: '关闭（off）',
};

const SAMPLE_HOSTS = [
  'shop.example.co.uk',
  'mail.example.com',
  'forum.example.org',
  'alice.github.io',
  'sub.alice.github.io',
  'intranet.local',
];

interface PrototypeState {
  vault: Vault;
  hostname: string;
  fields: FillField[];
  /** '' = empty, '__unknown__' = unmatched text, anything else = exact prefilled username. */
  usernameHint: string;
  chosenAccountId: string | null;
  revealValues: boolean;
}

const state: PrototypeState = {
  vault: validateVault(exampleVaultJson),
  hostname: 'shop.example.co.uk',
  fields: ['username', 'password'],
  usernameHint: '',
  chosenAccountId: null,
  revealValues: false,
};

let otpRequestSeq = 0;
const root = document.getElementById('app');
let vaultSitesEl: HTMLElement | null = null;
let simulatorDynamicEl: HTMLElement | null = null;
let jsonEl: HTMLElement | null = null;

function currentSite(): Site | null {
  return matchSiteByHost(state.vault.sites, state.hostname);
}

function accountLabel(account: Account): string {
  return account.title + (account.username ? ' · ' + account.username : '');
}

function describeDecision(decision: FillDecision): string {
  const title = decision.action === 'fill' ? decision.account.title : '';
  switch (decision.code) {
    case 'single_account':
      return '该站点只有 1 个可用账号，自动填充「' + title + '」。';
    case 'default_account':
      return '用户名输入框为空，使用站点默认账号「' + title + '」。';
    case 'hint_match':
      return '用户名输入框匹配到账号「' + title + '」。';
    case 'hint_ambiguous_default':
      return '多个账号共用这个用户名，使用其中设为默认的「' + title + '」。';
    case 'explicit_selection':
      return '使用你在页面选择器中选定的账号「' + title + '」。';
    case 'policy_choose':
      return '站点策略为“每次选择”，即使只有 1 个账号也需要先选择。';
    case 'hint_ambiguous':
      return '有多个可用账号共用这个用户名，请选择其中一个。';
    case 'hint_unknown':
      return '输入框里的用户名没有匹配到已存账号；不会猜测密码，需明确选择后才会覆盖填入。';
    case 'need_selection':
      return '站点有多个可用账号，且没有默认账号或用户名提示，请选择其中一个。';
    case 'no_eligible_accounts':
      return '没有账号同时具备当前输入框所需的全部信息（用户名 / 密码 / 验证码）。';
    case 'site_off':
      return '站点填充模式为“关闭”，不执行自动填充。';
    case 'empty_intent':
      return '当前页面没有选择任何输入框。';
    default:
      return decision.code;
  }
}

function updateJson(): void {
  if (jsonEl) jsonEl.textContent = JSON.stringify(state.vault, null, 2);
}

function renderVault(): void {
  if (!vaultSitesEl) return;
  clear(vaultSitesEl);
  const matched = currentSite();
  for (const site of state.vault.sites) {
    const active = matched?.id === site.id;
    const block = h('div', { class: 'site-block' + (active ? ' active' : '') });
    const domainLabel = site.domain ?? site.label ?? '未分组';
    const header = h(
      'div',
      { class: 'site-head' },
      h(
        'div',
        { class: 'site-title-wrap' },
        h('span', { class: 'site-domain' }, domainLabel),
        site.domain && site.label ? h('span', { class: 'site-label' }, site.label) : null,
        active ? h('span', { class: 'pill pill-active' }, '当前匹配') : null,
      ),
      h('span', { class: 'site-count' }, site.accounts.length + ' 个账号'),
    );
    block.appendChild(header);

    const modeSelect = h('select', { class: 'select', 'aria-label': domainLabel + ' 填充模式' }) as HTMLSelectElement;
    for (const mode of ['auto', 'choose', 'off'] as FillMode[]) {
      modeSelect.appendChild(h('option', { value: mode }, MODE_LABELS[mode]));
    }
    modeSelect.value = site.fill.mode;
    modeSelect.disabled = site.domain === null;
    modeSelect.addEventListener('change', () => {
      changePolicy(site.id, (draft) => {
        draft.fill.mode = modeSelect.value as FillMode;
        if (draft.fill.mode !== 'auto') draft.fill.defaultAccountId = null;
      });
    });

    const defaultSelect = h('select', { class: 'select', 'aria-label': domainLabel + ' 默认账号' }) as HTMLSelectElement;
    defaultSelect.appendChild(h('option', { value: '' }, '（无默认账号）'));
    for (const account of site.accounts) {
      defaultSelect.appendChild(h('option', { value: account.id }, account.title + ' · ' + (account.username || '无用户名')));
    }
    defaultSelect.value = site.fill.defaultAccountId ?? '';
    defaultSelect.disabled = site.fill.mode !== 'auto';
    defaultSelect.addEventListener('change', () => {
      changePolicy(site.id, (draft) => {
        draft.fill.defaultAccountId = defaultSelect.value || null;
      });
    });

    block.appendChild(
      h(
        'div',
        { class: 'policy-row' },
        h('label', { class: 'control' }, h('span', { class: 'control-label' }, '填充模式'), modeSelect),
        h('label', { class: 'control' }, h('span', { class: 'control-label' }, '默认账号（仅 auto 使用）'), defaultSelect),
      ),
    );

    const accountsEl = h('div', { class: 'account-list' });
    for (const account of site.accounts) {
      const badges = h('span', { class: 'badges' });
      if (account.totp) badges.appendChild(h('span', { class: 'pill pill-totp' }, 'TOTP'));
      if (!account.username) badges.appendChild(h('span', { class: 'pill pill-muted' }, '无用户名'));
      if (!account.password) badges.appendChild(h('span', { class: 'pill pill-muted' }, '无密码'));
      accountsEl.appendChild(
        h(
          'div',
          { class: 'account-row' },
          h(
            'div',
            { class: 'account-main' },
            h('span', { class: 'account-title' }, account.title),
            h('span', { class: 'account-user' }, account.username || '（空用户名）'),
          ),
          badges,
        ),
      );
    }
    block.appendChild(accountsEl);
    vaultSitesEl.appendChild(block);
  }
}

function changePolicy(siteId: string, mutate: (site: Site) => void): void {
  const draft = structuredClone(state.vault);
  const site = draft.sites.find((entry) => entry.id === siteId);
  if (!site) return;
  mutate(site);
  if (site.domain === null) {
    site.fill.mode = 'off';
    site.fill.defaultAccountId = null;
  }
  try {
    state.vault = validateVault(draft);
  } catch (error) {
    // Controls only produce valid combinations; keep the previous vault if something slips through.
    console.error(error instanceof SchemaError ? error.message : error);
    return;
  }
  renderVault();
  renderDynamic();
  updateJson();
}

function renderDecision(container: HTMLElement, site: Site | null, decision: FillDecision | null): void {
  otpRequestSeq += 1;
  const seq = otpRequestSeq;
  if (!site || !decision) {
    container.appendChild(
      h(
        'div',
        { class: 'decision decision-none' },
        h('div', { class: 'decision-head' }, h('span', { class: 'decision-badge' }, '不填充'), h('code', { class: 'decision-code' }, 'no_site')),
        h('p', { class: 'decision-reason' }, '主机名“' + state.hostname + '”没有匹配到 Vault 中任何站点域。'),
        h('p', { class: 'decision-note' }, '未分组站点（domain: null）不参与匹配；子域名匹配基于站点注册域，例如 shop.example.co.uk → example.co.uk。'),
      ),
    );
    return;
  }

  const tone = decision.action === 'fill' ? 'fill' : decision.action === 'choose' ? 'choose' : 'none';
  const badge = decision.action === 'fill' ? '自动填充' : decision.action === 'choose' ? '需要选择账号' : '不填充';
  const box = h(
    'div',
    { class: 'decision decision-' + tone },
    h('div', { class: 'decision-head' }, h('span', { class: 'decision-badge' }, badge), h('code', { class: 'decision-code' }, decision.code)),
    h('p', { class: 'decision-reason' }, describeDecision(decision)),
  );

  if (decision.action === 'none') {
    container.appendChild(box);
    return;
  }

  if (decision.action === 'choose') {
    box.appendChild(
      h('p', { class: 'decision-note' }, '页面右下角选择器会显示以下 ' + decision.accounts.length + ' 个可用账号；点击任意一个即视为页面已选账号：'),
    );
    const list = h('div', { class: 'candidate-list' });
    for (const account of decision.accounts) {
      list.appendChild(
        h(
          'button',
          {
            type: 'button',
            class: 'candidate',
            onclick: () => {
              state.chosenAccountId = account.id;
              renderDynamic();
            },
          },
          h('span', { class: 'candidate-title' }, account.title),
          h('span', { class: 'candidate-user' }, account.username || '（空用户名）'),
          account.totp ? h('span', { class: 'pill pill-totp' }, 'TOTP') : null,
        ),
      );
    }
    box.appendChild(list);
    container.appendChild(box);
    return;
  }

  const writes = decision.plan.writes;
  const needsOtp = decision.plan.needsOtp;
  box.appendChild(
    h(
      'div',
      { class: 'plan-head' },
      h('span', {}, '写入目标：' + accountLabel(decision.account)),
      h(
        'button',
        {
          type: 'button',
          class: 'link-button',
          onclick: () => {
            state.revealValues = !state.revealValues;
            renderDynamic();
          },
        },
        state.revealValues ? '隐藏示例值' : '显示示例值',
      ),
    ),
  );

  const table = h('div', { class: 'plan-table' });
  for (const write of writes) {
    const isPassword = write.field === 'password';
    const shown = isPassword && !state.revealValues ? '••••••••••••' : write.value;
    table.appendChild(
      h(
        'div',
        { class: 'plan-row' },
        h('span', { class: 'plan-field' }, FIELD_LABELS[write.field]),
        h('code', { class: 'plan-value' + (isPassword ? ' secret' : '') }, shown),
      ),
    );
  }
  if (needsOtp) {
    const otpValue = h('code', { class: 'plan-value' }, '生成中…');
    table.appendChild(h('div', { class: 'plan-row' }, h('span', { class: 'plan-field' }, '验证码（实时）'), otpValue));
    const totp = decision.account.totp;
    if (totp) {
      void generateTotpNow(totp)
        .then((snapshot) => {
          if (seq !== otpRequestSeq || !otpValue.isConnected) return;
          otpValue.textContent = snapshot.code + '（' + snapshot.remainingSeconds + 's 后刷新）';
        })
        .catch(() => {
          if (seq === otpRequestSeq && otpValue.isConnected) otpValue.textContent = '生成失败';
        });
    }
  }
  box.appendChild(table);
  box.appendChild(
    h(
      'p',
      { class: 'decision-note' },
      '实际扩展中，验证码由后台在填充瞬间生成；选择账号后若切换到其他步骤，会沿用同一页面选择并重新检测当前输入框。',
    ),
  );
  container.appendChild(box);
}

function renderDynamic(): void {
  if (!simulatorDynamicEl) return;
  clear(simulatorDynamicEl);
  const container = simulatorDynamicEl;
  const site = currentSite();

  container.appendChild(
    h(
      'div',
      { class: 'match-line' + (site ? ' ok' : '') },
      site
        ? '匹配到站点：' + (site.label ? site.label + ' · ' : '') + site.domain
        : '没有匹配的站点：主机名“' + state.hostname + '”不在 Vault 中（不会自动填充）',
    ),
  );

  // Present inputs
  const fieldsRow = h('div', { class: 'checkbox-row' });
  for (const field of FILL_FIELDS) {
    const checkbox = h('input', { type: 'checkbox', checked: state.fields.includes(field) }) as HTMLInputElement;
    checkbox.addEventListener('change', () => {
      state.fields = FILL_FIELDS.filter((entry) => (entry === field ? checkbox.checked : state.fields.includes(entry)));
      renderDynamic();
    });
    fieldsRow.appendChild(h('label', { class: 'checkbox' }, checkbox, h('span', {}, FIELD_LABELS[field])));
  }
  container.appendChild(h('div', { class: 'sim-group' }, h('span', { class: 'sim-label' }, '页面上当前可见的输入框'), fieldsRow));

  // Username hint select
  const hintSelect = h('select', { class: 'select', 'aria-label': '用户名输入框预填值' }) as HTMLSelectElement;
  hintSelect.appendChild(h('option', { value: '' }, '（空 / 无用户名输入框）'));
  const usernames: string[] = [];
  for (const account of site?.accounts ?? []) {
    if (account.username && !usernames.includes(account.username)) usernames.push(account.username);
  }
  for (const username of usernames) hintSelect.appendChild(h('option', { value: username }, username));
  hintSelect.appendChild(h('option', { value: '__unknown__' }, '其他（不匹配任何已存账号）'));
  hintSelect.value = state.usernameHint;
  hintSelect.disabled = !site || !state.fields.includes('username');
  hintSelect.addEventListener('change', () => {
    state.usernameHint = hintSelect.value;
    renderDynamic();
  });

  const chosenSelect = h('select', { class: 'select', 'aria-label': '页面已选账号' }) as HTMLSelectElement;
  chosenSelect.appendChild(h('option', { value: '' }, '（尚未选择）'));
  for (const account of site?.accounts ?? []) {
    chosenSelect.appendChild(h('option', { value: account.id }, account.title + ' · ' + (account.username || '无用户名')));
  }
  chosenSelect.value = state.chosenAccountId && site?.accounts.some((account) => account.id === state.chosenAccountId) ? state.chosenAccountId : '';
  chosenSelect.disabled = !site;
  chosenSelect.addEventListener('change', () => {
    state.chosenAccountId = chosenSelect.value || null;
    renderDynamic();
  });

  container.appendChild(
    h(
      'div',
      { class: 'sim-grid' },
      h('label', { class: 'control' }, h('span', { class: 'control-label' }, '用户名输入框预填值'), hintSelect),
      h('label', { class: 'control' }, h('span', { class: 'control-label' }, '页面已选账号（选择器点击后）'), chosenSelect),
    ),
  );

  const decisionSlot = h('div', { class: 'decision-slot' });
  container.appendChild(decisionSlot);

  if (!site) {
    renderDecision(decisionSlot, null, null);
    return;
  }
  // A username hint only exists when a username/email input is actually present on the page.
  const usernameHint = !state.fields.includes('username')
    ? ''
    : state.usernameHint === '__unknown__'
      ? 'someone-else@example.invalid'
      : state.usernameHint;
  const decision = resolveFill({
    site,
    intent: { fields: state.fields, usernameHint },
    chosenAccountId: state.chosenAccountId,
  });
  renderDecision(decisionSlot, site, decision);
}

function buildStaticShell(): void {
  if (!root) return;
  clear(root);
  const hostInput = h('input', {
    class: 'input',
    type: 'text',
    value: state.hostname,
    list: 'host-samples',
    placeholder: '例如 shop.example.co.uk',
    spellcheck: 'false',
    autocomplete: 'off',
    'aria-label': '当前页面主机名',
  }) as HTMLInputElement;
  hostInput.addEventListener('input', () => {
    const previousSiteId = currentSite()?.id ?? null;
    state.hostname = hostInput.value;
    const nextSiteId = currentSite()?.id ?? null;
    if (previousSiteId !== nextSiteId) {
      state.usernameHint = '';
      state.chosenAccountId = null;
    }
    renderVault();
    renderDynamic();
  });

  const datalist = h('datalist', { id: 'host-samples' });
  for (const host of SAMPLE_HOSTS) datalist.appendChild(h('option', { value: host }));

  const schemaSummary = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, '内部 Schema 摘要'), h('span', { class: 'tag-soft' }, 'v1')),
    h(
      'div',
      { class: 'schema-entities' },
      h('div', { class: 'entity' }, h('code', {}, 'Vault'), h('span', {}, '{ schemaVersion: 1, sites: Site[] }')),
      h('div', { class: 'entity' }, h('code', {}, 'Site'), h('span', {}, '{ id, domain, label?, fill, accounts[] } — 按注册域分组并负责 URL 匹配；domain 可为 null（不参与填充）')),
      h('div', { class: 'entity' }, h('code', {}, 'Account'), h('span', {}, '{ id, title, username, password, totp?, urls?, notes?, tags? } — 站点下的一个登录账号')),
      h('div', { class: 'entity' }, h('code', {}, 'FillPolicy'), h('span', {}, "{ mode: 'auto' | 'choose' | 'off', defaultAccountId? } — 每个站点自己的填充策略")),
      h('div', { class: 'entity' }, h('code', {}, 'Totp'), h('span', {}, '{ secret, algorithm, digits, period, issuer?, account? }')),
    ),
    h(
      'p',
      { class: 'model-note' },
      '核心 Vault 不包含导入来源、批次、导入历史或“冲突”概念；这些属于以后要单独设计的导入层。同一站点下允许任意多个账号，即使它们共用同一个用户名。',
    ),
  );

  const vaultCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, '示例 Vault（可修改填充策略）'), h('span', { class: 'card-hint' }, '内存原型，不落盘')),
    vaultSitesEl = h('div', { class: 'site-list' }),
  );

  jsonEl = h('pre', { class: 'json-view' });
  const jsonDetails = h(
    'details',
    { class: 'card details-card' },
    h('summary', {}, '查看当前 Vault JSON'),
    jsonEl,
  );

  const simCard = h(
    'section',
    { class: 'card simulator-card' },
    h('div', { class: 'card-head' }, h('h2', {}, '填充模拟器'), h('span', { class: 'card-hint' }, '页面输入情况 → 决策 → 写入计划')),
    h(
      'div',
      { class: 'sim-group' },
      h('label', { class: 'control' }, h('span', { class: 'control-label' }, '当前页面主机名'), hostInput),
      datalist,
      h('p', { class: 'hint' }, '可试用：' + SAMPLE_HOSTS.slice(0, 5).join('、')),
    ),
    simulatorDynamicEl = h('div', { class: 'sim-dynamic' }),
  );

  const rulesCard = h(
    'section',
    { class: 'card rules-card' },
    h('h2', {}, '决策优先级'),
    h(
      'ol',
      { class: 'rules-list' },
      h('li', {}, '只保留具备全部所需字段的账号：用户名输入框要求非空 username，密码框要求非空 password，验证码框要求存在 TOTP。'),
      h('li', {}, '站点为 off 或无可用账号 → 不填充。'),
      h('li', {}, '页面会话中已选且仍可用的账号 → 直接填入（显式选择优先于默认与用户名提示）。'),
      h('li', {}, '模式 choose → 始终显示选择器，即使只有 1 个账号。'),
      h('li', {}, '模式 auto：用户名提示唯一匹配 → 填入；提示命中多个且其中有默认账号 → 用默认，否则在选择器中只列出命中的账号；提示未命中任何账号 → 不猜密码，在选择器中列出全部可用账号。'),
      h('li', {}, '用户名为空：有默认账号 → 填入；只有一个可用账号 → 填入；否则显示选择器。'),
    ),
  );

  const page = h(
    'div',
    { class: 'proto-page' },
    h(
      'header',
      { class: 'proto-header' },
      h(
        'div',
        { class: 'brand-block' },
        h('span', { class: 'brand-mark' }, shieldSvg()),
        h('div', {}, h('h1', {}, 'Crypt ', h('span', { class: 'proto-tag' }, '原型')), h('p', {}, '内部数据结构与填充模式 · Schema v1')),
      ),
      h('span', { class: 'header-note' }, '仅用于确认设计 · 不包含导入流程'),
    ),
    h(
      'div',
      { class: 'intro-strip' },
      '先确定“存什么”和“怎么填”，再设计“怎么导入”。左侧是站点 / 账号 / 策略模型，右侧模拟当前页面的输入框情况并观察填充决策。',
    ),
    h('main', { class: 'proto-grid' }, h('div', { class: 'proto-col' }, schemaSummary, vaultCard, jsonDetails), h('div', { class: 'proto-col' }, simCard, rulesCard)),
    h(
      'footer',
      { class: 'proto-footer' },
      'Schema 文件：schema/vault.schema.json · 类型与校验：src/prototype/schema.ts · 填充决策：src/prototype/fill-engine.ts',
    ),
  );
  root.appendChild(page);
}

buildStaticShell();
renderVault();
renderDynamic();
updateJson();
