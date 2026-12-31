import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { config as loadDotenv } from "dotenv";
import { and, eq, sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GeminiKnowledgeExtractor } from "../ai/gemini-extractor.js";
import { createApp } from "../app.js";
import { PolicyChangeDetector } from "../impact/change-detector.js";
import { DrizzleChangeAnalysisRepository } from "../db/change-repository.js";
import { createDatabaseClient } from "../db/client.js";
import { DrizzleDocumentRepository } from "../db/document-repository.js";
import { DrizzleExtractionRepository } from "../db/extraction-repository.js";
import { DrizzleIntegrationRepository } from "../db/integration-repository.js";
import { DrizzleKnowledgeRepository } from "../db/knowledge-repository.js";
import { integrationCheckpoints, integrationConnections } from "../db/integration-schema.js";
import { documents } from "../db/schema.js";
import {
  APP_RLS_ROLE,
  createTenantAwareDatabaseProxy,
  runWithTenantScope,
  runWithTenantTransaction,
} from "../db/tenant-context.js";
import { CredentialVault } from "../integrations/credentials.js";
import { NormalizedEventInboxService } from "../integrations/event-inbox.js";
import {
  GOOGLE_DOC_MIME,
  GOOGLE_SHEET_MIME,
  GOOGLE_SLIDE_MIME,
  GoogleDriveAuthExpiredError,
  GoogleDriveCursorExpiredError,
  GoogleDriveExportLimitError,
  type DriveChangeItem,
  type DriveFileMetadata,
  type DriveFolderItem,
  type GoogleDriveApiClient,
} from "../integrations/google-drive/client.js";
import { GoogleDriveConnector } from "../integrations/google-drive/connector.js";
import {
  GoogleOAuthRevokedError,
  GoogleOAuthService,
  type GoogleOAuthClientAdapter,
} from "../integrations/google-drive/oauth.js";
import { ConnectorRegistry } from "../integrations/registry.js";
import { createIntegrationResourceIngestor } from "../integrations/resource-ingestor.js";
import { PolicyChangeAnalysisWorker } from "../jobs/change-worker.js";
import { DocumentExtractionWorker } from "../jobs/extract-worker.js";
import { IntegrationWorker } from "../jobs/integration-worker.js";
import { DocumentParseWorker } from "../jobs/parse-worker.js";
import { KnowledgeEmbeddingService } from "../knowledge/embedding-service.js";
import { createDatabaseTenantRunner, type AuthContext } from "../middleware/auth.js";
import type { DoclingParserClient, DoclingParseResponse } from "../parsing/docling-client.js";
import { ChangeAnalysisService } from "../services/change-service.js";
import { DocumentService } from "../services/document-service.js";
import { ExtractionService } from "../services/extraction-service.js";
import { IntegrationService } from "../services/integration-service.js";
import { KnowledgeService } from "../services/knowledge-service.js";
import { LocalFilesystemStorage } from "../storage/local-storage.js";

loadDotenv({ path: path.resolve(import.meta.dirname, "../../../../.env"), quiet: true });

const DATABASE_URL = process.env.DATABASE_URL;
const RUN_PG_TESTS = Boolean(DATABASE_URL && process.env.TESSIVRA_RUN_PG_TESTS === "1");

function buildMinimalDocxBuffer(text: string): Buffer {
  const files = [
    {
      name: "[Content_Types].xml",
      data: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      ),
    },
    {
      name: "_rels/.rels",
      data: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      ),
    },
    {
      name: "word/document.xml",
      data: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
      ),
    },
  ];
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const nameBuf = Buffer.from(file.name, "utf-8");
    const size = file.data.length;
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt32LE(size, 18);
    localHeader.writeUInt32LE(size, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localParts.push(localHeader, nameBuf, file.data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt32LE(size, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt32LE(offset, 42);
    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + size;
  }
  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, centralDir, eocd]);
}

class InMemoryMockGoogleOAuth {
  public nextCodeResponse: {
    access_token?: string;
    refresh_token?: string;
    expiry_date?: number;
    scope?: string;
  } = {
    access_token: "access-token-initial",
    refresh_token: "refresh-token-1",
    expiry_date: Date.now() + 3600_000,
    scope: "https://www.googleapis.com/auth/drive.file openid email profile",
  };
  public nextRefreshError: Error | null = null;
  public nextExchangeError: Error | null = null;
  public refreshedAccessToken = "access-token-refreshed";
  public revokedTokens: string[] = [];
  public accountEmail = "policy-owner@acme.test";

  createService(overrides?: { clientId?: string; clientSecret?: string }): GoogleOAuthService {
    return new GoogleOAuthService({
      config: {
        clientId: overrides?.clientId ?? "mock-google-client-id",
        clientSecret: overrides?.clientSecret ?? "mock-google-client-secret",
        redirectUri: "http://localhost:4000/api/integrations/google-drive/oauth/callback",
        stateSecret: "test_google_oauth_state_secret_at_least_32c",
        allowedRedirectOrigins: ["http://localhost:4000"],
      },
      createOAuthClient: (): GoogleOAuthClientAdapter => ({
        generateAuthUrl: (opts) => {
          const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
          url.searchParams.set("state", opts.state);
          url.searchParams.set("scope", opts.scope.join(" "));
          url.searchParams.set("code_challenge", opts.code_challenge);
          url.searchParams.set("code_challenge_method", opts.code_challenge_method);
          url.searchParams.set("access_type", opts.access_type);
          url.searchParams.set("redirect_uri", opts.redirect_uri);
          return url.toString();
        },
        getToken: () => {
          if (this.nextExchangeError) {
            return Promise.reject(this.nextExchangeError);
          }
          return Promise.resolve({ tokens: this.nextCodeResponse });
        },
        setCredentials: () => {
          // No-op in mock
        },
        refreshAccessToken: () => {
          if (this.nextRefreshError) {
            return Promise.reject(this.nextRefreshError);
          }
          return Promise.resolve({
            credentials: {
              access_token: this.refreshedAccessToken,
              expiry_date: Date.now() + 3600_000,
              scope: this.nextCodeResponse.scope,
            },
          });
        },
        revokeToken: (token) => {
          this.revokedTokens.push(token);
          return Promise.resolve({});
        },
      }),
      fetchUserInfo: () =>
        Promise.resolve({
          sub: "google-sub-12345",
          email: this.accountEmail,
          name: "Policy Owner",
        }),
    });
  }
}

