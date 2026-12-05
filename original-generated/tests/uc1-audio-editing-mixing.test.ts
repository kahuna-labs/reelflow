import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import test from "node:test";

import { AuthenticationProducer } from "../backend/src/authentication/authentication-producer.ts";
import { FastifyApiRegistrationHost } from "../backend/src/api/fastify-api-registration-host.ts";
import { ProjectRevisionSaveController } from "../backend/src/api/projects/project-revision-save-controller.ts";
import { ProtectedOperationExecutionController } from "../backend/src/api/protected-operation-execution-controller.ts";
import { IdentityAndAuthenticationStateDataAccessManager } from "../backend/src/data-access/identity-and-authentication-state-data-access-manager.ts";
import { ImmutableSourceMediaStorageDataAccessManager } from "../backend/src/data-access/immutable-source-media-storage-data-access-manager.ts";
import { ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager } from "../backend/src/data-access/project-ownership-and-immutable-revision-history-data-access-manager.ts";
import { ProjectFrameRate } from "../backend/src/domain/composition.ts";
import { SourceMediaKind } from "../backend/src/domain/media.ts";
import type { ProjectCompositionConsistencyAggregate } from "../frontend/src/types/domain.ts";
import { FastifyHttpOutcomeMapper } from "../backend/src/api/fastify-http-outcome-mapper.ts";
import { FastifyRequestCorrelationHook } from "../backend/src/api/fastify-request-correlation-hook.ts";
import { SQLiteDatastore } from "../backend/src/persistence/sqlite-datastore.ts";
import { SqliteConnectivityProvider } from "../backend/src/persistence/sqlite-connectivity-provider.ts";
import { SqliteOwnedSourceMediaMetadataRepository } from "../backend/src/persistence/sqlite-owned-source-media-repository.ts";
import { SqliteTransactionScope } from "../backend/src/persistence/sqlite-transaction-scope.ts";
import type { RuntimeConfig } from "../backend/src/config/runtimeConfig.ts";
import { DurableMediaStorage } from "../backend/src/storage/durable-media-storage.ts";
import { OwnerAuthorizationProducer } from "../backend/src/security/owner-authorization-producer.ts";
import { FastifyCorsPolicy } from "../backend/src/security/fastify-cors-policy.ts";
import { FastifyCsrfOriginGuard } from "../backend/src/security/fastify-csrf-origin-guard.ts";
import { AudioMixController } from "../frontend/src/controllers/editor/audio-mix-controller.ts";
import { CompositionAuthoringController } from "../frontend/src/controllers/editor/composition-authoring-controller.ts";
import { EditorCompositionState } from "../frontend/src/state/editor/editor-composition-state.ts";
import { getEditorUiState } from "../frontend/src/state/editor/editor-ui-state-root.ts";

const projectId = "uc1-audio-project";
const ownerId = "uc1-audio-owner";
const otherOwnerId = "uc1-audio-other";
const initialRevisionId = "uc1-audio-revision-1";
const videoSourceId = "uc1-audio-video-source";
const audioSourceId = "uc1-audio-track-source";

const emptyMix = {
  gainPercent: 100,
  muted: false,
  fadeInSeconds: 0,
  fadeOutSeconds: 0,
  envelopePoints: [],
};

