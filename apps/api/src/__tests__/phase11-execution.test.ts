import { describe, expect, it, vi } from "vitest";
import type { ExecutionSnapshot, RemediationExecutionRow } from "../db/execution-schema.js";
import {
  applyApprovedSectionReplacement,
  buildExecutionBranchName,
  buildExecutionIdempotencyKey,
  computeExecutionSnapshotHash,
  normalizeAndValidateTargetFilePath,
} from "../execution/execution-policy.js";
import type { DrizzleExecutionRepository } from "../execution/execution-repository.js";
import { CreateExecutionBodySchema } from "../execution/execution-schemas.js";
import {
  EXECUTION_POLICY_VERSION,
  canTransitionExecutionStatus,
  isTerminalExecutionStatus,
} from "../execution/execution-types.js";
import {
  validateExecutionSnapshotIntegrity,
  validateRemoteFilePrecondition,
} from "../execution/execution-validator.js";
import {
  HttpGitHubExecutionClient,
  type GitHubExecutionClient,
} from "../execution/github-execution-client.js";
import { GitHubExecutionWorker } from "../execution/github-execution-worker.js";
import { GitHubApiError } from "../integrations/github/app-auth.js";
import { sha256Hex } from "../remediation/hash.js";

function makeSnapshot(overrides: Partial<ExecutionSnapshot> = {}): ExecutionSnapshot {
  const originalContent = "# Refund Policy\n\nRefunds are allowed within 7 calendar days.\n";
  const updatedContent = "# Refund Policy\n\nRefunds are allowed within 14 calendar days.\n";
  return {
    executionId: "11111111-1111-4111-8111-111111111111",
    organizationId: "org-alpha",
    initiatedByUserId: "user-admin",
    proposalId: "22222222-2222-4222-8222-222222222222",
    proposalVersion: 1,
    approvalId: "33333333-3333-4333-8333-333333333333",
    approvedContentHash: sha256Hex("approved-proposal-payload"),
    skillId: "update_document_section_value",
    skillVersion: "1.0.0",
    repositoryOwner: "acme-org",
    repositoryName: "policies",
    githubInstallationId: "12345678",
    targetBranch: "main",
    targetFilePath: "docs/refund-policy.md",
    expectedBaseSha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    expectedOriginalContentHash: sha256Hex(originalContent),
    approvedProposedFileContent: updatedContent,
    resultingFileContentHash: sha256Hex(updatedContent),
    executionPolicyVersion: EXECUTION_POLICY_VERSION,
    createdAt: "2026-12-30T08:00:00.000Z",
    ...overrides,
  };
}

