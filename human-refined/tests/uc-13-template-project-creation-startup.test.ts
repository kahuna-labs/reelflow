import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import { QueryClient } from "@tanstack/react-query";
import test from "node:test";

import { AuthenticationProducer } from "../backend/src/authentication/authentication-producer";
import { AccountOwnedContentRetrievalController } from "../backend/src/api/protected/account-owned-content-retrieval-controller";
import { ProtectedOperationExecutionController } from "../backend/src/api/protected-operation-execution-controller";
import { FastifyApiRegistrationHost } from "../backend/src/api/fastify-api-registration-host";
import { FastifyHttpOutcomeMapper } from "../backend/src/api/fastify-http-outcome-mapper";
import { FastifyRequestCorrelationHook } from "../backend/src/api/fastify-request-correlation-hook";
import { PersonalProjectLifecycleController } from "../backend/src/api/projects/personal-project-lifecycle-controller";
import { ImmutableSourceMediaStorageDataAccessManager } from "../backend/src/data-access/immutable-source-media-storage-data-access-manager";
import { IdentityAndAuthenticationStateDataAccessManager } from "../backend/src/data-access/identity-and-authentication-state-data-access-manager";
import { ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager } from "../backend/src/data-access/project-ownership-and-immutable-revision-history-data-access-manager";
import { ReusableTemplateLifecycleDataAccessManager } from "../backend/src/data-access/reusable-template-lifecycle-data-access-manager";
import { ProjectFrameRate } from "../backend/src/domain/composition";
import type { PersonalReusableProjectTemplateEntity } from "../backend/src/domain/projects";
import type { BrowserRuntimeIssue } from "../frontend/src/contracts/httpTransport";
import type { ProjectLifecycleTransportResponse } from "../frontend/src/contracts/transport/projects";
import type { RuntimeConfig } from "../backend/src/config/runtimeConfig";
import { SQLiteDatastore } from "../backend/src/persistence/sqlite-datastore";
import { SqliteConnectivityProvider } from "../backend/src/persistence/sqlite-connectivity-provider";
import { SqliteOwnedSourceMediaMetadataRepository } from "../backend/src/persistence/sqlite-owned-source-media-repository";
import { SqlitePersonalTemplateRepository } from "../backend/src/persistence/sqlite-personal-template-repository";
import { SqliteTransactionScope } from "../backend/src/persistence/sqlite-transaction-scope";
import { DurableMediaStorage } from "../backend/src/storage/durable-media-storage";
import { OwnerAuthorizationProducer } from "../backend/src/security/owner-authorization-producer";
import { FastifyCorsPolicy } from "../backend/src/security/fastify-cors-policy";
import { FastifyCsrfOriginGuard } from "../backend/src/security/fastify-csrf-origin-guard";
import { ProjectLibraryInterface } from "../frontend/src/api/projects/project-library-interface";
import { SharedRestApiClient } from "../frontend/src/api/shared-rest-api-client";
import { TemplateLifecycleInterface } from "../frontend/src/api/templates/template-lifecycle-interface";
import { ProjectFromTemplateCreationMutation } from "../frontend/src/mutations/projects/project-from-template-creation-mutation";
import { ProjectOpenQuery } from "../frontend/src/queries/projects/project-open-query";
import { SelectedTemplateQuery } from "../frontend/src/queries/templates/selected-template-query";
import { TemplateChoicesQuery } from "../frontend/src/queries/templates/template-choices-query";
import {
  AccountIdentityProjectionState,
  type SelectedTemplateRuntimeProjection,
} from "../frontend/src/state/browserState";

function sessionHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

