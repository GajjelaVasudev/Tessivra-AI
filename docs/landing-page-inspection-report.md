# Tessivra AI — Landing Page Stage 1 Inspection Report

**Date:** 2026-12-31  
**Stage:** 1 (Inspection Only — **no application code modified, no packages installed, no routes changed**)  
**Branch:** `feature/foundation`  
**HEAD:** `b913fc8920ae3eb3625a1dd7e51873bbfcf0ecb9`  
**Git Status:** 78 existing entries preserved (untouched).

---

## 1. Repository & Frontend Architecture Findings

- **Stack (`apps/web/package.json`):** React `19.1.1`, Vite `7.1.2`, TypeScript `5.9.2`, Tailwind CSS `3.4.17`, `class-variance-authority`, `clsx`, `tailwind-merge`, `lucide-react`, `better-auth`.
- **Testing:** Vitest `3.2.4` + Testing Library (`jsdom`), Playwright `1.65.2` (`playwright.config.ts` configured with `baseURL: http://127.0.0.1:4173`, `webServer` previewing `@tessivra/web`).
- **Routing:** **No router library installed.** `apps/web/src/App.tsx` inspects `window.location.pathname` (`/integrations`) and `?tab=` query param directly; `/` currently mounts the app/auth shell directly.
- **Design Tokens (`apps/web/src/index.css` & `tailwind.config.ts`):** Light-theme CSS custom properties (`--background: 210 20% 98%`, `--primary: 221 83% 48%`). Dark Obsidian + Spectral Violet tokens are **not** yet added (must be scoped to the landing page container so existing authenticated workspace UI is unaffected).
- **Existing UI Primitives (`apps/web/src/components/ui/`):** `badge.tsx`, `button.tsx`, `card.tsx`.
- **Fonts (`apps/web/index.html`):** System sans fallback only. `Manrope` and `Spline Sans Mono` are **not** currently loaded.
- **Animation Libraries:** **None installed** (no `motion` / `framer-motion` in `package.json`).
- **Workspace Skills & Rules (`.agents/`):** Read and aligned with `stitch-handoff`, `frontend-implementation`, `motion-engineering`, `visual-qa`, `accessibility-audit`, and `performance-engineering`.

---

## 2. Stitch ZIP Extraction & Complete Design Inventory

- **Source Archive:** `design/stitch/stitch_tessivra_ai.zip` (`3,090,303` bytes, **preserved unmodified**).
- **Extraction Directory:** `design/stitch/extracted/stitch_tessivra_ai/` (**succeeded, exit code `0`**).

| Extracted File | Bytes | Role / Classification |
| :--- | ---: | :--- |
| `tessivra_ai_design_system.md` | 5,922 | Canonical Obsidian & Spectral Violet design tokens, typography, spacing, radii, motion |
| `tessivra_ai_brand_mark_variants/code.html` | 12,907 | Flat interlocking diamond ribbon logo variants (SVG source) |
| `tessivra_ai_brand_mark_variants/screen.png` | 65,506 | Brand mark visual sheet (standalone, horizontal lockup, icon sizes, mono white/black) |
| `tessivra_ai_hero_policy_ripple/code.html` | 34,021 | **Approved Screen 1 — Hero** HTML/Tailwind export |
| `tessivra_ai_hero_policy_ripple/screen.png` | 856,249 | **Approved Screen 1 — Hero** screenshot |
| `tessivra_ai_section_follow_the_change/code.html` | 24,974 | **Approved Screen 2 — Follow the Change** HTML/Tailwind export |
| `tessivra_ai_section_follow_the_change/screen.png` | 331,385 | **Approved Screen 2 — Follow the Change** screenshot |
| `tessivra_ai_section_you_stay_in_control/code.html` | 16,260 | **Approved Screen 3 — You Stay in Control** HTML/Tailwind export |
| `tessivra_ai_section_you_stay_in_control/screen.png` | 251,924 | **Approved Screen 3 — You Stay in Control** screenshot |
| `tessivra_ai_closing_section_footer/code.html` | 17,435 | **Approved Screen 4 — Final CTA & Footer** HTML/Tailwind export |
| `tessivra_ai_closing_section_footer/screen.png` | 600,336 | **Approved Screen 4 — Final CTA & Footer** screenshot |
| `image_61cd36.png/screen.png` | 326,003 | Auxiliary reference image inside export |
| `image_92eb12.png/screen.png` | 648,596 | Auxiliary reference image inside export |

*No missing approved desktop landing screens; no separate mobile screenshots were included in the ZIP (mobile layouts will be carefully derived using responsive rules while preserving visual hierarchy).*

---

## 3. Copy & Design Discrepancy Check (Important)

1. **Return Policy phrasing in Stitch export (`Follow the Change`):** The Stitch screenshot renders *"Refunds are accepted within ~~7~~ **14 days** of delivery"*, while the prompt specifies:
   - Policy: *"Refunds are accepted within 7 days."* → *"Refunds are accepted within 14 days."*
   - Support SOP: *"Approve standard refund requests within 7 days of delivery."*
   - Customer FAQ: *"Items may be returned for a refund up to 7 days after receipt."*
   - Refund workflow: *"Auto-clear refund tickets within 7 days of purchase."*
   - Warranty terms: *"Report defects within 7 days."* (`Different rule · Not affected`)
   - **Plan:** Follow the prompt's exact wording in Stage 2 and explicitly highlight the **purchase vs. delivery/receipt** distinction in Step 3 (Evidence Panel) without claiming a confirmed contradiction.
