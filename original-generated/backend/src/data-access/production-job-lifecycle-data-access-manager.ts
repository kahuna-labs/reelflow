import { createHash } from "node:crypto";
import type {
  DurableProductionJobLifecycleEntity,
  ProductionFailureDiagnostic,
  ProductionSettings,
} from "../domain/production";
import {
  ProductionJobLifecycleStateMachine,
  ProductionJobState,
} from "../domain/production";
import type { SqliteServerProductionJobLifecycleRepository } from "../persistence/repositories";
import { SqliteTransactionScope } from "../persistence/sqlite-transaction-scope";

export class ProductionJobIdempotencyConflictError extends Error {
  constructor() {
    super("The idempotency key is bound to a different production request.");
    this.name = "ProductionJobIdempotencyConflictError";
  }
}

export class ProductionAccountInFlightLimitError extends Error {
  constructor() {
    super("The account production-job limit has been reached.");
    this.name = "ProductionAccountInFlightLimitError";
  }
}

type FingerprintInput = Pick<
  DurableProductionJobLifecycleEntity,
  "projectId" | "capturedRevisionId" | "settings"
>;

function canonicalRequestFingerprint(input: FingerprintInput): string {
  const canonicalRequest = {
    operation: "submit_production",
    projectId: input.projectId,
    revisionId: input.capturedRevisionId,
    settings: {
      outputFilename: input.settings.outputFilename,
      resolution: {
        width: input.settings.resolution.width,
        height: input.settings.resolution.height,
      },
      frameRate: input.settings.frameRate,
      quality: input.settings.quality,
    },
  };

  return createHash("sha256")
    .update(JSON.stringify(canonicalRequest), "utf8")
    .digest("hex");
}

function settingsMatch(
  left: ProductionSettings,
  right: ProductionSettings,
): boolean {
  return (
    left.outputFilename === right.outputFilename &&
    left.resolution.width === right.resolution.width &&
    left.resolution.height === right.resolution.height &&
    left.frameRate === right.frameRate &&
    left.quality === right.quality
  );
}

function sourceIdsMatch(left: string[], right: string[]): boolean {
  if (left.length !== right.length) {
    return false;
  }

  const sortedLeft = [...left].sort();
  const sortedRight = [...right].sort();

  return sortedLeft.every((sourceId, index) => sourceId === sortedRight[index]);
}

function assertRequestMatches(
  stored: DurableProductionJobLifecycleEntity,
  candidate: DurableProductionJobLifecycleEntity,
  idempotencyKey: string,
  fingerprint: string,
): void {
  const binding = stored.idempotency;

  if (binding === undefined) {
    throw new Error("An idempotency lookup returned a job without its binding.");
  }

  if (
    binding.key !== idempotencyKey ||
    binding.canonicalRequestFingerprint !== fingerprint
  ) {
    throw new ProductionJobIdempotencyConflictError();
  }

  if (
    stored.ownerAccountId !== candidate.ownerAccountId ||
    stored.projectId !== candidate.projectId ||
    stored.capturedRevisionId !== candidate.capturedRevisionId ||
    !settingsMatch(stored.settings, candidate.settings) ||
    !sourceIdsMatch(stored.capturedSourceIds, candidate.capturedSourceIds)
  ) {
    throw new Error(
      "The persisted idempotency fingerprint does not match its production job.",
    );
  }
}

function assertAcceptedJobMatches(
  stored: DurableProductionJobLifecycleEntity,
  accepted: DurableProductionJobLifecycleEntity,
): void {
  if (
    stored.jobId !== accepted.jobId ||
    stored.ownerAccountId !== accepted.ownerAccountId ||
    stored.projectId !== accepted.projectId ||
    stored.capturedRevisionId !== accepted.capturedRevisionId ||
    stored.submittedAtUtc !== accepted.submittedAtUtc ||
    stored.state !== ProductionJobState.Queued ||
    stored.state !== accepted.state ||
    stored.attemptCount !== accepted.attemptCount ||
    stored.progress !== accepted.progress ||
    !settingsMatch(stored.settings, accepted.settings) ||
    !sourceIdsMatch(stored.capturedSourceIds, accepted.capturedSourceIds)
  ) {
    throw new Error("The accepted production job was not persisted completely.");
  }

  if (accepted.idempotency === undefined) {
    if (stored.idempotency !== undefined) {
      throw new Error("The persisted job has an unexpected idempotency binding.");
    }
    return;
  }

  const storedBinding = stored.idempotency;

  if (
    storedBinding === undefined ||
    storedBinding.key !== accepted.idempotency.key ||
    storedBinding.canonicalRequestFingerprint !==
      accepted.idempotency.canonicalRequestFingerprint ||
    storedBinding.acceptedAtUtc !== accepted.idempotency.acceptedAtUtc
  ) {
    throw new Error("The accepted idempotency binding was not persisted completely.");
  }
}

