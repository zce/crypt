# Crypt design notes

Status: **implemented in production (0.3.1)**. This document records the
storage, provider/import and autofill decisions from the schema v3 and
management-panel prototypes.

## 1. Industry-practice storage decisions

- **Credential items are primary storage records** (Bitwarden, 1Password,
  KeePass, Apple Passwords, Chrome, FIDO CXF). A "Site" is an index over items,
  not an owning entity.
- **One login identifier.** `username` is the single login identifier; a
  separate `email` field is not a standard credential field. Importers fall
  back to it only when `username` is empty.
- **URLs are the item's scope.** Multiple URLs per item are supported; hostnames
  are derived for matching, not stored separately.
- **Multiple URLs/domains stay on one item**; autofill considers all URLs.
- **URL-less items are valid** and simply never match a website.
- **Tags/folders, not vaults as a core field.** Optional `tags[]` covers
  organization.
- **Interchange formats are adapters**, not the internal store: FIDO CXF/CXP,
  KDBX and vendor CSV/JSON live at the import/export boundary.

| # | Question | Decision |
| --- | --- | --- |
| 1 | Multi-host account grouping | One account; derived group uses the registrable domain of `urls[0]` only; all URLs still grant host scope. |
| 2 | Separate `email` field? | Single `username` only. |
| 3 | Store both `urls` and `hosts`? | `urls[]` only; hosts are derived on read. |
| 4 | URL-less accounts | Kept, grouped under 无站点, never matched. |
| 5 | Tags or dedicated vault field? | Optional `tags[]` only. |
| 6 | CXF alignment | Independent minimal model + future CXF/CXP adapter. |

## 2. Schema v3

```ts
interface Vault { schemaVersion: 3; accounts: Account[] }
interface Account {
  id: string; title: string; username: string; password: string;
  totp?: { secret: string; algorithm: 'SHA1'|'SHA256'|'SHA512'; digits: number; period: number; issuer?: string; account?: string };
  urls: string[]; notes?: string; tags?: string[]; // urls are canonical origins (scheme+host+port)
}
```

Validation rejects unknown properties, enforces unique ids/URLs/tags and
normalizes TOTP. No stored email, hosts, siteId, FillPolicy, provenance or
conflict fields. Storage is plaintext in IndexedDB `crypt-local`; a legacy
0.2.x payload (`schemaVersion: 1, items`) is migrated once on read. The same
`vault` object store holds a small `preferences` record (`{ locale }` for the
UI language) so the background worker can read it without adding the `storage`
permission, a local `codeUsage` record for Codes copy statistics, and a
`codeSort` (`frequent` | `name`) preference; clear-vault deletes `data` and
`codeUsage` while preserving language and sort preferences.

## 3. Derived host scope and grouping

- `accountHosts(account)` = unique normalized hosts from parseable http/https
  URLs in order.
- `hostCovers(scope, pageHost)`: usable scope (not a public suffix) and either
  exact host or a subdomain of the scope; IP literals match exactly.
- `accountCoversHost` = any derived host covers the page host.
- Valid URLs are canonicalized to their origin (userinfo, path, query and fragment
  dropped; scheme, host and non-default port kept) and deduplicated; path-only
  variants therefore never create duplicate URLs or accounts.
- `primarySiteKey`: registrable domain of the first usable host; localhost/
  single-label/IP host as-is; otherwise `null` (无站点). Groups sort
  alphabetically, ungrouped last.

Examples: `example.com` covers `example.com` and `login.example.com`;
`mail.example.com` does not cover `example.com` or `forum.example.com`;
`alice.github.io` does not cover `bob.github.io`; public suffixes are never
usable scopes.

## 4. Providers and import planner

Providers: `crypt` (Crypt 备份), `apple` (Apple Passwords), `chrome` (Chrome /
Edge). Proton Pass was removed in 0.3.0. Each provider
implements `detect`, `parse` and `serialize`; capability flags
(`importsTotp`, `importsTags`) tell the planner which existing fields a lossy
format must preserve on update:

- Apple Passwords CSV has one URL column: export emits one row per URL with
  Title/Username/Password/Notes/OTPAUTH repeated unchanged (zero-URL accounts
  emit one empty-URL row); tags are omitted on export. Chrome / Edge has no
  TOTP column: export writes the first URL plus extra URLs under `Other URLs:` in
  the note and omits TOTP; importing Chrome preserves existing TOTP and tags on
  updated accounts. Display/export names are product-level (`Crypt 备份`,
  `Apple Passwords`, `Chrome / Edge`) rather than format-suffixed.
- Crypt JSON is lossless and preserves account ids.
- CSV exports are for interoperability; Crypt backup JSON is the lossless backup.

