---
name: Publish failure history
description: What past failed publishes looked like and what was ruled out
---
2026-11-23: first publish failed with no failure message. Both builds finished, the log stopped while image layers were being pushed, and there were no runtime logs for the revision. The production server build started locally and answered the health path, and no production secret was missing. Treated as a likely platform-side failure; advice was one retry.

**How to apply:** If a later publish fails at the same point with the same empty message, do not keep changing code; report what was checked and point the user to Replit support.

2026-11-30: user asked again to debug a failed publish, but the build history still held only the 2026-11-23 build; no retry had been recorded. Project size was about 2 GB (limit for this kind of publish is 8 GiB per Replit docs), `.local` is excluded from the image, all secrets exist in production, health path answered 200. Still nothing local to fix.

**How to apply:** first list the builds and compare dates before assuming a new failure; ask the user what message they saw if the history shows no new attempt.
