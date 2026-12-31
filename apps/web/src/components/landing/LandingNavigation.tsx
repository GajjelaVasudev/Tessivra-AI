import { useState } from "react";
import { Menu, X } from "lucide-react";
import { TessivraLogo } from "./TessivraLogo";

interface LandingNavigationProps {
  onSignIn: () => void;
  onGetStarted: () => void;
  onNavigateSection: (sectionId: string) => void;
}

const NAV_ITEMS = [
  { label: "Platform", target: "hero" },
  { label: "How it works", target: "follow-the-change" },
  { label: "Security", target: "stay-in-control" },
] as const;

export function LandingNavigation({
  onSignIn,
  onGetStarted,
  onNavigateSection,
}: LandingNavigationProps) {
  const [menuOpen, setMenuOpen] = useState(false);

  const handleLink = (target: string) => {
    setMenuOpen(false);
    onNavigateSection(target);
  };

  return (
    <header className="sticky top-0 z-40 w-full border-b border-white/[0.06] bg-[#07030F]/80 backdrop-blur-md">
      <div className="mx-auto flex h-[72px] max-w-[1200px] items-center justify-between px-5 sm:px-8">
        <a
          href="#hero"
          onClick={(e) => {
            e.preventDefault();
            handleLink("hero");
          }}
          className="rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]"
        >
          <TessivraLogo size={26} />
        </a>

        {/* Desktop floating pill nav (matching Stitch Hero) */}
        <nav
          aria-label="Marketing navigation"
          className="hidden items-center gap-1 rounded-full border border-white/[0.09] bg-[#120822]/70 px-2 py-1.5 backdrop-blur-md md:flex"
        >
          {NAV_ITEMS.map((item) => (
            <button
              key={item.target}
              type="button"
              onClick={() => {
                handleLink(item.target);
              }}
              className="rounded-full px-4 py-1.5 text-[14px] font-medium text-[#CDC2D6] transition-colors duration-150 hover:bg-white/[0.06] hover:text-[#F0E8FF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]"
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className="hidden items-center gap-4 md:flex">
          <button
            type="button"
            onClick={onSignIn}
            className="rounded-md px-2 py-1.5 text-[14px] font-medium text-[#CDC2D6] transition-colors duration-150 hover:text-[#F0E8FF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]"
          >
            Sign in
          </button>
          <button
            type="button"
            onClick={onGetStarted}
            className="rounded-full bg-[#7935D1] px-5 py-2 text-[14px] font-semibold text-white shadow-[0_0_24px_-4px_rgba(139,74,227,0.65)] transition-colors duration-150 hover:bg-[#8B4AE3] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C2A4F4] focus-visible:ring-offset-2 focus-visible:ring-offset-[#07030F]"
          >
            Get started
          </button>
        </div>

        {/* Mobile menu trigger */}
        <button
          type="button"
          aria-label={menuOpen ? "Close navigation menu" : "Open navigation menu"}
          aria-expanded={menuOpen}
          onClick={() => {
            setMenuOpen((prev) => !prev);
          }}
          className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-white/10 text-[#F0E8FF] transition-colors duration-150 hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3] md:hidden"
        >
          {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
      </div>

      {/* Mobile navigation drawer */}
      {menuOpen && (
        <div className="border-t border-white/[0.08] bg-[#090412]/95 px-5 py-4 backdrop-blur-lg md:hidden">
          <nav aria-label="Mobile navigation" className="flex flex-col gap-1">
            {NAV_ITEMS.map((item) => (
              <button
                key={item.target}
                type="button"
                onClick={() => {
                  handleLink(item.target);
                }}
                className="rounded-lg px-3 py-2.5 text-left text-[15px] font-medium text-[#CDC2D6] hover:bg-white/[0.06] hover:text-[#F0E8FF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]"
              >
                {item.label}
              </button>
            ))}
          </nav>
          <div className="mt-4 flex flex-col gap-2 border-t border-white/[0.08] pt-4">
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onSignIn();
              }}
              className="rounded-lg border border-white/15 px-4 py-2.5 text-[14px] font-semibold text-[#F0E8FF] hover:bg-white/[0.06]"
            >
              Sign in
            </button>
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onGetStarted();
              }}
              className="rounded-full bg-[#7935D1] px-4 py-2.5 text-[14px] font-semibold text-white hover:bg-[#8B4AE3]"
            >
              Get started
            </button>
          </div>
        </div>
      )}
    </header>
  );
}