Import preview is pure (`src/core/import/planner.ts`) and never writes storage.
Dedupe identity: derived primary site + lowercased username. Within an identity
group, the planner picks an account by exact content (unchanged), same title,
same TOTP secret, same non-empty password, or — when exactly one candidate
remains — either title being auto-generated from host/username/domain (browser
fallback titles). Matching accounts update in place preserving id, extra URLs
and tags/TOTP a format cannot express; human title is preferred over generic
title, otherwise existing title is kept stable across sources. Distinct
human-titled accounts with different credentials at the same site+username stay
separate. URLs are normalized to origins first (deduped, path dropped), so
path-only variants never cause updates/duplicates. Duplicate rows inside one
batch dedupe when identical and stay separate when they differ. New Crypt
backup ids are kept unless they collide, otherwise a fresh id is generated.
Errors block commit; zero added/updated is a blocked no-op. Validation of the
resulting Vault v3 happens before any commit.

## 5. Autofill: silent fill + native datalist

- Background computes matches with `findAutofillMatches` (strict host scope;
  exact host first, then longest matched scope, then title/id) and returns only
  matched credentials to the content script. TOTP codes are generated on demand
  in the worker via `CRYPT_GET_OTP`.
- One match: silent, non-destructive fill of username/password/TOTP using
  structured form heuristics (visibility, input types, parsed autocomplete tokens,
  inputmode/name/id/placeholder/aria-label/aria-labelledby/labels/title,
  after-password fallback, phone-number usernames, multi-step SPA, frames,
  single/segmented OTP inputs). Field rules are split into pure `hints.ts`
  (lexical evidence), `classification.ts` (one exclusive role per field;
  contradictions become `ambiguous` and are skipped) and `plan.ts` (role-scoped
  ranking plus validated disjoint FillPlan); `autofill.ts` is the DOM adapter.
  See [`AUTOFILL.md`](AUTOFILL.md) for the rule-authoring workflow and
  invariants. `type=text` inputs with explicit password hints (name/id/aria-label/
  label/placeholder/autocomplete such as Google's `name=Passwd` + password
  aria-label) are treated as password fields, so password-only steps fill even
  without a username input. Explicit OTP fields (parsed
  `autocomplete=one-time-code`, OTP/TOTP/2FA/verification-code labels) take
  precedence over username words and arbitrary `data-*`/class metadata is
  ignored; a recognized OTP field with unsupported structure never falls back to
  username. Noisy signup/search/newsletter contexts and pages with 2+ visible
  password fields are skipped; Shadow DOM and contenteditable are not
  traversed. Zero injected elements.