function terminalRepositoryState(
  state: ProductionJobState,
): "succeeded" | "failed" | "canceled" {
  if (ProductionJobLifecycleStateMachine[state].length !== 0) {
    throw new Error("Only terminal production states can be committed here.");
  }

  switch (state) {
    case ProductionJobState.Succeeded:
      return "succeeded";
    case ProductionJobState.Failed:
      return "failed";
    case ProductionJobState.Canceled:
      return "canceled";
    case ProductionJobState.Queued:
    case ProductionJobState.Processing:
      throw new Error("Only terminal production states can be committed here.");
  }
}

function assertCommittedTerminalOutcome(
  committed: DurableProductionJobLifecycleEntity,
  input: {
    jobId: string;
    attempt: number;
    state: ProductionJobState;
    artifactId?: string;
    diagnostic?: ProductionFailureDiagnostic;
  },
): void {
  if (
    committed.jobId !== input.jobId ||
    committed.state !== input.state ||
    committed.attemptCount !== input.attempt
  ) {
    throw new Error("The committed terminal outcome does not match the request.");
  }

  if (input.state === ProductionJobState.Succeeded) {
    if (
      input.artifactId === undefined ||
      committed.artifactId !== input.artifactId
    ) {
      throw new Error("A successful outcome requires its finalized artifact.");
    }
  } else if (committed.artifactId !== undefined) {
    throw new Error("A failed or canceled job cannot expose an artifact.");
  }

  if (
    input.diagnostic !== undefined &&
    (committed.diagnostic === undefined ||
      committed.diagnostic.correlationId !== input.diagnostic.correlationId ||
      committed.diagnostic.occurredAtUtc !== input.diagnostic.occurredAtUtc ||
      committed.diagnostic.attempt !== input.diagnostic.attempt ||
      committed.diagnostic.description !== input.diagnostic.description)
  ) {
    throw new Error("The terminal diagnostic was not persisted completely.");
  }
}

export class ProductionJobLifecycleDataAccessManager {
  constructor(
    private readonly repository: SqliteServerProductionJobLifecycleRepository,
    private readonly transactionScope: SqliteTransactionScope,
  ) {}

  async acceptProductionJob(
    job: DurableProductionJobLifecycleEntity,
  ): Promise<DurableProductionJobLifecycleEntity> {
    // 
    if (job.state !== ProductionJobState.Queued) {
      throw new Error("A newly accepted production job must be queued.");
    }

    const acceptedJob: DurableProductionJobLifecycleEntity =
      job.idempotency === undefined
        ? { ...job, capturedSourceIds: [...job.capturedSourceIds] }
        : {
            ...job,
            capturedSourceIds: [...job.capturedSourceIds],
            idempotency: {
              key: job.idempotency.key,
              canonicalRequestFingerprint: canonicalRequestFingerprint(job),
              acceptedAtUtc: job.submittedAtUtc,
            },
          };

    return this.transactionScope.run(async () => {
      const binding = acceptedJob.idempotency;

      if (binding !== undefined) {
        const existing = await this.repository.findByOwnerAndIdempotencyKey(
          acceptedJob.ownerAccountId,
          binding.key,
        );

        if (existing !== null) {
          assertRequestMatches(
            existing,
            acceptedJob,
            binding.key,
            binding.canonicalRequestFingerprint,
          );
          return existing;
        }
      }

      const insertion = await this.repository.insertQueuedJobWithinAccountLimit(
        acceptedJob,
      );

      if (insertion === "account_limit_reached") {
        throw new ProductionAccountInFlightLimitError();
      }

      if (insertion === "idempotency_key_exists") {
        if (binding === undefined) {
          throw new Error(
            "The repository reported an idempotency conflict for an unkeyed job.",
          );
        }

        const existing = await this.repository.findByOwnerAndIdempotencyKey(
          acceptedJob.ownerAccountId,
          binding.key,
        );

        if (existing === null) {
          throw new Error(
            "The repository reported an existing idempotency key without a readable job.",
          );
        }

        assertRequestMatches(
          existing,
          acceptedJob,
          binding.key,
          binding.canonicalRequestFingerprint,
        );
        return existing;
      }

      const persisted = await this.repository.findOwnedJob(
        acceptedJob.ownerAccountId,
        acceptedJob.jobId,
      );

      if (persisted === null) {
        throw new Error("The inserted production job could not be read back.");
      }

      assertAcceptedJobMatches(persisted, acceptedJob);
      return persisted;
    });
  }

