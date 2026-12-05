import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import Database from "better-sqlite3";

import { AuthenticationProducer } from "../backend/src/authentication/authentication-producer.ts";
import { IdentityAndAuthenticationStateDataAccessManager } from "../backend/src/data-access/identity-and-authentication-state-data-access-manager.ts";
import { ImmutableSourceMediaStorageDataAccessManager } from "../backend/src/data-access/immutable-source-media-storage-data-access-manager.ts";
import { ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager } from "../backend/src/data-access/project-ownership-and-immutable-revision-history-data-access-manager.ts";
import { ProjectRevisionSaveController } from "../backend/src/api/projects/project-revision-save-controller.ts";
import { AccountOwnedContentRetrievalController } from "../backend/src/api/protected/account-owned-content-retrieval-controller.ts";
import { ProtectedOperationExecutionController } from "../backend/src/api/protected-operation-execution-controller.ts";
import { FastifyApiRegistrationHost } from "../backend/src/api/fastify-api-registration-host.ts";
import { FastifyRequestCorrelationHook } from "../backend/src/api/fastify-request-correlation-hook.ts";
import { FastifyHttpOutcomeMapper } from "../backend/src/api/fastify-http-outcome-mapper.ts";
import { FastifyCorsPolicy } from "../backend/src/security/fastify-cors-policy.ts";
import { FastifyCsrfOriginGuard } from "../backend/src/security/fastify-csrf-origin-guard.ts";
import { OwnerAuthorizationProducer } from "../backend/src/security/owner-authorization-producer.ts";
import { SQLiteDatastore } from "../backend/src/persistence/sqlite-datastore.ts";
import { SqliteConnectivityProvider } from "../backend/src/persistence/sqlite-connectivity-provider.ts";
import { SqliteOwnedSourceMediaRepositoryAdapter } from "../backend/src/persistence/sqlite-owned-source-media-repository.ts";
import { SqliteTransactionScope } from "../backend/src/persistence/sqlite-transaction-scope.ts";
import { DurableMediaStorage } from "../backend/src/storage/durable-media-storage.ts";
import { EditorCompositionState } from "../frontend/src/state/editor/editor-composition-state.ts";
import { getEditorUiState } from "../frontend/src/state/editor/editor-ui-state-root.ts";
import { CompositionAuthoringController } from "../frontend/src/controllers/editor/composition-authoring-controller.ts";
import { TransitionEditingController } from "../frontend/src/controllers/editor/transition-editing-controller.ts";
import { ProjectFrameRate, VisualEffectKind, VisualTransitionKind } from "../frontend/src/types/domain.ts";
import { SharedRestApiClient } from "../frontend/src/api/shared-rest-api-client.ts";
import { ProjectSaveInterface } from "../frontend/src/api/projects/project-save-interface.ts";
import { ProjectOpenQuery } from "../frontend/src/queries/projects/project-open-query.ts";
import Fastify from "fastify";

function track(trackId, kind) {
  return kind === "visual"
    ? { trackId, kind, name: trackId, locked: false, muted: false, visible: true }
    : { trackId, kind, name: trackId, locked: false, muted: false, gainPercent: 100, envelopePoints: [] };
}

function caption(clipId, startFrame, effects = []) {
  return {
    kind: "caption",
    clipId,
    trackId: "visual-2",
    interval: { startFrame, durationFrames: 48 },
    groupId: "opening",
    visual: {
      text: `Frame ${startFrame}`,
      fontFamilyId: "sans",
      bold: false,
      italic: false,
      fontSizePixels: 36,
      xPercent: 50,
      yPercent: 85,
      textColor: { red: 255, green: 255, blue: 255 },
      backgroundColor: { red: 0, green: 0, blue: 0 },
      backgroundOpacityPercent: 50,
      opacityPercent: 100,
      fadeInFrames: 0,
      fadeOutFrames: 0,
    },
    effects,
  };
}

function visualProperties() {
  return {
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
  };
}

function audioMix() {
  return {
    gainPercent: 100,
    muted: false,
    fadeInSeconds: 0,
    fadeOutSeconds: 0,
    envelopePoints: [{ pointId: "audio-envelope-1", timeSeconds: 1, gainPercent: 80 }],
  };
}

