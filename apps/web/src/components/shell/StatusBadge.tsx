import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type StatusTone = "amber" | "violet" | "emerald" | "red" | "muted";

const TONE_CLASSES: Record<StatusTone, string> = {
  amber:
    "border-[#E19E41]/40 bg-[#E19E41]/12 text-[#F5C57B] shadow-[0_0_16px_-6px_rgba(225,158,65,0.4)]",
  violet:
    "border-[#C2A4F4]/35 bg-[#8B4AE3]/16 text-[#F0E8FF] shadow-[0_0_16px_-6px_rgba(139,74,227,0.45)]",
  emerald:
    "border-[#4ADE80]/35 bg-[#4ADE80]/12 text-[#86EFAC] shadow-[0_0_16px_-6px_rgba(74,222,128,0.3)]",
  red: "border-[#FF5449]/40 bg-[#FF5449]/12 text-[#FFA19B] shadow-[0_0_16px_-6px_rgba(255,84,73,0.3)]",
  muted: "border-[#342E3D] bg-[#190B2E]/60 text-[#CDC2D6]/85",
};

const DOT_CLASSES: Record<StatusTone, string> = {
  amber: "bg-[#E19E41] dot-glow-amber",
  violet: "bg-[#8B4AE3] dot-glow-violet",
  emerald: "bg-[#4ADE80]",
  red: "bg-[#FF5449]",
  muted: "bg-[#CDC2D6]/50",
};

export interface StatusBadgeProps {
  tone?: StatusTone;
  withDot?: boolean;
  className?: string;
  children: ReactNode;
}

export function StatusBadge({
  tone = "muted",
  withDot = false,
  className,
  children,
}: StatusBadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-semibold tracking-[0.01em]",
        TONE_CLASSES[tone],
        className,
      )}
    >
      {withDot && <span className={cn("h-1.5 w-1.5 rounded-full", DOT_CLASSES[tone])} />}
      {children}
    </span>
  );
}
