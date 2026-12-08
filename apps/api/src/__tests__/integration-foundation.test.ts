import crypto from "node:crypto";
import path from "node:path";
import { config as loadDotenv } from "dotenv";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabaseClient } from "../db/client.js";
import { DrizzleIntegrationRepository } from "../db/integration-repository.js";
import { integrationConnections } from "../db/integration-schema.js";
import { createTenantAwareDatabaseProxy, runWithTenantTransaction } from "../db/tenant-context.js";
import {
  CredentialVault,
  redactSecretText,
  redactSensitiveObject,
} from "../integrations/credentials.js";
import { GoogleDriveReadinessConnector } from "../integrations/descriptors/google-drive.js";
import { NormalizedEventInboxService } from "../integrations/event-inbox.js";
import { ConnectorRegistry } from "../integrations/registry.js";
import { validateExternalResourceUrl } from "../integrations/security.js";

loadDotenv({ path: path.resolve(import.meta.dirname, "../../../../.env"), quiet: true });

const DATABASE_URL = process.env.DATABASE_URL;
const RUN_PG_TESTS = Boolean(DATABASE_URL && process.env.TESSIVRA_RUN_PG_TESTS === "1");

describe("Gate B — Integration Registry, Credentials Vault, SSRF & Event Normalization", () => {
  it("registers connectors, validates Google Drive readiness config without live calls, and enforces SSRF rules", async () => {
    const registry = new ConnectorRegistry();
    const drive = new GoogleDriveReadinessConnector();
    registry.register(drive);

    const catalog = registry.listDescriptors();
    expect(catalog).toHaveLength(1);
    expect(catalog[0]).toMatchObject({
      id: "google_drive",
      authType: "oauth2",
      implementedInRuntime: false,
    });
    expect(catalog[0]?.oauthScopeNotes?.recommendedMvpScopes).toContain(
      "https://www.googleapis.com/auth/drive.file",
    );

    const validCfg = registry.validateConfig("google_drive", {
      oauthScopeProfile: "drive.file",
      includeSharedDrives: true,
      folderAllowList: ["folder-policy-1"],
      watchCallbackUrl: "https://api.tessivra.ai/api/integrations/google-drive/webhook",
    });
    expect(validCfg.oauthScopeProfile).toBe("drive.file");

    // SSRF rejection inside Google Drive watchCallbackUrl and URL validator
    expect(() =>
      registry.validateConfig("google_drive", {
        watchCallbackUrl: "http://169.254.169.254/latest/meta-data",
      }),
    ).toThrow(/failed validation/i);
    expect(() => validateExternalResourceUrl("http://localhost:8001/parse")).toThrow(/HTTPS/i);
    expect(() =>
      validateExternalResourceUrl("https://10.0.0.5/webhook", { requireHttps: true }),
    ).toThrow(/Private or link-local/i);
    expect(() =>
      validateExternalResourceUrl("https://user:pass@www.googleapis.com/drive/v3/files"),
    ).toThrow(/credentials/i);
    expect(() =>
      validateExternalResourceUrl("https://evil.example.com/hook", {
        allowedHostnames: ["www.googleapis.com"],
      }),
    ).toThrow(/allow-list/i);

    const health = await drive.validateConnection({
      organizationId: "org-1",
      connectionId: "conn-1",
      connectorType: "google_drive",
      config: validCfg,
    });
    expect(health.healthy).toBe(true);
    expect(health.status).toBe("pending");
  });

  it("encrypts credentials with AES-256-GCM AAD binding, rotates keys cleanly, and redacts secrets", () => {
    const keyV1 = crypto.randomBytes(32).toString("hex");
    const keyV2 = crypto.randomBytes(32).toString("hex");
    const vaultV1 = new CredentialVault({ activeKeyId: "v1", primaryKey: keyV1 });

    const aadA = { organizationId: "org-a", connectionId: "conn-1", authType: "oauth2" };
    const aadB = { organizationId: "org-b", connectionId: "conn-1", authType: "oauth2" };

    const envelope = vaultV1.encrypt(
      {
        accessToken: "ya29.secret_access_token",
        refreshToken: "1//0g_secret_refresh_token",
        scopes: ["https://www.googleapis.com/auth/drive.file"],
      },
      aadA,
    );
    expect(envelope.encryptedPayload.startsWith("tessivra-enc:v1:v1:")).toBe(true);
    expect(envelope.encryptedPayload).not.toContain("ya29.secret_access_token");

    // Same org/connection/authType decrypts cleanly
    const plain = vaultV1.decrypt(envelope.encryptedPayload, aadA);
    expect(plain.refreshToken).toBe("1//0g_secret_refresh_token");

    // Cross-organization ciphertext transplantation fails GCM authentication tag
    expect(() => vaultV1.decrypt(envelope.encryptedPayload, aadB)).toThrow(/decrypt/i);

    // Zero-downtime rotation: key ring containing v2 active + v1 legacy decrypts & re-encrypts cleanly
    const vaultV2 = new CredentialVault({
      activeKeyId: "v2",
      primaryKey: keyV2,
      additionalKeysJson: JSON.stringify({ v1: keyV1 }),
    });
    const rotated = vaultV2.reEncrypt(envelope.encryptedPayload, aadA);
    expect(rotated.encryptionKeyId).toBe("v2");
    expect(vaultV2.decrypt(rotated.encryptedPayload, aadA).accessToken).toBe(
      "ya29.secret_access_token",
    );

    // Redaction cleans bearer tokens, query params, cipher envelopes, and sensitive keys
    expect(redactSecretText("Auth failed Bearer ya29.abc123&refresh_token=xyz")).not.toContain(
      "ya29.abc123",
    );
    expect(
      redactSensitiveObject({
        event: "sync",
        accessToken: "secret-123",
        nested: { refresh_token: "secret-456" },
      }),
    ).toEqual({
      event: "sync",
      accessToken: "[REDACTED]",
      nested: { refresh_token: "[REDACTED]" },
    });
  });
});

