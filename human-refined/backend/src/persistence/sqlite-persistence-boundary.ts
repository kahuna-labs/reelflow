import { IdentityAndAuthenticationStateDataAccessManager } from "../data-access/identity-and-authentication-state-data-access-manager";
import { ImmutableSourceMediaStorageDataAccessManager } from "../data-access/immutable-source-media-storage-data-access-manager";
import { PortableProjectPackageLifecycleDataAccessManager } from "../data-access/portable-project-package-lifecycle-data-access-manager";
import { ProductionJobLifecycleDataAccessManager } from "../data-access/production-job-lifecycle-data-access-manager";
import { ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager } from "../data-access/project-ownership-and-immutable-revision-history-data-access-manager";
import { ReusableTemplateLifecycleDataAccessManager } from "../data-access/reusable-template-lifecycle-data-access-manager";
import { SqliteConnectivityProvider } from "./sqlite-connectivity-provider";
import { SQLiteDatastore } from "./sqlite-datastore";
import { SqliteTransactionScope } from "./sqlite-transaction-scope";

type RegisteredSqliteParticipants = Readonly<{
  sqlite_datastore: SQLiteDatastore;
  sqlite_connectivity_provider: SqliteConnectivityProvider;
  sqlite_transaction_scope: SqliteTransactionScope;
  identity_and_authentication_state_data_access_manager: IdentityAndAuthenticationStateDataAccessManager;
  project_ownership_and_immutable_revision_history_data_access_manager: ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager;
  reusable_template_lifecycle_data_access_manager: ReusableTemplateLifecycleDataAccessManager;
  immutable_source_media_storage_data_access_manager: ImmutableSourceMediaStorageDataAccessManager;
  portable_project_package_lifecycle_data_access_manager: PortableProjectPackageLifecycleDataAccessManager;
  production_job_lifecycle_data_access_manager: ProductionJobLifecycleDataAccessManager;
}>;

export class SqlitePersistenceBoundary {
  private static registeredParticipants:
    | RegisteredSqliteParticipants
    | undefined;

  register_sqlite_participants(
    sqlite_datastore: SQLiteDatastore,
    sqlite_connectivity_provider: SqliteConnectivityProvider,
    sqlite_transaction_scope: SqliteTransactionScope,
    identity_and_authentication_state_data_access_manager: IdentityAndAuthenticationStateDataAccessManager,
    project_ownership_and_immutable_revision_history_data_access_manager: ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager,
    reusable_template_lifecycle_data_access_manager: ReusableTemplateLifecycleDataAccessManager,
    immutable_source_media_storage_data_access_manager: ImmutableSourceMediaStorageDataAccessManager,
    portable_project_package_lifecycle_data_access_manager: PortableProjectPackageLifecycleDataAccessManager,
    production_job_lifecycle_data_access_manager: ProductionJobLifecycleDataAccessManager,
  ): void {
    if (SqlitePersistenceBoundary.registeredParticipants !== undefined) {
      throw new Error("SQLite participants are already registered");
    }

    if (
      !(sqlite_datastore instanceof SQLiteDatastore) ||
      !(sqlite_connectivity_provider instanceof SqliteConnectivityProvider) ||
      !(sqlite_transaction_scope instanceof SqliteTransactionScope) ||
      !(
        identity_and_authentication_state_data_access_manager instanceof
        IdentityAndAuthenticationStateDataAccessManager
      ) ||
      !(
        project_ownership_and_immutable_revision_history_data_access_manager instanceof
        ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager
      ) ||
      !(
        reusable_template_lifecycle_data_access_manager instanceof
        ReusableTemplateLifecycleDataAccessManager
      ) ||
      !(
        immutable_source_media_storage_data_access_manager instanceof
        ImmutableSourceMediaStorageDataAccessManager
      ) ||
      !(
        portable_project_package_lifecycle_data_access_manager instanceof
        PortableProjectPackageLifecycleDataAccessManager
      ) ||
      !(
        production_job_lifecycle_data_access_manager instanceof
        ProductionJobLifecycleDataAccessManager
      )
    ) {
      throw new TypeError("A required SQLite participant is missing or invalid");
    }

    if (!sqlite_connectivity_provider.isInitialized()) {
      throw new Error("SQLite connectivity must be initialized before registration");
    }

    const participants = [
      sqlite_datastore,
      sqlite_connectivity_provider,
      sqlite_transaction_scope,
      identity_and_authentication_state_data_access_manager,
      project_ownership_and_immutable_revision_history_data_access_manager,
      reusable_template_lifecycle_data_access_manager,
      immutable_source_media_storage_data_access_manager,
      portable_project_package_lifecycle_data_access_manager,
      production_job_lifecycle_data_access_manager,
    ];

    if (new Set<object>(participants).size !== participants.length) {
      throw new Error("SQLite participants must be distinct instances");
    }

    SqlitePersistenceBoundary.registeredParticipants = Object.freeze({
      sqlite_datastore,
      sqlite_connectivity_provider,
      sqlite_transaction_scope,
      identity_and_authentication_state_data_access_manager,
      project_ownership_and_immutable_revision_history_data_access_manager,
      reusable_template_lifecycle_data_access_manager,
      immutable_source_media_storage_data_access_manager,
      portable_project_package_lifecycle_data_access_manager,
      production_job_lifecycle_data_access_manager,
    });
  }
}

// 
