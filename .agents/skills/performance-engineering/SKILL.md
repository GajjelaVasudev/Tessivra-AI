---
name: performance-engineering
description: >-
  Use this skill when optimizing React rendering, bundle size, async data
  fetching waterfalls, or Core Web Vitals (LCP, INP, CLS) in apps/web.
---

# Performance Engineering

*Adapted from `vercel-labs/agent-skills` (`react-best-practices`, MIT) and `addyosmani/web-quality-skills`.*

## Priorities (Highest Impact First)

1. **Eliminate async waterfalls:** Run independent fetches in parallel (`Promise.all`) with `AbortController` cancellation on unmount.
2. **Keep bundles lean:** Avoid heavy dependencies for small helpers; lazy-load large rarely used tabs/routes if bundle grows significantly (`vite build` chunk warnings).
3. **Avoid unnecessary re-renders:** Derive computed values with `useMemo` only when non-trivial; keep state colocated near consumers; clean up polling intervals on unmount or terminal state.
4. **Core Web Vitals targets:**
   - **LCP** ≤ `2.5s` (prioritize hero content, avoid render-blocking assets)
   - **INP** ≤ `200ms` (keep click/input handlers light)
   - **CLS** ≤ `0.1` (reserve dimensions for async lists/media/badges)

## Measurement

Verify changes with `npm run build` chunk size output and real browser profiling/timing before claiming improvements.
