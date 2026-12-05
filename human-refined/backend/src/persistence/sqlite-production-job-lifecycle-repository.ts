import type {
  DurableProductionJobLifecycleEntity,
  ProductionFailureDiagnostic,
  ProductionSettings,
} from "../domain/production";
import { ProductionJobState } from "../domain/enums";
import { ProductionJobLifecycleStateMachine } from "../domain/productionJobLifecycleStateMachine";
import type { SqliteServerProductionJobLifecycleRepository } from "./repositories";
import type { SqliteConnectivityProvider } from "./sqlite-connectivity-provider";
import type { SqliteTransactionScope } from "./sqlite-transaction-scope";

interface ProductionJobRow {
  job_id: string;
  owner_account_id: string;
  project_id: string;
  captured_revision_id: string;
  settings_json: string;
  submitted_at_utc: string;
  state: string;
  attempt_count: number;
  progress: number | null;
  idempotency_key: string | null;
  idempotency_fingerprint: string | null;
  idempotency_accepted_at_utc: string | null;
  diagnostic_correlation_id: string | null;
  diagnostic_occurred_at_utc: string | null;
  diagnostic_attempt: number | null;
  diagnostic_description: string | null;
  artifact_id: string | null;
}

const productionJobColumns = `
  job_id, owner_account_id, project_id, captured_revision_id,
  settings_json, submitted_at_utc, state, attempt_count, progress,
  idempotency_key, idempotency_fingerprint, idempotency_accepted_at_utc,
  diagnostic_correlation_id, diagnostic_occurred_at_utc,
  diagnostic_attempt, diagnostic_description, artifact_id`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeSettings(serialized: string): ProductionSettings {
  let value: unknown;
  try {
    value = JSON.parse(serialized);
  } catch {
    throw new TypeError("Persisted production settings are invalid.");
  }

  if (
    !isRecord(value) ||
    typeof value.outputFilename !== "string" ||
    value.outputFilename.trim().length === 0 ||
    !isRecord(value.resolution) ||
    value.resolution.width !== 1280 ||
    value.resolution.height !== 720 ||
    (value.frameRate !== 24 && value.frameRate !== 25 && value.frameRate !== 30) ||
    (value.quality !== "draft" &&
      value.quality !== "balanced" &&
      value.quality !== "high_quality")
  ) {
    throw new TypeError("Persisted production settings are invalid.");
  }

  return {
    outputFilename: value.outputFilename,
    resolution: { width: 1280, height: 720 },
    frameRate: value.frameRate,
    quality: value.quality,
  };
}

function decodeState(value: string): ProductionJobState {
  if (
    value !== ProductionJobState.Queued &&
    value !== ProductionJobState.Processing &&
    value !== ProductionJobState.Succeeded &&
    value !== ProductionJobState.Failed &&
    value !== ProductionJobState.Canceled
  ) {
    throw new TypeError("Persisted production job state is invalid.");
  }
  return value;
}

