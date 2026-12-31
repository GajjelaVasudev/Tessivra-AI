import crypto from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import type { ClaimDetailRecord } from "../db/extraction-repository.js";
import type { ClaimRow, DocumentRow } from "../db/schema.js";
import { PolicyChangeDetector } from "../impact/change-detector.js";
import { analyzeOrganizationalImpact } from "../impact/impact-analyzer.js";
import { detectActiveContradictions } from "../knowledge/contradiction-detector.js";
import {
  buildDeterministicMockEmbedding,
  computeEmbeddingContentHash,
  cosineSimilarity,
  KnowledgeEmbeddingService,
} from "../knowledge/embedding-service.js";
import {
  entityLookupKey,
  extractGroundedKnowledgeForClaim,
  normalizeEntityName,
} from "../knowledge/entity-extractor.js";
import {
  deriveClaimTemporalFields,
  doEffectiveWindowsOverlap,
  parseGroundedEffectiveDate,
} from "../knowledge/temporal.js";

function makeDoc(overrides: Partial<DocumentRow> = {}): DocumentRow {
  const id = overrides.id ?? crypto.randomUUID();
  const now = new Date();
  return {
    id,
    organizationId: "default",
    logicalDocumentId: null,
    versionNumber: 1,
    previousVersionId: null,
    filename: "Refund Policy v1.pdf",
    mimeType: "application/pdf",
    sizeBytes: 1024,
    storageKey: `${id}.pdf`,
    contentHash: crypto.createHash("sha256").update(id).digest("hex"),
    status: "parsed",
    parseGeneration: 1,
    activeParseAttemptId: crypto.randomUUID(),
    extractionGeneration: 1,
    activeExtractionRunId: crypto.randomUUID(),
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeClaimRecord(input: {
  id?: string;
  doc: DocumentRow;
  statement: string;
  subject?: string;
  predicate?: string;
  objectValue?: string;
  category?: ClaimRow["category"];
  conditions?: string[];
  applicabilityScope?: string | null;
  effectiveDate?: string | null;
  validFrom?: Date | null;
  validUntil?: Date | null;
  temporalStatus?: ClaimRow["temporalStatus"];
  reviewStatus?: ClaimRow["reviewStatus"];
  quote?: string;
  withEvidence?: boolean;
}): ClaimDetailRecord {
  const id = input.id ?? crypto.randomUUID();
  const sectionId = crypto.randomUUID();
  const now = new Date();
  const quote = input.quote ?? input.statement;
  const derived = deriveClaimTemporalFields({
    effectiveDate: input.effectiveDate ?? null,
    now,
  });

  const claim: ClaimRow = {
    id,
    documentId: input.doc.id,
    organizationId: input.doc.organizationId,
    parseAttemptId: input.doc.activeParseAttemptId ?? crypto.randomUUID(),
    extractionRunId: input.doc.activeExtractionRunId ?? crypto.randomUUID(),
    category: input.category ?? "requirement",
    claimStatement: input.statement,
    subject: input.subject ?? "Customers",
    predicate: input.predicate ?? "may request",
    objectValue: input.objectValue ?? input.statement,
    conditions: input.conditions ?? [],
    applicabilityScope: input.applicabilityScope ?? null,
    effectiveDate: input.effectiveDate ?? null,
    deadlineOrDuration: null,
    sourceSection: "1. Scope",
    sourcePage: 1,
    amendmentDetails: null,
    validationStatus: "accepted",
    validationIssues: [],
    confidence: 0.94,
    claimFingerprint: crypto.createHash("sha256").update(`${id}:${input.statement}`).digest("hex"),
    reviewStatus: input.reviewStatus ?? "proposed",
    reviewedBy: null,
    reviewedAt: null,
    isActive: true,
    validFrom: input.validFrom !== undefined ? input.validFrom : derived.validFrom,
    validUntil: input.validUntil !== undefined ? input.validUntil : derived.validUntil,
    observedAt: now,
    supersededAt: null,
    supersededByClaimId: null,
    temporalStatus: input.temporalStatus ?? derived.temporalStatus,
    embeddingContentHash: null,
    embeddingModel: null,
    embedding: null,
    searchTsv: "",
    createdAt: now,
    updatedAt: now,
  };

  const evidence =
    input.withEvidence === false
      ? []
      : [
          {
            evidence: {
              id: crypto.randomUUID(),
              documentId: input.doc.id,
              claimId: id,
              sectionId,
              verbatimQuote: quote,
              quoteHash: crypto.createHash("sha256").update(quote).digest("hex"),
              matchType: "exact",
              charStart: 0,
              charEnd: quote.length,
              pageNo: 1,
              anchor: {
                kind: "pdf_bbox" as const,
                pageNo: 1,
                bbox: { l: 40, t: 700, r: 500, b: 650, coordOrigin: "BOTTOMLEFT" },
                charspan: [0, quote.length] as [number, number],
                doclingItemRef: "#/texts/1",
                sectionPath: ["1. Scope"],
              },
              createdAt: now,
            },
            sectionHeading: "1. Scope",
            sectionPath: ["1. Scope"],
          },
        ];

  return {
    claim,
    documentFilename: input.doc.filename,
    evidence,
    decisions: [],
  };
}

describe("Sprint 1 — Organizational Knowledge Model, Embeddings, Version Comparison & Contradictions", () => {
  it("resolves canonical organizational entities without speculative creation and preserves full evidence provenance", () => {
    const doc = makeDoc({ filename: "Refund_Policy_v1.pdf", versionNumber: 1 });
    const withEvidence = makeClaimRecord({
      doc,
      subject: "Customer Support team",
      statement:
        "Customer Support agents shall verify the order receipt during refund processing within 7 days.",
      quote:
        "Customer Support agents shall verify the order receipt during refund processing within 7 days.",
    });

    const output = extractGroundedKnowledgeForClaim({
      document: doc,
      claim: withEvidence.claim,
      evidence: withEvidence.evidence.map((e) => e.evidence),
    });

    const teamEnt = output.entities.find((e) => e.entityType === "team");
    expect(teamEnt?.canonicalName).toBe("Customer Support");
    expect(teamEnt?.aliases).toContain("Support Team");
    expect(normalizeEntityName("Customer Support team!")).toBe("customer support team");
    expect(entityLookupKey("team", "customer support")).toBe("team:customer support");

    const processNames = output.entities
      .filter((e) => e.entityType === "process")
      .map((e) => e.canonicalName);
    expect(processNames).toContain("Refund Processing");
    expect(processNames).toContain("Receipt & Order Verification");

    // Relationships require non-empty verbatim source provenance
    expect(output.relationships.length).toBeGreaterThanOrEqual(4);
    expect(
      output.relationships.every((r) => r.verbatimQuote.length > 0 && r.documentId === doc.id),
    ).toBe(true);

    // Claims without verified evidence produce zero speculative entities or relationships
    const noEvidence = makeClaimRecord({
      doc,
      statement: "Engineering shall rotate credentials daily.",
      withEvidence: false,
    });
    const emptyOut = extractGroundedKnowledgeForClaim({
      document: doc,
      claim: noEvidence.claim,
      evidence: [],
    });
    expect(emptyOut.entities).toHaveLength(0);
    expect(emptyOut.relationships).toHaveLength(0);
  });

  it("enforces strict temporal date parsing without inventing dates from relative durations", () => {
    expect(parseGroundedEffectiveDate("2021-05-17")?.toISOString()).toBe(
      "2021-05-17T00:00:00.000Z",
    );
    expect(parseGroundedEffectiveDate("17th May, 2021")?.toISOString()).toBe(
      "2021-05-17T00:00:00.000Z",
    );
    expect(parseGroundedEffectiveDate("7 calendar days")).toBeNull();
    expect(parseGroundedEffectiveDate("Unknown")).toBeNull();

    const now = new Date("2026-01-01T00:00:00.000Z");
    expect(deriveClaimTemporalFields({ effectiveDate: "2027-01-01", now }).temporalStatus).toBe(
      "future",
    );
    expect(
      deriveClaimTemporalFields({ effectiveDate: "7 calendar days", now }).validFrom,
    ).toBeNull();
    expect(
      deriveClaimTemporalFields({
        effectiveDate: "2024-01-01",
        isSuperseded: true,
        now,
      }).temporalStatus,
    ).toBe("superseded");

    expect(
      doEffectiveWindowsOverlap(
        {
          validFrom: new Date("2023-01-01T00:00:00Z"),
          validUntil: new Date("2023-12-31T00:00:00Z"),
        },
        {
          validFrom: new Date("2024-01-01T00:00:00Z"),
          validUntil: null,
        },
      ),
    ).toBe(false);
  });

  it("produces semantic mock embeddings, preserves content hashes for idempotency, and calls live embedContent safely", async () => {
    const vRefund14 = buildDeterministicMockEmbedding("Refunds are accepted within 14 days", 1536);
    const vRefund7 = buildDeterministicMockEmbedding("Customer refund period is 7 days", 1536);
    const vExpense = buildDeterministicMockEmbedding(
      "Employees submit travel receipts within 30 days",
      1536,
    );

    expect(vRefund14).toHaveLength(1536);
    expect(cosineSimilarity(vRefund14, vRefund7)).toBeGreaterThan(
      cosineSimilarity(vRefund14, vExpense),
    );

    const hashA = computeEmbeddingContentHash({
      claimId: "1",
      category: "requirement",
      subject: "Customers",
      predicate: "may request",
      objectValue: "refunds within 14 days",
      claimStatement: "Refunds are accepted within 14 days.",
      conditions: [],
    });
    const hashB = computeEmbeddingContentHash({
      claimId: "2",
      category: "requirement",
      subject: "  customers ",
      predicate: "may request",
      objectValue: "refunds   within 14 days",
      claimStatement: "Refunds are accepted within 14 days.",
      conditions: [],
    });
    expect(hashA).toBe(hashB);

    let sdkCalls = 0;
    const liveService = new KnowledgeEmbeddingService({
      mode: "live",
      apiKey: "fake-live-key-for-unit-test",
      embeddingModel: "gemini-embedding-001",
      dimensions: 64,
      timeoutMs: 5000,
      sdkClientFactory: () => ({
        models: {
          embedContent: ({ contents }) => {
            sdkCalls += 1;
            const arr = Array.isArray(contents) ? contents : [contents];
            return Promise.resolve({
              embeddings: arr.map(() => ({ values: Array.from({ length: 64 }, () => 0.125) })),
            });
          },
        },
      }),
    });

    const out = await liveService.embedTexts(["Refunds accepted within 14 days."]);
    expect(sdkCalls).toBe(1);
    expect(out[0]).toHaveLength(64);
  });

  it("detects added, modified, removed, and unchanged claims in version comparison cleanly", async () => {
    const v1Doc = makeDoc({ filename: "Refund_Policy_v1.txt", versionNumber: 1 });
    const v2Doc = makeDoc({
      filename: "Refund_Policy_v2.txt",
      versionNumber: 2,
      previousVersionId: v1Doc.id,
    });

    const v1Window = makeClaimRecord({
      doc: v1Doc,
      statement: "Refunds are accepted within 7 days.",
      objectValue: "7 days",
    });
    const v1Receipt = makeClaimRecord({
      doc: v1Doc,
      statement: "Original receipt is required for all refunds.",
      subject: "Customer Support",
      predicate: "requires",
      objectValue: "original receipt",
    });
    const v1Restocking = makeClaimRecord({
      doc: v1Doc,
      statement: "A 10% restocking fee applies to hardware returns.",
      subject: "Hardware Products",
      predicate: "incurs",
      objectValue: "10% restocking fee",
    });

    const v2Window = makeClaimRecord({
      doc: v2Doc,
      statement: "Refunds are accepted within 14 days.",
      objectValue: "14 days",
    });
    const v2Receipt = makeClaimRecord({
      doc: v2Doc,
      statement: "Original receipt is required for all refunds.",
      subject: "Customer Support",
      predicate: "requires",
      objectValue: "original receipt",
    });
    const v2Portal = makeClaimRecord({
      doc: v2Doc,
      statement: "Self-service returns portal must issue confirmation email immediately.",
      subject: "Returns Portal",
      predicate: "shall issue",
      objectValue: "confirmation email",
    });

    const detector = new PolicyChangeDetector({
      mode: "mock",
      apiKey: "",
      modelName: "gemini-3.5-flash-lite",
      timeoutMs: 5000,
      maxOutputTokens: 2048,
    });

    const result = await detector.detectChanges({
      previousClaims: [v1Window, v1Receipt, v1Restocking],
      newClaims: [v2Window, v2Receipt, v2Portal],
    });

    expect(result.unchangedCount).toBe(1);
    expect(
      result.changes.some(
        (c) =>
          c.changeType === "modified" && c.previousValue === "7 days" && c.newValue === "14 days",
      ),
    ).toBe(true);
    expect(
      result.changes.some(
        (c) => c.changeType === "removed" && c.previousClaimId === v1Restocking.claim.id,
      ),
    ).toBe(true);
    expect(
      result.changes.some((c) => c.changeType === "added" && c.newClaimId === v2Portal.claim.id),
    ).toBe(true);

    // Connect changed rule to affected documents (Refund SOP, Customer FAQ, Support Template vs unrelated Travel Policy)
    const sopDoc = makeDoc({ filename: "Refund SOP.docx" });
    const faqDoc = makeDoc({ filename: "Customer FAQ.txt" });
    const tplDoc = makeDoc({ filename: "Customer Support Template.txt" });
    const travelDoc = makeDoc({ filename: "Travel Expense Policy.pdf" });

    const findings = analyzeOrganizationalImpact({
      changes: result.changes,
      candidateDocuments: [
        {
          document: sopDoc,
          claims: [
            makeClaimRecord({
              doc: sopDoc,
              statement: "Customer Support agents approve refunds only within 7 days of delivery.",
              subject: "Customer Support",
              objectValue: "7 days",
            }),
          ],
        },
        {
          document: faqDoc,
          claims: [
            makeClaimRecord({
              doc: faqDoc,
              statement: "Customers can return items for a full refund within 7 days.",
              subject: "Customers",
              objectValue: "7 days",
            }),
          ],
        },
        {
          document: tplDoc,
          claims: [
            makeClaimRecord({
              doc: tplDoc,
              statement: "Support reply template states our standard 7 days refund window.",
              subject: "Support Team",
              objectValue: "7 days",
            }),
          ],
        },
        {
          document: travelDoc,
          claims: [
            makeClaimRecord({
              doc: travelDoc,
              statement: "Employees must submit travel expense receipts within 7 days of trip end.",
              subject: "Employees",
              objectValue: "7 days",
            }),
          ],
        },
      ],
    });

    const confirmedDocs = findings
      .filter((f) => f.impactClassification === "confirmed_outdated")
      .map((f) => f.affectedDocumentId);
    expect(confirmedDocs).toContain(sopDoc.id);
    expect(confirmedDocs).toContain(faqDoc.id);
    expect(confirmedDocs).toContain(tplDoc.id);
    expect(confirmedDocs).not.toContain(travelDoc.id);
  });

  it("detects genuine active contradictions while preventing false positives across disjoint jurisdictions, scopes, exceptions, and effective dates", () => {
    const policyV2 = makeDoc({ filename: "Refund Policy v2.pdf", versionNumber: 2 });
    const sopDoc = makeDoc({ filename: "Refund SOP.docx" });
    const euDoc = makeDoc({ filename: "EU GDPR Refunds.pdf" });
    const calDoc = makeDoc({ filename: "California CCPA Refunds.pdf" });
    const futureDoc = makeDoc({ filename: "2027 Refund Schedule.pdf" });
    const oldEndedDoc = makeDoc({ filename: "2023 Refund Schedule.pdf" });
    const exceptionDoc = makeDoc({ filename: "Digital Refunds Exception.pdf" });

    const cNew14 = makeClaimRecord({
      doc: policyV2,
      statement: "Refunds are accepted within 14 days.",
      objectValue: "14 days",
    });
    const cSop7 = makeClaimRecord({
      doc: sopDoc,
      statement: "Customer Support only accepts refunds within 7 days.",
      objectValue: "7 days",
    });

    // Disjoint jurisdictions: EU vs California must NOT be flagged as contradicting
    const cEu = makeClaimRecord({
      doc: euDoc,
      statement: "In the European Union under GDPR, refunds are accepted within 14 days.",
      objectValue: "14 days",
    });
    const cCal = makeClaimRecord({
      doc: calDoc,
      statement: "In California under CCPA, refunds are accepted within 30 days.",
      objectValue: "30 days",
    });

    // Disjoint effective date windows: 2023 window vs 2027 window must NOT conflict
    const cOldWindow = makeClaimRecord({
      doc: oldEndedDoc,
      statement: "Refunds are accepted within 7 days.",
      objectValue: "7 days",
      validFrom: new Date("2023-01-01T00:00:00Z"),
      validUntil: new Date("2023-12-31T23:59:59Z"),
    });
    const cFutureWindow = makeClaimRecord({
      doc: futureDoc,
      statement: "Refunds are accepted within 21 days.",
      objectValue: "21 days",
      validFrom: new Date("2027-01-01T00:00:00Z"),
      validUntil: null,
    });

    // Condition exception vs general rule
    const cException = makeClaimRecord({
      doc: exceptionDoc,
      category: "condition_exception",
      statement: "Except for downloaded digital goods, refunds are eligible within 5 days.",
      objectValue: "5 days",
    });

    const conflicts = detectActiveContradictions({
      claims: [cNew14, cSop7],
    });
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.conflictField).toBe("duration");
    expect(conflicts[0]?.rationale).toContain("7 days");
    expect(conflicts[0]?.rationale).toContain("14 days");

    expect(detectActiveContradictions({ claims: [cEu, cCal] })).toHaveLength(0);
    expect(detectActiveContradictions({ claims: [cOldWindow, cFutureWindow] })).toHaveLength(0);
    expect(detectActiveContradictions({ claims: [cNew14, cException] })).toHaveLength(0);
  });

  it("validates /api/knowledge endpoints with Zod strictly", async () => {
    let lastRelationshipFilter: Record<string, unknown> | undefined;
    const mockKnowledgeService = {
      listEntities: () => Promise.resolve({ items: [], total: 0 }),
      getEntityById: () => Promise.reject(new Error("not found")),
      listRelationships: (filter?: Record<string, unknown>) => {
        lastRelationshipFilter = filter;
        return Promise.resolve({ items: [], total: 0 });
      },
      reviewRelationship: () => Promise.reject(new Error("not found")),
      searchKnowledge: () =>
        Promise.resolve({ items: [], total: 0, limit: 20, offset: 0, mode: "hybrid" as const }),
      syncEmbeddings: () => Promise.resolve({ generated: 0, skippedUnchanged: 0 }),
      scanContradictions: () => Promise.resolve({ detected: 0, inserted: 0 }),
    };

    const app = createApp({
      env: { CORS_ORIGIN: "http://localhost:5173" },
      checkDatabase: () =>
        Promise.resolve({
          connected: true,
          latencyMs: 2,
          pgvector: { installed: true, version: "0.8.0" },
        }),
      authResolver: () =>
        Promise.resolve({
          userId: "user-kb-test",
          userEmail: "kb@tessivra.local",
          userName: "KB Tester",
          organizationId: "default",
          organizationName: "Test Org",
          organizationSlug: "test-org",
          role: "owner",
          reviewerIdentity: "KB Tester <kb@tessivra.local>",
        }),
      knowledgeService: mockKnowledgeService as never,
    });

    const badSearch = await request(app).get("/api/knowledge/search?mode=invalid_mode");
    expect(badSearch.status).toBe(400);

    const badUuid = await request(app).get("/api/knowledge/entities/not-a-uuid");
    expect(badUuid.status).toBe(400);

    const badAnalysisId = await request(app).get(
      "/api/knowledge/contradictions?analysisId=not-a-uuid",
    );
    expect(badAnalysisId.status).toBe(400);

    const analysisUuid = crypto.randomUUID();
    const goodContradictions = await request(app).get(
      `/api/knowledge/contradictions?analysisId=${analysisUuid}`,
    );
    expect(goodContradictions.status).toBe(200);
    expect(lastRelationshipFilter?.analysisId).toBe(analysisUuid);
    expect(lastRelationshipFilter?.relationType).toBe("contradicts_claim");

    const goodSearch = await request(app).get("/api/knowledge/search?q=refund&mode=hybrid");
    expect(goodSearch.status).toBe(200);
    expect((goodSearch.body as { mode: string }).mode).toBe("hybrid");
  });
});
