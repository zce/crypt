import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { validateVault } from '../src/prototype/schema';
import type { Site, Vault } from '../src/prototype/schema';
import {
  buildFillPlan,
  isAccountEligible,
  normalizeFillFields,
  resolveFill,
  resolveForHost,
} from '../src/prototype/fill-engine';
import type { FillDecision } from '../src/prototype/fill-engine';

const exampleRaw: unknown = JSON.parse(readFileSync(new URL('../fixtures/vault.example.json', import.meta.url), 'utf8'));
const vault: Vault = validateVault(exampleRaw);

function site(id: string): Site {
  const found = vault.sites.find((entry) => entry.id === id);
  if (!found) throw new Error('missing site ' + id);
  return structuredClone(found);
}

function autoSiteWith(overrides: Partial<Site['fill']>): Site {
  const s = site('site-example-co-uk');
  s.fill = { ...s.fill, ...overrides };
  return s;
}

function expectAction(decision: FillDecision, action: FillDecision['action'], code: string): void {
  expect(decision.action).toBe(action);
  expect(decision.code).toBe(code);
}

describe('fill intent helpers', () => {
  it('normalizes field order and capability checks', () => {
    expect(normalizeFillFields(['otp', 'password', 'username', 'password'])).toEqual(['username', 'password', 'otp']);
    const s = site('site-example-org');
    const withTotp = s.accounts[0]!;
    const withoutTotp = s.accounts[1]!;
    expect(isAccountEligible(withTotp, ['username', 'password', 'otp'])).toBe(true);
    expect(isAccountEligible(withoutTotp, ['username', 'password', 'otp'])).toBe(false);
    expect(isAccountEligible(withoutTotp, ['username', 'password'])).toBe(true);
  });

  it('builds a plan in canonical order and marks OTP only when requested and available', () => {
    const account = site('site-example-org').accounts[0]!;
    const full = buildFillPlan(account, ['otp', 'password', 'username']);
    expect(full.writes).toEqual([
      { field: 'username', value: 'alice@example.com' },
      { field: 'password', value: 'synthetic-forum-pass' },
    ]);
    expect(full.needsOtp).toBe(true);
    const passwordOnly = buildFillPlan(account, ['password']);
    expect(passwordOnly.writes).toEqual([{ field: 'password', value: 'synthetic-forum-pass' }]);
    expect(passwordOnly.needsOtp).toBe(false);
  });
});