test("UC-13 registers protected template creation and persists an independent project", async (t) => {
  // The temporary SQLite file and directly seeded accounts/session/template/source
  // rows are test fixtures for the already-owned inputs. The operation under test
  // runs through the real Fastify routes, authentication, authorization, and
  // project/template persistence. Unrelated route controllers are not invoked.
  const temporaryRoot = mkdtempSync(join(tmpdir(), "reelflow-uc13-"));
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
  connectivity
    .getConnection()
    .exec(
      readFileSync(
        fileURLToPath(
          new URL(
            "../backend/src/persistence/sqlite_application_store.sql",
            import.meta.url,
          ),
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
  const ownerId = "account-uc13-owner";
  const otherOwnerId = "account-uc13-other";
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

  const sourceId = "source-uc13-owner";
  const sourceMetadata = {
    kind: "video",
    durationSeconds: 2,
    width: 640,
    height: 360,
    frameRate: 24,
    hasAudio: false,
  } as const;
  connectivity
    .getConnection()
    .prepare(`
      INSERT INTO media_sources (
        source_id, owner_account_id, filename, byte_size, sha256_hex,
        metadata_json, storage_object_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      sourceId,
      ownerId,
      "owned-source.mp4",
      16,
      "a".repeat(64),
      JSON.stringify(sourceMetadata),
      "storage-uc13-owner-source",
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
        trackId: "visual-track-uc13",
        kind: "visual" as const,
        name: "Visual 1",
        locked: false,
        muted: false,
        visible: true,
      },
    ],
    clips: [
      {
        clipId: "video-clip-uc13",
        trackId: "visual-track-uc13",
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

  const template: PersonalReusableProjectTemplateEntity = {
    templateId: "template-uc13-owner",
    ownerAccountId: ownerId,
    name: "Owned starter",
    composition,
    sourceIds: [sourceId],
  };
  const otherTemplate: PersonalReusableProjectTemplateEntity = {
    ...template,
    templateId: "template-uc13-other",
    ownerAccountId: otherOwnerId,
    name: "Other starter",
    sourceIds: [],
    composition: { ...composition, clips: [] },
  };

  await transactionScope.runTransaction(() =>
    templateRepository.insertTemplate(template),
  );
  await transactionScope.runTransaction(() =>
    templateRepository.insertTemplate(otherTemplate),
  );

  const authenticationProducer = new AuthenticationProducer(identityState);
  const ownerAuthorizationProducer = new OwnerAuthorizationProducer(
    projectManager,
    templateManager,
    sourceManager,
    {} as never,
    {} as never,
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
  const projectLifecycleController = new PersonalProjectLifecycleController(
    projectManager,
    templateManager,
  );
  const protectedOperationController =
    new ProtectedOperationExecutionController(
      authenticationProducer,
      ownerAuthorizationProducer,
    );
  const host = new FastifyApiRegistrationHost(
    authenticationProducer,
    {} as never,
    projectLifecycleController,
    {} as never,
    {} as never,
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
    new FastifyCsrfOriginGuard({ validateUnsafeOrigin() {} } as never, config),
  );
  await host.register_backend_routes(server);

  const ownerHeaders = { cookie: `reelflow_session=${ownerToken}` };
  const otherOwnerHeaders = { cookie: `reelflow_session=${otherOwnerToken}` };
  const choices = await server.inject({
    method: "GET",
    url: "/api/templates?page=1&page_size=20",
    headers: ownerHeaders,
  });
  assert.equal(choices.statusCode, 200);
  assert.deepEqual(choices.json().choices, [
    { template_id: template.templateId, name: template.name },
  ]);

  const deniedDetail = await server.inject({
    method: "GET",
    url: `/api/templates/${template.templateId}`,
    headers: otherOwnerHeaders,
  });
  assert.equal(deniedDetail.statusCode, 404);

  const deniedCreation = await server.inject({
    method: "POST",
    url: "/api/projects/from-template",
    headers: otherOwnerHeaders,
    payload: { name: "Not mine", template_id: template.templateId },
  });
  assert.equal(deniedCreation.statusCode, 404);

  const unauthenticatedChoices = await server.inject({
    method: "GET",
    url: "/api/templates?page=1&page_size=20",
  });
  assert.equal(unauthenticatedChoices.statusCode, 401);

  const unauthenticatedBlankCreation = await server.inject({
    method: "POST",
    url: "/api/projects",
    payload: { name: "Unauthenticated", frameRate: ProjectFrameRate.F24 },
  });
  assert.equal(unauthenticatedBlankCreation.statusCode, 401);
  assert.equal(
    (await projectManager.listOwnedProjectsWithCurrentRevision(ownerId)).length,
    0,
  );

  await server.listen({ host: "127.0.0.1", port: 0 });
  const address = server.server.address();
  assert.ok(address !== null && typeof address !== "string");
  config.application.api_origin = `http://127.0.0.1:${address.port}`;

  // Node fetch has no browser cookie jar, so the test adapter forwards the
  // fixture session cookie while the real browser REST client sends the request.
  const originalFetch = globalThis.fetch;
  let submittedBody: string | undefined;
  globalThis.fetch = (async (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("cookie", ownerHeaders.cookie);
    const requestUrl = input instanceof Request ? input.url : String(input);
    if (
      init?.method === "POST" &&
      new URL(requestUrl).pathname === "/api/projects/from-template" &&
      typeof init.body === "string"
    ) {
      submittedBody = init.body;
    }
    return originalFetch(input, { ...init, headers });
  }) as typeof fetch;
  restoreFetch = () => {
    globalThis.fetch = originalFetch;
  };

  const restClient = new SharedRestApiClient(config);
  const templateInterface = new TemplateLifecycleInterface(restClient);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const templateChoicesQuery = new TemplateChoicesQuery(
    queryClient,
    templateInterface,
  );
  const selectedTemplateQuery = new SelectedTemplateQuery(
    templateInterface,
    queryClient,
    {
      state: AccountIdentityProjectionState.Authenticated,
      identity: { accountId: ownerId, email: "owner@example.test" },
    },
  );
  const confirmedSelection = await new Promise<SelectedTemplateRuntimeProjection>(
    (resolve) => {
      let unsubscribe = (): void => {};
      unsubscribe = selectedTemplateQuery.subscribe(
        ownerId,
        template.templateId,
        (projection) => {
          if (
            projection.state === "confirmed" ||
            projection.state === "failed"
          ) {
            unsubscribe();
            resolve(projection);
          }
        },
      );
    },
  );
  assert.equal(confirmedSelection.state, "confirmed");
  if (confirmedSelection.state !== "confirmed") {
    throw new Error("The selected template did not resolve from its protected read");
  }
  const confirmedTemplate = confirmedSelection.template;
  if (confirmedTemplate === undefined) {
    throw new Error("A confirmed template projection must contain the template");
  }
  assert.equal(confirmedTemplate.ownerAccountId, ownerId);
  assert.equal(confirmedTemplate.templateId, template.templateId);
  assert.deepEqual(confirmedTemplate.sourceIds, [sourceId]);

  const confirmedChoices = await new Promise<string[]>((resolve) => {
    let unsubscribe = (): void => {};
    unsubscribe = templateChoicesQuery.subscribe(ownerId, 1, (projection) => {
      if (
        projection.state === "confirmed" ||
        projection.state === "unavailable"
      ) {
        unsubscribe();
        resolve(projection.choices.map((choice) => choice.templateId));
      }
    });
  });
  assert.deepEqual(confirmedChoices, [template.templateId]);

  let mutationCallbackProjectId: string | undefined;
  const mutation = new ProjectFromTemplateCreationMutation(
    queryClient,
    new ProjectLibraryInterface(restClient),
    {
      handleTemplateProjectCreationSuccess: async (
        project: ProjectLifecycleTransportResponse,
      ) => {
        mutationCallbackProjectId = project.project_id;
      },
      handleTemplateProjectCreationFailure: (issue: BrowserRuntimeIssue) => {
        throw issue;
      },
    } as never,
  );
  const created = await mutation.mutate({
    name: "Independent edit",
    template_id: confirmedTemplate.templateId,
  });
  assert.ok(submittedBody !== undefined);
  assert.deepEqual(JSON.parse(submittedBody), {
    name: "Independent edit",
    template_id: template.templateId,
  });
  assert.equal(mutationCallbackProjectId, created.project_id);
  queryClient.clear();

  const opened = await new ProjectOpenQuery(
    restClient,
    {} as never,
    {} as never,
  ).readProject(created.project_id);
  assert.equal(opened.project_id, created.project_id);
  assert.equal(opened.name, "Independent edit");
  assert.deepEqual(opened.composition, composition);
  assert.deepEqual(opened.source_ids, [sourceId]);
  assert.notEqual(created.project_id, template.templateId);

  const saved = await projectManager.readCurrentRevisionAndSourceReferences(
    ownerId,
    created.project_id,
  );
  assert.ok(saved);
  assert.equal(saved.project.name, "Independent edit");
  assert.equal(saved.revision.revisionId, created.revision_id);
  assert.deepEqual(saved.revision.composition, composition);
  assert.deepEqual(saved.revision.sourceIds, [sourceId]);
  assert.deepEqual(
    await templateManager.readTemplateForProjectCreation(
      ownerId,
      template.templateId,
    ),
    template,
  );

  const blank = await server.inject({
    method: "POST",
    url: "/api/projects",
    headers: ownerHeaders,
    payload: { name: "Blank edit", frameRate: ProjectFrameRate.F25 },
  });
  assert.equal(blank.statusCode, 201, blank.body);
  assert.equal(
    (await projectManager.readCurrentRevisionAndSourceReferences(
      ownerId,
      (blank.json() as { project_id: string }).project_id,
    ))?.revision.composition.frameRate,
    ProjectFrameRate.F25,
  );
});
