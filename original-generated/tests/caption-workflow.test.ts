import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { File as NodeFile } from "node:buffer";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import type { ICompositionPreviewController } from "../frontend/src/contracts/editor";
import type { ProjectOpenTransportResponse } from "../frontend/src/contracts/transport/projects";
import { resolveCaptionFontFamily } from "../frontend/src/contracts/caption-font-catalog";
import { CaptionEditingController } from "../frontend/src/controllers/editor/caption-editing-controller";
import { CompositionAuthoringController } from "../frontend/src/controllers/editor/composition-authoring-controller";
import { EditorCompositionState } from "../frontend/src/state/editor/editor-composition-state";
import { EditorUiState } from "../frontend/src/state/editor/editor-ui-state";
import { InspectorDraftState } from "../frontend/src/state/editor/inspector-draft-state";
import { ProjectFrameRate } from "../frontend/src/types/domain";
import type {
  ProjectCompositionConsistencyAggregate,
} from "../frontend/src/types/domain";
import { CompositionOutputEffectRenderer } from "../backend/src/worker/rendering/composition-output-effect-renderer";
import { ProductionRenderWorker } from "../backend/src/worker/production-render-worker";
import type { RuntimeConfig } from "../backend/src/config/runtimeConfig";
import type { ProductionJobLifecycleDataAccessManager_A } from "../backend/src/worker/data-access/production-job-lifecycle-data-access-manager";
import type { DurableProductionJobLifecycleEntity } from "../backend/src/domain/production";
import type { ImmutableProjectRevisionEntity } from "../backend/src/domain/projects";

const execFileAsync = promisify(execFile);

// The only test-only setup is an in-memory confirmed project and a preview
// boundary spy. Caption parsing, validation, history, selection, and commits
// all use the application's real controller and state implementations; no
// database, browser API substitute, or alternate composition path is involved.

type PreviewSample = { projectId: string; frame: number; version: number };

function captionVisual(text: string) {
  return {
    text,
    fontFamilyId: "system-ui",
    bold: false,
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
  };
}

