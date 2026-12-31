---
name: ui-ux-review
description: >-
  Use this skill for structured UI/UX critique, surgical visual polish,
  hierarchy review, copy clarity checks, and anti-AI-slop auditing before
  shipping frontend changes.
---

# UI/UX Critique & Polish Review

*Adapted from `pbakaus/impeccable` (Apache-2.0), `Nutlope/hallmark` (MIT), and `vercel-labs/web-interface-guidelines` (MIT).*

## Workflow

1. **Critique (read-only first):** Evaluate visual hierarchy, density, alignment, contrast, copy clarity, and state completeness against the approved Stitch design.
2. **Anti-slop floor checks:**
   - No generic decorative gradients or glowing blobs unrelated to the approved design.
   - No meaningless cards-inside-cards nesting or eyebrow badges on every heading.
   - No useless filler copy explaining obvious button/section labels.
   - No fabricated placeholder metrics or fake status badges.
3. **Surgical polish:** Fix concrete spacing, alignment, focus, overflow, or copy issues without rewriting working business logic or redesigning approved Stitch screens.
4. **Report:** List exact defects found, fixes applied, and any design-level suggestions requiring user approval before changing Stitch.
