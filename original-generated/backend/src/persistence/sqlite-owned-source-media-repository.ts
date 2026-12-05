import type {
  OwnedSourceMediaEntity,
  SourceMediaMetadata,
} from "../domain/media";
import type { SqliteOwnedSourceMediaRepository } from "./repositories";
import type { SqliteConnectivityProvider } from "./sqlite-connectivity-provider";
import type { SqliteTransactionScope } from "./sqlite-transaction-scope";

interface SourceRow {
  source_id: string;
  owner_account_id: string;
  filename: string;
  byte_size: number;
  sha256_hex: string;
  metadata_json: string;
  storage_object_id: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFrameRate(value: unknown): value is 24 | 25 | 30 {
  return value === 24 || value === 25 || value === 30;
}

function decodeMetadata(serialized: string): SourceMediaMetadata {
  let value: unknown;
  try {
    value = JSON.parse(serialized);
  } catch {
    throw new TypeError("Persisted source metadata is invalid.");
  }
  if (!isRecord(value)) {
    throw new TypeError("Persisted source metadata is invalid.");
  }

  if (value.kind === "video") {
    if (
      typeof value.durationSeconds === "number" &&
      Number.isFinite(value.durationSeconds) && value.durationSeconds > 0 &&
      ((value.width === 640 && value.height === 360) ||
        (value.width === 1280 && value.height === 720)) &&
      isFrameRate(value.frameRate) && typeof value.hasAudio === "boolean"
    ) {
      return {
        kind: "video",
        durationSeconds: value.durationSeconds,
        width: value.width,
        height: value.height,
        frameRate: value.frameRate,
        hasAudio: value.hasAudio,
      };
    }
  } else if (value.kind === "image") {
    if (
      (value.width === 640 && value.height === 360) ||
      (value.width === 1280 && value.height === 720)
    ) {
      return { kind: "image", width: value.width, height: value.height };
    }
  } else if (value.kind === "audio") {
    if (
      typeof value.durationSeconds === "number" &&
      Number.isFinite(value.durationSeconds) && value.durationSeconds > 0 &&
      (value.channels === 1 || value.channels === 2) &&
      (value.sampleRate === 44100 || value.sampleRate === 48000)
    ) {
      return {
        kind: "audio",
        durationSeconds: value.durationSeconds,
        channels: value.channels,
        sampleRate: value.sampleRate,
      };
    }
  }

  throw new TypeError("Persisted source metadata is invalid.");
}

export class SqliteOwnedSourceMediaMetadataRepository
  implements SqliteOwnedSourceMediaRepository
{
  constructor(
    private readonly sqliteConnectivityProvider: SqliteConnectivityProvider,
    private readonly sqliteTransactionScope: SqliteTransactionScope,
  ) {}

  async listReadySourcesByOwner(
    ownerAccountId: string,
  ): Promise<OwnedSourceMediaEntity[]> {
    const rows: SourceRow[] = this.sqliteConnectivityProvider
      .getConnection()
      .prepare<[string], SourceRow>(`
        SELECT source_id, owner_account_id, filename, byte_size, sha256_hex,
               metadata_json, storage_object_id
        FROM media_sources
        WHERE owner_account_id = ?
        ORDER BY filename COLLATE BINARY ASC, source_id COLLATE BINARY ASC
      `)
      .all(ownerAccountId);

    return rows.map((row) => this.toOwnedSource(row));
  }

  async findReadySourceByOwner(
    ownerAccountId: string,
    sourceId: string,
  ): Promise<OwnedSourceMediaEntity | null> {
    const row = this.sqliteConnectivityProvider
      .getConnection()
      .prepare<[string, string], SourceRow>(`
        SELECT source_id, owner_account_id, filename, byte_size, sha256_hex,
               metadata_json, storage_object_id
        FROM media_sources
        WHERE owner_account_id = ? AND source_id = ?
      `)
      .get(ownerAccountId, sourceId);

    return row === undefined ? null : this.toOwnedSource(row);
  }

  async insertReadySourceWithinQuota(
    source: OwnedSourceMediaEntity,
  ): Promise<void> {
    this.sqliteTransactionScope.assertActiveTransaction();
    this.sqliteConnectivityProvider
      .getConnection()
      .prepare<[string, string, string, number, string, string, string]>(`
        INSERT INTO media_sources (
          source_id, owner_account_id, filename, byte_size, sha256_hex,
          metadata_json, storage_object_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        source.sourceId,
        source.ownerAccountId,
        source.filename,
        source.byteSize,
        source.sha256Hex,
        JSON.stringify(source.metadata),
        source.storageObjectId,
      );
  }

  async findOwnedSourceForDeletion(
    ownerAccountId: string,
    sourceId: string,
  ): Promise<{
    source: OwnedSourceMediaEntity;
    hasRetainingReferences: boolean;
  } | null> {
    this.sqliteTransactionScope.assertActiveTransaction();
    const connection = this.sqliteConnectivityProvider.getConnection();
    const row = connection
      .prepare<[string, string], SourceRow>(`
        SELECT source_id, owner_account_id, filename, byte_size, sha256_hex,
               metadata_json, storage_object_id
        FROM media_sources
        WHERE owner_account_id = ? AND source_id = ?
      `)
      .get(ownerAccountId, sourceId);

    if (row === undefined) {
      return null;
    }

    return {
      source: this.toOwnedSource(row),
      hasRetainingReferences: this.hasRetainingReferences(
        connection,
        ownerAccountId,
        sourceId,
      ),
    };
  }

  async deleteSourceMetadataIfUnreferenced(
    ownerAccountId: string,
    sourceId: string,
  ): Promise<"deleted" | "not_found" | "referenced"> {
    this.sqliteTransactionScope.assertActiveTransaction();
    const source = await this.findOwnedSourceForDeletion(ownerAccountId, sourceId);
    if (source === null) {
      return "not_found";
    }
    if (source.hasRetainingReferences) {
      return "referenced";
    }

    const deleted = this.sqliteConnectivityProvider
      .getConnection()
      .prepare<[string, string]>(`
        DELETE FROM media_sources
        WHERE owner_account_id = ? AND source_id = ?
      `)
      .run(ownerAccountId, sourceId);

    return deleted.changes === 1 ? "deleted" : "not_found";
  }

  private toOwnedSource(row: SourceRow): OwnedSourceMediaEntity {
    if (
      !Number.isSafeInteger(row.byte_size) ||
      row.byte_size <= 0 ||
      row.source_id.length === 0 ||
      row.owner_account_id.length === 0 ||
      row.storage_object_id.length === 0 ||
      !/^[0-9a-f]{64}$/.test(row.sha256_hex)
    ) {
      throw new TypeError("Persisted source identity or size is invalid.");
    }

    const metadata = decodeMetadata(row.metadata_json);
    return {
      sourceId: row.source_id,
      ownerAccountId: row.owner_account_id,
      filename: row.filename,
      byteSize: row.byte_size,
      sha256Hex: row.sha256_hex,
      metadata,
      storageObjectId: row.storage_object_id,
    };
  }

  private hasRetainingReferences(
    connection: ReturnType<SqliteConnectivityProvider["getConnection"]>,
    ownerAccountId: string,
    sourceId: string,
  ): boolean {
    const result = connection
      .prepare<
        [string, string, string, string, string, string],
        { retained: number }
      >(`
        SELECT CASE WHEN
          EXISTS (
            SELECT 1
            FROM project_revision_sources
            WHERE owner_account_id = ? AND source_id = ?
          ) OR EXISTS (
            SELECT 1
            FROM template_sources
            WHERE owner_account_id = ? AND source_id = ?
          ) OR EXISTS (
            SELECT 1
            FROM production_jobs AS job
            INNER JOIN project_revision_sources AS source
              ON source.revision_id = job.captured_revision_id
             AND source.project_id = job.project_id
             AND source.owner_account_id = job.owner_account_id
            WHERE job.owner_account_id = ?
              AND job.state IN ('queued', 'processing')
              AND source.source_id = ?
          )
        THEN 1 ELSE 0 END AS retained
      `)
      .get(ownerAccountId, sourceId, ownerAccountId, sourceId, ownerAccountId, sourceId);

    if (result === undefined) {
      throw new Error("Source references are unavailable");
    }

    return result.retained === 1;
  }
}

export {
  SqliteOwnedSourceMediaMetadataRepository as SQLiteOwnedSourceMediaRepository,
  SqliteOwnedSourceMediaMetadataRepository as SqliteOwnedSourceMediaRepositoryAdapter,
};
