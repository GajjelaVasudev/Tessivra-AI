# Frontend Workflow & Skill Routing Guide

**Approved pipeline:** `GOOGLE STITCH → ANTIGRAVITY → BROWSER QA → REFINEMENT → PRODUCTION`

## Skill Activation & Routing

| Stage | Task | Activate Skill |
| :--- | :--- | :--- |
| 1. Art Direction | Prepare Stitch prompt / explore visual direction | Global `enhance-prompt`, `taste-design`, `stitch::generate-design` |
| 2. Design Handoff | Retrieve approved Stitch screen, extract tokens/specs | `.agents/skills/stitch-handoff` |
| 3. Implementation | Build React 19 + TypeScript + Tailwind + shadcn/ui UI | `.agents/skills/frontend-implementation` (+ global `shadcn-ui`) |
| 4. Motion | Add transitions, dialogs, drawers, popovers, gestures | `.agents/skills/motion-engineering` |
| 5. Visual & E2E QA | Compare rendered screens vs Stitch, test states & viewports | `.agents/skills/visual-qa` |
| 6. Accessibility | Keyboard nav, ARIA, contrast, focus management, axe | `.agents/skills/accessibility-audit` |
| 7. Performance | Bundle size, waterfalls, re-renders, Core Web Vitals | `.agents/skills/performance-engineering` |
| 8. Polish & Critique | Surgical anti-slop review before final ship | `.agents/skills/ui-ux-review` |

## Non-Negotiable Principles

- Do **not** replace Google Stitch with another design-generation tool.
- Do **not** clone whole upstream skill repositories or introduce unreviewed install scripts.
- Always reuse existing components in `apps/web/src/components/ui/` and preserve real API contracts, authentication, and RBAC behavior.
- Never declare a frontend task complete merely because TypeScript compiles or Vite builds.
