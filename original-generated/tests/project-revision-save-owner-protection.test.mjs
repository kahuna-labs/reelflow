import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import test from "node:test";

import { AuthenticationProducer } from "../backend/src/authentication/authentication-producer.ts";
import { IdentityAndAuthenticationStateDataAccessManager } from "../backend/src/data-access/identity-and-authentication-state-data-access-manager.ts";
import { ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager } from "../backend/src/data-access/project-ownership-and-immutable-revision-history-data-access-manager.ts";
import { ProjectRevisionSaveController } from "../backend/src/api/projects/project-revision-save-controller.ts";
import { ProtectedOperationExecutionController } from "../backend/src/api/protected-operation-execution-controller.ts";
import { FastifyApiRegistrationHost } from "../backend/src/api/fastify-api-registration-host.ts";
import { OwnerAuthorizationProducer } from "../backend/src/security/owner-authorization-producer.ts";
import { SqliteConnectivityProvider } from "../backend/src/persistence/sqlite-connectivity-provider.ts";
import { SQLiteDatastore } from "../backend/src/persistence/sqlite-datastore.ts";
import { SqliteTransactionScope } from "../backend/src/persistence/sqlite-transaction-scope.ts";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const initialComposition = {
  canvas: {
    width: 1280,
    height: 720,
    backgroundColor: { red: 0, green: 0, blue: 0 },
  },
  frameRate: 30,
  tracks: [
    {
      trackId: "uc3-visual-track",
      kind: "visual",
      name: "Visual 1",
      locked: false,
      muted: false,
      visible: true,
    },
  ],
  clips: [
    {
      clipId: "uc3-caption",
      trackId: "uc3-visual-track",
      kind: "caption",
      interval: { startFrame: 0, durationFrames: 30 },
      visual: {
        text: "Spatial edit",
        fontFamilyId: "system-ui",
        bold: false,
        italic: false,
        fontSizePixels: 42,
        xPercent: 20,
        yPercent: 25,
        textColor: { red: 255, green: 255, blue: 255 },
        backgroundColor: { red: 0, green: 0, blue: 0 },
        backgroundOpacityPercent: 0,
        opacityPercent: 100,
        fadeInFrames: 0,
        fadeOutFrames: 0,
      },
      effects: [],
    },
  ],
  transitions: [],
};

function sessionHash(token) {
  return createHash("sha256").update(token).digest("hex");
}

