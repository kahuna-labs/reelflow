import Database from "better-sqlite3";
import type { RuntimeConfig } from "../config/runtimeConfig";
import type { ProjectCompositionConsistencyAggregate } from "../domain/composition";
import type {
  ImmutableProjectRevisionEntity,
  PersonalProjectEntity,
  PortableProjectPackageEntity,
} from "../domain/projects";
import type { SqlitePortableProjectPackageMetadataRepository } from "./repositories";
import type { SqliteConnectivityProvider } from "./sqlite-connectivity-provider";

export interface SqliteAccountAndSessionSchema {
  accounts: {
    tableName: string;
    accountIdColumn: string;
    emailColumn: string;
    emailKeyColumn: string;
    passwordVerifierColumn: string;
    uniqueAccountId: true;
    uniqueEmailKey: true;
  };
  sessions: {
    tableName: string;
    sessionTokenHashColumn: string;
    accountIdColumn: string;
    uniqueSessionTokenHash: true;
  };
}

export const SqliteAccountAndSessionSchema: SqliteAccountAndSessionSchema =
  Object.freeze({
    accounts: Object.freeze({
      tableName: "accounts",
      accountIdColumn: "account_id",
      emailColumn: "email",
      emailKeyColumn: "email_key",
      passwordVerifierColumn: "password_verifier",
      uniqueAccountId: true,
      uniqueEmailKey: true,
    }),
    sessions: Object.freeze({
      tableName: "sessions",
      sessionTokenHashColumn: "session_token_hash",
      accountIdColumn: "account_id",
      uniqueSessionTokenHash: true,
    }),
  });

export interface SQLiteProjectRevisionSchema {
  personal_projects: {
    tableName: string;
    project_id: string;
    owner_account_id: string;
    name: string;
    current_revision_id: string;
    modified_at_utc: string;
  };
  project_revisions: {
    tableName: string;
    revision_id: string;
    project_id: string;
    owner_account_id: string;
    revision_number: string;
    created_at_utc: string;
    composition_json: string;
  };
  project_revision_sources: {
    tableName: string;
    revision_id: string;
    project_id: string;
    owner_account_id: string;
    source_id: string;
  };
}

export const SQLiteProjectRevisionSchema: SQLiteProjectRevisionSchema =
  Object.freeze({
    personal_projects: Object.freeze({
      tableName: "personal_projects",
      project_id: "project_id",
      owner_account_id: "owner_account_id",
      name: "name",
      current_revision_id: "current_revision_id",
      modified_at_utc: "modified_at_utc",
    }),
    project_revisions: Object.freeze({
      tableName: "project_revisions",
      revision_id: "revision_id",
      project_id: "project_id",
      owner_account_id: "owner_account_id",
      revision_number: "revision_number",
      created_at_utc: "created_at_utc",
      composition_json: "composition_json",
    }),
    project_revision_sources: Object.freeze({
      tableName: "project_revision_sources",
      revision_id: "revision_id",
      project_id: "project_id",
      owner_account_id: "owner_account_id",
      source_id: "source_id",
    }),
  });

export interface SQLitePortableProjectPackageSchema {
  tableName: string;
  package_id: string;
  owner_account_id: string;
  revision_id: string;
  suggested_filename: string;
  storage_object_id: string;
}

export const SQLitePortableProjectPackageSchema: SQLitePortableProjectPackageSchema =
  Object.freeze({
    tableName: "portable_project_packages",
    package_id: "package_id",
    owner_account_id: "owner_account_id",
    revision_id: "revision_id",
    suggested_filename: "suggested_filename",
    storage_object_id: "storage_object_id",
  });

interface CurrentProjectRevisionRow {
  project_id: string;
  owner_account_id: string;
  name: string;
  current_revision_id: string;
  modified_at_utc: string;
  revision_id: string;
  revision_project_id: string;
  revision_number: number;
  created_at_utc: string;
  composition_json: string;
}

interface RevisionSourceRow {
  source_id: string;
}

export class SQLiteDatastore {
  private readonly database: Database.Database;

  constructor(config: RuntimeConfig) {
    this.database = new Database(config.sqlite.file);
  }

  // 
  async execute<T>(
    operation: (database: Database.Database) => T,
  ): Promise<T> {
    return operation(this.database);
  }

  close(): void {
    if (this.database.open) {
      this.database.close();
    }
  }