function createCaptionSession() {
  const projectId = randomUUID();
  const compositionState = new EditorCompositionState();
  const editorUiState = new EditorUiState();
  const inspectorDraftState = new InspectorDraftState();
  const composition: ProjectCompositionConsistencyAggregate = {
    canvas: {
      width: 1280,
      height: 720,
      backgroundColor: { red: 0, green: 0, blue: 0 },
    },
    frameRate: ProjectFrameRate.F25,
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
  const openResponse: ProjectOpenTransportResponse = {
    project_id: projectId,
    name: "Caption verification project",
    revision_id: randomUUID(),
    composition,
    source_ids: [],
  };

  assert.equal(
    compositionState.initializeFromProjectOpen(projectId, openResponse),
    true,
  );
  editorUiState.initializeProjectView(projectId);
  editorUiState.setSelectionCompositionReader(
    (requestedProjectId) =>
      compositionState.getProjectProjection(requestedProjectId)
        ?.workingComposition ?? null,
  );

  const authoringController = new CompositionAuthoringController(
    compositionState,
    editorUiState,
  );
  authoringController.setCaptionFontFamilyResolver(resolveCaptionFontFamily);

  const previewSamples: PreviewSample[] = [];
  const previewController = {
    getCompositionVersion: () => 1,
    resolveCaptionFontFamily,
    sampleAt: async (
      sampledProjectId: string,
      frame: number,
      version: number,
    ) => {
      previewSamples.push({
        projectId: sampledProjectId,
        frame,
        version,
      });
    },
    handlePresentationFailure: () => undefined,
  } as unknown as ICompositionPreviewController;

  const captionController = new CaptionEditingController(
    authoringController,
    compositionState,
    editorUiState,
    inspectorDraftState,
    previewController,
  );
  return {
    projectId,
    compositionState,
    editorUiState,
    inspectorDraftState,
    authoringController,
    captionController,
    previewSamples,
    dispose() {
      editorUiState.clearProjectView(projectId);
      compositionState.clearProjectContext(projectId);
    },
  };
}

test("caption creation and Apply update one selected local composition clip", () => {
  const session = createCaptionSession();
  try {
    const created = session.captionController.createCaption({
      projectId: session.projectId,
      values: {
        trackId: "visual-1",
        durationFrames: 50,
        visual: captionVisual("First line\nSecond line"),
      },
    });

    assert.equal(created.accepted, true);
    assert.equal(created.clip?.kind, "caption");
    assert.equal(created.clip?.interval.startFrame, 0);
    if (created.clip?.kind === "caption") {
      assert.equal(created.clip.visual.text, "First line\nSecond line");
    }
    assert.equal(session.compositionState.getDirtyState(session.projectId), true);
    assert.equal(session.previewSamples.length, 1);

    const clipId = created.clipId;
    assert.ok(clipId);
    const beforeApply = session.compositionState.getProjectProjection(
      session.projectId,
    );
    assert.ok(beforeApply);
    const clip = beforeApply.workingComposition.clips.find(
      (candidate) => candidate.clipId === clipId,
    );
    assert.equal(clip?.kind, "caption");
    if (clip?.kind !== "caption") {
      return;
    }

    session.inspectorDraftState.setInspectorDraft({
      kind: "caption",
      projectId: session.projectId,
      clipId,
      values: { text: "Edited text", fontFamilyId: "serif", bold: true },
    });
    const applied = session.captionController.applyCaptionProperties({
      projectId: session.projectId,
      clipId,
      draft: {
        ...clip.visual,
        text: "Edited text",
        fontFamilyId: "serif",
        bold: true,
      },
    });

    assert.equal(applied.accepted, true);
    const afterApply = session.compositionState.getProjectProjection(
      session.projectId,
    );
    assert.ok(afterApply);
    const updatedClip = afterApply.workingComposition.clips.find(
      (candidate) => candidate.clipId === clipId,
    );
    assert.equal(updatedClip?.kind, "caption");
    if (updatedClip?.kind === "caption") {
      assert.equal(updatedClip.visual.text, "Edited text");
      assert.equal(updatedClip.visual.fontFamilyId, "serif");
      assert.equal(updatedClip.visual.bold, true);
    }
    assert.equal(
      session.inspectorDraftState.getProjection().draft,
      null,
      "an accepted Apply clears only its local caption draft",
    );
    assert.equal(session.previewSamples.length, 2);

    const copied = session.authoringController.copySelectedClips({
      projectId: session.projectId,
      clipIds: [clipId],
    });
    assert.equal(copied.copied, true);
    session.editorUiState.setPlayhead(session.projectId, 50);
    const pasted = session.authoringController.pasteAtPlayhead({
      projectId: session.projectId,
      playheadFrame: 50,
    });
    assert.equal(pasted.accepted, true);
    const afterPaste = session.compositionState.getProjectProjection(
      session.projectId,
    );
    assert.ok(afterPaste);
    const pastedClip = afterPaste.workingComposition.clips.find(
      (candidate) => candidate.clipId !== clipId,
    );
    assert.equal(pastedClip?.kind, "caption");
    assert.equal(pastedClip?.interval.startFrame, 50);

    if (pastedClip === undefined) {
      return;
    }
    const cut = session.authoringController.cut({
      projectId: session.projectId,
      clipIds: [pastedClip.clipId],
      playheadFrame: 75,
    });
    assert.equal(cut.accepted, true);
    const afterCut = session.compositionState.getProjectProjection(
      session.projectId,
    );
    assert.ok(afterCut);
    const cutCaptions = afterCut.workingComposition.clips.filter(
      (candidate) =>
        candidate.kind === "caption" && candidate.interval.startFrame >= 50,
    );
    assert.deepEqual(
      cutCaptions.map((caption) => caption.interval),
      [
        { startFrame: 50, durationFrames: 25 },
        { startFrame: 75, durationFrames: 25 },
      ],
    );
    const deleted = session.authoringController.delete({
      projectId: session.projectId,
      clipIds: cutCaptions.map((caption) => caption.clipId),
    });
    assert.equal(deleted.accepted, true);
    assert.equal(
      session.compositionState.getProjectProjection(session.projectId)
        ?.workingComposition.clips.length,
      1,
    );
  } finally {
    session.dispose();
  }
});

test("pasted and file SubRip imports preserve text and commit as one batch", async () => {
  const session = createCaptionSession();
  try {
    const content = [
      "1",
      "00:00:00,020 --> 00:00:00,500",
      "First line",
      "Second line",
      "",
      "2",
      "00:00:01,000 --> 00:00:01,400",
      "Next caption",
    ].join("\n");
    const imported = await session.captionController.importSrt({
      projectId: session.projectId,
      values: { content },
    });

    assert.equal(imported.accepted, true);
    assert.equal(imported.clipIds?.length, 2);
    const projection = session.compositionState.getProjectProjection(
      session.projectId,
    );
    assert.ok(projection);
    const captions = projection.workingComposition.clips.filter(
      (clip) => clip.kind === "caption",
    );
    assert.equal(captions.length, 2);
    assert.deepEqual(
      captions.map((clip) => clip.interval),
      [
        { startFrame: 1, durationFrames: 12 },
        { startFrame: 25, durationFrames: 10 },
      ],
      "25 fps half-frame boundaries round upward independently",
    );
    assert.deepEqual(
      captions.map((clip) => clip.kind === "caption" ? clip.visual.text : ""),
      ["First line\nSecond line", "Next caption"],
    );
    assert.deepEqual(
      projection.undoStack.length,
      1,
      "the imported batch creates a single history edit",
    );
    assert.equal(session.previewSamples.length, 1);

    const fileSession = createCaptionSession();
    try {
      const fileImport = await fileSession.captionController.importSrt({
        projectId: fileSession.projectId,
        values: {
          file: new NodeFile([content], "captions.srt") as unknown as File,
        },
      });
      assert.equal(fileImport.accepted, true);
      assert.equal(fileImport.clipIds?.length, 2);
    } finally {
      fileSession.dispose();
    }
  } finally {
    session.dispose();
  }
});

test("a malformed SRT entry rejects the whole import without changing composition", async () => {
  const session = createCaptionSession();
  try {
    const before = session.compositionState.getProjectProjection(
      session.projectId,
    );
    assert.ok(before);
    const imported = await session.captionController.importSrt({
      projectId: session.projectId,
      values: {
        content: [
          "1",
          "00:00:00,000 --> 00:00:00,500",
          "Valid first caption",
          "",
          "2",
          "not a timing line",
          "Invalid caption",
        ].join("\n"),
      },
    });

    assert.equal(imported.accepted, false);
    assert.ok(imported.issue);
    assert.equal(
      session.compositionState.getProjectProjection(session.projectId)
        ?.workingComposition.clips.length,
      0,
    );
    assert.equal(session.compositionState.getDirtyState(session.projectId), false);
    assert.equal(
      session.compositionState.getProjectProjection(session.projectId)
        ?.undoStack.length,
      0,
    );
    assert.equal(session.previewSamples.length, 0);
  } finally {
    session.dispose();
  }
});

test("production rendering encodes locally selected caption families into MP4", async () => {
  // This temporary MP4 and directory exist only to verify the real render-worker
  // filter graph and local FFmpeg output; the product's required output is the
  // committed production artifact managed by the worker's artifact store.
  const projectId = randomUUID();
  const revisionId = randomUUID();
  const composition: ProjectCompositionConsistencyAggregate = {
    canvas: {
      width: 1280,
      height: 720,
      backgroundColor: { red: 12, green: 24, blue: 36 },
    },
    frameRate: ProjectFrameRate.F25,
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
        clipId: "caption-sans",
        trackId: "visual-1",
        interval: { startFrame: 0, durationFrames: 8 },
        kind: "caption",
        visual: {
          ...captionVisual("System sans-serif"),
          fontFamilyId: "system-ui",
        },
        effects: [],
      },
      {
        clipId: "caption-serif",
        trackId: "visual-1",
        interval: { startFrame: 8, durationFrames: 8 },
        kind: "caption",
        visual: {
          ...captionVisual("Serif bold italic"),
          fontFamilyId: "serif",
          bold: true,
          italic: true,
        },
        effects: [],
      },
      {
        clipId: "caption-decorative",
        trackId: "visual-1",
        interval: { startFrame: 16, durationFrames: 8 },
        kind: "caption",
        visual: {
          ...captionVisual("Decorative"),
          fontFamilyId: "cursive",
          italic: true,
        },
        effects: [],
      },
    ],
    transitions: [],
  };
  const settings = {
    outputFilename: "caption-fonts.mp4",
    resolution: { width: 1280 as const, height: 720 as const },
    frameRate: 25 as const,
    quality: "draft" as const,
  };
  const job = {
    jobId: randomUUID(),
    ownerAccountId: randomUUID(),
    projectId,
    capturedRevisionId: revisionId,
    capturedSourceIds: [],
    settings,
    submittedAtUtc: new Date().toISOString(),
    state: "processing",
    attemptCount: 1,
    progress: null,
  } as DurableProductionJobLifecycleEntity;
  const revision = {
    revisionId,
    projectId,
    revisionNumber: 1,
    createdAtUtc: new Date().toISOString(),
    composition,
    sourceIds: [],
  } as ImmutableProjectRevisionEntity;
  const worker = new ProductionRenderWorker(
    {} as ProductionJobLifecycleDataAccessManager_A,
    new CompositionOutputEffectRenderer(),
    {} as never,
    {} as RuntimeConfig,
  );
  const operation = await worker.renderCapturedComposition(
    job,
    revision,
    settings,
    [],
  );
  const directory = await mkdtemp(join(tmpdir(), "reelflow-caption-render-test-"));
  const outputPath = join(directory, "captions.mp4");

  try {
    for (const fontFamilyId of ["system-ui", "serif", "cursive"]) {
      assert.notEqual(resolveCaptionFontFamily(fontFamilyId), null);
    }
    await execFileAsync("ffmpeg", [...operation, outputPath], {
      encoding: "utf8",
      timeout: 30_000,
    });
    const probe = await execFileAsync(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=codec_name,width,height",
        "-of",
        "csv=p=0",
        outputPath,
      ],
      { encoding: "utf8", timeout: 10_000 },
    );
    assert.match(probe.stdout, /1280,720/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
