import crypto from "node:crypto";
import type {
  ClaimEvidenceRow,
  ClaimRow,
  DocumentRow,
  EvidenceAnchor,
  KnowledgeEntityType,
  KnowledgeRelationType,
} from "../db/schema.js";
import { extractGroundedTeamsAndProcesses } from "../impact/rule-signals.js";

export interface ResolvedEntityDraft {
  entityType: KnowledgeEntityType;
  canonicalName: string;
  normalizedName: string;
  aliases: string[];
  description: string | null;
  sourceDocumentId: string | null;
}

export interface GroundedEntityRelationshipDraft {
  relationType: KnowledgeRelationType;
  sourceKind: "claim" | "document" | "entity";
  sourceClaimId?: string;
  sourceDocumentId?: string;
  sourceEntityKey?: string;
  targetKind: "entity" | "document" | "evidence";
  targetEntityKey?: string;
  targetDocumentId?: string;
  evidenceId?: string;
  status: "proposed" | "confirmed";
  confidence: number;
  rationale: string;
  documentId: string;
  documentVersionNumber: number;
  extractionRunId: string;
  sectionId: string;
  pageNo: number | null;
  verbatimQuote: string;
  charStart: number;
  charEnd: number;
  anchor: EvidenceAnchor;
  validFrom: Date | null;
}

export interface ClaimKnowledgeExtractionOutput {
  entities: ResolvedEntityDraft[];
  relationships: GroundedEntityRelationshipDraft[];
}

export function normalizeEntityName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function entityLookupKey(entityType: KnowledgeEntityType, normalizedName: string): string {
  return `${entityType}:${normalizedName}`;
}

interface CanonicalEntityRule {
  pattern: RegExp;
  entityType: KnowledgeEntityType;
  canonicalName: string;
  aliases: string[];
}