- Multiple matches: no custom UI. One hidden datalist element with options for
  the matching accounts is bound to the username input (or single OTP input, or
  a text password-like field on password-only steps) via the `list` attribute;
  Chrome's native suggestion dropdown is the picker. A prefilled hidden/off-screen
  identifier (for example the previous step's email) auto-selects the matching
  account when possible. Real `type=password` inputs do not support the HTML
  `list` attribute, so multiple matches on a true password-only field without a
  prefilled identifier have no native picker.
  Option values carry an internal zero-width marker so selection is
  distinguishable from typing; page listeners only receive clean events after
  the script replaces the suggestion with the real username/code. Explicit
  selection may overwrite fields; switching to a non-TOTP account clears OTP
  fields Crypt filled. Selection persists per frame for later multi-step inputs.
  Typing or a prefilled username that identifies one account fills password/TOTP
  non-destructively without requiring the dropdown.
- No Shadow DOM, no floating chip/panel/button, no injected CSS.

## 6. Management panel

Full-page `panel.html`: compact desktop density (224 px sidebar, ~36 px rows,
368 px inline editor; responsive overlay drawer and stacked rows on narrow
screens), sidebar sites/tags, grouped list, search, editor for all schema fields,
live TOTP preview/copy/QR dialog, offline QR image decoding (paste, file picker,
or explicit 读取剪贴板 using the single `clipboardRead` permission and bundled
Apache-2.0 jsQR), import preview dialog and provider-driven exports. All vault
writes go through validated `writeStoredVault`; all reads via
`readStoredVault` (with legacy migration). The account list and sidebar
nav keep scroll across rerenders and reload (sessionStorage per tab), support
row checkboxes, `全选` for the current view and a `批量删除` bar with count
confirmation. Account rows omit the redundant edit icon because clicking the
row already opens the editor; only the direct delete icon remains beside the
TOTP pill. The sidebar
footer offers a
`清空保险库` action for debugging/reset, guarded by two sequential confirmation
dialogs (count summary, then irreversible-action confirmation) before clearing
the vault record (language preference is preserved).

### Codes view (live TOTP)

`Codes` is a single flat sidebar item beside `All accounts` (no separate
heading, preset groups or filter bar), showing the count of accounts with
`totp`. `src/core/codes.ts` provides only the small pure selectors used by the
view: `countCodeAccounts`, `matchesCodeQuery`, `incrementCodeUsage` and
`selectCodeAccounts` (TOTP-only filter, search across title/username/issuer/
account label/site/hosts/notes/tags, and ordering by local copy count desc →
lastCopiedAt desc → title/issuer/username, or explicit `name` sort ignoring
usage). No schema change is required. Successful TOTP copies (from a Codes card
or the editor copy button) increment `codeUsage[accountId]` and are queued to
IndexedDB key `codeUsage`; the map is local-only, absent from vault backups/
exports and never sent anywhere. To keep the panel from jumping under the
pointer, entering Codes snapshots the usage map (`codeSortSnapshot`) and copies
update only live usage/storage; the snapshot is refreshed on the next Codes
entry or panel reload. A compact `Sort` segmented control switches between
`Frequent` and `Name`, re-renders immediately with the current snapshot, and
persists the choice to IndexedDB key `codeSort`. Clear vault resets copy
history but preserves sort/language preferences. There is no decay/windowing or
pinning; copy count + recency is the whole heuristic.

The Codes panel reuses the list scroll container with a responsive card grid:
each card shows title, username and large split code; the whole card is the
copy button (no separate copy icon) and a small edit pencil opens the account
editor. Issuer
is kept in the model and search index; the service/issuer pill is rendered only
when `titleConveysService(title, issuerOrSite)` is false (normalized
case/punctuation-insensitive containment), so `accounts.google.com` + Google or
`github.com` + GitHub do not add redundant badges while `Payrent` + Google and
`Aws` + Amazon Web Services still do. RFC 6238 TOTP period is per-account (default 30 s, but 60 s or
custom periods are valid), so the countdown is derived from the periods of the
currently visible codes: when all visible accounts share one period, a single
shared ring/timer in the toolbar represents every code and per-card bars are
omitted; when periods are mixed, each card renders its own progress bar/seconds
instead. A single 500 ms global ticker regenerates codes only when the
counter/config changes and updates the shared or per-card remaining time; it
runs only while the Codes view is active and never exposes TOTP secrets. Clicking a card copies a freshly generated code (not a cached
digit string) and marks the card copied only on success. Edit opens the existing
editor drawer; closing returns to the same Codes panel. The existing search box
filters cards, with a no-match empty state; a vault with no TOTP accounts shows
a small empty state linking back to All accounts. Codes mode hides row
checkboxes, select-all and bulk delete; clicking a sidebar site/tag exits to the
accounts view.

## 7. Internationalization

- **Single runtime dictionary.** `src/core/i18n.ts` owns typed zh/en dictionaries
  (`MessageKey` is derived from the zh table, and `en` is checked as
  `Record<MessageKey, string>`), `t(key, vars)`, `plural(...)`, and
  `resolveLocale(preference, browserLanguage)`. `detectBrowserLanguage()` prefers
  `chrome.i18n.getUILanguage()` and falls back to `navigator.languages`; any
  `zh-*` locale resolves to Simplified Chinese, everything else to English.
  Provider names/descriptions and export-menu descriptions are locale-aware
  getters, and core diagnostics (CSV, TOTP, providers, planner, storage, legacy
  migration) are generated through `t()`; `TotpError.message` is a getter so
  already-created errors follow a locale switch.
- **Preference and propagation.** The sidebar footer segmented switch offers
  `auto` / `zh` / `en` (compact `自动`/`Auto`, `中文`, `EN` labels with full
  accessibility/tooltips) and persists `{ locale }` under IndexedDB
  `crypt-local` → store `vault` → key `preferences`. The background
  `CRYPT_GET_MATCHES` reply includes the resolved locale alongside matched
  credentials, which the content script uses for datalist fallback labels
  (`No username` / `无用户名`, `Untitled account` / `未命名账号`). Manifest
  description and toolbar title use `public/_locales/{en,zh_CN}/messages.json`;
  browser chrome strings follow the browser UI language while the in-panel
  selector controls all panel/editor/dialog copy.
- **Live switching.** Changing the preference updates `document.documentElement.lang`
  and `document.title`, rebuilds the shell with the new locale (global document
  listeners are installed once), and re-renders sidebar, header, list and open
  editor while preserving the draft/dirty state, URL editor mode, search,
  selection and list/sidebar/editor scroll positions. No page reload is needed;
  the modal overlay prevents changing language while a dialog is open.

## 8. Standards landscape

| Area | Standard / status | Relevance |
| --- | --- | --- |
| Credential interchange | FIDO CXF 1.0 (Proposed Standard), CXP (Working Draft) | Future boundary adapter; internal Account is close to CXF Item (basic-auth + optional TOTP, scope URLs, tags). |
| Password DB | KeePass KDBX (open de facto) | Not our browser storage model. |
| Domain grouping | Public Suffix List (ICANN + PRIVATE) | Bundled offline for registrable-domain boundaries. |
| TOTP/HOTP | RFC 6238 / 4226 / 4648 | WebCrypto implementation. |
| OTP URI | otpauth:// de facto; IETF draft (not RFC) | Parsed on import / generated on export and QR. |
| CSV exports | No universal standard | Vendor adapters: Apple, Chrome/Edge. |

## 9. Remaining / future work

1. FillPolicy beyond host scope (explicit per-site choice rules, if ever needed).
2. More providers (Firefox, Bitwarden, KeePassXC) and CXF/CXP adapter.
3. Richer merge heuristics or separate import bookkeeping if title-renames
   across re-imports become important without adding provenance to Account.
4. Optional lossless tags/TOTP notes conventions for CSV if interoperability
   needs it; Crypt JSON remains the lossless format.
