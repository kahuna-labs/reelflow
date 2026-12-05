import type {
  BrowserRuntimeIssue,
} from "../../contracts/httpTransport";
import type {
  EditorSelection,
  EditorInspectorDraft,
  EditorInteractionCursor,
  EditorWorkingProjectCompositionProjection,
  InspectorDraftState,
} from "../../state/browserState";
import type { EditorCompositionState } from "../../state/editor/editor-composition-state";
import type { EditorUiState } from "../../state/editor/editor-ui-state";
import type { ICompositionPreviewController } from "../../contracts/editor";
import type {
  CaptionVisualProperties,
  ProjectFrameAlignedInterval,
  ProjectFrameRate,
  TimelineClipEntity,
  TimelineTrackEntity,
} from "../../types/domain";
import { ProjectFrameRate as ProjectFrameRateValue } from "../../types/domain";
import type { CompositionAuthoringController } from "./composition-authoring-controller";

type CaptionCreationInput = {
  projectId: string;
  values: {
    trackId: string;
    durationFrames: number;
    visual: CaptionVisualProperties;
  };
};

type CaptionCreationResult = {
  accepted: boolean;
  clip?: TimelineClipEntity;
  clipId?: string;
  selection?: Extract<EditorSelection, { kind: "clip" }>;
  compositionVersion?: number;
  issue?: BrowserRuntimeIssue;
};

type CaptionSubmissionResult = {
  accepted: boolean;
  clipId?: string;
  issue?: BrowserRuntimeIssue;
};

type CaptionApplyInput = {
  projectId: string;
  clipId: string;
  draft: CaptionVisualProperties;
};

type CaptionApplyResult = {
  accepted: boolean;
  compositionVersion?: number;
  issue?: BrowserRuntimeIssue;
};

type SrtImportInput = {
  projectId: string;
  values: {
    file?: File;
    content?: string;
  };
};

type SrtImportResult = {
  accepted: boolean;
  clipIds?: string[];
  compositionVersion?: number;
  issue?: BrowserRuntimeIssue;
};

type SrtImportCompletion = {
  accepted: boolean;
  clipIds?: string[];
  issue?: BrowserRuntimeIssue;
};

type CaptionEditorContext = {
  projection: EditorWorkingProjectCompositionProjection;
  cursor: EditorInteractionCursor;
};

type CaptionEditorContextResult =
  | { available: true; context: CaptionEditorContext }
  | { available: false; issue: BrowserRuntimeIssue };

type ParsedSrtEntry = {
  startSeconds: number;
  endSeconds: number;
  text: string;
};

type SrtParseResult =
  | { valid: true; entries: ParsedSrtEntry[] }
  | { valid: false; issue: BrowserRuntimeIssue };

const SRT_TIMESTAMP_PATTERN = /^\d{2,}:[0-5]\d:[0-5]\d,\d{3}$/;
const SRT_TIMING_LINE_PATTERN =
  /^(\d{2,}:[0-5]\d:[0-5]\d,\d{3})\s+-->\s+(\d{2,}:[0-5]\d:[0-5]\d,\d{3})$/;
