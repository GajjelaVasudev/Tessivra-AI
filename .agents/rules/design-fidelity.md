# Design Fidelity Rules — Google Stitch Is the Source of Truth

Before implementing any approved screen:

1. Retrieve the approved Stitch reference via `StitchMCP` (`get_project`, `list_screens`, `get_screen`, `download_file`).
2. Inspect the screenshot and design system metadata (`list_design_systems`).
3. Map layout, proportions, typography, colors, spacing, borders, radii, shadows, and hierarchy against existing tokens in `apps/web/src/index.css` and `apps/web/tailwind.config.ts`.
4. Document handoff details in `design/` (`DESIGN.md`, `COMPONENTS.md`, `INTERACTIONS.md`, `RESPONSIVE.md`) when adding or revising a major screen.

## Strict Preservation

- Do **not** redesign approved Stitch screens during implementation.
- Do **not** alter component placement, visual hierarchy, color palette, spacing rhythm, or border/radius styling without explicit user approval.
- If an accessibility, responsiveness, or usability defect requires deviating from the Stitch design, **report it separately and ask before modifying the approved visual design**.
