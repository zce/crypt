import { describe, expect, it } from 'vitest';
import {
  AUTO_LOCK_OPTIONS_MS,
  DEFAULT_AUTO_LOCK_MS,
  DEFAULT_SETTINGS,
  createSession,
  isSessionExpired,
  parseSessionState,
  remainingLockMs,
  sanitizeAutoLockMs,
  sanitizeSettings,
  sessionKeyBytes,
  touchSession,
} from '../src/core/session';
import { randomBytes } from '../src/core/crypto';

describe('session and auto-lock helpers', () => {
  it('defaults to a 5 minute auto-lock and whitelists options', () => {
    expect(DEFAULT_AUTO_LOCK_MS).toBe(5 * 60 * 1000);
    expect(DEFAULT_SETTINGS.autoLockMs).toBe(300_000);
    expect(AUTO_LOCK_OPTIONS_MS).toEqual([60_000, 300_000, 900_000, 1_800_000]);
    expect(sanitizeAutoLockMs(60_000)).toBe(60_000);
    expect(sanitizeAutoLockMs(123)).toBe(DEFAULT_AUTO_LOCK_MS);
    expect(sanitizeAutoLockMs('5m')).toBe(DEFAULT_AUTO_LOCK_MS);
    expect(sanitizeSettings({ autoLockMs: 900_000 })).toEqual({ autoLockMs: 900_000 });
    expect(sanitizeSettings(null)).toEqual({ autoLockMs: DEFAULT_AUTO_LOCK_MS });
  });

  it('creates, touches and expires a session based on the activity deadline', () => {
    const key = randomBytes(32);
    const session = createSession(key, 1_000, 300_000);
    expect(sessionKeyBytes(session)).toEqual(key);
    expect(session.expiresAt).toBe(301_000);
    expect(isSessionExpired(session, 300_999)).toBe(false);
    expect(isSessionExpired(session, 301_000)).toBe(true);
    expect(remainingLockMs(session, 300_500)).toBe(500);
    expect(remainingLockMs(session, 400_000)).toBe(0);

    const touched = touchSession(session, 200_000, 60_000);
    expect(touched.createdAt).toBe(1_000);
    expect(touched.lastActivityAt).toBe(200_000);
    expect(touched.expiresAt).toBe(260_000);
    expect(isSessionExpired(touched, 259_999)).toBe(false);
    expect(isSessionExpired(touched, 260_000)).toBe(true);
  });

  it('rejects malformed stored session data', () => {
    const valid = createSession(randomBytes(32), 0, 300_000);
    expect(parseSessionState(valid)).toEqual(valid);
    expect(parseSessionState(null)).toBeNull();
    expect(parseSessionState({ ...valid, key: 'not base64!' })).toBeNull();
    expect(parseSessionState({ ...valid, key: btoa('too short') })).toBeNull();
    expect(parseSessionState({ ...valid, expiresAt: 'soon' })).toBeNull();
    expect(parseSessionState({ ...valid, expiresAt: Number.NaN })).toBeNull();
  });
});
