import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { roleHasPermission } from "../auth/permissions.js";
import type { AppDatabase } from "../db/client.js";
import { remediationProposalEvents, remediationProposals } from "../db/remediation-schema.js";
import {
  changeAnalyses,
  claimChanges,
  claims,
  documents,
  impactFindings,
  impactReviewDecisions,
} from "../db/schema.js";

export interface DashboardPermissionsDto {
  documentRead: boolean;
  claimRead: boolean;
  changeRead: boolean;
  proposalRead: boolean;
  knowledgeRead: boolean;
}

export interface DashboardFindingPreviewDto {
  id: string;
  analysisId: string;
  claimChangeId: string;
  affectedDocumentId: string;
  affectedDocumentFilename: string;
  impactClassification: string;
  relationshipType: string;
  severity: string;
  reviewStatus: string;
  reason: string;
  affectedQuote: string | null;
  sectionHeading: string | null;
  affectedTeams: string[];
  affectedProcesses: string[];
  createdAt: string;
}

export interface DashboardActiveAnalysisDto {
  id: string;
  analysisGeneration: number;
  label: string;
  executionStatus: string;
  completedAt: string | null;
  createdAt: string;
  previousDocumentId: string;
  previousDocumentFilename: string;
  previousVersionNumber: number;
  newDocumentId: string;
  newDocumentFilename: string;
  newVersionNumber: number;
  primaryChange: {
    id: string;
    affectedConcept: string;
    previousValue: string | null;
    newValue: string | null;
    changeType: string;
    significance: string;
    explanation: string;
  } | null;
  potentialImpactsCount: number;
  ruledOutCount: number;
  findings: DashboardFindingPreviewDto[];
}

export interface DashboardNotificationDto {
  id: string;
  kind: "impact_finding" | "remediation_proposal";
  entityId: string;
  analysisId?: string;
  title: string;
  detail: string;
  status: string;
  severity?: string;
  createdAt: string;
}

export interface DashboardActivityItemDto {
  id: string;
  kind:
    | "change_detected"
    | "impact_flagged"
    | "impact_ruled_out"
    | "impact_reviewed"
    | "proposal_event";
  title: string;
  subtitle: string;
  badgeLabel: string;
  badgeTone: "amber" | "violet" | "emerald" | "red" | "muted";
  actor: string | null;
  targetTab: "overview" | "impact" | "remediation" | "changes";
  targetId: string | null;
  analysisId?: string;
  createdAt: string;
}

export interface DashboardSummaryDto {
  permissions: DashboardPermissionsDto;
  metrics: {
    indexedDocumentsCount: number | null;
    verifiedClaimsCount: number | null;
    potentialImpactsCount: number | null;
    findingsToReviewCount: number | null;
    awaitingProposalsCount: number | null;
    openPolicyChangesCount: number | null;
  };
  proposalsSummary: {
    awaitingReview: number;
    approved: number;
    rejected: number;
    total: number;
  } | null;
  activeAnalysis: DashboardActiveAnalysisDto | null;
  needsAttention: DashboardFindingPreviewDto[];
  notifications: DashboardNotificationDto[];
  activityFeed: DashboardActivityItemDto[];
}

const ACTIONABLE_CLASSIFICATIONS = new Set(["confirmed_outdated", "potentially_affected"]);

function formatGenLabel(generation: number): string {
  return `GEN-${String(generation).padStart(3, "0")}`;
}

export function isActionableFinding(f: {
  impactClassification: string;
  reviewStatus: string;
}): boolean {
  return ACTIONABLE_CLASSIFICATIONS.has(f.impactClassification) && f.reviewStatus !== "rejected";
}

function findingRank(f: { impactClassification: string; reviewStatus: string }): number {
  if (f.reviewStatus === "rejected") return 3;
  if (f.impactClassification === "confirmed_outdated") return 0;
  if (f.impactClassification === "potentially_affected") return 1;
  return 2;
}

export class DashboardService {
  private readonly db: AppDatabase;

  constructor(db: AppDatabase) {
    this.db = db;
  }

