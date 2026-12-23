# Crypt prototype: storage model v2 (user-story driven)

Status: **design prototype, not wired into the extension's import or content script**.
FillPolicy and import design are intentionally out of scope for this round. The
production 0.2.1 extension is unchanged.

Files:

- `schema/vault.schema.json` — JSON Schema (draft 2020-12), `$id urn:crypt:vault-schema:2`.
- `src/prototype/schema.ts` — types, validation/normalization, host-scope semantics, derived site grouping.
- `fixtures/vault.example.json` — synthetic example vault with 10 accounts covering the stories below.
- `prototype.html` + `src/prototype/` — storage prototype page (grouped vs raw account view + JSON).
- `tests/storage-schema.test.ts` — JSON Schema/runtime agreement, validation, host scope, grouping.

---

## 1. What changed from prototype v1, and why

Prototype v1 stored `Vault { sites: [{ domain, fill: FillPolicy, accounts }] }`.
Two problems surfaced:

1. FillPolicy was being designed together with storage. That mixed "what is a
   credential" with "how should autofill behave".
2. Storing accounts inside a `Site` forced every account to belong to exactly one
   site object, and made `Site.domain` both the grouping key and the match scope.
   Real data does not fit that cleanly: one account can have several URLs/hosts,
   sometimes across registrable domains (SSO, service migrations), and subdomains
   are often separate applications under the same registrable domain.

Prototype v2 puts **accounts first**:

- `Vault` is just `{ schemaVersion: 2, accounts: Account[] }`.
- Site grouping is a **derived view** based on each account's primary host.
- Each account stores its own `hosts[]` match scope (primary first) and raw `urls[]`.
- FillPolicy, default account and chooser rules are not stored here.

---

## 2. User stories → storage requirements

### US1 — A single login
> My GitHub login: title, username/email, password, optional TOTP and notes.

**Storage:** one `Account` record; `totp?`, `notes?`, `tags?` optional.

### US2 — Several accounts on the same site, possibly sharing a username
> At `shop.example.co.uk` I have a personal and a work account. Both log in with
> `alice@example.com`, but passwords and TOTP parameters differ.

**Storage:** accounts are independent records with stable `id` and `title`.
There is no uniqueness constraint on username, password or title. "Conflict" is
not a storage concept; duplicate/merge logic belongs to import.

### US3 — Root domain and subdomains are different applications
> `mail.example.com` and `forum.example.com` are both under `example.com`, but
> credentials are not interchangeable. An account saved for `example.com` as a
> whole should cover its subdomains.

**Storage:** `hosts[]` records match scopes, primary first. A scope covers itself
and its subdomains; a saved `mail.example.com` does not cover `example.com` or
`forum.example.com`. Grouping still puts both accounts under the derived
`example.com` group. See §4 for exact scope semantics.

### US4 — One account with several URLs / across registrable domains
> The same login works on `example.com` and the SSO host `sso.example.net`, or a
> service moved domains.

**Storage:** `urls[]` keeps original URLs (primary first); `hosts[]` can contain
several scopes (primary first). The account is stored once and grouped under the
registrable domain of `hosts[0]`; secondary hosts/domains are shown inside the
account. Accounts are never duplicated per URL.

### US5 — Credentials without a URL
> Legacy internal logins with no website, or credentials I only keep for lookup.

**Storage:** `urls: []`, `hosts: []` are valid. The account stays stored and is
grouped under the derived `无站点` bucket; it never matches a host. A URL can also
exist for reference while `hosts` is empty (explicitly not matched).

### US6 — TOTP-only accounts / different TOTP parameters
> Some logins have only a verification code, or TOTP uses SHA256/8 digits/60 s.

**Storage:** `username` and `password` may be empty strings. `totp` is a separate
typed optional object with `secret`, `algorithm`, `digits`, `period`, `issuer?`,
`account?`.

### US7 — Proton gives both username and email
> Proton can export `username=octocat` and `email=octocat@example.com`, or only
> one of them.

**Storage:** `username` is the primary login identifier. `email?` is optional and
keeps a distinct email so Proton data is not silently lost. (When a source only
has an email, importers should put it into `username`; no duplicate `email` field.)
How later fill logic chooses between them is deferred.

### US8 — Notes and tags
> Recovery notes, and marking accounts as personal/work/project.

**Storage:** optional `notes` string and optional `tags` string array. There is no
first-class "vault"/folder field in core storage; Proton vault names can map to
tags later if useful.

### US9 — Duplicate rows and import provenance
> Apple and Proton both contain the same login; the same CSV is imported twice.

**Storage:** accounts have no provider/batch/row/source fields and no import
history. Storage accepts valid accounts as-is (unique `id` only). Import will
later need its own bookkeeping outside the account record (or in a separate store)
to implement merge/snapshot/delete rules.

