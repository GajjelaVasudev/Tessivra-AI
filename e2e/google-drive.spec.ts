import { expect, test } from "@playwright/test";

test("Google Drive integration UI supports folder selection, sync triggers, status telemetry, and disconnect", async ({
  page,
}) => {
  let connections = [
    {
      id: "conn-e2e-1",
      organizationId: "org-e2e",
      connectorType: "google_drive",
      connectionName: "E2E Policy Drive",
      externalAccountId: "legal-admin@acme.test",
      status: "active",
      grantedScopes: ["https://www.googleapis.com/auth/drive.file"],
      config: {
        oauthScopeProfile: "drive.file",
        includeSharedDrives: true,
        includeSubfolders: true,
        folderAllowList: [],
        selectedFolders: [],
      },
      lastSyncAt: null,
      lastSyncAttemptAt: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      hasActiveCredential: true,
      disconnectedAt: null,
      createdAt: "2026-12-08T00:00:00.000Z",
      updatedAt: "2026-12-08T00:00:00.000Z",
    },
  ];
  let syncRuns: Array<Record<string, unknown>> = [];
  let activeCount = 0;

  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const url = req.url();
    const method = req.method();

    if (url.endsWith("/api/session/context")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          authenticated: true,
          user: { id: "user-e2e", email: "admin@acme.test", name: "Acme Admin" },
          activeOrganization: {
            id: "org-e2e",
            name: "Acme Corp",
            slug: "acme",
            role: "admin",
          },
          memberships: [
            { organizationId: "org-e2e", name: "Acme Corp", slug: "acme", role: "admin" },
          ],
          permissions: {
            document: ["read", "write", "delete"],
            claim: ["read", "review"],
            change: ["read", "analyze", "review"],
            knowledge: ["read", "write", "review"],
            integration: ["read", "manage", "sync"],
          },
        }),
      });
      return;
    }

    if (url.endsWith("/api/health")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          status: "ok",
          service: "tessivra-api",
          version: "0.1.0",
          timestamp: "2026-12-08T00:00:00.000Z",
          uptimeSeconds: 10,
        }),
      });
      return;
    }

    if (url.endsWith("/api/health/db")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          status: "ok",
          database: "connected",
          latencyMs: 1.5,
          pgvector: { installed: true, version: "0.8.7" },
          timestamp: "2026-12-08T00:00:00.000Z",
        }),
      });
      return;
    }

    if (url.endsWith("/api/integrations/github/status") && method === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          configured: true,
          webhookConfigured: true,
          appSlug: "tessivra-app",
          callbackUrl: "http://localhost:4000/api/integrations/github/install/callback",
          requiredPermissions: ["metadata:read", "contents:read"],
          connections: [],
        }),
      });
      return;
    }

    if (url.endsWith("/api/integrations/connectors")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          items: [
            {
              id: "google_drive",
              displayName: "Google Drive",
              description: "Google Drive policy sync connector",
              authType: "oauth2",
              supportedCapabilities: [
                "validate",
                "initial_sync",
                "incremental_sync",
                "watch_channels",
              ],
              supportedResourceTypes: ["google_doc", "pdf", "docx"],
              supportedMimeTypes: ["application/vnd.google-apps.document", "application/pdf"],
              oauthScopeNotes: {
                recommendedMvpScopes: ["https://www.googleapis.com/auth/drive.file"],
                broadOrgScopes: ["https://www.googleapis.com/auth/drive.readonly"],
                verificationSummary: "MVP defaults to non-restricted drive.file.",
              },
              implementedInRuntime: true,
            },
          ],
        }),
      });
      return;
    }

    if (url.endsWith("/api/integrations/connections") && method === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ items: connections }),
      });
      return;
    }

    if (url.includes("/api/integrations/connections/conn-e2e-1/folders") && method === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          folders: [
            {
              id: "folder-e2e-policies",
              name: "Company Refund Policies",
              parents: ["root"],
              driveId: null,
              modifiedTime: "2026-12-08T00:00:00.000Z",
              webViewLink: null,
            },
          ],
          nextPageToken: null,
        }),
      });
      return;
    }

    if (url.includes("/api/integrations/connections/conn-e2e-1/folders") && method === "PUT") {
      connections = connections.map((c) => ({
        ...c,
        config: {
          ...c.config,
          folderAllowList: ["folder-e2e-policies"],
          selectedFolders: [{ id: "folder-e2e-policies", name: "Company Refund Policies" }],
          includeSubfolders: true,
        },
      }));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ connection: connections[0] }),
      });
      return;
    }

    if (url.includes("/api/integrations/connections/conn-e2e-1/sync") && method === "POST") {
      const payload = req.postDataJSON() as { mode?: string };
      const mode = payload.mode ?? "initial";
      activeCount = 2;
      const run = {
        id: `run-${mode}`,
        connectionId: "conn-e2e-1",
        syncMode: mode,
        status: "succeeded",
        triggerEventId: null,
        itemsSeen: 2,
        itemsIngested: 2,
        itemsSkipped: 0,
        itemsFailed: 0,
        errorCode: null,
        errorMessage: null,
        startedAt: "2026-12-08T00:00:01.000Z",
        completedAt: "2026-12-08T00:00:02.000Z",
        createdAt: "2026-12-08T00:00:01.000Z",
      };
      syncRuns = [run, ...syncRuns];
      await route.fulfill({
        status: 202,
        contentType: "application/json",
        body: JSON.stringify({ run }),
      });
      return;
    }

    if (url.includes("/api/integrations/connections/conn-e2e-1/disconnect") && method === "POST") {
      connections = connections.map((c) => ({
        ...c,
        status: "disconnected",
        hasActiveCredential: false,
      }));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ connection: connections[0] }),
      });
      return;
    }

    if (url.includes("/api/integrations/connections/conn-e2e-1/status")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          connection: connections[0],
          recentRuns: syncRuns,
          recentErrors: [],
          checkpointSummary: {
            hasIncrementalCursor: syncRuns.length > 0,
            lastCursorSyncAt: syncRuns.length > 0 ? "2026-12-08T00:00:02.000Z" : null,
            watchChannelActive: false,
            watchChannelExpiresAt: null,
          },
          resourceCounts: { active: activeCount, deleted: 0, excluded: 0, accessLost: 0 },
        }),
      });
      return;
    }

    if (url.includes("/api/integrations/connections/conn-e2e-1")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          connection: connections[0],
          recentRuns: syncRuns,
          recentEvents: [],
          syncedResources:
            activeCount > 0
              ? [
                  {
                    id: "m-1",
                    externalResourceId: "drive-refund-v1",
                    externalResourceType: "google_doc",
                    documentId: "doc-1",
                    logicalDocumentId: "log-1",
                    externalRevision: "rev-1",
                    syncState: "active",
                    sourceModifiedAt: "2026-12-08T00:00:00.000Z",
                    lastIngestedAt: "2026-12-08T00:00:02.000Z",
                    title: "Refund Policy (v1).docx",
                  },
                ]
              : [],
        }),
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: [], total: 0 }),
    });
  });

  await page.goto("/?tab=integrations&oauth=connected&connectionId=conn-e2e-1");

  await expect(page.getByText("Google Drive account connected cleanly via OAuth.")).toBeVisible();
  await expect(page.getByText("E2E Policy Drive")).toBeVisible();
  await expect(page.getByText(/legal-admin@acme\.test/)).toBeVisible();

  await page.getByRole("button", { name: "Browse Drive Folders" }).click();
  await page.getByLabel("Company Refund Policies").check();
  await page.getByRole("button", { name: "Save Selected Folders" }).click();
  await expect(page.getByText("Saved 1 authorized folder(s) for synchronization.")).toBeVisible();

  await page.getByRole("button", { name: "Initial Sync" }).click();
  await expect(page.getByText("Refund Policy (v1).docx")).toBeVisible();

  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(
    page.getByText('Disconnected "E2E Policy Drive" and revoked credentials.'),
  ).toBeVisible();
});
