import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import Fastify from "fastify";

import { AuthenticationProducer } from "../backend/src/authentication/authentication-producer.ts";
import { FastifyApiRegistrationHost } from "../backend/src/api/fastify-api-registration-host.ts";
import { ProjectRevisionSaveController } from "../backend/src/api/projects/project-revision-save-controller.ts";
import { ProtectedOperationExecutionController } from "../backend/src/api/protected-operation-execution-controller.ts";
import { IdentityAndAuthenticationStateDataAccessManager } from "../backend/src/data-access/identity-and-authentication-state-data-access-manager.ts";
import { ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager } from "../backend/src/data-access/project-ownership-and-immutable-revision-history-data-access-manager.ts";
import { OwnerAuthorizationProducer } from "../backend/src/security/owner-authorization-producer.ts";
import { SQLiteDatastore } from "../backend/src/persistence/sqlite-datastore.ts";
import { SqliteConnectivityProvider } from "../backend/src/persistence/sqlite-connectivity-provider.ts";
import { SqliteTransactionScope } from "../backend/src/persistence/sqlite-transaction-scope.ts";
import { ProjectSaveInterface } from "../frontend/src/api/projects/project-save-interface.ts";
import { SharedRestApiClient } from "../frontend/src/api/shared-rest-api-client.ts";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CompositionAuthoringController } from "../frontend/src/controllers/editor/composition-authoring-controller.ts";
import { CompositionPreviewController } from "../frontend/src/controllers/editor/composition-preview-controller.ts";
import { EffectStackController, visualEffectAvailability } from "../frontend/src/controllers/editor/effect-stack-controller.ts";
import { EditorEffectInspectorComponent } from "../frontend/src/components/editor/inspector/editor-effect-inspector-component.tsx";
import { EditorCompositionState } from "../frontend/src/state/editor/editor-composition-state.ts";
import { EditorUiState } from "../frontend/src/state/editor/editor-ui-state.ts";
import { InspectorDraftState } from "../frontend/src/state/editor/inspector-draft-state.ts";
import { ProjectFrameRate, VisualEffectKind } from "../frontend/src/types/domain.ts";

const geometry = {
  xPercent: 0,
  yPercent: 0,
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
};

function makeComposition({ includeMedia = false } = {}) {
  const clips = [];
  const tracks = [
    {
      trackId: "visual-track",
      kind: "visual",
      name: "Picture",
      locked: false,
      muted: false,
      visible: true,
    },
  ];

  if (includeMedia) {
    clips.push(
      {
        clipId: "first-shot",
        trackId: "visual-track",
        interval: { startFrame: 0, durationFrames: 24 },
        kind: "image",
        sourceId: "shared-source",
        visual: structuredClone(geometry),
        effects: [],
      },
      {
        clipId: "second-shot",
        trackId: "visual-track",
        interval: { startFrame: 24, durationFrames: 24 },
        kind: "image",
        sourceId: "shared-source",
        visual: structuredClone(geometry),
        effects: [],
      },
      {
        clipId: "title-caption",
        trackId: "caption-track",
        interval: { startFrame: 0, durationFrames: 24 },
        kind: "caption",
        visual: {
          text: "Title",
          fontFamilyId: "test-local-font",
          bold: false,
          italic: false,
          fontSizePixels: 48,
          xPercent: 10,
          yPercent: 10,
          textColor: { red: 255, green: 255, blue: 255 },
          backgroundColor: { red: 0, green: 0, blue: 0 },
          backgroundOpacityPercent: 0,
          opacityPercent: 100,
          fadeInFrames: 0,
          fadeOutFrames: 0,
        },
        effects: [],
      },
    );
    tracks.push({
      trackId: "caption-track",
      kind: "visual",
      name: "Titles",
      locked: false,
      muted: false,
      visible: true,
    });
  }

  return {
    canvas: {
      width: 1280,
      height: 720,
      backgroundColor: { red: 0, green: 0, blue: 0 },
    },
    frameRate: ProjectFrameRate.F24,
    tracks,
    clips,
    transitions: [],
  };
}

