import exampleVaultJson from '../../fixtures/vault.example.json';
import { accountHosts, groupAccountsBySite, primarySiteKey, validateVault } from './schema';
import type { Account, Vault } from './schema';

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

const STORIES: Array<{ title: string; story: string; conclusion: string }> = [
  {
    title: '同一站点多个账号',
    story: 'shop.example.co.uk 下有个人和工作两个账号，都用 alice@example.com，但密码和 TOTP 不同。',
    conclusion: '账号是独立记录（id + title）；不按 username 唯一，也不在存储层保存“冲突”。',
  },
  {
    title: '主域与子域是不同应用',
    story: 'mail.example.com 和 forum.example.com 同属 example.com，但凭据不通用；example.com 主域则覆盖子域。',
    conclusion: 'urls[] 是唯一范围来源：主域 URL 覆盖子域，mail.example.com 的 URL 不覆盖 example.com。分组仍按首条 URL 的注册域派生。',
  },
  {
    title: '一个账号多个 URL / 跨域',
    story: '同一登录同时用于 example.com 和 sso.example.net，或者服务迁移到新域名。',
    conclusion: 'urls[] 可多条，主机范围全部从 URL 派生；仍只归入首条 URL 的主域组，不复制账号。',
  },
  {
    title: '无 URL 的凭据',
    story: '老系统、内部工具或只记在密码管理器里的账号没有 URL。',
    conclusion: 'urls: [] 合法，不派生任何主机范围；归入派生的“无站点”组，不参与主机匹配。',
  },
  {
    title: '只有 TOTP / 空密码',
    story: '某个登录只有验证码，或密码由别处管理。',
    conclusion: 'username、password 允许空字符串；totp 独立保存，TOTP 参数（算法/位数/周期）各不相同。',
  },
  {
    title: 'Proton 的 username + email',
    story: '一个登录项同时有 username=octocat 和 email=octocat@example.com。',
    conclusion: '核心只存单一 username：导入时优先 username，缺失则回退 email；独立邮箱不单独入核心字段。',
  },
  {
    title: '重复数据与来源',
    story: 'Apple 和 Proton 都有同一个登录，或者同一份 CSV 被再次导入。',
    conclusion: '存储只负责保存合法账号；去重、合并、快照替换和来源记录留给以后的导入层。',
  },
];

const state: { vault: Vault; grouped: boolean } = {
  vault: validateVault(exampleVaultJson),
  grouped: true,
};

let accountsViewEl: HTMLElement | null = null;

function tagsOf(account: Account): HTMLElement | null {
  if (!account.tags || account.tags.length === 0) return null;
  const wrap = h('span', { class: 'acct-badges' });
  for (const tag of account.tags) wrap.appendChild(h('span', { class: 'pill pill-tag' }, '#' + tag));
  return wrap;
}

function buildAccountCard(account: Account): HTMLElement {
  const card = h('article', { class: 'acct-card' });
  card.appendChild(
    h(
      'div',
      { class: 'acct-head' },
      h('span', { class: 'acct-title' }, account.title),
      h(
        'span',
        { class: 'acct-badges' },
        account.totp ? h('span', { class: 'pill pill-totp' }, 'TOTP') : null,
        !account.totp ? h('span', { class: 'pill pill-muted' }, '无 TOTP') : null,
      ),
    ),
  );

  const facts = h('div', { class: 'acct-facts' });
  facts.appendChild(
    h('div', { class: 'fact' }, h('span', { class: 'fact-label' }, '用户名'), h('code', {}, account.username || '（空）')),
  );
  facts.appendChild(
    h(
      'div',
      { class: 'fact' },
      h('span', { class: 'fact-label' }, '密码'),
      h('span', { class: account.password ? 'masked' : 'muted' }, account.password ? '••••••••••••' : '（空）'),
    ),
  );
  card.appendChild(facts);

  const derivedHosts = accountHosts(account);
  const hostsRow = h('div', { class: 'host-row' }, h('span', { class: 'fact-label' }, '派生主机'));
  if (derivedHosts.length === 0) {
    hostsRow.appendChild(h('span', { class: 'muted' }, '无（不参与主机匹配）'));
  } else {
    const chips = h('span', { class: 'host-chips' });
    derivedHosts.forEach((host, index) => {
      chips.appendChild(
        h(
          'span',
          { class: 'host-chip' + (index === 0 ? ' primary' : '') },
          host,
          index === 0 ? h('span', { class: 'host-role' }, '主') : null,
        ),
      );
    });
    hostsRow.appendChild(chips);
  }
  card.appendChild(hostsRow);

  if (account.urls.length > 0) {
    const urls = h('div', { class: 'acct-urls' }, h('span', { class: 'fact-label' }, 'URLs'));
    const list = h('span', { class: 'url-list' });
    for (const url of account.urls) list.appendChild(h('code', {}, url));
    urls.appendChild(list);
    card.appendChild(urls);
  }

  if (account.notes) card.appendChild(h('p', { class: 'acct-notes' }, account.notes));
  const tags = tagsOf(account);
  if (tags) card.appendChild(h('div', { class: 'acct-tags' }, tags));
  return card;
}