describe("Phase 11 execution policy", () => {
  it("accepts allowed text and markdown paths and normalizes slashes", () => {
    expect(normalizeAndValidateTargetFilePath("/docs/policies/refund.md")).toEqual({
      valid: true,
      normalized: "docs/policies/refund.md",
    });
    expect(normalizeAndValidateTargetFilePath("SOP\\support.markdown").valid).toBe(true);
    expect(normalizeAndValidateTargetFilePath("faq.txt").valid).toBe(true);
  });

  it("rejects traversal, workflow, git internal, and binary paths", () => {
    expect(normalizeAndValidateTargetFilePath("../secrets.md").valid).toBe(false);
    expect(normalizeAndValidateTargetFilePath("docs/../../etc/passwd.txt").valid).toBe(false);
    expect(normalizeAndValidateTargetFilePath("docs/file\0.md").valid).toBe(false);
    expect(normalizeAndValidateTargetFilePath(".github/workflows/ci.yml").valid).toBe(false);
    expect(normalizeAndValidateTargetFilePath(".git/config.txt").valid).toBe(false);
    expect(normalizeAndValidateTargetFilePath("policy.pdf").valid).toBe(false);
    expect(normalizeAndValidateTargetFilePath("logo.png").valid).toBe(false);
  });

  it("builds deterministic branch names and org-scoped idempotency keys", () => {
    expect(buildExecutionBranchName("exec-123")).toBe("companybrain/remediation/exec-123");
    const base = {
      organizationId: "org-1",
      proposalId: "prop-1",
      proposalVersion: 2,
      approvedContentHash: "a".repeat(64),
      repositoryOwner: "Acme",
      repositoryName: "Policies",
      targetBranch: "main",
    };
    const key1 = buildExecutionIdempotencyKey(base);
    const key2 = buildExecutionIdempotencyKey({
      ...base,
      repositoryOwner: "acme",
      repositoryName: "policies",
    });
    const keyOtherOrg = buildExecutionIdempotencyKey({ ...base, organizationId: "org-2" });
    expect(key1).toBe(key2);
    expect(key1).not.toBe(keyOtherOrg);
  });

  it("applies only single unambiguous verbatim replacements", () => {
    const ok = applyApprovedSectionReplacement({
      fullFileContent: "Rule: 7 calendar days.\n",
      originalText: "7 calendar days",
      proposedText: "14 calendar days",
    });
    expect(ok).toEqual({ ok: true, updatedContent: "Rule: 14 calendar days.\n" });

    const missing = applyApprovedSectionReplacement({
      fullFileContent: "Rule: 30 calendar days.\n",
      originalText: "7 calendar days",
      proposedText: "14 calendar days",
    });
    expect(missing.ok).toBe(false);

    const ambiguous = applyApprovedSectionReplacement({
      fullFileContent: "7 calendar days here and 7 calendar days there.",
      originalText: "7 calendar days",
      proposedText: "14 calendar days",
    });
    expect(ambiguous.ok).toBe(false);
  });
});

describe("Phase 11 execution validator & state machine", () => {
  it("validates snapshot integrity and detects tampering or org mismatch", () => {
    const snapshot = makeSnapshot();
    const hash = computeExecutionSnapshotHash(snapshot);

    expect(
      validateExecutionSnapshotIntegrity({
        snapshot,
        storedSnapshotHash: hash,
        expectedApprovedContentHash: snapshot.approvedContentHash,
        expectedOrganizationId: "org-alpha",
      }).valid,
    ).toBe(true);

    expect(
      validateExecutionSnapshotIntegrity({
        snapshot,
        storedSnapshotHash: hash,
        expectedApprovedContentHash: snapshot.approvedContentHash,
        expectedOrganizationId: "org-beta",
      }).code,
    ).toBe("ORGANIZATION_MISMATCH");

    expect(
      validateExecutionSnapshotIntegrity({
        snapshot: { ...snapshot, targetFilePath: "docs/other.md" },
        storedSnapshotHash: hash,
        expectedApprovedContentHash: snapshot.approvedContentHash,
        expectedOrganizationId: "org-alpha",
      }).code,
    ).toBe("SNAPSHOT_INTEGRITY_FAILED");
  });

  it("validates remote base SHA and file content hash preconditions", () => {
    const content = "Refund window is 7 days.";
    expect(
      validateRemoteFilePrecondition({
        currentBaseSha: "abc",
        expectedBaseSha: "abc",
        currentFileContent: content,
        expectedOriginalContentHash: sha256Hex(content),
      }).valid,
    ).toBe(true);

    expect(
      validateRemoteFilePrecondition({
        currentBaseSha: "def",
        expectedBaseSha: "abc",
        currentFileContent: content,
        expectedOriginalContentHash: sha256Hex(content),
      }).code,
    ).toBe("BASE_BRANCH_ADVANCED");

    expect(
      validateRemoteFilePrecondition({
        currentBaseSha: "abc",
        expectedBaseSha: "abc",
        currentFileContent: "Changed content",
        expectedOriginalContentHash: sha256Hex(content),
      }).code,
    ).toBe("TARGET_FILE_CHANGED");
  });

  it("enforces allowed state transitions and terminal states", () => {
    expect(canTransitionExecutionStatus("queued", "creating_branch")).toBe(true);
    expect(canTransitionExecutionStatus("queued", "completed")).toBe(false);
    expect(canTransitionExecutionStatus("completed", "queued")).toBe(false);
    expect(canTransitionExecutionStatus("needs_review", "queued")).toBe(true);
    expect(isTerminalExecutionStatus("completed")).toBe(true);
    expect(isTerminalExecutionStatus("cancelled")).toBe(true);
    expect(isTerminalExecutionStatus("failed")).toBe(false);
  });

  it("requires explicit confirmDraftPullRequest: true in request schema", () => {
    const valid = CreateExecutionBodySchema.safeParse({
      proposalId: "22222222-2222-4222-8222-222222222222",
      expectedContentHash: "a".repeat(64),
      repositoryOwner: "acme",
      repositoryName: "policies",
      targetBranch: "main",
      targetFilePath: "docs/refund.md",
      confirmDraftPullRequest: true,
    });
    expect(valid.success).toBe(true);

    const missingConfirm = CreateExecutionBodySchema.safeParse({
      proposalId: "22222222-2222-4222-8222-222222222222",
      expectedContentHash: "a".repeat(64),
      repositoryOwner: "acme",
      repositoryName: "policies",
      targetBranch: "main",
      targetFilePath: "docs/refund.md",
      confirmDraftPullRequest: false,
    });
    expect(missingConfirm.success).toBe(false);
  });
});

