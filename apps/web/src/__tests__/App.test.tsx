import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function mockBaseFetch(
  docs: Array<Record<string, unknown>> = [],
  options?: { authenticated?: boolean },
) {
  const isAuthenticated = options?.authenticated ?? true;
  let connections: Array<Record<string, unknown>> = [];
  let syncRuns: Array<Record<string, unknown>> = [];

  return vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

    if (url.endsWith("/api/dashboard/summary")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            permissions: {
              documentRead: true,
              claimRead: true,
              changeRead: true,
              proposalRead: true,
              knowledgeRead: true,
            },
            metrics: {
              indexedDocumentsCount: docs.length,
              verifiedClaimsCount: 0,
              potentialImpactsCount: 0,
              findingsToReviewCount: 0,
              awaitingProposalsCount: 0,
              openPolicyChangesCount: 0,
            },
            proposalsSummary: { awaitingReview: 0, approved: 0, rejected: 0, total: 0 },
            activeAnalysis: null,
            needsAttention: [],
            notifications: [],
            activityFeed: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    if (url.endsWith("/api/session/context")) {
      return Promise.resolve(
        new Response(
          JSON.stringify(
            isAuthenticated
              ? {
                  authenticated: true,
                  user: {
                    id: "u-test",
                    email: "reviewer@tessivra.local",
                    name: "Test Reviewer",
                  },
                  activeOrganization: {
                    id: "org-test",
                    name: "Acme Org",
                    slug: "acme-org",
                    role: "owner",
                  },
                  memberships: [
                    {
                      organizationId: "org-test",
                      name: "Acme Org",
                      slug: "acme-org",
                      role: "owner",
                    },
                  ],
                  permissions: {
                    document: ["read", "write", "delete"],
                    claim: ["read", "review"],
                    change: ["read", "analyze", "review"],
                    knowledge: ["read", "write", "review"],
                    integration: ["read", "manage", "sync"],
                  },
                }
              : {
                  authenticated: false,
                  user: null,
                  activeOrganization: null,
                  memberships: [],
                  permissions: {},
                },
          ),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    if (url.endsWith("/api/integrations/github/status")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            configured: false,
            webhookConfigured: false,
            appSlug: null,
            callbackUrl: "http://localhost:4000/api/integrations/github/install/callback",
            requiredPermissions: [
              "metadata:read",
              "contents:read",
              "pull_requests:read",
              "issues:read",
            ],
            connections: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    if (url.endsWith("/api/integrations/connectors")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              {
                id: "google_drive",
                displayName: "Google Drive",
                description: "Google Drive policy sync readiness adapter",
                authType: "oauth2",
                supportedCapabilities: ["validate", "initial_sync", "incremental_sync"],
                supportedResourceTypes: ["google_doc"],
                supportedMimeTypes: ["application/vnd.google-apps.document"],
                oauthScopeNotes: {
                  recommendedMvpScopes: ["https://www.googleapis.com/auth/drive.file"],
                  broadOrgScopes: ["https://www.googleapis.com/auth/drive.readonly"],
                  verificationSummary: "MVP uses non-restricted drive.file scope.",
                },
                implementedInRuntime: false,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    if (url.endsWith("/api/integrations/connections") && (!init?.method || init.method === "GET")) {
      return Promise.resolve(
        new Response(JSON.stringify({ items: connections }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }

    if (url.endsWith("/api/integrations/connections") && init?.method === "POST") {
      const created = {
        id: "conn-1",
        organizationId: "org-test",
        connectorType: "google_drive",
        connectionName: "Corporate Policy Drive",
        externalAccountId: "policy-admin@acme.test",
        status: "pending",
        grantedScopes: ["https://www.googleapis.com/auth/drive.file"],
        config: { oauthScopeProfile: "drive.file", includeSharedDrives: true },
        lastSyncAt: null,
        lastSyncAttemptAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        hasActiveCredential: true,
        disconnectedAt: null,
        createdAt: "2026-12-08T00:00:00.000Z",
        updatedAt: "2026-12-08T00:00:00.000Z",
      };
      connections = [created];
      return Promise.resolve(
        new Response(JSON.stringify({ connection: created }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }

    if (url.includes("/api/integrations/google-drive/oauth/start") && init?.method === "POST") {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=s1",
            state: "s1",
            expiresAt: "2026-12-08T01:00:00.000Z",
            scopeProfile: "drive.file",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    if (
      url.includes("/api/integrations/connections/conn-1/folders") &&
      (!init?.method || init.method === "GET")
    ) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            folders: [
              {
                id: "folder-policies",
                name: "Corporate Policies",
                parents: ["root"],
                driveId: null,
                modifiedTime: "2026-12-08T00:00:00.000Z",
                webViewLink: null,
              },
            ],
            nextPageToken: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    if (url.includes("/api/integrations/connections/conn-1/folders") && init?.method === "PUT") {
      connections = connections.map((c) => ({
        ...c,
        status: "active",
        config: {
          ...(c.config as Record<string, unknown>),
          folderAllowList: ["folder-policies"],
          selectedFolders: [{ id: "folder-policies", name: "Corporate Policies" }],
          includeSubfolders: true,
        },
      }));
      return Promise.resolve(
        new Response(JSON.stringify({ connection: connections[0] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }

    if (url.includes("/api/integrations/connections/conn-1/watch") && init?.method === "POST") {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            channelId: "ch-drive-1",
            expiresAt: "2026-12-14T00:00:00.000Z",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    if (url.includes("/api/integrations/connections/conn-1/sync") && init?.method === "POST") {
      const rawBody = typeof init.body === "string" ? init.body : "";
      const parsedBody = rawBody ? (JSON.parse(rawBody) as { mode?: string }) : {};
      const syncMode = parsedBody.mode ?? "validation";
      const run = {
        id: `sync-run-${syncMode}`,
        connectionId: "conn-1",
        syncMode,
        status: "succeeded",
        triggerEventId: null,
        itemsSeen: syncMode === "initial" ? 3 : 0,
        itemsIngested: syncMode === "initial" ? 3 : 0,
        itemsSkipped: 0,
        itemsFailed: 0,
        errorCode: null,
        errorMessage: null,
        startedAt: "2026-12-08T00:00:01.000Z",
        completedAt: "2026-12-08T00:00:02.000Z",
        createdAt: "2026-12-08T00:00:01.000Z",
      };
      syncRuns = [run, ...syncRuns];
      connections = connections.map((c) => ({ ...c, status: "active" }));
      return Promise.resolve(
        new Response(JSON.stringify({ run }), {
          status: 202,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }

    if (
      url.includes("/api/integrations/connections/conn-1/disconnect") &&
      init?.method === "POST"
    ) {
      connections = connections.map((c) => ({ ...c, status: "disconnected" }));
      return Promise.resolve(
        new Response(JSON.stringify({ connection: connections[0] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }

    if (url.includes("/api/integrations/connections/conn-1/status")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            connection: connections[0],
            recentRuns: syncRuns,
            recentErrors: [],
            checkpointSummary: {
              hasIncrementalCursor: syncRuns.some((r) => r.syncMode === "initial"),
              lastCursorSyncAt: "2026-12-08T00:00:02.000Z",
              watchChannelActive: false,
              watchChannelExpiresAt: null,
            },
            resourceCounts: {
              active: syncRuns.some((r) => r.syncMode === "initial") ? 3 : 0,
              deleted: 0,
              excluded: 0,
              accessLost: 0,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    if (url.includes("/api/integrations/connections/conn-1")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            connection: connections[0],
            recentRuns: syncRuns,
            recentEvents: [],
            syncedResources: syncRuns.some((r) => r.syncMode === "initial")
              ? [
                  {
                    id: "map-1",
                    externalResourceId: "drive-file-1",
                    externalResourceType: "google_doc",
                    documentId: "doc-1",
                    logicalDocumentId: "log-1",
                    externalRevision: "rev-1",
                    syncState: "active",
                    sourceModifiedAt: "2026-12-08T00:00:00.000Z",
                    lastIngestedAt: "2026-12-08T00:00:02.000Z",
                    title: "Refund Policy.docx",
                  },
                ]
              : [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    if (url.endsWith("/api/health")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            status: "ok",
            service: "tessivra-api",
            version: "0.1.0",
            timestamp: "2026-12-04T00:00:00.000Z",
            uptimeSeconds: 1.5,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    if (url.endsWith("/api/health/db")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            status: "ok",
            database: "connected",
            latencyMs: 2.1,
            pgvector: { installed: true, version: "0.8.7" },
            timestamp: "2026-12-04T00:00:00.000Z",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    if (url.endsWith("/api/documents") && (!init?.method || init.method === "GET")) {
      return Promise.resolve(
        new Response(JSON.stringify({ items: docs }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }

    if (url.endsWith("/reparse") && init?.method === "POST") {
      const updated = { ...docs[0], status: "queued", parseGeneration: 2 };
      return Promise.resolve(
        new Response(JSON.stringify({ document: updated }), {
          status: 202,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }

    if (url.endsWith("/extract") && init?.method === "POST") {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            skipped: false,
            run: {
              id: "run-1",
              documentId: "11111111-1111-4111-8111-111111111111",
              jobGeneration: 1,
              aiMode: "mock",
              modelName: "gemini-2.5-flash",
              executionStatus: "queued",
            },
          }),
          { status: 202, headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    if (url.includes("/api/extraction/status")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            config: {
              mode: "mock",
              modelName: "gemini-2.5-flash",
              maxInputTokens: 32000,
              maxOutputTokens: 4096,
              apiKeyConfigured: false,
            },
            totals: {
              actualProviderInputTokens: 0,
              actualProviderOutputTokens: 0,
              actualProviderTotalTokens: 0,
              estimatedInputTokens: 120,
              estimatedOutputTokens: 60,
              estimatedCostUsd: "0.000186",
              actualCostUsd: "0.000000",
              estimatedOnlyCostUsd: "0.000186",
              requestCount: 1,
              failedRequestCount: 0,
            },
            runs: [
              {
                id: "run-1",
                documentId: "11111111-1111-4111-8111-111111111111",
                parseAttemptId: "22222222-2222-4222-8222-222222222222",
                jobGeneration: 1,
                attemptNumber: 1,
                executionStatus: "succeeded",
                aiMode: "mock",
                isMock: true,
                modelName: "gemini-2.5-flash",
                documentCategory: "amendment",
                documentCategoryLabel: "Amendment",
                classificationConfidence: 0.91,
                classificationReasoning:
                  "Mock deterministic classification: filename references an amendment instrument.",
                classificationEvidence: [],
                claimsExtractedCount: 1,
                claimsFlaggedCount: 1,
                claimsRejectedCount: 0,
                errorCode: null,
                errorCategory: null,
                errorMessage: null,
                isPublished: true,
                startedAt: "2026-12-05T00:00:00.000Z",
                completedAt: "2026-12-05T00:00:01.000Z",
                createdAt: "2026-12-05T00:00:00.000Z",
              },
            ],
            usageRecords: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    if (url.includes("/api/claims/") && url.endsWith("/approve") && init?.method === "POST") {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            claim: {
              id: "claim-1",
              documentId: "11111111-1111-4111-8111-111111111111",
              documentFilename: "refund-policy.pdf",
              parseAttemptId: "22222222-2222-4222-8222-222222222222",
              extractionRunId: "run-1",
              category: "deadline",
              claimStatement: "Customers may request refunds within 7 days.",
              subject: "Customers",
              predicate: "specifies window",
              objectValue: "within 7 days",
              conditions: [],
              confidence: 0.85,
              reviewStatus: "approved",
              reviewedBy: "local-reviewer",
              reviewedAt: "2026-12-05T00:00:00.000Z",
              isActive: true,
              createdAt: "2026-12-05T00:00:00.000Z",
              updatedAt: "2026-12-05T00:00:00.000Z",
              evidence: [
                {
                  id: "ev-1",
                  claimId: "claim-1",
                  documentId: "11111111-1111-4111-8111-111111111111",
                  sectionId: "33333333-3333-4333-8333-333333333333",
                  sectionHeading: "Refund Eligibility",
                  sectionPath: ["Refund Eligibility"],
                  verbatimQuote: "Customers may request refunds within 7 days of purchase.",
                  quoteHash: "c".repeat(64),
                  matchType: "exact",
                  charStart: 0,
                  charEnd: 56,
                  pageNo: 1,
                  anchor: {
                    kind: "pdf_bbox",
                    pageNo: 1,
                    bbox: { l: 72, t: 720, r: 520, b: 680, coordOrigin: "BOTTOMLEFT" },
                    charspan: [0, 56],
                    doclingItemRef: "#/texts/0",
                    sectionPath: ["Refund Eligibility"],
                  },
                  createdAt: "2026-12-05T00:00:00.000Z",
                },
              ],
              decisions: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    if (url.includes("/api/knowledge/relationships/") && url.endsWith("/approve")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            relationship: {
              id: "rel-c-1",
              organizationId: "default",
              relationType: "contradicts_claim",
              status: "confirmed",
              confidence: 0.92,
              rationale: "Conflicting numeric deadline (14 vs 7).",
              sourceClaimId: "c-v2",
              sourceClaimStatement: "Customers may request refunds within 14 days.",
              targetClaimId: "c-faq",
              targetClaimStatement: "Customer FAQ states refunds are only within 7 days.",
              sourceDocumentId: "doc-v2",
              sourceDocumentFilename: "refund-policy-v2.pdf",
              targetDocumentId: "doc-faq",
              targetDocumentFilename: "customer-faq.pdf",
              provenance: {
                sectionId: "s-v2",
                pageNo: 1,
                verbatimQuote: "Refunds are accepted up to 14 days vs 7 days in Customer FAQ.",
                extractionRunId: "run-v2",
                analysisId: "analysis-1",
                evidence: [],
              },
              reviewedBy: "local-reviewer",
              reviewedAt: "2026-12-05T00:00:00.000Z",
              createdAt: "2026-12-05T00:00:00.000Z",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    if (url.includes("/api/knowledge/entities")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              {
                id: "ent-1",
                organizationId: "default",
                entityType: "team",
                canonicalName: "Customer Support",
                normalizedName: "customer support",
                description: null,
                aliases: ["Customer Support"],
                relationshipCount: 2,
                createdAt: "2026-12-05T00:00:00.000Z",
              },
            ],
            total: 1,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    if (url.includes("/api/knowledge/relationships")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              {
                id: "rel-c-1",
                organizationId: "default",
                relationType: "contradicts_claim",
                status: "proposed",
                confidence: 0.92,
                rationale: "Conflicting numeric deadline (14 vs 7).",
                sourceClaimId: "c-v2",
                sourceClaimStatement: "Customers may request refunds within 14 days.",
                targetClaimId: "c-faq",
                targetClaimStatement: "Customer FAQ states refunds are only within 7 days.",
                sourceDocumentId: "doc-v2",
                sourceDocumentFilename: "refund-policy-v2.pdf",
                targetDocumentId: "doc-faq",
                targetDocumentFilename: "customer-faq.pdf",
                provenance: {
                  sectionId: "s-v2",
                  pageNo: 1,
                  verbatimQuote: "Refunds are accepted up to 14 days vs 7 days in Customer FAQ.",
                  extractionRunId: "run-v2",
                  analysisId: "analysis-1",
                  evidence: [],
                },
                reviewedBy: null,
                reviewedAt: null,
                createdAt: "2026-12-05T00:00:00.000Z",
              },
            ],
            total: 1,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    if (url.includes("/api/knowledge/search")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              {
                claim: {
                  id: "claim-1",
                  documentId: "11111111-1111-4111-8111-111111111111",
                  documentFilename: "refund-policy.pdf",
                  parseAttemptId: "22222222-2222-4222-8222-222222222222",
                  extractionRunId: "run-1",
                  category: "deadline",
                  claimStatement: "Customers may request refunds within 7 days.",
                  subject: "Customers",
                  predicate: "specifies window",
                  objectValue: "within 7 days",
                  conditions: [],
                  applicabilityScope: "Customers",
                  effectiveDate: "17th May, 2021",
                  deadlineOrDuration: "7 days",
                  sourceSection: "Refund Eligibility",
                  sourcePage: 1,
                  validationStatus: "verified",
                  validationIssues: [],
                  confidence: 0.9,
                  reviewStatus: "proposed",
                  reviewedBy: null,
                  reviewedAt: null,
                  isActive: true,
                  organizationId: "default",
                  temporalStatus: "active",
                  validFrom: "2021-05-17T00:00:00.000Z",
                  validUntil: null,
                  observedAt: "2026-12-05T00:00:00.000Z",
                  supersededAt: null,
                  supersededByClaimId: null,
                  createdAt: "2026-12-05T00:00:00.000Z",
                  updatedAt: "2026-12-05T00:00:00.000Z",
                  evidence: [],
                  decisions: [],
                },
                temporalStatus: "active",
                validFrom: "2021-05-17T00:00:00.000Z",
                validUntil: null,
                observedAt: "2026-12-05T00:00:00.000Z",
                supersededAt: null,
                supersededByClaimId: null,
                organizationId: "default",
                score: 0.91,
                ftsScore: 0.65,
                vectorScore: 0.88,
                entities: [
                  {
                    id: "ent-1",
                    entityType: "team",
                    canonicalName: "Customer Support",
                    relationType: "affects_team",
                    relationshipStatus: "proposed",
                  },
                ],
              },
            ],
            total: 1,
            limit: 20,
            offset: 0,
            mode: "hybrid",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    if (url.includes("/api/claims")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              {
                id: "claim-1",
                documentId: "11111111-1111-4111-8111-111111111111",
                documentFilename: "refund-policy.pdf",
                parseAttemptId: "22222222-2222-4222-8222-222222222222",
                extractionRunId: "run-1",
                category: "deadline",
                claimStatement: "Customers may request refunds within 7 days.",
                subject: "Customers",
                predicate: "specifies window",
                objectValue: "within 7 days",
                conditions: [],
                applicabilityScope: "Customers",
                effectiveDate: "17th May, 2021",
                deadlineOrDuration: "7 days",
                sourceSection: "Refund Eligibility",
                sourcePage: 1,
                amendmentDetails: {
                  targetInstrument: "Consumer Protection (E-Commerce) Rules, 2020",
                  amendedProvision: "rule 4",
                  replacementOrInsertedText: "appoint a nodal officer",
                  effectiveDate: "17th May, 2021",
                  sourceReference: "NOTIFICATION (Page 2)",
                },
                validationStatus: "flagged",
                validationIssues: ["INCORRECT_CLASSIFICATION: Sample flag for reviewer"],
                confidence: 0.85,
                reviewStatus: "proposed",
                reviewedBy: null,
                reviewedAt: null,
                isActive: true,
                createdAt: "2026-12-05T00:00:00.000Z",
                updatedAt: "2026-12-05T00:00:00.000Z",
                evidence: [
                  {
                    id: "ev-1",
                    claimId: "claim-1",
                    documentId: "11111111-1111-4111-8111-111111111111",
                    sectionId: "33333333-3333-4333-8333-333333333333",
                    sectionHeading: "Refund Eligibility",
                    sectionPath: ["Refund Eligibility"],
                    verbatimQuote: "Customers may request refunds within 7 days of purchase.",
                    quoteHash: "c".repeat(64),
                    matchType: "exact",
                    charStart: 0,
                    charEnd: 56,
                    pageNo: 1,
                    anchor: {
                      kind: "pdf_bbox",
                      pageNo: 1,
                      bbox: { l: 72, t: 720, r: 520, b: 680, coordOrigin: "BOTTOMLEFT" },
                      charspan: [0, 56],
                      doclingItemRef: "#/texts/0",
                      sectionPath: ["Refund Eligibility"],
                    },
                    createdAt: "2026-12-05T00:00:00.000Z",
                  },
                ],
                decisions: [],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    if (url.includes("/api/changes") && (!init?.method || init.method === "GET")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              {
                id: "analysis-1",
                logicalDocumentId: "logical-1",
                previousDocumentId: "doc-v1",
                newDocumentId: "doc-v2",
                previousDocumentFilename: "refund-policy-v1.pdf",
                newDocumentFilename: "refund-policy-v2.pdf",
                previousVersionNumber: 1,
                newVersionNumber: 2,
                previousExtractionRunId: "run-v1",
                newExtractionRunId: "run-v2",
                analysisGeneration: 1,
                executionStatus: "succeeded",
                aiMode: "mock",
                modelName: "gemini-2.5-flash",
                changesDetectedCount: 1,
                unchangedCount: 2,
                contradictionsCount: 1,
                supersessionsCount: 1,
                findingsCount: 1,
                errorCode: null,
                errorCategory: null,
                errorMessage: null,
                startedAt: "2026-12-05T00:00:00.000Z",
                completedAt: "2026-12-05T00:00:02.000Z",
                createdAt: "2026-12-05T00:00:00.000Z",
                updatedAt: "2026-12-05T00:00:02.000Z",
                changes: [
                  {
                    id: "chg-1",
                    analysisId: "analysis-1",
                    previousDocumentId: "doc-v1",
                    newDocumentId: "doc-v2",
                    previousClaimId: "c-v1",
                    newClaimId: "c-v2",
                    changeType: "modified",
                    significance: "high",
                    affectedConcept: "Refund eligibility window",
                    changeField: "duration",
                    previousValue: "7 calendar days",
                    newValue: "14 calendar days",
                    direction: "increased",
                    explanation:
                      "Refund eligibility window increased from 7 calendar days to 14 calendar days.",
                    previousEvidence: [
                      {
                        sectionId: "s-v1",
                        sectionHeading: "Refund Eligibility",
                        sectionPath: ["Refund Eligibility"],
                        verbatimQuote:
                          "Customers can request refunds within 7 calendar days of receiving an order.",
                        pageNo: 1,
                        anchor: {
                          kind: "text_offset",
                          charspan: [0, 74],
                          sectionPath: ["Refund Eligibility"],
                        },
                      },
                    ],
                    newEvidence: [
                      {
                        sectionId: "s-v2",
                        sectionHeading: "Refund Eligibility",
                        sectionPath: ["Refund Eligibility"],
                        verbatimQuote:
                          "Customers can request refunds within 14 calendar days of receiving an order.",
                        pageNo: 1,
                        anchor: {
                          kind: "text_offset",
                          charspan: [0, 75],
                          sectionPath: ["Refund Eligibility"],
                        },
                      },
                    ],
                    confidence: 0.95,
                    createdAt: "2026-12-05T00:00:02.000Z",
                  },
                ],
                findings: [
                  {
                    id: "finding-1",
                    analysisId: "analysis-1",
                    claimChangeId: "chg-1",
                    affectedDocumentId: "doc-sop",
                    affectedDocumentFilename: "support-sop.pdf",
                    affectedClaimId: "c-sop",
                    affectedClaimStatement:
                      "Customer Support agents verify 7 calendar days before refund processing.",
                    impactClassification: "confirmed_outdated",
                    impactCategory: "deadline_shift",
                    relationshipType: "direct",
                    relationshipExplanation:
                      "Direct value match: Support SOP references the superseded 7 calendar days refund period.",
                    previousRuleSummary: "Refunds requested within 7 calendar days.",
                    revisedRuleSummary: "Refunds requested within 14 calendar days.",
                    severity: "high",
                    severityRationale:
                      "High consequence severity: customer-facing SOP currently teaches superseded timeframe.",
                    confidenceRationale:
                      "Confidence 92% computed from verified evidence and exact claim supersession.",
                    findingVersion: 1,
                    version: 1,
                    affectedTeams: ["Customer Support"],
                    affectedProcesses: ["refund processing"],
                    reason:
                      "Support SOP still instructs agents to enforce the old 7 calendar days rule.",
                    recommendedAction:
                      "Update Support SOP to match the 14 calendar days refund policy.",
                    previousPolicyEvidence: [],
                    updatedPolicyEvidence: [],
                    affectedDocumentEvidence: [
                      {
                        sectionId: "s-sop",
                        sectionHeading: "Refund Handling",
                        sectionPath: ["Refund Handling"],
                        verbatimQuote:
                          "Customer Support agents must decline refund requests after 7 calendar days.",
                        pageNo: 2,
                        anchor: {
                          kind: "pdf_bbox",
                          pageNo: 2,
                          bbox: { l: 72, t: 700, r: 500, b: 670, coordOrigin: "BOTTOMLEFT" },
                          charspan: [0, 76],
                          doclingItemRef: "#/texts/4",
                          sectionPath: ["Refund Handling"],
                        },
                      },
                    ],
                    confidence: 0.92,
                    reviewStatus: "proposed",
                    reviewedBy: null,
                    reviewedAt: null,
                    createdAt: "2026-12-05T00:00:02.000Z",
                    updatedAt: "2026-12-05T00:00:02.000Z",
                    decisions: [],
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    if (url.includes("/api/impact-findings/finding-1/approve") && init?.method === "POST") {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            finding: {
              id: "finding-1",
              analysisId: "analysis-1",
              claimChangeId: "chg-1",
              affectedDocumentId: "doc-sop",
              affectedDocumentFilename: "support-sop.pdf",
              affectedClaimId: "c-sop",
              affectedClaimStatement:
                "Customer Support agents verify 7 calendar days before refund processing.",
              impactClassification: "confirmed_outdated",
              impactCategory: "deadline_shift",
              relationshipType: "direct",
              relationshipExplanation:
                "Direct value match: Support SOP references the superseded 7 calendar days refund period.",
              previousRuleSummary: "Refunds requested within 7 calendar days.",
              revisedRuleSummary: "Refunds requested within 14 calendar days.",
              severity: "high",
              severityRationale:
                "High consequence severity: customer-facing SOP currently teaches superseded timeframe.",
              confidenceRationale:
                "Confidence 92% computed from verified evidence and exact claim supersession.",
              findingVersion: 1,
              version: 2,
              affectedTeams: ["Customer Support"],
              affectedProcesses: ["refund processing"],
              reason: "Support SOP still instructs agents to enforce the old 7 calendar days rule.",
              recommendedAction: "Update Support SOP to match the 14 calendar days refund policy.",
              previousPolicyEvidence: [],
              updatedPolicyEvidence: [],
              affectedDocumentEvidence: [],
              confidence: 0.92,
              reviewStatus: "approved",
              reviewedBy: "local-reviewer",
              reviewedAt: "2026-12-05T00:01:00.000Z",
              createdAt: "2026-12-05T00:00:02.000Z",
              updatedAt: "2026-12-05T00:01:00.000Z",
              decisions: [
                {
                  id: "dec-1",
                  action: "approve",
                  previousStatus: "proposed",
                  newStatus: "approved",
                  decisionNote: "SOP update scheduled",
                  reviewerIdentity: "local-reviewer",
                  findingVersion: 1,
                  createdAt: "2026-12-05T00:01:00.000Z",
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    if (url.includes("/api/documents/") && init?.method === "DELETE") {
      return Promise.resolve(
        new Response(JSON.stringify({ deleted: true, id: "doc-1" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }

    if (url.includes("/api/documents/")) {
      return Promise.resolve(
        new Response(JSON.stringify({ document: docs[0] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }

    return Promise.resolve(new Response("{}", { status: 404 }));
  });
}

describe("App navigation, health status, and documents page", () => {
  it("renders parsed documents, extracted sections with page anchors, re-parse, and deletion", async () => {
    const sampleDoc = {
      id: "11111111-1111-4111-8111-111111111111",
      logicalDocumentId: null,
      versionNumber: 1,
      previousVersionId: null,
      filename: "refund-policy.pdf",
      mimeType: "application/pdf",
      sizeBytes: 2048,
      contentHash: "a".repeat(64),
      status: "parsed",
      parseGeneration: 1,
      activeParseAttemptId: "22222222-2222-4222-8222-222222222222",
      activeExtractionRunId: null,
      versions: [],
      latestParseAttempt: {
        id: "22222222-2222-4222-8222-222222222222",
        jobGeneration: 1,
        attemptNumber: 1,
        executionStatus: "succeeded",
        parserVersion: "docling-2.156.0",
        doclingStatus: "success",
        pageCount: 1,
        sectionCount: 1,
        errorCode: null,
        errorMessage: null,
        isPublished: true,
        startedAt: "2026-12-04T09:00:01.000Z",
        completedAt: "2026-12-04T09:00:02.000Z",
        createdAt: "2026-12-04T09:00:00.000Z",
      },
      publishedParseAttempt: {
        id: "22222222-2222-4222-8222-222222222222",
        jobGeneration: 1,
        attemptNumber: 1,
        executionStatus: "succeeded",
        parserVersion: "docling-2.156.0",
        doclingStatus: "success",
        pageCount: 1,
        sectionCount: 1,
        errorCode: null,
        errorMessage: null,
        isPublished: true,
        startedAt: "2026-12-04T09:00:01.000Z",
        completedAt: "2026-12-04T09:00:02.000Z",
        createdAt: "2026-12-04T09:00:00.000Z",
      },
      sections: [
        {
          id: "33333333-3333-4333-8333-333333333333",
          ordinal: 0,
          heading: "Refund Eligibility",
          headingLevel: 1,
          sectionPath: ["Refund Eligibility"],
          content: "Customers may request refunds within 7 days of purchase.",
          contentHash: "b".repeat(64),
          pageNo: 1,
          anchor: {
            kind: "pdf_bbox",
            pageNo: 1,
            bbox: { l: 72, t: 720, r: 520, b: 680, coordOrigin: "BOTTOMLEFT" },
            charspan: [0, 56],
            doclingItemRef: "#/texts/0",
            sectionPath: ["Refund Eligibility"],
          },
          createdAt: "2026-12-04T09:00:02.000Z",
        },
      ],
      createdAt: "2026-12-04T09:00:00.000Z",
      updatedAt: "2026-12-04T09:00:02.000Z",
    };

    mockBaseFetch([sampleDoc]);
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /^Documents$/i }));

    expect(await screen.findByText("refund-policy.pdf")).toBeInTheDocument();
    expect(screen.getByText("parsed")).toBeInTheDocument();

    fireEvent.click(screen.getByText("refund-policy.pdf"));
    expect(await screen.findByText("11111111-1111-4111-8111-111111111111")).toBeInTheDocument();
    expect(await screen.findByText("Refund Eligibility")).toBeInTheDocument();
    expect(screen.getByText(/Page 1/i)).toBeInTheDocument();
    expect(
      screen.getByText("Customers may request refunds within 7 days of purchase."),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Re-parse refund-policy.pdf"));
    expect(await screen.findByText(/Queued re-parse for/i)).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Delete refund-policy.pdf"));
    expect(await screen.findByText(/Document removed cleanly/i)).toBeInTheDocument();
  });

  it("validates unsupported file extension client-side before upload", async () => {
    mockBaseFetch([]);
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /^Documents$/i }));

    const input = await screen.findByTestId("file-input");
    const badFile = new File(["binary"], "malware.exe", { type: "application/octet-stream" });
    fireEvent.change(input, { target: { files: [badFile] } });

    expect(await screen.findByRole("alert")).toHaveTextContent(/Unsupported file type/i);
  });

  it("displays backend and pgvector health on System Health tab", async () => {
    mockBaseFetch([]);
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: /System Health/i }));

    expect(await screen.findByText("tessivra-api")).toBeInTheDocument();
    expect(await screen.findByText(/enabled \(v0\.8\.7\)/i)).toBeInTheDocument();
  });

  it("renders error alerts on System Health tab when backend endpoints fail", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Network offline"));

    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /System Health/i }));

    const alerts = await screen.findAllByRole("alert");
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toHaveTextContent(/Network offline/i);
  });

  it("displays Claims Review tab with evidence quotes and supports human approval", async () => {
    mockBaseFetch([]);
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /Claims Review/i }));

    expect(
      await screen.findByText("Customers may request refunds within 7 days."),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Customers may request refunds within 7 days of purchase/i),
    ).toBeInTheDocument();
    expect(screen.getByText("Amendment")).toBeInTheDocument();
    expect(screen.getByText("Mock Extraction")).toBeInTheDocument();
    expect(screen.getByText("flagged quality")).toBeInTheDocument();
    expect(screen.getByText(/Structured Amendment Record/i)).toBeInTheDocument();
    expect(screen.getByText(/Consumer Protection \(E-Commerce\) Rules, 2020/i)).toBeInTheDocument();
    expect(screen.getAllByText("proposed").length).toBeGreaterThanOrEqual(2);

    const searchInput = screen.getByPlaceholderText(/Search knowledge/i);
    fireEvent.change(searchInput, { target: { value: "refund window" } });
    fireEvent.click(screen.getByRole("button", { name: /^Search Knowledge$/i }));
    expect(await screen.findByText(/Retrieved 1 grounded claim/i)).toBeInTheDocument();
    expect(await screen.findByText(/team: Customer Support \(affects_team\)/i)).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Approve claim claim-1"));
    expect(await screen.findByText(/Claim marked as approved/i)).toBeInTheDocument();
    expect(screen.getAllByText("approved").length).toBeGreaterThanOrEqual(2);
  });

  it("displays Policy Changes tab with v1 -> v2 rule diff, confirmed outdated finding, and human approval workflow", async () => {
    mockBaseFetch([]);
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /Policy Changes/i }));

    expect(
      await screen.findByText(
        /Refund eligibility window increased from 7 calendar days to 14 calendar days/i,
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/support-sop\.pdf/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Confirmed Outdated/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Direct Impact/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/high severity/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Side-by-Side Source Evidence Comparison/i)).toBeInTheDocument();
    expect(screen.getByText(/Team: Customer Support/i)).toBeInTheDocument();

    const noteInput = screen.getByLabelText("Review note for finding-1");
    fireEvent.change(noteInput, { target: { value: "SOP update scheduled" } });

    fireEvent.click(screen.getByLabelText("Approve finding finding-1"));
    expect(await screen.findByText(/Finding marked as approved/i)).toBeInTheDocument();
    expect(await screen.findByText(/SOP update scheduled/i)).toBeInTheDocument();
    expect(screen.getByText(/\[approve\] proposed/i)).toBeInTheDocument();

    // Filter controls narrow or empty cleanly
    fireEvent.change(screen.getByLabelText("Filter findings by severity"), {
      target: { value: "low" },
    });
    expect(
      await screen.findByText(/No impact findings match the current filter/i),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Filter findings by severity"), {
      target: { value: "all" },
    });

    expect(screen.getByText(/Unchanged: 2/i)).toBeInTheDocument();
    expect(screen.getByText(/Superseded Claims: 1/i)).toBeInTheDocument();
    expect(screen.getByText(/Contradictions: 1/i)).toBeInTheDocument();
    expect((await screen.findAllByText(/Heuristic Score:/i)).length).toBeGreaterThanOrEqual(1);
    expect(await screen.findByText(/Review History \(1\)/i)).toBeInTheDocument();
    expect(await screen.findByText(/Detected Contradictions \(1\)/i)).toBeInTheDocument();
    expect(screen.getByText("Cross-document")).toBeInTheDocument();
    expect(screen.getByText(/Conflicting numeric deadline \(14 vs 7\)/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Confirm$/i }));
    expect(await screen.findByText("Verified")).toBeInTheDocument();
  });

  it("renders landing page and Better Auth sign-in gate when unauthenticated and keeps System Health reachable", async () => {
    mockBaseFetch([], { authenticated: false });
    render(<App />);

    expect(await screen.findByText(/Change one line\./i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Sign in$/i }));
    expect(await screen.findByText(/Sign in to Tessivra AI/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Integrations/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /System Health/i }));
    expect(await screen.findByText("tessivra-api")).toBeInTheDocument();
  });

  it("displays Integrations tab, Google Drive readiness configuration, sync validation, and disconnect action", async () => {
    mockBaseFetch([]);
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /Integrations/i }));

    expect(await screen.findByText("Google Drive")).toBeInTheDocument();
    expect(screen.getByText(/MVP uses non-restricted drive\.file scope/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Add Google Drive Configuration/i }));
    expect(
      await screen.findByText(/Connect via Google OAuth to authorize folders and sync documents/i),
    ).toBeInTheDocument();
    expect(await screen.findByText("Corporate Policy Drive")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Validate$/i }));
    expect(await screen.findByText(/Google Drive validation sync job/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Browse Drive Folders/i }));
    const folderCheckbox = await screen.findByLabelText(/Corporate Policies/i);
    fireEvent.click(folderCheckbox);
    fireEvent.click(screen.getByRole("button", { name: /Save Selected Folders/i }));
    expect(await screen.findByText(/Saved 1 authorized folder/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Initial Sync$/i }));
    expect(await screen.findByText(/Google Drive initial sync job/i)).toBeInTheDocument();
    expect(await screen.findByText("Refund Policy.docx")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Disconnect$/i }));
    expect(await screen.findByText(/Disconnected "Corporate Policy Drive"/i)).toBeInTheDocument();
    expect(await screen.findByText("GitHub App (Read-Only)")).toBeInTheDocument();
  });

  it("displays mounted GitHub integration panel with repo selection, sync, and disconnect", async () => {
    mockBaseFetch([]);
    let ghConnection = {
      id: "22222222-2222-4222-8222-222222222222",
      organizationId: "org-test",
      connectionName: "GitHub (acme-org)",
      installationId: "999",
      status: "active",
      config: {
        installationId: "999",
        selectedRepositories: [],
        sourceTypes: ["docs", "pull_requests", "issues"],
        docExtensions: [".md", ".mdx", ".txt"],
        includePaths: [],
        excludePaths: ["node_modules/"],
        historyWindowDays: 30,
        maxFileBytes: 1048576,
        maxCommitsPerRepo: 50,
      },
      lastSyncAt: null,
      lastSyncAttemptAt: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      createdAt: "2026-12-14T00:00:00.000Z",
      updatedAt: "2026-12-14T00:00:00.000Z",
      recentRuns: [] as Array<{
        id: string;
        syncMode: string;
        status: string;
        itemsSeen: number;
        itemsIngested: number;
        itemsSkipped: number;
        itemsFailed: number;
        errorCode: string | null;
        errorMessage: string | null;
        startedAt: string | null;
        completedAt: string | null;
        createdAt: string;
      }>,
    };

    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/integrations/github/status")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              configured: true,
              webhookConfigured: true,
              appSlug: "tessivra-app",
              callbackUrl: "http://localhost:4000/api/integrations/github/install/callback",
              requiredPermissions: ["metadata:read", "contents:read"],
              connections: [ghConnection],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      if (
        url.endsWith(
          "/api/integrations/github/connections/22222222-2222-4222-8222-222222222222/repositories",
        ) &&
        (!init?.method || init.method === "GET")
      ) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              repositories: [
                {
                  id: 500,
                  owner: "acme-org",
                  name: "policies",
                  fullName: "acme-org/policies",
                  defaultBranch: "main",
                  private: true,
                  visibility: "private",
                  htmlUrl: "https://github.com/acme-org/policies",
                  archived: false,
                  pushedAt: null,
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      if (
        url.endsWith(
          "/api/integrations/github/connections/22222222-2222-4222-8222-222222222222/repositories",
        ) &&
        init?.method === "PUT"
      ) {
        const parsed = JSON.parse(typeof init.body === "string" ? init.body : "{}") as {
          selectedRepositories?: typeof ghConnection.config.selectedRepositories;
        };
        ghConnection = {
          ...ghConnection,
          config: {
            ...ghConnection.config,
            selectedRepositories: parsed.selectedRepositories ?? [],
          },
        };
        return Promise.resolve(
          new Response(JSON.stringify({ connection: ghConnection }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      if (
        url.endsWith(
          "/api/integrations/github/connections/22222222-2222-4222-8222-222222222222/sync",
        ) &&
        init?.method === "POST"
      ) {
        const run = {
          id: "run-gh-1234",
          syncMode: "initial",
          status: "queued",
          itemsSeen: 0,
          itemsIngested: 0,
          itemsSkipped: 0,
          itemsFailed: 0,
          errorCode: null,
          errorMessage: null,
          startedAt: null,
          completedAt: null,
          createdAt: "2026-12-14T00:00:00.000Z",
        };
        ghConnection = { ...ghConnection, recentRuns: [run] };
        return Promise.resolve(
          new Response(JSON.stringify({ run }), {
            status: 202,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      if (
        url.endsWith(
          "/api/integrations/github/connections/22222222-2222-4222-8222-222222222222/disconnect",
        ) &&
        init?.method === "POST"
      ) {
        ghConnection = { ...ghConnection, status: "disconnected", recentRuns: [] };
        return Promise.resolve(
          new Response(JSON.stringify({ connection: ghConnection }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      return baseFetch(input, init);
    });

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /Integrations/i }));

    expect(await screen.findByText("GitHub (acme-org)")).toBeInTheDocument();
    expect(screen.getByText(/installation #999/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Configure repos/i }));
    const repoCheckbox = await screen.findByLabelText(/acme-org\/policies/i);
    fireEvent.click(repoCheckbox);
    fireEvent.click(screen.getByRole("button", { name: /Save selection/i }));
    expect(await screen.findByText(/Saved 1 selected repository/i)).toBeInTheDocument();
    expect(await screen.findByText(/acme-org\/policies \(private, main\)/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Run initial sync/i }));
    expect(await screen.findByText(/Queued initial GitHub sync/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Disconnect GitHub/i }));
    expect(await screen.findByText(/GitHub connection disconnected/i)).toBeInTheDocument();
  });

  it("disables GitHub management controls for non-admin reviewer role", async () => {
    mockBaseFetch([]);
    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/dashboard/summary")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              permissions: {
                documentRead: true,
                claimRead: true,
                changeRead: true,
                proposalRead: true,
                knowledgeRead: true,
              },
              metrics: {
                indexedDocumentsCount: 0,
                verifiedClaimsCount: 0,
                potentialImpactsCount: 0,
                findingsToReviewCount: 0,
                awaitingProposalsCount: 0,
                openPolicyChangesCount: 0,
              },
              proposalsSummary: { awaitingReview: 0, approved: 0, rejected: 0, total: 0 },
              activeAnalysis: null,
              needsAttention: [],
              notifications: [],
              activityFeed: [],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }

      if (url.endsWith("/api/session/context")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              authenticated: true,
              user: { id: "user-rev", email: "reviewer@tessivra.local", name: "Reviewer" },
              activeOrganization: {
                id: "org-test",
                name: "Acme Org",
                slug: "acme-org",
                role: "reviewer",
              },
              memberships: [
                {
                  organizationId: "org-test",
                  name: "Acme Org",
                  slug: "acme-org",
                  role: "reviewer",
                },
              ],
              permissions: {
                document: ["read"],
                claim: ["read", "review"],
                change: ["read", "review"],
                knowledge: ["read", "review"],
                integration: ["read"],
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      return baseFetch(input, init);
    });

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /Integrations/i }));

    expect(
      await screen.findByText(/Read-only view: organization owner or admin permissions/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Connect GitHub/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Verify and Connect/i })).toBeDisabled();
    expect(screen.getByLabelText(/Link Existing GitHub Installation/i)).toBeDisabled();
  });

  it("opens Integrations on /integrations redirect, requires explicit link confirmation, and refreshes status", async () => {
    window.history.replaceState(
      {},
      "",
      "/integrations?github=pending_link&installation_id=777&setup_action=install",
    );
    let linked = false;
    let linkCalls = 0;

    mockBaseFetch([]);
    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

      if (url.endsWith("/api/integrations/github/status")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              configured: true,
              webhookConfigured: true,
              appSlug: "tessivra-ai",
              callbackUrl: "http://localhost:4000/api/integrations/github/install/callback",
              requiredPermissions: ["metadata:read", "contents:read"],
              connections: linked
                ? [
                    {
                      id: "conn-gh-777",
                      organizationId: "org-test",
                      connectionName: "GitHub (acme-org)",
                      installationId: "777",
                      status: "active",
                      config: {
                        installationId: "777",
                        selectedRepositories: [],
                        sourceTypes: ["docs", "pull_requests", "issues"],
                        docExtensions: [".md"],
                        includePaths: [],
                        excludePaths: [],
                        historyWindowDays: 30,
                        maxFileBytes: 1048576,
                        maxCommitsPerRepo: 25,
                      },
                      lastSyncAt: null,
                      lastSyncAttemptAt: null,
                      lastErrorCode: null,
                      lastErrorMessage: null,
                      createdAt: new Date().toISOString(),
                      updatedAt: new Date().toISOString(),
                    },
                  ]
                : [],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }

      if (url.endsWith("/api/integrations/github/install/link") && init?.method === "POST") {
        linkCalls += 1;
        linked = true;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              connection: {
                id: "conn-gh-777",
                organizationId: "org-test",
                connectionName: "GitHub (acme-org)",
                installationId: "777",
                status: "active",
                config: {
                  installationId: "777",
                  selectedRepositories: [],
                  sourceTypes: ["docs", "pull_requests", "issues"],
                  docExtensions: [".md"],
                  includePaths: [],
                  excludePaths: [],
                  historyWindowDays: 30,
                  maxFileBytes: 1048576,
                  maxCommitsPerRepo: 25,
                },
                lastSyncAt: null,
                lastSyncAttemptAt: null,
                lastErrorCode: null,
                lastErrorMessage: null,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }

      return baseFetch(input, init);
    });

    try {
      render(<App />);

      // Redirected directly to Integrations tab without clicking navigation
      expect(await screen.findByText(/Confirm GitHub App installation link/i)).toBeInTheDocument();
      // Temporary query params cleaned from URL
      expect(window.location.search).toBe("");
      // Must NOT auto-link on mount
      expect(linkCalls).toBe(0);

      // Wait for status to load so the button is enabled
      expect(
        await screen.findByText(/No GitHub App installations connected yet/i),
      ).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: /Confirm & link installation/i }));

      expect(await screen.findByText(/Linked GitHub App installation #777/i)).toBeInTheDocument();
      expect(await screen.findByText("GitHub (acme-org)")).toBeInTheDocument();
      expect(linkCalls).toBe(1);
    } finally {
      globalThis.fetch = baseFetch;
      window.history.replaceState({}, "", "/");
    }
  });

  it("validates, verifies, links an existing GitHub installation manually, and surfaces errors", async () => {
    let linked = false;
    let linkCalls = 0;
    let failNext = false;

    mockBaseFetch([]);
    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

      if (url.endsWith("/api/integrations/github/status")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              configured: true,
              webhookConfigured: true,
              appSlug: "tessivra-ai",
              callbackUrl: "http://localhost:4000/api/integrations/github/install/callback",
              requiredPermissions: ["metadata:read", "contents:read"],
              connections: linked
                ? [
                    {
                      id: "conn-gh-193086640",
                      organizationId: "org-test",
                      connectionName: "GitHub (GajjelaVasudev)",
                      installationId: "193086640",
                      status: "active",
                      config: {
                        installationId: "193086640",
                        selectedRepositories: [],
                        sourceTypes: ["docs", "pull_requests", "issues"],
                        docExtensions: [".md"],
                        includePaths: [],
                        excludePaths: [],
                        historyWindowDays: 30,
                        maxFileBytes: 1048576,
                        maxCommitsPerRepo: 25,
                      },
                      lastSyncAt: null,
                      lastSyncAttemptAt: null,
                      lastErrorCode: null,
                      lastErrorMessage: null,
                      createdAt: new Date().toISOString(),
                      updatedAt: new Date().toISOString(),
                    },
                  ]
                : [],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }

      if (url.endsWith("/api/integrations/github/install/link") && init?.method === "POST") {
        linkCalls += 1;
        const parsed = JSON.parse(typeof init.body === "string" ? init.body : "{}") as {
          installationId?: string;
        };
        if (failNext) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                error: {
                  code: "GITHUB_INSTALLATION_ALREADY_BOUND",
                  message:
                    "This GitHub App installation is already connected to another organization.",
                },
              }),
              { status: 409, headers: { "Content-Type": "application/json" } },
            ),
          );
        }
        linked = true;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              connection: {
                id: "conn-gh-193086640",
                organizationId: "org-test",
                connectionName: "GitHub (GajjelaVasudev)",
                installationId: parsed.installationId ?? "193086640",
                status: "active",
                config: {
                  installationId: parsed.installationId ?? "193086640",
                  selectedRepositories: [],
                  sourceTypes: ["docs", "pull_requests", "issues"],
                  docExtensions: [".md"],
                  includePaths: [],
                  excludePaths: [],
                  historyWindowDays: 30,
                  maxFileBytes: 1048576,
                  maxCommitsPerRepo: 25,
                },
                lastSyncAt: null,
                lastSyncAttemptAt: null,
                lastErrorCode: null,
                lastErrorMessage: null,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }

      return baseFetch(input, init);
    });

    try {
      render(<App />);
      fireEvent.click(await screen.findByRole("button", { name: /Integrations/i }));

      const input = await screen.findByLabelText(/Link Existing GitHub Installation/i);
      expect(
        await screen.findByText(/No GitHub App installations connected yet/i),
      ).toBeInTheDocument();
      // Must NOT auto-link on page load
      expect(linkCalls).toBe(0);

      // Client-side validation rejects non-numeric input without API call
      fireEvent.change(input, { target: { value: "not-numeric" } });
      fireEvent.click(screen.getByRole("button", { name: /Verify and Connect/i }));
      expect(
        await screen.findByText(/Enter a valid numeric GitHub App installation ID/i),
      ).toBeInTheDocument();
      expect(linkCalls).toBe(0);

      // Backend error is surfaced cleanly without losing input
      failNext = true;
      fireEvent.change(input, { target: { value: "99999999" } });
      fireEvent.click(screen.getByRole("button", { name: /Verify and Connect/i }));
      expect(
        await screen.findByText(/already connected to another organization/i),
      ).toBeInTheDocument();
      expect(linkCalls).toBe(1);

      // Successful link clears input, displays success notice, and refreshes connection status
      failNext = false;
      fireEvent.change(input, { target: { value: "193086640" } });
      fireEvent.click(screen.getByRole("button", { name: /Verify and Connect/i }));

      expect(
        await screen.findByText(/Linked GitHub App installation #193086640/i),
      ).toBeInTheDocument();
      expect(await screen.findByText("GitHub (GajjelaVasudev)")).toBeInTheDocument();
      expect(screen.getAllByText(/installation #193086640/i)).toHaveLength(2);
      expect(input).toHaveValue("");
      expect(linkCalls).toBe(2);
    } finally {
      globalThis.fetch = baseFetch;
    }
  });

  it("groups multi-claim document findings, summarizes buckets, and collapses related unaffected context in Policy Changes", async () => {
    mockBaseFetch([]);
    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

      if (url.endsWith("/api/changes")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: [
                {
                  id: "analysis-grouped",
                  logicalDocumentId: "logical-pol",
                  previousDocumentId: "doc-pol-v1",
                  newDocumentId: "doc-pol-v2",
                  previousDocumentFilename: "Refund Policy.docx",
                  newDocumentFilename: "Refund Policy.docx",
                  previousVersionNumber: 1,
                  newVersionNumber: 2,
                  previousExtractionRunId: "run-1",
                  newExtractionRunId: "run-2",
                  analysisGeneration: 1,
                  executionStatus: "succeeded",
                  aiMode: "live",
                  modelName: "gemini-3.5-flash-lite",
                  changesDetectedCount: 1,
                  unchangedCount: 8,
                  contradictionsCount: 1,
                  supersessionsCount: 1,
                  findingsCount: 3,
                  errorCode: null,
                  errorCategory: null,
                  errorMessage: null,
                  startedAt: "2026-12-15T00:00:00.000Z",
                  completedAt: "2026-12-15T00:00:02.000Z",
                  createdAt: "2026-12-15T00:00:00.000Z",
                  updatedAt: "2026-12-15T00:00:02.000Z",
                  changes: [],
                  findings: [
                    {
                      id: "f-sop-1",
                      analysisId: "analysis-grouped",
                      claimChangeId: "chg-refund",
                      affectedDocumentId: "doc-sop",
                      affectedDocumentFilename: "Support SOP.docx",
                      affectedClaimId: "c-1",
                      affectedClaimStatement: "Step 2 states 7 calendar days.",
                      impactClassification: "confirmed_outdated",
                      impactCategory: "deadline_shift",
                      relationshipType: "direct",
                      relationshipExplanation: "Direct threshold match.",
                      affectedTeams: ["Support Team"],
                      affectedProcesses: ["Refund Processing"],
                      reason: "SOP references 7 calendar days.",
                      recommendedAction: "Update Support SOP.docx to 14 calendar days.",
                      previousPolicyEvidence: [],
                      updatedPolicyEvidence: [],
                      affectedDocumentEvidence: [],
                      confidence: 0.9,
                      confidenceRationale: "Heuristic certainty score 90/100 (non-probabilistic).",
                      severity: "high",
                      severityRationale: "High severity.",
                      reviewStatus: "proposed",
                      reviewedBy: null,
                      reviewedAt: null,
                      createdAt: "2026-12-15T00:00:02.000Z",
                      updatedAt: "2026-12-15T00:00:02.000Z",
                      decisions: [],
                    },
                    {
                      id: "f-sop-2",
                      analysisId: "analysis-grouped",
                      claimChangeId: "chg-refund",
                      affectedDocumentId: "doc-sop",
                      affectedDocumentFilename: "Support SOP.docx",
                      affectedClaimId: "c-2",
                      affectedClaimStatement: "Escalation table states 7 calendar days.",
                      impactClassification: "confirmed_outdated",
                      impactCategory: "deadline_shift",
                      relationshipType: "direct",
                      relationshipExplanation: "Direct threshold match.",
                      affectedTeams: ["Support Team"],
                      affectedProcesses: ["Refund Processing"],
                      reason: "SOP table also references 7 calendar days.",
                      recommendedAction: "Update Support SOP.docx from 7 to 14 calendar days.",
                      previousPolicyEvidence: [],
                      updatedPolicyEvidence: [],
                      affectedDocumentEvidence: [],
                      confidence: 0.88,
                      confidenceRationale: "Heuristic certainty score 88/100 (non-probabilistic).",
                      severity: "high",
                      severityRationale: "High severity.",
                      reviewStatus: "proposed",
                      reviewedBy: null,
                      reviewedAt: null,
                      createdAt: "2026-12-15T00:00:02.000Z",
                      updatedAt: "2026-12-15T00:00:02.000Z",
                      decisions: [],
                    },
                    {
                      id: "f-sop-unaff",
                      analysisId: "analysis-grouped",
                      claimChangeId: "chg-refund",
                      affectedDocumentId: "doc-sop",
                      affectedDocumentFilename: "Support SOP.docx",
                      affectedClaimId: "c-3",
                      affectedClaimStatement: "Agents verify order reference.",
                      impactClassification: "related_unaffected",
                      impactCategory: "deadline_shift",
                      relationshipType: "indirect",
                      relationshipExplanation: "Related procedural step.",
                      affectedTeams: [],
                      affectedProcesses: [],
                      reason: "Unaffected verification step.",
                      recommendedAction: "No immediate rule change required.",
                      previousPolicyEvidence: [],
                      updatedPolicyEvidence: [],
                      affectedDocumentEvidence: [],
                      confidence: 0.6,
                      severity: "low",
                      reviewStatus: "proposed",
                      reviewedBy: null,
                      reviewedAt: null,
                      createdAt: "2026-12-15T00:00:02.000Z",
                      updatedAt: "2026-12-15T00:00:02.000Z",
                      decisions: [],
                    },
                  ],
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      return baseFetch(input, init);
    });

    try {
      render(<App />);
      fireEvent.click(await screen.findByRole("button", { name: /Policy Changes/i }));

      expect(await screen.findByText(/does not modify source documents/i)).toBeInTheDocument();
      expect(await screen.findByText(/2 claims grouped/i)).toBeInTheDocument();
      expect(screen.getByText(/Step 2 states 7 calendar days/i)).toBeInTheDocument();
      expect(screen.getByText(/Escalation table states 7 calendar days/i)).toBeInTheDocument();

      // Unaffected group stays collapsed until toggled open
      expect(
        screen.getByText(/Related \/ Unaffected Context \(1 claims across 1 document group\)/i),
      ).toBeInTheDocument();
      expect(screen.queryByText(/Agents verify order reference/i)).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: /Show unaffected/i }));
      expect(await screen.findByText(/Agents verify order reference/i)).toBeInTheDocument();
    } finally {
      globalThis.fetch = baseFetch;
    }
  });

  it("separates active operational contradictions from prior-generation historical contradictions and preserves Google Drive OAuth params alongside GitHub panel", async () => {
    mockBaseFetch([]);
    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

      if (url.endsWith("/api/changes")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: [
                {
                  id: "analysis-gen9",
                  logicalDocumentId: "logical-pol",
                  previousDocumentId: "doc-pol-v1",
                  newDocumentId: "doc-pol-v2",
                  previousDocumentFilename: "Refund Policy.docx",
                  newDocumentFilename: "Refund Policy.docx",
                  previousVersionNumber: 1,
                  newVersionNumber: 2,
                  previousExtractionRunId: "run-1",
                  newExtractionRunId: "run-2",
                  analysisGeneration: 9,
                  executionStatus: "succeeded",
                  aiMode: "live",
                  modelName: "gemini-3.5-flash-lite",
                  changesDetectedCount: 1,
                  unchangedCount: 9,
                  contradictionsCount: 1,
                  supersessionsCount: 1,
                  findingsCount: 0,
                  errorCode: null,
                  errorCategory: null,
                  errorMessage: null,
                  startedAt: "2026-12-15T00:00:00.000Z",
                  completedAt: "2026-12-15T00:00:02.000Z",
                  createdAt: "2026-12-15T00:00:00.000Z",
                  updatedAt: "2026-12-15T00:00:02.000Z",
                  changes: [],
                  findings: [],
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }

      if (url.includes("/api/knowledge/relationships")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: [
                {
                  id: "contra-active-1",
                  organizationId: "org-test",
                  relationType: "contradicts_claim",
                  status: "proposed",
                  confidence: 0.92,
                  rationale: "Internal conflict in Refund Policy.docx.",
                  sourceEntity: null,
                  targetEntity: null,
                  sourceClaimId: "c-win",
                  sourceClaimStatement: "Customers may request a refund within 7 calendar days.",
                  targetClaimId: "c-elig",
                  targetClaimStatement: "Refunds allowed within 14 calendar days.",
                  sourceDocumentId: "doc-pol-v2",
                  sourceDocumentFilename: "Refund Policy.docx",
                  targetDocumentId: "doc-pol-v2",
                  targetDocumentFilename: "Refund Policy.docx",
                  evidenceId: null,
                  targetEvidenceQuote: null,
                  provenance: {
                    documentId: "doc-pol-v2",
                    documentVersionNumber: 2,
                    sectionId: null,
                    pageNo: 1,
                    verbatimQuote: null,
                    charStart: null,
                    charEnd: null,
                  },
                  validFrom: null,
                  validUntil: null,
                  observedAt: "2026-12-14T00:00:00.000Z",
                  reviewedBy: null,
                  reviewedAt: null,
                  createdAt: "2026-12-14T00:00:00.000Z",
                  changeAnalysisId: "analysis-gen7",
                  analysisGeneration: 7,
                  sourceSection: "Refund Window",
                  targetSection: "Eligibility",
                  isHistoricalContext: false,
                },
                {
                  id: "contra-historical-gen8",
                  organizationId: "org-test",
                  relationType: "contradicts_claim",
                  status: "proposed",
                  confidence: 0.92,
                  rationale: "Demo walkthrough 14-day example vs 7-day policy.",
                  sourceEntity: null,
                  targetEntity: null,
                  sourceClaimId: "c-demo",
                  sourceClaimStatement: "User uploads refund-policy-v2.pdf effective 2027-01-01.",
                  targetClaimId: "c-win",
                  targetClaimStatement: "Customers may request a refund within 7 calendar days.",
                  sourceDocumentId: "doc-arch",
                  sourceDocumentFilename: "system-architecture.md",
                  targetDocumentId: "doc-pol-v2",
                  targetDocumentFilename: "Refund Policy.docx",
                  evidenceId: null,
                  targetEvidenceQuote: null,
                  provenance: {
                    documentId: "doc-arch",
                    documentVersionNumber: 1,
                    sectionId: null,
                    pageNo: 1,
                    verbatimQuote: null,
                    charStart: null,
                    charEnd: null,
                  },
                  validFrom: null,
                  validUntil: null,
                  observedAt: "2026-12-15T09:00:00.000Z",
                  reviewedBy: null,
                  reviewedAt: null,
                  createdAt: "2026-12-15T09:00:00.000Z",
                  changeAnalysisId: "analysis-gen8",
                  analysisGeneration: 8,
                  sourceSection: "2. End-to-End Flow: Refund Policy Demo",
                  targetSection: "Refund Window",
                  isHistoricalContext: true,
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }

      if (url.endsWith("/api/integrations/github/status")) {
        // Verify GitHub panel tolerates minimal/missing connections payloads safely
        return Promise.resolve(
          new Response(JSON.stringify({ items: [], total: 0 }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }

      return baseFetch(input, init);
    });

    try {
      // Simulate Google Drive OAuth callback query redirect while GitHubIntegrationPanel mounts
      window.history.replaceState(
        {},
        "",
        "/?tab=integrations&oauth=connected&connectionId=conn-drive-e2e",
      );
      render(<App />);
      expect(
        await screen.findByText("Google Drive account connected cleanly via OAuth."),
      ).toBeInTheDocument();

      fireEvent.click(await screen.findByRole("button", { name: /Policy Changes/i }));

      expect(await screen.findByText("Detected Contradictions (1)")).toBeInTheDocument();
      expect(screen.getByText(/Refund Policy\.docx · Refund Window/i)).toBeInTheDocument();
      expect(screen.getByText(/Detected since Gen #7/i)).toBeInTheDocument();

      // Historical demo Gen #8 proposal is preserved (proposed) inside collapsed section
      expect(
        screen.getByText(/Historical \/ Non-Operational & Dismissed Contradictions \(1\)/i),
      ).toBeInTheDocument();
      expect(
        screen.queryByText(/User uploads refund-policy-v2\.pdf effective 2027-01-01\./i),
      ).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: /Show historical contradictions/i }));
      expect(
        await screen.findByText(/User uploads refund-policy-v2\.pdf effective 2027-01-01\./i),
      ).toBeInTheDocument();
      expect(screen.getByText(/Historical · Gen #8/i)).toBeInTheDocument();
      expect(screen.getByText(/Non-operational \/ historical context/i)).toBeInTheDocument();
    } finally {
      window.history.replaceState({}, "", "/");
      globalThis.fetch = baseFetch;
    }
  });
});
