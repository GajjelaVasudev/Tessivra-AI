import { useCallback, useRef, useState } from "react";
import { ChangeThread } from "./ChangeThread";
import { ControlSection } from "./ControlSection";
import { FinalCTASection } from "./FinalCTASection";
import { FollowTheChangeSection, type StepId } from "./FollowTheChangeSection";
import { HeroSection } from "./HeroSection";
import { LandingNavigation } from "./LandingNavigation";

interface LandingPageProps {
  onSignIn: () => void;
  onGetStarted: () => void;
}

export function LandingPage({ onSignIn, onGetStarted }: LandingPageProps) {
  const mainRef = useRef<HTMLElement | null>(null);
  const [activeStep, setActiveStep] = useState<StepId>(3);
  const [placeholderNotice, setPlaceholderNotice] = useState<string | null>(null);

  const navigateSection = useCallback((sectionId: string) => {
    const target = document.getElementById(sectionId);
    if (!target) return;
    const prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView({ behavior: prefersReduced ? "auto" : "smooth", block: "start" });
  }, []);

  const handlePlaceholderNotice = useCallback((label: string) => {
    setPlaceholderNotice(
      `"${label}" does not have a configured destination URL yet. Please contact the Tessivra team once a verified link is provided.`,
    );
  }, []);

  return (
    <div className="tessivra-landing min-h-screen overflow-x-clip">
      <LandingNavigation
        onSignIn={onSignIn}
        onGetStarted={onGetStarted}
        onNavigateSection={navigateSection}
      />

      {placeholderNotice && (
        <div
          role="status"
          aria-live="polite"
          className="fixed right-4 bottom-4 z-50 max-w-sm rounded-xl border border-[#8B4AE3]/50 bg-[#190B2E]/95 px-4 py-3 text-[13px] text-[#F0E8FF] shadow-lg backdrop-blur-md"
        >
          <p>{placeholderNotice}</p>
          <button
            type="button"
            onClick={() => {
              setPlaceholderNotice(null);
            }}
            className="mt-2 text-[12px] font-semibold text-[#C2A4F4] underline hover:text-white"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Shared coordinate container for the single continuous violet ChangeThread */}
      <main ref={mainRef} className="relative">
        <ChangeThread containerRef={mainRef} layoutVersion={activeStep} activeStep={activeStep} />

        <HeroSection
          onSeeItInAction={() => {
            navigateSection("follow-the-change");
          }}
          onPlaceholderNotice={handlePlaceholderNotice}
        />

        <FollowTheChangeSection activeStep={activeStep} onSelectStep={setActiveStep} />

        <ControlSection />

        <FinalCTASection
          onSeeItInAction={() => {
            navigateSection("follow-the-change");
          }}
          onNavigateSection={navigateSection}
          onPlaceholderNotice={handlePlaceholderNotice}
        />
      </main>
    </div>
  );
}
