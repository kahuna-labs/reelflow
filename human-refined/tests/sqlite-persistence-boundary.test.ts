import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { RuntimeConfig } from "../backend/src/config/runtimeConfig.ts";
import { IdentityAndAuthenticationStateDataAccessManager } from "../backend/src/data-access/identity-and-authentication-state-data-access-manager.ts";
import { ImmutableSourceMediaStorageDataAccessManager } from "../backend/src/data-access/immutable-source-media-storage-data-access-manager.ts";
import { PortableProjectPackageLifecycleDataAccessManager } from "../backend/src/data-access/portable-project-package-lifecycle-data-access-manager.ts";
import { ProductionJobLifecycleDataAccessManager } from "../backend/src/data-access/production-job-lifecycle-data-access-manager.ts";
import { ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager } from "../backend/src/data-access/project-ownership-and-immutable-revision-history-data-access-manager.ts";
import { ReusableTemplateLifecycleDataAccessManager } from "../backend/src/data-access/reusable-template-lifecycle-data-access-manager.ts";
import { DurableMediaStorage } from "../backend/src/storage/durable-media-storage.ts";
import { SqliteOwnedSourceMediaMetadataRepository } from "../backend/src/persistence/sqlite-owned-source-media-repository.ts";
import { SqlitePersonalTemplateChoicePageRepository } from "../backend/src/persistence/sqlite-personal-template-choice-page-repository.ts";
import { SqlitePersonalTemplateRepository } from "../backend/src/persistence/sqlite-personal-template-repository.ts";
import { SQLitePortableProjectPackageMetadataRepository, SQLiteDatastore } from "../backend/src/persistence/sqlite-datastore.ts";
import { SqliteConnectivityProvider } from "../backend/src/persistence/sqlite-connectivity-provider.ts";
import { SqlitePersistenceBoundary } from "../backend/src/persistence/sqlite-persistence-boundary.ts";
import { SqliteProductionJobLifecycleRepositoryAdapter } from "../backend/src/persistence/sqlite-production-job-lifecycle-repository.ts";
import { SqliteTransactionScope } from "../backend/src/persistence/sqlite-transaction-scope.ts";

test("SQLite registration rejects invalid timing and transactions commit or roll back", async () => {
  const directory = await mkdtemp(join(tmpdir(), "reelflow-persistence-boundary-"));
  const config: RuntimeConfig = {
    application: {
      origin: "http://127.0.0.1:5173",
      api_origin: "http://127.0.0.1:4174",
      listen_host: "127.0.0.1",
      listen_port: 4174,
    },
    sqlite: { file: join(directory, "application.sqlite") },
    private_storage: {
      source_and_package_root: join(directory, "private"),
      production_artifact_root: join(directory, "production"),
    },
    render_tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
  };

  const connectivity = new SqliteConnectivityProvider(config);
  const datastore = new SQLiteDatastore(config);
  const transactionScope = new SqliteTransactionScope(connectivity);
  const storage = new DurableMediaStorage(config);
  const sourceDataAccess = new ImmutableSourceMediaStorageDataAccessManager(
    new SqliteOwnedSourceMediaMetadataRepository(connectivity, transactionScope),
    transactionScope,
    storage,
  );
  const templateChoices = new SqlitePersonalTemplateChoicePageRepository(connectivity);
  const participants = [
    datastore,
    connectivity,
    transactionScope,
    new IdentityAndAuthenticationStateDataAccessManager(
      datastore,
      connectivity,
      transactionScope,
    ),
    new ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager(
      connectivity,
      transactionScope,
      sourceDataAccess,
    ),
    new ReusableTemplateLifecycleDataAccessManager(
      new SqlitePersonalTemplateRepository(connectivity, transactionScope, templateChoices),
      transactionScope,
      templateChoices,
    ),
    sourceDataAccess,
    new PortableProjectPackageLifecycleDataAccessManager(
      new SQLitePortableProjectPackageMetadataRepository(connectivity),
      transactionScope,
      storage,
    ),
    new ProductionJobLifecycleDataAccessManager(
      new SqliteProductionJobLifecycleRepositoryAdapter(connectivity, transactionScope),
      transactionScope,
    ),
  ] as const;

  try {
    const boundary = new SqlitePersistenceBoundary();
    assert.throws(
      () =>
        boundary.register_sqlite_participants(
          undefined as never,
          connectivity,
          transactionScope,
          participants[3],
          participants[4],
          participants[5],
          participants[6],
          participants[7],
          participants[8],
        ),
      /missing or invalid/,
    );
    assert.throws(
      () => boundary.register_sqlite_participants(...participants),
      /must be initialized/,
    );

    connectivity.initialize();
    const connection = connectivity.getConnection();
    connection.exec("CREATE TABLE transaction_probe (value TEXT PRIMARY KEY)");
    boundary.register_sqlite_participants(...participants);
    assert.throws(
      () => boundary.register_sqlite_participants(...participants),
      /already registered/,
    );

    await transactionScope.run(async () => {
      connection.prepare("INSERT INTO transaction_probe (value) VALUES (?)").run("committed");
    });
    await assert.rejects(
      transactionScope.run(async () => {
        connection.prepare("INSERT INTO transaction_probe (value) VALUES (?)").run("rolled-back");
        throw new Error("controlled failure after write");
      }),
      /controlled failure after write/,
    );

    assert.deepEqual(
      connection.prepare("SELECT value FROM transaction_probe ORDER BY value").pluck().all(),
      ["committed"],
    );
    assert.equal(connection.inTransaction, false);
  } finally {
    datastore.close();
    connectivity.close();
    await rm(directory, { recursive: true, force: true });
  }
});