test("UC-14 edits an ordered, clip-specific effect stack and renders its pixels", async () => {
  const projectId = "uc14-editor-project";
  const compositionState = new EditorCompositionState();
  const editorUiState = new EditorUiState();
  const inspectorDraftState = new InspectorDraftState();
  const composition = makeComposition({ includeMedia: true });

  assert.equal(
    compositionState.initializeFromProjectOpen(projectId, {
      project_id: projectId,
      name: "Effect test",
      revision_id: "uc14-revision-1",
      composition,
      source_ids: ["shared-source"],
    }),
    true,
  );
  editorUiState.initializeProjectView(projectId);
  editorUiState.setSelectionCompositionReader(
    (activeProjectId) =>
      compositionState.getProjectProjection(activeProjectId)?.workingComposition ?? null,
  );

  const previewRequests = [];
  const draftPreviewRequests = [];
  // This test-only collaborator records preview requests so the real state and
  // authoring controllers can be exercised without initializing browser media.
  const previewSink = {
    getCompositionVersion: () => 7,
    resolveCaptionFontFamily: () => "sans-serif",
    requestSample: (...args) => previewRequests.push(args),
    requestDraftSample: (...args) => {
      draftPreviewRequests.push(args);
      return Promise.resolve();
    },
    handlePresentationFailure(error) {
      throw error;
    },
  };
  const authoringController = new CompositionAuthoringController(
    compositionState,
    editorUiState,
  );
  authoringController.setCaptionFontFamilyResolver(() => "sans-serif");
  const effectStackController = new EffectStackController(
    authoringController,
    previewSink,
    inspectorDraftState,
    compositionState,
    editorUiState,
  );

  const first = effectStackController.addEffect({
    projectId,
    clipId: "first-shot",
    effectId: VisualEffectKind.Brightness,
  });
  const second = effectStackController.addEffect({
    projectId,
    clipId: "first-shot",
    effectId: VisualEffectKind.Sepia,
  });
  assert.equal(first.accepted, true);
  assert.equal(second.accepted, true);
  assert.ok(first.effectEntryId);
  assert.ok(second.effectEntryId);

  const draftResult = effectStackController.updateParameterDraft({
    projectId,
    clipId: "first-shot",
    effectEntryId: first.effectEntryId,
    parameter: "amountPercent",
    value: 40,
  });
  assert.equal(draftResult.accepted, true);
  assert.equal(draftPreviewRequests.length, 1);
  assert.equal(
    compositionState
      .getProjectProjection(projectId)
      .workingComposition.clips[0].effects[0].parameters.amountPercent,
    0,
    "parameter typing remains a draft until Apply",
  );

  let draft = inspectorDraftState.getProjection().draft;
  assert.equal(draft.kind, "effect");
  assert.equal(draft.parameters.amountPercent, 40);

  const inspectorProps = {
    projectId,
    compositionState,
    inspectorDraftState,
    effectStackController,
    onDiscardDraft: (discardProjectId, clipId, effectEntryId) =>
      effectStackController.discardEffectDraft({
        projectId: discardProjectId,
        clipId,
        effectEntryId,
      }),
  };
  const effectMarkup = renderToStaticMarkup(
    React.createElement(EditorEffectInspectorComponent, {
      ...inspectorProps,
      clipId: "first-shot",
    }),
  );
  assert.match(effectMarkup, /Applied visual effects/);
  assert.match(effectMarkup, /Brightness/);
  assert.match(effectMarkup, />Apply<\/button>/);
  assert.match(effectMarkup, />Cancel<\/button>/);

  const captionMarkup = renderToStaticMarkup(
    React.createElement(EditorEffectInspectorComponent, {
      ...inspectorProps,
      clipId: "title-caption",
    }),
  );
  assert.match(captionMarkup, /Gaussian Blur/);
  assert.match(captionMarkup, /disabled=""/);
  assert.match(captionMarkup, /not supported for caption clips/i);

  const previewRequestsBeforeCancel = previewRequests.length;
  effectStackController.discardEffectDraft({
    projectId,
    clipId: "first-shot",
    effectEntryId: first.effectEntryId,
  });
  assert.equal(inspectorDraftState.getProjection().draft, null);
  assert.equal(previewRequests.length, previewRequestsBeforeCancel + 1);

  const applyDraftResult = effectStackController.updateParameterDraft({
    projectId,
    clipId: "first-shot",
    effectEntryId: first.effectEntryId,
    parameter: "amountPercent",
    value: 40,
  });
  assert.equal(applyDraftResult.accepted, true);
  draft = inspectorDraftState.getProjection().draft;
  assert.equal(draft.kind, "effect");
  const applied = effectStackController.configureEffect({
    projectId,
    clipId: "first-shot",
    effectEntryId: first.effectEntryId,
    draft: { kind: VisualEffectKind.Brightness, amountPercent: 40 },
  });
  assert.equal(applied.accepted, true);
  assert.equal(inspectorDraftState.getProjection().draft, null);

  const reordered = effectStackController.reorderEffect({
    projectId,
    clipId: "first-shot",
    effectEntryId: first.effectEntryId,
    destinationIndex: 1,
  });
  assert.equal(reordered.accepted, true);
  assert.deepEqual(reordered.orderedEffectEntryIds, [
    second.effectEntryId,
    first.effectEntryId,
  ]);

  const removed = effectStackController.removeEffect({
    projectId,
    clipId: "first-shot",
    effectEntryId: second.effectEntryId,
  });
  assert.equal(removed.accepted, true);
  const currentComposition = compositionState.getProjectProjection(projectId).workingComposition;
  const firstShot = currentComposition.clips.find((clip) => clip.clipId === "first-shot");
  const secondShot = currentComposition.clips.find((clip) => clip.clipId === "second-shot");
  assert.deepEqual(firstShot.effects, [
    {
      effectEntryId: first.effectEntryId,
      parameters: { kind: VisualEffectKind.Brightness, amountPercent: 40 },
    },
  ]);
  assert.deepEqual(secondShot.effects, [], "a clip sharing the source stays unchanged");
  assert.ok(previewRequests.length >= 5, "accepted stack changes request preview samples");

  const caption = currentComposition.clips.find((clip) => clip.clipId === "title-caption");
  const unavailable = visualEffectAvailability(caption, VisualEffectKind.GaussianBlur);
  assert.equal(unavailable.available, false);
  assert.match(unavailable.explanation, /not supported for caption clips/i);
  const rejected = effectStackController.addEffect({
    projectId,
    clipId: "title-caption",
    effectId: VisualEffectKind.GaussianBlur,
  });
  assert.equal(rejected.accepted, false);
  assert.match(rejected.issue.message, /not supported for caption clips/i);

  // Node does not supply the browser ImageData constructor. This scoped test
  // polyfill supplies that pixel buffer API only; CompositionPreviewController
  // performs the actual brightness/contrast operations under test.
  const priorImageData = Object.getOwnPropertyDescriptor(globalThis, "ImageData");
  class TestImageData {
    constructor(data, width, height) {
      this.data = new Uint8ClampedArray(data);
      this.width = width;
      this.height = height;
    }
  }
  Object.defineProperty(globalThis, "ImageData", {
    configurable: true,
    writable: true,
    value: TestImageData,
  });
  try {
    const preview = Object.create(CompositionPreviewController.prototype);
    const sourcePixels = new TestImageData(new Uint8ClampedArray([100, 120, 140, 77]), 1, 1);
    const orderedPixels = preview.applyEffectStack(firstShot, sourcePixels, [
      {
        effectEntryId: "brightness-first",
        parameters: { kind: VisualEffectKind.Brightness, amountPercent: 20 },
      },
      {
        effectEntryId: "contrast-second",
        parameters: { kind: VisualEffectKind.Contrast, amountPercent: 200 },
      },
    ]);
    const reversePixels = preview.applyEffectStack(firstShot, sourcePixels, [
      {
        effectEntryId: "contrast-first",
        parameters: { kind: VisualEffectKind.Contrast, amountPercent: 200 },
      },
      {
        effectEntryId: "brightness-second",
        parameters: { kind: VisualEffectKind.Brightness, amountPercent: 20 },
      },
    ]);
    assert.deepEqual(Array.from(orderedPixels.data), [174, 214, 254, 77]);
    assert.deepEqual(Array.from(reversePixels.data), [123, 163, 203, 77]);
    assert.deepEqual(Array.from(sourcePixels.data), [100, 120, 140, 77]);
  } finally {
    if (priorImageData === undefined) {
      delete globalThis.ImageData;
    } else {
      Object.defineProperty(globalThis, "ImageData", priorImageData);
    }
  }
});

