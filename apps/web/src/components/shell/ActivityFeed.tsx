import {
  ArrowUpRight,
  Bolt,
  CheckCircle2,
  FileWarning,
  GitBranch,
  MinusCircle,
} from "lucide-react";
import type { DashboardActivityItem } from "@/lib/dashboard-api";
import { StatusBadge } from "./StatusBadge";

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffMs = Date.now() - ts;
  const diffMins = Math.max(0, Math.floor(diffMs / 60_000));
  if (diffMins < 1) return "Just now";
  if (diffMins < 60) return `${String(diffMins)}m ago`;
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) {
    return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  return new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" });
}

function renderIcon(kind: DashboardActivityItem["kind"], tone: DashboardActivityItem["badgeTone"]) {
  if (kind === "change_detected") return <Bolt className="h-3.5 w-3.5 text-[#C2A4F4]" />;
  if (kind === "impact_ruled_out") return <MinusCircle className="h-3.5 w-3.5 text-[#CDC2D6]/70" />;
  if (kind === "impact_flagged") return <FileWarning className="h-3.5 w-3.5 text-[#E19E41]" />;
  if (tone === "emerald") return <CheckCircle2 className="h-3.5 w-3.5 text-[#4ADE80]" />;
  return <GitBranch className="h-3.5 w-3.5 text-[#C2A4F4]" />;
}

export interface ActivityFeedProps {
  items: DashboardActivityItem[];
  onSelect?: (item: DashboardActivityItem) => void;
  emptyMessage?: string;
}

export function ActivityFeed({
  items,
  onSelect,
  emptyMessage = "No activity recorded yet. Upload documents and run a policy comparison to begin.",
}: ActivityFeedProps) {
  if (items.length === 0) {
    return <p className="py-6 text-center text-xs text-[#CDC2D6]/75">{emptyMessage}</p>;
  }

  return (
    <ol className="relative space-y-1">
      {items.map((item, idx) => (
        <li key={item.id} className="relative pl-8">
          {idx < items.length - 1 && (
            <span
              aria-hidden="true"
              className="absolute left-[11px] top-7 h-[calc(100%-8px)] w-px bg-[#342E3D]"
            />
          )}
          <span
            aria-hidden="true"
            className="absolute left-0 top-2.5 flex h-6 w-6 items-center justify-center rounded-full border border-[#C2A4F4]/20 bg-[#190B2E]"
          >
            {renderIcon(item.kind, item.badgeTone)}
          </span>
          <button
            type="button"
            onClick={() => {
              onSelect?.(item);
            }}
            className="group flex w-full items-start justify-between gap-3 rounded-xl px-3 py-2 text-left transition-colors duration-150 ease-out hover:bg-[#221437]/65 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]/70"
          >
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate text-xs font-semibold text-[#F0E8FF]">{item.title}</span>
                <StatusBadge tone={item.badgeTone}>{item.badgeLabel}</StatusBadge>
              </div>
              <p className="truncate text-[11px] text-[#CDC2D6]/80">{item.subtitle}</p>
            </div>
            <div className="flex shrink-0 items-center gap-1 pt-0.5 font-app-mono text-[11px] text-[#CDC2D6]/65">
              <span>{formatRelativeTime(item.createdAt)}</span>
              <ArrowUpRight className="h-3.5 w-3.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100" />
            </div>
          </button>
        </li>
      ))}
    </ol>
  );
}
