import crypto from "node:crypto";
import path from "node:path";
import { config as loadDotenv } from "dotenv";
import { eq, sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { createDatabaseClient } from "../db/client.js";
import { DrizzleRemediationRepository } from "../db/remediation-repository.js";
import {
  remediationProposalApprovals,
  remediationProposalEvents,
  remediationProposals,
} from "../db/remediation-schema.js";
import {
  aiUsageRecords,
  changeAnalyses,
  claimChanges,
  claims,
  documents,
  documentSections,
  extractionRuns,
  impactFindings,
  parseAttempts,
} from "../db/schema.js";
import { createTenantAwareDatabaseProxy, runWithTenantScope } from "../db/tenant-context.js";
import { RemediationWorker } from "../jobs/remediation-worker.js";
import { createDatabaseTenantRunner, type AuthContext } from "../middleware/auth.js";
import {
  canonicalJsonStringify,
  hashContextSnapshot,
  hashOriginalText,
  hashProposalContent,
} from "../remediation/hash.js";
import {
  RemediationGenerationError,
  RemediationProposalGenerator,
} from "../remediation/proposal-generator.js";
import { validateRemediationProposal } from "../remediation/proposal-validator.js";
import {
  getBuiltInSkill,
  isSkillEligibleForClassification,
  listBuiltInSkills,
} from "../remediation/skill-registry.js";
import { RemediationService } from "../services/remediation-service.js";

loadDotenv({ path: path.resolve(import.meta.dirname, "../../../../.env"), quiet: true });

const DATABASE_URL = process.env.DATABASE_URL;
const RUN_PG_TESTS = Boolean(DATABASE_URL && process.env.TESSIVRA_RUN_PG_TESTS === "1");

describe("Phase 10 — Declarative Skill Registry, Hashing & Validators (Unit)", () => {
  it("exposes exactly two built-in declarative skills with strict classification eligibility", () => {
    const skills = listBuiltInSkills();
    expect(skills).toHaveLength(2);
    expect(skills.map((s) => s.id)).toEqual([
      "update_document_section_value",
      "flag_document_for_review",
    ]);
    expect(getBuiltInSkill("arbitrary_code_exec")).toBeNull();

    expect(
      isSkillEligibleForClassification("update_document_section_value", "confirmed_outdated"),
    ).toBe(true);
    expect(
      isSkillEligibleForClassification("update_document_section_value", "potentially_affected"),
    ).toBe(false);
    expect(
      isSkillEligibleForClassification("flag_document_for_review", "potentially_affected"),
    ).toBe(true);
    expect(isSkillEligibleForClassification("flag_document_for_review", "related_unaffected")).toBe(
      false,
    );
  });

  it("computes deterministic canonical SHA-256 hashes invariant to key order", () => {
    expect(canonicalJsonStringify({ b: 2, a: 1 })).toBe('{"a":1,"b":2}');
    expect(hashContextSnapshot({ b: 2, a: 1 })).toBe(hashContextSnapshot({ a: 1, b: 2 }));

    const base = {
      skillId: "update_document_section_value" as const,
      skillVersion: "1.0.0",
      targetDocumentId: crypto.randomUUID(),
      targetDocumentVersion: 1,
      targetParseAttemptId: crypto.randomUUID(),
      targetSectionId: crypto.randomUUID(),
      originalText: "Refund window is 7 calendar days.",
      proposedText: "Refund window is 14 calendar days.",
      rationale: "Align with updated Refund Policy v2.",
      recommendedReview: null,
      evidenceSnapshot: {
        findingId: crypto.randomUUID(),
        findingClassification: "confirmed_outdated",
        previousValue: "7 calendar days",
        newValue: "14 calendar days",
        previousPolicyQuotes: ["7 calendar days"],
        updatedPolicyQuotes: ["14 calendar days"],
        affectedDocumentQuotes: ["7 calendar days"],
        targetDocumentFilename: "Support SOP.docx",
        targetSectionHeading: "Refund Window",
        targetSectionPath: ["Refund Window"],
        referencedClaimIds: [],
      },
      evidenceClaimIds: ["b", "a"],
    };

    const h1 = hashProposalContent(base);
    const h2 = hashProposalContent({ ...base, evidenceClaimIds: ["a", "b"] });
    const h3 = hashProposalContent({ ...base, proposedText: "Refund window is 30 calendar days." });
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
  });

  it("validates exact 7->14 day replacement and rejects bad anchor, missing/foreign evidence, stale version, and wrong skill", () => {
    const docId = crypto.randomUUID();
    const parseId = crypto.randomUUID();
    const claimId = crypto.randomUUID();
    const foreignClaimId = crypto.randomUUID();
    const orig = "Customers may request a refund within 7 calendar days of purchase.";
    const updated = "Customers may request a refund within 14 calendar days of purchase.";

    const passed = validateRemediationProposal({
      skillId: "update_document_section_value",
      organizationId: "org-a",
      targetDocumentId: docId,
      targetParseAttemptId: parseId,
      targetDocumentVersion: 1,
      targetSectionId: crypto.randomUUID(),
      currentDocumentActiveParseAttemptId: parseId,
      currentDocumentVersion: 1,
      currentSectionContent: orig,
      currentSectionContentHash: hashOriginalText(orig),
      findingDocumentId: docId,
      findingClassification: "confirmed_outdated",
      previousValue: "7 calendar days",
      newValue: "14 calendar days",
      allowedEvidenceClaimIds: new Set([claimId]),
      originalText: orig,
      originalTextHash: hashOriginalText(orig),
      proposedText: updated,
      evidenceClaimIds: [claimId],
    });
    expect(passed.status).toBe("passed");
    expect(passed.issues).toHaveLength(0);

    // Bad anchor
    const badAnchor = validateRemediationProposal({
      skillId: "update_document_section_value",
      organizationId: "org-a",
      targetDocumentId: docId,
      targetParseAttemptId: parseId,
      targetDocumentVersion: 1,
      targetSectionId: crypto.randomUUID(),
      currentDocumentActiveParseAttemptId: parseId,
      currentDocumentVersion: 1,
      currentSectionContent: orig,
      currentSectionContentHash: hashOriginalText(orig),
      findingDocumentId: docId,
      findingClassification: "confirmed_outdated",
      previousValue: "7 calendar days",
      newValue: "14 calendar days",
      allowedEvidenceClaimIds: new Set([claimId]),
      originalText: "Fabricated sentence not in document.",
      originalTextHash: hashOriginalText("Fabricated sentence not in document."),
      proposedText: updated,
      evidenceClaimIds: [claimId],
    });
    expect(badAnchor.status).toBe("failed");
    expect(badAnchor.issues.some((i) => i.startsWith("ANCHOR_MISMATCH:"))).toBe(true);

    // Cross-tenant / foreign claim ID
    const foreignEv = validateRemediationProposal({
      skillId: "update_document_section_value",
      organizationId: "org-a",
      targetDocumentId: docId,
      targetParseAttemptId: parseId,
      targetDocumentVersion: 1,
      targetSectionId: crypto.randomUUID(),
      currentDocumentActiveParseAttemptId: parseId,
      currentDocumentVersion: 1,
      currentSectionContent: orig,
      currentSectionContentHash: hashOriginalText(orig),
      findingDocumentId: docId,
      findingClassification: "confirmed_outdated",
      previousValue: "7 calendar days",
      newValue: "14 calendar days",
      allowedEvidenceClaimIds: new Set([claimId]),
      crossTenantEvidenceClaimIds: new Set([foreignClaimId]),
      originalText: orig,
      originalTextHash: hashOriginalText(orig),
      proposedText: updated,
      evidenceClaimIds: [foreignClaimId],
    });
    expect(foreignEv.status).toBe("failed");
    expect(foreignEv.issues.some((i) => i.startsWith("EVIDENCE_INVALID:"))).toBe(true);

    // Stale document version
    const stale = validateRemediationProposal({
      skillId: "update_document_section_value",
      organizationId: "org-a",
      targetDocumentId: docId,
      targetParseAttemptId: parseId,
      targetDocumentVersion: 1,
      targetSectionId: crypto.randomUUID(),
      currentDocumentActiveParseAttemptId: parseId,
      currentDocumentVersion: 2,
      currentSectionContent: orig,
      currentSectionContentHash: hashOriginalText(orig),
      findingDocumentId: docId,
      findingClassification: "confirmed_outdated",
      previousValue: "7 calendar days",
      newValue: "14 calendar days",
      allowedEvidenceClaimIds: new Set([claimId]),
      originalText: orig,
      originalTextHash: hashOriginalText(orig),
      proposedText: updated,
      evidenceClaimIds: [claimId],
    });
    expect(stale.status).toBe("failed");
    expect(stale.issues.some((i) => i.startsWith("PROPOSAL_STALE:"))).toBe(true);

    // flag_document_for_review must NEVER emit replacement text
    const badFlag = validateRemediationProposal({
      skillId: "flag_document_for_review",
      organizationId: "org-a",
      targetDocumentId: docId,
      targetParseAttemptId: parseId,
      targetDocumentVersion: 1,
      targetSectionId: null,
      currentDocumentActiveParseAttemptId: parseId,
      currentDocumentVersion: 1,
      currentSectionContent: null,
      currentSectionContentHash: null,
      findingDocumentId: docId,
      findingClassification: "potentially_affected",
      previousValue: "7 calendar days",
      newValue: "14 calendar days",
      allowedEvidenceClaimIds: new Set([claimId]),
      originalText: null,
      originalTextHash: null,
      proposedText: "Unauthorized replacement",
      evidenceClaimIds: [claimId],
    });
    expect(badFlag.status).toBe("failed");
    expect(badFlag.issues.some((i) => i.startsWith("SCOPE_UNEXPECTED_REPLACEMENT:"))).toBe(true);
  });

  it("generates deterministic mock proposals for both skills without calling Gemini", async () => {
    const gen = new RemediationProposalGenerator({
      mode: "mock",
      apiKey: "",
      modelName: "gemini-2.5-flash",
      timeoutMs: 5000,
    });
    const claimId = crypto.randomUUID();
    const baseCtx = {
      skillVersion: "1.0.0",
      targetDocumentFilename: "Support SOP.docx",
      targetSectionHeading: "Refund Window",
      targetSectionContent: "Agents honor refund requests within 7 calendar days of purchase.",
      previousValue: "7 calendar days",
      newValue: "14 calendar days",
      reason: "Policy updated from 7 calendar days to 14 calendar days.",
      recommendedAction: "Update the SOP refund window.",
      evidenceSnapshot: {
        findingId: crypto.randomUUID(),
        findingClassification: "confirmed_outdated",
        previousValue: "7 calendar days",
        newValue: "14 calendar days",
        previousPolicyQuotes: ["7 calendar days"],
        updatedPolicyQuotes: ["14 calendar days"],
        affectedDocumentQuotes: ["7 calendar days"],
        targetDocumentFilename: "Support SOP.docx",
        targetSectionHeading: "Refund Window",
        targetSectionPath: ["Refund Window"],
        referencedClaimIds: [claimId],
      },
      allowedEvidenceClaimIds: [claimId],
    };

    const replacement = await gen.generate({
      ...baseCtx,
      skillId: "update_document_section_value",
      findingClassification: "confirmed_outdated",
    });
    expect(replacement.proposedText).toContain("14 calendar days");
    expect(replacement.proposedText).not.toContain("7 calendar days");

    const reviewFlag = await gen.generate({
      ...baseCtx,
      skillId: "flag_document_for_review",
      findingClassification: "potentially_affected",
    });
    expect(reviewFlag.proposedText).toBeNull();
    expect(reviewFlag.recommendedReview).toBeTruthy();
  });

  it("does not retry non-retryable malformed JSON errors and attaches failed usage telemetry", async () => {
    let calls = 0;
    const gen = new RemediationProposalGenerator({
      mode: "live",
      apiKey: "fake-key-for-unit-test",
      modelName: "gemini-2.5-flash",
      timeoutMs: 5000,
      sdkClientFactory: () => ({
        models: {
          generateContent: () => {
            calls += 1;
            return Promise.resolve({ text: "not valid json {" });
          },
        },
      }),
    });

    const claimId = crypto.randomUUID();
    await expect(
      gen.generate({
        skillId: "flag_document_for_review",
        skillVersion: "1.0.0",
        targetDocumentFilename: "SOP.docx",
        targetSectionHeading: "Section 1",
        targetSectionContent: "Sample text.",
        findingClassification: "potentially_affected",
        previousValue: "7 days",
        newValue: "14 days",
        reason: "Changed rule.",
        recommendedAction: "Review.",
        evidenceSnapshot: {
          findingId: crypto.randomUUID(),
          findingClassification: "potentially_affected",
          previousValue: "7 days",
          newValue: "14 days",
          previousPolicyQuotes: [],
          updatedPolicyQuotes: [],
          affectedDocumentQuotes: [],
          targetDocumentFilename: "SOP.docx",
          targetSectionHeading: "Section 1",
          targetSectionPath: ["Section 1"],
          referencedClaimIds: [claimId],
        },
        allowedEvidenceClaimIds: [claimId],
      }),
    ).rejects.toThrow(RemediationGenerationError);
    // Permanent malformed output MUST fail fast without retrying
    expect(calls).toBe(1);
  });
});

describe.skipIf(!RUN_PG_TESTS)(
  "Phase 10 — PostgreSQL RLS, Hash-Bound Approvals, Self-Approval Guard, Supersession & API",
  () => {
    let dbClient: ReturnType<typeof createDatabaseClient>;
    const createdOrgs: string[] = [];

    beforeAll(() => {
      if (!DATABASE_URL) throw new Error("DATABASE_URL is required");
      dbClient = createDatabaseClient(DATABASE_URL);
    });

    afterAll(async () => {
      for (const orgId of createdOrgs) {
        await runWithTenantScope(dbClient.db, orgId, async () => {
          await dbClient.db
            .delete(remediationProposalEvents)
            .where(eq(remediationProposalEvents.organizationId, orgId));
          await dbClient.db
            .delete(remediationProposalApprovals)
            .where(eq(remediationProposalApprovals.organizationId, orgId));
          await dbClient.db
            .delete(remediationProposals)
            .where(eq(remediationProposals.organizationId, orgId));
          await dbClient.db.delete(impactFindings).where(eq(impactFindings.organizationId, orgId));
          await dbClient.db.delete(changeAnalyses).where(eq(changeAnalyses.organizationId, orgId));
          await dbClient.db.delete(claims).where(eq(claims.organizationId, orgId));
          await dbClient.db.delete(documents).where(eq(documents.organizationId, orgId));
        }).catch(() => undefined);
      }
      await dbClient.pool.end();
    });

    it("enforces FORCE ROW LEVEL SECURITY and policies on all 3 Phase 10 tables", async () => {
      const rlsResult = await dbClient.db.execute(sql`
        SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname IN (
            'remediation_proposals',
            'remediation_proposal_approvals',
            'remediation_proposal_events'
          )
        ORDER BY c.relname
      `);
      expect(rlsResult.rows).toHaveLength(3);
      for (const row of rlsResult.rows) {
        expect(row.rls_enabled).toBe(true);
        expect(row.rls_forced).toBe(true);
      }
    });

    it("executes full Refund SOP 7d->14d proposal lifecycle, self-approval block, hash check, supersession, manual apply, and cross-tenant isolation", async () => {
      const nonce = crypto.randomUUID().slice(0, 8);
      const orgA = `org-p10-a-${nonce}`;
      const orgB = `org-p10-b-${nonce}`;
      createdOrgs.push(orgA, orgB);

      const dbProxy = createTenantAwareDatabaseProxy(dbClient.db);
      const repo = new DrizzleRemediationRepository(dbProxy);
      const generator = new RemediationProposalGenerator({
        mode: "mock",
        apiKey: "",
        modelName: "gemini-2.5-flash",
        timeoutMs: 5000,
      });
      const worker = new RemediationWorker({
        repository: repo,
        generator,
        runInOrgScope: (orgId, fn) => runWithTenantScope(dbClient.db, orgId, fn),
      });

      const service = new RemediationService({
        repository: repo,
        queue: {
          enqueue: async (payload) => {
            await worker.processJob(payload);
            return `mock-job-${payload.proposalId}`;
          },
        },
        modelName: "gemini-2.5-flash",
        aiMode: "mock",
        allowSelfApproval: false,
      });

      // Seed minimal org A documents, parse attempts, extraction runs, claims, analysis, and finding
      const seeded = await runWithTenantScope(dbClient.db, orgA, async () => {
        const makeSeedDoc = async (filename: string) => {
          const [doc] = await dbClient.db
            .insert(documents)
            .values({
              organizationId: orgA,
              filename,
              mimeType: "text/plain",
              sizeBytes: 100,
              storageKey: `${crypto.randomUUID()}.txt`,
              contentHash: crypto.randomBytes(32).toString("hex"),
              status: "parsed",
              parseGeneration: 1,
              extractionGeneration: 1,
              versionNumber: 1,
            })
            .returning();
          if (!doc) throw new Error("Failed to seed document");
          const [pa] = await dbClient.db
            .insert(parseAttempts)
            .values({
              documentId: doc.id,
              jobGeneration: 1,
              attemptNumber: 1,
              executionStatus: "succeeded",
              isPublished: true,
            })
            .returning();
          if (!pa) throw new Error("Failed to seed parseAttempt");
          const [run] = await dbClient.db
            .insert(extractionRuns)
            .values({
              documentId: doc.id,
              parseAttemptId: pa.id,
              jobGeneration: 1,
              attemptNumber: 1,
              executionStatus: "succeeded",
              aiMode: "mock",
              modelName: "gemini-2.5-flash",
              sectionsSignature: crypto.randomBytes(32).toString("hex"),
              isPublished: true,
            })
            .returning();
          if (!run) throw new Error("Failed to seed extractionRun");
          await dbClient.db
            .update(documents)
            .set({ activeParseAttemptId: pa.id, activeExtractionRunId: run.id })
            .where(eq(documents.id, doc.id));
          return { doc, pa, run };
        };

        const polV1 = await makeSeedDoc("Refund Policy v1.txt");
        const polV2 = await makeSeedDoc("Refund Policy v2.txt");
        const sop = await makeSeedDoc("Support SOP.txt");

        const sopContent = "Support agents approve refunds within 7 calendar days of purchase.";
        const [sopSection] = await dbClient.db
          .insert(documentSections)
          .values({
            documentId: sop.doc.id,
            parseAttemptId: sop.pa.id,
            ordinal: 0,
            heading: "Refund Window",
            headingLevel: 1,
            sectionPath: ["Refund Window"],
            content: sopContent,
            pageNo: 1,
            pageEnd: 1,
            anchor: {
              kind: "structured_node",
              sectionPath: ["Refund Window"],
              itemType: "text",
              doclingItemRef: null,
            },
            contentHash: hashOriginalText(sopContent),
          })
          .returning();

        if (!sopSection) throw new Error("Failed to seed sopSection");
        const [sopClaim] = await dbClient.db
          .insert(claims)
          .values({
            documentId: sop.doc.id,
            organizationId: orgA,
            parseAttemptId: sop.pa.id,
            extractionRunId: sop.run.id,
            category: "requirement",
            claimStatement: sopContent,
            subject: "Support agents",
            predicate: "approve refunds within",
            objectValue: "7 calendar days",
            conditions: [],
            claimFingerprint: crypto.randomBytes(32).toString("hex"),
          })
          .returning();
        if (!sopClaim) throw new Error("Failed to seed sopClaim");

        const [analysis] = await dbClient.db
          .insert(changeAnalyses)
          .values({
            organizationId: orgA,
            previousDocumentId: polV1.doc.id,
            newDocumentId: polV2.doc.id,
            previousExtractionRunId: polV1.run.id,
            newExtractionRunId: polV2.run.id,
            analysisGeneration: 1,
            executionStatus: "succeeded",
            aiMode: "mock",
            modelName: "gemini-2.5-flash",
            comparisonSignature: crypto.randomBytes(32).toString("hex"),
          })
          .returning();
        if (!analysis) throw new Error("Failed to seed analysis");

        const [change] = await dbClient.db
          .insert(claimChanges)
          .values({
            analysisId: analysis.id,
            previousDocumentId: polV1.doc.id,
            newDocumentId: polV2.doc.id,
            changeType: "modified",
            significance: "high",
            affectedConcept: "Refund Period",
            changeField: "duration",
            previousValue: "7 calendar days",
            newValue: "14 calendar days",
            explanation: "Changed from 7 to 14 calendar days.",
            previousEvidence: [],
            newEvidence: [],
            changeFingerprint: crypto.randomBytes(32).toString("hex"),
          })
          .returning();
        if (!change) throw new Error("Failed to seed change");

        const [finding] = await dbClient.db
          .insert(impactFindings)
          .values({
            organizationId: orgA,
            analysisId: analysis.id,
            claimChangeId: change.id,
            affectedDocumentId: sop.doc.id,
            affectedClaimId: sopClaim.id,
            impactClassification: "confirmed_outdated",
            impactCategory: "deadline_shift",
            relationshipType: "direct",
            relationshipExplanation: "Direct 7-day rule match.",
            affectedTeams: ["Customer Support"],
            affectedProcesses: ["Refund Processing"],
            reason: "SOP still cites 7 calendar days instead of 14 calendar days.",
            recommendedAction: "Update SOP to 14 calendar days.",
            previousPolicyEvidence: [],
            updatedPolicyEvidence: [],
            affectedDocumentEvidence: [
              {
                sectionId: sopSection.id,
                sectionHeading: "Refund Window",
                sectionPath: ["Refund Window"],
                pageNo: 1,
                verbatimQuote: sopContent,
                anchor: sopSection.anchor,
              },
            ],
            findingFingerprint: crypto.randomBytes(32).toString("hex"),
          })
          .returning();

        if (!finding) throw new Error("Failed to seed finding");
        return { finding, sopDoc: sop.doc };
      });

      let currentAuth: AuthContext | null = null;
      const tenantRunner = createDatabaseTenantRunner(dbClient.db);
      const app = createApp({
        env: { CORS_ORIGIN: "http://localhost:5173" },
        checkDatabase: () =>
          Promise.resolve({
            connected: true,
            latencyMs: 1,
            pgvector: { installed: true, version: "0.8.0" },
          }),
        authResolver: () => Promise.resolve(currentAuth),
        tenantRunner,
        remediationService: service,
      });

      // 1. Unauthenticated rejected (401)
      expect((await request(app).get("/api/remediation/proposals")).status).toBe(401);

      // 2. Viewer can read, cannot run skill (403)
      currentAuth = {
        userId: `viewer-${nonce}`,
        userEmail: `viewer-${nonce}@test.local`,
        userName: "Viewer",
        organizationId: orgA,
        organizationName: "Org A",
        organizationSlug: orgA,
        role: "viewer",
        reviewerIdentity: `viewer-${nonce}@test.local`,
      };
      expect((await request(app).get("/api/remediation/skills")).status).toBe(200);
      expect(
        (
          await request(app).post("/api/remediation/proposals").send({
            findingId: seeded.finding.id,
            skillId: "update_document_section_value",
          })
        ).status,
      ).toBe(403);

      // 3. Requester (member) creates proposal v1 -> worker generates & validates
      currentAuth = {
        userId: `requester-${nonce}`,
        userEmail: `requester-${nonce}@test.local`,
        userName: "Requester",
        organizationId: orgA,
        organizationName: "Org A",
        organizationSlug: orgA,
        role: "member",
        reviewerIdentity: `requester-${nonce}@test.local`,
      };
      // Wrong skill rejected (400)
      expect(
        (
          await request(app).post("/api/remediation/proposals").send({
            findingId: seeded.finding.id,
            skillId: "flag_document_for_review",
          })
        ).status,
      ).toBe(400);

      const createRes = await request(app).post("/api/remediation/proposals").send({
        findingId: seeded.finding.id,
        skillId: "update_document_section_value",
      });
      expect(createRes.status).toBe(202);
      const proposalV1Id = (createRes.body as { proposal: { id: string } }).proposal.id;

      const detailRes = await request(app).get(`/api/remediation/proposals/${proposalV1Id}`);
      expect(detailRes.status).toBe(200);
      const detailBody = detailRes.body as {
        proposal: {
          status: string;
          validationStatus: string;
          proposedText: string;
          contentHash: string;
        };
        events: unknown[];
      };
      expect(detailBody.proposal.status).toBe("proposed");
      expect(detailBody.proposal.validationStatus).toBe("passed");
      expect(detailBody.proposal.proposedText).toContain("14 calendar days");
      expect(detailBody.proposal.contentHash).toMatch(/^[0-9a-f]{64}$/);
      expect(detailBody.events.length).toBeGreaterThanOrEqual(3);

      // Verify ai_usage_records recorded for this proposal
      const usageRows = await dbClient.db
        .select()
        .from(aiUsageRecords)
        .where(eq(aiUsageRecords.remediationProposalId, proposalV1Id));
      expect(usageRows).toHaveLength(1);

      // 4. Reviewer == requester -> self-approval blocked (403)
      currentAuth = {
        ...currentAuth,
        role: "reviewer",
      };
      expect(
        (
          await request(app)
            .post(`/api/remediation/proposals/${proposalV1Id}/approve`)
            .send({ expectedContentHash: detailBody.proposal.contentHash })
        ).status,
      ).toBe(403);

      // 5. Distinct reviewer with WRONG hash -> 409 conflict
      currentAuth = {
        userId: `reviewer-${nonce}`,
        userEmail: `reviewer-${nonce}@test.local`,
        userName: "Reviewer",
        organizationId: orgA,
        organizationName: "Org A",
        organizationSlug: orgA,
        role: "reviewer",
        reviewerIdentity: `reviewer-${nonce}@test.local`,
      };
      expect(
        (
          await request(app)
            .post(`/api/remediation/proposals/${proposalV1Id}/approve`)
            .send({ expectedContentHash: "0".repeat(64) })
        ).status,
      ).toBe(409);

      // 6. Distinct reviewer with EXACT hash -> approved (200)
      const approveRes = await request(app)
        .post(`/api/remediation/proposals/${proposalV1Id}/approve`)
        .send({ expectedContentHash: detailBody.proposal.contentHash, note: "Verified 14 days" });
      expect(approveRes.status).toBe(200);
      expect((approveRes.body as { proposal: { status: string } }).proposal.status).toBe(
        "approved",
      );

      // 7. Member role lacks proposal.apply -> 403
      currentAuth = {
        userId: `member-apply-${nonce}`,
        userEmail: `member-apply-${nonce}@test.local`,
        userName: "Member",
        organizationId: orgA,
        organizationName: "Org A",
        organizationSlug: orgA,
        role: "member",
        reviewerIdentity: `member-apply-${nonce}@test.local`,
      };
      expect(
        (
          await request(app)
            .post(`/api/remediation/proposals/${proposalV1Id}/mark-applied`)
            .send({ note: "Should be denied" })
        ).status,
      ).toBe(403);

      // Restore reviewer to mark manually applied -> manually_applied (200)
      currentAuth = {
        userId: `reviewer-${nonce}`,
        userEmail: `reviewer-${nonce}@test.local`,
        userName: "Reviewer",
        organizationId: orgA,
        organizationName: "Org A",
        organizationSlug: orgA,
        role: "reviewer",
        reviewerIdentity: `reviewer-${nonce}@test.local`,
      };
      const appliedRes = await request(app)
        .post(`/api/remediation/proposals/${proposalV1Id}/mark-applied`)
        .send({ note: "Updated in SOP doc manually" });
      expect(appliedRes.status).toBe(200);
      expect((appliedRes.body as { proposal: { status: string } }).proposal.status).toBe(
        "manually_applied",
      );

      // 7b. Direct repository immutability: late worker cannot overwrite finalized proposal
      const [currentProposal] = await dbClient.db
        .select()
        .from(remediationProposals)
        .where(eq(remediationProposals.id, proposalV1Id));
      expect(currentProposal).toBeDefined();
      const lateCtx = await runWithTenantScope(dbClient.db, orgA, () =>
        repo.assembleContext({
          organizationId: orgA,
          findingId: seeded.finding.id,
          skillId: "update_document_section_value",
        }),
      );
      const lateDraft = await generator.generate({
        skillId: lateCtx.skillId,
        skillVersion: lateCtx.skillVersion,
        targetDocumentFilename: lateCtx.targetDocumentFilename,
        targetSectionHeading: lateCtx.targetSectionHeading,
        targetSectionContent: lateCtx.targetSectionContent,
        findingClassification: lateCtx.findingClassification,
        previousValue: lateCtx.previousValue,
        newValue: lateCtx.newValue,
        reason: lateCtx.reason,
        recommendedAction: lateCtx.recommendedAction,
        evidenceSnapshot: lateCtx.evidenceSnapshot,
        allowedEvidenceClaimIds: lateCtx.allowedEvidenceClaimIds,
      });
      if (!currentProposal) throw new Error("Expected currentProposal to exist");
      await expect(
        runWithTenantScope(dbClient.db, orgA, () =>
          repo.completeProposalGeneration({
            proposal: currentProposal,
            context: lateCtx,
            draft: { ...lateDraft, proposedText: "TAMPERED TEXT" },
          }),
        ),
      ).rejects.toThrow(/generating/i);

      // 7c. ON DELETE RESTRICT prevents silently deleting proposals with audit/approval records
      await expect(
        runWithTenantScope(dbClient.db, orgA, () =>
          dbClient.db.delete(remediationProposals).where(eq(remediationProposals.id, proposalV1Id)),
        ),
      ).rejects.toThrow();

      // 7d. Concurrent approvals on v2: exactly 1 succeeds (200) and 1 conflicts (409)
      const createV2 = await request(app).post("/api/remediation/proposals").send({
        findingId: seeded.finding.id,
        skillId: "update_document_section_value",
      });
      expect(createV2.status).toBe(202);
      const v2Id = (createV2.body as { proposal: { id: string } }).proposal.id;
      const v2Detail = await request(app).get(`/api/remediation/proposals/${v2Id}`);
      const v2Hash = (v2Detail.body as { proposal: { contentHash: string } }).proposal.contentHash;
      expect(v2Hash).toMatch(/^[0-9a-f]{64}$/);

      // Two distinct reviewers race to approve v2 concurrently
      const reviewer1Auth: AuthContext = {
        userId: `r1-${nonce}`,
        userEmail: `r1-${nonce}@test.local`,
        userName: "Reviewer 1",
        organizationId: orgA,
        organizationName: "Org A",
        organizationSlug: orgA,
        role: "reviewer",
        reviewerIdentity: `r1-${nonce}@test.local`,
      };
      const [c1, c2] = await Promise.all([
        runWithTenantScope(dbClient.db, orgA, () =>
          repo.decideProposal({
            organizationId: orgA,
            proposalId: v2Id,
            decision: "approved",
            expectedContentHash: v2Hash,
            note: "Concurrent 1",
            reviewerIdentity: reviewer1Auth.reviewerIdentity,
            reviewerUserId: reviewer1Auth.userId,
            allowSelfApproval: false,
          }),
        ).then(
          () => 200,
          () => 409,
        ),
        runWithTenantScope(dbClient.db, orgA, () =>
          repo.decideProposal({
            organizationId: orgA,
            proposalId: v2Id,
            decision: "approved",
            expectedContentHash: v2Hash,
            note: "Concurrent 2",
            reviewerIdentity: `r2-${nonce}@test.local`,
            reviewerUserId: `r2-${nonce}`,
            allowSelfApproval: false,
          }),
        ).then(
          () => 200,
          () => 409,
        ),
      ]);
      expect([c1, c2].sort()).toEqual([200, 409]);

      // 7e. MEDIUM-3: Cannot reject an already-approved or manually_applied proposal
      const rejectApproved = await request(app)
        .post(`/api/remediation/proposals/${v2Id}/reject`)
        .send({ note: "Should be blocked", expectedContentHash: v2Hash });
      expect(rejectApproved.status).toBe(409);
      const rejectApplied = await request(app)
        .post(`/api/remediation/proposals/${proposalV1Id}/reject`)
        .send({ note: "Should be blocked" });
      expect(rejectApplied.status).toBe(409);

      // 7f. LOW-1: failProposalGeneration cannot overwrite finalized proposal
      await runWithTenantScope(dbClient.db, orgA, () =>
        repo.failProposalGeneration(orgA, v2Id, "LATE_FAIL", "Should be ignored"),
      );
      const [v2AfterLateFail] = await dbClient.db
        .select({ status: remediationProposals.status })
        .from(remediationProposals)
        .where(eq(remediationProposals.id, v2Id));
      expect(v2AfterLateFail?.status).toBe("approved");

      // 7g. LOW-2: Append-only DB triggers block direct UPDATE and DELETE on events & approvals
      const expectAppendOnlyError = async (promise: Promise<unknown>) => {
        let caught: unknown;
        try {
          await promise;
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeDefined();
        const cause = (caught as { cause?: { message?: string; code?: string } }).cause;
        expect(cause?.message ?? String(caught)).toMatch(/append-only/i);
        expect(cause?.code).toBe("23000");
      };
      await expectAppendOnlyError(
        dbClient.db.execute(
          sql`UPDATE remediation_proposal_events SET note = 'tampered' WHERE proposal_id = ${v2Id}`,
        ),
      );
      await expectAppendOnlyError(
        dbClient.db.execute(
          sql`DELETE FROM remediation_proposal_events WHERE proposal_id = ${v2Id}`,
        ),
      );
      await expectAppendOnlyError(
        dbClient.db.execute(
          sql`UPDATE remediation_proposal_approvals SET decision_note = 'tampered' WHERE proposal_id = ${v2Id}`,
        ),
      );
      await expectAppendOnlyError(
        dbClient.db.execute(
          sql`DELETE FROM remediation_proposal_approvals WHERE proposal_id = ${v2Id}`,
        ),
      );

      // 7h. HIGH: Stale transition MUST COMMIT on 409 (status = 'stale' + marked_stale event persisted)
      const createV3 = await request(app).post("/api/remediation/proposals").send({
        findingId: seeded.finding.id,
        skillId: "update_document_section_value",
      });
      expect(createV3.status).toBe(202);
      const v3Id = (createV3.body as { proposal: { id: string } }).proposal.id;
      const v3Detail = await request(app).get(`/api/remediation/proposals/${v3Id}`);
      const v3Hash = (v3Detail.body as { proposal: { contentHash: string } }).proposal.contentHash;
      // Bump target document version to simulate concurrent source edit
      await runWithTenantScope(dbClient.db, orgA, () =>
        dbClient.db
          .update(documents)
          .set({ versionNumber: 2 })
          .where(eq(documents.id, seeded.sopDoc.id)),
      );
      const staleAttempt1 = await request(app)
        .post(`/api/remediation/proposals/${v3Id}/approve`)
        .send({ expectedContentHash: v3Hash });
      expect(staleAttempt1.status).toBe(409);
      const [v3AfterStale] = await dbClient.db
        .select({ status: remediationProposals.status })
        .from(remediationProposals)
        .where(eq(remediationProposals.id, v3Id));
      expect(v3AfterStale?.status).toBe("stale");
      const staleEvents1 = await dbClient.db
        .select()
        .from(remediationProposalEvents)
        .where(eq(remediationProposalEvents.proposalId, v3Id));
      expect(staleEvents1.filter((e) => e.eventType === "marked_stale")).toHaveLength(1);
      // Repeated attempt returns 409 without duplicating marked_stale event
      const staleAttempt2 = await request(app)
        .post(`/api/remediation/proposals/${v3Id}/approve`)
        .send({ expectedContentHash: v3Hash });
      expect(staleAttempt2.status).toBe(409);
      const staleEvents2 = await dbClient.db
        .select()
        .from(remediationProposalEvents)
        .where(eq(remediationProposalEvents.proposalId, v3Id));
      expect(staleEvents2.filter((e) => e.eventType === "marked_stale")).toHaveLength(1);

      // 8. Cross-tenant isolation: Org B gets 404 & empty list
      currentAuth = {
        userId: `orgb-${nonce}`,
        userEmail: `orgb-${nonce}@test.local`,
        userName: "Org B Owner",
        organizationId: orgB,
        organizationName: "Org B",
        organizationSlug: orgB,
        role: "owner",
        reviewerIdentity: `orgb-${nonce}@test.local`,
      };
      expect((await request(app).get(`/api/remediation/proposals/${proposalV1Id}`)).status).toBe(
        404,
      );
      const orgBList = await request(app).get("/api/remediation/proposals");
      expect(orgBList.status).toBe(200);
      expect((orgBList.body as { items: unknown[] }).items).toHaveLength(0);
    }, 30_000);
  },
);
