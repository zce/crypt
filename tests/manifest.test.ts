import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const root = new URL('../', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('public/manifest.json', root), 'utf8'));

describe('MV3 manifest contract', () => {
  it('declares Crypt 0.3.0 with a full-page panel action and only clipboardRead permission', () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.name).toBe('Crypt');
    expect(manifest.version).toBe('0.3.0');
    expect(manifest.permissions).toEqual(['clipboardRead']);
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.optional_permissions).toBeUndefined();
    expect(manifest.web_accessible_resources).toBeUndefined();
    expect(manifest.externally_connectable).toBeUndefined();
  });

  it('opens a full-page management panel from the toolbar action instead of a popup', () => {
    expect(manifest.action.default_popup).toBeUndefined();
    expect(manifest.action.default_title).toBe('__MSG_actionTitle__');
    expect(manifest.options_ui).toEqual({ page: 'panel.html', open_in_tab: true });
    expect(manifest.background).toEqual({ service_worker: 'background.js', type: 'module' });
  });

  it('localizes extension metadata for English and Simplified Chinese browsers', () => {
    expect(manifest.default_locale).toBe('en');
    expect(manifest.description).toBe('__MSG_extensionDescription__');
    const en = JSON.parse(readFileSync(new URL('public/_locales/en/messages.json', root), 'utf8'));
    const zh = JSON.parse(readFileSync(new URL('public/_locales/zh_CN/messages.json', root), 'utf8'));
    expect(en.actionTitle.message).toContain('Crypt');
    expect(zh.actionTitle.message).toContain('Crypt');
    expect(en.extensionDescription.message).toContain('autofill');
    expect(zh.extensionDescription.message).toContain('自动填充');
  });

  it('injects the silent autofill content script on http/https pages and frames', () => {
    expect(manifest.content_scripts).toHaveLength(1);
    expect(manifest.content_scripts[0]).toEqual({
      matches: ['http://*/*', 'https://*/*'],
      js: ['content.js'],
      run_at: 'document_idle',
      all_frames: true,
    });
  });

  it('relies on the default strict MV3 CSP (no custom relaxation)', () => {
    expect(manifest.content_security_policy).toBeUndefined();
  });

  it('pins a stable extension key and derives the documented extension id', () => {
    expect(typeof manifest.key).toBe('string');
    const der = Buffer.from(manifest.key, 'base64');
    expect(der.length).toBeGreaterThan(256);
    const digest = createHash('sha256').update(der).digest('hex');
    const id = digest.slice(0, 32).replace(/[0-9a-f]/g, (char) => String.fromCharCode(97 + Number.parseInt(char, 16)));
    expect(id).toBe('ndfflbnaomjameeonkhljaebcflhpbhg');
  });

  it('keeps package.json and manifest versions in sync for tagged releases', () => {
    const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
    expect(pkg.version).toBe(manifest.version);
  });

  it('references icon assets that exist in the repository', () => {
    for (const size of ['16', '32', '48', '128']) {
      expect(existsSync(new URL('public/icons/icon-' + size + '.png', root))).toBe(true);
      expect(manifest.icons[size]).toBe('icons/icon-' + size + '.png');
    }
    expect(manifest.action.default_icon['48']).toBe('icons/icon-48.png');
  });
});
