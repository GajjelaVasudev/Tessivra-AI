import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ClaimDetailRecord } from "../db/extraction-repository.js";
import type { DocumentRow } from "../db/schema.js";
import { PolicyChangeDetector } from "../impact/change-detector.js";
import { analyzeOrganizationalImpact } from "../impact/impact-analyzer.js";
import { detectActiveContradictions } from "../knowledge/contradiction-detector.js";

function makeDoc(id: string, filename: string, versionNumber = 1): DocumentRow {
  return {
    id,
    organizationId: "org-test",
    filename,
    mimeType: filename.endsWith(".md")
      ? "text/markdown"
      : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    sizeBytes: 512,
    storageKey: `${id}.bin`,
    contentHash: crypto.createHash("sha256").update(`${id}:${filename}`).digest("hex"),
    status: "parsed",
    parseGeneration: 1,
    activeParseAttemptId: null,
    extractionGeneration: 1,
    activeExtractionRunId: crypto.randomUUID(),
    logicalDocumentId: crypto.randomUUID(),
    versionNumber,
    previousVersionId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function makeClaim(input: {
  docId: string;
  filename: string;
  heading: string;
  statement: string;
  quote: string;
  objectValue: string;
}): ClaimDetailRecord {
  const claimId = crypto.randomUUID();
  const sectionId = crypto.randomUUID();
  return {
    documentFilename: input.filename,
    decisions: [],
    claim: {
      id: claimId,
      organizationId: "org-test",
      documentId: input.docId,
      parseAttemptId: crypto.randomUUID(),
      extractionRunId: crypto.randomUUID(),
      category: "deadline",
      claimStatement: input.statement,
      subject: "Customers",
      predicate: "may request refund within",
      objectValue: input.objectValue,
      conditions: [],
      applicabilityScope: null,
      effectiveDate: null,
      deadlineOrDuration: input.objectValue,
      sourceSection: input.heading,
      sourcePage: 1,
      amendmentDetails: null,
      confidence: 0.95,
      claimFingerprint: crypto.createHash("sha256").update(claimId).digest("hex"),
      validationStatus: "accepted",
      validationIssues: [],
      reviewStatus: "proposed",
      reviewedBy: null,
      reviewedAt: null,
      isActive: true,
      validFrom: null,
      validUntil: null,
      observedAt: new Date(),
      supersededAt: null,
      supersededByClaimId: null,
      temporalStatus: "current",
      embeddingContentHash: null,
      embeddingModel: null,
      embedding: null,
      searchTsv: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    evidence: [
      {
        evidence: {
          id: crypto.randomUUID(),
          documentId: input.docId,
          claimId,
          sectionId,
          verbatimQuote: input.quote,
          quoteHash: crypto.createHash("sha256").update(input.quote).digest("hex"),
          matchType: "exact",
          charStart: 0,
          charEnd: input.quote.length,
          pageNo: 1,
          anchor: {
            kind: "structured_node",
            sectionPath: [input.heading],
            itemType: "text_section",
            doclingItemRef: null,
          },
          createdAt: new Date(),
        },
        sectionHeading: input.heading,
        sectionPath: [input.heading],
      },
    ],
  };
}

describe("Cross-Source Change Intelligence (GitHub <-> Google Drive)", () => {
  it("detects stale Google Drive FAQ/SOP when a GitHub policy README updates 7d -> 14d", async () => {
    const detector = new PolicyChangeDetector({
      mode: "mock",
      apiKey: "",
      modelName: "gemini-3.5-flash-lite",
      timeoutMs: 5000,
      maxOutputTokens: 1024,
    });

    const ghPrevId = crypto.randomUUID();
    const ghNewId = crypto.randomUUID();
    const driveFaqId = crypto.randomUUID();

    const prevClaims = [
      makeClaim({
        docId: ghPrevId,
        filename: "policies-README.md.md",
        heading: "Refund Policy",
        statement: "Customers may request a refund within 7 calendar days of purchase.",
        quote: "Customers may request a refund within 7 calendar days of purchase.",
        objectValue: "7 calendar days",
      }),
    ];
    const newClaims = [
      makeClaim({
        docId: ghNewId,
        filename: "policies-README.md.md",
        heading: "Refund Policy",
        statement: "Customers may request a refund within 14 calendar days of purchase.",
        quote: "Customers may request a refund within 14 calendar days of purchase.",
        objectValue: "14 calendar days",
      }),
    ];

    const detected = await detector.detectChanges({ previousClaims: prevClaims, newClaims });
    expect(detected.changes).toHaveLength(1);

    const driveFaqDoc = makeDoc(driveFaqId, "Refund FAQ.docx", 1);
    const findings = analyzeOrganizationalImpact({
      changes: detected.changes,
      candidateDocuments: [
        {
          document: driveFaqDoc,
          claims: [
            makeClaim({
              docId: driveFaqId,
              filename: "Refund FAQ.docx",
              heading: "Refund Window FAQ",
              statement: "Customers may request a refund within 7 calendar days of purchase.",
              quote: "Customers may request a refund within 7 calendar days of purchase.",
              objectValue: "7 calendar days",
            }),
          ],
          sourceProvenance: {
            sourceKind: "google_drive",
            connectorType: "google_drive",
            connectionName: "Corporate Policy Drive",
            externalResourceId: "gdrive-faq-1",
            externalResourceType: "google_doc",
            canonicalUri: "https://docs.google.com/document/d/gdrive-faq-1",
            commitSha: null,
            syncState: "active",
            statusClassification: null,
          },
        },
      ],
      previousClaims: prevClaims,
      newClaims,
    });

    expect(findings).toHaveLength(1);
    expect(findings[0]?.impactClassification).toBe("confirmed_outdated");
    expect(findings[0]?.affectedDocumentId).toBe(driveFaqId);
  });

  it("detects stale GitHub runbook when Drive policy updates AND never marks unmerged PRs or deleted sources as confirmed_outdated", async () => {
    const detector = new PolicyChangeDetector({
      mode: "mock",
      apiKey: "",
      modelName: "gemini-3.5-flash-lite",
      timeoutMs: 5000,
      maxOutputTokens: 1024,
    });

    const drivePrevId = crypto.randomUUID();
    const driveNewId = crypto.randomUUID();
    const ghRunbookId = crypto.randomUUID();
    const ghDraftPrId = crypto.randomUUID();
    const ghDeletedId = crypto.randomUUID();

    const prevClaims = [
      makeClaim({
        docId: drivePrevId,
        filename: "Refund Policy.docx",
        heading: "Refund Window",
        statement: "Customers may request a refund within 7 calendar days of purchase.",
        quote: "Customers may request a refund within 7 calendar days of purchase.",
        objectValue: "7 calendar days",
      }),
    ];
    const newClaims = [
      makeClaim({
        docId: driveNewId,
        filename: "Refund Policy.docx",
        heading: "Refund Window",
        statement: "Customers may request a refund within 14 calendar days of purchase.",
        quote: "Customers may request a refund within 14 calendar days of purchase.",
        objectValue: "14 calendar days",
      }),
    ];

    const detected = await detector.detectChanges({ previousClaims: prevClaims, newClaims });

    const runbookClaim = makeClaim({
      docId: ghRunbookId,
      filename: "support-runbook.md",
      heading: "Refund Check",
      statement: "Verify refund eligibility within 7 calendar days of purchase.",
      quote: "Verify refund eligibility within 7 calendar days of purchase.",
      objectValue: "7 calendar days",
    });
    const draftPrClaim = makeClaim({
      docId: ghDraftPrId,
      filename: "policies-pr-42.md",
      heading: "PR #42",
      statement: "Customers may request a refund within 7 calendar days of purchase.",
      quote: "Customers may request a refund within 7 calendar days of purchase.",
      objectValue: "7 calendar days",
    });
    const deletedClaim = makeClaim({
      docId: ghDeletedId,
      filename: "old-sop.md",
      heading: "Old SOP",
      statement: "Customers may request a refund within 7 calendar days of purchase.",
      quote: "Customers may request a refund within 7 calendar days of purchase.",
      objectValue: "7 calendar days",
    });

    const findings = analyzeOrganizationalImpact({
      changes: detected.changes,
      candidateDocuments: [
        {
          document: makeDoc(ghRunbookId, "support-runbook.md"),
          claims: [runbookClaim],
          sourceProvenance: {
            sourceKind: "github",
            connectorType: "github",
            connectionName: "GitHub (acme-org)",
            externalResourceId: "github://acme-org/ops/runbook.md",
            externalResourceType: "repository_doc",
            canonicalUri: "https://github.com/acme-org/ops/blob/main/runbook.md",
            commitSha: "abc123",
            syncState: "active",
            statusClassification: "implemented_source",
          },
        },
        {
          document: makeDoc(ghDraftPrId, "policies-pr-42.md"),
          claims: [draftPrClaim],
          sourceProvenance: {
            sourceKind: "github",
            connectorType: "github",
            connectionName: "GitHub (acme-org)",
            externalResourceId: "github://acme-org/policies/pull/42",
            externalResourceType: "pull_request",
            canonicalUri: "https://github.com/acme-org/policies/pull/42",
            commitSha: "head42",
            syncState: "active",
            statusClassification: "proposed_change",
          },
        },
        {
          document: makeDoc(ghDeletedId, "old-sop.md"),
          claims: [deletedClaim],
          sourceProvenance: {
            sourceKind: "github",
            connectorType: "github",
            connectionName: "GitHub (acme-org)",
            externalResourceId: "github://acme-org/ops/old-sop.md",
            externalResourceType: "repository_doc",
            canonicalUri: null,
            commitSha: null,
            syncState: "deleted",
            statusClassification: "implemented_source",
          },
        },
      ],
      previousClaims: prevClaims,
      newClaims,
    });

    const runbookFinding = findings.find((f) => f.affectedDocumentId === ghRunbookId);
    expect(runbookFinding?.impactClassification).toBe("confirmed_outdated");

    const prFinding = findings.find((f) => f.affectedDocumentId === ghDraftPrId);
    expect(prFinding?.impactClassification).toBe("potentially_affected");
    expect(prFinding?.relationshipType).toBe("uncertain");
    expect(prFinding?.reason).toMatch(/Unmerged PR/i);

    expect(findings.find((f) => f.affectedDocumentId === ghDeletedId)).toBeUndefined();

    const newClaim0 = newClaims[0];
    if (!newClaim0) throw new Error("Expected newClaim0");

    // Unmerged PR proposal must NOT trigger an active contradiction against the 14-day policy
    const contradictions = detectActiveContradictions({
      claims: [
        { ...newClaim0, documentVersionNumber: 2, sourceClassification: "implemented_source" },
        { ...runbookClaim, documentVersionNumber: 1, sourceClassification: "implemented_source" },
        { ...draftPrClaim, documentVersionNumber: 1, sourceClassification: "proposed_change" },
        { ...deletedClaim, documentVersionNumber: 1, sourceSyncState: "deleted" },
      ],
    });
    expect(contradictions).toHaveLength(1);
    expect(contradictions[0]?.targetClaimId === draftPrClaim.claim.id).toBe(false);
  });
});
