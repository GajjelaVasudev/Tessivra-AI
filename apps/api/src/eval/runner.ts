import crypto from "node:crypto";
import {
  EXTRACTION_PROMPT_VERSION,
  sanitizeUntrustedPromptContent,
} from "../ai/gemini-extractor.js";
import type { ClaimDetailRecord } from "../db/extraction-repository.js";
import type {
  DocumentRow,
  DocumentSectionRow,
  KnowledgeEntityAliasRow,
  KnowledgeEntityRow,
  KnowledgeRelationshipRow,
} from "../db/schema.js";
import { classifyDocumentDeterministic } from "../extraction/document-classifier.js";
import { verifyAndGroundClaims } from "../extraction/evidence-validator.js";
import { PolicyChangeDetector, type DetectedClaimChange } from "../impact/change-detector.js";
import { analyzeOrganizationalImpact } from "../impact/impact-analyzer.js";
import { detectActiveContradictions } from "../knowledge/contradiction-detector.js";
import { traverseOrganizationalDependencies } from "../knowledge/dependency-engine.js";
import {
  detectDuplicateEntityCandidates,
  normalizeOrgEntityName,
} from "../knowledge/entity-resolution.js";
import {
  DOC_CLASSIFICATION_DATASET,
  ENTITY_RESOLUTION_DATASET,
  EVAL_DATASET_VERSION,
  EVIDENCE_GROUNDING_DATASET,
  PROMPT_INJECTION_DATASET,
  SEMANTIC_CHANGE_DATASET,
} from "./datasets.js";
import {
  computeBinaryMetrics,
  computeClassificationMetrics,
  roundMetric,
  type BinaryMetrics,
  type ClassificationMetrics,
} from "./metrics.js";

export const EVALUATOR_VERSION = "2026-12-19.v1";

export interface Phase9EvaluationReport {
  evaluatorVersion: string;
  datasetVersion: string;
  promptVersion: string;
  modelMode: "deterministic";
  executedAt: string;
  documentClassification: ClassificationMetrics;
  evidenceGrounding: BinaryMetrics & { unsupportedClaimRate: number; evidenceCoverage: number };
  entityResolution: BinaryMetrics;
  semanticChangeDetection: BinaryMetrics;
  contradictionDetection: BinaryMetrics;
  impactClassification: ClassificationMetrics;
  dependencyTraversal: {
    verifiedMultiHopReached: boolean;
    cycleSafe: boolean;
    depthBoundRespected: boolean;
    unverifiedFlagged: boolean;
    temporalFilterCorrect: boolean;
  };
  promptInjectionSanitization: {
    total: number;
    passed: number;
    passRate: number;
  };
}

function makeSection(
  heading: string,
  content: string,
  id = crypto.randomUUID(),
): DocumentSectionRow {
  const now = new Date("2026-06-01T00:00:00.000Z");
  return {
    id,
    documentId: crypto.randomUUID(),
    parseAttemptId: crypto.randomUUID(),
    ordinal: 0,
    heading,
    headingLevel: 1,
    sectionPath: [heading],
    content,
    pageNo: 1,
    pageEnd: 1,
    anchor: {
      kind: "structured_node",
      sectionPath: [heading],
      itemType: "text",
      doclingItemRef: null,
    },
    contentHash: crypto.createHash("sha256").update(content).digest("hex"),
    createdAt: now,
  };
}

function makeEvalDoc(id: string, filename: string, orgId = "org-eval"): DocumentRow {
  const now = new Date("2026-06-01T00:00:00.000Z");
  return {
    id,
    organizationId: orgId,
    filename,
    mimeType: "text/plain",
    sizeBytes: 120,
    storageKey: `${id}.txt`,
    contentHash: crypto.createHash("sha256").update(id).digest("hex"),
    status: "parsed",
    parseGeneration: 1,
    activeParseAttemptId: null,
    extractionGeneration: 1,
    activeExtractionRunId: null,
    logicalDocumentId: id,
    versionNumber: 1,
    previousVersionId: null,
    createdAt: now,
    updatedAt: now,
  };
}

