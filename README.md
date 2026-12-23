# Crypt

**Crypt** is a local-only, encrypted personal password and TOTP vault built for
[Helium](https://helium.computer/) (Chromium, Manifest V3). It treats **Apple
Passwords on iOS as the single source of truth**: you manually export a CSV from
Apple Passwords, import it one way into Crypt, and use Crypt to autofill logins
and generate TOTP codes in Helium.

There is no server, native host, Apple ID login, telemetry, analytics, remote
font/script/WASM, or any other runtime network request. The extension interface
is in Simplified Chinese; source code, comments, tests, fixtures and this README
are in English.

---

## Features

- **One-way CSV import** for **Apple Passwords** and **Proton Pass**, with automatic
  provider detection and manual override.
- **RFC 4180 CSV parser** supporting UTF-8 BOM, CRLF/LF, quoted commas, escaped
  quotes and multi-line notes; unknown columns are tolerated.
- **Offline Public Suffix List** (ICANN + PRIVATE sections) bundled in the
  extension for eTLD+1 / registrable-domain calculation. No network lookup.
- **Merge with explicit conflicts**: identity is `registrableDomain + normalizedUsername`.
  Identical secrets are merged; same identity with a different password/TOTP
  never silently overwrites and is shown as a conflict in the preview.
- **Snapshot replacement per provider**: re-importing a provider replaces that
  provider's previous snapshot, updating surviving items and deleting items that
  disappeared from the export. Items also supplied by another provider survive.
- **Encrypted local vault** in IndexedDB. Only schema version, KDF parameters,
  salt, ciphertext (+ IV) and timestamps are stored outside the ciphertext.
- **Argon2id (WASM bundled locally)** + **AES-256-GCM** with a fresh random
  12-byte IV for every encryption. Master passphrase creation, unlock, atomic
  re-encryption on change, and an explicit unrecoverable reset flow are included.
- **TOTP** generation with WebCrypto HMAC (SHA1 / SHA256 / SHA512, 6–8 digits,
  configurable period). Live countdown, click/focus refresh, copy and fill.
- **Autofill on user click** through `activeTab` + `chrome.scripting.executeScript`.
  No `<all_urls>` host permission, no content script, and never auto-submits.
- **Auto-lock** after 5 minutes idle by default (1 / 5 / 15 / 30 minutes in
  settings). Browser restart always requires unlocking again.
- **Strict Manifest V3 setup**: permissions are only `storage`, `activeTab`,
  `scripting`; CSP has no JavaScript `'unsafe-eval'`, no `'unsafe-inline'` and no
  remote origins — only the minimal `'wasm-unsafe-eval'` needed for the bundled
  Argon2id WebAssembly module (see below).

---

## Install in Helium (Fedora)

Requirements: Node.js 20+ and npm (built and tested with Node 26), plus Helium
with Chromium 120+ (tested on **Helium 0.23.4.1 / Chromium 159**, Fedora 45).

```bash
npm install
npm run build        # runs typecheck + vite build, output in dist/
npm run extension-id # prints the stable extension id from manifest "key"
```

1. Open `helium://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the `dist/` directory in this repository.
4. Optional: pin **Crypt** to the toolbar for quick access.

`dist/` is self-contained and can be loaded directly. After changing code, run
`npm run build` again and press **Reload** on the Crypt card in
`helium://extensions`. `npm run dev` runs Vite in watch mode and rewrites
`dist/`; reload the extension after each rebuild.

### Stable extension ID and `manifest.json` `key`

`dist/manifest.json` contains a fixed `key` (a Base64 DER SubjectPublicKeyInfo
public key). Chromium derives the unpacked extension ID from SHA-256 of that key:

```text
id = first 32 hex chars of SHA-256(key DER), mapped 0-9a-f -> a-p
```

For the checked-in key the ID is:

```text
ndfflbnaomjameeonkhljaebcflhpbhg
```

**Do not remove or change `key` in `public/manifest.json`** (and keep the built
`dist/manifest.json` in sync). IndexedDB is isolated by extension origin
(`chrome-extension://<extension-id>`). If the ID changes, the existing vault
record is no longer visible and Crypt will look like a fresh install; the old data
is still under the old origin but inaccessible to the new ID.

- Reloading, restarting Helium, rebuilding `dist/`, or moving the unpacked
  directory keeps the same ID as long as `key` is unchanged.
- Keep a backup of `key` if you ever intend to regenerate or relocate the
  extension package. Only the public key belongs in `manifest.json`; no private
  key is committed or needed for unpacked loading.
- If you intentionally regenerate the key, replace `key`, update
  `tests/manifest.test.ts` and this README. The old vault cannot be migrated
  automatically; exporting/importing CSV again is the only way to repopulate a
  new ID. For the same reason, do not switch between temporary extension IDs.

```bash
# How the manifest key was generated (for reference only)
openssl genrsa -out crypt-key.pem 2048
openssl rsa -in crypt-key.pem -pubout -outform DER | base64 -w0
```

---

## Usage

### First run

1. Open the Crypt popup. On first use, create a **master passphrase** (at least 8
   characters; a longer passphrase is strongly recommended) and confirm it.
2. Crypt creates an empty encrypted vault and opens the import view.
3. Click **选择 CSV 文件** and choose an Apple Passwords or Proton Pass CSV file
   using the file picker. Crypt never reads the clipboard.
4. Crypt auto-detects the provider from the header row. If detection fails or
   confidence is low, choose the provider manually.
5. Review the preview:
   - **新增 / 更新 / 删除 / 重复合并 / 冲突 / 跳过·失败** counts
   - snapshot-replacement warning (when items would be deleted)
   - conflict groups (same registrable domain + username, different password/TOTP)
   - items that will be deleted
   - added/updated details and warnings/errors with row numbers
6. Click **确认导入**. Only now is the final vault encrypted with a fresh IV and
   written to IndexedDB in one atomic single-record transaction.

### Daily use

- **Unlock** with the master passphrase. The unlocked session key and expiry live
  only in memory / `chrome.storage.session`.
- **Search** matches title, username, URLs, hosts, registrable domains, notes,
  vault name and TOTP issuer/account. Passwords and TOTP secrets are never
  searchable.
- The **current tab's matching logins are pinned at the top** using exact host
  match first, then subdomain and same-registrable-domain matches (PSL-aware;
  `alice.github.io` never matches `bob.github.io`). Items without a URL are kept
  and searchable but never pinned for a site.
- Each card shows title, username, host, optional vault name and TOTP countdown.
  Actions:
  - **填充账号** — injects username and password into the active tab (no submit).
  - **复制用户名** / **复制密码** — copies without displaying or logging the value.
  - **TOTP** row (when configured): live code, countdown bar and seconds,
    **复制** (copy fresh code) and **填入** (inject fresh code into the active tab).
  - Clicking or focusing the TOTP row regenerates the code immediately. Codes are
    computed from the current time, never reused after expiry.
- **Lock** anytime from the header padlock. The UI removes every item from the DOM.
- **Forgot passphrase**: from the lock screen choose *忘记主口令？清空保险库*.
  After acknowledging that data cannot be recovered, the local vault is deleted
  and you can start over. There is no recovery path.

### Autofill behavior

Filling runs only after a user click:

```ts
chrome.scripting.executeScript({ target: { tabId }, func: fillPage, args: [payload] })
```

- Credentials mode finds visible password inputs. It chooses the focused password
  input or the first visible one, then looks for the closest preceding visible
  text/email/tel input as the username field (preferring email/username hints in
  the same form and ignoring search, OTP, promo and other noisy fields).
- Values are set through the native `HTMLInputElement.prototype.value` setter and
  `input` + `change` events are dispatched, which works with many React/Vue forms.
- TOTP mode prefers a single clearly hinted OTP input (`autocomplete="one-time-code"`,
  OTP/TOTP/2FA/verification/code hints, numeric inputmode). It also makes a
  best-effort attempt at groups of 4–10 single-character `maxlength="1"` inputs.
- **No form is ever submitted**, no button is clicked, and the injected function
  returns only a boolean summary (never field values). It runs only on
  `http(s)` pages where `activeTab` grants temporary access after the toolbar
  click; browser-internal pages cannot be filled.
- Inline autofill (content script on every page) is intentionally not implemented.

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
  sources: ItemSource[];          // one current source per provider (provenance for merges)
}
interface ItemSource { provider: string; batchId: string; row: number; importedAt: string; }
```

`sources[]` extends the requested canonical fields so one merged login can remember
which provider snapshots still supply it. `source` is always the most recently
applied source and is also present in `sources`.

Vault payload (encrypted as a whole inside `cipher.ciphertext`):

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

- URLs are parsed with a scheme added as `https://` when omitted. Only `http` and
  `https` URLs produce hosts; the original string stays in `urls[]`. Hostnames are
  lowercased, IDNs converted to punycode, and default ports never appear in
  `hosts[]` (hosts are hostnames without ports). IPv4/IPv6 literals are kept as
  exact-match hosts with no registrable domain. Invalid URLs are preserved in
  `urls[]` with a warning and simply do not participate in site matching.
