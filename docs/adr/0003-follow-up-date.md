# Derive the Follow-up Date and allow a manual override

**Status**: accepted

An edit to notes or salary should not restart the waiting period. For a Job Application currently in APPLIED, calculate the default Follow-up Date from its latest APPLIED Application Event plus the interval in effect at that entry, including creation directly in APPLIED. An explicit date chosen for the application takes precedence.

## Lifecycle

The user can configure the standard interval, initially 14 days. Keep overdue items visible. After following up, the user can reschedule or disable the reminder. Leaving APPLIED deactivates it. A regular re-entry into APPLIED starts a fresh automatic interval. Changing the standard interval leaves existing deadlines unchanged. An immediate Undo returning to APPLIED restores the prior deadline or disabled state. The reverse transition remains an Application Event under ADR-0001.

## Consequences

- The automatic date uses the existing Event Log. A Backfilled Event can yield an approximate date.
- Persist enough user-scoped state to preserve the original deadline, manual override or disabled state across changes to preferences and Undo. It belongs to the Job Application and applies across Saved Views.
