import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { AuthenticationProducer } from "../backend/src/authentication/authentication-producer.ts";
import { FastifyApiRegistrationHost } from "../backend/src/api/fastify-api-registration-host.ts";
import { AccountOwnedContentRetrievalController } from "../backend/src/api/protected/account-owned-content-retrieval-controller.ts";
import { ProtectedOperationExecutionController } from "../backend/src/api/protected-operation-execution-controller.ts";
import { IdentityAndAuthenticationStateDataAccessManager } from "../backend/src/data-access/identity-and-authentication-state-data-access-manager.ts";
import { ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager } from "../backend/src/data-access/project-ownership-and-immutable-revision-history-data-access-manager.ts";
import { OwnerAuthorizationProducer } from "../backend/src/security/owner-authorization-producer.ts";
import { SQLiteDatastore } from "../backend/src/persistence/sqlite-datastore.ts";
import { SqliteConnectivityProvider } from "../backend/src/persistence/sqlite-connectivity-provider.ts";
import { SqliteTransactionScope } from "../backend/src/persistence/sqlite-transaction-scope.ts";
import { DurableMediaStorage } from "../backend/src/storage/durable-media-storage.ts";

test("UC-17 reads the current saved revision identity with owner protection", async () => {
  // Test-only fixture: an isolated temporary SQLite database uses the application's
  // schema and persisted session records. No fixture data or database is required
  // by the production read operation.
  const directory = await mkdtemp(join(tmpdir(), "reelflow-uc17-"));
  const databaseFile = join(directory, "application.sqlite");
  const runtimeConfig = {
    application: {
      origin: "http://localhost:3000",
      api_origin: "http://localhost:4000",
      listen_host: "127.0.0.1",
      listen_port: 4000,
    },
    sqlite: { file: databaseFile },
    private_storage: {
      source_and_package_root: join(directory, "source-and-package"),
      production_artifact_root: join(directory, "production-artifacts"),
    },
    render_tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
  };

  const connectivity = new SqliteConnectivityProvider(runtimeConfig);
  let datastore;

  try {
    connectivity.initialize();
    const database = connectivity.getConnection();
    database.exec(
      await readFile(
        new URL("../backend/src/persistence/sqlite_application_store.sql", import.meta.url),
        "utf8",
      ),
    );

    datastore = new SQLiteDatastore(runtimeConfig);
    const transactionScope = new SqliteTransactionScope(connectivity);
    const identityState = new IdentityAndAuthenticationStateDataAccessManager(
      datastore,
      connectivity,
      transactionScope,
    );

    const ownerAccountId = "uc17-owner";
    const otherAccountId = "uc17-other";
    const projectId = "uc17-project";
    const revisionId = "uc17-revision";
    const ownerSessionToken = randomBytes(32).toString("base64url");
    const otherSessionToken = randomBytes(32).toString("base64url");

    for (const [accountId, email] of [
      [ownerAccountId, "owner@example.test"],
      [otherAccountId, "other@example.test"],
    ]) {
      await identityState.insertAccount({
        accountId,
        email,
        emailKey: email,
        passwordVerifier: "unused-by-session-resolution",
      });
    }

    for (const [accountId, token] of [
      [ownerAccountId, ownerSessionToken],
      [otherAccountId, otherSessionToken],
    ]) {
      await identityState.insertSession({
        accountId,
        sessionTokenHash: createHash("sha256").update(token).digest("hex"),
      });
    }

    database
      .prepare(
        `INSERT INTO project_revisions (
          revision_id, project_id, owner_account_id, revision_number,
          created_at_utc, composition_json
        ) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(revisionId, projectId, ownerAccountId, 1, "2026-01-01T00:00:00.000Z", "{}");
    database
      .prepare(
        `INSERT INTO personal_projects (
          project_id, owner_account_id, name, current_revision_id, modified_at_utc
        ) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(projectId, ownerAccountId, "Saved project", revisionId, "2026-01-01T00:00:00.000Z");

    // These dependencies are real for the revision read. Other authorization and
    // retrieval branches are outside UC-17 and are never invoked by this test.
    const projectData = new ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager(
      connectivity,
      transactionScope,
      {},
    );
    const ownerAuthorization = new OwnerAuthorizationProducer(
      projectData,
      {},
      {},
      {},
      {},
    );
    let ownerAuthorizationCalls = 0;
    const authorizeOwnerOperation = ownerAuthorization.authorizeOwnerOperation.bind(
      ownerAuthorization,
    );
    ownerAuthorization.authorizeOwnerOperation = async (...args) => {
      ownerAuthorizationCalls += 1;
      return authorizeOwnerOperation(...args);
    };

    const retrieval = new AccountOwnedContentRetrievalController(
      ownerAuthorization,
      projectData,
      {},
      {},
      {},
      new DurableMediaStorage(runtimeConfig),
      runtimeConfig,
    );
    const authentication = new AuthenticationProducer(identityState);
    const protectedExecution = new ProtectedOperationExecutionController(
      authentication,
      ownerAuthorization,
    );
    // The route host's revision-identity dispatcher is exercised directly. Its
    // other route collaborators are not used by this focused operation.
    const apiHost = new FastifyApiRegistrationHost(
      authentication,
      {},
      {},
      {},
      {},
      {},
      {},
      {},
      {},
      {},
      retrieval,
      protectedExecution,
      {},
      {},
      runtimeConfig,
      {},
      {},
    );
    const makeReply = () => ({
      statusCode: 200,
      payload: undefined,
      code(statusCode) {
        this.statusCode = statusCode;
        return this;
      },
      send(payload) {
        this.payload = payload;
        return payload;
      },
    });

    const ownerRequest = {
      id: "uc17-owner-request",
      headers: { cookie: `reelflow_session=${ownerSessionToken}` },
      params: { project_id: projectId },
    };
    const ownerReply = makeReply();
    await apiHost.dispatchRevisionIdentityRead(ownerRequest, ownerReply);

    assert.equal(ownerReply.statusCode, 200);
    assert.deepEqual(ownerReply.payload, {
      project_id: projectId,
      revision_id: revisionId,
    });
    assert.equal(ownerAuthorizationCalls, 2, "the gate and retrieval boundary each authorize");

    const before = database
      .prepare(
        `SELECT p.current_revision_id, COUNT(r.revision_id) AS revision_count
         FROM personal_projects AS p
         JOIN project_revisions AS r ON r.project_id = p.project_id
         WHERE p.project_id = ?
         GROUP BY p.current_revision_id`,
      )
      .get(projectId);
    await assert.rejects(
      retrieval.readRevisionIdentity(otherAccountId, projectId),
      /Project is unavailable/,
    );
    assert.equal(ownerAuthorizationCalls, 3, "the retrieval boundary applies its own owner check");
    const after = database
      .prepare(
        `SELECT p.current_revision_id, COUNT(r.revision_id) AS revision_count
         FROM personal_projects AS p
         JOIN project_revisions AS r ON r.project_id = p.project_id
         WHERE p.project_id = ?
         GROUP BY p.current_revision_id`,
      )
      .get(projectId);
    assert.deepEqual(after, before, "reading the identity does not alter project revisions");

    const otherRequest = {
      id: "uc17-other-request",
      headers: { cookie: `reelflow_session=${otherSessionToken}` },
      params: { project_id: projectId },
    };
    const otherReply = makeReply();
    await apiHost.dispatchRevisionIdentityRead(otherRequest, otherReply);
    assert.equal(otherReply.statusCode, 404);
    assert.deepEqual(otherReply.payload, {
      code: "resource_unavailable",
      message: "Resource is unavailable",
      correlationId: otherRequest.id,
    });
    assert.equal(ownerAuthorizationCalls, 4, "an unauthorized route request stops at the gate");
  } finally {
    if (datastore !== undefined) {
      await datastore.execute((database) => database.close());
    }
    if (connectivity.isInitialized()) {
      connectivity.getConnection().close();
    }
    await rm(directory, { recursive: true, force: true });
  }
});
