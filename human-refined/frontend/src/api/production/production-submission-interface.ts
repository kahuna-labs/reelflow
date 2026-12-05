import type { ProductionJobSubmissionTransportRequest, ProductionJobTransportProjection } from "../../contracts/transport/production";
import type { ProductionSettings } from "../../types/domain";
import { ProductionJobState } from "../../types/domain";
import { SharedRestApiClient } from "../shared-rest-api-client";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isProductionSettings(value: unknown): value is ProductionSettings {
  if (!isRecord(value) || !isRecord(value.resolution)) {
    return false;
  }

  return (
    typeof value.outputFilename === "string" &&
    value.resolution.width === 1280 &&
    value.resolution.height === 720 &&
    (value.frameRate === 24 ||
      value.frameRate === 25 ||
      value.frameRate === 30) &&
    (value.quality === "draft" ||
      value.quality === "balanced" ||
      value.quality === "high_quality")
  );
}

function isProductionJobState(value: unknown): value is ProductionJobState {
  return Object.values(ProductionJobState).some((state) => state === value);
}

function isProductionFailureDiagnostic(
  value: unknown,
): value is NonNullable<ProductionJobTransportProjection["diagnostic"]> {
  return (
    isRecord(value) &&
    typeof value.correlationId === "string" &&
    typeof value.occurredAtUtc === "string" &&
    typeof value.attempt === "number" &&
    typeof value.description === "string"
  );
}

function isProductionJobTransportProjection(
  value: unknown,
): value is ProductionJobTransportProjection {
  if (
    !isRecord(value) ||
    typeof value.job_id !== "string" ||
    value.job_id.length === 0 ||
    typeof value.project_id !== "string" ||
    typeof value.revision_id !== "string" ||
    typeof value.output_filename !== "string" ||
    typeof value.submitted_at_utc !== "string" ||
    !isProductionSettings(value.settings) ||
    !isProductionJobState(value.state) ||
    typeof value.attempts !== "number" ||
    (value.progress !== null && typeof value.progress !== "number")
  ) {
    return false;
  }

  if (
    value.diagnostic !== undefined &&
    !isProductionFailureDiagnostic(value.diagnostic)
  ) {
    return false;
  }

  return value.artifact_id === undefined || typeof value.artifact_id === "string";
}

function settingsMatch(
  actual: ProductionSettings,
  expected: ProductionSettings,
): boolean {
  return (
    actual.outputFilename === expected.outputFilename &&
    actual.resolution.width === expected.resolution.width &&
    actual.resolution.height === expected.resolution.height &&
    actual.frameRate === expected.frameRate &&
    actual.quality === expected.quality
  );
}

export class ProductionSubmissionInterface {
  constructor(private readonly sharedRestApiClient: SharedRestApiClient) {}

  // 
  async submit(
    projectId: string,
    revisionId: string,
    settings: ProductionSettings,
    callerIdempotencyKey?: string,
  ): Promise<ProductionJobTransportProjection> {
    const outputFilename = settings.outputFilename.toLowerCase().endsWith(".mp4")
      ? settings.outputFilename
      : `${settings.outputFilename}.mp4`;

    const submittedSettings: ProductionSettings = {
      ...settings,
      outputFilename,
    };

    const requestBody: ProductionJobSubmissionTransportRequest = {
      project_id: projectId,
      revision_id: revisionId,
      settings: submittedSettings,
    };

    const response =
      callerIdempotencyKey === undefined
        ? await this.sharedRestApiClient.send({
            method: "POST",
            path: "/api/production-jobs",
            body: requestBody,
          })
        : await this.sharedRestApiClient.send({
            method: "POST",
            path: "/api/production-jobs",
            body: requestBody,
            headers: { "Idempotency-Key": callerIdempotencyKey },
          });

    if (!response.ok) {
      if (response.issue === undefined) {
        throw new TypeError(
          "A failed production submission response must include a transport issue.",
        );
      }

      throw response.issue;
    }

    if (response.issue !== undefined) {
      throw new TypeError(
        "A successful production submission response cannot include a transport issue.",
      );
    }

    if (response.body === undefined) {
      throw new TypeError(
        "A successful production submission response must include the accepted job.",
      );
    }

    const acceptedJob: unknown = response.body;
    if (!isProductionJobTransportProjection(acceptedJob)) {
      throw new TypeError(
        "The production submission response is not a valid accepted-job projection.",
      );
    }

    if (
      acceptedJob.project_id !== projectId ||
      acceptedJob.revision_id !== revisionId ||
      acceptedJob.output_filename !== submittedSettings.outputFilename ||
      !settingsMatch(acceptedJob.settings, submittedSettings)
    ) {
      throw new TypeError(
        "The accepted job does not match the submitted project, saved revision, and settings.",
      );
    }

    return acceptedJob;
  }
}

// 
