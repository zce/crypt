# Third-party notices

Crypt's runtime bundle in `dist/` contains the following third-party material.

## hash-wasm 4.13.0

Used for the locally bundled Argon2id WebAssembly implementation. The package is
not loaded from a CDN; its JavaScript and embedded WebAssembly bytes are bundled
into `dist/popup.js`.

- Project: https://github.com/Daninet/hash-wasm
- License: MIT

```text
MIT License

Copyright (c) 2020 Dani Biró

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

Embedded C implementations might use other, similarly permissive licenses.
Check the beginning of the files from the /src directory.
```

## Public Suffix List

`src/core/psl-data.ts` is generated from the Public Suffix List
(https://publicsuffix.org/list/public_suffix_list.dat). The list is subject to
the Mozilla Public License, v. 2.0 (https://mozilla.org/MPL/2.0/).

- Snapshot version: 2026-12-22_12-08-17_UTC
- Snapshot commit: c3fc87ac38bd6b421d5d767147f99f87e15e1fcc
- Generator: `scripts/update-psl.mjs`

The generated file contains both the ICANN and PRIVATE sections, converted to
lowercase ASCII / punycode labels for offline matching.