const DEFAULT_SRT_CAPTION_VISUAL_PROPERTIES: CaptionVisualProperties = {
  text: "",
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

function makeIssue(code: string, message: string): BrowserRuntimeIssue {
  return { code, message };
}

function intervalEnd(interval: ProjectFrameAlignedInterval): number {
  return interval.startFrame + interval.durationFrames;
}

function isRgbColorValid(color: CaptionVisualProperties["textColor"]): boolean {
  return (
    Number.isInteger(color.red) &&
    color.red >= 0 &&
    color.red <= 255 &&
    Number.isInteger(color.green) &&
    color.green >= 0 &&
    color.green <= 255 &&
    Number.isInteger(color.blue) &&
    color.blue >= 0 &&
    color.blue <= 255
  );
}

function captionVisualIssue(
  visual: CaptionVisualProperties,
  durationFrames: number,
  resolveCaptionFontFamily: (fontFamilyId: string) => string | null,
): BrowserRuntimeIssue | undefined {
  if (typeof visual.text !== "string") {
    return makeIssue("caption_text_invalid", "Caption text must be literal text.");
  }

  if (
    typeof visual.fontFamilyId !== "string" ||
    visual.fontFamilyId.length === 0 ||
    resolveCaptionFontFamily(visual.fontFamilyId) === null
  ) {
    return makeIssue("caption_font_invalid", "Choose a supported local font.");
  }

  if (typeof visual.bold !== "boolean" || typeof visual.italic !== "boolean") {
    return makeIssue("caption_style_invalid", "Caption style values are invalid.");
  }

  if (!Number.isFinite(visual.fontSizePixels) || visual.fontSizePixels <= 0) {
    return makeIssue(
      "caption_font_size_invalid",
      "Font size must be a positive number.",
    );
  }

  if (!Number.isFinite(visual.xPercent) || !Number.isFinite(visual.yPercent)) {
    return makeIssue(
      "caption_position_invalid",
      "Caption position must use finite canvas coordinates.",
    );
  }

  if (
    !Number.isFinite(visual.opacityPercent) ||
    visual.opacityPercent < 0 ||
    visual.opacityPercent > 100
  ) {
    return makeIssue(
      "caption_opacity_invalid",
      "Caption opacity must be between 0 and 100 percent.",
    );
  }

  if (
    !Number.isFinite(visual.backgroundOpacityPercent) ||
    visual.backgroundOpacityPercent < 0 ||
    visual.backgroundOpacityPercent > 100
  ) {
    return makeIssue(
      "caption_background_opacity_invalid",
      "Caption background opacity must be between 0 and 100 percent.",
    );
  }

  if (
    !isRgbColorValid(visual.textColor) ||
    !isRgbColorValid(visual.backgroundColor)
  ) {
    return makeIssue(
      "caption_color_invalid",
      "Caption colors must use integer RGB channels from 0 to 255.",
    );
  }

  if (
    !Number.isSafeInteger(durationFrames) ||
    durationFrames <= 0 ||
    !Number.isSafeInteger(visual.fadeInFrames) ||
    visual.fadeInFrames < 0 ||
    visual.fadeInFrames > durationFrames ||
    !Number.isSafeInteger(visual.fadeOutFrames) ||
    visual.fadeOutFrames < 0 ||
    visual.fadeOutFrames > durationFrames
  ) {
    return makeIssue(
      "caption_fade_invalid",
      "Caption fades must be nonnegative whole frames that fit the caption.",
    );
  }

  return undefined;
}

function parseSrtTimestamp(timestamp: string): number | null {
  if (!SRT_TIMESTAMP_PATTERN.test(timestamp)) {
    return null;
  }

  const [hoursText, minutesText, secondsAndMilliseconds] = timestamp.split(":");
  const [secondsText, millisecondsText] = secondsAndMilliseconds.split(",");
  const hours = Number(hoursText);
  const minutes = Number(minutesText);
  const seconds = Number(secondsText);
  const milliseconds = Number(millisecondsText);
  const result = hours * 3600 + minutes * 60 + seconds + milliseconds / 1000;

  return Number.isFinite(result) ? result : null;
}

function parseSrt(content: string): SrtParseResult {
  const normalized = content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const blocks = normalized
    .split(/\n[ \t]*\n/)
    .filter((block) => block.length > 0);

  if (blocks.length === 0) {
    return {
      valid: false,
      issue: makeIssue("srt_empty", "The SubRip content contains no caption entries."),
    };
  }

  const entries: ParsedSrtEntry[] = [];

  for (const block of blocks) {
    const lines = block.split("\n");

    if (lines.length < 3 || !/^\d+$/.test(lines[0])) {
      return {
        valid: false,
        issue: makeIssue(
          "srt_entry_malformed",
          "Each SubRip entry must contain a numeric cue index, a timing line, and caption text.",
        ),
      };
    }

    const timing = SRT_TIMING_LINE_PATTERN.exec(lines[1]);

    if (timing === null) {
      return {
        valid: false,
        issue: makeIssue(
          "srt_timestamp_malformed",
          "A SubRip timing line must use HH:MM:SS,mmm --> HH:MM:SS,mmm.",
        ),
      };
    }

    const startSeconds = parseSrtTimestamp(timing[1]);
    const endSeconds = parseSrtTimestamp(timing[2]);

    if (
      startSeconds === null ||
      endSeconds === null ||
      startSeconds < 0 ||
      endSeconds < 0 ||
      endSeconds <= startSeconds
    ) {
      return {
        valid: false,
        issue: makeIssue(
          "srt_timestamp_invalid",
          "SubRip timestamps must be nonnegative and the end must follow the start.",
        ),
      };
    }

    entries.push({
      startSeconds,
      endSeconds,
      text: lines.slice(2).join("\n"),
    });
  }

  return { valid: true, entries };
}

function selectedVisualTrackId(
  projection: EditorWorkingProjectCompositionProjection,
  cursor: EditorInteractionCursor,
): string | null {
  const composition = projection.workingComposition;
  const selection = cursor.selection;
  let preferredTrackId: string | undefined;

  if (selection?.kind === "clip" || selection?.kind === "volume_point") {
    const selectedClip = composition.clips.find(
      (clip) => clip.clipId === selection.targetId,
    );
    preferredTrackId = selectedClip?.trackId;
  } else if (selection?.kind === "transition") {
    const selectedTransition = composition.transitions.find(
      (transition) => transition.transitionId === selection.targetId,
    );
    const outgoingClip = composition.clips.find(
      (clip) => clip.clipId === selectedTransition?.outgoingClipId,
    );
    preferredTrackId = outgoingClip?.trackId;
  }

  const eligibleTracks = composition.tracks.filter(
    (track): track is Extract<TimelineTrackEntity, { kind: "visual" }> =>
      track.kind === "visual" && track.visible && !track.locked,
  );

  const preferredTrack = eligibleTracks.find(
    (track) => track.trackId === preferredTrackId,
  );

  return (preferredTrack ?? eligibleTracks[0])?.trackId ?? null;
}

export class CaptionEditingController {
  private readonly captionSubmissionsInFlight = new Set<string>();
  private readonly srtSubmissionsInFlight = new Set<string>();
  private readonly appliedCaptionDrafts = new Set<string>();

  constructor(
    private readonly compositionAuthoringController: CompositionAuthoringController,
    private readonly editorCompositionState: EditorCompositionState,
    private readonly editorUiState: EditorUiState,
    private readonly inspectorDraftState: InspectorDraftState,
    private readonly compositionPreviewController: ICompositionPreviewController,
  ) {}

  createCaption(input: CaptionCreationInput): CaptionCreationResult {
    const { projectId, values } = input;

    if (this.captionSubmissionsInFlight.has(projectId)) {
      return {
        accepted: false,
        issue: makeIssue(
          "caption_submission_pending",
          "Wait for the current caption submission to finish.",
        ),
      };
    }

    this.captionSubmissionsInFlight.add(projectId);

    const contextResult = this.readContext(projectId);

    if (!contextResult.available) {
      return this.rejectCaptionCreation(projectId, contextResult.issue);
    }

    const { projection, cursor } = contextResult.context;
    const composition = projection.workingComposition;
    const frameRate = Number(composition.frameRate);

    if (
      values.trackId.length === 0 ||
      !Number.isSafeInteger(values.durationFrames) ||
      values.durationFrames <= 0 ||
      !Number.isSafeInteger(cursor.playheadFrame) ||
      cursor.playheadFrame < 0
    ) {
      return this.rejectCaptionCreation(
        projectId,
        makeIssue(
          "caption_placement_invalid",
          "Choose a visible visual track, a positive whole-frame duration, and a valid playhead position.",
        ),
      );
    }

    const track = composition.tracks.find(
      (candidate) => candidate.trackId === values.trackId,
    );

    if (
      track === undefined ||
      track.kind !== "visual" ||
      !track.visible ||
      track.locked
    ) {
      return this.rejectCaptionCreation(
        projectId,
        makeIssue(
          "caption_track_invalid",
          "Choose a visible, unlocked visual track for the caption.",
        ),
      );
    }

    const visualIssue = captionVisualIssue(
      values.visual,
      values.durationFrames,
      (fontFamilyId) =>
        this.compositionPreviewController.resolveCaptionFontFamily(fontFamilyId),
    );

    if (visualIssue !== undefined) {
      return this.rejectCaptionCreation(projectId, visualIssue);
    }

    const interval: ProjectFrameAlignedInterval = {
      startFrame: cursor.playheadFrame,
      durationFrames: values.durationFrames,
    };
    const maximumProjectFrames = frameRate * 60;

    if (intervalEnd(interval) > maximumProjectFrames) {
      return this.rejectCaptionCreation(
        projectId,
        makeIssue(
          "caption_project_duration_invalid",
          "The caption must fit within the project duration.",
        ),
      );
    }

    if (
      composition.clips.some(
        (clip) =>
          clip.trackId === values.trackId &&
          clip.interval.startFrame < intervalEnd(interval) &&
          intervalEnd(clip.interval) > interval.startFrame,
      )
    ) {
      return this.rejectCaptionCreation(
        projectId,
        makeIssue(
          "caption_overlap",
          "The caption overlaps existing content on the selected visual track.",
        ),
      );
    }

    const previousClipIds = new Set(
      composition.clips.map((clip) => clip.clipId),
    );
    const authoringResult = this.compositionAuthoringController.addCaption({
      projectId,
      trackId: values.trackId,
      interval,
      properties: values.visual,
    });

    if (!authoringResult.accepted) {
      if (authoringResult.issue === undefined) {
        throw new Error(
          "CompositionAuthoringController.addCaption rejected the caption without an issue.",
        );
      }

      return this.rejectCaptionCreation(projectId, authoringResult.issue);
    }

    if (authoringResult.composition === undefined) {
      throw new Error(
        "An accepted caption creation must include its complete composition.",
      );
    }

    const committedProjection =
      this.editorCompositionState.getProjectProjection(projectId);

    if (
      committedProjection === null ||
      committedProjection.projectId !== projectId ||
      this.editorCompositionState.getActiveProjectId() !== projectId
    ) {
      throw new Error(
        "The accepted caption creation is not observable in the active project projection.",
      );
    }

    const createdClips = committedProjection.workingComposition.clips.filter(
      (clip) => !previousClipIds.has(clip.clipId),
    );

    if (createdClips.length !== 1 || createdClips[0].kind !== "caption") {
      throw new Error(
        "An accepted caption creation must add exactly one caption clip.",
      );
    }

    const clip = createdClips[0];
    const selection: Extract<EditorSelection, { kind: "clip" }> = {
      kind: "clip",
      targetId: clip.clipId,
    };
    this.editorUiState.setSelectionContext(projectId, selection);
    const compositionVersion = this.requestAcceptedCompositionSample(
      projectId,
      cursor.playheadFrame,
    );
    this.finishCaptionSubmission(projectId, {
      accepted: true,
      clipId: clip.clipId,
    });

    return {
      accepted: true,
      clip,
      clipId: clip.clipId,
      selection,
      compositionVersion,
    };
  }

  finishCaptionSubmission(
    projectId: string,
    result: CaptionSubmissionResult,
  ): void {
    this.captionSubmissionsInFlight.delete(projectId);

    if (result.accepted && result.clipId !== undefined) {
      return;
    }

    if (!result.accepted && result.issue === undefined) {
      throw new Error(
        "A rejected caption submission must include an actionable issue.",
      );
    }
  }

  applyCaptionProperties(input: CaptionApplyInput): CaptionApplyResult {
    const { projectId, clipId, draft } = input;
    const contextResult = this.readContext(projectId);

    if (!contextResult.available) {
      return { accepted: false, issue: contextResult.issue };
    }

    const { projection, cursor } = contextResult.context;
    const currentClip = projection.workingComposition.clips.find(
      (clip) => clip.clipId === clipId,
    );

    if (
      cursor.selection?.kind !== "clip" ||
      cursor.selection.targetId !== clipId ||
      currentClip === undefined ||
      currentClip.kind !== "caption"
    ) {
      return {
        accepted: false,
        issue: makeIssue(
          "caption_clip_unavailable",
          "The selected caption is no longer available in this project.",
        ),
      };
    }

    const visualIssue = captionVisualIssue(
      draft,
      currentClip.interval.durationFrames,
      (fontFamilyId) =>
        this.compositionPreviewController.resolveCaptionFontFamily(fontFamilyId),
    );

    if (visualIssue !== undefined) {
      return { accepted: false, issue: visualIssue };
    }

    const authoringResult = this.compositionAuthoringController.updateClip({
      projectId,
      clipId,
      properties: draft,
    });

    if (!authoringResult.accepted) {
      if (authoringResult.issue === undefined) {
        throw new Error(
          "CompositionAuthoringController.updateClip rejected the caption without an issue.",
        );
      }

      return { accepted: false, issue: authoringResult.issue };
    }

    if (authoringResult.composition === undefined) {
      throw new Error(
        "An accepted caption update must include its complete composition.",
      );
    }

    const committedProjection =
      this.editorCompositionState.getProjectProjection(projectId);

    if (
      committedProjection === null ||
      committedProjection.projectId !== projectId ||
      this.editorCompositionState.getActiveProjectId() !== projectId
    ) {
      throw new Error(
        "The accepted caption update is not observable in the active project projection.",
      );
    }

    const committedClip = committedProjection.workingComposition.clips.find(
      (clip) => clip.clipId === clipId,
    );

    if (committedClip === undefined || committedClip.kind !== "caption") {
      throw new Error(
        "The accepted caption update did not preserve its target caption.",
      );
    }

    this.appliedCaptionDrafts.add(this.captionDraftKey(projectId, clipId));
    this.clearAppliedDraft(projectId, clipId);

    const compositionVersion = this.requestAcceptedCompositionSample(
      projectId,
      cursor.playheadFrame,
    );

    return { accepted: true, compositionVersion };
  }

  clearAppliedDraft(projectId: string, clipId: string): void {
    const key = this.captionDraftKey(projectId, clipId);

    if (!this.appliedCaptionDrafts.has(key)) {
      return;
    }

    const target: EditorInspectorDraft = {
      kind: "caption",
      projectId,
      clipId,
      values: {},
    };

    this.inspectorDraftState.clearInspectorDraft(target);
    this.appliedCaptionDrafts.delete(key);
  }

  async importSrt(input: SrtImportInput): Promise<SrtImportResult> {
    const { projectId, values } = input;
    const fileIsNonempty = values.file !== undefined && values.file.size > 0;
    const contentIsNonempty =
      values.content !== undefined && values.content.length > 0;

    if (fileIsNonempty === contentIsNonempty) {
      return {
        accepted: false,
        issue: makeIssue(
          "srt_source_invalid",
          "Provide exactly one nonempty SubRip file or pasted-content source.",
        ),
      };
    }

    if (this.srtSubmissionsInFlight.has(projectId)) {
      return {
        accepted: false,
        issue: makeIssue(
          "srt_import_pending",
          "Wait for the current subtitle import to finish.",
        ),
      };
    }

    this.srtSubmissionsInFlight.add(projectId);

    try {
      const initialContext = this.readContext(projectId);
      if (!initialContext.available) {
        return this.rejectSrtImport(projectId, initialContext.issue);
      }

      let content: string;
      if (fileIsNonempty && values.file !== undefined) {
        try {
          content = await values.file.text();
        } catch {
          return this.rejectSrtImport(
            projectId,
            makeIssue(
              "srt_file_read_failed",
              "The selected SubRip file could not be read. Choose it again or paste its contents.",
            ),
          );
        }
      } else if (contentIsNonempty && values.content !== undefined) {
        content = values.content;
      } else {
        return this.rejectSrtImport(
          projectId,
          makeIssue(
            "srt_source_invalid",
            "Provide exactly one nonempty SubRip file or pasted-content source.",
          ),
        );
      }

      const contextResult = this.readContext(projectId);
      if (!contextResult.available) {
        return this.rejectSrtImport(projectId, contextResult.issue);
      }

      if (content.trim().length === 0) {
        return this.rejectSrtImport(
          projectId,
          makeIssue("srt_empty", "The SubRip content contains no caption entries."),
        );
      }

      const { projection, cursor } = contextResult.context;
      const parsed = parseSrt(content);
      if (!parsed.valid) {
        return this.rejectSrtImport(projectId, parsed.issue);
      }

      const frameRate = projection.workingComposition.frameRate;
      const maximumProjectFrames = Number(frameRate) * 60;
      const visual = this.resolveSrtCaptionVisualProperties(projectId);
      const entries: Array<{
        interval: ProjectFrameAlignedInterval;
        properties: CaptionVisualProperties;
      }> = [];

      for (const entry of parsed.entries) {
        let startFrame: number;
        let endFrame: number;
        try {
          startFrame = this.mapTimestampToProjectFrame(
            entry.startSeconds,
            frameRate,
          );
          endFrame = this.mapTimestampToProjectFrame(
            entry.endSeconds,
            frameRate,
          );
        } catch {
          return this.rejectSrtImport(
            projectId,
            makeIssue(
              "srt_timestamp_invalid",
              "A SubRip timestamp cannot be mapped to this project's frame rate.",
            ),
          );
        }

        if (endFrame <= startFrame || endFrame > maximumProjectFrames) {
          return this.rejectSrtImport(
            projectId,
            makeIssue(
              "srt_interval_invalid",
              "A SubRip entry does not map to a positive interval within the project duration.",
            ),
          );
        }

        entries.push({
          interval: {
            startFrame,
            durationFrames: endFrame - startFrame,
          },
          properties: { ...structuredClone(visual), text: entry.text },
        });
      }

      const selectedTrackId = selectedVisualTrackId(projection, cursor);
      if (selectedTrackId === null) {
        return this.rejectSrtImport(
          projectId,
          makeIssue(
            "caption_track_unavailable",
            "No visible, unlocked visual track is available for subtitle placement.",
          ),
        );
      }

      const allocation = this.compositionAuthoringController.allocateCaptionTracks({
        projectId,
        entries,
        selectedTrackId,
      });
      if (allocation.unplaceableEntryIndex !== undefined) {
        return this.rejectSrtImport(
          projectId,
          makeIssue(
            "caption_track_placement_invalid",
            `SubRip entry ${allocation.unplaceableEntryIndex + 1} cannot be placed without overlapping existing content.`,
          ),
        );
      }

      const validation = this.compositionAuthoringController.validateCaptionBatch({
        projectId,
        placements: allocation.placements,
      });
      if (!validation.valid) {
        return this.rejectSrtImport(
          projectId,
          validation.issue ??
            makeIssue(
              "caption_batch_invalid",
              "The SubRip caption batch contains an invalid placement.",
            ),
        );
      }

      const priorClipIds = new Set(
        projection.workingComposition.clips.map((clip) => clip.clipId),
      );
      const authoringResult =
        this.compositionAuthoringController.commitCaptionBatch({
          projectId,
          placements: allocation.placements,
        });
      if (!authoringResult.accepted) {
        return this.rejectSrtImport(
          projectId,
          authoringResult.issue ??
            makeIssue("caption_batch_rejected", "The caption batch was not accepted."),
        );
      }

      if (authoringResult.composition === undefined) {
        throw new Error("An accepted caption batch must include its composition.");
      }

      const committedProjection =
        this.editorCompositionState.getProjectProjection(projectId);
      if (
        committedProjection === null ||
        committedProjection.projectId !== projectId ||
        this.editorCompositionState.getActiveProjectId() !== projectId
      ) {
        throw new Error(
          "The accepted caption batch is not observable in the active project projection.",
        );
      }

      const createdClips = committedProjection.workingComposition.clips.filter(
        (clip) => !priorClipIds.has(clip.clipId),
      );
      if (
        createdClips.length !== parsed.entries.length ||
        createdClips.some((clip) => clip.kind !== "caption")
      ) {
        throw new Error(
          "An accepted caption batch must add one caption clip for every SubRip entry.",
        );
      }

      const clipIds = createdClips.map((clip) => clip.clipId);
      const compositionVersion = this.requestAcceptedCompositionSample(
        projectId,
        cursor.playheadFrame,
      );
      const result = { accepted: true, clipIds, compositionVersion };
      this.finishSrtImport(projectId, result);
      return result;
    } finally {
      this.srtSubmissionsInFlight.delete(projectId);
    }
  }

  mapTimestampToProjectFrame(
    seconds: number,
    frameRate: ProjectFrameRate,
  ): number {
    if (!Number.isFinite(seconds) || seconds < 0) {
      throw new RangeError("SRT timestamps must be nonnegative finite seconds.");
    }

    if (
      frameRate !== ProjectFrameRateValue.F24 &&
      frameRate !== ProjectFrameRateValue.F25 &&
      frameRate !== ProjectFrameRateValue.F30
    ) {
      throw new RangeError("The project frame rate must be 24, 25, or 30 fps.");
    }

    const frame = Math.floor(seconds * Number(frameRate) + 0.5);

    if (!Number.isSafeInteger(frame)) {
      throw new RangeError("The timestamp does not map to a safe project frame.");
    }

    return frame;
  }

  finishSrtImport(
    projectId: string,
    result: SrtImportCompletion,
  ): void {
    this.srtSubmissionsInFlight.delete(projectId);

    if (result.accepted && result.clipIds === undefined) {
      throw new Error(
        "An accepted SRT import must expose its complete stable caption ID set.",
      );
    }

    if (!result.accepted && result.issue === undefined) {
      throw new Error(
        "A rejected SRT import must include an actionable issue.",
      );
    }
  }

  private resolveSrtCaptionVisualProperties(
    projectId: string,
  ): CaptionVisualProperties {
    const contextResult = this.readContext(projectId);
    if (!contextResult.available) {
      return structuredClone(DEFAULT_SRT_CAPTION_VISUAL_PROPERTIES);
    }

    const selectedClipId =
      contextResult.context.cursor.selection?.kind === "clip"
        ? contextResult.context.cursor.selection.targetId
        : null;
    const selectedClip = contextResult.context.projection.workingComposition.clips.find(
      (clip) => clip.clipId === selectedClipId,
    );
    const selectedCaption =
      selectedClip?.kind === "caption" ? selectedClip.visual : undefined;
    const visual = {
      ...structuredClone(
        selectedCaption ?? DEFAULT_SRT_CAPTION_VISUAL_PROPERTIES,
      ),
      text: "",
      fadeInFrames: 0,
      fadeOutFrames: 0,
    };

    return captionVisualIssue(
      visual,
      1,
      (fontFamilyId) =>
        this.compositionPreviewController.resolveCaptionFontFamily(fontFamilyId),
    ) === undefined
      ? visual
      : structuredClone(DEFAULT_SRT_CAPTION_VISUAL_PROPERTIES);
  }

  private requestAcceptedCompositionSample(
    projectId: string,
    playheadFrame: number,
  ): number {
    const compositionVersion =
      this.compositionPreviewController.getCompositionVersion(projectId);
    void this.compositionPreviewController
      .sampleAt(projectId, playheadFrame, compositionVersion)
      .catch((error: unknown) => {
        this.compositionPreviewController.handlePresentationFailure(error);
      });
    return compositionVersion;
  }

  private readContext(projectId: string): CaptionEditorContextResult {
    if (
      projectId.length === 0 ||
      this.editorCompositionState.getActiveProjectId() !== projectId
    ) {
      return {
        available: false,
        issue: makeIssue(
          "caption_project_unavailable",
          "Open the requested project before editing captions.",
        ),
      };
    }

    const projection =
      this.editorCompositionState.getProjectProjection(projectId);

    if (projection === null || projection.projectId !== projectId) {
      return {
        available: false,
        issue: makeIssue(
          "caption_project_unavailable",
          "The active project composition is no longer available.",
        ),
      };
    }

    const cursor = this.editorUiState.getCursor(projectId);

    if (cursor === null || cursor.projectId !== projectId) {
      return {
        available: false,
        issue: makeIssue(
          "caption_cursor_unavailable",
          "The active project playhead and selection are unavailable.",
        ),
      };
    }

    const view = this.editorUiState.getView(projectId);
    if (view === null || view.projectId !== projectId) {
      return {
        available: false,
        issue: makeIssue(
          "caption_view_unavailable",
          "The active project editor view is unavailable.",
        ),
      };
    }

    return {
      available: true,
      context: { projection, cursor },
    };
  }

  private rejectCaptionCreation(
    projectId: string,
    issue: BrowserRuntimeIssue,
  ): CaptionCreationResult {
    this.finishCaptionSubmission(projectId, {
      accepted: false,
      issue,
    });
    return { accepted: false, issue };
  }

  private rejectSrtImport(
    projectId: string,
    issue: BrowserRuntimeIssue,
  ): SrtImportResult {
    this.finishSrtImport(projectId, {
      accepted: false,
      issue,
    });
    return { accepted: false, issue };
  }

  private captionDraftKey(projectId: string, clipId: string): string {
    return JSON.stringify([projectId, clipId]);
  }
}

// 
// 
// 
// 】
