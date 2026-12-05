import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { QueryClient } from "@tanstack/react-query";
import { useNavigate, type To } from "react-router-dom";

import type {
  EffectDropGesture,
  EffectDropGestureStart,
  EffectDropOutcome,
  EffectDropPayload,
  SourceInsertionCandidateProjection,
  TimelineKeyCommand,
  IBrowserRuntimeEditor,
  IEditorCanvasPreview,
  IProjectSaveMutation,
} from "../../contracts/editor";
import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type {
  ProjectOpenTransportResponse,
  ProjectRevisionIdentityTransportResponse,
} from "../../contracts/transport/projects";
import type { TemplateLifecycleTransportResponse } from "../../contracts/transport/templates";
import type {
  PortableProjectExportTransportRequest,
  PortableProjectExportTransportResponse,
} from "../../contracts/transport/packages";
import type {
  AuthenticatedAccountIdentityProjection,
  EditorInspectorDraftProjection,
  EditorInteractionCursor,
  EditorSelection,
  EditorViewRuntimeProjection,
  EditorWorkingProjectCompositionProjection,
  PortablePackageTransferRuntimeProjection,
  SourceMediaCollectionRuntimeProjection,
} from "../../state/browserState";
import type {
  CanvasRelativeVisualGeometry,
  CanvasRgbColor,
  CaptionVisualProperties,
  ProjectCompositionConsistencyAggregate,
  ProjectFrameRate,
  ProductionSettings,
  TimelineClipEntity,
  TimelineTrackKind,
  TimelineTransitionEntity,
  VisualEffectKind,
  VisualTransitionKind,
} from "../../types/domain";
import {
  ProjectFrameRate as ProjectFrameRateValue,
  TimelineTrackKind as TimelineTrackKindValue,
  VisualEffectKind as VisualEffectKindValue,
} from "../../types/domain";
import type { MediaAssetInterface } from "../../api/media/media-asset-interface";
import type { ProjectSaveInterface } from "../../api/projects/project-save-interface";
import type { TemplateLifecycleInterface } from "../../api/templates/template-lifecycle-interface";
import { ProjectRevisionIdentityInterface } from "../../api/projects/project-revision-identity-interface";
import { PortableProjectPackageInterface } from "../../api/projects/portable-project-package-interface";
import type { SourceMediaCollectionQuery } from "../../queries/media/source-media-collection-query";
import type { SourceWaveformQuery } from "../../queries/media/source-waveform-query";
import type { ProjectOpenQuery } from "../../queries/projects/project-open-query";
import { useProjectSaveMutation } from "../../mutations/projects/project-save-mutation";
import { useProductionPreflightSaveMutation } from "../../mutations/projects/production-preflight-save-mutation";
import type { ProductionJobSubmissionMutation } from "../../mutations/production/production-job-submission-mutation";
import type { ProductionCancellationMutation } from "../../mutations/production/production-cancellation-mutation";
import type { ProductionHistoryQuery } from "../../queries/production/production-history-query";
import type { ProductionStatusQuery } from "../../queries/production/production-status-query";
import { CompositionAuthoringController } from "../../controllers/editor/composition-authoring-controller";
import { AudioMixController } from "../../controllers/editor/audio-mix-controller";
import { CaptionEditingController } from "../../controllers/editor/caption-editing-controller";
import {
  EffectStackController,
  visualEffectAvailability,
} from "../../controllers/editor/effect-stack-controller";
import { TransitionEditingController } from "../../controllers/editor/transition-editing-controller";
import { CompositionPreviewController } from "../../controllers/editor/composition-preview-controller";
import { EditorCompositionState } from "../../state/editor/editor-composition-state";
import { EditorUiState } from "../../state/editor/editor-ui-state";
import { InspectorDraftState } from "../../state/editor/inspector-draft-state";
import { EditorCanvasPreview } from "./preview/editor-canvas-preview";
import { EditorCompositionTimeline } from "./timeline/editor-composition-timeline";
import { EditorProjectSettingsInspectorComponent } from "./inspector/editor-project-settings-inspector-component";
import { EditorCaptionInspectorComponent } from "./inspector/editor-caption-inspector-component";
import { CAPTION_FONT_FAMILY_OPTIONS } from "../../contracts/caption-font-catalog";
import { EditorEffectInspectorComponent } from "./inspector/editor-effect-inspector-component";
import { EditorTransitionInspectorComponent } from "./inspector/editor-transition-inspector-component";
import {
  type AudioEditingSurfaceProps,
} from "./audio/audio-editing-surface";
import { BrowserRuntimeAudioBinding } from "./audio/browser-runtime-audio-binding";
import { EditorMediaLibraryPanel } from "./media/editor-media-library-panel";
import { EditorTemplateSelection } from "../library/editor-template-selection";
import { ProductionPanel } from "./production/production-panel";
import { BrowserRuntimeProductionPanel } from "./production/browser-runtime-production-panel";
import { ProductionArtifactDownloadService } from "../../services/production/production-artifact-download-service";

type TimelineContextTarget = {
  kind: string;
  targetId?: string;
  frame?: number;
};

const EFFECT_DROP_KIND = "application/x-reelflow-effect-kind";
const EFFECT_DROP_GESTURE_ID = "application/x-reelflow-effect-gesture";

function isBrowserRuntimeIssue(value: unknown): value is BrowserRuntimeIssue {
  return (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    typeof value.code === "string" &&
    "message" in value &&
    typeof value.message === "string"
  );
}

function templateCreationErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }
  if (isBrowserRuntimeIssue(error)) {
    return error.message;
  }
  return "The template could not be saved. Your project is still available; try again.";
}

type TimelineRuntimeBindings = {
  onAddVolumePointClick(): void;
  handleTimelineKeyDown(event: KeyboardEvent): void;
  seekToTimelinePosition(
    projectId: string,
    event: React.PointerEvent<HTMLElement>,
  ): void;
  saveProject(projectId: string): void;
  handleBackToProjects(): void;
  selectTimelineClip(projectId: string, clipId: string): void;
  openClipInspector(input: { projectId: string; clipId: string }): void;
  openTimelineContextMenu(
    projectId: string,
    target: TimelineContextTarget,
    event: React.MouseEvent<HTMLElement>,
  ): void;
  buildTimelineContextMenu(
    target: TimelineContextTarget,
  ): ReadonlyArray<string>;
  renderTimelineContextMenu(
    actions: ReadonlyArray<string>,
    position: { x: number; y: number },
  ): React.ReactNode;
  selectTransition(projectId: string, transitionId: string): void;
  openTransitionContextMenu(
    projectId: string,
    transitionId: string,
    event: React.MouseEvent<HTMLElement>,
  ): void;
};

type TimelineMenuProjection = {
  projectId: string;
  target: TimelineContextTarget;
  actions: readonly string[];
  position: { x: number; y: number };
};

type CaptionCreationRequest = {
  projectId: string;
  requestId: string;
  trackId: string;
  durationFrames: number;
};

interface EditorRuntimeSnapshot {
  feedback: string | null;
  timelineMenu: TimelineMenuProjection | null;
  captionCreation: CaptionCreationRequest | null;
  inspectorClipId: string | null;
  portableTransfer: PortablePackageTransferRuntimeProjection;
  sourceCollection: {
    projectId: string;
    projection: SourceMediaCollectionRuntimeProjection;
  } | null;
}

export interface BrowserRuntimeEditorCoordinatorDependencies {
  compositionState: EditorCompositionState;
  editorUiState: EditorUiState;
  inspectorDraftState: InspectorDraftState;
  compositionAuthoringController: CompositionAuthoringController;
  audioMixController: AudioMixController;
  captionEditingController: CaptionEditingController;
  effectStackController: EffectStackController;
  transitionEditingController: TransitionEditingController;
  compositionPreviewController: CompositionPreviewController;
  projectSaveInterface: ProjectSaveInterface;
  templateLifecycleInterface: TemplateLifecycleInterface;
  queryClient: QueryClient;
  projectRevisionIdentityInterface: ProjectRevisionIdentityInterface;
  mediaAssetInterface: MediaAssetInterface;
  sourceMediaCollectionQuery: SourceMediaCollectionQuery;
  sourceWaveformQuery: SourceWaveformQuery;
  productionPanel: ProductionPanel;
  productionHistoryQuery: ProductionHistoryQuery;
  productionStatusQuery: ProductionStatusQuery;
  productionArtifactDownloadService: ProductionArtifactDownloadService;
  productionSubmissionMutation: ProductionJobSubmissionMutation;
  productionCancellationMutation: ProductionCancellationMutation;
  portableProjectPackageInterface: PortableProjectPackageInterface;
}

export interface BrowserRuntimeEditorProps {
  projectId: string;
  accountId: string;
  identityProjection: AuthenticatedAccountIdentityProjection;
  libraryLocation: To;
  runtime: BrowserRuntimeEditorCoordinator;
  projectOpenQuery: ProjectOpenQuery;
}

type ActiveEditorContext = {
  projectId: string;
  response: ProjectOpenTransportResponse;
  projection: EditorWorkingProjectCompositionProjection;
  cursor: EditorInteractionCursor;
  view: EditorViewRuntimeProjection;
};

type MarkerGesture = {
  projectId: string;
  markerId: string;
  pointerId: number;
};

type ActiveSourceInsertionGesture = {
  gestureId: string;
  sourceId: string;
  pointerId: number;
};

type TrackResizeGesture = {
  projectId: string;
  trackId: string;
  pointerId: number;
  startY: number;
  startHeight: number;
};

type AudioTargetBinding = NonNullable<AudioEditingSurfaceProps["audioTarget"]>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toBrowserRuntimeIssue(error: unknown): BrowserRuntimeIssue {
  if (
    isRecord(error) &&
    typeof error.code === "string" &&
    typeof error.message === "string"
  ) {
    return {
      code: error.code,
      message: error.message,
      ...(typeof error.correlationId === "string"
        ? { correlationId: error.correlationId }
        : {}),
      ...(typeof error.requestId === "string"
        ? { requestId: error.requestId }
        : {}),
      ...(typeof error.httpStatus === "number"
        ? { httpStatus: error.httpStatus }
        : {}),
    };
  }

  if (error instanceof Error) {
    return { code: error.name, message: error.message };
  }

  throw new TypeError(
    "The editor operation failed without a normalized browser issue.",
  );
}