---

## 3. Schema v2

```ts
interface Vault {
  schemaVersion: 2;
  accounts: Account[];
}

interface Account {
  id: string;              // globally unique, stable
  title: string;           // display label; required, non-empty
  username: string;        // primary login identifier; may be ""
  email?: string;          // optional secondary email (distinct from username)
  password: string;        // may be ""
  totp?: {
    secret: string;        // normalized uppercase Base32, no spaces/padding
    algorithm: 'SHA1' | 'SHA256' | 'SHA512';
    digits: 6 | 7 | 8;
    period: number;        // 1..3600 seconds
    issuer?: string;
    account?: string;
  };
  urls: string[];          // reference URLs, primary first; may be []
  hosts: string[];         // match scopes, primary first; may be []
  notes?: string;
  tags?: string[];
}
```

Validation/normalization rules (run time, plus JSON Schema for shape):

- Unknown properties are rejected; `schemaVersion` must be `2`.
- `id` values are unique across `accounts`.
- `title`, `id`, `email` (when present), `urls` entries, `tags` entries are trimmed
  non-empty strings; `username` is trimmed (may become empty); `password` is kept
  byte-for-byte (only type-checked); `notes` is kept as written.
- `urls` entries are unique after trimming; `tags` entries unique after trimming.
- `hosts` entries are normalized hostnames (lowercase, punycode, no trailing dot
  or port), unique, order preserved. Public suffixes (`co.uk`, `github.io`) are
  rejected; subdomains (`mail.example.com`), registrable domains, `localhost` and
  IP literals are allowed. URLs are rejected in `hosts`.
- TOTP is validated/normalized with the existing `normalizeTotpConfig`
  (friendly case/whitespace accepted for input; invalid secrets/params rejected).
- No uniqueness constraints on title, username, password, email or hosts across
  accounts beyond per-account array uniqueness.

Run-time checks that JSON Schema cannot express (unique ids, host normalization
and public-suffix rejection, duplicate detection after normalization, TOTP
normalization) are covered by `tests/storage-schema.test.ts` alongside Ajv
validation of the JSON Schema.

---

## 4. Host scope semantics (stored meaning, not FillPolicy)

`hosts[]` is the account's **match scope**, ordered primary first.

```text
scope covers pageHost  ⇔  pageHost === scope
                       or (scope is not an IP literal and pageHost endsWith("." + scope))
```

| Saved scope | Covers | Does not cover |
| --- | --- | --- |
| `example.com` | `example.com`, `login.example.com`, `a.b.example.com` | `example.com.evil.test` |
| `mail.example.com` | `mail.example.com`, `login.mail.example.com` | `example.com`, `forum.example.com` |
| `alice.github.io` | `alice.github.io`, `sub.alice.github.io` | `bob.github.io`, `github.io` |
| `192.168.1.1` | `192.168.1.1` only | anything else |
| `localhost` | `localhost` and `*.localhost` | `localhost.evil.test` |

- Multiple hosts are OR-ed: the account is in scope if **any** `hosts[i]` covers the
  page host. `acct-sso` in the example has `hosts: ["example.com", "sso.example.net"]`.
- `urls[]` does **not** grant match scope. Importers derive `hosts` from URLs;
  keeping them separate lets a user later add SSO hosts or explicitly disable
  matching by clearing `hosts` while keeping the URL as reference.
- Host scope is stored data semantics only. What to do when several accounts are
  in scope (fill/choose/off, defaults) is **FillPolicy**, intentionally deferred.

---

## 5. Derived site grouping

Grouping is not stored; `groupAccountsBySite(accounts)` computes it:

```text
groupKey(account) = primarySiteKey(account)
  = registrableDomain(hosts[0])   if hosts[0] is a multi-label DNS host
  = hosts[0]                      if hosts[0] is localhost / single-label / IP literal
  = null                          if hosts is empty ("无站点")
```

- Groups are sorted by domain; accounts within a group are sorted by title (then id).
- `null` / `无站点` comes last.
- An account with `hosts: ["example.com", "sso.example.net"]` appears only under
  `example.com`; `sso.example.net` is shown as a secondary host chip, not a second
  group and not a duplicated account.
- Example fixture groups: `alice.github.io`, `example.co.uk` (2 accounts),
  `example.com` (2 accounts: Mail + SSO), `example.org` (2 accounts),
  `github.com`, `otp.example`, `无站点`.

---

## 6. Industry standards: what exists and what applies

There is **no single industry standard for a password manager's internal vault
schema**. Internal models differ between 1Password, Bitwarden, KeePass, Proton
Pass, Apple Passwords, browsers, etc. The relevant standards and de facto
standards around the edges are:

