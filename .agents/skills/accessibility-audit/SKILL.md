---
name: accessibility-audit
description: >-
  Use this skill when auditing or improving keyboard navigation, ARIA semantics,
  color contrast, focus management, form labeling, or WCAG compliance in
  apps/web components and Playwright tests.
---

# Accessibility Audit

*Adapted from `vercel-labs/web-interface-guidelines` (MIT) and `dequelabs/axe-core` (MPL-2.0).*

## Checklist

- **Semantics:** One `<h1>` per page, logical heading order, native `<button>`/`<a>`/`<label>` elements (no clickable `<div>`s).
- **Keyboard & Focus:** Every interactive control reachable via `Tab`, operable via `Enter`/`Space`, modals dismissible with `Escape`, visible `focus-visible` outlines never stripped.
- **Labels & Errors:** Icon-only buttons carry `aria-label`; form errors connect via `aria-describedby` / `role="alert"`; status notices use `aria-live="polite"`.
- **Contrast & Size:** Body text ≥ `4.5:1` contrast, large text/UI components ≥ `3:1`; interactive touch targets comfortable (`≥ 36–44px` on mobile).
- **Motion:** Respect `prefers-reduced-motion`.

## Automated Audit (Optional DevDep)

`@axe-core/playwright` (MPL-2.0) is **not** currently installed in `package.json`. When approved by the team, install as a devDependency (`npm install --save-dev @axe-core/playwright`) and run `new AxeBuilder({ page }).analyze()` in Playwright tests. Until then, verify via semantic locators (`getByRole`, `getByLabel`) and manual keyboard checks.