const CANONICAL_ENTITY_RULES: CanonicalEntityRule[] = [
  // Regulatory Authorities
  {
    pattern: /\bcentral consumer protection authority\b|\bcentral authority\b|\bccpa\b/i,
    entityType: "regulatory_authority",
    canonicalName: "Central Consumer Protection Authority",
    aliases: ["Central Authority", "CCPA"],
  },
  {
    pattern: /\bcentral government\b/i,
    entityType: "regulatory_authority",
    canonicalName: "Central Government",
    aliases: [],
  },
  {
    pattern: /\bstate government\b/i,
    entityType: "regulatory_authority",
    canonicalName: "State Government",
    aliases: [],
  },
  {
    pattern: /\bdistrict (?:consumer disputes redressal )?commission\b/i,
    entityType: "regulatory_authority",
    canonicalName: "District Commission",
    aliases: ["District Consumer Disputes Redressal Commission"],
  },
  {
    pattern: /\bstate (?:consumer disputes redressal )?commission\b/i,
    entityType: "regulatory_authority",
    canonicalName: "State Commission",
    aliases: ["State Consumer Disputes Redressal Commission"],
  },
  {
    pattern: /\bnational (?:consumer disputes redressal )?commission\b/i,
    entityType: "regulatory_authority",
    canonicalName: "National Commission",
    aliases: ["National Consumer Disputes Redressal Commission"],
  },
  // Teams / Departments
  {
    pattern: /\bcustomer support(?:\s+team|\s+agents?)?\b|\bsupport\s+team\b/i,
    entityType: "team",
    canonicalName: "Customer Support",
    aliases: ["Customer Support team", "Support Team", "Customer Support agents"],
  },
  {
    pattern: /\bbilling(?:\s+team|\s+operations)?\b/i,
    entityType: "team",
    canonicalName: "Billing Operations",
    aliases: ["Billing", "Billing team"],
  },
  {
    pattern: /\bfinance(?:\s+team|\s+department)?\b/i,
    entityType: "team",
    canonicalName: "Finance",
    aliases: ["Finance team", "Finance department"],
  },
  {
    pattern: /\btraining(?:\s+team|\s+&\s+onboarding)?\b/i,
    entityType: "team",
    canonicalName: "Training",
    aliases: ["Training team", "Training & Onboarding"],
  },
  {
    pattern: /\boperations(?:\s+team)?\b/i,
    entityType: "team",
    canonicalName: "Operations",
    aliases: ["Operations team"],
  },
  {
    pattern: /\blegal(?:\s+team|\s+department)?\b/i,
    entityType: "team",
    canonicalName: "Legal",
    aliases: ["Legal team", "Legal department"],
  },
  {
    pattern: /\bhuman resources\b|\bhr(?:\s+team)?\b/i,
    entityType: "team",
    canonicalName: "Human Resources",
    aliases: ["HR", "HR team"],
  },
  {
    pattern: /\bengineering(?:\s+team)?\b/i,
    entityType: "team",
    canonicalName: "Engineering",
    aliases: ["Engineering team"],
  },
  // Roles
  {
    pattern: /\bgrievance officer\b/i,
    entityType: "role",
    canonicalName: "Grievance Officer",
    aliases: [],
  },
  {
    pattern: /\bnodal officer\b/i,
    entityType: "role",
    canonicalName: "Nodal Officer",
    aliases: ["alternate senior designated functionary"],
  },
  {
    pattern: /\bsupport agents?\b|\bcustomer support representative\b/i,
    entityType: "role",
    canonicalName: "Support Agent",
    aliases: ["Support Agents", "Customer Support Agents"],
  },
  // Processes
  {
    pattern:
      /\brefunds?\b|\breimburse(?:ment)?\b|\b(?:customer|free|product|item|merchandise|order|purchase|store)\s+returns?\b|\breturns?\s+(?:policy|window|period|eligibility|request|process|faq|sop)\b/i,
    entityType: "process",
    canonicalName: "Refund Processing",
    aliases: ["Refunds", "Returns", "Refund Eligibility"],
  },
  {
    pattern: /\border verification\b|\bverify(?:ing)? (?:the )?(?:order|receipt)\b/i,
    entityType: "process",
    canonicalName: "Receipt & Order Verification",
    aliases: ["Order Verification"],
  },
  {
    pattern: /\bescalat(?:e|ion)\b/i,
    entityType: "process",
    canonicalName: "Support Escalation",
    aliases: ["Escalation"],
  },
  {
    pattern: /\bonboarding\b/i,
    entityType: "process",
    canonicalName: "Employee Onboarding",
    aliases: ["Onboarding"],
  },
  {
    pattern: /\bbilling reconciliation\b/i,
    entityType: "process",
    canonicalName: "Billing Reconciliation",
    aliases: [],
  },
  // Products / Services / Commercial Entities
  {
    pattern: /\bdigital goods\b|\bdownloadable software\b|\bsoftware licenses?\b/i,
    entityType: "product_service",
    canonicalName: "Digital Goods",
    aliases: ["Downloadable Software", "Software License"],
  },
  {
    pattern: /\bhardware\b|\bopened electronics\b|\belectronics\b/i,
    entityType: "product_service",
    canonicalName: "Hardware Products",
    aliases: ["Hardware", "Opened Electronics"],
  },
  {
    pattern: /\be-commerce entit(?:y|ies)\b|\bmarketplace e-commerce entit(?:y|ies)\b/i,
    entityType: "organization",
    canonicalName: "E-Commerce Entity",
    aliases: ["Marketplace E-Commerce Entity", "Inventory E-Commerce Entity"],
  },
];

function cleanDocumentCanonicalTitle(filename: string): string {
  return filename
    .replace(/\.[^.]+$/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildRelationshipFingerprint(input: {
  organizationId: string;
  relationType: KnowledgeRelationType;
  sourceClaimId?: string | null;
  sourceDocumentId?: string | null;
  sourceEntityId?: string | null;
  targetClaimId?: string | null;
  targetDocumentId?: string | null;
  targetEntityId?: string | null;
  evidenceId?: string | null;
}): string {
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        organizationId: input.organizationId,
        relationType: input.relationType,
        sourceClaimId: input.sourceClaimId ?? null,
        sourceDocumentId: input.sourceDocumentId ?? null,
        sourceEntityId: input.sourceEntityId ?? null,
        targetClaimId: input.targetClaimId ?? null,
        targetDocumentId: input.targetDocumentId ?? null,
        targetEntityId: input.targetEntityId ?? null,
        evidenceId: input.evidenceId ?? null,
      }),
    )
    .digest("hex");
}

