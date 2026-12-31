import { expect, test } from "@playwright/test";

test("Remediation proposals panel supports diff inspection, validation checklist, hash-bound approve, mark applied, and conflict handling", async ({
  page,
}) => {
  const proposalHash = "a".repeat(64);
  let proposalStatus = "proposed";
  let approveAttempt = 0;

  const proposal = () => ({
    id: "prop-e2e-1",
    findingId: "find-e2e-1",
    skillId: "update_document_section_value",
    skillVersion: "1.0.0",
    targetDocumentId: "doc-sop-1",
    targetDocumentVersion: 1,
    targetSectionId: "sec-1",
    version: 1,
    previousProposalId: null,
    status: proposalStatus,
    originalText: "Support agents approve refunds within 7 calendar days of purchase.",
    originalTextHash: "b".repeat(64),
    proposedText: "Support agents approve refunds within 14 calendar days of purchase.",
    rationale: "Align Support SOP refund window with updated Refund Policy v2.",
    recommendedReview: null,
    unresolvedIssues: [],
    evidenceSnapshot: {
      findingId: "find-e2e-1",
      findingClassification: "confirmed_outdated",
      previousValue: "7 calendar days",
      newValue: "14 calendar days",
      previousPolicyQuotes: ["7 calendar days"],
      updatedPolicyQuotes: ["14 calendar days"],
      affectedDocumentQuotes: ["7 calendar days"],
      targetDocumentFilename: "Support SOP.docx",
      targetSectionHeading: "Refund Window",
      targetSectionPath: ["Refund Window"],
      referencedClaimIds: ["claim-1"],
    },
    contentHash: proposalHash,
    promptVersion: "2026-12-19.p10.v1",
    modelName: "gemini-2.5-flash",
    aiMode: "mock",
    validationStatus: "passed",
    validationIssues: [],
    validationResults: [
      {
        validator: "scope",
        status: "passed",
        message: "Target document and skill eligibility match the finding scope.",
      },
      {
        validator: "target_anchor",
        status: "passed",
        message: "originalText matches the exact target document section verbatim.",
      },
    ],
    requestedBy: "requester@acme.test",
    manuallyAppliedAt: proposalStatus === "manually_applied" ? "2026-12-19T05:00:00.000Z" : null,
    manuallyAppliedBy: proposalStatus === "manually_applied" ? "reviewer@acme.test" : null,
    manuallyAppliedNote: proposalStatus === "manually_applied" ? "Updated manually in Drive" : null,
    createdAt: "2026-12-19T04:00:00.000Z",
  });

  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();

    if (path === "/api/session/context") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          authenticated: true,
          user: { id: "rev-1", email: "reviewer@acme.test", name: "Reviewer" },
          activeOrganization: { id: "org-e2e", name: "Acme Corp", slug: "acme", role: "reviewer" },
          memberships: [
            { organizationId: "org-e2e", name: "Acme Corp", slug: "acme", role: "reviewer" },
          ],
          permissions: {
            document: ["read", "write"],
            claim: ["read", "review"],
            change: ["read", "analyze", "review"],
            knowledge: ["read", "write", "review"],
            integration: ["read"],
            skill: ["run"],
            proposal: ["read", "approve", "reject", "apply"],
          },
        }),
      });
      return;
    }

    if (path === "/api/health") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          status: "ok",
          service: "api",
          version: "0.1.0",
          timestamp: "",
          uptimeSeconds: 1,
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
          latencyMs: 1,
          pgvector: { installed: true, version: "0.8.0" },
          timestamp: "",
        }),
      });
      return;
    }

    if (
      path === "/api/documents" ||
      path === "/api/changes" ||
      path === "/api/knowledge/relationships"
    ) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          path === "/api/documents" ? { items: [] } : { items: [], analyses: [] },
        ),
      });
      return;
    }

    if (path === "/api/remediation/proposals" && method === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ items: [proposal()] }),
      });
      return;
    }

    if (path === "/api/remediation/proposals/prop-e2e-1" && method === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          proposal: proposal(),
          approvals: [],
          events: [
            {
              id: "ev-1",
              eventType: "generation_completed",
              actorIdentity: "system:remediation-worker",
              previousStatus: "generating",
              newStatus: "proposed",
              contentHash: proposalHash,
              note: "Validation status: passed",
              createdAt: "2026-12-19T04:01:00.000Z",
            },
          ],
        }),
      });
      return;
    }

    if (path === "/api/remediation/proposals/prop-e2e-1/approve" && method === "POST") {
      approveAttempt += 1;
      const body = route.request().postDataJSON() as { expectedContentHash: string };
      expect(body.expectedContentHash).toBe(proposalHash);
      if (approveAttempt === 1) {
        await route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({
            error: {
              code: "PROPOSAL_HASH_MISMATCH",
              message: "Provided expectedContentHash does not match current proposal content hash",
            },
          }),
        });
        return;
      }
      proposalStatus = "approved";
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ proposal: proposal(), approvals: [], events: [] }),
      });
      return;
    }

    if (path === "/api/remediation/proposals/prop-e2e-1/mark-applied" && method === "POST") {
      proposalStatus = "manually_applied";
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ proposal: proposal(), approvals: [], events: [] }),
      });
      return;
    }

    await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });

  await page.goto("/?tab=changes");
  await expect(page.getByText("Remediation Proposals (1)")).toBeVisible();
  await page.getByRole("button", { name: /Support SOP\.docx \(v1\)/i }).click();

  await expect(
    page.getByText("Support agents approve refunds within 7 calendar days of purchase."),
  ).toBeVisible();
  await expect(
    page.getByText("Support agents approve refunds within 14 calendar days of purchase."),
  ).toBeVisible();
  await expect(page.getByText(new RegExp(`SHA-256 content hash: ${proposalHash}`))).toBeVisible();
  await expect(page.getByText("target_anchor:")).toBeVisible();

  // First approve triggers simulated hash mismatch conflict error
  await page.getByRole("button", { name: /Approve \(Hash-Bound\)/i }).click();
  await expect(page.getByText(/does not match current proposal content hash/i)).toBeVisible();

  // Second approve succeeds cleanly
  await page.getByRole("button", { name: /Approve \(Hash-Bound\)/i }).click();
  await expect(
    page.getByText(/No external source document was automatically modified/i),
  ).toBeVisible();

  // Mark manually applied
  await page.getByRole("button", { name: /Mark Manually Applied/i }).click();
  await expect(page.getByText(/Proposal marked as manually applied/i)).toBeVisible();
});