describe("Phase 11 HttpGitHubExecutionClient", () => {
  const mockAuth = {
    getInstallationAccessToken: vi.fn().mockResolvedValue({
      token: "ghs_ephemeral_test_token",
      expiresAt: new Date(Date.now() + 3_600_000),
      permissions: { contents: "write", pull_requests: "write" },
    }),
  };

  it("always sends draft: true when creating a pull request", async () => {
    const fetchFn = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          number: 42,
          html_url: "https://github.com/acme/policies/pull/42",
          draft: true,
          state: "open",
          head: { ref: "companybrain/remediation/1" },
          base: { ref: "main" },
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      ),
    );
    const client = new HttpGitHubExecutionClient({ auth: mockAuth, fetchFn });
    const pr = await client.createDraftPullRequest({
      installationId: "12345678",
      owner: "acme",
      repo: "policies",
      title: "Remediation",
      body: "Body",
      headBranch: "companybrain/remediation/1",
      baseBranch: "main",
    });

    expect(pr.number).toBe(42);
    expect(pr.draft).toBe(true);
    const init = fetchFn.mock.calls[0]?.[1] as { body: string };
    expect(JSON.parse(init.body)).toMatchObject({ draft: true });
  });

  it("returns null from branchExists on 404 and classifies 429 rate limits", async () => {
    const fetch404 = vi.fn().mockResolvedValue(new Response("{}", { status: 404 }));
    const client404 = new HttpGitHubExecutionClient({ auth: mockAuth, fetchFn: fetch404 });
    await expect(
      client404.branchExists({
        installationId: "12345678",
        owner: "acme",
        repo: "policies",
        branch: "missing",
      }),
    ).resolves.toBeNull();

    const fetch429 = vi
      .fn()
      .mockResolvedValue(new Response("{}", { status: 429, headers: { "retry-after": "60" } }));
    const client429 = new HttpGitHubExecutionClient({ auth: mockAuth, fetchFn: fetch429 });
    await expect(
      client429.getBranchHeadSha({
        installationId: "12345678",
        owner: "acme",
        repo: "policies",
        branch: "main",
      }),
    ).rejects.toMatchObject({ code: "GITHUB_RATE_LIMITED", retryable: true });
  });

  it("classifies write timeout/network failures as GITHUB_OUTCOME_UNCERTAIN", async () => {
    const fetchTimeout = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("Request timed out"), { name: "TimeoutError" }));
    const client = new HttpGitHubExecutionClient({ auth: mockAuth, fetchFn: fetchTimeout });
    await expect(
      client.createBranch({
        installationId: "12345678",
        owner: "acme",
        repo: "policies",
        branch: "companybrain/remediation/1",
        fromSha: "abc",
      }),
    ).rejects.toMatchObject({ code: "GITHUB_OUTCOME_UNCERTAIN", retryable: false });
  });
});