- **Public Suffix List**: `src/core/psl.ts` implements the PSL algorithm
  (exceptions prevail, otherwise the longest matching rule, implicit `*` default)
  against a generated offline snapshot in `src/core/psl-data.ts` (both ICANN and
  PRIVATE sections, Unicode rules converted to punycode). Examples:
  `shop.example.co.uk -> example.co.uk`, `www.example.com.cn -> example.com.cn`,
  `alice.github.io -> alice.github.io`; `github.io`, `co.uk`, `s3.amazonaws.com`
  themselves have no registrable domain.
- **Identity key** = primary registrable domain (from the first URL/domain in the
  item) + `username.trim().toLowerCase()`. Username identity normalization is trim
  + lowercase; the canonical username keeps original casing, trimmed.
- Items with no URL — and items whose hosts yield no registrable domain (IPs,
  localhost, public suffixes) — have no identity key. They are kept, searchable,
  never merged by identity, and never matched by site ranking unless an exact host
  match exists (IPs/localhost).

### Dedupe, conflicts and snapshot replacement (default behavior)

All rules below happen **in memory** in the preview; nothing is written until
confirmation.

1. **Within one batch**
   - Same identity + same password and effective TOTP parameters
     (`secret`, `algorithm`, `digits`, `period`; issuer/account labels are merged,
     not compared) → exact duplicate: merged into one candidate. URLs are unioned,
     notes combined, missing labels filled. Counted in **重复合并 (merged)**.
   - Same identity + different password or TOTP → conflict: **both rows are kept**
     as separate items, marked in the preview conflict list (and with a conflict
     badge in the vault). Nothing is overwritten.
   - Domainless rows are each kept separate (no identity merge).
