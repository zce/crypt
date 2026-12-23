/** Runtime messages between the popup and the minimal lock-timer service worker. */
export const MSG_ACTIVITY = 'CRYPT_ACTIVITY';
export const MSG_LOCK = 'CRYPT_LOCK';

export interface ActivityMessage {
  type: typeof MSG_ACTIVITY;
}

export interface LockMessage {
  type: typeof MSG_LOCK;
}

export type RuntimeMessage = ActivityMessage | LockMessage;
