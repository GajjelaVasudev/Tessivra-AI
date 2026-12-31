import { expect, test } from "@playwright/test";

const QA_DIR =
  "C:\\Users\\vgajj\\.gemini\\antigravity\\brain\\ed76deb9-9afa-4b1f-abf8-2f48965feee6\\core-flow-qa";

test.describe("Core flow: Dashboard, Impact Analysis, Remediation (1440px & 1280px)", () => {
  test("walks dashboard -> impact review -> send to remediation -> self-approval blocked -> peer approves -> counts & history update", async ({
    page,
  }) => {
    const now = "2026-12-31T10:00:00.000Z";
    const proposalHash = "c".repeat(64);
    let currentUser: "requester" | "reviewer" = "requester";

    // Stateful server simulation matching backend contracts
    const findings: Array<{
      id: string;
      analysisId: string;
      claimChangeId: string;
      affectedDocumentId: string;
      affectedDocumentFilename: string;
      affectedClaimId: string;
      affectedClaimStatement: string;
      impactClassification: "confirmed_outdated" | "potentially_affected" | "related_unaffected";
      impactCategory: string;
      relationshipType: "direct" | "indirect" | "uncertain";
      relationshipExplanation: string;
      affectedTeams: string[];
      affectedProcesses: string[];
      reason: string;
      recommendedAction: string;
      previousPolicyEvidence: Array<{
        sectionId: string;
        sectionHeading: string;
        sectionPath: string[];
        verbatimQuote: string;
        pageNo: number;
        anchor: {
          kind: "structured_node";
          sectionPath: string[];
          itemType: string;
          doclingItemRef: null;
        };
      }>;
      updatedPolicyEvidence: Array<{
        sectionId: string;
        sectionHeading: string;
        sectionPath: string[];
        verbatimQuote: string;
        pageNo: number;
        anchor: {
          kind: "structured_node";
          sectionPath: string[];
          itemType: string;
          doclingItemRef: null;
        };
      }>;
      affectedDocumentEvidence: Array<{
        sectionId: string;
        sectionHeading: string;
        sectionPath: string[];
        verbatimQuote: string;
        pageNo: number;
        anchor: {
          kind: "structured_node";
          sectionPath: string[];
          itemType: string;
          doclingItemRef: null;
        };
      }>;
      confidence: number;
      severity: "high" | "medium" | "low";
      version: number;
      reviewStatus: "proposed" | "approved" | "rejected";
      reviewedBy: string | null;
      reviewedAt: string | null;
      createdAt: string;
      updatedAt: string;
      decisions: Array<{
        id: string;
        action: string;
        previousStatus: string;
        newStatus: string;
        decisionNote: string | null;
        reviewerIdentity: string;
        createdAt: string;
      }>;
    }> = [
      {
        id: "f-sop",
        analysisId: "analysis-1",
        claimChangeId: "chg-1",
        affectedDocumentId: "doc-sop",
        affectedDocumentFilename: "Support SOP.txt",
        affectedClaimId: "c-sop",
        affectedClaimStatement: "Approve standard refund requests within 7 days of delivery.",
        impactClassification: "confirmed_outdated",
        impactCategory: "deadline_shift",
        relationshipType: "direct",
        relationshipExplanation: "Both rules count from delivery, but the SOP still uses 7 days.",
        affectedTeams: ["Support team"],
        affectedProcesses: ["refund approval workflow"],
        reason: "Both rules count from delivery, but the SOP still uses 7 days.",
        recommendedAction: "Update Support SOP Section 3.2 to 14 days of delivery.",
        previousPolicyEvidence: [
          {
            sectionId: "sec-pol-1",
            sectionHeading: "Section 2.1",
            sectionPath: ["Section 2.1"],
            verbatimQuote: "Refunds are accepted within 7 days of delivery.",
            pageNo: 1,
            anchor: {
              kind: "structured_node",
              sectionPath: ["Section 2.1"],
              itemType: "text",
              doclingItemRef: null,
            },
          },
        ],
        updatedPolicyEvidence: [
          {
            sectionId: "sec-pol-2",
            sectionHeading: "Section 2.1",
            sectionPath: ["Section 2.1"],
            verbatimQuote: "Refunds are accepted within 14 days of delivery.",
            pageNo: 1,
            anchor: {
              kind: "structured_node",
              sectionPath: ["Section 2.1"],
              itemType: "text",
              doclingItemRef: null,
            },
          },
        ],
        affectedDocumentEvidence: [
          {
            sectionId: "sec-sop",
            sectionHeading: "Section 3.2",
            sectionPath: ["Section 3.2"],
            verbatimQuote: "Approve standard refund requests within 7 days of delivery.",
            pageNo: 1,
            anchor: {
              kind: "structured_node",
              sectionPath: ["Section 3.2"],
              itemType: "text",
              doclingItemRef: null,
            },
          },
        ],
        confidence: 0.94,
        severity: "high",
        version: 1,
        reviewStatus: "proposed",
        reviewedBy: null,
        reviewedAt: null,
        createdAt: now,
        updatedAt: now,
        decisions: [],
      },
      {
        id: "f-faq",
        analysisId: "analysis-1",
        claimChangeId: "chg-1",
        affectedDocumentId: "doc-faq",
        affectedDocumentFilename: "Customer FAQ.txt",
        affectedClaimId: "c-faq",
        affectedClaimStatement: "Items may be returned for a refund up to 7 days after receipt.",
        impactClassification: "potentially_affected",
        impactCategory: "deadline_shift",
        relationshipType: "uncertain",
        relationshipExplanation:
          "Refunds count from delivery; this FAQ counts from receipt. Confirm whether both mean the same date.",
        affectedTeams: [],
        affectedProcesses: [],
        reason:
          "Refunds count from delivery; this FAQ counts from receipt. Confirm whether both mean the same date.",
        recommendedAction: "Confirm whether receipt and delivery refer to the same event.",
        previousPolicyEvidence: [],
        updatedPolicyEvidence: [
          {
            sectionId: "sec-pol-2",
            sectionHeading: "Section 2.1",
            sectionPath: ["Section 2.1"],
            verbatimQuote: "Refunds are accepted within 14 days of delivery.",
            pageNo: 1,
            anchor: {
              kind: "structured_node",
              sectionPath: ["Section 2.1"],
              itemType: "text",
              doclingItemRef: null,
            },
          },
        ],
        affectedDocumentEvidence: [
          {
            sectionId: "sec-faq",
            sectionHeading: "Question 4",
            sectionPath: ["Question 4"],
            verbatimQuote: "Items may be returned for a refund up to 7 days after receipt.",
            pageNo: 1,
            anchor: {
              kind: "structured_node",
              sectionPath: ["Question 4"],
              itemType: "text",
              doclingItemRef: null,
            },
          },
        ],
        confidence: 0.72,
        severity: "medium",
        version: 1,
        reviewStatus: "proposed",
        reviewedBy: null,
        reviewedAt: null,
        createdAt: now,
        updatedAt: now,
        decisions: [],
      },
      {
        id: "f-wf",
        analysisId: "analysis-1",
        claimChangeId: "chg-1",
        affectedDocumentId: "doc-wf",
        affectedDocumentFilename: "Refund workflow.txt",
        affectedClaimId: "c-wf",
        affectedClaimStatement: "Automated refund holds clear after 7 days of purchase date.",
        impactClassification: "potentially_affected",
        impactCategory: "deadline_shift",
        relationshipType: "uncertain",
        relationshipExplanation: "Hold release uses purchase date rather than delivery date.",
        affectedTeams: [],
        affectedProcesses: ["refund hold release"],
        reason: "Automated refund holds clear after 7 days of purchase date.",
        recommendedAction: "Review whether hold release should track delivery date.",
        previousPolicyEvidence: [],
        updatedPolicyEvidence: [
          {
            sectionId: "sec-pol-2",
            sectionHeading: "Section 2.1",
            sectionPath: ["Section 2.1"],
            verbatimQuote: "Refunds are accepted within 14 days of delivery.",
            pageNo: 1,
            anchor: {
              kind: "structured_node",
              sectionPath: ["Section 2.1"],
              itemType: "text",
              doclingItemRef: null,
            },
          },
        ],
        affectedDocumentEvidence: [
          {
            sectionId: "sec-wf",
            sectionHeading: "Rule RF-08",
            sectionPath: ["Rule RF-08"],
            verbatimQuote: "Automated refund holds clear after 7 days of purchase date.",
            pageNo: 1,
            anchor: {
              kind: "structured_node",
              sectionPath: ["Rule RF-08"],
              itemType: "text",
              doclingItemRef: null,
            },
          },
        ],
        confidence: 0.68,
        severity: "medium",
        version: 1,
        reviewStatus: "proposed",
        reviewedBy: null,
        reviewedAt: null,
        createdAt: now,
        updatedAt: now,
        decisions: [],
      },
      {
        id: "f-warranty",
        analysisId: "analysis-1",
        claimChangeId: "chg-1",
        affectedDocumentId: "doc-war",
        affectedDocumentFilename: "Warranty terms.txt",
        affectedClaimId: "c-war",
        affectedClaimStatement:
          "Customers must report manufacturing defects within 7 days of delivery.",
        impactClassification: "related_unaffected",
        impactCategory: "scope_change",
        relationshipType: "indirect",
        relationshipExplanation:
          "Hardware defect reporting is separate from change-of-mind refunds.",
        affectedTeams: [],
        affectedProcesses: [],
        reason: "Defect reporting, not refunds.",
        recommendedAction: "No action required.",
        previousPolicyEvidence: [],
        updatedPolicyEvidence: [],
        affectedDocumentEvidence: [],
        confidence: 0.9,
        severity: "low",
        version: 1,
        reviewStatus: "proposed",
        reviewedBy: null,
        reviewedAt: null,
        createdAt: now,
        updatedAt: now,
        decisions: [],
      },
    ];

    const proposals: Array<Record<string, unknown>> = [];
    const eventsByProposal: Record<string, Array<Record<string, unknown>>> = {};

    const sessionPayload = () =>
      currentUser === "requester"
        ? {
            authenticated: true,
            user: { id: "user-elena", email: "elena@acmeretail.test", name: "Elena R." },
            activeOrganization: {
              id: "org-acme",
              name: "Acme Retail",
              slug: "acme-retail",
              role: "member",
            },
            memberships: [
              {
                organizationId: "org-acme",
                name: "Acme Retail",
                slug: "acme-retail",
                role: "member",
              },
            ],
            permissions: {
              document: ["read", "write"],
              claim: ["read"],
              change: ["read", "analyze"],
              knowledge: ["read", "write"],
              integration: ["read"],
              skill: ["run"],
              proposal: ["read"],
              execution: ["read"],
            },
          }
        : {
            authenticated: true,
            user: { id: "user-marcus", email: "marcus@acmeretail.test", name: "Marcus V." },
            activeOrganization: {
              id: "org-acme",
              name: "Acme Retail",
              slug: "acme-retail",
              role: "reviewer",
            },
            memberships: [
              {
                organizationId: "org-acme",
                name: "Acme Retail",
                slug: "acme-retail",
                role: "reviewer",
              },
            ],
            permissions: {
              document: ["read", "write"],
              claim: ["read", "review"],
              change: ["read", "analyze", "review"],
              knowledge: ["read", "write", "review"],
              integration: ["read"],
              skill: ["run"],
              proposal: ["read", "approve", "reject", "apply"],
              execution: ["read", "run"],
            },
          };

    const buildSummary = () => {
      const actionable = findings.filter(
        (f) => f.impactClassification !== "related_unaffected" && f.reviewStatus !== "rejected",
      );
      const proposed = actionable.filter((f) => f.reviewStatus === "proposed");
      const ruledOut = findings.filter(
        (f) => f.impactClassification === "related_unaffected" || f.reviewStatus === "rejected",
      );
      const awaitingProposals = proposals.filter((p) => p.status === "proposed");
      const approvedProposals = proposals.filter((p) => p.status === "approved");

      return {
        permissions: {
          documentRead: true,
          claimRead: true,
          changeRead: true,
          proposalRead: true,
          knowledgeRead: true,
        },
        metrics: {
          indexedDocumentsCount: 6,
          verifiedClaimsCount: 4,
          potentialImpactsCount: actionable.length,
          findingsToReviewCount: proposed.length,
          awaitingProposalsCount: awaitingProposals.length,
          openPolicyChangesCount: proposed.length > 0 ? 1 : 0,
        },
        proposalsSummary: {
          awaitingReview: awaitingProposals.length,
          approved: approvedProposals.length,
          rejected: 0,
          total: proposals.length,
        },
        activeAnalysis: {
          id: "analysis-1",
          analysisGeneration: 1,
          label: "GEN-001",
          executionStatus: "succeeded",
          completedAt: now,
          createdAt: now,
          previousDocumentId: "doc-pol-1",
          previousDocumentFilename: "Return Policy v4.1.txt",
          previousVersionNumber: 1,
          newDocumentId: "doc-pol-2",
          newDocumentFilename: "Return Policy v4.2.txt",
          newVersionNumber: 2,
          primaryChange: {
            id: "chg-1",
            affectedConcept: "Refund window (days)",
            previousValue: "7 days",
            newValue: "14 days",
            changeType: "modified",
            significance: "high",
            explanation: "Standard refund window expanded from 7 days to 14 days of delivery.",
          },
          potentialImpactsCount: actionable.length,
          ruledOutCount: ruledOut.length,
          findings: findings.map((f) => ({
            id: f.id,
            analysisId: f.analysisId,
            claimChangeId: f.claimChangeId,
            affectedDocumentId: f.affectedDocumentId,
            affectedDocumentFilename: f.affectedDocumentFilename,
            impactClassification: f.impactClassification,
            relationshipType: f.relationshipType,
            severity: f.severity,
            reviewStatus: f.reviewStatus,
            reason: f.reason,
            affectedQuote: f.affectedDocumentEvidence[0]?.verbatimQuote ?? null,
            sectionHeading: f.affectedDocumentEvidence[0]?.sectionHeading ?? null,
            affectedTeams: f.affectedTeams,
            affectedProcesses: f.affectedProcesses,
            createdAt: f.createdAt,
          })),
        },
        needsAttention: proposed.map((f) => ({
          id: f.id,
          analysisId: f.analysisId,
          claimChangeId: f.claimChangeId,
          affectedDocumentId: f.affectedDocumentId,
          affectedDocumentFilename: f.affectedDocumentFilename,
          impactClassification: f.impactClassification,
          relationshipType: f.relationshipType,
          severity: f.severity,
          reviewStatus: f.reviewStatus,
          reason: f.reason,
          affectedQuote: f.affectedDocumentEvidence[0]?.verbatimQuote ?? null,
          sectionHeading: f.affectedDocumentEvidence[0]?.sectionHeading ?? null,
          affectedTeams: f.affectedTeams,
          affectedProcesses: f.affectedProcesses,
          createdAt: f.createdAt,
        })),
        notifications: [
          ...proposed.map((f) => ({
            id: `finding:${f.id}`,
            kind: "impact_finding",
            entityId: f.id,
            analysisId: f.analysisId,
            title: `${f.affectedDocumentFilename} needs review`,
            detail: f.affectedDocumentEvidence[0]?.verbatimQuote ?? f.reason,
            status: f.impactClassification,
            createdAt: now,
          })),
          ...awaitingProposals.map((p) => ({
            id: `proposal:${String(p.id)}`,
            kind: "remediation_proposal",
            entityId: String(p.id),
            title: "Proposal awaits sign-off: Support SOP.txt",
            detail: "Section 3.2 · v1",
            status: "proposed",
            createdAt: now,
          })),
        ],
        activityFeed: [
          ...proposals.map((p) => ({
            id: `ev-${String(p.id)}`,
            kind: "proposal_event",
            title: "Support SOP.txt",
            subtitle:
              p.status === "approved"
                ? "Approved by Marcus V. <marcus@acmeretail.test>"
                : "Sent to remediation by Elena R. <elena@acmeretail.test>",
            badgeLabel: p.status === "approved" ? "Approved" : "Needs review",
            badgeTone: p.status === "approved" ? "emerald" : "violet",
            actor: p.status === "approved" ? "Marcus V." : "Elena R.",
            targetTab: "remediation",
            targetId: String(p.id),
            createdAt: now,
          })),
          {
            id: "act-analysis-1",
            kind: "change_detected",
            title: "Return Policy v4.2.txt",
            subtitle: "GEN-001 · 1 rule change(s) detected",
            badgeLabel: "Source of change",
            badgeTone: "violet",
            actor: null,
            targetTab: "impact",
            targetId: "analysis-1",
            analysisId: "analysis-1",
            createdAt: now,
          },
        ],
      };
    };

    const buildAnalysis = () => ({
      id: "analysis-1",
      logicalDocumentId: "logical-pol",
      previousDocumentId: "doc-pol-1",
      newDocumentId: "doc-pol-2",
      previousDocumentFilename: "Return Policy v4.1.txt",
      newDocumentFilename: "Return Policy v4.2.txt",
      previousVersionNumber: 1,
      newVersionNumber: 2,
      previousExtractionRunId: "run-1",
      newExtractionRunId: "run-2",
      analysisGeneration: 1,
      executionStatus: "succeeded",
      aiMode: "mock",
      modelName: "gemini-2.5-flash",
      changesDetectedCount: 1,
      findingsCount: findings.length,
      errorCode: null,
      errorCategory: null,
      errorMessage: null,
      startedAt: now,
      completedAt: now,
      createdAt: now,
      updatedAt: now,
      changes: [
        {
          id: "chg-1",
          analysisId: "analysis-1",
          previousDocumentId: "doc-pol-1",
          newDocumentId: "doc-pol-2",
          previousClaimId: "c-pol-1",
          newClaimId: "c-pol-2",
          changeType: "modified",
          significance: "high",
          affectedConcept: "Refund window (days)",
          changeField: "deadlineOrDuration",
          previousValue: "7 days",
          newValue: "14 days",
          direction: "increased",
          explanation: "Standard refund window expanded from 7 days to 14 days of delivery.",
          previousEvidence: [],
          newEvidence: findings[0]?.updatedPolicyEvidence ?? [],
          confidence: 0.96,
          createdAt: now,
        },
      ],
      findings,
    });

    await page.route("**/api/**", async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      const method = route.request().method();

      if (path === "/api/session/context") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(sessionPayload()),
        });
        return;
      }
      if (path === "/api/health") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            status: "ok",
            service: "tessivra-api",
            version: "0.1.0",
            timestamp: now,
            uptimeSeconds: 120,
          }),
        });
        return;
      }
      if (path === "/api/health/db") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            status: "ok",
            database: "connected",
            latencyMs: 2,
            pgvector: { installed: true, version: "0.8.7" },
            timestamp: now,
          }),
        });
        return;
      }
      if (path === "/api/dashboard/summary") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(buildSummary()),
        });
        return;
      }
      if (path === "/api/changes" && method === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ items: [buildAnalysis()] }),
        });
        return;
      }
      if (path === "/api/changes/analysis-1" && method === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ analysis: buildAnalysis() }),
        });
        return;
      }
      if (
        path.startsWith("/api/impact-findings/") &&
        path.endsWith("/reject") &&
        method === "POST"
      ) {
        const findingId = path.split("/")[3];
        const target = findings.find((f) => f.id === findingId);
        if (target) {
          target.reviewStatus = "rejected";
          target.reviewedBy = "Marcus V. <marcus@acmeretail.test>";
          target.reviewedAt = now;
        }
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ finding: target }),
        });
        return;
      }
      if (path === "/api/knowledge/search") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            items: [
              {
                claim: {
                  id: "c-sop",
                  documentId: "doc-sop",
                  documentFilename: "Support SOP.txt",
                  category: "deadline",
                  claimStatement: "Approve standard refund requests within 7 days of delivery.",
                  subject: "Support SOP",
                  predicate: "refund window",
                  objectValue: "7 days",
                  conditions: [],
                  reviewStatus: "approved",
                },
                temporalStatus: "current",
                score: 0.92,
                ftsScore: 0.9,
                vectorScore: 0.94,
                entities: [],
              },
            ],
            total: 1,
          }),
        });
        return;
      }
      if (path === "/api/remediation/proposals" && method === "POST") {
        const created = {
          id: "prop-1",
          findingId: "f-sop",
          skillId: "update_document_section_value",
          skillVersion: "1.0.0",
          targetDocumentId: "doc-sop",
          targetDocumentVersion: 1,
          targetSectionId: "sec-sop",
          version: 1,
          previousProposalId: null,
          status: "proposed",
          originalText: "Approve standard refund requests within 7 days of delivery.",
          originalTextHash: "d".repeat(64),
          proposedText: "Approve standard refund requests within 14 days of delivery.",
          rationale: "Align Support SOP Section 3.2 with Return Policy v4.2.",
          recommendedReview: null,
          unresolvedIssues: [],
          evidenceSnapshot: {
            findingId: "f-sop",
            findingClassification: "confirmed_outdated",
            previousValue: "7 days",
            newValue: "14 days",
            previousPolicyQuotes: ["Refunds are accepted within 7 days of delivery."],
            updatedPolicyQuotes: ["Refunds are accepted within 14 days of delivery."],
            affectedDocumentQuotes: ["Approve standard refund requests within 7 days of delivery."],
            targetDocumentFilename: "Support SOP.txt",
            targetSectionHeading: "Section 3.2",
            targetSectionPath: ["Section 3.2"],
            referencedClaimIds: ["c-sop"],
          },
          contentHash: proposalHash,
          promptVersion: "2026-12-19.p10.v1",
          modelName: "gemini-2.5-flash",
          aiMode: "mock",
          validationStatus: "passed",
          validationIssues: [],
          validationResults: [
            {
              validator: "target_anchor",
              status: "passed",
              message: "Matches source value verbatim.",
            },
            {
              validator: "value_consistency",
              status: "passed",
              message: "Same date reference: delivery.",
            },
          ],
          requestedBy: "Elena R. <elena@acmeretail.test>",
          requestedByUserId: "user-elena",
          manuallyAppliedAt: null,
          manuallyAppliedBy: null,
          manuallyAppliedNote: null,
          createdAt: now,
        };
        proposals.length = 0;
        proposals.push(created);
        eventsByProposal["prop-1"] = [
          {
            id: "ev-created",
            eventType: "created",
            actorIdentity: "Elena R. <elena@acmeretail.test>",
            previousStatus: null,
            newStatus: "proposed",
            contentHash: proposalHash,
            note: "Sent to remediation from Impact Analysis.",
            createdAt: now,
          },
        ];
        await route.fulfill({
          status: 202,
          contentType: "application/json",
          body: JSON.stringify({ proposal: created }),
        });
        return;
      }
      if (path === "/api/remediation/proposals" && method === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ items: proposals }),
        });
        return;
      }
      if (path === "/api/remediation/proposals/prop-1" && method === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            proposal: proposals[0],
            approvals: [],
            events: eventsByProposal["prop-1"] ?? [],
          }),
        });
        return;
      }
      if (path === "/api/remediation/proposals/prop-1/approve" && method === "POST") {
        const p = proposals[0];
        if (p) p.status = "approved";
        eventsByProposal["prop-1"]?.unshift({
          id: "ev-approved",
          eventType: "approved",
          actorIdentity: "Marcus V. <marcus@acmeretail.test>",
          previousStatus: "proposed",
          newStatus: "approved",
          contentHash: proposalHash,
          note: "Verified against Return Policy v4.2.",
          createdAt: now,
        });
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            proposal: p,
            approvals: [
              {
                id: "app-1",
                approvedContentHash: proposalHash,
                decision: "approved",
                decisionNote: "Verified against Return Policy v4.2.",
                reviewerIdentity: "Marcus V. <marcus@acmeretail.test>",
                selfApprovalException: false,
                createdAt: now,
              },
            ],
            events: eventsByProposal["prop-1"] ?? [],
          }),
        });
        return;
      }
      if (path === "/api/executions") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ items: [] }),
        });
        return;
      }

      await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    });

    // 1. Dashboard at 1440px
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
    await expect(page.getByText("Sample data")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Settings/i })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Claims Review" })).toBeVisible();
    await expect(page.getByRole("button", { name: "System Health" })).toBeVisible();
    await expect(page.getByText("Return Policy v4.2.txt").first()).toBeVisible();
    await expect(page.getByText("3 potential impacts · 1 ruled out")).toBeVisible();

    // Open notifications popover (no read/unread toggles)
    await page.getByRole("button", { name: "Items awaiting review" }).click();
    await expect(page.getByText("Awaiting review")).toBeVisible();
    await page.getByRole("button", { name: "Close notifications" }).click();

    await page.screenshot({ path: `${QA_DIR}\\dashboard-1440.png`, fullPage: true });

    // Search modal labeled honestly for /api/knowledge/search
    await page.getByRole("button", { name: "Search indexed claims and knowledge" }).click();
    await expect(page.getByText(/\/api\/knowledge\/search/i)).toBeVisible();
    await page.keyboard.press("Escape");

    // 2. Open Impact Analysis
    await page.getByRole("button", { name: /Review impact/i }).click();
    await expect(page.getByText("Refund window (days): 7 days → 14 days")).toBeVisible();
    await expect(page.getByText("Support SOP.txt").first()).toBeVisible();
    await expect(page.getByText("Depends on this")).toBeVisible();
    await page.screenshot({ path: `${QA_DIR}\\impact-sop-1440.png`, fullPage: true });

    // Check uncertain Customer FAQ state (delivery vs receipt)
    await page.getByRole("button", { name: /Customer FAQ\.txt/i }).click();
    await expect(page.getByText("Uncertain match")).toBeVisible();
    await expect(page.getByRole("button", { name: "Confirm conflict" })).toBeVisible();
    await page.screenshot({ path: `${QA_DIR}\\impact-faq-uncertain-1440.png`, fullPage: true });

    // Go back to Support SOP and Send to Remediation (as requester Elena)
    await page.getByRole("button", { name: /Support SOP\.txt/i }).click();
    await page.getByRole("button", { name: "Send to Remediation" }).click();

    // 3. Remediation awaiting review — self-approval MUST be blocked for requester Elena
    await expect(page.getByRole("heading", { name: "Remediation" })).toBeVisible();
    await expect(page.getByText("Awaiting review (1)")).toBeVisible();
    await expect(
      page.getByText(/You requested this proposal\. A different reviewer must approve it/i),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
    await page.screenshot({ path: `${QA_DIR}\\remediation-awaiting-1440.png`, fullPage: true });

    // 4. Switch to second user (Marcus V. — reviewer) and approve
    currentUser = "reviewer";
    await page.goto("/?tab=remediation");
    await expect(page.getByRole("heading", { name: "Remediation" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeEnabled();

    // Verify Inline / Side by side toggle
    await page.getByRole("button", { name: "Side by side" }).click();
    await expect(page.getByText("Current", { exact: true })).toBeVisible();
    await expect(page.getByText("Proposed", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Inline" }).click();

    await page
      .getByPlaceholder(/Optional decision note/i)
      .fill("Verified against Return Policy v4.2.");
    await page.getByRole("button", { name: "Approve", exact: true }).click();

    await expect(page.getByText("Approved (1)")).toBeVisible();
    await expect(
      page.getByText("Approval recorded. The source document has not been edited."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /Execute through GitHub/i })).toBeEnabled();
    await page.screenshot({ path: `${QA_DIR}\\remediation-approved-1440.png`, fullPage: true });

    // 5. Reject a finding (Refund workflow) and confirm dashboard counts drop 3 -> 2
    await page.goto("/?tab=impact");
    await page.getByRole("button", { name: /Refund workflow\.txt/i }).click();
    await page.getByRole("button", { name: "Mark as not affected" }).click();
    await expect(page.getByText("2 potential impacts")).toBeVisible();

    // 6. Verify 1280px width on Dashboard has zero horizontal overflow
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole("button", { name: "Dashboard", exact: true }).click();
    await expect(page.getByText("2 potential impacts · 2 ruled out")).toBeVisible();
    const overflow1280 = await page.evaluate(
      () =>
        globalThis.document.documentElement.scrollWidth >
        globalThis.document.documentElement.clientWidth,
    );
    expect(overflow1280).toBe(false);
    await page.screenshot({ path: `${QA_DIR}\\dashboard-1280.png`, fullPage: true });
  });
});
