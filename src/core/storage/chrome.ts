import { DEFAULT_SETTINGS, parseSessionState, sanitizeSettings } from '../session';
import type { AppSettings, SessionState } from '../session';

export const SETTINGS_KEY = 'crypt.settings';
export const SESSION_KEY = 'crypt.session';

function storageArea(area: 'local' | 'session'): chrome.storage.StorageArea {
  return area === 'session' ? chrome.storage.session : chrome.storage.local;
}

export async function loadSettings(): Promise<AppSettings> {
  try {
    const stored = await storageArea('local').get(SETTINGS_KEY);
    return sanitizeSettings(stored[SETTINGS_KEY]);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  await storageArea('local').set({ [SETTINGS_KEY]: sanitizeSettings(settings) });
}

export async function readSession(): Promise<SessionState | null> {
  try {
    const stored = await storageArea('session').get(SESSION_KEY);
    return parseSessionState(stored[SESSION_KEY]);
  } catch {
    return null;
  }
}

export async function writeSession(session: SessionState): Promise<void> {
  await storageArea('session').set({ [SESSION_KEY]: session });
}

export async function clearSession(): Promise<void> {
  try {
    await storageArea('session').remove(SESSION_KEY);
  } catch {
    // Nothing else to clear if the area is unavailable.
  }
}

/** Restricts chrome.storage.session to extension pages (no content scripts exist anyway). */
export async function restrictSessionAccess(): Promise<void> {
  try {
    if (chrome.storage.session.setAccessLevel) {
      await chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
    }
  } catch {
    // Older Chromium or tests may not support setAccessLevel; the default is already trusted-only.
  }
}