2. **Different providers**
   - Same identity + same password/TOTP → merged into one item carrying both
     providers in `sources[]`. Existing non-empty fields are kept; new URLs are
     added; missing notes/vault/TOTP labels are filled; differing notes are joined.
     If content changes the item counts as **更新 (updated)**, otherwise as
     **重复合并 (merged)**.
   - Same identity + different password/TOTP → conflict: existing items are never
     modified and the incoming item is added as another item; the preview shows all
     entries in the group as *已有 / 本次导入*. Counted in **冲突 (conflicts)**.
   - Domainless items from different providers never merge.
3. **Same provider re-import = full snapshot replacement (default for every import)**
   - Crypt removes that provider's old memberships from the vault. Items that also
     belong to another provider remain (the other provider still supplies them);
     provider-only items become candidates for carrying forward or deletion.
   - An incoming row with the same identity and same secret merges into the
     existing base item when one exists (or reuses a provider-only item). Unchanged
     re-imports reuse the same item ID and are counted as **重复合并**.
   - A single provider-only item whose password/TOTP changed is updated in place
     (**更新**, change tags such as 密码/TOTP/标题/网址/笔记/Vault) rather than
     self-conflicting.
   - Provider-only items absent from the new export are **deleted** (**删除**),
     propagating deletions. Deleting a row that is still supplied by another
     provider only removes this provider's membership.
   - If the new snapshot changes a password for an identity that another provider
     still supplies with the old password, the result is a conflict: the old
     provider-only item is not overwritten, the other provider's copy remains, and
     the incoming row is kept separately.
4. **Blocked imports**
   - Malformed CSV quoting, missing required columns, or a file with zero valid
     rows cannot be committed. The preview proposes no changes, shows the
     reasons, and the existing vault record is untouched.
   - Unknown provider headers show *需要手动选择*; manual selection re-parses the
     file and reports missing columns if incompatible.
   - File size limit: 20 MB. Import history keeps the last 20 summaries; each
     summary stores at most 100 issues (counts for omitted issues are retained).

### Preview statistics

