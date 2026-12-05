import type { KonvaEventObject } from "konva/lib/Node";
import type { PointerEvent as ReactPointerEvent } from "react";
import type {
  AudioEnvelopePoint,
  CanvasRelativeVisualGeometry,
  CanvasRgbColor,
  CaptionVisualProperties,
  ProductionSettings,
  ProjectCompositionConsistencyAggregate,
  ProjectFrameRate,
  TimelineClipEntity,
  TimelineTrackKind,
  VisualEffectKind,
} from "../types/domain";
import type {
  EditorSelection,
  ProjectSaveOperationState,
  SourceMediaCollectionRuntimeProjection,
} from "../state/browserState";
import type { BrowserRuntimeIssue } from "./httpTransport";
import type { IEditorProductionSettingsDialog } from "./production";
import type {
  ProjectOpenTransportResponse,
  ProjectRevisionIdentityTransportResponse,
  ProjectRevisionSaveTransportRequest,
} from "./transport/projects";

export type CompositionCommandResult = {
  accepted: boolean;
  projectId: string;
  composition?: ProjectCompositionConsistencyAggregate;
  affectedClipIds: string[];
  createdClipIds?: string[];
  issue?: BrowserRuntimeIssue;
};

export type CompositionCommandOutcome = CompositionCommandResult;

export type UndoRedoOutcome = {
  available: boolean;
  accepted: boolean;
};

export type CopyOutcome = {
  copied: boolean;
  clipboardProjectId?: string;
  issue?: BrowserRuntimeIssue;
};

export type EditingSessionClipboard = {
  projectId: string;
  clips: Array<{
    clip: TimelineClipEntity;
    relativeStartFrame: number;
  }>;
};

export type TrackReorderGestureOutcome = {
  active: boolean;
  valid: boolean;
  candidateTrackIds?: string[];
  issue?: BrowserRuntimeIssue;
};

export type TrackReorderOutcome = {
  available: boolean;
  accepted: boolean;
  issue?: BrowserRuntimeIssue;
};

export type ClipGestureOutcome = {
  active: boolean;
  valid: boolean;
  candidate?: ProjectCompositionConsistencyAggregate;
  snapGuideFrame?: number;
  issue?: BrowserRuntimeIssue;
};

export type SourceInsertionCandidateProjection = {
  sourceId: string;
  trackId: string;
  startFrame: number;
  durationFrames: number;
  valid: boolean;
  reason?: string;
};

export interface EffectDropGestureStart {
  projectId: string;
  clipId: string;
  effectId: VisualEffectKind;
}

export interface EffectDropGesture extends EffectDropGestureStart {
  gestureId: string;
}

export type EffectDropPayload = Omit<EffectDropGesture, "projectId">;

export interface EffectDropOutcome {
  accepted: boolean;
  effectEntryId?: string;
  compositionVersion?: number;
  issue?: BrowserRuntimeIssue;
}

export type SpatialGestureCandidateProjection =
  | { kind: "caption"; properties: CaptionVisualProperties }
  | { kind: "visual"; geometry: CanvasRelativeVisualGeometry };

export type CompositionCommand =
  | { kind: "track_add"; type: TimelineTrackKind }
  | { kind: "track_remove"; trackId: string; confirmed?: boolean }
  | { kind: "track_rename"; trackId: string; name: string }
  | { kind: "track_lock"; trackId: string; locked: boolean }
  | { kind: "track_mute"; trackId: string; muted: boolean }
  | { kind: "track_visibility"; trackId: string; visible: boolean }
  | { kind: "track_reorder"; trackId: string; direction: "up" | "down" }
  | { kind: "clip_move"; clipIds: string[]; deltaFrames: number }
  | { kind: "clip_trim"; clipId: string; edge: "start" | "end"; deltaFrames: number }
  | { kind: "clip_cut"; clipIds: string[]; playheadFrame: number }
  | { kind: "clip_delete"; clipIds: string[] }
  | { kind: "clip_ripple_delete"; clipId: string }
  | { kind: "clip_group"; selectedClipIds: string[] }
  | { kind: "clip_ungroup"; selectedClipIds: string[] }
  | {
      kind: "clip_paste";
      playheadFrame: number;
      clipboard?: EditingSessionClipboard;
    }
  | {
      kind: "project_settings";
      backgroundColor?: CanvasRgbColor;
      frameRate?: ProjectFrameRate;
    };

