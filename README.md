# CareerTrack Planer

A React single-page application for managing your job search, with a Kanban board, interview tracking, Google Calendar import, a timeline, daily schedule planning, AI coaching, and analytics.

**Tech stack:** React 18, TypeScript 5, Vite 6, Supabase, React Router 7, Recharts, and Tailwind CSS (loaded from the CDN).

---

## Features

- **Kanban board** — Move Job Applications between Research, To Apply, Applied, Interview, Offer, and Rejected; export applications as CSV.
- **Interview Rounds** — Track dates, start/end times, meeting links, status, and notes for each Job Application.
- **Google Calendar import** — Manually select timed events from multiple calendars and attach them as Interview Rounds, with duplicate prevention per application.
- **Timeline** — View application milestones and interview appointments chronologically.
- **Daily schedule** — Follow a predefined schedule, get Gemini task suggestions, export it as `.ics`, or add individual blocks to Google Calendar.
- **Analytics** — View added, applied, rejected, and interview counts by day, week, or month; choose preset or custom periods and inspect rejection depth and the related applications.
- **Responsive UI** — Desktop, tablet, and mobile layouts, with light, dark, and system themes.
- **Bilingual** — German by default, with English available throughout the app.
- **Integration API** — Each external agent (e.g. Muse) gets its own fine-grained, expiring, revocable token for `/api/integration/jobs`; writes are recorded in an audit log.

---

## Prerequisites

