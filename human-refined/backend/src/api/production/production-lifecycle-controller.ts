import { createHash, randomUUID } from "node:crypto";
import { productionDownloadFilename } from "../../../../shared/download-filename";
import { AsyncLocalStorage } from "node:async_hooks";
import type { FastifyReply, FastifyRequest } from "fastify";

import type { ImmutableProjectRevisionEntity } from "../../domain/projects";
import {
  ProductionJobState,
  type DurableProductionJobLifecycleEntity,
  type ProductionIdempotencyBinding,
  type ProductionSettings,
} from "../../domain/production";
import type {
  ProductionCancellationTransportResponse,
  ProductionJobSubmissionTransportRequest,
  ProductionJobTransportProjection,
} from "../../contracts/transport/production";
import type { AuthenticatedRequestPrincipal } from "../../security/accessControl";
import {
  ProductionAccountInFlightLimitError,
  ProductionJobIdempotencyConflictError,
  ProductionJobLifecycleDataAccessManager,
} from "../../data-access/production-job-lifecycle-data-access-manager";
import { ProtectedOperationExecutionController } from "../protected-operation-execution-controller";
import { AccountOwnedContentRetrievalController } from "../protected/account-owned-content-retrieval-controller";

type ProductionSubmissionRequest = FastifyRequest<{
  Body: ProductionJobSubmissionTransportRequest;
  Headers: { "idempotency-key"?: string };
}>;

type ProductionCancellationRequest = FastifyRequest<{
  Params: { job_id: string };
}>;

type ParsedIdempotencyKey =
  | { kind: "absent" }
  | { kind: "invalid" }
  | { kind: "present"; key: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readSubmissionBody(
  value: unknown,
): ProductionJobSubmissionTransportRequest | null {
  if (
    !isRecord(value) ||
    typeof value.project_id !== "string" ||
    value.project_id.trim().length === 0 ||
    typeof value.revision_id !== "string" ||
    value.revision_id.trim().length === 0 ||
    !isRecord(value.settings)
  ) {
    return null;
  }

  const settings = value.settings;
  const resolution = settings.resolution;

  if (
    typeof settings.outputFilename !== "string" ||
    settings.outputFilename.trim().length === 0 ||
    !isRecord(resolution) ||
    resolution.width !== 1280 ||
    resolution.height !== 720 ||
    (settings.frameRate !== 24 &&
      settings.frameRate !== 25 &&
      settings.frameRate !== 30) ||
    (settings.quality !== "draft" &&
      settings.quality !== "balanced" &&
      settings.quality !== "high_quality")
  ) {
    return null;
  }

  const frameRate: ProductionSettings["frameRate"] = settings.frameRate;
  const quality: ProductionSettings["quality"] = settings.quality;

  return {
    project_id: value.project_id,
    revision_id: value.revision_id,
    settings: {
      outputFilename: productionDownloadFilename(settings.outputFilename),
      resolution: { width: 1280, height: 720 },
      frameRate,
      quality,
    },
  };
}

function parseIdempotencyKey(value: unknown): ParsedIdempotencyKey {
  if (value === undefined) {
    return { kind: "absent" };
  }

  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > 128 ||
    !/^[\x20-\x7e]+$/.test(value)
  ) {
    return { kind: "invalid" };
  }

  return { kind: "present", key: value };
}

function canonicalRequestFingerprint(
  projectId: string,
  revisionId: string,
  settings: ProductionSettings,
): string {
  const canonicalRequest = {
    operation: "submit_production",
    projectId,
    revisionId,
    settings: {
      outputFilename: settings.outputFilename,
      resolution: {
        width: settings.resolution.width,
        height: settings.resolution.height,
      },
      frameRate: settings.frameRate,
      quality: settings.quality,
    },
  };

  return createHash("sha256")
    .update(JSON.stringify(canonicalRequest), "utf8")
    .digest("hex");
}

function isSupportedCompositionDuration(
  revision: ImmutableProjectRevisionEntity,
): boolean {
  let latestEndFrame = 0;

  for (const clip of revision.composition.clips) {
    latestEndFrame = Math.max(
      latestEndFrame,
      clip.interval.startFrame + clip.interval.durationFrames,
    );
  }

  const durationSeconds =
    latestEndFrame / revision.composition.frameRate;

  return (
    Number.isFinite(durationSeconds) &&
    durationSeconds >= 2 &&
    Number.isSafeInteger(latestEndFrame)
  );
}

