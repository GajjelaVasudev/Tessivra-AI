import crypto from "node:crypto";
import path from "node:path";
import { config as loadDotenv } from "dotenv";
import { and, eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { DrizzleChangeAnalysisRepository } from "../db/change-repository.js";
import { createDatabaseClient } from "../db/client.js";
import { DrizzleExtractionRepository } from "../db/extraction-repository.js";
import { DrizzleKnowledgeRepository } from "../db/knowledge-repository.js";
import {
  changeAnalyses,
  claims,
  documentSections,
  documents,
  extractionRuns,
  impactFindings,
  impactReviewDecisions,
  logicalDocuments,
  parseAttempts,
  type ClaimCategory,
  type DocumentRow,
  type DocumentSectionRow,
  type KnowledgeEntityRow,
  type KnowledgeRelationshipRow,
} from "../db/schema.js";
import {
  createTenantAwareDatabaseProxy,
  runWithTenantScope,
  runWithTenantTransaction,
} from "../db/tenant-context.js";
import { verifyAndGroundClaims } from "../extraction/evidence-validator.js";
import { PolicyChangeDetector } from "../impact/change-detector.js";
import { analyzeOrganizationalImpact } from "../impact/impact-analyzer.js";
import { classifyClaimContext, extractDurationSignals } from "../impact/rule-signals.js";
import { PolicyChangeAnalysisWorker } from "../jobs/change-worker.js";
import { groupImpactFindingsByDocument } from "../services/change-service.js";
import { detectActiveContradictions } from "../knowledge/contradiction-detector.js";
import { createDatabaseTenantRunner, type AuthContext } from "../middleware/auth.js";
import { ChangeAnalysisService } from "../services/change-service.js";
import type { ClaimDetailRecord } from "../db/extraction-repository.js";

loadDotenv({ path: path.resolve(import.meta.dirname, "../../../../.env"), quiet: true });

const DATABASE_URL = process.env.DATABASE_URL;
const RUN_PG_TESTS = Boolean(DATABASE_URL && process.env.TESSIVRA_RUN_PG_TESTS === "1");

function makeSection(
  id: string,
  documentId: string,
  heading: string,
  content: string,
): DocumentSectionRow {
  return {
    id,
    documentId,
    parseAttemptId: crypto.randomUUID(),
    ordinal: 0,
    heading,
    headingLevel: 1,
    sectionPath: [heading],
    pageNo: 1,
    pageEnd: 1,
    content,
    contentHash: crypto.createHash("sha256").update(content).digest("hex"),
    anchor: {
      kind: "pdf_bbox",
      pageNo: 1,
      bbox: null,
      charspan: null,
      doclingItemRef: null,
      sectionPath: [heading],
    },
    createdAt: new Date(),
  };
}

function makeDoc(
  id: string,
  filename: string,
  organizationId = "org-test",
  versionNumber = 1,
): DocumentRow {
  return {
    id,
    organizationId,
    filename,
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    sizeBytes: 1024,
    storageKey: `key-${id}`,
    contentHash: crypto.createHash("sha256").update(`${filename}:${id}`).digest("hex"),
    status: "parsed",
    parseGeneration: 1,
    activeParseAttemptId: null,
    extractionGeneration: 1,
    activeExtractionRunId: null,
    logicalDocumentId: null,
    versionNumber,
    previousVersionId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function makeClaimDetail(input: {
  id?: string;
  documentId: string;
  documentFilename: string;
  category: ClaimCategory;
  claimStatement: string;
  subject: string;
  predicate: string;
  objectValue: string;
  quote: string;
  conditions?: string[];
  deadlineOrDuration?: string | null;
  validationStatus?: "accepted" | "flagged" | "rejected";
  validationIssues?: string[];
  sourceSection?: string;
  sectionHeading?: string;
  temporalStatus?: "current" | "superseded" | "historical" | "future";
  isActive?: boolean;
}): ClaimDetailRecord {
  const claimId = input.id ?? crypto.randomUUID();
  const sectionId = crypto.randomUUID();
  const heading = input.sectionHeading ?? input.sourceSection ?? "Refund Verification";
  return {
    claim: {
      id: claimId,
      organizationId: "org-test",
      documentId: input.documentId,
      parseAttemptId: crypto.randomUUID(),
      extractionRunId: crypto.randomUUID(),
      category: input.category,
      claimStatement: input.claimStatement,
      subject: input.subject,
      predicate: input.predicate,
      objectValue: input.objectValue,
      conditions: input.conditions ?? [],
      applicabilityScope: null,
      effectiveDate: null,
      deadlineOrDuration: input.deadlineOrDuration ?? null,
      sourceSection: input.sourceSection ?? heading,
      sourcePage: 1,
      amendmentDetails: null,
      confidence: 0.9,
      claimFingerprint: crypto.createHash("sha256").update(claimId).digest("hex"),
      validationStatus: input.validationStatus ?? "accepted",
      validationIssues: input.validationIssues ?? [],
      reviewStatus: "proposed",
      reviewedBy: null,
      reviewedAt: null,
      isActive: input.isActive ?? true,
      validFrom: null,
      validUntil: null,
      observedAt: new Date(),
      supersededAt: null,
      supersededByClaimId: null,
      temporalStatus: input.temporalStatus ?? "current",
      embeddingContentHash: null,
      embeddingModel: null,
      embedding: null,
      searchTsv: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    documentFilename: input.documentFilename,
    decisions: [],
    evidence: [
      {
        evidence: {
          id: crypto.randomUUID(),
          documentId: input.documentId,
          claimId,
          sectionId,
          verbatimQuote: input.quote,
          quoteHash: crypto.createHash("sha256").update(input.quote).digest("hex"),
          matchType: "exact",
          charStart: 0,
          charEnd: input.quote.length,
          pageNo: 1,
          anchor: {
            kind: "pdf_bbox",
            pageNo: 1,
            bbox: null,
            charspan: null,
            doclingItemRef: null,
            sectionPath: [heading],
          },
          createdAt: new Date(),
        },
        sectionHeading: heading,
        sectionPath: [heading],
      },
    ],
  };
}

describe("Final Hardening Sprint — Extraction, Comparison, Classification & Precision", () => {
  // 1-5: Extraction & Evidence
  it("1. Metadata does not become a substantive policy claim", () => {
    const docId = crypto.randomUUID();
    const secId = crypto.randomUUID();
    const sec = makeSection(
      secId,
      docId,
      "Metadata",
      "Owner: Customer Operations. Effective Date: 12 December 2026.",
    );
    const res = verifyAndGroundClaims(
      [
        {
          category: "informational_statement",
          claimStatement: "The owner of the document and process is Customer Operations.",
          subject: "Customer Operations",
          predicate: "owns",
          objectValue: "document and process",
          conditions: [],
          evidence: [{ sectionId: secId, verbatimQuote: "Customer Operations" }],
        },
      ],
      [sec],
    );
    expect(res.verifiedClaims).toHaveLength(0);
    expect(res.rejectedClaims).toHaveLength(1);
    expect(
      res.rejectedClaims[0]?.validationIssues.some((i) => i.startsWith("METADATA_NOT_OPERATIONAL")),
    ).toBe(true);
  });

  it("2. Synthetic disclaimer does not become a substantive policy claim", () => {
    const docId = crypto.randomUUID();
    const secId = crypto.randomUUID();
    const sec = makeSection(
      secId,
      docId,
      "Disclaimer",
      "Fictional sample content for testing document ingestion, knowledge extraction, change detection, and impact analysis. Not a real company policy.",
    );
    const res = verifyAndGroundClaims(
      [
        {
          category: "informational_statement",
          claimStatement: "Document is fictional sample content for testing purposes.",
          subject: "Document",
          predicate: "is",
          objectValue: "fictional sample content for testing purposes",
          conditions: [],
          evidence: [
            {
              sectionId: secId,
              verbatimQuote:
                "Fictional sample content for testing document ingestion, knowledge extraction, change detection, and impact analysis.",
            },
          ],
        },
      ],
      [sec],
    );
    expect(res.verifiedClaims).toHaveLength(0);
    expect(res.rejectedClaims).toHaveLength(1);
    expect(
      res.rejectedClaims[0]?.validationIssues.some((i) => i.startsWith("SYNTHETIC_DISCLAIMER")),
    ).toBe(true);
  });

  it("3. Complete standalone sentences are not incorrectly flagged as fragments", () => {
    const docId = crypto.randomUUID();
    const secId = crypto.randomUUID();
    const content =
      "This policy defines the conditions and process for customer refund requests. Customers should contact Support and provide their order reference. Support staff checks and records the eligibility check in the support case.";
    const sec = makeSection(secId, docId, "Policy Rules", content);
    const res = verifyAndGroundClaims(
      [
        {
          category: "policy",
          claimStatement:
            "This policy defines the conditions and process for customer refund requests.",
          subject: "This policy",
          predicate: "defines",
          objectValue: "conditions and process for customer refund requests",
          conditions: [],
          evidence: [
            {
              sectionId: secId,
              verbatimQuote:
                "This policy defines the conditions and process for customer refund requests.",
            },
          ],
        },
        {
          category: "procedure",
          claimStatement: "Customers should contact Support and provide their order reference.",
          subject: "Customers",
          predicate: "should contact",
          objectValue: "Support with order reference",
          conditions: [],
          evidence: [
            {
              sectionId: secId,
              verbatimQuote: "Customers should contact Support and provide their order reference.",
            },
          ],
        },
        {
          category: "procedure",
          claimStatement:
            "Support staff checks and records the eligibility check in the support case.",
          subject: "Support staff",
          predicate: "checks and records",
          objectValue: "eligibility check in the support case",
          conditions: [],
          evidence: [
            {
              sectionId: secId,
              verbatimQuote:
                "Support staff checks and records the eligibility check in the support case.",
            },
          ],
        },
      ],
      [sec],
    );
    expect(res.verifiedClaims).toHaveLength(3);
    for (const c of res.verifiedClaims) {
      expect(c.validationIssues.some((i: string) => i.startsWith("INCOMPLETE_FRAGMENT"))).toBe(
        false,
      );
    }
  });

  it("4. Exact quotation matches its correct source section", () => {
    const docId = crypto.randomUUID();
    const secA = makeSection(
      crypto.randomUUID(),
      docId,
      "Scope",
      "Refunds apply to direct orders.",
    );
    const secB = makeSection(
      crypto.randomUUID(),
      docId,
      "Window",
      "Customers may request a refund within 7 calendar days of the purchase date.",
    );
    const res = verifyAndGroundClaims(
      [
        {
          category: "deadline",
          claimStatement:
            "Customers may request a refund within 7 calendar days of the purchase date.",
          subject: "Customers",
          predicate: "may request",
          objectValue: "a refund within 7 calendar days",
          conditions: [],
          evidence: [
            {
              sectionId: secB.id,
              verbatimQuote:
                "Customers may request a refund within 7 calendar days of the purchase date.",
            },
          ],
        },
      ],
      [secA, secB],
    );
    expect(res.verifiedClaims).toHaveLength(1);
    expect(res.verifiedClaims[0]?.evidence[0]?.sectionId).toBe(secB.id);
    expect(res.verifiedClaims[0]?.evidence[0]?.matchType).toBe("exact");
  });

  it("5. Insufficient contextual evidence is flagged", () => {
    const docId = crypto.randomUUID();
    const secId = crypto.randomUUID();
    const sec = makeSection(
      secId,
      docId,
      "Header",
      "12 December 2026 refund policy applies to all orders.",
    );
    const res = verifyAndGroundClaims(
      [
        {
          category: "requirement",
          claimStatement: "Customers must submit refund requests before the cutoff date.",
          subject: "Customers",
          predicate: "must submit",
          objectValue: "refund requests",
          conditions: [],
          evidence: [{ sectionId: secId, verbatimQuote: "12 December 2026" }],
        },
      ],
      [sec],
    );
    expect(res.verifiedClaims).toHaveLength(1);
    expect(res.verifiedClaims[0]?.validationStatus).toBe("flagged");
    expect(
      res.verifiedClaims[0]?.validationIssues.some((i: string) =>
        i.startsWith("INSUFFICIENT_SOURCE_CONTEXT"),
      ),
    ).toBe(true);
  });

  // 6-9: Semantic Comparison
  it("6. Seven-day to fourteen-day hyphenated change is detected as duration change", async () => {
    const detector = new PolicyChangeDetector({
      mode: "mock",
      apiKey: "",
      modelName: "gemini-3.5-flash-lite",
      timeoutMs: 10000,
      maxOutputTokens: 1024,
    });
    const v1DocId = crypto.randomUUID();
    const v2DocId = crypto.randomUUID();
    const prev = makeClaimDetail({
      documentId: v1DocId,
      documentFilename: "Refund Policy.docx",
      category: "condition_exception",
      claimStatement:
        "A customer is eligible to request a refund when submitted within the 7-calendar-day refund window.",
      subject: "Customer",
      predicate: "is eligible for",
      objectValue: "refund request",
      quote:
        "A customer is eligible to request a refund when the request is submitted within the 7-calendar-day refund window and the purchase can be verified.",
    });
    const next = makeClaimDetail({
      documentId: v2DocId,
      documentFilename: "Refund Policy.docx",
      category: "requirement",
      claimStatement:
        "A customer is eligible to request a refund when submitted within the 14-calendar-day refund window.",
      subject: "Customer",
      predicate: "is eligible for",
      objectValue: "refund request",
      quote:
        "A customer is eligible to request a refund when the request is submitted within the 14-calendar-day refund window and the purchase can be verified.",
    });
    const res = await detector.detectChanges({ previousClaims: [prev], newClaims: [next] });
    expect(res.changes).toHaveLength(1);
    expect(res.changes[0]?.changeField).toBe("duration");
    expect(res.changes[0]?.previousValue).toBe("7 calendar days");
    expect(res.changes[0]?.newValue).toBe("14 calendar days");
  });

  it("7. Genuine informational-to-mandatory change is detected", async () => {
    const detector = new PolicyChangeDetector({
      mode: "mock",
      apiKey: "",
      modelName: "gemini-3.5-flash-lite",
      timeoutMs: 10000,
      maxOutputTokens: 1024,
    });
    const prev = makeClaimDetail({
      documentId: crypto.randomUUID(),
      documentFilename: "SOP.docx",
      category: "informational_statement",
      claimStatement: "Support agents record the customer refund reason in the ticket.",
      subject: "Support agents",
      predicate: "record",
      objectValue: "customer refund reason",
      quote: "Support agents record the customer refund reason in the ticket.",
    });
    const next = makeClaimDetail({
      documentId: crypto.randomUUID(),
      documentFilename: "SOP.docx",
      category: "requirement",
      claimStatement: "Support agents must record the customer refund reason in the ticket.",
      subject: "Support agents",
      predicate: "must record",
      objectValue: "customer refund reason",
      quote: "Support agents must record the customer refund reason in the ticket.",
    });
    const res = await detector.detectChanges({ previousClaims: [prev], newClaims: [next] });
    expect(res.changes).toHaveLength(1);
    expect(res.changes[0]?.changeField).toBe("obligation");
    expect(res.changes[0]?.previousValue).toBe("informational");
    expect(res.changes[0]?.newValue).toBe("mandatory");
  });

  it("8. Identical source quotation does not produce a false obligation change", async () => {
    const detector = new PolicyChangeDetector({
      mode: "mock",
      apiKey: "",
      modelName: "gemini-3.5-flash-lite",
      timeoutMs: 10000,
      maxOutputTokens: 1024,
    });
    const sameQuote = "Customers may request a refund with an order reference.";
    const prev = makeClaimDetail({
      documentId: crypto.randomUUID(),
      documentFilename: "Policy.docx",
      category: "permission",
      claimStatement: "Customers may request a refund with an order reference.",
      subject: "Customers",
      predicate: "may request",
      objectValue: "a refund",
      quote: sameQuote,
    });
    const next = makeClaimDetail({
      documentId: crypto.randomUUID(),
      documentFilename: "Policy.docx",
      category: "requirement",
      claimStatement: "Customers must provide an order reference when requesting a refund.",
      subject: "Customers",
      predicate: "must provide",
      objectValue: "an order reference",
      quote: sameQuote,
    });
    const res = await detector.detectChanges({ previousClaims: [prev], newClaims: [next] });
    expect(res.changes).toHaveLength(0);
    expect(res.unchangedCount).toBe(1);
  });

  it("9. Unchanged claims remain unchanged", async () => {
    const detector = new PolicyChangeDetector({
      mode: "mock",
      apiKey: "",
      modelName: "gemini-3.5-flash-lite",
      timeoutMs: 10000,
      maxOutputTokens: 1024,
    });
    const prev = makeClaimDetail({
      documentId: crypto.randomUUID(),
      documentFilename: "Policy.docx",
      category: "requirement",
      claimStatement: "Any exception requires approval from a Customer Operations manager.",
      subject: "Exception",
      predicate: "requires",
      objectValue: "approval from a Customer Operations manager",
      quote: "Any exception requires approval from a Customer Operations manager.",
    });
    const next = makeClaimDetail({
      documentId: crypto.randomUUID(),
      documentFilename: "Policy.docx",
      category: "requirement",
      claimStatement: "Any exception requires approval from a Customer Operations manager.",
      subject: "Exception",
      predicate: "requires",
      objectValue: "approval from a Customer Operations manager",
      quote: "Any exception requires approval from a Customer Operations manager.",
    });
    const res = await detector.detectChanges({ previousClaims: [prev], newClaims: [next] });
    expect(res.changes).toHaveLength(0);
    expect(res.unchangedCount).toBe(1);
  });

  // 13-16 & 18-21: Impact Classification & Precision
  it("13-16 & 18-21. Accurately classifies SOP/FAQ outdated rules, indirect policy dependencies, aligned/unaffected content, excludes metadata, deduplicates safely, and separates exceptions", async () => {
    const detector = new PolicyChangeDetector({
      mode: "mock",
      apiKey: "",
      modelName: "gemini-3.5-flash-lite",
      timeoutMs: 10000,
      maxOutputTokens: 1024,
    });
    const v1DocId = crypto.randomUUID();
    const v2DocId = crypto.randomUUID();
    const v1Claim = makeClaimDetail({
      documentId: v1DocId,
      documentFilename: "Refund Policy.docx",
      category: "condition_exception",
      claimStatement:
        "Customers are eligible for a refund within the 7-calendar-day refund window.",
      subject: "Customers",
      predicate: "are eligible for",
      objectValue: "refund within 7-calendar-day refund window",
      quote: "Customers may request a refund within 7 calendar days of the purchase date.",
    });
    const v2Claim = makeClaimDetail({
      documentId: v2DocId,
      documentFilename: "Refund Policy.docx",
      category: "requirement",
      claimStatement: "Customers may request a refund within the 14-calendar-day refund window.",
      subject: "Customers",
      predicate: "may request",
      objectValue: "refund within 14-calendar-day refund window",
      quote: "Customers may request a refund within 14 calendar days of the purchase date.",
    });
    const detected = await detector.detectChanges({
      previousClaims: [v1Claim],
      newClaims: [v2Claim],
    });
    expect(detected.changes).toHaveLength(1);

    const sopDoc = makeDoc(crypto.randomUUID(), "Support SOP.docx");
    const faqDoc = makeDoc(crypto.randomUUID(), "Refund FAQ.docx");
    const alignedDoc = makeDoc(crypto.randomUUID(), "Updated Partner Guide.docx");

    const sopDeadline = makeClaimDetail({
      documentId: sopDoc.id,
      documentFilename: sopDoc.filename,
      category: "procedure",
      claimStatement:
        "Support staff must determine whether the request was submitted within 7 calendar days of purchase.",
      subject: "Support staff",
      predicate: "determine",
      objectValue: "within 7 calendar days",
      quote:
        "Use the purchase date to determine whether the request was submitted within 7 calendar days of purchase.",
    });
    const sopDependency = makeClaimDetail({
      documentId: sopDoc.id,
      documentFilename: sopDoc.filename,
      category: "requirement",
      claimStatement:
        "This SOP implements Customer Refund Policy (POL-REF-001) and must be reviewed upon policy change.",
      subject: "This SOP",
      predicate: "implements",
      objectValue: "Customer Refund Policy (POL-REF-001)",
      quote:
        "This procedure implements Customer Refund Policy (POL-REF-001). If the policy changes, this SOP must be reviewed.",
    });
    const sopGeneric = makeClaimDetail({
      documentId: sopDoc.id,
      documentFilename: sopDoc.filename,
      category: "procedure",
      claimStatement:
        "Support agents handle customer refund requests by collecting order reference.",
      subject: "Support agents",
      predicate: "handle",
      objectValue: "customer refund requests",
      quote: "This SOP explains how Support agents handle customer refund requests.",
    });
    const faqDeadline = makeClaimDetail({
      documentId: faqDoc.id,
      documentFilename: faqDoc.filename,
      category: "deadline",
      claimStatement: "You may request a refund within 7 calendar days of your purchase date.",
      subject: "Customer",
      predicate: "may request a refund within",
      objectValue: "7 calendar days",
      quote: "You may request a refund within 7 calendar days of your purchase date.",
    });
    const faqException = makeClaimDetail({
      documentId: faqDoc.id,
      documentFilename: faqDoc.filename,
      category: "condition_exception",
      claimStatement:
        "Exceptions outside the refund window require review and approval by a Customer Operations manager.",
      subject: "Customer Operations manager",
      predicate: "requires",
      objectValue: "approval for refund exceptions",
      quote:
        "You can still contact Support, but any exception requires review and approval by a Customer Operations manager.",
    });
    const faqPolicyNameRef = makeClaimDetail({
      documentId: faqDoc.id,
      documentFilename: faqDoc.filename,
      category: "informational_statement",
      claimStatement:
        "The related policy for customer refunds is Customer Refund Policy (POL-REF-001).",
      subject: "Customer Refund Policy",
      predicate: "is referenced as",
      objectValue: "POL-REF-001",
      quote: "Customer Refund Policy (POL-REF-001).",
    });
    const faqGenericVerify = makeClaimDetail({
      documentId: faqDoc.id,
      documentFilename: faqDoc.filename,
      category: "condition_exception",
      claimStatement:
        "Support must verify your purchase and check the applicable refund policy before confirming eligibility, meaning not every purchase is automatically eligible.",
      subject: "Support",
      predicate: "verify",
      objectValue: "purchase and check applicable refund policy",
      quote:
        "No. Support will verify your purchase and check the applicable refund policy before confirming eligibility.",
    });
    const faqMetadata = makeClaimDetail({
      documentId: faqDoc.id,
      documentFilename: faqDoc.filename,
      category: "informational_statement",
      claimStatement: "The last updated date of the document is 12 December 2026.",
      subject: "Document",
      predicate: "was last updated on",
      objectValue: "12 December 2026",
      quote: "12 December 2026",
    });
    const alignedClaim = makeClaimDetail({
      documentId: alignedDoc.id,
      documentFilename: alignedDoc.filename,
      category: "deadline",
      claimStatement: "Customers may request a refund within 14 calendar days of purchase.",
      subject: "Customers",
      predicate: "may request",
      objectValue: "14 calendar days",
      quote: "Customers may request a refund within 14 calendar days of purchase.",
    });

    const findings = analyzeOrganizationalImpact({
      changes: detected.changes,
      previousClaims: [v1Claim],
      newClaims: [v2Claim],
      candidateDocuments: [
        { document: sopDoc, claims: [sopDeadline, sopDependency, sopGeneric] },
        {
          document: faqDoc,
          claims: [faqDeadline, faqException, faqPolicyNameRef, faqGenericVerify, faqMetadata],
        },
        { document: alignedDoc, claims: [alignedClaim] },
      ],
      analysisGeneration: 1,
    });

    // 13: SOP 7-day deadline -> confirmed_outdated (direct, high)
    const fSopDeadline = findings.find((f) => f.affectedClaimId === sopDeadline.claim.id);
    expect(fSopDeadline?.impactClassification).toBe("confirmed_outdated");
    expect(fSopDeadline?.relationshipType).toBe("direct");
    expect(["high", "critical"]).toContain(fSopDeadline?.severity);

    // 14: FAQ 7-day deadline -> confirmed_outdated (direct, high/critical)
    const fFaqDeadline = findings.find((f) => f.affectedClaimId === faqDeadline.claim.id);
    expect(fFaqDeadline?.impactClassification).toBe("confirmed_outdated");
    expect(fFaqDeadline?.relationshipType).toBe("direct");
    expect(["high", "critical"]).toContain(fFaqDeadline?.severity);

    // 15: Explicit SOP policy-review dependency -> potentially_affected (indirect, medium)
    const fSopDep = findings.find((f) => f.affectedClaimId === sopDependency.claim.id);
    expect(fSopDep?.impactClassification).toBe("potentially_affected");
    expect(fSopDep?.relationshipType).toBe("indirect");
    expect(fSopDep?.severity).toBe("medium");

    // Bare policy-ID cross-reference -> related_unaffected (low)
    const fFaqPolicyRef = findings.find((f) => f.affectedClaimId === faqPolicyNameRef.claim.id);
    expect(fFaqPolicyRef?.impactClassification).toBe("related_unaffected");
    expect(fFaqPolicyRef?.severity).toBe("low");

    // Generic purchase-verification statement (no hardcoded deadline) -> related_unaffected (low)
    const fFaqVerify = findings.find((f) => f.affectedClaimId === faqGenericVerify.claim.id);
    expect(fFaqVerify?.impactClassification).toBe("related_unaffected");
    expect(fFaqVerify?.severity).toBe("low");

    // 16: Related/aligned content -> related_unaffected
    const fAligned = findings.find((f) => f.affectedClaimId === alignedClaim.claim.id);
    expect(fAligned?.impactClassification).toBe("related_unaffected");
    const fSopGeneric = findings.find((f) => f.affectedClaimId === sopGeneric.claim.id);
    expect(fSopGeneric?.impactClassification).toBe("related_unaffected");
    expect(fSopGeneric?.severity).toBe("low");

    // 18: Metadata does not generate impact findings
    expect(findings.find((f) => f.affectedClaimId === faqMetadata.claim.id)).toBeUndefined();

    // 21: Uncertain outside-window exception relationship is not promoted to confirmed_outdated or high severity
    const fFaqExc = findings.find((f) => f.affectedClaimId === faqException.claim.id);
    expect(fFaqExc?.impactClassification).toBe("potentially_affected");
    expect(fFaqExc?.relationshipType).toBe("uncertain");
    expect(["low", "medium"]).toContain(fFaqExc?.severity);

    // Heuristic certainty rationale explicitly non-probabilistic
    expect(fSopDeadline?.confidenceRationale).toMatch(/heuristic certainty score/i);
  });

  it("19. Deduplication preserves distinct legitimate impacts when one affected claim depends on multiple different policy changes", () => {
    const docA = makeDoc(crypto.randomUUID(), "Policy A.docx");
    const docB = makeDoc(crypto.randomUUID(), "Policy B.docx");
    const sopDoc = makeDoc(crypto.randomUUID(), "Support SOP.docx");
    const changeClaim1 = crypto.randomUUID();
    const changeClaim2 = crypto.randomUUID();

    const sopClaim = makeClaimDetail({
      documentId: sopDoc.id,
      documentFilename: sopDoc.filename,
      category: "procedure",
      claimStatement:
        "Support handles refunds within 7 calendar days and escalates exceptions over $100.",
      subject: "Support",
      predicate: "handles",
      objectValue: "refunds within 7 calendar days",
      quote: "Support handles refunds within 7 calendar days and escalates exceptions over $100.",
    });

    const findings = analyzeOrganizationalImpact({
      changes: [
        {
          previousClaimId: crypto.randomUUID(),
          newClaimId: changeClaim1,
          changeType: "modified",
          significance: "high",
          affectedConcept: "refund eligibility window",
          changeField: "duration",
          previousValue: "7 calendar days",
          newValue: "14 calendar days",
          direction: "increased",
          explanation: "Refund window changed from 7 calendar days to 14 calendar days.",
          previousEvidence: [],
          newEvidence: [],
          changeFingerprint: crypto.createHash("sha256").update("change-1").digest("hex"),
          confidence: 0.96,
        },
        {
          previousClaimId: crypto.randomUUID(),
          newClaimId: changeClaim2,
          changeType: "modified",
          significance: "high",
          affectedConcept: "refund escalation threshold",
          changeField: "numeric_value",
          previousValue: "$100",
          newValue: "$250",
          direction: "increased",
          explanation: "Refund escalation threshold changed from $100 to $250.",
          previousEvidence: [],
          newEvidence: [],
          changeFingerprint: crypto.createHash("sha256").update("change-2").digest("hex"),
          confidence: 0.94,
        },
      ],
      candidateDocuments: [{ document: sopDoc, claims: [sopClaim] }],
      previousClaims: [
        makeClaimDetail({
          documentId: docA.id,
          documentFilename: docA.filename,
          category: "deadline",
          claimStatement: "7 calendar days",
          subject: "Refund",
          predicate: "is",
          objectValue: "7 calendar days",
          quote: "7 calendar days",
        }),
      ],
      newClaims: [
        makeClaimDetail({
          id: changeClaim1,
          documentId: docB.id,
          documentFilename: docB.filename,
          category: "deadline",
          claimStatement: "14 calendar days",
          subject: "Refund",
          predicate: "is",
          objectValue: "14 calendar days",
          quote: "14 calendar days",
        }),
        makeClaimDetail({
          id: changeClaim2,
          documentId: docB.id,
          documentFilename: docB.filename,
          category: "requirement",
          claimStatement: "Refund exceptions over $250",
          subject: "Refund",
          predicate: "requires",
          objectValue: "$250",
          quote: "Refund exceptions over $250",
        }),
      ],
      analysisGeneration: 1,
    });

    // Both distinct policy changes produce separate findings for the same SOP claim
    expect(findings.filter((f) => f.affectedClaimId === sopClaim.claim.id)).toHaveLength(2);
    expect(new Set(findings.map((f) => f.findingFingerprint)).size).toBe(2);
  });

  it("suppresses code return/schema/demo/historical noise, enforces context classification, grounds SOP teams, and groups document findings", () => {
    const policyV1 = makeDoc(crypto.randomUUID(), "Refund Policy.docx", "org-test", 1);
    const policyV2 = makeDoc(crypto.randomUUID(), "Refund Policy.docx", "org-test", 2);
    const techAuthDoc = makeDoc(crypto.randomUUID(), "security-architecture.md");
    const techDemoDoc = makeDoc(crypto.randomUUID(), "system-architecture.md");
    const changelogDoc = makeDoc(crypto.randomUUID(), "release-notes.md");
    const ambiguousDoc = makeDoc(crypto.randomUUID(), "legacy-handoff-notes.md");
    const sopDoc = makeDoc(crypto.randomUUID(), "Support SOP.docx");

    const prevClaim = makeClaimDetail({
      documentId: policyV1.id,
      documentFilename: policyV1.filename,
      category: "deadline",
      claimStatement: "Customers may request a refund within 7 calendar days of purchase.",
      subject: "Customers",
      predicate: "may request a refund within",
      objectValue: "7 calendar days",
      quote: "Customers may request a refund within 7 calendar days of purchase.",
    });
    const newClaim = makeClaimDetail({
      documentId: policyV2.id,
      documentFilename: policyV2.filename,
      category: "deadline",
      claimStatement: "Customers may request a refund within 14 calendar days of purchase.",
      subject: "Customers",
      predicate: "may request a refund within",
      objectValue: "14 calendar days",
      quote: "Customers may request a refund within 14 calendar days of purchase.",
    });

    // Software `return` statements & poisoned `Refund Processing` KG edge on tech docs must NOT match
    const authClaim = makeClaimDetail({
      documentId: techAuthDoc.id,
      documentFilename: techAuthDoc.filename,
      sourceSection: "Authentication Flow",
      category: "requirement",
      claimStatement: "Middleware must verify the session cookie and return 401 if expired.",
      subject: "Middleware",
      predicate: "must return",
      objectValue: "401 if expired",
      quote: "API middleware verifies the HTTP-only cookie and returns 401 if absent.",
    });
    const demoWalkthroughClaim = makeClaimDetail({
      documentId: techDemoDoc.id,
      documentFilename: techDemoDoc.filename,
      sourceSection: "2. End-to-End Flow: Refund Policy Demo (7 Days -> 14 Days)",
      category: "deadline",
      claimStatement:
        "For example, uploading a 7-day refund policy demo fixture triggers analysis.",
      subject: "Demo fixture",
      predicate: "uses",
      objectValue: "7-day refund policy",
      quote: "For example, user uploads refund-policy-v1.docx with a 7-day refund policy.",
    });
    const historicalNoteClaim = makeClaimDetail({
      documentId: changelogDoc.id,
      documentFilename: changelogDoc.filename,
      sourceSection: "Changelog v1.0",
      category: "deadline",
      claimStatement: "Previously the refund window was 7 calendar days prior to the revision.",
      subject: "Historical refund window",
      predicate: "was",
      objectValue: "7 calendar days",
      quote: "Previously the refund window was 7 calendar days prior to the revision.",
    });
    const ambiguousClaim = makeClaimDetail({
      documentId: ambiguousDoc.id,
      documentFilename: ambiguousDoc.filename,
      sourceSection: "Operations Transition",
      category: "requirement",
      claimStatement:
        "Legacy policy specifies 7 calendar days, though agents must honor current guidance.",
      subject: "Agents",
      predicate: "must honor",
      objectValue: "7 calendar days legacy policy",
      quote: "Legacy policy states 7 calendar days, and agents must verify refund requests.",
    });

    // Two outdated claims in SOP (neither repeating team name in its own text) + one grounded team claim + one dependency claim
    const sopDeadlineA = makeClaimDetail({
      documentId: sopDoc.id,
      documentFilename: sopDoc.filename,
      sourceSection: "Step 2 — Check Refund Window",
      category: "procedure",
      claimStatement: "Check whether the purchase occurred within 7 calendar days of delivery.",
      subject: "Purchase",
      predicate: "must be within",
      objectValue: "7 calendar days",
      quote: "Determine whether the request was submitted within 7 calendar days of purchase.",
    });
    const sopDeadlineB = makeClaimDetail({
      documentId: sopDoc.id,
      documentFilename: sopDoc.filename,
      sourceSection: "Step 2b — Standard Eligibility Cutoff",
      category: "procedure",
      claimStatement: "Refunds older than 7 calendar days require supervisor escalation.",
      subject: "Refunds",
      predicate: "older than require",
      objectValue: "7 calendar days",
      quote: "Refund requests older than 7 calendar days require supervisor notice.",
    });
    const sopTeamGrounding = makeClaimDetail({
      documentId: sopDoc.id,
      documentFilename: sopDoc.filename,
      sourceSection: "Step 1 — Intake",
      category: "procedure",
      claimStatement: "Customer Support agents confirm the customer identity.",
      subject: "Customer Support",
      predicate: "confirms",
      objectValue: "customer identity",
      quote: "Customer Support confirms identity and logs the order reference.",
    });
    const sopPolicyDep = makeClaimDetail({
      documentId: sopDoc.id,
      documentFilename: sopDoc.filename,
      sourceSection: "Policy Sync",
      category: "requirement",
      claimStatement:
        "This procedure must be reviewed if Customer Refund Policy (POL-REF-001) changes.",
      subject: "This procedure",
      predicate: "must be reviewed if",
      objectValue: "Customer Refund Policy changes",
      quote: "This procedure must be reviewed if Customer Refund Policy (POL-REF-001) changes.",
    });

    // Verify claim context classification directly (never by filename alone)
    expect(classifyClaimContext(demoWalkthroughClaim).kind).toBe("illustrative_or_demo");
    expect(classifyClaimContext(historicalNoteClaim).kind).toBe("historical_or_superseded");
    expect(classifyClaimContext(ambiguousClaim).kind).toBe("ambiguous_context");
    const historicalNamedOperational = makeClaimDetail({
      documentId: sopDoc.id,
      documentFilename: "Historical Archive Notes 2024.docx",
      sourceSection: "Active Eligibility",
      category: "deadline",
      claimStatement: "Customers may request a refund within 7 calendar days.",
      subject: "Customers",
      predicate: "may request a refund within",
      objectValue: "7 calendar days",
      quote: "Customers may request a refund within 7 calendar days.",
    });
    expect(classifyClaimContext(historicalNamedOperational).kind).toBe("operational");

    const poisonedProcessEntity: KnowledgeEntityRow = {
      id: crypto.randomUUID(),
      organizationId: "org-test",
      entityType: "process",
      canonicalName: "Refund Processing",
      normalizedName: "refund processing",
      description: null,
      sourceDocumentId: null,
      sourceReferences: [],
      confidence: null,
      verificationStatus: "candidate",
      validFrom: null,
      validUntil: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const poisonedAuthEdge: KnowledgeRelationshipRow = {
      id: crypto.randomUUID(),
      organizationId: "org-test",
      relationType: "affects_process",
      sourceEntityId: null,
      targetEntityId: poisonedProcessEntity.id,
      sourceClaimId: authClaim.claim.id,
      targetClaimId: null,
      sourceDocumentId: null,
      targetDocumentId: null,
      evidenceId: null,
      confidence: 0.85,
      rationale: "Legacy broad return match",
      status: "proposed",
      documentId: techAuthDoc.id,
      documentVersionNumber: 1,
      extractionRunId: null,
      changeAnalysisId: null,
      sectionId: null,
      pageNo: null,
      verbatimQuote: null,
      charStart: null,
      charEnd: null,
      anchor: null,
      relationshipFingerprint: crypto.createHash("sha256").update("poisoned-auth").digest("hex"),
      validFrom: null,
      validUntil: null,
      observedAt: new Date(),
      supersededAt: null,
      reviewedBy: null,
      reviewedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const validPolicyEdge: KnowledgeRelationshipRow = {
      ...poisonedAuthEdge,
      id: crypto.randomUUID(),
      sourceClaimId: newClaim.claim.id,
      documentId: policyV2.id,
      relationshipFingerprint: crypto.createHash("sha256").update("valid-policy").digest("hex"),
    };

    const findings = analyzeOrganizationalImpact({
      changes: [
        {
          previousClaimId: prevClaim.claim.id,
          newClaimId: newClaim.claim.id,
          changeType: "modified",
          significance: "high",
          affectedConcept: "refund eligibility window",
          changeField: "duration",
          previousValue: "7 calendar days",
          newValue: "14 calendar days",
          direction: "increased",
          explanation: "Refund window changed from 7 calendar days to 14 calendar days.",
          previousEvidence: [],
          newEvidence: [],
          changeFingerprint: "fp-gen-k",
          confidence: 0.96,
        },
      ],
      candidateDocuments: [
        { document: techAuthDoc, claims: [authClaim] },
        { document: techDemoDoc, claims: [demoWalkthroughClaim] },
        { document: changelogDoc, claims: [historicalNoteClaim] },
        { document: ambiguousDoc, claims: [ambiguousClaim] },
        {
          document: sopDoc,
          claims: [sopDeadlineA, sopDeadlineB, sopTeamGrounding, sopPolicyDep],
        },
      ],
      previousClaims: [prevClaim],
      newClaims: [newClaim],
      knowledgeGraph: {
        entities: [poisonedProcessEntity],
        relationships: [poisonedAuthEdge, validPolicyEdge],
      },
      analysisGeneration: 1,
    });

    // Zero false positives on techAuth, techDemo, or changelog
    expect(findings.some((f) => f.affectedDocumentId === techAuthDoc.id)).toBe(false);
    expect(findings.some((f) => f.affectedDocumentId === techDemoDoc.id)).toBe(false);
    expect(findings.some((f) => f.affectedDocumentId === changelogDoc.id)).toBe(false);

    // Ambiguous historical/active claim becomes potentially_affected + uncertain (never confirmed_outdated)
    const ambFinding = findings.find((f) => f.affectedDocumentId === ambiguousDoc.id);
    expect(ambFinding?.impactClassification).toBe("potentially_affected");
    expect(ambFinding?.relationshipType).toBe("uncertain");
    expect(ambFinding?.affectedTeams).toEqual([]);

    // Operational SOP stale claim inherits verified SOP team instead of appearing Unlinked
    const sopStaleFindings = findings.filter(
      (f) => f.affectedDocumentId === sopDoc.id && f.impactClassification === "confirmed_outdated",
    );
    expect(sopStaleFindings).toHaveLength(2);
    expect(sopStaleFindings[0]?.affectedTeams).toContain("Customer Support");

    // Document-level grouping consolidates the 2 stale SOP rules while keeping the dependency review separate
    const dtos = findings.map((f, idx) => ({
      id: `f-${String(idx)}`,
      organizationId: "org-test",
      analysisId: "analysis-k",
      claimChangeId: f.claimChangeFingerprint,
      changedClaimId: f.changedClaimId,
      affectedDocumentId: f.affectedDocumentId,
      affectedDocumentFilename:
        f.affectedDocumentId === sopDoc.id ? sopDoc.filename : ambiguousDoc.filename,
      affectedClaimId: f.affectedClaimId,
      affectedClaimStatement: null,
      impactClassification: f.impactClassification,
      impactCategory: f.impactCategory,
      relationshipType: f.relationshipType,
      relationshipExplanation: f.relationshipExplanation,
      previousRuleSummary: f.previousRuleSummary,
      revisedRuleSummary: f.revisedRuleSummary,
      affectedTeams: f.affectedTeams,
      affectedProcesses: f.affectedProcesses,
      matchedEntityIds: f.matchedEntityIds,
      reason: f.reason,
      recommendedAction: f.recommendedAction,
      previousPolicyEvidence: f.previousPolicyEvidence,
      updatedPolicyEvidence: f.updatedPolicyEvidence,
      affectedDocumentEvidence: f.affectedDocumentEvidence,
      confidence: f.confidence,
      confidenceRationale: f.confidenceRationale,
      confidenceFactors: f.confidenceFactors,
      severity: f.severity,
      severityRationale: f.severityRationale,
      findingVersion: 1,
      previousFindingId: null,
      version: 1,
      reviewStatus: "proposed",
      reviewedBy: null,
      reviewedAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      decisions: [],
    }));
    const grouped = groupImpactFindingsByDocument(dtos);
    const sopConfirmedGroup = grouped.find(
      (g) => g.affectedDocumentId === sopDoc.id && g.impactClassification === "confirmed_outdated",
    );
    const sopPotentiallyGroup = grouped.find(
      (g) =>
        g.affectedDocumentId === sopDoc.id && g.impactClassification === "potentially_affected",
    );
    expect(sopConfirmedGroup?.claimCount).toBe(2);
    expect(sopConfirmedGroup?.claims).toHaveLength(2);
    expect(sopPotentiallyGroup?.claimCount).toBe(1);
  });
});

describe.skipIf(!RUN_PG_TESTS)(
  "Final Hardening Sprint — Temporal Versioning, Filters, Human Review & Tenant Isolation (PostgreSQL)",
  () => {
    let dbClient: ReturnType<typeof createDatabaseClient>;
    const createdOrgIds: string[] = [];

    beforeAll(() => {
      if (!DATABASE_URL) throw new Error("DATABASE_URL is required");
      dbClient = createDatabaseClient(DATABASE_URL);
    });

    afterAll(async () => {
      for (const orgId of createdOrgIds) {
        await dbClient.db
          .delete(changeAnalyses)
          .where(eq(changeAnalyses.organizationId, orgId))
          .catch(() => undefined);
        await dbClient.db
          .delete(documents)
          .where(eq(documents.organizationId, orgId))
          .catch(() => undefined);
        await dbClient.db
          .delete(logicalDocuments)
          .where(eq(logicalDocuments.organizationId, orgId))
          .catch(() => undefined);
      }
      await dbClient.pool.end();
    });

    it("10-12, 17, 22-25: Enforces temporal supersession, classification filters, persistent approval/rejection, RLS tenant isolation, and repeated-analysis idempotency", async () => {
      const nonce = crypto.randomUUID().slice(0, 8);
      const orgA = `org-hard-a-${nonce}`;
      const orgB = `org-hard-b-${nonce}`;
      createdOrgIds.push(orgA, orgB);

      const dbProxy = createTenantAwareDatabaseProxy(dbClient.db);
      const extRepo = new DrizzleExtractionRepository(dbProxy);
      const kbRepo = new DrizzleKnowledgeRepository(dbProxy, extRepo);
      const changeRepo = new DrizzleChangeAnalysisRepository(dbProxy);
      const changeService = new ChangeAnalysisService({
        repository: changeRepo,
        changeQueue: { enqueue: () => Promise.resolve(`job-${crypto.randomUUID()}`) },
        aiMode: "mock",
        modelName: "gemini-3.5-flash-lite",
      });
      const worker = new PolicyChangeAnalysisWorker({
        repository: changeRepo,
        changeDetector: new PolicyChangeDetector({
          mode: "mock",
          apiKey: "",
          modelName: "gemini-3.5-flash-lite",
          timeoutMs: 10000,
          maxOutputTokens: 1024,
        }),
        runInOrgScope: (scopeInput, fn) =>
          runWithTenantScope(dbClient.db, scopeInput.organizationId ?? orgA, fn),
        onAnalysisPublished: (ev) =>
          runWithTenantTransaction(dbClient.db, ev.organizationId, () =>
            kbRepo.materializeAnalysisKnowledge(ev),
          ),
      });

      const seedClean = async (input: {
        orgId: string;
        filename: string;
        logicalId?: string;
        versionNumber?: number;
        prevDocId?: string;
        claimDefs: Array<{
          category: ClaimCategory;
          statement: string;
          subject: string;
          predicate: string;
          objectValue: string;
          quote: string;
        }>;
      }) => {
        const { claimEvidence } = await import("../db/schema.js");
        return runWithTenantTransaction(dbClient.db, input.orgId, async () => {
          const docId = crypto.randomUUID();
          const attemptId = crypto.randomUUID();
          const runId = crypto.randomUUID();
          const secId = crypto.randomUUID();
          const logicalId = input.logicalId ?? crypto.randomUUID();

          if (!input.logicalId) {
            await dbClient.db.insert(logicalDocuments).values({
              id: logicalId,
              organizationId: input.orgId,
              title: input.filename,
              currentDocumentId: docId,
            });
          } else {
            await dbClient.db
              .update(logicalDocuments)
              .set({ currentDocumentId: docId, updatedAt: new Date() })
              .where(eq(logicalDocuments.id, logicalId));
          }

          await dbClient.db.insert(documents).values({
            id: docId,
            organizationId: input.orgId,
            filename: input.filename,
            mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            sizeBytes: 512,
            storageKey: `hard-${docId}`,
            contentHash: crypto.createHash("sha256").update(docId).digest("hex"),
            status: "parsed",
            parseGeneration: 1,
            extractionGeneration: 1,
            logicalDocumentId: logicalId,
            versionNumber: input.versionNumber ?? 1,
            previousVersionId: input.prevDocId ?? null,
          });

          await dbClient.db.insert(parseAttempts).values({
            id: attemptId,
            documentId: docId,
            jobGeneration: 1,
            attemptNumber: 1,
            executionStatus: "succeeded",
            isPublished: true,
          });

          const sectionText = input.claimDefs.map((c) => c.quote).join(" ");
          await dbClient.db.insert(documentSections).values({
            id: secId,
            documentId: docId,
            parseAttemptId: attemptId,
            ordinal: 0,
            heading: "Refund Policy",
            headingLevel: 1,
            sectionPath: ["Refund Policy"],
            pageNo: 1,
            pageEnd: 1,
            content: sectionText,
            contentHash: crypto.createHash("sha256").update(sectionText).digest("hex"),
            anchor: {
              kind: "pdf_bbox",
              pageNo: 1,
              bbox: null,
              charspan: null,
              doclingItemRef: null,
              sectionPath: ["Refund Policy"],
            },
          });

          await dbClient.db.insert(extractionRuns).values({
            id: runId,
            documentId: docId,
            parseAttemptId: attemptId,
            sectionsSignature: crypto.createHash("sha256").update(sectionText).digest("hex"),
            jobGeneration: 1,
            attemptNumber: 1,
            aiMode: "mock",
            modelName: "gemini-3.5-flash-lite",
            executionStatus: "succeeded",
            isPublished: true,
          });

          await dbClient.db
            .update(documents)
            .set({ activeParseAttemptId: attemptId, activeExtractionRunId: runId })
            .where(eq(documents.id, docId));

          const claimIds: string[] = [];
          let offset = 0;
          for (const cd of input.claimDefs) {
            const claimId = crypto.randomUUID();
            claimIds.push(claimId);
            await dbClient.db.insert(claims).values({
              id: claimId,
              organizationId: input.orgId,
              documentId: docId,
              parseAttemptId: attemptId,
              extractionRunId: runId,
              category: cd.category,
              claimStatement: cd.statement,
              subject: cd.subject,
              predicate: cd.predicate,
              objectValue: cd.objectValue,
              conditions: [],
              claimFingerprint: crypto.createHash("sha256").update(claimId).digest("hex"),
              validationStatus: "accepted",
              reviewStatus: "proposed",
              isActive: true,
              temporalStatus: "current",
            });
            await dbClient.db.insert(claimEvidence).values({
              documentId: docId,
              claimId,
              sectionId: secId,
              verbatimQuote: cd.quote,
              quoteHash: crypto.createHash("sha256").update(cd.quote).digest("hex"),
              matchType: "exact",
              charStart: offset,
              charEnd: offset + cd.quote.length,
              pageNo: 1,
              anchor: {
                kind: "pdf_bbox",
                pageNo: 1,
                bbox: null,
                charspan: null,
                doclingItemRef: null,
                sectionPath: ["Refund Policy"],
              },
            });
            offset += cd.quote.length + 1;
          }
          return { docId, logicalId, claimIds };
        });
      };

      const v1 = await seedClean({
        orgId: orgA,
        filename: "Refund Policy.docx",
        claimDefs: [
          {
            category: "condition_exception",
            statement: "Customers may request a refund within 7 calendar days of purchase.",
            subject: "Customers",
            predicate: "may request",
            objectValue: "refund within 7-calendar-day window",
            quote: "Customers may request a refund within 7 calendar days of the purchase date.",
          },
          {
            category: "prohibition",
            statement: "Support agents must not promise an exception before approval.",
            subject: "Support agents",
            predicate: "must not promise",
            objectValue: "an exception before approval",
            quote: "Support agents must not promise an exception before approval.",
          },
        ],
      });

      const v2 = await seedClean({
        orgId: orgA,
        filename: "Refund Policy.docx",
        logicalId: v1.logicalId,
        versionNumber: 2,
        prevDocId: v1.docId,
        claimDefs: [
          {
            category: "requirement",
            statement: "Customers may request a refund within 14 calendar days of purchase.",
            subject: "Customers",
            predicate: "may request",
            objectValue: "refund within 14-calendar-day window",
            quote: "Customers may request a refund within 14 calendar days of the purchase date.",
          },
          {
            category: "prohibition",
            statement: "Support agents must not promise an exception before approval.",
            subject: "Support agents",
            predicate: "must not promise",
            objectValue: "an exception before approval",
            quote: "Support agents must not promise an exception before approval.",
          },
        ],
      });

      const sop = await seedClean({
        orgId: orgA,
        filename: "Support SOP.docx",
        claimDefs: [
          {
            category: "procedure",
            statement:
              "Support staff must check whether the request was submitted within 7 calendar days of purchase.",
            subject: "Support staff",
            predicate: "must check",
            objectValue: "within 7 calendar days",
            quote:
              "Use the purchase date to determine whether the request was submitted within 7 calendar days of purchase.",
          },
        ],
      });

      const faq = await seedClean({
        orgId: orgA,
        filename: "Refund FAQ.docx",
        claimDefs: [
          {
            category: "deadline",
            statement: "You may request a refund within 7 calendar days of your purchase date.",
            subject: "Customer",
            predicate: "may request a refund within",
            objectValue: "7 calendar days",
            quote: "You may request a refund within 7 calendar days of your purchase date.",
          },
        ],
      });

      let currentAuth: AuthContext = {
        userId: "user-reviewer-a",
        userEmail: "reviewer-a@tessivra.local",
        userName: "Reviewer A",
        reviewerIdentity: "reviewer-a@tessivra.local",
        organizationId: orgA,
        organizationName: "Org A",
        organizationSlug: "org-a",
        role: "owner",
      };

      const app = createApp({
        env: { CORS_ORIGIN: "http://localhost:5173" },
        checkDatabase: () =>
          Promise.resolve({
            connected: true,
            latencyMs: 1,
            pgvector: { installed: true, version: "0.8.7", error: null },
          }),
        authResolver: () => Promise.resolve(currentAuth),
        tenantRunner: createDatabaseTenantRunner(dbClient.db),
        changeService,
      });

      // Trigger analysis & execute worker
      const cmp = await request(app)
        .post("/api/changes/compare")
        .send({ previousDocumentId: v1.docId, newDocumentId: v2.docId });
      expect(cmp.status).toBe(202);
      const analysisId = (cmp.body as { analysis: { id: string } }).analysis.id;

      await worker.processJob({
        jobId: `job-${analysisId}`,
        rawPayload: {
          analysisId,
          organizationId: orgA,
          previousDocumentId: v1.docId,
          newDocumentId: v2.docId,
          analysisGeneration: 1,
        },
        retryCount: 0,
      });

      // 10-12: Verify temporal supersession on v1, v2 current, and SOP/FAQ downstream current
      await runWithTenantTransaction(dbClient.db, orgA, async () => {
        const v1Rows = await dbClient.db
          .select()
          .from(claims)
          .where(eq(claims.documentId, v1.docId));
        const v2Rows = await dbClient.db
          .select()
          .from(claims)
          .where(eq(claims.documentId, v2.docId));
        const sopRows = await dbClient.db
          .select()
          .from(claims)
          .where(eq(claims.documentId, sop.docId));
        const faqRows = await dbClient.db
          .select()
          .from(claims)
          .where(eq(claims.documentId, faq.docId));

        expect(v1Rows.find((r) => r.id === v1.claimIds[0])?.temporalStatus).toBe("superseded");
        expect(v1Rows.find((r) => r.id === v1.claimIds[1])?.temporalStatus).toBe("historical");
        expect(v1Rows.every((r) => !r.isActive)).toBe(true);
        expect(v2Rows.every((r) => r.temporalStatus === "current" && r.isActive)).toBe(true);
        expect(sopRows.every((r) => r.temporalStatus === "current" && r.isActive)).toBe(true);
        expect(faqRows.every((r) => r.temporalStatus === "current" && r.isActive)).toBe(true);
      });

      // 17: Classification filter returns exact confirmed_outdated SOP + FAQ findings
      const confirmedRes = await request(app).get(
        `/api/changes/${analysisId}/findings?classification=confirmed_outdated`,
      );
      expect(confirmedRes.status).toBe(200);
      const confirmedItems = (
        confirmedRes.body as {
          items: Array<{ id: string; affectedDocumentId: string; impactClassification: string }>;
        }
      ).items;
      expect(confirmedItems).toHaveLength(2);
      expect(confirmedItems.map((i) => i.affectedDocumentId).sort()).toEqual(
        [sop.docId, faq.docId].sort(),
      );

      const potentialRes = await request(app).get(
        `/api/changes/${analysisId}/findings?classification=potentially_affected`,
      );
      expect(potentialRes.status).toBe(200);
      expect((potentialRes.body as { items: unknown[] }).items).toHaveLength(0);

      // 22-23: Approve first finding and reject second finding; verify persistence & reviewer metadata
      const f1Id = confirmedItems[0]?.id ?? "";
      const f2Id = confirmedItems[1]?.id ?? "";

      const appRes = await request(app)
        .post(`/api/impact-findings/${f1Id}/approve`)
        .send({ note: "Verified SOP needs 14-day update", idempotencyKey: "k-app-1" });
      expect(appRes.status).toBe(200);

      const rejRes = await request(app)
        .post(`/api/impact-findings/${f2Id}/reject`)
        .send({ note: "FAQ handled separately", idempotencyKey: "k-rej-1" });
      expect(rejRes.status).toBe(200);

      const refetchApproved = await request(app).get(
        `/api/changes/${analysisId}/findings?reviewStatus=approved`,
      );
      expect(
        (refetchApproved.body as { items: Array<{ id: string; reviewedBy: string }> }).items[0],
      ).toMatchObject({
        id: f1Id,
        reviewedBy: "reviewer-a@tessivra.local",
      });

      await runWithTenantTransaction(dbClient.db, orgA, async () => {
        const decisions = await dbClient.db
          .select()
          .from(impactReviewDecisions)
          .where(
            and(
              eq(impactReviewDecisions.organizationId, orgA),
              eq(impactReviewDecisions.findingId, f2Id),
            ),
          );
        expect(decisions).toHaveLength(1);
        expect(decisions[0]?.decisionNote).toBe("FAQ handled separately");
        expect(decisions[0]?.reviewerIdentity).toBe("reviewer-a@tessivra.local");
      });

      // 24: Tenant isolation (Org B cannot access Org A analysis or findings)
      currentAuth = {
        userId: "user-b",
        userEmail: "user-b@tessivra.local",
        userName: "User B",
        reviewerIdentity: "user-b@tessivra.local",
        organizationId: orgB,
        organizationName: "Org B",
        organizationSlug: "org-b",
        role: "owner",
      };
      const crossTenantAnalysis = await request(app).get(`/api/changes/${analysisId}`);
      expect(crossTenantAnalysis.status).toBe(404);
      const crossTenantApprove = await request(app)
        .post(`/api/impact-findings/${f1Id}/approve`)
        .send({ note: "unauthorized" });
      expect(crossTenantApprove.status).toBe(404);

      // 25: Repeated analysis without force is idempotent (skipped=true, no duplicate findings)
      currentAuth = {
        userId: "user-reviewer-a",
        userEmail: "reviewer-a@tessivra.local",
        userName: "Reviewer A",
        reviewerIdentity: "reviewer-a@tessivra.local",
        organizationId: orgA,
        organizationName: "Org A",
        organizationSlug: "org-a",
        role: "owner",
      };
      const repeatCmp = await request(app)
        .post("/api/changes/compare")
        .send({ previousDocumentId: v1.docId, newDocumentId: v2.docId });
      expect(repeatCmp.status).toBe(200);
      expect((repeatCmp.body as { skipped: boolean }).skipped).toBe(true);

      await runWithTenantTransaction(dbClient.db, orgA, async () => {
        const allFindings = await dbClient.db
          .select()
          .from(impactFindings)
          .where(eq(impactFindings.analysisId, analysisId));
        expect(allFindings).toHaveLength(2);
      });
    }, 30_000);
  },
);

describe("Analysis Reliability & Same-Document Contradiction Detection", () => {
  it("retries when claimAnalysisRun returns analysis_not_found instead of silently completing", async () => {
    const worker = new PolicyChangeAnalysisWorker({
      repository: {
        claimAnalysisRun: () =>
          Promise.resolve({ claimed: false as const, reason: "analysis_not_found" }),
      } as never,
      changeDetector: new PolicyChangeDetector({
        mode: "mock",
        apiKey: "",
        modelName: "gemini-3.5-flash-lite",
        timeoutMs: 10000,
        maxOutputTokens: 1024,
      }),
      retryLimit: 2,
    });

    await expect(
      worker.processJob({
        jobId: "boss-race-1",
        rawPayload: {
          analysisId: crypto.randomUUID(),
          organizationId: "org-test",
          previousDocumentId: crypto.randomUUID(),
          newDocumentId: crypto.randomUUID(),
          analysisGeneration: 6,
        },
        retryCount: 0,
      }),
    ).rejects.toThrow(/not yet visible/i);
  });

  it("commits requestComparison via runInOrgScope before calling changeQueue.enqueue", async () => {
    const events: string[] = [];
    const analysisId = crypto.randomUUID();
    const prevDocId = crypto.randomUUID();
    const newDocId = crypto.randomUUID();
    const fakeAnalysisRow = {
      id: analysisId,
      organizationId: "org-test",
      logicalDocumentId: crypto.randomUUID(),
      previousDocumentId: prevDocId,
      newDocumentId: newDocId,
      previousExtractionRunId: null,
      newExtractionRunId: null,
      analysisGeneration: 1,
      executionStatus: "queued",
      comparisonSignature: "sig",
      aiMode: "mock",
      modelName: "gemini-3.5-flash-lite",
      changesDetectedCount: 0,
      unchangedCount: 0,
      findingsCount: 0,
      supersessionsCount: 0,
      contradictionsCount: 0,
      pgBossJobId: null,
      errorCode: null,
      errorCategory: null,
      errorMessage: null,
      startedAt: null,
      completedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const fakeAnalysisDetail = {
      analysis: fakeAnalysisRow,
      previousDocumentFilename: "v1.docx",
      newDocumentFilename: "v2.docx",
      previousVersionNumber: 1,
      newVersionNumber: 2,
      changes: [],
      findings: [],
      contradictions: [],
      usageRecords: [],
    };
    const service = new ChangeAnalysisService({
      repository: {
        requestComparison: () => {
          events.push("requestComparison");
          return Promise.resolve({ alreadyUpToDate: false, analysis: fakeAnalysisRow });
        },
        recordBossJobId: () => {
          events.push("recordBossJobId");
          return Promise.resolve();
        },
        getAnalysisById: () => {
          events.push("getAnalysisById");
          return Promise.resolve(fakeAnalysisDetail);
        },
      } as never,
      changeQueue: {
        enqueue: () => {
          events.push("enqueue");
          return Promise.resolve("boss-1");
        },
      },
      aiMode: "mock",
      modelName: "gemini-3.5-flash-lite",
    });

    await service.triggerComparison({
      organizationId: "org-test",
      previousDocumentId: prevDocId,
      newDocumentId: newDocId,
      force: true,
      runInOrgScope: async (fn) => {
        events.push("tx:start");
        const res = await fn();
        events.push("tx:commit");
        return res;
      },
    });

    expect(events.indexOf("tx:commit")).toBeGreaterThan(-1);
    expect(events.indexOf("tx:commit")).toBeLessThan(events.indexOf("enqueue"));
  });

  it("detects same-document 7-day vs 14-day duration conflicts across distinct sections with all safeguards", () => {
    const docId = crypto.randomUUID();
    const otherDocId = crypto.randomUUID();

    const makeWithSection = (input: {
      documentId: string;
      filename: string;
      sectionId: string;
      heading: string;
      category?: ClaimCategory;
      statement: string;
      quote: string;
      temporalStatus?: "current" | "historical" | "superseded";
      isActive?: boolean;
    }): ClaimDetailRecord => {
      const rec = makeClaimDetail({
        documentId: input.documentId,
        documentFilename: input.filename,
        category: input.category ?? "requirement",
        claimStatement: input.statement,
        subject: "Customers",
        predicate: "may request refund",
        objectValue: input.statement,
        quote: input.quote,
      });
      rec.claim.temporalStatus = input.temporalStatus ?? "current";
      rec.claim.isActive = input.isActive ?? true;
      const ev = rec.evidence[0];
      if (ev) {
        ev.evidence.sectionId = input.sectionId;
        ev.sectionHeading = input.heading;
      }
      return rec;
    };

    const secWindow = crypto.randomUUID();
    const secEligibility = crypto.randomUUID();

    // 1. Same-document 7-day vs 14-day across distinct sections -> 1 contradiction
    const c7 = makeWithSection({
      documentId: docId,
      filename: "Refund Policy.docx",
      sectionId: secWindow,
      heading: "Refund Window",
      category: "deadline",
      statement: "Customers may request a refund within 7 calendar days of the purchase date.",
      quote: "Customers may request a refund within 7 calendar days of the purchase date.",
    });
    const c14 = makeWithSection({
      documentId: docId,
      filename: "Refund Policy.docx",
      sectionId: secEligibility,
      heading: "Eligibility",
      category: "requirement",
      statement:
        "A customer is eligible to request a refund when submitted within the 14-calendar-day refund window.",
      quote:
        "A customer is eligible to request a refund when the request is submitted within the 14-calendar-day refund window and the purchase can be verified.",
    });
    const internal = detectActiveContradictions({ claims: [c7, c14] });
    expect(internal).toHaveLength(1);
    expect(internal[0]?.conflictField).toBe("duration");
    expect(internal[0]?.rationale).toContain("Refund Window");
    expect(internal[0]?.rationale).toContain("Eligibility");

    // 2. Identical durations -> 0 contradictions
    const c7Copy = makeWithSection({
      documentId: docId,
      filename: "Refund Policy.docx",
      sectionId: secEligibility,
      heading: "Eligibility",
      statement: "Customers may request a refund within 7 calendar days of purchase.",
      quote: "Customers may request a refund within 7 calendar days of purchase.",
    });
    expect(detectActiveContradictions({ claims: [c7, c7Copy] })).toHaveLength(0);

    // 3. Same section ID -> 0 contradictions
    const c14SameSec = makeWithSection({
      documentId: docId,
      filename: "Refund Policy.docx",
      sectionId: secWindow,
      heading: "Refund Window",
      statement: "Customers may request a refund within 14 calendar days of purchase.",
      quote: "Customers may request a refund within 14 calendar days of purchase.",
    });
    expect(detectActiveContradictions({ claims: [c7, c14SameSec] })).toHaveLength(0);

    // 4. Different jurisdictions (US vs EU) -> 0 contradictions
    const cUs = makeWithSection({
      documentId: docId,
      filename: "Refund Policy.docx",
      sectionId: secWindow,
      heading: "US Policy",
      statement: "In the United States, customers may request a refund within 7 calendar days.",
      quote: "In the United States, customers may request a refund within 7 calendar days.",
    });
    const cEu = makeWithSection({
      documentId: docId,
      filename: "Refund Policy.docx",
      sectionId: secEligibility,
      heading: "EU Policy",
      statement: "In the European Union, customers may request a refund within 14 calendar days.",
      quote: "In the European Union, customers may request a refund within 14 calendar days.",
    });
    expect(detectActiveContradictions({ claims: [cUs, cEu] })).toHaveLength(0);

    // 5. Explicit exception -> 0 contradictions
    const cExc = makeWithSection({
      documentId: docId,
      filename: "Refund Policy.docx",
      sectionId: secEligibility,
      heading: "Exceptions",
      category: "condition_exception",
      statement:
        "Except for defective items, customers may request a refund within 14 calendar days.",
      quote: "Except for defective items, customers may request a refund within 14 calendar days.",
    });
    expect(detectActiveContradictions({ claims: [c7, cExc] })).toHaveLength(0);

    // 6. Different customer/product scopes (Enterprise vs Consumer) -> 0 contradictions
    const cEnt = makeWithSection({
      documentId: docId,
      filename: "Refund Policy.docx",
      sectionId: secWindow,
      heading: "Enterprise",
      statement: "Enterprise customers may request a refund within 30 calendar days.",
      quote: "Enterprise customers may request a refund within 30 calendar days.",
    });
    const cCons = makeWithSection({
      documentId: docId,
      filename: "Refund Policy.docx",
      sectionId: secEligibility,
      heading: "Consumer",
      statement: "Consumer customers may request a refund within 7 calendar days.",
      quote: "Consumer customers may request a refund within 7 calendar days.",
    });
    expect(detectActiveContradictions({ claims: [cEnt, cCons] })).toHaveLength(0);

    // 7. Historical vs active -> 0 contradictions
    const cHist = makeWithSection({
      documentId: docId,
      filename: "Refund Policy.docx",
      sectionId: secWindow,
      heading: "Refund Window",
      statement: "Customers may request a refund within 7 calendar days.",
      quote: "Customers may request a refund within 7 calendar days.",
      temporalStatus: "historical",
      isActive: false,
    });
    expect(detectActiveContradictions({ claims: [cHist, c14] })).toHaveLength(0);

    // 8. Cross-document contradiction regression (Policy v2 14 days vs FAQ 7 days)
    const faq7 = makeWithSection({
      documentId: otherDocId,
      filename: "Refund FAQ.docx",
      sectionId: crypto.randomUUID(),
      heading: "FAQ",
      category: "deadline",
      statement: "Customers may request a refund within 7 calendar days of their purchase date.",
      quote: "You may request a refund within 7 calendar days of your purchase date.",
    });
    const cross = detectActiveContradictions({ claims: [c14, faq7] });
    expect(cross).toHaveLength(1);
    expect(cross[0]?.conflictField).toBe("duration");
  });

  it("parses compound English durations accurately (forty-five days, thirty-five, twenty-one)", () => {
    const fortyFive = extractDurationSignals(
      "An appeal must be preferred within a period of forty-five days from the date of the order.",
    );
    expect(fortyFive).toHaveLength(1);
    expect(fortyFive[0]?.amount).toBe(45);
    expect(fortyFive[0]?.formattedValue).toBe("45 days");

    const thirtyFive = extractDurationSignals("Submitted within thirty-five calendar days.");
    expect(thirtyFive[0]?.amount).toBe(35);
    expect(thirtyFive[0]?.formattedValue).toBe("35 calendar days");

    const twentyOne = extractDurationSignals("Notice period is twenty-one business days.");
    expect(twentyOne[0]?.amount).toBe(21);
    expect(twentyOne[0]?.formattedValue).toBe("21 business days");
  });

  it("suppresses non-conflicting same-document statutory provisions (CP Act 2019 regression)", () => {
    const cpDocId = crypto.randomUUID();

    const makeCpClaim = (input: {
      heading: string;
      category?: ClaimCategory;
      subject: string;
      predicate: string;
      statement: string;
      quote: string;
    }): ClaimDetailRecord => {
      const rec = makeClaimDetail({
        documentId: cpDocId,
        documentFilename: "CP Act 2019.pdf",
        category: input.category ?? "deadline",
        claimStatement: input.statement,
        subject: input.subject,
        predicate: input.predicate,
        objectValue: input.statement,
        quote: input.quote,
      });
      rec.claim.temporalStatus = "current";
      rec.claim.isActive = true;
      const ev = rec.evidence[0];
      if (ev) {
        ev.evidence.sectionId = crypto.randomUUID();
        ev.sectionHeading = input.heading;
      }
      return rec;
    };

    // 1. Appeal from National Commission to Supreme Court (30 days) vs District Commission to State Commission (45 days)
    const nationalAppeal = makeCpClaim({
      heading: "CHAPTER IV",
      category: "permission",
      subject: "Any person aggrieved by an order made by the National Commission",
      predicate: "may prefer an appeal",
      statement:
        "Any person aggrieved by an order made by the National Commission may prefer an appeal to the Supreme Court within thirty days.",
      quote:
        "Any person aggrieved by an order made by the National Commission may prefer an appeal against such order to the Supreme Court within thirty days.",
    });
    const districtAppeal = makeCpClaim({
      heading: "CHAPTER IV",
      category: "permission",
      subject: "Aggrieved person",
      predicate: "may prefer an appeal",
      statement:
        "Any person aggrieved by an order made by the District Commission may prefer an appeal to the State Commission within forty-five days.",
      quote:
        "Any person aggrieved by an order made by the District Commission may prefer an appeal against such order to the State Commission within forty-five days.",
    });
    expect(detectActiveContradictions({ claims: [nationalAppeal, districtAppeal] })).toHaveLength(
      0,
    );

    // 2. State Commission delayed appeal (45 days) vs Supreme Court delayed appeal (30 days)
    const stateDelayed = makeCpClaim({
      heading: "CHAPTER IV",
      category: "permission",
      subject: "State Commission",
      predicate: "may entertain delayed appeal",
      statement:
        "The State Commission may entertain an appeal after the expiry of the forty-five day period.",
      quote:
        "The State Commission may entertain an appeal after the expiry of the said period of forty-five days.",
    });
    const scDelayed = makeCpClaim({
      heading: "CHAPTER IV",
      category: "permission",
      subject: "Supreme Court",
      predicate: "may entertain delayed appeal",
      statement:
        "The Supreme Court may entertain an appeal after the expiry of thirty days if satisfied.",
      quote: "The Supreme Court may entertain an appeal after the expiry of thirty days.",
    });
    expect(detectActiveContradictions({ claims: [stateDelayed, scDelayed] })).toHaveLength(0);

    // 3. Central Authority penalty (6 months) vs Commission order penalty (1 month)
    const authPenalty = makeCpClaim({
      heading: "OFFENCES AND PENALTIES",
      category: "penalty_consequence",
      subject: "Any person",
      predicate: "shall be punished with",
      statement:
        "Whoever fails to comply with any direction of the Central Authority under sections 20 and 21 shall be punished with imprisonment up to six months.",
      quote:
        "Whoever fails to comply with any direction of the Central Authority under sections 20 and 21 shall be punished with imprisonment up to six months.",
    });
    const commPenalty = makeCpClaim({
      heading: "CHAPTER IV",
      category: "penalty_consequence",
      subject: "Person failing to comply with an order",
      predicate: "shall be punishable with",
      statement:
        "Whoever fails to comply with any order made by the District Commission, State Commission, or National Commission shall be punishable with imprisonment for one month.",
      quote:
        "Whoever fails to comply with any order made by the District Commission, State Commission, or National Commission shall be punishable with imprisonment for one month.",
    });
    expect(detectActiveContradictions({ claims: [authPenalty, commPenalty] })).toHaveLength(0);

    // 4. Service of notice (30 days) vs Mediation (7 days)
    const noticeService = makeCpClaim({
      heading: "CHAPTER IV",
      category: "requirement",
      subject: "District Commission, State Commission, or National Commission",
      predicate: "shall make",
      statement:
        "Where notice was sent by registered post acknowledgment due, a declaration of due service shall be made after thirty days.",
      quote:
        "Where notice was sent by registered post acknowledgment due, a declaration of due service shall be made after thirty days.",
    });
    const mediation = makeCpClaim({
      heading: "MEDIATION",
      category: "requirement",
      subject: "District Commission, State Commission, or National Commission",
      predicate: "shall direct",
      statement:
        "The parties shall appear before the mediation cell within seven days of the referral.",
      quote:
        "The parties shall appear before the mediation cell within seven days of the referral.",
    });
    expect(detectActiveContradictions({ claims: [noticeService, mediation] })).toHaveLength(0);

    // 5. Disjoint explicit section citations (section 47 vs section 20)
    const sec47 = makeCpClaim({
      heading: "CHAPTER IV",
      subject: "Aggrieved person",
      predicate: "may file appeal",
      statement: "Under section 47, an appeal shall be filed within 30 days.",
      quote: "Under section 47, an appeal shall be filed within 30 days.",
    });
    const sec20 = makeCpClaim({
      heading: "CHAPTER IV",
      subject: "Aggrieved person",
      predicate: "may file appeal",
      statement: "Under section 20, an appeal shall be filed within 45 days.",
      quote: "Under section 20, an appeal shall be filed within 45 days.",
    });
    expect(detectActiveContradictions({ claims: [sec47, sec20] })).toHaveLength(0);
  });
});

describe("Gemini Semantic Fallback & Telemetry Verification", () => {
  const prevDocId = crypto.randomUUID();
  const newDocId = crypto.randomUUID();

  const makeAmbiguousPair = () => {
    const prev = makeClaimDetail({
      documentId: prevDocId,
      documentFilename: "Refund Policy.docx",
      category: "requirement",
      claimStatement: "Customers must submit the original packing slip with every refund request.",
      subject: "Customers",
      predicate: "must submit",
      objectValue: "original packing slip with refund request",
      quote: "Customers must submit the original packing slip with every refund request.",
    });
    const next = makeClaimDetail({
      documentId: newDocId,
      documentFilename: "Refund Policy.docx",
      category: "requirement",
      claimStatement:
        "Customers must upload a digital receipt photo and order ID for every refund request.",
      subject: "Customers",
      predicate: "must upload",
      objectValue: "digital receipt photo and order ID for refund request",
      quote: "Customers must upload a digital receipt photo and order ID for every refund request.",
    });
    return { prev, next };
  };

  it("does not call Gemini in live mode for straightforward deterministic numeric changes", async () => {
    let calls = 0;
    const detector = new PolicyChangeDetector({
      mode: "live",
      apiKey: "test-api-key-12345",
      modelName: "gemini-3.5-flash-lite",
      timeoutMs: 5000,
      maxOutputTokens: 1024,
      sdkClientFactory: () => ({
        models: {
          generateContent: () => {
            calls += 1;
            return Promise.reject(new Error("Should not be called"));
          },
        },
      }),
    });

    const prev = makeClaimDetail({
      documentId: prevDocId,
      documentFilename: "Refund Policy.docx",
      category: "deadline",
      claimStatement: "Customers may request a refund within 7 calendar days of purchase.",
      subject: "Customers",
      predicate: "may request refund within",
      objectValue: "7 calendar days",
      quote: "Customers may request a refund within 7 calendar days of purchase.",
    });
    const next = makeClaimDetail({
      documentId: newDocId,
      documentFilename: "Refund Policy.docx",
      category: "deadline",
      claimStatement: "Customers may request a refund within 14 calendar days of purchase.",
      subject: "Customers",
      predicate: "may request refund within",
      objectValue: "14 calendar days",
      quote: "Customers may request a refund within 14 calendar days of purchase.",
    });

    const result = await detector.detectChanges({ previousClaims: [prev], newClaims: [next] });
    expect(calls).toBe(0);
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]?.previousValue).toBe("7 calendar days");
    expect(result.changes[0]?.newValue).toBe("14 calendar days");
    expect(result.usageRecords).toHaveLength(0);
  });

  it("invokes Gemini for ambiguous pairs in live mode, validates with Zod, and records token telemetry", async () => {
    let calls = 0;
    const detector = new PolicyChangeDetector({
      mode: "live",
      apiKey: "test-api-key-12345",
      modelName: "gemini-3.5-flash-lite",
      timeoutMs: 5000,
      maxOutputTokens: 1024,
      sdkClientFactory: () => ({
        models: {
          generateContent: () => {
            calls += 1;
            return Promise.resolve({
              text: JSON.stringify({
                isMaterialRuleChange: true,
                changeType: "modified",
                significance: "medium",
                affectedConcept: "refund proof of purchase",
                direction: "changed",
                explanation:
                  "Changed required proof from physical packing slip to digital receipt photo and order ID.",
              }),
              usageMetadata: {
                promptTokenCount: 180,
                candidatesTokenCount: 45,
                totalTokenCount: 225,
              },
            });
          },
        },
      }),
    });

    const { prev, next } = makeAmbiguousPair();
    const result = await detector.detectChanges({ previousClaims: [prev], newClaims: [next] });
    expect(calls).toBe(1);
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]?.changeType).toBe("modified");
    expect(result.changes[0]?.significance).toBe("medium");
    expect(result.usageRecords).toHaveLength(1);
    expect(result.usageRecords[0]?.usageSource).toBe("provider_reported");
    expect(result.usageRecords[0]?.inputTokens).toBe(180);
    expect(result.usageRecords[0]?.outputTokens).toBe(45);
    expect(result.usageRecords[0]?.requestStatus).toBe("succeeded");
  });

  it("fails safely as ambiguous without fabricating a rule change on invalid Gemini JSON or schema mismatch", async () => {
    const detector = new PolicyChangeDetector({
      mode: "live",
      apiKey: "test-api-key-12345",
      modelName: "gemini-3.5-flash-lite",
      timeoutMs: 5000,
      maxOutputTokens: 1024,
      sdkClientFactory: () => ({
        models: {
          generateContent: () =>
            Promise.resolve({
              text: JSON.stringify({ isMaterialRuleChange: "invalid-boolean" }),
              usageMetadata: {
                promptTokenCount: 100,
                candidatesTokenCount: 10,
                totalTokenCount: 110,
              },
            }),
        },
      }),
    });

    const { prev, next } = makeAmbiguousPair();
    const result = await detector.detectChanges({ previousClaims: [prev], newClaims: [next] });
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]?.changeType).toBe("ambiguous");
    expect(result.changes[0]?.explanation).toMatch(/could not be validated/i);
    expect(result.usageRecords).toHaveLength(1);
  });

  it("fails safely without fabricating findings on provider error and never calls SDK in mock mode", async () => {
    let mockCalls = 0;
    const mockDetector = new PolicyChangeDetector({
      mode: "mock",
      apiKey: "test-api-key-12345",
      modelName: "gemini-3.5-flash-lite",
      timeoutMs: 5000,
      maxOutputTokens: 1024,
      sdkClientFactory: () => ({
        models: {
          generateContent: () => {
            mockCalls += 1;
            return Promise.reject(new Error("Should not call SDK in mock mode"));
          },
        },
      }),
    });

    const { prev, next } = makeAmbiguousPair();
    const mockRes = await mockDetector.detectChanges({ previousClaims: [prev], newClaims: [next] });
    expect(mockCalls).toBe(0);
    expect(mockRes.changes).toHaveLength(1);
    expect(mockRes.changes[0]?.changeType).toBe("ambiguous");

    const failingDetector = new PolicyChangeDetector({
      mode: "live",
      apiKey: "test-api-key-12345",
      modelName: "gemini-3.5-flash-lite",
      timeoutMs: 5000,
      maxOutputTokens: 1024,
      sdkClientFactory: () => ({
        models: {
          generateContent: () => Promise.reject(new Error("503 Service Unavailable")),
        },
      }),
    });
    const failRes = await failingDetector.detectChanges({
      previousClaims: [prev],
      newClaims: [next],
    });
    expect(failRes.changes).toHaveLength(1);
    expect(failRes.changes[0]?.changeType).toBe("ambiguous");
    expect(failRes.usageRecords).toHaveLength(1);
    expect(failRes.usageRecords[0]?.requestStatus).toBe("failed");
  });
});
