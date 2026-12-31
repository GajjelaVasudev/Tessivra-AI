# Frontend Skill Selection & Architecture Plan

**Workflow:** `GOOGLE STITCH → ANTIGRAVITY → BROWSER QA → REFINEMENT → PRODUCTION`

---

## 1. Selection Decisions

| Candidate | Decision | Rationale |
| :--- | :--- | :--- |
| **Google Stitch MCP + installed plugins** (`stitch-design`, `stitch-build`, `stitch-utilities`) | **Keep (Already Installed)** | Approved visual source of truth; provides 18 MCP tools + 13+ Stitch skills including `taste-design`, `design-md`, `enhance-prompt`, `shadcn-ui`. |
| **microsoft/playwright** | **Keep (Already Installed)** | `1.65.2` already in workspace devDependencies; handles E2E + `toHaveScreenshot()` visual regression. |
| **emilkowalski/skills** | **Adapt (Layer 4)** | Unique, high-craft motion rules (`<300ms`, custom cubic-beziers, no `ease-in`/`scale(0)`, origin-aware popovers, reduced motion). Zero overlap with Stitch plugins. |
| **vercel-labs/agent-skills** (`react-best-practices`, `composition-patterns`) | **Adapt (Layer 3)** | Authoritative React 19 composition & performance guidance (no boolean prop sprawl, async waterfall elimination, bundle hygiene). |
| **vercel-labs/web-interface-guidelines** | **Adapt (Layer 5)** | Crisp, enforceable UI audit checklist (focus, forms, hit targets, motion, typography, ARIA). |
| **pbakaus/impeccable** | **Adapt (Layer 5)** | Structured `critique` + surgical `polish` pass without rewriting working logic. |
| **Nutlope/hallmark** | **Adapt (Layer 1 & 5)** | Job-first layout checks and anti-slop "Floor" verification rules. |
| **RitvikChunamari/rcs-frontend-skill** | **Adapt (Layer 3 & 5)** | Context-first workflow, protecting real APIs/auth/state, separating verified browser evidence from assumptions. |
| **dequelabs/axe-core** (`@axe-core/playwright`) | **Reference / Recommended DevDep (Layer 5)** | MPL-2.0 WCAG automation. Referenced in `accessibility-audit` skill; install `@axe-core/playwright` when team approves adding a devDependency. |
| **addyosmani/web-quality-skills** | **Adapt (Layer 5)** | Core Web Vitals (LCP, INP, CLS) measurement-first workflow. |
| **anthropics/skills** (`frontend-design`) | **Reference (Layer 6)** | Adopted its progressive-disclosure modular `SKILL.md` + `references/` architecture. |
| **shadcn-ui/ui** (skill) | **Reference (Layer 3)** | Complements already-installed `stitch-build/shadcn-ui` plugin for `components.json` awareness. |
| **Leonxlnx/taste-skill** | **Reference Only** | Redundant with already-installed `stitch-utilities/taste-design`; borrow brief-inference concept only. |
| **superdesigndev/superdesign-skill** | **REJECT** | Duplicates Google Stitch's design-generation role. |
| **nextlevelbuilder/ui-ux-pro-max-skill** | **REJECT** | Redundant with `taste-design` + `enhance-prompt` + Stitch. |
| **Moddingflow/better-design** | **REJECT** | Overlaps heavily with `taste-design` and `impeccable` with lower engineering specificity. |
| **PyModel/react-frontend-skills** | **REJECT** | Superseded by higher-authority `vercel-labs/agent-skills`. |
| **PGraeff/frontend-design-pro-agent-skill** | **REJECT** | Multi-stack aggregator duplicating rules already curated from primary sources. |
| **aladicf/better-web-ui** | **REJECT** | Narrower reference subset redundant with `impeccable` + `hallmark`. |

---

## 2. Six-Layer Workspace Architecture (`.agents/`)

Built using Antigravity's native workspace discovery root (`.agents/skills/<name>/SKILL.md` + `.agents/rules/*.md`), avoiding duplication with global Stitch plugins:

- **Layer 1 — Design Intelligence** → Global Stitch plugins (`taste-design`, `enhance-prompt`, `design-md`) + `.agents/skills/ui-ux-review`
- **Layer 2 — Design Handoff** → `.agents/skills/stitch-handoff` + `design/` templates (`DESIGN.md`, `COMPONENTS.md`, `INTERACTIONS.md`, `RESPONSIVE.md`)
- **Layer 3 — Frontend Implementation** → `.agents/skills/frontend-implementation` (React 19, Vite, Tailwind, shadcn/ui, real API/state protection)
- **Layer 4 — Motion & Interaction** → `.agents/skills/motion-engineering` (adapted from `emilkowalski/skills`)
- **Layer 5 — Visual & Technical QA** → `.agents/skills/visual-qa`, `.agents/skills/accessibility-audit`, `.agents/skills/performance-engineering`, `.agents/skills/ui-ux-review`
- **Layer 6 — Agent Workflow & Routing** → `.agents/rules/frontend-workflow.md` + `.agents/rules/design-fidelity.md` + `.agents/rules/quality-gates.md`

---

## 3. Why We Chose Curated Local Skills Over Cloning Repos

1. **Zero bloat / zero dead context:** Progressive disclosure loads only concise `SKILL.md` files on demand.
2. **Zero security risk:** No unreviewed install scripts (`install.sh` / third-party CLI runners) or external API dependencies introduced.
3. **Full attribution & license clarity:** All adapted principles come from MIT / Apache-2.0 / MPL-2.0 sources.
4. **Google Stitch authority preserved:** Every implementation skill treats approved Stitch screens as the immutable visual specification unless the user explicitly approves changes.
