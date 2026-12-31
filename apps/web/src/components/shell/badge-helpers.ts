import type { StatusTone } from "./StatusBadge";

export function mapFindingClassificationBadge(
  classification: string,
  reviewStatus?: string,
): { label: string; tone: StatusTone } {
  if (reviewStatus === "rejected") {
    return { label: "Not affected", tone: "muted" };
  }
  if (classification === "confirmed_outdated") {
    return { label: "Likely outdated", tone: "amber" };
  }
  if (classification === "potentially_affected") {
    return { label: "Needs check", tone: "violet" };
  }
  return { label: "Ruled out", tone: "muted" };
}

export function mapProposalStatusBadge(status: string): { label: string; tone: StatusTone } {
  switch (status) {
    case "approved":
      return { label: "Approved", tone: "emerald" };
    case "manually_applied":
      return { label: "Manually applied", tone: "emerald" };
    case "proposed":
      return { label: "Needs review", tone: "violet" };
    case "queued":
    case "generating":
      return { label: "Generating", tone: "violet" };
    case "rejected":
      return { label: "Rejected", tone: "red" };
    case "validation_failed":
      return { label: "Validation failed", tone: "red" };
    case "failed":
      return { label: "Failed", tone: "red" };
    case "stale":
      return { label: "Stale", tone: "amber" };
    case "superseded":
      return { label: "Superseded", tone: "muted" };
    default:
      return { label: status.replace(/_/g, " "), tone: "muted" };
  }
}
