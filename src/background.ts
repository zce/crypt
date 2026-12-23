import { MSG_ACTIVITY, MSG_LOCK } from './core/messages';
import { SESSION_KEY, clearSession, readSession, restrictSessionAccess } from './core/storage/chrome';
import { isSessionExpired, remainingLockMs } from './core/session';

/**
 * Minimal MV3 service worker. It holds NO vault data and no decrypted items:
 * it only clears the in-memory chrome.storage.session key when the idle
 * deadline passes. While a session is active it keeps itself alive with a
 * lightweight extension API call every 20 seconds so the timeout is enforced
 * promptly even when the popup is closed. Every popup open also validates
 * expiresAt, so an expired session can never be used even if the worker was
 * suspended by the browser.
 */
const KEEPALIVE_INTERVAL_MS = 20_000;

let lockTimer: ReturnType<typeof setTimeout> | undefined;
let keepAliveTimer: ReturnType<typeof setInterval> | undefined;
let generation = 0;

function stopTimers(): void {
  generation += 1;
  if (lockTimer !== undefined) {
    clearTimeout(lockTimer);
    lockTimer = undefined;
  }
  if (keepAliveTimer !== undefined) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = undefined;
  }
}

async function lockNow(): Promise<void> {
  stopTimers();
  await clearSession();
}

/** Clears the session only if it is still due; a just-touched session wins the race. */
async function lockIfExpired(): Promise<void> {
  const latest = await readSession();
  if (latest && !isSessionExpired(latest, Date.now())) {
    await syncFromSession();
    return;
  }
  await lockNow();
}

async function syncFromSession(): Promise<void> {
  const currentGeneration = ++generation;
  const session = await readSession();
  if (currentGeneration !== generation) return;

  if (!session) {
    stopTimers();
    return;
  }
  const now = Date.now();
  if (isSessionExpired(session, now)) {
    await lockIfExpired();
    return;
  }

  if (lockTimer !== undefined) clearTimeout(lockTimer);
  lockTimer = setTimeout(() => {
    void lockIfExpired();
  }, remainingLockMs(session, now));

  if (keepAliveTimer === undefined) {
    keepAliveTimer = setInterval(() => {
      void (async () => {
        const latest = await readSession();
        if (!latest) {
          stopTimers();
          return;
        }
        if (isSessionExpired(latest, Date.now())) {
          await lockIfExpired();
          return;
        }
        // Calling an extension API resets the MV3 service worker idle timer.
        try {
          await chrome.runtime.getPlatformInfo();
        } catch {
          // Worker is shutting down; lazy expiry still protects the session.
        }
      })();
    }, KEEPALIVE_INTERVAL_MS);
  }
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  const type = typeof message === 'object' && message !== null ? (message as { type?: unknown }).type : undefined;
  if (type === MSG_ACTIVITY) {
    void syncFromSession();
    sendResponse({ ok: true });
    return false;
  }
  if (type === MSG_LOCK) {
    void lockNow();
    sendResponse({ ok: true });
    return false;
  }
  return false;
});

chrome.runtime.onInstalled.addListener(() => {
  void restrictSessionAccess();
  void syncFromSession();
});

chrome.runtime.onStartup.addListener(() => {
  // chrome.storage.session is already cleared on restart; clearing again makes
  // the "browser restart always requires unlock" invariant explicit.
  void restrictSessionAccess();
  void lockNow();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'session' || !(SESSION_KEY in changes)) return;
  const change = changes[SESSION_KEY];
  if (!change?.newValue) {
    stopTimers();
  } else {
    void syncFromSession();
  }
});

void restrictSessionAccess();
void syncFromSession();
