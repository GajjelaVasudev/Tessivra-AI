import type { ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

type GlassButtonVariant = "primary" | "secondary" | "danger" | "ghost";
type GlassButtonSize = "sm" | "md";

const VARIANT_CLASSES: Record<GlassButtonVariant, string> = {
  primary: "btn-glass-primary",
  secondary: "btn-glass-secondary",
  danger:
    "border border-[#FF5449]/40 bg-[#FF5449]/12 text-[#FFA19B] hover:border-[#FF5449]/65 hover:bg-[#FF5449]/20 transition-[transform,background-color,border-color] duration-150 ease-out hover:-translate-y-px",
  ghost:
    "border border-transparent bg-transparent text-[#CDC2D6] hover:bg-[#221437]/70 hover:text-[#F0E8FF] transition-colors duration-150 ease-out",
};

const SIZE_CLASSES: Record<GlassButtonSize, string> = {
  sm: "px-3 py-1.5 text-xs",
  md: "px-4 py-2 text-sm",
};

export interface GlassButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: GlassButtonVariant;
  size?: GlassButtonSize;
}

export function GlassButton({
  variant = "secondary",
  size = "md",
  className,
  type = "button",
  ...props
}: GlassButtonProps) {
  return (
    <button
      type={type}
      className={cn(
        "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]/70 disabled:pointer-events-none disabled:opacity-45",
        VARIANT_CLASSES[variant],
        SIZE_CLASSES[size],
        className,
      )}
      {...props}
    />
  );
}
