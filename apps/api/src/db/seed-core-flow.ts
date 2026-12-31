import crypto from "node:crypto";
import { and, eq } from "drizzle-orm";
import { GeminiKnowledgeExtractor } from "../ai/gemini-extractor.js";
import { createTessivraAuth } from "../auth/auth.js";
import { loadEnv } from "../config/env.js";
import { DrizzleChangeAnalysisRepository } from "./change-repository.js";
import { createDatabaseClient } from "./client.js";
import { DrizzleDocumentRepository } from "./document-repository.js";
import { DrizzleExtractionRepository } from "./extraction-repository.js";
import { DrizzleKnowledgeRepository } from "./knowledge-repository.js";
import { member, organization, user } from "./auth-schema.js";
import { documents } from "./schema.js";
import {
  createTenantAwareDatabaseProxy,
  runWithTenantScope,
  runWithTenantTransaction,
} from "./tenant-context.js";
import { PolicyChangeDetector } from "../impact/change-detector.js";
import type { ChangeAnalysisJobPayload, ChangeAnalysisQueue } from "../jobs/change-queue.js";
import { PolicyChangeAnalysisWorker } from "../jobs/change-worker.js";
import type { ExtractJobPayload, ExtractQueue } from "../jobs/extract-queue.js";
import { DocumentExtractionWorker } from "../jobs/extract-worker.js";
import type { ParseJobPayload, ParseQueue } from "../jobs/parse-queue.js";
import { DocumentParseWorker } from "../jobs/parse-worker.js";
import { KnowledgeEmbeddingService } from "../knowledge/embedding-service.js";
import { HttpDoclingClient } from "../parsing/docling-client.js";
import { ChangeAnalysisService } from "../services/change-service.js";
import { DocumentService } from "../services/document-service.js";
import { ExtractionService } from "../services/extraction-service.js";
import { KnowledgeService } from "../services/knowledge-service.js";
import { LocalFilesystemStorage } from "../storage/local-storage.js";

/**
 * Dev-only idempotent seed for Tessivra AI core flow:
 * - Refuses to run in production (`NODE_ENV === "production"`).
 * - Seeds ONLY: organization (`Acme Retail`), 2 users (requester + reviewer), and source documents.
 * - Produces parsed sections, claims, knowledge relationships, policy changes, and impact findings
 *   EXCLUSIVELY through the real Docling -> extraction -> knowledge sync -> change-analysis pipeline.
 * - Never inserts `claim_changes` or `impact_findings` by hand.
 */

const ORG_SLUG = "acme-retail";
const ORG_NAME = "Acme Retail";

const REQUESTER = {
  email: "elena@acmeretail.test",
  name: "Elena R.",
  role: "member" as const,
};

const REVIEWER = {
  email: "marcus@acmeretail.test",
  name: "Marcus V.",
  role: "reviewer" as const,
};

interface SeedDocumentSpec {
  key: string;
  filename: string;
  content: string;
  previousKey?: string;
  logicalTitle?: string;
}

