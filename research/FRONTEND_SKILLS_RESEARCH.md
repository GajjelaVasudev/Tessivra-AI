# Frontend Engineering Skills Research Report

**Date:** 2026-12-30  
**Workspace:** `G:\Tessivra AI`  
**Stack:** React `19.1.1`, Vite `7.1.2`, TypeScript `5.9.2`, Tailwind CSS `3.4.17`, shadcn/ui-style primitives (`badge.tsx`, `button.tsx`, `card.tsx`, `cva`, `clsx`, `tailwind-merge`, `lucide-react`), Vitest + Testing Library, Playwright `1.65.2`.  
**Visual Source of Truth:** Google Stitch (via installed `StitchMCP` with 18 tools and `stitch-build`, `stitch-design`, `stitch-utilities` plugins).

---

## 1. Environment Findings (Phase 1)

- **Antigravity Discovery:** Per built-in `agy-customizations`, workspace skills live in `.agents/skills/<name>/SKILL.md` (progressive disclosure via YAML `name` + `description`), workspace rules in `.agents/rules/*.md` or `AGENTS.md` / `GEMINI.md`, and global plugins in `~/.gemini/config/plugins/`.
- **Already Installed Global Plugins:** `stitch-build`, `stitch-design`, `stitch-utilities`, and `flutter`. These already supply:
  - `taste-design`, `design-md`, `enhance-prompt`, `site-md`, `stitch-loop`
  - `shadcn-ui`, `react-vite-dashboard`, `remotion`, `stitch::react-components`, `stitch::react-native`
  - `stitch::code-to-design`, `stitch::extract-design-md`, `stitch::extract-static-html`, `stitch::generate-design`, `stitch::manage-design-system`, `stitch::upload-to-stitch`
- **Available StitchMCP Tools:** `apply_design_system`, `create_design_system`, `create_design_system_from_design_md`, `create_project`, `delete_project`, `download_file`, `edit_screens`, `generate_screen_from_text`, `generate_variants`, `get_project`, `get_screen`, `list_design_systems`, `list_projects`, `list_screens`, `update_design_system`, `update_project`, `update_screen`, `upload_design_md`.
- **Workspace Customizations Prior to This Task:** None (no `.agents/`, `.agent/`, `AGENTS.md`, or `GEMINI.md` existed).

---

## 2. Candidate Repository Inventory (18 Evaluated)