function composition() {
  return {
    canvas: { width: 1280, height: 720, backgroundColor: { red: 0, green: 0, blue: 0 } },
    frameRate: ProjectFrameRate.F24,
    tracks: [track("visual-1", "visual"), track("visual-2", "visual"), {
      ...track("audio-1", "audio"),
      envelopePoints: [{ pointId: "track-envelope-1", timeSeconds: 1, gainPercent: 75 }],
    }],
    clips: [
      {
        kind: "video",
        clipId: "video-1",
        trackId: "visual-1",
        interval: { startFrame: 0, durationFrames: 48 },
        groupId: "opening",
        sourceId: "source-video",
        sourceStartSeconds: 0,
        playbackSpeed: 1,
        visual: visualProperties(),
        effects: [{
        effectEntryId: "effect-1",
        parameters: { kind: VisualEffectKind.Brightness, amountPercent: 12 },
        }],
        embeddedAudio: { enabled: false, mix: audioMix() },
      },
      {
        kind: "video",
        clipId: "video-2",
        trackId: "visual-1",
        interval: { startFrame: 48, durationFrames: 48 },
        groupId: "opening",
        sourceId: "source-video",
        sourceStartSeconds: 2,
        playbackSpeed: 1,
        visual: visualProperties(),
        effects: [],
        embeddedAudio: { enabled: false, mix: audioMix() },
      },
      caption("caption-1", 0, [{
        effectEntryId: "caption-effect-1",
        parameters: { kind: VisualEffectKind.Brightness, amountPercent: 8 },
      }]),
      {
        kind: "audio",
        clipId: "audio-1",
        trackId: "audio-1",
        interval: { startFrame: 0, durationFrames: 96 },
        sourceId: "source-video",
        sourceStartSeconds: 0,
        playbackSpeed: 1,
        mix: audioMix(),
      },
    ],
    transitions: [{
      transitionId: "transition-1",
      outgoingClipId: "video-1",
      incomingClipId: "video-2",
      kind: VisualTransitionKind.CrossDissolve,
      durationFrames: 12,
    }],
  };
}