describe('fill decision model', () => {
  it('auto-fills a single eligible account (silent case)', () => {
    const decision = resolveFill({ site: site('site-example-com'), intent: { fields: ['username', 'password', 'otp'] } });
    expectAction(decision, 'fill', 'single_account');
    if (decision.action !== 'fill') return;
    expect(decision.account.id).toBe('acct-mail-personal');
    expect(decision.plan.needsOtp).toBe(true);
    expect(decision.plan.writes.map((w) => w.field)).toEqual(['username', 'password']);
  });

  it('auto-fills the default account when no username hint is present and multiple accounts exist', () => {
    const decision = resolveFill({ site: site('site-example-co-uk'), intent: { fields: ['username', 'password'] } });
    expectAction(decision, 'fill', 'default_account');
    if (decision.action !== 'fill') return;
    expect(decision.account.id).toBe('acct-shop-work');
  });

  it('uses the username hint when it identifies exactly one account, overriding the default', () => {
    const s = site('site-example-org');
    const alice = resolveFill({ site: s, intent: { fields: ['username', 'password'], usernameHint: '  ALICE@example.com ' } });
    expectAction(alice, 'fill', 'hint_match');
    if (alice.action === 'fill') expect(alice.account.id).toBe('acct-forum-2024');

    const old = resolveFill({ site: s, intent: { fields: ['username', 'password'], usernameHint: 'alice-old@example.org' } });
    expectAction(old, 'fill', 'hint_match');
    if (old.action === 'fill') expect(old.account.id).toBe('acct-forum-old');
  });

  it('handles ambiguous usernames: default account if it matches, otherwise chooser of the matching accounts', () => {
    const withDefault = resolveFill({
      site: site('site-example-co-uk'),
      intent: { fields: ['username', 'password'], usernameHint: 'alice@example.com' },
    });
    expectAction(withDefault, 'fill', 'hint_ambiguous_default');
    if (withDefault.action === 'fill') expect(withDefault.account.id).toBe('acct-shop-work');

    const withoutDefault = resolveFill({
      site: autoSiteWith({ defaultAccountId: null }),
      intent: { fields: ['username', 'password'], usernameHint: 'alice@example.com' },
    });
    expectAction(withoutDefault, 'choose', 'hint_ambiguous');
    if (withoutDefault.action === 'choose') {
      expect(withoutDefault.accounts.map((a) => a.id)).toEqual(['acct-shop-personal', 'acct-shop-work']);
    }
  });

  it('never guesses on an unknown prefilled username; it offers the eligible accounts for explicit selection', () => {
    const decision = resolveFill({
      site: site('site-example-org'),
      intent: { fields: ['username', 'password'], usernameHint: 'someone-else@example.org' },
    });
    expectAction(decision, 'choose', 'hint_unknown');
    if (decision.action === 'choose') {
      expect(decision.accounts.map((a) => a.id)).toEqual(['acct-forum-2024', 'acct-forum-old']);
    }
  });

  it('filters accounts by required fields (OTP-only step ignores accounts without TOTP)', () => {
    const s = site('site-example-org');
    // Both accounts have username/password, but only acct-forum-2024 has TOTP.
    const otpOnly = resolveFill({ site: s, intent: { fields: ['otp'] } });
    expectAction(otpOnly, 'fill', 'single_account');
    if (otpOnly.action === 'fill') {
      expect(otpOnly.account.id).toBe('acct-forum-2024');
      expect(otpOnly.plan.writes).toEqual([]);
      expect(otpOnly.plan.needsOtp).toBe(true);
    }

    // Unknown username on an OTP step: the single eligible account is offered (not guessed).
    const unknownHint = resolveFill({ site: s, intent: { fields: ['otp'], usernameHint: 'alice-old@example.org' } });
    expectAction(unknownHint, 'choose', 'hint_unknown');
    if (unknownHint.action === 'choose') expect(unknownHint.accounts.map((a) => a.id)).toEqual(['acct-forum-2024']);

    // Site with no TOTP-capable account cannot fill an OTP field at all.
    const noTotp = resolveFill({ site: site('site-alice-github-io'), intent: { fields: ['otp'] } });
    expectAction(noTotp, 'none', 'no_eligible_accounts');
  });

  it('policy "choose" always shows the chooser (even for one account) until an account is explicitly chosen', () => {
    const s = site('site-alice-github-io');
    const asked = resolveFill({ site: s, intent: { fields: ['username', 'password'] } });
    expectAction(asked, 'choose', 'policy_choose');
    if (asked.action === 'choose') expect(asked.accounts.map((a) => a.id)).toEqual(['acct-pages']);

    const chosen = resolveFill({ site: s, intent: { fields: ['username', 'password'] }, chosenAccountId: 'acct-pages' });
    expectAction(chosen, 'fill', 'explicit_selection');
    if (chosen.action === 'fill') expect(chosen.account.id).toBe('acct-pages');
  });

  it('an explicit page-session choice overrides hint/default/ambiguity for the current fields', () => {
    const s = site('site-example-co-uk');
    const chosen = resolveFill({
      site: s,
      intent: { fields: ['username', 'password', 'otp'], usernameHint: 'alice@example.com' },
      chosenAccountId: 'acct-shop-personal',
    });
    expectAction(chosen, 'fill', 'explicit_selection');
    if (chosen.action === 'fill') {
      expect(chosen.account.id).toBe('acct-shop-personal');
      expect(chosen.plan.writes).toEqual([
        { field: 'username', value: 'alice@example.com' },
        { field: 'password', value: 'synthetic-shop-personal-pass' },
      ]);
      expect(chosen.plan.needsOtp).toBe(true);
    }
  });

  it('ignores an explicit choice that is not eligible for the current step, then applies normal rules', () => {
    const s = site('site-example-org');
    // acct-forum-old has no TOTP, so for a step requiring OTP the stale choice is
    // ignored; only acct-forum-2024 is eligible, so it is auto-filled.
    const decision = resolveFill({
      site: s,
      intent: { fields: ['username', 'password', 'otp'] },
      chosenAccountId: 'acct-forum-old',
    });
    expectAction(decision, 'fill', 'single_account');
    if (decision.action === 'fill') expect(decision.account.id).toBe('acct-forum-2024');
  });

  it('auto mode with multiple accounts and no hint/default asks for a selection', () => {
    const decision = resolveFill({ site: site('site-example-org'), intent: { fields: ['username', 'password'] } });
    expectAction(decision, 'choose', 'need_selection');
    if (decision.action === 'choose') {
      expect(decision.accounts.map((a) => a.id)).toEqual(['acct-forum-2024', 'acct-forum-old']);
    }
  });

  it('site policy "off" and ungrouped sites never fill; empty intents do nothing', () => {
    expectAction(resolveFill({ site: site('site-ungrouped'), intent: { fields: ['username', 'password'] } }), 'none', 'site_off');
    expectAction(resolveFill({ site: autoSiteWith({ mode: 'off', defaultAccountId: null }), intent: { fields: ['password'] } }), 'none', 'site_off');
    expectAction(resolveFill({ site: site('site-example-com'), intent: { fields: [] } }), 'none', 'empty_intent');
  });

  it('resolves hostname -> site -> decision through resolveForHost', () => {
    const matched = resolveForHost(vault, 'sub.shop.example.co.uk', { fields: ['password'] });
    expect(matched.site?.id).toBe('site-example-co-uk');
    expect(matched.decision?.action).toBe('fill');
    if (matched.decision?.action === 'fill') {
      expect(matched.decision.code).toBe('default_account');
      expect(matched.decision.plan.writes).toEqual([{ field: 'password', value: 'synthetic-shop-work-pass' }]);
    }
    const unmatched = resolveForHost(vault, 'unknown.example', { fields: ['username', 'password'] });
    expect(unmatched).toEqual({ site: null, decision: null });
  });

  it('filters out accounts that lack a required username or password capability', () => {
    const custom: Site = {
      id: 'site-cap',
      domain: 'cap.example',
      fill: { mode: 'auto', defaultAccountId: null },
      accounts: [
        { id: 'otp-only', title: 'OTP only', username: '', password: '', totp: { secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30 } },
        { id: 'full', title: 'Full', username: 'bob', password: 'pw' },
      ],
    };
    const usernamePassword = resolveFill({ site: custom, intent: { fields: ['username', 'password'] } });
    expectAction(usernamePassword, 'fill', 'single_account');
    if (usernamePassword.action === 'fill') expect(usernamePassword.account.id).toBe('full');

    const otp = resolveFill({ site: custom, intent: { fields: ['otp'] } });
    expectAction(otp, 'fill', 'single_account');
    if (otp.action === 'fill') expect(otp.account.id).toBe('otp-only');

    const passwordAndOtp = resolveFill({ site: custom, intent: { fields: ['password', 'otp'] } });
    expectAction(passwordAndOtp, 'none', 'no_eligible_accounts');

    const usernameOnly = resolveFill({ site: custom, intent: { fields: ['username'] } });
    expectAction(usernameOnly, 'fill', 'single_account');
    if (usernameOnly.action === 'fill') expect(usernameOnly.account.id).toBe('full');
  });
});