function toProductionJobProjection(
  job: DurableProductionJobLifecycleEntity,
): ProductionJobTransportProjection {
  if (
    (job.state === ProductionJobState.Succeeded &&
      job.artifactId === undefined) ||
    (job.state !== ProductionJobState.Succeeded &&
      job.artifactId !== undefined)
  ) {
    throw new Error("Production job state is unavailable.");
  }

  return {
    job_id: job.jobId,
    project_id: job.projectId,
    revision_id: job.capturedRevisionId,
    output_filename: job.settings.outputFilename,
    submitted_at_utc: job.submittedAtUtc,
    settings: job.settings,
    state: job.state,
    attempts: job.attemptCount,
    progress: job.progress,
    ...(job.diagnostic === undefined
      ? {}
      : { diagnostic: job.diagnostic }),
    ...(job.artifactId === undefined
      ? {}
      : { artifact_id: job.artifactId }),
  };
}

function sendError(
  request: FastifyRequest,
  reply: FastifyReply,
  statusCode: number,
  code: string,
  message: string,
): void {
  reply.code(statusCode).send({
    code,
    message,
    correlationId: request.id,
  });
}

export class ProductionLifecycleController {
  private readonly principalContext =
    new AsyncLocalStorage<AuthenticatedRequestPrincipal>();

  constructor(
    private readonly protectedOperationExecutionController: ProtectedOperationExecutionController,
    private readonly productionJobLifecycleDataAccessManager: ProductionJobLifecycleDataAccessManager,
    private readonly accountOwnedContentRetrievalController: AccountOwnedContentRetrievalController,
  ) {}

  // 
  async submitProduction(
    request: ProductionSubmissionRequest,
    reply: FastifyReply,
  ): Promise<void> {
    const submission = readSubmissionBody(request.body);

    if (submission === null) {
      sendError(
        request,
        reply,
        422,
        "invalid_production_request",
        "The production request is invalid.",
      );
      return;
    }

    const idempotencyKey = parseIdempotencyKey(
      request.headers["idempotency-key"],
    );

    if (idempotencyKey.kind === "invalid") {
      sendError(
        request,
        reply,
        422,
        "invalid_idempotency_key",
        "The Idempotency-Key must contain 1–128 printable ASCII characters.",
      );
      return;
    }

    const principal = await this.resolveAuthenticatedPrincipal(request);

    await this.protectedOperationExecutionController.executeProtectedOperation(
      request,
      principal,
      "submit_production",
      submission.project_id,
      async (authorizedPrincipal) =>
        this.principalContext.run(authorizedPrincipal, async () => {
          const revision = await this.requestProductionRevision(
            submission.project_id,
            submission.revision_id,
          );

          if (
            revision.projectId !== submission.project_id ||
            revision.revisionId !== submission.revision_id
          ) {
            sendError(
              request,
              reply,
              404,
              "production_input_unavailable",
              "The requested saved production input is unavailable.",
            );
            return;
          }

          if (!isSupportedCompositionDuration(revision)) {
            sendError(
              request,
              reply,
              422,
              "invalid_production_request",
              "The saved composition must contain at least 2 seconds of valid media.",
            );
            return;
          }

          const submittedAtUtc = new Date().toISOString();
          const settings: ProductionSettings = {
            outputFilename: submission.settings.outputFilename,
            resolution: {
              width: submission.settings.resolution.width,
              height: submission.settings.resolution.height,
            },
            frameRate: submission.settings.frameRate,
            quality: submission.settings.quality,
          };

          let idempotency: ProductionIdempotencyBinding | undefined;

          if (idempotencyKey.kind === "present") {
            idempotency = {
              key: idempotencyKey.key,
              canonicalRequestFingerprint: canonicalRequestFingerprint(
                submission.project_id,
                submission.revision_id,
                settings,
              ),
              acceptedAtUtc: submittedAtUtc,
            };
          }

          const job: DurableProductionJobLifecycleEntity = {
            jobId: randomUUID(),
            ownerAccountId: authorizedPrincipal.accountId,
            projectId: submission.project_id,
            capturedRevisionId: revision.revisionId,
            capturedSourceIds: [...revision.sourceIds],
            settings,
            submittedAtUtc,
            state: ProductionJobState.Queued,
            attemptCount: 0,
            progress: null,
            ...(idempotency === undefined ? {} : { idempotency }),
          };

          let acceptedJob: DurableProductionJobLifecycleEntity;

          try {
            acceptedJob =
              await this.productionJobLifecycleDataAccessManager.acceptProductionJob(
                job,
              );
          } catch (error: unknown) {
            if (error instanceof ProductionJobIdempotencyConflictError) {
              sendError(
                request,
                reply,
                409,
                "idempotency_conflict",
                "The Idempotency-Key is already bound to a different production request.",
              );
              return;
            }

            if (error instanceof ProductionAccountInFlightLimitError) {
              sendError(
                request,
                reply,
                429,
                "production_limit_reached",
                "The account production-job limit has been reached.",
              );
              return;
            }

            throw error;
          }

          this.returnAcceptedJob(reply, acceptedJob);
        }),
    );
  }

