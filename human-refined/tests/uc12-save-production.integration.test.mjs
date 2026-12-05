import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import Database from "better-sqlite3";
import Fastify from "fastify";
import { QueryClient } from "@tanstack/react-query";

import { AuthenticationProducer } from "../backend/src/authentication/authentication-producer.ts";
import { AccountOwnedContentRetrievalController } from "../backend/src/api/protected/account-owned-content-retrieval-controller.ts";
import { ProtectedOperationExecutionController } from "../backend/src/api/protected-operation-execution-controller.ts";
import { FastifyApiRegistrationHost } from "../backend/src/api/fastify-api-registration-host.ts";
import { FastifyHttpOutcomeMapper } from "../backend/src/api/fastify-http-outcome-mapper.ts";
import { FastifyRequestCorrelationHook } from "../backend/src/api/fastify-request-correlation-hook.ts";
import { ProjectRevisionSaveController } from "../backend/src/api/projects/project-revision-save-controller.ts";
import { ProductionLifecycleController } from "../backend/src/api/production/production-lifecycle-controller.ts";
import { ProductionReadinessHandler } from "../backend/src/api/production/production-readiness-handler.ts";
import { IdentityAndAuthenticationStateDataAccessManager } from "../backend/src/data-access/identity-and-authentication-state-data-access-manager.ts";
import { ImmutableSourceMediaStorageDataAccessManager } from "../backend/src/data-access/immutable-source-media-storage-data-access-manager.ts";
import { ProductionJobLifecycleDataAccessManager } from "../backend/src/data-access/production-job-lifecycle-data-access-manager.ts";
import { ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager } from "../backend/src/data-access/project-ownership-and-immutable-revision-history-data-access-manager.ts";
import { OwnerAuthorizationProducer } from "../backend/src/security/owner-authorization-producer.ts";
import { FastifyCorsPolicy } from "../backend/src/security/fastify-cors-policy.ts";
import { FastifyCsrfOriginGuard } from "../backend/src/security/fastify-csrf-origin-guard.ts";
import { SQLiteDatastore } from "../backend/src/persistence/sqlite-datastore.ts";
import { SqliteConnectivityProvider } from "../backend/src/persistence/sqlite-connectivity-provider.ts";
import { SqliteOwnedSourceMediaRepositoryAdapter } from "../backend/src/persistence/sqlite-owned-source-media-repository.ts";
import { SqliteProductionJobLifecycleRepositoryAdapter } from "../backend/src/persistence/sqlite-production-job-lifecycle-repository.ts";
import { SqliteTransactionScope } from "../backend/src/persistence/sqlite-transaction-scope.ts";
import { DurableMediaStorage } from "../backend/src/storage/durable-media-storage.ts";
import { CompositionAuthoringController } from "../frontend/src/controllers/editor/composition-authoring-controller.ts";
import { ProjectSaveInterface } from "../frontend/src/api/projects/project-save-interface.ts";
import { ProductionSubmissionInterface } from "../frontend/src/api/production/production-submission-interface.ts";
import { SharedRestApiClient } from "../frontend/src/api/shared-rest-api-client.ts";
import { ProductionStatusQuery } from "../frontend/src/queries/production/production-status-query.ts";
import { ProductionArtifactDownloadService } from "../frontend/src/services/production/production-artifact-download-service.ts";
import { ProductionPreflightSaveMutation } from "../frontend/src/mutations/projects/production-preflight-save-mutation.ts";
import { EditorCompositionState } from "../frontend/src/state/editor/editor-composition-state.ts";
import { EditorUiState } from "../frontend/src/state/editor/editor-ui-state.ts";
import { InspectorDraftState } from "../frontend/src/state/editor/inspector-draft-state.ts";
import { ProductionJobLifecycleDataAccessManager_A } from "../backend/src/worker/data-access/production-job-lifecycle-data-access-manager.ts";
import { SqliteConnectivityProvider_A } from "../backend/src/worker/persistence/sqlite-connectivity-provider.ts";
import { SqliteTransactionScope_A } from "../backend/src/worker/persistence/sqlite-transaction-scope.ts";
import { CompositionOutputEffectRenderer } from "../backend/src/worker/rendering/composition-output-effect-renderer.ts";
import { ProductionRenderWorker } from "../backend/src/worker/production-render-worker.ts";