function compositionEquals(
  left: ProjectCompositionConsistencyAggregate,
  right: ProjectCompositionConsistencyAggregate,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function parseRgbHex(value: string): CanvasRgbColor | null {
  if (!/^#[0-9a-fA-F]{6}$/.test(value)) {
    return null;
  }

  return {
    red: Number.parseInt(value.slice(1, 3), 16),
    green: Number.parseInt(value.slice(3, 5), 16),
    blue: Number.parseInt(value.slice(5, 7), 16),
  };
}

function parseFiniteNumber(value: unknown): number | null {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim().length > 0
        ? Number(value)
        : Number.NaN;

  return Number.isFinite(parsed) ? parsed : null;
}

function clipEndFrame(clip: TimelineClipEntity): number {
  return clip.interval.startFrame + clip.interval.durationFrames;
}

function timelineFrameAtPointer(
  projectId: string,
  event: React.PointerEvent<HTMLElement>,
  editorUiState: EditorUiState,
  compositionState: EditorCompositionState,
): number {
  const projection = compositionState.getProjectProjection(projectId);
  const view = editorUiState.getView(projectId);
  const viewport = editorUiState.getTimelineViewport(projectId);

  if (projection === null || view === null) {
    throw new Error("The active project timeline is unavailable.");
  }

  const target = event.currentTarget;
  const timelineViewport = target.closest<HTMLElement>(".timeline-viewport");
  const grid = target.closest<HTMLElement>(".timeline-grid");

  if (timelineViewport === null || grid === null) {
    throw new Error("The pointer is not inside the timeline viewport.");
  }

  const frameScale =
    viewport?.scale ??
    (48 * view.timelineZoom) /
      Number(projection.workingComposition.frameRate);
  const framePosition =
    (event.clientX -
      grid.getBoundingClientRect().left -
      180 +
      timelineViewport.scrollLeft) /
    frameScale;

  return Math.max(0, Math.round(framePosition));
}

function audioTargetForSelection(
  selection: EditorSelection | null,
  composition: ProjectCompositionConsistencyAggregate,
  selectedTrackId: string | null,
): AudioTargetBinding | null {
  if (selection === null) {
    if (selectedTrackId === null) {
      return null;
    }

    const selectedTrack = composition.tracks.find(
      (candidate) => candidate.trackId === selectedTrackId,
    );

    return selectedTrack?.kind === "audio"
      ? {
          selectedTrackId,
          target: { kind: "track", trackId: selectedTrack.trackId },
        }
      : null;
  }

  if (selection.kind === "clip") {
    const clip = composition.clips.find(
      (candidate) => candidate.clipId === selection.targetId,
    );

    if (clip?.kind === "audio") {
      return {
        selectionContext: selection,
        target: { kind: "clip", clipId: clip.clipId },
      };
    }

    if (
      clip?.kind === "video" &&
      clip.embeddedAudio?.enabled === true
    ) {
      return {
        selectionContext: selection,
        target: { kind: "clip", clipId: clip.clipId },
      };
    }

    return null;
  }

  if (selection.kind === "volume_point") {
    const clip = composition.clips.find(
      (candidate) =>
        candidate.clipId === selection.targetId &&
        candidate.kind === "audio" &&
        candidate.mix.envelopePoints.some(
          (point) => point.pointId === selection.pointId,
        ),
    );

    if (clip?.kind === "audio") {
      return {
        selectionContext: selection,
        target: { kind: "clip", clipId: clip.clipId },
      };
    }

    const track = composition.tracks.find(
      (candidate) =>
        candidate.trackId === selection.targetId &&
        candidate.kind === "audio" &&
        candidate.envelopePoints.some(
          (point) => point.pointId === selection.pointId,
        ),
    );

    if (track?.kind === "audio") {
      return {
        selectionContext: selection,
        target: { kind: "track", trackId: track.trackId },
      };
    }
  }

  return null;
}

export class BrowserRuntimeEditorCoordinator
  implements IBrowserRuntimeEditor, TimelineRuntimeBindings
{
  readonly dependencies: BrowserRuntimeEditorCoordinatorDependencies;

  private readonly openResponseByProjectId = new Map<
    string,
    ProjectOpenTransportResponse
  >();
  private readonly listeners = new Set<() => void>();
  private readonly markerGestures = new Map<string, MarkerGesture>();
  private readonly trackResizeGestures = new Map<string, TrackResizeGesture>();
  private readonly sourceInsertionGestures = new Map<
    string,
    ActiveSourceInsertionGesture
  >();
  private readonly effectDropGestures = new Map<string, EffectDropGesture>();
  private readonly usedTransitionGestureIds = new Set<string>();
  private saveAndReturnProjectId: string | null = null;
  private navigateToLibrary: (() => void) | null = null;
  private projectSaveMutation: IProjectSaveMutation | null = null;

  private snapshot: EditorRuntimeSnapshot = {
    feedback: null,
    timelineMenu: null,
    captionCreation: null,
    inspectorClipId: null,
    portableTransfer: { state: "idle" },
    sourceCollection: null,
  };

  constructor(dependencies: BrowserRuntimeEditorCoordinatorDependencies) {
    this.dependencies = dependencies;
    dependencies.editorUiState.setSelectionCompositionReader(
      (projectId) =>
        dependencies.compositionState.getProjectProjection(projectId)
          ?.workingComposition ?? null,
    );
    dependencies.audioMixController.setCompositionPreviewController(
      dependencies.compositionPreviewController,
    );
    dependencies.compositionAuthoringController.setAudioMixController(
      dependencies.audioMixController,
    );
    dependencies.compositionAuthoringController.setTransitionEditingController(
      dependencies.transitionEditingController,
    );
    dependencies.compositionAuthoringController.setCaptionFontFamilyResolver(
      (fontFamilyId) =>
        dependencies.compositionPreviewController.resolveCaptionFontFamily(
          fontFamilyId,
        ),
    );
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSnapshot = (): EditorRuntimeSnapshot => this.snapshot;

  setNavigateToLibrary(navigate: () => void): void {
    this.navigateToLibrary = navigate;
  }

  setProjectSaveMutation(mutation: IProjectSaveMutation): void {
    this.projectSaveMutation = mutation;
  }

  openCaptionCreation(projectId: string): void {
    const context = this.currentContext(projectId);
    if (context === null) {
      this.reportFeedback("Open the confirmed project before adding a caption.");
      return;
    }

    const composition = context.projection.workingComposition;
    const selectedTrack = composition.tracks.find(
      (track) =>
        track.trackId === context.view.selectedTrackId &&
        track.kind === "visual" &&
        track.visible &&
        !track.locked,
    );
    const defaultTrack =
      selectedTrack ??
      composition.tracks.find(
        (track) => track.kind === "visual" && track.visible && !track.locked,
      );
    if (defaultTrack?.kind !== "visual") {
      this.reportFeedback(
        "Add an unlocked visible visual track before adding a caption.",
      );
      return;
    }

    this.publish({
      ...this.snapshot,
      timelineMenu: null,
      captionCreation: {
        projectId,
        requestId: globalThis.crypto.randomUUID(),
        trackId: defaultTrack.trackId,
        durationFrames: Math.max(1, Math.round(Number(composition.frameRate))),
      },
      feedback: null,
    });
  }

  closeCaptionCreation(projectId: string, requestId: string): void {
    if (
      this.snapshot.captionCreation?.projectId !== projectId ||
      this.snapshot.captionCreation.requestId !== requestId
    ) {
      return;
    }

    this.publish({
      ...this.snapshot,
      captionCreation: null,
      feedback: null,
    });
  }

  createCaptionFromContextMenu(input: {
    projectId: string;
    requestId: string;
    values: {
      trackId: string;
      durationFrames: number;
      visual: CaptionVisualProperties;
    };
  }): void {
    const request = this.snapshot.captionCreation;
    if (
      request === null ||
      request.projectId !== input.projectId ||
      request.requestId !== input.requestId ||
      this.currentContext(input.projectId) === null
    ) {
      this.reportFeedback("The caption form is no longer current.");
      return;
    }

    const result = this.dependencies.captionEditingController.createCaption({
      projectId: input.projectId,
      values: input.values,
    });
    if (!result.accepted) {
      this.reportFeedback(
        result.issue?.message ?? "The caption could not be added.",
      );
      return;
    }

    this.publish({
      ...this.snapshot,
      captionCreation: null,
      feedback: null,
    });
  }

  beginEffectDropGesture(
    input: EffectDropGestureStart,
  ): EffectDropGesture | null {
    const context = this.currentContext(input.projectId);
    if (
      context === null ||
      !context.projection.workingComposition.clips.some(
        (clip) => clip.clipId === input.clipId && clip.kind !== "audio",
      )
    ) {
      return null;
    }

    const gesture: EffectDropGesture = {
      ...input,
      gestureId: globalThis.crypto.randomUUID(),
    };
    this.effectDropGestures.set(input.projectId, gesture);
    return { ...gesture };
  }

  consumeEffectDropGesture(
    input: EffectDropGesture,
  ): EffectDropGesture | null {
    const gesture = this.effectDropGestures.get(input.projectId);
    if (gesture === undefined || gesture.gestureId !== input.gestureId) {
      return null;
    }

    this.effectDropGestures.delete(input.projectId);

    const context = this.currentContext(input.projectId);
    if (
      context === null ||
      gesture.projectId !== input.projectId ||
      gesture.clipId !== input.clipId ||
      gesture.effectId !== input.effectId ||
      !context.projection.workingComposition.clips.some(
        (clip) => clip.clipId === gesture.clipId && clip.kind !== "audio",
      )
    ) {
      return null;
    }

    return { ...gesture };
  }

  cancelEffectDropGesture(input: {
    projectId: string;
    gestureId: string;
  }): void {
    if (
      this.effectDropGestures.get(input.projectId)?.gestureId ===
      input.gestureId
    ) {
      this.effectDropGestures.delete(input.projectId);
    }
  }

  handleEffectDrop(input: EffectDropGesture): EffectDropOutcome {
    const gesture = this.consumeEffectDropGesture(input);
    if (gesture === null) {
      return {
        accepted: false,
        issue: {
          code: "effect_drop_gesture_unavailable",
          message:
            "The effect drop could not be committed because its active gesture could not be verified.",
        },
      };
    }

    return this.dependencies.effectStackController.addEffectToClip({
      projectId: input.projectId,
      clipId: input.clipId,
      effectId: input.effectId,
      gesture,
    });
  }

  private publish(next: EditorRuntimeSnapshot): void {
    this.snapshot = next;
    for (const listener of this.listeners) {
      listener();
    }
  }

  private reportFeedback(message: string | null): void {
    this.publish({ ...this.snapshot, feedback: message });
  }

  private currentContext(projectId?: string): ActiveEditorContext | null {
    const activeProjectId =
      this.dependencies.compositionState.getActiveProjectId();

    if (
      activeProjectId === null ||
      (projectId !== undefined && projectId !== activeProjectId)
    ) {
      return null;
    }

    const response = this.openResponseByProjectId.get(activeProjectId);
    const projection =
      this.dependencies.compositionState.getProjectProjection(activeProjectId);
    const cursor = this.dependencies.editorUiState.getCursor(activeProjectId);
    const view = this.dependencies.editorUiState.getView(activeProjectId);

    if (
      response === undefined ||
      response.project_id !== activeProjectId ||
      projection === null ||
      projection.projectId !== activeProjectId ||
      cursor === null ||
      cursor.projectId !== activeProjectId ||
      view === null ||
      view.projectId !== activeProjectId
    ) {
      return null;
    }

    return {
      projectId: activeProjectId,
      response,
      projection,
      cursor,
      view,
    };
  }

  private requireContext(projectId?: string): ActiveEditorContext {
    const context = this.currentContext(projectId);
    if (context === null) {
      throw new TypeError(
        "The operation requires a complete confirmed active project context.",
      );
    }
    return context;
  }

  private acceptedCommandFeedback(
    result: { accepted: boolean; issue?: BrowserRuntimeIssue },
  ): void {
    if (result.accepted) {
      this.reportFeedback(null);
      return;
    }

    const issue = result.issue;
    if (issue === undefined) {
      throw new TypeError(
        "A rejected composition command must include its issue.",
      );
    }
    this.reportFeedback(issue.message);
  }

  initializeFromSavedRevision(
    requestedProjectId: string,
    response: ProjectOpenTransportResponse,
  ): Promise<boolean> {
    if (
      requestedProjectId.length === 0 ||
      response.project_id !== requestedProjectId ||
      response.revision_id.length === 0 ||
      response.name.length === 0
    ) {
      return Promise.resolve(false);
    }

    const requiredSourceIds = new Set(
      response.composition.clips.flatMap((clip) =>
        "sourceId" in clip ? [clip.sourceId] : [],
      ),
    );
    const responseSourceIds = new Set(response.source_ids);

    if (
      response.source_ids.length !== responseSourceIds.size ||
      [...requiredSourceIds].some(
        (sourceId) => !responseSourceIds.has(sourceId),
      )
    ) {
      return Promise.resolve(false);
    }

    if (
      !this.dependencies.compositionState.initializeFromProjectOpen(
        requestedProjectId,
        response,
      )
    ) {
      return Promise.resolve(false);
    }

    this.effectDropGestures.delete(requestedProjectId);
    this.dependencies.editorUiState.initializeProjectView(requestedProjectId);
    this.openResponseByProjectId.set(requestedProjectId, response);
    this.dependencies.inspectorDraftState.clearInspectorDraft({
      kind: "project",
      projectId: requestedProjectId,
    });

    this.bindSharedProjection(requestedProjectId);
    this.publish({
      ...this.snapshot,
      timelineMenu: null,
      captionCreation: null,
      inspectorClipId: null,
      feedback: null,
    });
    return Promise.resolve(true);
  }

  bindSharedProjection(projectId: string): void {
    const context = this.requireContext(projectId);
    this.dependencies.compositionAuthoringController.updateSnapTargets({
      projectId,
      marker: null,
    });
    for (const marker of context.view.markers) {
      this.dependencies.compositionAuthoringController.updateSnapTargets({
        projectId,
        marker,
      });
    }
  }

  applyAcceptedCompositionUpdate(update: {
    projectId: string;
    composition: ProjectCompositionConsistencyAggregate;
    selection?: EditorSelection;
  }): { accepted: boolean; issue?: BrowserRuntimeIssue } {
    const context = this.currentContext(update.projectId);
    if (context === null) {
      const issue: BrowserRuntimeIssue = {
        code: "composition_project_mismatch",
        message:
          "The accepted edit does not belong to the confirmed active project.",
      };
      this.reportFeedback(issue.message);
      return { accepted: false, issue };
    }

    const selection = update.selection;
    const accepted =
      this.dependencies.compositionState.applyAcceptedCompositionUpdate(
        update.projectId,
        update.composition,
        selection === undefined
          ? this.dependencies.compositionState.getSelectionContext(
              update.projectId,
            )
          : selection,
      );

    if (!accepted) {
      const issue: BrowserRuntimeIssue = {
        code: "composition_update_rejected",
        message:
          "The accepted edit no longer matches the active project composition.",
      };
      this.reportFeedback(issue.message);
      return { accepted: false, issue };
    }

    this.reportFeedback(null);
    return { accepted: true };
  }

  reconcileCompositionEdit(result: {
    projectId: string;
    accepted: boolean;
    composition?: ProjectCompositionConsistencyAggregate;
    issue?: BrowserRuntimeIssue;
  }): void {
    if (!result.accepted) {
      const issue = result.issue;
      if (issue === undefined) {
        throw new TypeError(
          "A rejected composition edit must include its issue.",
        );
      }
      this.reportFeedback(issue.message);
      return;
    }

    const composition = result.composition;
    if (composition === undefined) {
      throw new TypeError(
        "An accepted composition edit must include its complete composition.",
      );
    }

    this.applyAcceptedCompositionUpdate({
      projectId: result.projectId,
      composition,
    });
  }

  reconcileSaveSuccess(
    savedRevision: ProjectRevisionIdentityTransportResponse,
    completedSave: Extract<
      import("../../state/browserState").ProjectSaveOperationState,
      { state: "pending" }
    >,
  ): void {
    this.reconcileSavedRevision(
      savedRevision,
      completedSave.projectId,
      completedSave.submittedComposition,
    );
  }

  reconcileSavedRevision(
    savedRevision: ProjectRevisionIdentityTransportResponse,
    submittedProjectId: string,
    submittedSnapshot: ProjectCompositionConsistencyAggregate,
  ): void {
    const pending =
      this.dependencies.compositionState.getSaveOperationState(
        submittedProjectId,
      );

    if (
      savedRevision.project_id !== submittedProjectId ||
      this.dependencies.compositionState.getActiveProjectId() !==
        submittedProjectId ||
      pending?.state !== "pending" ||
      pending.projectId !== submittedProjectId ||
      !compositionEquals(
        pending.submittedComposition,
        submittedSnapshot,
      )
    ) {
      return;
    }

    const reconciled =
      this.dependencies.compositionState.reconcileSavedRevision(
        savedRevision,
        submittedSnapshot,
      );

    if (!reconciled) {
      this.reportFeedback(
        "The save completed, but newer edits remain unsaved.",
      );
      return;
    }

    this.reportFeedback(null);
    if (this.saveAndReturnProjectId === submittedProjectId) {
      this.saveAndReturnProjectId = null;
      this.dependencies.editorUiState.setUnsavedReturnDialogOpen(
        submittedProjectId,
        false,
      );
      this.navigateToLibrary?.();
    }
  }

  reconcileSaveFailure(
    submitted: {
      projectId: string;
      operationId: string;
      expectedRevisionId: string;
      submittedComposition: ProjectCompositionConsistencyAggregate;
    },
    issue: BrowserRuntimeIssue,
  ): void {
    const reconciled = this.dependencies.compositionState.reconcileSaveFailure(
      submitted,
      issue,
    );
    if (!reconciled) {
      return;
    }

    if (
      this.dependencies.compositionState.getActiveProjectId() !==
      submitted.projectId
    ) {
      return;
    }

    this.reportFeedback(this.saveFailureFeedback(issue));
    if (this.saveAndReturnProjectId === submitted.projectId) {
      this.saveAndReturnProjectId = null;
    }
  }

  settleInactiveSaveOperation(projectId: string, operationId: string): void {
    this.dependencies.compositionState.settleInactiveSaveOperation(
      projectId,
      operationId,
    );
  }

  reconcileCommittedRevision(
    savedRevision: ProjectRevisionIdentityTransportResponse,
    submittedSnapshot: ProjectCompositionConsistencyAggregate,
  ): boolean {
    const projectId = savedRevision.project_id;
    const pending =
      this.dependencies.compositionState.getSaveOperationState(projectId);

    if (
      pending?.state !== "pending" ||
      pending.projectId !== projectId ||
      !compositionEquals(pending.submittedComposition, submittedSnapshot) ||
      this.currentContext(projectId) === null
    ) {
      return false;
    }

    this.reconcileSavedRevision(savedRevision, projectId, submittedSnapshot);
    const current =
      this.dependencies.compositionState.getProjectProjection(projectId);

    return (
      current !== null &&
      current.projectId === projectId &&
      current.savedRevisionId === savedRevision.revision_id
    );
  }

  reconcilePreflightSaveSuccess(
    savedRevision: ProjectRevisionIdentityTransportResponse,
    submittedSnapshot: ProjectCompositionConsistencyAggregate,
  ): boolean {
    return this.reconcileCommittedRevision(
      savedRevision,
      submittedSnapshot,
    );
  }

  reconcilePreflightSaveFailure(
    projectId: string,
    issue: BrowserRuntimeIssue,
  ): void {
    const pending =
      this.dependencies.compositionState.getSaveOperationState(projectId);
    if (pending?.state !== "pending") {
      return;
    }
    this.reconcileSaveFailure(
      {
        projectId,
        operationId: pending.operationId,
        expectedRevisionId: pending.expectedRevisionId,
        submittedComposition: pending.submittedComposition,
      },
      issue,
    );
  }

  continueAfterPreflightSave(
    savedRevision: ProjectRevisionIdentityTransportResponse,
    settings: ProductionSettings,
  ): void {
    const context = this.currentContext(savedRevision.project_id);
    if (
      context === null ||
      context.projection.savedRevisionId !== savedRevision.revision_id
    ) {
      this.reportFeedback(
        "The saved revision no longer matches the active project.",
      );
      return;
    }

    void this.dependencies.productionPanel.submitProduction(
      {
        project_id: context.projectId,
        revision_id: savedRevision.revision_id,
        settings,
      },
      undefined,
      {
        submittedComposition: context.projection.savedComposition,
      },
    );
  }

  private saveFailureFeedback(issue: BrowserRuntimeIssue): string {
    if (
      issue.httpStatus === 409 &&
      issue.code === "revision_conflict"
    ) {
      return "The saved project changed elsewhere. Your edits are preserved; reopen the project before trying again.";
    }
    if (issue.httpStatus === 422) {
      return "The composition could not be saved. Your edits are preserved; review the composition and try again.";
    }

    const reference = issue.correlationId ?? issue.requestId;
    const message = "The project could not be saved. Your edits are preserved; try again.";
    return reference === undefined ? message : `${message} Reference: ${reference}`;
  }

  saveProject(projectId: string): void {
    const context = this.currentContext(projectId);
    if (context === null) {
      this.reportFeedback("Open the confirmed project before saving.");
      return;
    }

    const existing =
      this.dependencies.compositionState.getSaveOperationState(projectId);
    if (existing?.state === "pending") {
      return;
    }

    const pending = this.dependencies.compositionState.beginSave(
      globalThis.crypto.randomUUID(),
    );
    if (pending === null) {
      this.reportFeedback("The project could not begin a save. Try again.");
      return;
    }

    const mutation = this.projectSaveMutation;
    if (mutation === null) {
      throw new TypeError(
        "The project-save mutation must be bound before Save is available.",
      );
    }

    const request: Parameters<IProjectSaveMutation["mutate"]>[0] = {
      operationId: pending.operationId,
      projectId: pending.projectId,
      expectedRevisionId: pending.expectedRevisionId,
      composition: structuredClone(pending.submittedComposition),
    };

    this.reportFeedback(null);
    mutation.mutate(request);
    // 
  }

  async createTemplateFromCurrentRevision(
    projectId: string,
    accountId: string,
    name: string,
  ): Promise<TemplateLifecycleTransportResponse> {
    if (name.trim().length === 0) {
      throw new TypeError("Enter a template name.");
    }

    let context = this.currentContext(projectId);
    if (context === null) {
      throw new TypeError("Open the confirmed project before saving a template.");
    }

    if (
      this.dependencies.compositionState.getSaveOperationState(projectId)?.state ===
      "pending"
    ) {
      throw new TypeError("Wait for the project save to finish before saving a template.");
    }

    let revisionId = context.projection.savedRevisionId;
    const dirty = this.dependencies.compositionState.getDirtyState(projectId);
    if (dirty === null) {
      throw new TypeError("The active project is no longer available.");
    }

    if (dirty) {
      const pending = this.dependencies.compositionState.beginSave(
        globalThis.crypto.randomUUID(),
      );
      if (pending === null) {
        throw new TypeError("The project could not begin a save. Try again.");
      }

      try {
        const savedRevision = await this.dependencies.projectSaveInterface.save(
          pending.projectId,
          pending.expectedRevisionId,
          structuredClone(pending.submittedComposition),
        );
        if (
          !this.reconcileCommittedRevision(
            savedRevision,
            pending.submittedComposition,
          )
        ) {
          const issue: BrowserRuntimeIssue = {
            code: "project_save_unreconciled",
            message: "The project save could not be confirmed for template creation.",
          };
          this.reconcileSaveFailure(
            {
              projectId: pending.projectId,
              operationId: pending.operationId,
              expectedRevisionId: pending.expectedRevisionId,
              submittedComposition: pending.submittedComposition,
            },
            issue,
          );
          throw issue;
        }
        revisionId = savedRevision.revision_id;
      } catch (error: unknown) {
        if (
          this.dependencies.compositionState.getSaveOperationState(projectId)
            ?.state === "pending"
        ) {
          this.reconcileSaveFailure(
            {
              projectId: pending.projectId,
              operationId: pending.operationId,
              expectedRevisionId: pending.expectedRevisionId,
              submittedComposition: pending.submittedComposition,
            },
            isBrowserRuntimeIssue(error)
              ? error
              : {
                  code: "project_save_failed",
                  message: "The project could not be saved before template creation.",
                },
          );
        }
        throw error;
      }

      context = this.currentContext(projectId);
      if (
        context === null ||
        context.projection.savedRevisionId !== revisionId
      ) {
        throw new TypeError(
          "The saved revision no longer matches the active project.",
        );
      }
    }

    if (revisionId.length === 0) {
      throw new TypeError("The project has no confirmed saved revision.");
    }

    const created =
      await this.dependencies.templateLifecycleInterface.createTemplate({
        projectId,
        revisionId,
        name,
      });
    await this.dependencies.queryClient.invalidateQueries({
      queryKey: ["template-choices", accountId],
    });
    return created;
  }

  saveAndReturn(): void {
    const context = this.currentContext();
    if (context === null) {
      this.reportFeedback("Open the confirmed project before returning.");
      return;
    }

    const dirty = !compositionEquals(
      context.projection.workingComposition,
      context.projection.savedComposition,
    );

    if (!dirty) {
      this.navigateToLibrary?.();
      return;
    }

    this.saveAndReturnProjectId = context.projectId;
    this.dependencies.editorUiState.setUnsavedReturnDialogOpen(
      context.projectId,
      true,
    );
    this.saveProject(context.projectId);
  }

  handleBackToProjects(): void {
    const context = this.currentContext();
    if (context === null) {
      this.reportFeedback("The confirmed project context is unavailable.");
      return;
    }

    if (
      this.isCompositionDirty(
        context.projectId,
        context.projection.savedRevisionId,
      )
    ) {
      this.openUnsavedReturnDialog(context.projectId);
      return;
    }

    this.navigateToLibrary?.();
    // 
  }

  isCompositionDirty(
    projectId: string,
    savedRevisionId: string,
  ): boolean {
    const context = this.currentContext(projectId);
    if (
      context === null ||
      context.projection.savedRevisionId !== savedRevisionId
    ) {
      throw new TypeError(
        "Dirty-state comparison requires the confirmed project and saved revision.",
      );
    }

    return !compositionEquals(
      context.projection.workingComposition,
      context.projection.savedComposition,
    );
  }

  openUnsavedReturnDialog(projectId: string): void {
    this.requireContext(projectId);
    this.dependencies.editorUiState.setUnsavedReturnDialogOpen(
      projectId,
      true,
    );
  }

  stayInEditor(): void {
    const context = this.currentContext();
    if (context === null) {
      return;
    }

    this.saveAndReturnProjectId = null;
    this.dependencies.editorUiState.setUnsavedReturnDialogOpen(
      context.projectId,
      false,
    );
    this.reportFeedback(null);
    // 
  }

  clearLeavingProjectContext(projectId: string): boolean {
    if (
      this.dependencies.compositionState.getProjectProjection(projectId) === null ||
      this.dependencies.editorUiState.getView(projectId) === null
    ) {
      return false;
    }

    if (
      !this.dependencies.compositionState.clearProjectContext(projectId) ||
      !this.dependencies.editorUiState.clearProjectView(projectId)
    ) {
      return false;
    }

    this.openResponseByProjectId.delete(projectId);
    this.effectDropGestures.delete(projectId);
    this.dependencies.compositionPreviewController.cleanup(projectId);
    this.saveAndReturnProjectId = null;
    this.publish({
      ...this.snapshot,
      timelineMenu: null,
      captionCreation: null,
      inspectorClipId: null,
      feedback: null,
    });
    return true;
  }

  navigateToLibraryPage(): void {
    const navigate = this.navigateToLibrary;
    if (navigate === null) {
      throw new TypeError(
        "The library navigation target has not been bound.",
      );
    }
    navigate();
  }

  leaveWithoutSaving(): void {
    const context = this.currentContext();
    if (context === null) {
      return;
    }

    if (!this.clearLeavingProjectContext(context.projectId)) {
      return;
    }
    this.navigateToLibraryPage();
    // 
  }

  renderEditorState(): React.ReactNode {
    const context = this.currentContext();
    if (context === null) {
      return null;
    }

    const dirty = !compositionEquals(
      context.projection.workingComposition,
      context.projection.savedComposition,
    );

    return React.createElement(
      "span",
      {
        className: "editor-save-state",
        "aria-live": "polite",
        "data-save-state": dirty ? "unsaved" : "saved",
      },
      dirty ? "Unsaved changes" : "Saved",
    );
  }

  addVisualTrack(projectId: string): void {
    const result = this.dependencies.compositionAuthoringController.addTrack({
      projectId,
      type: TimelineTrackKindValue.Visual,
    });
    this.acceptedCommandFeedback(result);
    // 
  }

  addAudioTrack(projectId: string): void {
    const result = this.dependencies.compositionAuthoringController.addTrack({
      projectId,
      type: TimelineTrackKindValue.Audio,
    });
    this.acceptedCommandFeedback(result);
    // 
  }

  addTrackFromContextMenu(
    projectId: string,
    selectedTrackType: TimelineTrackKind,
  ): void {
    const result = this.dependencies.compositionAuthoringController.addTrack({
      projectId,
      type: selectedTrackType,
    });
    this.acceptedCommandFeedback(result);
    // 
  }

  requestTrackRemoval(projectId: string, trackId: string): void {
    const context = this.currentContext(projectId);
    if (context === null) {
      this.reportFeedback("The track does not belong to the active project.");
      return;
    }

    const track = context.projection.workingComposition.tracks.find(
      (candidate) => candidate.trackId === trackId,
    );
    if (track === undefined) {
      this.reportFeedback("The selected track is no longer available.");
      return;
    }

    if (context.projection.workingComposition.tracks.length <= 1) {
      this.reportFeedback("A project must retain at least one track.");
      return;
    }

    const hasClips = context.projection.workingComposition.clips.some(
      (clip) => clip.trackId === trackId,
    );
    if (hasClips) {
      this.dependencies.editorUiState.setTrackRemovalConfirmation(
        projectId,
        trackId,
      );
      return;
    }

    this.acceptedCommandFeedback(
      this.dependencies.compositionAuthoringController.removeTrack({
        projectId,
        trackId,
      }),
    );
    // 
  }

  confirmTrackRemoval(projectId: string, trackId: string): void {
    const result =
      this.dependencies.compositionAuthoringController.removeTrack({
        projectId,
        trackId,
        confirmed: true,
      });
    this.acceptedCommandFeedback(result);
    if (result.accepted) {
      this.dependencies.editorUiState.setTrackRemovalConfirmation(
        projectId,
        null,
      );
    }
    // 
  }

  cancelTrackRemoval(): void {
    const context = this.currentContext();
    if (context !== null) {
      this.dependencies.editorUiState.setTrackRemovalConfirmation(
        context.projectId,
        null,
      );
    }
    // 
  }

  submitTrackRename(
    projectId: string,
    trackId: string,
    name: string,
  ): void {
    this.acceptedCommandFeedback(
      this.dependencies.compositionAuthoringController.renameTrack({
        projectId,
        trackId,
        name,
      }),
    );
    // 
  }

  toggleTrackLock(
    projectId: string,
    trackId: string,
    locked: boolean,
  ): void {
    this.acceptedCommandFeedback(
      this.dependencies.compositionAuthoringController.setTrackLocked({
        projectId,
        trackId,
        locked,
      }),
    );
    // 
  }

  toggleTrackMute(
    projectId: string,
    trackId: string,
    muted: boolean,
  ): void {
    this.acceptedCommandFeedback(
      this.dependencies.compositionAuthoringController.setTrackMuted({
        projectId,
        trackId,
        muted,
      }),
    );
    // 
  }

  toggleVisualTrackVisibility(
    projectId: string,
    trackId: string,
    visible: boolean,
  ): void {
    this.acceptedCommandFeedback(
      this.dependencies.compositionAuthoringController.setTrackVisible({
        projectId,
        trackId,
        visible,
      }),
    );
    // 
  }

  handleTrackResizePointerDown(
    projectId: string,
    trackId: string,
    event: React.PointerEvent<HTMLElement>,
  ): void {
    const context = this.currentContext(projectId);
    if (context === null) {
      return;
    }

    const track = context.projection.workingComposition.tracks.find(
      (candidate) => candidate.trackId === trackId,
    );
    if (track === undefined) {
      return;
    }

    const startHeight =
      context.view.trackHeights[trackId] ?? 56;
    this.trackResizeGestures.set(projectId, {
      projectId,
      trackId,
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight,
    });
    // 
  }

  handleTrackResizePointerMove(
    projectId: string,
    trackId: string,
    event: React.PointerEvent<HTMLElement>,
  ): void {
    const gesture = this.trackResizeGestures.get(projectId);
    if (
      gesture === undefined ||
      gesture.trackId !== trackId ||
      gesture.pointerId !== event.pointerId ||
      this.currentContext(projectId) === null
    ) {
      return;
    }

    this.updateTrackHeightViewState(
      projectId,
      trackId,
      Math.max(56, gesture.startHeight + event.clientY - gesture.startY),
    );
  }

  handleTrackResizePointerUp(
    projectId: string,
    trackId: string,
    event: React.PointerEvent<HTMLElement>,
  ): void {
    const gesture = this.trackResizeGestures.get(projectId);
    if (
      gesture === undefined ||
      gesture.trackId !== trackId ||
      gesture.pointerId !== event.pointerId
    ) {
      return;
    }

    this.trackResizeGestures.delete(projectId);
    this.handleTrackResizePointerMove(projectId, trackId, event);
  }

  cancelTrackResize(projectId: string, trackId: string): void {
    const gesture = this.trackResizeGestures.get(projectId);
    if (gesture?.trackId === trackId) {
      this.trackResizeGestures.delete(projectId);
    }
  }

  updateTrackHeightViewState(
    projectId: string,
    trackId: string,
    height: number,
  ): void {
    const context = this.currentContext(projectId);
    if (
      context === null ||
      !context.projection.workingComposition.tracks.some(
        (track) => track.trackId === trackId,
      )
    ) {
      return;
    }

    if (!Number.isFinite(height) || height <= 0) {
      throw new RangeError("Track height must be a positive finite value.");
    }

    this.dependencies.editorUiState.setTrackHeight(
      projectId,
      trackId,
      height,
    );
  }

  selectTimelineClip(projectId: string, clipId: string): void {
    const context = this.currentContext(projectId);
    if (
      context === null ||
      !context.projection.workingComposition.clips.some(
        (clip) => clip.clipId === clipId,
      )
    ) {
      this.reportFeedback("The selected clip is no longer available.");
      return;
    }

    if (
      !this.dependencies.editorUiState.setSelectionContext(projectId, {
        kind: "clip",
        targetId: clipId,
      })
    ) {
      this.reportFeedback("The selected clip is no longer available.");
      return;
    }
    this.publish({
      ...this.snapshot,
      inspectorClipId: clipId,
      feedback: null,
    });
  }

  openClipInspector(input: {
    projectId: string;
    clipId: string;
  }): void {
    this.selectTimelineClip(input.projectId, input.clipId);
    // 
  }

  openTimelineContextMenu(
    projectId: string,
    target: TimelineContextTarget,
    event: React.MouseEvent<HTMLElement>,
  ): void {
    event.preventDefault();
    const context = this.currentContext(projectId);
    if (context === null) {
      return;
    }

    const actions = this.buildTimelineContextMenu(target);
    this.publish({
      ...this.snapshot,
      timelineMenu: {
        projectId,
        target: { ...target },
        actions,
        position: { x: event.clientX, y: event.clientY },
      },
    });
    // 
  }

  buildTimelineContextMenu(
    target: TimelineContextTarget,
  ): ReadonlyArray<string> {
    const context = this.currentContext();
    if (context === null) {
      return [];
    }

    if (target.kind === "empty_timeline") {
      return ["paste", "add_caption", "add_track"];
    }

    if (target.kind !== "clip" || target.targetId === undefined) {
      return [];
    }

    const clip = context.projection.workingComposition.clips.find(
      (candidate) => candidate.clipId === target.targetId,
    );
    if (clip === undefined) {
      return [];
    }

    const actions = ["cut", "copy", "delete", "ripple_delete", "open_inspector"];
    if (clip.kind !== "audio") {
      actions.push("add_effect");
    }
    if (clip.kind === "video" && clip.embeddedAudio?.enabled === true) {
      actions.push("detach_audio");
    }
    return actions;
  }

  renderTimelineContextMenu(
    actions: ReadonlyArray<string>,
    position: { x: number; y: number },
  ): React.ReactNode {
    const menu = this.snapshot.timelineMenu;
    if (menu === null || menu.actions.length === 0) {
      return null;
    }

    const context = this.currentContext(menu.projectId);
    if (context === null) {
      return null;
    }

    const targetClip =
      menu.target.kind === "clip" && menu.target.targetId !== undefined
        ? context.projection.workingComposition.clips.find(
            (clip) => clip.clipId === menu.target.targetId,
          )
        : undefined;
    const selectionClipIds =
      targetClip === undefined ? [] : [targetClip.clipId];

    const labels: Record<string, string> = {
      cut: "Cut at playhead",
      copy: "Copy",
      delete: "Delete",
      ripple_delete: "Ripple delete",
      open_inspector: "Open inspector",
      add_effect: "Add effect",
      detach_audio: "Detach audio",
      paste: "Paste",
      add_caption: "Add caption at playhead",
      add_track: "Add track",
    };
    const effectKinds = Object.values(VisualEffectKindValue);
    const audioTrackChoices = context.projection.workingComposition.tracks.filter(
      (track) => track.kind === "audio" && !track.locked,
    );
    const effectPaletteGestures = new Map<VisualEffectKind, string>();

    return (
      <div
        className="context-menu"
        role="menu"
        aria-label="Timeline actions"
        style={{ position: "fixed", left: position.x, top: position.y }}
      >
        {actions.map((action) => action === "add_effect" ? (
          targetClip === undefined || targetClip.kind === "audio" ? (
            <button key={action} type="button" role="menuitem" disabled>
              Add effect unavailable
            </button>
          ) : (
            <details key={action} className="context-menu-submenu">
              <summary role="menuitem">Add effect</summary>
              <div role="group" aria-label="Choose an effect">
                {effectKinds.map((effectId) => {
                  const availability = visualEffectAvailability(targetClip, effectId);
                  return (
                    <div key={effectId} className="editor-effect-choice">
                      <button
                        type="button"
                        role="menuitem"
                        draggable={availability.available}
                        disabled={!availability.available}
                        title={availability.available ? undefined : availability.explanation}
                        onDragStart={(event) => {
                          const gesture = this.beginEffectDropGesture({
                            projectId: context.projectId,
                            clipId: targetClip.clipId,
                            effectId,
                          });
                          if (gesture === null) {
                            event.preventDefault();
                            this.reportFeedback(
                              "The effect could not be dragged from this clip.",
                            );
                            return;
                          }

                          effectPaletteGestures.set(effectId, gesture.gestureId);
                          event.currentTarget.setAttribute(
                            "data-effect-dragging",
                            "true",
                          );
                          event.currentTarget
                            .closest(".context-menu")
                            ?.setAttribute("data-effect-drop-active", "true");
                          event.dataTransfer.setData(EFFECT_DROP_KIND, effectId);
                          event.dataTransfer.setData(
                            EFFECT_DROP_GESTURE_ID,
                            gesture.gestureId,
                          );
                          event.dataTransfer.effectAllowed = "copy";
                        }}
                        onDragEnd={(event) => {
                          const gestureId = effectPaletteGestures.get(effectId);
                          const button = event.currentTarget;
                          event.currentTarget
                            .closest(".context-menu")
                            ?.removeAttribute("data-effect-drop-active");
                          window.setTimeout(
                            () => button.removeAttribute("data-effect-dragging"),
                            0,
                          );
                          if (gestureId === undefined) {
                            return;
                          }

                          this.cancelEffectDropGesture({
                            projectId: context.projectId,
                            gestureId,
                          });
                          effectPaletteGestures.delete(effectId);
                        }}
                        onClick={(event) => {
                          if (
                            effectPaletteGestures.has(effectId) ||
                            event.currentTarget.dataset.effectDragging === "true"
                          ) {
                            return;
                          }

                          const result =
                            this.dependencies.effectStackController.addEffect({
                              projectId: context.projectId,
                              clipId: targetClip.clipId,
                              effectId,
                            });
                          this.reportFeedback(
                            result.accepted
                              ? null
                              : result.issue?.message ??
                                  "The effect could not be added to this clip.",
                          );
                          this.publish({ ...this.snapshot, timelineMenu: null });
                        }}
                      >
                        {effectId
                          .split("_")
                          .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
                          .join(" ")}
                      </button>
                      {availability.available ? null : (
                        <small>{availability.explanation}</small>
                      )}
                    </div>
                  );
                })}
              </div>
            </details>
          )
        ) : action === "detach_audio" ? (
          targetClip?.kind !== "video" ||
          targetClip.embeddedAudio?.enabled !== true ? (
            <button key={action} type="button" role="menuitem" disabled>
              Detach audio unavailable
            </button>
          ) : audioTrackChoices.length === 0 ? (
            <button key={action} type="button" role="menuitem" disabled>
              Add an unlocked audio track to detach audio
            </button>
          ) : (
            <details key={action} className="context-menu-submenu">
              <summary role="menuitem">Detach audio</summary>
              <div role="group" aria-label="Choose a destination audio track">
                {audioTrackChoices.map((track) => (
                  <button
                    key={track.trackId}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const result =
                        this.dependencies.audioMixController.detachAudio(
                          context.projectId,
                          targetClip.clipId,
                          track.trackId,
                        );
                      this.reportFeedback(
                        result.accepted
                          ? null
                          : result.issue?.message ??
                              "The video's embedded audio could not be detached.",
                      );
                      this.publish({ ...this.snapshot, timelineMenu: null });
                    }}
                  >
                    {track.name}
                  </button>
                ))}
              </div>
            </details>
          )
        ) : (
          <button
            key={action}
            type="button"
            role="menuitem"
            onClick={() => {
              switch (action) {
                case "cut":
                  this.acceptedCommandFeedback(
                    this.dependencies.compositionAuthoringController.cut({
                      projectId: context.projectId,
                      clipIds: selectionClipIds,
                      playheadFrame: context.cursor.playheadFrame,
                    }),
                  );
                  break;
                case "copy": {
                  const result =
                    this.dependencies.compositionAuthoringController.copy({
                      projectId: context.projectId,
                      clipIds: selectionClipIds,
                    });
                  this.reportFeedback(
                    result.copied
                      ? null
                      : result.issue?.message ??
                          "The selected clips could not be copied.",
                  );
                  break;
                }
                case "delete":
                  this.acceptedCommandFeedback(
                    this.dependencies.compositionAuthoringController.delete({
                      projectId: context.projectId,
                      clipIds: selectionClipIds,
                    }),
                  );
                  break;
                case "ripple_delete":
                  if (targetClip !== undefined) {
                    this.acceptedCommandFeedback(
                      this.dependencies.compositionAuthoringController.rippleDelete({
                        projectId: context.projectId,
                        clipId: targetClip.clipId,
                      }),
                    );
                  }
                  break;
                case "open_inspector":
                  if (targetClip !== undefined) {
                    this.openClipInspector({
                      projectId: context.projectId,
                      clipId: targetClip.clipId,
                    });
                  }
                  break;
                case "paste":
                  this.acceptedCommandFeedback(
                    this.dependencies.compositionAuthoringController.pasteAtPlayhead({
                      projectId: context.projectId,
                      playheadFrame: context.cursor.playheadFrame,
                    }),
                  );
                  break;
                case "add_track":
                  this.addTrackFromContextMenu(
                    context.projectId,
                    TimelineTrackKindValue.Visual,
                  );
                  break;
                case "add_caption":
                  this.openCaptionCreation(context.projectId);
                  break;
              }

              this.publish({ ...this.snapshot, timelineMenu: null });
            }}
          >
            {labels[action] ?? action}
          </button>
        ))}
      </div>
    );
  }

  handleTimelineKeyDown(event: KeyboardEvent): void {
    const context = this.currentContext();
    if (context === null) {
      return;
    }

    if (event.key === "Escape") {
      const sourceGesture = this.sourceInsertionGestures.get(
        context.projectId,
      );
      if (sourceGesture !== undefined) {
        this.cancelSourceInsertionGesture(
          context.projectId,
          sourceGesture.gestureId,
        );
      }
      this.dependencies.audioMixController.cancelVolumePointGesture(
        context.projectId,
      );
      this.dependencies.compositionAuthoringController.cancelGesture(
        context.projectId,
      );
      this.markerGestures.delete(context.projectId);
      this.trackResizeGestures.delete(context.projectId);
      this.publish({ ...this.snapshot, timelineMenu: null });
      event.preventDefault();
      return;
    }

    if (
      event.key === "ContextMenu" ||
      (event.shiftKey && event.key === "F10")
    ) {
      event.preventDefault();
      const selection = context.cursor.selection;
      const target: TimelineContextTarget = selection?.kind === "clip"
        ? { kind: "clip", targetId: selection.targetId }
        : { kind: "empty_timeline" };
      const actions = this.buildTimelineContextMenu(target);
      if (actions.length === 0) {
        return;
      }
      const bounds = event.target instanceof HTMLElement
        ? event.target.getBoundingClientRect()
        : null;
      this.publish({
        ...this.snapshot,
        timelineMenu: {
          projectId: context.projectId,
          target,
          actions,
          position: {
            x: bounds?.left ?? 0,
            y: bounds?.bottom ?? 0,
          },
        },
      });
      return;
    }

    if (
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key === "ArrowLeft" || event.key === "ArrowRight")
    ) {
      event.preventDefault();
      this.stepPlayheadFrame(
        context.projectId,
        event.key === "ArrowLeft" ? "previous" : "next",
      );
      return;
    }

    if (
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key === "Home" || event.key === "End")
    ) {
      event.preventDefault();
      this.applyKeyboardViewCommand(context.projectId, event.key);
      return;
    }

    let command: TimelineKeyCommand | null = null;
    const direction: -1 | 1 = event.key === "ArrowLeft" ? -1 : 1;
    if (event.ctrlKey || event.metaKey) {
      if (
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "x"
      ) {
        command = { kind: "cut_selected" };
      } else if (
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "c"
      ) {
        command = { kind: "copy_selected" };
      } else if (
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "v"
      ) {
        command = { kind: "paste_at_playhead" };
      }
    } else if (event.key === "Delete" || event.key === "Backspace") {
      command = { kind: "delete_selected" };
    } else if (
      event.altKey &&
      event.shiftKey &&
      (event.key === "ArrowLeft" || event.key === "ArrowRight")
    ) {
      command = {
        kind: "trim_selected",
        edge: "start",
        deltaFrames: direction,
      };
    } else if (
      event.shiftKey &&
      !event.altKey &&
      (event.key === "ArrowLeft" || event.key === "ArrowRight")
    ) {
      command = {
        kind: "trim_selected",
        edge: "end",
        deltaFrames: direction,
      };
    } else if (
      event.altKey &&
      !event.shiftKey &&
      (event.key === "ArrowLeft" || event.key === "ArrowRight")
    ) {
      command = { kind: "move_selected", deltaFrames: direction };
    } else if (
      !event.altKey &&
      !event.shiftKey &&
      (event.key === "ArrowUp" || event.key === "ArrowDown")
    ) {
      command = {
        kind: "select_relative",
        direction: event.key === "ArrowUp" ? "previous" : "next",
      };
    }

    if (command !== null) {
      event.preventDefault();
      const outcome = this.dependencies.compositionAuthoringController.handleTimelineKeyCommand({
        projectId: context.projectId,
        command,
        selection: context.cursor.selection,
        playheadFrame: context.cursor.playheadFrame,
      });
      this.reportFeedback(outcome.accepted ? null : outcome.issue?.message ?? "The timeline command could not be applied.");
    }
  }

  applyKeyboardViewCommand(projectId: string, command: string): void {
    const context = this.currentContext(projectId);
    if (context === null) {
      return;
    }

    const extent =
      this.dependencies.compositionAuthoringController.getCompositionExtent(
        projectId,
      );
    const frame =
      command === "Home"
        ? extent.startFrame
        : command === "End"
          ? Math.max(extent.startFrame, extent.endFrame - 1)
          : null;

    if (frame === null) {
      return;
    }

    this.dependencies.compositionPreviewController.seekToFrame(
      projectId,
      frame,
    );
    // 
  }

  seekToTimelinePosition(
    projectId: string,
    event: React.PointerEvent<HTMLElement>,
  ): void {
    const context = this.currentContext(projectId);
    if (context === null) {
      return;
    }

    const frame = timelineFrameAtPointer(
      projectId,
      event,
      this.dependencies.editorUiState,
      this.dependencies.compositionState,
    );
    this.dependencies.compositionPreviewController.seekToFrame(
      projectId,
      frame,
    );
    // Canvas and preview subscribers sample the resulting shared playhead.
    // 
  }

  handleSeekPointer(
    projectId: string,
    event: React.PointerEvent<HTMLElement>,
  ): void {
    this.seekToTimelinePosition(projectId, event);
  }

  async seek(projectId: string, playheadFrame: number): Promise<void> {
    const context = this.currentContext(projectId);
    if (
      context === null ||
      !Number.isSafeInteger(playheadFrame) ||
      playheadFrame < 0
    ) {
      return;
    }

    this.dependencies.compositionPreviewController.seekToFrame(
      projectId,
      playheadFrame,
    );
    // The mounted canvas observes this shared playhead and samples its own composition-version key.
    // 
  }

  onAddVolumePointClick(): void {
    const context = this.currentContext();
    if (context === null) {
      this.reportFeedback("Open a project before adding a volume point.");
      return;
    }

    const selection = context.cursor.selection;
    let target: { clipId?: string; trackId?: string } | null = null;

    if (selection === null && context.view.selectedTrackId !== null) {
      const selectedTrack = context.projection.workingComposition.tracks.find(
        (candidate) => candidate.trackId === context.view.selectedTrackId,
      );
      if (selectedTrack?.kind === "audio") {
        target = { trackId: selectedTrack.trackId };
      }
    } else if (selection?.kind === "clip") {
      const clip = context.projection.workingComposition.clips.find(
        (candidate) => candidate.clipId === selection.targetId,
      );
      if (clip?.kind === "audio") {
        target = { clipId: clip.clipId };
      } else if (
        clip?.kind === "video" &&
        clip.embeddedAudio?.enabled === true
      ) {
        this.reportFeedback(
          "Choose the detached audio clip to edit its volume envelope.",
        );
        return;
      }
    } else if (selection?.kind === "volume_point") {
      const isClipTarget = context.projection.workingComposition.clips.some(
        (clip) =>
          clip.kind === "audio" &&
          clip.clipId === selection.targetId &&
          clip.mix.envelopePoints.some(
            (point) => point.pointId === selection.pointId,
          ),
      );
      const isTrackTarget = context.projection.workingComposition.tracks.some(
        (track) =>
          track.kind === "audio" &&
          track.trackId === selection.targetId &&
          track.envelopePoints.some(
            (point) => point.pointId === selection.pointId,
          ),
      );

      if (isClipTarget !== isTrackTarget) {
        target = isClipTarget
          ? { clipId: selection.targetId }
          : { trackId: selection.targetId };
      }
    }

    if (target === null) {
      this.reportFeedback(
        "Select one audio clip or volume point before adding a volume point.",
      );
      return;
    }

    const result =
      this.dependencies.audioMixController.addVolumePointAtPlayhead(
        context.projectId,
        target,
        context.cursor.playheadFrame,
      );
    this.acceptedCommandFeedback(result);
    // 
  }

  onUndoClick(): void {
    const context = this.currentContext();
    if (context === null) {
      return;
    }

    const outcome =
      this.dependencies.compositionAuthoringController.undo(
        context.projectId,
      );
    this.reportFeedback(
      outcome.accepted
        ? null
        : "There is no composition edit to undo.",
    );
    // 
  }

  onRedoClick(): void {
    const context = this.currentContext();
    if (context === null) {
      return;
    }

    const outcome =
      this.dependencies.compositionAuthoringController.redo(
        context.projectId,
      );
    this.reportFeedback(
      outcome.accepted
        ? null
        : "There is no composition edit to redo.",
    );
    // 
  }

  selectTransition(projectId: string, transitionId: string): void {
    const context = this.currentContext(projectId);
    if (
      context === null ||
      !context.projection.workingComposition.transitions.some(
        (transition) => transition.transitionId === transitionId,
      )
    ) {
      this.reportFeedback("The selected transition is no longer available.");
      return;
    }

    if (
      !this.dependencies.editorUiState.setSelectionContext(projectId, {
        kind: "transition",
        targetId: transitionId,
      })
    ) {
      this.reportFeedback("The selected transition is no longer available.");
      return;
    }
    this.reportFeedback(null);
  }

  createTransitionAtPlayhead(
    projectId: string,
    kind: VisualTransitionKind,
  ): string | null {
    const result =
      this.dependencies.transitionEditingController.createTransition(
        projectId,
        kind,
      );
    if (!result.accepted || result.transition === undefined) {
      const message = result.issue?.message ?? "The transition could not be added.";
      this.reportFeedback(message);
      return message;
    }

    this.selectTransition(projectId, result.transition.transitionId);
    return null;
  }

  openTransitionContextMenu(
    projectId: string,
    transitionId: string,
    event: React.MouseEvent<HTMLElement>,
  ): void {
    event.preventDefault();
    const context = this.currentContext(projectId);
    if (
      context === null ||
      !context.projection.workingComposition.transitions.some(
        (transition) => transition.transitionId === transitionId,
      )
    ) {
      return;
    }

    this.dependencies.editorUiState.setTransitionContextMenu(
      projectId,
      transitionId,
      { x: event.clientX, y: event.clientY },
    );
    // 
  }

  evaluateTransitionCandidate(
    projectId: string,
    kind: VisualTransitionKind,
    cutFrame: number,
  ): {
    projectId: string;
    cutFrame: number;
    durationFrames: number;
    valid: boolean;
    feedback?: string;
  } {
    const context = this.currentContext(projectId);
    if (context === null) {
      return {
        projectId,
        cutFrame,
        durationFrames: 0,
        valid: false,
        feedback: "Open the project before placing a transition.",
      };
    }

    const adjoining = context.projection.workingComposition.clips.flatMap(
      (outgoing) =>
        context.projection.workingComposition.clips
          .filter(
            (incoming) =>
              outgoing.kind !== "audio" &&
              incoming.kind !== "audio" &&
              outgoing.trackId === incoming.trackId &&
              clipEndFrame(outgoing) === incoming.interval.startFrame &&
              incoming.interval.startFrame === cutFrame,
          )
          .map((incoming) => ({
            outgoingClipId: outgoing.clipId,
            incomingClipId: incoming.clipId,
            cutFrame,
          })),
    );

    if (adjoining.length !== 1) {
      const result = {
        projectId,
        cutFrame,
        durationFrames: Number(
          context.projection.workingComposition.frameRate,
        ),
        valid: false,
        feedback: "Drop the transition on a shared cut between visual clips.",
      };
      this.dependencies.editorUiState.setTransitionDropCandidate(projectId, {
        kind,
        cutFrame,
        durationFrames: result.durationFrames,
        valid: false,
        feedback: result.feedback,
      });
      return result;
    }

    return this.dependencies.transitionEditingController.evaluateCandidate(
      projectId,
      kind,
      adjoining[0],
    );
  }

  handleTransitionDrop(input: {
    projectId: string;
    kind: VisualTransitionKind;
    cutFrame: number;
    gestureId: string;
  }): {
    accepted: boolean;
    transition?: TimelineTransitionEntity;
    issue?: BrowserRuntimeIssue;
  } {
    if (
      input.gestureId.length === 0 ||
      this.usedTransitionGestureIds.has(input.gestureId)
    ) {
      return {
        accepted: false,
        issue: {
          code: "transition_gesture_consumed",
          message: "This transition gesture is no longer current.",
        },
      };
    }

    this.usedTransitionGestureIds.add(input.gestureId);
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return {
        accepted: false,
        issue: {
          code: "transition_project_unavailable",
          message: "Open the project before placing a transition.",
        },
      };
    }

    const adjoining = context.projection.workingComposition.clips.flatMap(
      (outgoing) =>
        context.projection.workingComposition.clips
          .filter(
            (incoming) =>
              outgoing.kind !== "audio" &&
              incoming.kind !== "audio" &&
              outgoing.trackId === incoming.trackId &&
              clipEndFrame(outgoing) === incoming.interval.startFrame &&
              incoming.interval.startFrame === input.cutFrame,
          )
          .map((incoming) => ({
            outgoingClipId: outgoing.clipId,
            incomingClipId: incoming.clipId,
            cutFrame: input.cutFrame,
          })),
    );

    if (adjoining.length !== 1) {
      const issue = {
        code: "transition_cut_unavailable",
        message: "Drop the transition on a shared cut between visual clips.",
      };
      this.reportFeedback(issue.message);
      return {
        accepted: false,
        issue,
      };
    }

    const result =
      this.dependencies.transitionEditingController.createTransition(
        input.projectId,
        input.kind,
        adjoining[0],
      );

    if (!result.accepted || result.transition === undefined) {
      const issue = result.issue ?? {
        code: "transition_drop_rejected",
        message: "The transition could not be placed at this cut.",
      };
      this.reportFeedback(issue.message);
      return { accepted: false, issue };
    }

    const transition =
      this.dependencies.compositionState
        .getProjectProjection(input.projectId)
        ?.workingComposition.transitions.find(
          (candidate) =>
            candidate.transitionId === result.transition?.transitionId,
        );

    if (transition === undefined) {
      throw new TypeError(
        "An accepted transition must be present in the shared composition.",
      );
    }

    this.reportFeedback(null);
    // 
    return { accepted: true, transition };
  }

  selectByKeyboard(selection: EditorSelection | null): boolean {
    const context = this.currentContext();
    if (context === null) {
      return false;
    }

    return this.dependencies.editorUiState.setSelectionContext(
      context.projectId,
      selection,
    );
  }

  updateProjectSettingsDraft(
    projectId: string,
    values:
      | { backgroundColor: string }
      | { frameRate: ProjectFrameRate },
  ): EditorInspectorDraftProjection {
    const context = this.currentContext(projectId);
    if (context === null) {
      throw new TypeError(
        "Project settings drafts require the confirmed active project.",
      );
    }

    const existing = this.dependencies.inspectorDraftState.getProjection();
    const currentDraft =
      existing.draft?.kind === "project" &&
      existing.draft.projectId === projectId
        ? existing.draft
        : undefined;

    if ("backgroundColor" in values) {
      const color = parseRgbHex(values.backgroundColor);
      if (color === null) {
        this.dependencies.inspectorDraftState.setInspectorDraft(
          {
            kind: "project",
            projectId,
            ...(currentDraft?.backgroundColor === undefined
              ? {}
              : { backgroundColor: currentDraft.backgroundColor }),
            ...(currentDraft?.frameRate === undefined
              ? {}
              : { frameRate: currentDraft.frameRate }),
          },
          {
            ...existing.fieldErrors,
            backgroundColor: "Enter a valid six-digit RGB color.",
          },
        );
        return this.dependencies.inspectorDraftState.getProjection();
      }

      this.dependencies.inspectorDraftState.setInspectorDraft(
        {
          kind: "project",
          projectId,
          backgroundColor: color,
          ...(currentDraft?.frameRate === undefined
            ? {}
            : { frameRate: currentDraft.frameRate }),
        },
      );
    } else {
      if (
        values.frameRate !== ProjectFrameRateValue.F24 &&
        values.frameRate !== ProjectFrameRateValue.F25 &&
        values.frameRate !== ProjectFrameRateValue.F30
      ) {
        throw new RangeError("Choose a supported project frame rate.");
      }

      this.dependencies.inspectorDraftState.setInspectorDraft({
        kind: "project",
        projectId,
        ...(currentDraft?.backgroundColor === undefined
          ? {}
          : { backgroundColor: currentDraft.backgroundColor }),
        frameRate: values.frameRate,
      });
    }

    return this.dependencies.inspectorDraftState.getProjection();
  }

  cancelProjectSettingsDraft(
    projectId: string,
  ): EditorInspectorDraftProjection {
    this.requireContext(projectId);
    const draft =
      this.dependencies.inspectorDraftState.getProjection().draft;
    if (
      draft?.kind === "project" &&
      draft.projectId === projectId
    ) {
      this.dependencies.inspectorDraftState.clearInspectorDraft(draft);
    }
    return this.dependencies.inspectorDraftState.getProjection();
  }

  reconcileProjectSettings(
    projectId: string,
    result: {
      accepted: boolean;
      workingComposition?: ProjectCompositionConsistencyAggregate;
      issue?: BrowserRuntimeIssue;
    },
  ): void {
    if (!result.accepted) {
      const issue = result.issue;
      if (issue === undefined) {
        throw new TypeError(
          "A rejected project-settings edit must include its issue.",
        );
      }
      this.reportFeedback(issue.message);
      return;
    }

    const workingComposition = result.workingComposition;
    if (workingComposition === undefined) {
      throw new TypeError(
        "An accepted project-settings edit must include its complete composition.",
      );
    }

    this.applyAcceptedCompositionUpdate({
      projectId,
      composition: workingComposition,
    });
    // 
  }

  updateVisualInspectorDraft(
    projectId: string,
    clipId: string,
    field: string,
    value: unknown,
  ): void {
    const context = this.currentContext(projectId);
    const clip = context?.projection.workingComposition.clips.find(
      (candidate) => candidate.clipId === clipId,
    );

    if (
      context === null ||
      clip === undefined ||
      (clip.kind !== "video" && clip.kind !== "image")
    ) {
      this.reportFeedback("Select a video or image clip before editing its properties.");
      return;
    }

    const existing = this.dependencies.inspectorDraftState.getProjection();
    const existingDraft =
      existing.draft?.kind === "visual_clip" &&
      existing.draft.projectId === projectId &&
      existing.draft.clipId === clipId
        ? existing.draft
        : undefined;
    const values = { ...(existingDraft?.values ?? {}) };
    const visual: CanvasRelativeVisualGeometry = {
      ...clip.visual,
      ...(values.visual ?? {}),
    };
    const errors = { ...existing.fieldErrors };
    const parsedNumber = parseFiniteNumber(value);

    switch (field) {
      case "xPercent":
      case "visual.xPercent":
        if (parsedNumber === null) {
          errors[field] = "Enter a finite horizontal position.";
        } else {
          visual.xPercent = parsedNumber;
          values.visual = visual;
          delete errors[field];
        }
        break;
      case "yPercent":
      case "visual.yPercent":
        if (parsedNumber === null) {
          errors[field] = "Enter a finite vertical position.";
        } else {
          visual.yPercent = parsedNumber;
          values.visual = visual;
          delete errors[field];
        }
        break;
      case "widthPercent":
      case "visual.widthPercent":
        if (parsedNumber === null) {
          errors[field] = "Enter a finite width.";
        } else {
          visual.widthPercent = parsedNumber;
          values.visual = visual;
          delete errors[field];
        }
        break;
      case "heightPercent":
      case "visual.heightPercent":
        if (parsedNumber === null) {
          errors[field] = "Enter a finite height.";
        } else {
          visual.heightPercent = parsedNumber;
          values.visual = visual;
          delete errors[field];
        }
        break;
      case "rotationDegrees":
      case "visual.rotationDegrees":
        if (parsedNumber === null) {
          errors[field] = "Enter a finite rotation.";
        } else {
          visual.rotationDegrees = parsedNumber;
          values.visual = visual;
          delete errors[field];
        }
        break;
      case "opacityPercent":
      case "visual.opacityPercent":
        if (parsedNumber === null) {
          errors[field] = "Enter a finite opacity.";
        } else {
          visual.opacityPercent = parsedNumber;
          values.visual = visual;
          delete errors[field];
        }
        break;
      case "playbackSpeed":
        if (clip.kind !== "video" || parsedNumber === null) {
          errors[field] = "Playback speed applies only to video clips.";
        } else {
          values.playbackSpeed = parsedNumber;
          delete errors[field];
        }
        break;
      case "fit":
      case "visual.fit":
        if (value !== "contain" && value !== "cover") {
          errors[field] = "Choose contain or cover.";
        } else {
          visual.fit = value;
          values.visual = visual;
          delete errors[field];
        }
        break;
      case "flipHorizontal":
      case "visual.flipHorizontal":
        if (typeof value !== "boolean") {
          errors[field] = "Horizontal flip must be a boolean.";
        } else {
          visual.flipHorizontal = value;
          values.visual = visual;
          delete errors[field];
        }
        break;
      case "flipVertical":
      case "visual.flipVertical":
        if (typeof value !== "boolean") {
          errors[field] = "Vertical flip must be a boolean.";
        } else {
          visual.flipVertical = value;
          values.visual = visual;
          delete errors[field];
        }
        break;
      default:
        errors[field] = "This visual property is not supported.";
    }

    this.dependencies.inspectorDraftState.setInspectorDraft(
      {
        kind: "visual_clip",
        projectId,
        clipId,
        values,
      },
      errors,
    );
    // 
  }

  cancelVisualInspectorDraft(projectId: string, clipId: string): void {
    this.requireContext(projectId);
    const draft =
      this.dependencies.inspectorDraftState.getProjection().draft;
    if (
      draft?.kind === "visual_clip" &&
      draft.projectId === projectId &&
      draft.clipId === clipId
    ) {
      this.dependencies.inspectorDraftState.clearInspectorDraft(draft);
    }
    // 
  }

  updateCaptionInspectorDraft(
    projectId: string,
    clipId: string,
    field: string,
    value: unknown,
  ): void {
    const context = this.currentContext(projectId);
    const clip = context?.projection.workingComposition.clips.find(
      (candidate) =>
        candidate.clipId === clipId && candidate.kind === "caption",
    );

    if (
      context === null ||
      context.cursor.selection?.kind !== "clip" ||
      context.cursor.selection.targetId !== clipId ||
      clip?.kind !== "caption"
    ) {
      this.reportFeedback("Select a caption before editing its properties.");
      return;
    }

    const projection = this.dependencies.inspectorDraftState.getProjection();
    const prior =
      projection.draft?.kind === "caption" &&
      projection.draft.projectId === projectId &&
      projection.draft.clipId === clipId
        ? projection.draft
        : undefined;
    const visual: CaptionVisualProperties = {
      ...clip.visual,
      ...(prior?.values ?? {}),
    };
    const values: Partial<CaptionVisualProperties> = {
      ...(prior?.values ?? {}),
    };
    const errors =
      prior === undefined ? {} : { ...projection.fieldErrors };
    delete errors.form;

    switch (field) {
      case "text":
        if (typeof value !== "string") {
          errors[field] = "Caption text must be literal text.";
        } else {
          visual.text = value;
          values.text = value;
          delete errors[field];
        }
        break;
      case "fontFamilyId":
        if (typeof value !== "string" || value.length === 0) {
          errors[field] = "Choose a supported local font.";
        } else {
          visual.fontFamilyId = value;
          values.fontFamilyId = value;
          delete errors[field];
        }
        break;
      case "bold":
      case "italic":
        if (typeof value !== "boolean") {
          errors[field] = "Caption style must be a boolean.";
        } else {
          visual[field] = value;
          values[field] = value;
          delete errors[field];
        }
        break;
      case "fontSizePixels":
      case "xPercent":
      case "yPercent":
      case "backgroundOpacityPercent":
      case "opacityPercent":
      case "fadeInFrames":
      case "fadeOutFrames": {
        const parsed = parseFiniteNumber(value);
        if (parsed === null) {
          errors[field] = "Enter a finite caption value.";
        } else {
          visual[field] = parsed;
          values[field] = parsed;
          delete errors[field];
        }
        break;
      }
      case "textColor":
      case "backgroundColor": {
        const color =
          typeof value === "string" ? parseRgbHex(value) : null;
        if (color === null) {
          errors[field] = "Enter a valid six-digit RGB color.";
        } else {
          visual[field] = color;
          values[field] = color;
          delete errors[field];
        }
        break;
      }
      default:
        errors[field] = "This caption property is not supported.";
    }

    this.dependencies.inspectorDraftState.setInspectorDraft(
      {
        kind: "caption",
        projectId,
        clipId,
        values,
      },
      errors,
    );
    // 
  }

  applyCaptionInspectorDraft(projectId: string, clipId: string): void {
    const context = this.currentContext(projectId);
    const selectedClip = context?.projection.workingComposition.clips.find(
      (clip) => clip.clipId === clipId && clip.kind === "caption",
    );
    const draft = this.dependencies.inspectorDraftState.getProjection().draft;

    if (
      context === null ||
      context.cursor.selection?.kind !== "clip" ||
      context.cursor.selection.targetId !== clipId ||
      selectedClip?.kind !== "caption" ||
      draft?.kind !== "caption" ||
      draft.projectId !== projectId ||
      draft.clipId !== clipId
    ) {
      this.reportFeedback("The selected caption draft is no longer available.");
      return;
    }

    const fieldErrors =
      this.dependencies.inspectorDraftState.getProjection().fieldErrors;
    if (Object.keys(fieldErrors).some((field) => field !== "form")) {
      this.reportFeedback("Correct the caption fields before applying them.");
      return;
    }

    const result = this.dependencies.captionEditingController.applyCaptionProperties({
      projectId,
      clipId,
      draft: { ...selectedClip.visual, ...draft.values },
    });
    if (!result.accepted) {
      const issue =
        result.issue ?? {
          code: "caption_apply_rejected",
          message: "The caption changes could not be applied.",
        };
      this.dependencies.inspectorDraftState.setInspectorDraft(draft, {
        ...fieldErrors,
        form: issue.message,
      });
      return;
    }

    this.reportFeedback(null);
  }

  cancelCaptionInspectorDraft(projectId: string, clipId: string): void {
    this.requireContext(projectId);
    const draft =
      this.dependencies.inspectorDraftState.getProjection().draft;
    if (
      draft?.kind === "caption" &&
      draft.projectId === projectId &&
      draft.clipId === clipId
    ) {
      this.dependencies.inspectorDraftState.clearInspectorDraft(draft);
      const cursor = this.dependencies.editorUiState.getCursor(projectId);
      if (cursor?.projectId === projectId) {
        this.dependencies.compositionPreviewController.requestSample(
          projectId,
          cursor.playheadFrame,
          this.dependencies.compositionPreviewController.getCompositionVersion(
            projectId,
          ),
        );
      }
    }
  }

  retainSrtFile(projectId: string, file: File | null): void {
    this.requireContext(projectId);
    this.dependencies.inspectorDraftState.setSrtFile(projectId, file);
    // 
  }

  updateSrtContentDraft(projectId: string, content: string): void {
    this.requireContext(projectId);
    this.dependencies.inspectorDraftState.setSrtContent(projectId, content);
    // 
  }

  async importSrt(projectId: string): Promise<void> {
    const draft =
      this.dependencies.inspectorDraftState.getSrtImportDraft(projectId);
    if (draft === null) {
      this.reportFeedback("Choose an SRT file or enter subtitle content.");
      return;
    }

    let result: Awaited<
      ReturnType<CaptionEditingController["importSrt"]>
    >;
    try {
      result = await this.dependencies.captionEditingController.importSrt({
        projectId,
        values: {
          ...(draft.file === null
            ? { content: draft.content }
            : { file: draft.file }),
        },
      });
    } catch (error: unknown) {
      this.reportFeedback(toBrowserRuntimeIssue(error).message);
      return;
    }

    if (!result.accepted) {
      const issue = result.issue;
      if (issue === undefined) {
        throw new TypeError("A rejected SRT import must include its issue.");
      }
      this.reportFeedback(issue.message);
      return;
    }

    this.reportFeedback(null);
    // 
  }

  async applyEffectDraftUpdate(input: {
    projectId: string;
    clipId: string;
    effectEntryId: string;
    parameter: string;
    rawValue: unknown;
  }): Promise<void> {
    const result =
      this.dependencies.effectStackController.updateParameterDraft({
        ...input,
        value: input.rawValue,
      });

    if (!result.accepted) {
      const issue = result.issue;
      if (issue === undefined) {
        throw new TypeError("A rejected effect draft must include its issue.");
      }
      this.reportFeedback(issue.message);
      return;
    }
    this.reportFeedback(null);
    // 
  }

  discardEffectDraft(
    projectId: string,
    clipId: string,
    effectEntryId: string,
  ): void {
    this.dependencies.effectStackController.discardEffectDraft({
      projectId,
      clipId,
      effectEntryId,
    });
  }

  handleTransitionApply(
    projectId: string,
    transitionId: string,
    draft: Partial<{
      kind: VisualTransitionKind;
      durationFrames: number;
      dipColor: CanvasRgbColor;
    }>,
  ): void {
    const result =
      this.dependencies.transitionEditingController.editTransition(
        projectId,
        transitionId,
        draft,
      );

    if (!result.accepted) {
      this.dependencies.inspectorDraftState.setInspectorDraft(
        {
          kind: "transition",
          projectId,
          transitionId,
          values: draft,
        },
        result.fieldErrors,
      );
      this.reportFeedback(
        Object.values(result.fieldErrors).join(" "),
      );
      return;
    }

    this.reportFeedback(null);
    // 
  }

  handleTransitionCancel(projectId: string, transitionId: string): void {
    const draft =
      this.dependencies.inspectorDraftState.getProjection().draft;
    if (
      draft?.kind === "transition" &&
      draft.projectId === projectId &&
      draft.transitionId === transitionId
    ) {
      this.dependencies.inspectorDraftState.clearInspectorDraft(draft);
    }
    // 
  }

  handleRemoveTransition(projectId: string, transitionId: string): void {
    const result =
      this.dependencies.transitionEditingController.removeTransition(
        projectId,
        transitionId,
      );
    this.reportFeedback(
      result.removed
        ? null
        : result.issue?.message ??
            "The transition could not be removed.",
    );
    // 
  }

  setMediaPanelVisibility(projectId: string, isOpen: boolean): void {
    const context = this.currentContext(projectId);
    if (context === null) {
      return;
    }

    this.dependencies.editorUiState.setMediaPanelVisibility(
      projectId,
      isOpen,
    );
    const sourceCollection = this.snapshot.sourceCollection;
    if (
      !isOpen &&
      sourceCollection?.projectId === projectId &&
      sourceCollection.projection.state !== "unresolved" &&
      sourceCollection.projection.state !== "unavailable" &&
      sourceCollection.projection.state !== "last_known"
    ) {
      this.publish({
        ...this.snapshot,
        sourceCollection: {
          projectId,
          projection: {
            ...sourceCollection.projection,
            state: "last_known",
          },
        },
      });
    }
    // 
  }

  setSourceCollectionProjection(
    projectId: string,
    expectedAccountId: string,
    projection: SourceMediaCollectionRuntimeProjection,
  ): boolean {
    const context = this.currentContext(projectId);
    if (
      context === null ||
      projection.accountId !== expectedAccountId
    ) {
      return false;
    }

    if (
      projection.state === "confirmed" ||
      projection.state === "refreshing"
    ) {
      this.dependencies.compositionState.setProjectSourceMetadata(
        projectId,
        projection,
      );
    }

    this.publish({
      ...this.snapshot,
      sourceCollection: { projectId, projection },
    });
    return true;
  }

  timelinePositionFromPointer(
    event: React.PointerEvent<HTMLElement>,
  ): number {
    const context = this.requireContext();
    return (
      timelineFrameAtPointer(
        context.projectId,
        event,
        this.dependencies.editorUiState,
        this.dependencies.compositionState,
      ) / Number(context.projection.workingComposition.frameRate)
    );
  }

  beginSourceInsertionGesture(
    projectId: string,
    sourceId: string,
    trackId: string,
    event: PointerEvent,
    imageDurationFrames?: number,
  ): void {
    const context = this.currentContext(projectId);
    const collection =
      this.snapshot.sourceCollection?.projectId === projectId
        ? this.snapshot.sourceCollection.projection
        : null;
    if (
      context === null ||
      context.cursor === null ||
      collection?.state !== "confirmed" ||
      !collection.sources.some((source) => source.sourceId === sourceId)
    ) {
      this.reportFeedback("Refresh the confirmed source collection before inserting media.");
      return;
    }

    const priorGesture = this.sourceInsertionGestures.get(projectId);
    if (priorGesture !== undefined) {
      this.dependencies.compositionAuthoringController.cancelSourceInsertionGesture(
        priorGesture.gestureId,
      );
    }

    const positionSeconds =
      this.timelinePositionAtClientX(projectId, event.clientX) ??
      context.cursor.playheadFrame /
        Number(context.projection.workingComposition.frameRate);
    const gestureId =
      this.dependencies.compositionAuthoringController.beginSourceInsertionGesture(
        collection,
        sourceId,
        trackId,
        positionSeconds,
        imageDurationFrames,
      );
    if (gestureId === null) {
      this.reportFeedback(
        "The source is not ready for insertion or needs a positive image duration.",
      );
      return;
    }

    this.sourceInsertionGestures.set(projectId, {
      gestureId,
      sourceId,
      pointerId: event.pointerId,
    });
    this.reportFeedback(null);
  }

  getActiveSourceInsertionGesture(
    projectId: string,
  ): ActiveSourceInsertionGesture | null {
    return this.sourceInsertionGestures.get(projectId) ?? null;
  }

  updateSourceInsertionCandidate(
    projectId: string,
    gestureId: string,
    trackId: string,
    event: PointerEvent,
  ): SourceInsertionCandidateProjection | null {
    const gesture = this.sourceInsertionGestures.get(projectId);
    if (
      gesture === undefined ||
      gesture.gestureId !== gestureId ||
      gesture.pointerId !== event.pointerId
    ) {
      return null;
    }

    const positionSeconds = this.timelinePositionAtClientX(
      projectId,
      event.clientX,
    );
    const candidate =
      this.dependencies.compositionAuthoringController.updateSourceInsertionCandidate(
        this.snapshot.sourceCollection?.projectId === projectId
          ? this.snapshot.sourceCollection.projection
          : {
              accountId: "",
              state: "unresolved",
              sources: [],
            },
        gestureId,
        trackId,
        positionSeconds ?? Number.NaN,
      );
    this.reportFeedback(candidate?.reason ?? null);
    return candidate;
  }

  commitSourceInsertionGesture(
    projectId: string,
    gestureId: string,
    sourceId: string,
    trackId: string,
    event: PointerEvent,
  ): { accepted: boolean; issue?: BrowserRuntimeIssue } {
    const gesture = this.sourceInsertionGestures.get(projectId);
    if (
      gesture === undefined ||
      gesture.gestureId !== gestureId ||
      gesture.sourceId !== sourceId ||
      gesture.pointerId !== event.pointerId
    ) {
      return {
        accepted: false,
        issue: {
          code: "source_insertion_gesture_unavailable",
          message: "The source insertion gesture is no longer current.",
        },
      };
    }

    this.sourceInsertionGestures.delete(projectId);
    const positionSeconds = this.timelinePositionAtClientX(
      projectId,
      event.clientX,
    );
    const result =
      this.dependencies.compositionAuthoringController.commitSourceInsertionGesture(
        this.snapshot.sourceCollection?.projectId === projectId
          ? this.snapshot.sourceCollection.projection
          : {
              accountId: "",
              state: "unresolved",
              sources: [],
            },
        gestureId,
        sourceId,
        trackId,
        positionSeconds ?? Number.NaN,
      );
    const issue = result.accepted
      ? undefined
      : {
          code: "source_insertion_rejected",
          message: result.reason ?? "The source could not be inserted.",
        };
    this.reportFeedback(issue?.message ?? null);
    return {
      accepted: result.accepted,
      ...(issue === undefined ? {} : { issue }),
    };
  }

  cancelSourceInsertionGesture(projectId: string, gestureId: string): void {
    const active = this.sourceInsertionGestures.get(projectId);
    if (active?.gestureId !== gestureId) {
      return;
    }

    this.sourceInsertionGestures.delete(projectId);
    this.dependencies.compositionAuthoringController.cancelSourceInsertionGesture(
      gestureId,
    );
  }

  private timelinePositionAtClientX(
    projectId: string,
    clientX: number,
  ): number | null {
    const context = this.currentContext(projectId);
    const grid = document.querySelector<HTMLElement>(".timeline-grid");
    const viewport = grid?.closest<HTMLElement>(".timeline-viewport");
    if (
      context === null ||
      grid === null ||
      viewport === null ||
      viewport === undefined
    ) {
      return null;
    }

    const frameRate = Number(context.projection.workingComposition.frameRate);
    const storedViewport =
      this.dependencies.editorUiState.getTimelineViewport(projectId);
    const scale =
      storedViewport?.scale ??
      (48 * context.view.timelineZoom) / frameRate;
    if (!Number.isFinite(scale) || scale <= 0) {
      return null;
    }

    const position =
      (clientX - grid.getBoundingClientRect().left - 180 + viewport.scrollLeft) /
      scale;
    return Math.max(0, Math.round(position)) / frameRate;
  }

  onUndoClickForTimeline(): void {
    this.onUndoClick();
  }

  onRedoClickForTimeline(): void {
    this.onRedoClick();
  }

  selectTransitionFromContext(
    projectId: string,
    transitionId: string,
  ): void {
    this.selectTransition(projectId, transitionId);
  }

  adjustTimelineZoom(projectId: string, zoomDelta: number): void {
    const context = this.currentContext(projectId);
    if (context === null || !Number.isFinite(zoomDelta) || zoomDelta <= 0) {
      return;
    }

    this.setTimelineZoom(context.view.timelineZoom * zoomDelta);
    // 
  }

  setTimelineZoom(zoomValue: number): void {
    const context = this.currentContext();
    if (
      context === null ||
      !Number.isFinite(zoomValue) ||
      zoomValue <= 0
    ) {
      return;
    }

    this.dependencies.editorUiState.setTimelineZoom(
      context.projectId,
      zoomValue,
    );
    // 
  }

  renderTimelineViewport(projectId: string, zoomValue: number): void {
    const context = this.currentContext(projectId);
    if (
      context === null ||
      !Number.isFinite(zoomValue) ||
      zoomValue <= 0
    ) {
      return;
    }

    const current =
      this.dependencies.editorUiState.getTimelineViewport(projectId);
    const scale =
      current?.scale ??
      (48 * zoomValue) /
        Number(context.projection.workingComposition.frameRate);
    const offset = current?.offset ?? 0;
    this.dependencies.editorUiState.setTimelineViewport(
      projectId,
      scale,
      offset,
    );
    // 
  }

  fitTimelineToComposition(projectId: string): void {
    const context = this.currentContext(projectId);
    if (context === null) {
      return;
    }

    const extent =
      this.dependencies.compositionAuthoringController.getCompositionExtent(
        projectId,
      );
    const availableWidth = Math.max(1, window.innerWidth - 180 - 48);
    const scale =
      availableWidth /
      Math.max(1, extent.endFrame - extent.startFrame);
    this.dependencies.editorUiState.setTimelineViewport(
      projectId,
      scale,
      0,
    );
    // 
  }

  fitTimeline(): void {
    const context = this.currentContext();
    if (context !== null) {
      this.fitTimelineToComposition(context.projectId);
    }
  }

  setFittedTimelineViewport(
    projectId: string,
    compositionExtent: { startFrame: number; endFrame: number },
  ): void {
    const context = this.currentContext(projectId);
    if (context === null) {
      return;
    }

    const width = Math.max(1, window.innerWidth - 180 - 48);
    const scale =
      width /
      Math.max(
        1,
        compositionExtent.endFrame - compositionExtent.startFrame,
      );
    this.dependencies.editorUiState.setTimelineViewport(
      projectId,
      scale,
      0,
    );
  }

  resolveSnapCandidate(
    draggedEdge: { frame: number; screenX: number },
    snapTargets: Array<{
      targetId: string;
      frame: number;
      screenX: number;
    }>,
    altKey: boolean,
  ): {
    matched: boolean;
    frame?: number;
    targetId?: string;
    guideX?: number;
  } {
    const context = this.currentContext();
    if (context === null) {
      return { matched: false };
    }

    const result =
      this.dependencies.compositionAuthoringController.resolveSnapCandidate({
        projectId: context.projectId,
        candidateFrame: draggedEdge.frame,
        candidateScreenX: draggedEdge.screenX,
        targets: snapTargets.map((target) => ({
          ...target,
          screenX: target.screenX,
        })),
        altKey,
        proximityPixels: 8,
      });

    return result.targetId === undefined
      ? { matched: false }
      : {
          matched: true,
          frame: result.frame,
          targetId: result.targetId,
          ...(result.guideScreenX === undefined
            ? {}
            : { guideX: result.guideScreenX }),
        };
    // 
  }

  addTimelineMarkerAtPlayhead(projectId: string): void {
    const context = this.currentContext(projectId);
    if (context === null) {
      return;
    }

    const marker =
      this.dependencies.editorUiState.addTimelineMarker(
        projectId,
        context.cursor.playheadFrame,
      );
    if (marker === null) {
      this.reportFeedback("The marker could not be added.");
      return;
    }

    this.dependencies.compositionAuthoringController.updateSnapTargets({
      projectId,
      marker,
    });
    this.reportFeedback(null);
    // 
  }

  deleteTimelineMarker(projectId: string, markerId: string): void {
    const context = this.currentContext(projectId);
    if (
      context === null ||
      !context.view.markers.some(
        (marker) => marker.markerId === markerId,
      )
    ) {
      return;
    }

    this.dependencies.editorUiState.removeTimelineMarker(
      projectId,
      markerId,
    );
    this.dependencies.compositionAuthoringController.updateSnapTargets({
      projectId,
      marker: null,
    });
    const view = this.dependencies.editorUiState.getView(projectId);
    if (view === null) {
      throw new TypeError("The active project view is unavailable.");
    }
    for (const marker of view.markers) {
      this.dependencies.compositionAuthoringController.updateSnapTargets({
        projectId,
        marker,
      });
    }
    // 
  }

  handleMarkerPointerEvent(
    phase: string,
    event: PointerEvent,
    projectId: string,
    markerId: string,
  ): void {
    const context = this.currentContext(projectId);
    if (context === null) {
      return;
    }

    if (phase === "down") {
      if (
        !context.view.markers.some(
          (marker) => marker.markerId === markerId,
        )
      ) {
        return;
      }

      this.markerGestures.set(projectId, {
        projectId,
        markerId,
        pointerId: event.pointerId,
      });
      return;
    }

    const gesture = this.markerGestures.get(projectId);
    if (
      gesture === undefined ||
      gesture.markerId !== markerId ||
      gesture.pointerId !== event.pointerId
    ) {
      return;
    }

    if (phase === "move") {
      return;
    }

    if (phase === "cancel") {
      this.markerGestures.delete(projectId);
      return;
    }

    if (phase !== "up") {
      throw new TypeError(`Unsupported marker gesture phase: ${phase}`);
    }

    this.markerGestures.delete(projectId);
    const frame = timelineFrameAtPointer(
      projectId,
      event as unknown as React.PointerEvent<HTMLElement>,
      this.dependencies.editorUiState,
      this.dependencies.compositionState,
    );
    this.dependencies.editorUiState.setMarkerPosition(
      projectId,
      markerId,
      frame,
    );

    const view = this.dependencies.editorUiState.getView(projectId);
    const marker = view?.markers.find(
      (candidate) => candidate.markerId === markerId,
    );
    if (marker === undefined) {
      throw new TypeError("The moved marker is not present in the project view.");
    }

    this.dependencies.compositionAuthoringController.updateSnapTargets({
      projectId,
      marker,
    });
    // 
  }

  startPlayback(projectId: string): void {
    const context = this.currentContext(projectId);
    if (context === null || context.view.transport === "playing") {
      return;
    }
    this.dependencies.compositionPreviewController.startPlayback(projectId);
    // 
  }

  pausePlayback(projectId: string): void {
    const context = this.currentContext(projectId);
    if (context === null || context.view.transport === "paused") {
      return;
    }
    this.dependencies.compositionPreviewController.pause(projectId);
    // 
  }

  stepPlayheadFrame(
    projectId: string,
    direction: "previous" | "next",
  ): void {
    const context = this.currentContext(projectId);
    if (context === null) {
      return;
    }

    const extent =
      this.dependencies.compositionAuthoringController.getCompositionExtent(
        projectId,
      );
    const minimum = extent.startFrame;
    const maximum = Math.max(minimum, extent.endFrame - 1);
    const nextFrame = Math.min(
      maximum,
      Math.max(
        minimum,
        context.cursor.playheadFrame +
          (direction === "previous" ? -1 : 1),
      ),
    );
    this.dependencies.compositionPreviewController.seekToFrame(
      projectId,
      nextFrame,
    );
    // Mounted preview subscribers sample this frame and its corresponding mix.
    // 
  }

  activateProduction(projectId: string): void {
    const context = this.currentContext(projectId);
    if (context === null) {
      return;
    }

    this.dependencies.productionPanel.bindProjectContext(
      projectId,
      context.response.name,
    );
  }

  renderProductionContext(projectId: string): void {
    this.activateProduction(projectId);
  }

  handlePortableProjectExportError(
    projectId: string,
    revisionId: string,
    error: unknown,
  ): void {
    const issue = toBrowserRuntimeIssue(error);
    const current = this.currentContext(projectId);
    this.publish({
      ...this.snapshot,
      portableTransfer: {
        state: "failed",
        projectId,
        revisionId,
      },
      feedback:
        current === null
          ? "The project export could not be completed."
          : issue.correlationId === undefined
            ? "The project export could not be completed."
            : `The project export could not be completed. Reference: ${issue.correlationId}`,
    });
    // 
  }

  async exportPortableProject(): Promise<void> {
    const context = this.currentContext();
    if (context === null) {
      this.reportFeedback("Open a confirmed project before exporting it.");
      return;
    }

    if (
      this.snapshot.portableTransfer.state === "exporting" &&
      this.snapshot.portableTransfer.projectId === context.projectId &&
      this.snapshot.portableTransfer.revisionId ===
        context.projection.savedRevisionId
    ) {
      return;
    }

    const projectId = context.projectId;
    const revisionId = context.projection.savedRevisionId;
    const request: PortableProjectExportTransportRequest = {
      revision_id: revisionId,
    };

    this.publish({
      ...this.snapshot,
      feedback: null,
      portableTransfer: {
        state: "exporting",
        projectId,
        revisionId,
      },
    });

    try {
      const result: PortableProjectExportTransportResponse =
        await this.dependencies.portableProjectPackageInterface.export(
          projectId,
          request.revision_id,
        );

      if (
        result.revision_id !== revisionId ||
        result.package_id.length === 0 ||
        result.suggested_filename.length === 0 ||
        result.mime_type !== "application/zip"
      ) {
        throw new TypeError(
          "The package export response is incomplete or mismatched.",
        );
      }

      this.publish({
        ...this.snapshot,
        portableTransfer: {
          state: "ready",
          projectId,
          revisionId,
          packageId: result.package_id,
          suggestedFilename: result.suggested_filename,
        },
      });
      // 
    } catch (error: unknown) {
      this.handlePortableProjectExportError(
        projectId,
        revisionId,
        error,
      );
    }
  }

  async downloadPackage(packageId: string): Promise<void> {
    const transfer = this.snapshot.portableTransfer;
    if (
      transfer.state !== "ready" ||
      transfer.packageId !== packageId ||
      transfer.suggestedFilename === undefined
    ) {
      this.reportFeedback(
        "A confirmed portable package is required before download.",
      );
      return;
    }

    this.publish({
      ...this.snapshot,
      portableTransfer: { ...transfer, state: "exporting" },
    });

    try {
      const response =
        await this.dependencies.portableProjectPackageInterface.packageDownload(
          packageId,
        );
      await this.dependencies.portableProjectPackageInterface.handlePackageDownloadResponse(
        response,
        transfer.suggestedFilename,
      );
      this.publish({
        ...this.snapshot,
        portableTransfer: { ...transfer, state: "ready" },
      });
      // 
    } catch (error: unknown) {
      this.handlePortableProjectExportError(
        transfer.projectId ?? "",
        transfer.revisionId ?? "",
        error,
      );
    }
  }

  reconcileRevisionIdentity(
    requestedProjectId: string,
    response: ProjectRevisionIdentityTransportResponse,
  ): void {
    const context = this.currentContext(requestedProjectId);
    if (
      context === null ||
      response.project_id !== requestedProjectId ||
      response.revision_id.length === 0
    ) {
      return;
    }

    // This read is informational; saved state changes only through save reconciliation.
    this.reportFeedback(null);
    // 
  }

  retainRevisionIdentity(
    requestedProjectId: string,
    identity: ProjectRevisionIdentityTransportResponse,
  ): boolean {
    if (
      identity.project_id !== requestedProjectId ||
      this.currentContext(requestedProjectId) === null
    ) {
      return false;
    }
    this.reconcileRevisionIdentity(requestedProjectId, identity);
    return true;
  }

  handleRevisionIdentityResponse(
    requestedProjectId: string,
    response: ProjectRevisionIdentityTransportResponse,
  ): void {
    this.reconcileRevisionIdentity(requestedProjectId, response);
    // 
  }

  handleRevisionIdentityError(
    requestedProjectId: string,
    error: unknown,
  ): void {
    if (this.currentContext(requestedProjectId) === null) {
      return;
    }
    this.reportFeedback(
      toBrowserRuntimeIssue(error).message,
    );
    // 
  }

  handleUndoAction(): void {
    this.onUndoClick();
  }

  handleRedoAction(): void {
    this.onRedoClick();
  }

  handleTransitionContextMenu(
    projectId: string,
    transitionId: string,
    event: React.MouseEvent<HTMLElement>,
  ): void {
    this.openTransitionContextMenu(projectId, transitionId, event);
  }

  handleTrackRemovalConfirmation(
    projectId: string,
    trackId: string,
  ): void {
    this.confirmTrackRemoval(projectId, trackId);
  }
}

