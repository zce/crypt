export type Child = Node | string | number | null | undefined | false;

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Small safe DOM builder: children become text nodes, never HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') {
      element.className = String(value);
    } else if (key === 'dataset' && typeof value === 'object') {
      Object.assign(element.dataset, value as Record<string, string>);
    } else if (key.startsWith('on') && typeof value === 'function') {
      element.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
    } else if (key === 'value') {
      (element as unknown as { value: string }).value = String(value);
    } else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'readOnly' || key === 'autofocus' || key === 'required' || key === 'hidden') {
      (element as unknown as Record<string, unknown>)[key] = Boolean(value);
    } else if (value === true) {
      element.setAttribute(key, '');
    } else {
      element.setAttribute(key, String(value));
    }
  }
  appendChildren(element, children);
  return element;
}

export function appendChildren(parent: Node, children: Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (child instanceof Node) parent.appendChild(child);
    else parent.appendChild(document.createTextNode(String(child)));
  }
}

export function clearElement(element: Element): void {
  while (element.firstChild) element.removeChild(element.firstChild);
}

interface IconShape {
  tag: 'path' | 'circle' | 'rect' | 'line' | 'polyline';
  attrs: Record<string, string | number>;
}

const ICONS: Record<string, IconShape[]> = {
  lock: [
    { tag: 'rect', attrs: { x: 4, y: 11, width: 16, height: 10, rx: 2 } },
    { tag: 'path', attrs: { d: 'M8 11V7a4 4 0 0 1 8 0v4' } },
  ],
  unlock: [
    { tag: 'rect', attrs: { x: 4, y: 11, width: 16, height: 10, rx: 2 } },
    { tag: 'path', attrs: { d: 'M8 11V7a4 4 0 0 1 7.5-2' } },
  ],
  search: [
    { tag: 'circle', attrs: { cx: 11, cy: 11, r: 7 } },
    { tag: 'path', attrs: { d: 'm16.5 16.5 4 4' } },
  ],
  settings: [
    { tag: 'path', attrs: { d: 'M4 7h9M17 7h3M4 17h3M11 17h9' } },
    { tag: 'circle', attrs: { cx: 15, cy: 7, r: 2 } },
    { tag: 'circle', attrs: { cx: 9, cy: 17, r: 2 } },
  ],
  shield: [
    { tag: 'path', attrs: { d: 'M12 3 4.5 6v5.5c0 4.6 3.1 7.6 7.5 9 4.4-1.4 7.5-4.4 7.5-9V6L12 3Z' } },
  ],
  copy: [
    { tag: 'rect', attrs: { x: 9, y: 9, width: 11, height: 11, rx: 2 } },
    { tag: 'path', attrs: { d: 'M5 15V6a2 2 0 0 1 2-2h9' } },
  ],
  key: [
    { tag: 'circle', attrs: { cx: 8, cy: 15, r: 4 } },
    { tag: 'path', attrs: { d: 'm11 12 8-8 2.5 2.5-1.8 1.8 1.5 1.5-2 2-1.5-1.5-2.1 2.1' } },
  ],
  eye: [
    { tag: 'path', attrs: { d: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z' } },
    { tag: 'circle', attrs: { cx: 12, cy: 12, r: 3 } },
  ],
  eyeOff: [
    { tag: 'path', attrs: { d: 'M3 3l18 18' } },
    { tag: 'path', attrs: { d: 'M10.6 6.1A9.8 9.8 0 0 1 12 6c6 0 9.5 6 9.5 6a17 17 0 0 1-3 3.8M6.2 7.7A16.6 16.6 0 0 0 2.5 12S6 18 12 18c1.4 0 2.7-.3 3.8-.7' } },
    { tag: 'path', attrs: { d: 'M9.9 9.9a3 3 0 0 0 4.2 4.2' } },
  ],
  back: [{ tag: 'path', attrs: { d: 'm14.5 6-6 6 6 6' } }],
  trash: [
    { tag: 'path', attrs: { d: 'M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12' } },
  ],
  check: [{ tag: 'path', attrs: { d: 'm5 12.5 4.5 4.5L19 7.5' } }],
  alert: [
    { tag: 'path', attrs: { d: 'M12 4 2.8 19.5h18.4L12 4Z' } },
    { tag: 'path', attrs: { d: 'M12 10v4.2M12 17.2v.1' } },
  ],
  info: [
    { tag: 'circle', attrs: { cx: 12, cy: 12, r: 9 } },
    { tag: 'path', attrs: { d: 'M12 11v5M12 7.5v.1' } },
  ],
  clock: [
    { tag: 'circle', attrs: { cx: 12, cy: 12, r: 9 } },
    { tag: 'path', attrs: { d: 'M12 7v5l3 2' } },
  ],
  upload: [
    { tag: 'path', attrs: { d: 'M12 3v12m0 0-4-4m4 4 4-4' } },
    { tag: 'path', attrs: { d: 'M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2' } },
  ],
  x: [{ tag: 'path', attrs: { d: 'M6 6l12 12M18 6 6 18' } }],
  refresh: [
    { tag: 'path', attrs: { d: 'M20 11a8 8 0 0 0-14.5-4L4 9' } },
    { tag: 'path', attrs: { d: 'M4 4v5h5M4 13a8 8 0 0 0 14.5 4L20 15' } },
    { tag: 'path', attrs: { d: 'M20 20v-5h-5' } },
  ],
  user: [
    { tag: 'circle', attrs: { cx: 12, cy: 8, r: 4 } },
    { tag: 'path', attrs: { d: 'M4.5 20a7.5 7.5 0 0 1 15 0' } },
  ],
};

export function icon(name: keyof typeof ICONS | string, size = 16): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'icon');
  const shapes = ICONS[name] ?? ICONS.info!;
  for (const shape of shapes) {
    const node = document.createElementNS(SVG_NS, shape.tag);
    for (const [key, value] of Object.entries(shape.attrs)) node.setAttribute(key, String(value));
    svg.appendChild(node);
  }
  return svg;
}

