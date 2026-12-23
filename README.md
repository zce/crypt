# Crypt

**Crypt** is a local-only password and TOTP autofill companion for
[Helium](https://helium.computer/) (Chromium, Manifest V3). Apple Passwords on
iOS remains the single source of truth: export a CSV manually, import it one way
through Crypt's management panel, and let Crypt silently fill login forms in
Helium.

There is no server, native host, Apple ID login, telemetry, analytics, remote
font/script/WASM, or any other network request at runtime.

Since **0.2.0** Crypt is intentionally much simpler:

- **Full-page management panel only.** Clicking the toolbar icon opens
  `panel.html` in a complete browser tab. There is no popup, onboarding, lock
  screen, settings page, TOTP display, copy buttons, or per-item action UI.
- **Silent autofill everywhere else.** On `http/https` pages (including frames)
  Crypt watches the inputs and fills matching username, password and verification
  code fields automatically. It injects no page UI, shows no banners/toasts on
  sites, never logs credentials and never submits forms.
- **No master passphrase or encryption layer.** The previous Argon2id/AES vault,
  unlock/session/auto-lock machinery and the `hash-wasm` dependency were removed.
  Imported records now live in plaintext in the extension's local IndexedDB
  (`crypt-local`). This removes all unlock friction, but it also means anyone who
  can read your browser profile can read the vault. See
  [Security model and threat boundaries](#security-model-and-threat-boundaries).
- **No runtime dependencies.** The extension bundle contains only project code
  and the offline Public Suffix List data. Manifest V3's default strict CSP is
  kept, and the extension requests **no permissions**; only its content script
  runs on `http/https` pages to make silent autofill possible.

The extension UI is in Simplified Chinese. Source code, comments, tests,
fixtures, commit messages and this README are in English.

---

## Features

- **Full-page management panel** opened by the toolbar button (or the extension's
  Options entry): choose a CSV file, review a compact preview, confirm, inspect the
  imported records, clear all data.
- **Apple Passwords and Proton Pass CSV import** with automatic provider
  detection and manual override.
- **RFC 4180 CSV parser** supporting UTF-8 BOM, CRLF/LF, quoted commas, escaped
  quotes and multi-line notes; unknown columns are tolerated.
- **Offline Public Suffix List** (ICANN + PRIVATE, 10,632 rules) bundled in the
  extension for eTLD+1 calculation; no network lookup.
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
change data on websites. That access is required for automatic filling; Crypt
itself requests no API permissions.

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

0.2.0 uses a new IndexedDB database (`crypt-local`) and intentionally does not
read the old encrypted `crypt` database. If an old vault exists, it remains
untouched under the old database name until you clear extension data in Helium,
but it cannot be unlocked or migrated by 0.2.0. Re-import your CSV through the new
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

**Vault list** — the right-hand card lists imported records (title, username,
host, TOTP pill, conflict pill). Passwords and TOTP secrets are never displayed.

**Clear data** — the header button asks for confirmation, then deletes the local
vault record.

### Silent autofill

There is nothing to click on web pages. Crypt's content script runs at
`document_idle` on `http://*/*` and `https://*/*` in all frames, watches DOM
changes with a `MutationObserver`, and asks the service worker for credentials
matching the current frame URL. It fills only when a saved record matches the
site **and** the page looks like a login/verification flow.

What it does:

- **Site matching (stricter than import identity)**: exact host match wins, or
  the page host is a subdomain of a saved host (saved `example.com` covers
  `login.example.com`). A saved `mail.example.com` does **not** autofill on
  `example.com` or on a sibling such as `forum.example.com`, so credentials are
  not spread across services that merely share a registrable domain. PSL
  boundaries still apply (`alice.github.io` never matches `bob.github.io`; visiting
  `github.io` matches neither). IP/localhost records match only by exact host.
  Records without URLs never autofill.
- **Username + password**: when exactly one visible password field exists, Crypt
  picks the credential (preferring one whose username already matches the
  page's username/email field, otherwise the first deterministic match), fills
  the closest preceding username/email input and the password field — only when
  those fields are empty.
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
- **Non-destructive**: never overwrites a non-empty field, never refills an input
  it already filled, never dispatches events on preserved fields. Uses the native
  value setter and dispatches `input` + `change` events, then marks the field as
  handled.
- **Silent and safe by default**: no injected DOM/UI, no `console` logging, no
  form submission, no button clicks, no cookies, no network.
- **Conservative skips**: pages with two or more visible password fields
  (sign-up/change-password), search boxes, promo-code fields, and newsletter
  forms are left alone. Unrelated sites and pages without login-like inputs
  produce no changes and no messages beyond the initial credential lookup (which
  is skipped entirely when no login-like input exists).

**Credential choice with multiple matches**: matching records are ordered by
match strength, then title. If a username/email field is already filled or
prefilled, the credential with that exact normalized username is used; if no
saved username matches, Crypt does not guess a password. If there is no username
hint on the page and several records match, the first record in that order is
used. There is no account-switcher UI by design.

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

**Proton Pass** (`src/core/providers/proton.ts`, fixture
`fixtures/proton-sample.csv`): columns `name,url,username,password,totp,note,vault`
in any order, unknown extra columns ignored. `name`, `username`, `password` are
required; `url`, `totp`, `note`, `vault` are optional. `totp` accepts an
`otpauth://totp/...` URI or a raw Base32 secret (case-insensitive, padding
optional; defaults SHA1/6/30). `url` may contain multiple URLs separated by
commas, whitespace, semicolons or line breaks. Invalid TOTP/URL values produce
row warnings without dropping the row.

**Reserved for later** (in code as `PLANNED_PROVIDERS`, not shown in the panel
yet): Chrome / Edge CSV, Firefox CSV, Bitwarden CSV, KeePassXC CSV.

Issue messages never include passwords, TOTP secrets or raw `otpauth://` URIs.

---

## Security model and threat boundaries

### No encryption, no master passphrase (deliberate simplification)

Crypt 0.2.0 does **not** encrypt its local data and has no unlock step. Imported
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

- **Zero runtime dependencies.** `hash-wasm` and the WASM/Argon2id code were
  removed. The built bundle has no `fetch`, XHR, WebSocket, `sendBeacon` or
  remote URL code (Vite's module-preload polyfill is disabled).
- **Default strict CSP.** `manifest.json` declares no custom
  `content_security_policy`, so Chromium applies the default MV3 extension CSP
  (`script-src 'self'; object-src 'self'`). No `unsafe-eval`, no WASM relaxation,
  no inline or remote scripts.
- **No API permissions.** `permissions` is absent/empty: no `storage`, no
  `activeTab`, no `scripting`, no `tabs`, no `host_permissions`. Two things work
  without them: `chrome.action.onClicked` → `chrome.tabs.create({ url: panel.html })`,
  and the `content_scripts` declaration.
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
- **No clipboard use, no logging, no injected UI.** The panel shows no passwords
  or TOTP secrets; content scripts never `console.log` credentials and add no
  DOM elements, banners or overlays.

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
- Multiple matching records for one site: see the selection rule above. There is
  no per-site credential picker or manual override UI.

### Threat boundaries summary

**Handled by design**

- No network exfiltration by Crypt itself; no remote code, telemetry, analytics or
  update channel.
- No silent overwrites of existing records on import; conflicts are preserved and
  shown; blocked files change nothing; clearing asks for confirmation.
- No accidental overwrite of user-typed fields; no auto-submit; no content script
  UI to leak data on pages.
- No passwords/TOTP secrets rendered in the management panel or written to logs.

**Not protected against**

- Anyone with access to your OS user session or browser profile can read the
  plaintext local vault (no master passphrase/encryption).
- Malware, keyloggers, malicious extensions, clipboard/password managers or
  memory inspection while the browser is running.
- Malicious websites on a matching domain reading autofilled inputs, or deceptive
  login-like forms receiving a username-only fill.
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
node scripts/update-psl.mjs       # refresh offline PSL (network needed)
node scripts/generate-icons.mjs   # regenerate public/icons/*.png
```

### Project layout

```text
crypt/
├── fixtures/                    # synthetic Apple / Proton CSV samples
├── public/
│   ├── manifest.json            # MV3, full-page action, content script, stable key
│   └── icons/
├── panel.html                   # full-page management panel entry
├── scripts/                     # extension-id, PSL refresh, icon generator
├── src/
│   ├── background.ts            # action -> panel tab; credential/OTP replies
│   ├── content/autofill.ts      # standalone silent autofill content script
│   ├── core/
│   │   ├── model.ts             # canonical types + identity/conflict helpers
│   │   ├── csv.ts               # RFC 4180 tokenizer/table
│   │   ├── psl.ts, psl-data.ts  # offline Public Suffix List
│   │   ├── domain.ts            # URL/host normalization, eTLD+1, match scoring
│   │   ├── totp.ts              # otpauth/Base32 parsing + WebCrypto TOTP
│   │   ├── vault.ts             # payload validation, import application
│   │   ├── autofill/match.ts    # pure site-match/autofill payload selection
│   │   ├── providers/           # provider interface, registry, Apple, Proton
│   │   ├── import/              # normalize, batch dedupe, reconcile, preview
│   │   └── storage/idb.ts       # plaintext local vault (crypt-local)
│   └── panel/                   # main.ts, dom.ts, styles.css (Chinese UI)
├── tests/                       # Vitest unit tests
├── THIRD_PARTY_NOTICES.md       # PSL MPL-2.0 notice
├── package.json, tsconfig.json, vite.config.ts, vitest.config.ts
└── dist/                        # built unpacked extension (panel/background/content)
```

### Tests

```bash
npm run test
# 8 test files, 100 tests, all passing (no browser required)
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
  warnings without secret leakage, missing columns.
- `tests/reconcile.test.ts`: merge/conflict/snapshot rules, duplicate folding,
  in-place updates, deletion propagation, domainless records, blocked imports,
  multi-URL merge, cross-provider conflict preservation.
- `tests/autofill.test.ts`: site matching for frame URLs, exact and
  parent-domain scoring, rejection of sibling/apex domains, conflict ordering,
  PSL boundaries, host-only/no-URL exclusion, IP/localhost exact matches,
  non-secret payload shape.
- `tests/vault.test.ts`: payload validation/normalization, import history cap,
  blocked preview rejection.
- `tests/manifest.test.ts`: MV3 contract, full-page action (no popup), options
  entry, single content script on `http/https` all frames, no API permissions,
  default strict CSP, stable key → extension ID, icons.

Fixtures are synthetic (`example.com`, `example.org`, `example.co.uk`,
`example.net`, `alice.github.io`) with no real credentials. Never commit real
exports.

### Browser verification notes

Built `dist/` was loaded unpacked in **Helium 0.23.4.1 (Chromium 159) on Fedora
45** and exercised with a local-only HTTP server (no public sites, no real
credentials). All 49 browser checks passed:

- Toolbar action click opens `panel.html` as a full page tab (no popup); panel
  renders the compact empty state, two-card layout, and requests no API
  permissions.
- Apple CSV import auto-detected: preview 5 new, confirm → 5 listed records, status
  message, IndexedDB `crypt-local` plaintext record, panel shows no passwords or
  TOTP secrets, reload persists.
- Proton CSV import over Apple: preview 2 new / 3 updated / 0 deleted / 1 conflict
  / 1 merged; conflict box lists *已有* and *本次导入* Shop entries; confirm → 7
  records with conflict pills.
- Silent autofill with no clicks: login page fills username + password (input and
  change events, never submits), newsletter field untouched; email → password →
  OTP three-step flow fills each step as it appears and matches an independent
  Node TOTP computation; single OTP input, six segmented boxes, OTP-only page,
  late-rendered SPA login form and cross-origin login iframe all fill silently;
  user-typed password is preserved; signup (two passwords), search/promo/
  newsletter forms and unrelated sites remain untouched.
- Subset Apple snapshot preview: 0 new / 0 updated / 1 deleted / 1 conflict / 3
  merged with deletion warning, details and conflict box; confirm removes the
  Apple-only record while the Proton-backed item survives.
- Clear data asks for confirmation, empties `crypt-local` and shows the empty
  state.
- No page exceptions, no console errors, and no requests beyond local test pages
  and extension assets.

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
- **One credential per page flow.** With several saved logins for the same site,
  autofill uses the one matching an already-entered/prefilled username or the
  first sorted match. There is no account switcher, per-site preference or manual
  “fill” trigger. Conflict records both remain stored but autofill deterministically
  prefers the first.
- **No form submission, no injected UI, no clipboard actions.** By design there
  are no on-page buttons, badges, TOTP display/copy controls or toast messages;
  multi-step flows rely on the site's own buttons to advance and new inputs to
  appear.
- **No manual item editing or backup/export.** Records change only via confirmed
  CSV imports or clearing. Merge provenance is per provider; if one provider drops
  a shared record, metadata it contributed (extra URL/note/vault) can remain on
  the surviving record.
- **Panel list is a plain scrollable list** with no search/pagination; fine for
  personal vault sizes. Imports are limited to 20 MB; import history keeps 20
  summaries; stored issues cap at 100 per import.
- **MVP providers only.** Apple Passwords and Proton Pass are implemented; CSV is
  read as UTF-8 text (no UTF-16 auto-detection). Strict RFC quoting reports
  characters after closing quotes as errors and blocks that file. Chrome/Edge,
  Firefox, Bitwarden and KeePassXC are reserved interfaces only.
- **TOTP scope.** TOTP only (no HOTP, no Steam custom alphabet, no push). Digits
  6–8, period 1–3600 s; 4–10 segment boxes fill only when OTP hints or numeric
  inputmode are present and the box count covers the code length.
- **Upgrade path.** Old encrypted 0.1 vault data (`crypt` database) is ignored;
  re-import the CSV. Keeping `manifest.json` `key` unchanged is essential for the
  new `crypt-local` database to remain reachable.

---

## Privacy and licenses

Crypt makes no network requests and collects no data. It has no runtime npm
dependencies. Offline PSL data in `src/core/psl-data.ts` is subject to MPL 2.0
(see `THIRD_PARTY_NOTICES.md`).
