import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ClaimDetailRecord } from "../db/extraction-repository.js";
import type { ClaimCategory, DocumentRow } from "../db/schema.js";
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
  category?: ClaimCategory;
  subject?: string;
  predicate?: string;
  deadlineOrDuration?: string | null;
  conditions?: string[];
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
      category: input.category ?? "deadline",
      claimStatement: input.statement,
      subject: input.subject ?? "Customers",
      predicate: input.predicate ?? "may request refund within",
      objectValue: input.objectValue,
      conditions: input.conditions ?? [],
      applicabilityScope: null,
      effectiveDate: null,
      deadlineOrDuration:
        input.deadlineOrDuration !== undefined ? input.deadlineOrDuration : input.objectValue,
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

  it("evaluates GitHub docs/commits/merged-PRs alongside the full Drive Refund Policy/SOP/FAQ dataset without false positives on unrelated procedural claims", async () => {
    const detector = new PolicyChangeDetector({
      mode: "mock",
      apiKey: "",
      modelName: "gemini-3.5-flash-lite",
      timeoutMs: 5000,
      maxOutputTokens: 1024,
    });

    const ghPolicyV1Id = crypto.randomUUID();
    const ghPolicyV2Id = crypto.randomUUID();
    const driveSopId = crypto.randomUUID();
    const driveFaqId = crypto.randomUUID();
    const ghMergedPrId = crypto.randomUUID();
    const ghCommitId = crypto.randomUUID();
    const ghUnrelatedDocId = crypto.randomUUID();

    const prevClaims = [
      makeClaim({
        docId: ghPolicyV1Id,
        filename: "Tessivra-AI-docs-refund-policy.md",
        heading: "Customer Refund Policy (POL-REF-001)",
        statement: "Customers may request a refund within 7 calendar days of purchase.",
        quote: "Customers may request a refund within 7 calendar days of purchase.",
        objectValue: "7 calendar days",
      }),
    ];
    const newClaims = [
      makeClaim({
        docId: ghPolicyV2Id,
        filename: "Tessivra-AI-docs-refund-policy.md",
        heading: "Customer Refund Policy (POL-REF-001)",
        statement: "Customers may request a refund within 14 calendar days of purchase.",
        quote: "Customers may request a refund within 14 calendar days of purchase.",
        objectValue: "14 calendar days",
      }),
    ];

    const detected = await detector.detectChanges({ previousClaims: prevClaims, newClaims });
    expect(detected.changes).toHaveLength(1);

    const sopStaleRule = makeClaim({
      docId: driveSopId,
      filename: "Support SOP.docx",
      heading: "Eligibility Verification",
      category: "procedure",
      subject: "Support agents",
      predicate: "check whether purchase falls within",
      statement:
        "Use the purchase date to determine whether the request was submitted within 7 calendar days of purchase.",
      quote:
        "Use the purchase date to determine whether the request was submitted within 7 calendar days of purchase.",
      objectValue: "7 calendar days of purchase",
    });
    const sopPolicyDep = makeClaim({
      docId: driveSopId,
      filename: "Support SOP.docx",
      heading: "Policy Sync",
      category: "requirement",
      subject: "This procedure",
      predicate: "must be reviewed when",
      statement: "This procedure must be reviewed if Customer Refund Policy (POL-REF-001) changes.",
      quote: "This procedure must be reviewed if Customer Refund Policy (POL-REF-001) changes.",
      objectValue: "Customer Refund Policy (POL-REF-001) changes",
      deadlineOrDuration: null,
    });
    const sopIdentityCheck = makeClaim({
      docId: driveSopId,
      filename: "Support SOP.docx",
      heading: "Intake Verification",
      category: "procedure",
      subject: "Support agents",
      predicate: "confirm identity and record case details",
      statement:
        "Support agents must confirm the customer's identity and collect the order reference and purchase date when recording the request.",
      quote:
        "Support agents must confirm the customer's identity and collect the order reference and purchase date when recording the request.",
      objectValue: "customer identity and order reference",
      deadlineOrDuration: null,
    });

    const faqStaleRule = makeClaim({
      docId: driveFaqId,
      filename: "Refund FAQ.docx",
      heading: "Refund Window",
      statement: "Customers may request a refund within 7 calendar days of their purchase date.",
      quote: "Customers may request a refund within 7 calendar days of their purchase date.",
      objectValue: "7 calendar days of purchase date",
    });
    const faqExceptionRule = makeClaim({
      docId: driveFaqId,
      filename: "Refund FAQ.docx",
      heading: "Exceptions",
      category: "condition_exception",
      subject: "Customers outside the refund window",
      predicate: "require approval for refund exceptions",
      statement:
        "Customers outside the refund window may still contact Support, but any exception requires review and approval from a Customer Operations manager.",
      quote:
        "Customers outside the refund window may still contact Support, but any exception requires review and approval from a Customer Operations manager.",
      objectValue: "Customer Operations manager approval",
      deadlineOrDuration: null,
      conditions: ["outside the refund window"],
    });

    const mergedPrRule = makeClaim({
      docId: ghMergedPrId,
      filename: "Tessivra-AI-pr-12-refund-sync.md",
      heading: "PR #12",
      statement: "Merged runbook enforces a 7 calendar days refund window check in checkout.",
      quote: "Merged runbook enforces a 7 calendar days refund window check in checkout.",
      objectValue: "7 calendar days",
    });
    const commitNote = makeClaim({
      docId: ghCommitId,
      filename: "Tessivra-AI-commit-abc1234-refund-logging.md",
      heading: "Commit abc1234",
      category: "procedure",
      subject: "Audit logs",
      predicate: "record refund case outcome",
      statement: "Refund audit logger records every processed refund outcome.",
      quote: "Refund audit logger records every processed refund outcome.",
      objectValue: "processed refund outcome",
      deadlineOrDuration: null,
    });
    const unrelatedDocClaim = makeClaim({
      docId: ghUnrelatedDocId,
      filename: "Tessivra-AI-docs-architecture-database-design.md",
      heading: "PostgreSQL Single Source of Truth",
      category: "requirement",
      subject: "Backend services",
      predicate: "store operational state in",
      statement: "PostgreSQL is the single source of truth for all relational records.",
      quote: "PostgreSQL is the single source of truth for all relational records.",
      objectValue: "PostgreSQL",
      deadlineOrDuration: null,
    });

    const findings = analyzeOrganizationalImpact({
      changes: detected.changes,
      candidateDocuments: [
        {
          document: makeDoc(driveSopId, "Support SOP.docx"),
          claims: [sopStaleRule, sopPolicyDep, sopIdentityCheck],
          sourceProvenance: {
            sourceKind: "google_drive",
            connectorType: "google_drive",
            connectionName: "Corporate Policy Drive",
            externalResourceId: "gdrive-sop-1",
            externalResourceType: "docx",
            canonicalUri: "https://docs.google.com/document/d/gdrive-sop-1",
            commitSha: null,
            syncState: "active",
            statusClassification: null,
          },
        },
        {
          document: makeDoc(driveFaqId, "Refund FAQ.docx"),
          claims: [faqStaleRule, faqExceptionRule],
          sourceProvenance: {
            sourceKind: "google_drive",
            connectorType: "google_drive",
            connectionName: "Corporate Policy Drive",
            externalResourceId: "gdrive-faq-1",
            externalResourceType: "docx",
            canonicalUri: "https://docs.google.com/document/d/gdrive-faq-1",
            commitSha: null,
            syncState: "active",
            statusClassification: null,
          },
        },
        {
          document: makeDoc(ghMergedPrId, "Tessivra-AI-pr-12-refund-sync.md"),
          claims: [mergedPrRule],
          sourceProvenance: {
            sourceKind: "github",
            connectorType: "github",
            connectionName: "GitHub (GajjelaVasudev)",
            externalResourceId: "github://GajjelaVasudev/Tessivra-AI/pull/12",
            externalResourceType: "pull_request",
            canonicalUri: "https://github.com/GajjelaVasudev/Tessivra-AI/pull/12",
            commitSha: "merge12sha",
            syncState: "active",
            statusClassification: "merged_change",
          },
        },
        {
          document: makeDoc(ghCommitId, "Tessivra-AI-commit-abc1234-refund-logging.md"),
          claims: [commitNote],
          sourceProvenance: {
            sourceKind: "github",
            connectorType: "github",
            connectionName: "GitHub (GajjelaVasudev)",
            externalResourceId: "github://GajjelaVasudev/Tessivra-AI/commit/abc1234",
            externalResourceType: "commit",
            canonicalUri: "https://github.com/GajjelaVasudev/Tessivra-AI/commit/abc1234",
            commitSha: "abc1234",
            syncState: "active",
            statusClassification: "committed_change",
          },
        },
        {
          document: makeDoc(ghUnrelatedDocId, "Tessivra-AI-docs-architecture-database-design.md"),
          claims: [unrelatedDocClaim],
          sourceProvenance: {
            sourceKind: "github",
            connectorType: "github",
            connectionName: "GitHub (GajjelaVasudev)",
            externalResourceId:
              "github://GajjelaVasudev/Tessivra-AI/docs/architecture/database-design.md",
            externalResourceType: "repository_doc",
            canonicalUri:
              "https://github.com/GajjelaVasudev/Tessivra-AI/blob/main/docs/architecture/database-design.md",
            commitSha: "sha-db",
            syncState: "active",
            statusClassification: "implemented_source",
          },
        },
      ],
      previousClaims: prevClaims,
      newClaims,
    });

    const sopStaleFinding = findings.find((f) => f.affectedClaimId === sopStaleRule.claim.id);
    expect(sopStaleFinding?.impactClassification).toBe("confirmed_outdated");

    const faqStaleFinding = findings.find((f) => f.affectedClaimId === faqStaleRule.claim.id);
    expect(faqStaleFinding?.impactClassification).toBe("confirmed_outdated");

    const sopDepFinding = findings.find((f) => f.affectedClaimId === sopPolicyDep.claim.id);
    expect(sopDepFinding?.impactClassification).toBe("potentially_affected");

    // Merged GitHub PR referencing 7 calendar days is treated as implemented source (confirmed_outdated)
    const mergedPrFinding = findings.find((f) => f.affectedClaimId === mergedPrRule.claim.id);
    expect(mergedPrFinding?.impactClassification).toBe("confirmed_outdated");

    // Generic Drive verification and GitHub commit logging are NOT marked confirmed_outdated
    const sopIdentityFinding = findings.find(
      (f) => f.affectedClaimId === sopIdentityCheck.claim.id,
    );
    if (sopIdentityFinding) {
      expect(sopIdentityFinding.impactClassification).toBe("related_unaffected");
    }
    const commitFinding = findings.find((f) => f.affectedClaimId === commitNote.claim.id);
    if (commitFinding) {
      expect(commitFinding.impactClassification).not.toBe("confirmed_outdated");
    }

    // Unrelated GitHub architecture doc produces no impact finding
    expect(findings.find((f) => f.affectedDocumentId === ghUnrelatedDocId)).toBeUndefined();
  });

  it("prevents reported GitHub issues (reported_requirement) from triggering confirmed_outdated or active contradictions", async () => {
    const detector = new PolicyChangeDetector({
      mode: "mock",
      apiKey: "",
      modelName: "gemini-3.5-flash-lite",
      timeoutMs: 5000,
      maxOutputTokens: 1024,
    });

    const drivePrevId = crypto.randomUUID();
    const driveNewId = crypto.randomUUID();
    const ghIssueId = crypto.randomUUID();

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
    const issueClaim = makeClaim({
      docId: ghIssueId,
      filename: "Tessivra-AI-issue-9-refund-bug.md",
      heading: "Issue #9",
      statement: "Customers report refund request failed within 7 calendar days of purchase.",
      quote: "Customers report refund request failed within 7 calendar days of purchase.",
      objectValue: "7 calendar days",
    });

    const findings = analyzeOrganizationalImpact({
      changes: detected.changes,
      candidateDocuments: [
        {
          document: makeDoc(ghIssueId, "Tessivra-AI-issue-9-refund-bug.md"),
          claims: [issueClaim],
          sourceProvenance: {
            sourceKind: "github",
            connectorType: "github",
            connectionName: "GitHub (GajjelaVasudev)",
            externalResourceId: "github://GajjelaVasudev/Tessivra-AI/issues/9",
            externalResourceType: "issue",
            canonicalUri: "https://github.com/GajjelaVasudev/Tessivra-AI/issues/9",
            commitSha: null,
            syncState: "active",
            statusClassification: "reported_requirement",
          },
        },
      ],
      previousClaims: prevClaims,
      newClaims,
    });

    const issueFinding = findings.find((f) => f.affectedDocumentId === ghIssueId);
    expect(issueFinding?.impactClassification).toBe("potentially_affected");
    expect(issueFinding?.relationshipType).toBe("uncertain");
    expect(issueFinding?.reason).toMatch(/GitHub issue/i);

    const newClaim0 = newClaims[0];
    if (!newClaim0) throw new Error("Expected newClaim0");
    const contradictions = detectActiveContradictions({
      claims: [
        { ...newClaim0, documentVersionNumber: 2, sourceClassification: "implemented_source" },
        { ...issueClaim, documentVersionNumber: 1, sourceClassification: "reported_requirement" },
      ],
    });
    expect(contradictions).toHaveLength(0);
  });

  it("enforces contradiction precision: keeps genuine cross/same-doc conflicts while rejecting illustrative demos and future rules", () => {
    const policyDocId = crypto.randomUUID();
    const faqDocId = crypto.randomUUID();
    const demoDocId = crypto.randomUUID();
    const futureDocId = crypto.randomUUID();

    const policy14Eligibility = makeClaim({
      docId: policyDocId,
      filename: "Refund Policy.docx",
      heading: "Eligibility",
      statement: "Customers may request a refund within 14 calendar days of the purchase date.",
      quote: "Customers may request a refund within 14 calendar days of the purchase date.",
      objectValue: "14 calendar days",
    });

    const policy7Internal = makeClaim({
      docId: policyDocId,
      filename: "Refund Policy.docx",
      heading: "Refund Window",
      statement: "Customers must submit requests within 7 calendar days of purchase.",
      quote: "Customers must submit requests within 7 calendar days of purchase.",
      objectValue: "7 calendar days",
    });

    const faq7Active = makeClaim({
      docId: faqDocId,
      filename: "Refund FAQ.docx",
      heading: "Q: How long do I have to request a refund?",
      statement: "You may request a refund within 7 calendar days of your purchase date.",
      quote: "You may request a refund within 7 calendar days of your purchase date.",
      objectValue: "7 calendar days",
    });

    const demo14Walkthrough = makeClaim({
      docId: demoDocId,
      filename: "Tessivra-AI-docs-architecture-system-architecture.md",
      heading: "2. End-to-End Flow: Refund Policy Demo (7 Days -> 14 Days)",
      statement:
        "User uploads refund-policy-v2.pdf with a 14-day refund window effective from 2027-01-01.",
      quote: "User uploads refund-policy-v2.pdf with a 14-day refund window.",
      objectValue: "14-day refund window",
    });

    const future14Claim: ClaimDetailRecord = {
      ...makeClaim({
        docId: futureDocId,
        filename: "Scheduled Refund Policy 2027.docx",
        heading: "Future Effective Rule",
        statement: "Effective 2027-01-01, refunds are allowed within 14 calendar days of purchase.",
        quote: "Effective 2027-01-01, refunds are allowed within 14 calendar days of purchase.",
        objectValue: "14 calendar days",
      }),
      claim: {
        ...makeClaim({
          docId: futureDocId,
          filename: "Scheduled Refund Policy 2027.docx",
          heading: "Future Effective Rule",
          statement:
            "Effective 2027-01-01, refunds are allowed within 14 calendar days of purchase.",
          quote: "Effective 2027-01-01, refunds are allowed within 14 calendar days of purchase.",
          objectValue: "14 calendar days",
        }).claim,
        temporalStatus: "future",
        validFrom: new Date("2027-01-01T00:00:00.000Z"),
      },
    };

    const detected = detectActiveContradictions({
      claims: [policy14Eligibility, policy7Internal, faq7Active, demo14Walkthrough, future14Claim],
    });

    // Only the two genuine conflicts remain: (policy14 <-> policy7Internal) and (policy14 <-> faq7Active)
    expect(detected).toHaveLength(2);
    const pairIds = detected.flatMap((d) => [d.sourceClaimId, d.targetClaimId]);
    expect(pairIds).not.toContain(demo14Walkthrough.claim.id);
    expect(pairIds).not.toContain(future14Claim.claim.id);
  });
});
