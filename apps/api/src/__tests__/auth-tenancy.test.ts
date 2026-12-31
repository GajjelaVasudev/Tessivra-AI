import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { config as loadDotenv } from "dotenv";
import { eq, inArray, sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { createTessivraAuth } from "../auth/auth.js";
import { roleHasPermission } from "../auth/permissions.js";
import { parseEnv } from "../config/env.js";
import { DrizzleChangeAnalysisRepository } from "../db/change-repository.js";
import { checkDatabaseHealth, createDatabaseClient } from "../db/client.js";
import { DrizzleDocumentRepository } from "../db/document-repository.js";
import { DrizzleExtractionRepository } from "../db/extraction-repository.js";
import { DrizzleKnowledgeRepository } from "../db/knowledge-repository.js";
import { organization, user } from "../db/auth-schema.js";
import { documents } from "../db/schema.js";
import {
  APP_RLS_ROLE,
  createTenantAwareDatabaseProxy,
  runWithTenantScope,
  runWithTenantTransaction,
} from "../db/tenant-context.js";
import { KnowledgeEmbeddingService } from "../knowledge/embedding-service.js";
import {
  createBetterAuthResolver,
  createDatabaseTenantRunner,
  type AuthContext,
} from "../middleware/auth.js";
import { ChangeAnalysisService } from "../services/change-service.js";
import { DocumentService } from "../services/document-service.js";
import { ExtractionService } from "../services/extraction-service.js";
import { KnowledgeService } from "../services/knowledge-service.js";
import { LocalFilesystemStorage } from "../storage/local-storage.js";

loadDotenv({ path: path.resolve(import.meta.dirname, "../../../../.env"), quiet: true });

const DATABASE_URL = process.env.DATABASE_URL;
const RUN_PG_TESTS = Boolean(DATABASE_URL && process.env.TESSIVRA_RUN_PG_TESTS === "1");

describe("Gate A — Authentication, RBAC & Tenant Security Unit Tests", () => {
  it("requires explicit Better Auth, encryption, and Docling secrets in production", () => {
    expect(() =>
      parseEnv({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://tessivra:secret@localhost:5433/tessivra",
      }),
    ).toThrow(/BETTER_AUTH_SECRET/i);

    expect(() =>
      parseEnv({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://tessivra:secret@localhost:5433/tessivra",
        BETTER_AUTH_SECRET: "prod_secret_at_least_32_characters_long_abc123",
        INTEGRATION_ENCRYPTION_KEY:
          "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210",
      }),
    ).toThrow(/DOCLING_INTERNAL_TOKEN/i);

    const validProd = parseEnv({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://tessivra:secret@localhost:5433/tessivra",
      BETTER_AUTH_SECRET: "prod_secret_at_least_32_characters_long_abc123",
      INTEGRATION_ENCRYPTION_KEY:
        "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210",
      DOCLING_INTERNAL_TOKEN: "prod_docling_internal_token_987654",
    });
    expect(validProd.NODE_ENV).toBe("production");
  });

  it("enforces fail-closed 401 unauthenticated and 403 RBAC / cross-tenant rejection across endpoints", async () => {
    let activeAuth: AuthContext | null = null;
    const reviewCalls: Array<{ reviewerIdentity: string; organizationId?: string }> = [];

    const mockDocService = {
      listDocuments: () => Promise.resolve([]),
      uploadDocument: () => Promise.resolve({ id: crypto.randomUUID() }),
      deleteDocument: () => Promise.resolve({ deletedId: crypto.randomUUID() }),
    } as unknown as DocumentService;

    const mockExtractionService = {
      listClaims: () => Promise.resolve([]),
      reviewClaim: (input: { reviewerIdentity: string; organizationId?: string }) => {
        reviewCalls.push(input);
        return Promise.resolve({
          id: crypto.randomUUID(),
          reviewStatus: "approved",
          reviewedBy: input.reviewerIdentity,
        });
      },
      getStatusAndUsage: () =>
        Promise.resolve({ config: {}, totals: {}, runs: [], usageRecords: [] }),
    } as unknown as ExtractionService;

    const mockChangeService = {
      listAllFindings: () => Promise.resolve({ items: [], total: 0 }),
      reviewFinding: (input: { reviewerIdentity: string; organizationId?: string }) => {
        reviewCalls.push(input);
        return Promise.resolve({
          id: crypto.randomUUID(),
          reviewStatus: "approved",
          reviewedBy: input.reviewerIdentity,
        });
      },
    } as unknown as ChangeAnalysisService;

    const mockKnowledgeService = {
      searchKnowledge: () =>
        Promise.resolve({ items: [], total: 0, limit: 20, offset: 0, mode: "hybrid" }),
      reviewRelationship: (input: { reviewerIdentity: string; organizationId?: string }) => {
        reviewCalls.push(input);
        return Promise.resolve({
          id: crypto.randomUUID(),
          status: "confirmed",
          reviewedBy: input.reviewerIdentity,
        });
      },
    } as unknown as KnowledgeService;

    const app = createApp({
      env: { CORS_ORIGIN: "http://localhost:5173" },
      checkDatabase: () =>
        Promise.resolve({
          connected: true,
          latencyMs: 1,
          pgvector: { installed: true, version: "0.8.0" },
        }),
      authResolver: () => Promise.resolve(activeAuth),
      documentService: mockDocService,
      extractionService: mockExtractionService,
      changeService: mockChangeService,
      knowledgeService: mockKnowledgeService,
    });

    // 1. Unauthenticated requests blocked cleanly
    expect((await request(app).get("/api/documents")).status).toBe(401);
    expect((await request(app).get("/api/claims")).status).toBe(401);
    expect((await request(app).get("/api/impact-findings")).status).toBe(401);
    expect((await request(app).get("/api/knowledge/search")).status).toBe(401);

    // Health stays accessible
    expect((await request(app).get("/api/health")).status).toBe(200);

    // 2. Viewer role can read, cannot upload, delete, or review
    activeAuth = {
      userId: "u-viewer",
      userEmail: "viewer@org-a.test",
      userName: "Viewer User",
      organizationId: "org-a",
      organizationName: "Org A",
      organizationSlug: "org-a",
      role: "viewer",
      reviewerIdentity: "Viewer User <viewer@org-a.test>",
    };
    expect((await request(app).get("/api/documents")).status).toBe(200);
    expect((await request(app).post("/api/documents")).status).toBe(403);
    expect(
      (await request(app).post(`/api/claims/${crypto.randomUUID()}/approve`).send({})).status,
    ).toBe(403);
    expect(
      (await request(app).post(`/api/impact-findings/${crypto.randomUUID()}/approve`).send({}))
        .status,
    ).toBe(403);

    // 3. Member role can upload, cannot delete docs or approve findings/claims
    activeAuth = {
      ...activeAuth,
      userId: "u-member",
      role: "member",
      reviewerIdentity: "Member User <member@org-a.test>",
    };
    expect((await request(app).delete(`/api/documents/${crypto.randomUUID()}`)).status).toBe(403);
    expect(
      (await request(app).post(`/api/claims/${crypto.randomUUID()}/approve`).send({})).status,
    ).toBe(403);

    // 4. Reviewer role can review claims/findings/relationships and caller reviewer spoofing is ignored
    activeAuth = {
      ...activeAuth,
      userId: "u-reviewer",
      userEmail: "reviewer@org-a.test",
      userName: "Real Reviewer",
      role: "reviewer",
      reviewerIdentity: "Real Reviewer <reviewer@org-a.test>",
    };
    const claimReview = await request(app)
      .post(`/api/claims/${crypto.randomUUID()}/approve`)
      .send({ reviewer: "spoofed-admin@evil.test", note: "Checked" });
    expect(claimReview.status).toBe(200);
    expect(claimReview.body).toMatchObject({
      claim: { reviewedBy: "Real Reviewer <reviewer@org-a.test>" },
    });

    const findingReview = await request(app)
      .post(`/api/impact-findings/${crypto.randomUUID()}/approve`)
      .send({ reviewer: "spoofed@evil.test" });
    expect(findingReview.status).toBe(200);
    expect(findingReview.body).toMatchObject({
      finding: { reviewedBy: "Real Reviewer <reviewer@org-a.test>" },
    });

    // Cross-tenant query override blocked with 403
    const mismatchRes = await request(app).get("/api/impact-findings?organizationId=org-b");
    expect(mismatchRes.status).toBe(403);
    expect(mismatchRes.body).toMatchObject({ error: { code: "ORGANIZATION_MISMATCH" } });

    expect(roleHasPermission("admin", "integration", "manage")).toBe(true);
    expect(roleHasPermission("member", "integration", "manage")).toBe(false);
    expect(roleHasPermission("viewer", "integration", "read")).toBe(true);
  });
});

describe.skipIf(!RUN_PG_TESTS)(
  "Gate A — Better Auth + PostgreSQL RLS + Cross-Tenant Isolation Integration",
  () => {
    let tmpDir: string;
    let systemClient: ReturnType<typeof createDatabaseClient>;
    const createdUserIds: string[] = [];
    const createdOrgIds: string[] = [];
    const createdDocIds: string[] = [];

    beforeAll(async () => {
      if (!DATABASE_URL) {
        throw new Error("DATABASE_URL is required");
      }
      tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tessivra-gate-a-"));
      systemClient = createDatabaseClient(DATABASE_URL);
    });

    afterAll(async () => {
      for (const docId of createdDocIds) {
        await systemClient.db
          .delete(documents)
          .where(eq(documents.id, docId))
          .catch(() => undefined);
      }
      if (createdOrgIds.length > 0) {
        await systemClient.db
          .delete(organization)
          .where(inArray(organization.id, createdOrgIds))
          .catch(() => undefined);
      }
      if (createdUserIds.length > 0) {
        await systemClient.db
          .delete(user)
          .where(inArray(user.id, createdUserIds))
          .catch(() => undefined);
      }
      await systemClient.pool.end();
      await fs.rm(tmpDir, { recursive: true, force: true });
    });

    it("enforces Better Auth sessions, pooled tessivra_app RLS isolation, and tenant-scoped deduplication", async () => {
      const nonce = crypto.randomUUID().slice(0, 8);
      const dbProxy = createTenantAwareDatabaseProxy(systemClient.db);
      const docRepo = new DrizzleDocumentRepository(dbProxy);
      const extractionRepo = new DrizzleExtractionRepository(dbProxy);
      const changeRepo = new DrizzleChangeAnalysisRepository(dbProxy);
      const knowledgeRepo = new DrizzleKnowledgeRepository(dbProxy, extractionRepo);

      const docService = new DocumentService({
        repository: docRepo,
        storage: new LocalFilesystemStorage(tmpDir),
        parseQueue: { enqueue: () => Promise.resolve(`job-${crypto.randomUUID()}`) },
        maxUploadBytes: 1024 * 1024,
      });
      const extractionService = new ExtractionService({
        repository: extractionRepo,
        extractQueue: { enqueue: () => Promise.resolve(`ex-${crypto.randomUUID()}`) },
        aiMode: "mock",
        modelName: "gemini-2.5-flash",
        maxInputTokens: 16000,
        maxOutputTokens: 2048,
        apiKeyConfigured: false,
      });
      const changeService = new ChangeAnalysisService({
        repository: changeRepo,
        changeQueue: { enqueue: () => Promise.resolve(`ch-${crypto.randomUUID()}`) },
        aiMode: "mock",
        modelName: "gemini-2.5-flash",
      });
      const knowledgeService = new KnowledgeService({
        repository: knowledgeRepo,
        embeddingService: new KnowledgeEmbeddingService({
          mode: "mock",
          apiKey: "",
          embeddingModel: "gemini-embedding-001",
          dimensions: 1536,
          timeoutMs: 10000,
        }),
      });

      const auth = createTessivraAuth({
        db: systemClient.db,
        secret: `test_secret_32_characters_minimum_${nonce}`,
        baseURL: "http://localhost:4000",
        trustedOrigins: ["http://localhost:5173"],
        isProduction: false,
      });

      const app = createApp({
        env: { CORS_ORIGIN: "http://localhost:5173", MAX_UPLOAD_BYTES: 1024 * 1024 },
        checkDatabase: () => checkDatabaseHealth(systemClient.pool),
        auth,
        systemDb: systemClient.db,
        authResolver: createBetterAuthResolver(auth, systemClient.db),
        tenantRunner: createDatabaseTenantRunner(systemClient.db),
        documentService: docService,
        extractionService,
        changeService,
        knowledgeService,
      });

      const agentA = request.agent(app);
      const agentB = request.agent(app);

      const signUpA = await agentA.post("/api/auth/sign-up/email").send({
        name: "Alice Owner",
        email: `alice-${nonce}@tessivra.test`,
        password: "Password123456!",
      });
      expect(signUpA.status).toBe(200);
      createdUserIds.push((signUpA.body as { user: { id: string } }).user.id);

      const orgARes = await agentA.post("/api/auth/organization/create").send({
        name: `Alpha Corp ${nonce}`,
        slug: `alpha-${nonce}`,
      });
      expect(orgARes.status).toBe(200);
      const orgAId = (orgARes.body as { id: string }).id;
      createdOrgIds.push(orgAId);

      await agentA.post("/api/auth/organization/set-active").send({ organizationId: orgAId });

      const signUpB = await agentB.post("/api/auth/sign-up/email").send({
        name: "Bob Owner",
        email: `bob-${nonce}@tessivra.test`,
        password: "Password123456!",
      });
      expect(signUpB.status).toBe(200);
      createdUserIds.push((signUpB.body as { user: { id: string } }).user.id);

      const orgBRes = await agentB.post("/api/auth/organization/create").send({
        name: `Beta Corp ${nonce}`,
        slug: `beta-${nonce}`,
      });
      expect(orgBRes.status).toBe(200);
      const orgBId = (orgBRes.body as { id: string }).id;
      createdOrgIds.push(orgBId);

      await agentB.post("/api/auth/organization/set-active").send({ organizationId: orgBId });

      // Session context endpoint verifies authenticated org + permissions
      const ctxA = await agentA.get("/api/session/context");
      expect(ctxA.status).toBe(200);
      expect(ctxA.body).toMatchObject({
        authenticated: true,
        activeOrganization: { id: orgAId, role: "owner" },
      });

      // Agent B cannot impersonate Org A via X-Organization-Id header
      const crossHeaderRes = await agentB.get("/api/documents").set("X-Organization-Id", orgAId);
      expect(crossHeaderRes.status).toBe(403);
      expect(crossHeaderRes.body).toMatchObject({ error: { code: "ORGANIZATION_ACCESS_DENIED" } });

      // Upload identical content in Org A and Org B — tenant-scoped uniqueness allows both!
      const sharedContent = Buffer.from(
        `Shared Refund Policy (${nonce})\n\nCustomers may request refunds within 7 days.\n`,
        "utf-8",
      );

      const uploadA = await agentA.post("/api/documents").attach("file", sharedContent, {
        filename: "refund-policy.txt",
        contentType: "text/plain",
      });
      expect(uploadA.status).toBe(201);
      const docAId = (uploadA.body as { document: { id: string; organizationId: string } }).document
        .id;
      createdDocIds.push(docAId);
      expect(
        (uploadA.body as { document: { organizationId: string } }).document.organizationId,
      ).toBe(orgAId);

      // Duplicate inside Org A -> 409
      const dupA = await agentA.post("/api/documents").attach("file", sharedContent, {
        filename: "refund-policy-copy.txt",
        contentType: "text/plain",
      });
      expect(dupA.status).toBe(409);

      // Identical file in Org B -> 201 (no cross-org hash collision!)
      const uploadB = await agentB.post("/api/documents").attach("file", sharedContent, {
        filename: "refund-policy.txt",
        contentType: "text/plain",
      });
      expect(uploadB.status).toBe(201);
      const docBId = (uploadB.body as { document: { id: string; organizationId: string } }).document
        .id;
      createdDocIds.push(docBId);
      expect(
        (uploadB.body as { document: { organizationId: string } }).document.organizationId,
      ).toBe(orgBId);

      // Org B cannot read Org A's document over HTTP
      expect((await agentB.get(`/api/documents/${docAId}`)).status).toBe(404);
      const listB = await agentB.get("/api/documents");
      expect(listB.status).toBe(200);
      expect((listB.body as { items: Array<{ id: string }> }).items.map((d) => d.id)).toEqual([
        docBId,
      ]);

      // Direct PostgreSQL RLS enforcement checks under non-superuser tessivra_app role:
      // 1) Query without app.org_id yields 0 rows (fail-closed)
      const zeroWithoutOrg = await systemClient.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT set_config('role', ${APP_RLS_ROLE}, true)`);
        return tx.select({ id: documents.id }).from(documents);
      });
      expect(zeroWithoutOrg).toHaveLength(0);

      // 2) Entering Org B RLS transaction exposes ONLY Org B rows (neither Org A nor historical 'default' rows)
      const orgBRlsDocs = await runWithTenantTransaction(systemClient.db, orgBId, async (tx) =>
        tx.select({ id: documents.id, organizationId: documents.organizationId }).from(documents),
      );
      expect(orgBRlsDocs.map((d) => d.id)).toEqual([docBId]);

      // 3) Pooled connection reuse does not retain app.org_id after transaction commits
      const afterTxCheck = await systemClient.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT set_config('role', ${APP_RLS_ROLE}, true)`);
        const res = await tx.execute(
          sql`SELECT current_setting('app.org_id', true) AS active_org, count(*)::int AS visible_docs FROM documents`,
        );
        return res.rows[0] as { active_org: string | null; visible_docs: number };
      });
      expect(afterTxCheck.active_org || "").toBe("");
      expect(afterTxCheck.visible_docs).toBe(0);

      // 4) RLS WITH CHECK blocks inserting into Org A while bound to Org B
      await expect(
        runWithTenantTransaction(systemClient.db, orgBId, async (tx) =>
          tx.insert(documents).values({
            organizationId: orgAId,
            filename: "smuggled.txt",
            mimeType: "text/plain",
            sizeBytes: 12,
            storageKey: `${crypto.randomUUID()}.txt`,
            contentHash: crypto.randomBytes(32).toString("hex"),
          }),
        ),
      ).rejects.toThrow();

      // 5) Worker scope helper binds RLS inside repository transactions without exposing Org B to Org A
      const scopedWorkerRead = await runWithTenantScope(systemClient.db, orgAId, async () =>
        dbProxy.transaction((tx) => tx.select({ id: documents.id }).from(documents)),
      );
      expect(scopedWorkerRead.map((d) => d.id)).toEqual([docAId]);
    }, 15_000);
  },
);