| UI label | Field | Meaning |
| --- | --- | --- |
| 新增 | `added` | New items created |
| 更新 | `updated` | Existing items whose content changed |
| 删除 | `deleted` | Old provider-only items removed by snapshot replacement |
| 重复合并 | `merged` | Incoming records merged as exact duplicates (including duplicate rows in the same batch, and unchanged re-imported rows) |
| 冲突 | `conflicts` | Incoming candidates whose identity group contains a different password/TOTP entry |
| 跳过/失败 | `skipped` | Rows rejected and not imported (with reasons in issues) |

`parsed` counts records that produced a candidate; for committable previews
`parsed = added + updated + merged`. `conflicts` is a diagnostic that overlaps
added/updated/merged. `warnings` counts non-fatal issues (for example an invalid
OTPAuth value on one row, which imports the row without TOTP).

### Provider formats

**Apple Passwords** (`src/core/providers/apple.ts`, fixture
`fixtures/apple-sample.csv`)

- Required headers: `Title,URL,Username,Password,Notes,OTPAuth` (case-insensitive
  after header normalization).
- `OTPAuth` accepts `otpauth://totp/...` or empty. HOTP or malformed URIs produce
  a per-row warning and the item is imported without TOTP. One URL per row.

**Proton Pass** (`src/core/providers/proton.ts`, fixture
`fixtures/proton-sample.csv`)

- Columns: `name,url,username,password,totp,note,vault`; order may vary and
  unknown extra columns are ignored/preserved in the parsed row map. `name`,
  `username` and `password` are required; `url`, `totp`, `note`, `vault` are
  optional.
- `totp` accepts an `otpauth://totp/...` URI **or** a raw Base32 secret
  (case-insensitive, padding optional; defaults SHA1/6/30).
- `url` may contain multiple URLs separated by commas, whitespace, semicolons or
  line breaks; each token is preserved and deduplicated.
- Invalid TOTP/URL values produce per-row warnings; the row still imports.

**Reserved for later** (listed in the settings Provider section as 预留, not
selectable for import yet): Chrome / Edge CSV, Firefox CSV, Bitwarden CSV,
KeePassXC CSV.

No warning/error message ever contains a password, TOTP secret or raw
`otpauth://` URI.

---

## Security model and threat boundaries

### Cryptography and storage envelope

| Item | Implementation |
| --- | --- |
| KDF | **Argon2id** via `hash-wasm@4.13.0`, WASM bundled inline in `dist/popup.js` |
| KDF profile version | `version: 1`, algorithm `argon2id`, memory `65536 KiB` (64 MiB), iterations `3`, parallelism `1`, hashLength `32` bytes |
| Salt | Fresh random **16 bytes** (stored Base64) for vault creation and every passphrase change |
| Cipher | **AES-256-GCM**, 32-byte key from Argon2id, fresh random **12-byte IV** generated for **every** encryption, 128-bit tag |
| AAD | Fixed envelope context `crypt:vault-envelope:v1` |
| Auth failure | Any wrong key / modified IV / modified ciphertext or tag / invalid base64 / tampered salt or mismatched KDF yields `认证失败：主口令错误或保险库数据已被篡改。` |
| Passphrase change | Verifies old passphrase against the stored record, generates new salt, new key and new IV, re-encrypts the whole payload, replaces the single IndexedDB record in one transaction |
| Reset | Explicit confirmation with mandatory acknowledgement; clears IndexedDB store and session storage; unrecoverable |

The outer IndexedDB record (`crypt` database, `vault` object store, out-of-line key
`vault`) contains **only**:

```json
{
  "schemaVersion": 1,
  "kdf": { "algorithm": "argon2id", "version": 1, "memoryKiB": 65536, "iterations": 3, "parallelism": 1, "hashLength": 32 },
  "salt": "<base64 16 bytes>",
  "cipher": { "algorithm": "AES-256-GCM", "iv": "<base64 12 bytes>", "ciphertext": "<base64 ciphertext+tag>" },
  "createdAt": "…",
  "updatedAt": "…"
}
```

Titles, URLs, domains, usernames, passwords, TOTP secrets, notes, vault names,
last-import summaries and history are all inside `cipher.ciphertext`.

### Why the CSP contains `'wasm-unsafe-eval'`

`public/manifest.json` sets:

```json
"content_security_policy": {
  "extension_pages": "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'"
}
```

This is Chromium's default MV3 extension CSP plus the minimal token needed to
compile the locally bundled Argon2id WebAssembly module. It does **not** enable
JavaScript `eval`/`new Function` (`'unsafe-eval'` is absent), inline scripts,
remote scripts, or remote WASM. The WASM bytes are embedded in `dist/popup.js`;
there is no runtime fetch. If you prefer the default CSP without any extra token,
the documented fallback would be PBKDF2-SHA256 with ≥600,000 iterations and a
versioned parameter record, but this repository deliberately ships the stronger
Argon2id default.

