import { matchSiteByHost } from './schema';
import type { Account, Site, Vault } from './schema';

export const FILL_FIELDS = ['username', 'password', 'otp'] as const;

/** Fillable inputs detected on the current page (independent of DOM details). */
export type FillField = (typeof FILL_FIELDS)[number];

/**
 * What the DOM detector reports: which fillable inputs are present right now
 * and the current username/email input value (if any). For multi-step logins
 * this is recomputed for each step.
 */
export interface FillIntent {
  fields: FillField[];
  usernameHint?: string;
}

export interface FillWrite {
  field: 'username' | 'password';
  value: string;
}

export interface FillPlan {
  accountId: string;
  /** Values to write, in canonical order (username before password). */
  writes: FillWrite[];
  /** True when the page also has an OTP input and the runtime must request a fresh code. */
  needsOtp: boolean;
}

export type FillDecisionCode =
  | 'empty_intent'
  | 'site_off'
  | 'no_eligible_accounts'
  | 'explicit_selection'
  | 'policy_choose'
  | 'hint_match'
  | 'hint_ambiguous_default'
  | 'hint_ambiguous'
  | 'hint_unknown'
  | 'default_account'
  | 'single_account'
  | 'need_selection';

export type FillDecision =
  | { action: 'none'; code: FillDecisionCode; site: Site }
  | { action: 'choose'; code: FillDecisionCode; site: Site; accounts: Account[] }
  | { action: 'fill'; code: FillDecisionCode; site: Site; account: Account; plan: FillPlan };

export interface ResolveFillOptions {
  site: Site;
  intent: FillIntent;
  /** Account already picked by the user in the in-page chooser (persists for this page session). */
  chosenAccountId?: string | null;
}

export interface PageFillResult {
  site: Site | null;
  decision: FillDecision | null;
}

export function normalizeFillFields(fields: readonly FillField[]): FillField[] {
  return FILL_FIELDS.filter((field) => fields.includes(field));
}

function normalizeUsername(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * An account is eligible only if it has every value required by the present inputs.
 * Examples: an OTP-only step ignores accounts without TOTP; a password step ignores
 * accounts with an empty password; a username step ignores accounts with an empty username.
 */
export function isAccountEligible(account: Account, fields: readonly FillField[]): boolean {
  return fields.every((field) => {
    if (field === 'username') return account.username.trim().length > 0;
    if (field === 'password') return account.password.length > 0;
    return Boolean(account.totp);
  });
}

export function buildFillPlan(account: Account, fields: readonly FillField[]): FillPlan {
  const ordered = normalizeFillFields(fields);
  const writes: FillWrite[] = [];
  for (const field of ordered) {
    if (field === 'username') writes.push({ field, value: account.username });
    else if (field === 'password') writes.push({ field, value: account.password });
  }
  return {
    accountId: account.id,
    writes,
    needsOtp: ordered.includes('otp') && Boolean(account.totp),
  };
}

function none(code: FillDecisionCode, site: Site): FillDecision {
  return { action: 'none', code, site };
}

function choose(code: FillDecisionCode, site: Site, accounts: Account[]): FillDecision {
  return { action: 'choose', code, site, accounts };
}

function fill(code: FillDecisionCode, site: Site, account: Account, fields: readonly FillField[]): FillDecision {
  return { action: 'fill', code, site, account, plan: buildFillPlan(account, fields) };
}

/**
 * Resolves what to do for one detected input step.
 *
 * Priority:
 * 1. No requested fields -> none.
 * 2. Site policy "off" (or ungrouped) -> none.
 * 3. Keep only eligible accounts for the present fields; none eligible -> none.
 * 4. Explicit page-session choice (if still eligible) -> fill it.
 * 5. Policy "choose" -> chooser.
 * 6. Policy "auto":
 *    - username hint matches one eligible account -> fill it;
 *    - username hint matches several -> default account if it is one of them, else chooser of those;
 *    - username hint matches none -> chooser of all eligible accounts (explicit overwrite only);
 *    - no hint: default account -> fill; one eligible account -> fill; otherwise chooser.
 */
export function resolveFill(options: ResolveFillOptions): FillDecision {
  const { site, chosenAccountId } = options;
  const fields = normalizeFillFields(options.intent.fields);
  const hint = normalizeUsername(options.intent.usernameHint ?? '');

  if (fields.length === 0) return none('empty_intent', site);
  if (site.domain === null || site.fill.mode === 'off') return none('site_off', site);

  const eligible = site.accounts.filter((account) => isAccountEligible(account, fields));
  if (eligible.length === 0) return none('no_eligible_accounts', site);

  const eligibleById = new Map(eligible.map((account) => [account.id, account]));
  if (chosenAccountId) {
    const chosen = eligibleById.get(chosenAccountId);
    if (chosen) return fill('explicit_selection', site, chosen, fields);
  }

  if (site.fill.mode === 'choose') return choose('policy_choose', site, eligible);

  const defaultAccount = site.fill.defaultAccountId ? eligibleById.get(site.fill.defaultAccountId) : undefined;

  if (hint) {
    const hintMatches = eligible.filter((account) => normalizeUsername(account.username) === hint);
    if (hintMatches.length === 1) return fill('hint_match', site, hintMatches[0]!, fields);
    if (hintMatches.length > 1) {
      if (defaultAccount && hintMatches.some((account) => account.id === defaultAccount.id)) {
        return fill('hint_ambiguous_default', site, defaultAccount, fields);
      }
      return choose('hint_ambiguous', site, hintMatches);
    }
    // Unknown username value: never guess a password for a different identity.
    return choose('hint_unknown', site, eligible);
  }

  if (defaultAccount) return fill('default_account', site, defaultAccount, fields);
  if (eligible.length === 1) return fill('single_account', site, eligible[0]!, fields);
  return choose('need_selection', site, eligible);
}

/** Convenience wrapper for the service-worker path: match the frame hostname, then resolve. */
export function resolveForHost(
  vault: Vault,
  hostname: string,
  intent: FillIntent,
  chosenAccountId?: string | null,
): PageFillResult {
  const site = matchSiteByHost(vault.sites, hostname);
  if (!site) return { site: null, decision: null };
  return { site, decision: resolveFill({ site, intent, chosenAccountId }) };
}
