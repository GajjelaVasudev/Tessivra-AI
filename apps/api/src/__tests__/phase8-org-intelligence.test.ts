import crypto from "node:crypto";
import path from "node:path";
import { config as loadDotenv } from "dotenv";
import { eq, sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { createDatabaseClient } from "../db/client.js";
import type { ClaimDetailRecord } from "../db/extraction-repository.js";
import { DrizzleOrgIntelligenceRepository } from "../db/org-intelligence-repository.js";
import {
  entityResolutionCandidates,
  governanceFindings,
  knowledgeEntities,
  knowledgeRelationshipReviewEvents,
  knowledgeRelationships,
  type DocumentRow,
  type KnowledgeEntityAliasRow,
  type KnowledgeEntityRow,
  type KnowledgeRelationshipRow,
} from "../db/schema.js";
import { createTenantAwareDatabaseProxy, runWithTenantScope } from "../db/tenant-context.js";
import type { DetectedClaimChange } from "../impact/change-detector.js";
import { analyzeOrganizationalImpact } from "../impact/impact-analyzer.js";
import { traverseOrganizationalDependencies } from "../knowledge/dependency-engine.js";
import {
  detectDuplicateEntityCandidates,
  normalizeOrgEntityName,
} from "../knowledge/entity-resolution.js";
import { detectGovernanceFindings } from "../knowledge/governance-engine.js";
import { createDatabaseTenantRunner, type AuthContext } from "../middleware/auth.js";
import { OrgIntelligenceService, toLifecycleLabel } from "../services/org-intelligence-service.js";

loadDotenv({ path: path.resolve(import.meta.dirname, "../../../../.env"), quiet: true });

const DATABASE_URL = process.env.DATABASE_URL;
const RUN_PG_TESTS = Boolean(DATABASE_URL && process.env.TESSIVRA_RUN_PG_TESTS === "1");

function makeEntity(
  overrides: Partial<KnowledgeEntityRow> & Pick<KnowledgeEntityRow, "canonicalName" | "entityType">,
): KnowledgeEntityRow {
  const now = new Date("2026-01-15T00:00:00.000Z");
  return {
    id: overrides.id ?? crypto.randomUUID(),
    organizationId: overrides.organizationId ?? "org-a",
    entityType: overrides.entityType,
    canonicalName: overrides.canonicalName,
    normalizedName: overrides.normalizedName ?? normalizeOrgEntityName(overrides.canonicalName),
    description: overrides.description ?? null,
    sourceDocumentId: overrides.sourceDocumentId ?? null,
    sourceReferences: overrides.sourceReferences ?? [],
    confidence: overrides.confidence ?? 0.9,
    verificationStatus: overrides.verificationStatus ?? "verified",
    validFrom: overrides.validFrom ?? null,
    validUntil: overrides.validUntil ?? null,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
  };
}

function makeAlias(
  entityId: string,
  alias: string,
  organizationId = "org-a",
): KnowledgeEntityAliasRow {
  return {
    id: crypto.randomUUID(),
    organizationId,
    entityId,
    alias,
    normalizedAlias: normalizeOrgEntityName(alias),
    source: "extracted",
    createdAt: new Date("2026-01-15T00:00:00.000Z"),
  };
}

function makeRel(
  overrides: Partial<KnowledgeRelationshipRow> &
    Pick<KnowledgeRelationshipRow, "relationType" | "sourceEntityId" | "targetEntityId">,
): KnowledgeRelationshipRow {
  const now = new Date("2026-01-15T00:00:00.000Z");
  return {
    id: overrides.id ?? crypto.randomUUID(),
    organizationId: overrides.organizationId ?? "org-a",
    relationType: overrides.relationType,
    sourceEntityId: overrides.sourceEntityId,
    targetEntityId: overrides.targetEntityId,
    sourceClaimId: overrides.sourceClaimId ?? null,
    targetClaimId: overrides.targetClaimId ?? null,
    sourceDocumentId: overrides.sourceDocumentId ?? null,
    targetDocumentId: overrides.targetDocumentId ?? null,
    evidenceId: overrides.evidenceId ?? null,
    status: overrides.status ?? "confirmed",
    confidence: overrides.confidence ?? 0.85,
    rationale: overrides.rationale ?? null,
    documentId: overrides.documentId ?? null,
    documentVersionNumber: overrides.documentVersionNumber ?? null,
    extractionRunId: overrides.extractionRunId ?? null,
    changeAnalysisId: overrides.changeAnalysisId ?? null,
    sectionId: overrides.sectionId ?? null,
    pageNo: overrides.pageNo ?? null,
    verbatimQuote: overrides.verbatimQuote ?? "Supported by policy evidence.",
    charStart: overrides.charStart ?? null,
    charEnd: overrides.charEnd ?? null,
    anchor: overrides.anchor ?? null,
    relationshipFingerprint:
      overrides.relationshipFingerprint ??
      crypto.createHash("sha256").update(crypto.randomUUID()).digest("hex"),
    validFrom: overrides.validFrom ?? null,
    validUntil: overrides.validUntil ?? null,
    observedAt: overrides.observedAt ?? now,
    supersededAt: overrides.supersededAt ?? null,
    reviewedBy: overrides.reviewedBy ?? null,
    reviewedAt: overrides.reviewedAt ?? null,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
  };
}

describe("Phase 8 — Entity Resolution", () => {
  it("normalizes punctuation, ampersands, and casing deterministically", () => {
    expect(normalizeOrgEntityName("Support & Billing Team!")).toBe("support and billing team");
    expect(normalizeOrgEntityName("  Refund   Policy  ")).toBe("refund policy");
  });

  it("detects duplicate team candidates via normalized name and alias matching", () => {
    const t1 = makeEntity({ entityType: "team", canonicalName: "Customer Support Team" });
    const t2 = makeEntity({ entityType: "team", canonicalName: "Customer Support" });
    const aliases = [makeAlias(t1.id, "Support Desk")];

    const candidates = detectDuplicateEntityCandidates({
      organizationId: "org-a",
      entities: [t1, t2],
      aliases,
    });

    expect(candidates.length).toBeGreaterThanOrEqual(1);
    expect(candidates[0]?.confidence).toBeGreaterThanOrEqual(0.7);
  });

  it("blocks fuzzy merging of person entities with similar names", () => {
    const p1 = makeEntity({ entityType: "person", canonicalName: "John Smith" });
    const p2 = makeEntity({ entityType: "person", canonicalName: "John Smyth" });

    const candidates = detectDuplicateEntityCandidates({
      organizationId: "org-a",
      entities: [p1, p2],
      aliases: [],
    });

    expect(candidates).toHaveLength(0);
  });

  it("blocks merging incompatible entity types such as system and policy", () => {
    const s = makeEntity({ entityType: "system_application", canonicalName: "Refund Portal" });
    const p = makeEntity({ entityType: "policy", canonicalName: "Refund Portal" });

    const candidates = detectDuplicateEntityCandidates({
      organizationId: "org-a",
      entities: [s, p],
      aliases: [],
    });

    expect(candidates).toHaveLength(0);
  });

  it("enforces tenant isolation when scanning candidates", () => {
    const a = makeEntity({
      organizationId: "org-a",
      entityType: "team",
      canonicalName: "Refund Ops",
    });
    const b = makeEntity({
      organizationId: "org-b",
      entityType: "team",
      canonicalName: "Refund Ops",
    });

    const candidates = detectDuplicateEntityCandidates({
      organizationId: "org-a",
      entities: [a, b],
      aliases: [],
    });

    expect(candidates).toHaveLength(0);
  });
});

describe("Phase 8 — Dependency Intelligence Engine", () => {
  it("traces multi-hop Refund Policy 7d→14d chain with confidence propagation", () => {
    const policy = makeEntity({ entityType: "policy", canonicalName: "Refund Policy" });
    const process = makeEntity({ entityType: "process", canonicalName: "Refund Processing" });
    const workflow = makeEntity({ entityType: "workflow", canonicalName: "Exception Escalation" });
    const team = makeEntity({ entityType: "team", canonicalName: "Support Team" });
    const system = makeEntity({
      entityType: "system_application",
      canonicalName: "Zendesk Support Portal",
    });

    const rels = [
      makeRel({
        relationType: "governs",
        sourceEntityId: policy.id,
        targetEntityId: process.id,
        confidence: 0.9,
        verbatimQuote: "Refund Policy governs Refund Processing (7 to 14 calendar days).",
      }),
      makeRel({
        relationType: "contains_workflow",
        sourceEntityId: process.id,
        targetEntityId: workflow.id,
        confidence: 0.8,
      }),
      makeRel({
        relationType: "uses_system",
        sourceEntityId: workflow.id,
        targetEntityId: system.id,
        confidence: 0.9,
      }),
      makeRel({
        relationType: "owns",
        sourceEntityId: team.id,
        targetEntityId: process.id,
        confidence: 1.0,
      }),
    ];

    const result = traverseOrganizationalDependencies({
      organizationId: "org-a",
      rootEntityId: policy.id,
      entities: [policy, process, workflow, team, system],
      relationships: rels,
      direction: "downstream",
      maxDepth: 4,
    });

    expect(result.directCount).toBe(1);
    expect(result.downstreamCount).toBeGreaterThanOrEqual(3);
    const systemPath = result.paths.find((p) => p.targetEntityId === system.id);
    expect(systemPath).toBeDefined();
    expect(systemPath?.depth).toBe(3);
    expect(systemPath?.propagatedConfidence).toBeCloseTo(0.9 * 0.8 * 0.9, 2);
    expect(systemPath?.allVerified).toBe(true);
    expect(systemPath?.explanation).toContain("Refund Policy");
  });

  it("handles cycles without infinite loops and respects maxDepth", () => {
    const a = makeEntity({ entityType: "process", canonicalName: "Process A" });
    const b = makeEntity({ entityType: "process", canonicalName: "Process B" });
    const c = makeEntity({ entityType: "process", canonicalName: "Process C" });

    const rels = [
      makeRel({ relationType: "depends_on", sourceEntityId: a.id, targetEntityId: b.id }),
      makeRel({ relationType: "depends_on", sourceEntityId: b.id, targetEntityId: c.id }),
      makeRel({ relationType: "depends_on", sourceEntityId: c.id, targetEntityId: a.id }),
    ];

    const result = traverseOrganizationalDependencies({
      organizationId: "org-a",
      rootEntityId: a.id,
      entities: [a, b, c],
      relationships: rels,
      direction: "downstream",
      maxDepth: 2,
    });

    expect(result.paths.every((p) => p.depth <= 2)).toBe(true);
    expect(result.paths.find((p) => p.targetEntityId === a.id)).toBeUndefined();
  });

  it("excludes unverified candidate relationships when includeUnverified is false", () => {
    const policy = makeEntity({ entityType: "policy", canonicalName: "Refund Policy" });
    const sop = makeEntity({ entityType: "document", canonicalName: "Support SOP" });

    const rels = [
      makeRel({
        relationType: "references",
        sourceEntityId: policy.id,
        targetEntityId: sop.id,
        status: "proposed",
      }),
    ];

    const excluded = traverseOrganizationalDependencies({
      organizationId: "org-a",
      rootEntityId: policy.id,
      entities: [policy, sop],
      relationships: rels,
      includeUnverified: false,
    });
    expect(excluded.paths).toHaveLength(0);

    const included = traverseOrganizationalDependencies({
      organizationId: "org-a",
      rootEntityId: policy.id,
      entities: [policy, sop],
      relationships: rels,
      includeUnverified: true,
    });
    expect(included.paths).toHaveLength(1);
    expect(included.paths[0]?.hasUnverifiedHops).toBe(true);
  });

  it("filters relationships by temporal asOfDate", () => {
    const policy = makeEntity({ entityType: "policy", canonicalName: "Refund Policy" });
    const oldProc = makeEntity({ entityType: "process", canonicalName: "Legacy 7-day Process" });
    const newProc = makeEntity({ entityType: "process", canonicalName: "New 14-day Process" });

    const rels = [
      makeRel({
        relationType: "governs",
        sourceEntityId: policy.id,
        targetEntityId: oldProc.id,
        validFrom: new Date("2025-01-01T00:00:00Z"),
        validUntil: new Date("2026-06-01T00:00:00Z"),
      }),
      makeRel({
        relationType: "governs",
        sourceEntityId: policy.id,
        targetEntityId: newProc.id,
        validFrom: new Date("2026-06-01T00:00:00Z"),
        validUntil: null,
      }),
    ];

    const before = traverseOrganizationalDependencies({
      organizationId: "org-a",
      rootEntityId: policy.id,
      entities: [policy, oldProc, newProc],
      relationships: rels,
      asOfDate: new Date("2026-03-01T00:00:00Z"),
    });
    expect(before.paths.map((p) => p.targetEntityId)).toEqual([oldProc.id]);

    const after = traverseOrganizationalDependencies({
      organizationId: "org-a",
      rootEntityId: policy.id,
      entities: [policy, oldProc, newProc],
      relationships: rels,
      asOfDate: new Date("2026-09-01T00:00:00Z"),
    });
    expect(after.paths.map((p) => p.targetEntityId)).toEqual([newProc.id]);
  });
});

describe("Phase 8 — Governance Intelligence Engine", () => {
  it("uses cautious wording for missing ownership and detects conflicting ownership", () => {
    const policy = makeEntity({ entityType: "policy", canonicalName: "Refund Policy" });
    const workflow = makeEntity({ entityType: "workflow", canonicalName: "Chargeback Workflow" });
    const teamA = makeEntity({ entityType: "team", canonicalName: "Billing Team" });
    const teamB = makeEntity({ entityType: "team", canonicalName: "Support Team" });
    const process = makeEntity({ entityType: "process", canonicalName: "Dispute Handling" });

    const rels = [
      makeRel({
        relationType: "owns",
        sourceEntityId: teamA.id,
        targetEntityId: process.id,
      }),
      makeRel({
        relationType: "owns",
        sourceEntityId: teamB.id,
        targetEntityId: process.id,
      }),
      makeRel({
        relationType: "depends_on",
        sourceEntityId: workflow.id,
        targetEntityId: process.id,
        status: "proposed",
      }),
    ];

    const findings = detectGovernanceFindings({
      organizationId: "org-a",
      entities: [policy, workflow, teamA, teamB, process],
      relationships: rels,
    });

    const missingOwner = findings.find(
      (f) => f.findingType === "policy_without_owner" && f.entityId === policy.id,
    );
    expect(missingOwner).toBeDefined();
    expect(missingOwner?.explanation.toLowerCase()).toContain(
      "not established from available evidence",
    );

    const conflicting = findings.find(
      (f) => f.findingType === "conflicting_ownership" && f.entityId === process.id,
    );
    expect(conflicting).toBeDefined();

    const unverified = findings.find((f) => f.findingType === "unverified_relationship");
    expect(unverified).toBeDefined();

    const missingDoc = findings.find(
      (f) => f.findingType === "workflow_missing_documentation" && f.entityId === workflow.id,
    );
    expect(missingDoc).toBeDefined();

    // Fingerprints must be valid deterministic 64-char SHA-256 hex strings
    for (const f of findings) {
      expect(f.findingFingerprint).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("maps internal statuses to uppercase human-review lifecycle labels", () => {
    expect(toLifecycleLabel("proposed")).toBe("CANDIDATE");
    expect(toLifecycleLabel("candidate")).toBe("CANDIDATE");
    expect(toLifecycleLabel("confirmed")).toBe("VERIFIED");
    expect(toLifecycleLabel("verified")).toBe("VERIFIED");
    expect(toLifecycleLabel("rejected")).toBe("REJECTED");
    expect(toLifecycleLabel("superseded")).toBe("SUPERSEDED");
  });
});

describe.skipIf(!RUN_PG_TESTS)(
  "Phase 8 — PostgreSQL RLS, API Authorization, Audit & Cross-Tenant Isolation",
  () => {
    let dbClient: ReturnType<typeof createDatabaseClient>;
    const createdOrgs: string[] = [];

    beforeAll(() => {
      if (!DATABASE_URL) {
        throw new Error("DATABASE_URL is required");
      }
      dbClient = createDatabaseClient(DATABASE_URL);
    });

    afterAll(async () => {
      for (const orgId of createdOrgs) {
        await runWithTenantScope(dbClient.db, orgId, async () => {
          await dbClient.db
            .delete(knowledgeRelationshipReviewEvents)
            .where(eq(knowledgeRelationshipReviewEvents.organizationId, orgId));
          await dbClient.db
            .delete(governanceFindings)
            .where(eq(governanceFindings.organizationId, orgId));
          await dbClient.db
            .delete(entityResolutionCandidates)
            .where(eq(entityResolutionCandidates.organizationId, orgId));
          await dbClient.db
            .delete(knowledgeRelationships)
            .where(eq(knowledgeRelationships.organizationId, orgId));
          await dbClient.db
            .delete(knowledgeEntities)
            .where(eq(knowledgeEntities.organizationId, orgId));
        }).catch(() => undefined);
      }
      await dbClient.pool.end();
    });

    it("enforces FORCE ROW LEVEL SECURITY and tenant isolation policies on all 4 new Phase 8 tables", async () => {
      const rlsResult = await dbClient.db.execute(sql`
        SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname IN (
            'entity_resolution_candidates',
            'governance_findings',
            'knowledge_relationship_review_events',
            'change_analysis_contradictions'
          )
        ORDER BY c.relname
      `);
      expect(rlsResult.rows).toHaveLength(4);
      for (const row of rlsResult.rows) {
        expect(row.rls_enabled).toBe(true);
        expect(row.rls_forced).toBe(true);
      }

      const policyResult = await dbClient.db.execute(sql`
        SELECT tablename, policyname
        FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename IN (
            'entity_resolution_candidates',
            'governance_findings',
            'knowledge_relationship_review_events',
            'change_analysis_contradictions'
          )
      `);
      expect(policyResult.rows.length).toBeGreaterThanOrEqual(4);
    });

    it("verifies RBAC, Zod validation, refund dependency chain, audit trail, resolution, governance, and cross-tenant isolation via HTTP API", async () => {
      const nonce = crypto.randomUUID().slice(0, 8);
      const orgA = `org-p8-a-${nonce}`;
      const orgB = `org-p8-b-${nonce}`;
      createdOrgs.push(orgA, orgB);

      const dbProxy = createTenantAwareDatabaseProxy(dbClient.db);
      const repo = new DrizzleOrgIntelligenceRepository(dbProxy);
      const service = new OrgIntelligenceService(repo);
      const tenantRunner = createDatabaseTenantRunner(dbClient.db);

      let currentAuth: AuthContext | null = null;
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
        orgIntelligenceService: service,
      });

      // 1. Fail closed without auth
      const unauthRes = await request(app).get("/api/org-intelligence/dashboard");
      expect(unauthRes.status).toBe(401);

      // 2. Viewer can read, cannot write or review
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
      expect((await request(app).get("/api/org-intelligence/dashboard")).status).toBe(200);
      expect((await request(app).get("/api/org-intelligence/entities")).status).toBe(200);
      expect(
        (
          await request(app)
            .post("/api/org-intelligence/entities")
            .send({ entityType: "policy", canonicalName: "Blocked Policy" })
        ).status,
      ).toBe(403);
      expect((await request(app).post("/api/org-intelligence/governance/scan")).status).toBe(403);
      expect((await request(app).post("/api/org-intelligence/resolution/scan")).status).toBe(403);

      // 3. Admin in Org A
      currentAuth = {
        userId: `admin-a-${nonce}`,
        userEmail: `admin-a-${nonce}@test.local`,
        userName: "Admin A",
        organizationId: orgA,
        organizationName: "Org A",
        organizationSlug: orgA,
        role: "owner",
        reviewerIdentity: `admin-a-${nonce}@test.local`,
      };

      // Invalid Zod payloads return 400
      expect(
        (
          await request(app)
            .post("/api/org-intelligence/entities")
            .send({ entityType: "invalid_type", canonicalName: "Bad Entity" })
        ).status,
      ).toBe(400);
      expect((await request(app).get("/api/org-intelligence/entities/not-a-uuid")).status).toBe(
        400,
      );

      // 4. Create Refund Policy 7d -> 14d chain in Org A
      const policyRes = await request(app).post("/api/org-intelligence/entities").send({
        entityType: "policy",
        canonicalName: "Refund Policy",
        description: "Changed from 7 calendar days to 14 calendar days.",
      });
      expect(policyRes.status).toBe(201);
      const policyId = (policyRes.body as { entity: { id: string } }).entity.id;

      const processRes = await request(app)
        .post("/api/org-intelligence/entities")
        .send({ entityType: "process", canonicalName: "Refund Processing" });
      expect(processRes.status).toBe(201);
      const processId = (processRes.body as { entity: { id: string } }).entity.id;

      const workflowRes = await request(app)
        .post("/api/org-intelligence/entities")
        .send({ entityType: "workflow", canonicalName: "Exception Escalation" });
      expect(workflowRes.status).toBe(201);
      const workflowId = (workflowRes.body as { entity: { id: string } }).entity.id;

      const dupTeam1 = await request(app)
        .post("/api/org-intelligence/entities")
        .send({ entityType: "team", canonicalName: "Customer Support Team" });
      expect(dupTeam1.status).toBe(201);
      const dupTeam2 = await request(app)
        .post("/api/org-intelligence/entities")
        .send({ entityType: "team", canonicalName: "Customer Support" });
      expect(dupTeam2.status).toBe(201);

      // Relationship with invalid type rejected
      expect(
        (
          await request(app).post("/api/org-intelligence/relationships").send({
            relationType: "implements",
            sourceEntityId: policyId,
            targetEntityId: processId,
          })
        ).status,
      ).toBe(400);

      // Valid relationships
      const r1 = await request(app).post("/api/org-intelligence/relationships").send({
        relationType: "governs",
        sourceEntityId: policyId,
        targetEntityId: processId,
        verbatimQuote: "Refund Policy governs Refund Processing (7 -> 14 calendar days).",
        confidence: 0.9,
      });
      expect(r1.status).toBe(201);
      const relId = (r1.body as { relationship: { id: string } }).relationship.id;

      const r2 = await request(app).post("/api/org-intelligence/relationships").send({
        relationType: "contains_workflow",
        sourceEntityId: processId,
        targetEntityId: workflowId,
        confidence: 0.85,
      });
      expect(r2.status).toBe(201);

      // 5. Review relationship: approve -> audit event persisted
      const approveRes = await request(app)
        .post(`/api/org-intelligence/relationships/${relId}/review`)
        .send({ action: "approve", comment: "Verified against policy doc" });
      expect(approveRes.status).toBe(200);
      expect((approveRes.body as { relationship: { status: string } }).relationship.status).toBe(
        "confirmed",
      );

      const auditRes = await request(app).get(`/api/org-intelligence/relationships/${relId}/audit`);
      expect(auditRes.status).toBe(200);
      const auditBody = auditRes.body as { items: Array<{ action: string }> };
      expect(auditBody.items).toHaveLength(1);
      expect(auditBody.items[0]?.action).toBe("approve");

      // 6. Dependency traversal
      const depRes = await request(app).get(
        `/api/org-intelligence/entities/${policyId}/dependencies?direction=downstream&maxDepth=3&includeUnverified=true`,
      );
      expect(depRes.status).toBe(200);
      const depBody = depRes.body as {
        directCount: number;
        paths: Array<{ targetEntityId: string }>;
      };
      expect(depBody.directCount).toBe(1);
      expect(depBody.paths.some((p) => p.targetEntityId === workflowId)).toBe(true);

      // 7. Governance scan + idempotency
      const govScan1 = await request(app).post("/api/org-intelligence/governance/scan");
      expect(govScan1.status).toBe(200);
      expect((govScan1.body as { detected: number }).detected).toBeGreaterThanOrEqual(1);
      const govScan2 = await request(app).post("/api/org-intelligence/governance/scan");
      expect(govScan2.status).toBe(200);
      expect((govScan2.body as { inserted: number }).inserted).toBe(0);

      // 8. Resolution scan + non-destructive approve
      const resScan = await request(app).post("/api/org-intelligence/resolution/scan");
      expect(resScan.status).toBe(200);
      expect((resScan.body as { detected: number }).detected).toBeGreaterThanOrEqual(1);
      const candList = await request(app).get("/api/org-intelligence/resolution/candidates");
      expect(candList.status).toBe(200);
      const candId = (candList.body as { items: Array<{ candidate: { id: string } }> }).items[0]
        ?.candidate.id;
      expect(candId).toBeDefined();
      const candApprove = await request(app)
        .post(`/api/org-intelligence/resolution/candidates/${String(candId)}/review`)
        .send({ decision: "approved", comment: "Same team" });
      expect(candApprove.status).toBe(200);
      expect((candApprove.body as { candidate: { status: string } }).candidate.status).toBe(
        "approved",
      );

      // 9. Cross-tenant negative test: Org B must NOT see Org A data
      currentAuth = {
        userId: `admin-b-${nonce}`,
        userEmail: `admin-b-${nonce}@test.local`,
        userName: "Admin B",
        organizationId: orgB,
        organizationName: "Org B",
        organizationSlug: orgB,
        role: "owner",
        reviewerIdentity: `admin-b-${nonce}@test.local`,
      };
      expect((await request(app).get(`/api/org-intelligence/entities/${policyId}`)).status).toBe(
        404,
      );
      expect(
        (await request(app).get(`/api/org-intelligence/entities/${policyId}/dependencies`)).status,
      ).toBe(404);
      const orgBEntities = await request(app).get("/api/org-intelligence/entities");
      expect(orgBEntities.status).toBe(200);
      expect((orgBEntities.body as { total: number }).total).toBe(0);
      const orgBGov = await request(app).get("/api/org-intelligence/governance/findings");
      expect(orgBGov.status).toBe(200);
      expect((orgBGov.body as { items: unknown[] }).items).toHaveLength(0);
      const orgBCands = await request(app).get("/api/org-intelligence/resolution/candidates");
      expect(orgBCands.status).toBe(200);
      expect((orgBCands.body as { items: unknown[] }).items).toHaveLength(0);
      const orgBAudit = await request(app).get(
        `/api/org-intelligence/relationships/${relId}/audit`,
      );
      expect(orgBAudit.status).toBe(200);
      expect((orgBAudit.body as { items: unknown[] }).items).toHaveLength(0);

      // 10. Verify persisted PostgreSQL graph feeds analyzeOrganizationalImpact end-to-end
      const pgEntities = await runWithTenantScope(dbClient.db, orgA, () =>
        dbClient.db
          .select()
          .from(knowledgeEntities)
          .where(eq(knowledgeEntities.organizationId, orgA)),
      );
      const pgRels = await runWithTenantScope(dbClient.db, orgA, () =>
        dbClient.db
          .select()
          .from(knowledgeRelationships)
          .where(eq(knowledgeRelationships.organizationId, orgA)),
      );

      const now = new Date("2026-06-01T00:00:00.000Z");
      const prevClaimId = crypto.randomUUID();
      const newClaimId = crypto.randomUUID();
      const policyDocId = crypto.randomUUID();
      const runbookDocId = crypto.randomUUID();
      const runbookClaimId = crypto.randomUUID();

      const makeDoc = (id: string, filename: string, org: string): DocumentRow => ({
        id,
        organizationId: org,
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
      });

      const makeClaimDetail = (
        id: string,
        doc: DocumentRow,
        statement: string,
        objectValue: string,
      ): ClaimDetailRecord => ({
        claim: {
          id,
          organizationId: doc.organizationId,
          documentId: doc.id,
          parseAttemptId: crypto.randomUUID(),
          extractionRunId: crypto.randomUUID(),
          category: "requirement",
          claimStatement: statement,
          subject: "System Operator",
          predicate: "configures",
          objectValue,
          conditions: [],
          applicabilityScope: null,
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
        documentFilename: doc.filename,
        decisions: [],
        evidence: [
          {
            evidence: {
              id: crypto.randomUUID(),
              claimId: id,
              documentId: doc.id,
              sectionId: crypto.randomUUID(),
              pageNo: 1,
              verbatimQuote: statement,
              quoteHash: crypto.createHash("sha256").update(statement).digest("hex"),
              matchType: "exact",
              charStart: 0,
              charEnd: statement.length,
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
      });

      const policyDoc = makeDoc(policyDocId, "Refund Policy v2.docx", orgA);
      const runbookDoc = makeDoc(runbookDocId, "Escalation Queue Runbook.md", orgA);

      // Link changed claim -> Refund Policy entity, and unrelated-wording runbook claim -> Exception Escalation workflow entity
      const linkRels: KnowledgeRelationshipRow[] = [
        makeRel({
          organizationId: orgA,
          relationType: "applies_to",
          sourceEntityId: null,
          sourceClaimId: newClaimId,
          targetEntityId: policyId,
          status: "confirmed",
          confidence: 0.95,
        }),
        makeRel({
          organizationId: orgA,
          relationType: "affects_process",
          sourceEntityId: null,
          sourceClaimId: runbookClaimId,
          targetEntityId: workflowId,
          status: "confirmed",
          confidence: 0.9,
        }),
      ];

      const change: DetectedClaimChange = {
        previousClaimId: prevClaimId,
        newClaimId,
        changeType: "modified",
        significance: "high",
        affectedConcept: "Refund Period",
        changeField: "duration",
        previousValue: "7 calendar days",
        newValue: "14 calendar days",
        direction: "expanded",
        explanation: "Refund window extended from 7 calendar days to 14 calendar days.",
        previousEvidence: [],
        newEvidence: [],
        changeFingerprint: crypto.createHash("sha256").update("pg-refund-7-14").digest("hex"),
        confidence: 0.95,
      };

      const pgFindings = analyzeOrganizationalImpact({
        organizationId: orgA,
        changes: [change],
        previousClaims: [
          makeClaimDetail(
            prevClaimId,
            policyDoc,
            "Refund window is 7 calendar days.",
            "7 calendar days",
          ),
        ],
        newClaims: [
          makeClaimDetail(
            newClaimId,
            policyDoc,
            "Refund window is 14 calendar days.",
            "14 calendar days",
          ),
        ],
        candidateDocuments: [
          {
            document: runbookDoc,
            claims: [
              makeClaimDetail(
                runbookClaimId,
                runbookDoc,
                "Operators inspect pending queue tickets daily.",
                "daily queue inspection",
              ),
            ],
          },
        ],
        knowledgeGraph: {
          entities: pgEntities,
          relationships: [...pgRels, ...linkRels],
        },
      });

      expect(pgFindings).toHaveLength(1);
      // One hop (process -> workflow) is still "proposed" in Org A, so it MUST NOT become confirmed_outdated
      expect(pgFindings[0]?.impactClassification).toBe("potentially_affected");
      expect(pgFindings[0]?.relationshipType).toBe("uncertain");
      expect(pgFindings[0]?.relationshipExplanation).toContain(
        "Unverified organizational dependency path",
      );
      expect(pgFindings[0]?.matchedEntityIds).toContain(workflowId);
      expect(["low", "medium"]).toContain(pgFindings[0]?.severity);
    }, 30_000);
  },
);

describe("Phase 8 — Impact Analyzer Dependency Traversal Integration (Unit)", () => {
  const now = new Date("2026-06-01T00:00:00.000Z");

  function makeTestDoc(id: string, filename: string, organizationId = "org-a"): DocumentRow {
    return {
      id,
      organizationId,
      filename,
      mimeType: "text/plain",
      sizeBytes: 100,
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

  function makeTestClaim(
    id: string,
    doc: DocumentRow,
    statement: string,
    objectValue: string,
  ): ClaimDetailRecord {
    return {
      claim: {
        id,
        organizationId: doc.organizationId,
        documentId: doc.id,
        parseAttemptId: crypto.randomUUID(),
        extractionRunId: crypto.randomUUID(),
        category: "requirement",
        claimStatement: statement,
        subject: "Operator",
        predicate: "maintains",
        objectValue,
        conditions: [],
        applicabilityScope: null,
        effectiveDate: null,
        deadlineOrDuration: null,
        sourceSection: "Sec 1",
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
      documentFilename: doc.filename,
      decisions: [],
      evidence: [
        {
          evidence: {
            id: crypto.randomUUID(),
            claimId: id,
            documentId: doc.id,
            sectionId: crypto.randomUUID(),
            pageNo: 1,
            verbatimQuote: statement,
            quoteHash: crypto.createHash("sha256").update(statement).digest("hex"),
            matchType: "exact",
            charStart: 0,
            charEnd: statement.length,
            anchor: {
              kind: "structured_node",
              sectionPath: ["Sec 1"],
              itemType: "text",
              doclingItemRef: null,
            },
            createdAt: now,
          },
          sectionHeading: "Sec 1",
          sectionPath: ["Sec 1"],
        },
      ],
    };
  }

  it("propagates Refund Policy 7d->14d through verified multi-hop chain as indirect potentially_affected without converting to confirmed_outdated", () => {
    const policy = makeEntity({ entityType: "policy", canonicalName: "Refund Policy" });
    const process = makeEntity({ entityType: "process", canonicalName: "Refund Processing" });
    const workflow = makeEntity({ entityType: "workflow", canonicalName: "Exception Escalation" });
    const system = makeEntity({
      entityType: "system_application",
      canonicalName: "Zendesk Support Portal",
    });

    const policyDoc = makeTestDoc(crypto.randomUUID(), "Refund Policy v2.docx");
    const runbookDoc = makeTestDoc(crypto.randomUUID(), "Zendesk Admin Runbook.md");
    const prevClaimId = crypto.randomUUID();
    const newClaimId = crypto.randomUUID();
    const runbookClaimId = crypto.randomUUID();

    const change: DetectedClaimChange = {
      previousClaimId: prevClaimId,
      newClaimId,
      changeType: "modified",
      significance: "high",
      affectedConcept: "Refund Period",
      changeField: "duration",
      previousValue: "7 calendar days",
      newValue: "14 calendar days",
      direction: "expanded",
      explanation: "Changed from 7 to 14 calendar days.",
      previousEvidence: [],
      newEvidence: [],
      changeFingerprint: crypto.createHash("sha256").update("unit-7-14").digest("hex"),
      confidence: 0.95,
    };

    const findings = analyzeOrganizationalImpact({
      organizationId: "org-a",
      changes: [change],
      previousClaims: [
        makeTestClaim(prevClaimId, policyDoc, "Window is 7 calendar days.", "7 calendar days"),
      ],
      newClaims: [
        makeTestClaim(newClaimId, policyDoc, "Window is 14 calendar days.", "14 calendar days"),
      ],
      candidateDocuments: [
        {
          document: runbookDoc,
          claims: [
            makeTestClaim(
              runbookClaimId,
              runbookDoc,
              "Admins keep portal routing rules synchronized.",
              "portal routing rules",
            ),
          ],
        },
      ],
      knowledgeGraph: {
        entities: [policy, process, workflow, system],
        relationships: [
          makeRel({
            relationType: "applies_to",
            sourceEntityId: null,
            sourceClaimId: newClaimId,
            targetEntityId: policy.id,
          }),
          makeRel({
            relationType: "governs",
            sourceEntityId: policy.id,
            targetEntityId: process.id,
            status: "confirmed",
          }),
          makeRel({
            relationType: "contains_workflow",
            sourceEntityId: process.id,
            targetEntityId: workflow.id,
            status: "confirmed",
          }),
          makeRel({
            relationType: "uses_system",
            sourceEntityId: workflow.id,
            targetEntityId: system.id,
            status: "confirmed",
          }),
          makeRel({
            relationType: "applies_to",
            sourceEntityId: null,
            sourceClaimId: runbookClaimId,
            targetEntityId: system.id,
          }),
        ],
      },
    });

    expect(findings).toHaveLength(1);
    expect(findings[0]?.impactClassification).toBe("potentially_affected");
    expect(findings[0]?.relationshipType).toBe("indirect");
    expect(findings[0]?.relationshipExplanation).toContain(
      "Verified organizational dependency path",
    );
    expect(findings[0]?.matchedEntityIds).toEqual(
      expect.arrayContaining([policy.id, process.id, workflow.id, system.id]),
    );
    expect(findings[0]?.affectedProcesses).toEqual(
      expect.arrayContaining(["Refund Processing", "Exception Escalation"]),
    );
  });

  it("handles cycles without infinite loops and never emits duplicate findings", () => {
    const a = makeEntity({ entityType: "process", canonicalName: "Alpha" });
    const b = makeEntity({ entityType: "process", canonicalName: "Beta" });
    const c = makeEntity({ entityType: "process", canonicalName: "Gamma" });

    const doc1 = makeTestDoc(crypto.randomUUID(), "Policy.docx");
    const doc2 = makeTestDoc(crypto.randomUUID(), "Gamma Ops.md");
    const newClaimId = crypto.randomUUID();
    const candClaimId = crypto.randomUUID();

    const change: DetectedClaimChange = {
      previousClaimId: null,
      newClaimId,
      changeType: "added",
      significance: "medium",
      affectedConcept: "Retention Threshold",
      changeField: "duration",
      previousValue: null,
      newValue: "14 calendar days",
      direction: null,
      explanation: "Added 14 calendar day rule.",
      previousEvidence: [],
      newEvidence: [],
      changeFingerprint: crypto.createHash("sha256").update("cycle-test").digest("hex"),
      confidence: 0.9,
    };

    const findings = analyzeOrganizationalImpact({
      organizationId: "org-a",
      changes: [change],
      newClaims: [makeTestClaim(newClaimId, doc1, "New rule applies.", "14 calendar days")],
      candidateDocuments: [
        {
          document: doc2,
          claims: [makeTestClaim(candClaimId, doc2, "Operators archive logs.", "archive logs")],
        },
      ],
      knowledgeGraph: {
        entities: [a, b, c],
        relationships: [
          makeRel({
            relationType: "applies_to",
            sourceEntityId: null,
            sourceClaimId: newClaimId,
            targetEntityId: a.id,
          }),
          makeRel({ relationType: "depends_on", sourceEntityId: a.id, targetEntityId: b.id }),
          makeRel({ relationType: "depends_on", sourceEntityId: b.id, targetEntityId: c.id }),
          makeRel({ relationType: "depends_on", sourceEntityId: c.id, targetEntityId: a.id }),
          makeRel({
            relationType: "applies_to",
            sourceEntityId: null,
            sourceClaimId: candClaimId,
            targetEntityId: c.id,
          }),
        ],
      },
    });

    expect(findings).toHaveLength(1);
    expect(findings[0]?.impactClassification).toBe("potentially_affected");
  });
});
