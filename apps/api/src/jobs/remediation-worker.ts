import type { DrizzleRemediationRepository } from "../db/remediation-repository.js";
import type { RemediationSkillId } from "../db/remediation-schema.js";
import {
  RemediationGenerationError,
  type RemediationProposalGenerator,
} from "../remediation/proposal-generator.js";
import type { RemediationJobPayload } from "./remediation-queue.js";

export class RemediationWorker {
  private readonly repository: DrizzleRemediationRepository;
  private readonly generator: RemediationProposalGenerator;
  private readonly runInOrgScope: <T>(organizationId: string, fn: () => Promise<T>) => Promise<T>;

  constructor(config: {
    repository: DrizzleRemediationRepository;
    generator: RemediationProposalGenerator;
    runInOrgScope: <T>(organizationId: string, fn: () => Promise<T>) => Promise<T>;
  }) {
    this.repository = config.repository;
    this.generator = config.generator;
    this.runInOrgScope = config.runInOrgScope;
  }

  async processJob(payload: RemediationJobPayload): Promise<void> {
    await this.runInOrgScope(payload.organizationId, async () => {
      const claimed = await this.repository.claimQueuedProposal(
        payload.organizationId,
        payload.proposalId,
      );
      if (!claimed) {
        return; // Idempotent skip if already claimed/completed/superseded
      }

      try {
        const context = await this.repository.assembleContext({
          organizationId: claimed.organizationId,
          findingId: claimed.findingId,
          skillId: claimed.skillId as RemediationSkillId,
        });

        const draft = await this.generator.generate({
          skillId: context.skillId,
          skillVersion: context.skillVersion,
          targetDocumentFilename: context.targetDocumentFilename,
          targetSectionHeading: context.targetSectionHeading,
          targetSectionContent: context.targetSectionContent,
          findingClassification: context.findingClassification,
          previousValue: context.previousValue,
          newValue: context.newValue,
          reason: context.reason,
          recommendedAction: context.recommendedAction,
          evidenceSnapshot: context.evidenceSnapshot,
          allowedEvidenceClaimIds: context.allowedEvidenceClaimIds,
        });

        await this.repository.completeProposalGeneration({
          proposal: claimed,
          context,
          draft,
        });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Unknown proposal generation error";
        const code = err instanceof RemediationGenerationError ? err.code : "GENERATION_FAILED";
        const failureUsage = err instanceof RemediationGenerationError ? err.usage : undefined;
        await this.repository.failProposalGeneration(
          claimed.organizationId,
          claimed.id,
          code,
          message,
          failureUsage,
        );
      }
    });
  }
}
