import { ArrowRight } from "lucide-react";
import { TessivraLogo } from "./TessivraLogo";

interface FinalCTASectionProps {
  onSeeItInAction: () => void;
  onNavigateSection: (sectionId: string) => void;
  onPlaceholderNotice: (label: string) => void;
}

export function FinalCTASection({
  onSeeItInAction,
  onNavigateSection,
  onPlaceholderNotice,
}: FinalCTASectionProps) {
  return (
    <section
      id="closing-cta"
      className="relative overflow-x-clip bg-transparent pt-36 pb-10 sm:pt-48"
    >
      {/* Subtle sweeping silky violet ribbons behind the closing CTA (strictly behind z-[5] ChangeThread) */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0">
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(48% 46% at 50% 42%, rgba(139, 74, 227, 0.14), transparent 72%)",
          }}
        />
        <svg
          viewBox="0 0 1440 680"
          preserveAspectRatio="xMidYMax slice"
          className="absolute inset-x-0 bottom-0 h-full w-full"
          fill="none"
        >
          <defs>
            <linearGradient id="closing-ribbon-1" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#190B2E" stopOpacity="0" />
              <stop offset="50%" stopColor="#4A1D78" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#8B4AE3" stopOpacity="0.1" />
            </linearGradient>
            <linearGradient id="closing-ribbon-2" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#190B2E" stopOpacity="0" />
              <stop offset="55%" stopColor="#8B4AE3" stopOpacity="0.14" />
              <stop offset="100%" stopColor="#C2A4F4" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path
            d="M -80 560 C 320 430, 820 330, 1520 380 L 1520 510 C 820 450, 340 540, -80 680 Z"
            fill="url(#closing-ribbon-1)"
          />
          <path
            d="M -80 510 C 360 390, 880 300, 1520 340"
            stroke="rgba(194,164,244,0.14)"
            strokeWidth="1"
          />
          <path
            d="M -80 595 C 420 490, 960 410, 1520 430 L 1520 495 C 960 475, 420 555, -80 660 Z"
            fill="url(#closing-ribbon-2)"
          />
        </svg>
      </div>

      <div className="relative z-10 mx-auto max-w-[1200px] px-5 text-center sm:px-8">
        {/* Exact termination anchor point rendered by the single continuous ChangeThread */}
        <div aria-hidden="true" className="mb-9 flex justify-center">
          <span data-thread-anchor="cta-dot" className="h-2.5 w-2.5" />
        </div>

        <h2 className="mx-auto max-w-[680px] text-[36px] font-bold leading-[1.08] tracking-[-0.03em] text-[#F0E8FF] sm:text-[56px]">
          What will your next
          <br />
          change <span className="tessivra-headline-gradient">touch?</span>
        </h2>
        <p className="mx-auto mt-5 max-w-[460px] text-[16px] text-[#CDC2D6]">
          Bring one policy change. See how Tessivra traces it.
        </p>

        <div className="mt-9 flex flex-wrap items-center justify-center gap-5">
          <button
            type="button"
            aria-disabled="true"
            onClick={() => {
              onPlaceholderNotice("Book a demo");
            }}
            className="rounded-full bg-[#7935D1] px-7 py-3 text-[14px] font-semibold text-white shadow-[0_0_28px_-4px_rgba(139,74,227,0.78)] transition-colors duration-150 hover:bg-[#8B4AE3] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C2A4F4] focus-visible:ring-offset-2 focus-visible:ring-offset-[#07030F]"
          >
            Book a demo
          </button>
          <button
            type="button"
            onClick={onSeeItInAction}
            className="inline-flex items-center gap-2 rounded-full px-3 py-2 text-[14px] font-semibold text-[#F0E8FF] transition-colors duration-150 hover:text-[#C2A4F4] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]"
          >
            See it in action
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <footer className="mt-32 border-t border-white/[0.08] pt-8 text-left">
          <div className="flex flex-col justify-between gap-6 sm:flex-row sm:items-center">
            <TessivraLogo size={24} />
            <nav
              aria-label="Footer navigation"
              className="flex flex-wrap items-center gap-6 text-[13px] text-[#CDC2D6]"
            >
              <button
                type="button"
                onClick={() => {
                  onNavigateSection("hero");
                }}
                className="transition-colors hover:text-[#F0E8FF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]"
              >
                Platform
              </button>
              <button
                type="button"
                onClick={() => {
                  onNavigateSection("follow-the-change");
                }}
                className="transition-colors hover:text-[#F0E8FF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]"
              >
                How it works
              </button>
              <button
                type="button"
                onClick={() => {
                  onNavigateSection("stay-in-control");
                }}
                className="transition-colors hover:text-[#F0E8FF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]"
              >
                Security
              </button>
              <button
                type="button"
                aria-disabled="true"
                onClick={() => {
                  onPlaceholderNotice("Privacy");
                }}
                className="transition-colors hover:text-[#F0E8FF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]"
              >
                Privacy
              </button>
              <button
                type="button"
                aria-disabled="true"
                onClick={() => {
                  onPlaceholderNotice("Terms");
                }}
                className="transition-colors hover:text-[#F0E8FF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]"
              >
                Terms
              </button>
            </nav>
          </div>
          <p className="mt-4 text-[12px] text-[#CDC2D6]/65">&copy; 2027 Tessivra AI</p>
        </footer>
      </div>
    </section>
  );
}