### Session, auto-lock and browser restart

- Derived key bytes are kept in popup memory while unlocked and in
  `chrome.storage.session` under `crypt.session` as
  `{ key, createdAt, lastActivityAt, expiresAt }` so autofill remains usable
  after the popup closes within the idle window. Decrypted items exist only in
  popup memory; the service worker holds no vault data.
- `chrome.storage.local` stores only `crypt.settings` (`autoLockMs`).
  `localStorage` and `sessionStorage` are unused. Nothing sensitive is logged.
- `chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })` is
  requested; there are no content scripts in any case.
- Default auto-lock is **5 minutes** of popup inactivity (options 1/5/15/30).
  - The popup checks `expiresAt` every second; expiry immediately zeroes key
    buffers (best effort), clears memory, removes the session key and shows only
    the lock screen.
  - A minimal service worker (`src/background.ts`) schedules the same deadline,
    clears `crypt.session` at expiry even when the popup is closed, and keeps
    itself alive with a 20-second extension API call only while a session exists.
  - Every popup open validates `expiresAt` and decrypts with the session key before
    showing anything. An expired session is cleared and never accepted.
  - `chrome.runtime.onStartup` additionally clears any session; Chromium also
    clears `chrome.storage.session` on browser restart, so a restart always
    requires the master passphrase.
- The unlocked session key in `chrome.storage.session` is raw key material by
  design so the popup can re-open without re-running Argon2id. It lives in
  browser-managed memory, is never written to disk by Crypt, and is cleared on
  lock, expiry, reset, extension reload, and browser restart.

### Network and permissions

- The extension bundle contains **no** `fetch`, `XMLHttpRequest`, WebSocket,
  `sendBeacon`, remote URL, analytics or telemetry code. Vite's module-preload
  polyfill is disabled so even the generated bundle has no fetch path. All assets
  (scripts, CSS, WASM, icons) are local files in `dist/`.
- `permissions`: **`storage`**, **`activeTab`**, **`scripting`** only.
  - `storage`: settings in `storage.local` and session in `storage.session`.
  - `activeTab`: temporary access to the active tab after clicking the Crypt
    toolbar action (URL for match pinning, host access for injection).
  - `scripting`: injects the self-contained `fillPage` function into the active
    tab only on a user click.
- There is **no** `host_permissions`, `<all_urls>`, `tabs`, `background`
  persistent page, `web_accessible_resources`, or content script. The service
  worker holds only lock-timer state and never sees decrypted data.
- The popup does not read or write site cookies or form data. The fill function
  returns only a status summary such as `{ ok: true, filledPassword: true }`.

### Threat boundaries

**Protected against**

- Offline theft/disclosure of the IndexedDB record or browser profile files:
  the vault payload is Argon2id-derived AES-256-GCM ciphertext with no plaintext
  fields in the outer record.
- Wrong master passphrase and tampering with salt, IV, ciphertext or GCM tag:
  explicit authentication failure, no plaintext released.
- Casual observation of a locked popup: locked UI renders no items and clears
  decrypted state; auto-lock works while the popup is open or closed.
- Silent credential overwrites during imports: conflicts are preserved and shown.
- Accidental deletion via malformed/failed imports: blocked or transactional;
  failed writes leave the previous single record intact.

**Not protected against (out of scope)**

- A compromised browser profile, malicious extension, or OS-level malware reading
  popup memory or DevTools while the vault is unlocked. The unlocked session key is
  accessible to extension contexts (and to anyone with debug access to them) by
  design until lock/expiry.
- Memory forensics or keyloggers capturing the master passphrase while typing;
  JavaScript strings (passwords, TOTP secrets) cannot be reliably zeroed.
- Clipboard snooping by other applications while copying passwords/TOTP codes.
- Malicious web pages on which you click fill: any script on that page can read
  values placed into its inputs; autofill is inherently visible to the page.
  Crypt never fills automatically and never submits.
- Plaintext CSV exports of Apple Passwords / Proton Pass sitting on disk or in
  backups, or weak/guessable master passphrases.
- Browser sync/backup of profile data, or loss of the browser profile/extension
  ID leading to an inaccessible vault. There is no backup, export-to-CSV, or
  recovery code feature.