export type AudioEnvelopeTarget =
  | { clipId: string }
  | { trackId: string };

export type AudioMixEditCommand =
  | { kind: "clip_gain"; clipId: string; gainPercent: number }
  | { kind: "clip_mute"; clipId: string; muted: boolean }
  | {
      kind: "clip_fade";
      clipId: string;
      fadeEdge: "fadeIn" | "fadeOut";
      durationSeconds: number;
    }
  | { kind: "track_gain"; trackId: string; gainPercent: number }
  | {
      kind: "envelope_draft";
      target: AudioEnvelopeTarget;
      points: AudioEnvelopePoint[];
    }
  | {
      kind: "volume_point_delete";
      target: AudioEnvelopeTarget;
      pointId: string;
    }
  | {
      kind: "audio_detach";
      videoClipId: string;
      audioTrackId: string;
    };

export type TimelineKeyCommand =
  | { kind: "select"; selection: EditorSelection | null }
  | { kind: "select_relative"; direction: "previous" | "next" }
  | { kind: "move_selected"; deltaFrames: -1 | 1 }
  | { kind: "trim_selected"; edge: "start" | "end"; deltaFrames: -1 | 1 }
  | { kind: "cut_selected" }
  | { kind: "copy_selected" }
  | { kind: "paste_at_playhead" }
  | { kind: "delete_selected" };

export type AcceptedAudioEdit = {
  projectId: string;
  priorComposition: ProjectCompositionConsistencyAggregate;
  candidateComposition: ProjectCompositionConsistencyAggregate;
  affectedClipIds: string[];
};

export interface CanvasTransformMapping {
  canvasWidth: 1280;
  canvasHeight: 720;
  xPercentOrigin: "unrotated_top_left";
  yPercentOrigin: "unrotated_top_left";
  rotationOrigin: "visual_center";
}

type ProjectSaveRequestInput = {
  projectId: string;
  expectedRevisionId: string;
  composition: ProjectCompositionConsistencyAggregate;
};

type ProjectSaveMutationInput = ProjectSaveRequestInput & {
  operationId: string;
};

export type ProductionPreflightSaveMutationInput = ProjectSaveRequestInput & {
  activeProjectId: string;
  settings: ProductionSettings;
  dialog: IEditorProductionSettingsDialog;
};

export interface ITransitionEditingController {
  removeOrphanedTransition(input: {
    candidateComposition: ProjectCompositionConsistencyAggregate;
    affectedClipIds: readonly string[];
    adjoiningCuts: readonly {
      outgoingClipId: string;
      incomingClipId: string;
      cutFrame: number;
    }[];
  }): {
    composition: ProjectCompositionConsistencyAggregate;
    removedTransitionIds: string[];
  };
}

export interface ProjectSaveInterface {
  saveRevision(
    projectId: string,
    request: ProjectRevisionSaveTransportRequest,
  ): Promise<ProjectRevisionIdentityTransportResponse>;
}

export interface IProductionPreflightSaveMutation {
  mutate(
    input: ProductionPreflightSaveMutationInput,
  ): Promise<ProjectRevisionIdentityTransportResponse>;
}

export interface ICompositionAuthoringController {
  cancelGesture(projectId: string): void;

  setAudioMixController(controller: IAudioMixController): void;
  setTransitionEditingController(controller: ITransitionEditingController): void;
  setCaptionFontFamilyResolver(
    resolve: (fontFamilyId: string) => string | null,
  ): void;