  // 
  returnAcceptedJob(
    reply: FastifyReply,
    job: DurableProductionJobLifecycleEntity,
  ): void {
    reply.code(202).send(toProductionJobProjection(job));
  }

  // 
  async requestProductionRevision(
    projectId: string,
    revisionId: string,
  ): Promise<ImmutableProjectRevisionEntity> {
    const principal = this.principalContext.getStore();

    if (principal === undefined) {
      throw new Error(
        "Production revision access requires an authorized submission context.",
      );
    }

    return this.accountOwnedContentRetrievalController.readProductionRevisionForSubmission(
      principal,
      projectId,
      revisionId,
    );
  }

  async cancelProduction(
    request: ProductionCancellationRequest,
    reply: FastifyReply,
  ): Promise<void> {
    const jobId = request.params.job_id;

    if (jobId.trim().length === 0) {
      sendError(
        request,
        reply,
        422,
        "invalid_production_request",
        "A production job ID is required.",
      );
      return;
    }

    const principal = await this.resolveAuthenticatedPrincipal(request);

    await this.protectedOperationExecutionController.executeProtectedOperation(
      request,
      principal,
      "cancel_production",
      jobId,
      async (authorizedPrincipal) => {
        const current =
          await this.productionJobLifecycleDataAccessManager.findOwnedJob(
            authorizedPrincipal.accountId,
            jobId,
          );

        if (current === null) {
          sendError(
            request,
            reply,
            404,
            "production_job_unavailable",
            "The production job is unavailable.",
          );
          return;
        }

        if (
          current.state !== ProductionJobState.Queued &&
          current.state !== ProductionJobState.Processing
        ) {
          sendError(
            request,
            reply,
            409,
            "production_job_not_cancelable",
            "The production job is already terminal.",
          );
          return;
        }

        const canceled =
          await this.productionJobLifecycleDataAccessManager.cancelOwnedJob(
            authorizedPrincipal.accountId,
            jobId,
          );

        if (canceled === null) {
          sendError(
            request,
            reply,
            404,
            "production_job_unavailable",
            "The production job is unavailable.",
          );
          return;
        }

        if (
          canceled.ownerAccountId !== authorizedPrincipal.accountId ||
          canceled.jobId !== jobId
        ) {
          throw new Error(
            "The canceled production job does not match the authorized request.",
          );
        }

        if (canceled.state !== ProductionJobState.Canceled) {
          sendError(
            request,
            reply,
            409,
            "production_job_not_cancelable",
            "The production job reached a terminal state before cancellation.",
          );
          return;
        }

        const response: ProductionCancellationTransportResponse = {
          job_id: canceled.jobId,
          state: canceled.state,
        };

        reply.code(200).send(response);
      },
    );
  }

  private async resolveAuthenticatedPrincipal(
    request: FastifyRequest,
  ): Promise<AuthenticatedRequestPrincipal> {
    return this.protectedOperationExecutionController.resolveAuthenticatedPrincipal(
      request,
    );
  }
}

// 
