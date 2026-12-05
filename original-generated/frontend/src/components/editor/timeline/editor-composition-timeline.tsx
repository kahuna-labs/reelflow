import React, { useEffect, useRef, useState } from "react";

import type { BrowserRuntimeIssue } from "../../../contracts/httpTransport";
import type {
  EffectDropOutcome,
  EffectDropPayload,
  SourceInsertionCandidateProjection,
} from "../../../contracts/editor";
import type {
  EditorInteractionCursor,
  EditorViewRuntimeProjection,
  EditorWorkingProjectCompositionProjection,
  SourceMediaCollectionRuntimeProjection,
} from "../../../state/browserState";
import { CompositionAuthoringController } from "../../../controllers/editor/composition-authoring-controller";
import { EditorCompositionState } from "../../../state/editor/editor-composition-state";
import { EditorUiState } from "../../../state/editor/editor-ui-state";
import {
  TransitionThumbnail,
  transitionLabel,
} from "../transition-choice-visual";
import type {
  ProjectCompositionConsistencyAggregate,
  ProjectFrameRate,
  TimelineClipEntity,
  TimelineTrackEntity,
  TimelineTransitionEntity,
  VisualEffectKind,
  VisualTransitionKind,
} from "../../../types/domain";
import {
  TimelineTrackKind as TimelineTrackKindValue,
  VisualEffectKind as VisualEffectKindValue,
  VisualTransitionKind as VisualTransitionKindValue,
} from "../../../types/domain";

type TimelineContextTarget = {
  kind: string;
  targetId?: string;
  frame?: number;
};

interface TimelineRuntimeBindings {
  onAddVolumePointClick(): void;
  handleTimelineKeyDown(event: KeyboardEvent): void;
  seekToTimelinePosition(
    projectId: string,
    event: React.PointerEvent<HTMLElement>,
  ): void;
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
  getActiveSourceInsertionGesture(projectId: string): {
    gestureId: string;
    sourceId: string;
    pointerId: number;
  } | null;
}

interface EditorCompositionTimelineProps {
  projectId: string;
  compositionState: EditorCompositionState;
  editorUiState: EditorUiState;
  compositionAuthoringController: CompositionAuthoringController;
  browserRuntimeEditor: TimelineRuntimeBindings;
  sourceCollection: SourceMediaCollectionRuntimeProjection;
  onSourcePointerDown(
    sourceId: string,
    trackId: string,
    event: PointerEvent,
    imageDurationFrames?: number,
  ): void;
  onSourcePointerMove(
    gestureId: string,
    trackId: string,
    event: PointerEvent,
  ): SourceInsertionCandidateProjection | null;
  onSourcePointerUp(
    gestureId: string,
    sourceId: string,
    trackId: string,
    event: PointerEvent,
  ): TimelineCommandResult;
  onSourcePointerCancel(gestureId: string): void;
  onTransitionDragOver(input: {
    kind: VisualTransitionKind;
    cutFrame: number;
  }): { valid: boolean; feedback?: string };
  onTransitionDrop(input: {
    kind: VisualTransitionKind;
    cutFrame: number;
    gestureId: string;
  }): TimelineCommandResult;
  onEffectDrop(input: EffectDropPayload): EffectDropOutcome;
}

interface TimelineCommandResult {
  accepted: boolean;
  issue?: BrowserRuntimeIssue;
}

interface TrackResizeGesture {
  trackId: string;
  pointerId: number;
  startY: number;
  startHeight: number;
}

interface MarkerGesture {
  markerId: string;
  pointerId: number;
}

interface ClipGesturePreview {
  candidate: ProjectCompositionConsistencyAggregate;
  valid: boolean;
  snapGuideFrame?: number;
  issue?: BrowserRuntimeIssue;
}

type SourceInsertionPreview = SourceInsertionCandidateProjection;

const TRANSITION_DRAG_KIND = "application/x-reelflow-transition-kind";
const TRANSITION_DRAG_GESTURE = "application/x-reelflow-transition-gesture";
const EFFECT_DROP_KIND = "application/x-reelflow-effect-kind";
const EFFECT_DROP_GESTURE_ID = "application/x-reelflow-effect-gesture";

const TRACK_HEADER_WIDTH = 180;
const DEFAULT_TRACK_HEIGHT = 56;
const EXPANDED_TRACK_HEIGHT = 280;
const BASE_PIXELS_PER_SECOND = 48;

function clipEndFrame(clip: TimelineClipEntity): number {
  return clip.interval.startFrame + clip.interval.durationFrames;
}

function frameTimecode(frame: number, frameRate: ProjectFrameRate): string {
  const fps = Number(frameRate);
  const wholeSeconds = Math.floor(frame / fps);
  const hours = Math.floor(wholeSeconds / 3600);
  const minutes = Math.floor((wholeSeconds % 3600) / 60);
  const seconds = wholeSeconds % 60;
  const frames = frame % fps;

  return [
    String(hours).padStart(2, "0"),
    String(minutes).padStart(2, "0"),
    String(seconds).padStart(2, "0"),
    String(frames).padStart(2, "0"),
  ].join(":");
}

function timelineScale(
  projection: EditorWorkingProjectCompositionProjection,
  view: EditorViewRuntimeProjection,
  viewport: { scale: number; offset: number } | null,
): number {
  return (
    viewport?.scale ??
    (BASE_PIXELS_PER_SECOND * view.timelineZoom) /
      Number(projection.workingComposition.frameRate)
  );
}

function trackClipLabel(clip: TimelineClipEntity): string {
  return clip.kind === "caption" ? clip.visual.text : clip.sourceId;
}

function rgbColorStyle(
  composition: ProjectCompositionConsistencyAggregate,
): string {
  const color = composition.canvas.backgroundColor;
  return `rgb(${color.red}, ${color.green}, ${color.blue})`;
}