  // 
  async readProjectRevisionData(projectId: string): Promise<{
    project: PersonalProjectEntity;
    revision: ImmutableProjectRevisionEntity;
  }> {
    const projects = SQLiteProjectRevisionSchema.personal_projects;
    const revisions = SQLiteProjectRevisionSchema.project_revisions;
    const associations = SQLiteProjectRevisionSchema.project_revision_sources;
    const row = this.database
      .prepare<[string], CurrentProjectRevisionRow>(`
        SELECT
          p.${projects.project_id} AS project_id,
          p.${projects.owner_account_id} AS owner_account_id,
          p.${projects.name} AS name,
          p.${projects.current_revision_id} AS current_revision_id,
          p.${projects.modified_at_utc} AS modified_at_utc,
          r.${revisions.revision_id} AS revision_id,
          r.${revisions.project_id} AS revision_project_id,
          r.${revisions.revision_number} AS revision_number,
          r.${revisions.created_at_utc} AS created_at_utc,
          r.${revisions.composition_json} AS composition_json
        FROM ${projects.tableName} AS p
        INNER JOIN ${revisions.tableName} AS r
          ON r.${revisions.project_id} = p.${projects.project_id}
         AND r.${revisions.revision_id} = p.${projects.current_revision_id}
         AND r.${revisions.owner_account_id} = p.${projects.owner_account_id}
        WHERE p.${projects.project_id} = ?
      `)
      .get(projectId);

    if (row === undefined) {
      throw new Error("Committed project revision data is unavailable");
    }

    const sourceRows = this.database
      .prepare<[string, string, string], RevisionSourceRow>(`
        SELECT ${associations.source_id} AS source_id
        FROM ${associations.tableName}
        WHERE ${associations.revision_id} = ?
          AND ${associations.project_id} = ?
          AND ${associations.owner_account_id} = ?
      `)
      .all(row.revision_id, row.project_id, row.owner_account_id);

    const sourceIds = sourceRows.map((sourceRow) => sourceRow.source_id);
    const associatedSourceIds = new Set(sourceIds);
    const composition = JSON.parse(
      row.composition_json,
    ) as ProjectCompositionConsistencyAggregate;

    for (const clip of composition.clips) {
      if (
        clip.kind !== "caption" &&
        !associatedSourceIds.has(clip.sourceId)
      ) {
        throw new Error("Committed project revision associations are incomplete");
      }
    }

    const project: PersonalProjectEntity = {
      projectId: row.project_id,
      ownerAccountId: row.owner_account_id,
      name: row.name,
      currentRevisionId: row.current_revision_id,
      modifiedAtUtc: row.modified_at_utc,
    };

    const revision: ImmutableProjectRevisionEntity = {
      revisionId: row.revision_id,
      projectId: row.revision_project_id,
      revisionNumber: row.revision_number,
      createdAtUtc: row.created_at_utc,
      composition,
      sourceIds,
    };

    return { project, revision };
  }
}

interface PortableProjectPackageRow {
  package_id: string;
  owner_account_id: string;
  revision_id: string;
  suggested_filename: string;
  storage_object_id: string;
}

/** Construct with the provider also supplied to the package transaction scope. */
export class SQLitePortableProjectPackageMetadataRepository
  implements SqlitePortableProjectPackageMetadataRepository
{
  constructor(
    private readonly sqliteConnectivityProvider: SqliteConnectivityProvider,
  ) {}

  async insertPackageRecord(
    packageRecord: PortableProjectPackageEntity,
  ): Promise<void> {
    const schema = SQLitePortableProjectPackageSchema;
    this.sqliteConnectivityProvider
      .getConnection()
      .prepare(
        `INSERT INTO ${schema.tableName} (
          ${schema.package_id},
          ${schema.owner_account_id},
          ${schema.revision_id},
          ${schema.suggested_filename},
          ${schema.storage_object_id}
        ) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        packageRecord.packageId,
        packageRecord.ownerAccountId,
        packageRecord.revisionId,
        packageRecord.suggestedFilename,
        packageRecord.storageObjectId,
      );
  }

  async findOwnedPackage(
    ownerAccountId: string,
    packageId: string,
  ): Promise<PortableProjectPackageEntity | null> {
    const schema = SQLitePortableProjectPackageSchema;
    const row = this.sqliteConnectivityProvider
      .getConnection()
      .prepare<[string, string], PortableProjectPackageRow>(
        `SELECT
          ${schema.package_id} AS package_id,
          ${schema.owner_account_id} AS owner_account_id,
          ${schema.revision_id} AS revision_id,
          ${schema.suggested_filename} AS suggested_filename,
          ${schema.storage_object_id} AS storage_object_id
        FROM ${schema.tableName}
        WHERE ${schema.owner_account_id} = ?
          AND ${schema.package_id} = ?`,
      )
      .get(ownerAccountId, packageId);

    return row === undefined
      ? null
      : {
          packageId: row.package_id,
          ownerAccountId: row.owner_account_id,
          revisionId: row.revision_id,
          suggestedFilename: row.suggested_filename,
          storageObjectId: row.storage_object_id,
        };
  }
}
