import { IconButton } from "../../shared/icon-button";
import { AudioLines, Check, MinusCircle } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

import type { BrowserRuntimeIssue } from "../../../contracts/httpTransport";
import type { SourceWaveformTransportResponse } from "../../../contracts/transport/media";
import type {
  AudioClipMixProperties,
  AudioEnvelopePoint,
  TimelineClipEntity,
  TimelineTrackEntity,
} from "../../../types/domain";
import type { EditorSelection } from "../../../state/browserState";
import { AudioMixController } from "../../../controllers/editor/audio-mix-controller";
import { CompositionAuthoringController } from "../../../controllers/editor/composition-authoring-controller";
import { EditorCompositionState } from "../../../state/editor/editor-composition-state";
import { EditorUiState } from "../../../state/editor/editor-ui-state";
import { InspectorDraftState } from "../../../state/editor/inspector-draft-state";
import { SourceWaveformQuery } from "../../../queries/media/source-waveform-query";

type AudioClip = Extract<TimelineClipEntity, { kind: "audio" }>;
type VideoClip = Extract<TimelineClipEntity, { kind: "video" }>;
type AudioTrack = Extract<TimelineTrackEntity, { kind: "audio" }>;

type AudioEditingTarget =
  | { kind: "clip"; clipId: string }
  | { kind: "track"; trackId: string };

type AudioEditingTargetBinding =
  | {
      selectionContext: EditorSelection;
      target: AudioEditingTarget;
    }
  | {
      selectedTrackId: string;
      target: { kind: "track"; trackId: string };
    };

type ActiveAudioTarget =
  | { kind: "audio_clip"; clip: AudioClip }
  | { kind: "audio_track"; track: AudioTrack }
  | { kind: "embedded_video"; clip: VideoClip };

type AudioCommandOutcome = {
  accepted: boolean;
  issue?: BrowserRuntimeIssue;
};

export interface AudioEditingSurfaceProps {
  projectId: string;
  selectionContext: EditorSelection | null;
  audioTarget?: AudioEditingTargetBinding | null;
  audioMixController: AudioMixController;
  compositionAuthoringController: CompositionAuthoringController;
  inspectorDraftState: InspectorDraftState;
  sourceWaveformQuery: SourceWaveformQuery;
  compositionState: EditorCompositionState;
  uiState: EditorUiState;
}

function issue(code: string, message: string): BrowserRuntimeIssue {
  return { code, message };
}

function sameSelection(
  left: EditorSelection | null,
  right: EditorSelection | null,
): boolean {
  if (left === null || right === null || left.kind !== right.kind) {
    return left === right;
  }

  if (left.kind === "volume_point" && right.kind === "volume_point") {
    return (
      left.targetId === right.targetId &&
      left.pointId === right.pointId
    );
  }

  return left.targetId === right.targetId;
}

function sameAudioEditingTargetBinding(
  left: AudioEditingTargetBinding | null | undefined,
  right: AudioEditingTargetBinding | null | undefined,
): boolean {
  if (left == null || right == null) {
    return left == null && right == null;
  }

  if ("selectedTrackId" in left) {
    return (
      "selectedTrackId" in right &&
      left.selectedTrackId === right.selectedTrackId &&
      left.target.trackId === right.target.trackId
    );
  }

  if ("selectedTrackId" in right) {
    return false;
  }

  const sameTarget =
    left.target.kind === right.target.kind &&
    (left.target.kind === "clip"
      ? right.target.kind === "clip" &&
        left.target.clipId === right.target.clipId
      : right.target.kind === "track" &&
        left.target.trackId === right.target.trackId);

  return sameSelection(left.selectionContext, right.selectionContext) && sameTarget;
}

function reassessComposition(
  selectionContext: EditorSelection | null,
  binding: AudioEditingTargetBinding | null | undefined,
  selectedTrackId: string | null,
  clips: readonly TimelineClipEntity[],
  tracks: readonly TimelineTrackEntity[],
): ActiveAudioTarget | null {
  if (binding === undefined || binding === null) {
    return null;
  }

  if ("selectedTrackId" in binding) {
    //  Track activation uses the existing selected-track projection when no object is selected.
    if (
      selectionContext !== null ||
      selectedTrackId !== binding.selectedTrackId ||
      binding.target.trackId !== binding.selectedTrackId
    ) {
      return null;
    }
  } else if (
    selectionContext === null ||
    !sameSelection(selectionContext, binding.selectionContext)
  ) {
    //  Object targets are accepted only when the binding explicitly ties them to this selection.
    return null;
  }

  const target = binding.target;
  if (target.kind === "clip") {
    const clip = clips.find(
      (candidate) => candidate.clipId === target.clipId,
    );

    if (clip === undefined) {
      return null;
    }

    if (clip.kind === "audio") {
      return { kind: "audio_clip", clip };
    }

    if (clip.kind === "video" && clip.embeddedAudio?.enabled === true) {
      return { kind: "embedded_video", clip };
    }

    return null;
  }

  const track = tracks.find(
    (candidate) => candidate.trackId === target.trackId,
  );

  return track?.kind === "audio"
    ? { kind: "audio_track", track }
    : null;
}

