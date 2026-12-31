import { useEffect, useState } from "react";

interface Point {
  x: number;
  y: number;
}

interface ThreadGeometry {
  width: number;
  height: number;
  isDesktop: boolean;
  trunkPath: string;
  controlArmPath: string;
  controlNodes: Point[];
  stepNodes: Array<{ id: string; point: Point }>;
  terminalDot: Point | null;
}

function centerOf(el: Element | null, containerRect: DOMRect): Point | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return {
    x: r.left + r.width / 2 - containerRect.left,
    y: r.top + r.height / 2 - containerRect.top,
  };
}

function bottomCenterOf(el: Element | null, containerRect: DOMRect): Point | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return {
    x: r.left + r.width / 2 - containerRect.left,
    y: r.bottom - containerRect.top,
  };
}

/**
 * Single page-level continuous violet thread connecting all four landing sections:
 * Hero policy card -> Follow the Change steps rail -> visibly across Section 2/3 gap ->
 * horizontal rail through all 3 Control card nodes -> down through Section 3/4 gap ->
 * terminates at the luminous dot above the Final CTA headline.
 *
 * Measured in shared <main> document coordinates via ResizeObserver + passive scroll rAF.
 * Zero new dependencies; respects prefers-reduced-motion.
 */
export function ChangeThread({
  containerRef,
  layoutVersion,
  activeStep,
}: {
  containerRef: React.RefObject<HTMLElement | null>;
  layoutVersion: number;
  activeStep: number;
}) {
  const [geometry, setGeometry] = useState<ThreadGeometry | null>(null);
  const [progress, setProgress] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") {
      setReducedMotion(true);
      return;
    }
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => {
      setReducedMotion(e.matches);
    };
    mq.addEventListener("change", onChange);
    return () => {
      mq.removeEventListener("change", onChange);
    };
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const measure = () => {
      const rect = el.getBoundingClientRect();
      const width = Math.max(rect.width, 320);
      const height = Math.max(rect.height, 400);
      const isDesktop = width >= 1024;

      const heroOrigin = bottomCenterOf(
        el.querySelector('[data-thread-anchor="hero-origin"]'),
        rect,
      );
      const stepEls = [1, 2, 3, 4].map((num) => ({
        id: String(num),
        point: centerOf(el.querySelector(`[data-thread-anchor="step-${String(num)}"]`), rect),
      }));
      const validSteps = stepEls.filter((s): s is { id: string; point: Point } => s.point !== null);
      const ctrl1 = centerOf(el.querySelector('[data-thread-anchor="ctrl-1"]'), rect);
      const ctrl2 = centerOf(el.querySelector('[data-thread-anchor="ctrl-2"]'), rect);
      const ctrl3 = centerOf(el.querySelector('[data-thread-anchor="ctrl-3"]'), rect);
      const terminalDot = centerOf(el.querySelector('[data-thread-anchor="cta-dot"]'), rect);

      const firstStep = validSteps[0];
      const lastStep = validSteps[validSteps.length - 1];
      if (!heroOrigin || !firstStep || !lastStep || !terminalDot) {
        return;
      }

      if (isDesktop && ctrl1 && ctrl2 && ctrl3) {
        const railX = firstStep.point.x;
        const firstStepY = firstStep.point.y;
        const lastStepY = lastStep.point.y;
        const ctrlY = (ctrl1.y + ctrl2.y + ctrl3.y) / 3;
        const dropToStepsY = firstStepY - 78;
        const curveOutStartY = Math.min(lastStepY + 56, ctrlY - 110);
        const turnRadius = 82;

        // Primary continuous path: Hero policy card -> left-safe sweep -> rail beside Steps 1..4 ->
        // visibly across Section 2/3 gap -> graceful wide curve onto elevated Control rail
        // (36px cleanly above card top borders) -> straight down from center Control node to terminal dot.
        const heroExitX = heroOrigin.x - 104;
        const trunkPath = [
          `M ${heroOrigin.x.toFixed(1)} ${heroOrigin.y.toFixed(1)}`,
          `C ${heroExitX.toFixed(1)} ${(heroOrigin.y + 42).toFixed(1)}, ${railX.toFixed(1)} ${(dropToStepsY - 120).toFixed(1)}, ${railX.toFixed(1)} ${dropToStepsY.toFixed(1)}`,
          `L ${railX.toFixed(1)} ${curveOutStartY.toFixed(1)}`,
          `C ${railX.toFixed(1)} ${(ctrlY - 18).toFixed(1)}, ${(railX + turnRadius * 0.4).toFixed(1)} ${ctrlY.toFixed(1)}, ${ctrl1.x.toFixed(1)} ${ctrlY.toFixed(1)}`,
          `L ${ctrl2.x.toFixed(1)} ${ctrlY.toFixed(1)}`,
          `L ${terminalDot.x.toFixed(1)} ${terminalDot.y.toFixed(1)}`,
        ].join(" ");

        // Continuous extension arm across all three control nodes (ctrl-1 -> ctrl-2 -> ctrl-3)
        // sharing the exact stroke coordinate y = ctrlY and origin at ctrl-1.x.
        const controlArmPath = [
          `M ${ctrl1.x.toFixed(1)} ${ctrlY.toFixed(1)}`,
          `L ${ctrl3.x.toFixed(1)} ${ctrlY.toFixed(1)}`,
        ].join(" ");

        setGeometry({
          width,
          height,
          isDesktop: true,
          trunkPath,
          controlArmPath,
          controlNodes: [
            { x: ctrl1.x, y: ctrlY },
            { x: ctrl2.x, y: ctrlY },
            { x: ctrl3.x, y: ctrlY },
          ],
          stepNodes: validSteps.map((s) => ({ id: s.id, point: { x: railX, y: s.point.y } })),
          terminalDot,
        });
      } else {
        // Tablet & Mobile: simplified clean left-gutter vertical continuous thread
        // positioned safely outside card borders (gutterX = 11px) on 360px–1023px.
        const gutterX = 11;
        const heroDropY = heroOrigin.y + 44;
        const preDotY = Math.max(terminalDot.y - 110, lastStep.point.y + 120);

        const trunkPath = [
          `M ${heroOrigin.x.toFixed(1)} ${heroOrigin.y.toFixed(1)}`,
          `C ${heroOrigin.x.toFixed(1)} ${heroDropY.toFixed(1)}, ${gutterX.toFixed(1)} ${(heroDropY + 10).toFixed(1)}, ${gutterX.toFixed(1)} ${(heroDropY + 58).toFixed(1)}`,
          `L ${gutterX.toFixed(1)} ${preDotY.toFixed(1)}`,
          `C ${gutterX.toFixed(1)} ${(terminalDot.y - 52).toFixed(1)}, ${terminalDot.x.toFixed(1)} ${(terminalDot.y - 78).toFixed(1)}, ${terminalDot.x.toFixed(1)} ${(terminalDot.y - 32).toFixed(1)}`,
          `L ${terminalDot.x.toFixed(1)} ${terminalDot.y.toFixed(1)}`,
        ].join(" ");

        setGeometry({
          width,
          height,
          isDesktop: false,
          trunkPath,
          controlArmPath: "",
          controlNodes: [],
          stepNodes: [],
          terminalDot,
        });
      }
    };

    measure();
    const ro =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(() => {
            measure();
          })
        : null;
    ro?.observe(el);
    window.addEventListener("resize", measure, { passive: true });
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [containerRef, layoutVersion]);

  useEffect(() => {
    if (reducedMotion) {
      setProgress(1);
      return;
    }

    let rafId = 0;
    const update = () => {
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const total = Math.max(rect.height - window.innerHeight + 60, 1);
      // Start visibly drawn through Hero -> Section 2 transition on initial load,
      // and reach 100% right into the Final CTA terminal dot at max scroll.
      const maxScroll = Math.max(document.documentElement.scrollHeight - window.innerHeight - 8, 1);
      const raw = Math.min(Math.max(window.scrollY / maxScroll, 0), 1);
      const fallback = Math.min(Math.max(-rect.top / total, 0), 1);
      setProgress(Math.min(1, 0.28 + Math.max(raw, fallback) * 0.72));
    };

    const onScroll = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(update);
    };

    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [containerRef, reducedMotion]);

  if (!geometry) return null;

  const effectiveProgress = reducedMotion ? 1 : progress;
  const controlArmProgress = reducedMotion
    ? 1
    : Math.min(1, Math.max(0, (effectiveProgress - 0.56) / 0.16));

  return (
    <svg
      aria-hidden="true"
      width={geometry.width}
      height={geometry.height}
      viewBox={`0 0 ${String(geometry.width)} ${String(geometry.height)}`}
      className="pointer-events-none absolute inset-0 z-[5] block overflow-visible"
      fill="none"
    >
      <defs>
        <linearGradient
          id="tessivra-continuous-grad"
          x1="0"
          y1="0"
          x2="0"
          y2={String(geometry.height)}
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#C2A4F4" stopOpacity="0.82" />
          <stop offset="32%" stopColor="#8B4AE3" stopOpacity="0.92" />
          <stop offset="68%" stopColor="#C2A4F4" stopOpacity="0.95" />
          <stop offset="100%" stopColor="#F0E8FF" stopOpacity="1" />
        </linearGradient>
        <filter id="tessivra-node-glow" x="-150%" y="-150%" width="400%" height="400%">
          <feGaussianBlur stdDeviation="4.5" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      {/* Subtle continuous base rail so route stays faintly legible ahead of scroll */}
      <path
        d={geometry.trunkPath}
        stroke="rgba(139,74,227,0.22)"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {geometry.controlArmPath && (
        <path
          d={geometry.controlArmPath}
          stroke="rgba(139,74,227,0.22)"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      )}

      {/* Soft ambient halo stroke behind main luminous thread */}
      <path
        d={geometry.trunkPath}
        stroke="#8B4AE3"
        strokeOpacity="0.28"
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
        pathLength={1}
        strokeDasharray="1"
        strokeDashoffset={String(1 - effectiveProgress)}
      />
      {geometry.controlArmPath && controlArmProgress > 0 && (
        <path
          d={geometry.controlArmPath}
          stroke="#8B4AE3"
          strokeOpacity="0.28"
          strokeWidth="5"
          strokeLinecap="round"
          pathLength={1}
          strokeDasharray="1"
          strokeDashoffset={String(1 - controlArmProgress)}
        />
      )}

      {/* Crisp continuous scroll-drawn violet thread */}
      <path
        d={geometry.trunkPath}
        stroke="url(#tessivra-continuous-grad)"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        pathLength={1}
        strokeDasharray="1"
        strokeDashoffset={String(1 - effectiveProgress)}
      />
      {geometry.controlArmPath && controlArmProgress > 0 && (
        <path
          d={geometry.controlArmPath}
          stroke="#C2A4F4"
          strokeWidth="1.6"
          strokeLinecap="round"
          pathLength={1}
          strokeDasharray="1"
          strokeDashoffset={String(1 - controlArmProgress)}
        />
      )}

      {/* Step anchor nodes aligned directly on the desktop rail */}
      {geometry.stepNodes.map((node) => {
        const isCurrent = node.id === String(activeStep);
        return (
          <g key={node.id}>
            {isCurrent && (
              <circle
                cx={node.point.x}
                cy={node.point.y}
                r="10"
                fill="#8B4AE3"
                fillOpacity="0.34"
                filter="url(#tessivra-node-glow)"
              />
            )}
            <circle
              cx={node.point.x}
              cy={node.point.y}
              r={isCurrent ? "4" : "3"}
              fill={isCurrent ? "#F0E8FF" : "#8B4AE3"}
              fillOpacity={isCurrent ? "1" : "0.75"}
            />
          </g>
        );
      })}

      {/* Control card luminous nodes seated dead-center on the horizontal thread arm */}
      {geometry.controlNodes.map((pt, idx) => (
        <g key={`ctrl-node-${String(idx)}`}>
          <circle
            cx={pt.x}
            cy={pt.y}
            r="10"
            fill="#8B4AE3"
            fillOpacity={controlArmProgress > idx * 0.25 ? "0.42" : "0.14"}
            filter="url(#tessivra-node-glow)"
          />
          <circle
            cx={pt.x}
            cy={pt.y}
            r="4"
            fill={controlArmProgress > idx * 0.25 ? "#F0E8FF" : "#C2A4F4"}
          />
        </g>
      ))}

      {/* Terminal luminous dot at exact end of the continuous thread */}
      {geometry.terminalDot && (
        <g>
          <circle
            cx={geometry.terminalDot.x}
            cy={geometry.terminalDot.y}
            r="15"
            fill="#8B4AE3"
            fillOpacity="0.38"
            filter="url(#tessivra-node-glow)"
          />
          <circle
            cx={geometry.terminalDot.x}
            cy={geometry.terminalDot.y}
            r="5"
            fill="#F0E8FF"
            filter="url(#tessivra-node-glow)"
          />
        </g>
      )}
    </svg>
  );
}
