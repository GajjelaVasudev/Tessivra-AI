import crypto from "node:crypto";
import path from "node:path";
import { config as loadDotenv } from "dotenv";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createDatabaseClient } from "../db/client.js";
import { DrizzleIntegrationRepository } from "../db/integration-repository.js";
import { integrationConnections } from "../db/integration-schema.js";
import {
  createTenantAwareDatabaseProxy,
  runWithTenantScope,
  runWithTenantTransaction,
} from "../db/tenant-context.js";
import { CredentialVault } from "../integrations/credentials.js";
import { NormalizedEventInboxService } from "../integrations/event-inbox.js";
import { ConnectorRegistry } from "../integrations/registry.js";
import type {
  ConnectorDescriptor,
  ConnectorExecutionContext,
  ConnectorHealthReport,
  EventProcessingCapable,
  IncrementalSyncCapable,
  InitialSyncCapable,
  IntegrationConnector,
  IntegrationSyncResult,
  NormalizedExternalResource,
  NormalizedIntegrationEventInput,
  PermissionSyncCapable,
  ResourceRetrievalCapable,
  SyncCheckpointPayload,
} from "../integrations/types.js";
import { buildIntegrationSingletonKey } from "../jobs/integration-queue.js";
import { IntegrationExecutionError, IntegrationWorker } from "../jobs/integration-worker.js";
import { IntegrationService } from "../services/integration-service.js";

loadDotenv({ path: path.resolve(import.meta.dirname, "../../../../.env"), quiet: true });

const DATABASE_URL = process.env.DATABASE_URL;
const RUN_PG_TESTS = Boolean(DATABASE_URL && process.env.TESSIVRA_RUN_PG_TESTS === "1");

class StubSyncConnector
  implements
    IntegrationConnector,
    InitialSyncCapable,
    IncrementalSyncCapable,
    ResourceRetrievalCapable,
    EventProcessingCapable,
    PermissionSyncCapable
{
  public readonly descriptor: ConnectorDescriptor = {
    id: "stub_drive",
    displayName: "Stub Drive",
    description: "In-memory test connector",
    authType: "oauth2",
    supportedCapabilities: [
      "validate",
      "initial_sync",
      "incremental_sync",
      "retrieve_resource",
      "process_event",
      "sync_permissions",
      "checkpoint_management",
    ],
    supportedResourceTypes: ["google_doc"],
    supportedMimeTypes: ["text/plain"],
    configSchema: z.object({ folder: z.string().optional() }),
    implementedInRuntime: true,
  };

  public failEventRetryable = false;
  public partialSync = false;
  public permFailClosed = false;

  validateConnection(): Promise<ConnectorHealthReport> {
    return Promise.resolve({
      healthy: true,
      status: "active",
      checkedAt: new Date().toISOString(),
      message: "Connected",
    });
  }

  reportHealth(): Promise<ConnectorHealthReport> {
    return this.validateConnection();
  }

  runInitialSync(
    _ctx: ConnectorExecutionContext,
    _checkpoint: SyncCheckpointPayload | null,
  ): Promise<IntegrationSyncResult> {
    return Promise.resolve({
      itemsSeen: 2,
      itemsIngested: 2,
      itemsSkipped: 0,
      itemsFailed: 0,
      nextCheckpoints: [
        {
          scopeKey: "default",
          checkpointType: "drive_changes_page_token",
          cursorState: { pageToken: "token-init-100" },
        },
      ],
      warnings: [],
    });
  }

  runIncrementalSync(
    _ctx: ConnectorExecutionContext,
    checkpoint: SyncCheckpointPayload | null,
  ): Promise<IntegrationSyncResult> {
    const prevToken = checkpoint?.cursorState.pageToken;
    return Promise.resolve({
      itemsSeen: 3,
      itemsIngested: 2,
      itemsSkipped: 0,
      itemsFailed: this.partialSync ? 1 : 0,
      nextCheckpoints: [
        {
          scopeKey: "default",
          checkpointType: "drive_changes_page_token",
          cursorState: {
            pageToken: prevToken === "token-init-100" ? "token-delta-200" : "token-delta-201",
          },
        },
      ],
      warnings: this.partialSync ? ["1 file exceeded export size limit"] : [],
    });
  }

  retrieveResource(
    _ctx: ConnectorExecutionContext,
    externalResourceId: string,
    revision?: string | null,
  ): Promise<NormalizedExternalResource> {
    return Promise.resolve({
      externalResourceId,
      externalResourceType: "google_doc",
      title: "Refund Policy",
      canonicalUri: "https://docs.google.com/document/d/res-1",
      mimeType: "text/plain",
      externalRevision: revision ?? "rev-1",
      sourceModifiedAt: new Date(),
      contentBytes: Buffer.from("Customers may request refunds within 14 days.", "utf-8"),
      aclPrincipals: ["team@company.com"],
      metadata: { folder: "policies" },
    });
  }

  normalizeAndVerifyEvent(): Promise<NormalizedIntegrationEventInput | null> {
    return Promise.resolve(null);
  }

  processEvent(
    ctx: ConnectorExecutionContext,
    event: NormalizedIntegrationEventInput,
  ): Promise<{ handled: boolean; resource?: NormalizedExternalResource }> {
    if (this.failEventRetryable) {
      return Promise.reject(
        new IntegrationExecutionError({
          code: "RATE_LIMIT_429",
          message: "Upstream rate limited",
          retryable: true,
        }),
      );
    }
    if (
      event.eventType === "source.connection_revoked" ||
      event.eventType === "source.connection_suspended"
    ) {
      return Promise.resolve({ handled: true });
    }
    if (event.eventType === "resource.deleted") {
      return Promise.resolve({
        handled: true,
        resource: {
          externalResourceId: event.externalResourceId ?? "res-deleted",
          externalResourceType: "google_doc",
          title: "Refund Policy",
          canonicalUri: null,
          mimeType: "text/plain",
          externalRevision: event.sourceRevision ?? "rev-del",
          sourceModifiedAt: new Date(),
          deleted: true,
          aclPrincipals: [],
          metadata: {},
        },
      });
    }
    return this.retrieveResource(
      ctx,
      event.externalResourceId ?? "res-1",
      event.sourceRevision,
    ).then((resource) => ({ handled: true, resource }));
  }

  retrievePermissions(): Promise<{ aclPrincipals: string[]; failClosed: boolean }> {
    return Promise.resolve({
      aclPrincipals: this.permFailClosed ? [] : ["legal@company.com", "support@company.com"],
      failClosed: this.permFailClosed,
    });
  }
}

