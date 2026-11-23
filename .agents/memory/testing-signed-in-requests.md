---
name: Testing signed-in requests without a browser login
description: How to verify per-user access rules when the agent cannot complete the hosted login itself
---
The agent cannot complete the hosted login flow, so per-user rules are verified by inserting temporary rows into `users` and `sessions` in the development database and calling the API with a `sid` cookie set to the temporary session id. Admin checks are verified by starting the built server on a spare port with `ADMIN_EMAILS` set inline.

**Why:** Screenshots and the preview browser are always signed out, so they cannot show that two users see separate drafts.

**How to apply:** Use obviously fake ids and `@example.com` emails, give sessions a short expiry, and delete every temporary row (users, sessions, drafts, events) afterwards. A real two-account login test still has to be done by the user.

## Log in inside the embedded preview
2026-11-23: the user reported log in "doesn't work in preview". Server logs showed repeated requests to start the login and none ever reaching the callback, while the same login start checked from the shell redirected correctly. Change made: when the app runs inside a frame, the login opens in a new browser tab, and auth state is re-read when the tab regains focus. Afterwards a real user row appeared in the development database, so a login completed.

**How to apply:** If login is reported broken again, first check the server log for a callback request. No callback means the person never got through the hosted login page (ask what they saw); a callback followed by another login start means the code exchange failed (now logged as a warning).
