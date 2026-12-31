import { expect, test, type Page } from "@playwright/test";

const PROPOSAL_HASH = "a".repeat(64);
const SNAPSHOT_HASH = "c".repeat(64);

function makeProposal(overrides: Record<string, unknown> = {}) {
  return {
    id: "prop-exec-1",
    findingId: "find-exec-1",
    skillId: "update_document_section_value",
    skillVersion: "1.0.0",
    targetDocumentId: "doc-sop-1",
    targetDocumentVersion: 1,
    targetSectionId: "sec-1",
    version: 1,
    previousProposalId: null,
    status: "approved",
    originalText: "Support agents approve refunds within 7 calendar days of purchase.",
    originalTextHash: "b".repeat(64),
    proposedText: "Support agents approve refunds within 14 calendar days of purchase.",
    rationale: "Align Support SOP refund window with updated Refund Policy v2.",
    recommendedReview: null,
    unresolvedIssues: [],
    evidenceSnapshot: {
      findingId: "find-exec-1",
      findingClassification: "confirmed_outdated",
      previousValue: "7 calendar days",
      newValue: "14 calendar days",
      previousPolicyQuotes: ["7 calendar days"],
      updatedPolicyQuotes: ["14 calendar days"],
      affectedDocumentQuotes: ["7 calendar days"],
      targetDocumentFilename: "docs/support-sop.md",
      targetSectionHeading: "Refund Window",
      targetSectionPath: ["Refund Window"],
      referencedClaimIds: ["claim-1"],
    },
    contentHash: PROPOSAL_HASH,
    promptVersion: "2026-12-19.p10.v1",
    modelName: "gemini-2.5-flash",
    aiMode: "mock",
    validationStatus: "passed",
    validationIssues: [],
    validationResults: [
      {
        validator: "target_anchor",
        status: "passed",
        message: "originalText matches the exact target document section verbatim.",
      },
    ],
    requestedBy: "requester@acme.test",
    manuallyAppliedAt: null,
    manuallyAppliedBy: null,
    manuallyAppliedNote: null,
    createdAt: "2026-12-30T04:00:00.000Z",
    ...overrides,
  };
}

function makeExecution(overrides: Record<string, unknown> = {}) {
  return {
    id: "exec-e2e-1",
    organizationId: "org-e2e",
    proposalId: "prop-exec-1",
    approvalId: "appr-e2e-1",
    initiatedBy: "reviewer@acme.test",
    initiatedByUserId: "rev-1",
    executionType: "create_github_pull_request",
    executionStatus: "queued",
    idempotencyKey: "d".repeat(64),
    snapshotHash: SNAPSHOT_HASH,
    approvedContentHash: PROPOSAL_HASH,
    repositoryOwner: "acme-org",
    repositoryName: "policies",
    githubInstallationId: "12345678",
    targetBranch: "main",
    targetFilePath: "docs/support-sop.md",
    expectedBaseSha: "e".repeat(40),
    expectedOriginalContentHash: "b".repeat(64),
    proposedContentHash: "f".repeat(64),
    githubBranch: null,
    githubCommitSha: null,
    githubPullRequestNumber: null,
    githubPullRequestUrl: null,
    failureCode: null,
    failureMessage: null,
    startedAt: null,
    completedAt: null,
    createdAt: "2026-12-30T05:00:00.000Z",
    updatedAt: "2026-12-30T05:00:00.000Z",
    ...overrides,
  };
}

async function setupBaseMocks(
  page: Page,
  options: {
    role?: string;
    canExecute?: boolean;
    executionsState?: () => Record<string, unknown>[];
    onCreateExecution?: (
      body: Record<string, unknown>,
    ) => Promise<{ status: number; json: Record<string, unknown> }>;
  },
) {
  const proposal = makeProposal();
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
          activeOrganization: {
            id: "org-e2e",
            name: "Acme Corp",
            slug: "acme",
            role: options.role ?? "reviewer",
          },
          memberships: [
            {
              organizationId: "org-e2e",
              name: "Acme Corp",
              slug: "acme",
              role: options.role ?? "reviewer",
            },
          ],
          permissions: {
            document: ["read", "write"],
            claim: ["read", "review"],
            change: ["read", "analyze", "review"],
            knowledge: ["read", "write", "review"],
            integration: ["read"],
            skill: options.canExecute === false ? [] : ["run"],
            proposal: ["read", "approve", "reject", "apply"],
            execution: options.canExecute === false ? ["read"] : ["read", "run"],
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
        body: JSON.stringify({ items: [proposal] }),
      });
      return;
    }

    if (path === "/api/remediation/proposals/prop-exec-1" && method === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ proposal, approvals: [], events: [] }),
      });
      return;
    }

    if (path === "/api/executions" && method === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ items: options.executionsState ? options.executionsState() : [] }),
      });
      return;
    }

    if (path === "/api/executions" && method === "POST" && options.onCreateExecution) {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      const res = await options.onCreateExecution(body);
      await route.fulfill({
        status: res.status,
        contentType: "application/json",
        body: JSON.stringify(res.json),
      });
      return;
    }

    await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
}