export function EditorCompositionTimeline(
  props: EditorCompositionTimelineProps,
): React.ReactElement {
  const projection = props.compositionState.useProjectProjection(
    props.projectId,
  );
  const cursor = props.editorUiState.useCursor(props.projectId);
  const view = props.editorUiState.useView(props.projectId);
  const viewport = props.editorUiState.useTimelineViewport(props.projectId);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const trackResizeGestureRef = useRef<TrackResizeGesture | null>(null);
  const trackReorderGestureRef = useRef<{
    trackId: string;
    pointerId: number;
  } | null>(null);
  const clipGestureRef = useRef<{
    clipId: string;
    pointerId: number;
  } | null>(null);
  const markerGestureRef = useRef<MarkerGesture | null>(null);
  const [trackResizePreview, setTrackResizePreview] = useState<{
    trackId: string;
    height: number;
  } | null>(null);
  const [trackReorderPreview, setTrackReorderPreview] = useState<{
    trackId: string;
    candidateTrackIds: string[];
    valid: boolean;
  } | null>(null);
  const [markerPreview, setMarkerPreview] = useState<{
    markerId: string;
    frame: number;
  } | null>(null);
  const [clipGesturePreview, setClipGesturePreview] =
    useState<ClipGesturePreview | null>(null);
  const [sourceInsertionPreview, setSourceInsertionPreview] =
    useState<SourceInsertionPreview | null>(null);
  const transitionDropCandidate =
    props.editorUiState.useTransitionDropCandidate(props.projectId);
  const [pendingTrackRemoval, setPendingTrackRemoval] = useState<string | null>(
    null,
  );
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller !== null && viewport !== null) {
      scroller.scrollLeft = viewport.offset;
    }
  }, [props.projectId, viewport?.offset]);

  useEffect(() => {
    setTrackReorderPreview(null);
  }, [props.projectId]);

  useEffect(() => {
    const sourcePointerOrigins = new Map<
      number,
      { clientX: number; clientY: number }
    >();
    const movedSourcePointerIds = new Set<number>();
    const sourceFor = (sourceId: string) =>
      props.sourceCollection.sources.find(
        (source) => source.sourceId === sourceId,
      );
    const trackRowAt = (event: PointerEvent): HTMLElement | null => {
      const hit = document.elementFromPoint(event.clientX, event.clientY);
      const row = hit?.closest<HTMLElement>(
        ".timeline-track-row[data-track-id]",
      );
      return row !== null && row !== undefined && gridRef.current?.contains(row)
        ? row
        : null;
    };
    const clearSourcePreview = (): void => {
      setSourceInsertionPreview(null);
    };
    const cancelSourceGesture = (
      gestureId: string,
      message?: string,
    ): void => {
      props.onSourcePointerCancel(gestureId);
      sourcePointerOrigins.clear();
      movedSourcePointerIds.clear();
      clearSourcePreview();
      setFeedback(message ?? null);
    };

    const handlePointerDown = (event: PointerEvent): void => {
      if (event.button !== 0 || !(event.target instanceof Element)) {
        return;
      }

      const dragHandle = event.target.closest<HTMLElement>(
        "[data-source-drag-handle]",
      );
      const sourceItem = dragHandle?.closest<HTMLElement>("[data-source-id]");
      const sourceId = sourceItem?.dataset.sourceId;
      if (
        dragHandle === null ||
        dragHandle === undefined ||
        sourceId === undefined
      ) {
        return;
      }

      if (props.sourceCollection.state !== "confirmed") {
        setFeedback("Refresh the confirmed source collection before inserting media.");
        return;
      }

      const source = sourceFor(sourceId);
      const context = props.compositionState.getProjectProjection(
        props.projectId,
      );
      if (source === undefined || context === null) {
        setFeedback("The ready source or active project is no longer available.");
        return;
      }

      const trackKind = source.kind === "audio" ? "audio" : "visual";
      const track = context.workingComposition.tracks.find(
        (candidate) => candidate.kind === trackKind && !candidate.locked,
      );
      if (track === undefined) {
        setFeedback(`Add an unlocked ${trackKind} track before inserting this source.`);
        return;
      }

      const durationValue = dragHandle.dataset.imageDurationFrames;
      const imageDurationFrames =
        durationValue === undefined || durationValue.length === 0
          ? undefined
          : Number(durationValue);
      sourcePointerOrigins.delete(event.pointerId);
      movedSourcePointerIds.delete(event.pointerId);
      props.onSourcePointerDown(
        source.sourceId,
        track.trackId,
        event,
        imageDurationFrames,
      );
      const gesture = props.browserRuntimeEditor.getActiveSourceInsertionGesture(
        props.projectId,
      );
      if (gesture?.pointerId === event.pointerId) {
        sourcePointerOrigins.set(event.pointerId, {
          clientX: event.clientX,
          clientY: event.clientY,
        });
      }
    };

    const handlePointerMove = (event: PointerEvent): void => {
      const gesture = props.browserRuntimeEditor.getActiveSourceInsertionGesture(
        props.projectId,
      );
      if (gesture === null || gesture.pointerId !== event.pointerId) {
        return;
      }

      const origin = sourcePointerOrigins.get(event.pointerId);
      if (
        origin !== undefined &&
        Math.hypot(
          event.clientX - origin.clientX,
          event.clientY - origin.clientY,
        ) >= 4
      ) {
        movedSourcePointerIds.add(event.pointerId);
      }

      if (
        props.sourceCollection.state !== "confirmed" ||
        sourceFor(gesture.sourceId) === undefined
      ) {
        cancelSourceGesture(
          gesture.gestureId,
          "Refresh the confirmed source collection before inserting media.",
        );
        return;
      }

      const targetTrackId = trackRowAt(event)?.dataset.trackId ?? "";
      const candidate = props.onSourcePointerMove(
        gesture.gestureId,
        targetTrackId,
        event,
      );
      setSourceInsertionPreview(candidate);
      setFeedback(candidate?.reason ?? null);
    };

    const handlePointerUp = (event: PointerEvent): void => {
      const gesture = props.browserRuntimeEditor.getActiveSourceInsertionGesture(
        props.projectId,
      );
      if (gesture === null || gesture.pointerId !== event.pointerId) {
        return;
      }

      const row = trackRowAt(event);
      const targetTrackId = row?.dataset.trackId;
      if (
        targetTrackId === undefined ||
        props.sourceCollection.state !== "confirmed" ||
        sourceFor(gesture.sourceId) === undefined
      ) {
        cancelSourceGesture(
          gesture.gestureId,
          targetTrackId === undefined
            ? movedSourcePointerIds.has(event.pointerId)
              ? "Drop the source onto a timeline track."
              : undefined
            : "Refresh the confirmed source collection before inserting media.",
        );
        return;
      }

      const result = props.onSourcePointerUp(
        gesture.gestureId,
        gesture.sourceId,
        targetTrackId,
        event,
      );
      sourcePointerOrigins.clear();
      movedSourcePointerIds.clear();
      clearSourcePreview();
      reportCommandResult(result);
    };

    const handlePointerCancel = (event: PointerEvent): void => {
      const gesture = props.browserRuntimeEditor.getActiveSourceInsertionGesture(
        props.projectId,
      );
      if (gesture !== null && gesture.pointerId === event.pointerId) {
        cancelSourceGesture(gesture.gestureId);
      }
    };

    const handleSourceKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") {
        return;
      }

      const gesture = props.browserRuntimeEditor.getActiveSourceInsertionGesture(
        props.projectId,
      );
      if (gesture !== null) {
        cancelSourceGesture(gesture.gestureId);
        event.preventDefault();
      }
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("pointermove", handlePointerMove, true);
    document.addEventListener("pointerup", handlePointerUp, true);
    document.addEventListener("pointercancel", handlePointerCancel, true);
    document.addEventListener("keydown", handleSourceKeyDown, true);

    return () => {
      const active =
        props.browserRuntimeEditor.getActiveSourceInsertionGesture(
          props.projectId,
        );
      if (active !== null) {
        props.onSourcePointerCancel(active.gestureId);
      }
      sourcePointerOrigins.clear();
      movedSourcePointerIds.clear();
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("pointermove", handlePointerMove, true);
      document.removeEventListener("pointerup", handlePointerUp, true);
      document.removeEventListener("pointercancel", handlePointerCancel, true);
      document.removeEventListener("keydown", handleSourceKeyDown, true);
    };
  }, [
    props.browserRuntimeEditor,
    props.compositionState,
    props.onSourcePointerCancel,
    props.onSourcePointerDown,
    props.onSourcePointerMove,
    props.onSourcePointerUp,
    props.projectId,
    props.sourceCollection,
  ]);

  if (projection === null || cursor === null || view === null) {
    return (
      <section className="editor-timeline" aria-label="Composition timeline">
        <p role="status">The active project timeline is unavailable.</p>
      </section>
    );
  }
  const activeProjection: EditorWorkingProjectCompositionProjection = projection;
  const activeCursor: EditorInteractionCursor = cursor;
  const activeView: EditorViewRuntimeProjection = view;
  const activeClipSelection =
    activeCursor.selection?.kind === "clip" ? activeCursor.selection : null;

  function reportCommandResult(result: TimelineCommandResult): void {
    if (result.accepted) {
      setFeedback(null);
      return;
    }

    if (result.issue === undefined) {
      throw new Error("A rejected timeline command must include its issue.");
    }

    setFeedback(result.issue.message);
  }

  function frameAtClientX(clientX: number): number {
    const grid = gridRef.current;
    const scroller = scrollerRef.current;
    if (grid === null || scroller === null) {
      throw new Error("The timeline viewport is not mounted.");
    }

    const scale = currentScale();
    const position =
      (clientX -
        grid.getBoundingClientRect().left -
        TRACK_HEADER_WIDTH +
        scroller.scrollLeft) /
      scale;

    return Math.max(0, Math.round(position));
  }

  function currentScale(): number {
    return timelineScale(activeProjection, activeView, viewport);
  }

  const composition = activeProjection.workingComposition;
  const trackById = new Map(
    composition.tracks.map((track) => [track.trackId, track]),
  );
  const displayedTracks = trackReorderPreview === null
    ? composition.tracks
    : trackReorderPreview.candidateTrackIds.flatMap((trackId) => {
        const track = trackById.get(trackId);
        return track === undefined ? [] : [track];
      });
  const frameRate = composition.frameRate;
  const fps = Number(frameRate);
  const scale = timelineScale(activeProjection, activeView, viewport);
  const extent = props.compositionAuthoringController.getCompositionExtent(
    props.projectId,
  );
  const timelineWidth = Math.max(
    720,
    Math.ceil(extent.endFrame * scale) + 96,
  );
  const gridWidth = TRACK_HEADER_WIDTH + timelineWidth;
  const selectedClipId =
    activeCursor.selection?.kind === "clip" ? activeCursor.selection.targetId : null;
  const selectedClip =
    selectedClipId === null
      ? undefined
      : composition.clips.find((clip) => clip.clipId === selectedClipId);
  const selectedClipIds = activeCursor.selectedClipIds;
  const rulerStepSeconds = Math.max(
    1,
    Math.ceil(64 / (scale * fps)),
  );
  const rulerStepFrames = rulerStepSeconds * fps;
  const rulerFrames: number[] = [];

  for (let frame = 0; frame <= extent.endFrame; frame += rulerStepFrames) {
    rulerFrames.push(frame);
  }

  function resizeTrackPointerDown(
    event: React.PointerEvent<HTMLDivElement>,
    trackId: string,
  ): void {
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);

    const startHeight =
      activeView.trackHeights[trackId] ?? DEFAULT_TRACK_HEIGHT;
    trackResizeGestureRef.current = {
      trackId,
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight,
    };
    setTrackResizePreview({ trackId, height: startHeight });
  }

  function resizeTrackPointerMove(
    event: React.PointerEvent<HTMLDivElement>,
  ): void {
    const gesture = trackResizeGestureRef.current;
    if (gesture === null || gesture.pointerId !== event.pointerId) {
      return;
    }

    const height = Math.min(
      EXPANDED_TRACK_HEIGHT,
      Math.max(
        DEFAULT_TRACK_HEIGHT,
        gesture.startHeight + event.clientY - gesture.startY,
      ),
    );
    setTrackResizePreview({ trackId: gesture.trackId, height });
  }

  function resizeTrackPointerUp(
    event: React.PointerEvent<HTMLDivElement>,
  ): void {
    const gesture = trackResizeGestureRef.current;
    if (gesture === null || gesture.pointerId !== event.pointerId) {
      return;
    }

    const height = Math.min(
      EXPANDED_TRACK_HEIGHT,
      Math.max(
        DEFAULT_TRACK_HEIGHT,
        gesture.startHeight + event.clientY - gesture.startY,
      ),
    );

    trackResizeGestureRef.current = null;
    setTrackResizePreview(null);
    props.editorUiState.setTrackHeight(
      props.projectId,
      gesture.trackId,
      height,
    );
  }

  function resizeTrackPointerCancel(
    event: React.PointerEvent<HTMLDivElement>,
  ): void {
    const gesture = trackResizeGestureRef.current;
    if (gesture === null || gesture.pointerId !== event.pointerId) {
      return;
    }

    trackResizeGestureRef.current = null;
    setTrackResizePreview(null);
  }

  function requestTrackRemoval(track: TimelineTrackEntity): void {
    const trackClips = composition.clips.filter(
      (clip) => clip.trackId === track.trackId,
    );

    if (composition.tracks.length <= 1) {
      setFeedback("A project must retain at least one track.");
      return;
    }

    if (trackClips.length > 0) {
      setPendingTrackRemoval(track.trackId);
      return;
    }

    const result = props.compositionAuthoringController.removeTrack({
        projectId: props.projectId,
        trackId: track.trackId,
      });
    reportCommandResult(result);
    if (
      result.accepted &&
      props.editorUiState.getView(props.projectId)?.selectedTrackId ===
        track.trackId
    ) {
      props.editorUiState.setSelectedTrack(props.projectId, null);
    }
  }

  function confirmTrackRemoval(): void {
    if (pendingTrackRemoval === null) {
      return;
    }

    const current = props.compositionState.getProjectProjection(
      props.projectId,
    );
    if (current === null) {
      setFeedback("The active project composition is unavailable.");
      return;
    }

    const track = current.workingComposition.tracks.find(
      (candidate) => candidate.trackId === pendingTrackRemoval,
    );
    if (track === undefined) {
      setFeedback("The selected track is no longer available.");
      setPendingTrackRemoval(null);
      return;
    }

    const result = props.compositionAuthoringController.removeTrack({
      projectId: props.projectId,
      trackId: pendingTrackRemoval,
      confirmed: true,
    });
    reportCommandResult(result);

    if (result.accepted) {
      setPendingTrackRemoval(null);
      if (
        props.editorUiState.getView(props.projectId)?.selectedTrackId ===
          pendingTrackRemoval
      ) {
        props.editorUiState.setSelectedTrack(props.projectId, null);
      }
    }
  }

  function addMarker(): void {
    const marker = props.editorUiState.addTimelineMarker(
      props.projectId,
      activeCursor.playheadFrame,
    );

    if (marker === null) {
      setFeedback("The project marker could not be added.");
      return;
    }

    props.compositionAuthoringController.updateSnapTargets({
      projectId: props.projectId,
      marker,
    });
    setFeedback(null);
  }

  function deleteSelectedMarker(): void {
    if (activeCursor.selection?.kind !== "marker") {
      return;
    }

    const markerId = activeCursor.selection.targetId;
    const currentView = props.editorUiState.getView(props.projectId);
    if (
      currentView === null ||
      !currentView.markers.some((marker) => marker.markerId === markerId)
    ) {
      setFeedback("The selected marker is no longer available.");
      return;
    }

    props.editorUiState.removeMarker(props.projectId, markerId);

    const remainingView = props.editorUiState.getView(props.projectId);
    if (remainingView === null) {
      throw new Error("The active project view disappeared during marker removal.");
    }

    props.compositionAuthoringController.updateSnapTargets({
      projectId: props.projectId,
      marker: null,
    });
    for (const marker of remainingView.markers) {
      props.compositionAuthoringController.updateSnapTargets({
        projectId: props.projectId,
        marker,
      });
    }

    setFeedback(null);
  }

  function markerPointerDown(
    event: React.PointerEvent<HTMLButtonElement>,
    markerId: string,
  ): void {
    event.preventDefault();
    event.stopPropagation();

    if (!activeView.markers.some((marker) => marker.markerId === markerId)) {
      setFeedback("The selected marker is no longer available.");
      return;
    }

    event.currentTarget.setPointerCapture(event.pointerId);
    markerGestureRef.current = {
      markerId,
      pointerId: event.pointerId,
    };
    setMarkerPreview({
      markerId,
      frame:
        activeView.markers.find((marker) => marker.markerId === markerId)!.frame,
    });
  }

  function markerPointerMove(
    event: React.PointerEvent<HTMLButtonElement>,
  ): void {
    const gesture = markerGestureRef.current;
    if (gesture === null || gesture.pointerId !== event.pointerId) {
      return;
    }

    setMarkerPreview({
      markerId: gesture.markerId,
      frame: frameAtClientX(event.clientX),
    });
  }

  function markerPointerUp(
    event: React.PointerEvent<HTMLButtonElement>,
  ): void {
    const gesture = markerGestureRef.current;
    if (gesture === null || gesture.pointerId !== event.pointerId) {
      return;
    }

    const frame = frameAtClientX(event.clientX);
    markerGestureRef.current = null;
    setMarkerPreview(null);

    props.editorUiState.setMarkerPosition(
      props.projectId,
      gesture.markerId,
      frame,
    );

    const currentView = props.editorUiState.getView(props.projectId);
    if (currentView === null) {
      throw new Error("The active project view disappeared during marker movement.");
    }

    const marker = currentView.markers.find(
      (candidate) => candidate.markerId === gesture.markerId,
    );
    if (marker === undefined) {
      throw new Error("The moved timeline marker is no longer present.");
    }

    props.compositionAuthoringController.updateSnapTargets({
      projectId: props.projectId,
      marker,
    });
  }

  function markerPointerCancel(
    event: React.PointerEvent<HTMLButtonElement>,
  ): void {
    const gesture = markerGestureRef.current;
    if (gesture === null || gesture.pointerId !== event.pointerId) {
      return;
    }

    markerGestureRef.current = null;
    setMarkerPreview(null);
  }

  function handleTimelineKeyDown(
    event: React.KeyboardEvent<HTMLElement>,
  ): void {
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement)
    ) {
      return;
    }

    if (event.key === "Escape") {
      if (clipGestureRef.current !== null) {
        clipGestureRef.current = null;
        setClipGesturePreview(null);
        props.compositionAuthoringController.cancelClipGesture(
          props.projectId,
        );
      }

      const sourceGesture =
        props.browserRuntimeEditor.getActiveSourceInsertionGesture(
          props.projectId,
        );
      if (sourceGesture !== null) {
        props.onSourcePointerCancel(sourceGesture.gestureId);
        setSourceInsertionPreview(null);
      }
    }

    props.browserRuntimeEditor.handleTimelineKeyDown(event.nativeEvent);
  }

  function handleClipContextMenu(
    event: React.MouseEvent<HTMLButtonElement>,
    clipId: string,
  ): void {
    event.preventDefault();
    event.stopPropagation();

    props.browserRuntimeEditor.openTimelineContextMenu(
      props.projectId,
      { kind: "clip", targetId: clipId },
      event,
    );
  }

  function handleEmptyTimelineContextMenu(
    event: React.MouseEvent<HTMLDivElement>,
  ): void {
    event.preventDefault();

    props.browserRuntimeEditor.openTimelineContextMenu(
      props.projectId,
      {
        kind: "empty_timeline",
        frame: frameAtClientX(event.clientX),
      },
      event,
    );
  }

  function handleAddTrack(kind: "visual" | "audio"): void {
    reportCommandResult(
      props.compositionAuthoringController.addTrack({
        projectId: props.projectId,
        type:
          kind === "visual"
            ? TimelineTrackKindValue.Visual
            : TimelineTrackKindValue.Audio,
      }),
    );
  }

  function handleZoom(factor: number): void {
    const nextZoom = activeView.timelineZoom * factor;
    const nextScale = scale * factor;
    const nextOffset = viewport?.offset ?? 0;

    props.editorUiState.setTimelineZoom(props.projectId, nextZoom);
    props.editorUiState.setTimelineViewport(
      props.projectId,
      nextScale,
      nextOffset,
    );
  }

  function fitTimelineToComposition(): void {
    const scroller = scrollerRef.current;
    if (scroller === null) {
      throw new Error("The timeline viewport is not mounted.");
    }

    const availableWidth = Math.max(
      1,
      scroller.clientWidth - TRACK_HEADER_WIDTH,
    );
    const fittedScale =
      availableWidth / Math.max(1, extent.endFrame);

    props.editorUiState.setTimelineViewport(
      props.projectId,
      fittedScale,
      0,
    );
  }

  function handleTimelineScroll(
    event: React.UIEvent<HTMLDivElement>,
  ): void {
    props.editorUiState.setTimelineViewport(
      props.projectId,
      scale,
      event.currentTarget.scrollLeft,
    );
  }

  function transitionKindFromTransfer(
    transfer: DataTransfer,
  ): VisualTransitionKind | null {
    const kind = transfer.getData(TRANSITION_DRAG_KIND);
    return Object.values(VisualTransitionKindValue).includes(
      kind as VisualTransitionKind,
    )
      ? (kind as VisualTransitionKind)
      : null;
  }

  function effectKindFromTransfer(
    transfer: DataTransfer,
  ): VisualEffectKind | null {
    const effectId = transfer.getData(EFFECT_DROP_KIND);
    return Object.values(VisualEffectKindValue).includes(
      effectId as VisualEffectKind,
    )
      ? (effectId as VisualEffectKind)
      : null;
  }

  function beginTransitionDrag(
    event: React.DragEvent<HTMLButtonElement>,
    kind: VisualTransitionKind,
  ): void {
    event.dataTransfer.setData(TRANSITION_DRAG_KIND, kind);
    event.dataTransfer.setData(
      TRANSITION_DRAG_GESTURE,
      globalThis.crypto.randomUUID(),
    );
    event.dataTransfer.effectAllowed = "copy";
  }

  function handleTransitionDragOver(
    event: React.DragEvent<HTMLDivElement>,
  ): void {
    const kind = transitionKindFromTransfer(event.dataTransfer);
    if (kind === null) {
      return;
    }

    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    const candidate = props.onTransitionDragOver({
      kind,
      cutFrame: frameAtClientX(event.clientX),
    });
    setFeedback(candidate.feedback ?? null);
  }

  function handleTransitionDrop(
    event: React.DragEvent<HTMLDivElement>,
  ): void {
    const kind = transitionKindFromTransfer(event.dataTransfer);
    const gestureId = event.dataTransfer.getData(TRANSITION_DRAG_GESTURE);
    if (kind === null || gestureId.length === 0) {
      return;
    }

    event.preventDefault();
    const result = props.onTransitionDrop({
      kind,
      cutFrame: frameAtClientX(event.clientX),
      gestureId,
    });
    props.editorUiState.setTransitionDropCandidate(props.projectId);
    reportCommandResult(result);
  }

  function handleTransitionDragLeave(
    event: React.DragEvent<HTMLDivElement>,
  ): void {
    const relatedTarget = event.relatedTarget;
    if (
      !(relatedTarget instanceof Node) ||
      !event.currentTarget.contains(relatedTarget)
    ) {
      props.editorUiState.setTransitionDropCandidate(props.projectId);
      setFeedback(null);
    }
  }

  const selectedGroupId =
    selectedClip?.groupId === undefined ? null : selectedClip.groupId;
  const selectedGroupClipIds =
    selectedGroupId === null
      ? []
      : composition.clips
          .filter((clip) => clip.groupId === selectedGroupId)
          .map((clip) => clip.clipId);

  return (
    <section
      className="editor-timeline"
      aria-label="Composition timeline"
      onKeyDown={handleTimelineKeyDown}
      tabIndex={0}
    >
      <div className="timeline-toolbar" role="toolbar" aria-label="Timeline tools">
        <button
          type="button"
          onClick={() => props.compositionAuthoringController.undo(props.projectId)}
          disabled={!props.compositionAuthoringController.canUndo(props.projectId)}
          title="Undo the last composition edit"
        >
          Undo
        </button>
        <button
          type="button"
          onClick={() => props.compositionAuthoringController.redo(props.projectId)}
          disabled={!props.compositionAuthoringController.canRedo(props.projectId)}
          title="Redo the last undone composition edit"
        >
          Redo
        </button>
        <button
          type="button"
          onClick={() =>
            reportCommandResult(
              props.compositionAuthoringController.cut({
                projectId: props.projectId,
                clipIds: selectedClipIds,
                playheadFrame: activeCursor.playheadFrame,
              }),
            )
          }
          disabled={selectedClipIds.length === 0}
        >
          Cut
        </button>
        <button
          type="button"
          onClick={() => {
            const result = props.compositionAuthoringController.copy({
              projectId: props.projectId,
              clipIds: selectedClipIds,
            });
            if (result.copied) {
              setFeedback(null);
            } else {
              if (result.issue === undefined) {
                throw new Error("A rejected copy command must include its issue.");
              }
              setFeedback(result.issue.message);
            }
          }}
          disabled={selectedClipIds.length === 0}
        >
          Copy
        </button>
        <button
          type="button"
          onClick={() =>
            reportCommandResult(
              props.compositionAuthoringController.pasteAtPlayhead({
                projectId: props.projectId,
                  playheadFrame: activeCursor.playheadFrame,
              }),
            )
          }
        >
          Paste
        </button>
        <button
          type="button"
          onClick={() =>
            reportCommandResult(
              props.compositionAuthoringController.delete({
                projectId: props.projectId,
                clipIds: selectedClipIds,
              }),
            )
          }
          disabled={selectedClipIds.length === 0}
        >
          Delete
        </button>
        <button
          type="button"
          onClick={() => {
            if (selectedClipId === null) {
              return;
            }

            reportCommandResult(
              props.compositionAuthoringController.rippleDelete({
                projectId: props.projectId,
                clipId: selectedClipId,
              }),
            );
          }}
          disabled={selectedClipId === null}
        >
          Ripple delete
        </button>
        <button
          type="button"
          onClick={() =>
            reportCommandResult(
              props.compositionAuthoringController.ungroup({
                projectId: props.projectId,
                selectedClipIds: selectedGroupClipIds,
              }),
            )
          }
          disabled={selectedGroupClipIds.length === 0}
        >
          Ungroup
        </button>
        <button
          type="button"
          disabled={selectedClipIds.length < 2}
          title="Control-click or Command-click clips to select multiple clips."
          onClick={() =>
            reportCommandResult(
              props.compositionAuthoringController.group({
                projectId: props.projectId,
                selectedClipIds,
              }),
            )
          }
        >
          Group
        </button>
        <button type="button" onClick={props.browserRuntimeEditor.onAddVolumePointClick}>
          Add volume point
        </button>
        <details className="timeline-transition-tools">
          <summary>Transitions</summary>
          <div role="group" aria-label="Transition types">
            {Object.values(VisualTransitionKindValue).map((kind) => (
              <button
                key={kind}
                type="button"
                draggable
                title={transitionLabel(kind)}
                onDragStart={(event) => beginTransitionDrag(event, kind)}
                onDragEnd={() =>
                  props.editorUiState.setTransitionDropCandidate(
                    props.projectId,
                  )
                }
                className="transition-choice"
              >
                <TransitionThumbnail kind={kind} />
                <span>{transitionLabel(kind)}</span>
              </button>
            ))}
          </div>
        </details>
        <button type="button" onClick={() => handleAddTrack("visual")}>
          Add visual track
        </button>
        <button type="button" onClick={() => handleAddTrack("audio")}>
          Add audio track
        </button>
        <button
          type="button"
          onClick={addMarker}
          title="Add a view-only marker at the playhead"
        >
          Add marker
        </button>
        <button
          type="button"
          onClick={deleteSelectedMarker}
          disabled={activeCursor.selection?.kind !== "marker"}
        >
          Delete marker
        </button>
        <button
          type="button"
          onClick={() => handleZoom(1.25)}
          title="Zoom in"
        >
          +
        </button>
        <button
          type="button"
          onClick={() => handleZoom(0.8)}
          title="Zoom out"
        >
          −
        </button>
        <button type="button" onClick={fitTimelineToComposition}>
          See it all
        </button>
        <span aria-label={`Project frame rate ${fps} frames per second`}>
          {fps} fps
        </span>
        <span
          aria-label="Canvas background"
          title="Accepted composition background"
          style={{
            display: "inline-block",
            width: 18,
            height: 18,
            border: "1px solid currentColor",
            backgroundColor: rgbColorStyle(composition),
          }}
        />
      </div>

      {feedback !== null ? (
        <p className="action-error" role="alert">
          {feedback}
        </p>
      ) : null}

      <div
        className="timeline-viewport"
        ref={scrollerRef}
        onScroll={handleTimelineScroll}
      >
        <div
          className="timeline-grid"
          ref={gridRef}
          style={{
            width: gridWidth,
            minWidth: "100%",
            gridTemplateColumns: `${TRACK_HEADER_WIDTH}px ${timelineWidth}px`,
          }}
        >
          <div
            className="timeline-ruler"
            style={{
              display: "grid",
              gridColumn: "1 / -1",
              gridTemplateColumns: `${TRACK_HEADER_WIDTH}px ${timelineWidth}px`,
            }}
          >
            <div className="timeline-track-header">Time</div>
            <div
              className="timeline-track-content"
              aria-label="Timeline ruler"
              onPointerDown={(event) => {
                event.currentTarget.setPointerCapture(event.pointerId);
                props.browserRuntimeEditor.seekToTimelinePosition(
                  props.projectId,
                  event,
                );
              }}
              onPointerMove={(event) => {
                if (event.buttons !== 0) {
                  props.browserRuntimeEditor.seekToTimelinePosition(
                    props.projectId,
                    event,
                  );
                }
              }}
              onPointerUp={(event) =>
                props.browserRuntimeEditor.seekToTimelinePosition(
                  props.projectId,
                  event,
                )
              }
              style={{
                position: "relative",
                width: timelineWidth,
                height: 36,
                cursor: "crosshair",
              }}
            >
              {rulerFrames.map((frame) => (
                <div
                  key={frame}
                  style={{
                    position: "absolute",
                    left: frame * scale,
                    top: 0,
                    height: 36,
                    borderLeft: "1px solid #647281",
                  }}
                >
                  <span
                    style={{
                      position: "absolute",
                      left: 4,
                      top: 2,
                      whiteSpace: "nowrap",
                      fontSize: 12,
                    }}
                  >
                    {frameTimecode(frame, frameRate).slice(0, 8)}
                  </span>
                </div>
              ))}

              <div
                className="timeline-playhead"
                aria-label={`Playhead ${frameTimecode(activeCursor.playheadFrame, frameRate)}`}
                style={{
                  left: activeCursor.playheadFrame * scale,
                  top: 0,
                  height: 36,
                }}
              />

              {activeView.markers.map((marker) => {
                const frame =
                  markerPreview?.markerId === marker.markerId
                    ? markerPreview.frame
                    : marker.frame;
                const selected =
                  activeCursor.selection?.kind === "marker" &&
                  activeCursor.selection.targetId === marker.markerId;

                return (
                  <button
                    key={marker.markerId}
                    type="button"
                    className="timeline-marker-control"
                    aria-label={`Timeline marker at ${frameTimecode(frame, frameRate)}`}
                    aria-pressed={selected}
                    title={`Marker ${frameTimecode(frame, frameRate)}`}
                    onClick={() =>
                      props.editorUiState.setSelectionContext(props.projectId, {
                        kind: "marker",
                        targetId: marker.markerId,
                      })
                    }
                    onPointerDown={(event) =>
                      markerPointerDown(event, marker.markerId)
                    }
                    onPointerMove={markerPointerMove}
                    onPointerUp={markerPointerUp}
                    onPointerCancel={markerPointerCancel}
                    style={{
                      position: "absolute",
                      left: frame * scale - 5,
                      top: 1,
                      zIndex: 5,
                      width: 10,
                      height: 32,
                      padding: 0,
                      border: 0,
                      background: "transparent",
                      cursor: "ew-resize",
                      touchAction: "none",
                    }}
                  >
                    <span
                      className="timeline-marker"
                      style={{
                        position: "absolute",
                        left: 4,
                        top: 2,
                        width: 2,
                        height: 26,
                        backgroundColor: selected ? "#f5c542" : "#61d2ff",
                      }}
                    />
                  </button>
                );
              })}

              {clipGesturePreview?.snapGuideFrame === undefined ? null : (
                <div
                  className="timeline-snap-guide"
                  aria-hidden="true"
                  style={{
                    position: "absolute",
                    left: clipGesturePreview.snapGuideFrame * scale,
                    top: 0,
                    height: 36,
                    borderLeft: "1px solid #3daa74",
                    pointerEvents: "none",
                    zIndex: 7,
                  }}
                />
              )}

              {composition.transitions.map((transition: TimelineTransitionEntity) => {
                const incomingClip = composition.clips.find(
                  (clip) => clip.clipId === transition.incomingClipId,
                );
                if (incomingClip === undefined) {
                  throw new Error(
                    `Transition ${transition.transitionId} has no incoming clip.`,
                  );
                }

                const selected =
                  activeCursor.selection?.kind === "transition" &&
                  activeCursor.selection.targetId === transition.transitionId;

                return (
                  <button
                    key={transition.transitionId}
                    type="button"
                    className="timeline-transition"
                    aria-label={`${transition.kind} transition`}
                    aria-selected={selected}
                    title={`${transition.kind}, ${transition.durationFrames} frames`}
                    onClick={() =>
                      props.browserRuntimeEditor.selectTransition(
                        props.projectId,
                        transition.transitionId,
                      )
                    }
                    onContextMenu={(event) => {
                      event.preventDefault();
                      props.browserRuntimeEditor.openTransitionContextMenu(
                        props.projectId,
                        transition.transitionId,
                        event,
                      );
                    }}
                    style={{
                      position: "absolute",
                      left: incomingClip.interval.startFrame * scale - 5,
                      top: 9,
                      zIndex: 4,
                      width: 10,
                      height: 20,
                      padding: 0,
                      border: "1px solid #fff",
                      backgroundColor: selected ? "#f5c542" : "#bd83e8",
                      cursor: "pointer",
                    }}
                  />
                );
              })}
            </div>
          </div>

          {displayedTracks.map((track, trackIndex) => {
            const displayedClips =
              clipGesturePreview?.candidate.clips ?? composition.clips;
            const trackClips = displayedClips.filter(
              (clip) => clip.trackId === track.trackId,
            );
            const rowHeight =
              trackResizePreview?.trackId === track.trackId
                ? trackResizePreview.height
                : activeView.trackHeights[track.trackId] ??
                  DEFAULT_TRACK_HEIGHT;
            const canRemoveTrack = composition.tracks.length > 1;

            return (
              <div
                key={track.trackId}
                className={`timeline-track-row${rowHeight > DEFAULT_TRACK_HEIGHT ? " is-expanded" : ""}`}
                data-track-id={track.trackId}
                data-selected={activeView.selectedTrackId === track.trackId}
                aria-invalid={
                  trackReorderPreview?.trackId === track.trackId &&
                  !trackReorderPreview.valid
                }
                style={{
                  display: "grid",
                  gridColumn: "1 / -1",
                  gridTemplateColumns: `${TRACK_HEADER_WIDTH}px ${timelineWidth}px`,
                  minHeight: rowHeight,
                  height: rowHeight,
                }}
              >
                <div
                  className="timeline-track-header"
                  style={{
                    minHeight: rowHeight,
                    height: rowHeight,
                    display: "flex",
                    flexDirection: "column",
                    gap: 4,
                  }}
                >
                  <div
                    role="button"
                    tabIndex={0}
                    aria-pressed={activeView.selectedTrackId === track.trackId}
                    aria-label={`Select or reorder ${track.name}`}
                    title="Click to select this track; drag to reorder it"
                    onClick={() => {
                      if (
                        props.editorUiState.setSelectedTrack(
                          props.projectId,
                          track.trackId,
                        )
                      ) {
                        props.editorUiState.setSelectionContext(
                          props.projectId,
                          null,
                        );
                      }
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        if (
                          props.editorUiState.setSelectedTrack(
                            props.projectId,
                            track.trackId,
                          )
                        ) {
                          props.editorUiState.setSelectionContext(
                            props.projectId,
                            null,
                          );
                        }
                      }
                    }}
                    onPointerDown={(event) => {
                      event.stopPropagation();
                      const outcome = props.compositionAuthoringController.beginTrackReorder({
                        projectId: props.projectId,
                        trackId: track.trackId,
                        event,
                      });
                      if (!outcome.active) {
                        setFeedback(
                          outcome.issue?.message ?? "The track reorder could not be started.",
                        );
                        return;
                      }
                      event.currentTarget.setPointerCapture(event.pointerId);
                      trackReorderGestureRef.current = {
                        trackId: track.trackId,
                        pointerId: event.pointerId,
                      };
                      setTrackReorderPreview({
                        trackId: track.trackId,
                        candidateTrackIds: outcome.candidateTrackIds ??
                          composition.tracks.map((candidate) => candidate.trackId),
                        valid: outcome.valid,
                      });
                      setFeedback(outcome.issue?.message ?? null);
                    }}
                    onPointerMove={(event) => {
                      const gesture = trackReorderGestureRef.current;
                      if (
                        gesture === null ||
                        gesture.pointerId !== event.pointerId
                      ) {
                        return;
                      }

                      const outcome = props.compositionAuthoringController.updateTrackReorder({
                        projectId: props.projectId,
                        event,
                      });
                      setTrackReorderPreview({
                        trackId: gesture.trackId,
                        candidateTrackIds: outcome.candidateTrackIds ??
                          trackReorderPreview?.candidateTrackIds ??
                          composition.tracks.map((candidate) => candidate.trackId),
                        valid: outcome.valid,
                      });
                      setFeedback(outcome.issue?.message ?? null);
                    }}
                    onPointerUp={(event) => {
                      const gesture = trackReorderGestureRef.current;
                      if (
                        gesture === null ||
                        gesture.pointerId !== event.pointerId
                      ) {
                        return;
                      }

                      trackReorderGestureRef.current = null;
                      const result = props.compositionAuthoringController.commitTrackReorder({
                        projectId: props.projectId,
                        event,
                      });
                      setTrackReorderPreview(null);
                      reportCommandResult(result);
                    }}
                    onPointerCancel={(event) => {
                      const gesture = trackReorderGestureRef.current;
                      if (
                        gesture === null ||
                        gesture.pointerId !== event.pointerId
                      ) {
                        return;
                      }

                      trackReorderGestureRef.current = null;
                      props.compositionAuthoringController.cancelTrackReorder(
                        props.projectId,
                      );
                      setTrackReorderPreview(null);
                      setFeedback(null);
                    }}
                    style={{
                      cursor: "grab",
                      touchAction: "none",
                      fontWeight: 600,
                    }}
                  >
                    {track.name} · {track.kind}
                  </div>

                  <form
                    key={`${track.trackId}:${track.name}`}
                    onSubmit={(event) => {
                      event.preventDefault();
                      const name = new FormData(event.currentTarget).get("name");
                      if (typeof name !== "string") {
                        throw new TypeError("A track name must be text.");
                      }

                      reportCommandResult(
                        props.compositionAuthoringController.renameTrack({
                          projectId: props.projectId,
                          trackId: track.trackId,
                          name,
                        }),
                      );
                    }}
                  >
                    <input
                      name="name"
                      aria-label={`Rename ${track.name}`}
                      defaultValue={track.name}
                      onKeyDown={(event) => event.stopPropagation()}
                    />
                    <button type="submit">Rename</button>
                  </form>

                  <div style={{ display: "flex", flexWrap: "wrap", gap: 2 }}>
                    <button
                      type="button"
                      aria-label={`Move ${track.name} up`}
                      disabled={trackIndex === 0}
                      onClick={() => {
                        const result =
                          props.compositionAuthoringController.reorderTrack({
                            projectId: props.projectId,
                            trackId: track.trackId,
                            direction: "up",
                          });
                        if (result.accepted) {
                          setFeedback(null);
                        } else {
                          setFeedback(
                            result.issue?.message ?? "The track could not be moved.",
                          );
                        }
                      }}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      aria-label={`Move ${track.name} down`}
                      disabled={trackIndex === composition.tracks.length - 1}
                      onClick={() => {
                        const result =
                          props.compositionAuthoringController.reorderTrack({
                            projectId: props.projectId,
                            trackId: track.trackId,
                            direction: "down",
                          });
                        if (result.accepted) {
                          setFeedback(null);
                        } else {
                          setFeedback(
                            result.issue?.message ?? "The track could not be moved.",
                          );
                        }
                      }}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      aria-pressed={track.locked}
                      onClick={() =>
                        reportCommandResult(
                          props.compositionAuthoringController.setTrackLocked({
                            projectId: props.projectId,
                            trackId: track.trackId,
                            locked: !track.locked,
                          }),
                        )
                      }
                    >
                      {track.locked ? "Unlock" : "Lock"}
                    </button>
                    {track.kind === "audio" ? (
                      <button
                        type="button"
                        aria-pressed={track.muted}
                        onClick={() =>
                          reportCommandResult(
                            props.compositionAuthoringController.setTrackMuted({
                              projectId: props.projectId,
                              trackId: track.trackId,
                              muted: !track.muted,
                            }),
                          )
                        }
                      >
                        {track.muted ? "Unmute" : "Mute"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        aria-pressed={!track.visible}
                        onClick={() =>
                          reportCommandResult(
                            props.compositionAuthoringController.setTrackVisible({
                              projectId: props.projectId,
                              trackId: track.trackId,
                              visible: !track.visible,
                            }),
                          )
                        }
                      >
                        {track.visible ? "Hide" : "Show"}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={!canRemoveTrack}
                      title={
                        canRemoveTrack
                          ? "Remove track"
                          : "A project must retain at least one track."
                      }
                      onClick={() => requestTrackRemoval(track)}
                    >
                      Remove
                    </button>
                  </div>
                </div>

                <div
                  className="timeline-track-content"
                  data-track-id={track.trackId}
                  style={{
                    width: timelineWidth,
                    minHeight: rowHeight,
                    height: rowHeight,
                  }}
                  onContextMenu={handleEmptyTimelineContextMenu}
                  onDragOver={(event) => {
                    if (
                      event.dataTransfer.types.includes(EFFECT_DROP_KIND)
                    ) {
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "copy";
                      return;
                    }
                    handleTransitionDragOver(event);
                  }}
                  onDragLeave={handleTransitionDragLeave}
                  onDrop={(event) => {
                    if (
                      event.dataTransfer.types.includes(EFFECT_DROP_KIND)
                    ) {
                      event.preventDefault();
                      reportCommandResult({
                        accepted: false,
                        issue: {
                          code: "effect_drop_target_unavailable",
                          message:
                            "Drop the effect on a video, image, or caption clip.",
                        },
                      });
                      return;
                    }
                    handleTransitionDrop(event);
                  }}
                >
                  <div
                    className="timeline-playhead"
                    aria-hidden="true"
                    style={{
                      left: activeCursor.playheadFrame * scale,
                      top: 0,
                      height: rowHeight,
                    }}
                  />

                  {activeView.markers.map((marker) => (
                    <div
                      key={marker.markerId}
                      className="timeline-marker"
                      aria-hidden="true"
                      style={{
                        left:
                          (markerPreview?.markerId === marker.markerId
                            ? markerPreview.frame
                            : marker.frame) * scale,
                        top: 0,
                        height: rowHeight,
                        borderLeft: "1px dashed #61d2ff",
                      }}
                    />
                  ))}

                  {trackClips.map((clip) => {
                    const selected = activeCursor.selectedClipIds.includes(
                      clip.clipId,
                    );
                    const locked = track.locked;
                    const committedClip = composition.clips.find(
                      (candidate) => candidate.clipId === clip.clipId,
                    );
                    const isGestureCandidate =
                      clipGesturePreview !== null &&
                      committedClip !== clip;

                    return (
                      <button
                        key={clip.clipId}
                        type="button"
                        className={`timeline-clip${isGestureCandidate ? " is-gesture-candidate" : ""}`}
                        aria-label={`${clip.kind} clip ${trackClipLabel(clip)}`}
                        aria-selected={selected}
                        aria-invalid={
                          isGestureCandidate && !clipGesturePreview?.valid
                        }
                        title={`${clip.kind}: ${trackClipLabel(clip)} · ${frameTimecode(clip.interval.startFrame, frameRate)}–${frameTimecode(clipEndFrame(clip), frameRate)}`}
                        onClick={(event) => {
                          if (event.ctrlKey || event.metaKey) {
                            const currentSelection = activeCursor.selectedClipIds;
                            const nextSelection = currentSelection.includes(
                              clip.clipId,
                            )
                              ? currentSelection.filter(
                                  (id) => id !== clip.clipId,
                                )
                              : [...currentSelection, clip.clipId];
                            if (nextSelection.length === 0) {
                              props.editorUiState.setSelectionContext(
                                props.projectId,
                                null,
                              );
                            } else {
                              props.editorUiState.setClipSelection(
                                props.projectId,
                                nextSelection,
                                nextSelection.includes(clip.clipId)
                                  ? clip.clipId
                                  : nextSelection[nextSelection.length - 1],
                              );
                            }
                            return;
                          }
                          props.browserRuntimeEditor.selectTimelineClip(
                            props.projectId,
                            clip.clipId,
                          );
                        }}
                        onContextMenu={(event) =>
                          handleClipContextMenu(event, clip.clipId)
                        }
                        onDragOver={(event) => {
                          if (event.dataTransfer.types.includes(EFFECT_DROP_KIND)) {
                            event.preventDefault();
                            event.dataTransfer.dropEffect = "copy";
                          }
                        }}
                        onDrop={(event) => {
                          if (!event.dataTransfer.types.includes(EFFECT_DROP_KIND)) {
                            return;
                          }

                          event.preventDefault();
                          event.stopPropagation();
                          const effectId = effectKindFromTransfer(
                            event.dataTransfer,
                          );
                          const gestureId = event.dataTransfer.getData(
                            EFFECT_DROP_GESTURE_ID,
                          );
                          if (effectId === null || gestureId.length === 0) {
                            reportCommandResult({
                              accepted: false,
                              issue: {
                                code: "effect_drop_gesture_unavailable",
                                message:
                                  "The effect drop could not be committed because its active gesture could not be verified.",
                              },
                            });
                            return;
                          }

                          reportCommandResult(
                            props.onEffectDrop({
                              clipId: clip.clipId,
                              effectId,
                              gestureId,
                            }),
                          );
                        }}
                        onPointerDown={(event) => {
                          event.stopPropagation();
                          if (locked) {
                            return;
                          }

                          const result =
                            props.compositionAuthoringController.beginClipGesture({
                            projectId: props.projectId,
                            clipId: clip.clipId,
                            event,
                          });
                          if (!result.active) {
                            setFeedback(
                              result.issue?.message ??
                                "The clip gesture could not be started.",
                            );
                            return;
                          }

                          event.currentTarget.setPointerCapture(event.pointerId);
                          clipGestureRef.current = {
                            clipId: clip.clipId,
                            pointerId: event.pointerId,
                          };
                          setClipGesturePreview(null);
                        }}
                        onPointerMove={(event) => {
                          const gesture = clipGestureRef.current;
                          if (
                            gesture === null ||
                            gesture.pointerId !== event.pointerId ||
                            locked
                          ) {
                            return;
                          }

                          const result =
                            props.compositionAuthoringController.updateClipGesture({
                            projectId: props.projectId,
                            event,
                            altKey: event.altKey,
                          });
                          if (result.candidate !== undefined) {
                            setClipGesturePreview({
                              candidate: result.candidate,
                              valid: result.valid,
                              ...(result.snapGuideFrame === undefined
                                ? {}
                                : { snapGuideFrame: result.snapGuideFrame }),
                              ...(result.issue === undefined
                                ? {}
                                : { issue: result.issue }),
                            });
                          }
                          setFeedback(result.issue?.message ?? null);
                        }}
                        onPointerUp={(event) => {
                          const gesture = clipGestureRef.current;
                          if (
                            gesture === null ||
                            gesture.pointerId !== event.pointerId
                          ) {
                            return;
                          }

                          clipGestureRef.current = null;
                          const result =
                            props.compositionAuthoringController.commitClipGesture({
                              projectId: props.projectId,
                              event,
                            });
                          setClipGesturePreview(null);
                          reportCommandResult(result);
                        }}
                        onPointerCancel={(event) => {
                          const gesture = clipGestureRef.current;
                          if (
                            gesture === null ||
                            gesture.pointerId !== event.pointerId
                          ) {
                            return;
                          }

                          clipGestureRef.current = null;
                          setClipGesturePreview(null);
                          props.compositionAuthoringController.cancelClipGesture(
                            props.projectId,
                          );
                        }}
                        style={{
                          left: clip.interval.startFrame * scale,
                          top: 5,
                          width: Math.max(
                            2,
                            clip.interval.durationFrames * scale,
                          ),
                          height: Math.max(24, rowHeight - 10),
                          padding: "2px 8px",
                          textAlign: "left",
                          opacity: selected ? 1 : 0.92,
                          cursor: locked ? "default" : "grab",
                          touchAction: "none",
                        }}
                      >
                        <span
                          data-trim-edge="start"
                          aria-hidden="true"
                          style={{
                            position: "absolute",
                            left: 0,
                            top: 0,
                            bottom: 0,
                            width: 6,
                            background: "rgb(255 255 255 / 22%)",
                            zIndex: 2,
                            cursor: locked ? "default" : "ew-resize",
                            touchAction: "none",
                          }}
                        />
                        <span>{clip.kind}</span>
                        <span>{trackClipLabel(clip)}</span>
                        {clip.groupId === undefined ? null : (
                          <span aria-label="Grouped clip"> · grouped</span>
                        )}
                        <span
                          data-trim-edge="end"
                          aria-hidden="true"
                          style={{
                            position: "absolute",
                            right: 0,
                            top: 0,
                            bottom: 0,
                            width: 6,
                            background: "rgb(255 255 255 / 22%)",
                            zIndex: 2,
                            cursor: locked ? "default" : "ew-resize",
                            touchAction: "none",
                          }}
                        />
                      </button>
                    );
                  })}

                  {sourceInsertionPreview?.trackId === track.trackId ? (
                    <div
                      className="timeline-source-insertion-candidate"
                      aria-label={
                        sourceInsertionPreview.valid
                          ? "Ready source insertion candidate"
                          : sourceInsertionPreview.reason ??
                            "Invalid source insertion candidate"
                      }
                      data-valid={sourceInsertionPreview.valid}
                      style={{
                        position: "absolute",
                        left: sourceInsertionPreview.startFrame * scale,
                        top: 3,
                        width: Math.max(
                          3,
                          sourceInsertionPreview.durationFrames * scale,
                        ),
                        height: Math.max(8, rowHeight - 6),
                        border: `2px dashed ${sourceInsertionPreview.valid ? "#3daa74" : "#cb4d4d"}`,
                        background: sourceInsertionPreview.valid
                          ? "rgb(61 170 116 / 22%)"
                          : "rgb(203 77 77 / 20%)",
                        pointerEvents: "none",
                        zIndex: 6,
                      }}
                    >
                      {props.sourceCollection.sources.find(
                        (source) =>
                          source.sourceId ===
                          sourceInsertionPreview.sourceId,
                      )?.filename ?? "Source"}
                    </div>
                  ) : null}

                  {transitionDropCandidate?.projectId === props.projectId &&
                  track.kind === "visual" &&
                  composition.clips.some(
                    (outgoing) =>
                      outgoing.kind !== "audio" &&
                      outgoing.trackId === track.trackId &&
                      clipEndFrame(outgoing) ===
                        transitionDropCandidate.cutFrame &&
                      composition.clips.some(
                        (incoming) =>
                          incoming.kind !== "audio" &&
                          incoming.trackId === track.trackId &&
                          incoming.interval.startFrame ===
                            transitionDropCandidate.cutFrame,
                      ),
                  ) ? (
                    <div
                      className="timeline-transition-candidate"
                      aria-label={
                        transitionDropCandidate.valid
                          ? "Valid transition placement"
                          : transitionDropCandidate.feedback ??
                            "Invalid transition placement"
                      }
                      data-valid={transitionDropCandidate.valid}
                      style={{
                        position: "absolute",
                        left:
                          (transitionDropCandidate.cutFrame -
                            transitionDropCandidate.durationFrames / 2) *
                          scale,
                        bottom: 1,
                        width: Math.max(
                          4,
                          transitionDropCandidate.durationFrames * scale,
                        ),
                        height: 8,
                        backgroundColor: transitionDropCandidate.valid
                          ? "#3daa74"
                          : "#cb4d4d",
                        pointerEvents: "none",
                        zIndex: 6,
                      }}
                    />
                  ) : null}

                  {composition.transitions
                    .filter((transition) =>
                      trackClips.some(
                        (clip) =>
                          clip.clipId === transition.outgoingClipId ||
                          clip.clipId === transition.incomingClipId,
                      ),
                    )
                    .map((transition) => {
                      const incomingClip = composition.clips.find(
                        (clip) =>
                          clip.clipId === transition.incomingClipId,
                      );
                      if (incomingClip === undefined) {
                        throw new Error(
                          `Transition ${transition.transitionId} has no incoming clip.`,
                        );
                      }

                      return (
                        <div
                          key={`transition-${transition.transitionId}`}
                          aria-hidden="true"
                          style={{
                            position: "absolute",
                            left: incomingClip.interval.startFrame * scale,
                            bottom: 0,
                            height: 4,
                            width: Math.max(
                              4,
                              transition.durationFrames * scale,
                            ),
                            backgroundColor: "#bd83e8",
                            pointerEvents: "none",
                          }}
                        />
                      );
                    })}
                </div>

                <div
                  className="timeline-track-resize-handle"
                  role="separator"
                  aria-label={`Resize ${track.name} track height`}
                  aria-orientation="horizontal"
                  onPointerDown={(event) =>
                    resizeTrackPointerDown(event, track.trackId)
                  }
                  onPointerMove={resizeTrackPointerMove}
                  onPointerUp={resizeTrackPointerUp}
                  onPointerCancel={resizeTrackPointerCancel}
                  style={{
                    gridColumn: "1 / -1",
                    cursor: "ns-resize",
                    touchAction: "none",
                  }}
                />
              </div>
            );
          })}

        </div>
      </div>

      {pendingTrackRemoval !== null ? (
        <section
          className="context-dialog"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="remove-track-heading"
        >
          <h2 id="remove-track-heading">Remove track?</h2>
          <p>
            This removes the track and its clips from the working composition.
          </p>
          <button type="button" onClick={confirmTrackRemoval}>
            Remove track
          </button>
          <button
            type="button"
            onClick={() => setPendingTrackRemoval(null)}
          >
            Cancel
          </button>
        </section>
      ) : null}

      {activeClipSelection !== null ? (
        <div className="timeline-selection-actions">
          <button
            type="button"
            onClick={() =>
              props.browserRuntimeEditor.openClipInspector({
                projectId: props.projectId,
                clipId: activeClipSelection.targetId,
              })
            }
          >
            Open inspector
          </button>
        </div>
      ) : null}

    </section>
  );
}

/*  */