test("UC-14 saves effect stacks only after session and owner authorization", async () => {
  // The temporary SQLite database, accounts, and sessions below are test-only
  // fixtures. The production save operation persists only its submitted project revision.
  const directory = await mkdtemp(join(tmpdir(), "reelflow-uc14-"));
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
  let apiServer;
  let previousFetch;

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
    const ownerAccountId = "uc14-owner";
    const otherAccountId = "uc14-other";
    const projectId = "uc14-project";
    const initialRevisionId = "uc14-revision-1";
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

    const initialComposition = makeComposition();
    const compositionWithEffects = structuredClone(initialComposition);
    compositionWithEffects.clips.push({
      clipId: "saved-title",
      trackId: "visual-track",
      interval: { startFrame: 0, durationFrames: 24 },
      kind: "caption",
      visual: {
        text: "Saved title",
        fontFamilyId: "local-sans",
        bold: false,
        italic: false,
        fontSizePixels: 42,
        xPercent: 10,
        yPercent: 12,
        textColor: { red: 255, green: 255, blue: 255 },
        backgroundColor: { red: 0, green: 0, blue: 0 },
        backgroundOpacityPercent: 0,
        opacityPercent: 100,
        fadeInFrames: 0,
        fadeOutFrames: 0,
      },
      effects: [
        {
          effectEntryId: "saved-effect-one",
          parameters: { kind: VisualEffectKind.Brightness, amountPercent: 15 },
        },
        {
          effectEntryId: "saved-effect-two",
          parameters: { kind: VisualEffectKind.Sepia, amountPercent: 60 },
        },
      ],
    });

    database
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
        "2026-01-01T00:00:00.000Z",
        JSON.stringify(initialComposition),
      );
    database
      .prepare(
        `INSERT INTO personal_projects (
          project_id, owner_account_id, name, current_revision_id, modified_at_utc
        ) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(projectId, ownerAccountId, "Effect project", initialRevisionId, "2026-01-01T00:00:00.000Z");

    const projectData = new ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager(
      connectivity,
      transactionScope,
      {},
    );
    const authentication = new AuthenticationProducer(identityState);
    const ownerAuthorization = new OwnerAuthorizationProducer(
      projectData,
      {},
      {},
      {},
      {},
    );
    const protectedExecution = new ProtectedOperationExecutionController(
      authentication,
      ownerAuthorization,
    );
    const saveController = new ProjectRevisionSaveController(
      projectData,
    );
    const apiHost = new FastifyApiRegistrationHost(
      authentication,
      {},
      {},
      saveController,
      {},
      {},
      {},
      {},
      {},
      {},
      {},
      protectedExecution,
      {},
      {},
      runtimeConfig,
      {},
      {},
    );

    apiServer = Fastify({ logger: false });
    apiServer.post("/api/projects/:project_id/revisions", (request, reply) =>
      apiHost.dispatchRevisionSave(request, reply),
    );
    await apiServer.listen({ host: "127.0.0.1", port: 0 });
    const address = apiServer.server.address();
    assert.ok(address && typeof address === "object");

    const clientConfig = {
      ...runtimeConfig,
      application: {
        ...runtimeConfig.application,
        api_origin: `http://127.0.0.1:${address.port}`,
      },
    };
    const projectSaveInterface = new ProjectSaveInterface(
      new SharedRestApiClient(clientConfig),
    );

    // A real browser supplies same-origin cookies for credentials: include.
    // Node fetch has no cookie jar, so this test-only adapter attaches the
    // persisted session token to the real local HTTP request.
    previousFetch = globalThis.fetch;
    let activeSessionToken = ownerSessionToken;
    globalThis.fetch = (input, init = {}) => {
      const headers = new Headers(init.headers);
      headers.set("cookie", `reelflow_session=${activeSessionToken}`);
      return previousFetch(input, { ...init, headers });
    };

    const savedRevision = await projectSaveInterface.save(
      projectId,
      initialRevisionId,
      compositionWithEffects,
    );
    assert.equal(savedRevision.project_id, projectId);
    assert.notEqual(savedRevision.revision_id, initialRevisionId);

    const savedRow = database
      .prepare("SELECT composition_json FROM project_revisions WHERE revision_id = ?")
      .get(savedRevision.revision_id);
    const savedComposition = JSON.parse(savedRow.composition_json);
    assert.deepEqual(savedComposition.clips[0].effects, compositionWithEffects.clips[0].effects);

    const beforeUnauthorizedSave = database
      .prepare(
        `SELECT p.current_revision_id, COUNT(r.revision_id) AS revision_count
         FROM personal_projects AS p
         JOIN project_revisions AS r ON r.project_id = p.project_id
         WHERE p.project_id = ?
         GROUP BY p.current_revision_id`,
      )
      .get(projectId);
    activeSessionToken = otherSessionToken;
    await assert.rejects(
      projectSaveInterface.save(
        projectId,
        savedRevision.revision_id,
        compositionWithEffects,
      ),
      (error) => {
        assert.equal(error.code, "resource_unavailable");
        assert.equal(error.httpStatus, 404);
        return true;
      },
    );
    const afterUnauthorizedSave = database
      .prepare(
        `SELECT p.current_revision_id, COUNT(r.revision_id) AS revision_count
         FROM personal_projects AS p
         JOIN project_revisions AS r ON r.project_id = p.project_id
         WHERE p.project_id = ?
         GROUP BY p.current_revision_id`,
      )
      .get(projectId);
    assert.deepEqual(afterUnauthorizedSave, beforeUnauthorizedSave);
  } finally {
    if (previousFetch !== undefined) {
      globalThis.fetch = previousFetch;
    }
    if (apiServer !== undefined) {
      await apiServer.close();
    }
    if (datastore !== undefined) {
      await datastore.execute((database) => database.close());
    }
    if (connectivity.isInitialized()) {
      connectivity.getConnection().close();
    }
    await rm(directory, { recursive: true, force: true });
  }
});
