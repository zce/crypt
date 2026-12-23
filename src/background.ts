import { findAutofillMatches } from './core/autofill/match';
import { generateTotpNow } from './core/totp';
import { readStoredVault } from './core/storage/idb';

/**
 * Minimal MV3 service worker:
 * - toolbar click (or the extension options entry) opens the full-page panel;
 * - content scripts ask for site-matched credentials and fresh TOTP codes.
 * The worker never logs or transmits vault data; all messages are local.
 */
const MSG_GET_MATCHES = 'CRYPT_GET_MATCHES';
const MSG_GET_OTP = 'CRYPT_GET_OTP';
const PANEL_URL = chrome.runtime.getURL('panel.html');

chrome.action.onClicked.addListener(() => {
  void chrome.tabs.create({ url: PANEL_URL });
});

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !sender.tab) return false;
  const type = typeof message === 'object' && message !== null ? (message as { type?: unknown }).type : undefined;

  if (type === MSG_GET_MATCHES) {
    void (async () => {
      try {
        const payload = await readStoredVault();
        const matches = payload ? findAutofillMatches(payload.items, sender.url ?? '') : [];
        sendResponse({
          matches: matches.map(({ id, title, username, password, hasTotp }) => ({
            id,
            title,
            username,
            password,
            hasTotp,
          })),
        });
      } catch {
        sendResponse({ matches: [] });
      }
    })();
    return true;
  }

  if (type === MSG_GET_OTP) {
    const id = typeof message === 'object' && message !== null ? (message as { id?: unknown }).id : undefined;
    void (async () => {
      try {
        if (typeof id !== 'string') {
          sendResponse({ code: null });
          return;
        }
        const payload = await readStoredVault();
        if (!payload) {
          sendResponse({ code: null });
          return;
        }
        const match = findAutofillMatches(payload.items, sender.url ?? '').find((entry) => entry.id === id);
        const item = payload.items.find((entry) => entry.id === id);
        if (!match || !item?.totp) {
          sendResponse({ code: null });
          return;
        }
        const snapshot = await generateTotpNow(item.totp);
        sendResponse({ code: snapshot.code, period: snapshot.period, remainingSeconds: snapshot.remainingSeconds });
      } catch {
        sendResponse({ code: null });
      }
    })();
    return true;
  }

  return false;
});
