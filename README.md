# Crypt

**Crypt** is a local-only password and TOTP autofill companion for
[Helium](https://helium.computer/) (Chromium, Manifest V3). Apple Passwords on
iOS remains the single source of truth: export a CSV manually, import it one way
through Crypt's management panel, and let Crypt silently fill login forms in
Helium.

There is no server, native host, Apple ID login, telemetry, analytics, remote
font/script/WASM, or any other network request at runtime.

Since **0.2.0** (and refined in **0.2.1**) Crypt is intentionally much simpler:

- **Full-page management panel only.** Clicking the toolbar icon opens
  `panel.html` in a complete browser tab. There is no popup, onboarding, lock
  screen, settings page, TOTP display, copy buttons, or per-item action UI.
- **Silent autofill everywhere else.** On `http/https` pages (including frames)
  Crypt watches the inputs and fills matching username, password and verification
  code fields automatically. When a site has more than one matching account, a
  small bottom-right account chooser lets you pick (or switch) the account; with
  a single match the page stays untouched. It never logs credentials and never
  submits forms.
- **No master passphrase or encryption layer.** The previous Argon2id/AES vault,
  unlock/session/auto-lock machinery and the `hash-wasm` dependency were removed.
  Imported records now live in plaintext in the extension's local IndexedDB
  (`crypt-local`). This removes all unlock friction, but it also means anyone who
  can read your browser profile can read the vault. See
  [Security model and threat boundaries](#security-model-and-threat-boundaries).
- **No network, minimal permissions.** The production 0.2.1 import/autofill
  bundle contains only project code and the offline Public Suffix List data.
  The experimental management-panel prototype additionally bundles the
  Apache-2.0 `jsQR` decoder locally so it can recognize pasted, selected, or
  clipboard QR images without network access. Manifest V3's default strict CSP
  is kept, and the extension declares only one API permission, `clipboardRead`,
  used by the manager prototype's explicit `读取剪贴板` action; only its content
  script runs on `http/https` pages to make silent autofill possible.

The extension UI is in Simplified Chinese. Source code, comments, tests,
fixtures, commit messages and this README are in English.

---

## Design prototype: storage model v3 (industry-aligned, in review)

Before changing import or autofill policy, the storage model is being prototyped separately (FillPolicy and import are intentionally deferred):

- **Design document**: [`docs/PROTOTYPE.md`](docs/PROTOTYPE.md) — industry-practice decisions for the six storage questions, user stories → storage decisions, Account/Vault schema v3, URL-derived host scopes, derived grouping, standards landscape (FIDO CXF/CXP, PSL, RFC 6238/4226, KeePass KDBX) and remaining notes.
- **Contract files**: `schema/vault.schema.json` (JSON Schema draft 2020-12, `schemaVersion: 3`), `fixtures/vault.example.json`, `src/prototype/schema.ts`.
- **Interactive page**: run `npm run prototype` and open `http://127.0.0.1:4173/prototype.html` (or after `npm run build`, open `chrome-extension://ndfflbnaomjameeonkhljaebcflhpbhg/prototype.html`). It shows seven real user stories, the 10-account example vault grouped by derived site (toggle to raw stored account order), and the raw Vault JSON.
- **Manager panel prototype**: run `npm run manager` and open `http://127.0.0.1:4173/manager.html` (or `chrome-extension://ndfflbnaomjameeonkhljaebcflhpbhg/manager.html` after `npm run build`). A standalone full-page adaptive management UI over schema v3 sized for large vaults (compact ~36 px account rows, 224 px sidebar, small controls, inline tags): sidebar (all accounts, derived sites, tags), grouped list, search, inline editor drawer for creating/editing/deleting accounts (masked password toggle, ordered URLs with live derived site/host preview, optional TOTP, tags, notes). For accounts with TOTP the editor shows the current code with countdown/progress and copy action, plus a locally generated QR code dialog (offline encoder, no network) for adding the TOTP to a phone authenticator. In the TOTP Secret field you can paste either a raw Base32 key or an `otpauth://totp/...` setup link copied from a website; a pasted link is parsed locally and fills secret, issuer, account label, algorithm, digits and period automatically (no clipboard-read permission needed; unsupported/malformed links show an inline error). Because websites normally show the TOTP setup as a QR image, the editor accepts it in three ways: click `读取剪贴板` (uses `navigator.clipboard.read()` for a copied QR image, falling back to `readText()` for an `otpauth://` link or Base32 key; enabled by the declared `clipboardRead` permission), paste a copied QR image/screenshot directly (Ctrl+V, normal paste event), or choose a saved image with `从二维码图片导入`. The bundled offline `jsQR` decoder reads the `otpauth://` payload locally and fills the same fields. If an image has no readable QR code or the clipboard holds no usable TOTP setup, an inline error is shown and the draft is left unchanged; clipboard text without an `otpauth://` link must be at least 16 Base32 characters so ordinary prose is not mistaken for a secret. Export actions produce Apple Passwords CSV and lossless Crypt JSON backup. Prototype edits live in that page's `localStorage`, never in the production vault.
- **Scope**: additive prototype. The 0.2.1 panel, import pipeline and content script below are unchanged.

Core storage idea (industry-aligned): `Vault { schemaVersion: 3, accounts: Account[] }` — accounts are the primary records; `urls[]` (multiple, primary first) is the single source for derived host scopes and derived site grouping (no stored Site, `hosts[]` or `email`). Account fields: `id, title, username, password, totp?, urls[], notes?, tags?`. Import provenance/history, "conflict" flags and FillPolicy are not stored in this schema. A future CXF/CXP adapter handles interchange.

---

## Features

- **Full-page management panel** opened by the toolbar button (or the extension's
  Options entry): choose a CSV file, review a compact preview, confirm, inspect the
  imported records, clear all data.
- **Apple Passwords and Proton Pass CSV import** with automatic provider
  detection and manual override. Proton's real export layout
  (`type,name,url,autofillUrls,email,username,password,note,totp,createTime,modifyTime,vault`)
  and older `name,url,username,password,totp,note,vault` layouts are both
  supported; non-login item types are skipped with a clear reason.
- **RFC 4180 CSV parser** supporting UTF-8 BOM, CRLF/LF, quoted commas, escaped
  quotes and multi-line notes; unknown columns are tolerated.
- **Offline Public Suffix List** (ICANN + PRIVATE, 10,632 rules) bundled in the
  extension for eTLD+1 calculation; no network lookup.
- **Vault grouped by registrable domain**: records are grouped by primary
  registrable domain (eTLD+1, e.g. `example.co.uk`) with account counts, so all
  accounts for one site appear together; records without a URL go in a final
  `无站点` group.
- **In-page account chooser**: when 2+ credentials match the current frame, a
  compact Shadow DOM picker lists title/username/TOTP marker; nothing is guessed
  until you select an account. A chip lets you reopen and switch accounts, with
  username, password and fresh TOTP all updated. Single matches stay silent.
- **Merge with explicit conflicts**: same registrable domain + normalized
  username + same password/TOTP parameters merges; a different password/TOTP is
  kept as a separate record and shown in the import preview. Same-provider
  re-import replaces that provider's snapshot, updating surviving items and
  deleting records that disappeared.
- **Silent autofill**: username + password on login forms, username on first
  steps of multi-step logins, password on later steps, and fresh TOTP codes in
  single or segmented verification-code inputs. Works with late-rendered SPA
  forms and cross-origin login iframes. No auto-submit.
- **No network calls**: no telemetry, analytics, remote assets, or runtime fetch
  in the extension bundle.

---

## Install in Helium (Fedora)

Requirements: Node.js 20+ and npm (built/tested with Node 26), Helium Chromium 120+
(tested on **Helium 0.23.4.1 / Chromium 159**, Fedora 45).

```bash
npm install
npm run build        # typecheck + vite build, output in dist/
npm run extension-id # prints the stable extension id from manifest "key"
```

1. Open `helium://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select this repository's `dist/` directory.
4. Optional: pin **Crypt** to the toolbar; clicking it opens the management panel.

`dist/` is self-contained. After code changes run `npm run build` and press
**Reload** on the Crypt card in `helium://extensions`; reload open tabs so their
content scripts pick up the new version. `npm run dev` runs Vite in watch mode.

Helium will show the standard content-script warning that Crypt can read and
change data on websites. That access is required for automatic filling. The
manifest declares only `clipboardRead`, used when you explicitly click
`读取剪贴板` in the manager prototype's TOTP editor; nothing reads the clipboard
automatically.

### Stable extension ID and `manifest.json` `key`

`dist/manifest.json` embeds a fixed `key` (Base64 DER SubjectPublicKeyInfo public
key). Chromium derives the unpacked extension ID from SHA-256 of that key:

```text
id = first 32 hex chars of SHA-256(key DER), mapped 0-9a-f -> a-p
```

The checked-in key yields:

```text
ndfflbnaomjameeonkhljaebcflhpbhg
```

**Do not remove or change `key` in `public/manifest.json`.** IndexedDB is isolated
by extension origin (`chrome-extension://<extension-id>`). If the ID changes, the
existing local vault (`crypt-local`) is no longer visible and Crypt behaves like a
fresh install. Reloading, restarting Helium, rebuilding `dist/` or moving the
unpacked directory keeps the same ID as long as `key` is unchanged. Only the
public key belongs in the manifest; no private key is committed.

```bash
# Reference: how the manifest key was generated
openssl genrsa -out crypt-key.pem 2048
openssl rsa -in crypt-key.pem -pubout -outform DER | base64 -w0
```

### Upgrading from the 0.1 encrypted/popup version

0.2.x uses a new IndexedDB database (`crypt-local`) and intentionally does not
read the old encrypted `crypt` database. If an old vault exists, it remains
untouched under the old database name until you clear extension data in Helium,
but it cannot be unlocked or migrated by 0.2.x. Re-import your CSV through the new
panel. If you want to remove the old encrypted data, clear site data for the
extension or remove/re-add the extension (removing the extension also removes
`crypt-local`).

---

## Using Crypt

### Management panel

Click the Crypt toolbar icon (or open the extension's Options); the full-page
panel opens in a new tab.

**Import**

1. Click **选择 CSV 文件** and pick an Apple Passwords or Proton Pass CSV. Crypt
   never reads the clipboard. Files up to 20 MB are read as UTF-8 text.
2. Crypt detects the provider from the header row. The Provider selector stays
   editable; if detection fails, choose the provider manually.
3. Review the compact preview:
   - single-line counts: **新增 / 更新 / 删除 / 冲突 / 合并** (and 跳过/失败 when rows
     were rejected);
   - a warning when snapshot replacement will delete old records;
   - a conflict box listing both the existing and incoming entries (nothing is
     overwritten);
   - collapsible details for records that will be deleted and for warnings or
     skipped rows;
   - blocked files show the reasons and offer no confirm button.
4. Click **确认导入**. The preview is reconciled in memory, then written to
   IndexedDB in a single record replacement. Reloading the page keeps the vault.

**Vault list** — the right-hand card groups imported records by primary registrable
domain (eTLD+1), e.g. `example.co.uk · 2 个账号`, with title, username, host,
TOTP pill and conflict pill. Accounts without a URL/host are grouped last as
`无站点`. Passwords and TOTP secrets are never displayed.

**Proton non-login rows** — when the Proton `type` column contains a non-login
item (for example `creditCard`, `note`, `identity`, `alias`), the row is skipped
and explained in the preview (`已跳过非登录条目（类型：…）`); its content is never
imported or shown.

**Clear data** — the header button asks for confirmation, then deletes the local
vault record.

### Silent autofill

With one matching account there is nothing to click on web pages. Crypt's content
script runs at `document_idle` on `http://*/*` and `https://*/*` in all frames,
watches DOM changes with a `MutationObserver`, and asks the service worker for
credentials matching the current frame URL. It fills only when a saved record
matches the site **and** the page looks like a login/verification flow. When two
or more records match the site, it shows the account chooser instead of guessing.

What it does:

- **Site matching (stricter than import identity)**: exact host match wins, or
  the page host is a subdomain of a saved host (saved `example.com` covers
  `login.example.com`). A saved `mail.example.com` does **not** autofill on
  `example.com` or on a sibling such as `forum.example.com`, so credentials are
  not spread across services that merely share a registrable domain. PSL
  boundaries still apply (`alice.github.io` never matches `bob.github.io`; visiting
  `github.io` matches neither). IP/localhost records match only by exact host.
  Records without URLs never autofill.
- **Single match → silent fill**: when exactly one credential matches the site and
there is one visible password field, Crypt fills the closest preceding
username/email input and the password field — only when those fields are empty.
If a prefilled username belongs to a different account, it does not guess a
password.
- **Username-only step**: when there is no password field, a single strong
  login-looking email/username input (not inside a search/newsletter/signup/
  forgot-password form) gets the username. When the password step appears later,
  the password is filled automatically.
- **OTP/TOTP**: a visible single OTP input (`autocomplete="one-time-code"`, or
  OTP/2FA/verification/code hints, or a numeric input near the password field)
  receives a fresh code generated in the service worker, or 4–10
  `maxlength="1"` boxes (with OTP hints or numeric inputmode) receive the digits
  one per box. Works on OTP-only pages too.
- **SPA / multi-step flows**: `MutationObserver` re-runs detection when new
  inputs appear (email → password → OTP, late-rendered forms, etc.).
- **Iframes**: `all_frames: true`; each frame matches credentials against its own
  URL via the message sender, so embedded cross-origin login forms work.
- **Non-destructive automatic fills**: never overwrites a non-empty field, never
  refills an input it already filled, never dispatches events on preserved
  fields. Only an explicit chooser selection may overwrite username/password/OTP
  with the account you picked. Uses the native value setter and dispatches
  `input` + `change` events, then marks the field as handled.
- **Quiet by default**: single-match pages have no injected DOM/UI; no `console`
  logging, no form submission, no site button clicks, no cookies, no network.
- **Conservative skips**: pages with two or more visible password fields
  (sign-up/change-password), search boxes, promo-code fields, and newsletter
  forms are left alone. Unrelated sites and pages without login-like inputs
  produce no changes and no messages beyond the initial credential lookup (which
  is skipped entirely when no login-like input exists).

**Multiple matching accounts → in-page chooser**

- When 2+ records match the frame URL (for example two logins saved under the
  same domain, or both sides of a stored conflict), Crypt renders a compact
  bottom-right chooser in a Shadow DOM host (`<crypt-autofill-root>`). The panel
  lists each account's title, username and a `TOTP` badge; passwords and TOTP
  secrets are never rendered.
- If no username field is filled, **no fields are filled automatically**. The
  chooser opens so you explicitly select an account; after selection, username,
  password and a fresh TOTP (when available) are filled, the panel collapses to a
  chip naming the selected account, and the selection persists for that frame's
  later multi-step inputs.
- If a username/email field is already prefilled with a saved account's username,
  that account is selected automatically and its password/TOTP are filled while
  the chip still lets you switch. If the prefilled username matches no saved
  account, Crypt does not guess; use the chooser to overwrite it with a saved one.
- Click the chip to reopen the list (the current account is marked) and switch
  accounts; the new account's username, password and fresh TOTP overwrite the
  previous autofilled values. Click outside, press Escape, or use the close button
  to dismiss the panel; the chip remains.
- When accounts share the same username (stored conflict), the explicitly chosen
  account wins until you pick another or edit the username to another saved one.
  With a single matching account no chooser element is created at all.

---

## Data model and import rules

### Canonical model

Defined in `src/core/model.ts`:

```ts
interface VaultItem {
  id: string;
  title: string;
  urls: string[];                 // original URL strings, trimmed, preserved as imported
  hosts: string[];                // lowercase ASCII hostnames, no port
  registrableDomains: string[];   // eTLD+1 values via offline PSL, first-seen order
  username: string;               // trimmed display username; identity comparison lowercases it
  password: string;
  totp?: {
    secret: string;               // uppercase Base32, no whitespace/padding
    algorithm: 'SHA1' | 'SHA256' | 'SHA512';
    digits: number;               // default 6
    period: number;               // default 30
    issuer?: string;
    account?: string;
  };
  notes?: string;
  vault?: string;
  source: ItemSource;             // most recent contributing source
  sources: ItemSource[];          // one current source per provider
}
interface ItemSource { provider: string; batchId: string; row: number; importedAt: string; }
```

`sources[]` lets a merged login remember which provider snapshots supply it;
`source` is the most recent source.

Stored payload in IndexedDB (`crypt-local` → store `vault` → key `data`, plaintext):

```ts
interface VaultPayload {
  schemaVersion: 1;
  items: VaultItem[];
  lastImport: ImportRecord | null;  // provider, fileName, importedAt, stats, issues (capped)
  importHistory: ImportRecord[];    // last 20 imports
  createdAt: string;
  updatedAt: string;
}
```

### Normalization

- URLs are parsed with `https://` added when no scheme is present. Only
  `http`/`https` URLs produce hosts; original strings stay in `urls[]`.
  Hostnames are lowercased, IDNs converted to punycode, default ports removed.
  IPv4/IPv6 literals are exact-match hosts without registrable domains. Invalid
  URLs stay in `urls[]` with a warning and simply do not participate in matching.
- **Offline Public Suffix List**: `src/core/psl.ts` implements the PSL algorithm
  (exceptions prevail, otherwise longest rule, implicit `*` default) over the
  generated snapshot in `src/core/psl-data.ts` (ICANN + PRIVATE sections, rules
  converted to ASCII/punycode). Examples: `shop.example.co.uk -> example.co.uk`,
  `www.example.com.cn -> example.com.cn`, `alice.github.io -> alice.github.io`;
  `github.io`, `co.uk`, `s3.amazonaws.com` have no registrable domain.
- **Identity key** = primary registrable domain (first URL/domain in the record) +
  `username.trim().toLowerCase()`. The canonical username keeps its original
  casing, trimmed.
- Records with no URL — and hosts without a registrable domain (IPs, localhost,
  public suffixes) — have no identity key. They are kept, never merged by
  identity, and never matched by site autofill unless an exact host match exists.

### Dedupe, conflicts and snapshot replacement (default rules)

1. **Within one batch**
   - Same identity + same password and effective TOTP parameters
     (`secret`, `algorithm`, `digits`, `period`; issuer/account labels are merged,
     not compared) → one candidate; URLs unioned, notes combined, missing labels
     filled. Counted as **合并 (merged)**.
   - Same identity + different password or TOTP → **conflict**: both rows are kept
     as separate records, listed in the conflict box, and flagged with a conflict
     pill in the vault list. Nothing is overwritten.
   - Domainless rows stay separate.
2. **Different providers**
   - Same identity + same password/TOTP → one record carrying both providers in
     `sources[]`, unioning URLs and filling missing metadata. Counts as **更新** if
     content changed, otherwise **合并**.
   - Same identity + different password/TOTP → existing records stay untouched,
     the incoming record is added as another record, and the preview lists the
     whole conflict group as *已有 / 本次导入*. Counted as **冲突**.
   - Domainless records from different providers never merge.
3. **Same-provider re-import = full snapshot replacement (default)**
   - The provider's old memberships are stripped. Records still supplied by
     another provider survive; provider-only records are carried forward or
     deleted.
   - Unchanged rows reuse the existing record ID and count as **合并**. A single
     provider-only record whose password/TOTP/metadata changed is updated in place
     (**更新**) rather than self-conflicting.
   - Provider-only records missing from the new export are **deleted** (**删除**),
     propagating deletions. Removing a row still supplied by another provider only
     drops that provider's membership.
   - If a changed password for an identity collides with a record still supplied
     by another provider, both are kept as a conflict.
4. **Blocked imports**
   - Malformed CSV quoting, missing required columns, or zero valid rows cannot
     be committed; the preview shows reasons and changes nothing.
   - Header sets that do not match Apple/Proton show *未识别，请手动选择*; choosing a
     provider re-parses and reports missing columns if incompatible.
   - Unknown/incompatible CSV is rejected; file limit 20 MB; history capped at 20
     imports; each stored summary keeps at most 100 issues.

### Preview statistics

| UI label | Field | Meaning |
| --- | --- | --- |
| 新增 | `added` | New records created |
| 更新 | `updated` | Existing records whose content changed |
| 删除 | `deleted` | Old provider-only records removed by snapshot replacement |
| 冲突 | `conflicts` | Incoming candidates whose identity group contains a different password/TOTP entry |
| 合并 | `merged` | Incoming records merged as exact duplicates (including duplicate rows in one batch and unchanged re-imports) |
| 跳过/失败 | `skipped` | Rows rejected and not imported (shown only when > 0) |

For committable previews `parsed = added + updated + merged`; `conflicts` is a
diagnostic that overlaps the other counters. Warnings cover non-fatal issues such
as one invalid OTPAuth row (the record still imports without TOTP).

### Provider formats

**Apple Passwords** (`src/core/providers/apple.ts`, fixture
`fixtures/apple-sample.csv`): required headers
`Title,URL,Username,Password,Notes,OTPAuth` (case-insensitive). `OTPAuth` accepts
`otpauth://totp/...` or empty; HOTP/malformed values produce a row warning and
import the record without TOTP. One URL per row.

**Proton Pass** (`src/core/providers/proton.ts`): two layouts are supported:

- **Real Proton export layout** (fixture `fixtures/proton-export-sample.csv`):
  `type,name,url,autofillUrls,email,username,password,note,totp,createTime,modifyTime,vault`
  (columns any order; extra/unknown columns ignored).
  - `type`: only login-like rows are imported (`login`, or empty/legacy rows).
    Other types such as `creditCard`, `note`, `identity`, `alias` are skipped with
    a warning and counted in 跳过/失败; their content is not imported.
  - `username` is the login identifier; when it is empty the separate `email`
    column is used. (`username` wins when both are present.) A file may have
    `email` without a `username` column.
  - URLs are the union of `url` and the JSON `autofillUrls` column (entries like
    `[{"url":"https://…","mode":0}]`), recovering multi-URL entries even when
    `url` is empty.
- **Older/simple layout** (fixture `fixtures/proton-sample.csv`):
  `name,url,username,password,totp,note,vault`; order-independent, extra columns
  ignored.

Required column groups: `name`, `password`, and at least one of
`username`/`email`. `url`, `totp`, `note`, `vault` are optional. `totp` accepts an
`otpauth://totp/...` URI or raw Base32 (case-insensitive, padding optional;
defaults SHA1/6/30). `url` may contain multiple URLs separated by commas,
whitespace, semicolons or line breaks. Invalid TOTP/URL values produce row
warnings without dropping the row. Trashed items are not marked by Proton's CSV
export and cannot be distinguished by Crypt.

**Reserved for later** (in code as `PLANNED_PROVIDERS`, not shown in the panel
yet): Chrome / Edge CSV, Firefox CSV, Bitwarden CSV, KeePassXC CSV.

Issue messages never include passwords, TOTP secrets or raw `otpauth://` URIs.

---

## Security model and threat boundaries

### No encryption, no master passphrase (deliberate simplification)

Crypt 0.2.x does **not** encrypt its local data and has no unlock step. Imported
records — including titles, URLs, usernames, **passwords, TOTP secrets, notes and
vault names**, plus import summaries — are stored as ordinary JavaScript objects
in IndexedDB:

- Database: `crypt-local` (version 1)
- Object store: `vault` (out-of-line key `data`)
- Also absent: `chrome.storage`, `localStorage`, `sessionStorage` usage.

Anyone or anything that can access this extension's browser profile data
(DevTools on the extension, another process running as your OS user, a copied
profile directory, backups) can read the vault. Protection now depends on your OS
account and disk/profile security. If you need at-rest encryption, this version
does not provide it. The 0.1 encrypted design is superseded; its old `crypt`
database is not read or migrated.

### Network, CSP and permissions

- **Zero network runtime dependencies.** `hash-wasm` and the WASM/Argon2id code
  were removed. The production bundle has no `fetch`, XHR, WebSocket,
  `sendBeacon` or remote URL code (Vite's module-preload polyfill is disabled).
  The separate manager prototype bundles the offline `jsQR` decoder locally for
  QR-image recognition; it performs no network access either.
- **Default strict CSP.** `manifest.json` declares no custom
  `content_security_policy`, so Chromium applies the default MV3 extension CSP
  (`script-src 'self'; object-src 'self'`). No `unsafe-eval`, no WASM relaxation,
  no inline or remote scripts.
- **Single `clipboardRead` permission.** `permissions` is exactly
  `["clipboardRead"]`: used only by the manager prototype's explicit
  `读取剪贴板` action to read a copied QR image or `otpauth://` link. There is no
  `storage`, `activeTab`, `scripting`, `tabs` or `host_permissions`;
  `chrome.action.onClicked` → `chrome.tabs.create({ url: panel.html })` and the
  `content_scripts` declaration need none of those.
- **Content script access is the one broad capability.** `content_scripts`
  matches `http://*/*` and `https://*/*` in all frames at `document_idle`. This
  grants host access to those pages (Helium shows the standard "read and change
  data on websites" warning). It is required for silent automatic filling. Crypt
  runs no content script on Chromium-internal pages, the Web Store, file:// or
  `chrome-extension://` pages.
- **Local messaging only.** Content scripts send `CRYPT_GET_MATCHES` and
  `CRYPT_GET_OTP` to the service worker with `chrome.runtime.sendMessage`. The
  worker checks `sender.id` and requires `sender.tab` (so only content scripts
  are served), computes matches from **`sender.url`** (the frame URL, not a
  page-supplied hostname), and returns only `{ id, title, username, password,
  hasTotp }` for that frame. TOTP secrets never leave the service worker; OTP
  codes are generated fresh there after re-checking that the requested record
  matches the frame URL. No external messaging listener exists.
- **Page scripts cannot call the extension.** The content script runs in the
  isolated world; the page cannot access `chrome.runtime` or the credential cache.
  Values are placed into the DOM via the native setter and `input`/`change`
  events. Any script on the page can, of course, read values once they are in the
  page's own inputs — that is inherent to autofill.
- **Production panel/autofill: no clipboard use, no logging, minimal UI.** The
  0.2.1 panel and account chooser never render passwords or TOTP secrets. (The
  separate manager prototype reads the clipboard only when you click
  `读取剪贴板` in its TOTP editor.) Single-match pages get no injected DOM
  at all. When 2+ credentials match a login-like page, the content script adds a
  single fixed-position `<crypt-autofill-root>` host with an open Shadow DOM
  containing only the account chooser (titles, usernames, TOTP marker, chip);
  content scripts never `console.log` credentials. The chooser host is visible in
  the page DOM and uses an open shadow root, so a hostile page could inspect or
  tamper with its UI, though it cannot read the saved password until Crypt fills
  the page's own inputs after your click.

### Autofill risk boundaries

- Credentials are sent only to frames whose URL matches a saved record (exact
  host or a subdomain of a saved host). A malicious page on a matching
  domain can still receive the autofilled password (as with any password manager)
  and can read it from its inputs.
- A page must have login-like inputs. Crypt **never** fills automatically into
  two-or-more-password forms, search fields, promo-code fields or
  newsletter/subscribe/sign-up-style forms. Username-only filling runs only for a
  single strongly hinted input outside noisy forms; a false positive is still
  possible on unusual login-like forms (for example, it might fill a saved email
  into an account-recovery field).
- Crypt does not submit forms or click buttons. Multi-step flows proceed only
  when you click the site's own Next/Continue button and the next input appears.
- The page can detect programmatic filling through the dispatched events.
- With multiple matching records, automatic filling stops until you explicitly
  pick an account in the chooser (unless a prefilled username already identifies a
  saved account, in which case that account is preselected and can be switched).
  An explicit selection intentionally overwrites username/password/OTP with the
  chosen account, including fields you typed manually. A page can hide or
  interfere with fixed-position overlays; if the chooser is not visible, reload
  the page. No preferred-account choice is persisted across page reloads.

### Threat boundaries summary

**Handled by design**

- No network exfiltration by Crypt itself; no remote code, telemetry, analytics or
  update channel.
- No silent overwrites of existing records on import; conflicts are preserved and
  shown; blocked files change nothing; clearing asks for confirmation.
- Automatic fills never overwrite user-typed fields; no auto-submit. Only an
  explicit account-chooser click intentionally overwrites username/password/OTP.
- No passwords/TOTP secrets rendered in the management panel, account chooser or
  written to logs.

**Not protected against**

- Anyone with access to your OS user session or browser profile can read the
  plaintext local vault (no master passphrase/encryption).
- Malware, keyloggers, malicious extensions, clipboard/password managers or
  memory inspection while the browser is running.
- Malicious websites on a matching host reading autofilled inputs, hiding or
  tampering with the chooser overlay, or deceptive login-like forms receiving a
  username-only fill.
- Plaintext CSV exports on disk/backups, or losing the browser profile/extension
  ID and therefore access to `crypt-local`.
- Chromium's own handling of extension data at rest; OS disk encryption and
  browser-profile isolation are your responsibility.

---

## Development

```bash
npm install
npm run dev         # vite build --watch --mode development (writes dist/)
npm run build       # typecheck + production build into dist/
npm run test        # vitest run
npm run test:watch  # vitest watch
npm run typecheck   # tsc --noEmit
npm run extension-id
npm run prototype   # Vite dev server for /prototype.html on 127.0.0.1:4173
npm run manager     # Vite dev server for /manager.html on 127.0.0.1:4173
node scripts/update-psl.mjs       # refresh offline PSL (network needed)
node scripts/generate-icons.mjs   # regenerate public/icons/*.png
```

### Project layout

```text
crypt/
├── fixtures/                    # synthetic Apple/Proton CSVs + vault.example.json
├── schema/vault.schema.json     # prototype Vault v3 JSON Schema (accounts-first, urls-derived scope)
├── docs/PROTOTYPE.md            # schema + fill model design doc / open questions
├── public/
│   ├── manifest.json            # MV3, full-page action, content script, stable key
│   └── icons/
├── panel.html                   # full-page management panel entry
├── prototype.html               # design prototype page (user stories + derived grouping + JSON)
├── manager.html                 # management panel prototype page (schema v3 list/editor/export)
├── scripts/                     # extension-id, PSL refresh, icon generator
├── src/
│   ├── background.ts            # action -> panel tab; credential/OTP replies
│   ├── content/autofill.ts      # standalone autofill + in-page account chooser
│   ├── core/
│   │   ├── model.ts             # canonical types + identity/conflict helpers
│   │   ├── csv.ts               # RFC 4180 tokenizer/table
│   │   ├── psl.ts, psl-data.ts  # offline Public Suffix List
│   │   ├── domain.ts            # URL/host normalization, eTLD+1, match scoring
│   │   ├── totp.ts              # otpauth/Base32 parsing + WebCrypto TOTP
│   │   ├── vault.ts             # payload validation, import application
│   │   ├── group.ts             # group records by primary registrable domain
│   │   ├── autofill/match.ts    # pure strict-host site matching for autofill
│   │   ├── providers/           # provider interface, registry, Apple, Proton
│   │   ├── import/              # normalize, batch dedupe, reconcile, preview
│   │   └── storage/idb.ts       # plaintext local vault (crypt-local)
│   ├── panel/                   # main.ts, dom.ts, styles.css (Chinese UI)
│   ├── prototype/               # schema.ts, export.ts, main.ts, styles.css (storage design prototype)
│   └── manager/                 # main.ts, qr.ts, qr-decode.ts, icons.ts, styles.css (management panel prototype)
├── tests/                       # Vitest unit tests
├── THIRD_PARTY_NOTICES.md       # PSL MPL-2.0 notice
├── package.json, tsconfig.json, vite.config.ts, vitest.config.ts
└── dist/                        # built unpacked extension (panel/background/content)
```

### Tests

```bash
npm run test
# 12 test files, 139 tests, all passing (no browser required)
```

- `tests/csv.test.ts`: RFC 4180 quotes, commas, escaped quotes, multi-line notes,
  BOM, CRLF/CR/LF, blank lines, wrong widths, extra/unknown columns, missing
  headers, malformed quoting.
- `tests/domain-psl.test.ts`: offline PSL boundaries (`co.uk`, `com.cn`,
  `github.io`, wildcard `*.ck` / exception `!www.ck`, Kawasaki rules, IDN punycode,
  IPs, public suffixes), URL normalization, multi-URL endpoints, host scoring.
- `tests/totp.test.ts`: Base32 normalization, `otpauth://` parsing,
  SHA1/SHA256/SHA512 RFC 6238 Appendix B vectors, 6-digit truncation, SHA256 +
  8 digits + 60-second period, countdown boundaries, safe errors.
- `tests/providers.test.ts`: Apple/Proton fixture parsing, detection,
  reordered/extra columns, raw Base32 vs URI TOTP, multi-URL splitting, per-row
  warnings without secret leakage, missing columns, real 12-column Proton export
  layout (type filtering, email fallback, autofillUrls JSON fallback, skipped
  card/note rows).
- `tests/reconcile.test.ts`: merge/conflict/snapshot rules, duplicate folding,
  in-place updates, deletion propagation, domainless records, blocked imports,
  multi-URL merge, cross-provider conflict preservation.
- `tests/autofill.test.ts`: site matching for frame URLs, exact and
  parent-domain scoring, rejection of sibling/apex domains, conflict ordering,
  PSL boundaries, host-only/no-URL exclusion, IP/localhost exact matches,
  non-secret payload shape.
- `tests/group.test.ts`: grouping by primary registrable domain, multiple
  accounts/subdomains under one domain, domainless records last, empty vault.
- `tests/storage-schema.test.ts`: JSON Schema + Ajv agreement on the v3 example
  vault, rejection of old shapes (sites/FillPolicy, v1/v2, `email`, `hosts`),
  normalization, unique ids, required arrays, TOTP-only accounts, duplicate-username
  allowance, URL → host derivation, host-scope coverage and public-suffix safety,
  and derived site grouping (first-URL primary grouping, localhost/IP, URL-less
  ungrouped).
- `tests/prototype-export.test.ts`: Apple Passwords CSV export header/rows, RFC 4180 quoting, CRLF, extra URLs in notes, `otpauth://` round-trip with the Apple provider, empty vault and schema rejection; versioned lossless Crypt JSON backup envelope.
- `tests/manager-qr.test.ts`: offline QR encoder verified by decoding rendered matrices with the bundled jsQR decoder across short/long/UTF-8 payloads and QR versions up to 40, plus finder/timing/dark-module structure, SVG path generation, an `otpauth://` dialog URI round-trip, and RGBA pixel decoding (normal, inverted, blank/invalid input) via `src/manager/qr-decode.ts`.
- `tests/vault.test.ts`: payload validation/normalization, import history cap,
  blocked preview rejection.
- `tests/manifest.test.ts`: MV3 contract, full-page action (no popup), options
  entry, single content script on `http/https` all frames, only
  `clipboardRead` permission, default strict CSP, stable key → extension ID,
  icons.

Fixtures are synthetic (`example.com`, `example.org`, `example.co.uk`,
`example.net`, `alice.github.io`) with no real credentials. Never commit real
exports.

### Browser verification notes

Built `dist/` was loaded unpacked in **Helium 0.23.4.1 (Chromium 159) on Fedora
45** and exercised with a local-only HTTP server (no public sites, no real
credentials). All 77 browser checks passed:

- Toolbar action click opens `panel.html` as a full page tab (no popup); panel
  renders the compact empty state, two-card layout, and the manifest declares
  only `clipboardRead`.
- Apple CSV import auto-detected: preview 5 new, confirm → 5 listed records grouped
  by registrable domain (`alice.github.io`, `example.co.uk`, `example.com`,
  `example.org`, `无站点`), status message, IndexedDB `crypt-local` plaintext
  record, panel shows no passwords or TOTP secrets, reload persists.
- Proton CSV import over Apple: preview 2 new / 3 updated / 0 deleted / 1 conflict
  / 1 merged; conflict box lists *已有* and *本次导入* Shop entries; confirm → 7
  records with conflict pills; `example.co.uk` group shows `2 个账号` with both
  Example Shop records, `example.net` holds Example Bank, no-URL record stays in
  the last `无站点` group.
- Silent autofill on pages with a single matching account: login page fills
  username + password (input and change events, never submits) with no chooser
  element, newsletter field untouched; email → password → OTP three-step flow
  fills each step as it appears and matches an independent Node TOTP computation;
  single OTP input, six segmented boxes, OTP-only page, late-rendered SPA login
  form and cross-origin login iframe all fill silently; user-typed password is
  preserved; signup (two passwords), search/promo/newsletter forms and unrelated
  sites remain untouched.
- Account chooser on `shop.example.co.uk` with two matching records: fields stay
  empty and the Shadow DOM chooser opens listing both Example Shop accounts with
  TOTP markers; selecting the Proton account fills `alice@example.com`, its
  password and a 6-digit SHA1/30s TOTP; the chip shows `已选 Example Shop
  (Proton)`; reopening and switching to the Apple account overwrites the password
  and refreshes the OTP to an 8-digit SHA256/60s code; outside click collapses the
  panel while keeping the chip; no form is submitted. A three-step email →
  password → OTP flow on the same multi-account host keeps the chosen Proton
  account across steps, fills its password on step 2 and a matching 6-digit TOTP
  on step 3 without re-choosing or submitting.
- Subset Apple snapshot preview: 0 new / 0 updated / 1 deleted / 1 conflict / 3
  merged with deletion warning, details and conflict box; confirm removes the
  Apple-only record while the Proton-backed item survives; grouping drops `无站点`
  and keeps `example.co.uk` at 2 accounts.
- Clear data asks for confirmation, empties `crypt-local` and shows the empty
  state.
- Real 12-column Proton export fixture on a clean vault: auto-detected, preview 3
  logins added / 2 skipped non-login rows (`creditcard`, `note`) with reasons and
  no card data imported; confirm yields `example.net`, `example.org`, `github.com`
  groups; `Email Login` uses the email fallback `bob@example.net` and `Autofill
  URLs Only` shows `forum.example.org +1` from `autofillUrls`.
- No page exceptions, no console errors, and no requests beyond local test pages
  and extension assets.

The separate storage prototype page was loaded from `dist/` in the same Helium
build and verified with 15 browser checks: seven user stories + ten accounts, all
seven derived site groups in order, two same-username accounts grouped under
example.co.uk, the multi-URL SSO account appearing once under example.com with
host chips derived from URLs, single-username account plus tags (no email field),
TOTP-only account, passwords never printed, raw-order view toggle, accounts-first
JSON v3 with no sites/hosts/email/FillPolicy, no page errors and no external
requests.

The management panel prototype (`manager.html`) was loaded from `dist/` in the
same Helium build and verified with 76 browser checks at 1440/800/480 px widths:
10 accounts in 7 derived site sections; compact density (36 px rows, 27 px nav
items, 224 px sidebar, 368 px inline editor, icon-only edit action); sidebar
site/tag counts and filters; search within filters (passwords not searchable);
inline editor on wide screens with live derived site/host preview, password
masking toggle, validation errors, unsaved-change confirmation, create/edit/
delete with localStorage persistence and sidebar/list refresh; TOTP editor
preview: invalid state before a secret is entered, malformed/unsupported
`otpauth://` link inline error, pasting an `otpauth://totp/...` URI filling
secret/issuer/account label/algorithm/digits/period with an inline confirmation,
live 8-digit code matching an independent Node HMAC-SHA256 computation (60 s
period) with countdown/progress, raw lowercase Base32 input still accepted and
resetting the hint, copy to clipboard, QR dialog rendering an SVG matrix
(version 7 for the parsed SHA256 URI) with identity and secret warning,
Escape/close dismissing only the dialog; TOTP setup from QR images in a new
account: pasting a blank image enables TOTP and reports that no QR was found
while preserving the draft, picking a generated QR PNG fills secret/issuer/
account/algorithm/digits/period and shows the inline note + toast with a live
7-digit code matching an independent Node HMAC-SHA1 computation, pasting a
second QR image fills different SHA512 settings with a matching 6-digit code,
and the saved account keeps those TOTP fields with a row badge; clipboard
button tests with deterministic clipboard API stubs: denied permission shows a
toast without enabling TOTP or changing the draft, a clipboard QR image via
`clipboard.read()` fills fields with inline note + toast and an 8-digit code
matching Node HMAC-SHA256, unusable clipboard text shows an inline error and
preserves fields, and clipboard text containing an `otpauth://` link is parsed
via the `readText()` fallback with a matching 6-digit code; reset to example
data; export menu
producing a valid Apple Passwords CSV download (edited account, TOTP URI) and a
versioned 10-account Crypt JSON backup; collapsed sidebar drawer and right-side
editor overlay at 800 px; stacked rows without horizontal overflow at 480 px; no
page errors and no external requests.

### Updating offline PSL and icons

```bash
node scripts/update-psl.mjs
# Fetches https://publicsuffix.org/list/public_suffix_list.dat, converts rules to
# ASCII/punycode and rewrites src/core/psl-data.ts.
```

Builds never use the network; only this optional refresh script does. PSL data is
subject to MPL 2.0 (see `THIRD_PARTY_NOTICES.md`). Icons are generated locally by
`scripts/generate-icons.mjs`.

---

## Adding a provider

Providers are adapters registered in `src/core/providers/index.ts`; the panel's
Provider selector, import preview, reconciliation and autofill all use the
registry automatically.

1. Create `src/core/providers/<id>.ts` implementing `ImportProvider`:

   ```ts
   export interface ImportProvider {
     id: string;
     displayName: string;
     version: string;
     description: string;
     fields: ProviderFieldMapping[];
     fixture: string;          // synthetic fixture path under fixtures/
     detect(headers: string[], sampleRows: string[][]): number; // 0..1 confidence
     parse(rows: CsvRecord[], context: ProviderContext): ProviderParseResult;
   }
   ```

   - Headers reach `detect` and `context.headers` trimmed/lowercase. Rows are
     non-empty `CsvRecord` objects with `row` (1-based data row), `line`,
     `cells` and `values` (normalized header → string, including unknown columns).
   - `detect` returns `0` for unrelated headers. Confidence ≥ `0.6`
     (`AUTO_DETECT_THRESHOLD`) auto-selects the top provider; otherwise the user
     chooses manually.
   - `parse` returns `{ items, warnings, errors, skipped }`. Items are
     `ParsedProviderItem` values with `title, urls, username, password, totp?,
     notes?, vault?, source: { provider: '<id>', batchId: context.batchId,
     row: row.row, importedAt: context.importedAt } }. Use `helpers.ts` for
     column lookup, title fallback, TOTP/URL warnings and issues. Never put
     passwords, TOTP secrets, raw `otpauth://` URIs or row content in issue
     messages.
   - Missing required headers should return one `missing_columns` error and
     `skipped: rows.length`; prefer per-row warnings for invalid TOTP/URL values
     so the row still imports.
2. Add the provider to `PROVIDERS` and remove its entry from `PLANNED_PROVIDERS`
   in `src/core/providers/index.ts`.
3. Add a synthetic fixture `fixtures/<id>-sample.csv`.
4. Add tests for detection, parsing, warnings, unknown columns and fixture
   output; add reconcile coverage if the provider has special merge semantics.
5. Update this README's provider section.

Reserved roadmap entries (Chrome/Edge CSV, Firefox CSV, Bitwarden CSV, KeePassXC
CSV) have IDs/names/descriptions but no parser or panel entry yet.

---

## Known limitations and future extension points

- **No encryption or access control.** Passwords and TOTP secrets sit in plaintext
  IndexedDB under the extension origin. This is the main trade-off of the
  simplification; anyone with browser-profile access can read them.
- **Silent autofill is heuristic.** It handles typical login forms, multi-step
  email→password→OTP flows, late DOM updates and iframes, but not Shadow DOM/
  closed components, `contenteditable` fields, CAPTCHAs or exotic custom
  widgets. Forms with multiple visible password inputs are skipped to avoid
  filling sign-up/change-password forms.
- **Multiple-account chooser scope.** With several saved logins for the same site,
  the bottom-right Shadow DOM chooser is the only on-page UI. It auto-opens when no
  username hint selects an account; a prefilled saved username preselects that
  account and still offers the chip. Selection is remembered only for the current
  frame/page session (reload starts unselected unless a username is prefilled);
  there is no saved per-site default, no manual “fill” trigger on single-account
  pages, and no per-account username/password editing. A page's own CSS could
  cover the fixed-position host. When both accounts share the same username,
  clicking one in the chooser makes it the active account even though the username
  string is identical.
- **On-page UI is limited to the chooser; no form submission or clipboard actions.**
  There are no TOTP display/copy controls, banners or toast messages; multi-step
  flows rely on the site's own buttons to advance and new inputs to appear. Pages
  without multiple matches get no injected elements at all.
- **No manual item editing or backup/export.** Records change only via confirmed
  CSV imports or clearing. Merge provenance is per provider; if one provider drops
  a shared record, metadata it contributed (extra URL/note/vault) can remain on
  the surviving record.
- **Panel list is grouped by registrable domain in a plain scrollable list** (no
  search/pagination/editing); fine for personal vault sizes. Imports are limited
  to 20 MB; import history keeps 20 summaries; stored issues cap at 100 per
  import. Proton's CSV export includes trashed items without a trash marker, so
  Crypt imports them like active items if they are login rows.
- **MVP providers only.** Apple Passwords and Proton Pass are implemented
  (including Proton's 12-column `type,...` export, email fallback, `autofillUrls`
  JSON and non-login row filtering); CSV is read as UTF-8 text (no UTF-16
  auto-detection). Non-login Proton rows are counted as 跳过/失败. Proton splits a
  login across `username` and `email`; Crypt keeps a single username per record
  and uses `username` when present, otherwise `email` (the other value is not
  stored as a second identifier). Strict RFC quoting reports characters after
  closing quotes as errors and blocks that file. Chrome/Edge, Firefox, Bitwarden
  and KeePassXC are reserved interfaces only.
- **TOTP scope.** TOTP only (no HOTP, no Steam custom alphabet, no push). Digits
  6–8, period 1–3600 s; 4–10 segment boxes fill only when OTP hints or numeric
  inputmode are present and the box count covers the code length.
- **Upgrade path.** Old encrypted 0.1 vault data (`crypt` database) is ignored;
  re-import the CSV. Keeping `manifest.json` `key` unchanged is essential for the
  new `crypt-local` database to remain reachable.

---

## Privacy and licenses

Crypt makes no network requests and collects no data. Production 0.2.x code
has no runtime npm dependencies; the manager prototype bundles jsQR
(Apache-2.0) locally for offline QR-image recognition, and the only API
permission declared is `clipboardRead` for its explicit `读取剪贴板` action.
Offline PSL data in `src/core/psl-data.ts` is subject to MPL 2.0. See
`THIRD_PARTY_NOTICES.md`.
