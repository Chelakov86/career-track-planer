# Company logo rollout verification

This run covers [#127](https://github.com/Chelakov86/career-track-planer/issues/127) and scenarios A1–A12 in the [Company identity specification](plans/2026-12-15-company-identity-and-logos.md). It tested application revision `9c445ad46296aba59a93613c6ca05c4f60c7db2e` with the regression assertions in this PR. The run used synthetic accounts and public employer samples.

**The initial isolated run left production unchanged.** See [production release #144](#production-release-144) for the later deployment and coverage checks. The [domain and budget fixes](#provider-and-reload-fixes) block the observed Logo.dev false positive. It is a candidate for a separate, controlled personal rollout once automatic purchases are confirmed off. Keep Hunter disabled. Its five employer samples returned unsupported AVIF and the miss samples did not establish reliable placeholder detection.

## Test results

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` and `npm run build` | Passed. Vite reported its large-chunk warning. |
| Initial `npm run test:e2e -- --workers=2 --reporter=json` | Eight independent layout tests passed. Auth setup was blocked before the isolated stack was available. See the completed native Supabase follow-up below. |
| Playwright Chromium with only `e2e/*.{unit,sql}.spec.ts` selected and no auth or web server | 186 passed. Handler dependencies are stubbed. SQL migrations run in local PGlite with two owner identities and Storage policy fixtures. |
| Fixture-backed Playwright browser selection | Chromium desktop 57 passed and 1 skipped. Emulated tablet 50 passed and 8 skipped. Emulated Pixel 5 48 passed and 10 skipped. Skips are profile-specific. The strengthened Chromium outage case also passed in a focused rerun. |
| `vercel dev --local --listen 127.0.0.1:3137` with loopback-only fake Supabase settings and both providers off | `POST` to resolve, search, save and forget and `GET` to cleanup and Integration jobs each returned 401 without a credential. Authenticated route behavior was exercised with handler fixtures. |
| Physical clipboard and touch | Open. No hand-held device was available for OS permission prompts, a native clipboard image or a finger-driven drag. |

For the isolated browser run, use the Chromium, 768 × 1024 tablet and Pixel 5 profiles from [Playwright config](../playwright.config.ts). Start Vite with loopback-only dummy Supabase credentials, use an empty storage state, omit the auth setup dependency and set `TEST_TAILWIND_PATH` to a local copy of the Tailwind script loaded by the app. Select `company(Identity|Logo(Controls|Discovery|Forget|Presentation|Resolution|Upload))\.spec\.ts|job-table-view\.spec\.ts|network-fetches\.spec\.ts`. For the full suite, follow the [test account setup](../README.md#testing) with credentials belonging to the isolated project.

## Isolated Supabase follow-up

The initial run used PGlite and HTTP fixtures because the connected account had no isolated project and the local Docker engine was unavailable. The follow-up tested checkout `381f9b7ff8c652219e14a161888faf26bbb1ccb4` using Supabase CLI 3.8.0 with its [native runtime](https://supabase.com/docs/guides/local-development/docker-and-native-runtimes), PostgreSQL 17 and local Auth, PostgREST and Storage. It used two confirmed synthetic accounts.

The app's migrations assume an existing owner-scoped `jobs` table. The follow-up created that baseline table with owner RLS in the disposable database, then applied the 24 migrations in the documented order. It ran the release backfill against real Postgres and exercised the app with its actual local APIs. The Vercel run used `vercel dev --local`, Node 24.18.0 and a loopback provider fixture to exercise production code paths without contacting external logo providers.

| Follow-up check | Result |
| --- | --- |
| `npm run test:e2e -- --workers=6 --reporter=list,json` | Auth setup passed. The suite recorded 1,124 passes, 135 skips and one Chromium dashboard timeout hovering an invisible funnel bar. That assertion passed in a one-worker Chromium rerun. |
| Job CRUD with both providers off | Passed in Chromium using Vite for the SPA, local Vercel for logo routes and real Supabase for persistence. The account itself allowed lookup. Resolve and search returned `disabled`. A monogram displayed and create, edit, move and delete persisted with zero provider requests. |
| Owner-scoped backfill | Passed. The first run linked 1,001 jobs to one Company. The rerun preserved all 1,001 links and created zero Companies. Row snapshots for 1,001 jobs, 1,001 events and one interview round matched exactly. |
| Supabase sessions and Integration HTTP | Passed. Two independent password sign-ins, cross-owner row denial, exact token scopes, expiry and revocation, redacted create, deduplication and 1,002-row paginated GET with rounds gated by scope. |
| Supabase Storage via Vercel | A fixture-backed resolve stored a private logo. The owner downloaded it, and the other account and an anonymous client could not. The provider received one `domain` query and one asset request. The asset request had no Authorization header. |
| Concurrent Integration PATCH | Passed. A loopback proxy paused the authenticated PostgREST update after it read the job version. An intervening logo refresh changed the Company revision, preserved the full job and event snapshots, and allowed the write. A subsequent race with an authenticated owner edit returned 409 and appended no audit entry. |
| Opt-out, upload and removal | Passed. Opt-out stopped search and resolve with zero fixture calls, preserved the cached image and rejected an older preference revision. Manual upload remained available. A linked Company returned 409 on forget. Deleting its last job retained the Company. Forgetting it when unused removed the Company and the private Storage object. |
| Association and retention races | Passed. Two concurrent authenticated associations reused one Company. A foreign job update matched zero rows. Forget and saved-Company selection raced in real Postgres and recovery left a valid link. |

## Browser and device follow-up

The browser follow-up started from `f1dc09e1990360b9abc2dfae6c885abea1efa966` and included the geometry and drag-preview assertions in this PR. It ran the presentation, resolution and upload Playwright suites with the app's Tailwind script. Chromium desktop passed 10 cases, the emulated 768 × 1024 tablet passed 5, and emulated Pixel 5 passed 7. The 14 profile-specific skips were expected.

| Follow-up check | Result |
| --- | --- |
| Delayed image geometry | Passed. Kanban logo, title, edit and details bounds stayed identical through image decode. Table and mobile-list logo, title, Details and Move bounds stayed identical in German/light and English/dark across the desktop, tablet and Pixel 5 profiles. |
| Touch drag preview | Passed on emulated Pixel 5. The preview remained visible while the original row was hidden and its cooldown expired. No additional resolver request was made until the original row was visible again. |
| Cooldown during scroll and reload | Against isolated Supabase and local Vercel, one fixture provider call recorded a miss and a future retry time. Scrolling the row out of view and back made zero additional resolver or provider calls. Reload made one additional first-party resolver call. It returned the same persisted retry time and made zero additional provider calls. The follow-up below fixes that reload request for the current tab. |
| Browser clipboard and touch input | Passed in Chromium using the Pixel 5 profile. A real Chromium `ClipboardItem` write and the editor's Paste button staged a PNG and saved a private WebP through Vercel and Supabase. An emulated long press, move and drop advanced the application to To Apply, and Supabase stored the new status. |
| Physical clipboard and touch | Pending device access. On an isolated account, copy a test PNG using the device's clipboard, paste and save it from the Company editor, and check the permission-denied path and file-upload fallback. Long-press an application, drag it to the next stage, release and reload to verify the status. Record the device, OS, browser and results. |

## Acceptance evidence

| Scenario | Result and remaining evidence |
| --- | --- |
| A1 · First paint and failure | Browser fixtures distinguish Amazon, Apple and Adobe, handle failed private images and preserve title and action geometry through delayed decode. Real Supabase and local Vercel passed Chromium CRUD with both provider switches off. |
| A2 · Existing data | PGlite passes two-owner backfill and conflict checks. The isolated native Supabase run passes the 1,001-job rerun and preserves exact job, round and event snapshots. |
| A3 · Identity and correction | SQL and browser fixtures exercise matching, separation, shared edits, conflict and stale-write handling. The browser checks persistence after reload and byte-for-byte unchanged desktop CSV for a website-only correction. Real concurrent associations reused one Company. |
| A4 · Creation and editing | Browser fixtures exercise saved suggestions, free text, cancellation, staged edits and upload retry after creation without a duplicate job or event. Physical touch is pending. |
| A5 · Visible work only | Browser fixtures cover duplicates, two tabs, collapsed rows and zero requests from the isolated drag preview. The isolated backend prevented repeat provider work after scroll and reload. After the fix, the same tab reloaded without a resolver request. Two authenticated sessions racing through local Vercel produced one lookup and one asset download. |
| A6 · Provider outcomes | Handler fixtures pass image validation, ambiguity, indexing, timeout, misses, quota, 429 and fallback. Live Hunter fails the format gate in this run. Logo.dev returned five correct employer marks and one false positive. The app now rejects that input and mismatched responses. Total measured spend including follow-ups was 12.007 included credits. |
| A7 · Freshness and races | SQL and handler fixtures pass exact 90-day eligibility, ETag reuse, stale-image retention, manual precedence and late-result rejection. A real refresh against a loopback provider updated the Company while preserving the job version and events during PATCH. Further stale upload and refresh interleavings remain fixture coverage. |
| A8 · Customization | Browser and handler fixtures cover upload, emulated permission denial, image rejection, preview cleanup, retry and switching modes. Chromium's Clipboard API, paste preview, authenticated upload and private read passed against isolated Storage. Physical clipboard and device-to-device persistence remain pending. |
| A9 · Privacy and isolation | Browser, handler and SQL fixtures cover failed preference reads, sign-out and account switching. The native run passed two real sessions, foreign row and object access denial, opt-out and stale preference checks. Local Vercel also exercised real Logo.dev search and artwork requests with synthetic records. See the sanitized counts below. |
| A10 · Retention | Browser and SQL fixtures cover retained Company reuse and cleanup retry. Real Vercel and Storage passed linked forget rejection, retention after job deletion, concurrent relink recovery, removal of an unused Company and object cleanup. |
| A11 · Integration | Handler and SQL fixtures cover legacy and hinted POST. Isolated HTTP passed hinted POST, deduplication, scope gating, expiry, revocation, redaction and audit. A logo-only change allowed the interleaved PATCH. A real job edit returned 409 without a write audit. |
| A12 · Consistent presentation | Browser fixtures exercise both board modes, details, editor, Timeline, Schedule and Analytics across German, English, light and dark. The emulated Pixel 5 demonstrated drag-preview rendering and persisted the stage change after a touch drop. Physical touch remains pending. |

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

The fixtures assert no application position, notes, salary, status, history, session, user identifier or uploaded bytes in provider requests. Controlled upload tests make zero external provider calls. The following live check separately inspected the provider fetch calls from the handlers.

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

### Logo.dev follow-up

On 2026-12-24 at revision `81567f7`, the isolated check had no Logo.dev secret. The server adapter ran with the Authorization header removed. The local hint evaluator discarded a shared LinkedIn jobs URL. In that initial check, only the following public inputs went to `api.logo.dev`.

| Request | Live response | Adapter result |
| --- | --- | --- |
| One `/v2/search` with `q=Zalando`, `limit=5`, `method=match` | 401 | `provider_auth_error` |
| One `/v2/brands/logo` with `domain=zalando.com` | 401 | `provider_auth_error` |

Neither response included `Credits-Charged` or `Credits-Remaining`. No account was authenticated, no asset was fetched and Hunter received zero requests in this follow-up. Neither 401 establishes a missing logo.

#### Authenticated public sample

On 2026-12-24 at `e66fb2e`, an isolated Node harness called the server adapter, hint and search evaluators and image processor directly. It made five searches (`q`, `limit=5`, `method=match`), eleven logo requests (`domain`, including retries), and eight temporary downloads from `img.logo.dev` without Authorization. Separate read-only account checks measured usage. Only the API received the secret. No jobs, sessions, private images or production settings were used. Hunter received zero calls. This check covers the adapter. The later route exercise covers application egress separately.

| Public name | Automatic search decision | Separate domain check and visual inspection |
| --- | --- | --- |
| Deutsche Bahn | Ambiguous. Both `deutschebahn.com` and `db.jobs` matched exactly. | Correct DB mark at `deutschebahn.com`. |
| Zalando | Ambiguous. Five country and global domains matched. The LinkedIn listing yielded no hint and stayed local. | Correct orange mark at `zalando.com`. |
| Brauerei Lemke | Ambiguous. The returned names were Lemke, including the brewery domain. | `lemke.berlin` timed out at five seconds. One retry returned the correct Berlin brewery seal. |
| Mercury | Ambiguous. Five exact homonyms included `mercury.com`. | Correct and distinct marks at `mercury.com` and `mercuryinsurance.com`. |
| Rollout Miss 127 7e391ff2 | Ambiguous. Partial matches only. | `rollout-miss-127-7e391ff2.com` returned 404 twice. Both mapped to missing with no download. |

**Failed miss detection.** Three calls for `rollout-miss-127.example.org` returned 200 ready. All passed the raster checks. The second and third processed WebPs were byte-identical and showed Sendzilla, an unrelated brand. A valid image and ready status alone cannot establish identity. The five real domains yielded five correct marks and zero incorrect marks after retry. The two synthetic domains yielded one incorrect brand and one clean miss. No automatic name search selected a domain. A reliable generic placeholder fingerprint was not established.

**Measured credit use.** The Community account began with 500 included credits and zero purchased. The last search returned `Credits-Remaining: 487.995`. The net cost was **12.005 included credits** (about $0.12), matching six billed domains at two credits each plus five searches at 0.001 each. The unrelated brand cost two credits. Purchased credits stayed at zero. The [credit rules](https://www.logo.dev/docs/platform/credits) distinguish the billing flag from the amount. [Pricing](https://www.logo.dev/pricing) and [API self-hosting](https://www.logo.dev/docs/platform/self-hosting) were checked.

The account endpoint lagged and reported whole credits, eventually showing 487 remaining. The first 404 had a zero charge flag but showed 485.996 remaining. The final search confirmed no net 404 charge. The balance had already dropped by two extra credits after the Lemke timeout. Its retry showed a charge flag of one with no further net decrease. A timeout can therefore coincide with provider spend. Review local reservation release on timeout before relying on the call cap. The dashboard and automatic purchase setting were not independently inspected.

**Attribution passes for personal use.** The owner confirmed personal use on the Community plan. [Logo.dev exempts personal projects](https://www.logo.dev/docs/platform/attribution). Signed-out Chromium loaded the [production homepage](https://career-track-planer.vercel.app/) at `9c445ad` with third-party requests blocked. The German login page returned 200 with no Logo.dev link in HTML or rendered content. The [editor link](../src/components/JobModal.tsx) requires login. If the project becomes commercial on Community, add a visible public link and verify its URL in the provider dashboard.

## Provider and reload fixes

Tested changes through `ce223d8` on 2026-12-24 with an isolated native Supabase stack, all 24 migrations, synthetic password sessions and `vercel dev --local --listen 127.0.0.1:3137`. Production configuration, jobs and images were untouched. Hunter received zero live requests.

**Regression results.** `npx tsc --noEmit` and `npm run build` passed with the existing Vite chunk-size warning. The browser build did not contain the Logo.dev secret. All 191 Chromium unit and SQL checks passed on the final code.

The isolated `npm run test:e2e -- --workers=6 --reporter=list` run had 1,138 passes, 139 skips and one Chromium timeout at `e2e/dashboard.spec.ts:101`. The first funnel bar was invisible during hover. That previously observed test passed on its own with one worker. The full run included the browser cooldown and timeout fixes. It started before the stricter response metadata check. Only the server adapter and its two unit test files changed afterward. A separate rerun of both files under all three project names gave 46 passes and 50 skips. The full run was not repeated after that change.

**Domain checks.** Seven read-only repeats of the [Logo.dev artwork metadata request](https://www.logo.dev/docs/api-reference/logos/get-a-logo) used zero additional credits. The five real employers had exact direct domain matches. Both probes of the bad subdomain reported `example.org` in `metadata.resolution.value`. The app now rejects the three reserved example zones and their subdomains before provider lookup. Ready responses must also report a direct match to the requested domain before download or ETag reuse. Tests reject absent metadata, a parent domain, an indirect lookup and a name result with one API call and no download. Legitimate aliases can consequently keep a monogram or the previous logo. The provider can still supply incorrect art for an exact match. Visual correctness cannot be inferred from metadata alone.

**Budget.** Explicit search, automatic search and artwork now retain the local call reservation on timeout or network failure after dispatch. A request blocked before dispatch does not spend the reservation. Four regression cases failed before the fix and passed afterward. The local cap counts requests conservatively and does not replace checking billing settings.

**Live application requests.** A temporary wrapper around the handlers' provider fetch dependency checked the destination, exact public query, GET method, absence of a body and allowed headers before forwarding. It recorded field names, status and credit headers only. A synthetic job contained a LinkedIn listing, position, notes and salary. Only Zalando and `zalando.com` were allowed lookup values.

| Exercise | Sanitized results |
| --- | --- |
| First pass with explicit search | One search returned candidates. Two sessions resolving one confirmed Company concurrently returned pending and ready with one metadata request and one asset download. Private storage succeeded. |
| Second pass with automatic search and strict metadata checks | One name search returned ambiguous and downloaded nothing. The separate confirmed-domain race again produced one pending and one ready response, one metadata request, one asset download and a private logo. |
| Both passes | Two searches in total (`q`, `limit`, `method`) and two metadata calls (`domain`) sent Accept and the provider Authorization header. Both temporary asset requests sent only Accept among application-supplied headers. No application session, identifier, job field beyond the permitted lookup or uploaded bytes were forwarded. |
| Reserved and opted-out inputs | Each pass rejected the reserved search with 400, deferred the previously stored reserved domain and returned disabled for both opted-out routes. These cases generated zero provider requests. |
| Credit reconciliation | The two searches used 0.002 included credits. Repeat artwork requests had zero charge. The final header showed 487.993 of the original 500 credits remaining. |

**Reload and race verification.** The tab saves only finite deadlines, owner and Company identifiers and revision keys in session storage on page hide. Restricted storage falls back to the server cooldown. Chromium against Vite, local Vercel and Supabase observed one deferred response with a future retry time and zero additional requests on reload. The browser regression also checks that changing the Company revision allows another lookup. Other tabs and devices still rely on server coordination. Clipboard and touch on physical devices remain unverified.

## Deployment and rollback

1. Rehearse on an isolated Supabase stack with two synthetic test accounts. Apply the [migrations in order](../README.md#database-setup) through `preserve_company_logo_retries_on_disconnect.sql`. Run the [owner-scoped backfill and reconciliation](../README.md#company-identity-backfill-reconciliation-and-rollback) twice, compare round and event snapshots, and repeat provider-disabled CRUD and authenticated Integration/Storage checks against this stack.
2. Deploy the application with `COMPANY_LOGOS_LOOKUP_ENABLED=false`, `COMPANY_LOGOS_LOGO_DEV_ENABLED=false` and `COMPANY_LOGOS_HUNTER_ENABLED=false`. Use Vercel Fluid Compute for the resolver's 90-second limit. Set server-only `SUPABASE_SERVICE_ROLE_KEY` for logo management and Integration, and `CRON_SECRET` for [cleanup](../api/README.md#scheduled-company-logo-cleanup). Keep the service role and any provider key out of `VITE_*` variables.
3. Check account opt-out from a new session and verify that it stops external discovery, searches and refreshes while saved logos, manual uploads and generated icons are still usable. Review the disclosure in each language.
4. Before a separate Logo.dev rollout, verify automatic purchases are off, set a conservative call cap for the shared account and recheck the public sample and balances on the target build. Keep Hunter disabled until supported artwork, stable miss detection and the applicable backlink requirements are verified. Enable approved providers independently only after the remaining release gates pass.
5. For a provider rollback, set its server switch to `false` and redeploy. Set the global lookup switch to `false` to stop both providers and keep private artwork and manual uploads. To show only local monograms, revert the frontend to the monogram release per the [non-destructive rollback instructions](../README.md#company-identity-backfill-reconciliation-and-rollback). Keep private objects, cleanup jobs and saved associations available for recovery.


## Checking Logo.dev timeout diagnostics

In Vercel Runtime Logs, filter for `company_logo_provider_timeout` on `/api/company-logos/resolve` and `/api/company-logos/search`. If the deadline expires during the final database check before dispatch, the event is `company_logo_dispatch_check_timeout` and omits the `provider` field. Both warnings include `stage`, `elapsedMs` and `timeoutMs`. The stage is `brand_search`, `logo_metadata` or `image_download`. The normal threshold is 10,000 ms. The warnings exclude request content, URLs, domains, credentials, identifiers and response bodies.

The resolver keeps the `provider_timeout` error code and ordinary deferred retry behavior. A disconnected manual refresh preserves the previous attempt count and cooldown or miss suppression. A completed manual retry starts a fresh retry sequence. An observed client disconnect, opt-out, network error or rate limit follows its own path and emits no timeout warning unless a request actually reaches the deadline. The shared monthly counter retains the reservation for a dispatched timeout. A timeout before dispatch refunds it. Asset transfers share their preceding metadata request's reservation.

Use the stubbed company-logo tests to exercise timeouts. Review the matching and timeout changes together before coordinating the separate production verification in #144.

## Production release #144

On 2026-12-26, production migration 25 was applied in one transaction on the existing Supabase project. Both logo resolution RPCs and their service-only grants were verified. Vercel then redeployed `ec3754cfb2f383483cadc35b95b6ef743407c848` with a one-time override of the Ignored Build Step. The [production deployment](https://vercel.com/vladislav-chelakovs-projects/career-track-planer/Ht7cMh9NMREnbPjH2LHxQGXR9KaD) reached Ready and served `career-track-planer.vercel.app`. Automatic builds remain set to **Only build pre-production**.

Preflight verified production-only logo lookup, Logo.dev enabled with a production-scoped secret, Hunter disabled, Fluid Compute enabled, and a shared cap of 250 app calls per UTC month. The preceding isolated PostgreSQL 17 rehearsal applied and reapplied migration 25, preserved the existing data and cooldown, verified refund and retry behavior, and dry-ran the rollback. TypeScript, the build and the merged revision's Chromium logo checks passed with 101 tests, five skips and the reproduced baseline first-paint timeout excluded.

| Latest resolution state | Before migration, 17:42 UTC | After live verification, 17:58 UTC |
| --- | ---: | ---: |
| Attempted Companies | 27 | 36 |
| Untouched Companies | 165 | 156 |
| Ready | 6 | 13 |
| Ambiguous | 12 | 20 |
| Missing | 0 | 0 |
| Provider timeout | 8 | 2 |
| Provider domain mismatch | 1 | 1 |

These are snapshots of the latest stored outcomes for the same 192 Companies, excluding the release test account. Normal traffic continued. At 17:48 UTC, after the migration and before the redeploy, the same 27 attempted Companies already showed 10 ready, 12 ambiguous, four timeouts and one mismatch. The before-and-after counts therefore do not isolate the effect of this release. Ready records artwork availability. Visual correctness was checked separately in the bounded sample.

| Production test-account check | Result |
| --- | --- |
| Zalando with a confirmed website | The stored artwork matched the orange Zalando mark. A repeated resolution returned the same cached path and verification timestamp. |
| Mercury without a confirmed website | Five suggestions were returned and the monogram was retained. A repeat returned the same suggestions. Selecting `mercury.com` explicitly returned the correct Mercury mark. |
| Private storage and reload | The owner downloaded both logos and anonymous requests were denied. In a clean Chromium context restricted to the two test Job Applications, both cached logos rendered before and after reload, with zero resolver or search requests. |
| Unsafe input and opt-out | Explicit lookup rejected a reserved example domain. Both search and resolution returned disabled for the opted-out test account. Direct metadata mismatch and the three timeout diagnostic stages passed controlled tests. No mismatch or timeout was observed in the live test sample. |
| Cleanup | Both disposable Job Applications, Companies and logo objects were removed. The test account's original preference state was restored and its test session was revoked. |

The two test fixtures exercised three Logo.dev app calls by request path, consisting of one brand search and two artwork metadata lookups. The shared app counter advanced from 36 to 59 across the release window and from 48 to 59 during the live checks, leaving **191 of 250** calls. These counters include concurrent production traffic. The Logo.dev billing screen moved from 29 to 47 of 500 included credits used, leaving about **453** included credits on the rounded display. Purchased credits remained zero and pay-as-you-go was off. The billing difference is account-wide and cannot be attributed to the test fixtures alone.

For application rollback, use the [previous production deployment](https://vercel.com/vladislav-chelakovs-projects/career-track-planer/CDWeDqBp2z5BqCfeBAWDeYZpDS7p) at `85371254b25f694dc0ba7d0d0ba7ee45ebed2a7d` and verify the live alias after rollback. Recheck the Ignored Build Step before subsequent pushes. If SQL rollback is required, restore only the pre-migration definitions and grants for `release_company_logo_claim` and `retry_company_logo_resolution` from migration 20, then drop `company_logo_resolutions.manual_retry_claim_token` in the same transaction. The isolated dry run verified that this restores the earlier table shape and RPCs while preserving existing rows. Keep stored artwork, preferences, quota counters and cooldowns during rollback.

Keep [#144](https://github.com/Chelakov86/career-track-planer/issues/144) open until a follow-up snapshot under normal usage checks timeout counts by stage, domain mismatches, and remaining app quota and provider credits.

### Pre-reset production check

On 2026-12-27 from 08:29 to 08:33 UTC, one live brand search returned the app's provider-limit message. The December app counter stayed at 250 of 250 and no resolution rows changed in the original 192-company cohort. The cohort had 50 saved logos, 18 stored timeouts, and two stored domain mismatches. Two sampled saved logos matched official brand artwork. The sampled mismatch and ambiguous case displayed monograms.

Vercel logged zero provider or pre-dispatch deadline warnings for `brand_search`, `logo_metadata`, or `image_download` in the check window. The blocked search did not exercise the provider, so this window cannot establish timeout behavior during ordinary traffic. The December 26 bulk population run logged 18 provider timeouts at `logo_metadata` and zero at the other two stages. At the pre-reset check, Logo.dev showed 125 of 500 credits used, pay-as-you-go was off, and Vercel's Ignored Build Step was **Only build pre-production**. The app quota renews at 00:00 UTC on 2027-01-01. The ordinary-traffic follow-up remains pending.

### Bounded live check with a temporary cap

On 2026-12-27, the production-only cap was raised to 260 for the [temporary deployment](https://vercel.com/vladislav-chelakovs-projects/career-track-planer/FfPjaj8CYCPYYnHSwrUNo9mdkVvv), which served the live alias from 10:55:31 to 10:57:59 UTC. The live search returned candidates, and the original 192-company cohort gained one saved logo, bringing the total to 51. The new artwork matched the employer's website and rendered after reload. The cohort still had 18 stored timeouts and two domain mismatches. Runtime warnings for dispatched calls totaled zero at `brand_search`, one at `logo_metadata`, and zero at `image_download`, with zero pre-dispatch warnings. The shared counter moved from 250 to 255. Logo.dev showed 127 of 500 credits used, up from 125 on the rounded billing display, with pay-as-you-go off.

The [restoring deployment](https://vercel.com/vladislav-chelakovs-projects/career-track-planer/CFSAYqMXPNoXzecMxo6r1a7eeJe4) returned the live cap to 250 on the same release revision. A subsequent search returned the provider-limit message and the monthly counter remained 255. The project-wide Ignored Build Step stayed at **Only build pre-production**. #144 remains open for an ordinary-traffic sample.

### Production coverage check on 2026-12-27

The owner-approved population run used the [temporary deployment](https://vercel.com/vladislav-chelakovs-projects/career-track-planer/J2nmttdRFNAptcTDhS3ig86C9fJv) with a 425-call ceiling. The [restored production deployment](https://vercel.com/vladislav-chelakovs-projects/career-track-planer/EaJdQKG19m9EGAKaNNSJbDTAvsN2) serves the same application revision `ec3754c` with the production setting back at 250. Both builds used a deployment-specific override for the ignored build step. The shared counter moved from 255 to 384, leaving no December app calls. Logo.dev showed 313 of 500 included credits used, up from 127, with pay-as-you-go disabled. The provider billing cycle and the UTC app counter reset separately.

Coverage rose from 51 to 192 Companies. Reviewed domains were recorded as unconfirmed agent hints for automatic lookup. The resolver supplied 146 Companies in total. The owner approved private uploads for the remaining 46, including timeouts and rejected matches. These uploads stay in place until the owner changes the logo mode. All 197 linked applications referenced existing owner-scoped Storage objects. No job row was updated during the run. A browser reload verified visible images. Storage coverage does not measure automatic matching accuracy.

TypeScript and the production build passed with the existing chunk-size warning. With the app's Tailwind script, Chromium passed 105 checks with two skips, including a pass for the previously failing first-paint case. Mobile and tablet together passed 31 checks with 79 skips. Exclude this population window from the ordinary-traffic follow-up for #144. The uploads replace earlier resolution states, so use runtime logs for timeout counts.