2. **Dark Obsidian palette vs. existing app workspace:** The landing page uses dark Obsidian (`#07030F` / `#090412`) + Spectral Violet (`#8B4AE3`) + `primary` (`#7935D1`), whereas the existing app workspace is light-mode. **Plan:** Scope all landing-page CSS variables/classes strictly inside `.tessivra-landing` so zero existing authenticated screens are visually altered.
3. **Unverified external URLs (Missing Destinations):**
   - `Book a demo` → **no verified booking URL exists** in the repository.
   - `Privacy` & `Terms` → **no verified routes/URLs exist** in the repository.
   - `Sign in` / `Get started` → can safely route to the existing in-app auth screen (`/?view=app` or existing sign-in state).
   - **Plan:** Do **not** invent URLs. Render `Book a demo`, `Privacy`, and `Terms` as clearly flagged non-navigating placeholders / disabled-or-info triggers until verified destinations are supplied (or confirm preferred destinations in approval).

---

## 4. Proposed Stage 2 Architecture & Component Plan

- **Routing Strategy (minimal, zero new router dep):**
  - Keep existing authenticated workspace intact when signed in or when `?tab=` / `/integrations` is present.
  - Render `<LandingPage />` on `/` for unauthenticated visitors (or on `/landing` — **please confirm your preference in approval**; rendering at `/` for unauthenticated users with `Sign in` / `Get started` switching smoothly into the existing auth card preserves existing `?tab=` Playwright tests!).
- **Components under `apps/web/src/components/landing/`:**
  - `TessivraLogo.tsx` (flat geometric interlocking diamond/ribbon SVG extracted from `tessivra_ai_brand_mark_variants/code.html`)
  - `LandingNavigation.tsx` (Platform, How it works, Security, Sign in, Get started + accessible mobile drawer)
  - `HeroSection.tsx` (headline, copy, CTAs, `PolicyChangeVisual`, 3 affected cards + 1 ruled-out warranty card, status pill)
  - `FollowTheChangeSection.tsx` (4 steps + interactive step focus + `EvidencePanel` + visual-only `ReviewApprovalVisual`)
  - `ControlSection.tsx` (3 control columns: Access follows roles, Evidence on every finding, Approval before action)
  - `FinalCTASection.tsx` (closing CTA + footer with `© 2027 Tessivra AI`)
  - `ChangeThread.tsx` (continuous violet SVG path spanning Hero → Follow the Change → Control → Final CTA luminous dot, scroll-progressive via `stroke-dashoffset` / `requestAnimationFrame`, full static thread under `prefers-reduced-motion`, simplified vertical route on mobile)
  - `LandingPage.tsx` (orchestrates sections, `.tessivra-landing` theme scope, smooth scroll to `#follow-the-change`)
- **Files Expected to Change (Stage 2 only):**
  - `apps/web/index.html` (add `Manrope` + `Spline Sans Mono` Google Fonts link or confirm local fallback preference)
  - `apps/web/src/index.css` (scoped `.tessivra-landing` variables + reduced-motion utilities)
  - `apps/web/src/components/landing/*.tsx` (new modular landing components)
  - `apps/web/src/App.tsx` (minimal route gate preserving all existing tabs and auth flows)
  - `e2e/landing-page.spec.ts` (new Playwright verification across all 5 viewports)
  - `docs/landing-page-implementation-report.md`

---

## 5. Motion, Responsive, Accessibility & Performance Plan

- **Motion Strategy:** No new dependency required — use zero-dependency SVG `stroke-dashoffset` + `IntersectionObserver` + passive scroll listener (`requestAnimationFrame`) for the continuous violet thread and crisp `150–250ms` `cubic-bezier(0.23, 1, 0.32, 1)` `transform`/`opacity` reveals. *(Confirm if you prefer installing `motion` instead.)*
- **Responsive Strategy:** Explicitly verify `1440×900`, `1280×800`, `768px`, `390px`, and `360px` with zero horizontal overflow, responsive card stacking, accessible mobile menu, and simplified vertical violet thread on mobile.
- **Accessibility Risks:** Maintain ≥ 4.5:1 contrast on `#CDC2D6` / `#F0E8FF` over `#07030F` / `#120822`, single `<h1>`, semantic landmarks, visible focus rings, keyboard navigation, `aria-hidden="true"` on decorative thread SVG, and full `prefers-reduced-motion` support.
- **Performance Risks:** Avoid animating layout properties or continuous heavy blur filters; clean up scroll/intersection listeners on unmount.

---

## 6. Stage 2 Testing Plan

1. `npm run typecheck`, ESLint, Prettier, `npm run build`, `git diff --check`.
2. Existing Vitest suite (`App.test.tsx`) to confirm zero regressions on existing workspace/auth flows.
3. New Playwright suite `e2e/landing-page.spec.ts`: page load, smooth scroll CTAs, mobile menu, keyboard focus, reduced-motion static thread, zero console errors, zero horizontal overflow, and screenshots at `1440×900`, `1280×800`, `768px`, `390px`, `360px` compared visually against the 4 Stitch screenshots.

---

**STOPPED AT STAGE 1.** Please confirm before I begin Stage 2:
1. Approve rendering `<LandingPage />` on `/` for unauthenticated visitors (with `Sign in` / `Get started` opening the existing auth flow, keeping `?tab=` and `/integrations` unchanged), **or** prefer a dedicated `/landing` path?
2. Prefer **zero new dependencies** (lightweight SVG + CSS/rAF scroll thread) or installing `motion` (Motion for React)?
3. Confirm whether you have verified URLs for **Book a demo**, **Privacy**, and **Terms** — otherwise I will render them safely as non-invented placeholder triggers/info notes.
4. Approve adding Google Fonts links for `Manrope` and `Spline Sans Mono` in `apps/web/index.html`.
