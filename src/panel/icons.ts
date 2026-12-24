const SVG_NS = 'http://www.w3.org/2000/svg';

interface IconShape {
  tag: 'path' | 'circle' | 'rect';
  attrs: Record<string, string | number>;
}

const ICONS: Record<string, IconShape[]> = {
  shield: [{ tag: 'path', attrs: { d: 'M12 3 4.5 6v5.5c0 4.6 3.1 7.6 7.5 9 4.4-1.4 7.5-4.4 7.5-9V6L12 3Z' } }],
  plus: [{ tag: 'path', attrs: { d: 'M12 5v14M5 12h14' } }],
  upload: [
    { tag: 'path', attrs: { d: 'M12 3v12m0 0-4-4m4 4 4-4' } },
    { tag: 'path', attrs: { d: 'M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2' } },
  ],
  download: [
    { tag: 'path', attrs: { d: 'M12 4v12m0 0-4-4m4 4 4-4' } },
    { tag: 'path', attrs: { d: 'M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2' } },
  ],
  search: [
    { tag: 'circle', attrs: { cx: 11, cy: 11, r: 7 } },
    { tag: 'path', attrs: { d: 'm16.5 16.5 4 4' } },
  ],
  menu: [{ tag: 'path', attrs: { d: 'M4 7h16M4 12h16M4 17h16' } }],
  edit: [
    { tag: 'path', attrs: { d: 'M4 20h4L19 9l-4-4L4 16v4Z' } },
    { tag: 'path', attrs: { d: 'm13.5 6.5 4 4' } },
  ],
  trash: [
    { tag: 'path', attrs: { d: 'M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12' } },
  ],
  close: [{ tag: 'path', attrs: { d: 'M6 6l12 12M18 6 6 18' } }],
  chevronDown: [{ tag: 'path', attrs: { d: 'm6 9 6 6 6-6' } }],
  eye: [
    { tag: 'path', attrs: { d: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z' } },
    { tag: 'circle', attrs: { cx: 12, cy: 12, r: 3 } },
  ],
  eyeOff: [
    { tag: 'path', attrs: { d: 'M3 3l18 18' } },
    { tag: 'path', attrs: { d: 'M10.6 6.1A9.8 9.8 0 0 1 12 6c6 0 9.5 6 9.5 6a17 17 0 0 1-3 3.8M6.2 7.7A16.6 16.6 0 0 0 2.5 12S6 18 12 18c1.4 0 2.7-.3 3.8-.7' } },
    { tag: 'path', attrs: { d: 'M9.9 9.9a3 3 0 0 0 4.2 4.2' } },
  ],
  tag: [
    { tag: 'path', attrs: { d: 'M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7l8.3 8.3-8.7 8.7-8.3-8.3Z' } },
    { tag: 'circle', attrs: { cx: 8, cy: 8, r: 1.2 } },
  ],
  globe: [
    { tag: 'circle', attrs: { cx: 12, cy: 12, r: 9 } },
    { tag: 'path', attrs: { d: 'M3 12h18M12 3c2.8 2.6 4.2 5.6 4.2 9s-1.4 6.4-4.2 9c-2.8-2.6-4.2-5.6-4.2-9S9.2 5.6 12 3Z' } },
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
  refresh: [
    { tag: 'path', attrs: { d: 'M20 11a8 8 0 0 0-14.5-4L4 9' } },
    { tag: 'path', attrs: { d: 'M4 4v5h5M4 13a8 8 0 0 0 14.5 4L20 15' } },
    { tag: 'path', attrs: { d: 'M20 20v-5h-5' } },
  ],
  clock: [
    { tag: 'circle', attrs: { cx: 12, cy: 12, r: 9 } },
    { tag: 'path', attrs: { d: 'M12 7v5l3.2 2' } },
  ],
  key: [
    { tag: 'circle', attrs: { cx: 8, cy: 15, r: 4 } },
    { tag: 'path', attrs: { d: 'm11 12 8-8 2.5 2.5-1.8 1.8 1.5 1.5-2 2-1.5-1.5-2.1 2.1' } },
  ],
  copy: [
    { tag: 'rect', attrs: { x: 8, y: 8, width: 12, height: 12, rx: 2 } },
    { tag: 'path', attrs: { d: 'M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2' } },
  ],
  qr: [
    { tag: 'rect', attrs: { x: 4, y: 4, width: 6, height: 6, rx: 1 } },
    { tag: 'rect', attrs: { x: 14, y: 4, width: 6, height: 6, rx: 1 } },
    { tag: 'rect', attrs: { x: 4, y: 14, width: 6, height: 6, rx: 1 } },
    { tag: 'path', attrs: { d: 'M14 14h2v2h-2zM18 14h2v2h-2zM14 18h2v2h-2zM18 18h2v2h-2z' } },
  ],
  clipboard: [
    { tag: 'rect', attrs: { x: 5, y: 5, width: 14, height: 16, rx: 2 } },
    { tag: 'path', attrs: { d: 'M9 5V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v1M9 12h6M9 16h4' } },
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
  svg.classList.add('icon');
  for (const shape of ICONS[name] ?? ICONS.info ?? []) {
    const node = document.createElementNS(SVG_NS, shape.tag);
    for (const [key, value] of Object.entries(shape.attrs)) node.setAttribute(key, String(value));
    svg.appendChild(node);
  }
  return svg;
}