export class SqliteProductionJobLifecycleRepository
  implements SqliteServerProductionJobLifecycleRepository
{
  constructor(
    private readonly sqliteConnectivityProvider: SqliteConnectivityProvider,
  ) {}

  async listOwnedJobsForProject(
    ownerAccountId: string,
    projectId: string,
  ): Promise<DurableProductionJobLifecycleEntity[]> {
    const rows = this.sqliteConnectivityProvider
      .getConnection()
      .prepare<[string, string], ProductionJobRow>(`
        SELECT ${productionJobColumns}
        FROM production_jobs
        WHERE owner_account_id = ? AND project_id = ?
        ORDER BY submitted_at_utc DESC, job_id ASC
      `)
      .all(ownerAccountId, projectId);
    return Promise.all(rows.map((row) => this.toEntity(row)));
  }

  async findOwnedJob(
    ownerAccountId: string,
    jobId: string,
  ): Promise<DurableProductionJobLifecycleEntity | null> {
    const row = this.sqliteConnectivityProvider
      .getConnection()
      .prepare<[string, string], ProductionJobRow>(`
        SELECT ${productionJobColumns}
        FROM production_jobs
        WHERE owner_account_id = ? AND job_id = ?
      `)
      .get(ownerAccountId, jobId);
    return row === undefined ? null : this.toEntity(row);
  }

  async findJobById(
    jobId: string,
  ): Promise<DurableProductionJobLifecycleEntity | null> {
    const row = this.sqliteConnectivityProvider
      .getConnection()
      .prepare<[string], ProductionJobRow>(`
        SELECT ${productionJobColumns}
        FROM production_jobs
        WHERE job_id = ?
      `)
      .get(jobId);
    return row === undefined ? null : this.toEntity(row);
  }

  async hasPendingSourceReference(
    ownerAccountId: string,
    sourceId: string,
  ): Promise<boolean> {
    const row = this.sqliteConnectivityProvider
      .getConnection()
      .prepare<[string, string, string, string], { pending: number }>(`
        SELECT EXISTS (
          SELECT 1
          FROM production_jobs AS jobs
          INNER JOIN project_revision_sources AS sources
            ON sources.revision_id = jobs.captured_revision_id
           AND sources.project_id = jobs.project_id
           AND sources.owner_account_id = jobs.owner_account_id
          WHERE jobs.owner_account_id = ?
            AND jobs.state IN (?, ?)
            AND sources.source_id = ?
        ) AS pending
      `)
      .get(
        ownerAccountId,
        ProductionJobState.Queued,
        ProductionJobState.Processing,
        sourceId,
      );
    return row?.pending === 1;
  }

  async findByOwnerAndIdempotencyKey(
    ownerAccountId: string,
    key: string,
  ): Promise<DurableProductionJobLifecycleEntity | null> {
    const row = this.sqliteConnectivityProvider
      .getConnection()
      .prepare<[string, string], ProductionJobRow>(`
        SELECT ${productionJobColumns}
        FROM production_jobs
        WHERE owner_account_id = ? AND idempotency_key = ?
      `)
      .get(ownerAccountId, key);
    return row === undefined ? null : this.toEntity(row);
  }

  async insertQueuedJobWithinAccountLimit(
    job: DurableProductionJobLifecycleEntity,
  ): Promise<"inserted" | "idempotency_key_exists" | "account_limit_reached"> {
    if (job.state !== ProductionJobState.Queued) {
      throw new TypeError("A new production job must be queued.");
    }

    const connection = this.sqliteConnectivityProvider.getConnection();
    const associatedSources = connection
      .prepare<[string, string, string], { source_id: string }>(`
        SELECT source_id
        FROM project_revision_sources
        WHERE revision_id = ? AND project_id = ? AND owner_account_id = ?
        ORDER BY source_id ASC
      `)
      .all(job.capturedRevisionId, job.projectId, job.ownerAccountId)
      .map((row) => row.source_id);
    const capturedSources = [...job.capturedSourceIds].sort();
    if (
      associatedSources.length !== capturedSources.length ||
      associatedSources.some((sourceId, index) => sourceId !== capturedSources[index])
    ) {
      throw new Error("Captured production sources do not match the immutable revision.");
    }

    try {
      const result = connection
        .prepare<
          [
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string | null,
            string | null,
          ]
        >(
          `INSERT INTO production_jobs (
             job_id, owner_account_id, project_id, captured_revision_id,
             settings_json, submitted_at_utc, state, idempotency_key,
             idempotency_fingerprint
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          job.jobId,
          job.ownerAccountId,
          job.projectId,
          job.capturedRevisionId,
          JSON.stringify(job.settings),
          job.submittedAtUtc,
          ProductionJobState.Queued,
          job.idempotency?.key ?? null,
          job.idempotency?.canonicalRequestFingerprint ?? null,
        );
      if (result.changes !== 1) {
        throw new Error("The queued production job was not inserted.");
      }
      return "inserted";
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("production_job_limit_exceeded")) {
        return "account_limit_reached";
      }
      if (
        message.includes(
          "UNIQUE constraint failed: production_jobs.owner_account_id, production_jobs.idempotency_key",
        )
      ) {
        return "idempotency_key_exists";
      }
      throw error;
    }
  }

  async cancelIfQueuedOrProcessing(
    ownerAccountId: string,
    jobId: string,
  ): Promise<boolean> {
    const result = this.sqliteConnectivityProvider
      .getConnection()
      .prepare<[string, string, string, string, string]>(`
        UPDATE production_jobs
        SET state = ?
        WHERE owner_account_id = ? AND job_id = ? AND state IN (?, ?)
      `)
      .run(
        ProductionJobState.Canceled,
        ownerAccountId,
        jobId,
        ProductionJobState.Queued,
        ProductionJobState.Processing,
      );
    return result.changes === 1;
  }

  async commitTerminalOutcome(input: {
    jobId: string;
    attempt: number;
    state: "succeeded" | "failed" | "canceled";
    artifactId?: string;
    diagnostic?: ProductionFailureDiagnostic;
  }): Promise<DurableProductionJobLifecycleEntity | null> {
    const terminalState = decodeState(input.state);
    if (
      terminalState !== ProductionJobState.Succeeded &&
      terminalState !== ProductionJobState.Failed &&
      terminalState !== ProductionJobState.Canceled
    ) {
      throw new TypeError("A terminal outcome must be succeeded, failed, or canceled.");
    }
    if (!Number.isInteger(input.attempt) || input.attempt < 1 || input.attempt > 3) {
      throw new RangeError("Attempt must be an integer from one through three.");
    }
    if (
      (terminalState === ProductionJobState.Succeeded && !input.artifactId) ||
      (terminalState !== ProductionJobState.Succeeded && input.artifactId !== undefined)
    ) {
      throw new TypeError("The terminal artifact does not match the proposed outcome.");
    }
    if (input.diagnostic !== undefined && input.diagnostic.attempt !== input.attempt) {
      throw new TypeError("The diagnostic must belong to the terminal attempt.");
    }

    const current = await this.findJobById(input.jobId);
    if (current === null) {
      return null;
    }
    if (
      current.state === ProductionJobState.Succeeded ||
      current.state === ProductionJobState.Failed ||
      current.state === ProductionJobState.Canceled
    ) {
      return current;
    }
    if (
      current.attemptCount !== input.attempt ||
      !ProductionJobLifecycleStateMachine.canTransitionProductionJob(
        current.state,
        terminalState,
        current.attemptCount,
        false,
      )
    ) {
      return null;
    }

    const diagnostic = input.diagnostic;
    const result = this.sqliteConnectivityProvider
      .getConnection()
      .prepare<
        [
          string,
          string | null,
          string | null,
          string | null,
          number | null,
          string | null,
          string,
          string,
          number,
        ]
      >(
        `UPDATE production_jobs
         SET state = ?, artifact_id = ?,
             diagnostic_correlation_id = ?, diagnostic_occurred_at_utc = ?,
             diagnostic_attempt = ?, diagnostic_description = ?
         WHERE job_id = ? AND state = ? AND attempt_count = ?`,
      )
      .run(
        terminalState,
        input.artifactId ?? null,
        diagnostic?.correlationId ?? null,
        diagnostic?.occurredAtUtc ?? null,
        diagnostic?.attempt ?? null,
        diagnostic?.description ?? null,
        input.jobId,
        current.state,
        input.attempt,
      );
    if (result.changes !== 1) {
      return null;
    }
    return this.findJobById(input.jobId);
  }

  private async toEntity(
    row: ProductionJobRow,
  ): Promise<DurableProductionJobLifecycleEntity> {
    if (
      !Number.isInteger(row.attempt_count) ||
      row.attempt_count < 0 ||
      row.attempt_count > 3 ||
      (row.progress !== null &&
        (!Number.isFinite(row.progress) || row.progress < 0 || row.progress > 1))
    ) {
      throw new TypeError("Persisted production job progress is invalid.");
    }

    const sourceRows = this.sqliteConnectivityProvider
      .getConnection()
      .prepare<[string, string, string], { source_id: string }>(`
        SELECT source_id
        FROM project_revision_sources
        WHERE revision_id = ? AND project_id = ? AND owner_account_id = ?
        ORDER BY source_id ASC
      `)
      .all(row.captured_revision_id, row.project_id, row.owner_account_id);

    let idempotency: DurableProductionJobLifecycleEntity["idempotency"];
    if (row.idempotency_key !== null) {
      if (
        row.idempotency_fingerprint === null ||
        row.idempotency_accepted_at_utc !== row.submitted_at_utc
      ) {
        throw new TypeError("Persisted production idempotency data is invalid.");
      }
      idempotency = {
        key: row.idempotency_key,
        canonicalRequestFingerprint: row.idempotency_fingerprint,
        acceptedAtUtc: row.idempotency_accepted_at_utc,
      };
    } else if (
      row.idempotency_fingerprint !== null ||
      row.idempotency_accepted_at_utc !== null
    ) {
      throw new TypeError("Persisted production idempotency data is invalid.");
    }

    const diagnosticFields = [
      row.diagnostic_correlation_id,
      row.diagnostic_occurred_at_utc,
      row.diagnostic_attempt,
      row.diagnostic_description,
    ];
    let diagnostic: ProductionFailureDiagnostic | undefined;
    if (diagnosticFields.some((field) => field !== null)) {
      if (
        row.diagnostic_correlation_id === null ||
        row.diagnostic_occurred_at_utc === null ||
        row.diagnostic_attempt === null ||
        !Number.isInteger(row.diagnostic_attempt) ||
        row.diagnostic_attempt < 1 ||
        row.diagnostic_attempt > 3 ||
        row.diagnostic_description === null
      ) {
        throw new TypeError("Persisted production diagnostic data is invalid.");
      }
      diagnostic = {
        correlationId: row.diagnostic_correlation_id,
        occurredAtUtc: row.diagnostic_occurred_at_utc,
        attempt: row.diagnostic_attempt,
        description: row.diagnostic_description,
      };
    }

    const entity: DurableProductionJobLifecycleEntity = {
      jobId: row.job_id,
      ownerAccountId: row.owner_account_id,
      projectId: row.project_id,
      capturedRevisionId: row.captured_revision_id,
      capturedSourceIds: sourceRows.map((source) => source.source_id),
      settings: decodeSettings(row.settings_json),
      submittedAtUtc: row.submitted_at_utc,
      state: decodeState(row.state),
      attemptCount: row.attempt_count,
      progress: row.progress,
    };
    if (idempotency !== undefined) {
      entity.idempotency = idempotency;
    }
    if (diagnostic !== undefined) {
      entity.diagnostic = diagnostic;
    }
    if (row.artifact_id !== null) {
      entity.artifactId = row.artifact_id;
    }
    return entity;
  }
}

/**
 * Server binding that enforces the transaction boundary owned by the
 * production lifecycle data-access manager.
 */
export class SqliteProductionJobLifecycleRepositoryAdapter extends SqliteProductionJobLifecycleRepository {
  constructor(
    sqliteConnectivityProvider: SqliteConnectivityProvider,
    private readonly transactionScope: SqliteTransactionScope,
  ) {
    super(sqliteConnectivityProvider);
  }

  override async insertQueuedJobWithinAccountLimit(
    job: DurableProductionJobLifecycleEntity,
  ): Promise<"inserted" | "idempotency_key_exists" | "account_limit_reached"> {
    this.transactionScope.assertActiveTransaction();
    return super.insertQueuedJobWithinAccountLimit(job);
  }

  override async commitTerminalOutcome(input: {
    jobId: string;
    attempt: number;
    state: "succeeded" | "failed" | "canceled";
    artifactId?: string;
    diagnostic?: ProductionFailureDiagnostic;
  }): Promise<DurableProductionJobLifecycleEntity | null> {
    this.transactionScope.assertActiveTransaction();
    return super.commitTerminalOutcome(input);
  }
}
