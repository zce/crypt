# Crypt prototype: data schema v1 and fill model

Status: **design prototype, not yet wired into the extension's import or content script**.
The production 0.2.1 extension (panel, import, autofill) is intentionally left
unchanged in this round. This document defines what we want to store and how
filling should be decided before redesigning import.

Files:

- `schema/vault.schema.json` — JSON Schema (draft 2020-12) for Vault v1.
- `src/prototype/schema.ts` — TypeScript types, run-time validation, normalization,
  hostname → site matching.
- `src/prototype/fill-engine.ts` — pure fill decision engine.
- `fixtures/vault.example.json` — synthetic example vault used by the prototype and tests.
- `prototype.html` + `src/prototype/` — interactive prototype page.
- `tests/prototype-schema.test.ts`, `tests/fill-engine.test.ts` — contract tests.

---

## 1. Design goals

1. **Storage is independent from import.** Import sources, CSV row numbers, batch
   ids, provider names, import histories and "conflict" flags do not live inside
   the vault records. Import will later be a separate layer that proposes changes
   to this model.
2. **Site and account are different things.** A site (grouped by registrable
   domain) can contain many accounts, including accounts that share a username.
3. **Filling is a deterministic function** of: matched site, present inputs,
   username-field hint, page-session account choice and the site's fill policy.
4. **No hidden guessing.** Ambiguity resolves to a chooser, never to a random
   password. A filled value is only written when the decision says `fill`.
5. **Small, explicit schema.** Unknown properties are rejected; version is
   explicit; optional fields are genuinely optional.

---

## 2. Data schema (v1)

```text
Vault
└── sites: Site[]
    ├── id, domain, label?, fill: FillPolicy
    └── accounts: Account[]
        ├── id, title, username, password
        ├── totp?: Totp
        └── urls?, notes?, tags?
```

### Vault

| Field | Type | Notes |
| --- | --- | --- |
| `schemaVersion` | `1` | Const; bump on breaking changes. |
| `sites` | `Site[]` | May be empty. Non-null site domains must be unique. |

### Site

| Field | Type | Notes |
| --- | --- | --- |
| `id` | non-empty string | Unique, stable. |
| `domain` | string \| null | **Grouping and matching unit.** A registrable domain (eTLD+1), an exact localhost/IP host, or `null` for an ungrouped site. |
| `label` | string? | Display label. Required when `domain` is `null`; optional otherwise. |
| `fill` | FillPolicy | Per-site autofill policy. |
| `accounts` | Account[] | At least one account. |

Domain rules enforced by validation:

- `example.com`, `example.co.uk`, `alice.github.io` are valid site domains.
- `www.example.com`, `shop.example.co.uk` are **not** (they are subdomains; they
  belong under their registrable domain).
- `co.uk`, `github.io` are **not** (public suffixes).
- `localhost`, `intranet`, `192.168.1.1`, `[::1]` are valid exact-match hosts.
- `null` means the records are kept but never matched or autofilled; such a site
  must use `fill.mode = "off"` and carry a label (for example `无站点`).

All accounts under a site are candidates on any subdomain of that domain:
`shop.example.co.uk` → site `example.co.uk`; `sub.alice.github.io` → site
`alice.github.io`; `bob.github.io` and `github.io` match nothing.

