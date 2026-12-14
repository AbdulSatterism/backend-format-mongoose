# API security hardening: Express 5 / Mongoose 9 / JWT (checked 2026-12-14)

"Tested" = run locally on express 5.3.0, mongoose 9.13.4, helmet 9.0.0, Node 22. "Choice" = my recommendation, not a sourced requirement.

## Versions and patch floors

### Takeaway
Node 22+ is the practical floor. Several mandatory patches landed in Q4 2026, so pin minimums.

### Cited Findings
| Package | Latest | Use at least |
|---|---|---|
| express | 5.3.0 | body-parser >=2.4.0 ([DoS](https://osv.dev/vulnerability/GHSA-27r3-jxmh-p828)), qs >=6.16.1 ([DoS](https://osv.dev/vulnerability/GHSA-6pq8-jhm2-2vcw)). 5.3.0 only asks for `^2.3.0` / `^6.16.0`, so check the lockfile |
| mongoose | 9.13.4 | 9.12.2 ([advisory](https://osv.dev/vulnerability/GHSA-25v4-hrwm-qj9f)) |
| multer | 2.5.0 | 2.5.0 ([changelog](https://github.com/expressjs/multer/blob/main/CHANGELOG.md)) |
| express-rate-limit | 8.7.6 | 8.2.2 ([IPv4-mapped bypass](https://osv.dev/vulnerability/GHSA-46wh-pxpv-q5gq)) |
| file-type | 22.3.0 (Node 22+, ESM) | 21.3.2 ([ZIP bomb](https://osv.dev/vulnerability/GHSA-j47w-4g3g-c36v)) |
| [helmet](https://github.com/helmetjs/helmet/blob/main/CHANGELOG.md) / [google-auth-library](https://www.npmjs.com/package/google-auth-library) | 9.0.0 / 11.4.0 | both need Node 22+ |
| jsonwebtoken / jose / bcrypt / argon2 | 9.0.3 / 6.3.1 / 6.0.0 / 0.45.3 | [npm](https://registry.npmjs.org/) |

## OWASP requirements for login, OTP and JWT

### Takeaway
Treat reset and OTP endpoints as login endpoints, and check ownership on every ID lookup.

### Cited Findings
- [API Top 10](https://owasp.org/API-Security/editions/2023/en/0x11-t10/) (2023 edition): API1 object-level authorization, API3 property-level (mass assignment plus over-exposure), API4 resource consumption (includes paid email/SMS).
- Require the current password before changing email or password; never put tokens in URLs — [API2](https://owasp.org/API-Security/editions/2023/en/0xa2-broken-authentication/)
- Count failures per **account**, not only per IP; exponential lockout is an option; lockout must not become a DoS — [Authentication](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)
- After reset: notify the user, do not auto-login, invalidate sessions (or offer to). Never build reset URLs from `Host` — [Forgot Password](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html)
- JWT: the app must allow-list algorithms, validate `iss`/`aud`, and use mutually exclusive rules per token kind — [RFC 8725](https://www.rfc-editor.org/rfc/rfc8725.html)
- HS256 secret: at least 256 bits, random — [JWT sheet](https://cheatsheetseries.owasp.org/cheatsheets/JSON_Web_Token_Cheat_Sheet.html)
- Public clients' refresh tokens must be rotated or sender-constrained; reuse of an old one revokes the active token. They should expire on inactivity — [RFC 9700 §4.14.2](https://www.rfc-editor.org/rfc/rfc9700.html#section-4.14.2)

### Inferences
- `jwt.verify(t, key, { algorithms: ['HS256'], issuer, audience })`, with separate secrets and a `typ`/audience for access, refresh and reset tokens.
- Choice: 15 min access; 7-30 day opaque refresh token, stored as SHA-256 with a family ID.

## Password hashing and length

### Takeaway
New system: argon2id. Existing bcrypt: keep it, enforce 72 **bytes**, rehash at login. Minimum length is 15 for password-only login.

### Cited Findings
- argon2id minimums: `m=19456 KiB, t=2, p=1` or `m=47104, t=1, p=1`. bcrypt is legacy-only, cost at least 10. Keep hashing under 1 s — [Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- node bcrypt silently ignores bytes past 72, and these are UTF-8 bytes, not characters — [README](https://github.com/kelektiv/node.bcrypt.js)
- If pre-hashing: `bcrypt(base64(hmac-sha384(password, pepper)))`; plain SHA is unsafe — [Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- NIST: SHALL be at least **15** characters for single-factor, at least 8 only as part of MFA; no composition rules; blocklist check mandatory; no truncation — [SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html#passwordver). Maximum should be at least 64 — [Authentication](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)

### Inferences
- With bcrypt, reject when `Buffer.byteLength(pw, 'utf8') > 72`. Choice: cost 12, benchmarked. With argon2, cap around 128 characters.
- An 8-character minimum is a common product compromise, but it does not meet NIST for password-only login.

## OTP

### Takeaway
A six-digit code is protected by attempt limits, not by its hash.

### Cited Findings
- At least 6 digits from an approved RNG, single use. Generating a new code SHALL NOT reset the failure count. Ceiling is 100 consecutive failures — [NIST](https://pages.nist.gov/800-63-4/sp800-63b.html)
- Email SHALL NOT be used for out-of-band *authentication*; email verification and recovery codes are exempt. Recovery codes last at most 24 h by email, 10 min by SMS — [NIST](https://pages.nist.gov/800-63-4/sp800-63b.html)
- Short TTL, overwrite on resend, never log; hashing only limits brief exposure — [OWASP MFA](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html)
- Same message **and** same timing whether or not the account exists — [Forgot Password](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html)

### Inferences
- Generate: `crypto.randomInt(0, 1_000_000).toString().padStart(6, '0')`.
- Store `HMAC-SHA256(serverKey, purpose + userId + code)`; a keyed hash resists the offline brute force a plain hash allows. Compare with `timingSafeEqual`.
- Choice: 10 min expiry, 5 attempts per code, 60 s resend cooldown, plus a per-account daily cap that survives resends.
- Increment attempts and consume the code in one atomic `findOneAndUpdate`; read-then-save can be raced.
- Check expiry in the query; do not rely on a TTL index for timing.
- Unknown user at login: verify against a dummy hash. Queue email instead of awaiting it.

## Social token verification

### Takeaway
Never accept a client-supplied email or provider ID. Verify the token, then key accounts on provider + `sub`.

### Cited Findings
- **Google**: `verifyIdToken({ idToken, audience: [webId, iosId, androidId] })` checks signature, `aud`, `exp`, `iss`. Key on `sub`, not email. Google is authoritative for an email only if it is `@gmail.com`, or `email_verified` is true and `hd` is set — [Google](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token)
  - Gotcha: the audience argument is optional in the [library source](https://github.com/googleapis/google-cloud-node-core/blob/main/packages/google-auth-library-nodejs/src/auth/oauth2client.ts); always pass it.
- **Apple**: check signature, `nonce`, `iss`, `aud` = your client_id, `exp` — [Apple](https://developer.apple.com/documentation/signinwithapple/verifying-a-user). Issuer `https://appleid.apple.com`, JWKS `https://appleid.apple.com/auth/keys`, algorithm **RS256** — [discovery](https://appleid.apple.com/.well-known/openid-configuration). Conflict: Apple's prose says "E256"; follow discovery.
- **Facebook**: server-side `GET graph.facebook.com/debug_token?input_token=…&access_token={app token}`; check `is_valid`, `app_id`, `user_id` — [Meta](https://developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow). Send `appsecret_proof` = HMAC-SHA256(access token, app secret) on server calls — [Meta](https://developers.facebook.com/docs/graph-api/guides/secure-requests). Docs show Graph v27.0 — [Meta](https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived)
- Facebook iOS Limited Login returns a JWT, not a Graph token: verify RS256 via JWKS — [Meta](https://developers.facebook.com/docs/facebook-login/limited-login/token/validating); issuer and JWKS URL in [discovery](https://www.facebook.com/.well-known/openid-configuration)

### Inferences
- Apple: `jwtVerify(t, createRemoteJWKSet(url), { issuer, audience: [bundleId, servicesId], algorithms: ['RS256'] })` from `jose`; reuse the JWKS instance.
- Calling only Facebook `/me` is insufficient: a token issued to another app would pass.
- Do not auto-link to an existing password account by email unless the provider is authoritative; otherwise require the password or an OTP.

### Gaps
- Apple's `email_verified` type (boolean vs string) was not confirmed; accept `true` and `"true"`.

## Mongoose and NoSQL injection on Express 5

### Takeaway
Validate with Zod into new objects first; `sanitizeFilter` is the second layer. Remove `express-mongo-sanitize` and `hpp`.

### Cited Findings
- `req.query` is a getter, the default parser is "simple", and unparsed `req.body` is `undefined` — [Express](https://expressjs.com/en/guide/migrating-5.html)
- Tested: `express-mongo-sanitize@2.2.0` returns 500 on **every** request with a query object ("Cannot set property query"); its [source](https://unpkg.com/express-mongo-sanitize@2.2.0/index.js) assigns `req[key]`. `hpp@0.2.3` does not fail but silently leaves duplicate query params as arrays.
- Tested: `?email[$ne]=x` stays a flat key under "simple" but becomes `{email:{$ne:'x'}}` under "extended". JSON bodies can carry operators either way.
- `sanitizeFilter` is off by default (tested). It had bypasses: [`$nor`](https://osv.dev/vulnerability/GHSA-wpg9-53fq-2r8h), [connection-level setting ignored](https://osv.dev/vulnerability/GHSA-gg4r-jv3p-qx3c), [`countDocuments`](https://osv.dev/vulnerability/GHSA-pcrw-h46h-c93h), [internal operators](https://osv.dev/vulnerability/GHSA-25v4-hrwm-qj9f). All fixed by 9.12.2.
- `strictQuery: true` strips unknown paths, so a typo can match **all** documents; `'throw'` raises an error; default is false. Mongoose advises against `find(req.query)` — [guide](https://mongoosejs.com/docs/guide.html#strictQuery)
- Update pipelines throw by default in v9 — [migration](https://mongoosejs.com/docs/migrating_to_9.html)

### Inferences
- `mongoose.set('sanitizeFilter', true); mongoose.set('strictQuery', 'throw');`
- Gotcha (tested): `sanitizeFilter` also neutralises your own `{age:{$gte:5}}`; wrap with `mongoose.trusted()`, never around user input. Audit existing queries before enabling.
- An injected operator on a String path becomes a CastError (tested); map it to 400.
- Store parsed input in `res.locals` or `req.validated`; do not reassign `req.query`.
- Mass assignment: `strict` does not help, because `role` is in the schema. Use `z.strictObject` per endpoint and explicit field picks; never `Model.create(req.body)`. Use `select: false` on password and OTP fields.

## HTTP layer and uploads

### Takeaway
Helmet defaults are fine for JSON. The real risks are proxy trust, reflected CORS and trusting client MIME types.

### Cited Findings
- Helmet 9 defaults (tested): HSTS 365 days + subdomains, `nosniff`, `X-Frame-Options: SAMEORIGIN`, CORP `same-origin`. OWASP prefers `frame-ancestors 'none'` and `Cache-Control: no-store` for APIs — [REST](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html)
- `cors({ origin: true })` reflects any origin; `/example\.com$/` matches any origin ending that way, so `evilexample.com` too — [cors](https://github.com/expressjs/cors)
- `trust proxy: true` takes the left-most `X-Forwarded-For`, which clients can spoof unless the proxy overwrites it. A hop count is safe only if every path has that many hops — [Express](https://expressjs.com/en/guide/behind-proxies.html)
- Cookies: `__Host-` prefix, `Secure; HttpOnly; SameSite=Strict; Path=/`, no `Domain`. SameSite is only defense in depth against CSRF — [Session](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- `res.clearCookie` ignores `maxAge`/`expires` in v5 — [Express](https://expressjs.com/en/guide/migrating-5.html)
- Uploads: allow-list extensions, generate filenames, cap size, store off-webroot, re-encode images — [File Upload](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)
- `file-type` reads magic bytes but is only a "best-effort hint" and does not detect SVG or text — [file-type](https://github.com/sindresorhus/file-type)

### Inferences
- `helmet({ contentSecurityPolicy: { useDefaults: false, directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } } })`; set CORP to `cross-origin` only on public media routes.
- CORS: exact-string array + `credentials: true`; never `*` or `true`.
- `app.set('trust proxy', 1)` behind one Nginx/LB, set before the rate limiter.
- Refresh cookie: `Path=/` is mandatory for `__Host-`; to scope it to the refresh route, use `__Secure-`. Cross-site SPAs need `SameSite=None` plus an Origin check or CSRF token.
- Uploads: multer `limits: { fileSize, files, fields, parts }`; its `mimetype` is client-supplied, so check magic bytes after buffering; reject SVG.
