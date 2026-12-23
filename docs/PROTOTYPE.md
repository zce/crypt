# Crypt prototype: storage model v3 (industry-aligned, accounts-first)

Status: **design prototype, not wired into the extension's import or content script**.
FillPolicy and import are intentionally out of scope for this round. The
production 0.2.1 extension is unchanged.

Files:

- `schema/vault.schema.json` — JSON Schema (draft 2020-12), `$id urn:crypt:vault-schema:3`.
- `src/prototype/schema.ts` — types, validation/normalization, URL → host scope helpers, derived site grouping.
- `fixtures/vault.example.json` — synthetic vault with 10 accounts covering the user stories.
- `prototype.html` + `src/prototype/` — storage prototype page (grouped/raw view + JSON).
- `tests/storage-schema.test.ts` — JSON Schema/Ajv agreement, validation, derived scope, grouping.

---

## 1. Decisions taken from industry practice

Password managers differ in details, but the common industry model is clear:

- **Items/credentials are primary storage records.** Bitwarden, 1Password, KeePass,
  Apple Passwords, Chrome and FIDO CXF all store credential *items*; they do not
  store a "Site" object as the owning entity. Domain/site views are indexes over
  items.
- **One login identifier.** Mainstream tools store a single `username` field on a
  login (Bitwarden `login.username`, 1Password `username`, Apple `Username`,
  Chrome `username`, KeePass `UserName`, CXF `basic-auth` credential). A separate
  `email` field is not a standard credential field; managers that need extra data
  use notes or custom fields.
- **URLs are the item's scope.** Bitwarden supports multiple URIs per item (with
  optional per-URI match detection); 1Password supports multiple websites; CXF
  gives each item a `scope` with URLs (and Android apps) and tags. Hostnames are
  derived for matching, not stored as a second independent list.
- **Multiple URLs / domains stay on one item.** The item is not duplicated per URL
  or site; autofill considers all of its URLs.
- **URL-less items are valid.** Logins without URLs are allowed in Bitwarden,
  1Password, etc.; they simply never match a website.
- **Organization uses tags/folders/collections, not vaults as part of the item.**
  CXF items have `tags`; collections group items. KeePass uses groups, Bitwarden
  folders, Proton vaults. For a single-user browser vault, optional `tags[]` is
  the lightweight industry-aligned choice; Proton's `vault` column can map to a
  tag in the import layer.
- **Interchange formats are adapters, not the internal store.** FIDO CXF/CXP,
  KDBX or vendor JSON/CSV are import/export boundaries; their schema includes
  types and metadata (passkeys, cards, files, collections, encryption) that a
  minimal internal store should not copy wholesale.

Applied to the six open questions:

| # | Question | Decision (industry-aligned) |
| --- | --- | --- |
| 1 | Multi-host account grouped only under primary domain? | **Yes. One account record; derived group uses the registrable domain of `urls[0]` only.** All URLs still grant host scope. No duplicate copies in secondary domain groups. |
| 2 | Keep `email` separately or fold into `username`? | **Single `username` only.** Import rule: use `username`; if empty, fall back to `email`. No core `email` field; a distinct secondary email can later go to notes/custom fields if needed. |
| 3 | Keep both `urls` and `hosts`? | **`urls[]` only.** Host scopes are derived from URLs when reading; no second stored list that can drift. |
| 4 | Keep URL-less accounts? | **Keep them**, grouped under derived `无站点`; they never match a host. |
| 5 | `tags[]` or a dedicated `vault` field? | **Optional `tags[]` only.** Proton vault/folder maps to a tag later; no first-class vault field in core storage. |
| 6 | CXF alignment approach? | **Independent minimal internal model + future CXF adapter.** Borrow concepts (item with title/tags/URLs, typed TOTP, stable ids), keep CXF/CXP at the interchange boundary. |

---

## 2. User stories → storage decisions

### US1 — A single login
> My GitHub login: title, username, password, optional TOTP and notes.

**Storage:** one `Account`; `totp?`, `notes?`, `tags?` optional; `urls[]` holds login URLs.

### US2 — Several accounts on the same site, possibly sharing a username
> At `shop.example.co.uk` I have personal and work accounts, both logging in with
> `alice@example.com`, with different passwords and TOTP parameters.

**Storage:** independent accounts with stable `id` + `title`; no uniqueness on
username/title/password; no stored "conflict" concept; grouping is derived.

### US3 — Root domain and subdomains are different applications
> `mail.example.com` and `forum.example.com` are both under `example.com`, but
> credentials are not interchangeable. A saved URL on `example.com` covers its
> subdomains.

**Storage:** `urls[]` is the single source of host scope (see §4). Both accounts
are derived into the `example.com` group, but their scopes stay distinct:
`https://mail.example.com/login` covers `mail.example.com` and its subdomains,
not `example.com` or `forum.example.com`.

