# Visual QA Checklist & Skill Maintenance Guide

## Pre-Ship Visual QA Checklist

- [ ] Approved Stitch screenshot retrieved and compared (if screen has a Stitch reference).
- [ ] Layout proportions, typography, spacing, borders, radii, and shadows match approved design.
- [ ] Existing primitives in `apps/web/src/components/ui/` reused; semantic CSS tokens only.
- [ ] Loading, empty, error, disabled, and success states verified.
- [ ] Desktop (`1440×900`), tablet (`768×1024`), and mobile (`390×844`) checked with zero horizontal overflow.
- [ ] Keyboard navigation (`Tab`, `Enter`, `Space`, `Escape`) and visible focus outlines verified.
- [ ] `prefers-reduced-motion` respected; UI transitions `≤ 250ms` using `transform`/`opacity`.
- [ ] Zero console errors or unexpected network failures.
- [ ] `npm run typecheck`, ESLint, Prettier, relevant Vitest/Playwright tests, and `npm run build` exited `0`.

## Installation & Maintenance

- **Workspace skills location:** `.agents/skills/<skill-name>/SKILL.md` (auto-discovered by Antigravity with progressive disclosure).
- **Workspace rules location:** `.agents/rules/*.md`.
- **Global Stitch plugins:** Managed outside the repo in `~/.gemini/config/plugins/` (`stitch-build`, `stitch-design`, `stitch-utilities`).
- **Adding optional `@axe-core/playwright`:** Run `npm install --save-dev @axe-core/playwright` only after team approval (MPL-2.0 license).
- **Updating rules:** Keep every `SKILL.md` concise; push detailed reference material into `references/`. Never duplicate global Stitch plugin instructions.
