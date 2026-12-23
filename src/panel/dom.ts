export type Child = Node | string | number | null | undefined | false;

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Safe DOM builder: children become text nodes, never HTML. */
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
    } else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'readOnly' || key === 'required' || key === 'hidden') {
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
  tag: 'path' | 'circle' | 'rect' | 'line';
  attrs: Record<string, string | number>;
}

const ICONS: Record<string, IconShape[]> = {
  shield: [
    { tag: 'path', attrs: { d: 'M12 3 4.5 6v5.5c0 4.6 3.1 7.6 7.5 9 4.4-1.4 7.5-4.4 7.5-9V6L12 3Z' } },
  ],
  upload: [
    { tag: 'path', attrs: { d: 'M12 3v12m0 0-4-4m4 4 4-4' } },
    { tag: 'path', attrs: { d: 'M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2' } },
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
  trash: [
    { tag: 'path', attrs: { d: 'M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12' } },
  ],
  refresh: [
    { tag: 'path', attrs: { d: 'M20 11a8 8 0 0 0-14.5-4L4 9' } },
    { tag: 'path', attrs: { d: 'M4 4v5h5M4 13a8 8 0 0 0 14.5 4L20 15' } },
    { tag: 'path', attrs: { d: 'M20 20v-5h-5' } },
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
  for (const shape of ICONS[name] ?? ICONS.info ?? []) {
    const node = document.createElementNS(SVG_NS, shape.tag);
    for (const [key, value] of Object.entries(shape.attrs)) node.setAttribute(key, String(value));
    svg.appendChild(node);
  }
  return svg;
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