function sameAudioTarget(
  left: ActiveAudioTarget | null,
  right: ActiveAudioTarget | null,
): boolean {
  if (left === null || right === null || left.kind !== right.kind) {
    return left === right;
  }

  if (left.kind === "audio_track" && right.kind === "audio_track") {
    return left.track.trackId === right.track.trackId;
  }

  if (left.kind === "audio_clip" && right.kind === "audio_clip") {
    return left.clip.clipId === right.clip.clipId;
  }

  return (
    left.kind === "embedded_video" &&
    right.kind === "embedded_video" &&
    left.clip.clipId === right.clip.clipId
  );
}

function requireRejectedIssue(
  result: AudioCommandOutcome,
): BrowserRuntimeIssue {
  if (result.issue === undefined) {
    throw new TypeError(
      "A rejected audio operation must include its issue.",
    );
  }

  return result.issue;
}

function sameEnvelopePoints(
  left: readonly AudioEnvelopePoint[],
  right: readonly AudioEnvelopePoint[],
): boolean {
  return (
    left.length === right.length &&
    left.every((point, index) => {
      const other = right[index];
      return (
        point.pointId === other.pointId &&
        point.timeSeconds === other.timeSeconds &&
        point.gainPercent === other.gainPercent
      );
    })
  );
}

function clipDurationSeconds(
  clip: TimelineClipEntity,
  frameRate: number,
): number {
  return clip.interval.durationFrames / frameRate;
}

function audioClipSourceInterval(
  clip: AudioClip | VideoClip,
  durationSeconds: number,
): { startSeconds: number; endSeconds: number } {
  return {
    startSeconds: clip.sourceStartSeconds,
    endSeconds:
      clip.sourceStartSeconds + durationSeconds * clip.playbackSpeed,
  };
}

function envelopePointsForDisplay(
  points: readonly AudioEnvelopePoint[],
  durationSeconds: number,
): string {
  const ordered = [...points].sort(
    (left, right) => left.timeSeconds - right.timeSeconds,
  );
  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  const displayPoints = [
    {
      timeSeconds: 0,
      gainPercent:
        first === undefined || first.timeSeconds > 0
          ? first?.gainPercent ?? 100
          : first.gainPercent,
    },
    ...ordered.filter(
      (point) =>
        point.timeSeconds >= 0 &&
        point.timeSeconds <= durationSeconds,
    ),
    {
      timeSeconds: durationSeconds,
      gainPercent:
        last === undefined || last.timeSeconds < durationSeconds
          ? last?.gainPercent ?? 100
          : last.gainPercent,
    },
  ];

  return displayPoints
    .map((point) => {
      const x = (point.timeSeconds / durationSeconds) * 100;
      const y = 100 - point.gainPercent;
      return `${x},${y}`;
    })
    .join(" ");
}