| Area | Standard / status | Relevance to Crypt |
| --- | --- | --- |
| Credential interchange | **FIDO Alliance Credential Exchange Format (CXF) 1.0** — Proposed Standard (first published 2025-08-14; errata 2026-03-09); **Credential Exchange Protocol (CXP)** — Working Draft (2024-10-03) | Standard JSON format/protocol for transferring credentials/passkeys/TOTP/etc. between providers (header, accounts, collections, typed items). Intended as an interchange layer, not a required internal storage schema. Useful later as an import/export adapter; too broad (passkeys, SSH keys, cards, etc.) to copy wholesale for our MVP. |
| Password database format | **KeePass KDBX** (open format, community de facto) | Open encrypted database format supported by KeePass/KeePassXC etc.; not an IETF/ISO standard and not suitable as our browser-extension storage model. |
| Domain grouping/matching | **Public Suffix List (PSL)** (community-maintained de facto standard, ICANN + PRIVATE sections), eTLD+1 | Authoritative boundary for "same site" grouping and host scope safety; already bundled offline. Not an IETF RFC. |
| TOTP / HOTP algorithms | **RFC 6238** (TOTP), **RFC 4226** (HOTP), **RFC 4648** (Base32) | Cryptographic standards we implement via WebCrypto. |
| OTP provisioning URI | `otpauth://` is a **de facto** format (Google Authenticator Key URI); IETF draft `draft-linuxgemini-otpauth-uri` exists (not an RFC) | Parsed/normalized into our typed `totp` object; raw URI is not stored. |
| Passkeys | W3C WebAuthn + FIDO CTAP | Different credential type; out of scope for this password/TOTP vault. |
| CSV exports | **No universal standard**; vendor-specific columns | Apple/Proton/etc. each export their own CSV layout. Import adapters are needed regardless; CXF is the emerging standard-backed direction for future secure transfer. |

Practical position for Crypt:

1. Keep our **internal storage** small, accounts-first, and tailored to our stories
   (this document). Do not force CXF's broad data model into IndexedDB now.
2. Keep field meanings compatible with standard concepts (`urls`/`hosts`, typed
   TOTP, tags, stable ids) so a future **CXF adapter** can map to/from our model.
3. Use **PSL** for registrable domains (already done) and **RFC 6238/4226 + otpauth
   normalization** for TOTP (already done).
4. For CSV import, adapters remain vendor-specific; a CXF/CXP import/export path can
   be considered later once that ecosystem/tooling is practical for a local
   extension.

---

## 7. Prototype page

```bash
npm run prototype
# http://127.0.0.1:4173/prototype.html
```

or after `npm run build`:
`chrome-extension://ndfflbnaomjameeonkhljaebcflhpbhg/prototype.html`.

It shows:

- Seven user stories and the storage decision for each.
- Schema v2 summary.
- The 10-account example vault rendered from `vault.accounts`, grouped by derived
  site by default; unchecking "按站点分组" shows raw stored order.
- Account cards show title, username, optional email, masked password, TOTP/tag
  pills, host scope chips (primary marked), reference URLs and notes.
- The raw `Vault` JSON (`schemaVersion: 2`).

No FillPolicy controls, no fill simulation, no import UI, no persistence.

---

## 8. Open questions for review

1. **Grouping with cross-domain hosts**: an account with hosts
   `["example.com", "sso.example.net"]` is grouped only under the primary
   (`example.com`). Is that enough, or should it also appear under secondary
   domains (as a reference)?
2. **`email` field**: keep a separate optional `email` (Proton-style) as proposed,
   or collapse to a single `username` string during import?
3. **`urls` vs `hosts`**: both stored (reference vs match scope) as proposed, or
   only one of them? Should `hosts` be editable independently later?
4. **Ungrouped accounts**: `hosts: []` accounts kept under `无站点` (current), or
   excluded from the vault entirely?
5. **Tags vs vault/folder**: is optional `tags[]` enough for personal/work/Proton
   vault grouping, or do you want a dedicated `vault`/`collection` string?
6. **Timestamps / ordering**: no `createdAt`/`updatedAt` are stored currently;
   only `hosts[0]` and `urls[0]` are ordered primary-first. Do we need timestamps
   or an explicit primary-host flag?
7. **CXF alignment**: keep internal schema independent with a future CXF adapter
   (recommended), or shape the internal model closer to CXF from the start?

---

## 9. Next steps after storage is agreed

1. Freeze storage Schema v2 (adjust fields from feedback above).
2. Replace the production flat `VaultItem` storage/panel view with this
   accounts-first model (plaintext IndexedDB, stable extension ID).
3. Separately design FillPolicy and the fill decision engine on top of `hosts[]`.
4. Separately design import adapters/planner that produce/update `Account` records
   (including provenance bookkeeping outside the account schema).
