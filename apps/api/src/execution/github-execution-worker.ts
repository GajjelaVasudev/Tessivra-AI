import { GitHubApiError } from "../integrations/github/app-auth.js";
import { sha256Hex } from "../remediation/hash.js";
import {
  buildDraftPullRequestBody,
  buildExecutionBranchName,
  buildExecutionCommitMessage,
} from "./execution-policy.js";
import type { DrizzleExecutionRepository } from "./execution-repository.js";
import type { ExecutionJobPayload } from "./execution-types.js";
import {
  validateExecutionSnapshotIntegrity,
  validateRemoteFilePrecondition,
} from "./execution-validator.js";
import type { GitHubExecutionClient } from "./github-execution-client.js";

const WORKER_ACTOR_ID = "github-execution-worker";

export class GitHubExecutionWorker {
  private readonly repository: DrizzleExecutionRepository;
  private readonly githubClient: GitHubExecutionClient;
  private readonly runInOrgScope: <T>(organizationId: string, fn: () => Promise<T>) => Promise<T>;

  constructor(config: {
    repository: DrizzleExecutionRepository;
    githubClient: GitHubExecutionClient;
    runInOrgScope: <T>(organizationId: string, fn: () => Promise<T>) => Promise<T>;
  }) {
    this.repository = config.repository;
    this.githubClient = config.githubClient;
    this.runInOrgScope = config.runInOrgScope;
  }

