# Company identity and logos

**Product and technical specification · 15 December 2026 · Agreed feature scope**

A job seeker should recognize an employer at a glance, including when a Job Application came from a recruitment platform or has no link. Adding an application still requires only the company and position. Logo discovery, storage and correction must never be prerequisites for tracking a job.

The product decisions below come from the design interview. The schema, API shapes, limits, matching thresholds and operational timings other than the 90-day refresh are proposed implementation defaults. This document describes the intended feature. No migration or external lookup runs as part of this plan.

[Experience](#experience) · [Identity rules](#identity-rules) · [Lookup and privacy](#lookup-privacy-and-storage) · [Technical design](#technical-design) · [Acceptance](#acceptance-and-verification) · [Delivery](#delivery-sequence)

## Problem and outcome

[JobCard](../../src/components/JobCard.tsx) currently picks both the letter and color from the first character. Amazon, Apple and Adobe can look identical. The existing job link opens the listing and can point to LinkedIn, StepStone or a recruiting system. Its host alone cannot identify the employer.

Introduce a **Company**, the employer identity saved by one account and reusable across its Job Applications. A Company holds a display name, an optional website domain and a logo preference. Each application keeps its original company text. Choosing one logo for Microsoft updates every linked application, including future ones. Correcting a single mislinked application leaves all other applications alone.

**Success means** the board is immediately usable with all external requests blocked, repeated companies look consistent across views, incorrect matches can be fixed once, and no lookup changes the application history. Provider coverage is a measured outcome. No minimum coverage is assumed.

## User stories

1. As a job seeker, I want a recognizable employer logo beside the position, so that I can scan a crowded board quickly.
2. As a job seeker, I want a distinctive monogram immediately, so that companies remain recognizable while images load or are unavailable.
3. As a returning user, I want my existing applications to gain logos as I browse, so that I can keep working without a manual import.
4. As a job seeker, I want to save a company name with a job-board link or no link, so that I can track an opportunity before finding its website.
5. As a repeat applicant, I want suggestions from my saved companies, so that I can reuse an employer without retyping its details.
6. As a job seeker, I want ambiguous matches to wait for my choice, so that a similarly named employer does not get the wrong logo.
7. As a job seeker, I want to correct a website or choose a match once, so that all applications for that employer stay consistent.
8. As a job seeker, I want to separate one incorrectly grouped application, so that I can track two different employers with the same name.
9. As a job seeker, I want to upload or paste a logo, so that smaller employers and custom branding are supported.
10. As a job seeker, I want to choose a generated icon or restore automatic lookup, so that I control what replaces a mistaken logo.
11. As a job seeker, I want to cancel an edit, so that experimenting with a logo never changes other applications by accident.
12. As a privacy-conscious user, I want to see what leaves my account and disable lookups, so that I can keep using stored and local images privately.
13. As a returning applicant, I want the employer remembered after deleting my last application and a way to forget it, so that I control what is retained.
14. As a job seeker, I want a working logo to survive a failed refresh and an option to retry, so that temporary outages do not disrupt my workflow.
15. As a job seeker, I want the same identity in every application view, so that I can connect interviews and past activity to the right employer.
16. As a keyboard, touch or screen reader user, I want accessible controls and readable company text in either language and theme, so that I can complete the same tasks without relying on an image.
17. As an integration user, I want my agent to optionally supply an employer website, so that imported applications benefit from matching without granting the agent new permissions.
18. As an account owner, I want my logos, preferences and company suggestions isolated, so that another account cannot access or change them.

## Experience

### Recognizing the employer

| Surface | Presentation |
| --- | --- |
| Kanban and drag preview | 36 × 36 CSS pixels, 8px corners, 1px subtle border. Keep position first, company and location beneath it. |
| Application details and editor | 36px beside the company. Show a larger preview only inside the expanded controls. |
| Table, including compact mobile rows | 24px beside the existing company text. Keep sorting and row actions unchanged. |
| Timeline, Schedule, Analytics | 24px alongside existing employer labels in application lists, activity and interview entries. Preserve event icons, charts and status markers. |
| Saved company suggestions | 24px, name and available domain. Use saved images or monograms without initiating discovery. |

Use one shared `CompanyLogo` component. Reserve the full box on first paint. Center the complete image with padding on a light backing in either theme. Display the monogram until a valid image decodes. Keep the last working image during refresh. Handle broken images without a broken-image glyph, spinner, jump or repeated requests. The image is decorative beside visible company text, has empty alternative text and cannot be dragged or focused. Preserve the position link, card actions, keyboard navigation, touch movement and drag preview.

For a fallback, use the first letters of the first two words or the first two letters of a single word, respecting Unicode graphemes. Examples are **DB** for Deutsche Bahn, **AM** for Amazon, **AP** for Apple and **AD** for Adobe. Keep one usable character for a one-character name and use a neutral building icon for empty or unreadable legacy values. Derive a stable color and subtle geometric motif from the full normalized Company name, independent of status, locale, theme and render order. Use muted tints with at least 4.5:1 text contrast. Keep this visual variation inside the tile. Preserve [the existing design system](../../DESIGN.md) for all surrounding surfaces, rails and badges.

### Creating, correcting and forgetting

1. **Enter a company.** Keep free text and the existing required fields in [JobModal](../../src/components/JobModal.tsx). Offer locally filtered, account-owned suggestions, including retained companies. Arrow keys navigate, Enter selects, Escape closes suggestions before the modal, and Tab permits free text. Clear a stale selection when the user changes its name. No external typeahead.
2. **Expand Company logo & website.** Show an optional website separate from the job link, a preview, the current source, and controls for finding or refreshing a logo, choosing a suggested domain, uploading, pasting, using a generated icon and restoring automatic lookup. Distinguish a known company with a missing logo from an ambiguous employer. Show candidate names and domains without fetching their third-party images.
3. **Choose the scope.** Explain how many applications share the Company before saving an identity change. A website correction, selected logo or manual preference affects that Company. Selecting a different saved Company or choosing a separate employer changes only the current application's association. Changing the application name never silently renames a shared Company.
4. **Save or cancel.** Stage choices locally, include them in the existing unsaved-changes guard and release temporary previews on exit. Explicit search can send a query before Save and must say so. Cancel discards pending changes. Save application fields first when changed. A subsequent image failure preserves the saved application and previous valid image, shows a localized inline error and offers a logo-only retry. Never create a second job on retry. Saving only a logo bypasses the job edit path.
5. **Manage privacy and retention.** Put a Company logos control alongside sidebar preferences, reachable in collapsed and mobile layouts. Explain provider names, outgoing data, default-on lookup and how to switch it off. Include a small list limited to unused saved companies with a confirmed **Forget** action. Recheck that no applications reference the Company before deletion. Remove its suggestions, stored logo, pending work and metadata. Deleting a Job Application alone retains the Company.

All copy, including errors, scope notices, keyboard labels and provider disclosures, goes in [src/constants.ts](../../src/constants.ts) in German and English. Default to German. Respect existing modal focus management, touch targets and dark mode. Upload remains available when the browser denies clipboard access. Only handle a paste in the logo control or after an explicit paste action.

## Identity rules

Keep **linking an application to a saved Company** separate from **finding the artwork for that Company**. Provider results can supply artwork. They cannot merge records, alter application text or establish a confirmed domain on their own.

Normalize names with Unicode NFC, trimmed and collapsed whitespace and consistent case conversion. Retain punctuation, legal suffixes and original spelling for display. Normalize websites to a lowercase ASCII hostname, stripping a leading `www.`, trailing dot, path, query and fragment. Accept bare public domains and HTTP(S) URLs. Reject credentials, IP addresses, local or private hosts, nonstandard ports, invalid domains and known shared hiring hosts as employer websites. A listing URL on such a platform remains a valid job link.

Apply these rules in order within one account.

| Evidence | Decision |
| --- | --- |
| Explicit saved selection or an unchanged existing association | Keep that Company. Explicitly separating an employer creates a distinct identity. |
| Exact, unique confirmed domain with compatible name or a previously confirmed association | Reuse the Company. A different name on the same corporate domain requires a choice before grouping. |
| One normalized name match without contradictory evidence | Reuse it. Preserve its confirmed domain and manual preference. |
| Multiple matches, incompatible domains, or name and domain pointing to different records | Link the application to a new Company flagged for review. Show a monogram and pause automatic lookup until the user resolves the conflict in the editor. Never choose by popularity or merge in the background. |
| No match | Create an account-owned Company. Do not infer identity by fuzzy similarity. |

A confirmed domain comes from the user's saved website or explicit candidate selection. An agent's website and a job link are hints. Only consider a listing host when it plausibly belongs to the employer. Ignore shared hosts including LinkedIn, Indeed, StepStone, Greenhouse, Lever and Workday and their subdomains. Use public suffix aware domain handling and require agreement between the employer name and site or independent corroboration from search. Never derive a company domain by blindly appending a suffix.

| Example | Expected result |
| --- | --- |
| ` Microsoft ` and `microsoft` with no conflicting website | One Company. Keep both applications' stored text. |
| Zalando with a LinkedIn listing | Search for Zalando if allowed. Never show the platform's logo. |
| Spotify with a separate recruiting site | Prefer a confirmed site. Otherwise validate by name before using the recruiting domain. |
| Mercury with multiple plausible matches | Monogram and candidate choices. Saving remains possible. |
| Two distinct employers called Mercury with different confirmed sites | Separate Companies. Future name-only applications need disambiguation. |
| Google GmbH and Google Cloud on a shared domain | Suggest the related Company. Preserve separate identities until the user chooses. |

## Lookup, privacy and storage

### From first paint to a saved logo

1. Render locally. Read account preferences and Company metadata independently of the jobs and Event Log requests. If permission state cannot be read, skip external work. A successfully read, absent preference means the default is enabled.
2. Reuse an uploaded image, forced monogram or saved provider image. Never automatically replace a manual choice. An explicitly chosen domain remains fixed during future artwork refreshes. Restoring automatic mode explicitly releases a manual image or monogram preference.
3. Request automatic work only for a persisted Company visible in a foreground view. Skip hidden rows, collapsed groups, drag previews, duplicate instances and temporary job IDs. Coalesce by account and Company, including concurrent views and tabs. Recheck ownership, preference, version, current link and eligibility on the server before calling a provider.
4. Prefer a confirmed domain, then a reliable employer domain hint, then a unique exact normalized name from [Logo.dev Search](https://www.logo.dev/products/brand-search-api). Search sends only the sanitized saved company name and returns up to five candidates.
   - For provider comparison, recognize trailing German legal forms such as GmbH, AG and GmbH & Co. KG, including punctuation and spacing variants. The fallback needs a distinctive shared base and a compatible registrable domain. It pauses for review when explicit legal forms differ or employer evidence conflicts. The comparison leaves stored names, Company identity, links and Application Events intact.
   - In manual suggestions, rank explicit parenthesized aliases, whole-word shortened brands, initials and partial abbreviations by their name relationship. Automatically select a shortened brand only when an explicit alias, a compatible domain and a separately supplied employer hint agree. Inferred abbreviations and shortened words remain suggestions for manual review.
   - When multiple registrable domains compete, independent employer evidence can identify one domain. A validated employer domain remains evidence after a logo miss. Keep competing country domains in manual review. A dedicated recruiting domain can still fall back to the employer’s website. Locale, job location, a country suffix and provider rank carry no authority. Keep homonyms, possible group subsidiaries and conflicting hints available for manual review with the monogram.
   - Reuse the bounded candidate list for existing ambiguous Companies. Scrolling and reloading do not rerun searches. The editor's explicit search can request fresh suggestions under the shared quota. If the search encounters a temporary failure, the saved choices stay available. Regular explicit resolution retry can bypass a missing or deferred cooldown and uses the same matching and metadata checks.
5. Fetch the square logo from Logo.dev for the resolved domain. Use Hunter only for that same validated domain if the primary image is missing, unavailable or out of free credits. A failed name search supplies no domain for Hunter. Reject invalid bytes, empty responses and detectable placeholders. Keep the previous image or local monogram on failure.
6. Store the validated image privately, publish its new version to all linked views and invalidate the old preview. A late response cannot overwrite a manual choice, a more recent correction, a changed privacy preference or a forgotten Company.

**Refresh and failure defaults**

| Condition | Behavior |
| --- | --- |
| Provider image verified less than 90 days ago | Serve it from private storage. No lookup. |
| At least 90 days old and visible | Refresh in the background when enabled and within quota. Reuse unchanged content and advance the verification date. |
| Temporary failure or indexing in progress | Retry on a subsequent eligible view after 15 minutes, then 24 hours, then 7 days. After three retries wait for manual retry or changed evidence. Respect longer provider delays. |
| Missing logo or empty search | Suppress repeated misses for 30 days. Recheck on visibility afterward or when a new domain is supplied. |
| Ambiguous identity | Reuse saved candidates and keep the monogram. The editor supports manual selection and an explicit, quota-limited search. |
| Rate limit or exhausted credits | Honor the rate limit or pause that provider until allowance renewal. Manual retries respect the same limits. No paid overages. |
| Automatic lookup off | Disable all external discovery, searches and refreshes. Keep saved images, upload, paste and local monograms usable. Ignore late results and explain how to re-enable lookup. |

Use a short, expiring server-side claim per Company and bounded concurrency. Allow two simultaneous resolutions per account. Logo.dev brand search, logo metadata and image transfer each have a 10-second deadline covering headers, permitted redirects and body reads. Automatic lookup and explicit refresh share these deadlines. Hunter stays disabled for the rollout and retains its separate five-second timeout. Persist retry eligibility across reloads. A manual retry bypasses only the ordinary failure cooldown. A confirmed change of domain invalidates provider artwork for the old domain. It never discards an upload or forced monogram unless the user explicitly changes that preference. A routine failed refresh for an unchanged domain keeps its last good image.

The longest Logo.dev-only resolution path downloads the asset for a listing hint, then uses brand search to correct the hint after a miss and fetches metadata and artwork for the corrected domain. That allows up to 50 seconds of provider work. If Hunter is enabled it can add two 5-second fallback calls. The resolver has a 90-second Vercel execution limit and a 105-second server claim. The browser uses the same 105-second cross-tab lease. Explicit search allows 10 seconds for provider work within a 25-second Vercel function limit. Authentication, database, image processing and Storage operations use the remaining function time. Browser resolution cancellation for an account or preference change still invalidates late results. When the runtime reports a client disconnect, the server aborts the provider request and settles the reservation according to whether the request was dispatched. The disconnect does not consume an automatic retry.

### Provider contracts and costs

- [Logo.dev self-hosting](https://www.logo.dev/docs/platform/self-hosting) permits storage through its server API. Use `GET /v2/brands/logo` and the temporary download URL, retain the ETag and discard the URL. Do not copy images from the public CDN or use search-result image URLs as downloads.
- [Logo.dev pricing](https://www.logo.dev/pricing) lists $5 monthly API credit on Community and $0.02 per square logo at review time. That is at most 250 such calls if used exclusively for logos. Searches and refreshes also consume the shared allowance. CDN request counts are a separate budget. Keep pay-as-you-go disabled and handle exhausted credits without purchasing more.
- [Hunter Logo API](https://hunter.io/api/logo) accepts domains and encourages caching. It can return a placeholder on a miss. Verify the fallback against known missing domains before enabling it. If a valid logo cannot be distinguished reliably, keep the monogram. Include a Hunter credit link and follow [Logo.dev attribution guidance](https://www.logo.dev/pricing) for the deployment.
- Keep provider selection server-side and independently switchable. Recheck terms, free allowances, attribution placement and placeholder behavior before rollout. Live coverage remains unverified.

Limit the lookup data sent to providers to the employer name for search or a public domain for artwork. Strip URLs and reject input resembling contact information or pasted notes before search. Never send the listing URL, position, notes, salary, status, user identifiers, user session, uploaded images or job history. Explain that providers can log lookups, as described in [Logo.dev's privacy policy](https://www.logo.dev/legal/privacy) and Hunter's terms. Keep secrets, signed URLs and lookup values out of logs. Record only operational outcomes and aggregate counts.

## Technical design

### Application boundaries

| Area | Responsibility |
| --- | --- |
| [AppContent](../../src/App.tsx) and a shared company hook | Own account-scoped Company metadata, job-to-company associations, preferences, image cache and the visible-company queue across protected routes. Clear work and revoke object URLs on sign-out or account change. |
| [useJobs](../../src/hooks/useJobs.ts) and [JobBoard](../../src/components/JobBoard.tsx) | Keep optimistic job writes, rollback, status transport fields and server IDs. Return the persisted ID to the save flow so optional image changes target the correct record. |
| [JobModal](../../src/components/JobModal.tsx) and [Sidebar](../../src/components/Sidebar.tsx) | Manage staged company choices and account controls respectively. Distinguish application save failures from artwork failures. |
| Shared presentation and client service | Render the same Company by durable job ID across JobCard, JobTableView, JobModal, TimelineView, ScheduleView, Dashboard and AnalyticsJobList. Keep provider calls out of components. |
| Vercel functions under `api/` | Authenticate the owner, enforce preferences and limits, resolve provider results, process images and perform constrained private storage operations. |
| [Integration handler](../../api/integration/jobs.ts) and [validation](../../api/utils/integration.ts) | Accept the optional website on create. Maintain the existing Integration Token boundary and response allowlist. |

Keep `JobApplication.company` as display text for search, ordering, CSV export and integration compatibility. Map database fields to camelCase at the hook boundary. Resolve a Company by job ID without attaching private storage fields to job payloads. Fetch company summaries and associations in batches with exact counts and stable ordering, using [fetchAllRows](../../src/lib/fetchAllRows.ts) where its ID contract applies. Fetch image bytes only on demand. A partial response must never drive duplicate creation or forgetting. Refresh metadata after changes and on tab return. Keep failed company loads separate from job and activity errors.

### Persistence and rollout

Use additive, manually applied SQL files in [migrations](../../migrations). Verify actual job key types, trigger definitions and existing storage policies before applying to the target project.

| Proposed relation | Required data and constraints |
| --- | --- |
| `companies` | UUID ID, owning `user_id`, display and normalized names, optional website domain and provenance, logo mode (automatic, uploaded, generated), optional provider, object path, ETag, verification time, revision and timestamps. Index owner with normalized name and owner with domain. Allow genuine homonyms and shared corporate domains. |
| `job_companies` | One association per job, with unique `job_id`, `user_id`, `company_id`, a normalized application name snapshot, a review flag and an optional application-specific domain hint. Enforce same-owner composite foreign keys to jobs and companies, adding matching unique keys as needed. Cascade link deletion from jobs and restrict deletion of referenced companies. Index owner and Company for usage checks. |
| `company_logo_preferences` | One row per account with lookup enabled flag and revision. An owner may change only their own preference. |
| Private resolution state | Per-owner and Company claim expiry, attempt count, last outcome, next eligible time and bounded candidate name/domain pairs. Keep provider budgets and cleanup work server-only. Never store raw provider payloads. |

**Why a link table?** The existing [job version trigger](../../migrations/add_job_updated_at.sql) changes `updated_at` on every job update. A separate association lets the migration and subsequent logo corrections leave the version used by integration PATCH untouched. [ADR-0001](../adr/0001-application-event-log.md) continues to govern Application Events. Never write events from company logic, change historical dates or bump the jobs revision for artwork. Timeline and Analytics render the current identity beside the existing facts.

1. Enable owner-scoped RLS, restrict grants, enforce owner equality on both link endpoints, and provision a private `company-logos` bucket. Include `user_id` filters in addition to policy checks. Server-managed provider fields and claims cannot be set by browser clients. Deny anonymous access.
2. Use one transactional database operation to associate a persisted job with a Company. Accept the job ID, expected name, optional domain hint and either automatic matching, a chosen Company ID or an explicit request to separate. Return the resulting Company ID, revision and review state. Verify job ownership and expected company text, validate any explicit selection, serialize same-owner identity matching and re-read candidates before creating anything. Make repeat calls idempotent. Guard manual changes with the current association and Company revision. Automatic repair must never override an explicit choice.
3. Invoke association after a successful creation from either client, or an employer change in the UI. Reassigning a job without changing its text also uses this operation directly. A failed job write creates no Company. On an association failure keep the job, surface a recoverable warning in the UI and retry unresolved associations on the next load. For older clients, detect missing links or a changed employer using a snapshot of the linked normalized application name. Until repaired, show the application's own monogram and suppress discovery for a stale association.
4. Backfill existing jobs by owner and normalized name using the same rules, leaving contradictory or indistinguishable employers available for correction. Skip already valid links on rerun. Skip empty legacy company names. Make no external requests during migration. Compare job IDs, dates, status, row versions, Interview Rounds and Application Events before and after. Verify all eligible jobs have a valid same-owner link or an explicitly recorded reason for review.
5. Roll out the local renderer first. Deploy database changes before dependent clients. Keep outbound requests disabled at deployment level until privacy controls, authentication, quotas and storage policies pass verification. Roll back by disabling external work and reverting to the local renderer. Preserve saved assets, links and original job text. No destructive rollback is required.

### Server and image contract

Use authenticated same-origin requests with verified Supabase user sessions. Derive the owner from the session and recheck each record on the server. Integration Tokens grant no access to these operations. Return private responses with `Cache-Control: no-store`. Keep `LOGO_DEV_SECRET_KEY` and any service-role credentials exclusively in server configuration. Document variable names without secret values in the setup instructions.

| Proposed operation | Input and observable result |
| --- | --- |
| `POST /api/company-logos/resolve` | Company ID, expected revision and automatic or explicit refresh intent. Return the current outcome (ready, pending, ambiguous, missing, disabled or deferred), revision and retry time when relevant. A pending claim must expire if its worker stops. |
| `POST /api/company-logos/search` | Explicit user action with a validated company name or website, including an unsaved draft. Return at most five candidate names and domains. Confirmed selection of a candidate sets the domain only on Save. Do not persist a draft or send typed keystrokes. |
| `POST /api/company-logos/save` | Company ID, expected revision and one explicit choice of domain, uploaded image, generated mode or restored automatic mode. Return updated metadata. Domain selection schedules discovery only when allowed. To replace a manual image with a provider result, require explicit restoration of automatic mode. |
| `POST /api/company-logos/forget` | Unused Company ID and expected revision. Recheck references in the deletion transaction, invalidate active work and queue private object cleanup. Return success only for an authorized removal. |

Reject malformed input with 400, invalid sessions with 401, missing or inaccessible companies with 404, stale revisions or still-linked deletion with 409, oversized input with 413 and unsupported images with 415. Apply per-account request limits including explicit draft search. Return 429 with a retry time for client throttling. Provider outages and limits become recoverable lookup outcomes. Never forward provider errors, credentials or arbitrary URLs to the browser.

- **Outbound destinations.** Use fixed provider APIs and validate temporary download destinations against documented provider HTTPS hosts. Reject untrusted redirects. Never fetch a user-entered website, job URL or arbitrary image URL. Send a provider credential only to its intended API.
- **Image input.** Accept a single PNG, JPEG or WebP file or pasted image up to 2 MiB and 4 megapixels. Validate actual format and dimensions server-side before full decode. Reject animated, malformed or active content. Bound provider response sizes as well. Strip metadata, preserve aspect ratio and transparency, and re-encode a static image up to 256 × 256. Do not retain originals.
- **Private reads.** Use authenticated [Supabase Storage access policies](https://supabase.com/docs/guides/storage/security/access-control) for the private bucket. Permit reads only of the owner's current referenced objects. Use versioned paths under the owner and Company UUIDs. Fetch authenticated bytes and share temporary object URLs in memory. Never publish persistent public image URLs.
- **Replacement and removal.** Stage a new object under a fresh path, then atomically compare the expected revision and active preference before changing the pointer. Reject obsolete writes. Queue cleanup for unreferenced staged and replaced files. Retry failures using the [Storage deletion API](https://supabase.com/docs/guides/storage/management/delete-objects). A failed upload cannot erase a working logo. On forgetting, prevent queued resolutions from recreating the record.

### Integration API compatibility

Extend only `POST /api/integration/jobs` with optional `companyWebsite`. A bare public domain or HTTP(S) URL up to 2,048 characters is accepted under the same validation rules as the editor. Treat omitted, blank or null values as absent. Return 400 with `invalid_request` for invalid explicit input. Keep `link` for the listing. Store only the normalized website hint on a new association. Never let a hint override a confirmed domain, manual preference or uploaded image.

Preserve token expiry, revocation and exact `jobs:create` authorization. Run existing job deduplication before any Company side effects, matching the same non-empty link or company and position under current rules. A duplicate returns 200 with `deduplicated: true` and leaves the existing identity untouched. A new job returns 201 with `deduplicated: false`. Use the durable job ID for best-effort association and defer provider calls until visible. Repeating a failed optional action must never repeat job creation.

Preserve the existing response envelope. Without `jobs:read` the job object contains only its ID. Rounds require both `jobs:read` and `interviews:read`. Do not expose Company records, hints, preferences, private paths or provider details. Retain owner filters on service-role queries, minimal best-effort write audits, unaudited GET, and PATCH status and row-version conflict checks. No change to existing audit details or status transport fields. Update the integration help and API documentation with the optional input.

## Acceptance and verification

Test through user actions, persisted state and public HTTP behavior. Simulate provider responses at the network boundary for reproducibility. Use an isolated migrated Supabase project for database and Storage assertions. Browser mocks alone cannot prove RLS or trigger behavior.

| ID | Scenario | Acceptance evidence |
| --- | --- | --- |
| A1 | First paint and failure | Block providers and delay private images. Amazon, Apple and Adobe immediately have distinguishable monograms. Image load and failure leave title, controls and tile bounds fixed. Job create, edit, move and delete still work. |
| A2 | Existing data | Backfill two accounts with overlapping names, conflicting sites and more rows than a single page. Rerun without duplicates. Verify unchanged job fields, versions, rounds and event counts. No provider traffic during migration. |
| A3 | Identity and correction | Exercise every example in the matching table. Concurrent saves reuse one unambiguous Company. Correct a shared logo, reload and verify all linked applications and a new one. Separate one application without changing its siblings. |
| A4 | Creation and editing | Use keyboard and touch suggestions, free text, an ambiguous selection and a missing website. No external typeahead. Cancel leaves saved records untouched. Failing an upload after job creation allows retry without another job or creation event. |
| A5 | Visible work only | Render duplicate rows, hidden groups and drag previews in two tabs. Observe one automatic resolution per eligible Company, none for hidden-only companies. Refreshing or scrolling during cooldown causes no repeat request. |
| A6 | Provider outcomes | Simulate primary success, miss, ambiguity, timeout, indexing, invalid images, secondary placeholders, exhausted credit and rate limits. Verify the outgoing fields, cooldowns, no paid path and preservation of good data. |
| A7 | Freshness and races | Advance time across the 90-day boundary. Verify unchanged ETag reuse, stale-image retention, manual override precedence and rejection of late responses after preference changes, replacement or removal. |
| A8 | Customization | Upload and paste valid images. Deny clipboard permission and test invalid or oversized input. Verify preview, cleanup, cross-device persistence, forced monogram and return to automatic mode. |
| A9 | Privacy and isolation | Switch lookup off and reopen on another device. Saved images remain. No search or refresh leaves the server. Exercise failed preference reads, sign-out, switched accounts, foreign IDs and direct object reads. No cross-account data or cache reuse. |
| A10 | Retention | Delete the last application and reuse the remembered employer. Forget it when unused and verify removal from suggestions and storage. Concurrent relinking prevents an unsafe deletion. |
| A11 | Integration | Test old and new POST inputs, duplicate requests, invalid sites, expired and restricted tokens, audit records, redacted responses and unchanged GET/PATCH behavior. An intervening logo refresh causes no PATCH conflict. A real job change still causes 409. |
| A12 | Consistent presentation | Check both board modes, drag preview, dialogs, activity, schedule and analytics in German and English, light and dark. Verify focus, accessible names, long names, narrow widths, text truncation, touch movement, status semantics and unchanged CSV output. |

Use [the existing Playwright setup](../agents/testing.md) under `e2e/`, including Chromium, tablet and Pixel 5. Extend the existing responsive card, table, modal, timeline, schedule, dashboard, network and [integration handler](../../e2e/integration.unit.spec.ts) coverage. Use deterministic fixtures for time and provider responses. Exercise serverless routes with `vercel dev` because Vite serves the SPA only. Run `npx tsc --noEmit`, `npm run build` and `npm run test:e2e` for implementation verification. Record real-device clipboard and touch results separately from emulation.

Before enabling production lookups, check a small public sample including German employers, a smaller business, a shared recruiting site, a homonym and a known miss. Record correct, incorrect, ambiguous and missing outcomes, provider calls, quota use and attribution checks. Use public test inputs only. If a provider fails the privacy, cost or placeholder checks, keep that provider disabled and verify local fallback.

## Delivery sequence

| Phase | Independently usable result | Principal checks |
| --- | --- | --- |
| 1 | Shared renderer and generated monograms on the board | A1, A12 |
| 2 | Account-owned Companies, safe migration, application linking and saved autocomplete | A2, A3 identity cases, A4 autocomplete, A10 retention |
| 3 | Server resolution, private caching, retry and refresh behavior behind a deployment switch | A5–A7, A9 server controls |
| 4 | Correction, upload, paste, generated mode, privacy controls and forgetting | A3, A4, A7–A10 |
| 5 | Optional integration website and all remaining application surfaces | A11, A12 |
| 6 | Full regression, provider sample and rollout verification | A1–A12 |

Test each increment as it lands. Apply the relevant subset of each check as controls become available. Phase 6 verifies the combined behavior. Keep the existing application usable throughout.

## Out of scope

A company directory, dedicated company profiles or management API, ratings, research notes, company-specific analytics, AI-generated logos, brand-tinted cards, paid providers or overages, external autocomplete on keystrokes, automated fuzzy merges and changes to Event Log semantics are outside this release.

## Ticket #121 verification

The verification suite uses PGlite for migration 20 and runs Chromium and Pixel 5 against mocked Supabase and provider responses. It uses offline layout styles for browser checks and needs no live credentials. Install Chromium with `npx playwright install chromium`, or set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to an installed Chromium binary.

| Command | Result |
| --- | --- |
| `npx tsc --noEmit` | Passed |
| `npm run build` | Passed with Vite’s large chunk warning |
| `npx playwright test -c playwright.company-logos.config.ts --reporter=list --workers=2` | 39 passed, 33 skipped by project |

Tested the #121 changes on `043d235c77a9890264cba466e478ad9049e6ba1b`. Coverage includes exact retry and freshness boundaries, primary quota exhaustion with a listing hint, a longer primary retry delay when Hunter is unavailable, settlement failure after a billed request, and opt-out both before follow-up requests and before saving a late result. The browser suite verifies two-tab refresh without changes to Job Applications or Application Events and checks refresh button visibility under light and dark theme classes.

Live Supabase, deployed quotas, provider coverage, production Tailwind appearance and the stability of Hunter placeholder fingerprints remain unverified. Keep Hunter disabled pending the rollout checks in the README.

## Ticket #122 verification

Tested the #122 changes on base revision `1f109f19357153dbb362b66693528b5e0227102b` using migration 21 in PGlite and mocked Supabase and provider responses in Chromium. The controls suite also ran with a local copy of the app’s Tailwind CDN script at `TEST_TAILWIND_PATH`.

| Command | Result |
| --- | --- |
| `npx tsc --noEmit` | Passed |
| `npm run build` | Passed with Vite’s large chunk warning |
| `npx playwright test -c playwright.company-logos.config.ts --workers=2` | 49 passed, 39 skipped by project |
| `TEST_TAILWIND_PATH=/path/to/tailwind.js npx playwright test -c playwright.company-logos.config.ts --workers=2 e2e/companyLogoControls.spec.ts` | 5 passed, 1 skipped by project |
| `npm run test:e2e -- --project=chromium --reporter=list --max-failures=1` | Auth setup stopped because the Supabase test email and password were unavailable |

Coverage includes the owner-only account setting, preference read failures, late results after opt-out, provider call counts, revision conflicts, generated icons on shared and newly linked Job Applications, and restoration of automatic mode with the confirmed website intact. The browser checks cover English and German, light and dark themes, keyboard and emulated touch, and fresh browser contexts for reload and account isolation.

Live Supabase, deployed providers and physical touch devices remain unverified.

## Ticket #123 verification

Tested the #123 changes on base revision `778425235b941a2e93285b63c334faea51027c0c` using migration 22 (`migrations/add_company_logo_upload.sql`) in PGlite, unit tests against `POST /api/company-logos/save`, and Chromium + Pixel 5 browser checks against mocked Supabase and Storage responses.

| Command | Result |
| --- | --- |
| `npx tsc --noEmit` | Passed |
| `npm run build` | Passed with Vite’s large chunk warning |
| `npx playwright test -c playwright.company-logos.config.ts --workers=2 --reporter=list` | 57 passed, 43 skipped by project |

Coverage maps to parent scenarios A3, A4, A7, A8, and A9:
- **A3 & A8 (Upload, paste, validation, sharing, and restore):** Upload (PNG/JPEG/WebP), explicit Paste button, scoped Ctrl/⌘+V paste inside the logo control (with non-logo fields unaffected), clipboard permission denial falling back cleanly to upload, unsaved-changes guard + cancel revoking local `blob:` preview URLs, server-side 413 (> 2 MiB and > 4 MP), 415 (SVG/HTML/GIF/APNG/animated WebP), and 400 (corrupt/empty/multi-file) rejection, metadata stripping, transparency and aspect-ratio preservation into static WebP ≤ 256 × 256, sharing across current and future linked applications, and restoring automatic mode with confirmed website preserved.
- **A4 (Sequencing & inline logo-only retry):** Saving changed job fields first before uploading against the persisted job ID, preserving both the saved Job Application and the last good image on upload failure, inline logo-only retry without duplicate jobs or creation Application Events, and verifying logo-only edits never touch `public.jobs` or `public.application_events`.
- **A7 (Races & cleanup):** Stale company and association revision conflicts (409), late automatic refresh rejection after upload, and Storage cleanup queue enqueue + drain for both replaced objects and rejected staged uploads.
- **A9 (Privacy & isolation):** Uploading with `COMPANY_LOGOS_LOOKUP_ENABLED=false` and `automatic_lookup_enabled=false` with zero external provider calls, cross-device private reads in a fresh browser context, and cross-account denial at both the upload endpoint (404 without Storage writes) and private Storage RLS.
- UI checked in German and English, light and dark themes, desktop Chromium and Pixel 5 mobile viewports.

Unverified: live Supabase Storage/SQL execution, live Vercel runtime deployment with `SUPABASE_SERVICE_ROLE_KEY`, production Tailwind CDN rendering, and physical-device OS clipboard/touch behavior.