describe.skipIf(!RUN_PG_TESTS)(
  "Gate B — Integration Schema, Event Inbox & PostgreSQL RLS Isolation",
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

    it("enforces RLS, encrypted credential wipe, event idempotency/coalescing, and concurrent sync lock", async () => {
      const nonce = crypto.randomUUID().slice(0, 8);
      const orgA = `org-int-a-${nonce}`;
      const orgB = `org-int-b-${nonce}`;
      const dbProxy = createTenantAwareDatabaseProxy(dbClient.db);
      const repo = new DrizzleIntegrationRepository(dbProxy);
      const inbox = new NormalizedEventInboxService({ repository: repo });
      const vault = new CredentialVault({
        activeKeyId: "v1",
        primaryKey: crypto.randomBytes(32).toString("hex"),
      });

      const connA = await runWithTenantTransaction(dbClient.db, orgA, async () => {
        const created = await repo.createConnection({
          organizationId: orgA,
          connectorType: "google_drive",
          connectionName: `Policy Drive ${nonce}`,
          externalAccountId: `drive-acct-${nonce}`,
          status: "active",
          grantedScopes: ["https://www.googleapis.com/auth/drive.file"],
          configJson: { oauthScopeProfile: "drive.file" },
          createdByUserId: "user-a",
        });
        createdConnectionIds.push(created.id);

        const encrypted = vault.encrypt(
          { accessToken: "ya29.test", refreshToken: "1//refresh" },
          { organizationId: orgA, connectionId: created.id, authType: "oauth2" },
        );
        await repo.upsertActiveCredential({
          organizationId: orgA,
          connectionId: created.id,
          authType: "oauth2",
          ...encrypted,
        });

        await repo.upsertCheckpoint({
          organizationId: orgA,
          connectionId: created.id,
          scopeKey: "drive:changes",
          checkpointType: "drive_changes_page_token",
          cursorState: { pageToken: "1024" },
          channelId: `chan-${nonce}`,
          resourceId: `res-${nonce}`,
          webhookTokenHash: "sha256-hash",
          channelExpiresAt: new Date(Date.now() + 86_400_000),
        });

        await repo.upsertResourceMapping({
          organizationId: orgA,
          connectionId: created.id,
          externalResourceId: "drive-file-1",
          externalResourceType: "google_doc",
          externalRevision: "rev-1",
          syncState: "active",
          aclSnapshot: ["legal@company.com"],
        });

        // Concurrent incremental sync lock: second active run rejects 409
        await repo.createSyncRun({
          organizationId: orgA,
          connectionId: created.id,
          syncMode: "incremental",
        });
        await expect(
          repo.createSyncRun({
            organizationId: orgA,
            connectionId: created.id,
            syncMode: "incremental",
          }),
        ).rejects.toMatchObject({ statusCode: 409, code: "SYNC_ALREADY_IN_PROGRESS" });

        // Normalized event persistence, deduplication & burst coalescing
        const ev1 = await inbox.receiveNormalizedEvent({
          organizationId: orgA,
          connectionId: created.id,
          connectorType: "google_drive",
          externalEventId: `evt-1-${nonce}`,
          externalResourceId: "drive-file-1",
          eventType: "resource.updated",
          sourceRevision: "rev-1",
          sourceOccurredAt: new Date(),
          coalesceKey: "resource:drive-file-1",
          verifiedMetadata: { title: "Refund Policy\x00", accessToken: "should_redact" },
        });
        expect(ev1.accepted).toBe(true);
        expect(ev1.event.verifiedMetadata).toMatchObject({
          title: "Refund Policy",
          accessToken: "[REDACTED]",
        });

        // Exact duplicate delivery rejected idempotently without creating second row
        const ev1Dup = await inbox.receiveNormalizedEvent({
          organizationId: orgA,
          connectionId: created.id,
          connectorType: "google_drive",
          externalEventId: `evt-1-${nonce}`,
          externalResourceId: "drive-file-1",
          eventType: "resource.updated",
          coalesceKey: "resource:drive-file-1",
        });
        expect(ev1Dup.accepted).toBe(false);
        expect(ev1Dup.duplicate).toBe(true);
        expect(ev1Dup.event.id).toBe(ev1.event.id);

        // Stale event past replay window rejected
        await expect(
          inbox.receiveNormalizedEvent(
            {
              organizationId: orgA,
              connectionId: created.id,
              connectorType: "google_drive",
              externalEventId: `evt-old-${nonce}`,
              eventType: "resource.updated",
              sourceOccurredAt: new Date(Date.now() - 10 * 86_400_000),
            },
            { enforceReplayWindow: true },
          ),
        ).rejects.toMatchObject({ statusCode: 400, code: "EVENT_REPLAY_WINDOW_EXCEEDED" });

        // Newer event on same coalesceKey supersedes ev1
        const ev2 = await inbox.receiveNormalizedEvent({
          organizationId: orgA,
          connectionId: created.id,
          connectorType: "google_drive",
          externalEventId: `evt-2-${nonce}`,
          externalResourceId: "drive-file-1",
          eventType: "resource.updated",
          sourceRevision: "rev-2",
          coalesceKey: "resource:drive-file-1",
        });
        expect(ev2.accepted).toBe(true);
        expect(ev2.supersededCount).toBe(1);

        const refreshedEv1 = await repo.findEventById(ev1.event.id, orgA);
        expect(refreshedEv1?.status).toBe("superseded");

        return created;
      });

      // Org B cannot see any of Org A's integration connections, credentials, checkpoints, events, or mappings via RLS
      await runWithTenantTransaction(dbClient.db, orgB, async () => {
        expect(await repo.listConnections(orgB)).toHaveLength(0);
        expect(await repo.findConnectionById(connA.id, orgA)).toBeNull();
        expect(await repo.getActiveCredential(connA.id, orgA)).toBeNull();
        expect(await repo.listEvents({ organizationId: orgA })).toHaveLength(0);
        expect(await repo.listResourceMappings(connA.id, orgA)).toHaveLength(0);
      });

      // Disconnect in Org A wipes credential payload & cancels active sync runs cleanly
      await runWithTenantTransaction(dbClient.db, orgA, async (tx) => {
        const disconnected = await repo.disconnectConnection(connA.id, orgA);
        expect(disconnected?.status).toBe("disconnected");
        expect(await repo.getActiveCredential(connA.id, orgA)).toBeNull();
        const runs = await repo.listSyncRuns(connA.id, orgA);
        expect(runs[0]?.status).toBe("cancelled");

        // Also check credential ciphertext was wiped in historical DB row
        const wipedCheck = await tx.execute(
          sql`SELECT encrypted_payload FROM integration_credentials WHERE connection_id = ${connA.id}`,
        );
        expect(wipedCheck.rows[0]).toMatchObject({ encrypted_payload: "revoked" });
      });
    });
  },
);