/**
 * Extracts strictly evidence-grounded organizational entities and typed relationships from a
 * verified claim and its source evidence row. Never emits entities without literal source backing.
 */
export function extractGroundedKnowledgeForClaim(input: {
  document: DocumentRow;
  claim: ClaimRow;
  evidence: ClaimEvidenceRow[];
}): ClaimKnowledgeExtractionOutput {
  const primaryEv = input.evidence[0];
  if (!primaryEv) {
    return { entities: [], relationships: [] };
  }

  const entitiesMap = new Map<string, ResolvedEntityDraft>();
  const relationships: GroundedEntityRelationshipDraft[] = [];

  const registerEntity = (draft: Omit<ResolvedEntityDraft, "normalizedName">): string => {
    const normalized = normalizeEntityName(draft.canonicalName);
    const key = entityLookupKey(draft.entityType, normalized);
    const existing = entitiesMap.get(key);
    if (existing) {
      const mergedAliases = new Set([...existing.aliases, ...draft.aliases]);
      existing.aliases = [...mergedAliases];
      return key;
    }
    entitiesMap.set(key, {
      ...draft,
      normalizedName: normalized,
    });
    return key;
  };

  // 1. Document and Policy entities derived directly from document metadata & claim provenance
  const docTitle = cleanDocumentCanonicalTitle(input.document.filename);
  const docEntityKey = registerEntity({
    entityType: "document",
    canonicalName: docTitle || input.document.filename,
    aliases: [input.document.filename],
    description: `Document version v${String(input.document.versionNumber)}`,
    sourceDocumentId: input.document.id,
  });

  const isPolicyInstrument =
    /policy|rules|act|guidelines|sop|faq|template/i.test(input.document.filename) ||
    input.claim.category === "policy" ||
    input.claim.category === "requirement";
  let policyEntityKey: string | null = null;
  if (isPolicyInstrument) {
    const policyName = docTitle.replace(/\bv\d+\b/gi, "").trim() || docTitle;
    policyEntityKey = registerEntity({
      entityType: "policy",
      canonicalName: policyName,
      aliases: [docTitle, input.document.filename].filter((a) => a !== policyName),
      description: `Policy/normative instrument referenced by "${input.document.filename}"`,
      sourceDocumentId: input.document.id,
    });
  }

  const baseProvenance = {
    documentId: input.document.id,
    documentVersionNumber: input.document.versionNumber,
    extractionRunId: input.claim.extractionRunId,
    sectionId: primaryEv.sectionId,
    pageNo: primaryEv.pageNo,
    verbatimQuote: primaryEv.verbatimQuote,
    charStart: primaryEv.charStart,
    charEnd: primaryEv.charEnd,
    anchor: primaryEv.anchor,
    validFrom: input.claim.validFrom,
  };

  // Structural & evidence provenance relationships (verified deterministically)
  relationships.push({
    relationType: "belongs_to_document",
    sourceKind: "claim",
    sourceClaimId: input.claim.id,
    targetKind: "document",
    targetDocumentId: input.document.id,
    status: "confirmed",
    confidence: 1,
    rationale: `Claim extracted cleanly from "${input.document.filename}" (v${String(input.document.versionNumber)}).`,
    ...baseProvenance,
  });

  relationships.push({
    relationType: "supported_by_evidence",
    sourceKind: "claim",
    sourceClaimId: input.claim.id,
    targetKind: "evidence",
    evidenceId: primaryEv.id,
    status: "confirmed",
    confidence: 1,
    rationale: "Verified verbatim quotation matched inside parsed document section.",
    ...baseProvenance,
  });

  if (policyEntityKey) {
    relationships.push({
      relationType: "governs",
      sourceKind: "entity",
      sourceEntityKey: policyEntityKey,
      targetKind: "entity",
      targetEntityKey: docEntityKey,
      status: "confirmed",
      confidence: 0.95,
      rationale: `Policy instrument "${docTitle}" documented in "${input.document.filename}".`,
      ...baseProvenance,
    });
  }

  // 2. Match grounded domain entities exclusively from verified claim & quotation text
  const combinedSourceText = [
    input.document.filename,
    input.claim.subject,
    input.claim.predicate,
    input.claim.claimStatement,
    input.claim.applicabilityScope ?? "",
    ...input.evidence.map((ev) => ev.verbatimQuote),
  ].join("\n");

  for (const rule of CANONICAL_ENTITY_RULES) {
    if (!rule.pattern.test(combinedSourceText)) {
      continue;
    }

    const key = registerEntity({
      entityType: rule.entityType,
      canonicalName: rule.canonicalName,
      aliases: rule.aliases,
      description: `Grounded reference matched in "${input.document.filename}"`,
      sourceDocumentId: input.document.id,
    });

    const relationType: KnowledgeRelationType =
      rule.entityType === "process"
        ? "affects_process"
        : rule.entityType === "team"
          ? "affects_team"
          : rule.entityType === "regulatory_authority"
            ? "enforced_by"
            : rule.entityType === "role"
              ? "owned_by"
              : "applies_to";

    // Explicitly evidenced matches in verbatim quote or subject start confirmed; filename-only context starts proposed
    const directlyInClaimOrQuote = rule.pattern.test(
      `${input.claim.subject} ${input.claim.claimStatement} ${primaryEv.verbatimQuote}`,
    );

    relationships.push({
      relationType,
      sourceKind: "claim",
      sourceClaimId: input.claim.id,
      targetKind: "entity",
      targetEntityKey: key,
      status: directlyInClaimOrQuote ? "confirmed" : "proposed",
      confidence: directlyInClaimOrQuote ? 0.92 : 0.72,
      rationale: directlyInClaimOrQuote
        ? `Entity "${rule.canonicalName}" explicitly referenced in claim/evidence quotation.`
        : `Entity "${rule.canonicalName}" linked via document section context "${input.document.filename}".`,
      ...baseProvenance,
    });

    if (policyEntityKey && (rule.entityType === "process" || rule.entityType === "team")) {
      relationships.push({
        relationType,
        sourceKind: "entity",
        sourceEntityKey: policyEntityKey,
        targetKind: "entity",
        targetEntityKey: key,
        status: directlyInClaimOrQuote ? "confirmed" : "proposed",
        confidence: directlyInClaimOrQuote ? 0.9 : 0.7,
        rationale: `Policy links to "${rule.canonicalName}" based on verified claim evidence.`,
        ...baseProvenance,
      });
    }
  }

  // Fallback team/process labels using existing rule-signals detector to guarantee alignment
  const groundedSignals = extractGroundedTeamsAndProcesses([combinedSourceText]);
  for (const teamLabel of groundedSignals.teams) {
    const key = registerEntity({
      entityType: "team",
      canonicalName: teamLabel,
      aliases: [],
      description: `Grounded team reference in "${input.document.filename}"`,
      sourceDocumentId: input.document.id,
    });
    if (!relationships.some((r) => r.sourceKind === "claim" && r.targetEntityKey === key)) {
      relationships.push({
        relationType: "affects_team",
        sourceKind: "claim",
        sourceClaimId: input.claim.id,
        targetKind: "entity",
        targetEntityKey: key,
        status: "proposed",
        confidence: 0.78,
        rationale: `Team "${teamLabel}" grounded in document/section text.`,
        ...baseProvenance,
      });
    }
  }

  for (const procLabel of groundedSignals.processes) {
    const key = registerEntity({
      entityType: "process",
      canonicalName: procLabel,
      aliases: [],
      description: `Grounded process reference in "${input.document.filename}"`,
      sourceDocumentId: input.document.id,
    });
    if (!relationships.some((r) => r.sourceKind === "claim" && r.targetEntityKey === key)) {
      relationships.push({
        relationType: "affects_process",
        sourceKind: "claim",
        sourceClaimId: input.claim.id,
        targetKind: "entity",
        targetEntityKey: key,
        status: "proposed",
        confidence: 0.78,
        rationale: `Process "${procLabel}" grounded in document/section text.`,
        ...baseProvenance,
      });
    }
  }

  return {
    entities: [...entitiesMap.values()],
    relationships,
  };
}
