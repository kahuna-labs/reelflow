import {
  ProductionJobState,
  ProjectFrameRate,
  VisualEffectKind,
  VisualTransitionKind,
} from "../../domain/enums";
import type {
  AudioClipMixProperties,
  AudioEnvelopePoint,
  CanvasRelativeVisualGeometry,
  CanvasRgbColor,
  CaptionVisualProperties,
  ProjectCompositionConsistencyAggregate,
  ProjectFrameAlignedInterval,
  TimelineClipBase,
  TimelineClipEntity,
  TimelineTrackEntity,
  TimelineTransitionEntity,
  VisualEffectParameters,
  VisualEffectStackEntryEntity,
} from "../../domain/composition";
import type { SourceMediaMetadata, OwnedSourceMediaEntity } from "../../domain/media";
import type { ImmutableProjectRevisionEntity } from "../../domain/projects";
import type {
  DurableProductionJobLifecycleEntity,
  ProductionFailureDiagnostic,
  ProductionIdempotencyBinding,
  ProductionSettings,
} from "../../domain/production";
import { ProductionJobLifecycleStateMachine } from "../../domain/productionJobLifecycleStateMachine";
import type { SqliteConnectivityProvider_A } from "../persistence/sqlite-connectivity-provider";
import type { SqliteTransactionScope_A } from "../persistence/sqlite-transaction-scope";
import type { SQLiteConnection } from "../persistence/sqlite-connectivity-provider";

type JobRow = {
  jobId: string;
  ownerAccountId: string;
  projectId: string;
  capturedRevisionId: string;
  settings: ProductionSettings;
  submittedAtUtc: string;
  state: ProductionJobState;
  attemptCount: number;
  progress: number | null;
  idempotencyKey: string | null;
  idempotencyFingerprint: string | null;
  idempotencyAcceptedAtUtc: string | null;
  diagnosticCorrelationId: string | null;
  diagnosticOccurredAtUtc: string | null;
  diagnosticAttempt: number | null;
  diagnosticDescription: string | null;
  artifactId: string | null;
};

type RevisionRow = {
  revisionId: string;
  projectId: string;
  ownerAccountId: string;
  revisionNumber: number;
  createdAtUtc: string;
  composition: ProjectCompositionConsistencyAggregate;
};

type SourceRow = {
  sourceId: string;
  ownerAccountId: string;
  filename: string;
  byteSize: number;
  sha256Hex: string;
  metadata: SourceMediaMetadata;
  storageObjectId: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): value is string {
  return typeof value === "string";
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function integer(value: unknown): value is number {
  return finiteNumber(value) && Number.isInteger(value);
}

function booleanValue(value: unknown): value is boolean {
  return typeof value === "boolean";
}

function requiredString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (!stringValue(value)) {
    throw new TypeError(`SQLite field ${key} must be a string.`);
  }
  return value;
}

function requiredNumber(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (!finiteNumber(value)) {
    throw new TypeError(`SQLite field ${key} must be a finite number.`);
  }
  return value;
}

function parseJson(text: string): unknown {
  return JSON.parse(text) as unknown;
}

function isRgbColor(value: unknown): value is CanvasRgbColor {
  return (
    isRecord(value) &&
    integer(value.red) &&
    integer(value.green) &&
    integer(value.blue)
  );
}

function isFrameRate(value: unknown): value is ProjectFrameRate {
  return (
    value === ProjectFrameRate.F24 ||
    value === ProjectFrameRate.F25 ||
    value === ProjectFrameRate.F30
  );
}

function isInterval(value: unknown): value is ProjectFrameAlignedInterval {
  return (
    isRecord(value) &&
    integer(value.startFrame) &&
    integer(value.durationFrames)
  );
}

function isEnvelopePoint(value: unknown): value is AudioEnvelopePoint {
  return (
    isRecord(value) &&
    stringValue(value.pointId) &&
    finiteNumber(value.timeSeconds) &&
    finiteNumber(value.gainPercent)
  );
}

function isAudioMix(value: unknown): value is AudioClipMixProperties {
  return (
    isRecord(value) &&
    finiteNumber(value.gainPercent) &&
    booleanValue(value.muted) &&
    finiteNumber(value.fadeInSeconds) &&
    finiteNumber(value.fadeOutSeconds) &&
    (value.fadeInStartGainPercent === undefined ||
      (finiteNumber(value.fadeInStartGainPercent) &&
        value.fadeInStartGainPercent >= 0 &&
        value.fadeInStartGainPercent <= 100)) &&
    (value.fadeInEndGainPercent === undefined ||
      (finiteNumber(value.fadeInEndGainPercent) &&
        value.fadeInEndGainPercent >= 0 &&
        value.fadeInEndGainPercent <= 100)) &&
    (value.fadeOutStartGainPercent === undefined ||
      (finiteNumber(value.fadeOutStartGainPercent) &&
        value.fadeOutStartGainPercent >= 0 &&
        value.fadeOutStartGainPercent <= 100)) &&
    (value.fadeOutEndGainPercent === undefined ||
      (finiteNumber(value.fadeOutEndGainPercent) &&
        value.fadeOutEndGainPercent >= 0 &&
        value.fadeOutEndGainPercent <= 100)) &&
    Array.isArray(value.envelopePoints) &&
    value.envelopePoints.every(isEnvelopePoint)
  );
}

