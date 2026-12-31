import { z } from "zod";
import type { RemediationSkillId } from "../db/remediation-schema.js";
import type { ImpactClassification } from "../db/schema.js";

export const REMEDIATION_PROMPT_VERSION = "2026-12-19.p10.v1";

export const UpdateSectionValueInputSchema = z.object({
  findingId: z.uuid(),
  skillId: z.literal("update_document_section_value"),
});

export const UpdateSectionValueOutputSchema = z.object({
  originalText: z.string().trim().min(1).max(4000),
  proposedText: z.string().trim().min(1).max(4000),
  rationale: z.string().trim().min(10).max(2000),
  evidenceClaimIds: z.array(z.uuid()).min(1).max(20),
  unresolvedIssues: z.array(z.string().trim().min(1).max(500)).default([]),
});

export const FlagForReviewInputSchema = z.object({
  findingId: z.uuid(),
  skillId: z.literal("flag_document_for_review"),
});

export const FlagForReviewOutputSchema = z.object({
  rationale: z.string().trim().min(10).max(2000),
  recommendedReview: z.string().trim().min(10).max(2000),
  evidenceClaimIds: z.array(z.uuid()).min(1).max(20),
  unresolvedIssues: z.array(z.string().trim().min(1).max(500)).default([]),
});

export type UpdateSectionValueOutput = z.infer<typeof UpdateSectionValueOutputSchema>;
export type FlagForReviewOutput = z.infer<typeof FlagForReviewOutputSchema>;

export interface DeclarativeSkillDefinition {
  id: RemediationSkillId;
  version: string;
  name: string;
  description: string;
  supportedClassifications: readonly ImpactClassification[];
  promptTemplateVersion: string;
  contextRequirements: readonly string[];
  validators: readonly string[];
  requiresHashBoundApproval: boolean;
  allowsReplacementText: boolean;
  inputSchema: z.ZodType;
  outputSchema: z.ZodType;
}

export const BUILT_IN_SKILLS: readonly DeclarativeSkillDefinition[] = [
  {
    id: "update_document_section_value",
    version: "1.0.0",
    name: "Update Document Section Value",
    description:
      "Generates an evidence-backed proposed text replacement for a confirmed outdated document section.",
    supportedClassifications: ["confirmed_outdated"],
    promptTemplateVersion: REMEDIATION_PROMPT_VERSION,
    contextRequirements: [
      "confirmed_outdated_finding",
      "previous_and_updated_policy_evidence",
      "target_document_version",
      "target_section_verbatim_text",
    ],
    validators: [
      "target_anchor",
      "evidence",
      "scope",
      "value_consistency",
      "minimality",
      "staleness",
    ],
    requiresHashBoundApproval: true,
    allowsReplacementText: true,
    inputSchema: UpdateSectionValueInputSchema,
    outputSchema: UpdateSectionValueOutputSchema,
  },
  {
    id: "flag_document_for_review",
    version: "1.0.0",
    name: "Flag Document for Review",
    description:
      "Explains why a potentially affected document requires human review without proposing an authoritative replacement.",
    supportedClassifications: ["potentially_affected"],
    promptTemplateVersion: REMEDIATION_PROMPT_VERSION,
    contextRequirements: [
      "potentially_affected_finding",
      "supporting_evidence",
      "target_document_version",
      "target_section_reference",
    ],
    validators: ["evidence", "scope", "staleness"],
    requiresHashBoundApproval: true,
    allowsReplacementText: false,
    inputSchema: FlagForReviewInputSchema,
    outputSchema: FlagForReviewOutputSchema,
  },
] as const;

export function listBuiltInSkills() {
  return BUILT_IN_SKILLS.map((s) => ({
    id: s.id,
    version: s.version,
    name: s.name,
    description: s.description,
    supportedClassifications: s.supportedClassifications,
    promptTemplateVersion: s.promptTemplateVersion,
    contextRequirements: s.contextRequirements,
    validators: s.validators,
    requiresHashBoundApproval: s.requiresHashBoundApproval,
    allowsReplacementText: s.allowsReplacementText,
  }));
}

export function getBuiltInSkill(skillId: string): DeclarativeSkillDefinition | null {
  return BUILT_IN_SKILLS.find((s) => s.id === skillId) ?? null;
}

export function isSkillEligibleForClassification(
  skillId: RemediationSkillId,
  classification: string,
): boolean {
  const skill = getBuiltInSkill(skillId);
  if (!skill) return false;
  return (skill.supportedClassifications as readonly string[]).includes(classification);
}