### US4 — One account with several URLs / across registrable domains
> The same login works on `example.com` and `sso.example.net`, or a service moved
> domains.

**Storage:** `urls: ["https://example.com/login", "https://sso.example.net/auth"]`;
all URLs participate in derived host scope. The account is grouped under the
registrable domain of the **first** URL (`example.com`); it is not duplicated.

### US5 — Credentials without a URL
> Legacy internal logins with no website, or credentials I keep only for lookup.

**Storage:** `urls: []` is valid. No host scope is derived; account is grouped
under `无站点` and never matched. URLs that cannot be parsed are preserved as
reference but derive no scope.

### US6 — TOTP-only accounts / different TOTP parameters
> Some logins have only a verification code, or TOTP uses SHA256/8 digits/60 s.

**Storage:** `username` and `password` may be empty; `totp` is a typed optional
object (`secret`, `algorithm`, `digits`, `period`, `issuer?`, `account?`).

### US7 — Proton gives both username and email
> Proton can export `username=octocat` and `email=octocat@example.com`, or only
> one of them.

**Storage:** one `username` field. Importers use `username` when present,
otherwise `email`. The separate email is not a core stored field (consistent with
Bitwarden/Apple/Chrome/KeePass/CXF basic-auth). If preserving a distinct secondary
email matters, the import layer can append it to `notes` or a future extension
field.

### US8 — Notes and tags
> Recovery notes, and marking accounts as personal/work/project or Proton vault.

**Storage:** optional `notes` and optional `tags[]`. No dedicated vault/folder
field in core storage.

### US9 — Duplicate rows and import provenance
> Apple and Proton both contain the same login; the same CSV is imported twice.

**Storage:** no provider/batch/row/source/history fields on accounts. Storage
accepts any valid accounts (unique `id`); import bookkeeping and merge/snapshot
rules live outside the account schema.

---

## 3. Schema v3

```ts
interface Vault {
  schemaVersion: 3;
  accounts: Account[];
}

interface Account {
  id: string;              // globally unique, stable
  title: string;           // display label, non-empty
  username: string;        // single primary login identifier; may be "" (TOTP-only)
  password: string;        // may be "" (TOTP-only)
  totp?: {
    secret: string;        // normalized uppercase Base32, no spaces/padding
    algorithm: 'SHA1' | 'SHA256' | 'SHA512';
    digits: 6 | 7 | 8;
    period: number;        // 1..3600 seconds
    issuer?: string;
    account?: string;
  };
  urls: string[];          // login URLs, primary first; may be []; sole source of host scope + grouping
  notes?: string;
  tags?: string[];
}
```

Validation/normalization:

- Unknown properties are rejected; `schemaVersion` must be `3`.
- `id` values are unique across `accounts`.
- `id`, `title`, `urls` entries, `tags` entries are trimmed non-empty strings;
  `username` is trimmed (may become empty); `password` and `notes` are kept as
  written (password type-checked only).
- `urls` entries are unique after trimming; order preserved (first URL is
  primary for grouping). URLs are not required to be parseable at storage level;
  unparseable URLs are kept as reference and ignored for scope/grouping.
- `tags` entries are unique after trimming.
- TOTP is validated/normalized with `normalizeTotpConfig`.
- No stored `email`, `hosts`, `siteId`, `fill`, provenance or conflict fields.
- No uniqueness constraints on username, password, title or URL across accounts.

JSON Schema covers shape/type/enum/pattern constraints; run-time validation adds
unique ids, trimming/deduplication, TOTP normalization and host derivation.

---

## 4. Derived host scope and site grouping

Both are computed from `urls[]`; neither is stored.

### 4.1 Host scope

```ts
accountHosts(account) = unique normalized hosts from parseable http/https URLs, in URL order
```

```text
hostCovers(scope, pageHost) ⇔ scope is usable (not a public suffix)
                             and (pageHost === scope
                                  or (scope is not an IP literal and pageHost endsWith("." + scope)))
accountCoversHost(account, pageHost) ⇔ any host in accountHosts(account) covers pageHost
```

| Derived host | Covers | Does not cover |
| --- | --- | --- |
| `example.com` | `example.com`, `login.example.com` | `example.com.evil.test` |
| `mail.example.com` | `mail.example.com`, `login.mail.example.com` | `example.com`, `forum.example.com` |
| `alice.github.io` | `alice.github.io`, `sub.alice.github.io` | `bob.github.io`, `github.io` |
| `192.168.1.1` | `192.168.1.1` only | anything else |
| `localhost` | `localhost` and `*.localhost` | `localhost.evil.test` |

Public suffixes (`github.io`, `co.uk`) are never usable scopes, even if a URL
points at one. A URL such as `https://mail.example.com:443/login` normalizes to
host `mail.example.com` (default port dropped, lowercase ASCII/punycode).

This defines stored data semantics only. What to do when several accounts cover
the page is **FillPolicy**, intentionally deferred.

### 4.2 Derived site grouping

