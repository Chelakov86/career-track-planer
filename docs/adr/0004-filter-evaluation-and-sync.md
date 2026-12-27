# Evaluate filters locally and synchronize account settings by revision

**Status**: accepted

The app already loads each user's applications and interviews. Evaluate rules locally using shared logic and fetch additional history as needed. The board needs the latest relevant status changes for follow-up counts. Keep basic filtering available when other data is missing.

## Persistence

Supabase stores Saved Views, ordering, pins, default view, icons and follow-up preferences and overrides for their owner. Keep View Drafts and temporary searches in the local user session. Keep scroll positions local. Deep links identify a Saved View by ID only and require owner access.

Refresh on startup, return to the app and after changes. Check the expected revision on each Saved View update. On conflict, offer to load the latest version, save a copy or explicitly apply the local version. Preserve the draft until the user decides.

## Consequences

Local filtering avoids a round trip for each edit. Other devices can show an older configuration between refreshes. Already loaded data remains usable offline. Failed saves retain the draft for explicit retry. When required data is incomplete, explain the affected criteria, show unavailable counts as a dash and offer retry. Missing data cannot establish zero matches.
