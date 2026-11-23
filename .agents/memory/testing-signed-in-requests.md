---
name: Testing signed-in requests without a browser login
description: How to verify per-user access rules when the agent cannot complete the hosted login itself
---
The agent cannot complete the hosted login flow, so per-user rules are verified by inserting temporary rows into `users` and `sessions` in the development database and calling the API with a `sid` cookie set to the temporary session id. Admin checks are verified by starting the built server on a spare port with `ADMIN_EMAILS` set inline.

**Why:** Screenshots and the preview browser are always signed out, so they cannot show that two users see separate drafts.

**How to apply:** Use obviously fake ids and `@example.com` emails, give sessions a short expiry, and delete every temporary row (users, sessions, drafts, events) afterwards. A real two-account login test still has to be done by the user.
