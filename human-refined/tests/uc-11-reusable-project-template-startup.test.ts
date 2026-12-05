import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import test from "node:test";

import { AuthenticationProducer } from "../backend/src/authentication/authentication-producer";
import { AccountOwnedContentRetrievalController } from "../backend/src/api/protected/account-owned-content-retrieval-controller";
import { ProtectedOperationExecutionController } from "../backend/src/api/protected-operation-execution-controller";
import { FastifyApiRegistrationHost } from "../backend/src/api/fastify-api-registration-host";
import { TemplateLifecycleController } from "../backend/src/api/templates/template-lifecycle-controller";
import { PersonalProjectLifecycleController } from "../backend/src/api/projects/personal-project-lifecycle-controller";
import { ProjectRevisionSaveController } from "../backend/src/api/projects/project-revision-save-controller";
import { ImmutableSourceMediaStorageDataAccessManager } from "../backend/src/data-access/immutable-source-media-storage-data-access-manager";
import { IdentityAndAuthenticationStateDataAccessManager } from "../backend/src/data-access/identity-and-authentication-state-data-access-manager";
import { ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager } from "../backend/src/data-access/project-ownership-and-immutable-revision-history-data-access-manager";
import { ReusableTemplateLifecycleDataAccessManager } from "../backend/src/data-access/reusable-template-lifecycle-data-access-manager";
import { ProjectFrameRate } from "../backend/src/domain/composition";
import { SQLiteDatastore } from "../backend/src/persistence/sqlite-datastore";
import { SqliteConnectivityProvider } from "../backend/src/persistence/sqlite-connectivity-provider";
import { SqliteOwnedSourceMediaMetadataRepository } from "../backend/src/persistence/sqlite-owned-source-media-repository";
import { SqlitePersonalTemplateRepository } from "../backend/src/persistence/sqlite-personal-template-repository";
import { SqliteTransactionScope } from "../backend/src/persistence/sqlite-transaction-scope";
import { DurableMediaStorage } from "../backend/src/storage/durable-media-storage";
import { OwnerAuthorizationProducer } from "../backend/src/security/owner-authorization-producer";
import { FastifyCorsPolicy } from "../backend/src/security/fastify-cors-policy";
import { FastifyCsrfOriginGuard } from "../backend/src/security/fastify-csrf-origin-guard";
import { FastifyHttpOutcomeMapper } from "../backend/src/api/fastify-http-outcome-mapper";
import { FastifyRequestCorrelationHook } from "../backend/src/api/fastify-request-correlation-hook";
import { SharedRestApiClient } from "../frontend/src/api/shared-rest-api-client";
import { TemplateLifecycleInterface } from "../frontend/src/api/templates/template-lifecycle-interface";
import { ProjectSaveInterface } from "../frontend/src/api/projects/project-save-interface";
import type { RuntimeConfig } from "../backend/src/config/runtimeConfig";

function sessionHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

