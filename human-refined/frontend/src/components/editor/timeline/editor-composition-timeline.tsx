import { IconButton } from "../../shared/icon-button";
import { AlertTriangle, ArrowDown, ArrowUp, AudioLines, Blend, BookmarkMinus, BookmarkPlus, Captions, ClipboardPaste, Copy, Eye, EyeOff, Group, Layers2, ListX, LockKeyhole, LockKeyholeOpen, Maximize2, Redo2, Scissors, Trash2, Undo2, Ungroup, Volume2, VolumeX, X, ZoomIn, ZoomOut } from "lucide-react";
import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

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
import { AudioMixController } from "../../../controllers/editor/audio-mix-controller";
import { EditorCompositionState } from "../../../state/editor/editor-composition-state";
import { EditorUiState } from "../../../state/editor/editor-ui-state";
import { setVisualFade, type FadeClip, type FadeEdge } from "../visual-fade";
import {
  TransitionThumbnail,
  transitionLabel,
} from "../transition-choice-visual";
import type {
  ProjectCompositionConsistencyAggregate,
  AudioEnvelopePoint,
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

function TimelineFadeHandles(props: {
  projectId: string; clip: FadeClip; locked: boolean; scale: number; rowHeight: number;
  compositionState: EditorCompositionState; editorUiState: EditorUiState;
  controller: CompositionAuthoringController; onFeedback(message: string | null): void;
}): React.ReactElement {
  const gesture = useRef<{ pointerId: number; edge: FadeEdge; startX: number; frames: number; duration: number; startFrame: number } | null>(null);
  const [preview, setPreview] = useState<{ edge: FadeEdge; frames: number } | null>(null);
  const width = Math.max(2, props.clip.interval.durationFrames * props.scale);
  const height = Math.max(24, props.rowHeight - 10);
  const framesFor = (edge: FadeEdge): number => preview?.edge === edge ? preview.frames : props.clip.visual[edge];
  const clamp = (frames: number, duration: number): number => Math.max(1, Math.min(duration, frames));
  const commit = (edge: FadeEdge, frames: number, startFrame: number, duration: number): void => {
    const composition = props.compositionState.getProjectProjection(props.projectId)?.workingComposition;
    const clip = composition?.clips.find((item) => item.clipId === props.clip.clipId);
    const track = composition?.tracks.find((item) => item.trackId === clip?.trackId);
    if (!clip || clip.kind === "audio" || track?.locked !== false ||
      clip.interval.startFrame !== startFrame || clip.interval.durationFrames !== duration || clip.visual[edge] === 0) {
      props.onFeedback("The clip changed; adjust the fade again.");
      return;
    }
    if (clip.visual[edge] === frames) return;
    const result = setVisualFade(props.controller, props.projectId, clip, edge, frames);
    props.onFeedback(result.accepted ? null : result.issue?.message ?? "Could not change the fade.");
  };
  return <div className="timeline-fade-overlay" style={{ left: props.clip.interval.startFrame * props.scale, top: 5, width, height }}>
    <svg className="timeline-fade-lines" width={width} height={height} aria-hidden="true">
      {props.clip.visual.fadeInFrames > 0 ? <line x1={0} y1={height} x2={Math.min(width, framesFor("fadeInFrames") * props.scale)} y2={0} /> : null}
      {props.clip.visual.fadeOutFrames > 0 ? <line x1={width} y1={height} x2={Math.max(0, width - framesFor("fadeOutFrames") * props.scale)} y2={0} /> : null}
    </svg>
    {(["fadeInFrames", "fadeOutFrames"] as const).map((edge) => {
      if (props.clip.visual[edge] <= 0) return null;
      const frames = framesFor(edge);
      const x = edge === "fadeInFrames" ? frames * props.scale : width - frames * props.scale;
      return <button key={edge} type="button" className="timeline-fade-point" disabled={props.locked}
        aria-label={`${edge === "fadeInFrames" ? "Fade in" : "Fade out"}: ${frames} frames`}
        title={`${edge === "fadeInFrames" ? "Fade in" : "Fade out"}: ${frames} frames`}
        style={{ left: Math.max(0, Math.min(width, x)) }}
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => {
          event.stopPropagation();
          if (props.locked || event.button !== 0) return;
          props.editorUiState.setSelectionContext(props.projectId, { kind: "clip", targetId: props.clip.clipId });
          gesture.current = { pointerId: event.pointerId, edge, startX: event.clientX, frames, duration: props.clip.interval.durationFrames, startFrame: props.clip.interval.startFrame };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const active = gesture.current;
          if (!active || active.pointerId !== event.pointerId) return;
          event.stopPropagation();
          const delta = Math.round((event.clientX - active.startX) / props.scale);
          setPreview({ edge: active.edge, frames: clamp(active.frames + (edge === "fadeInFrames" ? delta : -delta), active.duration) });
        }}
        onPointerUp={(event) => {
          const active = gesture.current;
          if (!active || active.pointerId !== event.pointerId) return;
          event.stopPropagation();
          const delta = Math.round((event.clientX - active.startX) / props.scale);
          gesture.current = null;
          setPreview(null);
          commit(active.edge, clamp(active.frames + (edge === "fadeInFrames" ? delta : -delta), active.duration), active.startFrame, active.duration);
        }}
        onPointerCancel={() => { gesture.current = null; setPreview(null); }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault(); event.stopPropagation();
          const direction = event.key === "ArrowRight" ? 1 : -1;
          commit(edge, clamp(frames + (edge === "fadeInFrames" ? direction : -direction), props.clip.interval.durationFrames), props.clip.interval.startFrame, props.clip.interval.durationFrames);
        }} />;
    })}
  </div>;
}