const SEED_DOCUMENTS: readonly SeedDocumentSpec[] = [
  {
    key: "return-policy-v4-1",
    filename: "Return Policy v4.1.txt",
    logicalTitle: "Return Policy",
    content: [
      "Acme Retail Return Policy — Version 4.1",
      "",
      "Section 2.1 — Standard Refund Window",
      "Customers may initiate a return through the self-service portal or support desk.",
      "Refunds are accepted within 7 days of delivery.",
      "Items must remain unworn with original packaging and tags attached.",
      "",
      "Section 2.2 — Processing",
      "Approved refunds are issued back to the original payment method within 5 business days after inspection.",
    ].join("\n"),
  },
  {
    key: "return-policy-v4-2",
    filename: "Return Policy v4.2.txt",
    previousKey: "return-policy-v4-1",
    logicalTitle: "Return Policy",
    content: [
      "Acme Retail Return Policy — Version 4.2",
      "",
      "Section 2.1 — Standard Refund Window",
      "Customers may initiate a return through the self-service portal or support desk.",
      "Refunds are accepted within 14 days of delivery.",
      "Items must remain unworn with original packaging and tags attached.",
      "",
      "Section 2.2 — Processing",
      "Approved refunds are issued back to the original payment method within 5 business days after inspection.",
    ].join("\n"),
  },
  {
    key: "support-sop",
    filename: "Support SOP.txt",
    content: [
      "Customer Support Standard Operating Procedure — Returns",
      "",
      "Section 3.2 — Refund Approval",
      "Verify order number and carrier delivery confirmation before issuing credit.",
      "Approve standard refund requests within 7 days of delivery.",
      "Escalate exceptions over $250 to a shift lead for secondary sign-off.",
    ].join("\n"),
  },
  {
    key: "customer-faq",
    filename: "Customer FAQ.txt",
    content: [
      "Acme Retail Customer FAQ — Online Orders",
      "",
      "Question 4 — Return Window",
      "How long do I have to send an online order back for a full refund?",
      "Items may be returned for a refund up to 7 days after receipt.",
      "Prepaid return labels are generated automatically in your account.",
    ].join("\n"),
  },
  {
    key: "refund-workflow",
    filename: "Refund workflow.txt",
    content: [
      "Finance & Operations — Refund Workflow Specification",
      "",
      "Rule RF-08 — Hold Release",
      "Automated refund holds clear after 7 days of purchase date if no dispute is logged.",
      "Manual overrides require Operations manager review.",
    ].join("\n"),
  },
  {
    key: "warranty-terms",
    filename: "Warranty terms.txt",
    content: [
      "Acme Retail Hardware Warranty Terms",
      "",
      "Section 1.4 — Defect Reporting",
      "Customers must report manufacturing defects within 7 days of delivery for warranty replacement.",
      "This warranty covers hardware defects only and is separate from change-of-mind refunds.",
    ].join("\n"),
  },
];

async function ensureUser(params: {
  auth: ReturnType<typeof createTessivraAuth>;
  systemDb: ReturnType<typeof createDatabaseClient>["db"];
  email: string;
  name: string;
  password: string;
}): Promise<string> {
  const existing = await params.systemDb
    .select({ id: user.id })
    .from(user)
    .where(eq(user.email, params.email))
    .limit(1);

  if (existing[0]?.id) {
    return existing[0].id;
  }

  const created = await params.auth.api.signUpEmail({
    body: {
      email: params.email,
      name: params.name,
      password: params.password,
    },
  });

  if (!created.user.id) {
    throw new Error(`Failed to create seed user ${params.email}`);
  }
  return created.user.id;
}

async function ensureOrganizationAndMembers(params: {
  systemDb: ReturnType<typeof createDatabaseClient>["db"];
  requesterId: string;
  reviewerId: string;
}): Promise<string> {
  const existingOrg = await params.systemDb
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.slug, ORG_SLUG))
    .limit(1);

  let orgId = existingOrg[0]?.id;
  if (!orgId) {
    orgId = crypto.randomUUID();
    await params.systemDb.insert(organization).values({
      id: orgId,
      name: ORG_NAME,
      slug: ORG_SLUG,
    });
  }

  const ensureMember = async (userId: string, role: "member" | "reviewer") => {
    const existingMember = await params.systemDb
      .select({ id: member.id, role: member.role })
      .from(member)
      .where(and(eq(member.organizationId, orgId), eq(member.userId, userId)))
      .limit(1);
    if (!existingMember[0]) {
      await params.systemDb.insert(member).values({
        id: crypto.randomUUID(),
        organizationId: orgId,
        userId,
        role,
      });
    } else if (existingMember[0].role !== role) {
      await params.systemDb.update(member).set({ role }).where(eq(member.id, existingMember[0].id));
    }
  };

  await ensureMember(params.requesterId, REQUESTER.role);
  await ensureMember(params.reviewerId, REVIEWER.role);

  return orgId;
}