test("UC-11 creates, renames, and removes owner templates from saved revisions at startup", async (t) => {
  // The temporary SQLite database and seeded account, session, source, and
  // saved revision are test fixtures. The tested template requests traverse
  // the real Fastify routes, authentication, owner checks, repositories, and
  // transactions; the test does not provision production media or alter any
  // existing application database.
  const temporaryRoot = mkdtempSync(join(tmpdir(), "reelflow-uc11-"));
  const config: RuntimeConfig = {
    application: {
      origin: "http://127.0.0.1:4173",
      api_origin: "http://127.0.0.1:4174",
      listen_host: "127.0.0.1",
      listen_port: 4174,
    },
    sqlite: { file: join(temporaryRoot, "application.sqlite") },
    private_storage: {
      source_and_package_root: join(temporaryRoot, "private"),
      production_artifact_root: join(temporaryRoot, "production"),
    },
    render_tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
  };

  const server = Fastify({ logger: false });
  const connectivity = new SqliteConnectivityProvider(config);
  let datastore: SQLiteDatastore | undefined;
  let restoreFetch: (() => void) | undefined;
  t.after(async () => {
    restoreFetch?.();
    await server.close();
    if (datastore !== undefined) {
      (datastore as unknown as { database: { close(): void } }).database.close();
    }
    if (connectivity.isInitialized()) {
      connectivity.getConnection().close();
    }
    rmSync(temporaryRoot, { recursive: true, force: true });
  });

  connectivity.initialize();
  connectivity.getConnection().exec(
    readFileSync(
      fileURLToPath(
        new URL("../backend/src/persistence/sqlite_application_store.sql", import.meta.url),
      ),
      "utf8",
    ),
  );
  const sqliteDatastore = new SQLiteDatastore(config);
  datastore = sqliteDatastore;
  const transactionScope = new SqliteTransactionScope(connectivity);
  const identityState = new IdentityAndAuthenticationStateDataAccessManager(
    sqliteDatastore,
    connectivity,
    transactionScope,
  );
  const ownerId = "account-uc11-owner";
  const otherOwnerId = "account-uc11-other";
  const ownerToken = randomBytes(32).toString("base64url");
  const otherOwnerToken = randomBytes(32).toString("base64url");
  await identityState.insertAccount({
    accountId: ownerId,
    email: "owner@example.test",
    emailKey: "owner@example.test",
    passwordVerifier: "test-fixture-verifier",
  });
  await identityState.insertAccount({
    accountId: otherOwnerId,
    email: "other@example.test",
    emailKey: "other@example.test",
    passwordVerifier: "test-fixture-verifier",
  });
  await identityState.insertSession({
    sessionTokenHash: sessionHash(ownerToken),
    accountId: ownerId,
  });
  await identityState.insertSession({
    sessionTokenHash: sessionHash(otherOwnerToken),
    accountId: otherOwnerId,
  });

  const sourceId = "source-uc11-owner";
  connectivity.getConnection().prepare(`
    INSERT INTO media_sources (
      source_id, owner_account_id, filename, byte_size, sha256_hex,
      metadata_json, storage_object_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    sourceId,
    ownerId,
    "owned-source.mp4",
    16,
    "a".repeat(64),
    JSON.stringify({
      kind: "video",
      durationSeconds: 2,
      width: 640,
      height: 360,
      frameRate: 24,
      hasAudio: false,
    }),
    "storage-uc11-owner-source",
  );

  const sourceRepository = new SqliteOwnedSourceMediaMetadataRepository(
    connectivity,
    transactionScope,
  );
  const mediaStorage = new DurableMediaStorage(config);
  const sourceManager = new ImmutableSourceMediaStorageDataAccessManager(
    sourceRepository,
    transactionScope,
    mediaStorage,
  );
  const projectManager =
    new ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager(
      connectivity,
      transactionScope,
      sourceManager,
    );
  const templateRepository = new SqlitePersonalTemplateRepository(
    connectivity,
    transactionScope,
  );
  const templateManager = new ReusableTemplateLifecycleDataAccessManager(
    templateRepository,
    transactionScope,
    templateRepository,
  );
  const composition = {
    canvas: {
      width: 1280 as const,
      height: 720 as const,
      backgroundColor: { red: 0, green: 0, blue: 0 },
    },
    frameRate: ProjectFrameRate.F24,
    tracks: [
      {
        trackId: "visual-track-uc11",
        kind: "visual" as const,
        name: "Visual 1",
        locked: false,
        muted: false,
        visible: true,
      },
    ],
    clips: [
      {
        clipId: "video-clip-uc11",
        trackId: "visual-track-uc11",
        kind: "video" as const,
        interval: { startFrame: 0, durationFrames: 24 },
        sourceId,
        sourceStartSeconds: 0,
        playbackSpeed: 1,
        visual: {
          xPercent: 0,
          yPercent: 0,
          widthPercent: 100,
          heightPercent: 100,
          rotationDegrees: 0,
          flipHorizontal: false,
          flipVertical: false,
          opacityPercent: 100,
          fit: "contain" as const,
          crop: { x: 0, y: 0, width: 1, height: 1 },
          fadeInFrames: 0,
          fadeOutFrames: 0,
        },
        effects: [],
      },
    ],
    transitions: [],
  };
  const saved = await projectManager.createProjectFromSavedComposition(
    ownerId,
    "Saved edit",
    composition,
    [sourceId],
  );

  const authenticationProducer = new AuthenticationProducer(identityState);
  const ownerAuthorizationProducer = new OwnerAuthorizationProducer(
    projectManager,
    templateManager,
    sourceManager,
    {} as never,
    {} as never,
  );
  const protectedOperationController = new ProtectedOperationExecutionController(
    authenticationProducer,
    ownerAuthorizationProducer,
  );
  const retrievalController = new AccountOwnedContentRetrievalController(
    ownerAuthorizationProducer,
    projectManager,
    templateManager,
    sourceManager,
    {} as never,
    mediaStorage,
    config,
  );
  const host = new FastifyApiRegistrationHost(
    authenticationProducer,
    {} as never,
    new PersonalProjectLifecycleController(projectManager, templateManager),
    new ProjectRevisionSaveController(projectManager),
    new TemplateLifecycleController(
      authenticationProducer,
      protectedOperationController,
      projectManager,
      templateManager,
    ),
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    retrievalController,
    protectedOperationController,
    new FastifyRequestCorrelationHook(),
    new FastifyHttpOutcomeMapper(),
    config,
    new FastifyCorsPolicy(config),
    new FastifyCsrfOriginGuard(
      {
        validateUnsafeOrigin(request, configuredOrigin) {
          protectedOperationController.validateUnsafeRequestOrigin(
            {
              headers: { origin: request.headers.get("origin") },
              id: request.headers.get("x-request-id") ?? "",
            },
            configuredOrigin,
          );
        },
      } as never,
      config,
    ),
  );
  await host.register_backend_routes(server);

  await server.listen({ host: "127.0.0.1", port: 0 });
  const address = server.server.address();
  assert.ok(address !== null && typeof address !== "string");
  config.application.api_origin = `http://127.0.0.1:${address.port}`;
  const ownerCookie = `reelflow_session=${ownerToken}`;
  const otherOwnerHeaders = { cookie: `reelflow_session=${otherOwnerToken}` };

  // Fetch has no browser cookie jar. This adapter forwards the fixture session
  // and browser Origin for the real REST interface under test.
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("cookie", ownerCookie);
    headers.set("origin", config.application.origin);
    return originalFetch(input, { ...init, headers });
  }) as typeof fetch;
  restoreFetch = () => {
    globalThis.fetch = originalFetch;
  };

  const templateInterface = new TemplateLifecycleInterface(
    new SharedRestApiClient(config),
  );
  const editedComposition = structuredClone(composition);
  editedComposition.canvas.backgroundColor = { red: 24, green: 36, blue: 48 };
  const projectSaveInterface = new ProjectSaveInterface(
    new SharedRestApiClient(config),
  );
  const committedRevision = await projectSaveInterface.save(
    saved.project.projectId,
    saved.revision.revisionId,
    editedComposition,
  );
  const created = await templateInterface.createTemplate({
    projectId: saved.project.projectId,
    revisionId: committedRevision.revision_id,
    name: "Reusable cut",
  });
  assert.equal(created.name, "Reusable cut");
  const committedEditorRevision =
    await projectManager.readCurrentRevisionAndSourceReferences(
      ownerId,
      saved.project.projectId,
    );
  assert.ok(committedEditorRevision !== null);
  assert.notEqual(
    committedEditorRevision.revision.revisionId,
    saved.revision.revisionId,
  );
  assert.equal(
    committedRevision.revision_id,
    committedEditorRevision.revision.revisionId,
  );

  const detail = await templateInterface.readTemplate(created.template_id);
  assert.deepEqual(detail.composition, editedComposition);
  assert.deepEqual(detail.source_ids, [sourceId]);

  const ownerChoices = await server.inject({
    method: "GET",
    url: "/api/templates?page=1&page_size=20",
    headers: { cookie: ownerCookie },
  });
  assert.equal(ownerChoices.statusCode, 200);
  assert.deepEqual(ownerChoices.json().choices, [
    { template_id: created.template_id, name: "Reusable cut" },
  ]);

  const deniedCreate = await server.inject({
    method: "POST",
    url: "/api/templates",
    headers: otherOwnerHeaders,
    payload: {
      project_id: saved.project.projectId,
      revision_id: saved.revision.revisionId,
      name: "Not owned",
    },
  });
  assert.equal(deniedCreate.statusCode, 404);

  const derivedProject = await server.inject({
    method: "POST",
    url: "/api/projects/from-template",
    headers: { cookie: ownerCookie },
    payload: { name: "Independent project", template_id: created.template_id },
  });
  assert.equal(derivedProject.statusCode, 201, derivedProject.body);
  const derivedProjectId = (derivedProject.json() as { project_id: string }).project_id;

  const deniedRename = await server.inject({
    method: "PATCH",
    url: `/api/templates/${created.template_id}`,
    headers: { ...otherOwnerHeaders, origin: config.application.origin },
    payload: { name: "Stolen name" },
  });
  assert.equal(deniedRename.statusCode, 404);

  const originalTemplate = await templateManager.readOwnedTemplate(
    ownerId,
    created.template_id,
  );
  for (const originHeaders of [
    {},
    { origin: "https://foreign.example.test" },
  ]) {
    const deniedByOrigin = await server.inject({
      method: "PATCH",
      url: `/api/templates/${created.template_id}`,
      headers: { cookie: ownerCookie, ...originHeaders },
      payload: { name: "Rejected origin rename" },
    });
    assert.equal(deniedByOrigin.statusCode, 403, deniedByOrigin.body);
    assert.deepEqual(
      await templateManager.readOwnedTemplate(ownerId, created.template_id),
      originalTemplate,
    );
  }

  const deniedRemoval = await server.inject({
    method: "DELETE",
    url: `/api/templates/${created.template_id}`,
    headers: otherOwnerHeaders,
  });
  assert.equal(deniedRemoval.statusCode, 404);

  const renamed = await templateInterface.renameTemplate(
    created.template_id,
    "Renamed cut",
  );
  assert.deepEqual(renamed, {
    template_id: created.template_id,
    name: "Renamed cut",
  });
  const renamedTemplate = await templateManager.readOwnedTemplate(
    ownerId,
    created.template_id,
  );
  assert.ok(renamedTemplate !== null);
  assert.equal(renamedTemplate.name, "Renamed cut");
  assert.deepEqual(renamedTemplate.composition, editedComposition);
  assert.deepEqual(renamedTemplate.sourceIds, [sourceId]);

  const removed = await templateInterface.removeTemplate(created.template_id);
  assert.equal(removed.template_id, created.template_id);
  assert.equal(
    await templateManager.readOwnedTemplate(ownerId, created.template_id),
    null,
  );
  assert.equal(
    (await sourceManager.readReadyOwnedSource(ownerId, sourceId)).sourceId,
    sourceId,
  );
  const independentSavedProject =
    await projectManager.readCurrentRevisionAndSourceReferences(
      ownerId,
      derivedProjectId,
    );
  assert.ok(independentSavedProject !== null);
  assert.deepEqual(independentSavedProject.revision.composition, editedComposition);
  assert.deepEqual(independentSavedProject.revision.sourceIds, [sourceId]);

  // This test-only ownership inconsistency simulates a stale protected input;
  // foreign keys are briefly disabled only in the temporary fixture so the
  // authorization gate can prove it denies a revision with an unowned source.
  const connection = connectivity.getConnection();
  connection.exec("PRAGMA foreign_keys = OFF");
  connection
    .prepare("UPDATE media_sources SET owner_account_id = ? WHERE source_id = ?")
    .run(otherOwnerId, sourceId);
  connection.exec("PRAGMA foreign_keys = ON");
  const deniedUnownedSourceCreate = await server.inject({
    method: "POST",
    url: "/api/templates",
    headers: { cookie: ownerCookie },
    payload: {
      project_id: saved.project.projectId,
      revision_id: committedRevision.revision_id,
      name: "Unavailable source",
    },
  });
  assert.equal(deniedUnownedSourceCreate.statusCode, 404);
  assert.deepEqual(
    await templateManager.readOwnedTemplatePage(ownerId, 1, 20),
    { choices: [], totalPages: 0 },
  );
});