  async getSummary(input: { organizationId: string; role: string }): Promise<DashboardSummaryDto> {
    const permissions: DashboardPermissionsDto = {
      documentRead: roleHasPermission(input.role, "document", "read"),
      claimRead: roleHasPermission(input.role, "claim", "read"),
      changeRead: roleHasPermission(input.role, "change", "read"),
      proposalRead: roleHasPermission(input.role, "proposal", "read"),
      knowledgeRead: roleHasPermission(input.role, "knowledge", "read"),
    };

    const orgId = input.organizationId;

    let indexedDocumentsCount: number | null = null;
    if (permissions.documentRead) {
      const [row] = await this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(documents)
        .where(and(eq(documents.organizationId, orgId), eq(documents.status, "parsed")));
      indexedDocumentsCount = row?.count ?? 0;
    }

    let verifiedClaimsCount: number | null = null;
    if (permissions.claimRead) {
      const [row] = await this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(claims)
        .where(
          and(
            eq(claims.organizationId, orgId),
            eq(claims.isActive, true),
            eq(claims.reviewStatus, "approved"),
          ),
        );
      verifiedClaimsCount = row?.count ?? 0;
    }

    let potentialImpactsCount: number | null = null;
    let findingsToReviewCount: number | null = null;
    let openPolicyChangesCount: number | null = null;
    let activeAnalysis: DashboardActiveAnalysisDto | null = null;
    const needsAttention: DashboardFindingPreviewDto[] = [];
    const notifications: DashboardNotificationDto[] = [];
    const activityItems: DashboardActivityItemDto[] = [];

    if (permissions.changeRead) {
      const analysesRows = await this.db
        .select()
        .from(changeAnalyses)
        .where(
          and(
            eq(changeAnalyses.organizationId, orgId),
            eq(changeAnalyses.executionStatus, "succeeded"),
          ),
        )
        .orderBy(desc(changeAnalyses.completedAt), desc(changeAnalyses.createdAt))
        .limit(50);

      // Deduplicate by (previousDocumentId, newDocumentId) pair so older re-run generations never inflate counts
      const latestByPair = new Map<string, (typeof analysesRows)[number]>();
      for (const a of analysesRows) {
        const pairKey = `${a.previousDocumentId}:${a.newDocumentId}`;
        if (!latestByPair.has(pairKey)) {
          latestByPair.set(pairKey, a);
        }
      }
      const latestAnalyses = Array.from(latestByPair.values());
      const latestAnalysisIds = latestAnalyses.map((a) => a.id);

      const docRows = await this.db
        .select({
          id: documents.id,
          filename: documents.filename,
          versionNumber: documents.versionNumber,
        })
        .from(documents)
        .where(eq(documents.organizationId, orgId));
      const docMap = new Map(docRows.map((d) => [d.id, d]));

      if (latestAnalysisIds.length > 0) {
        const latestFindings = await this.db
          .select()
          .from(impactFindings)
          .where(
            and(
              eq(impactFindings.organizationId, orgId),
              inArray(impactFindings.analysisId, latestAnalysisIds),
            ),
          )
          .orderBy(desc(impactFindings.createdAt));

        const actionableFindings = latestFindings.filter(isActionableFinding);
        const proposedActionableFindings = actionableFindings.filter(
          (f) => f.reviewStatus === "proposed",
        );

        potentialImpactsCount = actionableFindings.length;
        findingsToReviewCount = proposedActionableFindings.length;
        openPolicyChangesCount = new Set(proposedActionableFindings.map((f) => f.analysisId)).size;

        const toPreview = (f: (typeof latestFindings)[number]): DashboardFindingPreviewDto => {
          const doc = docMap.get(f.affectedDocumentId);
          const firstEvidence = f.affectedDocumentEvidence[0];
          return {
            id: f.id,
            analysisId: f.analysisId,
            claimChangeId: f.claimChangeId,
            affectedDocumentId: f.affectedDocumentId,
            affectedDocumentFilename: doc?.filename ?? "Unknown document",
            impactClassification: f.impactClassification,
            relationshipType: f.relationshipType,
            severity: f.severity,
            reviewStatus: f.reviewStatus,
            reason: f.reason,
            affectedQuote: firstEvidence?.verbatimQuote ?? null,
            sectionHeading: firstEvidence?.sectionHeading ?? null,
            affectedTeams: f.affectedTeams,
            affectedProcesses: f.affectedProcesses,
            createdAt: f.createdAt.toISOString(),
          };
        };

        const sortedProposed = [...proposedActionableFindings].sort((a, b) => {
          const diff = findingRank(a) - findingRank(b);
          if (diff !== 0) return diff;
          return b.createdAt.getTime() - a.createdAt.getTime();
        });

        for (const f of sortedProposed.slice(0, 8)) {
          needsAttention.push(toPreview(f));
        }

        for (const f of sortedProposed.slice(0, 10)) {
          const doc = docMap.get(f.affectedDocumentId);
          const firstEvidence = f.affectedDocumentEvidence[0];
          const label =
            f.impactClassification === "confirmed_outdated"
              ? `${doc?.filename ?? "Document"} needs review`
              : `${doc?.filename ?? "Document"} needs checking`;
          notifications.push({
            id: `finding:${f.id}`,
            kind: "impact_finding",
            entityId: f.id,
            analysisId: f.analysisId,
            title: label,
            detail: firstEvidence?.verbatimQuote
              ? `"${firstEvidence.verbatimQuote.slice(0, 96)}${firstEvidence.verbatimQuote.length > 96 ? "…" : ""}"`
              : f.reason.slice(0, 110),
            status: f.impactClassification,
            severity: f.severity,
            createdAt: f.createdAt.toISOString(),
          });
        }

        // Choose most recent latest analysis that has actionable findings, or fallback to most recent succeeded analysis
        const chosenAnalysis =
          latestAnalyses.find((a) =>
            latestFindings.some((f) => f.analysisId === a.id && isActionableFinding(f)),
          ) ??
          latestAnalyses.find((a) => latestFindings.some((f) => f.analysisId === a.id)) ??
          latestAnalyses[0];

        if (chosenAnalysis) {
          const analysisChanges = await this.db
            .select()
            .from(claimChanges)
            .where(eq(claimChanges.analysisId, chosenAnalysis.id))
            .orderBy(desc(claimChanges.confidence), desc(claimChanges.createdAt));

          const primaryChange =
            analysisChanges.find((c) => c.changeType === "modified" && c.significance === "high") ??
            analysisChanges.find((c) => c.changeType === "modified") ??
            analysisChanges[0] ??
            null;

          const chosenFindings = latestFindings
            .filter((f) => f.analysisId === chosenAnalysis.id)
            .sort((a, b) => {
              const diff = findingRank(a) - findingRank(b);
              if (diff !== 0) return diff;
              return b.createdAt.getTime() - a.createdAt.getTime();
            });

          const prevDoc = docMap.get(chosenAnalysis.previousDocumentId);
          const newDoc = docMap.get(chosenAnalysis.newDocumentId);

          activeAnalysis = {
            id: chosenAnalysis.id,
            analysisGeneration: chosenAnalysis.analysisGeneration,
            label: formatGenLabel(chosenAnalysis.analysisGeneration),
            executionStatus: chosenAnalysis.executionStatus,
            completedAt: chosenAnalysis.completedAt
              ? chosenAnalysis.completedAt.toISOString()
              : null,
            createdAt: chosenAnalysis.createdAt.toISOString(),
            previousDocumentId: chosenAnalysis.previousDocumentId,
            previousDocumentFilename: prevDoc?.filename ?? "Previous version",
            previousVersionNumber: prevDoc?.versionNumber ?? 1,
            newDocumentId: chosenAnalysis.newDocumentId,
            newDocumentFilename: newDoc?.filename ?? "Updated version",
            newVersionNumber: newDoc?.versionNumber ?? 2,
            primaryChange: primaryChange
              ? {
                  id: primaryChange.id,
                  affectedConcept: primaryChange.affectedConcept,
                  previousValue: primaryChange.previousValue,
                  newValue: primaryChange.newValue,
                  changeType: primaryChange.changeType,
                  significance: primaryChange.significance,
                  explanation: primaryChange.explanation,
                }
              : null,
            potentialImpactsCount: chosenFindings.filter(isActionableFinding).length,
            ruledOutCount: chosenFindings.filter((f) => !isActionableFinding(f)).length,
            findings: chosenFindings.slice(0, 6).map(toPreview),
          };
        }

        // Activity feed from changes, findings, and human review decisions
        for (const a of latestAnalyses.slice(0, 5)) {
          const newDoc = docMap.get(a.newDocumentId);
          activityItems.push({
            id: `analysis:${a.id}`,
            kind: "change_detected",
            title: newDoc?.filename ?? `Analysis ${formatGenLabel(a.analysisGeneration)}`,
            subtitle: `${formatGenLabel(a.analysisGeneration)} · ${String(a.changesDetectedCount ?? 0)} rule change(s) detected`,
            badgeLabel: "Source of change",
            badgeTone: "violet",
            actor: null,
            targetTab: "impact",
            targetId: a.id,
            analysisId: a.id,
            createdAt: (a.completedAt ?? a.createdAt).toISOString(),
          });
        }

        for (const f of latestFindings.slice(0, 8)) {
          const doc = docMap.get(f.affectedDocumentId);
          if (f.impactClassification === "related_unaffected") {
            activityItems.push({
              id: `finding-ruled:${f.id}`,
              kind: "impact_ruled_out",
              title: doc?.filename ?? "Document",
              subtitle: "Automatically marked unaffected",
              badgeLabel: "Ruled out",
              badgeTone: "muted",
              actor: null,
              targetTab: "impact",
              targetId: f.id,
              analysisId: f.analysisId,
              createdAt: f.createdAt.toISOString(),
            });
          } else {
            activityItems.push({
              id: `finding-flag:${f.id}`,
              kind: "impact_flagged",
              title: doc?.filename ?? "Document",
              subtitle: f.affectedDocumentEvidence[0]?.sectionHeading ?? "Impact finding created",
              badgeLabel:
                f.impactClassification === "confirmed_outdated" ? "Likely outdated" : "Needs check",
              badgeTone: f.impactClassification === "confirmed_outdated" ? "amber" : "violet",
              actor: null,
              targetTab: "impact",
              targetId: f.id,
              analysisId: f.analysisId,
              createdAt: f.createdAt.toISOString(),
            });
          }
        }

        const recentDecisions = await this.db
          .select()
          .from(impactReviewDecisions)
          .where(eq(impactReviewDecisions.organizationId, orgId))
          .orderBy(desc(impactReviewDecisions.createdAt))
          .limit(10);

        const findingById = new Map(latestFindings.map((f) => [f.id, f]));
        for (const dec of recentDecisions) {
          const finding = findingById.get(dec.findingId);
          const doc = finding ? docMap.get(finding.affectedDocumentId) : undefined;
          activityItems.push({
            id: `impact-dec:${dec.id}`,
            kind: "impact_reviewed",
            title: doc?.filename ?? "Impact finding",
            subtitle: dec.decisionNote
              ? `${dec.reviewerIdentity}: "${dec.decisionNote.slice(0, 80)}"`
              : `Reviewed by ${dec.reviewerIdentity}`,
            badgeLabel: dec.newStatus === "approved" ? "Confirmed" : "Not affected",
            badgeTone: dec.newStatus === "approved" ? "emerald" : "muted",
            actor: dec.reviewerIdentity,
            targetTab: "impact",
            targetId: dec.findingId,
            analysisId: dec.analysisId,
            createdAt: dec.createdAt.toISOString(),
          });
        }
      } else {
        potentialImpactsCount = 0;
        findingsToReviewCount = 0;
        openPolicyChangesCount = 0;
      }
    }

    let awaitingProposalsCount: number | null = null;
    let proposalsSummary: DashboardSummaryDto["proposalsSummary"] = null;
    if (permissions.proposalRead) {
      const proposalRows = await this.db
        .select({
          id: remediationProposals.id,
          findingId: remediationProposals.findingId,
          status: remediationProposals.status,
          evidenceSnapshot: remediationProposals.evidenceSnapshot,
          version: remediationProposals.version,
          createdAt: remediationProposals.createdAt,
        })
        .from(remediationProposals)
        .where(eq(remediationProposals.organizationId, orgId))
        .orderBy(desc(remediationProposals.createdAt));

      let awaitingReview = 0;
      let approved = 0;
      let rejected = 0;
      for (const p of proposalRows) {
        if (
          p.status === "queued" ||
          p.status === "generating" ||
          p.status === "proposed" ||
          p.status === "validation_failed"
        ) {
          awaitingReview += 1;
        } else if (p.status === "approved" || p.status === "manually_applied") {
          approved += 1;
        } else if (
          p.status === "rejected" ||
          p.status === "stale" ||
          p.status === "superseded" ||
          p.status === "failed"
        ) {
          rejected += 1;
        }
      }

      const pendingApprovalProposals = proposalRows.filter((p) => p.status === "proposed");
      awaitingProposalsCount = awaitingReview;
      proposalsSummary = {
        awaitingReview,
        approved,
        rejected,
        total: proposalRows.length,
      };

      for (const p of pendingApprovalProposals.slice(0, 8)) {
        notifications.push({
          id: `proposal:${p.id}`,
          kind: "remediation_proposal",
          entityId: p.id,
          title: `Proposal awaits sign-off: ${p.evidenceSnapshot.targetDocumentFilename}`,
          detail: p.evidenceSnapshot.targetSectionHeading
            ? `Section ${p.evidenceSnapshot.targetSectionHeading} · v${String(p.version)}`
            : `Proposal v${String(p.version)}`,
          status: p.status,
          createdAt: p.createdAt.toISOString(),
        });
      }

      const proposalEvents = await this.db
        .select()
        .from(remediationProposalEvents)
        .where(eq(remediationProposalEvents.organizationId, orgId))
        .orderBy(desc(remediationProposalEvents.createdAt))
        .limit(12);

      const proposalMap = new Map(proposalRows.map((p) => [p.id, p]));
      for (const ev of proposalEvents) {
        const prop = proposalMap.get(ev.proposalId);
        const filename = prop?.evidenceSnapshot.targetDocumentFilename ?? "Remediation proposal";
        const tone: DashboardActivityItemDto["badgeTone"] =
          ev.eventType === "approved" || ev.eventType === "manually_applied"
            ? "emerald"
            : ev.eventType === "rejected" ||
                ev.eventType === "generation_failed" ||
                ev.eventType === "validation_failed"
              ? "red"
              : ev.eventType === "marked_stale"
                ? "amber"
                : "violet";
        const label =
          ev.eventType === "created"
            ? "Queued"
            : ev.eventType === "generation_completed"
              ? "Needs review"
              : ev.eventType.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

        activityItems.push({
          id: `prop-ev:${ev.id}`,
          kind: "proposal_event",
          title: filename,
          subtitle: ev.note
            ? `${ev.actorIdentity}: "${ev.note.slice(0, 80)}"`
            : `By ${ev.actorIdentity}`,
          badgeLabel: label,
          badgeTone: tone,
          actor: ev.actorIdentity,
          targetTab: "remediation",
          targetId: ev.proposalId,
          createdAt: ev.createdAt.toISOString(),
        });
      }
    }

    notifications.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    activityItems.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    return {
      permissions,
      metrics: {
        indexedDocumentsCount,
        verifiedClaimsCount,
        potentialImpactsCount,
        findingsToReviewCount,
        awaitingProposalsCount,
        openPolicyChangesCount,
      },
      proposalsSummary,
      activeAnalysis,
      needsAttention,
      notifications: notifications.slice(0, 12),
      activityFeed: activityItems.slice(0, 15),
    };
  }
}
