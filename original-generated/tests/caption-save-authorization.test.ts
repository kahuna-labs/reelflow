import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyReply, FastifyRequest } from "fastify";
import test from "node:test";

import { AuthenticationProducer } from "../backend/src/authentication/authentication-producer";
import type { ProjectRevisionSaveTransportRequest } from "../backend/src/contracts/transport/projects";
import { IdentityAndAuthenticationStateDataAccessManager } from "../backend/src/data-access/identity-and-authentication-state-data-access-manager";
import { ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager } from "../backend/src/data-access/project-ownership-and-immutable-revision-history-data-access-manager";
import { OwnerAuthorizationProducer } from "../backend/src/security/owner-authorization-producer";
import { ProtectedOperationExecutionController } from "../backend/src/api/protected-operation-execution-controller";
import { ProjectRevisionSaveController } from "../backend/src/api/projects/project-revision-save-controller";
import type { ProjectCompositionConsistencyAggregate } from "../backend/src/domain/composition";
import type { RuntimeConfig } from "../backend/src/config/runtimeConfig";
import { SQLiteDatastore } from "../backend/src/persistence/sqlite-datastore";
import { SqliteConnectivityProvider } from "../backend/src/persistence/sqlite-connectivity-provider";
import { SqliteTransactionScope } from "../backend/src/persistence/sqlite-transaction-scope";

function captionComposition(text: string): ProjectCompositionConsistencyAggregate {
  return {
    canvas: {
      width: 1280,
      height: 720,
      backgroundColor: { red: 0, green: 0, blue: 0 },
    },
    frameRate: 25,
    tracks: [
      {
        trackId: "visual-1",
        kind: "visual",
        name: "Visual 1",
        locked: false,
        muted: false,
        visible: true,
      },
    ],
    clips: [
      {
        clipId: "caption-1",
        trackId: "visual-1",
        interval: { startFrame: 0, durationFrames: 50 },
        kind: "caption",
        visual: {
          text,
          fontFamilyId: "serif",
          bold: true,
          italic: false,
          fontSizePixels: 42,
          xPercent: 5,
          yPercent: 82,
          textColor: { red: 255, green: 255, blue: 255 },
          backgroundColor: { red: 0, green: 0, blue: 0 },
          backgroundOpacityPercent: 60,
          opacityPercent: 100,
          fadeInFrames: 0,
          fadeOutFrames: 0,
        },
        effects: [],
      },
    ],
    transitions: [],
  };
}