  undo(projectId: string): UndoRedoOutcome;
  redo(projectId: string): UndoRedoOutcome;

  addTrack(input: {
    projectId: string;
    type: TimelineTrackKind;
  }): CompositionCommandResult;

  removeTrack(input: {
    projectId: string;
    trackId: string;
    confirmed?: boolean;
  }): CompositionCommandResult;

  renameTrack(input: {
    projectId: string;
    trackId: string;
    name: string;
  }): CompositionCommandResult;

  setTrackLocked(input: {
    projectId: string;
    trackId: string;
    locked: boolean;
  }): CompositionCommandResult;

  setTrackMuted(input: {
    projectId: string;
    trackId: string;
    muted: boolean;
  }): CompositionCommandResult;

  setTrackVisible(input: {
    projectId: string;
    trackId: string;
    visible: boolean;
  }): CompositionCommandResult;

  beginTrackReorder(input: {
    projectId: string;
    trackId: string;
    event: ReactPointerEvent<HTMLElement>;
  }): TrackReorderGestureOutcome;

  updateTrackReorder(input: {
    projectId: string;
    event: ReactPointerEvent<HTMLElement>;
  }): TrackReorderGestureOutcome;

  commitTrackReorder(input: {
    projectId: string;
    event: ReactPointerEvent<HTMLElement>;
  }): CompositionCommandResult;

  cancelTrackReorder(projectId: string): void;

  reorderTrack(input: {
    projectId: string;
    trackId: string;
    direction: "up" | "down";
  }): TrackReorderOutcome;

  beginClipGesture(input: {
    projectId: string;
    clipId: string;
    event: ReactPointerEvent<HTMLElement>;
  }): ClipGestureOutcome;

  updateClipGesture(input: {
    projectId: string;
    event: ReactPointerEvent<HTMLElement>;
    altKey: boolean;
  }): ClipGestureOutcome;

  commitClipGesture(input: {
    projectId: string;
    event: ReactPointerEvent<HTMLElement>;
  }): CompositionCommandResult;

  cancelClipGesture(projectId: string): void;

  cut(input: {
    projectId: string;
    clipIds: string[];
    playheadFrame: number;
  }): CompositionCommandResult;

  copy(input: {
    projectId: string;
    clipIds: string[];
  }): CopyOutcome;

  pasteAtPlayhead(input: {
    projectId: string;
    playheadFrame: number;
  }): CompositionCommandResult;

  delete(input: {
    projectId: string;
    clipIds: string[];
  }): CompositionCommandResult;

  rippleDelete(input: {
    projectId: string;
    clipId: string;
  }): CompositionCommandResult;

  group(input: {
    projectId: string;
    selectedClipIds: string[];
  }): CompositionCommandResult;

  ungroup(input: {
    projectId: string;
    selectedClipIds: string[];
  }): CompositionCommandResult;

  selectCanvasObject(input: {
    projectId: string;
    event: KonvaEventObject<PointerEvent>;
  }): boolean;

  applyVisualProperties(input: {
    projectId: string;
    clipId: string;
    draft: CanvasRelativeVisualGeometry & { playbackSpeed?: number };
  }): CompositionCommandResult;

  applyProjectSettings(input: {
    projectId: string;
    backgroundColor?: CanvasRgbColor;
    frameRate?: ProjectFrameRate;
  }): CompositionCommandResult;

  updateSnapTargets(input: {
    projectId: string;
    marker: { markerId: string; frame: number } | null;
  }): void;

  getCompositionExtent(projectId: string): {
    startFrame: number;
    endFrame: number;
  };

  selectByKeyboard(input: {
    projectId: string;
    selection: EditorSelection | null;
  }): boolean;

  moveSelectedClipsByFrames(input: {
    projectId: string;
    clipIds: string[];
    deltaFrames: number;
  }): CompositionCommandResult;

