import { findAutofillMatches } from './core/autofill/match';
import { generateTotpNow } from './core/totp';
import { readStoredVault } from './core/storage/idb';

/**
 * Minimal MV3 service worker:
 * - toolbar click opens the full-page panel;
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
        const vault = await readStoredVault();
        const matches = findAutofillMatches(vault.accounts, sender.url ?? '');
        sendResponse({
          matches: matches.map((account) => ({
            id: account.id,
            title: account.title,
            username: account.username,
            password: account.password,
            hasTotp: Boolean(account.totp),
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
        const vault = await readStoredVault();
        const account = findAutofillMatches(vault.accounts, sender.url ?? '').find((entry) => entry.id === id);
        if (!account?.totp) {
          sendResponse({ code: null });
          return;
        }
        const snapshot = await generateTotpNow(account.totp);
        sendResponse({ code: snapshot.code, period: snapshot.period, remainingSeconds: snapshot.remainingSeconds });
      } catch {
        sendResponse({ code: null });
      }
    })();
    return true;
  }

  return false;
});
