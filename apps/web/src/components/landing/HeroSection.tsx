import { useEffect, useRef, useState } from "react";
import { ArrowRight } from "lucide-react";

interface HeroSectionProps {
  onSeeItInAction: () => void;
  onPlaceholderNotice: (label: string) => void;
}

interface BranchPath {
  d: string;
  endX: number;
  endY: number;
}

interface HeroCurves {
  width: number;
  height: number;
  originX: number;
  originY: number;
  branches: BranchPath[];
}

export function HeroSection({ onSeeItInAction, onPlaceholderNotice }: HeroSectionProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const policyCardRef = useRef<HTMLDivElement | null>(null);
  const sopCardRef = useRef<HTMLDivElement | null>(null);
  const faqCardRef = useRef<HTMLDivElement | null>(null);
  const workflowCardRef = useRef<HTMLDivElement | null>(null);
  const [curves, setCurves] = useState<HeroCurves | null>(null);
  const [hoveredBranch, setHoveredBranch] = useState<number | null>(null);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const measure = () => {
      const sRect = stage.getBoundingClientRect();
      if (sRect.width < 640 || !policyCardRef.current) {
        setCurves(null);
        return;
      }
      const oRect = policyCardRef.current.getBoundingClientRect();
      const originX = oRect.right - sRect.left;
      const originY = oRect.top + oRect.height * 0.54 - sRect.top;

      const targets = [sopCardRef.current, faqCardRef.current, workflowCardRef.current].filter(
        (n): n is HTMLDivElement => n !== null,
      );

      const branches: BranchPath[] = targets.map((target) => {
        const tRect = target.getBoundingClientRect();
        const endX = tRect.left - sRect.left;
        const endY = tRect.top + tRect.height * 0.5 - sRect.top;
        const dx = endX - originX;
        const d = `M ${originX.toFixed(1)} ${originY.toFixed(1)} C ${(originX + dx * 0.5).toFixed(1)} ${originY.toFixed(1)}, ${(endX - dx * 0.45).toFixed(1)} ${endY.toFixed(1)}, ${endX.toFixed(1)} ${endY.toFixed(1)}`;
        return { d, endX, endY };
      });

      setCurves({
        width: sRect.width,
        height: sRect.height,
        originX,
        originY,
        branches,
      });
    };

    measure();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    ro?.observe(stage);
    window.addEventListener("resize", measure, { passive: true });
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  return (
    <section
      id="hero"
      className="relative overflow-x-clip border-b border-white/[0.05] pt-14 pb-16 sm:pt-20 sm:pb-24"
    >
      {/* Subtle sweeping atmospheric violet silk ribbons (behind thread & content) */}
      <div aria-hidden="true" className="tessivra-sweep pointer-events-none absolute inset-0 z-0">
        <svg
          viewBox="0 0 1440 820"
          preserveAspectRatio="xMidYMid slice"
          className="h-full w-full opacity-90"
          fill="none"
        >
          <defs>
            <linearGradient id="hero-ribbon-1" x1="0" y1="1" x2="1" y2="0">
              <stop offset="0%" stopColor="#190B2E" stopOpacity="0" />
              <stop offset="42%" stopColor="#4A1D78" stopOpacity="0.28" />
              <stop offset="68%" stopColor="#8B4AE3" stopOpacity="0.16" />
              <stop offset="100%" stopColor="#190B2E" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="hero-ribbon-2" x1="0" y1="1" x2="1" y2="0">
              <stop offset="0%" stopColor="#190B2E" stopOpacity="0" />
              <stop offset="50%" stopColor="#8B4AE3" stopOpacity="0.13" />
              <stop offset="100%" stopColor="#C2A4F4" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path
            d="M -120 790 C 260 660, 620 440, 1520 40 L 1520 190 C 740 530, 320 770, -120 900 Z"
            fill="url(#hero-ribbon-1)"
          />
          <path
            d="M 140 840 C 520 630, 920 420, 1560 150 L 1560 220 C 960 470, 580 690, 220 900 Z"
            fill="url(#hero-ribbon-2)"
          />
          <path
            d="M -80 785 C 290 650, 650 435, 1520 42"
            stroke="rgba(194,164,244,0.16)"
            strokeWidth="1"
          />
        </svg>
      </div>

      <div className="relative z-10 mx-auto grid max-w-[1200px] items-center gap-12 px-5 sm:px-8 lg:grid-cols-12 lg:gap-8">
        {/* Left copy column */}
        <div className="lg:col-span-5">
          <h1 className="text-[36px] font-bold leading-[1.06] tracking-[-0.03em] text-[#F0E8FF] sm:text-[46px] lg:text-[42px] xl:text-[48px]">
            <span className="lg:whitespace-nowrap">Change one line.</span>
            <br />
            <span className="lg:whitespace-nowrap">
              See what <span className="tessivra-headline-gradient">it touches.</span>
            </span>
          </h1>
          <p className="mt-6 max-w-[410px] text-[16px] leading-[1.6] text-[#CDC2D6] sm:text-[17px]">
            Find outdated knowledge and potential impacts, with evidence your team can review.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-5">
            <button
              type="button"
              onClick={onSeeItInAction}
              className="rounded-full bg-[#7935D1] px-6 py-3 text-[14px] font-semibold text-white shadow-[0_0_28px_-4px_rgba(139,74,227,0.75)] transition-colors duration-150 hover:bg-[#8B4AE3] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C2A4F4] focus-visible:ring-offset-2 focus-visible:ring-offset-[#07030F]"
            >
              See it in action
            </button>
            <button
              type="button"
              aria-disabled="true"
              onClick={() => {
                onPlaceholderNotice("Book a demo");
              }}
              className="inline-flex items-center gap-2 rounded-full px-2 py-2 text-[14px] font-semibold text-[#F0E8FF] transition-colors duration-150 hover:text-[#C2A4F4] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]"
            >
              Book a demo
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Right Policy Ripple visual */}
        <div ref={stageRef} className="relative lg:col-span-7">
          {/* Dynamically measured 3-branch violet curves from "14" -> 3 amber "7 days" chips */}
          {curves && (
            <svg
              aria-hidden="true"
              width={curves.width}
              height={curves.height}
              viewBox={`0 0 ${String(curves.width)} ${String(curves.height)}`}
              className="tessivra-thread-glow pointer-events-none absolute inset-0 z-30 hidden overflow-visible sm:block"
              fill="none"
            >
              {curves.branches.map((branch, idx) => {
                const isFocused = hoveredBranch === null || hoveredBranch === idx;
                const pulseClass =
                  idx === 1
                    ? "tessivra-branch-pulse tessivra-branch-pulse-1"
                    : idx === 2
                      ? "tessivra-branch-pulse tessivra-branch-pulse-2"
                      : "tessivra-branch-pulse";
                return (
                  <g
                    key={`hero-branch-${String(idx)}`}
                    style={{
                      opacity: isFocused ? 1 : 0.25,
                      transition: "opacity 180ms ease-out",
                    }}
                  >
                    <path
                      d={branch.d}
                      stroke="#8B4AE3"
                      strokeOpacity="0.28"
                      strokeWidth="4.5"
                      strokeLinecap="round"
                    />
                    <path
                      d={branch.d}
                      stroke="#C2A4F4"
                      strokeWidth={hoveredBranch === idx ? "2" : "1.5"}
                      strokeOpacity="0.92"
                      strokeLinecap="round"
                    />
                    <path
                      d={branch.d}
                      stroke="#F0E8FF"
                      strokeWidth="2"
                      strokeLinecap="round"
                      pathLength={1}
                      className={pulseClass}
                    />
                    <circle cx={branch.endX} cy={branch.endY} r="3.2" fill="#F0E8FF" />
                  </g>
                );
              })}
              <circle
                cx={curves.originX}
                cy={curves.originY}
                r="9"
                fill="#8B4AE3"
                fillOpacity="0.34"
              />
              <circle cx={curves.originX} cy={curves.originY} r="3.8" fill="#F0E8FF" />
            </svg>
          )}

          <div className="relative z-20 grid gap-4 sm:grid-cols-12 sm:items-center lg:gap-5">
            {/* Primary Policy Card + Unrelated Warranty Card */}
            <div className="space-y-5 sm:col-span-6">
              <div
                ref={policyCardRef}
                data-thread-anchor="hero-origin"
                className="tessivra-glass-active relative rounded-2xl p-5 sm:p-6"
              >
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-semibold text-[#F0E8FF]">Return Policy · v4.2</span>
                  <span className="font-landing-mono text-[10px] text-[#C2A4F4]/90">
                    Illustrative example
                  </span>
                </div>
                <p className="mt-4 text-[21px] font-semibold leading-[1.36] tracking-[-0.02em] text-[#F0E8FF] sm:text-[23px]">
                  Refunds are accepted within{" "}
                  <span className="font-landing-mono mr-1.5 text-[#CDC2D6]/55 line-through">7</span>
                  <span className="tessivra-glow-num font-landing-mono inline-block rounded-lg px-2 py-0.5 font-semibold">
                    14
                  </span>{" "}
                  days.
                </p>
              </div>

              <div className="tessivra-glass-dim rounded-2xl p-4 sm:mr-3">
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="font-semibold text-[#CDC2D6]">Warranty terms</span>
                  <span className="font-landing-mono text-[10px] text-[#CDC2D6]/55">Unrelated</span>
                </div>
                <p className="mt-2 text-[13px] text-[#CDC2D6]/80">Report defects within 7 days.</p>
                <span className="mt-3 inline-flex items-center rounded-full border border-white/[0.12] bg-white/[0.04] px-2.5 py-0.5 text-[11px] font-medium text-[#CDC2D6]">
                  Different rule · Not affected
                </span>
              </div>
            </div>

            {/* 3 Staggered Potentially Affected Cards with interactive branch highlight */}
            <div className="space-y-3.5 sm:col-span-6 sm:pl-6 lg:pl-8">
              <div
                ref={sopCardRef}
                onMouseEnter={() => {
                  setHoveredBranch(0);
                }}
                onMouseLeave={() => {
                  setHoveredBranch(null);
                }}
                className="tessivra-glass rounded-2xl p-4 transition-all duration-150 hover:border-[#C2A4F4]/40 sm:-translate-y-1 sm:p-5"
              >
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="font-semibold text-[#F0E8FF]">Support SOP</span>
                  <span className="font-landing-mono text-[10px] text-[#CDC2D6]/75">
                    Section 3.2
                  </span>
                </div>
                <p className="mt-2 text-[13px] leading-[1.58] text-[#CDC2D6]">
                  Approve standard refund requests within{" "}
                  <span className="tessivra-amber-chip font-landing-mono inline-block whitespace-nowrap rounded px-1.5 py-0.5 text-[12px]">
                    7 days
                  </span>{" "}
                  of delivery.
                </p>
              </div>

              <div
                ref={faqCardRef}
                onMouseEnter={() => {
                  setHoveredBranch(1);
                }}
                onMouseLeave={() => {
                  setHoveredBranch(null);
                }}
                className="tessivra-glass-depth-2 rounded-2xl p-4 transition-all duration-150 hover:border-[#C2A4F4]/40 sm:translate-x-2 sm:p-5"
              >
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="font-semibold text-[#F0E8FF]">Customer FAQ</span>
                  <span className="font-landing-mono text-[10px] text-[#CDC2D6]/75">
                    Help Center
                  </span>
                </div>
                <p className="mt-2 text-[13px] leading-[1.58] text-[#CDC2D6]">
                  Items may be returned for a refund up to{" "}
                  <span className="tessivra-amber-chip font-landing-mono inline-block whitespace-nowrap rounded px-1.5 py-0.5 text-[12px]">
                    7 days
                  </span>{" "}
                  after receipt.
                </p>
              </div>

              <div
                ref={workflowCardRef}
                onMouseEnter={() => {
                  setHoveredBranch(2);
                }}
                onMouseLeave={() => {
                  setHoveredBranch(null);
                }}
                className="tessivra-glass-depth-3 rounded-2xl p-4 transition-all duration-150 hover:border-[#C2A4F4]/40 sm:translate-y-1 sm:p-5"
              >
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="font-semibold text-[#F0E8FF]">Refund workflow</span>
                  <span className="font-landing-mono text-[10px] text-[#CDC2D6]/75">Playbook</span>
                </div>
                <p className="mt-2 text-[13px] leading-[1.58] text-[#CDC2D6]">
                  Auto-clear refund tickets within{" "}
                  <span className="tessivra-amber-chip font-landing-mono inline-block whitespace-nowrap rounded px-1.5 py-0.5 text-[12px]">
                    7 days
                  </span>{" "}
                  of purchase.
                </p>
              </div>

              <div className="flex justify-start pt-2 sm:justify-end">
                <span className="tessivra-status-pill font-landing-mono inline-flex items-center rounded-full px-3.5 py-1.5 text-[11px] text-[#CDC2D6] lg:whitespace-nowrap">
                  3 potential impacts · 1 ruled out · Awaiting review
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Scroll cue */}
      <div className="relative z-10 mt-14 flex justify-center">
        <button
          type="button"
          onClick={onSeeItInAction}
          className="text-[12px] font-medium text-[#CDC2D6]/80 transition-colors hover:text-[#F0E8FF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]"
        >
          Follow the change &darr;
        </button>
      </div>
    </section>
  );
}
