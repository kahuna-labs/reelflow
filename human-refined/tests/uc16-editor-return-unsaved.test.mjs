import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";

// The browser build resolves Konva's `browser` entry. Node otherwise selects
// Konva's Node entry, which imports the optional `canvas` package. Redirecting
// this import to the actual browser entry keeps the test on production modules
// without adding a rendering mock or a test-only application dependency.
const testRequire = createRequire(import.meta.url);
const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request === "konva") {
    return testRequire.resolve("../node_modules/konva/lib/index.js");
  }
  return resolveFilename.call(this, request, parent, isMain, options);
};

const [
  { BrowserRuntimeEditorCoordinator },
  { EditorCompositionState },
  { getEditorUiState },
] = await Promise.all([
  import("../frontend/src/components/editor/browser-runtime-editor.tsx"),
  import("../frontend/src/state/editor/editor-composition-state.ts"),
  import("../frontend/src/state/editor/editor-ui-state-root.ts"),
]);
Module._resolveFilename = resolveFilename;

function createComposition() {
  return {
    canvas: {
      width: 1280,
      height: 720,
      backgroundColor: { red: 0, green: 0, blue: 0 },
    },
    frameRate: 24,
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
    clips: [],
    transitions: [],
  };
}

async function createEditor() {
  // This confirmed project-open response and the stores are in-memory test
  // fixtures only; the back action itself uses the application's coordinator
  // and root-owned composition/UI state, without persistence or network calls.
  const projectId = `uc16-${randomUUID()}`;
  const compositionState = new EditorCompositionState();
  const editorUiState = getEditorUiState();
  let libraryNavigationCount = 0;
  const runtime = new BrowserRuntimeEditorCoordinator({
    compositionState,
    editorUiState,
    // These collaborators are no-ops only for constructor wiring; the tested
    // return, dirty-state, dialog, and discard paths use the real coordinator
    // and state stores above.
    inspectorDraftState: { clearInspectorDraft() {} },
    compositionAuthoringController: {
      setAudioMixController() {},
      setTransitionEditingController() {},
      setCaptionFontFamilyResolver() {},
      updateSnapTargets() {},
    },
    audioMixController: { setCompositionPreviewController() {} },
    transitionEditingController: {},
    compositionPreviewController: { cleanup() {} },
  });
  runtime.setNavigateToLibrary(() => {
    libraryNavigationCount += 1;
  });

  const opened = await runtime.initializeFromSavedRevision(projectId, {
    project_id: projectId,
    revision_id: "revision-1",
    name: "Test project",
    composition: createComposition(),
    source_ids: [],
  });
  assert.equal(opened, true);

  return {
    projectId,
    compositionState,
    editorUiState,
    runtime,
    navigationCount: () => libraryNavigationCount,
  };
}

test("UC-16 returns clean projects directly and gates dirty returns", async () => {
  const clean = await createEditor();
  try {
    const cleanComposition = clean.compositionState.getProjectProjection(
      clean.projectId,
    ).workingComposition;

    clean.runtime.handleBackToProjects();

    assert.equal(clean.navigationCount(), 1);
    assert.equal(
      clean.editorUiState.getUnsavedReturnDialogOpen(clean.projectId),
      false,
    );
    assert.deepEqual(
      clean.compositionState.getProjectProjection(clean.projectId).workingComposition,
      cleanComposition,
    );
  } finally {
    clean.compositionState.clearProjectContext(clean.projectId);
    clean.editorUiState.clearProjectView(clean.projectId);
  }

  const dirty = await createEditor();
  try {
    const savedComposition = dirty.compositionState.getProjectProjection(
      dirty.projectId,
    ).savedComposition;
    const workingComposition = {
      ...savedComposition,
      canvas: {
        ...savedComposition.canvas,
        backgroundColor: { red: 32, green: 48, blue: 64 },
      },
    };
    assert.equal(
      dirty.compositionState.applyAcceptedUpdate(
        dirty.projectId,
        workingComposition,
        null,
      ),
      true,
    );
    const cursorBeforeReturn = dirty.editorUiState.getCursor(dirty.projectId);

    dirty.runtime.handleBackToProjects();

    assert.equal(dirty.navigationCount(), 0);
    assert.equal(dirty.compositionState.getDirtyState(dirty.projectId), true);
    assert.equal(
      dirty.editorUiState.getUnsavedReturnDialogOpen(dirty.projectId),
      true,
    );
    assert.deepEqual(
      dirty.compositionState.getProjectProjection(dirty.projectId).workingComposition,
      workingComposition,
    );
    assert.deepEqual(
      dirty.editorUiState.getCursor(dirty.projectId),
      cursorBeforeReturn,
    );

    dirty.runtime.leaveWithoutSaving();

    assert.equal(dirty.navigationCount(), 1);
    assert.equal(dirty.compositionState.getProjectProjection(dirty.projectId), null);
    assert.equal(dirty.compositionState.getActiveProjectId(), null);
    assert.equal(dirty.editorUiState.getView(dirty.projectId), null);
  } finally {
    dirty.compositionState.clearProjectContext(dirty.projectId);
    dirty.editorUiState.clearProjectView(dirty.projectId);
  }
});
