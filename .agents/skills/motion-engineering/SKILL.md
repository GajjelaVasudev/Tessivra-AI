---
name: motion-engineering
description: >-
  Use this skill when designing, implementing, or reviewing UI animations,
  micro-interactions, transitions, dialogs, drawers, popovers, tooltips, or
  reduced-motion accessibility in React and Tailwind CSS.
---

# Motion Engineering

*Adapted from `emilkowalski/skills` (MIT).*

## Core Timing & Easing Rules

- **Fast UI transitions:** Keep interactive micro-interactions between `150ms` and `250ms` (never exceed `300ms` for frequent UI controls like buttons, menus, or tabs).
- **Natural curves:** Use custom `cubic-bezier` or snappy springs rather than sluggish default `ease` or harsh `linear` motion.
- **Never use `ease-in` for UI entrances** (feels sluggish at start). Prefer `ease-out` (`cubic-bezier(0.23, 1, 0.32, 1)`) for entrances and crisp exits.
- **Origin-aware popovers & dialogs:** Animate from the trigger (`transform-origin`) using subtle scale (`0.95 → 1`), never `scale(0) → 1`.

## Performance & Accessibility

- Animate **only GPU-composited properties**: `transform` and `opacity` (avoid animating `width`, `height`, `top`, `left`, or `box-shadow` directly).
- Always respect `prefers-reduced-motion: reduce` (Tailwind `motion-safe:` / `motion-reduce:`).
- Ensure focus traps and keyboard dismissal (`Escape`) still feel instantaneous and never block user input during exits.

## Review Checklist

1. Does every transition have a clear spatial or feedback purpose?
2. Are frequent interactions under `250ms`?
3. Are `prefers-reduced-motion` users completely protected?
4. Zero layout thrashing (`transform`/`opacity` only)?