class InMemoryMockDriveApi implements GoogleDriveApiClient {
  public folders: DriveFolderItem[] = [];
  public filesByFolder = new Map<string, DriveFileMetadata[]>();
  public filesById = new Map<string, DriveFileMetadata>();
  public fileContents = new Map<string, Buffer>();
  public exportsByKey = new Map<string, Buffer>();
  public permissionResponses = new Map<string, { aclPrincipals: string[]; failClosed: boolean }>();
  public startPageToken = "page-token-100";
  public changesPages = new Map<
    string,
    { nextPageToken: string | null; newStartPageToken: string | null; changes: DriveChangeItem[] }
  >();
  public throw410OnToken: string | null = null;
  public throw401OnceForToken: string | null = null;
  public stoppedChannels: Array<{ channelId: string; resourceId: string }> = [];
  public registeredWatches: Array<{ channelId: string; webhookToken: string; pageToken: string }> =
    [];
  public exportSizeLimitFileIds = new Set<string>();

  listFolders(input: {
    accessToken: string;
    pageToken?: string;
    parentFolderId?: string;
    query?: string;
    pageSize?: number;
  }): Promise<{ folders: DriveFolderItem[]; nextPageToken: string | null }> {
    if (this.throw401OnceForToken === input.accessToken) {
      this.throw401OnceForToken = null;
      return Promise.reject(new GoogleDriveAuthExpiredError());
    }
    const filtered = this.folders.filter((f) => {
      if (input.parentFolderId && !f.parents.includes(input.parentFolderId)) return false;
      if (input.query && !f.name.toLowerCase().includes(input.query.toLowerCase())) return false;
      return true;
    });
    const offset = input.pageToken ? Number(input.pageToken) : 0;
    const size = input.pageSize ?? 2;
    const slice = filtered.slice(offset, offset + size);
    const nextToken = offset + size < filtered.length ? String(offset + size) : null;
    return Promise.resolve({ folders: slice, nextPageToken: nextToken });
  }

  getFolderMetadata(input: { accessToken: string; folderId: string }): Promise<DriveFolderItem> {
    const found = this.folders.find((f) => f.id === input.folderId);
    if (!found) {
      return Promise.reject(new Error(`Folder ${input.folderId} not found or inaccessible`));
    }
    return Promise.resolve(found);
  }

  listFilesInFolder(input: {
    accessToken: string;
    folderId: string;
    pageToken?: string;
  }): Promise<{ files: DriveFileMetadata[]; nextPageToken: string | null }> {
    const list = this.filesByFolder.get(input.folderId) ?? [];
    const offset = input.pageToken ? Number(input.pageToken) : 0;
    const slice = list.slice(offset, offset + 2);
    const nextToken = offset + 2 < list.length ? String(offset + 2) : null;
    return Promise.resolve({ files: slice, nextPageToken: nextToken });
  }

  getFileMetadata(input: { fileId: string }): Promise<DriveFileMetadata> {
    const meta = this.filesById.get(input.fileId);
    if (!meta) return Promise.reject(new Error(`File ${input.fileId} not found`));
    return Promise.resolve(meta);
  }

  listFilePermissions(input: {
    fileId: string;
  }): Promise<{ aclPrincipals: string[]; failClosed: boolean }> {
    return Promise.resolve(
      this.permissionResponses.get(input.fileId) ?? {
        aclPrincipals: ["user:policy-owner@acme.test"],
        failClosed: false,
      },
    );
  }

  downloadFileBytes(input: { fileId: string; maxBytes: number }): Promise<Buffer> {
    const buf = this.fileContents.get(input.fileId);
    if (!buf) return Promise.reject(new Error(`Missing bytes for ${input.fileId}`));
    if (buf.length > input.maxBytes) {
      return Promise.reject(new Error("Downloaded bytes exceed limit"));
    }
    return Promise.resolve(buf);
  }

  exportWorkspaceFileBytes(input: {
    fileId: string;
    mimeType: string;
    maxBytes: number;
  }): Promise<Buffer> {
    if (this.exportSizeLimitFileIds.has(input.fileId) && input.mimeType !== "text/plain") {
      return Promise.reject(new GoogleDriveExportLimitError());
    }
    const buf =
      this.exportsByKey.get(`${input.fileId}:${input.mimeType}`) ??
      this.exportsByKey.get(input.fileId);
    if (!buf) {
      return Promise.reject(
        new Error(`Missing export payload for ${input.fileId} (${input.mimeType})`),
      );
    }
    if (buf.length > input.maxBytes) {
      return Promise.reject(new Error("Exported bytes exceed limit"));
    }
    return Promise.resolve(buf);
  }

  getStartPageToken(): Promise<string> {
    return Promise.resolve(this.startPageToken);
  }

  listChanges(input: { pageToken: string }) {
    if (this.throw410OnToken === input.pageToken) {
      this.throw410OnToken = null;
      return Promise.reject(new GoogleDriveCursorExpiredError());
    }
    const page = this.changesPages.get(input.pageToken);
    if (!page) {
      return Promise.resolve({
        nextPageToken: null,
        newStartPageToken: input.pageToken,
        changes: [],
      });
    }
    return Promise.resolve(page);
  }

  watchChanges(input: {
    pageToken: string;
    channelId: string;
    webhookToken: string;
    expirationMs: number;
  }) {
    this.registeredWatches.push({
      channelId: input.channelId,
      webhookToken: input.webhookToken,
      pageToken: input.pageToken,
    });
    return Promise.resolve({
      channelId: input.channelId,
      resourceId: `res-${input.channelId}`,
      expirationMs: input.expirationMs,
    });
  }

  stopChannel(input: { channelId: string; resourceId: string }): Promise<void> {
    this.stoppedChannels.push(input);
    return Promise.resolve();
  }
}