```text
primarySiteKey(account) =
  registrableDomain(hosts[0])   if the first derived host is a multi-label DNS host
  hosts[0]                      if it is localhost / single-label / IP literal
  null                          if there is no usable host ("无站点")
```

- Groups sort alphabetically by domain; accounts inside a group sort by title.
- `无站点` comes last (accounts with no URLs, only unparseable URLs, or only
  public-suffix hosts).
- A multi-URL account is grouped **only** under the registrable domain of
  `urls[0]`; secondary URLs/domains are shown on the card and participate in
  `accountCoversHost`, not in grouping.
- Example fixture groups: `alice.github.io` (1), `example.co.uk` (2 same-username
  accounts), `example.com` (2: Mail + multi-URL SSO), `example.org` (2),
  `github.com` (1), `otp.example` (1 TOTP-only), `无站点` (1).

---

## 5. Industry standards and how Crypt relates

| Area | Standard / status | Relevance |
| --- | --- | --- |
| Credential interchange | **FIDO Alliance CXF 1.0** — Proposed Standard (first published 2025-08-14; errata 2026-03-09); **CXP** — Working Draft (2024-10-03) | Standard JSON format/protocol for moving credentials between providers. CXF model: Header → Accounts (credential-owner account with `id/username/email`, collections, items) → Items (`title`, `scope` with URLs/apps, `tags`, `credentials[]` typed as `basic-auth`, `totp`, `note`, `passkey`, etc.). Our `Account` is closer to a CXF **Item** (aggregating basic-auth + optional TOTP), not a CXF Account. Use CXF/CXP as a future boundary adapter; do not copy its full type set into internal storage now. |
| Password DB format | **KeePass KDBX** (open, community de facto) | Encrypted desktop database format; not an IETF/ISO standard and not our browser storage model. |
| Domain grouping/matching | **Public Suffix List (PSL)** (ICANN + PRIVATE, community de facto) | Registrable-domain boundary for grouping and host safety; already bundled offline. |
| TOTP/HOTP | **RFC 6238 / RFC 4226 / RFC 4648** (IETF) | Standard algorithms (WebCrypto implementation). |
| OTP provisioning URI | `otpauth://` de facto (Google Authenticator Key URI); IETF `draft-linuxgemini-otpauth-uri` (not RFC) | Parsed during import and normalized into typed `totp`; raw URI is not stored. |
| Passkeys | W3C WebAuthn / FIDO CTAP | Different credential type; out of scope. |
| CSV exports | No universal standard; vendor layouts | Import adapters remain vendor-specific (Apple/Proton/...). |

Conclusion: there is no universal standard for the **internal** vault schema.
The industry practice is: minimal item-centric storage tailored to the product,
using standards at the edges (PSL for domains, RFCs for TOTP) and an adapter for
interchange formats such as CXF/CXP later.

---

## 6. Prototype page

```bash
npm run prototype
# http://127.0.0.1:4173/prototype.html
```

or after `npm run build`:
`chrome-extension://ndfflbnaomjameeonkhljaebcflhpbhg/prototype.html`.

Shows:

- Seven user stories and their storage decisions.
- Schema v3 summary.
- The 10-account example vault rendered from `vault.accounts`, grouped by derived
  site by default; unchecking the toggle shows raw stored order.
- Account cards: title, username, masked password, TOTP/tag pills, **derived
  host chips** (primary marked), URL references, notes.
- Raw `Vault` JSON (`schemaVersion: 3`) with no `sites`, `hosts`, `email`,
  FillPolicy, or import metadata.

No persistence, no FillPolicy controls, no import UI.

---

## 7. Remaining questions / notes

1. **Secondary email from Proton**: v3 keeps one `username` and drops the separate
   email field; the import layer should use `email` as fallback when `username`
   is empty and may put a distinct secondary email into `notes` if you want to
   preserve it. Confirm this is acceptable.
2. **Explicit extra match hosts without a URL**: under v3, scope comes only from
   URLs. If an account needs to match a host with no URL (rare), add a URL under
   that host or introduce per-URL match rules later as part of FillPolicy.
3. **Proton vault/folder**: importer can map it to a tag later; no vault field in
   core storage. Confirm tags are enough.
4. **Timestamps / favorites / sort order**: not stored currently; grouping uses
   `urls[0]`, within-group order uses title. Add only when a concrete feature needs
   them.
5. **CXF adapter**: deferred until import/export design; field mapping is
   straightforward (our Account ↔ CXF Item with basic-auth + optional TOTP,
   `urls[]` ↔ item scope URLs, `tags[]` ↔ item tags).

---

## 8. Next steps after this storage design is accepted

1. Freeze Schema v3 and replace production storage/panel view with it.
2. Design FillPolicy separately on top of derived host scope (`accountCoversHost`).
3. Design import adapters/planner that produce/update Account records, with merge
   provenance kept outside the Account schema.