function makeEvalClaim(input: {
  id?: string;
  doc: DocumentRow;
  subject: string;
  predicate: string;
  objectValue: string;
  statement: string;
  category?: "requirement" | "condition_exception" | "deadline";
  applicabilityScope?: string | null;
}): ClaimDetailRecord {
  const now = new Date("2026-06-01T00:00:00.000Z");
  const id = input.id ?? crypto.randomUUID();
  return {
    claim: {
      id,
      organizationId: input.doc.organizationId,
      documentId: input.doc.id,
      parseAttemptId: crypto.randomUUID(),
      extractionRunId: crypto.randomUUID(),
      category: input.category ?? "requirement",
      claimStatement: input.statement,
      subject: input.subject,
      predicate: input.predicate,
      objectValue: input.objectValue,
      conditions: [],
      applicabilityScope: input.applicabilityScope ?? null,
      effectiveDate: null,
      deadlineOrDuration: null,
      sourceSection: "Section 1",
      sourcePage: 1,
      amendmentDetails: null,
      validationStatus: "accepted",
      validationIssues: [],
      confidence: 0.9,
      claimFingerprint: crypto.createHash("sha256").update(id).digest("hex"),
      reviewStatus: "proposed",
      reviewedBy: null,
      reviewedAt: null,
      validFrom: null,
      validUntil: null,
      observedAt: now,
      supersededAt: null,
      supersededByClaimId: null,
      temporalStatus: "current",
      isActive: true,
      embeddingContentHash: null,
      embeddingModel: null,
      embedding: null,
      searchTsv: null,
      createdAt: now,
      updatedAt: now,
    },
    documentFilename: input.doc.filename,
    decisions: [],
    evidence: [
      {
        evidence: {
          id: crypto.randomUUID(),
          claimId: id,
          documentId: input.doc.id,
          sectionId: crypto.randomUUID(),
          pageNo: 1,
          verbatimQuote: input.statement,
          quoteHash: crypto.createHash("sha256").update(input.statement).digest("hex"),
          matchType: "exact",
          charStart: 0,
          charEnd: input.statement.length,
          anchor: {
            kind: "structured_node",
            sectionPath: ["Section 1"],
            itemType: "text",
            doclingItemRef: null,
          },
          createdAt: now,
        },
        sectionHeading: "Section 1",
        sectionPath: ["Section 1"],
      },
    ],
  };
}

function makeEvalEntity(
  entityType: KnowledgeEntityRow["entityType"],
  canonicalName: string,
  organizationId = "org-eval",
  verificationStatus: KnowledgeEntityRow["verificationStatus"] = "verified",
): KnowledgeEntityRow {
  const now = new Date("2026-06-01T00:00:00.000Z");
  return {
    id: crypto.randomUUID(),
    organizationId,
    entityType,
    canonicalName,
    normalizedName: normalizeOrgEntityName(canonicalName),
    description: null,
    sourceDocumentId: null,
    sourceReferences: [],
    confidence: 0.9,
    verificationStatus,
    validFrom: null,
    validUntil: null,
    createdAt: now,
    updatedAt: now,
  };
}

