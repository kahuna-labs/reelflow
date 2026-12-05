import assert from "node:assert/strict";
import test from "node:test";

import { CompositionAuthoringController } from "../frontend/src/controllers/editor/composition-authoring-controller.ts";
import { getEditorUiState } from "../frontend/src/state/editor/editor-ui-state-root.ts";
import { EditorCompositionState } from "../frontend/src/state/editor/editor-composition-state.ts";
import { ProjectFrameRate, SourceMediaKind } from "../frontend/src/types/domain.ts";

test("UC-10 inserts a confirmed source at the requested timeline position", () => {
  const projectId = `uc10-source-insertion-${globalThis.crypto.randomUUID()}`;
  const revisionId = `revision-${globalThis.crypto.randomUUID()}`;
  const compositionState = new EditorCompositionState();
  const editorUiState = getEditorUiState();
  const authoringController = new CompositionAuthoringController(
    compositionState,
    editorUiState,
  );
  const composition = {
    canvas: {
      width: 1280,
      height: 720,
      backgroundColor: { red: 0, green: 0, blue: 0 },
    },
    frameRate: ProjectFrameRate.F24,
    tracks: [
      {
        trackId: "visual-track",
        kind: "visual",
        name: "Video",
        locked: false,
        muted: false,
        visible: true,
      },
    ],
    clips: [],
    transitions: [],
  };

  try {
    assert.equal(
      compositionState.initializeFromProjectOpen(projectId, {
        project_id: projectId,
        name: "UC-10 source insertion",
        revision_id: revisionId,
        composition,
        source_ids: [],
      }),
      true,
    );
    editorUiState.initializeProjectView(projectId);

    const result = authoringController.insertReadySource({
      projectId,
      sourceId: "confirmed-image",
      sourceCollection: {
        accountId: "owner-account",
        state: "confirmed",
        sources: [
          {
            sourceId: "confirmed-image",
            filename: "frame.png",
            kind: SourceMediaKind.Image,
            metadata: {
              kind: SourceMediaKind.Image,
              width: 640,
              height: 360,
            },
          },
        ],
      },
      trackId: "visual-track",
      startFrame: 48,
      durationFrames: 24,
    });

    assert.equal(result.accepted, true);
    const projection = compositionState.getProjectProjection(projectId);
    assert.ok(projection);
    assert.deepEqual(projection.workingComposition.clips.map((clip) => ({
      kind: clip.kind,
      sourceId: clip.sourceId,
      trackId: clip.trackId,
      startFrame: clip.interval.startFrame,
      durationFrames: clip.interval.durationFrames,
    })), [
      {
        kind: "image",
        sourceId: "confirmed-image",
        trackId: "visual-track",
        startFrame: 48,
        durationFrames: 24,
      },
    ]);
    assert.equal(compositionState.getDirtyState(projectId), true);
  } finally {
    compositionState.clearProjectContext(projectId);
    editorUiState.clearProjectView(projectId);
  }
});