describe("Phase 11 GitHubExecutionWorker", () => {
  function makeExecutionRow(
    snapshot: ExecutionSnapshot,
    storedHash?: string,
  ): RemediationExecutionRow {
    return {
      id: snapshot.executionId,
      organizationId: snapshot.organizationId,
      proposalId: snapshot.proposalId,
      approvalId: snapshot.approvalId,
      initiatedBy: "admin@acme.test",
      initiatedByUserId: snapshot.initiatedByUserId,
      executionType: "create_github_pull_request",
      executionStatus: "queued",
      idempotencyKey: "f".repeat(64),
      snapshotJson: snapshot,
      snapshotHash: storedHash ?? computeExecutionSnapshotHash(snapshot),
      approvedContentHash: snapshot.approvedContentHash,
      repositoryOwner: snapshot.repositoryOwner,
      repositoryName: snapshot.repositoryName,
      githubInstallationId: snapshot.githubInstallationId,
      targetBranch: snapshot.targetBranch,
      targetFilePath: snapshot.targetFilePath,
      expectedBaseSha: snapshot.expectedBaseSha,
      expectedOriginalContentHash: snapshot.expectedOriginalContentHash,
      proposedContentHash: snapshot.resultingFileContentHash,
      githubBranch: null,
      githubCommitSha: null,
      githubPullRequestNumber: null,
      githubPullRequestUrl: null,
      failureCode: null,
      failureMessage: null,
      startedAt: null,
      completedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  }

  it("executes full branch -> commit -> draft PR flow and records artifacts", async () => {
    const snapshot = makeSnapshot();
    const row = makeExecutionRow(snapshot);
    const transitions: string[] = [];
    const artifacts: string[] = [];
    const originalContent = "# Refund Policy\n\nRefunds are allowed within 7 calendar days.\n";

    const repo = {
      getById: vi.fn().mockResolvedValue(row),
      transitionStatus: vi.fn().mockImplementation((input: { nextStatus: string }) => {
        transitions.push(input.nextStatus);
        return Promise.resolve({ ...row, executionStatus: input.nextStatus });
      }),
      upsertArtifact: vi.fn().mockImplementation((input: { artifactType: string }) => {
        artifacts.push(input.artifactType);
        return Promise.resolve();
      }),
    } as unknown as DrizzleExecutionRepository;

    const createDraftPullRequestSpy = vi.fn().mockResolvedValue({
      number: 101,
      url: "https://github.com/acme-org/policies/pull/101",
      headRef: buildExecutionBranchName(snapshot.executionId),
      baseRef: "main",
      draft: true,
      state: "open",
    });
    const githubClient: GitHubExecutionClient = {
      getRepository: vi.fn(),
      branchExists: vi.fn().mockResolvedValue(null),
      getBranchHeadSha: vi.fn().mockResolvedValue(snapshot.expectedBaseSha),
      getFileContent: vi.fn().mockResolvedValue({
        path: snapshot.targetFilePath,
        sha: "file-sha-1",
        content: originalContent,
        size: originalContent.length,
      }),
      createBranch: vi.fn().mockResolvedValue({
        ref: `refs/heads/${buildExecutionBranchName(snapshot.executionId)}`,
        sha: "branch-sha-1",
      }),
      commitFileOnBranch: vi.fn().mockResolvedValue({
        commitSha: "commit-sha-1",
        contentSha: "file-sha-2",
        htmlUrl: "https://github.com/acme-org/policies/commit/commit-sha-1",
      }),
      findPullRequestByHead: vi.fn().mockResolvedValue(null),
      createDraftPullRequest: createDraftPullRequestSpy,
      getPullRequest: vi.fn(),
    };

    const worker = new GitHubExecutionWorker({
      repository: repo,
      githubClient,
      runInOrgScope: (_orgId, fn) => fn(),
    });

    await worker.processJob({
      executionId: row.id,
      organizationId: row.organizationId,
      proposalId: row.proposalId,
      idempotencyKey: row.idempotencyKey,
    });

    expect(transitions).toEqual([
      "creating_branch",
      "creating_commit",
      "creating_pull_request",
      "completed",
    ]);
    expect(artifacts).toEqual(["branch", "commit", "pull_request"]);
    expect(createDraftPullRequestSpy).toHaveBeenCalledTimes(1);
  });

  it("blocks tampered snapshot before any GitHub write call", async () => {
    const snapshot = makeSnapshot();
    const row = makeExecutionRow(snapshot, "0".repeat(64));
    const transitions: string[] = [];

    const repo = {
      getById: vi.fn().mockResolvedValue(row),
      transitionStatus: vi.fn().mockImplementation((input: { nextStatus: string }) => {
        transitions.push(input.nextStatus);
        return Promise.resolve(row);
      }),
      upsertArtifact: vi.fn(),
    } as unknown as DrizzleExecutionRepository;

    const branchExistsSpy = vi.fn();
    const createBranchSpy = vi.fn();
    const githubClient = {
      branchExists: branchExistsSpy,
      createBranch: createBranchSpy,
      commitFileOnBranch: vi.fn(),
      createDraftPullRequest: vi.fn(),
    } as unknown as GitHubExecutionClient;

    const worker = new GitHubExecutionWorker({
      repository: repo,
      githubClient,
      runInOrgScope: (_orgId, fn) => fn(),
    });

    await worker.processJob({
      executionId: row.id,
      organizationId: row.organizationId,
      proposalId: row.proposalId,
      idempotencyKey: row.idempotencyKey,
    });

    expect(transitions).toEqual(["failed"]);
    expect(branchExistsSpy).not.toHaveBeenCalled();
    expect(createBranchSpy).not.toHaveBeenCalled();
  });

  it("transitions to needs_review on uncertain GitHub write outcome", async () => {
    const snapshot = makeSnapshot();
    const row = makeExecutionRow(snapshot);
    const transitions: string[] = [];
    const originalContent = "# Refund Policy\n\nRefunds are allowed within 7 calendar days.\n";

    const repo = {
      getById: vi.fn().mockResolvedValue(row),
      transitionStatus: vi.fn().mockImplementation((input: { nextStatus: string }) => {
        transitions.push(input.nextStatus);
        return Promise.resolve(row);
      }),
      upsertArtifact: vi.fn(),
    } as unknown as DrizzleExecutionRepository;

    const githubClient = {
      branchExists: vi.fn().mockResolvedValue(null),
      getBranchHeadSha: vi.fn().mockResolvedValue(snapshot.expectedBaseSha),
      getFileContent: vi.fn().mockResolvedValue({
        path: snapshot.targetFilePath,
        sha: "file-sha-1",
        content: originalContent,
        size: originalContent.length,
      }),
      createBranch: vi.fn().mockRejectedValue(
        new GitHubApiError({
          message: "timeout",
          status: 504,
          code: "GITHUB_OUTCOME_UNCERTAIN",
          retryable: false,
        }),
      ),
    } as unknown as GitHubExecutionClient;

    const worker = new GitHubExecutionWorker({
      repository: repo,
      githubClient,
      runInOrgScope: (_orgId, fn) => fn(),
    });

    await worker.processJob({
      executionId: row.id,
      organizationId: row.organizationId,
      proposalId: row.proposalId,
      idempotencyKey: row.idempotencyKey,
    });

    expect(transitions).toEqual(["creating_branch", "needs_review"]);
  });
});