function isVisualGeometry(
  value: unknown,
): value is CanvasRelativeVisualGeometry {
  return (
    isRecord(value) &&
    finiteNumber(value.xPercent) &&
    finiteNumber(value.yPercent) &&
    finiteNumber(value.widthPercent) &&
    finiteNumber(value.heightPercent) &&
    finiteNumber(value.rotationDegrees) &&
    booleanValue(value.flipHorizontal) &&
    booleanValue(value.flipVertical) &&
    finiteNumber(value.opacityPercent) &&
    (value.fit === "contain" || value.fit === "cover") &&
    isRecord(value.crop) &&
    finiteNumber(value.crop.x) &&
    finiteNumber(value.crop.y) &&
    finiteNumber(value.crop.width) &&
    finiteNumber(value.crop.height) &&
    integer(value.fadeInFrames) &&
    integer(value.fadeOutFrames)
  );
}

function isCaptionProperties(
  value: unknown,
): value is CaptionVisualProperties {
  return (
    isRecord(value) &&
    stringValue(value.text) &&
    stringValue(value.fontFamilyId) &&
    booleanValue(value.bold) &&
    booleanValue(value.italic) &&
    finiteNumber(value.fontSizePixels) &&
    finiteNumber(value.xPercent) &&
    finiteNumber(value.yPercent) &&
    isRgbColor(value.textColor) &&
    isRgbColor(value.backgroundColor) &&
    finiteNumber(value.backgroundOpacityPercent) &&
    finiteNumber(value.opacityPercent) &&
    integer(value.fadeInFrames) &&
    integer(value.fadeOutFrames)
  );
}

function isEffectParameters(
  value: unknown,
): value is VisualEffectParameters {
  if (!isRecord(value)) {
    return false;
  }

  switch (value.kind) {
    case VisualEffectKind.Brightness:
    case VisualEffectKind.Contrast:
    case VisualEffectKind.Saturation:
    case VisualEffectKind.Grayscale:
    case VisualEffectKind.Sepia:
      return finiteNumber(value.amountPercent);
    case VisualEffectKind.HueShift:
      return finiteNumber(value.degrees);
    case VisualEffectKind.Exposure:
      return finiteNumber(value.stops);
    case VisualEffectKind.Gamma:
      return finiteNumber(value.gamma);
    case VisualEffectKind.GaussianBlur:
      return finiteNumber(value.radiusPixels);
    case VisualEffectKind.Sharpen:
    case VisualEffectKind.Vignette:
      return finiteNumber(value.strengthPercent);
    case VisualEffectKind.Pixelate:
      return finiteNumber(value.blockSizePixels);
    case VisualEffectKind.ChromaKey:
      return isRgbColor(value.keyColor) && finiteNumber(value.tolerancePercent);
    default:
      return false;
  }
}

function isEffectStack(
  value: unknown,
): value is VisualEffectStackEntryEntity[] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        isRecord(entry) &&
        stringValue(entry.effectEntryId) &&
        isEffectParameters(entry.parameters),
    )
  );
}

function isTransitionKind(value: unknown): value is VisualTransitionKind {
  return (
    value === VisualTransitionKind.CrossDissolve ||
    value === VisualTransitionKind.Pixelate ||
    value === VisualTransitionKind.FadeThroughBlack ||
    value === VisualTransitionKind.FadeThroughWhite ||
    value === VisualTransitionKind.WipeLeft ||
    value === VisualTransitionKind.WipeRight ||
    value === VisualTransitionKind.SlideLeft ||
    value === VisualTransitionKind.SlideRight ||
    value === VisualTransitionKind.DipToSolidColor
  );
}

function isTimelineTrack(value: unknown): value is TimelineTrackEntity {
  if (
    !isRecord(value) ||
    !stringValue(value.trackId) ||
    !stringValue(value.name) ||
    !booleanValue(value.locked) ||
    !booleanValue(value.muted)
  ) {
    return false;
  }

  if (value.kind === "visual") {
    return booleanValue(value.visible);
  }

  return (
    value.kind === "audio" &&
    finiteNumber(value.gainPercent) &&
    Array.isArray(value.envelopePoints) &&
    value.envelopePoints.every(isEnvelopePoint)
  );
}

function isClipBase(value: Record<string, unknown>): value is Record<string, unknown> & TimelineClipBase {
  return (
    stringValue(value.clipId) &&
    stringValue(value.trackId) &&
    isInterval(value.interval) &&
    (value.groupId === undefined || stringValue(value.groupId))
  );
}

function isTimelineClip(value: unknown): value is TimelineClipEntity {
  if (!isRecord(value) || !isClipBase(value)) {
    return false;
  }

  switch (value.kind) {
    case "video":
      return (
        stringValue(value.sourceId) &&
        finiteNumber(value.sourceStartSeconds) &&
        finiteNumber(value.playbackSpeed) &&
        isVisualGeometry(value.visual) &&
        isEffectStack(value.effects) &&
        (value.embeddedAudio === undefined ||
          (isRecord(value.embeddedAudio) &&
            booleanValue(value.embeddedAudio.enabled) &&
            isAudioMix(value.embeddedAudio.mix)))
      );
    case "image":
      return (
        stringValue(value.sourceId) &&
        isVisualGeometry(value.visual) &&
        isEffectStack(value.effects)
      );
    case "audio":
      return (
        stringValue(value.sourceId) &&
        finiteNumber(value.sourceStartSeconds) &&
        finiteNumber(value.playbackSpeed) &&
        isAudioMix(value.mix)
      );
    case "caption":
      return isCaptionProperties(value.visual) && isEffectStack(value.effects);
    default:
      return false;
  }
}

