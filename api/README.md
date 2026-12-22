# API - Serverless Functions

This directory contains Vercel serverless functions for the CareerTrack Planer application.

## Endpoints

| Route | File | Methods | Purpose | Server-side Env Vars |
|-------|------|---------|---------|----------------------|
| `/api/gemini` | `api/gemini.ts` | `POST` | Proxies Gemini AI requests for coaching and schedule suggestions | `GEMINI_API_KEY` |
| `/api/calendar/calendars` | `api/calendar/calendars.ts` | `POST` | Lists the signed-in user's Google Calendars via their Google OAuth `providerToken` | None |
| `/api/calendar/events` | `api/calendar/events.ts` | `POST` | Fetches upcoming timed Google Calendar events (next 90 days) for importing as Interview Rounds | None |
| `/api/integration/jobs` | `api/integration/jobs.ts` | `GET`, `POST`, `PATCH` | Integration Token-authenticated API for external agents to read, create, and update Job Applications (see root [`README.md`](../README.md#integration-api-muse)) | `SUPABASE_SERVICE_ROLE_KEY`, optional `SUPABASE_URL` (falls back to `VITE_SUPABASE_URL`) |
| `/api/company-logos/resolve` | `api/company-logos/resolve.ts` | `POST` | Same-origin Supabase-session endpoint that resolves and privately caches Logo.dev brand artwork for confirmed domains, validated hints, or exact sanitized name matches | `SUPABASE_SERVICE_ROLE_KEY`, `LOGO_DEV_SECRET_KEY`, `COMPANY_LOGOS_LOOKUP_ENABLED` (defaults `false`), optional `SUPABASE_URL` |
| `/api/company-logos/search` | `api/company-logos/search.ts` | `POST` | Same-origin Supabase-session endpoint for explicit user-initiated Logo.dev brand search (including unsaved drafts), returning at most 5 name/domain candidates with no third-party images | `SUPABASE_SERVICE_ROLE_KEY`, `LOGO_DEV_SECRET_KEY`, `COMPANY_LOGOS_LOOKUP_ENABLED` (defaults `false`), optional `SUPABASE_URL` |
| `/api/company-logos/save` | `api/company-logos/save.ts` | `POST` | Same-origin Supabase-session endpoint to save a Company's logo mode (`automatic` or `generated` via JSON) or upload a private static PNG/JPEG/WebP logo up to 2 MiB and 4 megapixels (`multipart/form-data`, re-encoded to static WebP ≤ 256 × 256 with metadata stripped; works with lookups disabled) | `SUPABASE_SERVICE_ROLE_KEY`, optional `SUPABASE_URL` |
| `/api/company-logos/forget` | `api/company-logos/forget.ts` | `POST` | Same-origin Supabase-session endpoint that removes an unused Company and queues Storage cleanup. Accepts JSON `{ companyId, expectedRevision }`. Returns 204 on deletion, 404 for inaccessible IDs and 409 for stale revisions or existing links. | `SUPABASE_SERVICE_ROLE_KEY`, optional `SUPABASE_URL` |
| `/api/company-logos/cleanup` | `api/company-logos/cleanup.ts` | `GET` | Vercel Cron endpoint that retries due private Storage deletions in bounded batches. | `CRON_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, optional `SUPABASE_URL` |

> Shared server helpers live under `api/_utils/` (prefixed with `_` so Vercel excludes them from Serverless Function counting).

## Local Development

`npm run dev` starts Vite and serves **only the frontend SPA** — requests to `/api/*` return `404` because `vite.config.ts` intentionally has no API middleware or proxy. (`npm run preview` is also frontend-only.)

To run the SPA and `/api/*` serverless functions together locally:

1. Configure your environment variables in `.env.local` (or pull them with the Vercel CLI). Keep server-side secrets (`GEMINI_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `LOGO_DEV_SECRET_KEY`) without any `VITE_` prefix so they are never exposed to the browser.
2. Run [`vercel dev`](https://vercel.com/docs/cli/dev) from the repository root and use the URL it reports (for example, `http://localhost:3000/api/gemini`).
3. Set `VITE_SITE_URL` and your Supabase auth redirect URLs to match the URL reported by `vercel dev`.

## Scheduled Company Logo Cleanup

Set a randomly generated, server-only `CRON_SECRET` of at least 16 characters for the Vercel Production environment before deploying. Vercel sends it as a bearer token. The production cron runs daily during the 03:00 UTC hour on Hobby and processes due entries even when company logo lookup is disabled. [Vercel Cron authentication](https://vercel.com/docs/schedules/cron-jobs/manage-cron-jobs#securing-cron-jobs) · [Scheduling limits](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing#cron-job-limits-by-plan)

---

## `/api/gemini.ts`

Serverless function that securely handles Gemini AI API calls.

### Why Serverless?

Instead of exposing the Gemini API key in client-side code, this function:
- Keeps the API key secure on the server-side
- Prevents unauthorized API usage
- Protects against unexpected costs from API key exposure

### Endpoint

**POST** `/api/gemini`

### Request Body

```json
{
  "action": "generate",
  "prompt": "Your prompt text here",
  "config": {
    "responseMimeType": "application/json"  // Optional
  }
}
```

### Response

**Success (200):**
```json
{
  "success": true,
  "text": "Generated response from Gemini"
}
```

**Error (4xx/5xx):**
```json
{
  "error": "Error message"
}
```

### Environment Variables

The function requires the following server-side environment variable:

- `GEMINI_API_KEY` - Your Google Gemini API key (no `VITE_` prefix)

**Important:** Set this variable in:
- Vercel Dashboard → Settings → Environment Variables (for production and preview deployments)
- `.env.local` (when running `vercel dev` locally)

### Security

- API key is never exposed to the client
- Only POST requests are allowed
- Input validation on request body
- Error messages don't expose sensitive information

### Usage Example

From client-side code:

```typescript
const response = await fetch('/api/gemini', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    action: 'generate',
    prompt: 'Your prompt here'
  })
});

const data = await response.json();
console.log(data.text);
```