### Group A — Existing Candidates (6)
1. **[Leonxlnx/taste-skill](https://github.com/Leonxlnx/taste-skill)** — MIT. `skills/taste-skill/SKILL.md`. Brief inference + 3 dials (`DESIGN_VARIANCE`, `MOTION_INTENSITY`, `VISUAL_DENSITY`), anti-AI-slop rules, system alignment (shadcn/ui, Carbon, Polaris), Node/Chromium pre-flight check. *Note: already covered partially by installed `taste-design`.*
2. **[pbakaus/impeccable](https://github.com/pbakaus/impeccable)** — Apache-2.0. Structured design vocabulary + sub-commands (`critique`, `polish`), layout modes (`Persuade`, `Operate`, `Read`, `Experience`), heuristic UX review paired with browser/detector checks.
3. **[Nutlope/hallmark](https://github.com/Nutlope/hallmark)** — MIT. Together AI design skill with thematic materials, job-first layouts, verbs (`audit`, `redesign`, `study`), anti-slop "Floor" gates, and `sloplint.mjs` programmatic linter (optional Puppeteer checks).
4. **[emilkowalski/skills](https://github.com/emilkowalski/skills)** — MIT. Focused motion & design-engineering bundle (`emil-design-eng`, `animate`, `review-animations`, `animation-vocabulary`, `apple-design`, `animate-expo`). Enforces `<300ms` UI transitions, custom cubic-beziers, avoiding `ease-in`/`scale(0)`, origin-aware popovers.
5. **[nextlevelbuilder/ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill)** — MIT. Broad UI/UX style/palette/typography reference catalog and `SKILL.md` workflow.
6. **[anthropics/skills](https://github.com/anthropics/skills)** — Apache-2.0 (`skills/frontend-design/SKILL.md`). Official modular Agent Skills standard reference + distinctive, anti-boilerplate frontend art direction.

### Group B — Newly Discovered Candidates (6)
7. **[Moddingflow/better-design](https://github.com/Moddingflow/better-design)** — MIT (bundled fonts separate, e.g. OFL-1.1). `SKILL.md` covering frontend design, typography, spacing, and UI polish.
8. **[PyModel/react-frontend-skills](https://github.com/PyModel/react-frontend-skills)** — MIT. Portable React/Next.js frontend engineering `SKILL.md` collection.
9. **[superdesigndev/superdesign-skill](https://github.com/superdesigndev/superdesign-skill)** — MIT. AI design-generation skill focused on drafting UI concepts inside agents. *Significant overlap with Google Stitch.*
10. **[RitvikChunamari/rcs-frontend-skill](https://github.com/RitvikChunamari/rcs-frontend-skill)** — MIT. End-to-end engineering discipline: inspect context → establish intent → protect real APIs/state/auth → responsive implementation → verify with evidence (separating verified vs assumed).
11. **[PGraeff/frontend-design-pro-agent-skill](https://github.com/PGraeff/frontend-design-pro-agent-skill)** — Community open agent skill. Multi-stack searchable rules (React, Next.js, Vue, Flutter, SwiftUI, RN), anti-slop directives, "no useless copy" rule.
12. **[aladicf/better-web-ui](https://github.com/aladicf/better-web-ui)** — Reference library (`hierarchy-checklist.md`, `personality-levers.md`, `surface-separation.md`) tailored for Cursor/Codex.

### Group C — Official Engineering Standards & Testing (4)
13. **[vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills)** — MIT. Official `vercel-react-best-practices` (eliminating async waterfalls, bundle size, re-renders) and `vercel-composition-patterns` (avoid boolean prop proliferation, compound components, React 19 patterns).
14. **[vercel-labs/web-interface-guidelines](https://github.com/vercel-labs/web-interface-guidelines)** — MIT. Crisp, enforceable web UI engineering guidelines (focus states, forms, typography, hit targets, motion, accessibility).
15. **[microsoft/playwright](https://github.com/microsoft/playwright)** — Apache-2.0. Already installed (`1.65.2`) in workspace! Native E2E interaction testing + free visual regression (`toHaveScreenshot()`).
16. **[dequelabs/axe-core](https://github.com/dequelabs/axe-core)** (`@axe-core/playwright`) — MPL-2.0. Industry-standard WCAG automated accessibility auditing engine; free for commercial test suites when unmodified.

### Group D — Additional High-Value Official Discoveries (2)
17. **[shadcn-ui/ui](https://github.com/shadcn-ui/ui)** (`skills/shadcn/SKILL.md`) — Official project-aware shadcn skill (`components.json`, semantic tokens, compose-don't-reinvent). *Complements already-installed `stitch-build/shadcn-ui` plugin.*
18. **[addyosmani/web-quality-skills](https://github.com/addyosmani/web-quality-skills)** — Stack-agnostic Core Web Vitals (LCP, INP, CLS), Lighthouse CLI, accessibility, and SEO engineering workflow.

---

## 3. Comparative Scoring Matrix (1–10)

| Repository | Design | Useful | Impl Qual | React/TS | TW/shadcn | Motion | A11y | Resp | Browser QA | Perf | Maint | Arch | AGY Compat | License | Low Dup |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `vercel-labs/agent-skills` | 4 | 10 | 10 | 10 | 7 | 3 | 6 | 5 | 4 | 10 | 10 | 10 | 10 | MIT | 9 |
| `vercel-labs/web-interface-guidelines` | 6 | 10 | 10 | 8 | 7 | 7 | 9 | 8 | 6 | 8 | 10 | 9 | 10 | MIT | 8 |
| `emilkowalski/skills` | 9 | 10 | 10 | 9 | 7 | 10 | 8 | 7 | 5 | 9 | 9 | 9 | 10 | MIT | 10 |
| `pbakaus/impeccable` | 9 | 9 | 9 | 7 | 6 | 6 | 8 | 8 | 8 | 6 | 9 | 9 | 9 | Apache-2.0 | 8 |
| `Nutlope/hallmark` | 9 | 8 | 8 | 6 | 6 | 5 | 8 | 8 | 8 | 5 | 9 | 9 | 9 | MIT | 7 |
| `Leonxlnx/taste-skill` | 9 | 8 | 8 | 7 | 7 | 6 | 7 | 8 | 8 | 5 | 9 | 9 | 9 | MIT | 5 |
| `anthropics/skills` (`frontend-design`) | 9 | 9 | 8 | 7 | 6 | 5 | 6 | 7 | 4 | 5 | 10 | 10 | 10 | Apache-2.0 | 7 |
| `RitvikChunamari/rcs-frontend-skill` | 7 | 9 | 9 | 8 | 7 | 5 | 8 | 9 | 9 | 6 | 8 | 9 | 10 | MIT | 8 |
| `microsoft/playwright` | 1 | 10 | 10 | 10 | 8 | 5 | 8 | 10 | 10 | 7 | 10 | 10 | 10 | Apache-2.0 | 10 |
| `dequelabs/axe-core` | 1 | 10 | 10 | 9 | 7 | 1 | 10 | 6 | 10 | 5 | 10 | 10 | 10 | MPL-2.0 | 10 |
| `addyosmani/web-quality-skills` | 3 | 9 | 9 | 8 | 6 | 4 | 9 | 7 | 8 | 10 | 9 | 9 | 9 | Open | 9 |
| `shadcn-ui/ui` (skill) | 7 | 9 | 9 | 10 | 10 | 4 | 8 | 8 | 4 | 7 | 10 | 9 | 10 | MIT | 5 |
| `nextlevelbuilder/ui-ux-pro-max-skill` | 8 | 7 | 7 | 6 | 6 | 4 | 6 | 6 | 4 | 4 | 8 | 7 | 8 | MIT | 4 |
| `Moddingflow/better-design` | 8 | 7 | 7 | 6 | 6 | 5 | 6 | 6 | 4 | 4 | 7 | 7 | 8 | MIT | 4 |
| `PyModel/react-frontend-skills` | 4 | 7 | 7 | 9 | 6 | 3 | 5 | 6 | 4 | 7 | 7 | 7 | 8 | MIT | 4 |
| `PGraeff/frontend-design-pro-agent-skill` | 7 | 6 | 6 | 7 | 6 | 4 | 6 | 6 | 4 | 4 | 7 | 7 | 8 | Open | 3 |
| `aladicf/better-web-ui` | 7 | 6 | 6 | 6 | 5 | 3 | 5 | 6 | 3 | 4 | 7 | 7 | 8 | Open | 4 |
| `superdesigndev/superdesign-skill` | 7 | 4 | 6 | 6 | 5 | 4 | 4 | 5 | 4 | 4 | 8 | 7 | 7 | MIT | 2 |

---

## 4. Key Overlaps & Missing Capabilities

- **High duplication cluster (Art Direction):** `taste-skill`, `ui-ux-pro-max-skill`, `better-design`, `frontend-design-pro-agent-skill`, and `better-web-ui` heavily overlap with our **already installed** `taste-design` + `enhance-prompt` + Google Stitch workflow.
- **Direct conflict with Stitch:** `superdesigndev/superdesign-skill` duplicates visual screen generation, which Google Stitch owns in our pipeline.
- **Genuinely missing prior to this system:**
  1. Motion & interaction craft (`emilkowalski/skills` principles: durations, easings, origin-aware popovers, reduced motion).
  2. React 19 composition & performance engineering (`vercel-labs/agent-skills` + `addyosmani/web-quality-skills`).
  3. Structured UI/UX critique, anti-slop polish, and evidence-first QA (`pbakaus/impeccable` + `Nutlope/hallmark` + `RitvikChunamari/rcs-frontend-skill` + `vercel-labs/web-interface-guidelines`).
  4. Automated accessibility & visual regression gates (`@axe-core/playwright` + Playwright `toHaveScreenshot()`).
  5. Explicit **Stitch-to-Antigravity handoff governance** (`design/DESIGN.md`, `COMPONENTS.md`, `INTERACTIONS.md`, `RESPONSIVE.md`).
