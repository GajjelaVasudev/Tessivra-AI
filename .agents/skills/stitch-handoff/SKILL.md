---
name: stitch-handoff
description: >-
  Use this skill when retrieving approved designs from Google Stitch MCP,
  inspecting screenshots and design tokens, or translating Stitch screens into
  implementation handoff specifications (DESIGN.md, COMPONENTS.md,
  INTERACTIONS.md, RESPONSIVE.md).
---

# Stitch Handoff

Google Stitch is our approved visual design source of truth.

## Available StitchMCP Tools

Only use documented, actually mounted tools:
- Discovery: `list_projects`, `get_project`, `list_screens`, `get_screen`, `list_design_systems`
- Export / assets: `download_file`
- Design systems: `create_design_system`, `create_design_system_from_design_md`, `apply_design_system`, `update_design_system`, `upload_design_md`
- Editing (only when requested): `generate_screen_from_text`, `edit_screens`, `generate_variants`, `update_screen`

## Procedure

1. Retrieve the project and target screen via `get_project` and `get_screen`.
2. Inspect the screenshot and design system tokens; never guess colors or dimensions.
3. Compare tokens against `apps/web/src/index.css` and `apps/web/tailwind.config.ts`.
4. Populate or update `design/DESIGN.md`, `design/COMPONENTS.md`, `design/INTERACTIONS.md`, and `design/RESPONSIVE.md` using the repo templates in `design/`.
5. Hand off to `.agents/skills/frontend-implementation` — preserve layout, spacing, typography, hierarchy, borders, radii, and shadows verbatim.
