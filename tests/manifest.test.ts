import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const root = new URL('../', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('public/manifest.json', root), 'utf8'));

describe('MV3 manifest contract', () => {
  it('declares Crypt as a Manifest V3 extension with minimal permissions', () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.name).toBe('Crypt');
    expect([...manifest.permissions].sort()).toEqual(['activeTab', 'scripting', 'storage']);
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.optional_permissions).toBeUndefined();
    expect(manifest.content_scripts).toBeUndefined();
    expect(manifest.web_accessible_resources).toBeUndefined();
    expect(manifest.externally_connectable).toBeUndefined();
  });

  it('has a popup, a module service worker and a strict local CSP with WASM enabled', () => {
    expect(manifest.action.default_popup).toBe('popup.html');
    expect(manifest.background).toEqual({ service_worker: 'background.js', type: 'module' });
    expect(manifest.content_security_policy.extension_pages).toBe("script-src 'self' 'wasm-unsafe-eval'; object-src 'self'");
    expect(manifest.content_security_policy.extension_pages).not.toContain("'unsafe-eval'");
    expect(manifest.content_security_policy.extension_pages).not.toContain('unsafe-inline');
    expect(manifest.content_security_policy.extension_pages).not.toContain('http');
  });

  it('pins a stable extension key and derives the documented extension id', () => {
    expect(typeof manifest.key).toBe('string');
    const der = Buffer.from(manifest.key, 'base64');
    expect(der.length).toBeGreaterThan(256);
    const digest = createHash('sha256').update(der).digest('hex');
    const id = digest.slice(0, 32).replace(/[0-9a-f]/g, (char) => String.fromCharCode(97 + Number.parseInt(char, 16)));
    expect(id).toBe('ndfflbnaomjameeonkhljaebcflhpbhg');
    expect(manifest.key).toBe(JSON.parse(readFileSync(new URL('public/manifest.json', root), 'utf8')).key);
  });

  it('references icon assets that exist in the repository', () => {
    for (const size of ['16', '32', '48', '128']) {
      expect(existsSync(new URL('public/icons/icon-' + size + '.png', root))).toBe(true);
      expect(manifest.icons[size]).toBe('icons/icon-' + size + '.png');
    }
    expect(manifest.action.default_icon['48']).toBe('icons/icon-48.png');
  });
});