  async processJob(payload: ExecutionJobPayload): Promise<void> {
    await this.runInOrgScope(payload.organizationId, async () => {
      const execution = await this.repository.getById(payload.organizationId, payload.executionId);
      if (!execution || execution.executionStatus !== "queued") {
        return; // Idempotent skip if already running, completed, failed, or cancelled
      }

      const snapshot = execution.snapshotJson;
      const integrity = validateExecutionSnapshotIntegrity({
        snapshot,
        storedSnapshotHash: execution.snapshotHash,
        expectedApprovedContentHash: execution.approvedContentHash,
        expectedOrganizationId: payload.organizationId,
      });
      if (!integrity.valid) {
        await this.repository.transitionStatus({
          organizationId: execution.organizationId,
          executionId: execution.id,
          nextStatus: "failed",
          eventType: "execution.validation_failed",
          actorType: "worker",
          actorId: WORKER_ACTOR_ID,
          eventPayload: { code: integrity.code, message: integrity.message },
          patch: {
            failureCode: integrity.code ?? "SNAPSHOT_INTEGRITY_FAILED",
            failureMessage: integrity.message ?? "Snapshot integrity check failed",
            completedAt: new Date(),
          },
        });
        return;
      }

      const branchName = execution.githubBranch ?? buildExecutionBranchName(execution.id);

      try {
        // Step 1: Ensure execution branch exists (or create it after verifying base preconditions)
        await this.repository.transitionStatus({
          organizationId: execution.organizationId,
          executionId: execution.id,
          expectedCurrentStatus: "queued",
          nextStatus: "creating_branch",
          eventType: "execution.branch_step_started",
          actorType: "worker",
          actorId: WORKER_ACTOR_ID,
          eventPayload: { branchName },
          patch: { startedAt: execution.startedAt ?? new Date() },
        });

        let branchHeadSha = await this.githubClient.branchExists({
          installationId: snapshot.githubInstallationId,
          owner: snapshot.repositoryOwner,
          repo: snapshot.repositoryName,
          branch: branchName,
        });

        if (!branchHeadSha) {
          const currentBaseSha = await this.githubClient.getBranchHeadSha({
            installationId: snapshot.githubInstallationId,
            owner: snapshot.repositoryOwner,
            repo: snapshot.repositoryName,
            branch: snapshot.targetBranch,
          });
          const baseFile = await this.githubClient.getFileContent({
            installationId: snapshot.githubInstallationId,
            owner: snapshot.repositoryOwner,
            repo: snapshot.repositoryName,
            path: snapshot.targetFilePath,
            ref: currentBaseSha,
          });
          const precondition = validateRemoteFilePrecondition({
            currentBaseSha,
            expectedBaseSha: snapshot.expectedBaseSha,
            currentFileContent: baseFile.content,
            expectedOriginalContentHash: snapshot.expectedOriginalContentHash,
          });
          if (!precondition.valid) {
            await this.repository.transitionStatus({
              organizationId: execution.organizationId,
              executionId: execution.id,
              nextStatus: "failed",
              eventType: "execution.precondition_failed",
              actorType: "worker",
              actorId: WORKER_ACTOR_ID,
              eventPayload: { code: precondition.code, message: precondition.message },
              patch: {
                failureCode: precondition.code ?? "PRECONDITION_FAILED",
                failureMessage: precondition.message ?? "Remote precondition failed",
                completedAt: new Date(),
              },
            });
            return;
          }

          const createdBranch = await this.githubClient.createBranch({
            installationId: snapshot.githubInstallationId,
            owner: snapshot.repositoryOwner,
            repo: snapshot.repositoryName,
            branch: branchName,
            fromSha: currentBaseSha,
          });
          branchHeadSha = createdBranch.sha;
        }

        await this.repository.upsertArtifact({
          organizationId: execution.organizationId,
          executionId: execution.id,
          artifactType: "branch",
          externalIdentifier: branchName,
          artifactUrl: `https://github.com/${snapshot.repositoryOwner}/${snapshot.repositoryName}/tree/${branchName}`,
          metadata: { sha: branchHeadSha },
        });

        // Step 2: Commit approved file content if not already committed on the branch
        await this.repository.transitionStatus({
          organizationId: execution.organizationId,
          executionId: execution.id,
          nextStatus: "creating_commit",
          eventType: "execution.commit_step_started",
          actorType: "worker",
          actorId: WORKER_ACTOR_ID,
          eventPayload: { branchName, targetFilePath: snapshot.targetFilePath },
          patch: { githubBranch: branchName },
        });

        const branchFile = await this.githubClient.getFileContent({
          installationId: snapshot.githubInstallationId,
          owner: snapshot.repositoryOwner,
          repo: snapshot.repositoryName,
          path: snapshot.targetFilePath,
          ref: branchName,
        });

        let commitSha = execution.githubCommitSha;
        const currentBranchContentHash = sha256Hex(branchFile.content);
        if (currentBranchContentHash !== snapshot.resultingFileContentHash) {
          if (currentBranchContentHash !== snapshot.expectedOriginalContentHash) {
            await this.repository.transitionStatus({
              organizationId: execution.organizationId,
              executionId: execution.id,
              nextStatus: "needs_review",
              eventType: "execution.branch_content_diverged",
              actorType: "worker",
              actorId: WORKER_ACTOR_ID,
              eventPayload: {
                currentBranchContentHash,
                expectedOriginalContentHash: snapshot.expectedOriginalContentHash,
                resultingFileContentHash: snapshot.resultingFileContentHash,
              },
              patch: {
                failureCode: "BRANCH_CONTENT_DIVERGED",
                failureMessage:
                  "Existing execution branch file content matches neither original nor approved resulting content.",
              },
            });
            return;
          }

          const commitResult = await this.githubClient.commitFileOnBranch({
            installationId: snapshot.githubInstallationId,
            owner: snapshot.repositoryOwner,
            repo: snapshot.repositoryName,
            branch: branchName,
            path: snapshot.targetFilePath,
            content: snapshot.approvedProposedFileContent,
            message: buildExecutionCommitMessage(snapshot.proposalId),
            existingFileSha: branchFile.sha,
          });
          commitSha = commitResult.commitSha;
          await this.repository.upsertArtifact({
            organizationId: execution.organizationId,
            executionId: execution.id,
            artifactType: "commit",
            externalIdentifier: commitSha,
            artifactUrl: commitResult.htmlUrl,
            metadata: { path: snapshot.targetFilePath, contentSha: commitResult.contentSha },
          });
        }

        // Step 3: Create draft Pull Request (or reuse existing PR for idempotency)
        await this.repository.transitionStatus({
          organizationId: execution.organizationId,
          executionId: execution.id,
          nextStatus: "creating_pull_request",
          eventType: "execution.pull_request_step_started",
          actorType: "worker",
          actorId: WORKER_ACTOR_ID,
          eventPayload: { branchName, targetBranch: snapshot.targetBranch },
          patch: {
            githubBranch: branchName,
            ...(commitSha ? { githubCommitSha: commitSha } : {}),
          },
        });

        const existingPr = await this.githubClient.findPullRequestByHead({
          installationId: snapshot.githubInstallationId,
          owner: snapshot.repositoryOwner,
          repo: snapshot.repositoryName,
          headBranch: branchName,
          baseBranch: snapshot.targetBranch,
        });

        const pr =
          existingPr ??
          (await this.githubClient.createDraftPullRequest({
            installationId: snapshot.githubInstallationId,
            owner: snapshot.repositoryOwner,
            repo: snapshot.repositoryName,
            title: `Remediation: update ${snapshot.targetFilePath} (proposal ${snapshot.proposalId.slice(0, 8)})`,
            body: buildDraftPullRequestBody({
              proposalId: snapshot.proposalId,
              proposalVersion: snapshot.proposalVersion,
              executionId: execution.id,
              approvedContentHash: snapshot.approvedContentHash,
              targetFilePath: snapshot.targetFilePath,
              rationale:
                "Approved remediation executed through Tessivra / CompanyBrain governed execution.",
              originalText: "(See approved proposal record for verbatim original section.)",
              proposedText: "(See approved proposal record and PR diff for approved replacement.)",
            }),
            headBranch: branchName,
            baseBranch: snapshot.targetBranch,
          }));

        await this.repository.upsertArtifact({
          organizationId: execution.organizationId,
          executionId: execution.id,
          artifactType: "pull_request",
          externalIdentifier: String(pr.number),
          artifactUrl: pr.url,
          metadata: { draft: pr.draft, state: pr.state, headRef: pr.headRef, baseRef: pr.baseRef },
        });

        await this.repository.transitionStatus({
          organizationId: execution.organizationId,
          executionId: execution.id,
          nextStatus: "completed",
          eventType: "execution.completed",
          actorType: "worker",
          actorId: WORKER_ACTOR_ID,
          eventPayload: {
            pullRequestNumber: pr.number,
            pullRequestUrl: pr.url,
            draft: pr.draft,
            reusedExistingPr: Boolean(existingPr),
          },
          patch: {
            githubBranch: branchName,
            ...(commitSha ? { githubCommitSha: commitSha } : {}),
            githubPullRequestNumber: pr.number,
            githubPullRequestUrl: pr.url,
            failureCode: null,
            failureMessage: null,
            completedAt: new Date(),
          },
        });
      } catch (err: unknown) {
        const isUncertain =
          err instanceof GitHubApiError && err.code === "GITHUB_OUTCOME_UNCERTAIN";
        const code = err instanceof GitHubApiError ? err.code : "EXECUTION_ERROR";
        const message = err instanceof Error ? err.message : "Unknown execution error";

        await this.repository.transitionStatus({
          organizationId: execution.organizationId,
          executionId: execution.id,
          nextStatus: isUncertain ? "needs_review" : "failed",
          eventType: isUncertain ? "execution.outcome_uncertain" : "execution.failed",
          actorType: "worker",
          actorId: WORKER_ACTOR_ID,
          eventPayload: { code, message },
          patch: {
            failureCode: code,
            failureMessage: message,
            ...(isUncertain ? {} : { completedAt: new Date() }),
          },
        });
      }
    });
  }
}
