# Career Track Planner

A personal job-search tracker: a kanban board of job applications, interview rounds per application, a timeline, and analytics over the search.

## Language

**Job Application**:
A single tracked opportunity (company + position) that moves through the pipeline. The central entity of the app.
_Avoid_: job posting, vacancy, card

**Application Status**:
The current pipeline state of a Job Application: RESEARCH, TO_APPLY, APPLIED, INTERVIEW, OFFER, or REJECTED. Mutable; says nothing about history.
_Avoid_: stage, phase, column

**Application Event**:
An immutable record of one status transition of a Job Application: `(job, from_status, to_status, occurred_on)`. A `from_status` of NULL means creation, and only creation. Period Activity and Application Cohort analytics count Application Events rather than deriving history from current state; only Pipeline Snapshots read current Application Status.
_Avoid_: activity, history entry, log line

**Event Log**:
The complete, append-only collection of Application Events. The single source of truth for "what happened when".
_Avoid_: history table, audit trail

**Events are Facts**:
The counting rule for analytics: events are counted as they literally happened. Backward moves (APPLIED → TO_APPLY) do not erase earlier events; a re-application is a second APPLIED event; past-period numbers never change retroactively.

**Grain**:
The time resolution of an analytics view: Day, Week, or Month. A Week is ISO 8601 (Monday–Sunday); a Month is a calendar month; all in the user's local timezone.
_Avoid_: bucket size, interval

**Selected Period**:
The inclusive date range an analytics view covers, chosen via presets (this week, last 4/8 weeks, last 3 months, this year, all time) or a custom from–to range.
_Avoid_: filter, timeframe

**Backfilled Event**:
An Application Event synthesized once from a pre-existing Job Application's `dateAdded`/`lastUpdated`, flagged `backfilled`. Its dates are best-effort approximations; only `dateAdded`-based dates are trustworthy.
_Avoid_: imported event, legacy event

**Interview Round**:
One interview appointment belonging to a Job Application, with a date and a status (scheduled, completed, awaiting_feedback). Not an Application Status transition.
_Avoid_: interview event, meeting

**Rejection Depth**:
The number of Interview Rounds a Job Application had reached at the time of a rejection (rounds dated on or before the rejection's `occurred_on`). Bucketed as 0 / 1 / 2 / 3+.
_Avoid_: interview stage, rounds count

**Pipeline Snapshot**:
Current-state counts read directly from each Job Application's mutable Application Status, independent of Selected Period and Grain. Active Pipeline counts current TO_APPLY, APPLIED, INTERVIEW, and OFFER; Active Interviews counts current INTERVIEW. Snapshots describe the board right now and never measure historical progression or conversion.
_Avoid_: funnel conversion, period pipeline

**Period Activity**:
Raw counts of Application Event facts (added, applied, rejected) and Interview Round appointments occurring inside the Selected Period, grouped by Grain (plus Rejection Depth for rejections in the period). Follows Events are Facts strictly: re-applications and repeated rejections each count separately.
_Avoid_: conversion count, cohort totals

**Application Cohort**:
The set of distinct Job Applications with an APPLIED Application Event (including creation directly in APPLIED) in the inclusive Selected Period, anchored on each job's first qualifying APPLIED date in that period. An additional submission date range restricts qualifying entries to the intersection of both ranges. Cohort Interview Rate and Offer Rate divide distinct cohort members with an observed INTERVIEW or OFFER Application Event on or after that anchor date through local today (including outcomes after the Selected Period ends) by cohort size, so rates stay bounded in 0–100% and can mature over time. For legacy jobs with backfilled APPLIED events, a completed or awaiting_feedback Interview Round in that window also counts as interview evidence; offers are never inferred from current Application Status, and cohorts containing backfilled APPLIED events are flagged as having incomplete or approximate legacy history. An empty cohort has an undefined rate, distinct from 0% when submissions exist with no observed outcomes.
_Avoid_: period conversion rate, funnel rate

**Quick Filter**:
A predefined selection of criteria that a user can apply in one action alongside custom filter rules.

**Saved View**:
A user-defined combination of filter rules, sort order and display mode stored in the user's account and available across devices. Its results reflect the data matching those rules when the view is opened.
_Avoid_: Pipeline Snapshot

**View Draft**:
Temporary changes to a Quick Filter or Saved View retained for the session when the user switches tabs. A draft leaves the original definition intact until the user explicitly saves changes to a Saved View.

**Follow-up Date**:
The date a Job Application becomes due for follow-up. For applications currently in APPLIED, the user's standard interval (initially 14 days) runs from the latest transition into APPLIED. The interval is fixed at entry. A manual date takes precedence. Immediate Undo restores the prior deadline or disabled state. A due follow-up remains visible until rescheduled, disabled or the application leaves APPLIED.
_Avoid_: last edit date

**Integration Token**:
A fine-grained, expiring, revocable credential a user creates in the app so one external agent can call `/api/integration/jobs` for that user's Job Applications; each agent gets its own token. Scopes are exact (`jobs:read`, `jobs:create`, `jobs:update-status`, `jobs:update-notes`, `interviews:read`) and none implies another. Only its SHA-256 hash is stored; the plaintext is shown once. A token can never delete, and its writes are recorded in the Integration Audit Log.
_Avoid_: API key, access token, service key

**Integration Audit Log**:
The append-only record of writes an Integration Token made (created, deduplicated, status/notes updated), naming the token/agent and the Job Application with minimal details. Reads are not audited, and notes content is never recorded.
_Avoid_: activity feed, history table
