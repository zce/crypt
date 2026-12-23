# Crypt prototype: storage model v3 (industry-aligned, accounts-first)

Status: **design prototype, not wired into the extension's import or content script**.
FillPolicy and import are intentionally out of scope for this round. The
production 0.2.1 extension is unchanged.

Files:

- `schema/vault.schema.json` — JSON Schema (draft 2020-12), `$id urn:crypt:vault-schema:3`.
- `src/prototype/schema.ts` — types, validation/normalization, URL → host scope helpers, derived site grouping.
- `fixtures/vault.example.json` — synthetic vault with 10 accounts covering the user stories.
- `prototype.html` + `src/prototype/` — storage prototype page (grouped/raw view + JSON).
- `src/prototype/export.ts` — Apple Passwords CSV export and versioned lossless Crypt JSON backup (`tests/prototype-export.test.ts`).
- `manager.html` + `src/manager/` — standalone management panel prototype over schema v3 (compact list, search, edit/create/delete, live TOTP/copy/QR, export; offline QR encoder in `qr.ts`, offline QR image decoder in `qr-decode.ts` using bundled jsQR).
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

## 6.1 Management panel prototype (`manager.html`)

A standalone full-page responsive HTML/CSS/TS page that exercises schema v3 as
the proposed management UI, including the edit and export workflows that were
out of scope for the first storage prototype.

```bash
npm run manager
# http://127.0.0.1:4173/manager.html
# or chrome-extension://ndfflbnaomjameeonkhljaebcflhpbhg/manager.html after npm run build
```

Layout (adaptive, no fixed max-width, tuned for vaults of 300-500 accounts):

- **Density**: 224 px sidebar with 27 px nav rows, 368 px inline editor, ~36 px
  single-line account rows (12.5 px titles, inline tags, 10 px host chips,
  icon-only hover-revealed edit action), 28-30 px header controls and inputs.
  Tags beyond two and hosts beyond two collapse to `+N` with a tooltip.
- **Sidebar**: brand, `所有账号` with total count, derived site groups (first-URL
  registrable domain, `无站点` last) with counts, tag list with counts, prototype
  note and `重置示例数据`.
- **Main column**: header with current scope title/counts, `导入` (placeholder
  explaining import will be redesigned on v3), `导出` menu and `新增账号`; search
  across title/username/URLs/hosts/notes/tags (never passwords); grouped account
  rows showing title, inline tags, username, derived host chips (primary marked),
  a small TOTP badge and the edit icon.
- **Editor drawer**: opens inline as a 368 px right column on wide screens
  (> 1180 px) and as a right-side overlay with backdrop below that. Handles both
  create and edit: title, username, password (masked by default with reveal
  toggle), ordered `urls[]` with add/remove, live derived site/host preview,
  optional TOTP (`secret`, algorithm, digits, period, issuer, account label),
  tags (comma-separated), notes. Unsaved edits are tracked and guarded by a
  confirmation dialog; schema validation errors are shown inline in Chinese;
  delete asks for confirmation. Wide-screen layout is three columns only while
  editing; below 860 px the sidebar collapses to an off-canvas drawer and menu
  button, and rows stack with labeled cells below 760 px.
- **TOTP in the panel**: the compact list keeps only a small `TOTP` badge so
  hundreds of rows stay quiet and nothing secret is rendered across the list.
  The editor shows a live current code for valid draft TOTP settings, with
  half-period digit grouping, remaining seconds and progress bar (red in the last
  5 s), a `复制` action, and a `二维码` dialog. Editing fields updates the preview
  live; incomplete/invalid configuration disables the actions and shows a
  waiting state. The Secret field accepts either a raw Base32 key or a pasted
  `otpauth://totp/...` setup link: a link is parsed locally with `parseOtpAuthUri`
  and fills secret, issuer, account label, algorithm, digits and period, with an
  inline status line (or a safe error message for unsupported/malformed links).
  Because sites usually present TOTP setup as a QR image, the editor accepts QR
  images via the `读取剪贴板` button, a pasted screenshot/image, or the
  `从二维码图片导入` file picker. `读取剪贴板` uses `navigator.clipboard.read()` to
  fetch a copied QR image (and any `text/plain` item), falling back to
  `readText()` for an `otpauth://` link or a Base32 key (raw clipboard text must
  be at least 16 Base32 characters unless it contains an `otpauth://` link, so
  ordinary prose is not mistaken for a secret). This is backed by the single
  `clipboardRead` permission declared in `manifest.json`; nothing reads the
  clipboard automatically, and permission denial shows a toast without changing
  the draft. Images (via clipboard, paste event, or file picker) are drawn to a
  canvas and decoded locally with the bundled jsQR library (`jsqr`, Apache-2.0;
  manager bundle ~177 KB / ~63 KB gzip) into their `otpauth://` payload (or raw
  Base32), then fill the same TOTP fields; no QR found or an unsupported image
  shows an inline error and leaves the draft unchanged. The QR dialog renders `otpauth://totp/...` locally as an inline
  SVG via the dependency-free encoder in `src/manager/qr.ts` (byte mode, EC
  level M, versions 1-40, mask selection); it shows the account identity, scan
  hint and a warning that the QR contains the TOTP secret. Escape, backdrop click
  or `关闭` dismisses only the dialog, leaving the draft intact.