- Chromium's handling of memory-only session storage if it forcibly terminates the
  service worker: in that unlikely case, the stale session record is never
  accepted past `expiresAt` and is cleared on the next extension event/open, but
  the in-memory `chrome.storage.session` entry might outlive the deadline until
  then.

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
node scripts/update-psl.mjs             # refresh offline PSL (network needed)
node scripts/generate-icons.mjs         # regenerate public/icons/*.png
```

### Project layout

```text
crypt/
├── fixtures/                    # synthetic Apple / Proton CSV samples
├── public/
│   ├── manifest.json            # MV3, stable key, permissions, CSP
│   └── icons/                   # generated PNG icons
├── popup.html                   # popup entry (Chinese UI)
├── scripts/
│   ├── extension-id.mjs         # derives extension id from manifest key
│   ├── generate-icons.mjs       # dependency-free PNG icon generator
│   └── update-psl.mjs           # offline PSL snapshot generator
├── src/
│   ├── background.ts            # minimal lock-timer service worker
│   ├── core/
│   │   ├── model.ts             # canonical item/payload types + identity rules
│   │   ├── csv.ts               # RFC 4180 tokenizer/table
│   │   ├── psl.ts, psl-data.ts  # offline Public Suffix List + algorithm
│   │   ├── domain.ts            # URL/host normalization, eTLD+1, tab matching
│   │   ├── totp.ts              # otpauth/Base32 parsing + WebCrypto TOTP
│   │   ├── encoding.ts          # UTF-8/Base64/random helpers
│   │   ├── crypto.ts            # Argon2id + AES-256-GCM primitives
│   │   ├── vault.ts             # sealed record, open/reseal/re-encrypt, payload checks
│   │   ├── session.ts           # settings/session/expiry pure helpers
│   │   ├── search.ts            # search + current-tab ranking
│   │   ├── messages.ts          # popup ↔ service worker message names
│   │   ├── providers/           # provider interface, registry, Apple, Proton, roadmap
│   │   ├── import/              # normalize, batch dedupe, reconcile, preview
│   │   └── storage/             # IndexedDB + chrome.storage wrappers
│   ├── popup/                   # main.ts state machine/views, dom.ts, styles.css
│   └── ui/fill.ts               # self-contained injected fillPage()
├── tests/                       # Vitest unit tests
├── THIRD_PARTY_NOTICES.md       # hash-wasm MIT, PSL MPL-2.0
├── package.json, tsconfig.json, vite.config.ts, vitest.config.ts
└── dist/                        # built, loadable unpacked extension
```

### Tests

```bash
npm run test
# 9 test files, 108 tests, all passing (fast, no browser needed)
```

Coverage highlights:

- `tests/csv.test.ts`: RFC 4180 quotes, commas, escaped quotes, multi-line notes,
  BOM, CRLF/CR/LF, blank lines, short/extra cells, unknown columns, malformed
  quoting, duplicate/empty headers.
- `tests/domain-psl.test.ts`: offline PSL boundaries (`co.uk`, `com.cn`,
  `github.io`, wildcard `*.ck` / exception `!www.ck`, Kawasaki wildcard/exception,
  IDN punycode, IPs, public suffixes), URL normalization, multi-URL endpoints,
  host match scoring.
- `tests/totp.test.ts`: Base32 normalization, `otpauth://` parsing,
  SHA1/SHA256/SHA512 RFC 6238 Appendix B vectors (8 digits), 6-digit truncation,
  SHA256 + 8 digits + 60-second period, countdown boundary behavior, safe errors.
- `tests/providers.test.ts`: Apple/Proton fixture parsing, auto-detection,
  reordered/extra columns, raw Base32 vs URI TOTP, multi-URL splitting, per-row
  warnings without secret leakage, missing columns.
- `tests/crypto.test.ts`: Argon2id profile validation, deterministic key
  derivation, round-trip, wrong passphrase, tampered ciphertext/tag/IV/salt/
  truncation/version, fresh IV and salt, reseal, atomic passphrase change,
  serialized IndexedDB record plaintext-free checks, format validation.
- `tests/reconcile.test.ts`: Apple import, idempotent re-import, in-place
  password change, deletion propagation, Proton-over-Apple merge/conflict/
  duplicate folding, Apple re-import over merged/conflicting vault, multi-URL
  merge, cross-provider missing-TOTP conflict, domainless handling, within-batch
  duplicates/conflicts, blocked files, warnings, last-import summaries.