interface TimelineRuntimeBindings {
  onAddVolumePointClick(): void;
  onTimelineConflictResolved(projectId: string, commandKind: string): void;
  openCaptionCreation(projectId: string, selectedTrackId?: string | null): void;
  handleTimelineKeyDown(event: KeyboardEvent): void;
  seekToTimelinePosition(
    projectId: string,
    event: React.PointerEvent<HTMLElement>,
  ): void;
  seek(projectId: string, playheadFrame: number): Promise<void>;
  selectTimelineClip(projectId: string, clipId: string): void;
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
  audioMixController: AudioMixController;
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
    trackId?: string;
  }): { valid: boolean; feedback?: string };
  onTransitionDrop(input: {
    kind: VisualTransitionKind;
    cutFrame: number;
    gestureId: string;
    trackId?: string;
  }): TimelineCommandResult & { transition?: TimelineTransitionEntity };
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

function trackClipLabel(clip: TimelineClipEntity, sources: SourceMediaCollectionRuntimeProjection["sources"]): string {
  return clip.kind === "caption" ? clip.visual.text
    : sources.find((source) => source.sourceId === clip.sourceId)?.filename ?? "Media";
}

function rgbColorStyle(
  composition: ProjectCompositionConsistencyAggregate,
): string {
  const color = composition.canvas.backgroundColor;
  return `rgb(${color.red}, ${color.green}, ${color.blue})`;
}

