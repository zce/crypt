# Crypt design notes

Status: **implemented in production (0.3.0)**. This document records the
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
0.2.x payload (`schemaVersion: 1, items`) is migrated once on read.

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
- One match: silent, non-destructive fill of username/password/TOTP using form
  heuristics (visibility, input types/autocomplete/inputmode/name/id/placeholder/
  aria-label/aria-labelledby/labels/title/data-*, after-password fallback,
  phone-number usernames, multi-step SPA, frames, single/segmented OTP inputs).
  Noisy signup/search/newsletter contexts and pages with 2+ visible password
  fields are skipped; Shadow DOM and contenteditable are not traversed. Zero
  injected elements.
- Multiple matches: no custom UI. One hidden datalist element with options for
  the matching accounts is bound to the username input (or single OTP input) via
  the `list` attribute; Chrome's native suggestion dropdown is the picker.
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
confirmation. The sidebar
footer offers a
`清空保险库` action for debugging/reset, guarded by two sequential confirmation
dialogs (count summary, then irreversible-action confirmation) before clearing
IndexedDB.

## 7. Standards landscape

| Area | Standard / status | Relevance |
| --- | --- | --- |
| Credential interchange | FIDO CXF 1.0 (Proposed Standard), CXP (Working Draft) | Future boundary adapter; internal Account is close to CXF Item (basic-auth + optional TOTP, scope URLs, tags). |
| Password DB | KeePass KDBX (open de facto) | Not our browser storage model. |
| Domain grouping | Public Suffix List (ICANN + PRIVATE) | Bundled offline for registrable-domain boundaries. |
| TOTP/HOTP | RFC 6238 / 4226 / 4648 | WebCrypto implementation. |
| OTP URI | otpauth:// de facto; IETF draft (not RFC) | Parsed on import / generated on export and QR. |
| CSV exports | No universal standard | Vendor adapters: Apple, Chrome/Edge. |

## 8. Remaining / future work

1. FillPolicy beyond host scope (explicit per-site choice rules, if ever needed).
2. More providers (Firefox, Bitwarden, KeePassXC) and CXF/CXP adapter.
3. Richer merge heuristics or separate import bookkeeping if title-renames
   across re-imports become important without adding provenance to Account.
4. Optional lossless tags/TOTP notes conventions for CSV if interoperability
   needs it; Crypt JSON remains the lossless format.