function renderConfirmedWaveform(
  requestedSourceId: string,
  waveform: SourceWaveformTransportResponse,
  isStale: boolean,
  sourceInterval: { startSeconds: number; endSeconds: number },
): ReactNode {
  //  Only a fresh successful response for the requested source is rendered.
  if (waveform.source_id !== requestedSourceId) {
    throw new TypeError(
      "Waveform response does not match the requested source.",
    );
  }

  if (waveform.representation_type !== "waveform") {
    throw new TypeError(
      'Waveform response must have representation_type "waveform".',
    );
  }

  if (isStale) {
    return <p role="status">Waveform is being refreshed.</p>;
  }

  const intervalStart = waveform.source_time_interval.start_seconds;
  const intervalEnd = waveform.source_time_interval.end_seconds;

  if (
    !Number.isFinite(intervalStart) ||
    !Number.isFinite(intervalEnd) ||
    intervalEnd <= intervalStart
  ) {
    throw new RangeError("Waveform source-time interval is invalid.");
  }

  if (waveform.samples.length === 0) {
    return <p role="status">No waveform samples are available.</p>;
  }

  const visibleStart = Math.max(
    intervalStart,
    sourceInterval.startSeconds,
  );
  const visibleEnd = Math.min(intervalEnd, sourceInterval.endSeconds);

  if (visibleEnd <= visibleStart) {
    return (
      <p role="status">
        Waveform data does not cover this clip’s source interval.
      </p>
    );
  }

  const maximumMagnitude = Math.max(
    ...waveform.samples.map((sample) => Math.abs(sample)),
  );
  const sampleTime = (index: number): number =>
    waveform.samples.length === 1
      ? (intervalStart + intervalEnd) / 2
      : intervalStart +
        (index / (waveform.samples.length - 1)) *
          (intervalEnd - intervalStart);
  const sampleValueAt = (timeSeconds: number): number => {
    if (waveform.samples.length === 1) {
      return waveform.samples[0];
    }

    const position =
      ((timeSeconds - intervalStart) / (intervalEnd - intervalStart)) *
      (waveform.samples.length - 1);
    const leftIndex = Math.floor(position);
    const rightIndex = Math.min(
      waveform.samples.length - 1,
      leftIndex + 1,
    );
    const fraction = position - leftIndex;

    return (
      waveform.samples[leftIndex] * (1 - fraction) +
      waveform.samples[rightIndex] * fraction
    );
  };
  const times = [
    visibleStart,
    ...waveform.samples
      .map((_sample, index) => sampleTime(index))
      .filter((time) => time > visibleStart && time < visibleEnd),
    visibleEnd,
  ];
  const points = times
    .map((timeSeconds) => {
      const x =
        ((timeSeconds - visibleStart) / (visibleEnd - visibleStart)) * 100;
      const value = sampleValueAt(timeSeconds);
      const y =
        maximumMagnitude === 0
          ? 16
          : 16 - (value / maximumMagnitude) * 15;

      return `${x},${y}`;
    })
    .join(" ");

  return (
    <svg
      aria-label={`Source waveform for ${requestedSourceId}`}
      className="audio-source-waveform"
      role="img"
      viewBox="0 0 100 32"
      preserveAspectRatio="none"
    >
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth="1"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

function SourceWaveform({
  query,
  sourceId,
  sourceInterval,
}: {
  query: SourceWaveformQuery;
  sourceId: string;
  sourceInterval: { startSeconds: number; endSeconds: number };
}): JSX.Element {
  const result = query.subscribe(sourceId);

  if (result.isError) {
    return <p role="status">{result.error.message}</p>;
  }

  if (!result.isSuccess) {
    return <p role="status">Loading waveform…</p>;
  }

  if (!result.isFetchedAfterMount) {
    return <p role="status">Refreshing waveform…</p>;
  }

  return (
    <div className="audio-source-waveform-container">
      {renderConfirmedWaveform(
        sourceId,
        result.data,
        result.isStale,
        sourceInterval,
      )}
    </div>
  );
}

function EnvelopeEditor({
  projectId,
  target,
  points,
  durationSeconds,
  selectedPointId,
  audioMixController,
  onIssue,
  onSelectPoint,
  onDeletePoint,
}: {
  projectId: string;
  target: { kind: "clip" | "track"; id: string };
  points: AudioEnvelopePoint[];
  durationSeconds: number;
  selectedPointId: string | null;
  audioMixController: AudioMixController;
  onIssue(value: BrowserRuntimeIssue | null): void;
  onSelectPoint(pointId: string): void;
  onDeletePoint(pointId: string): void;
}): JSX.Element {
  const areaRef = useRef<HTMLDivElement>(null);
  const activeGesture = useRef<{
    pointerId: number;
    pointId: string;
    target: { clipId?: string; trackId?: string };
    startX: number;
    startY: number;
    moved: boolean;
    startingPoints: AudioEnvelopePoint[];
  } | null>(null);
  const [gesturePreview, setGesturePreview] = useState<{
    targetId: string;
    pointId: string;
    startingPoints: AudioEnvelopePoint[];
    candidatePoints: AudioEnvelopePoint[];
  } | null>(null);

  const controllerTarget =
    target.kind === "clip"
      ? { clipId: target.id }
      : { trackId: target.id };

  useEffect(
    () => () => {
      if (activeGesture.current !== null) {
        audioMixController.cancelVolumePointGesture(projectId);
      }
    },
    [audioMixController, projectId],
  );

  const currentGesturePreview =
    gesturePreview !== null &&
    gesturePreview.targetId === target.id &&
    sameEnvelopePoints(gesturePreview.startingPoints, points)
      ? gesturePreview
      : null;
  const displayPoints = currentGesturePreview?.candidatePoints ?? points;
  const activePreview = currentGesturePreview;
  const previewPoint =
    activePreview === null
      ? undefined
      : activePreview.candidatePoints.find(
          (point) => point.pointId === activePreview.pointId,
        );

  const reportOutcome = (result: AudioCommandOutcome): boolean => {
    if (result.accepted) {
      onIssue(null);
      return true;
    }

    onIssue(requireRejectedIssue(result));
    return false;
  };

  const beginGesture = (
    event: ReactPointerEvent<HTMLElement>,
    pointId: string | undefined,
  ): void => {
    if (activeGesture.current !== null || areaRef.current === null) {
      return;
    }

    const bounds = areaRef.current.getBoundingClientRect();
    const result = audioMixController.handleVolumePointGesture(
      "begin",
      projectId,
      controllerTarget,
      pointId,
      { clientX: event.clientX, clientY: event.clientY },
      bounds,
    );

    if (!reportOutcome(result)) {
      return;
    }

    if (result.pointId === undefined || result.candidatePoints === undefined) {
      throw new TypeError(
        "An accepted envelope gesture must include its candidate point and envelope.",
      );
    }

    activeGesture.current = {
      pointerId: event.pointerId,
      pointId: result.pointId,
      target: controllerTarget,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      startingPoints: points.map((point) => ({ ...point })),
    };
    setGesturePreview({
      targetId: target.id,
      pointId: result.pointId,
      startingPoints: points.map((point) => ({ ...point })),
      candidatePoints: result.candidatePoints,
    });
    onSelectPoint(result.pointId);
    areaRef.current.setPointerCapture(event.pointerId);
    event.preventDefault();
  };

  const updateGesture = (
    event: ReactPointerEvent<HTMLDivElement>,
  ): void => {
    const active = activeGesture.current;

    if (active === null || active.pointerId !== event.pointerId) {
      return;
    }

    active.moved ||= Math.hypot(
      event.clientX - active.startX,
      event.clientY - active.startY,
    ) >= 3;

    if (areaRef.current === null) {
      return;
    }

    const result = audioMixController.handleVolumePointGesture(
      "update",
      projectId,
      active.target,
      active.pointId,
      { clientX: event.clientX, clientY: event.clientY },
      areaRef.current.getBoundingClientRect(),
    );

    if (!reportOutcome(result)) {
      return;
    }

    if (result.candidatePoints === undefined) {
      throw new TypeError(
        "An accepted envelope gesture update must include its candidate envelope.",
      );
    }

    setGesturePreview({
      targetId: target.id,
      pointId: active.pointId,
      startingPoints: active.startingPoints,
      candidatePoints: result.candidatePoints,
    });
  };

  const finishGesture = (
    event: ReactPointerEvent<HTMLDivElement>,
  ): void => {
    const active = activeGesture.current;

    if (active === null || active.pointerId !== event.pointerId) {
      return;
    }

    activeGesture.current = null;
    setGesturePreview(null);

    if (areaRef.current === null) {
      audioMixController.cancelVolumePointGesture(projectId);
      return;
    }

    const bounds = areaRef.current.getBoundingClientRect();
    const result = audioMixController.handleVolumePointGesture(
      active.moved ? "commit" : "cancel",
      projectId,
      active.target,
      active.pointId,
      { clientX: event.clientX, clientY: event.clientY },
      bounds,
    );

    reportOutcome(result);
  };

  const cancelGesture = (
    event: ReactPointerEvent<HTMLDivElement>,
  ): void => {
    const active = activeGesture.current;

    if (active === null || active.pointerId !== event.pointerId) {
      return;
    }

    activeGesture.current = null;
    setGesturePreview(null);
    audioMixController.cancelVolumePointGesture(projectId);
    onIssue(null);
  };

  const addPointFromDoubleClick = (
    event: ReactPointerEvent<HTMLDivElement>,
  ): void => {
    event.preventDefault();
    onIssue(null);
    const result = audioMixController.addVolumePointFromPointer(
      projectId,
      controllerTarget,
      event.currentTarget.getBoundingClientRect(),
      { clientX: event.clientX, clientY: event.clientY },
    );

    if (result.accepted) {
      if (result.pointId === undefined) {
        throw new TypeError(
          "An accepted envelope-point addition must include its point identity.",
        );
      }
      onSelectPoint(result.pointId);
      return;
    }

    onIssue(requireRejectedIssue(result));
  };

  const onEnvelopeKeyDown = (
    event: React.KeyboardEvent<HTMLDivElement>,
  ): void => {
    if (event.key === "Escape" && activeGesture.current !== null) {
      //  Escape cancels the in-progress audio-envelope gesture without committing it.
      activeGesture.current = null;
      setGesturePreview(null);
      audioMixController.cancelVolumePointGesture(projectId);
      onIssue(null);
      event.preventDefault();
      return;
    }

    if (event.key === "Delete" && selectedPointId !== null) {
      //  Delete removes only the currently selected envelope point.
      event.preventDefault();
      onDeletePoint(selectedPointId);
    }
  };

  const pointStyle = (point: AudioEnvelopePoint): CSSProperties => ({
    left: `${(point.timeSeconds / durationSeconds) * 100}%`,
    top: `${100 - point.gainPercent}%`,
  });

  return (
    <div
      ref={areaRef}
      className="audio-envelope-editor"
      role="group"
      aria-label={`${target.kind} volume envelope`}
      tabIndex={0}
      onPointerDown={(event) => {
        const interactiveTarget =
          event.target instanceof Element
            ? event.target.closest("button, summary, details")
            : null;
        if (interactiveTarget === null) {
          beginGesture(event, undefined);
        }
      }}
      onPointerMove={updateGesture}
      onPointerUp={finishGesture}
      onPointerCancel={cancelGesture}
      onDoubleClick={addPointFromDoubleClick}
      onKeyDown={onEnvelopeKeyDown}
    >
      <svg
        aria-label="Volume envelope"
        className="audio-envelope-line"
        role="img"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
      >
        <polyline
          points={envelopePointsForDisplay(displayPoints, durationSeconds)}
          fill="none"
          stroke="currentColor"
          strokeWidth="1"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {displayPoints.map((point) => (
        <div
          className="audio-envelope-point-control"
          key={point.pointId}
          style={pointStyle(point)}
        >
          <button
            type="button"
            aria-label={`Volume point at ${point.timeSeconds} seconds, ${point.gainPercent} percent gain`}
            aria-pressed={selectedPointId === point.pointId}
            onClick={() => onSelectPoint(point.pointId)}
            onPointerDown={(event) => {
              event.stopPropagation();
              beginGesture(event, point.pointId);
            }}
          />
          <details>
            <summary aria-label="Volume point actions">⋯</summary>
            <IconButton icon={MinusCircle}
              type="button"
              onClick={() => {
                //  The point menu deletes only the named point on its validated target.
                onDeletePoint(point.pointId);
              }}
            >
              Delete point
            </IconButton>
          </details>
        </div>
      ))}
      {previewPoint !== undefined && (
        <output aria-live="polite">
          Candidate volume:{" "}
          {previewPoint.timeSeconds.toFixed(2)}s,{" "}
          {previewPoint.gainPercent}% gain
        </output>
      )}
    </div>
  );
}

export function AudioEditingSurface(
  props: AudioEditingSurfaceProps,
): JSX.Element {
  const projection = props.compositionState.useProjectProjection(
    props.projectId,
  );
  const cursor = props.uiState.useCursor(props.projectId);
  const view = props.uiState.useView(props.projectId);
  const inspectorProjection = props.inspectorDraftState.useProjection();
  const [localIssue, setLocalIssue] =
    useState<BrowserRuntimeIssue | null>(null);
  const [selectedPointId, setSelectedPointId] = useState<string | null>(null);
  const [detachTrackId, setDetachTrackId] = useState("");
  const previousSelection = useRef<EditorSelection | null>(
    props.selectionContext,
  );
  const previousAudioTarget = useRef(props.audioTarget);
  const previousSelectedTrackId = useRef(view?.selectedTrackId ?? null);

  useEffect(() => {
    const selectionChanged = !sameSelection(
      previousSelection.current,
      props.selectionContext,
    );
    const targetChanged = !sameAudioEditingTargetBinding(
      previousAudioTarget.current,
      props.audioTarget,
    );
    const selectedTrackId = view?.selectedTrackId ?? null;
    const selectedTrackChanged =
      previousSelectedTrackId.current !== selectedTrackId;

    if (selectionChanged || targetChanged || selectedTrackChanged) {
      //  A changed selection or target invalidates point and gesture state tied to the prior context.
      props.audioMixController.cancelVolumePointGesture(props.projectId);
      setSelectedPointId(null);
      setLocalIssue(null);
    }
    previousSelection.current = props.selectionContext;
    previousAudioTarget.current = props.audioTarget;
    previousSelectedTrackId.current = selectedTrackId;
  }, [
    props.audioMixController,
    props.audioTarget,
    props.projectId,
    props.selectionContext,
    view?.selectedTrackId,
  ]);

  if (
    projection === null ||
    projection.projectId !== props.projectId ||
    cursor === null ||
    cursor.projectId !== props.projectId ||
    view === null ||
    view.projectId !== props.projectId
  ) {
    return (
      <section
        className="audio-editing-surface"
        aria-label="Audio editing"
      >
        <p role="status">Open a project to edit its audio.</p>
      </section>
    );
  }

  const activeTarget = reassessComposition(
    props.selectionContext,
    props.audioTarget,
    view.selectedTrackId,
    projection.workingComposition.clips,
    projection.workingComposition.tracks,
  );

  const audioClipDraft =
    activeTarget?.kind === "audio_clip" &&
    inspectorProjection.draft?.kind === "audio_clip" &&
    inspectorProjection.draft.projectId === props.projectId &&
    inspectorProjection.draft.clipId === activeTarget.clip.clipId
      ? inspectorProjection.draft
      : null;

  const ensureCurrentProject = (): boolean => {
    const currentProjection =
      props.compositionState.getProjectProjection(props.projectId);
    const currentCursor = props.uiState.getCursor(props.projectId);
    const currentView = props.uiState.getView(props.projectId);
    const currentActiveTarget =
      currentProjection === null || currentCursor === null || currentView === null
        ? null
        : reassessComposition(
            currentCursor.selection,
            props.audioTarget,
            currentView.selectedTrackId,
            currentProjection.workingComposition.clips,
            currentProjection.workingComposition.tracks,
          );

    if (
      props.compositionState.getActiveProjectId() !== props.projectId ||
      currentProjection === null ||
      currentProjection.projectId !== props.projectId ||
      currentCursor === null ||
      currentCursor.projectId !== props.projectId ||
      currentView === null ||
      currentView.projectId !== props.projectId ||
      !sameSelection(currentCursor.selection, props.selectionContext) ||
      currentView.selectedTrackId !== view.selectedTrackId ||
      !sameAudioTarget(activeTarget, currentActiveTarget)
    ) {
      setLocalIssue(
        issue(
          "audio_project_unavailable",
          "The active project or audio selection changed. Re-select an audio target.",
        ),
      );
      return false;
    }

    return true;
  };

  const applyOutcome = (result: AudioCommandOutcome): boolean => {
    if (result.accepted) {
      setLocalIssue(null);
      return true;
    }

    setLocalIssue(requireRejectedIssue(result));
    return false;
  };

  const updateAudioDraft = (
    field: "gainPercent" | "muted" | "fadeInSeconds" | "fadeOutSeconds",
    value: number | boolean,
  ): boolean => {
    if (audioClipDraft === null) {
      return false;
    }

    const values: Partial<AudioClipMixProperties> = {
      ...audioClipDraft.values,
    };

    switch (field) {
      case "gainPercent":
        if (typeof value !== "number") {
          throw new TypeError("Audio gain draft must be numeric.");
        }
        values.gainPercent = value;
        break;
      case "muted":
        if (typeof value !== "boolean") {
          throw new TypeError("Audio mute draft must be boolean.");
        }
        values.muted = value;
        break;
      case "fadeInSeconds":
        if (typeof value !== "number") {
          throw new TypeError("Audio fade draft must be numeric.");
        }
        values.fadeInSeconds = value;
        break;
      case "fadeOutSeconds":
        if (typeof value !== "number") {
          throw new TypeError("Audio fade draft must be numeric.");
        }
        values.fadeOutSeconds = value;
        break;
    }

    props.inspectorDraftState.setInspectorDraft({
      ...audioClipDraft,
      values,
    });
    setLocalIssue(null);
    return true;
  };

  const onGainChange = (
    clipId: string,
    gainPercent: number,
  ): void => {
    //  Gain changes are either retained in the matching inspector draft or delegated to the audio controller.
    if (!ensureCurrentProject()) {
      return;
    }

    if (audioClipDraft !== null && updateAudioDraft("gainPercent", gainPercent)) {
      return;
    }

    applyOutcome(props.audioMixController.setGain(clipId, gainPercent));
  };

  const onMuteChange = (
    clipId: string,
    muted: boolean,
  ): void => {
    //  Clip mute is independent of the audio track's mute state.
    if (!ensureCurrentProject()) {
      return;
    }

    if (audioClipDraft !== null && updateAudioDraft("muted", muted)) {
      return;
    }

    applyOutcome(
      props.audioMixController.setMute(props.projectId, clipId, muted),
    );
  };

  const onFadeChange = (
    clipId: string,
    fadeEdge: string,
    durationSeconds: number,
  ): void => {
    //  The controller validates the fade edge, duration, and clip bounds.
    if (!ensureCurrentProject()) {
      return;
    }

    if (
      audioClipDraft !== null &&
      (fadeEdge === "fadeIn" || fadeEdge === "fadeOut") &&
      updateAudioDraft(
        fadeEdge === "fadeIn" ? "fadeInSeconds" : "fadeOutSeconds",
        durationSeconds,
      )
    ) {
      return;
    }

    applyOutcome(
      props.audioMixController.setFade(
        props.projectId,
        clipId,
        fadeEdge,
        durationSeconds,
      ),
    );
  };

  const onAddVolumePointAtPlayhead = (): void => {
    //  Add volume point uses the existing project-scoped playhead.
    if (!ensureCurrentProject() || activeTarget === null) {
      return;
    }

    const target =
      activeTarget.kind === "audio_clip" || activeTarget.kind === "embedded_video"
        ? { clipId: activeTarget.clip.clipId }
        : activeTarget.kind === "audio_track"
          ? { trackId: activeTarget.track.trackId }
          : null;

    if (target === null) {
      setLocalIssue(
        issue(
          "audio_envelope_target_invalid",
          "Choose an audio clip or audio track to add a volume point.",
        ),
      );
      return;
    }

    const result = props.audioMixController.addVolumePointAtPlayhead(
      props.projectId,
      target,
      cursor.playheadFrame,
    );

    if (result.accepted) {
      if (result.pointId === undefined) {
        throw new TypeError(
          "An accepted envelope-point addition must include its point identity.",
        );
      }
      setSelectedPointId(result.pointId);
      setLocalIssue(null);
      return;
    }

    setLocalIssue(requireRejectedIssue(result));
  };

  const onDeleteVolumePoint = (
    targetId: string,
    targetType: "clip" | "track",
    pointId: string,
  ): void => {
    if (!ensureCurrentProject()) {
      return;
    }

    const target =
      targetType === "clip"
        ? { clipId: targetId }
        : { trackId: targetId };
    applyOutcome(
      props.audioMixController.deleteVolumePoint(
        props.projectId,
        target,
        pointId,
      ),
    );
  };

  const onDetachAudioClick = (
    videoClipId: string,
    audioTrackId: string,
  ): void => {
    //  Detachment is delegated as one controller-owned composition edit.
    if (!ensureCurrentProject()) {
      return;
    }

    const result = props.audioMixController.detachAudio(
      props.projectId,
      videoClipId,
      audioTrackId,
    );

    if (result.accepted) {
      if (result.createdClipId === undefined) {
        throw new TypeError(
          "An accepted audio detachment must include the created clip identity.",
        );
      }
      setLocalIssue(null);
      return;
    }

    setLocalIssue(requireRejectedIssue(result));
  };

  const onTrackMuteChange = (
    trackId: string,
    muted: boolean,
  ): void => {
    if (!ensureCurrentProject()) {
      return;
    }

    applyOutcome(
      props.compositionAuthoringController.setTrackMuted({
        projectId: props.projectId,
        trackId,
        muted,
      }),
    );
  };

  const onTrackGainChange = (
    trackId: string,
    gainPercent: number,
  ): void => {
    if (!ensureCurrentProject()) {
      return;
    }

    applyOutcome(
      props.audioMixController.setTrackGain(
        props.projectId,
        trackId,
        gainPercent,
      ),
    );
  };

  const applyAudioDraft = (): void => {
    if (
      audioClipDraft === null ||
      activeTarget?.kind !== "audio_clip" ||
      !ensureCurrentProject()
    ) {
      return;
    }

    const clip = activeTarget.clip;
    const track = projection.workingComposition.tracks.find(
      (candidate) => candidate.trackId === clip.trackId,
    );

    if (track === undefined || track.kind !== "audio" || track.locked) {
      setLocalIssue(
        issue(
          "audio_track_unavailable",
          "Unlock the audio track before applying its clip draft.",
        ),
      );
      return;
    }

    const values = audioClipDraft.values;
    const durationSeconds = clipDurationSeconds(
      clip,
      Number(projection.workingComposition.frameRate),
    );

    if (
      (values.gainPercent !== undefined &&
        (!Number.isFinite(values.gainPercent) ||
          values.gainPercent < 0 ||
          values.gainPercent > 100)) ||
      (values.fadeInSeconds !== undefined &&
        (!Number.isFinite(values.fadeInSeconds) ||
          values.fadeInSeconds < 0 ||
          values.fadeInSeconds > 2 ||
          values.fadeInSeconds > durationSeconds)) ||
      (values.fadeOutSeconds !== undefined &&
        (!Number.isFinite(values.fadeOutSeconds) ||
          values.fadeOutSeconds < 0 ||
          values.fadeOutSeconds > 2 ||
          values.fadeOutSeconds > durationSeconds))
    ) {
      setLocalIssue(
        issue(
          "audio_draft_invalid",
          "Gain and fades must be within the supported audio ranges.",
        ),
      );
      return;
    }

    if (
      values.envelopePoints !== undefined &&
      !sameEnvelopePoints(values.envelopePoints, clip.mix.envelopePoints)
    ) {
      if (
        !applyOutcome(
          props.audioMixController.applyEnvelopeDraft(
            props.projectId,
            { clipId: clip.clipId },
            values.envelopePoints,
          ),
        )
      ) {
        return;
      }
    }

    if (
      values.gainPercent !== undefined &&
      values.gainPercent !== clip.mix.gainPercent &&
      !applyOutcome(
        props.audioMixController.setGain(
          clip.clipId,
          values.gainPercent,
        ),
      )
    ) {
      return;
    }

    if (
      values.muted !== undefined &&
      values.muted !== clip.mix.muted &&
      !applyOutcome(
        props.audioMixController.setMute(
          props.projectId,
          clip.clipId,
          values.muted,
        ),
      )
    ) {
      return;
    }

    if (
      values.fadeInSeconds !== undefined &&
      values.fadeInSeconds !== clip.mix.fadeInSeconds &&
      !applyOutcome(
        props.audioMixController.setFade(
          props.projectId,
          clip.clipId,
          "fadeIn",
          values.fadeInSeconds,
        ),
      )
    ) {
      return;
    }

    if (
      values.fadeOutSeconds !== undefined &&
      values.fadeOutSeconds !== clip.mix.fadeOutSeconds &&
      !applyOutcome(
        props.audioMixController.setFade(
          props.projectId,
          clip.clipId,
          "fadeOut",
          values.fadeOutSeconds,
        ),
      )
    ) {
      return;
    }

    props.inspectorDraftState.clearInspectorDraft(audioClipDraft);
    setLocalIssue(null);
  };

  const selectedPointFor = (
    targetId: string,
    points: readonly AudioEnvelopePoint[],
  ): string | null => {
    const selection = props.selectionContext;
    if (selection?.kind === "volume_point" && selection.targetId === targetId) {
      return points.some((point) => point.pointId === selection.pointId)
        ? selection.pointId
        : null;
    }

    return points.some((point) => point.pointId === selectedPointId)
      ? selectedPointId
      : null;
  };

  const renderEnvelope = (
    targetType: "clip" | "track",
    targetId: string,
    points: AudioEnvelopePoint[],
    durationSeconds: number,
  ): JSX.Element => (
    <EnvelopeEditor
      key={JSON.stringify([
        props.projectId,
        targetType,
        targetId,
        props.selectionContext,
        props.audioTarget,
      ]) ?? ""}
      projectId={props.projectId}
      target={{ kind: targetType, id: targetId }}
      points={points}
      durationSeconds={durationSeconds}
      selectedPointId={selectedPointFor(targetId, points)}
      audioMixController={props.audioMixController}
      onIssue={setLocalIssue}
      onSelectPoint={setSelectedPointId}
      onDeletePoint={(pointId) =>
        onDeleteVolumePoint(targetId, targetType, pointId)
      }
    />
  );

  const renderTrackWaveforms = (
    track: AudioTrack,
  ): ReactNode =>
    projection.workingComposition.clips
      .filter(
        (clip): clip is AudioClip =>
          clip.kind === "audio" && clip.trackId === track.trackId,
      )
      .map((clip) => {
        const durationSeconds = clipDurationSeconds(
          clip,
          Number(projection.workingComposition.frameRate),
        );
        return (
          <div className="audio-source-row" key={clip.clipId}>
            <span>{clip.clipId}</span>
            <SourceWaveform
              query={props.sourceWaveformQuery}
              sourceId={clip.sourceId}
              sourceInterval={audioClipSourceInterval(
                clip,
                durationSeconds,
              )}
            />
          </div>
        );
      });

  const presentAudioTarget = (): ReactNode => {
    if (activeTarget === null) {
      return (
        <p role="status">
          Audio controls are unavailable for the current selection.
        </p>
      );
    }

    if (activeTarget.kind === "audio_track") {
      const track = activeTarget.track;
      const durationSeconds = Math.max(1, ...projection.workingComposition.clips.map((clip) =>
        (clip.interval.startFrame + clip.interval.durationFrames) / Number(projection.workingComposition.frameRate)),
        ...track.envelopePoints.map((point) => point.timeSeconds));

      return (
        <>
          <h3>{track.name}</h3>
          <label>
            <input
              type="checkbox"
              checked={track.muted}
              onChange={(event) =>
                onTrackMuteChange(
                  track.trackId,
                  event.currentTarget.checked,
                )
              }
            />
            Mute track
          </label>
          <IconButton icon={AudioLines}
            type="button"
            disabled={!props.audioMixController.canAddVolumePointAtPlayhead(props.projectId, { trackId: track.trackId }, cursor.playheadFrame)}
            onClick={onAddVolumePointAtPlayhead}
          >
            Add volume point at playhead
          </IconButton>
          <label>
            Track gain ({track.gainPercent}%)
            <input
              type="range"
              min="0"
              max="100"
              step="1"
              value={track.gainPercent}
              disabled={track.locked}
              onChange={(event) =>
                onTrackGainChange(
                  track.trackId,
                  Number(event.currentTarget.value),
                )
              }
            />
          </label>
          {renderEnvelope(
            "track",
            track.trackId,
            track.envelopePoints,
            durationSeconds,
          )}
          <div className="audio-track-waveforms">
            {renderTrackWaveforms(track)}
          </div>
        </>
      );
    }

    if (activeTarget.kind === "embedded_video") {
      const clip = activeTarget.clip;
      const durationSeconds = clipDurationSeconds(
        clip,
        Number(projection.workingComposition.frameRate),
      );
      const audioTracks = projection.workingComposition.tracks.filter(
        (track): track is AudioTrack =>
          track.kind === "audio" && !track.locked,
      );

      return (
        <>
          <h3>Embedded video audio</h3>
          <SourceWaveform
            query={props.sourceWaveformQuery}
            sourceId={clip.sourceId}
            sourceInterval={audioClipSourceInterval(
              clip,
              durationSeconds,
            )}
          />
          <IconButton icon={AudioLines} type="button" disabled={!props.audioMixController.canAddVolumePointAtPlayhead(props.projectId, { clipId: clip.clipId }, cursor.playheadFrame)} onClick={onAddVolumePointAtPlayhead}>
            Add volume point at playhead
          </IconButton>
          {renderEnvelope(
            "clip",
            clip.clipId,
            clip.embeddedAudio!.mix.envelopePoints,
            durationSeconds,
          )}
          <label>
            Detach to audio track
            <select
              value={detachTrackId}
              onChange={(event) => setDetachTrackId(event.currentTarget.value)}
            >
              <option value="">Choose an unlocked audio track</option>
              {audioTracks.map((track) => (
                <option key={track.trackId} value={track.trackId}>
                  {track.name}
                </option>
              ))}
            </select>
          </label>
          <IconButton icon={AudioLines}
            type="button"
            disabled={
              detachTrackId.length === 0 ||
              !audioTracks.some(
                (track) => track.trackId === detachTrackId,
              )
            }
            onClick={() =>
              onDetachAudioClick(clip.clipId, detachTrackId)
            }
          >
            Detach audio
          </IconButton>
          {audioTracks.length === 0 && (
            <p role="status">
              Add an unlocked audio track before detaching audio.
            </p>
          )}
        </>
      );
    }

    const clip = activeTarget.clip;
    const durationSeconds = clipDurationSeconds(
      clip,
      Number(projection.workingComposition.frameRate),
    );
    const gainPercent =
      audioClipDraft?.values.gainPercent ?? clip.mix.gainPercent;
    const muted = audioClipDraft?.values.muted ?? clip.mix.muted;
    const fadeInSeconds =
      audioClipDraft?.values.fadeInSeconds ?? clip.mix.fadeInSeconds;
    const fadeOutSeconds =
      audioClipDraft?.values.fadeOutSeconds ?? clip.mix.fadeOutSeconds;

    return (
      <>
        <h3>{clip.clipId}</h3>
        <SourceWaveform
          query={props.sourceWaveformQuery}
          sourceId={clip.sourceId}
          sourceInterval={audioClipSourceInterval(clip, durationSeconds)}
        />
        <label>
          Clip gain ({gainPercent}%)
          <input
            type="range"
            min="0"
            max="100"
            step="1"
            value={gainPercent}
            onChange={(event) =>
              onGainChange(
                clip.clipId,
                Number(event.currentTarget.value),
              )
            }
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={muted}
            onChange={(event) =>
              onMuteChange(
                clip.clipId,
                event.currentTarget.checked,
              )
            }
          />
          Mute clip
        </label>
        <label>
          Fade in ({fadeInSeconds}s)
          <input
            type="range"
            min="0"
            max={Math.min(2, durationSeconds)}
            step="0.01"
            value={fadeInSeconds}
            onChange={(event) =>
              onFadeChange(
                clip.clipId,
                "fadeIn",
                Number(event.currentTarget.value),
              )
            }
          />
        </label>
        <label>
          Fade out ({fadeOutSeconds}s)
          <input
            type="range"
            min="0"
            max={Math.min(2, durationSeconds)}
            step="0.01"
            value={fadeOutSeconds}
            onChange={(event) =>
              onFadeChange(
                clip.clipId,
                "fadeOut",
                Number(event.currentTarget.value),
              )
            }
          />
        </label>
        <IconButton icon={AudioLines}
          type="button"
          disabled={!props.audioMixController.canAddVolumePointAtPlayhead(props.projectId, { clipId: clip.clipId }, cursor.playheadFrame)}
          onClick={onAddVolumePointAtPlayhead}
        >
          Add volume point at playhead
        </IconButton>
        {renderEnvelope(
          "clip",
          clip.clipId,
          clip.mix.envelopePoints,
          durationSeconds,
        )}
        {audioClipDraft !== null && (
          <IconButton icon={Check} type="button" onClick={applyAudioDraft}>
            Apply audio draft
          </IconButton>
        )}
      </>
    );
  };

  return (
    <section
      className="audio-editing-surface"
      aria-label="Audio editing"
    >
      {presentAudioTarget()}
      {localIssue !== null && (
        <p className="action-error" role="alert">
          {localIssue.message}
        </p>
      )}
    </section>
  );
}

/*  */