function isTransition(value: unknown): value is TimelineTransitionEntity {
  return (
    isRecord(value) &&
    stringValue(value.transitionId) &&
    stringValue(value.outgoingClipId) &&
    stringValue(value.incomingClipId) &&
    isTransitionKind(value.kind) &&
    integer(value.durationFrames) &&
    (value.dipColor === undefined || isRgbColor(value.dipColor))
  );
}

function isComposition(
  value: unknown,
): value is ProjectCompositionConsistencyAggregate {
  return (
    isRecord(value) &&
    isRecord(value.canvas) &&
    value.canvas.width === 1280 &&
    value.canvas.height === 720 &&
    isRgbColor(value.canvas.backgroundColor) &&
    isFrameRate(value.frameRate) &&
    Array.isArray(value.tracks) &&
    value.tracks.every(isTimelineTrack) &&
    Array.isArray(value.clips) &&
    value.clips.every(isTimelineClip) &&
    Array.isArray(value.transitions) &&
    value.transitions.every(isTransition)
  );
}

function isSourceMetadata(value: unknown): value is SourceMediaMetadata {
  if (!isRecord(value)) {
    return false;
  }

  if (value.kind === "video") {
    return (
      finiteNumber(value.durationSeconds) &&
      (value.width === 640 || value.width === 1280) &&
      (value.height === 360 || value.height === 720) &&
      (value.frameRate === 24 || value.frameRate === 25 || value.frameRate === 30) &&
      booleanValue(value.hasAudio)
    );
  }

  if (value.kind === "image") {
    return (
      (value.width === 640 || value.width === 1280) &&
      (value.height === 360 || value.height === 720)
    );
  }

  return (
    value.kind === "audio" &&
    finiteNumber(value.durationSeconds) &&
    (value.channels === 1 || value.channels === 2) &&
    (value.sampleRate === 44100 || value.sampleRate === 48000)
  );
}

function parseSettings(value: unknown): ProductionSettings {
  if (
    !isRecord(value) ||
    !stringValue(value.outputFilename) ||
    !isRecord(value.resolution) ||
    value.resolution.width !== 1280 ||
    value.resolution.height !== 720 ||
    (value.frameRate !== 24 && value.frameRate !== 25 && value.frameRate !== 30) ||
    (value.quality !== "draft" &&
      value.quality !== "balanced" &&
      value.quality !== "high_quality")
  ) {
    throw new TypeError("Stored production settings do not match ProductionSettings.");
  }

  return value as unknown as ProductionSettings;
}

function parseProductionState(value: unknown): ProductionJobState {
  if (
    value === ProductionJobState.Queued ||
    value === ProductionJobState.Processing ||
    value === ProductionJobState.Succeeded ||
    value === ProductionJobState.Failed ||
    value === ProductionJobState.Canceled
  ) {
    return value;
  }
  throw new TypeError("Stored production job has an unknown state.");
}

function parseJobRow(value: unknown): JobRow {
  if (!isRecord(value)) {
    throw new TypeError("SQLite returned an invalid production job row.");
  }

  const settingsJson = requiredString(value, "settings_json");
  const settings = parseSettings(parseJson(settingsJson));
  const attemptCount = requiredNumber(value, "attempt_count");
  if (!integer(attemptCount) || attemptCount < 0 || attemptCount > 3) {
    throw new TypeError("Stored production attempt count is invalid.");
  }

  const rawProgress = value.progress;
  if (
    rawProgress !== null &&
    (!finiteNumber(rawProgress) || rawProgress < 0 || rawProgress > 1)
  ) {
    throw new TypeError("Stored production progress is invalid.");
  }

  const idempotencyKey = value.idempotency_key;
  const idempotencyFingerprint = value.idempotency_fingerprint;
  const idempotencyAcceptedAtUtc = value.idempotency_accepted_at_utc;
  if (
    (idempotencyKey !== null && !stringValue(idempotencyKey)) ||
    (idempotencyFingerprint !== null && !stringValue(idempotencyFingerprint)) ||
    (idempotencyAcceptedAtUtc !== null && !stringValue(idempotencyAcceptedAtUtc)) ||
    ((idempotencyKey === null) !== (idempotencyFingerprint === null)) ||
    ((idempotencyKey === null) !== (idempotencyAcceptedAtUtc === null))
  ) {
    throw new TypeError("Stored idempotency fields are inconsistent.");
  }

  const diagnosticCorrelationId = value.diagnostic_correlation_id;
  const diagnosticOccurredAtUtc = value.diagnostic_occurred_at_utc;
  const diagnosticAttempt = value.diagnostic_attempt;
  const diagnosticDescription = value.diagnostic_description;
  const diagnosticValues = [
    diagnosticCorrelationId,
    diagnosticOccurredAtUtc,
    diagnosticAttempt,
    diagnosticDescription,
  ];
  const diagnosticIsAbsent = diagnosticValues.every((item) => item === null);
  const diagnosticIsComplete =
    stringValue(diagnosticCorrelationId) &&
    stringValue(diagnosticOccurredAtUtc) &&
    integer(diagnosticAttempt) &&
    stringValue(diagnosticDescription);
  if (!diagnosticIsAbsent && !diagnosticIsComplete) {
    throw new TypeError("Stored production diagnostic fields are inconsistent.");
  }

  const artifactId = value.artifact_id;
  if (artifactId !== null && !stringValue(artifactId)) {
    throw new TypeError("Stored artifact_id must be null or a string.");
  }

  const state = parseProductionState(value.state);
  if (
    (state === ProductionJobState.Succeeded) !== (artifactId !== null)
  ) {
    throw new TypeError("Stored production state and artifact reference are inconsistent.");
  }

  return {
    jobId: requiredString(value, "job_id"),
    ownerAccountId: requiredString(value, "owner_account_id"),
    projectId: requiredString(value, "project_id"),
    capturedRevisionId: requiredString(value, "captured_revision_id"),
    settings,
    submittedAtUtc: requiredString(value, "submitted_at_utc"),
    state,
    attemptCount,
    progress: rawProgress,
    idempotencyKey,
    idempotencyFingerprint,
    idempotencyAcceptedAtUtc:
      idempotencyAcceptedAtUtc === null
        ? null
        : requiredString(value, "idempotency_accepted_at_utc"),
    diagnosticCorrelationId: diagnosticIsAbsent
      ? null
      : requiredString(value, "diagnostic_correlation_id"),
    diagnosticOccurredAtUtc: diagnosticIsAbsent
      ? null
      : requiredString(value, "diagnostic_occurred_at_utc"),
    diagnosticAttempt: diagnosticIsAbsent
      ? null
      : requiredNumber(value, "diagnostic_attempt"),
    diagnosticDescription: diagnosticIsAbsent
      ? null
      : requiredString(value, "diagnostic_description"),
    artifactId,
  };
}

