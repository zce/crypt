import { base64ToBytes, bytesToBase64 } from './encoding';

export const DEFAULT_AUTO_LOCK_MS = 5 * 60 * 1000;
export const AUTO_LOCK_OPTIONS_MS = [60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000] as const;

export interface AppSettings {
  autoLockMs: number;
}

export const DEFAULT_SETTINGS: Readonly<AppSettings> = Object.freeze({ autoLockMs: DEFAULT_AUTO_LOCK_MS });

/** Only whitelisted auto-lock durations are accepted; anything else falls back to 5 minutes. */
export function sanitizeAutoLockMs(value: unknown): number {
  if (typeof value === 'number' && (AUTO_LOCK_OPTIONS_MS as readonly number[]).includes(value)) return value;
  return DEFAULT_AUTO_LOCK_MS;
}

export function sanitizeSettings(value: unknown): AppSettings {
  const raw = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  return { autoLockMs: sanitizeAutoLockMs(raw.autoLockMs) };
}

/**
 * Unlocked session material. Stored only in chrome.storage.session (in memory,
 * cleared on browser restart / extension reload, not exposed to content scripts).
 * Never written to IndexedDB, chrome.storage.local, or localStorage.
 */
export interface SessionState {
  /** Base64 raw 32-byte vault key. */
  key: string;
  createdAt: number;
  lastActivityAt: number;
  expiresAt: number;
}

export function createSession(keyBytes: Uint8Array, nowMs: number, autoLockMs: number): SessionState {
  const duration = sanitizeAutoLockMs(autoLockMs);
  return {
    key: bytesToBase64(keyBytes),
    createdAt: nowMs,
    lastActivityAt: nowMs,
    expiresAt: nowMs + duration,
  };
}

export function isSessionExpired(session: Pick<SessionState, 'expiresAt'>, nowMs: number): boolean {
  return !Number.isFinite(session.expiresAt) || nowMs >= session.expiresAt;
}

export function remainingLockMs(session: Pick<SessionState, 'expiresAt'>, nowMs: number): number {
  return Math.max(0, session.expiresAt - nowMs);
}

export function touchSession(session: SessionState, nowMs: number, autoLockMs: number): SessionState {
  return {
    ...session,
    lastActivityAt: nowMs,
    expiresAt: nowMs + sanitizeAutoLockMs(autoLockMs),
  };
}

export function sessionKeyBytes(session: Pick<SessionState, 'key'>): Uint8Array {
  return base64ToBytes(session.key);
}

/** Validates untrusted chrome.storage.session content before use. */
export function parseSessionState(value: unknown): SessionState | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.key !== 'string' || typeof raw.expiresAt !== 'number' || typeof raw.createdAt !== 'number' || typeof raw.lastActivityAt !== 'number') {
    return null;
  }
  try {
    const bytes = base64ToBytes(raw.key);
    if (bytes.length !== 32) return null;
  } catch {
    return null;
  }
  if (!Number.isFinite(raw.expiresAt) || !Number.isFinite(raw.createdAt) || !Number.isFinite(raw.lastActivityAt)) return null;
  return {
    key: raw.key,
    createdAt: raw.createdAt,
    lastActivityAt: raw.lastActivityAt,
    expiresAt: raw.expiresAt,
  };
}
