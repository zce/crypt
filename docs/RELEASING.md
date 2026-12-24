# Releasing Crypt

Crypt uses two GitHub Actions workflows:

- `.github/workflows/ci.yml` runs on pushes to `main` and pull requests: `npm ci`,
  `npm test`, and `npm run build`.
- `.github/workflows/release.yml` runs when a `v*` tag is pushed. It tests,
  builds, validates the tag, packages `dist/` into a Chrome Web Store-ready ZIP
  with a SHA-256 checksum, uploads it as a workflow artifact, creates/updates the
  GitHub Release, and optionally publishes the same ZIP to the Chrome Web Store.

## Cut a release

1. Bump the version in both `public/manifest.json` and `package.json` (they must
   match; `tests/manifest.test.ts` and the packaging script enforce this).
2. Commit the change and push `main`.
3. Tag and push the tag using `v` + the exact version:

   ```bash
   git tag v0.3.1
   git push origin v0.3.1
   ```

The workflow fails early if the tag does not equal `v${manifest.version}`, if
tests/build fail, or if `dist/manifest.json` is stale. A successful package job
creates:

- `release/crypt-vX.Y.Z.zip` — `manifest.json` at the ZIP root with the local
  `key` field **removed** (Chrome Web Store rejects packages whose manifest
  contains `key`); the repository's `public/manifest.json` keeps its key for
  unpacked development;
- `release/crypt-vX.Y.Z.zip.sha256` — checksum attached to the GitHub Release.

Re-running a failed workflow is safe: an existing GitHub Release receives the
new/refreshed ZIP and checksum via `gh release upload --clobber`.

### Local packaging

```bash
npm ci
npm test
npm run build
npm run release:package
# equivalent: node scripts/package-release.mjs
```

To validate a local tag explicitly: `node scripts/package-release.mjs --tag v0.3.0`.
The script requires `zip` on `PATH` (present on GitHub `ubuntu-latest` runners
and standard Fedora installs). `release/` is git-ignored.

Store listing assets (synthetic screenshots, short/detailed descriptions,
privacy-practice answers, and privacy policy link) live in `store/listing.md`,
`store/screenshots/`, and `docs/PRIVACY.md`.

## Chrome Web Store auto-publish

The optional `publish-chrome-web-store` job uses the Chrome Web Store API
**v2** (`chromewebstore.googleapis.com`), not the deprecated v1.1 endpoints. It
is disabled by default and runs only when all of the following are configured.

### 1. One-time store prerequisites

- The extension must already exist in the Chrome Web Store Developer Dashboard.
  API v2 cannot create a brand-new item: upload the first release ZIP manually
  in the dashboard once. That first upload also assigns the store item ID.
- Release ZIPs strip the local-development `key` field. The local unpacked ID
  (`ndfflbnaomjameeonkhljaebcflhpbhg`, derived from `public/manifest.json`)
  therefore differs from the store-assigned item ID; this is expected.
- After the first upload, open the store item's Package page and copy its
  32-character item ID (lowercase `a-p`) into the `CWS_EXTENSION_ID` variable.
  Do not use the UUID from the Developer Dashboard account URL.
- Optional: to make local unpacked builds share the store ID, copy the store's
  public key from the Package tab into `public/manifest.json` `key` and rebuild.
  Changing that key changes the unpacked extension ID and makes the existing
  local IndexedDB vault unreachable under the new origin; export a Crypt backup
  first and import it after loading the changed build.
- Complete the store listing/privacy fields and keep 2FA enabled on the
  publisher Google account (required for publishing).
- Every release must use a version higher than the currently published version;
  Chrome Web Store only accepts increasing manifest versions.

### 2. Google Cloud OAuth credentials

1. In a Google Cloud project, enable **Chrome Web Store API**
   (`chromewebstore.googleapis.com`).
2. Configure the OAuth consent screen. For personal projects, set the publishing
   status to **In production**: while an External OAuth app is in *Testing*,
   Google expires refresh tokens after 7 days and automated releases will start
   failing. (Chrome Web Store API v2 also accepts service accounts/Workload
   Identity Federation if you later want to remove the stored refresh token.)
3. Create an OAuth 2.0 Client ID (Web application) and add
   `https://developers.google.com/oauthplayground` as an authorized redirect URI.
4. Use the OAuth 2.0 Playground with your own client ID/secret, authorize the
   scope `https://www.googleapis.com/auth/chromewebstore`, and exchange the code
   for a **refresh token**.

Never commit these values. The refresh token grants write access to every item
owned by that publisher, so store it only as a GitHub secret and rotate it if
exposed.

### 3. GitHub repository configuration

Settings → Secrets and variables → Actions:

| Kind | Name | Value |
| --- | --- | --- |
| Secret | `CWS_CLIENT_ID` | OAuth client ID |
| Secret | `CWS_CLIENT_SECRET` | OAuth client secret |
| Secret | `CWS_REFRESH_TOKEN` | Refresh token with the `chromewebstore` scope |
| Variable | `CWS_PUBLISHER_ID` | Publisher ID from Developer Dashboard → Account |
| Variable | `CWS_EXTENSION_ID` | Store-assigned 32-character item ID (lowercase `a-p`) from the item's Package page after the first upload |
| Variable | `CWS_PUBLISH` | `true` to enable the publish job; omit/anything else to disable |

`CWS_EXTENSION_ID` is the store item ID, not the local unpacked ID and not an
account UUID. The publish job fails fast if it is missing or malformed.

The job targets the `chrome-web-store` GitHub environment. If you add required
reviewers to that environment in repository settings, every store submission
pauses for manual approval even though packaging and the GitHub Release finish
automatically. Without protection rules it runs immediately.

For a read-only credential/store check without uploading anything:

```bash
CWS_PUBLISHER_ID=... \
CWS_CLIENT_ID=... CWS_CLIENT_SECRET=... CWS_REFRESH_TOKEN=... \
npm run release:cws -- --dry-run
```

### 4. What the publish job does

`scripts/publish-cws.mjs`:

1. Exchanges the refresh token for a short-lived access token.
2. Calls `fetchStatus` on the store item `publishers/{publisherId}/items/{extensionId}` and fails with a clear message if the item is taken down,
   a different version is still `PENDING_REVIEW`/`STAGED`, or the new version is
   not higher than the published one. Already-published/already-submitted target
   versions are skipped idempotently.
3. Uploads the ZIP to
   `POST /upload/v2/publishers/{publisher}/items/{extension}:upload` and waits if
   the store processes it asynchronously.
4. Submits it for review with
   `POST /v2/publishers/{publisher}/items/{extension}:publish` (`DEFAULT_PUBLISH`
   behavior: published after approval).
5. Logs non-blocking validation warnings and the resulting store state. Tokens
   and secrets are never printed.

Chrome Web Store review is asynchronous. While a submission is pending review,
the store rejects new uploads; wait for review or cancel it from the dashboard
before tagging the next release. If `CWS_PUBLISH` is unset/false, tag releases
still produce the GitHub Release and artifact without touching the store.