test("UC-9 edits share reversible composition history and protected saves persist and reopen the committed snapshot", async () => {
  // SQLite, identity, session, and ready-source rows are disposable fixtures only; no production data is touched.
  const work = await mkdtemp(join(tmpdir(), "reelflow-uc9-"));
  let connectivity;
  let datastore;
  let apiServer;
  let originalFetch;
  let testSessionToken;
  let editorCompositionState;
  let editorUiState;
  let projectId;

  try {
    const sqliteFile = join(work, "test.sqlite");
    const schema = await readFile(new URL("../backend/src/persistence/sqlite_application_store.sql", import.meta.url), "utf8");
    const schemaDatabase = new Database(sqliteFile);
    schemaDatabase.exec(schema);
    schemaDatabase.close();

    const config = {
      application: { origin: "http://localhost", api_origin: "http://localhost", listen_host: "127.0.0.1", listen_port: 0 },
      sqlite: { file: sqliteFile },
      private_storage: { source_and_package_root: join(work, "private"), production_artifact_root: join(work, "production") },
      render_tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
    };
    connectivity = new SqliteConnectivityProvider(config);
    connectivity.initialize();
    datastore = new SQLiteDatastore(config);
    const transactionScope = new SqliteTransactionScope(connectivity);
    const accounts = new IdentityAndAuthenticationStateDataAccessManager(datastore, connectivity, transactionScope);
    const sourceRepository = new SqliteOwnedSourceMediaRepositoryAdapter(connectivity, transactionScope);
    const mediaStorage = new DurableMediaStorage(config);
    const sourceData = new ImmutableSourceMediaStorageDataAccessManager(sourceRepository, transactionScope, mediaStorage);
    const projects = new ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager(connectivity, transactionScope, sourceData);

    const ownerId = randomUUID();
    const otherId = randomUUID();
    await accounts.insertAccount({ accountId: ownerId, email: "owner@example.test", emailKey: "owner@example.test", passwordVerifier: "test-only" });
    await accounts.insertAccount({ accountId: otherId, email: "other@example.test", emailKey: "other@example.test", passwordVerifier: "test-only" });
    const videoMetadata = { kind: "video", durationSeconds: 10, width: 1280, height: 720, frameRate: 24, hasAudio: true };
    connectivity.getConnection().prepare(`
      INSERT INTO media_sources (
        source_id, owner_account_id, filename, byte_size, sha256_hex,
        metadata_json, storage_object_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run("source-video", ownerId, "source.mp4", 1024, "a".repeat(64), JSON.stringify(videoMetadata), "test-storage-object");
    const ownerToken = randomBytes(32).toString("base64url");
    const otherToken = randomBytes(32).toString("base64url");
    const sessionHash = (token) => createHash("sha256").update(token).digest("hex");
    await accounts.insertSession({ sessionTokenHash: sessionHash(ownerToken), accountId: ownerId });
    await accounts.insertSession({ sessionTokenHash: sessionHash(otherToken), accountId: otherId });

    const initialComposition = composition();
    const created = await projects.createProjectFromSavedComposition(ownerId, "UC-9 fixture", initialComposition, ["source-video"]);
    projectId = created.project.projectId;
    const openResponse = {
      project_id: projectId,
      name: created.project.name,
      revision_id: created.revision.revisionId,
      composition: created.revision.composition,
      source_ids: created.revision.sourceIds,
    };

    editorUiState = getEditorUiState();
    editorCompositionState = new EditorCompositionState();
    assert.equal(editorCompositionState.initializeFromProjectOpen(projectId, openResponse), true);
    assert.equal(editorCompositionState.setProjectSourceMetadata(projectId, {
      accountId: ownerId,
      state: "confirmed",
      sources: [{ sourceId: "source-video", filename: "source.mp4", kind: "video", metadata: videoMetadata }],
    }), true);
    editorUiState.initializeProjectView(projectId);
    const authoring = new CompositionAuthoringController(editorCompositionState, editorUiState);
    // BrowserRuntimeEditor supplies this lookup from CompositionPreviewController; the fixture exposes its one known font.
    authoring.setCaptionFontFamilyResolver((fontId) => fontId === "sans" ? "sans-serif" : null);
    // BrowserRuntimeEditor also wires the real transition validator; preview sampling and inspector drafts are not used by this reconciliation call.
    authoring.setTransitionEditingController(new TransitionEditingController(editorCompositionState, authoring, {}, editorUiState, {}));

    const addedTrack = authoring.addTrack({ projectId, type: "visual" });
    assert.equal(addedTrack.accepted, true);
    const insertionTrackId = editorCompositionState.getProjectProjection(projectId).workingComposition.tracks
      .find((candidate) => candidate.trackId !== "visual-1" && candidate.trackId !== "visual-2" && candidate.kind === "visual").trackId;
    const sourceCollection = {
      accountId: ownerId,
      state: "confirmed",
      sources: [{ sourceId: "source-video", filename: "source.mp4", kind: "video", metadata: videoMetadata }],
    };
    const insertionGestureId = authoring.beginSourceInsertionGesture(sourceCollection, "source-video", insertionTrackId, 5);
    assert.equal(typeof insertionGestureId, "string");
    const insertion = authoring.commitSourceInsertionGesture(sourceCollection, insertionGestureId, "source-video", insertionTrackId, 5);
    assert.equal(insertion.accepted, true, insertion.reason);

    for (let color = 1; color <= 21; color += 1) {
      const edit = authoring.applyProjectSettings({
        projectId,
        backgroundColor: { red: color, green: 30, blue: 60 },
      });
      assert.equal(edit.accepted, true, `background edit ${color} should be accepted: ${JSON.stringify(edit)}`);
    }
    assert.equal(editorCompositionState.getProjectProjection(projectId).undoStack.length, 20);
    assert.equal(authoring.canUndo(projectId), true);
    assert.equal(authoring.undo(projectId).accepted, true);
    assert.equal(authoring.canRedo(projectId), true);
    assert.equal(authoring.applyProjectSettings({
      projectId,
      backgroundColor: { red: 22, green: 30, blue: 60 },
    }).accepted, true);
    assert.equal(authoring.canRedo(projectId), false, "a new edit clears the redo branch");
    assert.equal(editorCompositionState.getDirtyState(projectId), true);

    const authentication = new AuthenticationProducer(accounts);
    const ownerAuthorization = new OwnerAuthorizationProducer(projects, {}, {}, {}, {});
    const protectedOperations = new ProtectedOperationExecutionController(authentication, ownerAuthorization);
    const accountOwnedContent = new AccountOwnedContentRetrievalController(
      ownerAuthorization,
      projects,
      {},
      sourceData,
      {},
      mediaStorage,
      config,
    );
    const saveController = new ProjectRevisionSaveController(projects);
    const submitted = editorCompositionState.getProjectProjection(projectId).workingComposition;
    apiServer = Fastify();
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
      unusedController,
      unusedController,
      accountOwnedContent,
      protectedOperations,
      new FastifyRequestCorrelationHook(),
      new FastifyHttpOutcomeMapper(),
      config,
      new FastifyCorsPolicy(config),
      new FastifyCsrfOriginGuard({}, config),
    );
    await apiHost.register_backend_routes(apiServer);
    const address = await apiServer.listen({ host: "127.0.0.1", port: 0 });
    config.application.api_origin = address;

    // Node fetch has no browser cookie jar; this test adapter attaches the same server-managed session cookie a Chromium request sends with credentials: include, then uses real HTTP to Fastify.
    originalFetch = globalThis.fetch;
    testSessionToken = ownerToken;
    globalThis.fetch = (input, init = {}) => {
      const headers = new Headers(init.headers);
      headers.set("cookie", `reelflow_session=${testSessionToken}`);
      return originalFetch(input, { ...init, headers });
    };
    const saveInterface = new ProjectSaveInterface(new SharedRestApiClient(config));
    const savedRevision = await saveInterface.save(projectId, created.revision.revisionId, submitted);
    assert.equal(savedRevision.project_id, projectId);
    assert.notEqual(savedRevision.revision_id, created.revision.revisionId);

    testSessionToken = otherToken;
    await assert.rejects(
      saveInterface.save(projectId, savedRevision.revision_id, submitted),
      (error) => error.code === "resource_unavailable",
    );

    const committed = await projects.readCurrentRevisionAndSourceReferences(ownerId, projectId);
    assert.deepEqual(committed.revision.composition, submitted);
    assert.equal(committed.revision.revisionNumber, created.revision.revisionNumber + 1);
    assert.deepEqual(committed.revision.sourceIds, ["source-video"]);

    testSessionToken = ownerToken;
    await assert.rejects(
      saveInterface.save(projectId, created.revision.revisionId, submitted),
      (error) => error.code === "revision_conflict" && error.httpStatus === 409,
    );
    assert.equal((await projects.readCurrentRevisionIdentity(ownerId, projectId)).revision_id, savedRevision.revision_id);

    const projectOpenQuery = new ProjectOpenQuery(
      new SharedRestApiClient(config),
      {},
      {},
    );
    const savedOpenResponse = await projectOpenQuery.readProject(projectId);
    assert.deepEqual(savedOpenResponse.composition, submitted);
    assert.deepEqual(savedOpenResponse.source_ids, ["source-video"]);
    assert.equal(editorCompositionState.reconcileSavedRevision(savedRevision, submitted), true);
    assert.equal(editorCompositionState.getDirtyState(projectId), false);
    editorCompositionState.clearProjectContext(projectId);
    assert.equal(editorCompositionState.initializeFromProjectOpen(projectId, savedOpenResponse), true);
    assert.deepEqual(editorCompositionState.getProjectProjection(projectId).workingComposition, submitted);
    assert.equal(editorCompositionState.getDirtyState(projectId), false);
  } finally {
    if (projectId !== undefined) {
      editorCompositionState?.clearProjectContext(projectId);
      editorUiState?.clearProjectView(projectId);
    }
    if (originalFetch !== undefined) {
      globalThis.fetch = originalFetch;
    }
    if (apiServer !== undefined) {
      await apiServer.close();
    }
    if (datastore !== undefined) {
      datastore.database.close();
    }
    if (connectivity !== undefined) {
      connectivity.connection.close();
    }
    await rm(work, { recursive: true, force: true });
  }
});

test("UC-9 timeline commands preserve project constraints and keep view interactions outside composition history", () => {
  const projectId = randomUUID();
  const compositionState = new EditorCompositionState();
  const uiState = getEditorUiState();
  const saved = {
    project_id: projectId,
    name: "UC-9 authoring fixture",
    revision_id: randomUUID(),
    composition: composition(),
    source_ids: ["source-video"],
  };

  try {
    assert.equal(compositionState.initializeFromProjectOpen(projectId, saved), true);
    assert.equal(compositionState.setProjectSourceMetadata(projectId, {
      accountId: randomUUID(),
      state: "confirmed",
      sources: [{
        sourceId: "source-video",
        filename: "source.mp4",
        kind: "video",
        metadata: { kind: "video", durationSeconds: 10, width: 1280, height: 720, frameRate: 24, hasAudio: true },
      }],
    }), true);
    uiState.initializeProjectView(projectId);
    const authoring = new CompositionAuthoringController(compositionState, uiState);
    authoring.setCaptionFontFamilyResolver((fontId) => fontId === "sans" ? "sans-serif" : null);
    authoring.setTransitionEditingController(new TransitionEditingController(compositionState, authoring, {}, uiState, {}));

    const initialComposition = compositionState.getProjectProjection(projectId).workingComposition;
    assert.equal(authoring.applyProjectSettings({ projectId, frameRate: ProjectFrameRate.F25 }).accepted, true);
    const at25fps = compositionState.getProjectProjection(projectId).workingComposition;
    assert.equal(at25fps.frameRate, ProjectFrameRate.F25);
    assert.equal(at25fps.clips.find((clip) => clip.clipId === "video-2").interval.startFrame, 50);
    assert.equal(at25fps.clips.find((clip) => clip.clipId === "video-2").sourceStartSeconds, 2);
    assert.equal(authoring.applyProjectSettings({ projectId, frameRate: ProjectFrameRate.F24 }).accepted, true);

    const addedVisual = authoring.addTrack({ projectId, type: "visual" });
    const addedAudio = authoring.addTrack({ projectId, type: "audio" });
    assert.equal(addedVisual.accepted, true);
    assert.equal(addedAudio.accepted, true);
    const workingTracks = () => compositionState.getProjectProjection(projectId).workingComposition.tracks;
    const extraVisual = workingTracks().find((track) => track.kind === "visual" && !["visual-1", "visual-2"].includes(track.trackId));
    const extraAudio = workingTracks().find((track) => track.kind === "audio" && track.trackId !== "audio-1");
    assert.ok(extraVisual);
    assert.ok(extraAudio);
    assert.equal(authoring.renameTrack({ projectId, trackId: extraVisual.trackId, name: "Overlay" }).accepted, true);
    assert.equal(authoring.setTrackLocked({ projectId, trackId: "visual-1", locked: true }).accepted, true);
    const lockedEdit = authoring.moveSelectedClipsByFrames({ projectId, clipIds: ["video-1"], deltaFrames: 1 });
    assert.equal(lockedEdit.accepted, false);
    assert.equal(lockedEdit.issue.code, "track_locked");
    assert.equal(authoring.setTrackLocked({ projectId, trackId: "visual-1", locked: false }).accepted, true);
    assert.equal(authoring.setTrackVisible({ projectId, trackId: extraVisual.trackId, visible: false }).accepted, true);
    assert.equal(authoring.setTrackMuted({ projectId, trackId: extraAudio.trackId, muted: true }).accepted, true);
    assert.equal(authoring.reorderTrack({ projectId, trackId: extraAudio.trackId, direction: "up" }).accepted, true);
    assert.equal(
      workingTracks().findIndex((track) => track.trackId === extraAudio.trackId),
      workingTracks().findIndex((track) => track.trackId === "audio-1") - 1,
      "moving the lower audio track up places it above the prior track",
    );
    const beforeViewChanges = compositionState.getProjectProjection(projectId).workingComposition;
    assert.equal(uiState.setTrackHeight(projectId, "visual-1", 52), true);
    uiState.setTimelineZoom(projectId, 1.5);
    uiState.setTimelineViewport(projectId, 3, 8);
    assert.equal(uiState.setPlayhead(projectId, 48), true);
    const marker = uiState.addTimelineMarker(projectId, 48);
    assert.ok(marker);
    authoring.updateSnapTargets({ projectId, marker });
    assert.deepEqual(authoring.resolveSnapCandidate({
      projectId,
      candidateFrame: 49,
      candidateScreenX: 100,
      targets: [{ targetId: marker.markerId, frame: 48, screenX: 102 }],
      altKey: false,
      proximityPixels: 4,
    }), { frame: 48, targetId: marker.markerId, guideScreenX: 102 });
    uiState.setMarkerPosition(projectId, marker.markerId, 60);
    authoring.updateSnapTargets({ projectId, marker: { markerId: marker.markerId, frame: 60 } });
    assert.deepEqual(authoring.resolveSnapCandidate({
      projectId,
      candidateFrame: 49,
      candidateScreenX: 100,
      targets: [{ targetId: marker.markerId, frame: 48, screenX: 102 }],
      altKey: false,
      proximityPixels: 4,
    }), { frame: 49 });
    assert.deepEqual(authoring.resolveSnapCandidate({
      projectId,
      candidateFrame: 49,
      candidateScreenX: 100,
      targets: [{ targetId: marker.markerId, frame: 60, screenX: 102 }],
      altKey: true,
      proximityPixels: 4,
    }), { frame: 49 });
    assert.deepEqual(compositionState.getProjectProjection(projectId).workingComposition, beforeViewChanges);
    assert.equal(compositionState.getDirtyState(projectId), true);

    assert.equal(authoring.removeTrack({ projectId, trackId: extraVisual.trackId }).accepted, true);
    assert.equal(authoring.removeTrack({ projectId, trackId: extraAudio.trackId }).accepted, true);
    assert.equal(authoring.ungroup({ projectId, selectedClipIds: ["video-1", "video-2", "caption-1"] }).accepted, true);
    assert.equal(authoring.group({ projectId, selectedClipIds: ["video-1", "video-2", "caption-1"] }).accepted, true);
    assert.equal(authoring.moveSelectedClipsByFrames({ projectId, clipIds: ["caption-1"], deltaFrames: 24 }).accepted, true);
    const moved = compositionState.getProjectProjection(projectId).workingComposition;
    assert.equal(moved.clips.find((clip) => clip.clipId === "video-1").interval.startFrame, 24);
    assert.equal(moved.clips.find((clip) => clip.clipId === "video-2").interval.startFrame, 72);
    assert.equal(authoring.trimSelectedClipByFrames({ projectId, clipId: "caption-1", edge: "end", deltaFrames: 12 }).accepted, true);
    const cut = authoring.cut({ projectId, clipIds: ["caption-1"], playheadFrame: 60 });
    assert.equal(cut.accepted, true, cut.issue?.message);
    assert.equal(cut.createdClipIds.length, 1);
    const cutCaptionIds = ["caption-1", cut.createdClipIds[0]];
    assert.equal(authoring.copy({ projectId, clipIds: cutCaptionIds }).copied, true);
    const pasted = authoring.pasteAtPlayhead({ projectId, playheadFrame: 120 });
    assert.equal(pasted.accepted, true, pasted.issue?.message);
    assert.equal(pasted.createdClipIds.length, 2);
    assert.equal(authoring.delete({ projectId, clipIds: pasted.createdClipIds }).accepted, true);
    assert.equal(authoring.ungroup({ projectId, selectedClipIds: cutCaptionIds }).accepted, true);
    assert.equal(authoring.rippleDelete({ projectId, clipId: "caption-1" }).accepted, true);
    const finalComposition = compositionState.getProjectProjection(projectId).workingComposition;
    assert.equal(finalComposition.clips.some((clip) => clip.clipId === "caption-1"), false);
    assert.equal(finalComposition.clips.find((clip) => clip.clipId === cut.createdClipIds[0]).interval.startFrame, 24);
    assert.deepEqual(initialComposition.canvas, finalComposition.canvas);
  } finally {
    compositionState.clearProjectContext(projectId);
    uiState.clearProjectView(projectId);
  }
});