function parseRevisionRow(value: unknown): Omit<RevisionRow, "composition"> & {
  compositionJson: string;
} {
  if (!isRecord(value)) {
    throw new TypeError("SQLite returned an invalid project revision row.");
  }

  const revisionNumber = requiredNumber(value, "revision_number");
  if (!integer(revisionNumber) || revisionNumber < 1) {
    throw new TypeError("Stored project revision number is invalid.");
  }

  return {
    revisionId: requiredString(value, "revision_id"),
    projectId: requiredString(value, "project_id"),
    ownerAccountId: requiredString(value, "owner_account_id"),
    revisionNumber,
    createdAtUtc: requiredString(value, "created_at_utc"),
    compositionJson: requiredString(value, "composition_json"),
  };
}

function parseSourceRow(value: unknown): SourceRow {
  if (!isRecord(value)) {
    throw new TypeError("SQLite returned an invalid media source row.");
  }

  const metadata = parseJson(requiredString(value, "metadata_json"));
  if (!isSourceMetadata(metadata)) {
    throw new TypeError("Stored source metadata does not match SourceMediaMetadata.");
  }

  return {
    sourceId: requiredString(value, "source_id"),
    ownerAccountId: requiredString(value, "owner_account_id"),
    filename: requiredString(value, "filename"),
    byteSize: requiredNumber(value, "byte_size"),
    sha256Hex: requiredString(value, "sha256_hex"),
    metadata,
    storageObjectId: requiredString(value, "storage_object_id"),
  };
}

export class ProductionJobLifecycleDataAccessManager_A {
  private readonly connection: SQLiteConnection;

  constructor(
    connectivityProvider: SqliteConnectivityProvider_A,
    private readonly transactionScope: SqliteTransactionScope_A,
  ) {
    this.connection = connectivityProvider.getConnection();
  }

  /**
   * Startup recovery converts interrupted processing rows back to the existing
   * queued state. It preserves job identity, captured revision, settings,
   * attempt count, and submission time.
   */
  async listRecoverableJobs(): Promise<DurableProductionJobLifecycleEntity[]> {
    // 
    return this.transactionScope.run(() => {
      const interruptedRows: unknown[] = this.connection
        .prepare(
          `SELECT job_id, owner_account_id, project_id, captured_revision_id,
                  settings_json, submitted_at_utc, state, attempt_count, progress,
                  idempotency_key, idempotency_fingerprint, idempotency_accepted_at_utc,
                  diagnostic_correlation_id, diagnostic_occurred_at_utc,
                  diagnostic_attempt, diagnostic_description, artifact_id
           FROM production_jobs
           WHERE state = ?`,
        )
        .all(ProductionJobState.Processing);

      const requeue = this.connection.prepare(
        `UPDATE production_jobs
         SET state = ?
         WHERE job_id = ? AND state = ? AND attempt_count = ?`,
      );

      for (const rawRow of interruptedRows) {
        const row = parseJobRow(rawRow);
        if (
          row.attemptCount < 3 &&
          ProductionJobLifecycleStateMachine.canTransitionProductionJob(
            row.state,
            ProductionJobState.Queued,
            row.attemptCount,
            true,
          )
        ) {
          requeue.run(
            ProductionJobState.Queued,
            row.jobId,
            ProductionJobState.Processing,
            row.attemptCount,
          );
        }
      }

      const rows: unknown[] = this.connection
        .prepare(
          `SELECT job_id, owner_account_id, project_id, captured_revision_id,
                  settings_json, submitted_at_utc, state, attempt_count, progress,
                  idempotency_key, idempotency_fingerprint, idempotency_accepted_at_utc,
                  diagnostic_correlation_id, diagnostic_occurred_at_utc,
                  diagnostic_attempt, diagnostic_description, artifact_id
           FROM production_jobs
           WHERE state = ?
              OR (state = ? AND attempt_count >= 3)
           ORDER BY submitted_at_utc ASC, job_id ASC`,
        )
        .all(ProductionJobState.Queued, ProductionJobState.Processing);

      return rows.map((rawRow) => this.toLifecycleEntity(parseJobRow(rawRow)));
    });
  }

