# Crypt Privacy Policy

Effective date: 2026-12-24

Crypt is a local-only password and TOTP autofill extension for Chromium-based
browsers (including Helium). It is designed to work without any network
connection.

## Data collection and sharing

Crypt does **not** collect, transmit, sell, rent, or share personal data. There
are no analytics, telemetry, crash reporting, advertising, accounts, or remote
servers. The extension makes no network requests at runtime.

## Data stored on your device

Vault data you enter or import — including account titles, usernames,
passwords, TOTP secrets, URLs, notes, and tags — is stored locally in the
browser's IndexedDB for the extension origin. It is stored in **plaintext**; the
extension does not encrypt data at rest. Anyone with access to your browser
profile or device storage can read it. Protect your device accordingly.

Local preferences (interface language, Codes sort mode, and local Codes copy
counts used for ordering) are also stored in the extension's IndexedDB. Copy
counts are never exported or transmitted.

## Clipboard

Crypt requests the `clipboardRead` permission solely for the explicit
**Read clipboard** action in the TOTP editor, which lets you import a TOTP setup
from a copied `otpauth://` link or a QR-code image. Crypt never reads the
clipboard automatically or in the background.

## Web pages and autofill

A content script runs on `http://` and `https://` pages and frames to detect
login and verification-code forms and to fill credentials that match the saved
URLs of your accounts. Page content is processed locally in the browser and is
never transmitted. Crypt never submits forms automatically and never logs
credentials.

## Exports

When you explicitly export data, the extension creates a local file on your
device. You control where that plaintext file is stored or shared.

## Data deletion

The **Clear vault** action removes stored vault data and local Codes copy counts
from IndexedDB while keeping interface preferences. Removing the extension or
clearing the extension's site data removes all locally stored extension data.

## Third-party components

Crypt bundles the Apache-2.0 licensed jsQR decoder and offline Public Suffix
List data locally. No remote code, remote fonts, or remote scripts are loaded.

## Contact

Questions about this policy can be filed at
https://github.com/zce/crypt/issues.
