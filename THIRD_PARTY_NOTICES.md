# Third-party notices

Crypt 0.2.0 has no runtime npm dependencies. Its built extension files in
`dist/` contain project code plus the offline Public Suffix List data described
below.

## Public Suffix List

`src/core/psl-data.ts` is generated from the Public Suffix List
(https://publicsuffix.org/list/public_suffix_list.dat). The list is subject to
the Mozilla Public License, v. 2.0 (https://mozilla.org/MPL/2.0/).

- Snapshot version: 2026-12-22_12-08-17_UTC
- Snapshot commit: c3fc87ac38bd6b421d5d767147f99f87e15e1fcc
- Generator: `scripts/update-psl.mjs`

The generated file contains both the ICANN and PRIVATE sections, converted to
lowercase ASCII / punycode labels for offline matching.

Development-only tools (TypeScript, Vite, Vitest, type definitions) are not
part of the runtime extension bundle and are installed under their respective
licenses through `package.json`.