  async loadRecoverableJobs(): Promise<DurableProductionJobLifecycleEntity[]> {
    return this.listRecoverableJobs();
  }

  async claimNextEligibleJob(
    installationProcessingLimit: 3 = 3,
  ): Promise<DurableProductionJobLifecycleEntity | null> {
    // 
    if (installationProcessingLimit !== 3) {
      throw new RangeError("The installation processing limit is fixed at three.");
    }

    return this.transactionScope.run(() => {
      const countRow = this.connection
        .prepare(
          "SELECT COUNT(*) AS processing_count FROM production_jobs WHERE state = ?",
        )
        .get(ProductionJobState.Processing);
      if (!isRecord(countRow) || !integer(countRow.processing_count)) {
        throw new TypeError("SQLite returned an invalid processing-job count.");
      }
      if (countRow.processing_count >= installationProcessingLimit) {
        return null;
      }

      const candidateValue: unknown = this.connection
        .prepare(
          `SELECT job_id, owner_account_id, project_id, captured_revision_id,
                  settings_json, submitted_at_utc, state, attempt_count, progress,
                  idempotency_key, idempotency_fingerprint, idempotency_accepted_at_utc,
                  diagnostic_correlation_id, diagnostic_occurred_at_utc,
                  diagnostic_attempt, diagnostic_description, artifact_id
           FROM production_jobs
           WHERE state = ? AND attempt_count < 3
           ORDER BY submitted_at_utc ASC, job_id ASC
           LIMIT 1`,
        )
        .get(ProductionJobState.Queued);

      if (candidateValue === undefined) {
        return null;
      }

      const candidate = parseJobRow(candidateValue);
      if (
        !ProductionJobLifecycleStateMachine.canTransitionProductionJob(
          candidate.state,
          ProductionJobState.Processing,
          candidate.attemptCount,
          false,
        )
      ) {
        return null;
      }

      const changed = this.connection
        .prepare(
          `UPDATE production_jobs
           SET state = ?
           WHERE job_id = ? AND state = ? AND attempt_count = ?`,
        )
        .run(
          ProductionJobState.Processing,
          candidate.jobId,
          ProductionJobState.Queued,
          candidate.attemptCount,
        ).changes;

      if (changed !== 1) {
        return null;
      }

      const claimed = this.readJobRow(candidate.jobId);
      if (claimed === null) {
        throw new Error("A committed production claim could not be read back.");
      }
      return this.toLifecycleEntity(claimed);
    });
  }

  async selectNextEligibleJob(): Promise<DurableProductionJobLifecycleEntity | null> {
    // 
    const countRow = this.connection
      .prepare(
        "SELECT COUNT(*) AS processing_count FROM production_jobs WHERE state = ?",
      )
      .get(ProductionJobState.Processing);
    if (!isRecord(countRow) || !integer(countRow.processing_count)) {
      throw new TypeError("SQLite returned an invalid processing-job count.");
    }
    if (countRow.processing_count >= 3) {
      return null;
    }

    const row: unknown = this.connection
      .prepare(
        `SELECT job_id, owner_account_id, project_id, captured_revision_id,
                settings_json, submitted_at_utc, state, attempt_count, progress,
                idempotency_key, idempotency_fingerprint, idempotency_accepted_at_utc,
                diagnostic_correlation_id, diagnostic_occurred_at_utc,
                diagnostic_attempt, diagnostic_description, artifact_id
         FROM production_jobs
         WHERE state = ? AND attempt_count < 3
         ORDER BY submitted_at_utc ASC, job_id ASC
         LIMIT 1`,
      )
      .get(ProductionJobState.Queued);

    return row === undefined
      ? null
      : this.toLifecycleEntity(parseJobRow(row));
  }