- `tests/search.test.ts`: search fields, passwords/TOTP secrets excluded,
  current-tab pinning, PSL boundary matching, no-URL behavior.
- `tests/session.test.ts`: auto-lock whitelist, session creation/touch/expiry,
  malformed stored session rejection.
- `tests/manifest.test.ts`: MV3 contract, minimal permissions, CSP, stable key →
  extension ID, icon assets.

The fixtures are synthetic (`example.com`, `example.org`, `example.co.uk`,
`example.net`, `alice.github.io`) and contain no real credentials. Never commit
real exports.

### Browser verification notes

The built `dist/` was loaded unpacked in **Helium 0.23.4.1 (Chromium 159) on
Fedora 45** and exercised with a local-only HTTP test page (no public sites, no
real credentials):

- Onboarding → vault creation (Argon2id default profile, ~0.33 s on the test
  machine) → Apple CSV auto-detect → preview → confirm → 5 items.
- IndexedDB record contained only the envelope fields and no plaintext needles
  (titles, hosts, passwords, TOTP secrets, notes, passphrase); `chrome.storage.local`
  had no vault data; `localStorage`/`sessionStorage` were empty;
  `chrome.storage.session` held only the session record.
- Lock → wrong passphrase authentication error → unlock; same Apple CSV re-import
  previewed 0 added / 0 updated / 0 deleted / 5 merged; Proton CSV previewed 2
  added / 3 updated / 1 merged / 1 conflict and retained both sides of the conflict.
- Real toolbar-action popup (CDP `Extensions.triggerAction` in Helium with
  `activeTab`): current-site `Example Mail` pinned, username/password filled via
  `chrome.scripting.executeScript` with `input` + `change` events and no submit;
  single OTP input and six single-character OTP boxes filled with the live TOTP;
  no-OTP page returned a clear error without touching unrelated fields; copy
  password worked; no external network requests were captured.
- Passphrase change (new salt/IV/key), browser restart (locked, encrypted record
  persisted, old passphrase rejected, new passphrase unlocked), snapshot deletion
  while keeping Proton-backed items, malformed/unknown CSV blocked with no vault
  change, and reset with mandatory acknowledgement were exercised.
- Background service worker cleared `chrome.storage.session` at the idle deadline
  while no popup was open; the next popup opened locked.

### Updating the offline PSL and icons

```bash
node scripts/update-psl.mjs
# Fetches https://publicsuffix.org/list/public_suffix_list.dat, converts rules to
# ASCII/punycode, sanitizes, and rewrites src/core/psl-data.ts.
```

Builds never access the network; only this optional refresh script does. PSL data
is subject to MPL 2.0 (see `THIRD_PARTY_NOTICES.md`). Icons are generated locally
by `scripts/generate-icons.mjs` without dependencies.

---

## Adding a provider

Providers are self-contained adapters registered in `src/core/providers/index.ts`.
The import pipeline, preview, reconciliation, UI detection and Provider list pick
up new adapters automatically.

1. Create `src/core/providers/<id>.ts` implementing `ImportProvider` from
   `types.ts`:

   ```ts
   export interface ImportProvider {
     id: string;
     displayName: string;
     version: string;          // bump when parsing semantics change
     description: string;      // engineering metadata; UI copy lives in providerDescription()
     fields: ProviderFieldMapping[];
     fixture: string;          // synthetic, versioned fixture path under fixtures/
     detect(headers: string[], sampleRows: string[][]): number; // 0..1 confidence
     parse(rows: CsvRecord[], context: ProviderContext): ProviderParseResult;
   }
   ```

   - Headers reach `detect` and `context.headers` trimmed and lowercase; rows are
     non-empty `CsvRecord` objects with `row` (1-based data row), `line` (physical
     CSV line), `cells` and `values` (normalized header → string, including extra
     unknown columns).
   - `detect` should return `0` for unrelated headers. Confidence ≥ `0.6`
     (`AUTO_DETECT_THRESHOLD`) auto-selects the top provider; ties or lower values
     require manual selection.
   - `parse` returns `{ items, warnings, errors, skipped }`. Each item is a
     `ParsedProviderItem` with `title, urls, username, password, totp?, notes?,
     vault?, source`. Set `source` to `{ provider: '<id>', batchId: context.batchId,
     row: row.row, importedAt: context.importedAt }`.
   - Use the helpers in `helpers.ts` (`findColumn`, `readColumn`, `fallbackTitle`,
     `optionalText`, `parseOtpAuthField` / `parseProtonTotpField`,
     `splitUrlList`, `invalidUrlWarnings`, `makeIssue`). Never include passwords,
     TOTP secrets, raw `otpauth://` URIs or raw row content in issue messages.
   - Reject incompatible headers with a single `missing_columns` error and
     `skipped: rows.length`; otherwise per-row issues should be non-fatal where
     possible (missing URL/TOTP still imports the row).