describe("Gate C — Integration Job Queue Keys", () => {
  it("builds deterministic idempotency singletonKeys", () => {
    const key1 = buildIntegrationSingletonKey({
      jobType: "event_processing",
      organizationId: "org-1",
      connectionId: "conn-1",
      runId: "run-1",
      eventId: "evt-1",
    });
    const key2 = buildIntegrationSingletonKey({
      jobType: "initial_sync",
      organizationId: "org-1",
      connectionId: "conn-1",
      runId: "run-2",
    });
    expect(key1).toBe("integration:org-1:conn-1:event:evt-1");
    expect(key2).toBe("integration:org-1:conn-1:initial_sync:run-2");
  });
});

describe.skipIf(!RUN_PG_TESTS)(
  "Gate C — PostgreSQL Integration Worker Checkpointing, Retries & RLS Execution",
  () => {
    let dbClient: ReturnType<typeof createDatabaseClient>;
    const createdConnectionIds: string[] = [];

    beforeAll(() => {
      if (!DATABASE_URL) {
        throw new Error("DATABASE_URL is required");
      }
      dbClient = createDatabaseClient(DATABASE_URL);
    });

    afterAll(async () => {
      for (const id of createdConnectionIds) {
        await dbClient.db
          .delete(integrationConnections)
          .where(eq(integrationConnections.id, id))
          .catch(() => undefined);
      }
      await dbClient.pool.end();
    });

    it("executes validation, initial/incremental checkpoint sync, partial failure, event retries/DLQ, and safe disconnect in PostgreSQL", async () => {
      const nonce = crypto.randomUUID().slice(0, 8);
      const orgId = `org-worker-${nonce}`;
      const dbProxy = createTenantAwareDatabaseProxy(dbClient.db);
      const repo = new DrizzleIntegrationRepository(dbProxy);
      const inbox = new NormalizedEventInboxService({ repository: repo });
      const registry = new ConnectorRegistry();
      const stub = new StubSyncConnector();
      registry.register(stub);

      const vault = new CredentialVault({
        activeKeyId: "v1",
        primaryKey: crypto.randomBytes(32).toString("hex"),
      });

      const ingestedResources: Array<{ resourceId: string; existingDocId: string | null }> = [];
      const worker = new IntegrationWorker({
        repository: repo,
        registry,
        vault,
        retryLimit: 1,
        runInOrgScope: (targetOrg, fn) => runWithTenantScope(dbClient.db, targetOrg, fn),
        onIngestResource: (input) => {
          ingestedResources.push({
            resourceId: input.resource.externalResourceId,
            existingDocId: input.existingDocumentId,
          });
          return Promise.resolve({
            documentId: null,
            logicalDocumentId: null,
            skippedUnchanged: false,
          });
        },
      });

      const enqueuedPayloads: unknown[] = [];
      const service = new IntegrationService({
        repository: repo,
        registry,
        vault,
        queue: {
          enqueue: (payload) => {
            enqueuedPayloads.push(payload);
            return Promise.resolve(`boss-${payload.runId}`);
          },
        },
      });

      const conn = await runWithTenantTransaction(dbClient.db, orgId, () =>
        service.createConnection({
          organizationId: orgId,
          userId: "user-owner",
          connectorType: "stub_drive",
          connectionName: `Stub Drive ${nonce}`,
          config: { folder: "policies" },
          credentials: { accessToken: "ya29.stub", refreshToken: "1//stub" },
        }),
      );
      createdConnectionIds.push(conn.id);

      // 1. Initial sync persists checkpoint token
      const initRun = await runWithTenantTransaction(dbClient.db, orgId, () =>
        service.triggerSync({ connectionId: conn.id, organizationId: orgId, mode: "initial" }),
      );
      await worker.processJob({
        jobId: "boss-init",
        rawPayload: {
          jobType: "initial_sync",
          organizationId: orgId,
          connectionId: conn.id,
          runId: initRun.run.id,
        },
        retryCount: 0,
      });
      // Safe replay on already-completed run must no-op cleanly
      await worker.processJob({
        jobId: "boss-init",
        rawPayload: {
          jobType: "initial_sync",
          organizationId: orgId,
          connectionId: conn.id,
          runId: initRun.run.id,
        },
        retryCount: 0,
      });

      const cpAfterInit = await runWithTenantTransaction(dbClient.db, orgId, () =>
        repo.getCheckpoint(conn.id, "default", orgId),
      );
      expect(cpAfterInit?.cursorState).toEqual({ pageToken: "token-init-100" });

      // 2. Incremental sync advances checkpoint even under partial_failure
      stub.partialSync = true;
      const incRun = await runWithTenantTransaction(dbClient.db, orgId, () =>
        service.triggerSync({ connectionId: conn.id, organizationId: orgId, mode: "incremental" }),
      );
      await worker.processJob({
        jobId: "boss-inc",
        rawPayload: {
          jobType: "incremental_sync",
          organizationId: orgId,
          connectionId: conn.id,
          runId: incRun.run.id,
        },
        retryCount: 0,
      });
      const runsAfterInc = await runWithTenantTransaction(dbClient.db, orgId, () =>
        repo.listSyncRuns(conn.id, orgId, 10),
      );
      expect(runsAfterInc.find((r) => r.id === incRun.run.id)?.status).toBe("partial_failure");
      const cpAfterInc = await runWithTenantTransaction(dbClient.db, orgId, () =>
        repo.getCheckpoint(conn.id, "default", orgId),
      );
      expect(cpAfterInc?.cursorState).toEqual({ pageToken: "token-delta-200" });
      stub.partialSync = false;

      // 3. Event processing -> retries cleanly on transient 429, then dead-letters past retryLimit
      const failingEvent = await runWithTenantTransaction(dbClient.db, orgId, () =>
        inbox.receiveNormalizedEvent({
          organizationId: orgId,
          connectionId: conn.id,
          connectorType: "stub_drive",
          externalEventId: `evt-fail-${nonce}`,
          externalResourceId: "res-1",
          eventType: "resource.updated",
        }),
      );
      stub.failEventRetryable = true;
      const runRetry1 = await runWithTenantTransaction(dbClient.db, orgId, () =>
        repo.createSyncRun({
          organizationId: orgId,
          connectionId: conn.id,
          syncMode: "event",
          triggerEventId: failingEvent.event.id,
        }),
      );
      await expect(
        worker.processJob({
          jobId: "boss-ev-1",
          rawPayload: {
            jobType: "event_processing",
            organizationId: orgId,
            connectionId: conn.id,
            runId: runRetry1.id,
            eventId: failingEvent.event.id,
          },
          retryCount: 0,
        }),
      ).rejects.toThrow(/rate limited/i);

      const evAfterFirstFail = await runWithTenantTransaction(dbClient.db, orgId, () =>
        repo.findEventById(failingEvent.event.id, orgId),
      );
      expect(evAfterFirstFail?.status).toBe("failed");
      expect(evAfterFirstFail?.retryCount).toBe(1);

      const runRetry2 = await runWithTenantTransaction(dbClient.db, orgId, () =>
        repo.createSyncRun({
          organizationId: orgId,
          connectionId: conn.id,
          syncMode: "event",
          triggerEventId: failingEvent.event.id,
        }),
      );
      await worker.processJob({
        jobId: "boss-ev-2",
        rawPayload: {
          jobType: "event_processing",
          organizationId: orgId,
          connectionId: conn.id,
          runId: runRetry2.id,
          eventId: failingEvent.event.id,
        },
        retryCount: 1,
      });

      const evDead = await runWithTenantTransaction(dbClient.db, orgId, () =>
        repo.findEventById(failingEvent.event.id, orgId),
      );
      expect(evDead?.status).toBe("dead_lettered");
      stub.failEventRetryable = false;

      // 4. Resource retrieval creates external mapping + invokes ingest callback, and unchanged hash skips re-ingest
      const resRun1 = await runWithTenantTransaction(dbClient.db, orgId, () =>
        repo.createSyncRun({ organizationId: orgId, connectionId: conn.id, syncMode: "resource" }),
      );
      await worker.processJob({
        jobId: "boss-res-1",
        rawPayload: {
          jobType: "resource_retrieval",
          organizationId: orgId,
          connectionId: conn.id,
          runId: resRun1.id,
          externalResourceId: "res-1",
          revision: "rev-1",
        },
        retryCount: 0,
      });
      expect(ingestedResources).toHaveLength(1);
      const runsAfterRes1 = await runWithTenantTransaction(dbClient.db, orgId, () =>
        repo.listSyncRuns(conn.id, orgId, 5),
      );
      expect(runsAfterRes1.find((r) => r.id === resRun1.id)?.status).toBe("succeeded");

      // Re-fetching identical revision & content hash skips re-ingestion
      const resRun2 = await runWithTenantTransaction(dbClient.db, orgId, () =>
        repo.createSyncRun({ organizationId: orgId, connectionId: conn.id, syncMode: "resource" }),
      );
      await worker.processJob({
        jobId: "boss-res-2",
        rawPayload: {
          jobType: "resource_retrieval",
          organizationId: orgId,
          connectionId: conn.id,
          runId: resRun2.id,
          externalResourceId: "res-1",
          revision: "rev-1",
        },
        retryCount: 0,
      });
      expect(ingestedResources).toHaveLength(1);
      const runsAfterRes2 = await runWithTenantTransaction(dbClient.db, orgId, () =>
        repo.listSyncRuns(conn.id, orgId, 5),
      );
      expect(runsAfterRes2.find((r) => r.id === resRun2.id)?.status).toBe("succeeded");
      stub.permFailClosed = true;
      const permRun = await runWithTenantTransaction(dbClient.db, orgId, () =>
        repo.createSyncRun({
          organizationId: orgId,
          connectionId: conn.id,
          syncMode: "permissions",
        }),
      );
      await worker.processJob({
        jobId: "boss-perm",
        rawPayload: {
          jobType: "permission_sync",
          organizationId: orgId,
          connectionId: conn.id,
          runId: permRun.id,
          externalResourceId: "res-1",
        },
        retryCount: 0,
      });
      const mapping = await runWithTenantTransaction(dbClient.db, orgId, () =>
        repo.findResourceMapping(conn.id, "res-1", orgId),
      );
      expect(mapping?.aclSnapshot).toEqual([]);

      // 6. Disconnect cancels queued jobs so worker skips without invoking connector
      const spyValidate = vi.spyOn(stub, "validateConnection");
      const queuedRun = await runWithTenantTransaction(dbClient.db, orgId, () =>
        service.triggerSync({ connectionId: conn.id, organizationId: orgId, mode: "validation" }),
      );
      await runWithTenantTransaction(dbClient.db, orgId, () =>
        service.disconnectConnection(conn.id, orgId),
      );
      await worker.processJob({
        jobId: "boss-after-disconnect",
        rawPayload: {
          jobType: "connection_validation",
          organizationId: orgId,
          connectionId: conn.id,
          runId: queuedRun.run.id,
        },
        retryCount: 0,
      });
      expect(spyValidate).not.toHaveBeenCalled();
      expect(enqueuedPayloads.length).toBeGreaterThanOrEqual(3);
    });
  },
);
