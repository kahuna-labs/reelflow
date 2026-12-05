import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { CompositionPreviewController } from "../frontend/src/controllers/editor/composition-preview-controller.ts";
import { EditorCompositionState } from "../frontend/src/state/editor/editor-composition-state.ts";
import { getEditorUiState } from "../frontend/src/state/editor/editor-ui-state-root.ts";

test("preview seeking updates the shared playhead and clamps to active composition bounds", () => {
  // The paused seek path uses the actual editor stores and preview controller. Audio presentation,
  // media decoding, and the canvas lifecycle are not reached by a paused playhead update.
  const projectId = `uc3-seek-${randomUUID()}`;
  const uiState = getEditorUiState();
  const compositionState = new EditorCompositionState();
  uiState.initializeProjectView(projectId);

  const composition = {
    canvas: {
      width: 1280,
      height: 720,
      backgroundColor: { red: 0, green: 0, blue: 0 },
    },
    frameRate: 30,
    tracks: [
      {
        trackId: "visual-track",
        kind: "visual",
        name: "Visual 1",
        locked: false,
        muted: false,
        visible: true,
      },
    ],
    clips: [
      {
        clipId: "caption",
        trackId: "visual-track",
        kind: "caption",
        interval: { startFrame: 8, durationFrames: 12 },
        visual: {
          text: "Preview seek",
          fontFamilyId: "system-ui",
          bold: false,
          italic: false,
          fontSizePixels: 32,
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
    ],
    transitions: [],
  };
  const openResponse = {
    project_id: projectId,
    revision_id: "revision-1",
    composition,
    source_ids: [],
  };

  try {
    assert.equal(
      compositionState.initializeFromProjectOpen(projectId, openResponse),
      true,
    );

    // The audio mixer is present for constructor wiring; paused seeking does not request a mix.
    const audioMixer = { setCompositionPreviewController() {} };
    const preview = new CompositionPreviewController(
      audioMixer,
      compositionState,
      uiState,
      {},
      {},
    );

    preview.seekToFrame(projectId, 100);
    assert.equal(uiState.getCursor(projectId).playheadFrame, 19);
    preview.seekToFrame(projectId, 0);
    assert.equal(uiState.getCursor(projectId).playheadFrame, 8);
    assert.equal(uiState.getView(projectId).transport, "paused");
    assert.equal(compositionState.getDirtyState(projectId), false);
  } finally {
    compositionState.clearProjectContext(projectId);
    uiState.clearProjectView(projectId);
  }
});