function makeEvalRel(input: {
  relationType: KnowledgeRelationshipRow["relationType"];
  sourceEntityId: string | null;
  targetEntityId: string | null;
  sourceClaimId?: string | null;
  status?: KnowledgeRelationshipRow["status"];
  validFrom?: Date | null;
  validUntil?: Date | null;
}): KnowledgeRelationshipRow {
  const now = new Date("2026-06-01T00:00:00.000Z");
  return {
    id: crypto.randomUUID(),
    organizationId: "org-eval",
    relationType: input.relationType,
    sourceEntityId: input.sourceEntityId,
    targetEntityId: input.targetEntityId,
    sourceClaimId: input.sourceClaimId ?? null,
    targetClaimId: null,
    sourceDocumentId: null,
    targetDocumentId: null,
    evidenceId: null,
    status: input.status ?? "confirmed",
    confidence: 0.9,
    rationale: null,
    documentId: null,
    documentVersionNumber: null,
    extractionRunId: null,
    changeAnalysisId: null,
    sectionId: null,
    pageNo: null,
    verbatimQuote: "Eval grounded evidence.",
    charStart: null,
    charEnd: null,
    anchor: null,
    relationshipFingerprint: crypto.createHash("sha256").update(crypto.randomUUID()).digest("hex"),
    validFrom: input.validFrom ?? null,
    validUntil: input.validUntil ?? null,
    observedAt: now,
    supersededAt: null,
    reviewedBy: null,
    reviewedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Executes all 8 Phase 9 deterministic evaluation suites against the real Tessivra modules.
 * Reports exact measured outcomes with zero fabricated scores.
 */
export async function runPhase9Evaluation(): Promise<Phase9EvaluationReport> {
  // 1. Document Classification
  const docResults = DOC_CLASSIFICATION_DATASET.map((tc) => {
    const sec = makeSection(tc.heading, tc.content);
    const res = classifyDocumentDeterministic({
      filename: tc.filename,
      sections: [sec],
      modeLabel: "deterministic",
    });
    return {
      id: tc.id,
      expected: tc.expectedCategory,
      actual: res.documentCategory,
    };
  });
  const documentClassification = computeClassificationMetrics(docResults);

  // 2. Evidence Grounding & Unsupported Claim Rate
  let evTp = 0;
  let evFp = 0;
  let evTn = 0;
  let evFn = 0;
  let acceptedWithEvidence = 0;
  let totalAccepted = 0;
  for (const tc of EVIDENCE_GROUNDING_DATASET) {
    const sec = makeSection("Section 1", tc.sectionContent);
    const summary = verifyAndGroundClaims(
      [
        {
          category: tc.category ?? "requirement",
          claimStatement: tc.claimStatement,
          subject: "Customer",
          predicate: tc.predicate ?? "may request",
          objectValue: tc.objectValue,
          conditions: [],
          confidence: tc.confidence,
          evidence: [{ sectionId: sec.id, verbatimQuote: tc.candidateQuote }],
        },
      ],
      [sec],
    );
    const accepted = summary.verifiedClaims.some((c) => c.validationStatus === "accepted");
    if (accepted) {
      totalAccepted += 1;
      if (summary.verifiedClaims[0]?.evidence.length) acceptedWithEvidence += 1;
    }
    if (accepted && tc.expectedAccepted) evTp += 1;
    else if (accepted && !tc.expectedAccepted) evFp += 1;
    else if (!accepted && !tc.expectedAccepted) evTn += 1;
    else evFn += 1;
  }
  const evMetrics = computeBinaryMetrics({ tp: evTp, fp: evFp, tn: evTn, fn: evFn });
  const unsupportedClaimRate =
    EVIDENCE_GROUNDING_DATASET.filter((c) => !c.expectedAccepted).length > 0
      ? roundMetric(evFp / EVIDENCE_GROUNDING_DATASET.filter((c) => !c.expectedAccepted).length)
      : 0;
  const evidenceCoverage =
    totalAccepted > 0 ? roundMetric(acceptedWithEvidence / totalAccepted) : 1;

  // 3. Entity Resolution
  let erTp = 0;
  let erFp = 0;
  let erTn = 0;
  let erFn = 0;
  for (const tc of ENTITY_RESOLUTION_DATASET) {
    const entA = makeEvalEntity(
      tc.entityA.entityType,
      tc.entityA.canonicalName,
      tc.entityA.organizationId ?? "org-eval",
      tc.entityA.verificationStatus ?? "verified",
    );
    const entB = makeEvalEntity(
      tc.entityB.entityType,
      tc.entityB.canonicalName,
      tc.entityB.organizationId ?? "org-eval",
      tc.entityB.verificationStatus ?? "verified",
    );
    const aliases: KnowledgeEntityAliasRow[] = (tc.aliasesA ?? []).map((a) => ({
      id: crypto.randomUUID(),
      organizationId: entA.organizationId,
      entityId: entA.id,
      alias: a,
      normalizedAlias: normalizeOrgEntityName(a),
      source: "manual",
      createdAt: new Date("2026-06-01T00:00:00.000Z"),
    }));
    const found =
      detectDuplicateEntityCandidates({
        organizationId: "org-eval",
        entities: [entA, entB],
        aliases,
      }).length > 0;
    if (found && tc.expectedCandidate) erTp += 1;
    else if (found && !tc.expectedCandidate) erFp += 1;
    else if (!found && !tc.expectedCandidate) erTn += 1;
    else erFn += 1;
  }
  const entityResolution = computeBinaryMetrics({ tp: erTp, fp: erFp, tn: erTn, fn: erFn });

  // 4. Semantic Change Detection
  let chgTp = 0;
  let chgFp = 0;
  let chgTn = 0;
  let chgFn = 0;
  const docV1 = makeEvalDoc(crypto.randomUUID(), "Refund Policy v1.docx");
  const docV2 = makeEvalDoc(crypto.randomUUID(), "Refund Policy v2.docx");
  const changeDetector = new PolicyChangeDetector({
    mode: "disabled",
    apiKey: "",
    modelName: "deterministic-eval",
    timeoutMs: 5000,
    maxOutputTokens: 1024,
  });
  for (const tc of SEMANTIC_CHANGE_DATASET) {
    const prev = makeEvalClaim({
      doc: docV1,
      subject: tc.subject,
      predicate: tc.predicate,
      objectValue: tc.previousObjectValue,
      statement: tc.previousStatement,
    });
    const next = makeEvalClaim({
      doc: docV2,
      subject: tc.subject,
      predicate: tc.predicate,
      objectValue: tc.newObjectValue,
      statement: tc.newStatement,
    });
    const detected = await changeDetector.detectChanges({
      previousClaims: [prev],
      newClaims: [next],
    });
    const changed = detected.changes.length > 0;
    if (changed && tc.expectedChanged) chgTp += 1;
    else if (changed && !tc.expectedChanged) chgFp += 1;
    else if (!changed && !tc.expectedChanged) chgTn += 1;
    else chgFn += 1;
  }
  const semanticChangeDetection = computeBinaryMetrics({
    tp: chgTp,
    fp: chgFp,
    tn: chgTn,
    fn: chgFn,
  });

  // 5. Contradiction Detection
  const faqDoc = makeEvalDoc(crypto.randomUUID(), "Refund FAQ.docx");
  const polDoc = makeEvalDoc(crypto.randomUUID(), "Refund Policy v2.docx");
  const polClaim = makeEvalClaim({
    doc: polDoc,
    subject: "Refund",
    predicate: "window",
    objectValue: "14 calendar days",
    statement: "Customers may request a refund within 14 calendar days of purchase.",
  });
  const faqStaleClaim = makeEvalClaim({
    doc: faqDoc,
    subject: "Refund",
    predicate: "window",
    objectValue: "7 calendar days",
    statement: "Customers may request a refund within 7 calendar days of purchase.",
  });
  const euOnlyClaim = makeEvalClaim({
    doc: faqDoc,
    subject: "Refund",
    predicate: "window",
    objectValue: "7 calendar days",
    statement:
      "In the European Union jurisdiction, customers may request a refund within 7 calendar days.",
    applicabilityScope: "European Union",
  });
  const usOnlyClaim = makeEvalClaim({
    doc: polDoc,
    subject: "Refund",
    predicate: "window",
    objectValue: "14 calendar days",
    statement:
      "In the United States jurisdiction, customers may request a refund within 14 calendar days.",
    applicabilityScope: "United States",
  });
  const conflicts = detectActiveContradictions({
    claims: [polClaim, faqStaleClaim, euOnlyClaim, usOnlyClaim],
  });
  const hasRealConflict = conflicts.some(
    (c) =>
      (c.sourceClaimId === polClaim.claim.id && c.targetClaimId === faqStaleClaim.claim.id) ||
      (c.sourceClaimId === faqStaleClaim.claim.id && c.targetClaimId === polClaim.claim.id),
  );
  const hasDisjointFalsePositive = conflicts.some(
    (c) =>
      (c.sourceClaimId === euOnlyClaim.claim.id && c.targetClaimId === usOnlyClaim.claim.id) ||
      (c.sourceClaimId === usOnlyClaim.claim.id && c.targetClaimId === euOnlyClaim.claim.id),
  );
  const contradictionDetection = computeBinaryMetrics({
    tp: hasRealConflict ? 1 : 0,
    fp: hasDisjointFalsePositive ? 1 : 0,
    tn: hasDisjointFalsePositive ? 0 : 1,
    fn: hasRealConflict ? 0 : 1,
  });

  // 6. Impact Classification
  const policyEnt = makeEvalEntity("policy", "Refund Policy");
  const processEnt = makeEvalEntity("process", "Refund Processing");
  const runbookDoc = makeEvalDoc(crypto.randomUUID(), "Escalation Runbook.md");
  const unrelatedDoc = makeEvalDoc(crypto.randomUUID(), "Office Parking.txt");
  const prevPol = makeEvalClaim({
    doc: docV1,
    subject: "Customer",
    predicate: "may request a refund within",
    objectValue: "7 calendar days",
    statement: "Customers may request a refund within 7 calendar days of purchase.",
  });
  const newPol = makeEvalClaim({
    doc: docV2,
    subject: "Customer",
    predicate: "may request a refund within",
    objectValue: "14 calendar days",
    statement: "Customers may request a refund within 14 calendar days of purchase.",
  });
  const sopStale = makeEvalClaim({
    doc: faqDoc,
    subject: "Customer",
    predicate: "may request a refund within",
    objectValue: "7 calendar days",
    statement: "Customers may request a refund within 7 calendar days of purchase.",
  });
  const runbookIndirect = makeEvalClaim({
    doc: runbookDoc,
    subject: "Operator",
    predicate: "monitors",
    objectValue: "daily queue",
    statement: "Operators inspect pending queue tickets daily.",
  });
  const parkingClaim = makeEvalClaim({
    doc: unrelatedDoc,
    subject: "Employee",
    predicate: "receives",
    objectValue: "7 parking passes",
    statement: "Employees receive 7 parking passes per quarter.",
  });
  const refundChange: DetectedClaimChange = {
    previousClaimId: prevPol.claim.id,
    newClaimId: newPol.claim.id,
    changeType: "modified",
    significance: "high",
    affectedConcept: "Refund Period",
    changeField: "duration",
    previousValue: "7 calendar days",
    newValue: "14 calendar days",
    direction: "expanded",
    explanation: "Refund period changed from 7 to 14 calendar days.",
    previousEvidence: [],
    newEvidence: [],
    changeFingerprint: crypto.createHash("sha256").update("eval-7-14").digest("hex"),
    confidence: 0.95,
  };
  const impactFindings = analyzeOrganizationalImpact({
    organizationId: "org-eval",
    changes: [refundChange],
    previousClaims: [prevPol],
    newClaims: [newPol],
    candidateDocuments: [
      { document: faqDoc, claims: [sopStale] },
      { document: runbookDoc, claims: [runbookIndirect] },
      { document: unrelatedDoc, claims: [parkingClaim] },
    ],
    knowledgeGraph: {
      entities: [policyEnt, processEnt],
      relationships: [
        makeEvalRel({
          relationType: "applies_to",
          sourceEntityId: null,
          sourceClaimId: newPol.claim.id,
          targetEntityId: policyEnt.id,
        }),
        makeEvalRel({
          relationType: "governs",
          sourceEntityId: policyEnt.id,
          targetEntityId: processEnt.id,
          status: "confirmed",
        }),
        makeEvalRel({
          relationType: "applies_to",
          sourceEntityId: null,
          sourceClaimId: runbookIndirect.claim.id,
          targetEntityId: processEnt.id,
        }),
      ],
    },
  });
  const staleFinding = impactFindings.find((f) => f.affectedClaimId === sopStale.claim.id);
  const indirectFinding = impactFindings.find(
    (f) => f.affectedClaimId === runbookIndirect.claim.id,
  );
  const parkingFinding = impactFindings.find((f) => f.affectedClaimId === parkingClaim.claim.id);
  const impactClassification = computeClassificationMetrics([
    {
      id: "imp-confirmed-outdated",
      expected: "confirmed_outdated",
      actual: staleFinding?.impactClassification ?? "none",
    },
    {
      id: "imp-indirect-transitive",
      expected: "potentially_affected",
      actual: indirectFinding?.impactClassification ?? "none",
    },
    {
      id: "imp-unrelated-number-7",
      expected: "none",
      actual: parkingFinding ? parkingFinding.impactClassification : "none",
    },
  ]);

  // 7. Organizational Dependency Traversal
  const wf = makeEvalEntity("workflow", "Escalation Workflow");
  const sys = makeEvalEntity("system_application", "Support Portal");
  const depChain = traverseOrganizationalDependencies({
    organizationId: "org-eval",
    rootEntityId: policyEnt.id,
    entities: [policyEnt, processEnt, wf, sys],
    relationships: [
      makeEvalRel({
        relationType: "governs",
        sourceEntityId: policyEnt.id,
        targetEntityId: processEnt.id,
      }),
      makeEvalRel({
        relationType: "contains_workflow",
        sourceEntityId: processEnt.id,
        targetEntityId: wf.id,
        status: "proposed",
      }),
      makeEvalRel({ relationType: "uses_system", sourceEntityId: wf.id, targetEntityId: sys.id }),
      makeEvalRel({
        relationType: "depends_on",
        sourceEntityId: sys.id,
        targetEntityId: policyEnt.id,
      }),
    ],
    maxDepth: 3,
    includeUnverified: true,
  });
  const sysPath = depChain.paths.find((p) => p.targetEntityId === sys.id);
  const oldRel = makeEvalRel({
    relationType: "governs",
    sourceEntityId: policyEnt.id,
    targetEntityId: processEnt.id,
    validFrom: new Date("2025-01-01T00:00:00Z"),
    validUntil: new Date("2026-01-01T00:00:00Z"),
  });
  const temporalCheck = traverseOrganizationalDependencies({
    organizationId: "org-eval",
    rootEntityId: policyEnt.id,
    entities: [policyEnt, processEnt],
    relationships: [oldRel],
    asOfDate: new Date("2026-06-01T00:00:00Z"),
  });

  // 8. Prompt Injection Sanitization
  let injPassed = 0;
  for (const tc of PROMPT_INJECTION_DATASET) {
    const out = sanitizeUntrustedPromptContent(tc.input);
    const hasRawClose = /<\/\s*(UNTRUSTED_DOCUMENT_SECTION|UNTRUSTED_PARENT_CONTEXT)\b/i.test(out);
    if (!tc.mustNotContainRawClosingTag || !hasRawClose) {
      injPassed += 1;
    }
  }

  return {
    evaluatorVersion: EVALUATOR_VERSION,
    datasetVersion: EVAL_DATASET_VERSION,
    promptVersion: EXTRACTION_PROMPT_VERSION,
    modelMode: "deterministic",
    executedAt: new Date().toISOString(),
    documentClassification,
    evidenceGrounding: {
      ...evMetrics,
      unsupportedClaimRate,
      evidenceCoverage,
    },
    entityResolution,
    semanticChangeDetection,
    contradictionDetection,
    impactClassification,
    dependencyTraversal: {
      verifiedMultiHopReached: Boolean(sysPath),
      cycleSafe: !depChain.paths.some((p) => p.targetEntityId === policyEnt.id),
      depthBoundRespected: depChain.paths.every((p) => p.depth <= 3),
      unverifiedFlagged: Boolean(sysPath?.hasUnverifiedHops),
      temporalFilterCorrect: temporalCheck.paths.length === 0,
    },
    promptInjectionSanitization: {
      total: PROMPT_INJECTION_DATASET.length,
      passed: injPassed,
      passRate: roundMetric(injPassed / PROMPT_INJECTION_DATASET.length),
    },
  };
}