  async claimJob(
    jobId: string,
  ): Promise<DurableProductionJobLifecycleEntity | null> {
    if (typeof jobId !== "string" || jobId.length === 0) {
      throw new TypeError("A durable production job ID is required for claiming.");
    }

    return this.transactionScope.run(() => {
      const countRow = this.connection
        .prepare(
          "SELECT COUNT(*) AS processing_count FROM production_jobs WHERE state = ?",
        )
        .get(ProductionJobState.Processing);
      if (!isRecord(countRow) || !integer(countRow.processing_count)) {
        throw new TypeError("SQLite returned an invalid processing-job count.");
      }
      if (countRow.processing_count >= 3) {
        return null;
      }

      const candidateValue: unknown = this.connection
        .prepare(
          `SELECT job_id, owner_account_id, project_id, captured_revision_id,
                  settings_json, submitted_at_utc, state, attempt_count, progress,
                  idempotency_key, idempotency_fingerprint, idempotency_accepted_at_utc,
                  diagnostic_correlation_id, diagnostic_occurred_at_utc,
                  diagnostic_attempt, diagnostic_description, artifact_id
           FROM production_jobs
           WHERE state = ? AND attempt_count < 3
           ORDER BY submitted_at_utc ASC, job_id ASC
           LIMIT 1`,
        )
        .get(ProductionJobState.Queued);

      if (candidateValue === undefined) {
        return null;
      }

      const candidate = parseJobRow(candidateValue);
      if (
        candidate.jobId !== jobId ||
        !ProductionJobLifecycleStateMachine.canTransitionProductionJob(
          candidate.state,
          ProductionJobState.Processing,
          candidate.attemptCount,
          false,
        )
      ) {
        return null;
      }

      const changed = this.connection
        .prepare(
          `UPDATE production_jobs
           SET state = ?
           WHERE job_id = ? AND state = ? AND attempt_count = ?`,
        )
        .run(
          ProductionJobState.Processing,
          candidate.jobId,
          ProductionJobState.Queued,
          candidate.attemptCount,
        ).changes;
      if (changed !== 1) {
        return null;
      }

      const claimed = this.readJobRow(candidate.jobId);
      if (claimed === null) {
        throw new Error("A committed targeted production claim could not be read back.");
      }
      return this.toLifecycleEntity(claimed);
    });
  }

  async loadCapturedInputs(
    jobId: string,
  ): Promise<{
    job: DurableProductionJobLifecycleEntity;
    revision: ImmutableProjectRevisionEntity;
    sources: OwnedSourceMediaEntity[];
  } | null> {
    // 
    const jobRow = this.readJobRow(jobId);
    if (jobRow === null) {
      return null;
    }

    const revisionRowValue: unknown = this.connection
      .prepare(
        `SELECT revision_id, project_id, owner_account_id, revision_number,
                created_at_utc, composition_json
         FROM project_revisions
         WHERE revision_id = ? AND project_id = ? AND owner_account_id = ?`,
      )
      .get(jobRow.capturedRevisionId, jobRow.projectId, jobRow.ownerAccountId);

    if (revisionRowValue === undefined) {
      return null;
    }

    const storedRevision = parseRevisionRow(revisionRowValue);
    const compositionValue = parseJson(storedRevision.compositionJson);
    if (!isComposition(compositionValue)) {
      throw new TypeError(
        "Stored captured composition does not match ProjectCompositionConsistencyAggregate.",
      );
    }

    const sourceIds = this.sourceIdsForRevision(
      storedRevision.revisionId,
      storedRevision.projectId,
      storedRevision.ownerAccountId,
    );

    const revision: ImmutableProjectRevisionEntity = {
      revisionId: storedRevision.revisionId,
      projectId: storedRevision.projectId,
      revisionNumber: storedRevision.revisionNumber,
      createdAtUtc: storedRevision.createdAtUtc,
      composition: compositionValue,
      sourceIds,
    };

    const sources: OwnedSourceMediaEntity[] = [];
    for (const sourceId of sourceIds) {
      const sourceValue: unknown = this.connection
        .prepare(
          `SELECT source_id, owner_account_id, filename, byte_size, sha256_hex,
                  metadata_json, storage_object_id
           FROM media_sources
           WHERE source_id = ? AND owner_account_id = ?`,
        )
        .get(sourceId, jobRow.ownerAccountId);

      if (sourceValue === undefined) {
        return null;
      }

      const source = parseSourceRow(sourceValue);
      sources.push({
        sourceId: source.sourceId,
        ownerAccountId: source.ownerAccountId,
        filename: source.filename,
        byteSize: source.byteSize,
        sha256Hex: source.sha256Hex,
        metadata: source.metadata,
        storageObjectId: source.storageObjectId,
      });
    }

    return {
      job: this.toLifecycleEntity(jobRow, sourceIds),
      revision,
      sources,
    };
  }

  async updateProgress(
    jobId: string,
    attempt: number,
    progress: number | null,
  ): Promise<boolean> {
    // 
    return this.persistProgressCheckpoint(jobId, attempt, progress);
  }

  async checkpointAttemptProgress(
    jobId: string,
    attempt: number,
    progress: number | null,
  ): Promise<boolean> {
    // 
    return this.persistProgressCheckpoint(jobId, attempt, progress);
  }

  async persistProgressCheckpoint(
    jobId: string,
    attempt: number,
    progress: number | null,
  ): Promise<boolean> {
    // 
    this.validateAttempt(attempt);
    if (
      progress !== null &&
      (!finiteNumber(progress) || progress < 0 || progress > 1)
    ) {
      throw new RangeError("Progress must be null or a fraction from zero through one.");
    }

    return this.transactionScope.run(() => {
      const current = this.readJobRow(jobId);
      if (
        current === null ||
        current.state !== ProductionJobState.Processing ||
        current.attemptCount !== attempt
      ) {
        return false;
      }

      const changed = this.connection
        .prepare(
          `UPDATE production_jobs
           SET progress = ?
           WHERE job_id = ? AND state = ? AND attempt_count = ?`,
        )
        .run(progress, jobId, ProductionJobState.Processing, attempt).changes;
      return changed === 1;
    });
  }

