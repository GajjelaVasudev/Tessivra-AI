import crypto from "node:crypto";
import path from "node:path";
import { config as loadDotenv } from "dotenv";
import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { createDatabaseClient } from "../db/client.js";
import { DrizzleIntegrationRepository } from "../db/integration-repository.js";
import { integrationConnections } from "../db/integration-schema.js";
import { createTenantAwareDatabaseProxy, runWithTenantScope } from "../db/tenant-context.js";
import { CredentialVault } from "../integrations/credentials.js";
import { GoogleDriveReadinessConnector } from "../integrations/descriptors/google-drive.js";
import { ConnectorRegistry } from "../integrations/registry.js";
import { IntegrationWorker } from "../jobs/integration-worker.js";
import { createDatabaseTenantRunner, type AuthContext } from "../middleware/auth.js";
import { IntegrationService } from "../services/integration-service.js";

loadDotenv({ path: path.resolve(import.meta.dirname, "../../../../.env"), quiet: true });

const DATABASE_URL = process.env.DATABASE_URL;
const RUN_PG_TESTS = Boolean(DATABASE_URL && process.env.TESSIVRA_RUN_PG_TESTS === "1");

describe.skipIf(!RUN_PG_TESTS)(
  "Gate D — Integration Management HTTP API + RBAC + RLS Isolation",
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

    it("enforces RBAC, cross-org isolation, connection creation, validation sync, and credential-free responses", async () => {
      const nonce = crypto.randomUUID().slice(0, 8);
      const orgA = `org-api-a-${nonce}`;
      const orgB = `org-api-b-${nonce}`;

      const dbProxy = createTenantAwareDatabaseProxy(dbClient.db);
      const repo = new DrizzleIntegrationRepository(dbProxy);
      const registry = new ConnectorRegistry();
      registry.register(new GoogleDriveReadinessConnector());
      const vault = new CredentialVault({
        activeKeyId: "v1",
        primaryKey: crypto.randomBytes(32).toString("hex"),
      });

      const worker = new IntegrationWorker({
        repository: repo,
        registry,
        vault,
        runInOrgScope: (orgId, fn) => runWithTenantScope(dbClient.db, orgId, fn),
      });

      const queuedJobs: unknown[] = [];
      const service = new IntegrationService({
        repository: repo,
        registry,
        vault,
        queue: {
          enqueue: async (payload) => {
            queuedJobs.push(payload);
            await worker.processJob({
              jobId: `boss-${payload.runId}`,
              rawPayload: payload,
              retryCount: 0,
            });
            return `boss-${payload.runId}`;
          },
        },
      });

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
        tenantRunner: createDatabaseTenantRunner(dbClient.db),
        integrationService: service,
      });

      // Unauthenticated -> 401
      expect((await request(app).get("/api/integrations/connectors")).status).toBe(401);

      // Member can list connectors & connections, cannot create or sync or disconnect
      currentAuth = {
        userId: "u-member",
        userEmail: "member@a.test",
        userName: "Member",
        organizationId: orgA,
        organizationName: "Org A",
        organizationSlug: "org-a",
        role: "member",
        reviewerIdentity: "Member <member@a.test>",
      };
      const catalogRes = await request(app).get("/api/integrations/connectors");
      expect(catalogRes.status).toBe(200);
      expect(catalogRes.body).toMatchObject({
        items: [{ id: "google_drive", authType: "oauth2", implementedInRuntime: false }],
      });

      const forbiddenCreate = await request(app).post("/api/integrations/connections").send({
        connectorType: "google_drive",
        connectionName: "Should Fail",
      });
      expect(forbiddenCreate.status).toBe(403);

      // Admin can create Google Drive connection configuration cleanly
      currentAuth = {
        ...currentAuth,
        userId: "u-admin",
        role: "admin",
        reviewerIdentity: "Admin <admin@a.test>",
      };
      const createRes = await request(app)
        .post("/api/integrations/connections")
        .send({
          connectorType: "google_drive",
          connectionName: `Policy Drive ${nonce}`,
          grantedScopes: ["https://www.googleapis.com/auth/drive.file"],
          config: { oauthScopeProfile: "drive.file", includeSharedDrives: true },
        });
      expect(createRes.status).toBe(201);
      const createdConn = (
        createRes.body as {
          connection: { id: string; status: string; hasActiveCredential: boolean };
        }
      ).connection;
      createdConnectionIds.push(createdConn.id);
      expect(createdConn.status).toBe("pending");
      expect(createdConn.hasActiveCredential).toBe(false);
      expect(JSON.stringify(createRes.body)).not.toContain("encryptedPayload");

      // Validation sync runs through pg-boss worker contract cleanly (202)
      const valSync = await request(app)
        .post(`/api/integrations/connections/${createdConn.id}/sync`)
        .send({ mode: "validation" });
      expect(valSync.status).toBe(202);
      expect(queuedJobs).toHaveLength(1);

      // Incremental live Drive sync cleanly reports pending M1 instead of faking external calls
      const incSync = await request(app)
        .post(`/api/integrations/connections/${createdConn.id}/sync`)
        .send({ mode: "incremental" });
      expect(incSync.status).toBe(409);
      expect(incSync.body).toMatchObject({ error: { code: "CONNECTOR_SYNC_PENDING_M1" } });

      // Status & details expose sanitized run history
      const statusRes = await request(app).get(
        `/api/integrations/connections/${createdConn.id}/status`,
      );
      expect(statusRes.status).toBe(200);
      expect(
        (statusRes.body as { recentRuns: Array<{ syncMode: string; status: string }> })
          .recentRuns[0],
      ).toMatchObject({ syncMode: "validation", status: "succeeded" });

      // Cross-tenant Org B admin cannot view, sync, or disconnect Org A's connection (RLS returns 404)
      currentAuth = {
        ...currentAuth,
        userId: "u-admin-b",
        organizationId: orgB,
        organizationName: "Org B",
        organizationSlug: "org-b",
      };
      expect((await request(app).get("/api/integrations/connections")).body).toMatchObject({
        items: [],
      });
      expect(
        (await request(app).get(`/api/integrations/connections/${createdConn.id}`)).status,
      ).toBe(404);
      expect(
        (await request(app).post(`/api/integrations/connections/${createdConn.id}/disconnect`))
          .status,
      ).toBe(404);

      // Switch back to Org A admin and disconnect cleanly
      currentAuth = {
        ...currentAuth,
        userId: "u-admin",
        organizationId: orgA,
        organizationName: "Org A",
        organizationSlug: "org-a",
      };
      const disconnectRes = await request(app).post(
        `/api/integrations/connections/${createdConn.id}/disconnect`,
      );
      expect(disconnectRes.status).toBe(200);
      expect(disconnectRes.body).toMatchObject({
        connection: { id: createdConn.id, status: "disconnected" },
      });
    });
  },
);