function renderAccountsView(): void {
  if (!accountsViewEl) return;
  clear(accountsViewEl);
  const { vault } = state;
  if (state.grouped) {
    for (const group of groupAccountsBySite(vault.accounts)) {
      const section = h('section', { class: 'site-group' });
      section.appendChild(
        h(
          'div',
          { class: 'site-head' },
          h('span', { class: 'site-domain' }, group.label),
          h('span', { class: 'site-count' }, group.accounts.length + ' 个账号'),
        ),
      );
      for (const account of group.accounts) section.appendChild(buildAccountCard(account));
      accountsViewEl.appendChild(section);
    }
    return;
  }

  accountsViewEl.appendChild(
    h('div', { class: 'flat-hint' }, '原始存储顺序（vault.accounts[]）；分组只是从首条 URL 派生的视图。'),
  );
  for (const account of vault.accounts) accountsViewEl.appendChild(buildAccountCard(account));
}

function buildPage(): void {
  const root = document.getElementById('app');
  if (!root) return;
  clear(root);
  const groups = groupAccountsBySite(state.vault.accounts);
  const totalGroups = groups.length;

  const storyList = h('div', { class: 'story-list' });
  for (const story of STORIES) {
    storyList.appendChild(
      h(
        'div',
        { class: 'story' },
        h('div', { class: 'story-title' }, story.title),
        h('div', { class: 'story-text' }, story.story),
        h('div', { class: 'story-conclusion' }, story.conclusion),
      ),
    );
  }

  const schemaCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, 'Schema v3 摘要'), h('span', { class: 'tag-soft' }, 'accounts-first')),
    h(
      'div',
      { class: 'schema-entities' },
      h('div', { class: 'entity' }, h('code', {}, 'Vault'), h('span', {}, '{ schemaVersion: 3, accounts: Account[] }')),
      h('div', { class: 'entity' }, h('code', {}, 'Account'), h('span', {}, '{ id, title, username, password, totp?, urls[], notes?, tags? }')),
      h('div', { class: 'entity' }, h('code', {}, 'Totp'), h('span', {}, '{ secret, algorithm, digits, period, issuer?, account? }')),
    ),
    h(
      'div',
      { class: 'key-points' },
      h(
        'p',
        {},
        h('strong', {}, '站点不是存储实体。'),
        ' 分组由 accounts 派生：取首条可解析 URL 的注册域；没有 URL 的账号归入“无站点”。',
      ),
      h(
        'p',
        {},
        h('strong', {}, 'urls 是唯一的范围来源。'),
        ' 主机名在读取时从 URL 派生，不重复存储；多条 URL 共同参与范围判断，首条决定分组。',
      ),
      h(
        'p',
        {},
        h('strong', {}, '单一 username + 可选 tags。'),
        ' 按行业惯例，核心字段只有一个登录标识；额外的邮箱或 vault/folder 由以后导入层写入 notes 或映射为 tags。本轮不存 FillPolicy。',
      ),
    ),
  );

  const toggle = h('input', { type: 'checkbox', checked: state.grouped }) as HTMLInputElement;
  toggle.addEventListener('change', () => {
    state.grouped = toggle.checked;
    renderAccountsView();
  });
  accountsViewEl = h('div', { class: 'accounts-view' });

  const vaultCard = h(
    'section',
    { class: 'card' },
    h(
      'div',
      { class: 'card-head' },
      h('h2', {}, '示例 Vault'),
      h('span', { class: 'card-hint' }, state.vault.accounts.length + ' 个账号 · ' + totalGroups + ' 个站点组'),
    ),
    h('label', { class: 'view-toggle' }, toggle, h('span', {}, '按站点分组（派生视图）')),
    accountsViewEl,
  );

  const jsonText = JSON.stringify(state.vault, null, 2);
  const jsonDetails = h(
    'details',
    { class: 'card details-card' },
    h('summary', {}, '查看示例 Vault JSON（schemaVersion: 3）'),
    h('pre', { class: 'json-view', id: 'vault-json' }, jsonText),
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
        h('div', {}, h('h1', {}, 'Crypt ', h('span', { class: 'proto-tag' }, '原型')), h('p', {}, '账号存储模型 · Schema v3')),
      ),
      h('span', { class: 'header-note' }, '仅用于确认怎么存 · FillPolicy 与导入暂不讨论'),
    ),
    h(
      'div',
      { class: 'intro-strip' },
      '以账号为中心存储；站点分组和主机范围都从 urls[] 派生，不单独存储。账号只有一个登录标识 username，其余按需用 notes / tags 承载。下面用真实用户故事检查这套结构是否够用。',
    ),
    h(
      'main',
      { class: 'proto-grid' },
      h('div', { class: 'proto-col' }, h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, '用户故事 → 存储结论'), h('span', { class: 'tag-soft' }, '7 个场景')), storyList), schemaCard),
      h('div', { class: 'proto-col' }, vaultCard, jsonDetails),
    ),
    h(
      'footer',
      { class: 'proto-footer' },
      '契约：schema/vault.schema.json · 类型/校验/分组：src/prototype/schema.ts · 示例：fixtures/vault.example.json',
    ),
  );
  root.appendChild(page);
  const primary = state.vault.accounts.find((account) => account.id === 'acct-sso');
  if (primary) {
    const key = primarySiteKey(primary);
    const domainEls = root.querySelectorAll('.site-domain');
    for (const element of domainEls) {
      if (element.textContent === key) element.classList.add('highlight');
    }
  }
  renderAccountsView();
}

buildPage();