> This is a deliberate change from 0.2.1's stricter per-URL host matching. It
> matches the requested "one domain group, multiple accounts" mental model.
> The trade-off: a saved account for `mail.example.com` is also offered on
> `forum.example.com`. See [Open questions](#7-open-questions-for-review).

### FillPolicy

| Field | Type | Notes |
| --- | --- | --- |
| `mode` | `"auto"` \| `"choose"` \| `"off"` | `auto`: fill when unambiguous, hinted or defaulted. `choose`: always ask first. `off`: never autofill. |
| `defaultAccountId` | string \| null? | Used only by `auto` when the username hint is empty/ambiguous. Must reference an account in the same site. Must be null/omitted when `mode` is not `auto`. Normalized to `null` when omitted. |

### Account

| Field | Type | Notes |
| --- | --- | --- |
| `id` | non-empty string | Globally unique across the vault. |
| `title` | non-empty string | Human label; distinguishes accounts sharing a username (e.g. "Example Shop（工作）"). |
| `username` | string | Login identifier. May be empty for TOTP-only accounts. |
| `password` | string | May be empty for TOTP-only accounts. |
| `totp` | Totp? | Optional TOTP configuration. |
| `urls` | string[]? | Reference login URLs only. Does **not** drive matching or grouping. |
| `notes` | string? | Free-form notes. |
| `tags` | string[]? | Optional labels (e.g. work/personal); no "vault"/"folder" field in the core schema. |

There is **no conflict concept** in storage. Two accounts may share a username or
even identical passwords; they are simply two accounts with different `id` and
`title`. Reconciling duplicates or conflicting rows belongs to import, not to
the stored model.

### Totp

```ts
{ secret: string;              // normalized Base32, uppercase, no spaces/padding
  algorithm: 'SHA1' | 'SHA256' | 'SHA512';
  digits: 6 | 7 | 8;
  period: number;              // 1..3600 seconds
  issuer?: string;
  account?: string }           // labels from otpauth:// (display only)
```

Validation reuses `normalizeTotpConfig` (friendly input such as lowercase Base32
is normalized; invalid values fail with `SchemaError`).

### What is intentionally not stored

- Import provider, CSV file name, batch id, row number, imported time, stats,
  warnings, import history.
- Import "source"/"sources"/"provenance" and conflict markers.
- Encryption/session metadata (orthogonal to this schema; not part of the
  prototype).
- Derived match hosts: matching is computed from `Site.domain`.

JSON Schema enforces shape/type constraints; the run-time validator additionally
enforces global uniqueness, `defaultAccountId` references, registrable-domain
rules and domainless-site constraints. The two are tested together using Ajv.

---

## 3. Fill model

Filling is split into three explicit stages:

```text
DOM detection ──► FillIntent { fields[], usernameHint? }
                         │
Page session ──► chosenAccountId?   ──►  resolveFill(Site, FillIntent, chosenAccountId)
Site policy ──► FillPolicy { mode, defaultAccountId? }          │
                                                                 ▼
                                    FillDecision:
                                      none   { code }
                                      choose { code, accounts[] }  → show account chooser
                                      fill   { code, account, plan { writes[], needsOtp } }
```

- **DOM detection** reports which fillable inputs are present right now and the
  current username/email value. It does not know about accounts.
- **FillPolicy** is per-site and decides how much autonomy to give.
- **Page session choice** is transient (not stored in the Vault): after the user
  clicks an account in the chooser, that account id is kept for the current page
  session so later multi-step inputs reuse it.
- **FillPlan** lists target values in canonical order `username`, `password`;
  `needsOtp` tells the runtime to request a fresh TOTP code at fill time.

### 3.1 Capability filtering

Only accounts that can satisfy **every present field** are eligible:

| Present field | Account must have |
| --- | --- |
| `username` | non-empty `username` |
| `password` | non-empty `password` |
| `otp` | `totp` configured |

Examples: an OTP-only step ignores accounts without TOTP; a password step ignores
TOTP-only accounts; a combined username+password+OTP step requires all three.
If no account is eligible → `none` (`no_eligible_accounts`).

### 3.2 Decision priority

1. No fields requested → `none` (`empty_intent`).
2. Site is ungrouped or `mode = "off"` → `none` (`site_off`).
3. Filter to eligible accounts; zero → `none` (`no_eligible_accounts`).
4. Page-session `chosenAccountId` is eligible → **fill it** (`explicit_selection`).
5. `mode = "choose"` → **chooser** of all eligible accounts (`policy_choose`), even if
   there is only one.
6. `mode = "auto"`:
   - `usernameHint` non-empty:
     - matches exactly one eligible account → **fill it** (`hint_match`);
     - matches several:
       - default account is among them → **fill default** (`hint_ambiguous_default`);
       - otherwise → **chooser of the matching accounts** (`hint_ambiguous`);
     - matches none → **chooser of all eligible accounts** (`hint_unknown`); never
       guess a password for a different username.
   - `usernameHint` empty:
     - default account exists/eligible → **fill default** (`default_account`);
     - exactly one eligible account → **fill it** (`single_account`);
     - otherwise → **chooser of all eligible accounts** (`need_selection`).

Username matching is `trim().toLowerCase()` equality.

Note: a username hint only exists when a username/email input is actually present
on the page; on password-only or OTP-only steps the hint is empty.

### 3.3 Decision outcomes

| Decision | Meaning | Runtime behavior |
| --- | --- | --- |
| `none` | Do nothing | No DOM writes, no chooser. |
| `choose` | Pick an account first | Show chooser with the returned eligible accounts. Clicking one sets `chosenAccountId` for the page session and re-resolves (→ `fill` with `explicit_selection`). |
| `fill` | Write the plan | Write returned username/password values into present empty inputs (or overwrite on explicit selection); if `needsOtp`, request a fresh TOTP code for `account.id`; show the selected-account chip when the site has multiple accounts or mode is `choose`. |

### 3.4 Worked examples (from `fixtures/vault.example.json`)

| Host | Site policy | Present fields | Hint | Chosen | Decision |
| --- | --- | --- | --- | --- | --- |
| `mail.example.com` | example.com auto, 1 account | username, password, otp | — | — | fill `single_account` (with TOTP) |
| `shop.example.co.uk` | example.co.uk auto, 2 accounts, default work | username, password | — | — | fill `default_account` (work) |
| `shop.example.co.uk` | same, default removed | username, password | — | — | choose `need_selection` (2 accounts) |
| `shop.example.co.uk` | auto, default work | username, password | alice@example.com (both) | — | fill `hint_ambiguous_default` (work) |
| `shop.example.co.uk` | auto, default work | username, password | alice@example.com | personal | fill `explicit_selection` (personal) |
| `alice.github.io` | choose, 1 account | username, password | — | — | choose `policy_choose` |
| `forum.example.org` | auto, 2 accounts, no default | username, password | alice@example.com | — | fill `hint_match` (2024) |
| `forum.example.org` | auto | username, password | unknown text | — | choose `hint_unknown` (both) |
| `forum.example.org` | auto | otp only | — | — | fill `single_account` (2024; old account lacks TOTP) |
| `unknown.example` | no matching site | any | — | — | none (no site) |

The example vault deliberately contains two accounts sharing the username
`alice@example.com` under `example.co.uk` with different passwords and TOTP
parameters, plus accounts with different usernames under `example.org` where only
one has TOTP.

---

## 4. Prototype page

Open either:

```bash
npm run prototype
# then open http://127.0.0.1:4173/prototype.html
```

or build and load the extension, then open
`chrome-extension://ndfflbnaomjameeonkhljaebcflhpbhg/prototype.html`.

What it shows:

- **Internal schema summary** and the full current Vault JSON (updates as you edit
  policies).
- **Example Vault** grouped by site, with editable `fill.mode` and
  `defaultAccountId`, and account capability badges (`TOTP`, 无用户名, 无密码).
- **Fill simulator**: type/select a page hostname, toggle which inputs are present
  (username/password/OTP), choose the username hint, optionally simulate an
  already chosen account, and see the decision, reason code, eligible accounts,
  and the write plan (password masked with a reveal toggle; OTP generated live).
- Clicking a candidate in a `choose` decision simulates clicking it in the in-page
  chooser: it becomes the page-session `chosenAccountId`, and the decision flips to
  `fill / explicit_selection`.

The page is memory-only (no persistence) and contains synthetic data only.

---

## 5. What stays / changes relative to 0.2.1

| Area | 0.2.1 today | Prototype v1 |
| --- | --- | --- |
| Storage entity | flat `VaultItem[]` with `urls`, `hosts`, `registrableDomains`, `source`, `sources`, import stats/history | `Vault { sites: [{ domain, fill, accounts[] }] }`; no import metadata |
| Grouping | derived in panel by primary registrable domain | explicit `Site` entity |
| Multiple accounts under a domain | separate vault items; conflict flag | ordinary `Account[]`; no conflict concept |
| Matching | exact host or parent-domain only | site domain (registrable domain) + subdomains; exact localhost/IP |
| Fill strategy | implicit in content script (single → auto; multiple → chooser/chip) | explicit `FillPolicy` per site: `auto`, `choose`, `off` + optional default account |
| Field eligibility | partial (OTP/chooser rules embedded in DOM code) | explicit capability filter for username/password/otp |
| Page-session choice | `selectedCredentialId` inside content script | explicit input to `resolveFill`, transient by design |
| Import | implemented in panel/reconciler | out of scope for now; will target this schema later |

Nothing in 0.2.1 was deleted or rewired for this prototype; import and production
autofill continue to work as before until the schema/fill model is agreed.

---

## 6. Suggested implementation plan after review

1. **Lock Schema v1** (adjust fields/policies based on feedback), freeze fixture and
   JSON Schema tests.
2. **Storage**: store `Vault` in IndexedDB; remove import provenance from stored
   records; add migration (or clean re-import, since data is local and plaintext).
3. **Fill engine**: make the content script produce `FillIntent` only; move all
   decisions into a pure module equivalent to `src/prototype/fill-engine.ts`;
   implement chooser/chip and write plans from `FillDecision`.
4. **Panel**: render sites/accounts from `Vault`; edit site `fill.mode` and
   `defaultAccountId`; keep import preview as a separate step.
5. **Import redesign**: adapters emit normalized candidates; a planner maps them
   into `Site`/`Account` objects (match by site domain + username/title; decide how
   to handle duplicates/conflicting passwords); preview shows diffs against the
   new schema. Only then integrate with the panel.

---

## 7. Open questions for review

1. **Matching scope**: should an account be offered on *every* subdomain of the
   site domain (prototype behavior), or should matching stay tighter (only saved
   host + its subdomains)? Domain-level matching is simpler and matches "one
   domain, many accounts"; it is slightly broader than 0.2.1.
2. **Default account in `auto`**: should `defaultAccountId` fill silently (as in the
   prototype, with a chip to switch) or should it still open the chooser/require a
   click? Prototype: fill silently, but explicit page-session choice always wins.
3. **Policy surface**: is site-level `auto | choose | off` + one default account
   enough, or do we need per-account settings or host overrides?
4. **Account fields**: keep `urls` as reference only? Is `tags` enough for
   personal/work/vault grouping, or should there be a first-class `vault` field?
5. **Same-username accounts**: prototype treats them as ordinary separate
   accounts and uses title + chooser. Is that the desired storage semantics
   (leaving duplicate/conflict handling entirely to import)?
6. **Ungrouped accounts**: `domain: null` with `fill.mode: "off"` keeps no-URL
   records searchable in the panel but never autofilled. Is that what you want, or
   should they be excluded from the Vault entirely?