test("only the authenticated project owner can commit a spatial revision", async () => {
  // This temporary SQLite file and seeded account/project rows are test fixtures. The schema,
  // session lookup, owner decision, Fastify dispatch, save controller, and revision commit are real.
  const directory = await mkdtemp(join(tmpdir(), "reelflow-uc3-save-"));
  const runtimeConfig = {
    application: {
      origin: "http://127.0.0.1:4173",
      api_origin: "http://127.0.0.1:4173",
      listen_host: "127.0.0.1",
      listen_port: 4173,
    },
    sqlite: { file: join(directory, "integration.sqlite") },
    private_storage: {
      source_and_package_root: join(directory, "private"),
      production_artifact_root: join(directory, "production"),
    },
    render_tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
  };

  const connectivity = new SqliteConnectivityProvider(runtimeConfig);
  const ownerAccountId = "uc3-owner";
  const otherAccountId = "uc3-other";
  const ownerToken = "O".repeat(43);
  const otherToken = "X".repeat(43);
  const projectId = "uc3-project";
  const initialRevisionId = "uc3-revision-1";
  const timestamp = "2026-01-01T00:00:00.000Z";

  let app;
  let datastore;
  try {
    connectivity.initialize();
    datastore = new SQLiteDatastore(runtimeConfig);
    const transactionScope = new SqliteTransactionScope(connectivity);
    const identity = new IdentityAndAuthenticationStateDataAccessManager(
      datastore,
      connectivity,
      transactionScope,
    );
    const schema = await readFile(
      join(
        repositoryRoot,
        "backend/src/persistence/sqlite_application_store.sql",
      ),
      "utf8",
    );
    connectivity.getConnection().exec(schema);

    await identity.insertAccount({
      accountId: ownerAccountId,
      email: "owner@example.test",
      emailKey: "owner@example.test",
      passwordVerifier: "test-only",
    });
    await identity.insertAccount({
      accountId: otherAccountId,
      email: "other@example.test",
      emailKey: "other@example.test",
      passwordVerifier: "test-only",
    });
    await identity.insertSession({
      sessionTokenHash: sessionHash(ownerToken),
      accountId: ownerAccountId,
    });
    await identity.insertSession({
      sessionTokenHash: sessionHash(otherToken),
      accountId: otherAccountId,
    });

    const connection = connectivity.getConnection();
    connection
      .prepare(
        `INSERT INTO project_revisions (
          revision_id, project_id, owner_account_id, revision_number,
          created_at_utc, composition_json
        ) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        initialRevisionId,
        projectId,
        ownerAccountId,
        1,
        timestamp,
        JSON.stringify(initialComposition),
      );
    connection
      .prepare(
        `INSERT INTO personal_projects (
          project_id, owner_account_id, name, current_revision_id, modified_at_utc
        ) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(projectId, ownerAccountId, "UC-3 test project", initialRevisionId, timestamp);

    // This save contains no source clips, so source association reads are not on its execution path.
    const projectData = new ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager(
      connectivity,
      transactionScope,
      {},
    );
    const authentication = new AuthenticationProducer(identity);
    // Only save_project is exercised; its owner check uses the real project data access manager.
    const ownerAuthorization = new OwnerAuthorizationProducer(
      projectData,
      undefined,
      undefined,
      undefined,
      undefined,
    );
    const protectedOperations = new ProtectedOperationExecutionController(
      authentication,
      ownerAuthorization,
    );
    const saveController = new ProjectRevisionSaveController(projectData);

    // Invoke the API host's actual save dispatch method through Fastify. Object.create avoids
    // constructing unrelated route controllers; none of their methods are reached by this route.
    const host = Object.assign(
      Object.create(FastifyApiRegistrationHost.prototype),
      {
        projectRevisionSaveController: saveController,
        protectedOperationExecutionController: protectedOperations,
      },
    );
    app = Fastify();
    app.post("/api/projects/:project_id/revisions", (request, reply) =>
      host.dispatchRevisionSave(request, reply),
    );
    await app.ready();

    const editedComposition = {
      ...initialComposition,
      clips: initialComposition.clips.map((clip) =>
        clip.clipId === "uc3-caption"
          ? {
              ...clip,
              visual: { ...clip.visual, xPercent: 65, yPercent: 75 },
            }
          : clip,
      ),
    };
    const ownerResponse = await app.inject({
      method: "POST",
      url: `/api/projects/${projectId}/revisions`,
      headers: { cookie: `reelflow_session=${ownerToken}` },
      payload: {
        revision_id: initialRevisionId,
        composition: editedComposition,
      },
    });
    assert.equal(ownerResponse.statusCode, 200, ownerResponse.body);
    const savedIdentity = ownerResponse.json();
    assert.equal(savedIdentity.project_id, projectId);
    assert.notEqual(savedIdentity.revision_id, initialRevisionId);

    const committed = connection
      .prepare(
        `SELECT p.current_revision_id, r.revision_number, r.composition_json
         FROM personal_projects p
         JOIN project_revisions r ON r.revision_id = p.current_revision_id
         WHERE p.project_id = ? AND p.owner_account_id = ?`,
      )
      .get(projectId, ownerAccountId);
    assert.equal(committed.current_revision_id, savedIdentity.revision_id);
    assert.equal(committed.revision_number, 2);
    assert.deepEqual(
      JSON.parse(committed.composition_json).clips[0].visual,
      editedComposition.clips[0].visual,
    );

    const deniedResponse = await app.inject({
      method: "POST",
      url: `/api/projects/${projectId}/revisions`,
      headers: { cookie: `reelflow_session=${otherToken}` },
      payload: {
        revision_id: savedIdentity.revision_id,
        composition: initialComposition,
      },
    });
    assert.equal(deniedResponse.statusCode, 404);
    assert.equal(
      connection
        .prepare("SELECT COUNT(*) AS count FROM project_revisions WHERE project_id = ?")
        .get(projectId).count,
      2,
    );

    const anonymousResponse = await app.inject({
      method: "POST",
      url: `/api/projects/${projectId}/revisions`,
      payload: {
        revision_id: savedIdentity.revision_id,
        composition: initialComposition,
      },
    });
    assert.equal(anonymousResponse.statusCode, 401);
    assert.equal(
      connection
        .prepare("SELECT COUNT(*) AS count FROM project_revisions WHERE project_id = ?")
        .get(projectId).count,
      2,
    );
  } finally {
    if (app !== undefined) {
      await app.close();
    }
    datastore?.database.close();
    if (connectivity.isInitialized()) {
      connectivity.getConnection().close();
    }
    await rm(directory, { recursive: true, force: true });
  }
});