- [Node.js](https://nodejs.org/) (v18+)
- A [Supabase](https://supabase.com/) project with the existing `jobs` schema (see [Database setup](#database-setup))
- A Google Gemini API key for AI coaching (optional for the rest of the app)
- A configured Google OAuth provider for Google sign-in and Calendar import

---

## Local Setup

1. **Clone and install dependencies:**
   ```bash
   git clone <repo-url>
   cd career-track-planer
   npm install
   ```

2. **Configure environment variables:**

   ```bash
   cp .env.example .env.local
   ```

   Replace the placeholder values:

   ```env
   VITE_SUPABASE_URL=your_supabase_url
   VITE_SUPABASE_ANON_KEY=your_supabase_anon_key
   VITE_SITE_URL=http://localhost:3000

   # Server-side only (no VITE_ prefix)
   GEMINI_API_KEY=your_gemini_api_key
   ```

   The `VITE_` variables are exposed to the browser. Keep `GEMINI_API_KEY` server-side with no `VITE_` prefix. The test credentials in the example are only needed for Playwright.

3. **Prepare Supabase** — follow [Database setup](#database-setup) and [Authentication](#authentication) below.

4. **Start the development server:**
   ```bash
   npm run dev
   ```
   The app runs at [http://localhost:3000](http://localhost:3000).

### Local API routes

`npm run dev` starts Vite and serves only the frontend SPA (`/api/*` requests return `404`). The Vite configuration has no API proxy or serverless runtime, so Gemini coaching, Google Calendar import, and the Integration API (`/api/integration/jobs`) require a runtime that serves `api/` as well. `npm run preview` also serves only the frontend build.

For the full app locally, use [Vercel CLI's `vercel dev`](https://vercel.com/docs/cli/dev) from the repository root with the environment variables configured. Follow its project setup prompts and use the URL it reports; set `VITE_SITE_URL` and the Supabase auth redirect configuration to match that URL.

---

## Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Start frontend Vite dev server (port 3000; SPA only) |
| `npm run build` | Build the SPA into `dist/` with Vite |
| `npx tsc --noEmit` | Run TypeScript checks separately |
| `npm run preview` | Preview the production build |
| `npm run test:e2e` | Run Playwright E2E tests (headless) |
| `npm run test:e2e:ui` | Run E2E tests with Playwright UI |
| `npm run test:e2e:headed` | Run E2E tests with visible browser |

There are no configured lint or formatter scripts. `npm run build` does not run TypeScript checks.

---

## Database Setup

The app uses three user-scoped tables in Supabase:

- **`jobs`** — Job applications with status, company, position, location, salary, notes, and link
- **`interview_rounds`** — Interview rounds linked to jobs with dates, times, meeting links, and status
- **`application_events`** — An event log of application creation and status changes, written by database triggers and read by analytics
- **`companies`** & **`job_companies`** — Account-owned employer identities and one-to-one job associations kept separate from `jobs` so identity updates never touch `jobs.updated_at` or `application_events`

The repository contains incremental migrations, **not a complete database bootstrap**: there is no migration that creates the initial `jobs` table or its RLS policies. Start from an existing project/schema with `jobs.id`, `user_id`, `company`, `position`, `location`, `status`, `date_added`, `last_updated`, `notes`, and `salary`. Application Status values are `RESEARCH`, `TO_APPLY`, `APPLIED`, `INTERVIEW`, `OFFER`, and `REJECTED`; the event-log migration expects `status` to be `TEXT`. Preserve per-user RLS on `jobs`.

Run pending SQL files manually in the Supabase Dashboard SQL Editor. The filenames are not chronological; the following order satisfies their dependencies:

1. [`add_link_column.sql`](migrations/add_link_column.sql)
2. [`remove_role_type_column.sql`](migrations/remove_role_type_column.sql)
3. [`add_interview_rounds.sql`](migrations/add_interview_rounds.sql)
4. [`add_interview_times.sql`](migrations/add_interview_times.sql)
5. [`add_meeting_link_to_interview_rounds.sql`](migrations/add_meeting_link_to_interview_rounds.sql)
6. [`add_google_calendar_source_to_interview_rounds.sql`](migrations/add_google_calendar_source_to_interview_rounds.sql)
7. [`fix_interview_rounds_updated_at_trigger.sql`](migrations/fix_interview_rounds_updated_at_trigger.sql)
8. [`add_job_updated_at.sql`](migrations/add_job_updated_at.sql)
9. [`fix_job_updated_at_round_scope.sql`](migrations/fix_job_updated_at_round_scope.sql)
10. [`add_application_events.sql`](migrations/add_application_events.sql)
11. [`fix_application_event_local_date.sql`](migrations/fix_application_event_local_date.sql)
12. [`fix_application_event_same_day_local_date.sql`](migrations/fix_application_event_same_day_local_date.sql)
13. [`fix_application_event_date_validation.sql`](migrations/fix_application_event_date_validation.sql)
14. [`add_integration_tokens.sql`](migrations/add_integration_tokens.sql)
15. [`add_companies_and_job_companies.sql`](migrations/add_companies_and_job_companies.sql)
16. [`add_company_backfill.sql`](migrations/add_company_backfill.sql)
17. [`add_company_identity_controls.sql`](migrations/add_company_identity_controls.sql)
18. [`add_company_logo_resolution.sql`](migrations/add_company_logo_resolution.sql)
19. [`add_company_logo_discovery.sql`](migrations/add_company_logo_discovery.sql)
20. [`add_company_logo_refresh.sql`](migrations/add_company_logo_refresh.sql)
21. [`add_company_logo_controls.sql`](migrations/add_company_logo_controls.sql)
22. [`add_company_logo_upload.sql`](migrations/add_company_logo_upload.sql)
23. [`add_company_logo_forget.sql`](migrations/add_company_logo_forget.sql)
24. [`add_integration_company_website.sql`](migrations/add_integration_company_website.sql)
25. [`preserve_company_logo_retries_on_disconnect.sql`](migrations/preserve_company_logo_retries_on_disconnect.sql)

Check what has already been applied before running a file: some earlier migrations are not safe to rerun (rerun company migrations 15–25 in order because later files replace earlier functions). npm scripts do not apply migrations. Deleting a Job Application cascades to its Interview Rounds, Application Events, and `job_companies` link (while retaining the saved `Company`). Migration 23 enables removal of unused Companies from the sidebar logo settings. Due Storage deletions retry during subsequent server-side logo operations and at the daily [Vercel cleanup run](api/README.md#scheduled-company-logo-cleanup).

Analytics counts status transitions from the event log, so moving an application back and applying again records another application event. Existing applications receive best-effort backfilled events when the event-log migration runs. Interview counts use Interview Round dates; the timeline still derives milestones from application fields and rounds. See the [event-log decision](docs/adr/0001-application-event-log.md) for details.

### Company logo providers

See the [rollout verification report](docs/company-logo-rollout.md) for provider readiness, acceptance evidence and deployment order.

Apply migrations 21–22 before deploying the Company logos settings, generated-icon controls, and private logo uploads. The sidebar preference applies to the whole account. An owner can also upload or paste a private logo (PNG, JPEG, or WebP up to 2 MiB and 4 megapixels, re-encoded server-side as static WebP up to 256 × 256 with metadata stripped), choose a generated icon for a saved Company, or explicitly restore automatic lookup in the editor. Configure these server-only variables and redeploy after changes. Keep `COMPANY_LOGOS_LOOKUP_ENABLED=false` during development outside isolated testing. This switch stops external calls while retaining private images and allowing private uploads. The account preference also gates both providers.

* Set `COMPANY_LOGOS_LOGO_DEV_ENABLED=false` to disable [Logo.dev](https://www.logo.dev/) artwork and name search independently. Otherwise supply `LOGO_DEV_SECRET_KEY`. Search and artwork share `COMPANY_LOGOS_MONTHLY_CALL_LIMIT` (default 250 per UTC month). Check [pricing and attribution](https://www.logo.dev/pricing), reduce the cap for other API usage and keep paid overages off in the provider account. A request cap alone cannot guarantee a dollar amount.
* [Hunter](https://hunter.io/api/logo) receives only a validated public domain. Set `COMPANY_LOGOS_HUNTER_ENABLED=false` to disable it independently (default). Its separate local cap is `COMPANY_LOGOS_HUNTER_MONTHLY_CALL_LIMIT` (default 250 requests per UTC month). These are deployment limits, not guaranteed provider allowances. A disabled or capped primary cannot discover a new domain by name.
* Before enabling Hunter, sample multiple known missing domains repeatedly with the same Accept header as the adapter. Verify each placeholder has a stable SHA-256 digest of the raw response bytes, distinct from real logos. Configure every digest as comma-separated hex in `COMPANY_LOGOS_HUNTER_PLACEHOLDER_SHA256` and only then enable Hunter. Missing or malformed configuration disables fallback. If responses vary unpredictably, leave it off. Recheck regularly. Keep both attribution links in the employer editor and review each provider’s terms before rollout.

Visible companies refresh after 90 days. Retry intervals are 15 minutes, 24 hours and 7 days, then automatic attempts stop. Misses last 30 days. **Refresh logo** in the employer editor retries a missing or stale image immediately unless provider delays, quotas, privacy settings or an active claim prevent it. The action uses the saved identity and does not save form edits.

### Company Identity Backfill, Reconciliation, and Rollback

Apply [`add_companies_and_job_companies.sql`](migrations/add_companies_and_job_companies.sql) before [`add_company_backfill.sql`](migrations/add_company_backfill.sql) in the Supabase SQL Editor. Both files make zero external provider calls and never modify `public.jobs`, `public.interview_rounds`, or `public.application_events`.

**Run the rerunnable manual backfill** (strictly scoped per owner; preserves valid links, explicit/separated choices, and existing conflict flags; skips blank company names and reports exceptions):

```sql
-- Backfill a single account
SELECT * FROM public.backfill_job_companies('<user-uuid>'::uuid);

-- Or iterate all accounts deterministically, one owner at a time
SELECT * FROM public.backfill_job_companies(NULL);
```

Each returned row satisfies `total_jobs = preserved_count + linked_count + repaired_count + conflict_count + skipped_blank_count + error_count`, with structured `exceptions` (`blank_company_name`, `conflict_needs_review`, `existing_conflict_needs_review`, or `error`). Re-running should report `linked_count = 0`, `repaired_count = 0`, `created_companies_count = 0`, and `conflict_count = 0`.

**Reconciliation check** (`unlinked_non_blank` and `stale_links` should be `0` per owner):

```sql
SELECT
  j.user_id,
  COUNT(*) AS total_jobs,
  COUNT(*) FILTER (WHERE public.normalize_company_name(COALESCE(j.company, '')) = '') AS blank_company_jobs,
  COUNT(*) FILTER (
    WHERE public.normalize_company_name(COALESCE(j.company, '')) <> ''
      AND jc.job_id IS NULL
  ) AS unlinked_non_blank,
  COUNT(*) FILTER (
    WHERE public.normalize_company_name(COALESCE(j.company, '')) <> ''
      AND jc.job_id IS NOT NULL
      AND jc.normalized_company_name_snapshot <> public.normalize_company_name(COALESCE(j.company, ''))
      AND NOT (jc.association_source IN ('explicit', 'separated') AND jc.needs_review IS TRUE)
  ) AS stale_links,
  COUNT(*) FILTER (WHERE jc.needs_review IS TRUE) AS needs_review_links,
  COUNT(*) FILTER (
    WHERE jc.job_id IS NOT NULL
      AND jc.normalized_company_name_snapshot = public.normalize_company_name(COALESCE(j.company, ''))
      AND jc.needs_review IS FALSE
  ) AS clean_valid_links
FROM public.jobs AS j
LEFT JOIN public.job_companies AS jc
  ON jc.job_id = j.id
 AND jc.user_id = j.user_id
GROUP BY j.user_id
ORDER BY j.user_id;
```

**Non-destructive rollback to local monograms** (preserves all `companies` records, `job_companies` associations, and original job text — do not drop tables):

1. Revert the frontend deployment to the local-monogram build. If you also want to halt new browser-initiated associations without deleting any data, run this rollback statement by itself:
   ```sql
   REVOKE EXECUTE ON FUNCTION public.associate_job_company(UUID, TEXT, TEXT, UUID, TEXT, INTEGER) FROM authenticated;
   ```
2. Because company metadata errors are isolated from `jobs` and `application_events`, the board continues rendering every Job Application with its deterministic local monogram and zero impact on CRUD or analytics.
3. When you are ready to re-enable browser-initiated associations later, run this separate recovery statement:
   ```sql
   GRANT EXECUTE ON FUNCTION public.associate_job_company(UUID, TEXT, TEXT, UUID, TEXT, INTEGER) TO authenticated;
   ```

---

## Integration API (Muse)

External agents can work with your Job Applications through
`/api/integration/jobs` using personal **Integration Tokens** — no login and
no Supabase service-role key ever leaves the server. Give **each agent its
own token** (created in the app under **Integration**, shown exactly once,
only the SHA-256 hash stored) with exactly the scopes it needs and an expiry
(30/90/180 days or never; 90 by default). Revoking or expiring one token
cuts off only that agent. There is no delete endpoint, every request is
scoped to the token owner's data, and status changes record Application
Events through the same database trigger as the UI.

### Scopes

Scopes are exact — none implies another:

| Scope | Allows |
| --- | --- |
| `jobs:read` | `GET` list applications (required for any `GET`) |
| `interviews:read` | Interview rounds are included in responses; without it, `interviewRounds` is an empty list |
| `jobs:create` | `POST` create an application (deduplicated by link or company + position) |
| `jobs:update-status` | `PATCH` with a `status` field |
| `jobs:update-notes` | `PATCH` with a `notes` field |

A `PATCH` touching both `status` and `notes` needs both update scopes; a
`lastUpdated`-only `PATCH` needs either update scope. Write responses only
contain the full application when the token also has `jobs:read` (interview
rounds additionally need `interviews:read`); otherwise `POST`/`PATCH` return
a minimal acknowledgment, `{ "job": { "id": "..." } }` (plus
`"deduplicated"` for `POST`). A `PATCH` whose application was changed
concurrently since it was read is rejected with `409` and code `conflict` —
retry it against the current state. The creation form offers presets: **Read only**
(`jobs:read` + `interviews:read`), **Research agent** (read +
`jobs:create`), and **Full access** (all scopes).

Expired tokens are rejected with `401` and code `token_expired`; revoked or
unknown tokens get `401` `unauthorized`, missing scopes `403`
`insufficient_scope`.

### Audit log

Every write is recorded in `integration_audit_log` and shown on the
Integration page: which token/agent created an application, hit a duplicate,
changed a status (with from/to), or updated notes. Details stay minimal
(company, position, status) — notes content is never logged. Reads (`GET`)
are not audited. Clients can only read their own audit rows (RLS); only the
server API writes them.

### Setup

1. Run [`migrations/add_integration_tokens.sql`](migrations/add_integration_tokens.sql)
   in the Supabase Dashboard SQL Editor (creates `integration_tokens` and
   `integration_audit_log`; the `jobs` table must already exist).
2. Set the server-side environment variables in Vercel (never with a `VITE_`
   prefix): `SUPABASE_SERVICE_ROLE_KEY`, and optionally `SUPABASE_URL`
   (falls back to `VITE_SUPABASE_URL`).
3. Apply the Company migrations through [`add_integration_company_website.sql`](migrations/add_integration_company_website.sql)
   before deploying support for `companyWebsite`.
4. Deploy, sign in, open **Integration** in the sidebar, and create a token
   per agent. Copy it immediately — it cannot be shown again. Revoke it
   there at any time to cut off that agent.

### Usage

```bash
export CAREERTRACK_TOKEN=<redacted>
export CAREERTRACK_URL='https://your-app.vercel.app'

# List applications (jobs:read; interview rounds only with interviews:read).
# Optional ?status=APPLIED filter.
curl "$CAREERTRACK_URL/api/integration/jobs" \
  -H "Authorization: Bearer $CAREERTRACK_TOKEN"

# Create an application (jobs:create; a duplicate returns
# "deduplicated": true instead of inserting a copy)
curl -X POST "$CAREERTRACK_URL/api/integration/jobs" \
  -H "Authorization: Bearer $CAREERTRACK_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"company":"Acme","position":"Scrum Master","location":"Munich","link":"https://example.com/job/1","companyWebsite":"https://acme.com/careers"}'

# Update status (jobs:update-status) and/or notes (jobs:update-notes).
# timezoneOffsetMinutes follows Date.getTimezoneOffset() so the
# Application Event lands on your local date.
curl -X PATCH "$CAREERTRACK_URL/api/integration/jobs" \
  -H "Authorization: Bearer $CAREERTRACK_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"id":"<job-uuid>","status":"APPLIED","timezoneOffsetMinutes":-60}'
```

POST accepts an optional `companyWebsite` of up to 2,048 characters. Supply a
bare public employer domain or an HTTP(S) URL. Omitted, blank, and `null`
values are treated as absent. The same rules as the application editor apply.
Credentials, nonstandard ports, IP addresses, private hosts, public suffixes,
and shared hiring platforms are rejected with `400 invalid_request`. Use
`link` for the job listing.

A new application returns `201` with `deduplicated: false`. Its Company
association can store the normalized hostname as a hint. The application
remains saved if association fails, and you can repair the link in the app.
A duplicate returns `200` with `deduplicated: true` and keeps its existing
Company association. Company hints are private to the app.

Responses are camelCase JSON (`{ "jobs": [...] }` / `{ "job": {...} }`);
errors are `{ "code": "...", "error": "..." }` with matching HTTP status.

---

## Authentication

The app supports Google OAuth and email magic links through Supabase Auth. All app routes (`/`, `/timeline`, `/schedule`, `/stats`, and `/integration`) require a signed-in user.

Configure the Google provider for Google sign-in and enable email auth for magic links. Set the Supabase Site URL and allowed redirect URLs for your local and deployed app; `VITE_SITE_URL` is used for email and Calendar connection redirects. See [Supabase redirect URL configuration](https://supabase.com/docs/guides/auth/redirect-urls).

Calendar import requests the `https://www.googleapis.com/auth/calendar.readonly` scope when the user connects Calendar. Enable the Google Calendar API for the Google OAuth project. For magic-link users, the app uses Supabase identity linking to connect Google, which requires manual identity linking to be enabled. Import copies selected events into Interview Rounds; subsequent Calendar edits are not synchronized automatically.

---

## Testing

Playwright runs desktop Chromium, a tablet viewport (`768×1024`), and a Pixel 5 mobile profile. It starts `npm run dev` automatically.

1. Create a dedicated password-based test user in the migrated Supabase project.
2. Put these values in `.env` or export them in your shell:

   ```env
   VITE_SUPABASE_URL=your_supabase_url
   VITE_SUPABASE_ANON_KEY=your_supabase_anon_key
   VITE_TEST_USER_EMAIL=your_test_user_email
   VITE_TEST_USER_PASSWORD=your_test_user_password
   ```

   Playwright explicitly loads `.env`, not `.env.local`. Use the same Supabase project for the app and the test setup.

3. Install the browser and run the suite:

   ```bash
   npx playwright install chromium
   npm run test:e2e
   ```

The setup project signs in with the test credentials and writes `e2e/.auth/user.json`. Test credentials and generated auth state should remain uncommitted. Tests create and delete application data, so use a dedicated test account.

Focused runs:

```bash
npx playwright test e2e/calendar.unit.spec.ts --project=chromium
npx playwright test e2e/job-card-responsive.spec.ts --project=tablet
```

These commands also run the authentication setup dependency. See [Testing](docs/agents/testing.md) for responsive targets.

---

## Deployment (Vercel)

1. Connect your GitHub repo to [Vercel](https://vercel.com/)
2. Set the following environment variables in Vercel:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
   - `VITE_SITE_URL`
   - `GEMINI_API_KEY` *(server-side, no `VITE_` prefix)*
   - `SUPABASE_SERVICE_ROLE_KEY` *(server-side, no `VITE_` prefix; only for the Integration API)*
3. Set `VITE_SITE_URL` to your deployed app URL and update Supabase auth redirects.
4. Use `npm run build` as the build command and `dist` as the output directory. Configure the Git integration's production branch for automatic deployments.

Vercel serves the functions in `api/`: `/api/gemini`, `/api/calendar/calendars`, `/api/calendar/events`, and `/api/integration/jobs`. The rewrite in `vercel.json` sends other routes to `index.html` so SPA deep links work.

---

## Project Structure

```
src/
├── main.tsx          # Browser entrypoint
├── App.tsx           # Auth/theme providers and protected routes
├── components/       # Board, job modal, timeline, schedule, analytics, Calendar import
├── contexts/         # Auth and theme state
├── hooks/            # User-scoped jobs, Interview Rounds, and Application Events
├── lib/              # Supabase client, analytics, dates, CSV, and Calendar utilities
├── services/         # Gemini client calling /api/gemini
├── types.ts          # UI models
└── constants.ts      # English/German translations and schedule definitions
api/
├── gemini.ts         # Server-side Gemini handler
├── calendar/         # Google Calendar list and event handlers
└── _utils/           # Shared server helpers (underscore-prefixed so Vercel ignores them as endpoints)
e2e/                  # Playwright browser, API, and utility tests
migrations/           # Manually applied incremental SQL migrations
docs/                 # Agent workflow, design plans, and architecture decisions
CONTEXT.md            # Domain vocabulary
```

The `@/*` alias resolves to `src/*`. Hooks map snake_case database columns to camelCase UI models.

GitHub Issues are the project tracker; see the [issue workflow](docs/agents/issue-tracker.md). Domain terms are defined in [CONTEXT.md](CONTEXT.md).

---

## License

MIT
