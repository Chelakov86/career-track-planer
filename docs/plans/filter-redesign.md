# Filter redesign

## Agreed direction

Use a consistent filtering experience across the app, including the application board and table, Timeline, daily schedule and Analytics. Reduce repeated setup and clicks, expand available criteria and make active selections easier to read.

Combine Quick Filters with custom rules and [account-based Saved Views](../adr/0002-account-saved-views.md). Use compact chips and inline controls on desktop (Linear), grouped controls with a results preview on mobile (Airbnb), and reusable named views (Notion).

## Criteria and rules

Support company, position, location, current Application Status (including exclusions), dates added, updated, applied and rejected, days in the current status and days since applying. Include Interview Round count, next appointment and round status, presence of notes, salary or job link, and multi-field text search.

Match any selected value within a criterion and require all distinct criteria to match. Excluding several values rejects a match against any of them. Offer field-appropriate operators such as contains, is empty and between. Nested groups are out of scope.

Support fixed ranges, calendar presets, custom relative windows and future interview dates. Saved Views retain relative rules and recalculate them when opened.

## Quick Filters

Users choose visibility and order and can pin Saved Views. Initially show All, Active (the Active Pipeline in CONTEXT.md), Follow up and Interviews (upcoming appointments). Also offer To apply, Awaiting feedback, Offers and Rejected.

Use the [Follow-up Date](../adr/0003-follow-up-date.md) for Follow up. Editing notes leaves the automatic deadline unchanged.

## Page boundaries

Each page keeps independent criteria. Users can explicitly carry compatible criteria to another page. Preserve [ADR-0001](../adr/0001-application-event-log.md) when distinguishing current status, dated events and appointments. A later rejection leaves earlier submissions in historical counts.

## Interaction design

The desktop and smartphone prototype review selected variant A (tabs) with variant B's direct category controls. On the applications page these open Status, Location, Applied on and Next interview in the same editor as the full filter menu.

- Show Quick Filters and pinned Saved Views as tabs with counts. Offer a searchable field menu and contextual search suggestions for free text and specific fields.
- Show active criteria as compact editable chips. Remove one criterion at a time, collapse overflow and omit the row when empty. Resetting filters preserves sorting.
- Saved Views include criteria, sorting and display mode. Keep edits temporary until explicitly saved. Offer save, save as new and discard. Keep edits on a failed save.
- On desktop apply filter changes immediately. On mobile preview the count as a draft changes, apply on confirmation and discard the draft on dismissal.
- While filtering, hide irrelevant empty board columns by default. Allow showing them again and preserve access to all drag destinations.

## Personalization and session behavior

- Start a new session in the user's default view, initially All. Restore the last selected view when returning within a session.
- Keep each View Draft across tab switches until saved, discarded or the session ends. Mark changed tabs with a blue dot. Allow refining and editing Quick Filter rules while keeping built-in definitions intact.
- Support renaming, duplicating and deleting personal views, drag-and-drop ordering, pinning, hiding, choosing a default and selecting icons. Reserve colors for status. Leave folders out of this iteration.
- Offer explicit transfers to Timeline, Analytics and the daily schedule. Apply compatible criteria, identify skipped criteria and show which applications historical analyses cover.
- With active filters, offer CSV export of all matches across pages (preselected) or all applications.
- If a successful status change removes an application from the results, animate its departure and confirm the change. Omit undo because a reverse transition would create another Application Event.

## Timeline and schedule

- Timeline supports Saved Views and Quick Filters for all entries, submissions, interviews, offers, rejections, upcoming appointments and status changes. Expose event type, date range, company and location directly. Keep event type and current Application Status independent so users can find submissions in March for applications now rejected.
- Filter Interview Rounds and routine blocks independently and include due follow-ups. Support today, tomorrow and a chosen date, plus a weekly overview of interviews and follow-ups. Keep the routine and focus timer tied to today.

## Analytics

Explain which filters apply beside each affected metric. Support submission dates, round counts and Rejection Depth alongside the criteria below. Preserve the counting rules in [ADR-0001](../adr/0001-application-event-log.md).

| Criterion | Pipeline Snapshot | Period Activity | Application Cohort rates |
|---|---|---|---|
| Company, location, position | Yes | Yes | Yes |
| Selected Period | No | Yes | Yes |
| Current Application Status | Yes | No | No |
| Rejection Depth | No | Rejection breakdown | No |

Drill down from a metric to details, the board, Timeline, export or a Saved View. Distinguish event counts from distinct application counts when transferring results.

In a separate follow-up phase, allow optional comparison with the preceding equal-length period or a custom period.

## Evaluation and synchronization

Use [local evaluation and revision checks](../adr/0004-filter-evaluation-and-sync.md) for shared filters and account settings. Resolve Saved View links by ID. Keep drafts on failed saves or conflicts. Support the [configurable follow-up lifecycle](../adr/0003-follow-up-date.md), including overdue items and rescheduling.
