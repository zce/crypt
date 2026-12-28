# Crypt

**Crypt** is a local-only password and TOTP autofill companion for
[Helium](https://helium.computer/) (Chromium, Manifest V3). It stores a
personal vault locally in the browser, imports from Crypt backups, Apple
Passwords CSV and Chrome / Edge password CSV, and silently fills login and
verification-code forms on web pages.

There is no server, native host, Apple ID login, telemetry, analytics, remote
font/script/WASM, or any other network request at runtime. The extension UI is
bilingual Simplified Chinese / English, switches live from the sidebar language
selector (Browser default / 中文 / English), remembers the manual choice locally,
and otherwise follows the browser UI language. Source code, tests, docs and
commit messages are in English.

## What is in 0.3.1

- **Safer autofill field roles.** Autofill rules now separate lexical evidence, exclusive field-role decisions and validated fill planning: explicit OTP fields never receive usernames, arbitrary `data-*`/class metadata is ignored, and conflicting field evidence is skipped instead of guessed. This fixes verification-code fields (such as React Aria `autocomplete="one-time-code"` inputs carrying login metadata) that previously received the account username.
- **Full-page management panel only.** Clicking the toolbar icon opens
  `panel.html` in a complete browser tab. The compact, adaptive layout is
  designed for hundreds of accounts: 224 px sidebar (derived sites, tags), ~36 px
  account rows, grouped list, search, inline editor drawer, live TOTP preview,
  copy code, local TOTP QR dialog, and clipboard/file QR import. Every panel
  surface (list, editor, dialogs, import preview, validation/toasts, empty states,
  provider names/descriptions, tooltips) plus manifest metadata and datalist
  fallback labels is localized in Simplified Chinese and English.
- **Codes view.** A single flat `验证码 / Codes` sidebar item sits beside
  `所有账号` / `All accounts` and shows the live TOTP count. Clicking it opens
  one simple panel with a compact card grid of every account that has TOTP:
  title, username and large formatted code; clicking anywhere on the card copies
  it (no separate copy icon) and the small edit pencil opens the account editor.
  An issuer pill is
  shown only when the title does not already identify the service (for example
  `Payrent` + `Google` or `Aws` + `Amazon Web Services`), so redundant
  `github.com` + `GitHub` badges stay hidden while issuer remains searchable. When every visible code shares the same
  period (for example all 30-second accounts), the toolbar shows one shared
  countdown ring/timer and cards omit repeated per-card bars; mixed periods fall
  back to per-card countdowns so each code stays accurate. Clicking a card copies
  a freshly generated code and shows copied feedback; the edit pencil opens the
  account editor while keeping the Codes panel underneath. The existing search
  filters codes by title, username, issuer, site, notes or tags. Successful
  copies increment a local per-account usage counter but do not jump cards
  around while the panel is open; the order is snapshotted when Codes opens and
  the latest usage ordering is applied the next time Codes is opened or the
  panel is reloaded. Default `常用 / Frequent` ordering is copy count (highest
  first), then most recent copy, then title/issuer/username; the compact toolbar
  sort selector also offers `名称 / Name` (alphabetical) and remembers that
  choice locally. Usage lives only in local IndexedDB (`codeUsage`) and the sort
  preference in `codeSort`; neither is exported or sent anywhere, and usage is
  cleared with the vault. There are no preset groups, filter bars, schema
  changes or extra permissions.
- **Three providers:**
  - **Crypt 备份** — lossless `crypt-backup` v1 JSON envelope (export and import;
    also accepts raw Vault v3 JSON).
  - **Apple Passwords** — `Title,URL,Username,Password,Notes,OTPAUTH` (import and
    export; tags omitted on export). Multi-URL accounts are exported as one row
    per URL with Title/Username/Password/Notes/OTPAUTH repeated (no Notes rewrite);
    accounts without URLs still emit one empty-URL row.
  - **Chrome / Edge** — `name,url,username,password,note` (import and export;
    Chrome exports cannot carry TOTP, so TOTP is omitted on export and preserved on
    update when importing; multi-URL accounts export the first URL and append
    extras under `Other URLs:` in the note).
  - **Proton Pass is intentionally dropped** (removed from providers; can be
    revisited later).
- **Import planner with preview.** Auto-detects or lets you pick the format,
  parses locally, shows 新增 / 更新 / 未变化 / 跳过 counts, titles and warnings,
  and writes only after confirmation. Dedupe identity is derived primary site +
  lowercased username; within that group the planner picks an account by exact
  content, same title, same TOTP secret, same non-empty password, or a single
  remaining candidate when either title is auto-generated from host/username.
  Matching rows update in place (id, extra URLs, and tags/TOTP the format cannot
  express are preserved); human-titled accounts with different credentials at the
  same site/username stay separate. URLs are canonicalized to their origin
  (path/query/fragment stripped, deduped) on import and validation, so `/login`
  and `/account` on the same host never create duplicates.
- **Minimal in-page autofill, native browser UI.** Strict host matching from
  saved URLs:
  - one matching account → silent fill (username, password, fresh TOTP) with
    **zero injected elements** and no submit;
  - two or more matching accounts → **one hidden native `<datalist>`** attached
    to the login field; Chrome renders its own autofill-style suggestion list.
    There is no custom chooser panel, Shadow DOM or floating button. Selecting a
    suggestion fills that account's username, password and fresh TOTP; choosing
    another switches them. The choice is remembered for the frame's later
    multi-step inputs. Password-only steps without a username input attach the
    datalist directly to a text password field (and use a hidden/off-screen
    prefilled identifier, if present, to auto-select the matching account).
- **Only one API permission: `clipboardRead`.** Used exclusively by the panel's
  explicit `读取剪贴板` action in the TOTP editor to read a copied QR image or
  `otpauth://` link. Nothing reads the clipboard automatically. Manifest V3's
  default strict CSP is kept and the production panel/autofill bundle has no
  runtime network code; the panel bundles the Apache-2.0 `jsQR` decoder locally
  for offline QR-image recognition. The language preference needs no extra
  permission: it is stored in the existing IndexedDB database under a separate
  `preferences` record and shared with the background/content script.

## Install in Helium (Fedora)

Requirements: Node.js 20+ and npm (tested with Node 26), Helium Chromium 120+
(tested on **Helium 0.23.4.1 / Chromium 159**, Fedora 45).

```bash
npm install
npm run build        # typecheck + Vite build into dist/
npm run extension-id # prints the stable extension id from manifest "key"
```

1. Open `helium://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select this repository's `dist/` directory.
3. Optional: pin **Crypt** to the toolbar; clicking it opens the management panel.

Tagged releases are built and packaged by GitHub Actions
(`.github/workflows/release.yml`): pushing `vX.Y.Z` runs tests/build, creates a
store-ready `crypt-vX.Y.Z.zip` (manifest `key` stripped) + SHA-256 checksum,
attaches them to the GitHub Release, and can optionally upload and submit the
same ZIP to the Chrome Web Store via API v2. See [`docs/RELEASING.md`](docs/RELEASING.md) for release steps and Chrome
Web Store credential setup.

`dist/` is self-contained. After code changes run `npm run build` and press
**Reload** on the Crypt card in `helium://extensions`; reload open tabs so their
content scripts pick up the new version.

### Stable extension ID and `manifest.json` `key`

`dist/manifest.json` embeds a fixed public `key`; Chromium derives the extension
ID from SHA-256 of its DER form:

```text
ndfflbnaomjameeonkhljaebcflhpbhg
```

**Do not remove or change `key` in `public/manifest.json` for local unpacked
development.** IndexedDB is isolated per extension origin; changing the ID makes
the existing local vault (`crypt-local`) unreachable and looks like a fresh
install. Only the public key is committed.

Release ZIPs built by `scripts/package-release.mjs` intentionally strip `key`
from their packaged `manifest.json`: Chrome Web Store rejects uploads whose
manifest contains `key` and assigns its own store item ID on the first manual
upload. To make local unpacked builds use the store ID later, copy the public
key from the store item's Package tab into `public/manifest.json` `key` and
rebuild (export a Crypt backup first, because the origin/ID changes). The store
publishing workflow reads the store-assigned item ID from the `CWS_EXTENSION_ID`
repository variable, not from the local manifest key.

### Upgrading from 0.2.x

- IndexedDB database `crypt-local` (store `vault`, key `data`) is reused. A
  legacy 0.2.x flat payload (`schemaVersion: 1, items: [...]`) is migrated once
  on first read into schema v3 accounts and written back; `hosts`, provenance
  and import history are dropped by design.
- The old encrypted 0.1 database (`crypt`) remains unread.
- The extension now declares `clipboardRead`; reload the extension in
  `helium://extensions` after building so the permission takes effect.
- Stored URLs are canonicalized to origins when read (path/query/fragment removed,
  duplicates collapsed) and persisted back on the first normalized read.
- Proton CSV import is removed in 0.3.0.

## Using Crypt

### Management panel (`panel.html`)

- **Language:** the sidebar footer has a compact `语言 / Language` segmented
  switch (`自动` / `Auto`, `中文`, `EN`; full labels in tooltips/aria) above a
  local-plaintext status card and a full-width `清空保险库` / `Clear vault`
  action. The default `auto` setting resolves from
  `chrome.i18n.getUILanguage()` (falling back to `navigator.languages`), mapping
  `zh-*` to Simplified Chinese and everything else to English. Switching applies immediately without reloading, preserves the
  open editor draft/dirty state, list/sidebar/editor scroll, search and
  selection; the preference is persisted in IndexedDB
  (`vault` store → key `preferences` → `{ locale: 'auto' | 'zh' | 'en' }`) and
  survives clear-vault. Manifest description/action title use `_locales`
  (browser UI language); multi-match autofill datalist fallback labels follow the
  resolved preference returned by the worker.
- **Sidebar:** `所有账号` / `All accounts` and `验证码` / `Codes` are flat
  top-level items with live counts; below them are derived site groups
  (registrable domain of the first parseable URL; ungrouped accounts last, shown
  as `无站点` / `No site`) and tags with counts. Search covers title, username,
  URLs/hosts, notes and tags; passwords are never searchable or rendered in the
  list.
- **Scrolling and batch operations:** the list and sidebar nav preserve their scroll positions across in-panel re-renders (delete/edit/import/sidebar filter clicks) and across a full page reload (stored per tab in `sessionStorage`); changing filter/search resets scroll to top. Every row has a selection checkbox, and the toolbar offers `全选` for the current filtered/searched list. Selecting any row shows a contextual bar (`已选 N 个账号` / `取消选择` / `批量删除`); batch delete confirms with the exact count, removes the selected accounts from IndexedDB, clears selection and keeps the scroll position. Clicking a checkbox never opens the editor.
- **Clear vault (double confirmation):** the sidebar footer has a `清空保险库` button (disabled when empty). It asks twice (summary with account count, then a final irreversible-action confirmation), clears IndexedDB and returns the panel to the empty state; useful for debugging/resetting.
- **Codes view:** click `验证码 / Codes` in the sidebar to open one simple
  live-code panel. Each card shows title, username and large split digits; an
  issuer pill appears only when it adds information beyond the title. If all visible codes use the same TOTP period (22/22 in the
  current vault are 30 seconds), a single shared countdown ring/seconds appears
  in the toolbar and cards stay clean; if periods are mixed, each card shows its
  own progress bar and seconds instead. Click the card to copy a fresh code (this
  increments its local usage count without reordering the current session; the
  new order applies next time Codes is opened or the panel reloads). The
  `排序 / Sort` segmented control chooses `常用 / Frequent` or `名称 / Name`;
  click the edit pencil to open the account editor without leaving the Codes panel.
  The normal search box filters codes by title, username, issuer, site,
  notes or tags. Empty states cover no TOTP accounts in the vault and no search
  matches. Codes view hides row checkboxes, select-all and bulk delete.
- **Editor drawer:** create, edit and delete accounts: title, username, password
  (masked by default with reveal toggle), ordered URLs with live derived
  site/host preview (switch the URL section between per-row inputs and a
  one-URL-per-line textarea via `多行编辑` / `逐条编辑`; multi-line edits and
  pasted URL lists update the preview live and switching back preserves the
  lines), optional TOTP (secret, algorithm, digits, period, issuer, account
  label), comma-separated tags, notes. Unsaved edits prompt before
  discarding. Saves go directly to IndexedDB; errors are shown inline. Clicking
  an account row opens the editor directly; the row keeps only the direct delete
  icon button (plus the TOTP pill), and delete asks for confirmation without
  opening the editor.
- **TOTP helpers:** the editor previews the current code from valid draft TOTP
  settings with a countdown/progress bar and a copy button. `二维码` renders
  `otpauth://totp/...` as a local SVG QR in a dialog (secret warning included).
  The Secret field accepts raw Base32, pasted `otpauth://totp/...` links, and
  QR images via `读取剪贴板` (uses `clipboard.read()`, falling back to
  `readText()`), Ctrl+V pasting a copied image/screenshot, or `从二维码图片导入`.
  QR images are decoded locally with bundled jsQR; unusable input shows an inline
  error and leaves the draft unchanged. Raw clipboard text needs an `otpauth://`
  link or at least 16 Base32 characters.
- **导入:** opens the local import dialog. Pick a Crypt 备份, Apple Passwords or
  Chrome / Edge file (max 20 MB); auto-detection runs (manual provider override
  available).
  Review counts, titles and issues, then confirm to write the validated next
  vault in one IndexedDB replacement. Files with errors, empty files or no-op
  re-imports cannot be committed.
- **导出:** menu offers **Crypt 备份**, **Apple Passwords** and **Chrome / Edge**.
  All exported files are plaintext. Apple Passwords export splits each multi-URL
  account into one row per URL (Title/Username/Password/Notes/OTPAUTH repeated; no
  `Other URLs:` note rewrite; zero-URL accounts emit one empty-URL row; tags
  omitted). Chrome / Edge export writes the first URL and appends extras under
  `Other URLs:` in the note, with no TOTP column. Whether Apple merges or
  duplicates split rows on import depends on Apple's importer. Use Crypt 备份 for
  lossless backups.
- **Import merge rules:** see `src/core/import/planner.ts` and
  [`docs/DESIGN.md`](docs/DESIGN.md). In short: same derived site + username +
  title updates in place; identical rows count as 未变化; different titles at
  the same site/username stay separate accounts; new Crypt backup accounts keep
  their ids unless colliding, otherwise a fresh id is generated.

### Silent autofill and native suggestions

The content script runs at `document_idle` on `http://*/*` and `https://*/*` in
all frames and asks the service worker for accounts whose saved URL hosts cover
the frame URL host.

**Host scope (from `urls[]` only):** a saved host covers itself and its
subdomains (`example.com` covers `login.example.com`); `mail.example.com` does
not cover `example.com` or `forum.example.com`. IP literals match exactly,
`localhost` matches `*.localhost`, public suffixes (`co.uk`, `github.io`) are
never usable scopes, and URL-less/unparseable accounts never match. Every URL on
an account participates; grouping in the panel uses only the first URL's
registrable domain.

**Single matching account → silent fill:** zero injected elements. Fills the
username/password fields on login forms, username-only first steps, password-only
steps, and fresh TOTP codes in single or 4–10 segmented OTP inputs (single or
multi-step, late SPA forms, cross-origin iframes). **Field detection rules** live
in pure layers (`src/core/autofill/{hints,classification,plan}.ts`; see
[`docs/AUTOFILL.md`](docs/AUTOFILL.md)): lexical evidence is read only from
`autocomplete` (parsed as tokens), `inputmode`, `name`, `id`, `placeholder`,
`aria-label`, `aria-labelledby`, associated `<label>` text and `title`;
arbitrary `data-*`/class metadata is deliberately ignored. Every field gets one
exclusive role (`username`, `password`, `otp-single`, `otp-segment`,
`none` or `ambiguous`); explicit `autocomplete` tokens win, strong OTP terms
beat username words (`Email verification code`, `Login code`), weak
verification words leave username fields intact, recognized OTP fields with
unsupported structure never fall back to username, and contradictions stay
unfilled. Ranking runs only within a role (email type, username/email
autocomplete, email inputmode, username/phone hints, same-form/proximity
bonuses), and a validated disjoint `FillPlan` rejects collisions before any
write. Noisy hints/forms (search, coupon, newsletter, signup, forgot/reset, etc.)
are skipped, and pages with 2+ visible password fields are left alone. Never
overwrites non-empty fields, never submits forms, never logs credentials, and
skips signup/search/newsletter/noisy forms and pages with two or more visible
password fields.

**Multiple matching accounts → native `<datalist>`:** the content script adds
one hidden `<datalist>` element (no visible UI) and binds it to the login
username input (or a single OTP input on OTP-only pages) via the standard `list`
attribute. The browser renders its own suggestion dropdown for the account
titles. Nothing is auto-filled while the username field is empty; choosing a
suggestion fills that account's username, password and fresh TOTP. Suggestions
use a zero-width marker internally so page scripts only receive clean
username/code input events. If the username field already contains a saved
account's username (or the user types one), the matching account's
password/TOTP is filled non-destructively. A datalist selection persists for the
frame's later steps (email → password → OTP); switching to an account without
TOTP clears OTP fields Crypt filled itself. No custom chooser panel, Shadow DOM
host, badge or floating button exists.

## Data model and storage

Defined in `src/core/schema.ts` (JSON Schema: `schema/vault.schema.json`,
`$id urn:crypt:vault-schema:3`):

```ts
interface Vault {
  schemaVersion: 3;
  accounts: Account[];
}

interface Account {
  id: string;
  title: string;
  username: string;      // single login identifier; may be "" (TOTP-only)
  password: string;      // may be ""
  totp?: {
    secret: string;      // normalized uppercase Base32, no spaces/padding
    algorithm: 'SHA1' | 'SHA256' | 'SHA512';
    digits: number;      // 6..8
    period: number;      // 1..3600 seconds
    issuer?: string;
    account?: string;
  };
  urls: string[];        // canonical origins (scheme+host+port), primary first; sole source of host scope + grouping
  notes?: string;
  tags?: string[];
}
```

Stored plainly in IndexedDB `crypt-local` → store `vault` → key `data`.
The same store keeps UI preferences under key `preferences` (`{ locale }`),
Codes sort preference under key `codeSort`, and local Codes copy statistics
under key `codeUsage` (never exported); clear-vault deletes the vault `data`
and `codeUsage` records while preserving language and sort preferences.
Validation rejects unknown fields, duplicate ids/tags, normalizes TOTP and
canonicalizes URLs to origins (`https://example.com/login` → `https://example.com`,
userinfo/path/query/fragment dropped, non-default ports kept); path-only URL
duplicates collapse in first-seen order and unparseable URLs stay trimmed as
reference only.
Derived host scope and site grouping live in `src/core/schema.ts`
(`accountHosts`, `hostCovers`, `accountCoversHost`, `primarySiteKey`,
`groupAccountsBySite`) using the offline Public Suffix List.

## Providers

| Provider id | Format | Import | Export | Notes |
| --- | --- | --- | --- | --- |
| `crypt` | `crypt-backup` v1 JSON (`format`, `formatVersion`, `exportedAt`, `vault`) or raw Vault v3 JSON | yes | yes | Lossless: multi-URL, TOTP, notes, tags, ids (raw Vault v3 accepted on import). |
| `apple` | Apple Passwords: `Title,URL,Username,Password,Notes,OTPAUTH` | yes | yes | Single URL column: export emits one row per URL with Title/Username/Password/Notes/OTPAUTH repeated and no `Other URLs:` rewrite; TOTP via `otpauth://totp/...`; tags omitted on export. |
| `chrome` | Chrome / Edge: `name,url,username,password,note` | yes | yes | No TOTP column: export omits TOTP; import update preserves existing TOTP and tags; first URL exported with extra URLs appended under `Other URLs:` in note. |

Providers are registered in `src/core/providers/index.ts`. Each implements
`detect(input)`, `parse(input)` and `serialize(vault)`; issue messages never
include passwords or TOTP secrets. Auto-detect picks the highest confidence
≥ 0.6; otherwise the import dialog asks for manual selection. Proton Pass is no
longer registered. CSV parsing is RFC 4180 (UTF-8, BOM, CRLF/LF, quoted commas,
escaped quotes, multi-line fields; malformed quoting blocks import).

## Security model and permissions

- **Plaintext storage:** passwords, TOTP secrets, notes, tags and URLs are stored
  as ordinary objects in IndexedDB and exported files are plaintext. Anyone with
  access to the browser profile, disk or backups can read them. There is no
  master passphrase, encryption, auto-lock or session machinery.
- **No network:** no `fetch`/XHR/WebSocket/`sendBeacon`/remote assets in the
  extension bundle; no telemetry. Offline PSL data and the bundled offline jsQR
  decoder (Apache-2.0) are local. Default strict MV3 CSP is kept.
- **Permissions:** `permissions: ["clipboardRead"]` only, used by the explicit
  `读取剪贴板` button in the panel; no `storage`, `activeTab`, `scripting`,
  `tabs` or `host_permissions`. Content script access on `http/https` (all
  frames) is required for autofill; Helium shows the standard content-script
  warning.
- **Messaging:** content scripts send `CRYPT_GET_MATCHES` / `CRYPT_GET_OTP`; the
  worker validates `sender.id` and `sender.tab`, matches against
  `sender.url`, returns only matched account credentials per frame plus the
  resolved UI locale, and computes TOTP codes on demand without sending TOTP
  secrets to the page. Page scripts cannot call extension messaging from the
  isolated world.
- **No auto-submit, no logging, no password/TOTP rendering in lists or native
  suggestions.**

## Known limitations and future extension points

- Plaintext vault/export files are intentional; disk/profile security is the
  protection boundary.
- Autofill is heuristic: inputs inside Shadow DOM (open or closed),
  `contenteditable` fields and exotic custom widgets/CAPTCHAs are not detected;
  pages with 2+ visible password fields are skipped. Multiple accounts on a
  password-only step without a username field rely on a previously selected
  account (selection persists per frame), since the native datalist needs a
  supported text/email/OTP input. Native datalist popup appearance is controlled
  by the browser.
- Import merge key (site + username + title) is heuristic; same site/username
  with different titles stay separate, and a renamed title imports as a new
  account. CSV exports are lossy for tags/TOTP (Chrome) and multi-URL structure;
  the Apple export repeats fields per URL and may create separate entries or
  duplicates in Apple Passwords depending on its importer.
- Legacy migration drops 0.2.x provenance/import history by schema design; old
  encrypted 0.1 data is not migrated.
- TOTP: SHA1/SHA256/SHA512, 6–8 digits, 1–3600 s; no HOTP/Steam custom alphabet.
  Chrome/Edge password CSV cannot express TOTP.
- FillPolicy (per-site choice rules beyond host scope), Firefox/Bitwarden/KeePass
  providers and CXF/CXP interchange remain future work.

## Development

```bash
npm install
npm run dev         # vite build --watch --mode development (writes dist/)
npm run build       # typecheck + production build into dist/
npm test            # vitest run
npm run typecheck   # tsc --noEmit
npm run release:package  # validate release metadata + zip dist/ into release/
npm run release:cws      # upload/publish via Chrome Web Store API v2 (CI or local)
npm run extension-id
node scripts/update-psl.mjs       # refresh offline PSL (network needed)
node scripts/generate-icons.mjs   # regenerate public/icons/*.png
```

### Project layout

```text
crypt/
├── fixtures/                    # synthetic Apple/Chrome CSVs + vault.example.json
├── schema/vault.schema.json     # Vault v3 JSON Schema
├── docs/DESIGN.md               # storage/import/autofill design rationale
├── docs/AUTOFILL.md             # autofill rule layers, invariants, add/remove rule workflow
├── docs/RELEASING.md            # tag releases + optional Chrome Web Store publishing
├── docs/PRIVACY.md              # store privacy policy
├── store/listing.md             # Chrome Web Store copy, permissions, screenshots index
├── store/screenshots/           # 1280x800 synthetic-data listing screenshots (zh/en)
├── store/promo/                 # 440x280 small + 1400x560 marquee promo tiles
├── .github/workflows/           # ci.yml (main/PR) + release.yml (tag v*)
├── public/manifest.json         # MV3, clipboardRead, toolbar action, content script, key
├── public/_locales/             # en + zh_CN manifest messages
├── panel.html                   # full-page management panel entry
├── scripts/                     # extension-id, package-release, publish-cws, PSL refresh, icon generator
├── src/
│   ├── background.ts            # toolbar → panel; credential/TOTP replies from v3 vault
│   ├── content/autofill.ts      # DOM adapter: snapshots, observers, datalist, writes
│   ├── core/
│   │   ├── i18n.ts              # zh/en dictionaries, browser-language resolution, t()
│   │   ├── codes.ts             # live-code count, search matching and sorting
│   │   ├── schema.ts            # Vault v3 types, validation, derived scope/grouping
│   │   ├── model.ts             # TOTP types shared with totp.ts
│   │   ├── csv.ts, totp.ts      # RFC 4180 CSV, Base32/otpauth/TOTP + toOtpAuthUri
│   │   ├── domain.ts, psl.ts, psl-data.ts
│   │   ├── autofill/match.ts    # strict host-scope matching + ordering
│   │   ├── autofill/hints.ts    # pure lexical field evidence (no DOM)
│   │   ├── autofill/classification.ts # exclusive field roles + segmented groups
│   │   ├── autofill/plan.ts     # role ranking + disjoint FillPlan validation
│   │   ├── storage/idb.ts, legacy.ts  # IndexedDB v3 + 0.2.x migration
│   │   ├── providers/           # crypt, apple, chrome, shared, registry
│   │   └── import/planner.ts    # preview + merge plan
│   └── panel/                   # main.ts, icons.ts, qr.ts, qr-decode.ts, styles.css
├── tests/                       # Vitest unit tests
├── THIRD_PARTY_NOTICES.md       # PSL MPL-2.0 + jsQR Apache-2.0
├── package.json, tsconfig.json, vite.config.ts, vitest.config.ts
└── dist/                        # generated by npm run build (untracked)
```

### Tests

```bash
npm test
# 15 test files, 165 tests, all passing (no browser required)
```

- `tests/providers.test.ts`: registry/detection; Apple, Chrome and Crypt
  import/export, warnings/errors without secret leakage, RFC 4180 output,
  round-trips and invalid backup rejection.
- `tests/import-planner.test.ts`: add/update/unchanged/skip planning, site+username
  dedupe across differing titles/generic browser titles, id/tag/TOTP preservation,
  batch duplicates, Crypt restore and no-op blocking.
- `tests/storage-schema.test.ts`: JSON Schema/Ajv agreement, v3 validation,
  normalization (including origin-only URL canonicalization/dedupe), derived host
  scope and grouping.
- `tests/storage-v3.test.ts`: legacy 0.2.x payload migration.
- `tests/autofill.test.ts`: strict host-scope matching, PSL/IP/localhost
  boundaries, multi-URL coverage and ordering.
- `tests/autofill-hints.test.ts`: text normalization, autocomplete
  token parsing, strong/weak OTP vocabulary, username/password/noisy hints
  (including no metadata concatenation).
- `tests/autofill-classification.test.ts`: exclusive field role decisions,
  precedence and conflict (`ambiguous`) handling, OTP/username unsupported
  fallback guard, segmented OTP group acceptance/rejection.
- `tests/autofill-plan.test.ts`: role-restricted ranking, form scope,
  contextual username fallback, hidden identifiers, datalist anchor selection
  and disjoint `FillPlan` validation.
- `tests/manager-qr.test.ts`: offline QR encoder + jsQR image decoding
  (versions up to 40, UTF-8, capacity limit, otpauth round-trip, inverted/blank
  pixels).
- `tests/codes.test.ts`: live-code counting, TOTP-only selection, search
  matching, usage-based ordering (copy count → recency → title/issuer/username),
  explicit `name` sort, immutable usage increments, issuer-badge redundancy
  checks (title conveys service).
- `tests/i18n.test.ts`: browser-language resolution (zh-*/en), runtime
  dictionary switching, interpolation/plurals, localized provider/export names,
  parser/planner diagnostics and dynamic TOTP error messages.
- `tests/csv.test.ts`, `tests/domain-psl.test.ts`, `tests/totp.test.ts`,
  `tests/manifest.test.ts`: parser, PSL/domain, TOTP vectors, MV3 contract
  (only `clipboardRead`, full-page action, default CSP, stable key, manifest/package
  version sync) and `_locales` manifest messages.

Fixtures are synthetic with no real credentials; never commit real exports.

### Browser verification notes

Built `dist/` was loaded unpacked in **Helium 0.23.4.1 (Chromium 159) on Fedora
45**:

- **Production panel flow — 58 browser checks passed:** browser default en-US
  starts in English and auto resolves from the browser locale; English initial
  copy (sidebar, header, search, empty-state Import / New account, language
  selector with Browser default selected), localized manifest description/action
  title, manual switch to Chinese re-rendering the whole panel live, preference
  persisted in `preferences` and surviving reload, `auto` returning to English,
  switching to English mid-edit preserving the unsaved draft/dirty state/URL
  mode, English editor sections/tooltips, English export menu and import dialog
  provider options, plus the full existing panel flow:
  empty production state with 导入 + 新增账号 quick actions (empty-state 导入
  opens the import dialog; no prototype reset), Apple Passwords import preview →
  5 accounts persisted as v3 in IndexedDB and grouped by derived site (imported
  URLs canonicalized to origins), reload persistence, edit (multi-line URL toggle
  with existing URL loaded, live derived host preview for multi-line edits,
  switching back to per-row inputs preserving lines, tag/note/password reveal)
  saved to IndexedDB, Chrome / Edge merge (3 updated; TOTP, tags and extra URLs
  preserved), exports for Crypt 备份 / Apple Passwords / Chrome / Edge (filenames,
  split Apple rows: 6 rows for 5 accounts with two Example Forum rows, repeated
  fields, TOTP URIs and no Other URLs note; Chrome note extras), modified Crypt
  backup import (1 added, 5 unchanged, id/tags preserved), no-op re-import
  blocked, unknown CSV/manual provider errors, legacy v1 IndexedDB payload
  migrated to v3, row-level delete buttons open the confirmation dialog directly
  (cancel keeps data; confirm removes account/UI without opening the editor),
  editor delete still works, clear-vault double confirmation (cancel on
  first/second dialog keeps data; confirming both clears the vault record,
  resets UI to empty state, preserves language preference and disables the clear
  button), zero page errors and zero external requests.
- **Codes view — 26 browser checks passed:** seeded synthetic vault (5 TOTP
  accounts across SHA1/6/30, SHA256/8/60 and SHA512/7/45 plus one no-code
  account): sidebar shows exactly two flat top-level items (`All accounts 6`,
  `Codes 5`) with no Codes heading, preset buttons or filter bar; mixed periods
  open one simple card grid with per-card countdown bars/seconds and no bulk
  controls; displayed codes match independent TOTP calculations; card click
  copies a fresh code with copied state/toast and no separate copy icon,
  increments local `codeUsage` but
  keeps the current order stable (no jump); leaving and reopening Codes applies
  the latest frequency ordering, which also survives reload; compact Sort
  selector switches between Frequent and Name immediately, remembers Name across
  reload, and switching back to Frequent restores usage ordering; edit pencil
  opens the editor while preserving Codes underneath; search filters by
  title/tag, shows `Showing 1 / 5 codes`, and no-match state offers Clear search;
  Chinese switch localizes flat Codes nav, panel and sort control; All accounts
  restores list/selection controls and hides the sort control; a uniform
  30-second vault shows one shared toolbar countdown ring/timer and omits all
  per-card bars, with the shared timer ticking live; zero-code vault shows Codes
  0 and a No codes yet empty state; zero page errors and zero external requests.
- **Scroll and batch flow — 16 browser checks passed:** with 40 seeded accounts in a
  short viewport, row columns align with the new checkbox column; deleting a row
  keeps `scrollTop` (620 → 620); a full page reload restores the saved scroll
  (510 → 510); sidebar nav is scrollable with many sites, clicking a sidebar item
  preserves its scroll (300 → 300) with the active item still visible, and a full
  reload restores sidebar scroll (260 → 260); row checkboxes select without opening the editor and show the bulk
  bar with indeterminate select-all; batch delete confirmation reports the exact
  count, cancel preserves vault/selection/scroll, confirm removes only the
  selected accounts, clears selection and hides the bar (keeping scroll at 400);
  select-all selects all visible rows; `取消选择` clears; changing search clears
  selection and resets scroll to top; zero page exceptions.
- **Autofill heuristic flow — 9 browser checks passed:** username inputs found via
  `<label for>` text with random ids/no name/placeholder, username placed after the
  password input in DOM order, phone-number username (`type=tel` + 手机号),
  `aria-labelledby` + `inputmode=email`, plus Google-style password-only steps:
  an exact `type=text name=Passwd aria-label=输入您的密码` input with multiple
  matches gets one native datalist attached and fills the chosen account's
  password; a hidden prefilled `identifier` auto-selects the matching password;
  single-match text and real `type=password` variants fill silently with zero
  injected elements.
- **Autofill flow — 13 browser checks passed** with local test hosts mapped to
  127.0.0.1: single match fills username/password/TOTP with zero injected
  elements and no submit; multi-match page leaves fields empty with one hidden
  native `<datalist>` and no custom chooser; choosing suggestions fills/switches
  username/password/6- and 8-digit TOTP; multi-step email→password→OTP works
  from one selection and clears OTP when switching to a non-TOTP account;
  localhost single match fills silently; unmatched host gets no fill and no
  injected elements.
- **Autofill localization — 2 browser checks passed:** with duplicate-title,
  username-less accounts on a multi-match page, native datalist labels show
  `No username` under browser-default English and `无用户名` after writing the
  manual `{ locale: 'zh' }` preference to IndexedDB, verifying worker → content
  script locale propagation without extra permissions.

### Updating offline PSL and icons

```bash
node scripts/update-psl.mjs
# Fetches https://publicsuffix.org/list/public_suffix_list.dat, converts rules to
# ASCII/punycode and rewrites src/core/psl-data.ts.
```

```bash
node scripts/generate-icons.mjs   # regenerate public/icons/*.png
```

Builds never use the network; only the optional PSL refresh uses it. PSL data is
subject to MPL 2.0 and jsQR to Apache-2.0 (see `THIRD_PARTY_NOTICES.md`).

## Privacy and licenses

Crypt makes no network requests and collects no data. The only API permission
declared is `clipboardRead` for the explicit `读取剪贴板` panel action. The panel
bundles jsQR (Apache-2.0) locally for offline QR-image recognition; offline PSL
data in `src/core/psl-data.ts` is subject to MPL 2.0. See
`THIRD_PARTY_NOTICES.md`.
