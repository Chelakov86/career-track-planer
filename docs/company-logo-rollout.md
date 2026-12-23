# Company logo rollout verification

This run covers [#127](https://github.com/Chelakov86/career-track-planer/issues/127) and scenarios A1–A12 in the [Company identity specification](plans/2026-12-15-company-identity-and-logos.md). It tested application revision `9c445ad46296aba59a93613c6ca05c4f60c7db2e` with the regression assertions in this PR. The run used synthetic accounts and public employer samples.

**Keep both external providers disabled.** Logo.dev lacks live API, credit and deployment attribution evidence. Hunter returned an unsupported image format for all five employer samples, and the known misses returned 404 text responses.

## Test results

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` and `npm run build` | Passed. Vite reported its large-chunk warning. |
| `npm run test:e2e -- --workers=2 --reporter=json` | Blocked at Supabase password sign-in against the loopback test configuration. Eight independent layout tests passed. The full authenticated suite needs a migrated isolated endpoint. |
| Playwright Chromium with only `e2e/*.{unit,sql}.spec.ts` selected and no auth or web server | 186 passed. Handler dependencies are stubbed. SQL migrations run in local PGlite with two owner identities and Storage policy fixtures. |
| Fixture-backed Playwright browser selection | Chromium desktop 57 passed and 1 skipped. Emulated tablet 50 passed and 8 skipped. Emulated Pixel 5 48 passed and 10 skipped. Skips are profile-specific. The strengthened Chromium outage case also passed in a focused rerun. |
| `vercel dev --local --listen 127.0.0.1:3137` with loopback-only fake Supabase settings and both providers off | `POST` to resolve, search, save and forget and `GET` to cleanup and Integration jobs each returned 401 without a credential. Authenticated route behavior was exercised with handler fixtures. |
| Physical clipboard and touch | Gap. No hand-held devices were available. Browser-emulated permission, clipboard and touch checks do not cover the OS prompts, native clipboard or physical gestures. |

For the isolated browser run, use the Chromium, 768 × 1024 tablet and Pixel 5 profiles from [Playwright config](../playwright.config.ts). Start Vite with loopback-only dummy Supabase credentials, use an empty storage state, omit the auth setup dependency and set `TEST_TAILWIND_PATH` to a local copy of the Tailwind script loaded by the app. Select `company(Identity|Logo(Controls|Discovery|Forget|Presentation|Resolution|Upload))\.spec\.ts|job-table-view\.spec\.ts|network-fetches\.spec\.ts`. For the full suite, follow the [test account setup](../README.md#testing) with credentials belonging to the isolated project.

## Acceptance evidence

The connected Supabase account offered no isolated project or preview branch for this app. The local Docker engine did not accept connections, so PGlite and HTTP fixtures were used for the database and handler checks.

| Scenario | Result and remaining evidence |
| --- | --- |
| A1 · First paint and failure | Browser fixture distinguishes Amazon, Apple and Adobe, retains the tile dimensions through delayed decode, handles failed private images and exercises create, edit, move and delete after observing a 503 from the resolver. Title and control coordinates were not measured. |
| A2 · Existing data | PGlite passes two-owner backfill, 1,001 extra jobs linked to one Company on the first run, no re-creation on rerun and exact job, round and event snapshots. Isolated Supabase execution is pending. |
| A3 · Identity and correction | SQL and browser fixtures exercise matching, separation, shared edits, conflict and stale-write handling. The browser checks persistence after reload and byte-for-byte unchanged desktop CSV for a website-only correction. Hosted concurrency and persistence remain pending. |
| A4 · Creation and editing | Browser fixtures exercise saved suggestions, free text, cancellation, staged edits and upload retry after creation without a duplicate job or event. Physical touch is pending. |
| A5 · Visible work only | Browser fixtures exercise duplicates, two tabs, hidden and collapsed rows. SQL fixtures exercise claims, the concurrency cap and cooldown. Drag-preview request counts, reload during cooldown and concurrent Vercel functions against one isolated Supabase database remain pending. |
| A6 · Provider outcomes | Handler fixtures pass image validation, ambiguity, indexing, timeout, misses, quota, 429 and fallback. Live Hunter fails the format gate in this run. Live Logo.dev and real provider credit accounting remain pending. |
| A7 · Freshness and races | SQL and handler fixtures pass exact 90-day eligibility, ETag reuse, stale-image retention, manual precedence and late-result rejection. The browser checks that a refresh does not edit jobs or events. End-to-end stale races through Auth and Storage remain pending. |
| A8 · Customization | Browser and handler fixtures cover upload, emulated paste and permission denial, image rejection, preview cleanup, retry and switching modes. PGlite checks private object policy conditions and atomic commits. Physical clipboard, isolated Storage and device-to-device persistence remain pending. |
| A9 · Privacy and isolation | Browser, handler and SQL fixtures cover opt-out, failed preference reads, stale preferences, sign-out, account switching and two-owner policies. The local Vercel routes reject unauthenticated requests. Two real Supabase sessions, direct object access denial and end-to-end network capture remain pending. |
| A10 · Retention | Browser, SQL and handler fixtures cover retention and reuse, forgetting an unused Company, concurrent-link rejection and cleanup retry. Actual object deletion through isolated Supabase Storage remains pending. |
| A11 · Integration | Handler and SQL fixtures cover legacy and hinted POST, deduplication, scope gating, expiry, revocation, redaction, audit, version preservation for logo changes and 409 without a write audit for real concurrent changes. A real opted-in refresh interleaved with an authenticated HTTP PATCH remains pending. |
| A12 · Consistent presentation | Browser fixtures exercise both board modes, details, editor, Timeline, Schedule and Analytics across German, English, light and dark. CSV and keyboard coverage run separately. Physical touch and drag-preview coverage are pending. |

## Sanitized provider traffic

Request counts below are from assertions on controlled fixtures. The API key header is sent only to its intended Logo.dev API origin. The temporary asset request carries no Authorization header and the temporary URL is discarded. Hunter gets a public domain in the path with no application session or provider credential.

| Fixture | Observed provider requests |
| --- | --- |
| Zalando with a LinkedIn listing | 1 Logo.dev search (`q`, `limit`, `method`), 1 artwork request (`domain`), 1 temporary asset request. The listing host, listing URL and owner ID are absent. |
| Validated Spotify recruiting hint | 0 name searches, 1 artwork request (`domain`), 1 temporary asset request. |
| Unsafe name or unreadable or disabled preference before outbound work | 0 provider requests. |
| Preference changes during name search | 1 search can already be in flight. Its result is rejected and no artwork request follows. |
| Coalesced automatic resolution across two tabs | 1 logical resolution. Hidden or collapsed-only fixture rows do not resolve. |
| Freshness and ETag reuse | SQL makes a visible stale company eligible at 90 days. The Logo.dev handler fixture makes 1 artwork metadata request and 0 asset downloads when the returned ETag is unchanged. The Hunter adapter fixture separately checks the `If-None-Match` header. |
| Primary miss, exhausted credit, rate limit, server error or malformed response | In each fallback fixture, 1 Logo.dev artwork call and 1 Hunter call for the same validated domain. The 402 and 429 cases record the corresponding pause reason. |

The fixtures assert no application position, notes, salary, status, history, session, user identifier or uploaded bytes in provider requests. Controlled upload tests make zero external provider calls. No live application egress capture was available.

## Public provider sample

On 2026-12-23, Hunter requests were made directly to its public domain endpoint with `Accept: image/png, image/webp, image/jpeg`, using no API key or application data. This measures the upstream response only. The app validator accepts static PNG, WebP and JPEG. Both Mercury examples used known domains so they say nothing about name disambiguation.

| Public example | Hunter response and artwork assessment |
| --- | --- |
| `deutschebahn.com` | 200 AVIF. Correct Deutsche Bahn mark. |
| `zalando.com` | 200 AVIF. Correct Zalando mark. The shared LinkedIn listing scenario was tested in the controlled fixture with zero calls to the hiring host. |
| `lemke.berlin` | 200 AVIF. Correct Brauerei Lemke mark. |
| `mercury.com` | 200 AVIF. Correct Mercury mark for that domain. |
| `mercuryinsurance.com` | 200 AVIF. Branded promotional banner with text and photography, unsuitable as a square logo. |
| `example.com`, `example.org`, `example.net` | Repeated 404 text responses. No placeholder fingerprint established. |
| `rollout-miss-127.example.com` and `rollout-miss-127.example.org` | 404 text responses on the first run. |

Thirteen public Hunter requests used no paid or authenticated account. Its documentation describes free fair use and an image placeholder for missing domains. The sampled 404s do not establish that the documented placeholders are stable or that every miss is distinguishable. The editor includes a Hunter link. Its documentation mentions a backlink and public placement above 50,000 requests per day. Public attribution placement and the provider terms applicable to deployment remain to be verified. [Hunter API](https://hunter.io/api/logo)

No Logo.dev secret was available in the isolated environment. The run made zero Logo.dev live API requests and consumed zero Logo.dev credits. Live correct, incorrect, ambiguous and missing outcomes were unmeasured. The Community plan lists $5 monthly API credit, $0.02 per square logo and $0.00001 per search. A 250-call local cap is a ceiling for this deployment, and other usage on the same account reduces the remaining allowance. The app can store API downloads under the documented self-hosting rules. The editor links to Logo.dev behind login. Confirm whether the deployment qualifies as a personal project, or verify a public attribution link if commercial Community terms apply. [Pricing](https://www.logo.dev/pricing) · [Self-hosting](https://www.logo.dev/docs/platform/self-hosting) · [Attribution](https://www.logo.dev/docs/platform/attribution)

## Deployment and rollback

1. Rehearse on an isolated Supabase stack with two synthetic test accounts. Apply the [migrations in order](../README.md#database-setup) through `add_integration_company_website.sql`. Run the [owner-scoped backfill and reconciliation](../README.md#company-identity-backfill-reconciliation-and-rollback) twice, compare round and event snapshots, and repeat provider-disabled CRUD and authenticated Integration/Storage checks against this stack.
2. Deploy the application with `COMPANY_LOGOS_LOOKUP_ENABLED=false`, `COMPANY_LOGOS_LOGO_DEV_ENABLED=false` and `COMPANY_LOGOS_HUNTER_ENABLED=false`. Set server-only `SUPABASE_SERVICE_ROLE_KEY` for logo management and Integration, and `CRON_SECRET` for [cleanup](../api/README.md#scheduled-company-logo-cleanup). Keep the service role and any provider key out of `VITE_*` variables.
3. Check account opt-out from a new session and verify that it stops external discovery, searches and refreshes while saved logos, manual uploads and generated icons are still usable. Review the disclosure in each language.
4. Use a separate, no-overage Logo.dev key for the public-only sample and record dashboard usage before and after the documented cases, including a shared listing host, homonym and known miss. Keep Hunter disabled until supported artwork, stable miss detection and the applicable backlink requirements are verified. Enable approved providers independently only after the remaining release gates pass.
5. For a provider rollback, set its server switch to `false` and redeploy. Set the global lookup switch to `false` to stop both providers and keep private artwork and manual uploads. To show only local monograms, revert the frontend to the monogram release per the [non-destructive rollback instructions](../README.md#company-identity-backfill-reconciliation-and-rollback). Keep private objects, cleanup jobs and saved associations available for recovery.