function fixtureComposition(): ProjectCompositionConsistencyAggregate {
  return {
    canvas: {
      width: 1280,
      height: 720,
      backgroundColor: { red: 0, green: 0, blue: 0 },
    },
    frameRate: ProjectFrameRate.F24,
    tracks: [
      {
        trackId: "uc1-visual-track",
        kind: "visual",
        name: "Picture",
        locked: false,
        muted: false,
        visible: true,
      },
      {
        trackId: "uc1-audio-track",
        kind: "audio",
        name: "Music",
        locked: false,
        muted: false,
        gainPercent: 100,
        envelopePoints: [
          { pointId: "track-start", timeSeconds: 0, gainPercent: 100 },
          { pointId: "track-end", timeSeconds: 60, gainPercent: 100 },
        ],
      },
    ],
    clips: [
      {
        clipId: "uc1-video-clip",
        trackId: "uc1-visual-track",
        interval: { startFrame: 0, durationFrames: 240 },
        kind: "video",
        sourceId: videoSourceId,
        sourceStartSeconds: 3,
        playbackSpeed: 1.5,
        visual: {
          xPercent: 0,
          yPercent: 0,
          widthPercent: 100,
          heightPercent: 100,
          rotationDegrees: 0,
          flipHorizontal: false,
          flipVertical: false,
          opacityPercent: 100,
          fit: "contain",
          crop: { x: 0, y: 0, width: 100, height: 100 },
          fadeInFrames: 0,
          fadeOutFrames: 0,
        },
        effects: [],
        embeddedAudio: {
          enabled: true,
          mix: {
            ...emptyMix,
            gainPercent: 80,
            fadeInSeconds: 2,
          },
        },
      },
      {
        clipId: "uc1-audio-clip",
        trackId: "uc1-audio-track",
        interval: { startFrame: 0, durationFrames: 240 },
        kind: "audio",
        sourceId: audioSourceId,
        sourceStartSeconds: 1,
        playbackSpeed: 1,
        mix: {
          ...emptyMix,
          gainPercent: 60,
          fadeInSeconds: 2,
          envelopePoints: [
            { pointId: "clip-start", timeSeconds: 0, gainPercent: 100 },
            { pointId: "clip-end", timeSeconds: 10, gainPercent: 50 },
          ],
        },
      },
    ],
    transitions: [],
  };
}