  trimSelectedClipByFrames(input: {
    projectId: string;
    clipId: string;
    edge: "start" | "end";
    deltaFrames: number;
  }): CompositionCommandResult;

  cutSelectedClipsAtPlayhead(input: {
    projectId: string;
    clipIds: string[];
    playheadFrame: number;
  }): CompositionCommandResult;

  deleteSelectedClips(input: {
    projectId: string;
    clipIds: string[];
  }): CompositionCommandResult;

  copySelectedClips(input: {
    projectId: string;
    clipIds: string[];
  }): CopyOutcome;

  pasteClipboardAtPlayhead(input: {
    projectId: string;
    playheadFrame: number;
    clipboard: EditingSessionClipboard;
  }): CompositionCommandResult;

  applyKeyboardCommand(input: {
    projectId: string;
    command: TimelineKeyCommand;
    selectedClipIds: string[];
    playheadFrame: number;
    selection: EditorSelection | null;
  }): CompositionCommandResult;

  handleTimelineKeyCommand(input: {
    projectId: string;
    command: TimelineKeyCommand;
    selection: EditorSelection | null;
    playheadFrame: number;
  }): CompositionCommandResult;

  acceptCommand(input: {
    projectId: string;
    command: CompositionCommand;
  }): CompositionCommandResult;

  canUndo(projectId: string): boolean;
  canRedo(projectId: string): boolean;

  commitCommand(
    projectId: string,
    command: CompositionCommand,
  ): CompositionCommandResult;

  beginSourceInsertionGesture(
    sourceCollection: SourceMediaCollectionRuntimeProjection,
    sourceId: string,
    trackId: string,
    timelinePositionSeconds: number,
    imageDurationFrames?: number,
  ): string | null;
  updateSourceInsertionCandidate(
    sourceCollection: SourceMediaCollectionRuntimeProjection,
    gestureId: string,
    trackId: string,
    timelinePositionSeconds: number,
  ): SourceInsertionCandidateProjection | null;
  commitSourceInsertionGesture(
    sourceCollection: SourceMediaCollectionRuntimeProjection,
    gestureId: string,
    sourceId: string,
    trackId: string,
    timelinePositionSeconds: number,
  ): { accepted: boolean; clipId?: string; reason?: string };
  cancelSourceInsertionGesture(gestureId: string): boolean;
  insertReadySource(input: {
    projectId: string;
    sourceId: string;
    sourceCollection: SourceMediaCollectionRuntimeProjection;
    trackId: string;
    startFrame: number;
    durationFrames?: number;
  }): CompositionCommandResult;

  updateSpatialGestureCandidate(input: {
    projectId: string;
    clipId: string;
    event: KonvaEventObject<Event>;
  }): {
    valid: boolean;
    candidate?: SpatialGestureCandidateProjection;
    issue?: BrowserRuntimeIssue;
  };
  commitSpatialGesture(input: {
    projectId: string;
    clipId: string;
    event: KonvaEventObject<Event>;
  }): CompositionCommandResult;
  cancelSpatialGesture(projectId: string, clipId: string): void;

  commitEdit(input: {
    projectId: string;
    nextComposition: ProjectCompositionConsistencyAggregate;
    command: {
      kind: string;
      affectedClipIds: string[];
    };
  }): CompositionCommandResult;
}

export interface IAudioMixController {
  acceptAudioEdit(
    projectId: string,
    command: AudioMixEditCommand,
  ): { accepted: boolean; issue?: BrowserRuntimeIssue };

  setTrackGain(
    projectId: string,
    trackId: string,
    gainPercent: number,
  ): { accepted: boolean; issue?: BrowserRuntimeIssue };

  applyEnvelopeDraft(
    projectId: string,
    target: AudioEnvelopeTarget,
    points: AudioEnvelopePoint[],
  ): { accepted: boolean; issue?: BrowserRuntimeIssue };

  cancelVolumePointGesture(projectId: string): void;

