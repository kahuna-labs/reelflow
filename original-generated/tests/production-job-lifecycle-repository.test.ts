import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  ProductionJobIdempotencyConflictError,
  ProductionJobLifecycleDataAccessManager,
} from "../backend/src/data-access/production-job-lifecycle-data-access-manager.ts";
import { ProductionJobState } from "../backend/src/domain/enums.ts";
import type { DurableProductionJobLifecycleEntity } from "../backend/src/domain/production.ts";
import { SqliteConnectivityProvider } from "../backend/src/persistence/sqlite-connectivity-provider.ts";
import { SqliteProductionJobLifecycleRepository } from "../backend/src/persistence/sqlite-production-job-lifecycle-repository.ts";
import { SqliteTransactionScope } from "../backend/src/persistence/sqlite-transaction-scope.ts";
import type { RuntimeConfig } from "../backend/src/config/runtimeConfig.ts";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));

test("SQLite production lifecycle persists owner-scoped jobs and cancellation", async () => {
  // The temporary SQLite database and rows are test fixtures only. The test uses
  // the production schema, repository, transaction scope, and lifecycle manager.
  const directory = await mkdtemp(join(tmpdir(), "reelflow-production-repository-"));
  const config: RuntimeConfig = {
    application: {
      origin: "http://reelflow.test",
      api_origin: "http://reelflow.test",
      listen_host: "127.0.0.1",
      listen_port: 0,
    },
    sqlite: { file: join(directory, "production.sqlite") },
    private_storage: {
      source_and_package_root: join(directory, "private"),
      production_artifact_root: join(directory, "artifacts"),
    },
    render_tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
  };
  const connectivity = new SqliteConnectivityProvider(config);
  connectivity.initialize();

  try {
    const schema = await readFile(
      join(repositoryRoot, "backend/src/persistence/sqlite_application_store.sql"),
      "utf8",
    );
    const database = connectivity.getConnection();
    database.exec(schema);
    database.prepare(`
      INSERT INTO accounts (account_id, email, email_key, password_verifier)
      VALUES ('owner', 'owner@example.test', 'owner@example.test', 'fixture')
    `).run();
    database.prepare(`
      INSERT INTO media_sources (
        source_id, owner_account_id, filename, byte_size, sha256_hex,
        metadata_json, storage_object_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      "source",
      "owner",
      "still.png",
      1,
      "a".repeat(64),
      JSON.stringify({ kind: "image", width: 1280, height: 720 }),
      "storage-object",
    );
    database.prepare(`
      INSERT INTO project_revisions (
        revision_id, project_id, owner_account_id, revision_number,
        created_at_utc, composition_json
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run("revision", "project", "owner", 1, "2026-01-01T00:00:00.000Z", "{}");
    database.prepare(`
      INSERT INTO project_revision_sources (
        revision_id, project_id, owner_account_id, source_id
      ) VALUES (?, ?, ?, ?)
    `).run("revision", "project", "owner", "source");

    const repository = new SqliteProductionJobLifecycleRepository(connectivity);
    const lifecycle = new ProductionJobLifecycleDataAccessManager(
      repository,
      new SqliteTransactionScope(connectivity),
    );
    const submittedAtUtc = "2026-01-02T00:00:00.000Z";
    const job: DurableProductionJobLifecycleEntity = {
      jobId: randomUUID(),
      ownerAccountId: "owner",
      projectId: "project",
      capturedRevisionId: "revision",
      capturedSourceIds: ["source"],
      settings: {
        outputFilename: "personal-reel.mp4",
        resolution: { width: 1280, height: 720 },
        frameRate: 30,
        quality: "balanced",
      },
      submittedAtUtc,
      state: ProductionJobState.Queued,
      attemptCount: 0,
      progress: null,
      idempotency: {
        key: "submission-1",
        canonicalRequestFingerprint: "placeholder",
        acceptedAtUtc: submittedAtUtc,
      },
    };

    const accepted = await lifecycle.acceptProductionJob(job);
    assert.equal(accepted.jobId, job.jobId);
    assert.deepEqual(accepted.capturedSourceIds, ["source"]);
    assert.equal(
      (await lifecycle.acceptProductionJob(job)).jobId,
      job.jobId,
      "an equivalent idempotent submission resolves to its persisted job",
    );
    await assert.rejects(
      () =>
        lifecycle.acceptProductionJob({
          ...job,
          settings: { ...job.settings, outputFilename: "different.mp4" },
        }),
      ProductionJobIdempotencyConflictError,
    );
    assert.equal(
      (await lifecycle.listOwnedJobsForProject("owner", "project")).length,
      1,
    );
    assert.equal(await lifecycle.findOwnedJob("other-owner", job.jobId), null);
    assert.equal(await lifecycle.hasPendingSourceReference("owner", "source"), true);

    const canceled = await lifecycle.cancelOwnedJob("owner", job.jobId);
    assert.equal(canceled?.state, ProductionJobState.Canceled);
    assert.equal(await lifecycle.hasPendingSourceReference("owner", "source"), false);
  } finally {
    connectivity.close();
    await rm(directory, { recursive: true, force: true });
  }
});