const execFileAsync = promisify(execFile);

function projectComposition(sourceId) {
  return {
    canvas: {
      width: 1280,
      height: 720,
      backgroundColor: { red: 0, green: 0, blue: 0 },
    },
    frameRate: 24,
    tracks: [
      {
        trackId: "image-track",
        kind: "visual",
        name: "Picture",
        locked: false,
        muted: false,
        visible: true,
      },
      {
        trackId: "visual-track",
        kind: "visual",
        name: "Visual",
        locked: false,
        muted: false,
        visible: true,
      },
    ],
    clips: [
      {
        kind: "image",
        clipId: "image-1",
        trackId: "image-track",
        interval: { startFrame: 0, durationFrames: 48 },
        sourceId,
        visual: {
          xPercent: 50,
          yPercent: 50,
          widthPercent: 100,
          heightPercent: 100,
          rotationDegrees: 0,
          flipHorizontal: false,
          flipVertical: false,
          opacityPercent: 100,
          fit: "contain",
          crop: { x: 0, y: 0, width: 1, height: 1 },
          fadeInFrames: 0,
          fadeOutFrames: 0,
        },
        effects: [],
      },
      {
        kind: "caption",
        clipId: "caption-1",
        trackId: "visual-track",
        interval: { startFrame: 0, durationFrames: 48 },
        visual: {
          text: "UC-12",
          fontFamilyId: "system-ui",
          bold: false,
          italic: false,
          fontSizePixels: 42,
          xPercent: 50,
          yPercent: 50,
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
}

async function createFixture(testName) {
  // These SQLite rows, sessions, private-storage files, and account identities
  // live only under this test's temporary directory and are removed afterward.
  const directory = await mkdtemp(join(tmpdir(), `reelflow-${testName}-`));
  const sqliteFile = join(directory, "test.sqlite");
  const schemaDatabase = new Database(sqliteFile);
  schemaDatabase.exec(
    await readFile(
      new URL("../backend/src/persistence/sqlite_application_store.sql", import.meta.url),
      "utf8",
    ),
  );
  schemaDatabase.close();

  const config = {
    application: {
      origin: "http://localhost",
      api_origin: "http://localhost",
      listen_host: "127.0.0.1",
      listen_port: 0,
    },
    sqlite: { file: sqliteFile },
    private_storage: {
      source_and_package_root: join(directory, "private"),
      production_artifact_root: join(directory, "production"),
    },
    render_tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
  };

  const connectivity = new SqliteConnectivityProvider(config);
  connectivity.initialize();
  const datastore = new SQLiteDatastore(config);
  const transactionScope = new SqliteTransactionScope(connectivity);
  const storage = new DurableMediaStorage(config);
  const accounts = new IdentityAndAuthenticationStateDataAccessManager(
    datastore,
    connectivity,
    transactionScope,
  );
  const sourceData = new ImmutableSourceMediaStorageDataAccessManager(
    new SqliteOwnedSourceMediaRepositoryAdapter(connectivity, transactionScope),
    transactionScope,
    storage,
  );
  const projects = new ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager(
    connectivity,
    transactionScope,
    sourceData,
  );
  const productionData = new ProductionJobLifecycleDataAccessManager(
    new SqliteProductionJobLifecycleRepositoryAdapter(
      connectivity,
      transactionScope,
    ),
    transactionScope,
  );
  const authentication = new AuthenticationProducer(accounts);
  const ownerAuthorization = new OwnerAuthorizationProducer(
    projects,
    {},
    sourceData,
    {},
    productionData,
  );
  const protectedOperations = new ProtectedOperationExecutionController(
    authentication,
    ownerAuthorization,
  );
  const accountContent = new AccountOwnedContentRetrievalController(
    ownerAuthorization,
    projects,
    {},
    sourceData,
    productionData,
    storage,
    config,
  );
  const saveController = new ProjectRevisionSaveController(projects);
  const productionController = new ProductionLifecycleController(
    protectedOperations,
    productionData,
    accountContent,
  );
  const apiServer = Fastify();
  // The route host registers the full API surface. Empty collaborators are only
  // registration placeholders for unrelated routes; save and production routes
  // use the real controllers and persistence participants created above.
  const unusedController = {};
  const apiHost = new FastifyApiRegistrationHost(
    authentication,
    unusedController,
    unusedController,
    saveController,
    unusedController,
    unusedController,
    unusedController,
    unusedController,
    new ProductionReadinessHandler(),
    productionController,
    accountContent,
    protectedOperations,
    new FastifyRequestCorrelationHook(),
    new FastifyHttpOutcomeMapper(),
    config,
    new FastifyCorsPolicy(config),
    new FastifyCsrfOriginGuard(
      {
        validateUnsafeOrigin(request, configuredOrigin) {
          const headers = { origin: request.headers.get("origin") };
          protectedOperations.validateUnsafeRequestOrigin(
            {
              headers,
              id: request.headers.get("x-request-id") ?? "",
            },
            configuredOrigin,
          );
        },
      },
      config,
    ),
  );
  await apiHost.register_backend_routes(apiServer);
  const address = await apiServer.listen({ host: "127.0.0.1", port: 0 });
  config.application.api_origin = address;

  const ownerId = randomUUID();
  const otherId = randomUUID();
  const ownerToken = randomBytes(32).toString("base64url");
  const otherToken = randomBytes(32).toString("base64url");
  const hashSession = (token) => createHash("sha256").update(token).digest("hex");
  await accounts.insertAccount({
    accountId: ownerId,
    email: `${ownerId}@example.test`,
    emailKey: `${ownerId}@example.test`,
    passwordVerifier: "test-only",
  });
  await accounts.insertAccount({
    accountId: otherId,
    email: `${otherId}@example.test`,
    emailKey: `${otherId}@example.test`,
    passwordVerifier: "test-only",
  });
  await accounts.insertSession({
    sessionTokenHash: hashSession(ownerToken),
    accountId: ownerId,
  });
  await accounts.insertSession({
    sessionTokenHash: hashSession(otherToken),
    accountId: otherId,
  });

  // Generate test-only source bytes, then store and register them through the
  // real durable media and source metadata participants.
  const sourceId = randomUUID();
  const storageObjectId = randomUUID();
  const { stdout: imageBytes } = await execFileAsync(
    "ffmpeg",
    [
      "-v", "error",
      "-f", "lavfi",
      "-i", "color=c=red:s=640x360",
      "-frames:v", "1",
      "-threads", "1",
      "-f", "image2pipe",
      "-vcodec", "png",
      "pipe:1",
    ],
    { encoding: "buffer", maxBuffer: 2 * 1024 * 1024 },
  );
  await storage.stageObject(storageObjectId, [imageBytes]);
  await sourceData.reserveAndCommitSource({
    sourceId,
    ownerAccountId: ownerId,
    filename: "uc12-source.png",
    byteSize: imageBytes.byteLength,
    sha256Hex: createHash("sha256").update(imageBytes).digest("hex"),
    metadata: { kind: "image", width: 640, height: 360 },
    storageObjectId,
  });
  const initialComposition = projectComposition(sourceId);
  const created = await projects.createProjectFromSavedComposition(
    ownerId,
    "UC-12 integration fixture",
    initialComposition,
    [sourceId],
  );
  const projectId = created.project.projectId;
  const openResponse = {
    project_id: projectId,
    name: created.project.name,
    revision_id: created.revision.revisionId,
    composition: created.revision.composition,
    source_ids: created.revision.sourceIds,
  };

  const originalFetch = globalThis.fetch;
  let sessionToken = ownerToken;
  globalThis.fetch = (input, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set("cookie", `reelflow_session=${sessionToken}`);
    return originalFetch(input, { ...init, headers });
  };

  return {
    directory,
    config,
    connectivity,
    datastore,
    transactionScope,
    storage,
    accounts,
    projects,
    productionData,
    ownerAuthorization,
    protectedOperations,
    accountContent,
    apiServer,
    ownerId,
    ownerToken,
    otherId,
    otherToken,
    projectId,
    initialRevisionId: created.revision.revisionId,
    initialComposition,
    sourceId,
    openResponse,
    originalFetch,
    setSession(token) {
      sessionToken = token;
    },
    saveInterface: new ProjectSaveInterface(new SharedRestApiClient(config)),
    submissionInterface: new ProductionSubmissionInterface(
      new SharedRestApiClient(config),
    ),
  };
}

async function disposeFixture(fixture, workerConnectivity) {
  if (workerConnectivity !== undefined) {
    const workerConnection = workerConnectivity.getConnection();
    if (workerConnection.open) {
      workerConnection.close();
    }
  }
  await fixture.apiServer.close();
  globalThis.fetch = fixture.originalFetch;
  fixture.datastore.close();
  fixture.connectivity.close();
  await rm(fixture.directory, { recursive: true, force: true });
}

async function createEditorRuntime(fixture) {
  // The real coordinator imports react-konva. Point Node's package entry at the
  // browser build for this non-rendering test; this avoids adding the optional
  // native canvas package while exercising the actual coordinator methods.
  const testRequire = createRequire(import.meta.url);
  const konvaNodeEntry = testRequire.resolve("konva");
  const browserKonva = testRequire("konva/lib/index.js");
  const Module = testRequire("node:module");
  const browserEntryModule = new Module(konvaNodeEntry);
  browserEntryModule.filename = konvaNodeEntry;
  browserEntryModule.loaded = true;
  browserEntryModule.exports = browserKonva;
  testRequire.cache[konvaNodeEntry] = browserEntryModule;

  const { BrowserRuntimeEditorCoordinator } = await import(
    "../frontend/src/components/editor/browser-runtime-editor.tsx"
  );
  const compositionState = new EditorCompositionState();
  const editorUiState = new EditorUiState();
  const inspectorDraftState = new InspectorDraftState();
  const authoring = new CompositionAuthoringController(
    compositionState,
    editorUiState,
  );
  // Composition state, authoring, and the editor coordinator are real. The
  // lightweight audio/feature-controller bindings are untouched by the
  // image-and-caption save and production flow exercised here.
  const preview = { resolveCaptionFontFamily: () => "system-ui" };
  const audioMix = { setCompositionPreviewController() {} };

  const runtime = new BrowserRuntimeEditorCoordinator({
    compositionState,
    editorUiState,
    inspectorDraftState,
    compositionAuthoringController: authoring,
    audioMixController: audioMix,
    captionEditingController: {},
    effectStackController: {},
    transitionEditingController: {},
    compositionPreviewController: preview,
    projectSaveInterface: fixture.saveInterface,
    projectRevisionIdentityInterface: {},
    mediaAssetInterface: {},
    sourceMediaCollectionQuery: {},
    sourceWaveformQuery: {},
    productionPanel: {},
    productionHistoryQuery: {},
    productionStatusQuery: {},
    productionArtifactDownloadService: {},
    productionSubmissionMutation: {},
    productionCancellationMutation: {},
    portableProjectPackageInterface: {},
  });

  return { compositionState, editorUiState, authoring, runtime };
}

test("UC-12 saves dirty composition before durable production, recovers the job, and serves its verified artifact", { timeout: 120_000 }, async () => {
  const fixture = await createFixture("uc12-production");
  let workerConnectivity;
  let editorUiState;

  try {
    const editor = await createEditorRuntime(fixture);
    editorUiState = editor.editorUiState;
    assert.equal(
      await editor.runtime.initializeFromSavedRevision(
        fixture.projectId,
        fixture.openResponse,
      ),
      true,
    );

    const firstEdit = editor.authoring.applyProjectSettings({
      projectId: fixture.projectId,
      backgroundColor: { red: 10, green: 20, blue: 30 },
    });
    assert.equal(firstEdit.accepted, true);
    assert.equal(editor.compositionState.getDirtyState(fixture.projectId), true);

    const pendingSave = editor.compositionState.beginSave("uc12-preflight-save");
    assert.ok(pendingSave);
    const settings = {
      outputFilename: "uc12-final.mp4",
      resolution: { width: 1280, height: 720 },
      frameRate: 24,
      quality: "draft",
    };
    let acceptedJob;
    let continuedRevision;
    const dialog = {
      async continueProductionPreflight(savedRevision, savedSettings, submittedComposition) {
        continuedRevision = savedRevision;
        const persisted = await fixture.projects.readCurrentRevisionAndSourceReferences(
          fixture.ownerId,
          fixture.projectId,
        );
        assert.equal(persisted.revision.revisionId, savedRevision.revision_id);
        assert.deepEqual(persisted.revision.composition, pendingSave.submittedComposition);
        assert.deepEqual(submittedComposition, pendingSave.submittedComposition);
        acceptedJob = await fixture.submissionInterface.submit(
          fixture.projectId,
          savedRevision.revision_id,
          savedSettings,
          "uc12-idempotency-key",
        );
      },
      retainPreflightDraft() {
        assert.fail("The successful preflight must continue production.");
      },
    };

    const preflight = new ProductionPreflightSaveMutation(
      fixture.saveInterface,
      editor.runtime,
    );
    const input = {
      projectId: fixture.projectId,
      expectedRevisionId: pendingSave.expectedRevisionId,
      composition: pendingSave.submittedComposition,
      activeProjectId: fixture.projectId,
      settings,
      dialog,
    };
    const savedRevision = await preflight.execute(input);

    // A real accepted edit during the network save remains in the working draft.
    assert.equal(
      editor.authoring.applyProjectSettings({
        projectId: fixture.projectId,
        backgroundColor: { red: 40, green: 50, blue: 60 },
      }).accepted,
      true,
    );
    await preflight.onSuccess(savedRevision, input, fixture.projectId);

    assert.deepEqual(continuedRevision, savedRevision);
    assert.equal(acceptedJob.state, "queued");
    assert.equal(acceptedJob.project_id, fixture.projectId);
    assert.equal(acceptedJob.revision_id, savedRevision.revision_id);
    assert.equal(
      (await fixture.projects.readCurrentRevisionIdentity(
        fixture.ownerId,
        fixture.projectId,
      )).revision_id,
      savedRevision.revision_id,
    );
    const afterPreflight = editor.compositionState.getProjectProjection(fixture.projectId);
    assert.equal(afterPreflight.savedRevisionId, savedRevision.revision_id);
    assert.deepEqual(afterPreflight.savedComposition, pendingSave.submittedComposition);
    assert.deepEqual(
      afterPreflight.workingComposition.canvas.backgroundColor,
      { red: 40, green: 50, blue: 60 },
    );
    assert.equal(editor.compositionState.getDirtyState(fixture.projectId), true);

    const replay = await fixture.submissionInterface.submit(
      fixture.projectId,
      savedRevision.revision_id,
      settings,
      "uc12-idempotency-key",
    );
    assert.equal(replay.job_id, acceptedJob.job_id);
    await assert.rejects(
      fixture.submissionInterface.submit(
        fixture.projectId,
        savedRevision.revision_id,
        { ...settings, outputFilename: "different.mp4" },
        "uc12-idempotency-key",
      ),
      (issue) => issue.code === "idempotency_conflict" && issue.httpStatus === 409,
    );

    const cancelJob = await fixture.submissionInterface.submit(
      fixture.projectId,
      savedRevision.revision_id,
      { ...settings, outputFilename: "cancel-me.mp4" },
    );
    const queuedCancelJob = await fixture.productionData.findOwnedJob(
      fixture.ownerId,
      cancelJob.job_id,
    );
    assert.equal(queuedCancelJob?.state, "queued");
    for (const originHeaders of [
      {},
      { origin: "https://foreign.example.test" },
    ]) {
      const deniedByOrigin = await fixture.apiServer.inject({
        method: "POST",
        url: `/api/production-jobs/${cancelJob.job_id}/cancel`,
        headers: {
          cookie: `reelflow_session=${fixture.ownerToken}`,
          ...originHeaders,
        },
      });
      assert.equal(deniedByOrigin.statusCode, 403, deniedByOrigin.body);
      assert.deepEqual(
        await fixture.productionData.findOwnedJob(fixture.ownerId, cancelJob.job_id),
        queuedCancelJob,
        "a denied cancellation origin cannot mutate the accepted job",
      );
    }
    const canceled = await fixture.apiServer.inject({
      method: "POST",
      url: `/api/production-jobs/${cancelJob.job_id}/cancel`,
      headers: {
        cookie: `reelflow_session=${fixture.ownerToken}`,
        origin: fixture.config.application.origin,
      },
    });
    assert.equal(canceled.statusCode, 200, canceled.body);
    assert.equal(canceled.json().state, "canceled");

    // Simulate a worker process stopping after its attempt was durably recorded.
    workerConnectivity = new SqliteConnectivityProvider_A(fixture.config);
    const firstWorkerTransactions = new SqliteTransactionScope_A(workerConnectivity);
    const firstWorkerLifecycle = new ProductionJobLifecycleDataAccessManager_A(
      workerConnectivity,
      firstWorkerTransactions,
    );
    const interrupted = await firstWorkerLifecycle.claimNextEligibleJob(3);
    assert.equal(interrupted.jobId, acceptedJob.job_id);
    assert.equal(interrupted.state, "processing");
    assert.equal(await firstWorkerLifecycle.recordAttemptStart(interrupted.jobId, 1), true);
    workerConnectivity.getConnection().close();

    // Startup recovery requeues the same durable job and renders its captured revision.
    workerConnectivity = new SqliteConnectivityProvider_A(fixture.config);
    const workerTransactions = new SqliteTransactionScope_A(workerConnectivity);
    const workerLifecycle = new ProductionJobLifecycleDataAccessManager_A(
      workerConnectivity,
      workerTransactions,
    );
    const worker = new ProductionRenderWorker(
      workerLifecycle,
      new CompositionOutputEffectRenderer(),
      fixture.storage,
      fixture.config,
    );
    await worker.processStarted();
    await worker.queueReady();

    const succeeded = await fixture.productionData.findOwnedJob(
      fixture.ownerId,
      acceptedJob.job_id,
    );
    assert.equal(succeeded.state, "succeeded");
    assert.equal(succeeded.capturedRevisionId, savedRevision.revision_id);
    assert.deepEqual(succeeded.capturedSourceIds, [fixture.sourceId]);
    assert.deepEqual(succeeded.settings, settings);
    assert.equal(succeeded.submittedAtUtc, acceptedJob.submitted_at_utc);
    assert.equal(succeeded.attemptCount, 2);
    assert.ok(succeeded.artifactId);

    const history = await fixture.apiServer.inject({
      method: "GET",
      url: `/api/projects/${fixture.projectId}/production-jobs`,
      headers: { cookie: `reelflow_session=${fixture.ownerToken}` },
    });
    assert.equal(history.statusCode, 200, history.body);
    assert.deepEqual(
      new Set(history.json().jobs.map((job) => job.state)),
      new Set(["succeeded", "canceled"]),
    );

    const status = await fixture.apiServer.inject({
      method: "GET",
      url: `/api/production-jobs/${acceptedJob.job_id}`,
      headers: { cookie: `reelflow_session=${fixture.ownerToken}` },
    });
    assert.equal(status.statusCode, 200, status.body);
    assert.equal(status.json().revision_id, savedRevision.revision_id);

    const artifact = await fixture.apiServer.inject({
      method: "GET",
      url: `/api/production-jobs/${acceptedJob.job_id}/artifact`,
      headers: { cookie: `reelflow_session=${fixture.ownerToken}` },
    });
    assert.equal(artifact.statusCode, 200, artifact.body);
    assert.equal(artifact.headers["content-type"], "video/mp4");
    assert.match(artifact.headers["content-disposition"], /uc12-final\.mp4/);
    assert.ok(artifact.rawPayload.length > 8);
    assert.equal(artifact.rawPayload.toString("ascii", 4, 8), "ftyp");

    // The browser download APIs are represented only at the platform edge; the
    // status query, protected artifact GET, response validation, and Blob are real.
    const queryClient = new QueryClient();
    const statusQuery = new ProductionStatusQuery(
      new SharedRestApiClient(fixture.config),
      queryClient,
      {},
    );
    const downloadService = new ProductionArtifactDownloadService(
      statusQuery,
      new SharedRestApiClient(fixture.config),
    );
    const previousWindow = globalThis.window;
    const previousDocument = globalThis.document;
    const browserDownloadEvents = [];
    globalThis.window = {
      URL: {
        createObjectURL(blob) {
          assert.equal(blob.type, "video/mp4");
          browserDownloadEvents.push({ type: "create", size: blob.size });
          return "blob:uc12-artifact";
        },
        revokeObjectURL(url) {
          browserDownloadEvents.push({ type: "revoke", url });
        },
      },
      setTimeout(callback) {
        callback();
        return 1;
      },
    };
    globalThis.document = {
      body: {
        appendChild(anchor) {
          browserDownloadEvents.push({ type: "append", filename: anchor.download });
        },
      },
      createElement(tag) {
        assert.equal(tag, "a");
        return {
          style: {},
          click() {
            browserDownloadEvents.push({
              type: "click",
              filename: this.download,
              href: this.href,
            });
          },
          remove() {
            browserDownloadEvents.push({ type: "remove" });
          },
        };
      },
    };
    try {
      await downloadService.download(acceptedJob.job_id, {
        accountId: fixture.ownerId,
        projectId: fixture.projectId,
        historyJob: { jobId: acceptedJob.job_id, projectId: fixture.projectId },
      });
    } finally {
      globalThis.window = previousWindow;
      globalThis.document = previousDocument;
      queryClient.clear();
    }
    assert.ok(browserDownloadEvents.some((event) => event.type === "click" && event.filename === "uc12-final.mp4"));
    assert.ok(browserDownloadEvents.some((event) => event.type === "revoke" && event.url === "blob:uc12-artifact"));

    fixture.setSession(fixture.otherToken);
    await assert.rejects(
      fixture.submissionInterface.submit(
        fixture.projectId,
        savedRevision.revision_id,
        { ...settings, outputFilename: "other-owner.mp4" },
        "other-owner-key",
      ),
      (issue) => issue.code === "resource_unavailable" && issue.httpStatus === 404,
    );
    const deniedCancellation = await fixture.apiServer.inject({
      method: "POST",
      url: `/api/production-jobs/${cancelJob.job_id}/cancel`,
      headers: {
        cookie: `reelflow_session=${fixture.otherToken}`,
        origin: fixture.config.application.origin,
      },
    });
    assert.equal(deniedCancellation.statusCode, 404);

    const deniedStatus = await fixture.apiServer.inject({
      method: "GET",
      url: `/api/production-jobs/${acceptedJob.job_id}`,
      headers: { cookie: `reelflow_session=${fixture.otherToken}` },
    });
    assert.equal(deniedStatus.statusCode, 404);
    const deniedHistory = await fixture.apiServer.inject({
      method: "GET",
      url: `/api/projects/${fixture.projectId}/production-jobs`,
      headers: { cookie: `reelflow_session=${fixture.otherToken}` },
    });
    assert.equal(deniedHistory.statusCode, 404);
    const deniedArtifact = await fixture.apiServer.inject({
      method: "GET",
      url: `/api/production-jobs/${acceptedJob.job_id}/artifact`,
      headers: { cookie: `reelflow_session=${fixture.otherToken}` },
    });
    assert.equal(deniedArtifact.statusCode, 404);
    const canceledArtifact = await fixture.apiServer.inject({
      method: "GET",
      url: `/api/production-jobs/${cancelJob.job_id}/artifact`,
      headers: { cookie: `reelflow_session=${fixture.ownerToken}` },
    });
    assert.equal(canceledArtifact.statusCode, 404);
  } finally {
    if (editorUiState !== undefined) {
      editorUiState.clearProjectView(fixture.projectId);
    }
    await disposeFixture(fixture, workerConnectivity);
  }
});

test("UC-12 conflicted preflight save retains both drafts and does not submit production", { timeout: 60_000 }, async () => {
  const fixture = await createFixture("uc12-save-conflict");
  let editorUiState;

  try {
    const editor = await createEditorRuntime(fixture);
    editorUiState = editor.editorUiState;
    assert.equal(
      await editor.runtime.initializeFromSavedRevision(
        fixture.projectId,
        fixture.openResponse,
      ),
      true,
    );
    assert.equal(
      editor.authoring.applyProjectSettings({
        projectId: fixture.projectId,
        backgroundColor: { red: 1, green: 2, blue: 3 },
      }).accepted,
      true,
    );

    const pendingSave = editor.compositionState.beginSave("uc12-stale-preflight");
    assert.ok(pendingSave);
    const competingComposition = {
      ...fixture.initialComposition,
      canvas: {
        ...fixture.initialComposition.canvas,
        backgroundColor: { red: 90, green: 80, blue: 70 },
      },
    };
    const competingRevision = await fixture.projects.appendRevision(
      fixture.ownerId,
      fixture.projectId,
      fixture.initialRevisionId,
      competingComposition,
    );
    const settings = {
      outputFilename: "must-not-submit.mp4",
      resolution: { width: 1280, height: 720 },
      frameRate: 24,
      quality: "balanced",
    };
    let retainedIssue;
    let submitCalls = 0;
    const dialog = {
      async continueProductionPreflight() {
        submitCalls += 1;
      },
      retainPreflightDraft(issue) {
        retainedIssue = issue;
      },
    };
    const preflight = new ProductionPreflightSaveMutation(
      fixture.saveInterface,
      editor.runtime,
    );
    const input = {
      projectId: fixture.projectId,
      expectedRevisionId: pendingSave.expectedRevisionId,
      composition: pendingSave.submittedComposition,
      activeProjectId: fixture.projectId,
      settings,
      dialog,
    };

    let issue;
    try {
      await preflight.execute(input);
      assert.fail("The stale preflight save must conflict.");
    } catch (error) {
      issue = error;
    }
    preflight.onError(issue, input);

    assert.equal(issue.code, "revision_conflict");
    assert.equal(issue.httpStatus, 409);
    assert.equal(retainedIssue.code, "revision_conflict");
    assert.equal(submitCalls, 0);
    assert.equal(
      (await fixture.projects.readCurrentRevisionIdentity(
        fixture.ownerId,
        fixture.projectId,
      )).revision_id,
      competingRevision.revisionId,
    );
    assert.equal(
      editor.compositionState.getProjectProjection(fixture.projectId).savedRevisionId,
      fixture.initialRevisionId,
    );
    assert.deepEqual(
      editor.compositionState.getProjectProjection(fixture.projectId).workingComposition,
      pendingSave.submittedComposition,
    );
    assert.equal(editor.compositionState.getDirtyState(fixture.projectId), true);
    assert.equal(
      editor.compositionState.getSaveOperationState(fixture.projectId).state,
      "failed",
    );
    assert.ok(
      editor.compositionState.beginSave("uc12-explicit-retry-after-conflict"),
      "a settled preflight conflict must leave a later explicit save available",
    );
    assert.equal(
      fixture.connectivity
        .getConnection()
        .prepare("SELECT COUNT(*) AS count FROM production_jobs")
        .get().count,
      0,
    );
  } finally {
    if (editorUiState !== undefined) {
      editorUiState.clearProjectView(fixture.projectId);
    }
    await disposeFixture(fixture);
  }
});

test("UC-12 production acceptance enforces the documented per-account in-flight limit", { timeout: 60_000 }, async () => {
  const fixture = await createFixture("uc12-production-limit");

  try {
    const settings = {
      outputFilename: "capacity-0.mp4",
      resolution: { width: 1280, height: 720 },
      frameRate: 24,
      quality: "draft",
    };

    for (let index = 0; index < 20; index += 1) {
      await fixture.submissionInterface.submit(
        fixture.projectId,
        fixture.initialRevisionId,
        { ...settings, outputFilename: `capacity-${index}.mp4` },
      );
    }

    await assert.rejects(
      fixture.submissionInterface.submit(
        fixture.projectId,
        fixture.initialRevisionId,
        { ...settings, outputFilename: "capacity-overflow.mp4" },
      ),
      (issue) => issue.code === "production_limit_reached" && issue.httpStatus === 429,
    );
    assert.equal(
      fixture.connectivity
        .getConnection()
        .prepare("SELECT COUNT(*) AS count FROM production_jobs WHERE owner_account_id = ?")
        .get(fixture.ownerId).count,
      20,
      "the rejected twenty-first request must not create a partial job",
    );
  } finally {
    await disposeFixture(fixture);
  }
});

