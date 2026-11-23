---
name: Object storage quirks
description: Library version pin and test hygiene for the private draft file storage
---
Keep `@google-cloud/storage` on ^7 and `google-auth-library` on ^9.

**Why:** A plain install pulled storage v9, and every storage call failed with "Unable to detect a Project Id in the current environment". The provided storage client setup (which must not be edited) only works with v7.

**How to apply:** If storage calls fail with that message after a dependency update, check the installed major version first.

When testing uploads with temporary users, delete their stored files before deleting their rows (use the account deletion endpoint, or list and delete the private upload prefix).

**Why:** Deleting a test user row cascades to drafts, which leaves files in storage that nothing points at; they would never be cleaned up, which breaks the 24-hour deletion promise.

A spare test server started with a short `timeout` can be dead by the next command; start, use and stop it inside one command.
