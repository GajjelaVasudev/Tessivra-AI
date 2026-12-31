import { useState } from "react";

const ROLE_CHIPS = ["Viewer", "Policy Editor", "Reviewer"] as const;

export function ControlSection() {
  const [selectedRole, setSelectedRole] = useState<(typeof ROLE_CHIPS)[number]>("Policy Editor");

  return (
    <section id="stay-in-control" className="relative bg-transparent pt-24 pb-24 sm:pt-36 sm:pb-32">
      {/* Subtle ambient glow strictly behind z-[5] ChangeThread */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-0"
        style={{
          background:
            "radial-gradient(52% 42% at 50% 42%, rgba(74, 29, 120, 0.14), transparent 72%)",
        }}
      />

      <div className="relative z-10 mx-auto max-w-[1200px] px-5 sm:px-8">
        <div className="text-center">
          <p className="text-[13px] font-semibold text-[#C2A4F4]">You stay in control</p>
          <h2 className="mt-3 text-[34px] font-bold leading-[1.08] tracking-[-0.025em] text-[#F0E8FF] sm:text-[50px]">
            Your knowledge.
            <br />
            Your decision.
          </h2>
          <p className="mx-auto mt-4 max-w-[520px] text-[16px] text-[#CDC2D6]">
            Tessivra finds and explains. Your team decides what changes.
          </p>
        </div>

        {/* 3 cards with elevated data-thread-anchor points 34px ABOVE their top borders
            so the continuous violet thread floats cleanly above the cards with zero border collision */}
        <div className="mt-20 grid gap-5 md:grid-cols-3 lg:mt-24">
          {/* Card 1: Access follows roles (interactive illustrative role selector) */}
          <article className="tessivra-glass relative flex flex-col justify-between rounded-2xl p-6 transition-colors duration-150 hover:border-[#C2A4F4]/30">
            <span
              aria-hidden="true"
              data-thread-anchor="ctrl-1"
              className="pointer-events-none absolute -top-9 left-1/2 h-1 w-1 -translate-x-1/2 -translate-y-1/2"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -top-9 left-1/2 hidden h-9 w-[1px] -translate-x-1/2 bg-gradient-to-b from-[#C2A4F4]/85 to-[#8B4AE3]/25 lg:block"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-0 left-1/2 hidden h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#C2A4F4]/70 bg-[#190B2E] lg:block"
            />
            <div className="tessivra-control-well flex min-h-[124px] flex-wrap items-center justify-center gap-2 rounded-xl p-4">
              {ROLE_CHIPS.map((role) => {
                const isSelected = selectedRole === role;
                return (
                  <button
                    key={role}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => {
                      setSelectedRole(role);
                    }}
                    className={`rounded-full px-3.5 py-1.5 text-[12px] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3] ${
                      isSelected
                        ? "border border-[#8B4AE3]/65 bg-[#7935D1]/35 font-semibold text-[#F0E8FF] shadow-[0_0_20px_-4px_rgba(139,74,227,0.85)]"
                        : "border border-white/[0.1] bg-white/[0.03] text-[#CDC2D6] hover:border-white/20 hover:text-[#F0E8FF]"
                    }`}
                  >
                    {role}
                  </button>
                );
              })}
            </div>
            <div className="mt-6">
              <h3 className="text-[19px] font-semibold text-[#F0E8FF]">Access follows roles</h3>
              <p className="mt-1.5 text-[14px] text-[#CDC2D6]">
                People see the knowledge their role allows.
              </p>
            </div>
          </article>

          {/* Card 2: Evidence on every finding */}
          <article className="tessivra-glass relative flex flex-col justify-between rounded-2xl p-6 transition-colors duration-150 hover:border-[#C2A4F4]/30">
            <span
              aria-hidden="true"
              data-thread-anchor="ctrl-2"
              className="pointer-events-none absolute -top-9 left-1/2 h-1 w-1 -translate-x-1/2 -translate-y-1/2"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -top-9 left-1/2 hidden h-9 w-[1px] -translate-x-1/2 bg-gradient-to-b from-[#C2A4F4]/85 to-[#8B4AE3]/25 lg:block"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-0 left-1/2 hidden h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#C2A4F4]/70 bg-[#190B2E] lg:block"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute bottom-0 left-1/2 hidden h-1.5 w-1.5 -translate-x-1/2 translate-y-1/2 rounded-full border border-[#C2A4F4]/70 bg-[#190B2E] lg:block"
            />
            <div className="tessivra-control-well flex min-h-[124px] flex-col justify-center rounded-xl p-4 text-[13px]">
              <p className="font-landing-mono text-[10px] text-[#CDC2D6]/75">
                Support SOP · Section 3.2
              </p>
              <p className="mt-2 leading-[1.55] text-[#F0E8FF]">
                Approve standard refund requests within{" "}
                <span className="tessivra-amber-chip font-landing-mono inline-block whitespace-nowrap rounded px-1.5 py-0.5 text-[12px]">
                  7 days
                </span>{" "}
                of delivery.
              </p>
            </div>
            <div className="mt-6">
              <h3 className="text-[19px] font-semibold text-[#F0E8FF]">
                Evidence on every finding
              </h3>
              <p className="mt-1.5 text-[14px] text-[#CDC2D6]">
                Trace each potential impact back to its text.
              </p>
            </div>
          </article>

          {/* Card 3: Approval before action */}
          <article className="tessivra-glass relative flex flex-col justify-between rounded-2xl p-6 transition-colors duration-150 hover:border-[#C2A4F4]/30">
            <span
              aria-hidden="true"
              data-thread-anchor="ctrl-3"
              className="pointer-events-none absolute -top-9 left-1/2 h-1 w-1 -translate-x-1/2 -translate-y-1/2"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -top-9 left-1/2 hidden h-9 w-[1px] -translate-x-1/2 bg-gradient-to-b from-[#C2A4F4]/85 to-[#8B4AE3]/25 lg:block"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-0 left-1/2 hidden h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#C2A4F4]/70 bg-[#190B2E] lg:block"
            />
            <div className="tessivra-control-well flex min-h-[124px] flex-col items-center justify-center gap-3.5 rounded-xl p-4">
              <div className="font-landing-mono flex items-center gap-2 text-[12px]">
                <span className="text-[#CDC2D6]/65 line-through">7 days</span>
                <span className="text-[#C2A4F4]">&rarr;</span>
                <span className="rounded border border-[#8B4AE3]/45 bg-[#7935D1]/30 px-2 py-0.5 text-[#F0E8FF]">
                  14 days
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <span className="rounded-md bg-[#7935D1] px-4 py-1.5 text-[12px] font-semibold text-white shadow-[0_0_18px_-4px_rgba(139,74,227,0.85)]">
                  Approve
                </span>
                <span className="rounded-md border border-white/15 bg-white/[0.04] px-4 py-1.5 text-[12px] font-semibold text-[#F0E8FF]">
                  Reject
                </span>
              </div>
            </div>
            <div className="mt-6">
              <h3 className="text-[19px] font-semibold text-[#F0E8FF]">Approval before action</h3>
              <p className="mt-1.5 text-[14px] text-[#CDC2D6]">
                Consequential changes wait for a person.
              </p>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