export function createPreNavigationProjectOpenRuntime(
  dependencies: BrowserRuntimeEditorCoordinatorDependencies,
): {
  browserRuntimeEditor: BrowserRuntimeEditorCoordinator;
  compositionPreviewController: CompositionPreviewController;
} {
  const browserRuntimeEditor = new BrowserRuntimeEditorCoordinator(dependencies);
  return {
    browserRuntimeEditor,
    compositionPreviewController: dependencies.compositionPreviewController,
  };
}

const INITIAL_CAPTION_VISUAL: CaptionVisualProperties = {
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

function colorInputValue(color: CanvasRgbColor): string {
  const hex = (channel: number): string =>
    Math.max(0, Math.min(255, Math.round(channel)))
      .toString(16)
      .padStart(2, "0");
  return `#${hex(color.red)}${hex(color.green)}${hex(color.blue)}`;
}

function colorFromInput(value: string): CanvasRgbColor {
  const channels = value.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i);
  if (channels === null) {
    return { red: 255, green: 255, blue: 255 };
  }
  return {
    red: Number.parseInt(channels[1], 16),
    green: Number.parseInt(channels[2], 16),
    blue: Number.parseInt(channels[3], 16),
  };
}

function CaptionCreationForm(props: {
  request: CaptionCreationRequest;
  tracks: ReadonlyArray<{ trackId: string; name: string }>;
  feedback: string | null;
  onCreate(input: {
    projectId: string;
    requestId: string;
    values: {
      trackId: string;
      durationFrames: number;
      visual: CaptionVisualProperties;
    };
  }): void;
  onCancel(projectId: string, requestId: string): void;
}): React.ReactElement {
  const [trackId, setTrackId] = useState(props.request.trackId);
  const [durationFrames, setDurationFrames] = useState(
    props.request.durationFrames,
  );
  const [visual, setVisual] = useState<CaptionVisualProperties>(() => ({
    ...INITIAL_CAPTION_VISUAL,
    textColor: { ...INITIAL_CAPTION_VISUAL.textColor },
    backgroundColor: { ...INITIAL_CAPTION_VISUAL.backgroundColor },
  }));
  const updateVisual = <K extends keyof CaptionVisualProperties>(
    field: K,
    value: CaptionVisualProperties[K],
  ): void => {
    setVisual((current) => ({ ...current, [field]: value }));
  };
  const updateNumber = (
    field: Exclude<
      keyof CaptionVisualProperties,
      | "text"
      | "fontFamilyId"
      | "bold"
      | "italic"
      | "textColor"
      | "backgroundColor"
    >,
    value: string,
  ): void => {
    updateVisual(field, Number(value));
  };

  return (
    <section
      className="context-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="caption-creation-heading"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          props.onCreate({
            projectId: props.request.projectId,
            requestId: props.request.requestId,
            values: {
              trackId,
              durationFrames,
              visual: { ...visual },
            },
          });
        }}
      >
        <h2 id="caption-creation-heading">Add caption at playhead</h2>
        {props.feedback !== null ? (
          <p className="action-error" role="alert">
            {props.feedback}
          </p>
        ) : null}
        <label>
          Caption text
          <textarea
            autoFocus
            value={visual.text}
            onChange={(event) =>
              updateVisual("text", event.currentTarget.value)
            }
            required
          />
        </label>
        <label>
          Visual track
          <select
            value={trackId}
            onChange={(event) => setTrackId(event.currentTarget.value)}
            required
          >
            {props.tracks.map((track) => (
              <option key={track.trackId} value={track.trackId}>
                {track.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Duration (frames)
          <input
            type="number"
            min={1}
            step={1}
            value={durationFrames}
            onChange={(event) =>
              setDurationFrames(Number(event.currentTarget.value))
            }
            required
          />
        </label>
        <details>
          <summary>Caption style and placement</summary>
          <label>
            Font family
            <select
              value={visual.fontFamilyId}
              onChange={(event) =>
                updateVisual("fontFamilyId", event.currentTarget.value)
              }
              required
            >
              {CAPTION_FONT_FAMILY_OPTIONS.map((font) => (
                <option key={font.id} value={font.id}>{font.label}</option>
              ))}
            </select>
          </label>
          <label>
            Font size (pixels)
            <input
              type="number"
              min={1}
              step={1}
              value={visual.fontSizePixels}
              onChange={(event) =>
                updateNumber("fontSizePixels", event.currentTarget.value)
              }
              required
            />
          </label>
          <label>
            Horizontal position (%)
            <input
              type="number"
              value={visual.xPercent}
              onChange={(event) =>
                updateNumber("xPercent", event.currentTarget.value)
              }
              required
            />
          </label>
          <label>
            Vertical position (%)
            <input
              type="number"
              value={visual.yPercent}
              onChange={(event) =>
                updateNumber("yPercent", event.currentTarget.value)
              }
              required
            />
          </label>
          <label>
            Text color
            <input
              type="color"
              value={colorInputValue(visual.textColor)}
              onChange={(event) =>
                updateVisual(
                  "textColor",
                  colorFromInput(event.currentTarget.value),
                )
              }
            />
          </label>
          <label>
            Background color
            <input
              type="color"
              value={colorInputValue(visual.backgroundColor)}
              onChange={(event) =>
                updateVisual(
                  "backgroundColor",
                  colorFromInput(event.currentTarget.value),
                )
              }
            />
          </label>
          <label>
            Background opacity (%)
            <input
              type="number"
              value={visual.backgroundOpacityPercent}
              onChange={(event) =>
                updateNumber(
                  "backgroundOpacityPercent",
                  event.currentTarget.value,
                )
              }
              required
            />
          </label>
          <label>
            Caption opacity (%)
            <input
              type="number"
              value={visual.opacityPercent}
              onChange={(event) =>
                updateNumber("opacityPercent", event.currentTarget.value)
              }
              required
            />
          </label>
          <label>
            Fade in (frames)
            <input
              type="number"
              min={0}
              value={visual.fadeInFrames}
              onChange={(event) =>
                updateNumber("fadeInFrames", event.currentTarget.value)
              }
              required
            />
          </label>
          <label>
            Fade out (frames)
            <input
              type="number"
              min={0}
              value={visual.fadeOutFrames}
              onChange={(event) =>
                updateNumber("fadeOutFrames", event.currentTarget.value)
              }
              required
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={visual.bold}
              onChange={(event) =>
                updateVisual("bold", event.currentTarget.checked)
              }
            />
            Bold
          </label>
          <label>
            <input
              type="checkbox"
              checked={visual.italic}
              onChange={(event) =>
                updateVisual("italic", event.currentTarget.checked)
              }
            />
            Italic
          </label>
        </details>
        <button type="submit">Add caption</button>
        <button
          type="button"
          onClick={() =>
            props.onCancel(props.request.projectId, props.request.requestId)
          }
        >
          Cancel
        </button>
      </form>
    </section>
  );
}

type SpatialInspectorCandidate =
  | { kind: "visual"; geometry: CanvasRelativeVisualGeometry }
  | { kind: "caption"; properties: CaptionVisualProperties };

function spatialInspectorCandidate(
  value: unknown,
  clipId: string,
): SpatialInspectorCandidate | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }

  const gesture = value as {
    kind?: unknown;
    clipId?: unknown;
    candidate?: unknown;
  };
  if (
    gesture.kind !== "spatial" ||
    gesture.clipId !== clipId ||
    typeof gesture.candidate !== "object" ||
    gesture.candidate === null
  ) {
    return null;
  }

  const candidate = gesture.candidate as {
    kind?: unknown;
    geometry?: unknown;
    properties?: unknown;
  };
  if (
    candidate.kind === "visual" &&
    typeof candidate.geometry === "object" &&
    candidate.geometry !== null
  ) {
    return {
      kind: "visual",
      geometry: candidate.geometry as CanvasRelativeVisualGeometry,
    };
  }
  if (
    candidate.kind === "caption" &&
    typeof candidate.properties === "object" &&
    candidate.properties !== null
  ) {
    return {
      kind: "caption",
      properties: candidate.properties as CaptionVisualProperties,
    };
  }
  return null;
}

