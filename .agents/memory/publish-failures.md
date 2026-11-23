---
name: Publish failure history
description: What past failed publishes looked like and what was ruled out
---
2026-11-23: first publish failed with no failure message. Both builds finished, the log stopped while image layers were being pushed, and there were no runtime logs for the revision. The production server build started locally and answered the health path, and no production secret was missing. Treated as a likely platform-side failure; advice was one retry.

**How to apply:** If a later publish fails at the same point with the same empty message, do not keep changing code; report what was checked and point the user to Replit support.