export function toast(message: string, kind: 'info' | 'success' | 'error' = 'info', durationMs = 2400): void {
  let container = document.querySelector<HTMLElement>('.toast-container');
  if (!container) {
    container = h('div', { class: 'toast-container', role: 'status', 'aria-live': 'polite' });
    document.body.appendChild(container);
  }
  // Keep a single toast so consecutive actions never stack over the compact popup.
  clearElement(container);
  const node = h(
    'div',
    { class: 'toast toast-' + kind },
    kind === 'success' ? icon('check', 14) : kind === 'error' ? icon('alert', 14) : icon('info', 14),
    h('span', {}, message),
  );
  container.appendChild(node);
  window.setTimeout(() => {
    node.remove();
    if (container && container.childElementCount === 0) container.remove();
  }, durationMs);
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the legacy path.
  }
  try {
    const textarea = h('textarea', { class: 'clipboard-fallback', readonly: true, 'aria-hidden': 'true' });
    textarea.value = text;
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}

export interface ConfirmDialogOptions {
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel?: string;
  requireAck?: boolean;
  ackLabel?: string;
  danger?: boolean;
}

export function confirmDialog(options: ConfirmDialogOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const backdrop = h('div', { class: 'modal-backdrop' });
    const checkbox = h('input', { type: 'checkbox' }) as HTMLInputElement;
    const confirmButton = h('button', {
      type: 'button',
      class: 'btn ' + (options.danger ? 'btn-danger' : 'btn-primary'),
      disabled: Boolean(options.requireAck),
    }, options.confirmLabel);
    const cancelButton = h('button', { type: 'button', class: 'btn btn-secondary' }, options.cancelLabel ?? '取消');

    const close = (result: boolean): void => {
      document.removeEventListener('keydown', onKeyDown, true);
      backdrop.remove();
      if (previousFocus && document.contains(previousFocus)) previousFocus.focus();
      resolve(result);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close(false);
      }
    };
    checkbox.addEventListener('change', () => {
      confirmButton.disabled = Boolean(options.requireAck) && !checkbox.checked;
    });
    confirmButton.addEventListener('click', () => close(true));
    cancelButton.addEventListener('click', () => close(false));
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) close(false);
    });
    document.addEventListener('keydown', onKeyDown, true);

    const modal = h(
      'div',
      { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': options.title },
      h('div', { class: 'modal-icon ' + (options.danger ? 'danger' : '') }, icon(options.danger ? 'alert' : 'info', 20)),
      h('h2', { class: 'modal-title' }, options.title),
      h('p', { class: 'modal-body' }, options.body),
      options.requireAck
        ? h('label', { class: 'ack-row' }, checkbox, h('span', {}, options.ackLabel ?? '我明白此操作无法撤销'))
        : null,
      h('div', { class: 'modal-actions' }, cancelButton, confirmButton),
    );
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);
    cancelButton.focus();
  });
}

export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

export function providerLabel(id: string): string {
  if (id === 'apple') return 'Apple Passwords';
  if (id === 'proton') return 'Proton Pass';
  return id;
}