test("Approved proposal executes through GitHub with confirmation, progress polling, and draft PR link", async ({
  page,
}) => {
  let pollCount = 0;
  let currentExecutions: Record<string, unknown>[] = [];

  await setupBaseMocks(page, {
    canExecute: true,
    executionsState: () => {
      if (currentExecutions.length === 0) return [];
      pollCount += 1;
      if (pollCount >= 2) {
        currentExecutions = [
          makeExecution({
            executionStatus: "completed",
            githubBranch: "companybrain/remediation/exec-e2e-1",
            githubCommitSha: "1234567890abcdef1234567890abcdef12345678",
            githubPullRequestNumber: 77,
            githubPullRequestUrl: "https://github.com/acme-org/policies/pull/77",
          }),
        ];
      }
      return currentExecutions;
    },
    onCreateExecution: async (body) => {
      expect(body).toMatchObject({
        proposalId: "prop-exec-1",
        expectedContentHash: PROPOSAL_HASH,
        repositoryOwner: "acme-org",
        repositoryName: "policies",
        targetBranch: "main",
        targetFilePath: "docs/support-sop.md",
        confirmDraftPullRequest: true,
      });
      const created = makeExecution({ executionStatus: "creating_branch" });
      currentExecutions = [created];
      return { status: 202, json: { execution: created, reused: false } };
    },
  });

  await page.goto("/?tab=changes");
  await page.getByRole("button", { name: /docs\/support-sop\.md \(v1\)/i }).click();
  await page.getByRole("button", { name: /Execute through GitHub/i }).click();

  await expect(
    page.getByText(/Confirm Governed GitHub Draft Pull Request Execution/i),
  ).toBeVisible();
  await expect(page.getByText(new RegExp(`Approved Hash: ${PROPOSAL_HASH}`))).toBeVisible();

  await page.getByPlaceholder(/Repository owner/i).fill("acme-org");
  await page.getByPlaceholder(/Repository name/i).fill("policies");
  await page.getByPlaceholder(/Target branch/i).fill("main");
  await page.getByRole("button", { name: /Confirm Draft Pull Request/i }).click();

  await expect(page.getByText(/Draft pull request execution queued/i)).toBeVisible();
  await expect(page.getByText(/acme-org\/policies/i)).toBeVisible();
  await expect(page.getByRole("link", { name: /Draft PR #77/i })).toBeVisible({ timeout: 10_000 });
});

test("Handles hash mismatch, stale approval, and duplicate execution reuse cleanly", async ({
  page,
}) => {
  let attempt = 0;
  const existing = makeExecution({
    executionStatus: "completed",
    githubPullRequestNumber: 88,
    githubPullRequestUrl: "https://github.com/acme-org/policies/pull/88",
  });

  await setupBaseMocks(page, {
    canExecute: true,
    onCreateExecution: async () => {
      attempt += 1;
      if (attempt === 1) {
        return {
          status: 409,
          json: {
            error: {
              code: "PROPOSAL_HASH_MISMATCH",
              message: "Approved content hash does not match the current proposal version.",
            },
          },
        };
      }
      if (attempt === 2) {
        return {
          status: 409,
          json: {
            error: {
              code: "PROPOSAL_STALE",
              message: "Proposal approval is stale because the target document changed.",
            },
          },
        };
      }
      return { status: 200, json: { execution: existing, reused: true } };
    },
  });

  await page.goto("/?tab=changes");
  await page.getByRole("button", { name: /docs\/support-sop\.md \(v1\)/i }).click();
  await page.getByRole("button", { name: /Execute through GitHub/i }).click();
  await page.getByPlaceholder(/Repository owner/i).fill("acme-org");
  await page.getByPlaceholder(/Repository name/i).fill("policies");

  await page.getByRole("button", { name: /Confirm Draft Pull Request/i }).click();
  await expect(page.getByText(/Approved content hash does not match/i)).toBeVisible();

  await page.getByRole("button", { name: /Confirm Draft Pull Request/i }).click();
  await expect(page.getByText(/Proposal approval is stale/i)).toBeVisible();

  await page.getByRole("button", { name: /Confirm Draft Pull Request/i }).click();
  await expect(page.getByText(/Reused existing execution/i)).toBeVisible();
});

test("Disables execution button for unauthorized users without execution.run permission", async ({
  page,
}) => {
  await setupBaseMocks(page, { role: "viewer", canExecute: false });

  await page.goto("/?tab=changes");
  await page.getByRole("button", { name: /docs\/support-sop\.md \(v1\)/i }).click();
  await expect(page.getByRole("button", { name: /Execute through GitHub/i })).toBeDisabled();
});

test("Displays failed and needs_review states with Retry and Cancel controls", async ({ page }) => {
  await setupBaseMocks(page, {
    canExecute: true,
    executionsState: () => [
      makeExecution({
        id: "exec-failed-1",
        executionStatus: "failed",
        failureCode: "BASE_BRANCH_ADVANCED",
        failureMessage: "Target branch head SHA changed.",
      }),
      makeExecution({
        id: "exec-review-1",
        executionStatus: "needs_review",
        failureCode: "GITHUB_OUTCOME_UNCERTAIN",
        failureMessage: "GitHub write request timed out; outcome requires reconciliation.",
      }),
    ],
  });

  await page.goto("/?tab=changes");
  await page.getByRole("button", { name: /docs\/support-sop\.md \(v1\)/i }).click();

  await expect(page.getByText(/\[BASE_BRANCH_ADVANCED\]/i)).toBeVisible();
  await expect(page.getByText(/\[GITHUB_OUTCOME_UNCERTAIN\]/i)).toBeVisible();
  await expect(page.getByRole("button", { name: /Retry \/ Reconcile/i })).toHaveCount(2);
  await expect(page.getByRole("button", { name: /^Cancel$/i })).toHaveCount(2);
});
