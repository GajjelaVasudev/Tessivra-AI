import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { GitHubAppAuthService } from "../integrations/github/app-auth.js";
import type { GitHubApiClient } from "../integrations/github/client.js";
import {
  GitHubConnector,
  normalizeGitHubResourceFilename,
} from "../integrations/github/connector.js";
import {
  createIntegrationFailedDocumentRecoverer,
  createIntegrationResourceIngestor,
} from "../integrations/resource-ingestor.js";
import { AppError } from "../middleware/error-handler.js";
import type {
  ConnectorExecutionContext,
  NormalizedExternalResource,
} from "../integrations/types.js";
import { DocumentService } from "../services/document-service.js";
import { LocalFilesystemStorage } from "../storage/local-storage.js";
import { validateUploadedFile } from "../validation/file-validation.js";

const { privateKey: TEST_RSA_PRIVATE_KEY } = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

describe("Unified GitHub & Google Drive Source Ingestion", () => {
  it("validates Markdown (.md / text/markdown) uploads cleanly and rejects binary payloads spoofing .md", async () => {
    const mdContent = Buffer.from(
      "# Deployment Runbook\n\nAll production releases require two approvals.\n",
      "utf8",
    );
    const validated = await validateUploadedFile({
      originalFilename: "runbook.md",
      declaredMimeType: "text/markdown",
      buffer: mdContent,
      maxUploadBytes: 1024 * 1024,
    });
    expect(validated.extension).toBe("md");
    expect(validated.mimeType).toBe("text/markdown");
    expect(validated.sizeBytes).toBe(mdContent.length);

    await expect(
      validateUploadedFile({
        originalFilename: "spoofed.md",
        declaredMimeType: "text/markdown",
        buffer: Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]), // %PDF-1.7
        maxUploadBytes: 1024 * 1024,
      }),
    ).rejects.toThrow(/binary content/i);
  });

  it("ingests both GitHub Markdown resources and Google Drive DOCX resources through the shared pipeline preserving logicalDocumentId chains", async () => {
    const uploadSpy = vi
      .fn()
      .mockImplementation((input: { originalFilename: string; previousDocumentId?: string }) =>
        Promise.resolve({
          id: input.previousDocumentId ? "doc-v2" : "doc-v1",
          logicalDocumentId: "logical-shared-1",
        }),
      );

    const ingestor = createIntegrationResourceIngestor({
      documentService: { uploadDocument: uploadSpy } as never,
      documentRepository: {
        findIdByContentHash: vi.fn().mockResolvedValue(null),
        findById: vi.fn().mockResolvedValue(null),
      } as never,
    });

    const ghReadmeV1: NormalizedExternalResource = {
      externalResourceId: "github://acme-org/policies/README.md",
      externalResourceType: "repository_doc",
      title: "policies-README.md.md",
      canonicalUri: "https://github.com/acme-org/policies/blob/main/README.md",
      mimeType: "text/markdown",
      externalRevision: "sha-1",
      sourceModifiedAt: null,
      aclPrincipals: [],
      contentBytes: Buffer.from("# Refund Policy\n7 calendar days.\n", "utf8"),
      metadata: {
        provider: "github",
        logicalTitle: "acme-org/policies/README.md",
        commitSha: "sha-1",
      },
    };

    const res1 = await ingestor({
      organizationId: "org-1",
      connectionId: "conn-gh",
      resource: ghReadmeV1,
      existingDocumentId: null,
    });
    expect(res1.documentId).toBe("doc-v1");
    expect(uploadSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        declaredMimeType: "text/markdown",
        logicalTitle: "acme-org/policies/README.md",
      }),
    );

    const ghReadmeV2: NormalizedExternalResource = {
      ...ghReadmeV1,
      externalRevision: "sha-2",
      contentBytes: Buffer.from("# Refund Policy\n14 calendar days.\n", "utf8"),
    };
    const res2 = await ingestor({
      organizationId: "org-1",
      connectionId: "conn-gh",
      resource: ghReadmeV2,
      existingDocumentId: "doc-v1",
    });
    expect(res2.documentId).toBe("doc-v2");
    expect(uploadSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        previousDocumentId: "doc-v1",
        logicalTitle: "acme-org/policies/README.md",
      }),
    );

    const driveDoc: NormalizedExternalResource = {
      externalResourceId: "gdrive-file-99",
      externalResourceType: "google_doc",
      title: "Refund Policy.docx",
      canonicalUri: "https://docs.google.com/document/d/gdrive-file-99",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      externalRevision: "rev-1",
      sourceModifiedAt: null,
      aclPrincipals: [],
      contentBytes: Buffer.from("PK\x03\x04dummy-docx", "binary"),
      metadata: {
        driveFileName: "Refund Policy.docx",
      },
    };
    await ingestor({
      organizationId: "org-1",
      connectionId: "conn-gd",
      resource: driveDoc,
      existingDocumentId: null,
    });
    expect(uploadSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        logicalTitle: "Refund Policy.docx",
      }),
    );
  });

  it("normalizes GitHub document storage keys deterministically via DocumentService and LocalFilesystemStorage with tenant isolation and Google Drive compatibility", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tessivra-unified-ingest-"));
    try {
      const storage = new LocalFilesystemStorage(tmpDir);
      const parseJobs: Array<{ documentId: string; organizationId: string; attemptId: string }> =
        [];
      const docs: Array<{
        id: string;
        organizationId: string;
        logicalDocumentId: string;
        versionNumber: number;
        previousVersionId: string | null;
        filename: string;
        mimeType: string;
        sizeBytes: number;
        storageKey: string;
        contentHash: string;
        status: string;
        parseGeneration: number;
        activeParseAttemptId: string;
        activeExtractionRunId: string | null;
        createdAt: Date;
        updatedAt: Date;
      }> = [];
      const logicalDocs = new Map<string, string>();

      const repoStub = {
        findIdByContentHash: vi.fn((contentHash: string, orgId: string) => {
          const hit = docs.find((d) => d.contentHash === contentHash && d.organizationId === orgId);
          return Promise.resolve(hit?.id ?? null);
        }),
        findById: vi.fn((id: string) => {
          const doc = docs.find((d) => d.id === id);
          if (!doc) return Promise.resolve(null);
          return Promise.resolve({
            document: doc,
            latestAttempt: null,
            publishedAttempt: null,
            sections: [],
            versions: [doc],
          });
        }),
        createAndQueueParse: vi.fn(
          (input: {
            organizationId: string;
            filename: string;
            mimeType: string;
            sizeBytes: number;
            storageKey: string;
            contentHash: string;
            status: string;
            previousDocumentId?: string;
            logicalTitle?: string;
          }) => {
            const docId = crypto.randomUUID();
            const attemptId = crypto.randomUUID();
            const logicalKey = `${input.organizationId}:${input.logicalTitle ?? input.filename}`;
            const logicalDocumentId = logicalDocs.get(logicalKey) ?? crypto.randomUUID();
            logicalDocs.set(logicalKey, logicalDocumentId);
            const now = new Date();
            const row = {
              id: docId,
              organizationId: input.organizationId,
              logicalDocumentId,
              versionNumber: input.previousDocumentId ? 2 : 1,
              previousVersionId: input.previousDocumentId ?? null,
              filename: input.filename,
              mimeType: input.mimeType,
              sizeBytes: input.sizeBytes,
              storageKey: input.storageKey,
              contentHash: input.contentHash,
              status: input.status,
              parseGeneration: 1,
              activeParseAttemptId: attemptId,
              activeExtractionRunId: null,
              createdAt: now,
              updatedAt: now,
            };
            docs.push(row);
            const parseAttempt = {
              id: attemptId,
              documentId: docId,
              jobGeneration: 1,
              attemptNumber: 1,
              pgBossJobId: null,
              executionStatus: "queued",
              parserVersion: null,
              doclingStatus: null,
              pageCount: null,
              parsedPagesCount: null,
              failedPagesCount: null,
              pageCoverage: null,
              sectionCount: null,
              errorCode: null,
              errorMessage: null,
              isPublished: false,
              startedAt: null,
              completedAt: null,
              createdAt: now,
              updatedAt: now,
            };
            return Promise.resolve({ document: row, parseAttempt });
          },
        ),
        recordBossJobId: vi.fn().mockResolvedValue(undefined),
      };

      const documentService = new DocumentService({
        repository: repoStub as never,
        storage,
        parseQueue: {
          enqueue: vi.fn(
            (job: { documentId: string; organizationId: string; attemptId: string }) => {
              parseJobs.push(job);
              return Promise.resolve(`boss-${job.attemptId}`);
            },
          ),
        } as never,
        maxUploadBytes: 1024 * 1024,
      });

      const ingestor = createIntegrationResourceIngestor({
        documentService,
        documentRepository: repoStub as never,
      });

      const auth = new GitHubAppAuthService({
        appId: "6225603",
        appSlug: "tessivra-ai",
        privateKeyPem: TEST_RSA_PRIVATE_KEY,
        callbackUrl: "http://localhost:4000/api/integrations/github/install/callback",
        stateSecret: "test-github-state-secret-minimum-32-characters-long",
      });

      const mockClient: GitHubApiClient = {
        getInstallation: vi.fn(),
        listInstallationRepositories: vi.fn(),
        listRepositoryTree: vi.fn().mockResolvedValue({
          entries: [
            { path: "README.md", type: "blob", sha: "sha-readme", size: 64 },
            {
              path: "docs/architecture/policy-engine.md",
              type: "blob",
              sha: "sha-nested",
              size: 80,
            },
            {
              path: "docs/User Guide (v2) & FAQ..draft.md",
              type: "blob",
              sha: "sha-special",
              size: 90,
            },
            { path: "../../etc/passwd.md", type: "blob", sha: "sha-traversal", size: 30 },
            { path: ".env", type: "blob", sha: "sha-env", size: 20 },
          ],
          truncated: false,
        }),
        getFileContent: vi.fn(
          (_inst: string, owner: string, repo: string, filePath: string, ref: string) =>
            Promise.resolve({
              path: filePath,
              sha: `sha-${filePath}`,
              size: 64,
              content: Buffer.from(`# ${filePath}\nRefund period is 14 calendar days.\n`, "utf8"),
              htmlUrl: `https://github.com/${owner}/${repo}/blob/${ref}/${filePath}`,
            }),
        ),
        listPullRequests: vi.fn(),
        getPullRequest: vi.fn(),
        getPullRequestFiles: vi.fn(),
        listIssues: vi.fn(),
        getIssue: vi.fn(),
        listCommits: vi.fn(),
      };

      const connector = new GitHubConnector({ auth, client: mockClient });
      const makeCtx = (
        orgId: string,
        onResource: ConnectorExecutionContext["onResource"],
      ): ConnectorExecutionContext => ({
        organizationId: orgId,
        connectionId: `conn-${orgId}`,
        connectorType: "github",
        config: {
          installationId: "193086640",
          selectedRepositories: [
            {
              id: 1,
              owner: "GajjelaVasudev",
              name: "Tessivra-AI",
              fullName: "GajjelaVasudev/Tessivra-AI",
              defaultBranch: "main",
              private: false,
              visibility: "public",
            },
          ],
          sourceTypes: ["docs"],
        },
        onResource,
      });

      const ingestedMetaA: Array<{ externalResourceId: string; documentId: string | null }> = [];
      const syncResultA = await connector.runInitialSync(
        makeCtx("org-a", async (resource) => {
          const out = await ingestor({
            organizationId: "org-a",
            connectionId: "conn-org-a",
            resource,
            existingDocumentId: null,
          });
          ingestedMetaA.push({
            externalResourceId: resource.externalResourceId,
            documentId: out.documentId,
          });
          return out;
        }),
        null,
      );

      // 3 valid docs ingested, traversal & .env excluded before fetch
      expect(syncResultA.itemsSeen).toBe(3);
      expect(syncResultA.itemsIngested).toBe(3);
      expect(syncResultA.itemsFailed).toBe(0);
      expect(ingestedMetaA.map((m) => m.externalResourceId)).toEqual([
        "github://GajjelaVasudev/Tessivra-AI/README.md",
        "github://GajjelaVasudev/Tessivra-AI/docs/architecture/policy-engine.md",
        "github://GajjelaVasudev/Tessivra-AI/docs/User Guide (v2) & FAQ..draft.md",
      ]);

      // All stored files use strict UUID.md keys (never github:// paths or traversal)
      const storedAfterA = await fs.readdir(tmpDir);
      expect(storedAfterA).toHaveLength(3);
      for (const file of storedAfterA) {
        expect(file).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.md$/i);
      }

      // Duplicate/retry sync in org-a is idempotent and writes zero duplicate blobs
      const retryResultA = await connector.runInitialSync(
        makeCtx("org-a", (resource) =>
          ingestor({
            organizationId: "org-a",
            connectionId: "conn-org-a",
            resource,
            existingDocumentId: null,
          }),
        ),
        null,
      );
      expect(retryResultA.itemsSeen).toBe(3);
      expect(retryResultA.itemsIngested).toBe(0);
      expect(retryResultA.itemsSkipped).toBe(3);
      expect(await fs.readdir(tmpDir)).toHaveLength(3);

      // Tenant isolation: org-b ingesting identical files gets separate documents & storage keys
      const syncResultB = await connector.runInitialSync(
        makeCtx("org-b", (resource) =>
          ingestor({
            organizationId: "org-b",
            connectionId: "conn-org-b",
            resource,
            existingDocumentId: null,
          }),
        ),
        null,
      );
      expect(syncResultB.itemsIngested).toBe(3);
      expect(await fs.readdir(tmpDir)).toHaveLength(6);
      const orgADocs = docs.filter((d) => d.organizationId === "org-a");
      const orgBDocs = docs.filter((d) => d.organizationId === "org-b");
      expect(orgADocs).toHaveLength(3);
      expect(orgBDocs).toHaveLength(3);
      expect(new Set(docs.map((d) => d.storageKey)).size).toBe(6);

      // Deterministic filename normalization & collision prevention
      const n1 = normalizeGitHubResourceFilename("Tessivra-AI", "docs/a b.md");
      const n2 = normalizeGitHubResourceFilename("Tessivra-AI", "docs/a b.md");
      const n3 = normalizeGitHubResourceFilename("Tessivra-AI", "docs/a-b.md");
      expect(n1).toBe(n2);
      expect(n1).not.toBe(n3);
      expect(n1).not.toContain("..");

      // LocalFilesystemStorage still rejects raw github:// keys & path traversal, while allowing .docx/.pdf/.txt/.csv/.md
      expect(() =>
        storage.resolveSafePath("github://GajjelaVasudev/Tessivra-AI/README.md"),
      ).toThrow(/Invalid document storage key/);
      expect(() => storage.resolveSafePath("../../escape.md")).toThrow(
        /Invalid document storage key/,
      );
      expect(storage.resolveSafePath(`${crypto.randomUUID()}.docx`)).toContain(".docx");

      // Google Drive plain-text resource still ingests cleanly through the shared pipeline
      const driveTxtResult = await ingestor({
        organizationId: "org-a",
        connectionId: "conn-gd",
        resource: {
          externalResourceId: "gdrive-txt-1",
          externalResourceType: "google_doc",
          title: "Refund Policy.txt",
          canonicalUri: "https://docs.google.com/document/d/gdrive-txt-1",
          mimeType: "text/plain",
          externalRevision: "rev-1",
          sourceModifiedAt: null,
          aclPrincipals: [],
          contentBytes: Buffer.from("Refund window is 7 calendar days.\n", "utf8"),
          metadata: { driveFileName: "Refund Policy.txt" },
        },
        existingDocumentId: null,
      });
      expect(driveTxtResult.skippedUnchanged).toBe(false);
      expect(await fs.readdir(tmpDir)).toHaveLength(7);
      expect(parseJobs).toHaveLength(7);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  }, 15_000);

  it("recovers failed documents idempotently without duplicating records or reparsing parsed docs", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tessivra-recover-"));
    try {
      const storage = new LocalFilesystemStorage(tmpDir);
      const failedKey = `${crypto.randomUUID()}.md`;
      await storage.put(failedKey, Buffer.from("# README\nSample\n", "utf8"));
      const missingBlobKey = `${crypto.randomUUID()}.md`;

      const docsById = new Map<
        string,
        {
          id: string;
          organizationId: string;
          filename: string;
          storageKey: string;
          status: string;
          latestExec: string;
        }
      >([
        [
          "doc-failed-1",
          {
            id: "doc-failed-1",
            organizationId: "org-a",
            filename: "Tessivra-AI-README.md",
            storageKey: failedKey,
            status: "failed",
            latestExec: "failed",
          },
        ],
        [
          "doc-parsed-1",
          {
            id: "doc-parsed-1",
            organizationId: "org-a",
            filename: "Tessivra-AI-docs-arch.md",
            storageKey: `${crypto.randomUUID()}.md`,
            status: "parsed",
            latestExec: "succeeded",
          },
        ],
        [
          "doc-already-queued",
          {
            id: "doc-already-queued",
            organizationId: "org-a",
            filename: "Tessivra-AI-docs-queued.md",
            storageKey: failedKey,
            status: "failed",
            latestExec: "queued",
          },
        ],
        [
          "doc-missing-blob",
          {
            id: "doc-missing-blob",
            organizationId: "org-a",
            filename: "Tessivra-AI-missing.md",
            storageKey: missingBlobKey,
            status: "failed",
            latestExec: "failed",
          },
        ],
        [
          "doc-other-org",
          {
            id: "doc-other-org",
            organizationId: "org-b",
            filename: "Other-org-README.md",
            storageKey: failedKey,
            status: "failed",
            latestExec: "failed",
          },
        ],
      ]);

      const reparseCalls: string[] = [];
      let concurrentRace = false;

      const recover = createIntegrationFailedDocumentRecoverer({
        integrationRepository: {
          listResourceMappings: vi.fn().mockResolvedValue([
            { syncState: "active", documentId: "doc-failed-1" },
            { syncState: "active", documentId: "doc-failed-1" }, // duplicate mapping ignored
            { syncState: "active", documentId: "doc-parsed-1" },
            { syncState: "active", documentId: "doc-already-queued" },
            { syncState: "active", documentId: "doc-missing-blob" },
            { syncState: "active", documentId: "doc-other-org" },
            { syncState: "deleted", documentId: "doc-failed-1" },
          ]),
        } as never,
        documentRepository: {
          findById: vi.fn((id: string) => {
            const d = docsById.get(id);
            if (!d) return Promise.resolve(null);
            return Promise.resolve({
              document: d,
              latestAttempt: { executionStatus: d.latestExec },
              publishedAttempt: null,
              sections: [],
              versions: [d],
            });
          }),
        } as never,
        documentService: {
          reparseDocument: vi.fn((docId: string, orgId: string) => {
            expect(orgId).toBe("org-a");
            if (concurrentRace) {
              return Promise.reject(
                new AppError(409, "PARSE_ALREADY_IN_PROGRESS", "Already queued"),
              );
            }
            reparseCalls.push(docId);
            return Promise.resolve({ id: docId, status: "queued" });
          }),
        } as never,
        storage,
      });

      const res = await recover({ organizationId: "org-a", connectionId: "conn-1" });
      expect(reparseCalls).toEqual(["doc-failed-1"]);
      expect(res.seen).toBe(3); // doc-failed-1, doc-already-queued, doc-missing-blob
      expect(res.recovered).toBe(1);
      expect(res.skipped).toBe(1); // doc-already-queued
      expect(res.failed).toBe(1); // doc-missing-blob
      expect(res.warnings[0]).toMatch(/missing/i);

      // Concurrent retry yielding PARSE_ALREADY_IN_PROGRESS counts as skipped, never failed
      concurrentRace = true;
      const raceRes = await recover({ organizationId: "org-a", connectionId: "conn-1" });
      expect(raceRes.recovered).toBe(0);
      expect(raceRes.skipped).toBe(2);
      expect(raceRes.failed).toBe(1);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
