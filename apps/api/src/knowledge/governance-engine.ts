import crypto from "node:crypto";
import type {
  GovernanceFindingType,
  ImpactFindingRow,
  KnowledgeEntityRow,
  KnowledgeRelationshipRow,
} from "../db/schema.js";

export interface DetectedGovernanceFinding {
  findingType: GovernanceFindingType;
  entityId: string | null;
  documentId: string | null;
  relationshipId: string | null;
  explanation: string;
  evidenceSnapshot: Record<string, unknown>;
  confidence: number;
  severity: "critical" | "high" | "medium" | "low";
  suggestedRemediation: string;
  findingFingerprint: string;
}

function buildGovernanceFingerprint(input: {
  organizationId: string;
  findingType: GovernanceFindingType;
  entityId?: string | null;
  documentId?: string | null;
  relationshipId?: string | null;
}): string {
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        organizationId: input.organizationId,
        findingType: input.findingType,
        entityId: input.entityId ?? null,
        documentId: input.documentId ?? null,
        relationshipId: input.relationshipId ?? null,
      }),
    )
    .digest("hex");
}

/**
 * Deterministic evidence-based governance gap detector.
 * Uses cautious language ("not established from available evidence") rather than declaring
 * missing documentation as a confirmed organizational failure.
 */
export function detectGovernanceFindings(input: {
  organizationId: string;
  entities: KnowledgeEntityRow[];
  relationships: KnowledgeRelationshipRow[];
  impactFindings?: ImpactFindingRow[];
  supersededDocumentIds?: Set<string>;
}): DetectedGovernanceFinding[] {
  const entities = input.entities.filter(
    (e) =>
      e.organizationId === input.organizationId &&
      e.verificationStatus !== "rejected" &&
      e.verificationStatus !== "superseded",
  );
  const rels = input.relationships.filter(
    (r) =>
      r.organizationId === input.organizationId &&
      r.status !== "rejected" &&
      r.status !== "superseded",
  );
  const entityById = new Map(entities.map((e) => [e.id, e]));

  const ownersByEntity = new Map<string, Set<string>>();
  const docLinksByEntity = new Set<string>();
  const activeLinksByEntity = new Map<string, number>();

  for (const r of rels) {
    if (r.sourceEntityId) {
      activeLinksByEntity.set(
        r.sourceEntityId,
        (activeLinksByEntity.get(r.sourceEntityId) ?? 0) + 1,
      );
    }
    if (r.targetEntityId) {
      activeLinksByEntity.set(
        r.targetEntityId,
        (activeLinksByEntity.get(r.targetEntityId) ?? 0) + 1,
      );
    }

    if (r.relationType === "owned_by" && r.sourceEntityId && r.targetEntityId) {
      const set = ownersByEntity.get(r.sourceEntityId) ?? new Set<string>();
      set.add(r.targetEntityId);
      ownersByEntity.set(r.sourceEntityId, set);
    } else if (r.relationType === "owns" && r.sourceEntityId && r.targetEntityId) {
      const set = ownersByEntity.get(r.targetEntityId) ?? new Set<string>();
      set.add(r.sourceEntityId);
      ownersByEntity.set(r.targetEntityId, set);
    }

    if (
      (r.relationType === "describes_process" || r.relationType === "belongs_to_document") &&
      (r.sourceDocumentId || r.documentId || r.targetDocumentId)
    ) {
      if (r.targetEntityId) docLinksByEntity.add(r.targetEntityId);
      if (r.sourceEntityId) docLinksByEntity.add(r.sourceEntityId);
    }
  }

  const out: DetectedGovernanceFinding[] = [];
  const seen = new Set<string>();

  const push = (item: Omit<DetectedGovernanceFinding, "findingFingerprint">) => {
    const fp = buildGovernanceFingerprint({
      organizationId: input.organizationId,
      findingType: item.findingType,
      entityId: item.entityId,
      documentId: item.documentId,
      relationshipId: item.relationshipId,
    });
    if (seen.has(fp)) return;
    seen.add(fp);
    out.push({ ...item, findingFingerprint: fp });
  };

  for (const ent of entities) {
    const owners = ownersByEntity.get(ent.id) ?? new Set<string>();

    if (ent.entityType === "policy" && owners.size === 0) {
      push({
        findingType: "policy_without_owner",
        entityId: ent.id,
        documentId: ent.sourceDocumentId ?? null,
        relationshipId: null,
        explanation: `Policy "${ent.canonicalName}": ownership not established from available evidence.`,
        evidenceSnapshot: { entityType: ent.entityType, canonicalName: ent.canonicalName },
        confidence: 0.78,
        severity: "medium",
        suggestedRemediation: `Verify and record an explicit owner (person, role, or team) for "${ent.canonicalName}".`,
      });
    }

    if (ent.entityType === "process" && owners.size === 0) {
      push({
        findingType: "process_without_owner",
        entityId: ent.id,
        documentId: ent.sourceDocumentId ?? null,
        relationshipId: null,
        explanation: `Process "${ent.canonicalName}": ownership not established from available evidence.`,
        evidenceSnapshot: { entityType: ent.entityType, canonicalName: ent.canonicalName },
        confidence: 0.75,
        severity: "medium",
        suggestedRemediation: `Assign and verify the owning team or role for process "${ent.canonicalName}".`,
      });
    }

    if (ent.entityType === "workflow" && !docLinksByEntity.has(ent.id) && !ent.sourceDocumentId) {
      push({
        findingType: "workflow_missing_documentation",
        entityId: ent.id,
        documentId: null,
        relationshipId: null,
        explanation: `Workflow "${ent.canonicalName}": linked SOP or procedural documentation not established from available evidence.`,
        evidenceSnapshot: { entityType: ent.entityType, canonicalName: ent.canonicalName },
        confidence: 0.72,
        severity: "medium",
        suggestedRemediation: `Link or ingest documentation describing workflow "${ent.canonicalName}".`,
      });
    }

    if (ent.entityType === "system_application" && (activeLinksByEntity.get(ent.id) ?? 0) === 0) {
      push({
        findingType: "system_undocumented_dependency",
        entityId: ent.id,
        documentId: ent.sourceDocumentId ?? null,
        relationshipId: null,
        explanation: `System/Application "${ent.canonicalName}": dependent processes or workflows not established from available evidence.`,
        evidenceSnapshot: { entityType: ent.entityType, canonicalName: ent.canonicalName },
        confidence: 0.7,
        severity: "low",
        suggestedRemediation: `Document which workflows or processes depend on "${ent.canonicalName}".`,
      });
    }

    if (owners.size > 1) {
      const ownerNames = [...owners].map((id) => entityById.get(id)?.canonicalName ?? id);
      push({
        findingType: "conflicting_ownership",
        entityId: ent.id,
        documentId: ent.sourceDocumentId ?? null,
        relationshipId: null,
        explanation: `Entity "${ent.canonicalName}" has multiple distinct active ownership records (${ownerNames.join(", ")}).`,
        evidenceSnapshot: { owners: ownerNames, entityType: ent.entityType },
        confidence: 0.85,
        severity: "high",
        suggestedRemediation: `Reconcile ownership records for "${ent.canonicalName}" so authoritative responsibility is unambiguous.`,
      });
    }
  }

  for (const r of rels) {
    if (r.status === "proposed" && r.sourceEntityId && r.targetEntityId) {
      const srcName = entityById.get(r.sourceEntityId)?.canonicalName ?? r.sourceEntityId;
      const tgtName = entityById.get(r.targetEntityId)?.canonicalName ?? r.targetEntityId;
      push({
        findingType: "unverified_relationship",
        entityId: r.sourceEntityId,
        documentId: r.documentId ?? r.sourceDocumentId ?? null,
        relationshipId: r.id,
        explanation: `Unverified relationship (${r.relationType}): "${srcName}" → "${tgtName}" awaits human confirmation.`,
        evidenceSnapshot: {
          relationType: r.relationType,
          sourceName: srcName,
          targetName: tgtName,
          verbatimQuote: r.verbatimQuote ?? null,
        },
        confidence: r.confidence ?? 0.6,
        severity: "low",
        suggestedRemediation: `Review the supporting quote and approve or reject the relationship between "${srcName}" and "${tgtName}".`,
      });
    }

    if (
      input.supersededDocumentIds &&
      r.targetDocumentId &&
      input.supersededDocumentIds.has(r.targetDocumentId) &&
      r.sourceDocumentId &&
      !input.supersededDocumentIds.has(r.sourceDocumentId)
    ) {
      push({
        findingType: "document_referencing_superseded_policy",
        entityId: r.sourceEntityId ?? null,
        documentId: r.sourceDocumentId,
        relationshipId: r.id,
        explanation: `Active document relationship references a superseded policy document; verify alignment with the latest revision.`,
        evidenceSnapshot: {
          sourceDocumentId: r.sourceDocumentId,
          targetDocumentId: r.targetDocumentId,
          relationType: r.relationType,
        },
        confidence: 0.82,
        severity: "high",
        suggestedRemediation: `Update the active document to reference the latest policy version.`,
      });
    }
  }

  for (const finding of input.impactFindings ?? []) {
    if (
      finding.organizationId === input.organizationId &&
      finding.impactClassification === "confirmed_outdated" &&
      finding.reviewStatus !== "rejected"
    ) {
      for (const procEntityId of finding.matchedEntityIds) {
        const ent = entityById.get(procEntityId);
        if (ent && (ent.entityType === "process" || ent.entityType === "workflow")) {
          push({
            findingType: "process_depending_on_outdated_rule",
            entityId: ent.id,
            documentId: finding.affectedDocumentId,
            relationshipId: null,
            explanation: `${ent.entityType === "workflow" ? "Workflow" : "Process"} "${ent.canonicalName}" is linked to an outdated rule flagged in impact analysis.`,
            evidenceSnapshot: {
              impactFindingId: finding.id,
              reason: finding.reason,
              affectedDocumentId: finding.affectedDocumentId,
            },
            confidence: finding.confidence ?? 0.85,
            severity: "high",
            suggestedRemediation: `Review and update "${ent.canonicalName}" documentation to reflect the revised policy rule.`,
          });
        }
      }
    }
  }

  return out;
}
