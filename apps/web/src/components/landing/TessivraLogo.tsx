interface TessivraLogoProps {
  size?: number;
  showWordmark?: boolean;
  className?: string;
}

const RIBBON_PATH =
  "M 96 52 Q 86 39, 72 27 C 88 11, 112 11, 128 27 L 164 63 Q 152 76, 137 89 Q 112 81, 96 52 Z";

/**
 * Flat, symmetrical 4-fold interlocking diamond/ribbon symbol extracted from
 * the approved Stitch brand-mark system (tessivra_ai_brand_mark_variants).
 */
export function TessivraLogo({
  size = 24,
  showWordmark = true,
  className = "",
}: TessivraLogoProps) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 200 200"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0"
      >
        <g fill="#8B4AE3">
          <path d={RIBBON_PATH} />
          <path d={RIBBON_PATH} transform="rotate(90 100 100)" />
          <path d={RIBBON_PATH} transform="rotate(180 100 100)" />
          <path d={RIBBON_PATH} transform="rotate(270 100 100)" />
        </g>
      </svg>
      {showWordmark && (
        <span className="text-[17px] font-bold tracking-[-0.02em] text-[#F0E8FF]">
          Tessivra <span className="font-semibold text-[#C2A4F4]">AI</span>
        </span>
      )}
    </span>
  );
}