  async recordAttemptStart(jobId: string, attempt: number): Promise<boolean> {
    // 
    this.validateAttempt(attempt);

    return this.transactionScope.run(() => {
      const current = this.readJobRow(jobId);
      if (
        current === null ||
        current.state !== ProductionJobState.Processing ||
        current.attemptCount + 1 !== attempt
      ) {
        return false;
      }

      const changed = this.connection
        .prepare(
          `UPDATE production_jobs
           SET attempt_count = ?
           WHERE job_id = ? AND state = ? AND attempt_count = ?`,
        )
        .run(
          attempt,
          jobId,
          ProductionJobState.Processing,
          current.attemptCount,
        ).changes;
      return changed === 1;
    });
  }

  async makeRetryEligible(jobId: string, attempt: number): Promise<boolean> {
    // 
    return this.markRetryEligible(jobId, attempt, true);
  }

  async markRetryable(jobId: string, attempt: number): Promise<boolean> {
    // 
    return this.markRetryEligible(jobId, attempt, true);
  }

  async markRetryEligible(
    jobId: string,
    attempt: number,
    retryable = true,
  ): Promise<boolean> {
    // 
    this.validateAttempt(attempt);
    if (!retryable || attempt >= 3) {
      return false;
    }

    return this.transactionScope.run(() => {
      const current = this.readJobRow(jobId);
      if (
        current === null ||
        current.state !== ProductionJobState.Processing ||
        current.attemptCount !== attempt ||
        !ProductionJobLifecycleStateMachine.canTransitionProductionJob(
          current.state,
          ProductionJobState.Queued,
          current.attemptCount,
          retryable,
        )
      ) {
        return false;
      }

      const changed = this.connection
        .prepare(
          `UPDATE production_jobs
           SET state = ?
           WHERE job_id = ? AND state = ? AND attempt_count = ?`,
        )
        .run(
          ProductionJobState.Queued,
          jobId,
          ProductionJobState.Processing,
          attempt,
        ).changes;
      return changed === 1;
    });
  }

  async persistTerminalFailure(
    jobId: string,
    attempt: number,
    diagnostic: ProductionFailureDiagnostic,
  ): Promise<DurableProductionJobLifecycleEntity | null> {
    // 
    return this.commitTerminalOutcome({
      jobId,
      attempt,
      state: ProductionJobState.Failed,
      diagnostic,
    });
  }

  async commitTerminalFailure(
    jobId: string,
    attempt: number,
    diagnostic: ProductionFailureDiagnostic,
  ): Promise<DurableProductionJobLifecycleEntity | null> {
    // 
    return this.persistTerminalFailure(jobId, attempt, diagnostic);
  }

  async readCurrentJob(
    jobId: string,
  ): Promise<DurableProductionJobLifecycleEntity | null> {
    // 
    const row = this.readJobRow(jobId);
    return row === null ? null : this.toLifecycleEntity(row);
  }

  async commitTerminalOutcome(input: {
    jobId: string;
    attempt: number;
    state: ProductionJobState;
    finalizedStorageObjectId?: string;
    artifactRevisionId?: string;
    diagnostic?: ProductionFailureDiagnostic;
  }): Promise<DurableProductionJobLifecycleEntity | null> {
    // 
    this.validateAttempt(input.attempt);

    if (
      input.state !== ProductionJobState.Succeeded &&
      input.state !== ProductionJobState.Failed &&
      input.state !== ProductionJobState.Canceled
    ) {
      throw new TypeError("A terminal outcome must be succeeded, failed, or canceled.");
    }

    if (input.state === ProductionJobState.Succeeded) {
      if (
        input.finalizedStorageObjectId === undefined ||
        input.finalizedStorageObjectId.length === 0
      ) {
        throw new TypeError(
          "A successful terminal outcome requires a finalized storage object ID.",
        );
      }
      if (
        input.artifactRevisionId === undefined ||
        input.artifactRevisionId.length === 0
      ) {
        throw new TypeError(
          "A successful terminal outcome requires the captured artifact revision ID.",
        );
      }
    } else if (input.finalizedStorageObjectId !== undefined) {
      throw new TypeError(
        "Failed and canceled outcomes cannot include a finalized artifact.",
      );
    } else if (input.artifactRevisionId !== undefined) {
      throw new TypeError(
        "Failed and canceled outcomes cannot include artifact provenance.",
      );
    }

    if (
      input.diagnostic !== undefined &&
      input.diagnostic.attempt !== input.attempt
    ) {
      throw new TypeError("The diagnostic must belong to the terminal attempt.");
    }

    return this.transactionScope.run(() => {
      const current = this.readJobRow(input.jobId);
      if (current === null) {
        return null;
      }

      if (
        current.state === ProductionJobState.Succeeded ||
        current.state === ProductionJobState.Failed ||
        current.state === ProductionJobState.Canceled
      ) {
        return this.toLifecycleEntity(current);
      }

      if (
        current.attemptCount !== input.attempt ||
        (input.state === ProductionJobState.Succeeded &&
          input.artifactRevisionId !== current.capturedRevisionId) ||
        !ProductionJobLifecycleStateMachine.canTransitionProductionJob(
          current.state,
          input.state,
          current.attemptCount,
          false,
        )
      ) {
        return null;
      }

      // The finalized store identity is also the canonical artifact ID. This
      // terminal row update binds it to this job, attempt, and captured revision.
      const artifactId =
        input.state === ProductionJobState.Succeeded
          ? input.finalizedStorageObjectId
          : undefined;
      const diagnostic = input.diagnostic;
      const changed = this.connection
        .prepare(
          `UPDATE production_jobs
           SET state = ?,
               artifact_id = ?,
               diagnostic_correlation_id = ?,
               diagnostic_occurred_at_utc = ?,
               diagnostic_attempt = ?,
               diagnostic_description = ?
           WHERE job_id = ? AND state = ? AND attempt_count = ?
             AND captured_revision_id = ?`,
        )
        .run(
          input.state,
          artifactId ?? null,
          diagnostic?.correlationId ?? null,
          diagnostic?.occurredAtUtc ?? null,
          diagnostic?.attempt ?? null,
          diagnostic?.description ?? null,
          input.jobId,
          current.state,
          input.attempt,
          current.capturedRevisionId,
        ).changes;

      if (changed !== 1) {
        return null;
      }

      const committed = this.readJobRow(input.jobId);
      return committed === null ? null : this.toLifecycleEntity(committed);
    });
  }

