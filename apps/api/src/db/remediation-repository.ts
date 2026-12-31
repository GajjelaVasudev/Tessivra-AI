import { and, desc, eq, inArray } from "drizzle-orm";
import type { AppDatabase } from "./client.js";
import {
  remediationProposalApprovals,
  remediationProposalEvents,
  remediationProposals,
  type RemediationEvidenceSnapshot,
  type RemediationProposalApprovalRow,
  type RemediationProposalEventRow,
  type RemediationProposalRow,
  type RemediationSkillId,
} from "./remediation-schema.js";
import {
  aiUsageRecords,
  claimChanges,
  claims,
  documents,
  documentSections,
  impactFindings,
} from "./schema.js";
import { hashContextSnapshot, hashOriginalText, hashProposalContent } from "../remediation/hash.js";
import type {
  GeneratedProposalDraft,
  RemediationFailureUsage,
} from "../remediation/proposal-generator.js";
import { validateRemediationProposal } from "../remediation/proposal-validator.js";
import { getBuiltInSkill, REMEDIATION_PROMPT_VERSION } from "../remediation/skill-registry.js";
import { AppError } from "../middleware/error-handler.js";

export interface AssembledRemediationContext {
  organizationId: string;
  findingId: string;
  findingClassification: string;
  skillId: RemediationSkillId;
  skillVersion: string;
  targetDocumentId: string;
  targetDocumentFilename: string;
  targetParseAttemptId: string | null;
  targetDocumentVersion: number;
  targetSectionId: string | null;
  targetSectionHeading: string | null;
  targetSectionContent: string | null;
  targetSectionContentHash: string | null;
  previousValue: string | null;
  newValue: string | null;
  reason: string;
  recommendedAction: string;
  evidenceSnapshot: RemediationEvidenceSnapshot;
  allowedEvidenceClaimIds: string[];
  supersededClaimIds: string[];
  contextSnapshotHash: string;
}

export interface RemediationProposalDetail {
  proposal: RemediationProposalRow;
  approvals: RemediationProposalApprovalRow[];
  events: RemediationProposalEventRow[];
}

export class DrizzleRemediationRepository {
  private readonly db: AppDatabase;

  constructor(db: AppDatabase) {
    this.db = db;
  }