  preserveEnvelopeForAcceptedEdit(
    projectId: string,
    acceptedEdit: AcceptedAudioEdit,
  ): ProjectCompositionConsistencyAggregate;

  resolveMix(
    projectId: string,
    composition: ProjectCompositionConsistencyAggregate,
    playheadFrame: number,
    compositionVersion: number,
  ): unknown;
}

export interface ICompositionPreviewController {
  initialize(
    projectId: string,
    openResponse: ProjectOpenTransportResponse,
  ): Promise<{ initialized: boolean; issue?: BrowserRuntimeIssue }>;

  cleanup(projectId: string): void;

  startPlayback(projectId: string): void;
  pause(projectId: string): void;
  seekToFrame(projectId: string, playheadFrame: number): void;

  getCompositionVersion(projectId: string): number;

  resolveCaptionFontFamily(fontFamilyId: string): string | null;

  sampleCurrentComposition(
    projectId: string,
    playheadFrame: number,
  ): Promise<void>;

  handlePresentationFailure(error: unknown): BrowserRuntimeIssue;

  sampleAt(
    projectId: string,
    playheadFrame: number,
    compositionVersion: number,
    useWorker?: boolean,
    visualOnly?: boolean,
  ): Promise<void>;

  refreshAudioSample(
    projectId: string,
    playheadFrame: number,
    compositionVersion: number,
  ): Promise<void>;
}

export interface IEditorCanvasPreview {
  presentCompositionPixels(pixels: ImageData): void;
  reportPresentationIssue(issue: BrowserRuntimeIssue): void;
}

export interface IProjectSaveMutation {
  mutate(input: ProjectSaveMutationInput): void;
}

export interface IBrowserRuntimeEditor {
  beginEffectDropGesture(
    input: EffectDropGestureStart,
  ): EffectDropGesture | null;
  consumeEffectDropGesture(
    input: EffectDropGesture,
  ): EffectDropGesture | null;
  cancelEffectDropGesture(input: {
    projectId: string;
    gestureId: string;
  }): void;
  handleEffectDrop(input: EffectDropGesture): EffectDropOutcome;

  applyAcceptedCompositionUpdate(update: {
    projectId: string;
    composition: ProjectCompositionConsistencyAggregate;
    selection?: EditorSelection;
  }): { accepted: boolean; issue?: BrowserRuntimeIssue };

  initializeFromSavedRevision(
    requestedProjectId: string,
    response: ProjectOpenTransportResponse,
  ): Promise<boolean>;

  reconcileSaveSuccess(
    savedRevision: ProjectRevisionIdentityTransportResponse,
    completedSave: Extract<ProjectSaveOperationState, { state: "pending" }>,
  ): void;

  reconcileSaveFailure(
    submitted: {
      projectId: string;
      operationId: string;
      expectedRevisionId: string;
      submittedComposition: ProjectCompositionConsistencyAggregate;
    },
    issue: BrowserRuntimeIssue,
  ): void;

  settleInactiveSaveOperation(projectId: string, operationId: string): void;

  reconcileSavedRevision(
    savedRevision: ProjectRevisionIdentityTransportResponse,
    submittedProjectId: string,
    submittedSnapshot: ProjectCompositionConsistencyAggregate,
  ): void;

  reconcileCommittedRevision(
    savedRevision: ProjectRevisionIdentityTransportResponse,
    submittedSnapshot: ProjectCompositionConsistencyAggregate,
  ): boolean;

  reconcilePreflightSaveSuccess(
    savedRevision: ProjectRevisionIdentityTransportResponse,
    submittedSnapshot: ProjectCompositionConsistencyAggregate,
  ): boolean;

  reconcilePreflightSaveFailure(
    projectId: string,
    issue: BrowserRuntimeIssue,
  ): void;

  continueAfterPreflightSave(
    savedRevision: ProjectRevisionIdentityTransportResponse,
    settings: ProductionSettings,
  ): void;
}
