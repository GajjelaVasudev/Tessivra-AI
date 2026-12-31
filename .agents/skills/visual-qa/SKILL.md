---
name: visual-qa
description: >-
  Use this skill when verifying rendered frontend UI in a real browser or
  Playwright, comparing against Google Stitch references, checking responsive
  viewports, or performing visual regression verification.
---

# Visual & Browser QA

*Adapted from `microsoft/playwright` (Apache-2.0), `RitvikChunamari/rcs-frontend-skill` (MIT), and `Nutlope/hallmark` (MIT).*

## Procedure

1. Start the app or run Playwright against the target route (mocked or live APIs as appropriate).
2. Capture and inspect actual rendered screens across viewports:
   - Desktop: `1440×900`
   - Tablet: `768×1024`
   - Mobile: `390×844`
3. Compare against the approved Stitch screenshot for layout, hierarchy, typography, spacing, borders, radii, shadows, and alignment.
4. Exercise interactive flows: buttons, forms, validation errors, conflict/retry flows, disabled unauthorized states, loading, empty, and success states.
5. Check console errors, network failures, horizontal overflow, clipped text, and broken links.
6. Use Playwright `toHaveScreenshot()` with deterministic mocking/masking for regression-sensitive views.
7. Report **exact** evidence: what passed in browser, what used mocks, and what remains unverified.