test("caption revision save uses fresh session and owner authorization", async () => {
  // This test creates a temporary SQLite file and applies the application's real schema.
  // The session, owner lookup, protected gate, save controller, and revision append are real;
  // only Fastify's request/reply boundary is represented by small in-memory objects.
  const directory = await mkdtemp(join(tmpdir(), "reelflow-caption-save-"));
  const config: RuntimeConfig = {
    application: {
      origin: "http://127.0.0.1:3000",
      api_origin: "http://127.0.0.1:3000",
      listen_host: "127.0.0.1",
      listen_port: 3000,
    },
    sqlite: { file: join(directory, "application.sqlite") },
    private_storage: {
      source_and_package_root: join(directory, "media"),
      production_artifact_root: join(directory, "artifacts"),
    },
    render_tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
  };
  const sqliteConnectivityProvider = new SqliteConnectivityProvider(config);
  let datastore: SQLiteDatastore | null = null;

  try {
    sqliteConnectivityProvider.initialize();
    datastore = new SQLiteDatastore(config);
    const schema = await readFile(
      new URL("../backend/src/persistence/sqlite_application_store.sql", import.meta.url),
      "utf8",
    );
    sqliteConnectivityProvider.getConnection().exec(schema);

    const transactionScope = new SqliteTransactionScope(
      sqliteConnectivityProvider,
    );
    const identityState = new IdentityAndAuthenticationStateDataAccessManager(
      datastore,
      sqliteConnectivityProvider,
      transactionScope,
    );
    const ownerAccountId = randomUUID();
    const otherAccountId = randomUUID();
    await identityState.insertAccount({
      accountId: ownerAccountId,
      email: "caption-owner@example.test",
      emailKey: "caption-owner@example.test",
      passwordVerifier: "test-only-verifier",
    });
    await identityState.insertAccount({
      accountId: otherAccountId,
      email: "other-creator@example.test",
      emailKey: "other-creator@example.test",
      passwordVerifier: "test-only-verifier",
    });

    const ownerToken = randomBytes(32).toString("base64url");
    const otherToken = randomBytes(32).toString("base64url");
    const sessionHash = (token: string) =>
      createHash("sha256").update(token).digest("hex");
    await identityState.insertSession({
      sessionTokenHash: sessionHash(ownerToken),
      accountId: ownerAccountId,
    });
    await identityState.insertSession({
      sessionTokenHash: sessionHash(otherToken),
      accountId: otherAccountId,
    });

    // The caption-only snapshot has no source IDs; the real project manager's source check
    // therefore does not call its media participant during project creation or revision save.
    const projects = new ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager(
      sqliteConnectivityProvider,
      transactionScope,
      undefined as never,
    );
    const initial = await projects.createProjectFromSavedComposition(
      ownerAccountId,
      "Captions",
      captionComposition("Original caption"),
      [],
    );
    const authentication = new AuthenticationProducer(identityState);
    const ownerAuthorization = new OwnerAuthorizationProducer(
      projects,
      undefined as never,
      undefined as never,
      undefined as never,
      undefined as never,
    );
    const protectedOperations = new ProtectedOperationExecutionController(
      authentication,
      ownerAuthorization,
    );
    const saveController = new ProjectRevisionSaveController(projects);

    type SaveRequest = FastifyRequest<{
      Params: { project_id: string };
      Body: ProjectRevisionSaveTransportRequest;
    }>;
    function makeRequest(token: string | null): SaveRequest {
      return {
        id: randomUUID(),
        headers:
          token === null ? {} : { cookie: `reelflow_session=${token}` },
        params: { project_id: initial.project.projectId },
        body: {
          revision_id: initial.revision.revisionId,
          composition: captionComposition("Updated saved caption"),
        },
      } as unknown as SaveRequest;
    }
    function makeReply() {
      const response: { status?: number; body?: unknown } = {};
      const reply = {
        code(status: number) {
          response.status = status;
          return this;
        },
        send(body: unknown) {
          response.body = body;
          return this;
        },
      } as unknown as FastifyReply;
      return { reply, response };
    }

    const ownerRequest = makeRequest(ownerToken);
    const ownerReply = makeReply();
    const ownerPrincipal =
      await protectedOperations.resolveAuthenticatedPrincipal(ownerRequest);
    let ownerHandlerCalled = false;
    await protectedOperations.executeProtectedOperation(
      ownerRequest,
      ownerPrincipal,
      "save_project",
      initial.project.projectId,
      async (principal) => {
        ownerHandlerCalled = true;
        await saveController.saveRevision(
          ownerRequest,
          ownerReply.reply,
          principal,
        );
      },
    );

    assert.equal(ownerHandlerCalled, true);
    assert.equal(ownerReply.response.status, 200);
    const savedRevisionId = (
      ownerReply.response.body as { revision_id: string }
    ).revision_id;
    const savedRows = sqliteConnectivityProvider
      .getConnection()
      .prepare(
        `SELECT revision_number, composition_json
         FROM project_revisions
         WHERE project_id = ? ORDER BY revision_number`,
      )
      .all(initial.project.projectId) as Array<{
      revision_number: number;
      composition_json: string;
    }>;
    assert.equal(savedRows.length, 2);
    assert.equal(savedRows[0]?.revision_number, 1);
    assert.equal(savedRows[1]?.revision_number, 2);
    assert.match(savedRows[1]?.composition_json ?? "", /Updated saved caption/);
    assert.equal(
      sqliteConnectivityProvider
        .getConnection()
        .prepare("SELECT current_revision_id FROM personal_projects WHERE project_id = ?")
        .pluck()
        .get(initial.project.projectId),
      savedRevisionId,
    );

    const otherRequest = makeRequest(otherToken);
    const otherPrincipal =
      await protectedOperations.resolveAuthenticatedPrincipal(otherRequest);
    let otherHandlerCalled = false;
    await assert.rejects(
      protectedOperations.executeProtectedOperation(
        otherRequest,
        otherPrincipal,
        "save_project",
        initial.project.projectId,
        async (principal) => {
          otherHandlerCalled = true;
          const otherReply = makeReply();
          await saveController.saveRevision(
            otherRequest,
            otherReply.reply,
            principal,
          );
        },
      ),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "statusCode" in error &&
        error.statusCode === 404,
    );
    assert.equal(otherHandlerCalled, false);
    assert.equal(
      sqliteConnectivityProvider
        .getConnection()
        .prepare("SELECT COUNT(*) FROM project_revisions WHERE project_id = ?")
        .pluck()
        .get(initial.project.projectId),
      2,
    );

    const unauthenticatedRequest = makeRequest(null);
    await assert.rejects(
      protectedOperations.resolveAuthenticatedPrincipal(unauthenticatedRequest),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "statusCode" in error &&
        error.statusCode === 401,
    );
  } finally {
    datastore?.close();
    if (sqliteConnectivityProvider.isInitialized()) {
      sqliteConnectivityProvider.getConnection().close();
    }
    await rm(directory, { recursive: true, force: true });
  }
});