function EditorSpatialInspector(props: {
  projectId: string;
  compositionState: EditorCompositionState;
  uiState: EditorUiState;
}): React.ReactElement {
  const compositionProjection = props.compositionState.useProjectProjection(
    props.projectId,
  );
  const cursor = props.uiState.useCursor(props.projectId);
  const subscribeCandidate = useCallback(
    (listener: () => void) =>
      props.compositionState.subscribeGestureCandidate(
        props.projectId,
        listener,
      ),
    [props.compositionState, props.projectId],
  );
  const getCandidate = useCallback(
    () => props.compositionState.getGestureCandidate(props.projectId),
    [props.compositionState, props.projectId],
  );
  const gestureCandidate = useSyncExternalStore(
    subscribeCandidate,
    getCandidate,
    () => null,
  );

  const selectedClip =
    compositionProjection?.projectId === props.projectId &&
    cursor?.selection?.kind === "clip"
      ? compositionProjection.workingComposition.clips.find(
          (clip) => clip.clipId === cursor.selection?.targetId,
        )
      : undefined;

  const gesturePlacement =
    selectedClip === undefined
      ? null
      : spatialInspectorCandidate(gestureCandidate, selectedClip.clipId);
  let placement: SpatialInspectorCandidate | null = null;
  if (selectedClip?.kind === "caption") {
    placement = {
      kind: "caption",
      properties:
        gesturePlacement?.kind === "caption"
          ? gesturePlacement.properties
          : selectedClip.visual,
    };
  } else if (selectedClip?.kind === "video" || selectedClip?.kind === "image") {
    placement = {
      kind: "visual",
      geometry:
        gesturePlacement?.kind === "visual"
          ? gesturePlacement.geometry
          : selectedClip.visual,
    };
  }

  return (
    <section className="editor-spatial-inspector" aria-label="Canvas placement inspector">
      <h2>Canvas placement</h2>
      {placement === null ? (
        <p>Select a video, image, or caption in the preview to inspect its placement.</p>
      ) : (
        <>
          <dl>
            <div>
              <dt>Horizontal position</dt>
              <dd>
                {placement.kind === "caption"
                  ? placement.properties.xPercent
                  : placement.geometry.xPercent}%
              </dd>
            </div>
            <div>
              <dt>Vertical position</dt>
              <dd>
                {placement.kind === "caption"
                  ? placement.properties.yPercent
                  : placement.geometry.yPercent}%
              </dd>
            </div>
            {placement.kind === "visual" ? (
              <>
                <div>
                  <dt>Width</dt>
                  <dd>{placement.geometry.widthPercent}%</dd>
                </div>
                <div>
                  <dt>Height</dt>
                  <dd>{placement.geometry.heightPercent}%</dd>
                </div>
                <div>
                  <dt>Rotation</dt>
                  <dd>{placement.geometry.rotationDegrees}°</dd>
                </div>
              </>
            ) : (
              <div>
                <dt>Text size</dt>
                <dd>{placement.properties.fontSizePixels}px</dd>
              </div>
            )}
          </dl>
          {gesturePlacement !== null ? (
            <p role="status">Canvas placement updates while you drag or resize.</p>
          ) : null}
        </>
      )}
    </section>
  );
}