describe("M1 Google Drive OAuth & Sync Unit Guards", () => {
  it("rejects unconfigured OAuth, tampered/invalid state, and SSRF webhook URLs", async () => {
    const mockOAuth = new InMemoryMockGoogleOAuth();
    const unconfigured = mockOAuth.createService({ clientId: "", clientSecret: "" });
    expect(unconfigured.isConfigured()).toBe(false);
    expect(() => {
      unconfigured.assertConfigured();
    }).toThrow(/GOOGLE_OAUTH_NOT_CONFIGURED|configured/);

    const configured = mockOAuth.createService();
    const { state } = configured.signStateToken(crypto.randomUUID());
    expect(() => configured.verifyStateToken(`${state}tampered`)).toThrow();
    expect(() =>
      configured.validateRedirectUri("https://evil.example.com/oauth/callback"),
    ).toThrow();

    mockOAuth.nextRefreshError = Object.assign(new Error("invalid_grant"), {
      response: { data: { error: "invalid_grant" } },
    });
    await expect(
      configured.ensureValidCredentials(
        {
          accessToken: "expired",
          refreshToken: "revoked-refresh",
          expiresAt: new Date(Date.now() - 60_000).toISOString(),
        },
        { forceRefresh: true },
      ),
    ).rejects.toBeInstanceOf(GoogleOAuthRevokedError);

    const driveConnector = new GoogleDriveConnector({
      driveClient: new InMemoryMockDriveApi(),
      oauthService: configured,
      maxUploadBytes: 1024 * 1024,
    });
    await expect(
      driveConnector.ensureWatchChannel(
        {
          organizationId: "org-1",
          connectionId: "conn-1",
          connectorType: "google_drive",
          config: { watchCallbackUrl: "https://169.254.169.254/hook" },
          credentials: {
            accessToken: "t",
            expiresAt: new Date(Date.now() + 600_000).toISOString(),
          },
        },
        null,
      ),
    ).rejects.toThrow();
  });
});

