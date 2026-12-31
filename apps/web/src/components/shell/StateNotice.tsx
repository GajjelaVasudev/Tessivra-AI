import type { ReactNode } from "react";
import { AlertCircle, Inbox, RefreshCw } from "lucide-react";
import { GlassButton } from "./GlassButton";

export function ObsidianLoadingState({ label = "Loading workspace data..." }: { label?: string }) {
  return (
    <div
      className="luminous-card flex flex-col gap-4 rounded-2xl p-6"
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center gap-3 text-sm text-[#CDC2D6]">
        <RefreshCw className="h-4 w-4 animate-spin text-[#C2A4F4] motion-reduce:animate-none" />
        <span>{label}</span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            className="h-20 rounded-xl border border-[#C2A4F4]/10 bg-[#190B2E]/60 motion-safe:animate-pulse"
          />
        ))}
      </div>
    </div>
  );
}

export function ObsidianErrorState({
  title = "Unable to load data",
  message,
  onRetry,
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div
      className="rounded-2xl border border-[#FF5449]/35 bg-[#FF5449]/10 p-6 text-[#F0E8FF]"
      role="alert"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[#FF5449]" />
          <div className="space-y-1">
            <h3 className="text-sm font-semibold">{title}</h3>
            <p className="text-xs text-[#CDC2D6]">{message}</p>
          </div>
        </div>
        {onRetry && (
          <GlassButton variant="secondary" size="sm" onClick={onRetry}>
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </GlassButton>
        )}
      </div>
    </div>
  );
}

export function ObsidianEmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="luminous-card flex flex-col items-center justify-center gap-3 rounded-2xl px-6 py-12 text-center">
      <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-[#C2A4F4]/20 bg-[#190B2E]/90 text-[#C2A4F4]">
        {icon ?? <Inbox className="h-5 w-5" />}
      </div>
      <div className="max-w-md space-y-1">
        <h3 className="text-sm font-semibold text-[#F0E8FF]">{title}</h3>
        <p className="text-xs leading-relaxed text-[#CDC2D6]">{description}</p>
      </div>
      {action && <div className="pt-1">{action}</div>}
    </div>
  );
}