export function BrowserRuntimeEditor(
  props: BrowserRuntimeEditorProps,
): React.ReactElement {
  const navigate = useNavigate();
  const runtime = props.runtime;
  const dependencies = runtime.dependencies;
  const mutation = useProjectSaveMutation(
    dependencies.projectSaveInterface,
    runtime,
    props.projectId,
  );
  const productionPreflightSaveMutation =
    useProductionPreflightSaveMutation(
      dependencies.projectSaveInterface,
      runtime,
      props.projectId,
    );

  runtime.setProjectSaveMutation(mutation);
  runtime.setNavigateToLibrary(() => navigate(props.libraryLocation));

  const projectOpenResult =
    props.projectOpenQuery.subscribe(props.projectId);
  const [acceptedOpen, setAcceptedOpen] =
    useState<ProjectOpenTransportResponse | null>(null);
  const projection =
    dependencies.compositionState.useProjectProjection(props.projectId);
  const cursor = dependencies.editorUiState.useCursor(props.projectId);
  const view = dependencies.editorUiState.useView(props.projectId);
  const unsavedReturnDialogOpen =
    dependencies.editorUiState.useUnsavedReturnDialogOpen(props.projectId);
  const srtImportDraft =
    dependencies.inspectorDraftState.useSrtImportDraft(props.projectId);
  const [srtImportPending, setSrtImportPending] = useState(false);
  const [templateName, setTemplateName] = useState("");
  const [templateCreationPending, setTemplateCreationPending] = useState(false);
  const [templateCreationFeedback, setTemplateCreationFeedback] = useState<{
    kind: "confirmed" | "error";
    message: string;
  } | null>(null);
  const srtFileInputRef = useRef<HTMLInputElement>(null);
  const runtimeSnapshot = useSyncExternalStore(
    runtime.subscribe,
    runtime.getSnapshot,
    runtime.getSnapshot,
  );
  const sourceCollection =
    runtimeSnapshot.sourceCollection?.projectId === props.projectId &&
    runtimeSnapshot.sourceCollection.projection.accountId === props.accountId
      ? runtimeSnapshot.sourceCollection.projection
      : {
          accountId: props.accountId,
          state: "unresolved" as const,
          sources: [],
        };
  const productionSnapshot = dependencies.productionPanel.useSnapshot();
  const presentationRef = useRef<IEditorCanvasPreview | null>(null);

  useEffect(() => {
    if (!projectOpenResult.isSuccess) {
      return;
    }

    const response = projectOpenResult.data;
    let current = true;
    void props.projectOpenQuery
      .acceptOpenResponse(props.projectId, response)
      .then((accepted) => {
        if (current && accepted) {
          setAcceptedOpen(response);
        }
      });

    return () => {
      current = false;
    };
  }, [
    projectOpenResult.data,
    projectOpenResult.isSuccess,
    props.projectId,
    props.projectOpenQuery,
  ]);

  useEffect(() => {
    if (
      projection === null ||
      projection.projectId !== props.projectId
    ) {
      return;
    }

    dependencies.productionPanel.initialize(
      props.identityProjection,
      projection,
    );
    dependencies.productionPanel.bindDependencies({
      historyQuery: dependencies.productionHistoryQuery,
      statusQuery: dependencies.productionStatusQuery,
      submissionMutation: dependencies.productionSubmissionMutation,
      cancellationMutation: dependencies.productionCancellationMutation,
    });
  }, [
    dependencies,
    projection,
    props.identityProjection,
    props.projectId,
  ]);

  useEffect(() => {
    if (
      acceptedOpen !== null &&
      acceptedOpen.project_id === props.projectId &&
      projection?.projectId === props.projectId
    ) {
      runtime.bindSharedProjection(props.projectId);
      runtime.activateProduction(props.projectId);
    }
  }, [acceptedOpen, projection, props.projectId, runtime]);

  const resolvedOpenResponse =
    acceptedOpen?.project_id === props.projectId &&
    projection?.projectId === props.projectId
      ? acceptedOpen
      : null;

  const resolvedAudioTarget = useMemo(() => {
    if (
      projection === null ||
      projection.projectId !== props.projectId ||
      cursor === null ||
      view === null ||
      view.projectId !== props.projectId
    ) {
      return null;
    }

    return audioTargetForSelection(
      cursor.selection,
      projection.workingComposition,
      view.selectedTrackId,
    );
  }, [cursor, projection, props.projectId, view]);

  const onPanelToggle = useCallback(
    (projectId: string, open: boolean): void => {
      runtime.setMediaPanelVisibility(projectId, open);
    },
    [runtime],
  );

  const onSourceCollectionProjectionChange = useCallback(
    (
      projectId: string,
      sourceCollection: SourceMediaCollectionRuntimeProjection,
    ): void => {
      runtime.setSourceCollectionProjection(
        projectId,
        props.accountId,
        sourceCollection,
      );
    },
    [props.accountId, runtime],
  );

  const onSourcePointerDown = useCallback(
    (
      sourceId: string,
      trackId: string,
      event: PointerEvent,
      imageDurationFrames?: number,
    ): void => {
      runtime.beginSourceInsertionGesture(
        props.projectId,
        sourceId,
        trackId,
        event,
        imageDurationFrames,
      );
    },
    [props.projectId, runtime],
  );

  const onSourcePointerMove = useCallback(
    (
      gestureId: string,
      trackId: string,
      event: PointerEvent,
    ): SourceInsertionCandidateProjection | null =>
      runtime.updateSourceInsertionCandidate(
        props.projectId,
        gestureId,
        trackId,
        event,
      ),
    [props.projectId, runtime],
  );

  const onSourcePointerUp = useCallback(
    (
      gestureId: string,
      sourceId: string,
      trackId: string,
      event: PointerEvent,
    ): { accepted: boolean; issue?: BrowserRuntimeIssue } =>
      runtime.commitSourceInsertionGesture(
        props.projectId,
        gestureId,
        sourceId,
        trackId,
        event,
      ),
    [props.projectId, runtime],
  );

  const onSourcePointerCancel = useCallback(
    (gestureId: string): void => {
      runtime.cancelSourceInsertionGesture(props.projectId, gestureId);
    },
    [props.projectId, runtime],
  );

  const onTransitionDragOver = useCallback(
    (candidate: { kind: VisualTransitionKind; cutFrame: number }) =>
      runtime.evaluateTransitionCandidate(
        props.projectId,
        candidate.kind,
        candidate.cutFrame,
      ),
    [props.projectId, runtime],
  );

  const onTransitionDrop = useCallback(
    (drop: {
      kind: VisualTransitionKind;
      cutFrame: number;
      gestureId: string;
    }) => runtime.handleTransitionDrop({ projectId: props.projectId, ...drop }),
    [props.projectId, runtime],
  );

  const onEffectDrop = useCallback(
    (drop: EffectDropPayload): EffectDropOutcome =>
      runtime.handleEffectDrop({ projectId: props.projectId, ...drop }),
    [props.projectId, runtime],
  );

  const cancelUnsavedReturn = useCallback((): void => {
    if (view !== null) {
      dependencies.editorUiState.setUnsavedReturnDialogOpen(
        props.projectId,
        false,
      );
    }
    runtime.stayInEditor();
  }, [
    dependencies.editorUiState,
    props.projectId,
    runtime,
    view,
  ]);

  const submitSrtImport = useCallback(
    (event: React.FormEvent<HTMLFormElement>): void => {
      event.preventDefault();
      if (srtImportPending) {
        return;
      }

      setSrtImportPending(true);
      void runtime
        .importSrt(props.projectId)
        .finally(() => setSrtImportPending(false));
    },
    [props.projectId, runtime, srtImportPending],
  );

  const retainSrtFile = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>): void => {
      runtime.retainSrtFile(
        props.projectId,
        event.currentTarget.files?.[0] ?? null,
      );
    },
    [props.projectId, runtime],
  );

  const updateSrtContent = useCallback(
    (event: React.ChangeEvent<HTMLTextAreaElement>): void => {
      runtime.updateSrtContentDraft(props.projectId, event.currentTarget.value);
    },
    [props.projectId, runtime],
  );

  const transitionContextMenu =
    dependencies.editorUiState.useTransitionContextMenu(props.projectId);

  if (
    resolvedOpenResponse === null ||
    projection === null ||
    projection.projectId !== props.projectId ||
    cursor === null ||
    view === null
  ) {
    return (
      <main className="reelflow-editor" aria-label="Video editor">
        <section
          className="editor-preview-region"
          role={projectOpenResult.isError ? "alert" : "status"}
        >
          {projectOpenResult.isError
            ? projectOpenResult.error.httpStatus === 404
              ? "This project is unavailable."
              : "The project could not be opened. Try again or return to your projects."
            : "Loading project…"}
          {projectOpenResult.isError ? (
            <div className="editor-open-failure-actions">
              <button
                type="button"
                onClick={() =>
                  void props.projectOpenQuery.refetch(props.projectId)
                }
              >
                Retry project open
              </button>
              <button
                type="button"
                onClick={() => navigate(props.libraryLocation)}
              >
                Back to project library
              </button>
            </div>
          ) : null}
        </section>
      </main>
    );
  }

  const snapshotState =
    dependencies.compositionState.getSaveOperationState(props.projectId);
  const savePending = snapshotState?.state === "pending";
  const isDirty = dependencies.compositionState.getDirtyState(props.projectId);

  const submitTemplateCreation = async (
    event: React.FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (templateCreationPending || templateName.trim().length === 0) {
      return;
    }

    setTemplateCreationPending(true);
    setTemplateCreationFeedback(null);
    try {
      const result = await runtime.createTemplateFromCurrentRevision(
        props.projectId,
        props.accountId,
        templateName,
      );
      setTemplateName("");
      setTemplateCreationFeedback({
        kind: "confirmed",
        message: `Saved “${result.name}” as a reusable template.`,
      });
    } catch (error: unknown) {
      setTemplateCreationFeedback({
        kind: "error",
        message: templateCreationErrorMessage(error),
      });
    } finally {
      setTemplateCreationPending(false);
    }
  };

  return (
    <main
      className="reelflow-editor"
      aria-label={`Editor for ${resolvedOpenResponse.name}`}
      data-project-id={props.projectId}
    >
      <header className="editor-project-toolbar">
        <button
          type="button"
          className="editor-projects-button"
          aria-label="Back to projects"
          onClick={() => runtime.handleBackToProjects()}
        >
          <span aria-hidden="true">←</span> Projects
        </button>
        <h1>{resolvedOpenResponse.name}</h1>
        <button
          type="button"
          className="editor-save-button"
          disabled={isDirty !== true || savePending}
          onClick={() => runtime.saveProject(props.projectId)}
        >
          {savePending ? "Saving…" : "Save"}
        </button>
        <EditorTemplateSelection
          mode="save-as-template"
          templateName={templateName}
          pending={templateCreationPending}
          savePending={savePending === true}
          feedback={templateCreationFeedback}
          onTemplateNameChange={setTemplateName}
          onTemplateCreationSubmit={(event) => void submitTemplateCreation(event)}
        />
        <button
          type="button"
          onClick={() => void runtime.exportPortableProject()}
          disabled={
            runtimeSnapshot.portableTransfer.state === "exporting"
          }
        >
          {runtimeSnapshot.portableTransfer.state === "exporting"
            ? "Exporting…"
            : "Export portable project"}
        </button>
        {runtime.renderEditorState()}
      </header>

      <div className="editor-workspace">
        <EditorMediaLibraryPanel
          projectId={props.projectId}
          accountId={props.accountId}
          isOpen={view.mediaPanelOpen}
          mediaAssetInterface={dependencies.mediaAssetInterface}
          sourceMediaCollectionQuery={
            dependencies.sourceMediaCollectionQuery
          }
          editorCompositionState={dependencies.compositionState}
          editorUiState={dependencies.editorUiState}
          compositionAuthoringController={
            dependencies.compositionAuthoringController
          }
          onPanelToggle={onPanelToggle}
          onSourceCollectionProjectionChange={
            onSourceCollectionProjectionChange
          }
        />

        <EditorCanvasPreview
          projectId={props.projectId}
          openResponse={resolvedOpenResponse}
          compositionState={dependencies.compositionState}
          uiState={dependencies.editorUiState}
          compositionAuthoringController={
            dependencies.compositionAuthoringController
          }
          compositionPreviewController={
            dependencies.compositionPreviewController
          }
          presentationRef={presentationRef}
        />

        <aside className="editor-inspector" aria-label="Editor inspectors">
          <EditorProjectSettingsInspectorComponent
            projectId={props.projectId}
            editorCompositionState={dependencies.compositionState}
            inspectorDraftState={dependencies.inspectorDraftState}
            compositionAuthoringController={
              dependencies.compositionAuthoringController
            }
          />
          <EditorEffectInspectorComponent
            projectId={props.projectId}
            clipId={runtimeSnapshot.inspectorClipId}
            compositionState={dependencies.compositionState}
            inspectorDraftState={dependencies.inspectorDraftState}
            effectStackController={dependencies.effectStackController}
            onDiscardDraft={(projectId, clipId, effectEntryId) =>
              runtime.discardEffectDraft(projectId, clipId, effectEntryId)
            }
          />
          <EditorSpatialInspector
            projectId={props.projectId}
            compositionState={dependencies.compositionState}
            uiState={dependencies.editorUiState}
          />
          <EditorTransitionInspectorComponent
            projectId={props.projectId}
            compositionState={dependencies.compositionState}
            editorUiState={dependencies.editorUiState}
            inspectorDraftState={dependencies.inspectorDraftState}
            browserRuntimeEditor={runtime}
          />
          <BrowserRuntimeAudioBinding
            projectId={props.projectId}
            selectionContext={cursor.selection}
            audioTarget={resolvedAudioTarget}
            audioMixController={dependencies.audioMixController}
            compositionAuthoringController={
              dependencies.compositionAuthoringController
            }
            inspectorDraftState={dependencies.inspectorDraftState}
            sourceWaveformQuery={dependencies.sourceWaveformQuery}
            compositionState={dependencies.compositionState}
            uiState={dependencies.editorUiState}
          />
          <EditorCaptionInspectorComponent
            projectId={props.projectId}
            editorCompositionState={dependencies.compositionState}
            editorUiState={dependencies.editorUiState}
            inspectorDraftState={dependencies.inspectorDraftState}
            onCreate={(projectId) => runtime.openCaptionCreation(projectId)}
            onDraftChange={(projectId, clipId, field, value) =>
              runtime.updateCaptionInspectorDraft(
                projectId,
                clipId,
                field,
                value,
              )
            }
            onApply={(projectId, clipId) =>
              runtime.applyCaptionInspectorDraft(projectId, clipId)
            }
            onCancel={(projectId, clipId) =>
              runtime.cancelCaptionInspectorDraft(projectId, clipId)
            }
          />
          <section
            className="editor-caption-import"
            aria-labelledby="editor-caption-import-title"
          >
            <h2 id="editor-caption-import-title">Import captions</h2>
            <form onSubmit={submitSrtImport}>
              <label>
                SubRip file
                <input
                  ref={srtFileInputRef}
                  type="file"
                  accept=".srt,application/x-subrip,text/plain"
                  onChange={retainSrtFile}
                  disabled={srtImportPending}
                />
              </label>
              {srtImportDraft?.file !== null &&
              srtImportDraft?.file !== undefined ? (
                <div>
                  <p role="status">Selected file: {srtImportDraft.file.name}</p>
                  <button
                    type="button"
                    disabled={srtImportPending}
                    onClick={() => {
                      runtime.retainSrtFile(props.projectId, null);
                      if (srtFileInputRef.current !== null) {
                        srtFileInputRef.current.value = "";
                      }
                    }}
                  >
                    Clear selected file
                  </button>
                </div>
              ) : null}
              <label>
                Or paste SubRip content
                <textarea
                  value={srtImportDraft?.content ?? ""}
                  onChange={updateSrtContent}
                  disabled={srtImportPending}
                />
              </label>
              <button type="submit" disabled={srtImportPending}>
                {srtImportPending ? "Importing captions…" : "Import captions"}
              </button>
            </form>
          </section>
          {runtimeSnapshot.captionCreation?.projectId !== props.projectId &&
          runtimeSnapshot.feedback !== null ? (
            <p className="action-error" role="alert">
              {runtimeSnapshot.feedback}
            </p>
          ) : null}
        </aside>
      </div>

      <EditorCompositionTimeline
        projectId={props.projectId}
        compositionState={dependencies.compositionState}
        editorUiState={dependencies.editorUiState}
        compositionAuthoringController={
          dependencies.compositionAuthoringController
        }
        browserRuntimeEditor={runtime}
        sourceCollection={sourceCollection}
        onSourcePointerDown={onSourcePointerDown}
        onSourcePointerMove={onSourcePointerMove}
        onSourcePointerUp={onSourcePointerUp}
        onSourcePointerCancel={onSourcePointerCancel}
        onTransitionDragOver={onTransitionDragOver}
        onTransitionDrop={onTransitionDrop}
        onEffectDrop={onEffectDrop}
      />

      {runtimeSnapshot.captionCreation?.projectId === props.projectId ? (
        <CaptionCreationForm
          key={runtimeSnapshot.captionCreation.requestId}
          request={runtimeSnapshot.captionCreation}
          feedback={runtimeSnapshot.feedback}
          tracks={projection.workingComposition.tracks
            .filter(
              (track) =>
                track.kind === "visual" && track.visible && !track.locked,
            )
            .map((track) => ({ trackId: track.trackId, name: track.name }))}
          onCreate={(input) => runtime.createCaptionFromContextMenu(input)}
          onCancel={(projectId, requestId) =>
            runtime.closeCaptionCreation(projectId, requestId)
          }
        />
      ) : null}

      {runtimeSnapshot.timelineMenu !== null
        ? runtime.renderTimelineContextMenu(
            runtimeSnapshot.timelineMenu.actions,
            runtimeSnapshot.timelineMenu.position,
          )
        : null}

      {transitionContextMenu !== null ? (
        <div
          className="context-menu"
          role="menu"
          aria-label="Transition actions"
          style={{
            position: "fixed",
            left: transitionContextMenu.position.x,
            top: transitionContextMenu.position.y,
          }}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              runtime.selectTransition(
                props.projectId,
                transitionContextMenu.transitionId,
              );
              dependencies.editorUiState.clearTransitionContextMenu(
                props.projectId,
              );
            }}
          >
            Edit transition
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() =>
              runtime.handleRemoveTransition(
                props.projectId,
                transitionContextMenu.transitionId,
              )
            }
          >
            Remove transition
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() =>
              dependencies.editorUiState.clearTransitionContextMenu(
                props.projectId,
              )
            }
          >
            Close menu
          </button>
        </div>
      ) : null}

      <BrowserRuntimeProductionPanel
        projectId={props.projectId}
        accountId={props.accountId}
        editorView={view}
        runtimeProjection={productionSnapshot.projection}
        productionPanel={dependencies.productionPanel}
        compositionState={dependencies.compositionState}
        productionPreflightSaveMutation={productionPreflightSaveMutation}
        productionHistoryQuery={dependencies.productionHistoryQuery}
        productionStatusQuery={dependencies.productionStatusQuery}
        productionArtifactDownloadService={
          dependencies.productionArtifactDownloadService
        }
        onProductionPanelOpenChange={(projectId, open) => {
          dependencies.editorUiState.setProductionPanelVisibility(
            projectId,
            open,
          );
        }}
      />

      {unsavedReturnDialogOpen ? (
        <section
          className="context-dialog"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="unsaved-return-heading"
        >
          <h2 id="unsaved-return-heading">Unsaved changes</h2>
          <p>Your latest edits have not been saved.</p>
          <button
            type="button"
            onClick={() => runtime.saveAndReturn()}
            disabled={savePending}
          >
            Save and return
          </button>
          <button type="button" onClick={cancelUnsavedReturn}>
            Stay in editor
          </button>
          <button
            type="button"
            onClick={() => runtime.leaveWithoutSaving()}
          >
            Leave without saving
          </button>
        </section>
      ) : null}

      {runtimeSnapshot.portableTransfer.state === "ready" &&
      runtimeSnapshot.portableTransfer.packageId !== undefined ? (
        <section
          className="portable-project-dialog"
          aria-label="Portable project export"
        >
          <p>
            Package ready:{" "}
            {runtimeSnapshot.portableTransfer.suggestedFilename}
          </p>
          <button
            type="button"
            onClick={() =>
              void runtime.downloadPackage(
                runtimeSnapshot.portableTransfer.packageId!,
              )
            }
          >
            Download package
          </button>
        </section>
      ) : null}
      {/*  */}
      {/*  */}
    </main>
  );
}
