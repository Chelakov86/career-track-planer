# Derive the Follow-up Date and allow a manual override

**Status**: accepted

An edit to notes or salary should not restart the waiting period. For a Job Application currently in APPLIED, calculate the default Follow-up Date from its latest APPLIED Application Event plus 14 calendar days, including creation directly in APPLIED. An explicit date chosen for the application takes precedence.

## Lifecycle

The user can configure the standard interval, initially 14 days. Keep overdue items visible. After following up, the user can reschedule or disable the reminder. Leaving APPLIED deactivates it. A later entry into APPLIED starts a fresh automatic interval.

## Consequences

- The automatic date uses the existing Event Log. A Backfilled Event can yield an approximate date.
- The manual date requires persistent, user-scoped application data. It belongs to the Job Application and applies across Saved Views.