describe.skipIf(!RUN_PG_TESTS)(
  "M1 — Google Drive OAuth, Folder Sync, Changes API, Webhooks & End-to-End Ingestion",
  () => {
    let dbClient: ReturnType<typeof createDatabaseClient>;
    let tmpDir: string;
    const createdConnectionIds: string[] = [];
    const createdOrgIds: string[] = [];

    beforeAll(async () => {
      if (!DATABASE_URL) throw new Error("DATABASE_URL required");
      dbClient = createDatabaseClient(DATABASE_URL);
      tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tessivra-m1-test-"));
    });

    afterAll(async () => {
      for (const orgId of createdOrgIds) {
        await dbClient.db.delete(documents).where(eq(documents.organizationId, orgId));
      }
      for (const connId of createdConnectionIds) {
        await dbClient.db
          .delete(integrationConnections)
          .where(eq(integrationConnections.id, connId))
          .catch(() => undefined);
      }
      await dbClient.pool.end();
      await fs.rm(tmpDir, { recursive: true, force: true });
    });

    function createStack(input: {
      mockOAuth: InMemoryMockGoogleOAuth;
      mockDrive: InMemoryMockDriveApi;
      maxUploadBytes?: number;
    }) {
      const dbProxy = createTenantAwareDatabaseProxy(dbClient.db);
      const docRepo = new DrizzleDocumentRepository(dbProxy);
      const extractionRepo = new DrizzleExtractionRepository(dbProxy);
      const changeRepo = new DrizzleChangeAnalysisRepository(dbProxy);
      const knowledgeRepo = new DrizzleKnowledgeRepository(dbProxy, extractionRepo);
      const intRepo = new DrizzleIntegrationRepository(dbProxy);

      const vault = new CredentialVault({
        activeKeyId: "v1",
        primaryKey: crypto.randomBytes(32).toString("hex"),
      });
      const oauthService = input.mockOAuth.createService();
      const connector = new GoogleDriveConnector({
        driveClient: input.mockDrive,
        oauthService,
        maxUploadBytes: input.maxUploadBytes ?? 2 * 1024 * 1024,
        maxSyncFiles: 100,
        webhookBaseUrl: "https://api.tessivra.example.com",
      });
      const registry = new ConnectorRegistry();
      registry.register(connector);

      const storage = new LocalFilesystemStorage(tmpDir);
      const doclingClient: DoclingParserClient = {
        parseDocument({ filename, mimeType, buffer }): Promise<DoclingParseResponse> {
          let text = buffer.toString("utf-8");
          if (
            mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          ) {
            const match = /<w:t>([^<]+)<\/w:t>/.exec(text);
            text = match?.[1] ?? text;
          }
          const heading = filename.replace(/\.[a-z0-9]+$/i, "");
          return Promise.resolve({
            parserVersion: "docling-2.156.0-test",
            doclingStatus: "success",
            pageCount: null,
            warnings: [],
            sections: [
              {
                ordinal: 0,
                heading,
                headingLevel: 1,
                sectionPath: [heading],
                content: text.trim() || `${heading} placeholder section`,
                pageNo: null,
                anchor: {
                  kind: "structured_node",
                  sectionPath: [heading],
                  itemType: "paragraph",
                  doclingItemRef: "#/texts/0",
                },
              },
            ],
            pageCoverage: null,
          });
        },
      };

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

      const changeDetector = new PolicyChangeDetector({
        mode: "mock",
        apiKey: "",
        modelName: "gemini-3.5-flash-lite",
        timeoutMs: 10000,
        maxOutputTokens: 2048,
      });

      const resolveWorkerOrgScope = async (
        scopeInput: { documentId: string; organizationId?: string },
        fn: () => Promise<void>,
      ): Promise<void> => {
        let orgId = scopeInput.organizationId?.trim();
        if (!orgId) {
          orgId = await dbProxy.transaction(async (tx) => {
            const rows = await tx
              .select({ organizationId: documents.organizationId })
              .from(documents)
              .where(eq(documents.id, scopeInput.documentId))
              .limit(1);
            return rows[0]?.organizationId;
          });
        }
        if (!orgId) {
          throw new Error(`Missing organizationId for worker document ${scopeInput.documentId}`);
        }
        await runWithTenantScope(dbClient.db, orgId, fn);
      };

      const changeWorker = new PolicyChangeAnalysisWorker({
        repository: changeRepo,
        changeDetector,
        runInOrgScope: resolveWorkerOrgScope,
        onAnalysisPublished: (ev) =>
          runWithTenantTransaction(dbClient.db, ev.organizationId, () =>
            knowledgeRepo.materializeAnalysisKnowledge(ev),
          ),
      });

      const changeService = new ChangeAnalysisService({
        repository: changeRepo,
        changeQueue: {
          enqueue: async (payload) => {
            await changeWorker.processJob({
              jobId: `chg-${payload.analysisId}`,
              rawPayload: payload,
              retryCount: 0,
            });
            return `chg-${payload.analysisId}`;
          },
        },
        aiMode: "mock",
        modelName: "gemini-3.5-flash-lite",
      });

      const geminiExtractor = new GeminiKnowledgeExtractor({
        mode: "mock",
        apiKey: "",
        modelName: "gemini-3.5-flash-lite",
        timeoutMs: 10000,
        maxInputTokens: 16000,
        maxOutputTokens: 2048,
      });

      let lastExtractionCallbackError: string | null = null;
      const extractWorker = new DocumentExtractionWorker({
        repository: extractionRepo,
        extractor: geminiExtractor,
        runInOrgScope: resolveWorkerOrgScope,
        onExtractionPublished: async ({ documentId, runId }) => {
          try {
            const docRow = await dbProxy.transaction(async (tx) => {
              const rows = await tx
                .select({
                  organizationId: documents.organizationId,
                  previousVersionId: documents.previousVersionId,
                })
                .from(documents)
                .where(eq(documents.id, documentId))
                .limit(1);
              return rows[0];
            });
            if (!docRow) {
              lastExtractionCallbackError = `missing docRow for ${documentId}`;
              return;
            }
            await runWithTenantTransaction(dbClient.db, docRow.organizationId, async () => {
              await knowledgeService.syncDocumentKnowledge({ documentId, extractionRunId: runId });
              if (docRow.previousVersionId) {
                await changeService.triggerComparison({
                  organizationId: docRow.organizationId,
                  previousDocumentId: docRow.previousVersionId,
                  newDocumentId: documentId,
                });
              }
            });
          } catch (cbErr: unknown) {
            lastExtractionCallbackError =
              cbErr instanceof Error ? (cbErr.stack ?? cbErr.message) : String(cbErr);
            throw cbErr;
          }
        },
      });

      const extractionService = new ExtractionService({
        repository: extractionRepo,
        extractQueue: {
          enqueue: async (payload) => {
            await extractWorker.processJob({
              jobId: `ext-${payload.runId}`,
              rawPayload: payload,
              retryCount: 0,
            });
            return `ext-${payload.runId}`;
          },
        },
        aiMode: "mock",
        modelName: "gemini-3.5-flash-lite",
        maxInputTokens: 16000,
        maxOutputTokens: 2048,
        apiKeyConfigured: false,
      });

      const parseWorker = new DocumentParseWorker({
        repository: docRepo,
        storage,
        doclingClient,
        runInOrgScope: resolveWorkerOrgScope,
        onParsePublished: async (documentId) => {
          const orgId = await dbProxy.transaction(async (tx) => {
            const rows = await tx
              .select({ organizationId: documents.organizationId })
              .from(documents)
              .where(eq(documents.id, documentId))
              .limit(1);
            return rows[0]?.organizationId;
          });
          if (!orgId) return;
          await runWithTenantTransaction(dbClient.db, orgId, () =>
            extractionService.triggerAfterParse(documentId),
          );
        },
      });

      const documentService = new DocumentService({
        repository: docRepo,
        storage,
        parseQueue: {
          enqueue: async (payload) => {
            await parseWorker.processJob({
              jobId: `parse-${payload.attemptId}`,
              rawPayload: payload,
              retryCount: 0,
            });
            return `parse-${payload.attemptId}`;
          },
        },
        maxUploadBytes: input.maxUploadBytes ?? 2 * 1024 * 1024,
      });

      const worker = new IntegrationWorker({
        repository: intRepo,
        registry,
        vault,
        runInOrgScope: (orgId, fn) => runWithTenantScope(dbClient.db, orgId, fn),
        onIngestResource: createIntegrationResourceIngestor({
          documentService,
          documentRepository: docRepo,
        }),
      });

      const inboxService = new NormalizedEventInboxService({ repository: intRepo });
      const integrationService = new IntegrationService({
        repository: intRepo,
        registry,
        vault,
        queue: {
          enqueue: async (payload) => {
            await worker.processJob({
              jobId: `boss-${payload.runId}`,
              rawPayload: payload,
              retryCount: 0,
            });
            return `boss-${payload.runId}`;
          },
        },
        googleOAuthService: oauthService,
        googleDriveClient: input.mockDrive,
        inboxService,
        resolveWebhookChannel: async (channelId) => {
          const rows = await dbClient.db
            .select({
              organizationId: integrationCheckpoints.organizationId,
              connectionId: integrationCheckpoints.connectionId,
              webhookTokenHash: integrationCheckpoints.webhookTokenHash,
            })
            .from(integrationCheckpoints)
            .where(
              and(
                eq(integrationCheckpoints.channelId, channelId),
                eq(integrationCheckpoints.checkpointType, "channel_watch"),
              ),
            )
            .limit(1);
          const m = rows[0];
          if (!m?.webhookTokenHash) return null;
          return {
            organizationId: m.organizationId,
            connectionId: m.connectionId,
            webhookTokenHash: m.webhookTokenHash,
          };
        },
        listExpiringWatchTargets: async (beforeDate) =>
          dbClient.db
            .select({
              organizationId: integrationCheckpoints.organizationId,
              connectionId: integrationCheckpoints.connectionId,
              scopeKey: integrationCheckpoints.scopeKey,
            })
            .from(integrationCheckpoints)
            .where(
              and(
                eq(integrationCheckpoints.checkpointType, "channel_watch"),
                sql`${integrationCheckpoints.channelExpiresAt} IS NOT NULL`,
                sql`${integrationCheckpoints.channelExpiresAt} < ${beforeDate}`,
              ),
            ),
        runInOrgTransaction: (orgId, fn) => runWithTenantTransaction(dbClient.db, orgId, fn),
      });

      let currentAuth: AuthContext | null = null;
      const app = createApp({
        env: { CORS_ORIGIN: "http://localhost:5173", MAX_UPLOAD_BYTES: 2 * 1024 * 1024 },
        checkDatabase: () =>
          Promise.resolve({
            connected: true,
            latencyMs: 1,
            pgvector: { installed: true, version: "0.8.7" },
          }),
        authResolver: () => Promise.resolve(currentAuth),
        tenantRunner: createDatabaseTenantRunner(dbClient.db),
        documentService,
        extractionService,
        changeService,
        knowledgeService,
        integrationService,
      });

      return {
        app,
        setAuth: (next: AuthContext | null) => {
          currentAuth = next;
        },
        integrationService,
        changeService,
        intRepo,
        getLastCallbackError: () => lastExtractionCallbackError,
      };
    }

    it("executes OAuth security, folder scoping, initial & incremental sync, Changes API 410, webhooks, and v1->v2 change-impact end-to-end", async () => {
      const nonce = crypto.randomUUID().slice(0, 8);
      const orgA = `org-m1-a-${nonce}`;
      const orgB = `org-m1-b-${nonce}`;
      createdOrgIds.push(orgA, orgB);

      const mockOAuth = new InMemoryMockGoogleOAuth();
      const mockDrive = new InMemoryMockDriveApi();

      mockDrive.folders = [
        {
          id: "folder-policies",
          name: "Corporate Policies",
          parents: ["root"],
          driveId: null,
          modifiedTime: "2026-12-01T00:00:00Z",
          webViewLink: "https://drive.google.com/drive/folders/folder-policies",
        },
        {
          id: "folder-sub-sop",
          name: "Customer Support SOPs",
          parents: ["folder-policies"],
          driveId: null,
          modifiedTime: "2026-12-01T00:00:00Z",
          webViewLink: null,
        },
        {
          id: "folder-private",
          name: "Executive Compensation",
          parents: ["root"],
          driveId: null,
          modifiedTime: "2026-12-01T00:00:00Z",
          webViewLink: null,
        },
      ];

      const refundDocV1: DriveFileMetadata = {
        id: "drive-refund-policy",
        name: "Refund Policy",
        mimeType: GOOGLE_DOC_MIME,
        parents: ["folder-policies"],
        trashed: false,
        modifiedTime: "2026-12-02T10:00:00Z",
        headRevisionId: "rev-1",
        webViewLink: "https://docs.google.com/document/d/drive-refund-policy/edit",
      };
      const supportSopDoc: DriveFileMetadata = {
        id: "drive-support-sop",
        name: "Support SOP.txt",
        mimeType: "text/plain",
        size: "256",
        parents: ["folder-sub-sop"],
        trashed: false,
        modifiedTime: "2026-12-02T10:00:00Z",
        version: "1",
        webViewLink: "https://drive.google.com/file/d/drive-support-sop/view",
      };
      const sheetFaqDoc: DriveFileMetadata = {
        id: "drive-faq-sheet",
        name: "Customer FAQ Matrix",
        mimeType: GOOGLE_SHEET_MIME,
        parents: ["folder-policies"],
        trashed: false,
        modifiedTime: "2026-12-02T10:00:00Z",
        version: "1",
      };
      const slidesDoc: DriveFileMetadata = {
        id: "drive-training-slides",
        name: "Agent Onboarding Slides",
        mimeType: GOOGLE_SLIDE_MIME,
        parents: ["folder-policies"],
        trashed: false,
        modifiedTime: "2026-12-02T10:00:00Z",
        version: "1",
      };
      const videoUnsupported: DriveFileMetadata = {
        id: "drive-video-skip",
        name: "AllHands.mp4",
        mimeType: "video/mp4",
        parents: ["folder-policies"],
        trashed: false,
      };
      const tooLargePdf: DriveFileMetadata = {
        id: "drive-huge-pdf",
        name: "HugeArchive.pdf",
        mimeType: "application/pdf",
        size: String(5 * 1024 * 1024),
        parents: ["folder-policies"],
        trashed: false,
      };

      mockDrive.filesByFolder.set("folder-policies", [
        refundDocV1,
        sheetFaqDoc,
        slidesDoc,
        videoUnsupported,
      ]);
      mockDrive.filesByFolder.set("folder-sub-sop", [supportSopDoc]);

      for (const f of [
        refundDocV1,
        supportSopDoc,
        sheetFaqDoc,
        slidesDoc,
        videoUnsupported,
        tooLargePdf,
      ]) {
        mockDrive.filesById.set(f.id, f);
      }

      // Export payloads (triggers exportSizeLimit fallback -> text/plain for largeSlides)
      mockDrive.exportsByKey.set(
        `${refundDocV1.id}:application/vnd.openxmlformats-officedocument.wordprocessingml.document`,
        buildMinimalDocxBuffer(
          "Customers can request a full refund within 7 calendar days of order delivery.",
        ),
      );
      mockDrive.exportsByKey.set(
        `${sheetFaqDoc.id}:text/csv`,
        Buffer.from("Question,Policy\nRefund Window,7 calendar days\n", "utf-8"),
      );
      mockDrive.exportSizeLimitFileIds.add(slidesDoc.id);
      mockDrive.exportsByKey.set(
        `${slidesDoc.id}:text/plain`,
        Buffer.from("Onboarding Deck: Refunds apply within 7 calendar days.", "utf-8"),
      );
      mockDrive.fileContents.set(
        supportSopDoc.id,
        Buffer.from(
          "Customer Support SOP\n\nCustomer Support agents verify 7 calendar days before processing any refund request.",
          "utf-8",
        ),
      );

      // Permission fails closed on supportSopDoc -> aclSnapshot stored empty cleanly
      mockDrive.permissionResponses.set(supportSopDoc.id, {
        aclPrincipals: [],
        failClosed: true,
      });

      const { app, setAuth, integrationService, getLastCallbackError } = createStack({
        mockOAuth,
        mockDrive,
        maxUploadBytes: 1024 * 1024,
      });

      const orgAAdmin: AuthContext = {
        userId: `u-admin-a-${nonce}`,
        userEmail: "admin@a.test",
        userName: "Admin A",
        organizationId: orgA,
        organizationName: "Org A",
        organizationSlug: `org-a-${nonce}`,
        role: "admin",
        reviewerIdentity: "Admin A <admin@a.test>",
      };
      setAuth(orgAAdmin);

      // 1. Start OAuth flow -> validates PKCE + state generation
      const startRes = await request(app)
        .post("/api/integrations/google-drive/oauth/start")
        .send({ connectionName: "Acme Policy Drive", scopeProfile: "drive.file" });
      expect(startRes.status).toBe(200);
      const { authorizationUrl, state } = startRes.body as {
        authorizationUrl: string;
        state: string;
      };
      expect(authorizationUrl).toContain("code_challenge_method=S256");
      expect(authorizationUrl).toContain("access_type=offline");
      expect(authorizationUrl).toContain("drive.file");

      // 2. Callback CSRF guard: different user or different org MUST fail 403!
      setAuth({ ...orgAAdmin, userId: "u-attacker" });
      const csrfUserRes = await request(app).get(
        `/api/integrations/google-drive/oauth/callback?state=${encodeURIComponent(state)}&code=auth-code-1&format=json`,
      );
      expect(csrfUserRes.status).toBe(403);

      setAuth({ ...orgAAdmin, organizationId: orgB });
      const csrfOrgRes = await request(app).get(
        `/api/integrations/google-drive/oauth/callback?state=${encodeURIComponent(state)}&code=auth-code-1&format=json`,
      );
      expect(csrfOrgRes.status).toBe(403);

      // 3. Valid callback completes OAuth & stores encrypted tokens (never leaked!)
      setAuth(orgAAdmin);
      const cbRes = await request(app).get(
        `/api/integrations/google-drive/oauth/callback?state=${encodeURIComponent(state)}&code=auth-code-1&format=json`,
      );
      expect(cbRes.status).toBe(200);
      const connectedConn = (
        cbRes.body as {
          connection: {
            id: string;
            status: string;
            externalAccountId: string;
            hasActiveCredential: boolean;
          };
        }
      ).connection;
      createdConnectionIds.push(connectedConn.id);
      expect(connectedConn.status).toBe("active");
      expect(connectedConn.externalAccountId).toBe("policy-owner@acme.test");
      expect(connectedConn.hasActiveCredential).toBe(true);
      expect(JSON.stringify(cbRes.body)).not.toContain("access-token-initial");
      expect(JSON.stringify(cbRes.body)).not.toContain("refresh-token-1");

      // 4. Replay of same OAuth state MUST fail 403
      const replayRes = await request(app).get(
        `/api/integrations/google-drive/oauth/callback?state=${encodeURIComponent(state)}&code=auth-code-1&format=json`,
      );
      expect(replayRes.status).toBe(403);

      // 5. Folder browsing supports pagination & rejects cross-org RLS access
      const page1 = await request(app).get(
        `/api/integrations/connections/${connectedConn.id}/folders`,
      );
      expect(page1.status).toBe(200);
      const p1Body = page1.body as { folders: DriveFolderItem[]; nextPageToken: string | null };
      expect(p1Body.folders).toHaveLength(2);
      expect(p1Body.nextPageToken).toBe("2");

      const page2 = await request(app).get(
        `/api/integrations/connections/${connectedConn.id}/folders?pageToken=2`,
      );
      expect((page2.body as { folders: DriveFolderItem[] }).folders[0]?.id).toBe("folder-private");

      // Non-existent / invalid folder fails server-side validation
      const invalidFolderSave = await request(app)
        .put(`/api/integrations/connections/${connectedConn.id}/folders`)
        .send({ folderIds: ["folder-does-not-exist"] });
      expect(invalidFolderSave.status).toBe(500);

      // Save Corporate Policies root folder (auto-discovers child Support SOPs subfolder)
      const saveFoldersRes = await request(app)
        .put(`/api/integrations/connections/${connectedConn.id}/folders`)
        .send({ folderIds: ["folder-policies"], includeSubfolders: true });
      expect(saveFoldersRes.status).toBe(200);

      // 6. Trigger Initial Sync -> downloads, exports (Docs + Sheets CSV + Slides fallback + skips MP4), runs Docling + Extraction + Knowledge!
      mockDrive.throw401OnceForToken = "access-token-initial"; // Exercises transparent 401 token refresh during sync!
      const initSyncRes = await request(app)
        .post(`/api/integrations/connections/${connectedConn.id}/sync`)
        .send({ mode: "initial" });
      expect(initSyncRes.status).toBe(202);
      const initRun = (
        initSyncRes.body as {
          run: {
            status: string;
            itemsIngested: number;
            itemsSkipped: number;
            errorMessage: string | null;
          };
        }
      ).run;
      expect(initRun).toMatchObject({
        status: "succeeded",
        itemsIngested: 4,
        itemsSkipped: 1, // AllHands.mp4 skipped transparently
      });
      expect(initRun.errorMessage).toContain("falling back to plain text");

      // Verify all 4 ingested documents exist in PostgreSQL & duplicate re-sync skips unchanged hashes!
      const orgDocsAfterInitial = await runWithTenantTransaction(dbClient.db, orgA, (tx) =>
        tx.select().from(documents),
      );
      expect(orgDocsAfterInitial).toHaveLength(4);

      const repeatInitial = await request(app)
        .post(`/api/integrations/connections/${connectedConn.id}/sync`)
        .send({ mode: "initial" });
      expect(
        (repeatInitial.body as { run: { itemsSkipped: number; itemsIngested: number } }).run,
      ).toMatchObject({
        itemsIngested: 0,
        itemsSkipped: 5, // 4 unchanged content hashes + 1 unsupported MP4
      });

      // 7. Register watch channel + simulate webhook notification security
      const watchRes = await request(app).post(
        `/api/integrations/connections/${connectedConn.id}/watch`,
      );
      expect(watchRes.status).toBe(200);
      const registeredWatch = mockDrive.registeredWatches[0];
      expect(registeredWatch).toBeDefined();

      // Bad webhook token -> 401
      const badHook = await request(app)
        .post("/api/integrations/google-drive/webhook")
        .set("X-Goog-Channel-ID", registeredWatch?.channelId ?? "")
        .set("X-Goog-Resource-ID", "res-1")
        .set("X-Goog-Resource-State", "change")
        .set("X-Goog-Channel-Token", "wrong-token");
      expect(badHook.status).toBe(401);

      // Sync verification handshake -> 200 without queuing sync
      const syncPing = await request(app)
        .post("/api/integrations/google-drive/webhook")
        .set("X-Goog-Channel-ID", registeredWatch?.channelId ?? "")
        .set("X-Goog-Resource-ID", "res-1")
        .set("X-Goog-Resource-State", "sync")
        .set("X-Goog-Channel-Token", registeredWatch?.webhookToken ?? "");
      expect(syncPing.status).toBe(200);
      expect(syncPing.body).toMatchObject({ action: "sync_handshake" });

      // 8. Modify Refund Policy in Google Drive from 7 calendar days -> 14 calendar days,
      //    trash Slides, move unallowed Executive file into out-of-scope, trigger Webhook change ping -> Changes API!
      const refundDocV2: DriveFileMetadata = {
        ...refundDocV1,
        headRevisionId: "rev-2",
        modifiedTime: "2026-12-03T12:00:00Z",
      };
      mockDrive.filesById.set(refundDocV2.id, refundDocV2);
      mockDrive.filesByFolder.set("folder-policies", [
        refundDocV2,
        sheetFaqDoc,
        { ...slidesDoc, trashed: true },
        videoUnsupported,
      ]);
      mockDrive.exportsByKey.set(
        `${refundDocV1.id}:application/vnd.openxmlformats-officedocument.wordprocessingml.document`,
        buildMinimalDocxBuffer(
          "Customers can request a full refund within 14 calendar days of order delivery.",
        ),
      );
      const outsideFile: DriveFileMetadata = {
        id: "drive-outside-secret",
        name: "BoardMemo.txt",
        mimeType: "text/plain",
        parents: ["folder-private"],
        trashed: false,
      };
      mockDrive.changesPages.set("page-token-100", {
        nextPageToken: "page-token-101",
        newStartPageToken: null,
        changes: [
          {
            changeType: "file",
            removed: false,
            fileId: refundDocV2.id,
            file: refundDocV2,
          },
          {
            changeType: "file",
            removed: false,
            fileId: outsideFile.id,
            file: outsideFile, // Must be excluded because folder-private is outside folderAllowList
          },
        ],
      });
      mockDrive.changesPages.set("page-token-101", {
        nextPageToken: null,
        newStartPageToken: "page-token-102",
        changes: [
          {
            changeType: "file",
            removed: false,
            fileId: slidesDoc.id,
            file: { ...slidesDoc, trashed: true },
          },
        ],
      });

      // Webhook change ping runs incremental sync & processes paginated Changes API cleanly
      const changeHook = await request(app)
        .post("/api/integrations/google-drive/webhook")
        .set("X-Goog-Channel-ID", registeredWatch?.channelId ?? "")
        .set("X-Goog-Resource-ID", "res-1")
        .set("X-Goog-Resource-State", "change")
        .set("X-Goog-Message-Number", "2")
        .set("X-Goog-Channel-Token", registeredWatch?.webhookToken ?? "");
      expect(changeHook.status).toBe(200);
      expect(changeHook.body).toMatchObject({ acknowledged: true, action: "queued" });

      // Duplicate webhook message #2 is deduplicated cleanly
      const dupHook = await request(app)
        .post("/api/integrations/google-drive/webhook")
        .set("X-Goog-Channel-ID", registeredWatch?.channelId ?? "")
        .set("X-Goog-Resource-ID", "res-1")
        .set("X-Goog-Resource-State", "change")
        .set("X-Goog-Message-Number", "2")
        .set("X-Goog-Channel-Token", registeredWatch?.webhookToken ?? "");
      expect(dupHook.status).toBe(200);
      expect(dupHook.body).toMatchObject({ action: "duplicate" });

      // Verify Change Detection & Impact Finding materialized automatically for 7 days -> 14 days!
      const docsAfterChange = await request(app).get("/api/documents");
      const docItems = (
        docsAfterChange.body as {
          items: Array<{
            filename: string;
            versionNumber: number;
            status: string;
            activeExtractionRunId: string | null;
          }>;
        }
      ).items;
      expect(docItems.map((d) => `${d.filename}:v${String(d.versionNumber)}`).sort()).toContain(
        "Refund Policy.docx:v2",
      );
      expect(getLastCallbackError()).toBeNull();
      const v2Doc = docItems.find(
        (d) => d.filename === "Refund Policy.docx" && d.versionNumber === 2,
      );
      expect(v2Doc?.activeExtractionRunId).toBeTruthy();

      const analysesRes = await request(app).get("/api/changes");
      expect(analysesRes.status).toBe(200);
      const analyses = (
        analysesRes.body as {
          items: Array<{
            changesDetectedCount: number;
            findingsCount: number;
            changes: Array<{ previousValue: string | null; newValue: string | null }>;
            findings: Array<{ affectedDocumentFilename: string; impactClassification: string }>;
          }>;
        }
      ).items;
      expect(analyses.length).toBeGreaterThanOrEqual(1);
      expect(analyses[0]?.changesDetectedCount).toBeGreaterThanOrEqual(1);
      expect(analyses[0]?.findingsCount).toBeGreaterThanOrEqual(1);
      expect(analyses[0]?.changes[0]).toMatchObject({
        previousValue: "7 calendar days",
        newValue: "14 calendar days",
      });
      expect(
        analyses[0]?.findings.some((f) => f.affectedDocumentFilename.includes("Support SOP")),
      ).toBe(true);

      // 9. HTTP 410 Gone cursor recovery runs clean resync and refreshes token
      mockDrive.startPageToken = "page-token-recovered-200";
      mockDrive.throw410OnToken = "page-token-102";
      const incAfter410 = await request(app)
        .post(`/api/integrations/connections/${connectedConn.id}/sync`)
        .send({ mode: "incremental" });
      expect(incAfter410.status).toBe(202);
      expect((incAfter410.body as { run: { status: string } }).run.status).toBe("succeeded");

      // 10. Non-superuser tessivra_app RLS blocks Org B from seeing Org A OAuth state or connections
      setAuth({ ...orgAAdmin, organizationId: orgB });
      expect(
        (await request(app).get(`/api/integrations/connections/${connectedConn.id}/folders`))
          .status,
      ).toBe(404);
      const rlsProbe = await dbClient.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT set_config('role', ${APP_RLS_ROLE}, true)`);
        await tx.execute(sql`SELECT set_config('app.org_id', ${orgB}, true)`);
        return tx.select().from(integrationConnections);
      });
      expect(rlsProbe.find((c) => c.id === connectedConn.id)).toBeUndefined();

      // 11. Watch renewal & clean disconnect stop watch channel and revoke OAuth token
      setAuth(orgAAdmin);
      const renewalResult = await integrationService.renewExpiringWatchChannels(10 * 24 * 3600_000);
      expect(renewalResult.renewed).toBeGreaterThanOrEqual(1);

      const discRes = await request(app).post(
        `/api/integrations/connections/${connectedConn.id}/disconnect`,
      );
      expect(discRes.status).toBe(200);
      expect(mockDrive.stoppedChannels.length).toBeGreaterThanOrEqual(1);
      expect(mockOAuth.revokedTokens.length).toBeGreaterThanOrEqual(1);
    }, 25_000);

    it("preserves cursor on partial failures, rejects oversized files, handles revoked access, and supports reconnection", async () => {
      const nonce = crypto.randomUUID().slice(0, 8);
      const orgId = `org-m1-err-${nonce}`;
      createdOrgIds.push(orgId);

      const mockOAuth = new InMemoryMockGoogleOAuth();
      const mockDrive = new InMemoryMockDriveApi();
      mockDrive.folders = [
        {
          id: "folder-err",
          name: "Fault Tolerance Policies",
          parents: ["root"],
          driveId: null,
          modifiedTime: "2026-12-01T00:00:00Z",
          webViewLink: null,
        },
      ];

      const goodFile: DriveFileMetadata = {
        id: "drive-good-doc",
        name: "GoodPolicy.txt",
        mimeType: "text/plain",
        size: "120",
        parents: ["folder-err"],
        trashed: false,
      };
      const hugeFile: DriveFileMetadata = {
        id: "drive-oversized-pdf",
        name: "MassiveManual.pdf",
        mimeType: "application/pdf",
        size: String(5 * 1024 * 1024),
        parents: ["folder-err"],
        trashed: false,
      };

      mockDrive.filesByFolder.set("folder-err", [goodFile, hugeFile]);
      mockDrive.filesById.set(goodFile.id, goodFile);
      mockDrive.filesById.set(hugeFile.id, hugeFile);
      mockDrive.fileContents.set(
        goodFile.id,
        Buffer.from("Employees must rotate keys every 90 days.", "utf-8"),
      );

      const { app, setAuth } = createStack({
        mockOAuth,
        mockDrive,
        maxUploadBytes: 1024 * 1024,
      });

      setAuth({
        userId: `u-admin-${nonce}`,
        userEmail: "admin@err.test",
        userName: "Admin",
        organizationId: orgId,
        organizationName: "Err Org",
        organizationSlug: `err-org-${nonce}`,
        role: "admin",
        reviewerIdentity: "Admin <admin@err.test>",
      });

      const start1 = await request(app)
        .post("/api/integrations/google-drive/oauth/start")
        .send({ connectionName: "Recovery Drive", scopeProfile: "drive.file" });
      const cb1 = await request(app).get(
        `/api/integrations/google-drive/oauth/callback?state=${encodeURIComponent(
          (start1.body as { state: string }).state,
        )}&code=code-1&format=json`,
      );
      const connId = (cb1.body as { connection: { id: string } }).connection.id;
      createdConnectionIds.push(connId);

      await request(app)
        .put(`/api/integrations/connections/${connId}/folders`)
        .send({ folderIds: ["folder-err"] });

      // Partial failure during initial sync (1 good file ingested, 1 oversized file failed -> no cursor committed)
      const partialRes = await request(app)
        .post(`/api/integrations/connections/${connId}/sync`)
        .send({ mode: "initial" });
      expect(partialRes.status).toBe(202);
      expect(
        (
          partialRes.body as {
            run: { status: string; itemsIngested: number; itemsFailed: number };
          }
        ).run,
      ).toMatchObject({
        status: "partial_failure",
        itemsIngested: 1,
        itemsFailed: 1,
      });

      const statusRes = await request(app).get(`/api/integrations/connections/${connId}/status`);
      expect(
        (statusRes.body as { checkpointSummary: { hasIncrementalCursor: boolean } })
          .checkpointSummary.hasIncrementalCursor,
      ).toBe(false);

      // Revoked Google refresh token during forced refresh marks connection revoked cleanly
      mockOAuth.nextCodeResponse = {
        access_token: "expired-access",
        refresh_token: "revoked-refresh",
        expiry_date: Date.now() - 10_000,
        scope: "https://www.googleapis.com/auth/drive.file",
      };
      mockOAuth.nextRefreshError = Object.assign(new Error("invalid_grant"), {
        response: { data: { error: "invalid_grant" } },
      });

      const startReconn = await request(app)
        .post("/api/integrations/google-drive/oauth/start")
        .send({ connectionId: connId });
      await request(app).get(
        `/api/integrations/google-drive/oauth/callback?state=${encodeURIComponent(
          (startReconn.body as { state: string }).state,
        )}&code=code-2&format=json`,
      );

      const folderErr = await request(app).get(`/api/integrations/connections/${connId}/folders`);
      expect(folderErr.status).toBe(401);

      const statusAfterRevoke = await request(app).get(
        `/api/integrations/connections/${connId}/status`,
      );
      expect(
        (statusAfterRevoke.body as { connection: { status: string; hasActiveCredential: boolean } })
          .connection,
      ).toMatchObject({
        status: "revoked",
        hasActiveCredential: false,
      });

      // Safe reconnection restores active status with fresh credentials
      mockOAuth.nextRefreshError = null;
      mockOAuth.nextCodeResponse = {
        access_token: "fresh-access-after-reconn",
        refresh_token: "fresh-refresh-2",
        expiry_date: Date.now() + 3600_000,
        scope: "https://www.googleapis.com/auth/drive.file",
      };
      const startRecover = await request(app)
        .post("/api/integrations/google-drive/oauth/start")
        .send({ connectionId: connId });
      const recoverCb = await request(app).get(
        `/api/integrations/google-drive/oauth/callback?state=${encodeURIComponent(
          (startRecover.body as { state: string }).state,
        )}&code=code-3&format=json`,
      );
      expect(recoverCb.status).toBe(200);
      expect(
        (recoverCb.body as { connection: { status: string; hasActiveCredential: boolean } })
          .connection,
      ).toMatchObject({
        status: "active",
        hasActiveCredential: true,
      });

      // Saving a new folder preserves existing authorized folders by default (merge), and replace drops old ones explicitly
      mockDrive.folders.push({
        id: "folder-extra",
        name: "Extra Policies",
        parents: [],
        driveId: null,
        modifiedTime: "2026-06-01T00:00:00Z",
        webViewLink: null,
      });
      const mergeFolderRes = await request(app)
        .put(`/api/integrations/connections/${connId}/folders`)
        .send({ folderIds: ["folder-extra"] });
      expect(mergeFolderRes.status).toBe(200);
      expect(
        (mergeFolderRes.body as { connection: { config: { folderAllowList: string[] } } })
          .connection.config.folderAllowList,
      ).toEqual(expect.arrayContaining(["folder-err", "folder-extra"]));

      const replaceFolderRes = await request(app)
        .put(`/api/integrations/connections/${connId}/folders`)
        .send({ folderIds: ["folder-extra"], mode: "replace" });
      expect(replaceFolderRes.status).toBe(200);
      expect(
        (replaceFolderRes.body as { connection: { config: { folderAllowList: string[] } } })
          .connection.config.folderAllowList,
      ).toEqual(["folder-extra"]);

      // drive.file returning 0 visible files emits a clear diagnostic warning
      const emptyOAuthService = new GoogleOAuthService({
        config: {
          clientId: "mock-client-id",
          clientSecret: "mock-client-secret",
          redirectUri: "http://localhost:4000/api/integrations/google-drive/oauth/callback",
          stateSecret: "0123456789abcdef0123456789abcdef",
          allowedRedirectOrigins: ["http://localhost:4000"],
        },
      });
      const emptySyncResult = await new GoogleDriveConnector({
        driveClient: mockDrive,
        oauthService: emptyOAuthService,
        maxUploadBytes: 1024 * 1024,
      }).runInitialSync(
        {
          organizationId: orgId,
          connectionId: connId,
          connectorType: "google_drive",
          config: {
            oauthScopeProfile: "drive.file",
            folderAllowList: ["folder-extra"],
            includeSubfolders: false,
            includeSharedDrives: true,
          },
          credentials: {
            accessToken: "fresh-access-after-reconn",
            refreshToken: "fresh-refresh-2",
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          },
        },
        null,
      );
      expect(emptySyncResult.itemsSeen).toBe(0);
      expect(emptySyncResult.warnings.some((w) => w.includes("drive.file"))).toBe(true);
    }, 20_000);
  },
);
