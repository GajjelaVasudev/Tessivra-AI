import { useEffect, useRef, useState } from "react";
import { Check, X } from "lucide-react";

export type StepId = 1 | 2 | 3 | 4;

interface FollowTheChangeSectionProps {
  activeStep: StepId;
  onSelectStep: (step: StepId) => void;
}

const STEPS: ReadonlyArray<{ id: StepId; number: string; title: string; copy: string }> = [
  {
    id: 1,
    number: "01",
    title: "Spot the change",
    copy: "Know exactly what changed.",
  },
  {
    id: 2,
    number: "02",
    title: "Trace connections",
    copy: "Find where that rule is relied on.",
  },
  {
    id: 3,
    number: "03",
    title: "Show the evidence",
    copy: "Check the reasoning yourself.",
  },
  {
    id: 4,
    number: "04",
    title: "Review and approve",
    copy: "Nothing consequential changes without a person.",
  },
];

export function FollowTheChangeSection({ activeStep, onSelectStep }: FollowTheChangeSectionProps) {
  const [exampleDecision, setExampleDecision] = useState<"pending" | "approved" | "rejected">(
    "pending",
  );
  const evidenceGridRef = useRef<HTMLDivElement | null>(null);
  const sourceValueRef = useRef<HTMLSpanElement | null>(null);
  const targetValueRef = useRef<HTMLSpanElement | null>(null);
  const [evidenceArc, setEvidenceArc] = useState<{
    width: number;
    height: number;
    d: string;
    sx: number;
    sy: number;
    tx: number;
    ty: number;
  } | null>(null);

  useEffect(() => {
    if (activeStep !== 3) {
      setEvidenceArc(null);
      return;
    }
    const grid = evidenceGridRef.current;
    if (!grid) return;

    const measure = () => {
      const gRect = grid.getBoundingClientRect();
      if (gRect.width < 640 || !sourceValueRef.current || !targetValueRef.current) {
        setEvidenceArc(null);
        return;
      }
      const s = sourceValueRef.current.getBoundingClientRect();
      const t = targetValueRef.current.getBoundingClientRect();
      const sx = s.left + s.width / 2 - gRect.left;
      const sy = s.bottom - gRect.top + 2;
      const tx = t.left + t.width / 2 - gRect.left;
      const ty = t.bottom - gRect.top + 2;
      const dipY = Math.max(sy, ty) + 34;
      const d = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${(sx + 20).toFixed(1)} ${dipY.toFixed(1)}, ${(tx - 24).toFixed(1)} ${dipY.toFixed(1)}, ${tx.toFixed(1)} ${ty.toFixed(1)}`;
      setEvidenceArc({ width: gRect.width, height: gRect.height, d, sx, sy, tx, ty });
    };

    measure();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    ro?.observe(grid);
    window.addEventListener("resize", measure, { passive: true });
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [activeStep]);

  return (
    <section
      id="follow-the-change"
      className="relative bg-transparent pt-24 pb-24 sm:pt-32 sm:pb-32"
    >
      {/* Subtle ambient depth strictly behind z-[5] ChangeThread */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-0"
        style={{
          background:
            "radial-gradient(48% 44% at 62% 56%, rgba(74, 29, 120, 0.14), transparent 72%)",
        }}
      />

      <div className="relative z-10 mx-auto max-w-[1200px] px-5 sm:px-8">
        <div className="flex flex-col justify-between gap-6 pl-7 lg:flex-row lg:items-end lg:pl-12">
          <div>
            <p className="text-[13px] font-semibold text-[#C2A4F4]">Follow the change</p>
            <h2 className="mt-3 max-w-[560px] text-[32px] font-bold leading-[1.1] tracking-[-0.025em] text-[#F0E8FF] sm:text-[46px]">
              Every impact comes
              <br />
              with its reason.
            </h2>
          </div>
          <p className="max-w-[320px] text-[15px] text-[#CDC2D6]">
            See the source, the conflict and what was ruled out.
          </p>
        </div>

        <div className="mt-14 grid gap-8 lg:grid-cols-12 lg:items-start">
          {/* Left 4 steps aligned directly beside ChangeThread rail */}
          <div className="space-y-2.5 pl-7 lg:col-span-4 lg:pl-12">
            {STEPS.map((step) => {
              const isActive = activeStep === step.id;
              return (
                <div key={step.id} className="relative">
                  {/* Thread node anchor positioned cleanly on the vertical rail */}
                  <span
                    aria-hidden="true"
                    data-thread-anchor={`step-${String(step.id)}`}
                    className="pointer-events-none absolute -left-6 top-1/2 h-2 w-2 -translate-y-1/2 lg:-left-8"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      onSelectStep(step.id);
                    }}
                    aria-current={isActive ? "step" : undefined}
                    className={`relative flex w-full flex-col rounded-xl border p-4 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3] ${
                      isActive
                        ? "border-[#8B4AE3]/45 bg-[#190B2E]/85 shadow-[inset_0_1px_0_rgba(240,232,255,0.12),0_16px_36px_-18px_rgba(139,74,227,0.65)]"
                        : "border-transparent bg-transparent hover:border-white/[0.08] hover:bg-white/[0.02]"
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <span
                        className={`font-landing-mono text-[12px] ${
                          isActive ? "text-[#C2A4F4]" : "text-[#CDC2D6]/55"
                        }`}
                      >
                        {step.number}
                      </span>
                      <span
                        className={`text-[15px] font-semibold ${
                          isActive ? "text-[#F0E8FF]" : "text-[#CDC2D6]"
                        }`}
                      >
                        {step.title}
                      </span>
                    </div>
                    <p className="mt-1.5 pl-7 text-[13px] text-[#CDC2D6]/85">{step.copy}</p>
                  </button>
                </div>
              );
            })}
          </div>

          {/* Right Evidence & Step Visual */}
          <div className="relative pl-7 lg:col-span-8 lg:pl-0">
            <div
              aria-hidden="true"
              className="tessivra-panel-backdrop pointer-events-none absolute -inset-10 z-0 rounded-full"
            />
            <div className="tessivra-glass-active relative z-10 rounded-3xl p-5 sm:p-7">
              {activeStep === 1 && (
                <div className="space-y-5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-landing-mono text-[11px] uppercase tracking-wider text-[#C2A4F4]">
                      Step 01 · Spot the change
                    </span>
                    <span className="font-landing-mono rounded-full border border-[#8B4AE3]/35 bg-[#4A1D78]/30 px-2.5 py-0.5 text-[10px] text-[#C2A4F4]">
                      Return Policy v4.2
                    </span>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="tessivra-control-well rounded-2xl p-5">
                      <p className="font-landing-mono text-[11px] text-[#CDC2D6]/75">
                        Original policy
                      </p>
                      <p className="mt-2.5 text-[16px] leading-[1.55] text-[#CDC2D6]">
                        Refunds are accepted within{" "}
                        <span className="font-landing-mono text-[#FF5449] line-through">
                          7 days
                        </span>
                        .
                      </p>
                    </div>
                    <div className="rounded-2xl border border-[#8B4AE3]/50 bg-[#190B2E]/90 p-5 shadow-[inset_0_1px_0_rgba(240,232,255,0.14)]">
                      <p className="font-landing-mono text-[11px] text-[#C2A4F4]">Updated policy</p>
                      <p className="mt-2.5 text-[16px] leading-[1.55] text-[#F0E8FF]">
                        Refunds are accepted within{" "}
                        <span className="font-landing-mono rounded-md border border-[#8B4AE3]/65 bg-[#7935D1]/35 px-1.5 py-0.5 text-white">
                          14 days
                        </span>
                        .
                      </p>
                    </div>
                  </div>
                  <div className="font-landing-mono inline-flex items-center gap-3 rounded-full border border-[#8B4AE3]/35 bg-[#120822] px-4 py-2 text-[13px] text-[#F0E8FF]">
                    <span className="text-[#CDC2D6]/70 line-through">7 days</span>
                    <span className="text-[#C2A4F4]">&rarr;</span>
                    <span className="rounded bg-[#7935D1]/35 px-2 py-0.5 text-[#F0E8FF]">
                      14 days
                    </span>
                  </div>
                </div>
              )}

              {activeStep === 2 && (
                <div className="space-y-5">
                  <div className="font-landing-mono text-[11px] uppercase tracking-wider text-[#C2A4F4]">
                    Step 02 · Trace connections
                  </div>
                  <div className="grid gap-3.5 sm:grid-cols-3">
                    {[
                      {
                        title: "Support SOP",
                        text: "Approve standard refund requests within 7 days of delivery.",
                        meta: "Section 3.2 · delivery",
                      },
                      {
                        title: "Customer FAQ",
                        text: "Items may be returned for a refund up to 7 days after receipt.",
                        meta: "Help Center · receipt",
                      },
                      {
                        title: "Refund workflow",
                        text: "Auto-clear refund tickets within 7 days of purchase.",
                        meta: "Playbook · purchase",
                      },
                    ].map((item) => (
                      <div
                        key={item.title}
                        className="tessivra-control-well flex flex-col justify-between rounded-2xl p-4"
                      >
                        <div>
                          <div className="flex items-center justify-between gap-2 text-[13px]">
                            <span className="font-semibold text-[#F0E8FF]">{item.title}</span>
                          </div>
                          <p className="mt-2.5 text-[13px] leading-[1.55] text-[#CDC2D6]">
                            {item.text}
                          </p>
                        </div>
                        <p className="font-landing-mono mt-4 text-[10px] text-[#E19E41]">
                          {item.meta}
                        </p>
                      </div>
                    ))}
                  </div>
                  <p className="rounded-xl border border-white/[0.08] bg-[#0B0516] px-4 py-3 text-[13px] leading-[1.55] text-[#CDC2D6]">
                    The Refund workflow references{" "}
                    <strong className="text-[#F0E8FF]">purchase</strong>, while the Support SOP and
                    Customer FAQ reference <strong className="text-[#F0E8FF]">delivery</strong> or{" "}
                    <strong className="text-[#F0E8FF]">receipt</strong>. Tessivra preserves this
                    distinction rather than treating them as identical.
                  </p>
                </div>
              )}

              {activeStep === 3 && (
                <div className="space-y-6">
                  <div ref={evidenceGridRef} className="relative grid gap-4 md:grid-cols-2">
                    {/* Curved internal violet arc connecting "14 days" -> "7 days" */}
                    {evidenceArc && (
                      <svg
                        aria-hidden="true"
                        width={evidenceArc.width}
                        height={evidenceArc.height}
                        viewBox={`0 0 ${String(evidenceArc.width)} ${String(evidenceArc.height)}`}
                        className="tessivra-thread-glow pointer-events-none absolute inset-0 z-20 hidden overflow-visible md:block"
                        fill="none"
                      >
                        <path
                          d={evidenceArc.d}
                          stroke="#8B4AE3"
                          strokeOpacity="0.28"
                          strokeWidth="4.5"
                        />
                        <path
                          d={evidenceArc.d}
                          stroke="#C2A4F4"
                          strokeWidth="1.5"
                          strokeOpacity="0.92"
                        />
                        <circle cx={evidenceArc.sx} cy={evidenceArc.sy} r="3" fill="#F0E8FF" />
                        <circle cx={evidenceArc.tx} cy={evidenceArc.ty} r="3" fill="#E19E41" />
                      </svg>
                    )}

                    <div className="tessivra-control-well relative z-10 rounded-2xl p-5">
                      <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] pb-3">
                        <span className="text-[15px] font-semibold text-[#F0E8FF]">
                          Return Policy v4.2
                        </span>
                        <span className="shrink-0 whitespace-nowrap rounded-full border border-[#8B4AE3]/45 bg-[#4A1D78]/35 px-2.5 py-0.5 text-[11px] font-medium text-[#C2A4F4]">
                          Source of change
                        </span>
                      </div>
                      <p className="font-landing-mono mt-3 text-[10px] text-[#C2A4F4]/85">
                        Section 2.4 · Return eligibility
                      </p>
                      <p className="mt-2 text-[12px] text-[#CDC2D6]/70">Original policy</p>
                      <p className="mt-1 text-[14px] text-[#CDC2D6]">
                        &ldquo;Refunds are accepted within{" "}
                        <span className="font-landing-mono line-through opacity-75">7 days</span>
                        .&rdquo;
                      </p>
                      <p className="mt-3 text-[12px] text-[#C2A4F4]">Updated policy</p>
                      <p className="mt-1 text-[15px] leading-[1.6] text-[#F0E8FF]">
                        &ldquo;Refunds are accepted within{" "}
                        <span
                          ref={sourceValueRef}
                          className="font-landing-mono inline-block whitespace-nowrap rounded-md border border-[#8B4AE3]/65 bg-[#7935D1]/30 px-2 py-0.5 text-[13px] text-white shadow-[0_0_16px_-4px_rgba(139,74,227,0.75)]"
                        >
                          14 days
                        </span>
                        .&rdquo;
                      </p>
                    </div>

                    <div className="tessivra-control-well relative z-20 rounded-2xl p-5 md:translate-y-2">
                      <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] pb-3">
                        <span className="text-[15px] font-semibold text-[#F0E8FF]">
                          Support SOP · Section 3.2
                        </span>
                        <span className="shrink-0 whitespace-nowrap rounded-full border border-[#E19E41]/45 bg-[#E19E41]/15 px-2.5 py-0.5 text-[11px] font-medium text-[#E19E41]">
                          Potential impact
                        </span>
                      </div>
                      <p className="font-landing-mono mt-3 text-[10px] text-[#CDC2D6]/75">
                        Section 3.2 · Agent approval rules
                      </p>
                      <p className="mt-2 text-[12px] text-[#CDC2D6]/70">
                        Affected document sentence
                      </p>
                      <p className="mt-1 text-[15px] leading-[1.6] text-[#F0E8FF]">
                        &ldquo;Approve standard refund requests within{" "}
                        <span
                          ref={targetValueRef}
                          className="tessivra-amber-chip font-landing-mono inline-block whitespace-nowrap rounded px-1.5 py-0.5 text-[13px]"
                        >
                          7 days
                        </span>{" "}
                        of delivery.&rdquo;
                      </p>
                    </div>
                  </div>

                  {/* Subtle semantic distinction callout keeping evidence arc in clean empty air */}
                  <div className="rounded-xl border border-[#8B4AE3]/25 bg-[#120822]/70 px-4 py-2.5 text-[12px] leading-[1.55] text-[#CDC2D6]">
                    <strong className="text-[#F0E8FF]">Refund workflow check:</strong> its rule
                    specifies <span className="font-landing-mono text-[#F0E8FF]">purchase</span>{" "}
                    rather than <span className="font-landing-mono text-[#F0E8FF]">delivery</span>{" "}
                    or <span className="font-landing-mono text-[#F0E8FF]">receipt</span>, so it is
                    flagged for human verification rather than labeled a confirmed contradiction.
                  </div>

                  <div className="flex flex-col justify-between gap-4 border-t border-white/[0.08] pt-5 sm:flex-row sm:items-center">
                    <div>
                      <p className="text-[12px] font-medium text-[#C2A4F4]">
                        Why this was identified
                      </p>
                      <p className="mt-0.5 text-[14px] font-medium text-[#F0E8FF]">
                        Staff may reject refunds the updated policy allows.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-white/[0.09] bg-[#0B0516] px-3 py-2">
                      <div className="font-landing-mono inline-flex items-center gap-2 text-[12px]">
                        <span className="text-[#CDC2D6]/65 line-through">7 days</span>
                        <span className="text-[#C2A4F4]">&rarr;</span>
                        <span className="rounded border border-[#8B4AE3]/45 bg-[#7935D1]/30 px-2 py-0.5 text-[#F0E8FF]">
                          14 days
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          onSelectStep(4);
                        }}
                        className="rounded-full bg-[#7935D1] px-3.5 py-1.5 text-[12px] font-semibold text-white transition-colors hover:bg-[#8B4AE3] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C2A4F4]"
                      >
                        Send for review
                      </button>
                    </div>
                  </div>

                  <div className="rounded-xl border border-dashed border-[#3B3348] bg-[#0A0414]/90 px-4 py-3 text-[13px] leading-[1.55] text-[#CDC2D6]">
                    <strong className="text-[#F0E8FF]">Ruled out · Warranty terms:</strong>{" "}
                    &ldquo;Report defects within 7 days.&rdquo; — This covers reporting product
                    defects, not refund eligibility, so it is not affected.
                  </div>
                </div>
              )}

              {activeStep === 4 && (
                <div className="space-y-5">
                  <div className="font-landing-mono text-[11px] uppercase tracking-wider text-[#C2A4F4]">
                    Step 04 · Review and approve (illustrative only)
                  </div>
                  <div className="tessivra-control-well rounded-2xl p-5 sm:p-6">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[12px] text-[#CDC2D6]/75">Suggested correction preview</p>
                      <span className="font-landing-mono rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 text-[10px] text-[#CDC2D6]">
                        Support SOP · Section 3.2
                      </span>
                    </div>
                    <p className="mt-3 text-[15px] leading-[1.65] text-[#F0E8FF]">
                      Approve standard refund requests within{" "}
                      <span className="font-landing-mono mr-1.5 text-[#CDC2D6]/60 line-through">
                        7 days
                      </span>
                      <span className="font-landing-mono inline-block whitespace-nowrap rounded border border-[#4ADE80]/45 bg-[#4ADE80]/15 px-1.5 py-0.5 text-[#4ADE80]">
                        14 days
                      </span>{" "}
                      of delivery.
                    </p>
                    <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-white/[0.08] pt-4">
                      <button
                        type="button"
                        onClick={() => {
                          setExampleDecision("approved");
                        }}
                        className="inline-flex items-center gap-1.5 rounded-full bg-[#7935D1] px-4 py-2 text-[13px] font-semibold text-white shadow-[0_0_20px_-6px_rgba(139,74,227,0.8)] transition-colors hover:bg-[#8B4AE3] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C2A4F4]"
                      >
                        <Check className="h-4 w-4" aria-hidden="true" />
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setExampleDecision("rejected");
                        }}
                        className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.04] px-4 py-2 text-[13px] font-semibold text-[#F0E8FF] transition-colors hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]"
                      >
                        <X className="h-4 w-4" aria-hidden="true" />
                        Reject
                      </button>
                      {exampleDecision !== "pending" && (
                        <span
                          aria-live="polite"
                          className="font-landing-mono text-[12px] text-[#C2A4F4]"
                        >
                          Visual example only — marked {exampleDecision} locally.
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