async function main(): Promise<void> {
  const env = loadEnv();
  if (process.env.NODE_ENV === "production" || env.NODE_ENV === "production") {
    console.error("[seed-core-flow] REFUSED: core-flow demo seed cannot run in production.");
    process.exit(1);
  }

  const seedPassword = process.env.SEED_USER_PASSWORD?.trim() || "TessivraDemo!2026";
  const { pool, db: systemDb } = createDatabaseClient(env.DATABASE_URL);
  const { pool: appPool, db: rawAppDb } = createDatabaseClient(
    env.DATABASE_APP_URL || env.DATABASE_URL,
  );
  const db = createTenantAwareDatabaseProxy(rawAppDb);

  try {
    const auth = createTessivraAuth({
      db: systemDb,
      secret: env.BETTER_AUTH_SECRET,
      baseURL: env.BETTER_AUTH_URL,
      trustedOrigins: [env.CORS_ORIGIN],
      isProduction: false,
    });

    const requesterId = await ensureUser({
      auth,
      systemDb,
      email: REQUESTER.email,
      name: REQUESTER.name,
      password: seedPassword,
    });
    const reviewerId = await ensureUser({
      auth,
      systemDb,
      email: REVIEWER.email,
      name: REVIEWER.name,
      password: seedPassword,
    });
    const orgId = await ensureOrganizationAndMembers({ systemDb, requesterId, reviewerId });

    console.info(
      `[seed-core-flow] Organization ready: ${ORG_NAME} (${orgId}) · requester=${REQUESTER.email} (${REQUESTER.role}) · reviewer=${REVIEWER.email} (${REVIEWER.role})`,
    );

    // Capturing queues run the REAL workers sequentially and idempotently in-process
    const parsePayloads: ParseJobPayload[] = [];
    const extractPayloads: ExtractJobPayload[] = [];
    const changePayloads: ChangeAnalysisJobPayload[] = [];

    const capturingParseQueue: ParseQueue = {
      enqueue(payload) {
        parsePayloads.push(payload);
        return Promise.resolve(`seed-parse-${payload.attemptId}`);
      },
    };
    const capturingExtractQueue: ExtractQueue = {
      enqueue(payload) {
        extractPayloads.push(payload);
        return Promise.resolve(`seed-extract-${payload.runId}`);
      },
    };
    const capturingChangeQueue: ChangeAnalysisQueue = {
      enqueue(payload) {
        changePayloads.push(payload);
        return Promise.resolve(`seed-change-${payload.analysisId}`);
      },
    };

    const documentRepository = new DrizzleDocumentRepository(db);
    const extractionRepository = new DrizzleExtractionRepository(db);
    const changeRepository = new DrizzleChangeAnalysisRepository(db);
    const knowledgeRepository = new DrizzleKnowledgeRepository(db, extractionRepository);
    const storage = new LocalFilesystemStorage(env.RESOLVED_UPLOAD_STORAGE_DIR);

    const embeddingService = new KnowledgeEmbeddingService({
      mode: env.GEMINI_MODE,
      apiKey: env.GEMINI_API_KEY,
      embeddingModel: env.GEMINI_EMBEDDING_MODEL,
      dimensions: env.GEMINI_EMBEDDING_DIMENSIONS,
      timeoutMs: env.GEMINI_TIMEOUT_MS,
    });
    const knowledgeService = new KnowledgeService({
      repository: knowledgeRepository,
      embeddingService,
    });
    const documentService = new DocumentService({
      repository: documentRepository,
      storage,
      parseQueue: capturingParseQueue,
      maxUploadBytes: env.MAX_UPLOAD_BYTES,
    });
    const extractionService = new ExtractionService({
      repository: extractionRepository,
      extractQueue: capturingExtractQueue,
      aiMode: env.GEMINI_MODE,
      modelName: env.GEMINI_MODEL,
      maxInputTokens: env.GEMINI_MAX_INPUT_TOKENS,
      maxOutputTokens: env.GEMINI_MAX_OUTPUT_TOKENS,
      apiKeyConfigured: env.GEMINI_API_KEY.trim().length >= 10,
    });
    const changeService = new ChangeAnalysisService({
      repository: changeRepository,
      changeQueue: capturingChangeQueue,
      aiMode: env.GEMINI_MODE,
      modelName: env.GEMINI_MODEL,
    });

    const doclingClient = new HttpDoclingClient({
      baseUrl: env.DOCLING_BASE_URL,
      internalToken: env.DOCLING_INTERNAL_TOKEN,
      timeoutMs: env.DOCLING_TIMEOUT_MS,
    });
    const geminiExtractor = new GeminiKnowledgeExtractor({
      mode: env.GEMINI_MODE,
      apiKey: env.GEMINI_API_KEY,
      modelName: env.GEMINI_MODEL,
      timeoutMs: env.GEMINI_TIMEOUT_MS,
      maxInputTokens: env.GEMINI_MAX_INPUT_TOKENS,
      maxOutputTokens: env.GEMINI_MAX_OUTPUT_TOKENS,
      pricingOverrides: env.GEMINI_PRICING_OVERRIDES,
    });
    const changeDetector = new PolicyChangeDetector({
      mode: env.GEMINI_MODE,
      apiKey: env.GEMINI_API_KEY,
      modelName: env.GEMINI_MODEL,
      timeoutMs: env.GEMINI_TIMEOUT_MS,
      maxOutputTokens: env.GEMINI_MAX_OUTPUT_TOKENS,
      pricingOverrides: env.GEMINI_PRICING_OVERRIDES,
    });

    const parseWorker = new DocumentParseWorker({
      repository: documentRepository,
      storage,
      doclingClient,
      runInOrgScope: (inp, fn) => runWithTenantScope(rawAppDb, inp.organizationId ?? orgId, fn),
      onParsePublished: async (documentId) => {
        await runWithTenantTransaction(rawAppDb, orgId, () =>
          extractionService.triggerAfterParse(documentId),
        );
      },
    });
    const extractWorker = new DocumentExtractionWorker({
      repository: extractionRepository,
      extractor: geminiExtractor,
      runInOrgScope: (inp, fn) => runWithTenantScope(rawAppDb, inp.organizationId ?? orgId, fn),
      onExtractionPublished: async ({ documentId, runId }) => {
        await runWithTenantTransaction(rawAppDb, orgId, () =>
          knowledgeService.syncDocumentKnowledge({ documentId, extractionRunId: runId }),
        );
      },
    });
    const changeWorker = new PolicyChangeAnalysisWorker({
      repository: changeRepository,
      changeDetector,
      runInOrgScope: (inp, fn) => runWithTenantScope(rawAppDb, inp.organizationId ?? orgId, fn),
      onAnalysisPublished: (event) =>
        runWithTenantTransaction(rawAppDb, event.organizationId, () =>
          knowledgeRepository.materializeAnalysisKnowledge(event),
        ),
    });

    const docIds = new Map<string, string>();
    for (const spec of SEED_DOCUMENTS) {
      const buffer = Buffer.from(spec.content, "utf8");
      const contentHash = crypto.createHash("sha256").update(buffer).digest("hex");

      const existingDoc = await systemDb
        .select({
          id: documents.id,
          status: documents.status,
          activeExtractionRunId: documents.activeExtractionRunId,
        })
        .from(documents)
        .where(and(eq(documents.organizationId, orgId), eq(documents.contentHash, contentHash)))
        .limit(1);

      if (existingDoc[0]) {
        docIds.set(spec.key, existingDoc[0].id);
        console.info(
          `[seed-core-flow] Existing doc reused: ${spec.filename} (${existingDoc[0].status})`,
        );
        continue;
      }

      const previousDocumentId = spec.previousKey ? docIds.get(spec.previousKey) : undefined;
      const uploaded = await runWithTenantTransaction(rawAppDb, orgId, () =>
        documentService.uploadDocument({
          organizationId: orgId,
          originalFilename: spec.filename,
          declaredMimeType: "text/plain",
          buffer,
          ...(previousDocumentId ? { previousDocumentId } : {}),
          ...(spec.logicalTitle ? { logicalTitle: spec.logicalTitle } : {}),
        }),
      );
      docIds.set(spec.key, uploaded.id);
      console.info(`[seed-core-flow] Uploaded source doc: ${spec.filename} (${uploaded.id})`);
    }

    // Drain parse queue -> extract queue using real workers
    while (parsePayloads.length > 0) {
      const payload = parsePayloads.shift();
      if (!payload) break;
      await parseWorker.processJob({
        jobId: `seed-parse-${payload.attemptId}`,
        rawPayload: payload,
        retryCount: 0,
      });
    }

    while (extractPayloads.length > 0) {
      const payload = extractPayloads.shift();
      if (!payload) break;
      await extractWorker.processJob({
        jobId: `seed-extract-${payload.runId}`,
        rawPayload: payload,
        retryCount: 0,
      });
    }

    // Trigger real v4.1 -> v4.2 comparison via ChangeAnalysisService + PolicyChangeAnalysisWorker
    const prevId = docIds.get("return-policy-v4-1");
    const nextId = docIds.get("return-policy-v4-2");
    if (!prevId || !nextId) {
      throw new Error("Missing seeded Return Policy v4.1 or v4.2 document IDs");
    }

    const triggerResult = await changeService.triggerComparison({
      organizationId: orgId,
      previousDocumentId: prevId,
      newDocumentId: nextId,
      force: false,
      runInOrgScope: (fn) => runWithTenantTransaction(rawAppDb, orgId, fn),
    });

    while (changePayloads.length > 0) {
      const payload = changePayloads.shift();
      if (!payload) break;
      await changeWorker.processJob({
        jobId: `seed-change-${payload.analysisId}`,
        rawPayload: payload,
        retryCount: 0,
      });
    }

    const analysisDetail = await runWithTenantTransaction(rawAppDb, orgId, () =>
      changeService.getAnalysisById(triggerResult.analysis.id, orgId),
    );

    console.info(
      `[seed-core-flow] Pipeline complete (geminiMode=${env.GEMINI_MODE}, model=${env.GEMINI_MODEL}).`,
    );
    console.info(
      `[seed-core-flow] Analysis ${analysisDetail.id} (gen #${String(analysisDetail.analysisGeneration)}): status=${analysisDetail.executionStatus}, changes=${String(analysisDetail.changes.length)}, findings=${String(analysisDetail.findings.length)}`,
    );
    for (const c of analysisDetail.changes) {
      console.info(
        `  - Change [${c.changeType}/${c.significance}]: ${c.affectedConcept} (${c.previousValue ?? "null"} -> ${c.newValue ?? "null"})`,
      );
    }
    for (const f of analysisDetail.findings) {
      console.info(
        `  - Finding [${f.impactClassification}/${f.relationshipType}/${f.reviewStatus}]: ${f.affectedDocumentFilename} — ${f.reason}`,
      );
    }
    console.info(
      `[seed-core-flow] Dev accounts ready (password from SEED_USER_PASSWORD or default dev password): requester=${REQUESTER.email} (member), reviewer=${REVIEWER.email} (reviewer).`,
    );
  } finally {
    await Promise.all([pool.end(), appPool.end()]);
  }
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : "Unknown seed error";
  console.error(`[seed-core-flow] Failed: ${msg}`);
  process.exit(1);
});
