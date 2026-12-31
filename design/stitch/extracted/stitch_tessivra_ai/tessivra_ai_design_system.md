---
name: "Tessivra AI — Obsidian & Spectral Violet"
description: "Dark monochrome Obsidian foundation with selective Spectral Violet accents for Tessivra AI's Organizational Change Impact Intelligence platform."
---

## Overview

Tessivra AI is an Organizational Change Impact Intelligence platform built for enterprise leaders, compliance teams, and operations architects. The visual language pairs a deep, quiet Obsidian and Midnight Violet foundation with selective, luminous Spectral Violet accents to communicate precision, interconnected knowledge, and change-awareness. Surfaces layer cleanly through tonal depth and subtle frosted glass rather than heavy shadows, while Manrope typography anchors every screen with geometric clarity.

## Colors

The color system preserves the core Tessivra AI brand palette (`deep-midnight`, `royal-purple`, `spectral-violet`, `soft-lavender`, `pale-lilac`) on a dark Obsidian surface hierarchy (`surface` through `surface-container-highest`). Spectral Violet (`#8B4AE3`) serves as the signature brand accent for active nodes, directional rim-lighting, and intelligence highlights, while interactive button fills use contrast-verified `primary` (`#7935D1`) with crisp white text.

```yaml
colors:
  deep-midnight: "#190B2E"
  royal-purple: "#4A1D78"
  spectral-violet: "#8B4AE3"
  soft-lavender: "#C2A4F4"
  pale-lilac: "#F0E8FF"
  obsidian: "#07030F"
  primary: "#7935D1"
  on-primary: "#FFFFFF"
  primary-container: "#4A1D78"
  on-primary-container: "#F0E8FF"
  secondary: "#C2A4F4"
  on-secondary: "#190B2E"
  surface: "#090412"
  surface-container-low: "#120822"
  surface-container: "#190B2E"
  surface-container-high: "#221437"
  surface-container-highest: "#382A4D"
  on-surface: "#F0E8FF"
  on-surface-variant: "#CDC2D6"
  outline: "#4A1D78"
  outline-variant: "#342E3D"
  error: "#FF5449"
  on-error: "#2A2A2A"
  warning: "#E19E41"
  on-warning: "#190B2E"
  success: "#4ADE80"
  on-success: "#07030F"
```

## Typography

Manrope drives both display headlines and body copy for a cohesive, geometric enterprise voice, paired with Spline Sans Mono for policy IDs, diff markers, and telemetry metrics.

```yaml
typography:
  display-xl:
    fontFamily: "Manrope"
    fontSize: 64px
    fontWeight: 700
    lineHeight: 68px
    letterSpacing: -1.8px
  display-xl-mobile:
    fontFamily: "Manrope"
    fontSize: 32px
    fontWeight: 700
    lineHeight: 38px
    letterSpacing: -0.8px
  display-lg:
    fontFamily: "Manrope"
    fontSize: 52px
    fontWeight: 700
    lineHeight: 58px
    letterSpacing: -1.4px
  display-lg-mobile:
    fontFamily: "Manrope"
    fontSize: 30px
    fontWeight: 700
    lineHeight: 36px
    letterSpacing: -0.6px
  headline-lg:
    fontFamily: "Manrope"
    fontSize: 28px
    fontWeight: 600
    lineHeight: 34px
    letterSpacing: -0.5px
  headline-md:
    fontFamily: "Manrope"
    fontSize: 20px
    fontWeight: 600
    lineHeight: 28px
    letterSpacing: -0.3px
  body-lg:
    fontFamily: "Manrope"
    fontSize: 18px
    fontWeight: 400
    lineHeight: 28px
    letterSpacing: -0.1px
  body-md:
    fontFamily: "Manrope"
    fontSize: 15px
    fontWeight: 400
    lineHeight: 23px
    letterSpacing: 0px
  label-lg:
    fontFamily: "Manrope"
    fontSize: 14px
    fontWeight: 600
    lineHeight: 20px
    letterSpacing: 0px
  label-sm:
    fontFamily: "Manrope"
    fontSize: 12px
    fontWeight: 600
    lineHeight: 16px
    letterSpacing: 0.4px
  mono-sm:
    fontFamily: "Spline Sans Mono"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0.3px
```

## Layout & Spacing

Desktop marketing hero layouts span a 1280px viewport with a 12-column fluid grid inside a max-width 1200px container, anchored by a strict 8px spacing rhythm. Generous negative space isolates the primary focal composition.

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 16px
  gutter-lg: 24px
  gutter-xl: 32px
  section: 48px
  page-margin: 40px
```

## Elevation & Depth

Depth is achieved through layered Obsidian surfaces (`surface` -> `surface-container` -> `surface-container-high`), directional Spectral Violet rim lighting (`outline` borders), and subtle atmospheric radial light fields that evoke luminous enterprise intelligence without muddy drop shadows.

## Shapes

Architectural cards and glassmorphic intelligence modules use crisp `16px` (`lg`) and `24px` (`xl`) radii, while action pills and status badges use `full` (`9999px`) rounding.

```yaml
rounded:
  sm: 6px
  DEFAULT: 10px
  md: 12px
  lg: 16px
  xl: 24px
  full: 9999px
```

## Motion & Micro-interaction

Interactions feel immediate and precise. Hover states and focus rings respond in `120ms`, while graph pulses and node transitions use smooth deceleration curves.

```yaml
motion:
  state-change:
    duration: 120ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 280ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
```

## Voice & Content Strategy

Tessivra AI speaks with calm, evidence-backed authority. Copy is concrete and operational—naming policies, clauses, workflows, teams, and contradictions directly rather than relying on generic AI hype. Headings use title case or crisp sentence case; action labels name the concrete outcome ("Explore Impact Graph", "Inspect Live Diff", "Request Enterprise Briefing").

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Typography** → `@components/typography.html` — `typography-display`, `typography-body`, `typography-label`