  async listOwnedJobsForProject(
    ownerAccountId: string,
    projectId: string,
  ): Promise<DurableProductionJobLifecycleEntity[]> {
    const jobs = await this.repository.listOwnedJobsForProject(
      ownerAccountId,
      projectId,
    );

    const timestampedJobs = jobs.map((job) => {
      const submittedAt = Date.parse(job.submittedAtUtc);

      if (!Number.isFinite(submittedAt)) {
        throw new Error("A persisted production submission time is invalid.");
      }

      return { job, submittedAt };
    });

    timestampedJobs.sort((left, right) => {
      const timeOrder = right.submittedAt - left.submittedAt;

      if (timeOrder !== 0) {
        return timeOrder;
      }

      if (left.job.jobId < right.job.jobId) {
        return -1;
      }

      if (left.job.jobId > right.job.jobId) {
        return 1;
      }

      return 0;
    });

    return timestampedJobs.map(({ job }) => job);
  }

  findOwnedJob(
    ownerAccountId: string,
    jobId: string,
  ): Promise<DurableProductionJobLifecycleEntity | null> {
    return this.repository.findOwnedJob(ownerAccountId, jobId);
  }

  hasPendingSourceReference(
    ownerAccountId: string,
    sourceId: string,
  ): Promise<boolean> {
    return this.repository.hasPendingSourceReference(ownerAccountId, sourceId);
  }

  async cancelOwnedJob(
    ownerAccountId: string,
    jobId: string,
  ): Promise<DurableProductionJobLifecycleEntity | null> {
    return this.transactionScope.run(async () => {
      const canceled = await this.repository.cancelIfQueuedOrProcessing(
        ownerAccountId,
        jobId,
      );
      const current = await this.repository.findOwnedJob(ownerAccountId, jobId);

      if (canceled && current === null) {
        throw new Error("A canceled production job could not be read back.");
      }

      if (
        canceled &&
        current !== null &&
        current.state !== ProductionJobState.Canceled
      ) {
        throw new Error("The committed cancellation state was not persisted.");
      }

      return current;
    });
  }

  async readCancellationState(
    jobId: string,
    attempt: number,
  ): Promise<DurableProductionJobLifecycleEntity> {
    if (!Number.isSafeInteger(attempt) || attempt < 1 || attempt > 3) {
      throw new RangeError("Attempt must be an integer from one through three.");
    }

    const job = await this.repository.findJobById(jobId);

    if (job === null) {
      throw new Error(`Production job ${jobId} was not found.`);
    }

    if (job.attemptCount !== attempt) {
      throw new Error(
        `Production job ${jobId} is not on the requested attempt ${attempt}.`,
      );
    }

    return job;
  }

  async commitTerminalOutcome(input: {
    jobId: string;
    attempt: number;
    state: ProductionJobState;
    artifactId?: string;
    diagnostic?: ProductionFailureDiagnostic;
  }): Promise<DurableProductionJobLifecycleEntity> {
    // 
    const repositoryState = terminalRepositoryState(input.state);

    if (
      input.state === ProductionJobState.Succeeded &&
      input.artifactId === undefined
    ) {
      throw new Error("A successful outcome requires a finalized artifact ID.");
    }

    if (
      input.state !== ProductionJobState.Succeeded &&
      input.artifactId !== undefined
    ) {
      throw new Error("A failed or canceled outcome cannot include an artifact ID.");
    }

    if (
      input.diagnostic !== undefined &&
      input.diagnostic.attempt !== input.attempt
    ) {
      throw new Error("The terminal diagnostic must identify the committed attempt.");
    }

    return this.transactionScope.run(async () => {
      const committed = await this.repository.commitTerminalOutcome({
        jobId: input.jobId,
        attempt: input.attempt,
        state: repositoryState,
        ...(input.artifactId === undefined
          ? {}
          : { artifactId: input.artifactId }),
        ...(input.diagnostic === undefined
          ? {}
          : { diagnostic: input.diagnostic }),
      });

      if (committed === null) {
        throw new Error(
          "The terminal outcome was not committed for the requested job attempt.",
        );
      }

      assertCommittedTerminalOutcome(committed, input);
      return committed;
    });
  }
}

// 
