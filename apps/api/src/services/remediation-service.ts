import type { GeminiMode } from "../config/env.js";
import type {
  DrizzleRemediationRepository,
  RemediationProposalDetail,
} from "../db/remediation-repository.js";
import type { RemediationProposalRow, RemediationSkillId } from "../db/remediation-schema.js";
import type { RemediationQueue } from "../jobs/remediation-queue.js";
import { listBuiltInSkills } from "../remediation/skill-registry.js";

export class RemediationService {
  private readonly repository: DrizzleRemediationRepository;
  private readonly queue: RemediationQueue;
  private readonly modelName: string;
  private readonly aiMode: GeminiMode;
  private readonly allowSelfApproval: boolean;

  constructor(config: {
    repository: DrizzleRemediationRepository;
    queue: RemediationQueue;
    modelName: string;
    aiMode: GeminiMode;
    allowSelfApproval?: boolean;
  }) {
    this.repository = config.repository;
    this.queue = config.queue;
    this.modelName = config.modelName;
    this.aiMode = config.aiMode;
    this.allowSelfApproval = config.allowSelfApproval ?? false;
  }

  listSkills() {
    return listBuiltInSkills();
  }

  async createQueuedProposal(input: {
    organizationId: string;
    findingId: string;
    skillId: RemediationSkillId;
    requestedBy: string;
    requestedByUserId: string;
  }): Promise<RemediationProposalRow> {
    const context = await this.repository.assembleContext({
      organizationId: input.organizationId,
      findingId: input.findingId,
      skillId: input.skillId,
    });

    return this.repository.createQueuedProposal({
      context,
      requestedBy: input.requestedBy,
      requestedByUserId: input.requestedByUserId,
      modelName: this.modelName,
      aiMode: this.aiMode,
    });
  }

  async enqueueProposal(proposal: RemediationProposalRow): Promise<void> {
    try {
      await this.queue.enqueue({
        proposalId: proposal.id,
        organizationId: proposal.organizationId,
        findingId: proposal.findingId,
        skillId: proposal.skillId,
        version: proposal.version,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to enqueue proposal generation job";
      await this.repository.failProposalGeneration(
        proposal.organizationId,
        proposal.id,
        "ENQUEUE_FAILED",
        msg,
      );
      throw err;
    }
  }

  async requestProposal(input: {
    organizationId: string;
    findingId: string;
    skillId: RemediationSkillId;
    requestedBy: string;
    requestedByUserId: string;
  }): Promise<RemediationProposalRow> {
    const proposal = await this.createQueuedProposal(input);
    await this.enqueueProposal(proposal);
    return proposal;
  }

  async listProposals(input: {
    organizationId: string;
    findingId?: string;
    status?: string;
    targetDocumentId?: string;
  }): Promise<RemediationProposalRow[]> {
    return this.repository.listProposals(input);
  }

  async getProposalDetail(
    organizationId: string,
    proposalId: string,
  ): Promise<RemediationProposalDetail | null> {
    return this.repository.getProposalDetail(organizationId, proposalId);
  }

  async approveProposal(input: {
    organizationId: string;
    proposalId: string;
    expectedContentHash: string;
    note?: string | null;
    reviewerIdentity: string;
    reviewerUserId: string;
  }): Promise<RemediationProposalDetail> {
    return this.repository.decideProposal({
      ...input,
      decision: "approved",
      allowSelfApproval: this.allowSelfApproval,
    });
  }

  async rejectProposal(input: {
    organizationId: string;
    proposalId: string;
    expectedContentHash?: string;
    note?: string | null;
    reviewerIdentity: string;
    reviewerUserId: string;
  }): Promise<RemediationProposalDetail> {
    return this.repository.decideProposal({
      ...input,
      decision: "rejected",
      allowSelfApproval: true,
    });
  }

  async markManuallyApplied(input: {
    organizationId: string;
    proposalId: string;
    actorIdentity: string;
    actorUserId: string;
    note?: string | null;
  }): Promise<RemediationProposalDetail> {
    return this.repository.markManuallyApplied(input);
  }
}