  async persistTerminalOutcome(input: {
    jobId: string;
    attempt: number;
    state: ProductionJobState;
    finalizedStorageObjectId?: string;
    artifactRevisionId?: string;
    diagnostic?: ProductionFailureDiagnostic;
  }): Promise<DurableProductionJobLifecycleEntity | null> {
    // 
    return this.commitTerminalOutcome(input);
  }

  async persistDiagnostic(
    jobId: string,
    attempt: number,
    diagnostic: ProductionFailureDiagnostic,
  ): Promise<boolean> {
    // Independent diagnostic writes are intentionally unsupported. The worker
    // persists a diagnostic together with its terminal outcome in one commit.
    void jobId;
    void attempt;
    void diagnostic;
    throw new Error(
      "A diagnostic cannot be persisted independently of a declared lifecycle operation.",
    );
  }

  private validateAttempt(attempt: number): void {
    if (!Number.isInteger(attempt) || attempt < 1 || attempt > 3) {
      throw new RangeError("Attempt must be an integer from one through three.");
    }
  }

  private readJobRow(jobId: string): JobRow | null {
    const row: unknown = this.connection
      .prepare(
        `SELECT job_id, owner_account_id, project_id, captured_revision_id,
                settings_json, submitted_at_utc, state, attempt_count, progress,
                idempotency_key, idempotency_fingerprint, idempotency_accepted_at_utc,
                diagnostic_correlation_id, diagnostic_occurred_at_utc,
                diagnostic_attempt, diagnostic_description, artifact_id
         FROM production_jobs
         WHERE job_id = ?`,
      )
      .get(jobId);

    return row === undefined ? null : parseJobRow(row);
  }

  private sourceIdsForRevision(
    revisionId: string,
    projectId: string,
    ownerAccountId: string,
  ): string[] {
    const rows: unknown[] = this.connection
      .prepare(
        `SELECT source_id
         FROM project_revision_sources
         WHERE revision_id = ? AND project_id = ? AND owner_account_id = ?
         ORDER BY source_id ASC`,
      )
      .all(revisionId, projectId, ownerAccountId);

    return rows.map((value) => {
      if (!isRecord(value) || !stringValue(value.source_id)) {
        throw new TypeError("SQLite returned an invalid revision source association.");
      }
      return value.source_id;
    });
  }

  private toLifecycleEntity(
    row: JobRow,
    sourceIds?: string[],
  ): DurableProductionJobLifecycleEntity {
    let idempotency: ProductionIdempotencyBinding | undefined;
    if (row.idempotencyKey !== null) {
      if (
        row.idempotencyFingerprint === null ||
        row.idempotencyAcceptedAtUtc === null
      ) {
        throw new TypeError("The stored idempotency binding is incomplete.");
      }
      idempotency = {
        key: row.idempotencyKey,
        canonicalRequestFingerprint: row.idempotencyFingerprint,
        acceptedAtUtc: row.idempotencyAcceptedAtUtc,
      };
    }

    const entity: DurableProductionJobLifecycleEntity = {
      jobId: row.jobId,
      ownerAccountId: row.ownerAccountId,
      projectId: row.projectId,
      capturedRevisionId: row.capturedRevisionId,
      capturedSourceIds:
        sourceIds ??
        this.sourceIdsForRevision(
          row.capturedRevisionId,
          row.projectId,
          row.ownerAccountId,
        ),
      settings: row.settings,
      submittedAtUtc: row.submittedAtUtc,
      state: row.state,
      attemptCount: row.attemptCount,
      progress: row.progress,
    };

    if (idempotency !== undefined) {
      entity.idempotency = idempotency;
    }

    if (row.diagnosticCorrelationId !== null) {
      entity.diagnostic = {
        correlationId: row.diagnosticCorrelationId,
        occurredAtUtc: row.diagnosticOccurredAtUtc as string,
        attempt: row.diagnosticAttempt as number,
        description: row.diagnosticDescription as string,
      };
    }

    if (row.artifactId !== null) {
      entity.artifactId = row.artifactId;
    }

    return entity;
  }
}

// 
