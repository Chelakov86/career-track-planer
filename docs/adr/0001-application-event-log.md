# Analytics from an immutable application event log

**Status**: accepted

The analytics section needs counts of applications added, applied, and rejected per day/week/month over a selected period — but a job only stores `date_added` (trustworthy) and `last_updated` (overwritten by any edit, including notes/salary changes), so "when was this applied?" is unknowable from current state. We decided to record history instead of deriving it: an append-only `application_events` table where each row is one status transition `(job_id, from_status, to_status, occurred_on)`, with `from_status = NULL` meaning creation. Rows are written by a Postgres trigger on `jobs` (insert + status change), so the log can never diverge from the board and no client write path can forget to log. Analytics counts events as they literally happened ("events are facts"): backward moves don't erase earlier events, re-applications count twice, past periods never change retroactively. Existing jobs get a one-time backfill synthesized from `date_added`/`last_updated`, flagged `backfilled = true` because those dates are approximations. Analytics weeks are ISO 8601 (Monday-start), matching the app's German default.

## Considered Options

- **Derive events from current job fields** — rejected: applied dates are approximate, and historical charts silently change when a user edits unrelated fields.
- **Dedicated `applied_date` / `rejected_date` columns** — rejected: accurate going forward for exactly two event types, but no re-applications, no interview/offer extensibility, and every future event type needs another column.

## Consequences

- A mis-drag (e.g. accidental APPLIED → TO_APPLY → APPLIED) pollutes the stats until a manual "void event" escape hatch is built (deferred).
- Timeline and Analytics join Application Events to Job Applications by ID and merge Interview Rounds in memory. An appointment displays its current status on its local interview date, with an optional start time. It never creates a transition or reconstructs past round statuses. No schema change is needed.
- History shows newest dates first. Within a day, creations precede transitions, then timestamps and IDs break ties. Appointments follow in local time order. Upcoming scheduled appointments appear separately, including untimed appointments throughout their date.
- Backfilled rows make pre-launch charts immediately useful, but their applied/rejected dates are best-effort; the `backfilled` flag keeps that distinguishable.
- Analytics distinguishes three scopes without changing Event Log invariants:
  - **Pipeline Snapshots** read current `Application Status` (Active Pipeline = `TO_APPLY`, `APPLIED`, `INTERVIEW`, `OFFER`; Active Interviews = `INTERVIEW`; plus current status distribution) and do not change with `Selected Period` or `Grain`.
  - **Period Activity** counts raw `Application Event` facts and `Interview Round` appointments inside the `Selected Period` grouped by `Grain` (and `Rejection Depth` for in-period rejections), keeping **Events are Facts** intact so re-applications count separately.
  - **Application Cohorts** define Interview Rate and Offer Rate over distinct `Job Application`s with an `APPLIED` `Application Event` in the inclusive `Selected Period` (including direct creation in `APPLIED`), anchored on each job's first qualifying `APPLIED` date in that period. Observed `INTERVIEW` and `OFFER` events on or after that anchor date through local today (including post-period outcomes) enter the numerator, keeping rates bounded in `0–100%` and allowing cohorts to mature over time. Because one-time backfill rows omitted pre-launch `INTERVIEW` and `OFFER` events, legacy cohort members with backfilled `APPLIED` events also accept `completed` or `awaiting_feedback` `Interview Round`s in that window as interview evidence, never infer offers from current status, and flag the cohort as having incomplete or approximate legacy history.