test("UC-1 edits the shared audio mix, detaches once, and saves only for its owner", async () => {
  // The temporary SQLite database and metadata rows are test-only fixtures.
  // The save endpoint needs real owner and source records, but not source bytes;
  // normal source upload and preview decoding remain application behavior.
  const temporaryRoot = await mkdtemp(join(tmpdir(), "reelflow-uc1-audio-"));
  const runtimeConfig: RuntimeConfig = {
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
  const connectivity = new SqliteConnectivityProvider(runtimeConfig);
  let datastore: SQLiteDatastore | undefined;
  const editorUiState = getEditorUiState();
  const editorCompositionState = new EditorCompositionState();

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
    const ownerToken = randomBytes(32).toString("base64url");
    const otherToken = randomBytes(32).toString("base64url");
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
    for (const [accountId, token] of [
      [ownerId, ownerToken],
      [otherOwnerId, otherToken],
    ]) {
      await identityState.insertSession({
        accountId,
        sessionTokenHash: createHash("sha256").update(token).digest("hex"),
      });
    }

    const sourceRepository = new SqliteOwnedSourceMediaMetadataRepository(
      connectivity,
      transactionScope,
    );
    const sourceData = new ImmutableSourceMediaStorageDataAccessManager(
      sourceRepository,
      transactionScope,
      new DurableMediaStorage(runtimeConfig),
    );
    const projectData = new ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager(
      connectivity,
      transactionScope,
      sourceData,
    );
    const initialComposition = fixtureComposition();
    database
      .prepare(
        `INSERT INTO media_sources (
          source_id, owner_account_id, filename, byte_size, sha256_hex,
          metadata_json, storage_object_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        videoSourceId,
        ownerId,
        "camera.mp4",
        32,
        "a".repeat(64),
        JSON.stringify({
          kind: "video",
          durationSeconds: 30,
          width: 1280,
          height: 720,
          frameRate: 24,
          hasAudio: true,
        }),
        "uc1-video-object",
      );
    database
      .prepare(
        `INSERT INTO media_sources (
          source_id, owner_account_id, filename, byte_size, sha256_hex,
          metadata_json, storage_object_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        audioSourceId,
        ownerId,
        "music.wav",
        32,
        "b".repeat(64),
        JSON.stringify({
          kind: "audio",
          durationSeconds: 30,
          channels: 2,
          sampleRate: 48000,
        }),
        "uc1-audio-object",
      );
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
        ownerId,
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
      .run(
        projectId,
        ownerId,
        "Audio project",
        initialRevisionId,
        "2026-01-01T00:00:00.000Z",
      );
    for (const sourceId of [videoSourceId, audioSourceId]) {
      database
        .prepare(
          `INSERT INTO project_revision_sources (
            revision_id, project_id, owner_account_id, source_id
          ) VALUES (?, ?, ?, ?)`,
        )
        .run(initialRevisionId, projectId, ownerId, sourceId);
    }

    editorUiState.initializeProjectView(projectId);
    assert.equal(
      editorCompositionState.initializeFromProjectOpen(projectId, {
        project_id: projectId,
        name: "Audio project",
        revision_id: initialRevisionId,
        composition: initialComposition,
        source_ids: [videoSourceId, audioSourceId],
      }),
      true,
    );
    editorCompositionState.setProjectSourceMetadata(projectId, {
      accountId: ownerId,
      state: "confirmed",
      sources: [
        {
          sourceId: videoSourceId,
          filename: "camera.mp4",
          kind: SourceMediaKind.Video,
          metadata: {
            kind: "video",
            durationSeconds: 30,
            width: 1280,
            height: 720,
            frameRate: 24,
            hasAudio: true,
          },
        },
        {
          sourceId: audioSourceId,
          filename: "music.wav",
          kind: SourceMediaKind.Audio,
          metadata: {
            kind: "audio",
            durationSeconds: 30,
            channels: 2,
            sampleRate: 48000,
          },
        },
      ],
    });
    const authoring = new CompositionAuthoringController(
      editorCompositionState,
      editorUiState,
    );
    const previewRefreshes: Array<[string, number, number]> = [];
    const audioMix = new AudioMixController(
      authoring,
      editorCompositionState,
      editorUiState,
    );
    authoring.setAudioMixController(audioMix);
    audioMix.setCompositionPreviewController({
      getCompositionVersion: () => 1,
      refreshAudioSample: async (...args: [string, number, number]) => {
        previewRefreshes.push(args);
      },
      handlePresentationFailure: () => ({
        code: "preview_failure",
        message: "Preview failed",
      }),
    } as never);

    editorUiState.setTimelineViewport(projectId, 2, 0);
    const envelopeBounds = {
      left: 100,
      top: 50,
      width: 200,
      height: 100,
      right: 300,
      bottom: 150,
    } as DOMRect;
    const pointerPoint = audioMix.addVolumePointFromPointer(
      projectId,
      { trackId: "uc1-audio-track" },
      envelopeBounds,
      { clientX: 200, clientY: 100 },
    );
    assert.equal(pointerPoint.accepted, true);
    assert.ok(pointerPoint.pointId);
    let composition = editorCompositionState.getProjectProjection(projectId)!
      .workingComposition;
    const pointerEnvelopePoint = composition.tracks[1].kind === "audio"
      ? composition.tracks[1].envelopePoints.find(
          (point) => point.pointId === pointerPoint.pointId,
        )
      : undefined;
    assert.deepEqual(pointerEnvelopePoint, {
      pointId: pointerPoint.pointId,
      timeSeconds: 30,
      gainPercent: 50,
    });
    assert.deepEqual(previewRefreshes.at(-1), [projectId, 0, 1]);
    const afterPointerAdd = composition;
    const duplicatePointerPoint = audioMix.addVolumePointFromPointer(
      projectId,
      { trackId: "uc1-audio-track" },
      envelopeBounds,
      { clientX: 200, clientY: 100 },
    );
    assert.equal(duplicatePointerPoint.accepted, false);
    assert.equal(duplicatePointerPoint.issue?.code, "audio_envelope_invalid");
    assert.deepEqual(
      editorCompositionState.getProjectProjection(projectId)!
        .workingComposition,
      afterPointerAdd,
    );

    const beforeDrag = composition.tracks[1];
    const startedDrag = audioMix.handleVolumePointGesture(
      "begin",
      projectId,
      { trackId: "uc1-audio-track" },
      pointerPoint.pointId,
      { clientX: 200, clientY: 100 },
      envelopeBounds,
    );
    assert.equal(startedDrag.accepted, true);
    const updatedDrag = audioMix.handleVolumePointGesture(
      "update",
      projectId,
      { trackId: "uc1-audio-track" },
      pointerPoint.pointId,
      { clientX: 250, clientY: 125 },
      envelopeBounds,
    );
    assert.equal(updatedDrag.accepted, true);
    assert.deepEqual(editorCompositionState.getProjectProjection(projectId)!
      .workingComposition.tracks[1], beforeDrag);
    assert.deepEqual(
      updatedDrag.candidatePoints?.find(
        (point) => point.pointId === pointerPoint.pointId,
      ),
      {
        pointId: pointerPoint.pointId,
        timeSeconds: 45,
        gainPercent: 25,
      },
    );
    assert.equal(
      audioMix.handleVolumePointGesture(
        "commit",
        projectId,
        { trackId: "uc1-audio-track" },
        pointerPoint.pointId,
        { clientX: 250, clientY: 125 },
        envelopeBounds,
      ).accepted,
      true,
    );
    composition = editorCompositionState.getProjectProjection(projectId)!
      .workingComposition;
    assert.deepEqual(
      composition.tracks[1].kind === "audio" &&
        composition.tracks[1].envelopePoints.find(
          (point) => point.pointId === pointerPoint.pointId,
        ),
      {
        pointId: pointerPoint.pointId,
        timeSeconds: 45,
        gainPercent: 25,
      },
    );

    editorUiState.setPlayhead(projectId, 120);
    const trackPlayheadPoint = audioMix.addVolumePointAtPlayhead(
      projectId,
      { trackId: "uc1-audio-track" },
      120,
    );
    const clipPlayheadPoint = audioMix.addVolumePointAtPlayhead(
      projectId,
      { clipId: "uc1-audio-clip" },
      120,
    );
    assert.equal(trackPlayheadPoint.accepted, true);
    assert.equal(clipPlayheadPoint.accepted, true);
    composition = editorCompositionState.getProjectProjection(projectId)!
      .workingComposition;
    const crossingStart = audioMix.handleVolumePointGesture(
      "begin",
      projectId,
      { trackId: "uc1-audio-track" },
      trackPlayheadPoint.pointId,
      { clientX: 100 + (5 / 60) * 200, clientY: 58.3333333333 },
      envelopeBounds,
    );
    assert.equal(crossingStart.accepted, true);
    const beforeCrossing = composition.tracks[1];
    const crossingUpdate = audioMix.handleVolumePointGesture(
      "update",
      projectId,
      { trackId: "uc1-audio-track" },
      trackPlayheadPoint.pointId,
      { clientX: 280, clientY: 90 },
      envelopeBounds,
    );
    assert.equal(crossingUpdate.accepted, false);
    assert.equal(crossingUpdate.issue?.code, "audio_envelope_point_crossing");
    assert.deepEqual(editorCompositionState.getProjectProjection(projectId)!
      .workingComposition.tracks[1], beforeCrossing);
    assert.equal(
      audioMix.handleVolumePointGesture(
        "cancel",
        projectId,
        { trackId: "uc1-audio-track" },
        trackPlayheadPoint.pointId,
        { clientX: 280, clientY: 90 },
        envelopeBounds,
      ).accepted,
      true,
    );
    const clipPoint = composition.clips.find(
      (clip) => clip.clipId === "uc1-audio-clip" && clip.kind === "audio",
    );
    assert.equal(
      clipPoint?.kind === "audio" &&
        clipPoint.mix.envelopePoints.find(
          (point) => point.pointId === clipPlayheadPoint.pointId,
        )?.gainPercent,
      75,
    );
    assert.equal(audioMix.setGain("uc1-audio-clip", 40).accepted, true);
    assert.equal(
      audioMix.setFade(projectId, "uc1-audio-clip", "fadeIn", 1).accepted,
      true,
    );
    assert.equal(
      audioMix.setTrackGain(projectId, "uc1-audio-track", 80).accepted,
      true,
    );

    composition = editorCompositionState.getProjectProjection(projectId)!
      .workingComposition;
    const mix = audioMix.resolveMix(projectId, composition, 120, 1);
    const musicContribution = mix.contributions.find(
      (contribution) => contribution.clipId === "uc1-audio-clip",
    );
    const embeddedContribution = mix.contributions.find(
      (contribution) => contribution.clipId === "uc1-video-clip",
    );
    assert.ok(musicContribution);
    assert.ok(embeddedContribution);
    assert.ok(Math.abs(musicContribution.linearGain - 0.22) < 0.000001);
    assert.equal(musicContribution.sourceTimeSeconds, 6);
    assert.equal(embeddedContribution.sourceTimeSeconds, 10.5);
    assert.equal(embeddedContribution.embedded, true);

    assert.equal(audioMix.setMute(projectId, "uc1-audio-clip", true).accepted, true);
    composition = editorCompositionState.getProjectProjection(projectId)!
      .workingComposition;
    assert.deepEqual(
      audioMix.resolveMix(projectId, composition, 120, 1).contributions.map(
        (contribution) => contribution.clipId,
      ),
      ["uc1-video-clip"],
    );
    assert.equal(audioMix.setMute(projectId, "uc1-audio-clip", false).accepted, true);
    assert.equal(
      authoring.setTrackMuted({
        projectId,
        trackId: "uc1-audio-track",
        muted: true,
      }).accepted,
      true,
    );
    composition = editorCompositionState.getProjectProjection(projectId)!
      .workingComposition;
    assert.deepEqual(
      audioMix.resolveMix(projectId, composition, 120, 1).contributions.map(
        (contribution) => contribution.clipId,
      ),
      ["uc1-video-clip"],
    );
    assert.equal(
      authoring.setTrackMuted({
        projectId,
        trackId: "uc1-audio-track",
        muted: false,
      }).accepted,
      true,
    );

    const detached = audioMix.detachAudio(
      projectId,
      "uc1-video-clip",
      "uc1-audio-track",
    );
    assert.equal(detached.accepted, true);
    assert.ok(detached.createdClipId);
    composition = editorCompositionState.getProjectProjection(projectId)!
      .workingComposition;
    const detachedClip = composition.clips.find(
      (clip) => clip.clipId === detached.createdClipId,
    );
    const videoClip = composition.clips.find(
      (clip) => clip.clipId === "uc1-video-clip",
    );
    assert.equal(detachedClip?.kind, "audio");
    assert.deepEqual(detachedClip?.interval, { startFrame: 0, durationFrames: 240 });
    assert.equal(detachedClip?.kind === "audio" && detachedClip.sourceStartSeconds, 3);
    assert.equal(detachedClip?.kind === "audio" && detachedClip.playbackSpeed, 1.5);
    assert.equal(videoClip?.kind === "video" && videoClip.embeddedAudio?.enabled, false);
    const detachedPlan = audioMix.resolveMix(projectId, composition, 120, 1);
    assert.equal(
      detachedPlan.contributions.filter(
        (contribution) => contribution.sourceId === videoSourceId,
      ).length,
      1,
    );
    assert.equal(
      detachedPlan.contributions.find(
        (contribution) => contribution.sourceId === videoSourceId,
      )?.embedded,
      false,
    );
    assert.equal(authoring.undo(projectId).accepted, true);
    composition = editorCompositionState.getProjectProjection(projectId)!
      .workingComposition;
    assert.equal(
      composition.clips.some((clip) => clip.clipId === detached.createdClipId),
      false,
    );
    assert.equal(authoring.redo(projectId).accepted, true);

    const trimmed = authoring.trimSelectedClipByFrames({
      projectId,
      clipId: "uc1-audio-clip",
      edge: "start",
      deltaFrames: 24,
    });
    assert.equal(trimmed.accepted, true, JSON.stringify(trimmed.issue));
    composition = editorCompositionState.getProjectProjection(projectId)!
      .workingComposition;
    const trimmedAudio = composition.clips.find(
      (clip) => clip.clipId === "uc1-audio-clip" && clip.kind === "audio",
    );
    assert.equal(trimmedAudio?.kind === "audio" && trimmedAudio.interval.startFrame, 24);
    assert.equal(trimmedAudio?.kind === "audio" && trimmedAudio.interval.durationFrames, 216);
    assert.equal(trimmedAudio?.kind === "audio" && trimmedAudio.sourceStartSeconds, 2);
    assert.deepEqual(
      trimmedAudio?.kind === "audio" && trimmedAudio.mix.envelopePoints.map(
        ({ timeSeconds, gainPercent }) => [timeSeconds, gainPercent],
      ),
      [[0, 95], [4, 75], [9, 50]],
    );
    assert.equal(trimmedAudio?.kind === "audio" && trimmedAudio.mix.fadeInSeconds, 0);

    editorUiState.setPlayhead(projectId, 96);
    const cut = authoring.cutSelectedClipsAtPlayhead({
      projectId,
      clipIds: ["uc1-audio-clip"],
      playheadFrame: 96,
    });
    assert.equal(cut.accepted, true, JSON.stringify(cut.issue));
    composition = editorCompositionState.getProjectProjection(projectId)!
      .workingComposition;
    const cutAudio = composition.clips
      .filter(
        (clip) => clip.kind === "audio" && clip.sourceId === audioSourceId,
      )
      .sort((left, right) => left.interval.startFrame - right.interval.startFrame);
    assert.equal(cutAudio.length, 2);
    assert.deepEqual(
      cutAudio.map((clip) => [clip.interval.startFrame, clip.interval.durationFrames]),
      [[24, 72], [96, 144]],
    );
    assert.equal(cutAudio[1].kind === "audio" && cutAudio[1].sourceStartSeconds, 5);
    assert.deepEqual(
      cutAudio[0].kind === "audio" && cutAudio[0].mix.envelopePoints.map(
        ({ timeSeconds, gainPercent }) => [timeSeconds, gainPercent],
      ),
      [[0, 95], [3, 80]],
    );
    assert.deepEqual(
      cutAudio[1].kind === "audio" && cutAudio[1].mix.envelopePoints.map(
        ({ timeSeconds, gainPercent }) => [timeSeconds, gainPercent],
      ),
      [[0, 80], [1, 75], [6, 50]],
    );

    const authorization = new OwnerAuthorizationProducer(
      projectData,
      {} as never,
      sourceData,
      {} as never,
      {} as never,
    );
    const authentication = new AuthenticationProducer(identityState);
    const protectedExecution = new ProtectedOperationExecutionController(
      authentication,
      authorization,
    );
    const saveController = new ProjectRevisionSaveController(projectData);
    const apiHost = new FastifyApiRegistrationHost(
      authentication,
      {} as never,
      {} as never,
      saveController,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      protectedExecution,
      new FastifyRequestCorrelationHook(),
      new FastifyHttpOutcomeMapper(),
      runtimeConfig,
      new FastifyCorsPolicy(runtimeConfig),
      new FastifyCsrfOriginGuard(
        { validateUnsafeOrigin() {} } as never,
        runtimeConfig,
      ),
    );
    await apiHost.register_backend_routes(server);
    await server.ready();

    composition = editorCompositionState.getProjectProjection(projectId)!
      .workingComposition;
    const deniedSave = await server.inject({
      method: "POST",
      url: `/api/projects/${projectId}/revisions`,
      headers: { cookie: `reelflow_session=${otherToken}` },
      payload: { revision_id: initialRevisionId, composition },
    });
    assert.equal(deniedSave.statusCode, 404);
    const revisionCount = database
      .prepare<[string], { count: number }>(
        "SELECT COUNT(*) AS count FROM project_revisions WHERE project_id = ?",
      )
      .get(projectId)?.count;
    assert.equal(revisionCount, 1);

    const saved = await server.inject({
      method: "POST",
      url: `/api/projects/${projectId}/revisions`,
      headers: { cookie: `reelflow_session=${ownerToken}` },
      payload: { revision_id: initialRevisionId, composition },
    });
    assert.equal(saved.statusCode, 200);
    const savedIdentity = saved.json() as { project_id: string; revision_id: string };
    assert.equal(savedIdentity.project_id, projectId);
    assert.notEqual(savedIdentity.revision_id, initialRevisionId);
    const savedRevision = database
      .prepare<[string], { composition_json: string }>(
        "SELECT composition_json FROM project_revisions WHERE revision_id = ?",
      )
      .get(savedIdentity.revision_id);
    assert.ok(savedRevision);
    const storedComposition = JSON.parse(savedRevision.composition_json);
    assert.deepEqual(storedComposition, composition);
  } finally {
    editorUiState.clearProjectView(projectId);
    editorCompositionState.clearProjectContext(projectId);
    await server.close();
    if (datastore !== undefined) {
      await datastore.execute((database) => database.close());
    }
    if (connectivity.isInitialized()) {
      connectivity.getConnection().close();
    }
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