function TimelineVolumeEnvelope(props: {
  projectId: string;
  target: { clipId: string } | { trackId: string };
  points: AudioEnvelopePoint[];
  startFrame: number;
  durationSeconds: number;
  fps: number;
  scale: number;
  rowHeight: number;
  timelineWidth: number;
  locked: boolean;
  selection: EditorInteractionCursor["selection"];
  audioMixController: AudioMixController;
  editorUiState: EditorUiState;
  onFeedback(message: string | null): void;
}): React.ReactElement | null {
  const areaRef = useRef<HTMLDivElement>(null);
  const gestureRef = useRef<{
    pointerId: number;
    pointId: string;
    startX: number;
    startY: number;
    offsetX: number;
    offsetY: number;
    moved: boolean;
  } | null>(null);
  const [preview, setPreview] = useState<AudioEnvelopePoint[] | null>(null);
  const targetId = "clipId" in props.target ? props.target.clipId : props.target.trackId;

  useEffect(() => () => {
    if (gestureRef.current !== null) {
      props.audioMixController.cancelVolumePointGesture(props.projectId);
      gestureRef.current = null;
    }
  }, [props.audioMixController, props.projectId]);

  const points = preview ?? props.points;
  if (points.length === 0) return null;
  const ordered = [...points].sort((a, b) => a.timeSeconds - b.timeSeconds);
  const height = Math.max(1, props.rowHeight - 25);
  const yFor = (gain: number): number => 10 + (1 - gain / 100) * height;
  const xFor = (seconds: number): number => (props.startFrame + seconds * props.fps) * props.scale;
  const linePoints = [
    `${xFor(0)},${yFor(ordered[0].gainPercent)}`,
    ...ordered.map((point) => `${xFor(point.timeSeconds)},${yFor(point.gainPercent)}`),
    `${xFor(props.durationSeconds)},${yFor(ordered[ordered.length - 1].gainPercent)}`,
  ].join(" ");
  const bounds = (): DOMRect | null => {
    const area = areaRef.current?.getBoundingClientRect();
    return area === undefined ? null : new DOMRect(
      area.left + props.startFrame * props.scale,
      area.top + 10,
      props.durationSeconds * props.fps * props.scale,
      height,
    );
  };
  const adjustedPointer = (event: React.PointerEvent, rect: DOMRect) => {
    const gesture = gestureRef.current!;
    return {
      clientX: Math.max(rect.left, Math.min(rect.right, event.clientX - gesture.offsetX)),
      clientY: Math.max(rect.top, Math.min(rect.bottom, event.clientY - gesture.offsetY)),
    };
  };
  const cancel = (): void => {
    if (gestureRef.current !== null) {
      props.audioMixController.cancelVolumePointGesture(props.projectId);
      gestureRef.current = null;
      setPreview(null);
    }
  };

  return (
    <div ref={areaRef} className="timeline-volume-envelope" style={{ width: props.timelineWidth, height: props.rowHeight }}>
      <svg className="timeline-volume-envelope-line" width={props.timelineWidth} height={props.rowHeight} aria-hidden="true">
        <polyline points={linePoints} fill="none" stroke={"trackId" in props.target ? "#67d5e5" : "#f5c542"} strokeWidth="2" />
      </svg>
      {ordered.map((point) => (
        <button
          key={point.pointId}
          type="button"
          className="timeline-volume-point"
          aria-label={`Volume point at ${point.timeSeconds.toFixed(2)} seconds, ${Math.round(point.gainPercent)}% gain`}
          aria-pressed={props.selection?.kind === "volume_point" && props.selection.targetId === targetId && props.selection.pointId === point.pointId}
          title={props.locked ? "Unlock the track to move this volume point" : "Drag to adjust time and volume"}
          style={{ left: xFor(point.timeSeconds), top: yFor(point.gainPercent), cursor: props.locked ? "default" : "grab" }}
          onPointerDown={(event) => {
            event.stopPropagation();
            if (props.locked || event.button !== 0) return;
            const rect = bounds();
            if (rect === null) return;
            const pointX = rect.left + point.timeSeconds / props.durationSeconds * rect.width;
            const pointY = rect.top + (1 - point.gainPercent / 100) * rect.height;
            const result = props.audioMixController.handleVolumePointGesture("begin", props.projectId, props.target, point.pointId, { clientX: pointX, clientY: pointY }, rect);
            if (!result.accepted) {
              props.onFeedback(result.issue?.message ?? "The volume point could not be moved.");
              return;
            }
            gestureRef.current = { pointerId: event.pointerId, pointId: point.pointId, startX: event.clientX, startY: event.clientY, offsetX: event.clientX - pointX, offsetY: event.clientY - pointY, moved: false };
            event.currentTarget.setPointerCapture(event.pointerId);
            event.preventDefault();
          }}
          onPointerMove={(event) => {
            const gesture = gestureRef.current;
            if (gesture === null || gesture.pointerId !== event.pointerId) return;
            gesture.moved ||= Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) >= 3;
            if (!gesture.moved) return;
            const rect = bounds();
            if (rect === null) return;
            const result = props.audioMixController.handleVolumePointGesture("update", props.projectId, props.target, gesture.pointId, adjustedPointer(event, rect), rect);
            if (result.accepted && result.candidatePoints !== undefined) {
              setPreview(result.candidatePoints);
              props.onFeedback(null);
            } else {
              props.onFeedback(result.issue?.message ?? "The volume point could not be moved.");
            }
          }}
          onPointerUp={(event) => {
            const gesture = gestureRef.current;
            if (gesture === null || gesture.pointerId !== event.pointerId) return;
            const rect = bounds();
            if (gesture.moved && rect !== null) {
              const result = props.audioMixController.handleVolumePointGesture("commit", props.projectId, props.target, gesture.pointId, adjustedPointer(event, rect), rect);
              props.onFeedback(result.accepted ? null : result.issue?.message ?? "The volume point could not be moved.");
            } else {
              props.audioMixController.cancelVolumePointGesture(props.projectId);
            }
            gestureRef.current = null;
            setPreview(null);
            props.editorUiState.setSelectionContext(props.projectId, { kind: "volume_point", targetId, pointId: point.pointId });
          }}
          onPointerCancel={cancel}
          onKeyDown={(event) => {
            if (event.key === "Escape" && gestureRef.current !== null) {
              event.stopPropagation();
              event.preventDefault();
              cancel();
            }
          }}
          onClick={(event) => {
            event.stopPropagation();
            props.editorUiState.setSelectionContext(props.projectId, { kind: "volume_point", targetId, pointId: point.pointId });
          }}
        />
      ))}
    </div>
  );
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
  const timelineConflict = useSyncExternalStore(
    props.compositionAuthoringController.subscribeTimelineConflict,
    props.compositionAuthoringController.getTimelineConflict,
    props.compositionAuthoringController.getTimelineConflict,
  );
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
    startX: number;
    startY: number;
    isTrim: boolean;
    moved: boolean;
    label: string;
    thumbnail?: string;
  } | null>(null);
  const suppressClipClickSeekRef = useRef<string | null>(null);
  const markerGestureRef = useRef<MarkerGesture | null>(null);
  const transitionDragRef = useRef<{ kind: VisualTransitionKind; gestureId: string } | null>(null);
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
  const [sourceDragGuidance, setSourceDragGuidance] = useState(false);
  const [dragGhost, setDragGhost] = useState<{
    x: number;
    y: number;
    label: string;
    thumbnail?: string;
  } | null>(null);
  const [renamingTrackId, setRenamingTrackId] = useState<string | null>(null);
  const [transitionMenuOpen, setTransitionMenuOpen] = useState(false);
  const transitionButtonRef = useRef<HTMLButtonElement>(null);
  const transitionMenuRef = useRef<HTMLDivElement>(null);
  const [transitionMenuPosition, setTransitionMenuPosition] = useState({ left: 8, top: 8 });
  const conflictMenuRef = useRef<HTMLDivElement>(null);
  const [conflictMenuPosition, setConflictMenuPosition] = useState({ left: 8, top: 8 });
  const [conflictFeedback, setConflictFeedback] = useState<string | null>(null);
  const [, setClipboardRevision] = useState(0);

  useEffect(() => {
    setTransitionMenuOpen(false);
  }, [props.projectId, cursor?.selectedClipIds.join("|")]);

  useEffect(() => { setConflictFeedback(null); }, [timelineConflict]);

  useLayoutEffect(() => {
    if (timelineConflict === null || timelineConflict.projectId !== props.projectId || projection === null || view === null) return;
    const reposition = (): void => {
      const row = [...(gridRef.current?.querySelectorAll<HTMLElement>(".timeline-track-content") ?? [])]
        .find((item) => item.dataset.trackId === timelineConflict.trackId);
      const menu = conflictMenuRef.current;
      if (row === undefined || menu === null) return;
      const rect = row.getBoundingClientRect();
      const panel = menu.getBoundingClientRect();
      const frameScale = timelineScale(projection, view, viewport);
      const left = Math.max(8, Math.min(rect.left + timelineConflict.startFrame * frameScale, window.innerWidth - panel.width - 8));
      const above = rect.top - panel.height - 6;
      const top = above >= 8 ? above : Math.min(rect.bottom + 6, Math.max(8, window.innerHeight - panel.height - 8));
      setConflictMenuPosition((previous) => previous.left === left && previous.top === top ? previous : { left, top });
    };
    reposition();
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => {
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [timelineConflict, props.projectId, projection, view, viewport]);

  useLayoutEffect(() => {
    if (!transitionMenuOpen) return;
    const positionMenu = (): void => {
      const button = transitionButtonRef.current;
      const menu = transitionMenuRef.current;
      if (button === null || menu === null) return;
      const anchor = button.getBoundingClientRect();
      const panel = menu.getBoundingClientRect();
      const left = Math.max(8, Math.min(anchor.left, window.innerWidth - panel.width - 8));
      const above = anchor.top - panel.height - 6;
      const top = above >= 8 ? above : Math.min(anchor.bottom + 6, Math.max(8, window.innerHeight - panel.height - 8));
      setTransitionMenuPosition({ left, top });
    };
    positionMenu();
    window.addEventListener("resize", positionMenu);
    window.addEventListener("scroll", positionMenu, true);
    return () => {
      window.removeEventListener("resize", positionMenu);
      window.removeEventListener("scroll", positionMenu, true);
    };
  }, [transitionMenuOpen, cursor?.selectedClipIds.join("|")]);

  useEffect(() => {
    if (!transitionMenuOpen) return;
    const closeOnOutsidePointer = (event: PointerEvent): void => {
      if (event.target instanceof Node &&
        !transitionButtonRef.current?.contains(event.target) &&
        !transitionMenuRef.current?.contains(event.target)) setTransitionMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setTransitionMenuOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [transitionMenuOpen]);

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
      { clientX: number; clientY: number; thumbnail?: string }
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
      setDragGhost(null);
      setSourceDragGuidance(false);
      setFeedback(message ?? null);
    };

    const handlePointerDown = (event: PointerEvent): void => {
      if (event.button !== 0 || !(event.target instanceof Element)) {
        return;
      }

      const dragHandle = event.target.closest<HTMLElement>(
        "[data-source-drag-handle]",
      );
      const interactive = event.target.closest<HTMLElement>(
        "button, input, select, textarea, a, summary, [role='button']",
      );
      if (interactive !== null && interactive !== dragHandle) {
        return;
      }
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
          thumbnail: sourceItem?.querySelector("img")?.src,
        });
      } else {
        setFeedback("The source could not be dragged. Check its duration and try again.");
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

      if (!movedSourcePointerIds.has(event.pointerId)) {
        return;
      }
      setSourceDragGuidance(true);
      setDragGhost({
        x: event.clientX,
        y: event.clientY,
        label: sourceFor(gesture.sourceId)?.filename ?? "Media",
        thumbnail: origin?.thumbnail,
      });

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
      if (targetTrackId.length === 0) {
        clearSourcePreview();
        setFeedback(null);
        return;
      }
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
      setDragGhost(null);
      setSourceDragGuidance(false);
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
      clearSourcePreview();
      setDragGhost(null);
      setSourceDragGuidance(false);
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
        TRACK_HEADER_WIDTH) /
      scale;

    return Math.max(0, Math.round(position));
  }

  function currentScale(): number {
    return timelineScale(activeProjection, activeView, viewport);
  }

  const composition = activeProjection.workingComposition;
  const displayedTracks = composition.tracks;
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
  const selectedClips = selectedClipIds.flatMap((id) => {
    const clip = composition.clips.find((item) => item.clipId === id);
    return clip === undefined ? [] : [clip];
  });
  const selectedClipsAvailable = selectedClips.length > 0 && selectedClips.length === selectedClipIds.length;
  const selectedClipsUnlocked = selectedClipsAvailable && selectedClips.every((clip) =>
    composition.tracks.some((track) => track.trackId === clip.trackId && !track.locked),
  );
  const canSplit = selectedClipsUnlocked && composition.clips.length + selectedClips.length <= 100 &&
    selectedClips.every((clip) => activeCursor.playheadFrame > clip.interval.startFrame && activeCursor.playheadFrame < clipEndFrame(clip));
  const transitionPair = selectedClips.length === 2 && selectedClipIds.length === 2
    ? [...selectedClips].sort((a, b) => a.interval.startFrame - b.interval.startFrame)
    : [];
  const canChooseTransition = transitionPair.length === 2 &&
    transitionPair[0].kind !== "audio" && transitionPair[1].kind !== "audio" &&
    transitionPair[0].trackId === transitionPair[1].trackId &&
    clipEndFrame(transitionPair[0]) === transitionPair[1].interval.startFrame;
  const audioSelectionId = activeCursor.selection?.kind === "clip" || activeCursor.selection?.kind === "volume_point"
    ? activeCursor.selection.targetId : null;
  const audioClip = composition.clips.find((clip) => clip.clipId === audioSelectionId &&
    (clip.kind === "audio" || (clip.kind === "video" && clip.embeddedAudio?.enabled === true)));
  const audioTrack = composition.tracks.find((track) => track.kind === "audio" &&
    track.trackId === (activeCursor.selection?.kind === "volume_point" ? audioSelectionId : activeCursor.selection === null ? activeView.selectedTrackId : null));
  const volumeTarget = audioClip !== undefined ? { clipId: audioClip.clipId }
    : audioTrack !== undefined ? { trackId: audioTrack.trackId } : null;
  const canAddVolumePoint = volumeTarget !== null && props.audioMixController.canAddVolumePointAtPlayhead(
    props.projectId, volumeTarget, activeCursor.playheadFrame,
  );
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
    if ((event.ctrlKey || event.metaKey) && ["c", "x"].includes(event.key.toLowerCase())) {
      setClipboardRevision((revision) => revision + 1);
    }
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
    const gestureId = globalThis.crypto.randomUUID();
    transitionDragRef.current = { kind, gestureId };
    event.dataTransfer.setData(TRANSITION_DRAG_KIND, kind);
    event.dataTransfer.setData(
      TRANSITION_DRAG_GESTURE,
      gestureId,
    );
    event.dataTransfer.effectAllowed = "copy";
  }

  function handleTransitionDragOver(
    event: React.DragEvent<HTMLDivElement>,
  ): void {
    const kind = transitionDragRef.current?.kind ?? transitionKindFromTransfer(event.dataTransfer);
    if (kind === null) {
      return;
    }

    event.preventDefault();
    const cutFrame = transitionPair.length === 2 ? clipEndFrame(transitionPair[0]) : null;
    const targetTrackId = event.currentTarget.dataset.trackId;
    if (cutFrame === null || targetTrackId !== transitionPair[0].trackId ||
      Math.abs(frameAtClientX(event.clientX) - cutFrame) * scale > 12) {
      event.dataTransfer.dropEffect = "none";
      props.editorUiState.setTransitionDropCandidate(props.projectId);
      setFeedback("Drop the transition at the cut between the selected clips.");
      return;
    }
    event.dataTransfer.dropEffect = "copy";
    const candidate = props.onTransitionDragOver({
      kind,
      cutFrame,
      trackId: targetTrackId,
    });
    setFeedback(candidate.feedback ?? null);
  }

  function handleTransitionDrop(
    event: React.DragEvent<HTMLDivElement>,
  ): void {
    const kind = transitionDragRef.current?.kind ?? transitionKindFromTransfer(event.dataTransfer);
    const gestureId = transitionDragRef.current?.gestureId ?? event.dataTransfer.getData(TRANSITION_DRAG_GESTURE);
    if (kind === null || gestureId.length === 0) {
      return;
    }

    event.preventDefault();
    const cutFrame = transitionPair.length === 2 ? clipEndFrame(transitionPair[0]) : null;
    const trackId = event.currentTarget.dataset.trackId;
    if (cutFrame === null || trackId !== transitionPair[0].trackId ||
      Math.abs(frameAtClientX(event.clientX) - cutFrame) * scale > 12) {
      props.editorUiState.setTransitionDropCandidate(props.projectId);
      setFeedback("Drop the transition at the cut between the selected clips.");
      return;
    }
    const result = props.onTransitionDrop({
      kind,
      cutFrame,
      gestureId,
      trackId,
    });
    props.editorUiState.setTransitionDropCandidate(props.projectId);
    reportCommandResult(result);
    if (result.accepted && result.transition !== undefined) {
      props.browserRuntimeEditor.selectTransition(props.projectId, result.transition.transitionId);
      setTransitionMenuOpen(false);
    }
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
        <IconButton icon={Undo2}
          type="button"
          onClick={() => props.compositionAuthoringController.undo(props.projectId)}
          disabled={!props.compositionAuthoringController.canUndo(props.projectId)}
          title="Undo the last composition edit"
        >
          Undo
        </IconButton>
        <IconButton icon={Redo2}
          type="button"
          onClick={() => props.compositionAuthoringController.redo(props.projectId)}
          disabled={!props.compositionAuthoringController.canRedo(props.projectId)}
          title="Redo the last undone composition edit"
        >
          Redo
        </IconButton>
        <IconButton icon={Scissors}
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
          disabled={!canSplit}
        >
          Cut
        </IconButton>
        <IconButton icon={Copy}
          type="button"
          onClick={() => {
            const result = props.compositionAuthoringController.copy({
              projectId: props.projectId,
              clipIds: selectedClipIds,
            });
            if (result.copied) {
              setClipboardRevision((revision) => revision + 1);
              setFeedback(null);
            } else {
              if (result.issue === undefined) {
                throw new Error("A rejected copy command must include its issue.");
              }
              setFeedback(result.issue.message);
            }
          }}
          disabled={!selectedClipsAvailable}
        >
          Copy
        </IconButton>
        <IconButton icon={ClipboardPaste}
          type="button"
          disabled={!props.compositionAuthoringController.canPasteAtPlayhead(props.projectId, activeCursor.playheadFrame)}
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
        </IconButton>
        <IconButton icon={Trash2}
          type="button"
          onClick={() =>
            reportCommandResult(
              props.compositionAuthoringController.delete({
                projectId: props.projectId,
                clipIds: selectedClipIds,
              }),
            )
          }
          disabled={!selectedClipsUnlocked}
        >
          Delete
        </IconButton>
        <IconButton icon={ListX}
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
          disabled={!selectedClipsUnlocked || selectedClips.length !== 1 || (selectedClip?.groupId !== undefined && composition.clips.some((clip) => clip.clipId !== selectedClip.clipId && clip.groupId === selectedClip.groupId && clip.trackId === selectedClip.trackId))}
        >
          Ripple delete
        </IconButton>
        <IconButton icon={Ungroup}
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
        </IconButton>
        <IconButton icon={Group}
          type="button"
          disabled={!selectedClipsAvailable || selectedClips.length < 2 || selectedClips.some((clip) => clip.groupId !== undefined)}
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
        </IconButton>
        <IconButton icon={AudioLines} type="button" disabled={!canAddVolumePoint} onClick={() => props.browserRuntimeEditor.onAddVolumePointClick()}>
          Add volume point
        </IconButton>
        <div className="timeline-transition-tools">
          <button ref={transitionButtonRef} type="button" disabled={!canChooseTransition} aria-expanded={canChooseTransition && transitionMenuOpen} onClick={() => setTransitionMenuOpen((open) => !open)}>Transitions</button>
          {canChooseTransition && transitionMenuOpen ? createPortal(
          <div ref={transitionMenuRef} className="timeline-transition-popup" role="group" aria-label="Transition types" style={{ left: transitionMenuPosition.left, top: transitionMenuPosition.top }}>
            {Object.values(VisualTransitionKindValue).map((kind) => (
              <IconButton icon={Blend}
                key={kind}
                type="button"
                visual={<TransitionThumbnail kind={kind} />}
                draggable
                title={transitionLabel(kind)}
                onClick={() => {
                  if (transitionPair.length !== 2) return;
                  const result = props.onTransitionDrop({
                    kind,
                    cutFrame: clipEndFrame(transitionPair[0]),
                    trackId: transitionPair[0].trackId,
                    gestureId: globalThis.crypto.randomUUID(),
                  });
                  reportCommandResult(result);
                  if (result.accepted && result.transition !== undefined) {
                    props.browserRuntimeEditor.selectTransition(props.projectId, result.transition.transitionId);
                    setTransitionMenuOpen(false);
                  }
                }}
                onDragStart={(event) => beginTransitionDrag(event, kind)}
                onDragEnd={() => {
                  transitionDragRef.current = null;
                  props.editorUiState.setTransitionDropCandidate(
                    props.projectId,
                  );
                }}
                className="transition-choice"
              >
                {transitionLabel(kind)}
              </IconButton>
            ))}
          </div>
          , document.body) : null}
        </div>
        <IconButton icon={Layers2} type="button" disabled={!props.compositionAuthoringController.canAddTrack(props.projectId)} onClick={() => handleAddTrack("visual")}>
          Add visual track
        </IconButton>
        <IconButton icon={AudioLines} type="button" disabled={!props.compositionAuthoringController.canAddTrack(props.projectId)} onClick={() => handleAddTrack("audio")}>
          Add audio track
        </IconButton>
        <IconButton icon={Captions} type="button" disabled={!composition.tracks.some((track) => track.kind === "visual" && !track.locked)} onClick={() => props.browserRuntimeEditor.openCaptionCreation(props.projectId, activeView.selectedTrackId)}>
          Add caption at playhead
        </IconButton>
        <IconButton icon={BookmarkPlus}
          type="button"
          onClick={addMarker}
          title="Add a view-only marker at the playhead"
        >
          Add marker
        </IconButton>
        <IconButton icon={BookmarkMinus}
          type="button"
          onClick={deleteSelectedMarker}
          disabled={activeCursor.selection?.kind !== "marker"}
        >
          Delete marker
        </IconButton>
        <IconButton icon={ZoomIn}
          type="button"
          onClick={() => handleZoom(1.25)}
          title="Zoom in"
        >
          +
        </IconButton>
        <IconButton icon={ZoomOut}
          type="button"
          onClick={() => handleZoom(0.8)}
          title="Zoom out"
        >
          −
        </IconButton>
        <IconButton icon={Maximize2} type="button" onClick={fitTimelineToComposition}>
          See it all
        </IconButton>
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

      <div className="timeline-feedback" role="status" aria-live="polite">
        {feedback !== null ? (
          <>
            <AlertTriangle aria-hidden="true" size={15} />
            <span title={feedback}>{feedback}</span>
          </>
        ) : sourceDragGuidance ? (
          <span>Drag onto a compatible timeline track and release to add.</span>
        ) : null}
      </div>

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
                    onPointerDown={(event) => event.stopPropagation()}
                    onPointerMove={(event) => event.stopPropagation()}
                    onPointerUp={(event) => event.stopPropagation()}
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
            const displayedClips = composition.clips;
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
                data-reorder-target={
                  trackReorderPreview !== null && trackReorderPreview.valid &&
                  trackReorderPreview.candidateTrackIds.indexOf(trackReorderPreview.trackId) === trackIndex &&
                  trackReorderPreview.trackId !== track.trackId
                }
                onPointerDownCapture={(event) => {
                  if (event.button !== 0 || !(event.target instanceof Element) ||
                    event.target.closest(".timeline-track-actions, .timeline-track-resize-handle, .timeline-track-name-input")) return;
                  props.editorUiState.setSelectedTrack(props.projectId, track.trackId);
                  if (!event.target.closest(".timeline-track-name, .timeline-clip, .timeline-transition, .timeline-transition-indicator, .timeline-volume-point, .timeline-fade-point")) {
                    props.editorUiState.setSelectionContext(props.projectId, null);
                  }
                }}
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
                  {renamingTrackId === track.trackId ? (
                    <input
                      className="timeline-track-name-input"
                      aria-label={`Rename ${track.name}`}
                      defaultValue={track.name}
                      autoFocus
                      onFocus={(event) => event.currentTarget.select()}
                      onPointerDown={(event) => event.stopPropagation()}
                      onKeyDown={(event) => {
                        event.stopPropagation();
                        if (event.key === "Enter") {
                          event.preventDefault();
                          event.currentTarget.blur();
                        } else if (event.key === "Escape") {
                          event.currentTarget.value = track.name;
                          event.currentTarget.blur();
                        }
                      }}
                      onBlur={(event) => {
                        const name = event.currentTarget.value.trim();
                        setRenamingTrackId(null);
                        if (name !== track.name) {
                          reportCommandResult(props.compositionAuthoringController.renameTrack({
                            projectId: props.projectId,
                            trackId: track.trackId,
                            name,
                          }));
                        }
                      }}
                    />
                  ) : <div
                    className="timeline-track-name"
                    role="button"
                    tabIndex={0}
                    aria-pressed={activeView.selectedTrackId === track.trackId}
                    aria-label={`Select or reorder ${track.name}, ${track.kind} track`}
                    title="Click to select, drag to reorder, or double-click to rename"
                    onDoubleClick={(event) => {
                      event.stopPropagation();
                      setRenamingTrackId(track.trackId);
                    }}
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
                      if (event.key === "F2") {
                        event.preventDefault();
                        event.stopPropagation();
                        setRenamingTrackId(track.trackId);
                      } else if (event.key === "Enter" || event.key === " ") {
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
                    <span className="timeline-track-name-text">{track.name}</span>
                    <span className="timeline-track-kind" title={track.kind === "audio" ? "Audio track" : "Visual track"} aria-hidden="true">
                      {track.kind === "audio" ? <AudioLines size={13} /> : <Layers2 size={13} />}
                    </span>
                  </div>}

                  <div className="timeline-track-actions" role="group" aria-label={`Track controls for ${track.name}`}>
                    <IconButton icon={ArrowUp}
                      type="button"
                      onPointerDown={(event) => event.stopPropagation()}
                      aria-label={`Move ${track.name} up`}
                      disabled={trackIndex === 0}
                      onClick={() => {
                        props.compositionAuthoringController.cancelTrackReorder(props.projectId);
                        setTrackReorderPreview(null);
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
                    </IconButton>
                    <IconButton icon={ArrowDown}
                      type="button"
                      onPointerDown={(event) => event.stopPropagation()}
                      aria-label={`Move ${track.name} down`}
                      disabled={trackIndex === composition.tracks.length - 1}
                      onClick={() => {
                        props.compositionAuthoringController.cancelTrackReorder(props.projectId);
                        setTrackReorderPreview(null);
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
                    </IconButton>
                    <IconButton icon={track.locked ? LockKeyholeOpen : LockKeyhole}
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
                    </IconButton>
                    <IconButton icon={track.muted ? VolumeX : Volume2}
                        type="button"
                        className="timeline-track-state-toggle"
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
                    </IconButton>
                    {track.kind === "visual" ? (
                      <IconButton icon={track.visible ? Eye : EyeOff}
                        type="button"
                        className="timeline-track-state-toggle"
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
                      </IconButton>
                    ) : null}
                    <IconButton icon={Trash2}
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
                    </IconButton>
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
                        data-grouped={clip.groupId !== undefined}
                        data-group-active={selectedGroupId !== null && clip.groupId === selectedGroupId}
                        data-primary={selectedClipId === clip.clipId}
                        aria-label={`${clip.kind} clip ${trackClipLabel(clip, props.sourceCollection.sources)}`}
                        aria-selected={selected}
                        aria-invalid={
                          isGestureCandidate && !clipGesturePreview?.valid
                        }
                        title={`${clip.kind}: ${trackClipLabel(clip, props.sourceCollection.sources)} · ${frameTimecode(clip.interval.startFrame, frameRate)}–${frameTimecode(clipEndFrame(clip), frameRate)}`}
                        onClick={(event) => {
                          const suppressSeek = event.detail !== 0 && suppressClipClickSeekRef.current === clip.clipId;
                          suppressClipClickSeekRef.current = null;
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
                          } else {
                            props.browserRuntimeEditor.selectTimelineClip(
                              props.projectId,
                              clip.clipId,
                            );
                          }
                          if (!suppressSeek) void props.browserRuntimeEditor.seek(props.projectId, clip.interval.startFrame);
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
                          suppressClipClickSeekRef.current = null;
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
                            startX: event.clientX,
                            startY: event.clientY,
                            isTrim: event.target instanceof Element && event.target.closest("[data-trim-edge]") !== null,
                            moved: false,
                            label: clip.kind === "caption"
                              ? clip.visual.text
                              : trackClipLabel(clip, props.sourceCollection.sources),
                            thumbnail: clip.kind === "caption" ? undefined :
                              [...document.querySelectorAll<HTMLElement>("[data-source-id]")]
                                .find((item) => item.dataset.sourceId === clip.sourceId)
                                ?.querySelector("img")?.src,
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

                          gesture.moved ||= Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) >= 4;
                          if (!gesture.isTrim && gesture.moved) {
                            setDragGhost({ x: event.clientX, y: event.clientY, label: gesture.label, thumbnail: gesture.thumbnail });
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
                          } else {
                            setClipGesturePreview(null);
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

                          if (gesture.moved) suppressClipClickSeekRef.current = gesture.clipId;
                          clipGestureRef.current = null;
                          setDragGhost(null);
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
                          setDragGhost(null);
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
                        <span>{trackClipLabel(clip, props.sourceCollection.sources)}</span>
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

                  {track.kind === "audio" ? (
                    <TimelineVolumeEnvelope
                      key={`track-${track.trackId}`}
                      projectId={props.projectId}
                      target={{ trackId: track.trackId }}
                      points={track.envelopePoints}
                      startFrame={0}
                      durationSeconds={Math.max(1, extent.endFrame / fps, ...track.envelopePoints.map((point) => point.timeSeconds))}
                      fps={fps} scale={scale} rowHeight={rowHeight} timelineWidth={timelineWidth}
                      locked={track.locked} selection={activeCursor.selection}
                      audioMixController={props.audioMixController} editorUiState={props.editorUiState} onFeedback={setFeedback}
                    />
                  ) : null}
                  {trackClips.map((clip) => {
                    const points = clip.kind === "audio" ? clip.mix.envelopePoints
                      : clip.kind === "video" && clip.embeddedAudio?.enabled ? clip.embeddedAudio.mix.envelopePoints
                      : null;
                    if (points === null) return null;
                    return (
                      <TimelineVolumeEnvelope
                        key={`clip-${clip.clipId}`}
                        projectId={props.projectId} target={{ clipId: clip.clipId }} points={points}
                        startFrame={clip.interval.startFrame} durationSeconds={clip.interval.durationFrames / fps}
                        fps={fps} scale={scale} rowHeight={rowHeight} timelineWidth={timelineWidth}
                        locked={track.locked} selection={activeCursor.selection}
                        audioMixController={props.audioMixController} editorUiState={props.editorUiState} onFeedback={setFeedback}
                      />
                    );
                  })}

                  {trackClips.map((clip) => clip.kind !== "audio" &&
                    (clip.visual.fadeInFrames > 0 || clip.visual.fadeOutFrames > 0) ? (
                    <TimelineFadeHandles key={`fade-${clip.clipId}`} projectId={props.projectId}
                      clip={clip} locked={track.locked} scale={scale} rowHeight={rowHeight}
                      compositionState={props.compositionState} editorUiState={props.editorUiState}
                      controller={props.compositionAuthoringController} onFeedback={setFeedback} />
                  ) : null)}

                  {clipGesturePreview?.candidate.clips.filter((candidate) => {
                    const original = composition.clips.find((item) => item.clipId === candidate.clipId);
                    return candidate.trackId === track.trackId && original !== undefined &&
                      (original.trackId !== candidate.trackId ||
                        original.interval.startFrame !== candidate.interval.startFrame ||
                        original.interval.durationFrames !== candidate.interval.durationFrames);
                  }).map((candidate) => (
                    <div
                      key={`clip-preview-${candidate.clipId}`}
                      className="timeline-clip-candidate"
                      data-valid={clipGesturePreview.valid}
                      style={{
                        left: candidate.interval.startFrame * scale,
                        width: Math.max(3, candidate.interval.durationFrames * scale),
                        height: Math.max(8, rowHeight - 6),
                      }}
                    >
                      {candidate.kind === "caption" ? candidate.visual.text :
                        trackClipLabel(candidate, props.sourceCollection.sources)}
                    </div>
                  ))}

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
                        <button
                          key={`transition-${transition.transitionId}`}
                          type="button"
                          className="timeline-transition-indicator"
                          aria-label={`${transition.kind} transition`}
                          aria-pressed={activeCursor.selection?.kind === "transition" && activeCursor.selection.targetId === transition.transitionId}
                          title={`${transition.kind}, ${transition.durationFrames} frames`}
                          onPointerDown={(event) => event.stopPropagation()}
                          onClick={(event) => {
                            event.stopPropagation();
                            props.browserRuntimeEditor.selectTransition(props.projectId, transition.transitionId);
                          }}
                          style={{
                            position: "absolute",
                            left: (incomingClip.interval.startFrame - Math.floor(transition.durationFrames / 2)) * scale,
                            bottom: 0,
                            height: 8,
                            width: Math.max(
                              4,
                              transition.durationFrames * scale,
                            ),
                            minHeight: 0,
                            padding: 0,
                            border: 0,
                            borderRadius: 0,
                            backgroundColor: activeCursor.selection?.kind === "transition" && activeCursor.selection.targetId === transition.transitionId ? "#f5c542" : "#bd83e8",
                            cursor: "pointer",
                            zIndex: 5,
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
          <IconButton icon={Trash2} type="button" onClick={confirmTrackRemoval}>
            Remove track
          </IconButton>
          <IconButton icon={X}
            type="button"
            onClick={() => setPendingTrackRemoval(null)}
          >
            Cancel
          </IconButton>
        </section>
      ) : null}

      {dragGhost !== null ? createPortal(
        <div className="timeline-drag-ghost" aria-hidden="true" style={{ left: dragGhost.x + 12, top: dragGhost.y + 12 }}>
          {dragGhost.thumbnail ? <img src={dragGhost.thumbnail} alt="" /> : <Layers2 size={18} />}
          <span>{dragGhost.label}</span>
        </div>,
        document.body,
      ) : null}
      {timelineConflict?.projectId === props.projectId ? createPortal(
        <div
          ref={conflictMenuRef}
          className="timeline-conflict-popup"
          role="dialog"
          aria-label="Resolve overlapping clips"
          style={{ left: conflictMenuPosition.left, top: conflictMenuPosition.top }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              props.compositionAuthoringController.cancelTimelineConflict();
            }
          }}
        >
          <strong>Clips overlap</strong>
          {([
            ["move", "Move existing and later clips on this track"],
            ["split", "Split existing clip and shift this track"],
            ["replace", "Replace overlapped portion"],
          ] as const).filter(([choice]) => choice !== "split" || timelineConflict.canSplit).map(([choice, label], index) => (
            <button key={choice} type="button" autoFocus={index === 0} onClick={() => {
              const result = props.compositionAuthoringController.resolveTimelineConflict(choice);
              if (!result.accepted) {
                setConflictFeedback(result.issue?.message ?? "The conflict could not be resolved.");
              } else {
                setFeedback(null);
                props.browserRuntimeEditor.onTimelineConflictResolved(props.projectId, timelineConflict.commandKind);
                if (result.createdClipIds?.length === 1) {
                  props.editorUiState.setSelectionContext(props.projectId, { kind: "clip", targetId: result.createdClipIds[0] });
                }
              }
            }}>{label}</button>
          ))}
          <button type="button" onClick={() => props.compositionAuthoringController.cancelTimelineConflict()}>Cancel</button>
          {conflictFeedback === null ? null : <span role="alert">{conflictFeedback}</span>}
        </div>, document.body,
      ) : null}
    </section>
  );
}

/*  */
