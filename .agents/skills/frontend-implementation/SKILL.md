---
name: frontend-implementation
description: >-
  Use this skill when implementing or updating React 19, TypeScript, Tailwind CSS,
  and shadcn/ui components in apps/web while preserving real API contracts,
  authorization, and design fidelity.
---

# Frontend Implementation

*Adapted from `vercel-labs/agent-skills` (MIT), `RitvikChunamari/rcs-frontend-skill` (MIT), and `shadcn-ui/ui` conventions.*

## Before Writing Code

1. Inspect existing primitives in `apps/web/src/components/ui/` (`badge.tsx`, `button.tsx`, `card.tsx`) and shared helpers in `apps/web/src/lib/`.
2. Read the approved Stitch handoff specs in `design/` if present.
3. Confirm exact backend API request/response shapes and RBAC permission flags.

## Implementation Rules

- **Reuse before creating:** Compose existing UI primitives with semantic tokens (`bg-background`, `text-foreground`, `text-muted-foreground`, `border-border`, `bg-primary`, `text-destructive`). Avoid raw hardcoded hex colors.
- **Clean React 19 composition:** Avoid boolean prop sprawl (`isLarge`, `hasIcon`, `isAlt`); prefer compound components, `cva` variants, and clean explicit props. Do not add unnecessary `forwardRef` wrappers in React 19.
- **Protect real wiring:** Preserve API contracts, error handling, AbortSignal cancellation in `useEffect`, and server-enforced permission gating. Never replace real data calls with mock success states.
- **Complete states:** Implement loading, empty, error, disabled, and success states for every data-driven view.
- **No unnecessary dependencies:** Do not add packages unless justified and approved.

## Verification

Run `npm run typecheck`, ESLint on modified files, relevant Vitest/Playwright tests, and `npm run build`.