2. Add the provider to `PROVIDERS` in `src/core/providers/index.ts` and remove its
   entry from `PLANNED_PROVIDERS`. Add Chinese UI description in
   `providerDescription()` in `src/popup/main.ts`.
3. Add a synthetic fixture `fixtures/<id>-sample.csv` (no real data) and point
   `fixture` at it.
4. Add tests under `tests/` covering detection, parsing, warnings, unknown columns
   and fixture expectations. Add at least one import/reconcile test if the provider
   has special merge semantics.
5. Update the README provider section and, if the KDF/security contract changes,
   the relevant docs and tests.

The reserved roadmap entries (Chrome / Edge CSV, Firefox CSV, Bitwarden CSV,
KeePassXC CSV) already have IDs, display names and roadmap descriptions; no parser
or import path is implemented for them in this MVP.

---

## Known limitations and future extension points

- **Single-user, single-vault, one browser profile.** No sync, sharing, multi-user
  vaults, backup/export-to-CSV, or recovery codes. The only persistence is local
  IndexedDB + settings.
- **MVP import formats only.** Apple Passwords and Proton Pass are implemented.
  Chrome/Edge, Firefox, Bitwarden and KeePassXC are interface/roadmap placeholders.
  Files are read as UTF-8 text; UTF-16 CSV exports are not auto-detected. Strict
  RFC quoting (e.g. characters after a closing quote) is reported as errors.
- **No item editor or manual item creation.** Items change only through confirmed
  CSV imports (or clearing the vault). Notes/URLs/TOTP labels merged across
  providers keep the canonical content; if one provider later drops a shared item,
  metadata originally contributed by it (for example an extra URL or appended note)
  remains on the surviving item. Snapshot replacement is at provider membership
  level, not per-field provenance.
- **Autofill heuristics.** Only visible inputs in the top document are considered
  (no shadow DOM / cross-origin iframe traversal); username detection only looks
  at visible text-like inputs preceding the password field in the same page;
  password-first forms with username after the password fill only the password.
  TOTP filling supports single OTP inputs and simple 4–10 single-character box
  groups; multi-step/login-with-OTP-only pages and custom widgets are best effort.
  No inline autofill/content script and no auto-submit by design. Chrome-internal
  pages, PDF viewer and some browser UI cannot be filled. Clicking an action on a
  tab without `activeTab` (for example opening the popup URL manually) shows a
  clear error.
- **TOTP scope.** TOTP only (no HOTP, no Steam custom alphabet, no push approvals).
  Digits 6–8; period 1–3600 seconds. Malformed/non-TOTP entries are kept without
  TOTP plus a row warning.
- **Auto-lock precision.** Popup-open expiry is enforced every second; background
  expiry relies on the MV3 service worker keeping alive via a 20-second extension
  API call. If Chromium force-kills the worker anyway, the session is still
  rejected at every access once `expiresAt` passes and is cleared on the next
  event/open (see Threat boundaries).
- **Master passphrase policy.** Minimum 8 characters, no strength estimator beyond
  the length hint; Argon2id cost is fixed at profile v1. Forgetting the passphrase
  means data loss; reset is the only option.
- **Import limits.** Files over 20 MB are rejected; import history is capped at 20
  entries and stored issue details at 100 per import.
- **KDF/WASM CSP.** Argon2id needs `'wasm-unsafe-eval'`. Environments that forbid
  even that token would need the documented PBKDF2-SHA256 ≥600,000 fallback
  (versioned KDF parameters already exist for such an evolution).
- **CSV export/sync back to Apple Passwords.** Out of scope; Apple Passwords
  remains the source of truth via manual export + import.

---

## Privacy and licenses

Crypt makes no network requests and collects no data. Runtime dependencies:
`hash-wasm` (MIT). Offline PSL data is subject to MPL 2.0. See
`THIRD_PARTY_NOTICES.md`.