- **Export menu**: working downloads for Apple Passwords CSV (`Title, URL,
  Username, Password, Notes, OTPAUTH`; RFC 4180 quoted; CRLF; extra URLs appended
  to Notes under `Other URLs:`; tags omitted with the JSON backup as the lossless
  option) and `Crypt 备份（JSON）` (`format: crypt-backup`, `formatVersion: 1`,
  `exportedAt`, validated Vault v3). Both are explicit plaintext files with a
  warning in the menu and toast.
- **Persistence**: prototype-only `localStorage` key
  `crypt.manager.prototype.vault.v3`, seeded from `fixtures/vault.example.json`
  and reset on demand. It never reads or writes the production IndexedDB vault.

Verified in Helium 0.23.4.1 at 1440/800/480 px (76 browser checks): compact
density and icon-only edit action, load/filter/search, edit/save/reload/delete/
create validation, discard confirmation, TOTP invalid state, unsupported
`otpauth://` link error, pasted `otpauth://totp/...` URI filling all TOTP fields
and showing inline confirmation, live code matching an independent Node
HMAC-SHA256 computation (8 digits, 60 s) with countdown/progress, raw lowercase
Base32 input resetting the hint, copy, QR display modal SVG/identity/warning and
Escape/close behavior, and in a new-account flow: pasting a blank image enables
TOTP with an inline error and keeps the draft, selecting a generated QR PNG
fills secret/issuer/account/algorithm/digits/period with an inline note, toast
and live 7-digit HMAC-SHA1 code matching Node, pasting a second QR image fills
SHA512/6-digit/30 s settings with a matching code, and the saved account keeps
those TOTP fields with a row badge. Clipboard API tests use deterministic
stubs (the native permission prompt is not exercised in headless Helium): a
denied `clipboard.read()` permission shows a toast without enabling TOTP or
changing the draft, a clipboard QR image via `clipboard.read()` fills Clip Shop
SHA256/8-digit/60 s settings with inline note + toast and a live code matching
Node, unusable clipboard text shows an inline error and preserves fields, and
clipboard text containing an `otpauth://` link is parsed through the
`readText()` fallback (Text Shop, SHA1/6-digit/30 s, live code matching Node),
export CSV/JSON contents and filename patterns, reset, responsive
drawers/overlay, zero page errors and zero external requests. Export formats
are covered by 8 unit tests in `tests/prototype-export.test.ts`; the QR encoder
and image decoder are covered by 11 unit tests in `tests/manager-qr.test.ts`
(QR versions up to 40, UTF-8, capacity limit, otpauth URI round-trip,
normal/inverted RGBA pixel decoding, blank/invalid input).

Not included yet (next round): real CSV import into v3 accounts, persistence in
IndexedDB, wiring into `background.ts`/`content.js`, and FillPolicy.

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

1. Freeze Schema v3 and replace production storage/panel view with it (using
   the `manager.html` prototype as the UI direction).
2. Design FillPolicy separately on top of derived host scope (`accountCoversHost`).
3. Design import adapters/planner that produce/update Account records, with merge
   provenance kept outside the Account schema.
4. Decide whether Crypt JSON backup is also the import format for restore, and
   whether export stays plaintext or moves behind an explicit confirmation/archive
   step.
