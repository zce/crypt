# Autofill rule engine

The autofill heuristic is intentionally small, but it is still a rule engine:
changes must stay local and must not silently change another field's role.
Rules are split into pure modules so they can be tested without a browser;
`src/content/autofill.ts` is only the DOM adapter.

## Layers

| Module | Responsibility | Must not |
| --- | --- | --- |
| `src/core/autofill/hints.ts` | Normalize strings, parse `autocomplete` tokens, map labels/name/id/placeholder/aria/title to lexical evidence (`FieldEvidence`). | Touch the DOM, know about forms, accounts, scores or write policy. |
| `src/core/autofill/classification.ts` | Give every field exactly one exclusive role (`FieldDecision`) from evidence + structural context; accept or reject segmented OTP groups. | Write values, attach datalists or depend on candidate scores for semantic identity. |
| `src/core/autofill/plan.ts` | Rank eligible fields inside their assigned roles, build target selection, build and validate the disjoint `FillPlan`. | Re-run role exclusions or invent a new field role from a score. |
| `src/content/autofill.ts` | DOM adapter: extract facts/context, discover prospective segmented groups, observe mutations, request credentials/TOTP, manage native datalist and perform writes. | Decide field semantics or duplicate hint regexes. |

## Evidence sources

Lexical evidence is extracted separately for:

- **autocomplete**: parsed as lowercase tokens (`one-time-code`, `username`, `email`, `tel`, `current-password`, `new-password`, `postal-code`, `cc-*`, ...). It is never searched as a random substring.
- **identity**: `name` and `id`.
- **description**: `placeholder`, `aria-label`, `title`, associated `<label>` text and `aria-labelledby` text.
- **structure**: input `type`, `inputmode`, `maxlength`, visibility and form ownership from the DOM adapter.

Arbitrary `data-*` attributes and class names are deliberately **not** evidence. They are framework metadata, can collide with real words (the React Aria `data-login-web-auth-control` regression), and should not be concatenated into a hint string. If a real site ever needs a metadata signal, add a narrowly named field/property with a positive and negative test instead of restoring generic concatenation.

## Role precedence and invariants

`baseDecision()` in `classification.ts` is the single authority for field roles.
The intended order is:

1. Incompatible explicit autocomplete (`new-password`, `postal-code`, `cc-*`, ...) or noisy/irrelevant text (search, coupon, postal, captcha, ...) -> `none`.
2. Explicit autocomplete: `one-time-code` -> OTP, `current-password` -> password, `username`/`email`/`tel` -> username.
3. Structural `type=password` -> password, unless a strong OTP label makes it `ambiguous`.
4. Strong OTP terms (`one-time-code`, OTP/TOTP/2FA, `code`, 验证码, ...) -> OTP, even if the same label also contains username words (`Email verification code`, `Phone verification code`, `Login code`) or its type is `email`. Recognized OTP fields never fall back to username if the structure cannot be filled.
5. Password evidence on a text input (for example Google's `name=Passwd` + `输入您的密码`) -> password when uncontested.
6. Username evidence or `type=email` -> username, including hidden prefilled identifiers (hidden fields are never fill targets).
7. Weak verification words (bare `verify`/`verification` without `code`) -> OTP only when no username/password role fits.
8. Everything else -> `none` (insufficient evidence). Numeric shape or proximity alone never creates an OTP role.

Contradictions (for example text password evidence plus username evidence, or a password input labelled as a verification code) return `ambiguous` and are skipped. An isolated `maxlength=1` field is `none` unless a valid 4–10 box segmented group claims it.

Hard invariants:

- Every field has at most one role; `FieldDecision` is a discriminated union.
- A field recognized as OTP but structurally unsupported is `none`, never username/password fallback.
- `ambiguous`, `none` and unsupported fields cannot be targets.
- Ranking functions only see `username`, `password`, `otp-single` or `otp-segment` decisions; they never call another role's exclusion rule.
- `planFieldTargets()` validates `FillPlan` disjointness (unique keys, matching roles, same segment group) before any write; the DOM adapter cannot force a conflicting plan.
- `force=true` means "explicit account choice", not "ignore classification uncertainty".
- Contextual anonymous username fallback is explicit: only a visible, non-numeric text-like field with role `none`/`insufficient-evidence` in the password form can be considered when no username target exists.

## Adding, changing or removing a rule

1. **Pick the layer first.**
   - New keyword/term -> `hints.ts` regex or token list, choose username/password/OTP strong/OTP weak/noisy. Keep English matching token-boundary based after `normalizeText()` and keep Chinese terms direct.
   - New autocomplete token -> `parseAutocomplete()` and/or `baseDecision()` (do not add it to a generic hint regex).
   - New precedence/conflict -> `baseDecision()` only; update this document's precedence list.
   - New score, proximity preference or fallback -> `plan.ts` only; it must consume `FieldDecision`, not re-parse facts or call `hints`.
   - Segmented behaviour -> `resolveSegmentedGroup()` (accept/reject/score) or the DOM adapter's group-discovery geometry; keep group acceptance pure.
2. **Write tests before/with the rule.**
   - `tests/autofill-hints.test.ts`: positive and negative lexical evidence; normalization/autocomplete tokens.
   - `tests/autofill-classification.test.ts`: role result and `reason`, precedence/competing role, unsupported structure, segmented group acceptance/rejection.
   - `tests/autofill-plan.test.ts`: ranking, form scope, contextual fallback, datalist anchor and `validateFillPlan` rejection when a target changes.
   - Each real bug should leave a minimal synthetic attribute fixture named by behavior (for example the React Aria one-time-code input), not by site; include the competing-role negative case too.
3. **Removing a rule.**
   - Search the term/flag across `hints.ts`, `classification.ts`, `plan.ts`, `src/content/autofill.ts` and tests.
   - Delete the branch/regex term and its positive tests; keep or add a negative test proving the known false positive stays safe (for example `Barcode`/`Postal code` must not become OTP).
   - Run `npm test` and `npm run build`.
4. **CI-only browser regression.** Do not add local browser scripts or local Playwright runs to the developer workflow. Browser-level fixture checks, when present, belong in CI only; the local test suite must stay pure and fast (`npm test`).

## Review red flags

- Adding a term to a broad regex without a negative/competing-role test.
- Reintroducing concatenated hints or `data-*`/class metadata into role decisions.
- Calling `isOtpField`/`isUsername`-style guards from a ranker or fill function.
- Letting a score or proximity create a role instead of ranking an existing role.
- Treating `new-password`/`postal-code` or a recognized unsupported OTP field as a username fallback.
- Relying on fill order, non-empty checks or `force` to resolve role uncertainty.
- Changing segmented-group membership without revalidating all members before writing.