  async assembleContext(input: {
    organizationId: string;
    findingId: string;
    skillId: RemediationSkillId;
  }): Promise<AssembledRemediationContext> {
    const skill = getBuiltInSkill(input.skillId);
    if (!skill) {
      throw new AppError(400, "UNKNOWN_SKILL", `Unknown skill "${input.skillId}"`);
    }

    const [finding] = await this.db
      .select()
      .from(impactFindings)
      .where(
        and(
          eq(impactFindings.organizationId, input.organizationId),
          eq(impactFindings.id, input.findingId),
        ),
      )
      .limit(1);

    if (!finding) {
      throw new AppError(404, "FINDING_NOT_FOUND", "Impact finding not found");
    }

    if (finding.reviewStatus === "rejected") {
      throw new AppError(
        409,
        "FINDING_REJECTED",
        "Cannot propose remediation for a rejected impact finding",
      );
    }

    if (
      !(skill.supportedClassifications as readonly string[]).includes(finding.impactClassification)
    ) {
      throw new AppError(
        400,
        "SKILL_CLASSIFICATION_MISMATCH",
        `Skill "${input.skillId}" is not eligible for "${finding.impactClassification}" findings`,
      );
    }

    const [doc] = await this.db
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.organizationId, input.organizationId),
          eq(documents.id, finding.affectedDocumentId),
        ),
      )
      .limit(1);

    if (!doc) {
      throw new AppError(404, "DOCUMENT_NOT_FOUND", "Target document not found");
    }

    const [change] = await this.db
      .select()
      .from(claimChanges)
      .where(eq(claimChanges.id, finding.claimChangeId))
      .limit(1);

    // Resolve target section from affected document evidence quote / active parse attempt
    const docSections = await this.db
      .select()
      .from(documentSections)
      .where(eq(documentSections.documentId, doc.id));

    const firstEvidence = finding.affectedDocumentEvidence[0];
    let targetSection =
      (firstEvidence?.sectionId
        ? docSections.find((s) => s.id === firstEvidence.sectionId)
        : undefined) ??
      (firstEvidence?.verbatimQuote
        ? docSections.find(
            (s) =>
              (!doc.activeParseAttemptId || s.parseAttemptId === doc.activeParseAttemptId) &&
              s.content.includes(firstEvidence.verbatimQuote),
          )
        : undefined) ??
      docSections.find(
        (s) => !doc.activeParseAttemptId || s.parseAttemptId === doc.activeParseAttemptId,
      ) ??
      null;

    // If finding quote only exists in an older parse attempt, preserve reference cleanly
    if (!targetSection && docSections.length > 0) {
      targetSection = docSections[0] ?? null;
    }

    const candidateClaimIds = Array.from(
      new Set(
        [
          finding.affectedClaimId,
          finding.changedClaimId,
          change?.previousClaimId,
          change?.newClaimId,
        ].filter((id): id is string => Boolean(id)),
      ),
    );

    const orgClaims =
      candidateClaimIds.length > 0
        ? await this.db
            .select({ id: claims.id, temporalStatus: claims.temporalStatus })
            .from(claims)
            .where(
              and(
                eq(claims.organizationId, input.organizationId),
                inArray(claims.id, candidateClaimIds),
              ),
            )
        : [];

    const allowedEvidenceClaimIds = orgClaims.map((c) => c.id);
    const supersededClaimIds = orgClaims
      .filter((c) => c.temporalStatus === "superseded")
      .map((c) => c.id);

    const evidenceSnapshot: RemediationEvidenceSnapshot = {
      findingId: finding.id,
      findingClassification: finding.impactClassification,
      previousValue: change?.previousValue ?? null,
      newValue: change?.newValue ?? null,
      previousPolicyQuotes: finding.previousPolicyEvidence.map((e) => e.verbatimQuote),
      updatedPolicyQuotes: finding.updatedPolicyEvidence.map((e) => e.verbatimQuote),
      affectedDocumentQuotes: finding.affectedDocumentEvidence.map((e) => e.verbatimQuote),
      targetDocumentFilename: doc.filename,
      targetSectionHeading: targetSection?.heading ?? null,
      targetSectionPath: targetSection?.sectionPath ?? [],
      referencedClaimIds: allowedEvidenceClaimIds,
    };

    const contextSnapshotHash = hashContextSnapshot({
      organizationId: input.organizationId,
      findingId: finding.id,
      skillId: input.skillId,
      skillVersion: skill.version,
      targetDocumentId: doc.id,
      targetDocumentVersion: doc.versionNumber,
      targetParseAttemptId: doc.activeParseAttemptId,
      targetSectionId: targetSection?.id ?? null,
      targetSectionContentHash: targetSection?.contentHash ?? null,
      previousValue: change?.previousValue ?? null,
      newValue: change?.newValue ?? null,
      evidenceSnapshot,
    });

    return {
      organizationId: input.organizationId,
      findingId: finding.id,
      findingClassification: finding.impactClassification,
      skillId: input.skillId,
      skillVersion: skill.version,
      targetDocumentId: doc.id,
      targetDocumentFilename: doc.filename,
      targetParseAttemptId: doc.activeParseAttemptId,
      targetDocumentVersion: doc.versionNumber,
      targetSectionId: targetSection?.id ?? null,
      targetSectionHeading: targetSection?.heading ?? null,
      targetSectionContent: targetSection?.content ?? null,
      targetSectionContentHash: targetSection?.contentHash ?? null,
      previousValue: change?.previousValue ?? null,
      newValue: change?.newValue ?? null,
      reason: finding.reason,
      recommendedAction: finding.recommendedAction,
      evidenceSnapshot,
      allowedEvidenceClaimIds,
      supersededClaimIds,
      contextSnapshotHash,
    };
  }

  async createQueuedProposal(input: {
    context: AssembledRemediationContext;
    requestedBy: string;
    requestedByUserId: string;
    modelName: string;
    aiMode: "mock" | "disabled" | "live";
  }): Promise<RemediationProposalRow> {
    return this.db.transaction(async (tx) => {
      const priorRows = await tx
        .select()
        .from(remediationProposals)
        .where(
          and(
            eq(remediationProposals.organizationId, input.context.organizationId),
            eq(remediationProposals.findingId, input.context.findingId),
            eq(remediationProposals.skillId, input.context.skillId),
          ),
        )
        .orderBy(desc(remediationProposals.version))
        .limit(1);

      const prior = priorRows[0];
      const nextVersion = prior ? prior.version + 1 : 1;

      if (prior && (prior.status === "queued" || prior.status === "generating")) {
        return prior;
      }

      if (prior && (prior.status === "proposed" || prior.status === "approved")) {
        await tx
          .update(remediationProposals)
          .set({ status: "superseded", updatedAt: new Date() })
          .where(eq(remediationProposals.id, prior.id));

        await tx.insert(remediationProposalEvents).values({
          organizationId: input.context.organizationId,
          proposalId: prior.id,
          eventType: "superseded",
          actorIdentity: input.requestedBy,
          actorUserId: input.requestedByUserId,
          previousStatus: prior.status,
          newStatus: "superseded",
          contentHash: prior.contentHash,
          note: `Superseded by proposal version ${String(nextVersion)}`,
        });
      }

      const [created] = await tx
        .insert(remediationProposals)
        .values({
          organizationId: input.context.organizationId,
          findingId: input.context.findingId,
          skillId: input.context.skillId,
          skillVersion: input.context.skillVersion,
          targetDocumentId: input.context.targetDocumentId,
          targetParseAttemptId: input.context.targetParseAttemptId,
          targetDocumentVersion: input.context.targetDocumentVersion,
          targetSectionId: input.context.targetSectionId,
          version: nextVersion,
          previousProposalId: prior?.id ?? null,
          status: "queued",
          evidenceSnapshot: input.context.evidenceSnapshot,
          evidenceClaimIds: input.context.allowedEvidenceClaimIds,
          contextSnapshotHash: input.context.contextSnapshotHash,
          promptVersion: REMEDIATION_PROMPT_VERSION,
          modelName: input.modelName,
          aiMode: input.aiMode,
          validationStatus: "pending",
          requestedBy: input.requestedBy,
          requestedByUserId: input.requestedByUserId,
        })
        .returning();

      if (!created) {
        throw new Error("Failed to insert remediation proposal");
      }

      await tx.insert(remediationProposalEvents).values({
        organizationId: input.context.organizationId,
        proposalId: created.id,
        eventType: "created",
        actorIdentity: input.requestedBy,
        actorUserId: input.requestedByUserId,
        previousStatus: null,
        newStatus: "queued",
        note: `Queued ${input.context.skillId} v${input.context.skillVersion} (proposal v${String(nextVersion)})`,
      });

      return created;
    });
  }

  async claimQueuedProposal(
    organizationId: string,
    proposalId: string,
  ): Promise<RemediationProposalRow | null> {
    const [updated] = await this.db
      .update(remediationProposals)
      .set({ status: "generating", updatedAt: new Date() })
      .where(
        and(
          eq(remediationProposals.organizationId, organizationId),
          eq(remediationProposals.id, proposalId),
          eq(remediationProposals.status, "queued"),
        ),
      )
      .returning();

    if (!updated) return null;

    await this.db.insert(remediationProposalEvents).values({
      organizationId,
      proposalId,
      eventType: "generation_started",
      actorIdentity: "system:remediation-worker",
      previousStatus: "queued",
      newStatus: "generating",
    });

    return updated;
  }

  async completeProposalGeneration(input: {
    proposal: RemediationProposalRow;
    context: AssembledRemediationContext;
    draft: GeneratedProposalDraft;
  }): Promise<RemediationProposalRow> {
    const { proposal, context, draft } = input;

    // Re-read current document and section to detect concurrent edits/reparses (staleness)
    const [currentDoc] = await this.db
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.organizationId, proposal.organizationId),
          eq(documents.id, proposal.targetDocumentId),
        ),
      )
      .limit(1);

    const [currentSection] = proposal.targetSectionId
      ? await this.db
          .select()
          .from(documentSections)
          .where(eq(documentSections.id, proposal.targetSectionId))
          .limit(1)
      : [undefined];

    const originalTextHash = draft.originalText ? hashOriginalText(draft.originalText) : null;

    const validation = validateRemediationProposal({
      skillId: proposal.skillId as RemediationSkillId,
      organizationId: proposal.organizationId,
      targetDocumentId: proposal.targetDocumentId,
      targetParseAttemptId: proposal.targetParseAttemptId,
      targetDocumentVersion: proposal.targetDocumentVersion,
      targetSectionId: proposal.targetSectionId,
      currentDocumentActiveParseAttemptId: currentDoc?.activeParseAttemptId ?? null,
      currentDocumentVersion: currentDoc?.versionNumber ?? -1,
      currentSectionContent: currentSection?.content ?? null,
      currentSectionContentHash: currentSection?.contentHash ?? null,
      findingDocumentId: proposal.targetDocumentId,
      findingClassification: context.findingClassification,
      previousValue: context.previousValue,
      newValue: context.newValue,
      allowedEvidenceClaimIds: new Set(context.allowedEvidenceClaimIds),
      supersededClaimIds: new Set(context.supersededClaimIds),
      originalText: draft.originalText,
      originalTextHash,
      proposedText: draft.proposedText,
      evidenceClaimIds: draft.evidenceClaimIds,
    });

    const contentHash = hashProposalContent({
      skillId: proposal.skillId as RemediationSkillId,
      skillVersion: proposal.skillVersion,
      targetDocumentId: proposal.targetDocumentId,
      targetDocumentVersion: proposal.targetDocumentVersion,
      targetParseAttemptId: proposal.targetParseAttemptId,
      targetSectionId: proposal.targetSectionId,
      originalText: draft.originalText,
      proposedText: draft.proposedText,
      rationale: draft.rationale,
      recommendedReview: draft.recommendedReview,
      evidenceSnapshot: context.evidenceSnapshot,
      evidenceClaimIds: draft.evidenceClaimIds,
    });

    const isStale = validation.issues.some((i) => i.startsWith("PROPOSAL_STALE:"));
    const finalStatus = isStale
      ? "stale"
      : validation.status === "failed"
        ? "validation_failed"
        : "proposed";

    return this.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(remediationProposals)
        .set({
          originalText: draft.originalText,
          originalTextHash,
          proposedText: draft.proposedText,
          rationale: draft.rationale,
          recommendedReview: draft.recommendedReview,
          unresolvedIssues: draft.unresolvedIssues,
          evidenceClaimIds: draft.evidenceClaimIds,
          contentHash,
          promptVersion: draft.promptVersion,
          modelName: draft.modelName,
          aiMode: draft.aiMode,
          validationStatus: validation.status,
          validationIssues: validation.issues,
          validationResults: validation.checks,
          status: finalStatus,
          errorCode: null,
          errorMessage: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(remediationProposals.organizationId, proposal.organizationId),
            eq(remediationProposals.id, proposal.id),
            eq(remediationProposals.status, "generating"),
          ),
        )
        .returning();

      if (!updated) {
        throw new AppError(
          409,
          "PROPOSAL_IMMUTABLE",
          "Cannot overwrite proposal content after it has left generating state",
        );
      }

      await tx.insert(aiUsageRecords).values({
        provider: draft.usage.provider,
        aiMode: draft.aiMode,
        modelName: draft.modelName,
        documentId: proposal.targetDocumentId,
        remediationProposalId: proposal.id,
        sectionBatchIndex: 0,
        inputTokens: draft.usage.inputTokens,
        outputTokens: draft.usage.outputTokens,
        totalTokens: draft.usage.totalTokens,
        estimatedInputTokens: draft.usage.estimatedInputTokens,
        estimatedOutputTokens: draft.usage.estimatedOutputTokens,
        usageSource: draft.usage.usageSource,
        estimatedCostUsd: draft.usage.estimatedCostUsd,
        costBasis: draft.usage.costBasis,
        requestStatus: "succeeded",
      });

      await tx.insert(remediationProposalEvents).values({
        organizationId: proposal.organizationId,
        proposalId: proposal.id,
        eventType: isStale
          ? "marked_stale"
          : validation.status === "failed"
            ? "validation_failed"
            : "generation_completed",
        actorIdentity: "system:remediation-worker",
        previousStatus: "generating",
        newStatus: finalStatus,
        contentHash,
        note: `Validation status: ${validation.status} (${String(validation.issues.length)} issue(s))`,
      });

      return updated;
    });
  }

  async failProposalGeneration(
    organizationId: string,
    proposalId: string,
    errorCode: string,
    errorMessage: string,
    failureUsage?: RemediationFailureUsage,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(remediationProposals)
        .set({
          status: "failed",
          errorCode,
          errorMessage: errorMessage.slice(0, 500),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(remediationProposals.organizationId, organizationId),
            eq(remediationProposals.id, proposalId),
            inArray(remediationProposals.status, ["queued", "generating"]),
          ),
        )
        .returning();

      if (!updated) {
        return; // Never overwrite finalized, approved, stale, or superseded proposals
      }

      if (failureUsage) {
        await tx.insert(aiUsageRecords).values({
          provider: failureUsage.provider,
          aiMode: failureUsage.aiMode,
          modelName: failureUsage.modelName,
          documentId: updated.targetDocumentId,
          remediationProposalId: updated.id,
          sectionBatchIndex: 0,
          inputTokens: null,
          outputTokens: null,
          totalTokens: null,
          estimatedInputTokens: failureUsage.estimatedInputTokens,
          estimatedOutputTokens: null,
          usageSource: "unavailable",
          estimatedCostUsd: null,
          costBasis: "not_available",
          requestStatus: "failed",
          errorCategory: failureUsage.errorCategory,
          errorMessage: failureUsage.errorMessage.slice(0, 500),
        });
      }

      await tx.insert(remediationProposalEvents).values({
        organizationId,
        proposalId,
        eventType: "generation_failed",
        actorIdentity: "system:remediation-worker",
        previousStatus: "generating",
        newStatus: "failed",
        note: errorMessage.slice(0, 500),
      });
    });
  }

  async listProposals(input: {
    organizationId: string;
    findingId?: string;
    status?: string;
    targetDocumentId?: string;
  }): Promise<RemediationProposalRow[]> {
    const conditions = [eq(remediationProposals.organizationId, input.organizationId)];
    if (input.findingId) conditions.push(eq(remediationProposals.findingId, input.findingId));
    if (input.status) conditions.push(eq(remediationProposals.status, input.status));
    if (input.targetDocumentId) {
      conditions.push(eq(remediationProposals.targetDocumentId, input.targetDocumentId));
    }

    return this.db
      .select()
      .from(remediationProposals)
      .where(and(...conditions))
      .orderBy(desc(remediationProposals.createdAt));
  }

  async getProposalDetail(
    organizationId: string,
    proposalId: string,
  ): Promise<RemediationProposalDetail | null> {
    const [proposal] = await this.db
      .select()
      .from(remediationProposals)
      .where(
        and(
          eq(remediationProposals.organizationId, organizationId),
          eq(remediationProposals.id, proposalId),
        ),
      )
      .limit(1);

    if (!proposal) return null;

    const [approvals, events] = await Promise.all([
      this.db
        .select()
        .from(remediationProposalApprovals)
        .where(
          and(
            eq(remediationProposalApprovals.organizationId, organizationId),
            eq(remediationProposalApprovals.proposalId, proposalId),
          ),
        )
        .orderBy(desc(remediationProposalApprovals.createdAt)),
      this.db
        .select()
        .from(remediationProposalEvents)
        .where(
          and(
            eq(remediationProposalEvents.organizationId, organizationId),
            eq(remediationProposalEvents.proposalId, proposalId),
          ),
        )
        .orderBy(desc(remediationProposalEvents.createdAt)),
    ]);

    return { proposal, approvals, events };
  }

  async decideProposal(input: {
    organizationId: string;
    proposalId: string;
    decision: "approved" | "rejected";
    expectedContentHash?: string;
    note?: string | null;
    reviewerIdentity: string;
    reviewerUserId: string;
    allowSelfApproval: boolean;
  }): Promise<RemediationProposalDetail> {
    const outcome = await this.db.transaction(
      async (
        tx,
      ): Promise<{ kind: "stale" } | { kind: "ok"; detail: RemediationProposalDetail }> => {
        const [proposal] = await tx
          .select()
          .from(remediationProposals)
          .where(
            and(
              eq(remediationProposals.organizationId, input.organizationId),
              eq(remediationProposals.id, input.proposalId),
            ),
          )
          .for("update")
          .limit(1);

        if (!proposal) {
          throw new AppError(404, "PROPOSAL_NOT_FOUND", "Remediation proposal not found");
        }

        if (proposal.status === "superseded" || proposal.status === "stale") {
          throw new AppError(
            409,
            "PROPOSAL_NOT_REVIEWABLE",
            `Proposal is ${proposal.status} and cannot be ${input.decision}`,
          );
        }

        if (input.decision === "approved") {
          if (proposal.status !== "proposed") {
            throw new AppError(
              409,
              "PROPOSAL_NOT_APPROVABLE",
              `Only proposals in "proposed" status may be approved (current: ${proposal.status})`,
            );
          }
          if (proposal.validationStatus !== "passed") {
            throw new AppError(
              409,
              "PROPOSAL_VALIDATION_NOT_PASSED",
              `Cannot approve proposal with validationStatus "${proposal.validationStatus}"`,
            );
          }
          if (!proposal.contentHash || !input.expectedContentHash) {
            throw new AppError(
              400,
              "EXPECTED_CONTENT_HASH_REQUIRED",
              "expectedContentHash is required for hash-bound approval",
            );
          }
          if (proposal.contentHash !== input.expectedContentHash) {
            throw new AppError(
              409,
              "PROPOSAL_HASH_MISMATCH",
              "Provided expectedContentHash does not match current proposal content hash",
            );
          }

          // Re-check target document staleness inside the locked transaction
          const [currentDoc] = await tx
            .select()
            .from(documents)
            .where(
              and(
                eq(documents.organizationId, input.organizationId),
                eq(documents.id, proposal.targetDocumentId),
              ),
            )
            .limit(1);

          if (
            !currentDoc ||
            currentDoc.versionNumber !== proposal.targetDocumentVersion ||
            (proposal.targetParseAttemptId &&
              currentDoc.activeParseAttemptId &&
              currentDoc.activeParseAttemptId !== proposal.targetParseAttemptId)
          ) {
            await tx
              .update(remediationProposals)
              .set({ status: "stale", updatedAt: new Date() })
              .where(eq(remediationProposals.id, proposal.id));
            await tx.insert(remediationProposalEvents).values({
              organizationId: input.organizationId,
              proposalId: proposal.id,
              eventType: "marked_stale",
              actorIdentity: input.reviewerIdentity,
              actorUserId: input.reviewerUserId,
              previousStatus: proposal.status,
              newStatus: "stale",
              contentHash: proposal.contentHash,
              note: "Target document changed before approval completed",
            });
            // Return tagged outcome so the stale transition COMMITS before throwing 409!
            return { kind: "stale" };
          }

          const isSelfApproval = input.reviewerUserId === proposal.requestedByUserId;
          if (isSelfApproval && !input.allowSelfApproval) {
            throw new AppError(
              403,
              "SELF_APPROVAL_FORBIDDEN",
              "Requester cannot self-approve their own remediation proposal",
            );
          }

          await tx.insert(remediationProposalApprovals).values({
            organizationId: input.organizationId,
            proposalId: proposal.id,
            approvedContentHash: proposal.contentHash,
            decision: "approved",
            decisionNote: input.note ?? null,
            reviewerIdentity: input.reviewerIdentity,
            reviewerUserId: input.reviewerUserId,
            selfApprovalException: isSelfApproval,
          });

          await tx
            .update(remediationProposals)
            .set({ status: "approved", updatedAt: new Date() })
            .where(eq(remediationProposals.id, proposal.id));

          await tx.insert(remediationProposalEvents).values({
            organizationId: input.organizationId,
            proposalId: proposal.id,
            eventType: "approved",
            actorIdentity: input.reviewerIdentity,
            actorUserId: input.reviewerUserId,
            previousStatus: proposal.status,
            newStatus: "approved",
            contentHash: proposal.contentHash,
            note: input.note ?? null,
            metadata: isSelfApproval ? { selfApprovalException: true } : {},
          });
        } else {
          // Strict transition guard: never allow rejecting approved, manually_applied, or already rejected proposals
          if (proposal.status !== "proposed" && proposal.status !== "validation_failed") {
            throw new AppError(
              409,
              "PROPOSAL_NOT_REJECTABLE",
              `Cannot reject proposal in "${proposal.status}" status`,
            );
          }
          if (!proposal.contentHash) {
            throw new AppError(409, "PROPOSAL_NOT_READY", "Proposal has no generated content yet");
          }
          if (input.expectedContentHash && proposal.contentHash !== input.expectedContentHash) {
            throw new AppError(
              409,
              "PROPOSAL_HASH_MISMATCH",
              "Provided expectedContentHash does not match current proposal content hash",
            );
          }

          await tx.insert(remediationProposalApprovals).values({
            organizationId: input.organizationId,
            proposalId: proposal.id,
            approvedContentHash: proposal.contentHash,
            decision: "rejected",
            decisionNote: input.note ?? null,
            reviewerIdentity: input.reviewerIdentity,
            reviewerUserId: input.reviewerUserId,
            selfApprovalException: false,
          });

          await tx
            .update(remediationProposals)
            .set({ status: "rejected", updatedAt: new Date() })
            .where(eq(remediationProposals.id, proposal.id));

          await tx.insert(remediationProposalEvents).values({
            organizationId: input.organizationId,
            proposalId: proposal.id,
            eventType: "rejected",
            actorIdentity: input.reviewerIdentity,
            actorUserId: input.reviewerUserId,
            previousStatus: proposal.status,
            newStatus: "rejected",
            contentHash: proposal.contentHash,
            note: input.note ?? null,
          });
        }

        const [updated] = await tx
          .select()
          .from(remediationProposals)
          .where(eq(remediationProposals.id, proposal.id))
          .limit(1);
        const [approvals, events] = await Promise.all([
          tx
            .select()
            .from(remediationProposalApprovals)
            .where(eq(remediationProposalApprovals.proposalId, proposal.id))
            .orderBy(desc(remediationProposalApprovals.createdAt)),
          tx
            .select()
            .from(remediationProposalEvents)
            .where(eq(remediationProposalEvents.proposalId, proposal.id))
            .orderBy(desc(remediationProposalEvents.createdAt)),
        ]);
        if (!updated) {
          throw new AppError(404, "PROPOSAL_NOT_FOUND", "Remediation proposal not found");
        }
        return { kind: "ok", detail: { proposal: updated, approvals, events } };
      },
    );

    if (outcome.kind === "stale") {
      throw new AppError(
        409,
        "PROPOSAL_STALE",
        "Target document has changed; proposal marked stale and cannot be approved",
      );
    }

    return outcome.detail;
  }

  async markManuallyApplied(input: {
    organizationId: string;
    proposalId: string;
    actorIdentity: string;
    actorUserId: string;
    note?: string | null;
  }): Promise<RemediationProposalDetail> {
    return this.db.transaction(async (tx) => {
      const [proposal] = await tx
        .select()
        .from(remediationProposals)
        .where(
          and(
            eq(remediationProposals.organizationId, input.organizationId),
            eq(remediationProposals.id, input.proposalId),
          ),
        )
        .for("update")
        .limit(1);

      if (!proposal) {
        throw new AppError(404, "PROPOSAL_NOT_FOUND", "Remediation proposal not found");
      }
      if (proposal.status !== "approved") {
        throw new AppError(
          409,
          "PROPOSAL_NOT_APPROVED",
          "Only approved proposals can be marked as manually applied",
        );
      }

      const [updated] = await tx
        .update(remediationProposals)
        .set({
          status: "manually_applied",
          manuallyAppliedAt: new Date(),
          manuallyAppliedBy: input.actorIdentity,
          manuallyAppliedNote: input.note ?? null,
          updatedAt: new Date(),
        })
        .where(eq(remediationProposals.id, proposal.id))
        .returning();

      await tx.insert(remediationProposalEvents).values({
        organizationId: input.organizationId,
        proposalId: proposal.id,
        eventType: "manually_applied",
        actorIdentity: input.actorIdentity,
        actorUserId: input.actorUserId,
        previousStatus: "approved",
        newStatus: "manually_applied",
        contentHash: proposal.contentHash,
        note: input.note ?? "Marked manually applied by reviewer",
      });

      const [approvals, events] = await Promise.all([
        tx
          .select()
          .from(remediationProposalApprovals)
          .where(eq(remediationProposalApprovals.proposalId, proposal.id))
          .orderBy(desc(remediationProposalApprovals.createdAt)),
        tx
          .select()
          .from(remediationProposalEvents)
          .where(eq(remediationProposalEvents.proposalId, proposal.id))
          .orderBy(desc(remediationProposalEvents.createdAt)),
      ]);
      if (!updated) {
        throw new AppError(404, "PROPOSAL_NOT_FOUND", "Remediation proposal not found");
      }
      return { proposal: updated, approvals, events };
    });
  }
}
