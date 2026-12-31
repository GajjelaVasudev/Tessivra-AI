import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import type { AuthContext } from "../middleware/auth.js";
import {
  DashboardService,
  isActionableFinding,
  type DashboardSummaryDto,
} from "../services/dashboard-service.js";

describe("GET /api/dashboard/summary & DashboardService", () => {
  it("excludes rejected and related_unaffected findings from actionable counts", () => {
    expect(
      isActionableFinding({ impactClassification: "confirmed_outdated", reviewStatus: "proposed" }),
    ).toBe(true);
    expect(
      isActionableFinding({
        impactClassification: "potentially_affected",
        reviewStatus: "approved",
      }),
    ).toBe(true);
    expect(
      isActionableFinding({
        impactClassification: "confirmed_outdated",
        reviewStatus: "rejected",
      }),
    ).toBe(false);
    expect(
      isActionableFinding({
        impactClassification: "potentially_affected",
        reviewStatus: "rejected",
      }),
    ).toBe(false);
    expect(
      isActionableFinding({
        impactClassification: "related_unaffected",
        reviewStatus: "proposed",
      }),
    ).toBe(false);
  });

  it("rejects unauthenticated requests with 401", async () => {
    const mockSummary: DashboardSummaryDto = {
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
    };
    const getSummary = vi.fn().mockResolvedValue(mockSummary);
    const dashboardService = { getSummary } as unknown as DashboardService;

    const app = createApp({
      env: { CORS_ORIGIN: "http://localhost:5173" },
      checkDatabase: () =>
        Promise.resolve({
          connected: true,
          latencyMs: 1,
          pgvector: { installed: true, version: "0.8.7" },
        }),
      authResolver: () => Promise.resolve(null),
      dashboardService,
    });

    const res = await request(app).get("/api/dashboard/summary");
    expect(res.status).toBe(401);
    expect(getSummary).not.toHaveBeenCalled();
  });

  it("passes authenticated org and role strictly into DashboardService.getSummary", async () => {
    const authCtx: AuthContext = {
      userId: "user-1",
      userEmail: "elena@acmeretail.test",
      userName: "Elena R.",
      organizationId: "org-acme",
      organizationName: "Acme Retail",
      organizationSlug: "acme-retail",
      role: "member",
      reviewerIdentity: "Elena R. <elena@acmeretail.test>",
    };
    const getSummary = vi.fn().mockResolvedValue({
      permissions: {
        documentRead: true,
        claimRead: true,
        changeRead: true,
        proposalRead: true,
        knowledgeRead: true,
      },
      metrics: {
        indexedDocumentsCount: 6,
        verifiedClaimsCount: 2,
        potentialImpactsCount: 3,
        findingsToReviewCount: 2,
        awaitingProposalsCount: 1,
        openPolicyChangesCount: 1,
      },
      proposalsSummary: { awaitingReview: 1, approved: 0, rejected: 0, total: 1 },
      activeAnalysis: null,
      needsAttention: [],
      notifications: [],
      activityFeed: [],
    });

    const app = createApp({
      env: { CORS_ORIGIN: "http://localhost:5173" },
      checkDatabase: () =>
        Promise.resolve({
          connected: true,
          latencyMs: 1,
          pgvector: { installed: true, version: "0.8.7" },
        }),
      authResolver: () => Promise.resolve(authCtx),
      dashboardService: { getSummary } as unknown as DashboardService,
    });

    const res = await request(app).get("/api/dashboard/summary?organizationId=other-org");
    expect(res.status).toBe(200);
    expect(getSummary).toHaveBeenCalledWith({
      organizationId: "org-acme",
      role: "member",
    });
    expect((res.body as DashboardSummaryDto).metrics.potentialImpactsCount).toBe(3);
  });

  it("returns null metrics and empty arrays when role lacks read permissions", async () => {
    const querySpy = vi.fn();
    const service = new DashboardService({ select: querySpy } as never);
    const result = await service.getSummary({
      organizationId: "org-acme",
      role: "unknown_restricted_role",
    });

    expect(result.permissions).toEqual({
      documentRead: false,
      claimRead: false,
      changeRead: false,
      proposalRead: false,
      knowledgeRead: false,
    });
    expect(result.metrics).toEqual({
      indexedDocumentsCount: null,
      verifiedClaimsCount: null,
      potentialImpactsCount: null,
      findingsToReviewCount: null,
      awaitingProposalsCount: null,
      openPolicyChangesCount: null,
    });
    expect(result.proposalsSummary).toBeNull();
    expect(result.activeAnalysis).toBeNull();
    expect(result.needsAttention).toEqual([]);
    expect(result.notifications).toEqual([]);
    expect(result.activityFeed).toEqual([]);
    expect(querySpy).not.toHaveBeenCalled();
  });
});
