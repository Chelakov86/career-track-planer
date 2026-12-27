# Store Saved Views in the user's account

**Status**: accepted

The board currently keeps filter selections in browser session storage. Users need to reuse their own filter combinations across devices, so the account will own each Saved View and store its rules. Opening a Saved View evaluates those rules against current data.

## Consequences

- Each user can access only their own Saved Views. Rule changes must account for definitions saved by earlier versions.
- Saving a view requires durable storage and handling failed writes. Browser storage alone cannot provide cross-device access.
