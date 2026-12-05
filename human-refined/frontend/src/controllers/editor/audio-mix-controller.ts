import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type {
  AudioEnvelopeTarget,
  AudioMixEditCommand,
  IAudioMixController,
  ICompositionPreviewController,
} from "../../contracts/editor";
import type {
  AudioClipMixProperties,
  AudioEnvelopePoint,
  ProjectCompositionConsistencyAggregate,
  ProjectFrameRate,
  TimelineClipEntity,
  TimelineTrackEntity,
} from "../../types/domain";
import type {
  EditorInteractionCursor,
  EditorWorkingProjectCompositionProjection,
} from "../../state/browserState";
import { CompositionAuthoringController } from "./composition-authoring-controller";
import { EditorCompositionState } from "../../state/editor/editor-composition-state";
import { EditorUiState } from "../../state/editor/editor-ui-state";

type AudioClip = Extract<TimelineClipEntity, { kind: "audio" }>;
type VideoClip = Extract<TimelineClipEntity, { kind: "video" }>;

type CompositionCommandResult = {
  accepted: boolean;
  projectId: string;
  composition?: ProjectCompositionConsistencyAggregate;
  affectedClipIds: string[];
  createdClipIds?: string[];
  issue?: BrowserRuntimeIssue;
};

type AudioMixContribution = {
  clipId: string;
  sourceId: string;
  sourceTimeSeconds: number;
  embedded: boolean;
  linearGain: number;
};

type AudioMixPlan = {
  contributions: AudioMixContribution[];
};

type AudioFadeSegment = {
  durationSeconds: number;
  startGainPercent: number;
  endGainPercent: number;
};

type EnvelopeTarget =
  | {
      kind: "clip";
      id: string;
      clip: AudioClip | VideoClip;
      points: AudioEnvelopePoint[];
      minimumTimeSeconds: number;
      maximumTimeSeconds: number;
    }
  | {
      kind: "track";
      id: string;
      track: Extract<TimelineTrackEntity, { kind: "audio" }>;
      points: AudioEnvelopePoint[];
      minimumTimeSeconds: number;
      maximumTimeSeconds: number;
    };

type EnvelopeTargetResult =
  | { ok: true; target: EnvelopeTarget }
  | { ok: false; issue: BrowserRuntimeIssue };

type PointerEnvelopePosition =
  | { ok: true; timeSeconds: number; gainPercent: number }
  | { ok: false; issue: BrowserRuntimeIssue };

type EnvelopeGesture = {
  targetKind: EnvelopeTarget["kind"];
  targetId: string;
  pointId: string;
  movedPointId?: string;
  startingPoints: AudioEnvelopePoint[];
  candidatePoints: AudioEnvelopePoint[];
};

type AcceptedAudioEdit = Parameters<
  CompositionAuthoringController["audioClipTrimOrCutAccepted"]
>[0];

function makeIssue(code: string, message: string): BrowserRuntimeIssue {
  return { code, message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCompositionBoundary(
  value: unknown,
): value is ProjectCompositionConsistencyAggregate {
  if (!isRecord(value) || !isRecord(value.canvas)) {
    return false;
  }

  return (
    value.canvas.width === 1280 &&
    value.canvas.height === 720 &&
    isRecord(value.canvas.backgroundColor) &&
    Number.isInteger(value.canvas.backgroundColor.red) &&
    Number.isInteger(value.canvas.backgroundColor.green) &&
    Number.isInteger(value.canvas.backgroundColor.blue) &&
    (value.frameRate === 24 || value.frameRate === 25 || value.frameRate === 30) &&
    Array.isArray(value.tracks) &&
    Array.isArray(value.clips) &&
    Array.isArray(value.transitions)
  );
}

function isAcceptedAudioEdit(value: unknown): value is AcceptedAudioEdit {
  if (!isRecord(value)) {
    return false;
  }

  return (
    typeof value.projectId === "string" &&
    value.projectId.length > 0 &&
    isCompositionBoundary(value.priorComposition) &&
    isCompositionBoundary(value.candidateComposition) &&
    Array.isArray(value.affectedClipIds) &&
    value.affectedClipIds.every(
      (clipId: unknown) => typeof clipId === "string",
    )
  );
}

function isAudioEnvelopeTarget(value: unknown): value is AudioEnvelopeTarget {
  if (!isRecord(value)) {
    return false;
  }

  const hasClipId = typeof value.clipId === "string";
  const hasTrackId = typeof value.trackId === "string";
  return hasClipId !== hasTrackId;
}

function isAudioEnvelopePointValue(
  value: unknown,
): value is AudioEnvelopePoint {
  return (
    isRecord(value) &&
    typeof value.pointId === "string" &&
    typeof value.timeSeconds === "number" &&
    typeof value.gainPercent === "number"
  );
}

function isAudioMixEditCommand(value: unknown): value is AudioMixEditCommand {
  if (!isRecord(value) || typeof value.kind !== "string") {
    return false;
  }

  switch (value.kind) {
    case "clip_gain":
    case "track_gain":
      return (
        typeof (value.kind === "clip_gain" ? value.clipId : value.trackId) ===
          "string" &&
        typeof value.gainPercent === "number"
      );
    case "clip_mute":
      return typeof value.clipId === "string" && typeof value.muted === "boolean";
    case "clip_fade":
      return (
        typeof value.clipId === "string" &&
        (value.fadeEdge === "fadeIn" || value.fadeEdge === "fadeOut") &&
        typeof value.durationSeconds === "number"
      );
    case "envelope_draft":
      return (
        isAudioEnvelopeTarget(value.target) &&
        Array.isArray(value.points) &&
        value.points.every(isAudioEnvelopePointValue)
      );
    case "volume_point_delete":
      return (
        isAudioEnvelopeTarget(value.target) &&
        typeof value.pointId === "string"
      );
    case "audio_detach":
      return (
        typeof value.videoClipId === "string" &&
        typeof value.audioTrackId === "string"
      );
    default:
      return false;
  }
}

function fadeInGainPercent(
  mix: AudioClipMixProperties,
  localTimeSeconds: number,
): number {
  if (mix.fadeInSeconds <= 0) {
    return 100;
  }

  const startGain = mix.fadeInStartGainPercent ?? 0;
  const endGain = mix.fadeInEndGainPercent ?? 100;
  const progress = Math.min(localTimeSeconds / mix.fadeInSeconds, 1);
  return startGain + (endGain - startGain) * progress;
}

function fadeOutGainPercent(
  mix: AudioClipMixProperties,
  localTimeSeconds: number,
  clipDurationSeconds: number,
): number {
  if (mix.fadeOutSeconds <= 0) {
    return 100;
  }

  const startGain = mix.fadeOutStartGainPercent ?? 100;
  const endGain = mix.fadeOutEndGainPercent ?? 0;
  const fadeStartSeconds = clipDurationSeconds - mix.fadeOutSeconds;
  const progress = Math.max(
    0,
    Math.min(
      (localTimeSeconds - fadeStartSeconds) / mix.fadeOutSeconds,
      1,
    ),
  );
  return startGain + (endGain - startGain) * progress;
}

function isAudioBearingClip(
  clip: TimelineClipEntity,
): clip is AudioClip | VideoClip {
  return clip.kind === "audio" || clip.kind === "video";
}

function audioMixForClip(
  clip: AudioClip | VideoClip,
): AudioClipMixProperties | null {
  if (clip.kind === "audio") {
    return clip.mix;
  }

  return clip.embeddedAudio?.enabled === true
    ? clip.embeddedAudio.mix
    : null;
}

function clipWithAudioMix(
  clip: AudioClip | VideoClip,
  mix: AudioClipMixProperties,
): AudioClip | VideoClip {
  if (clip.kind === "audio") {
    return { ...clip, mix };
  }

  if (clip.embeddedAudio === undefined) {
    throw new TypeError(`Video clip ${clip.clipId} has no embedded audio.`);
  }

  return {
    ...clip,
    embeddedAudio: { ...clip.embeddedAudio, mix },
  };
}

function envelopeGainPercent(
  points: readonly AudioEnvelopePoint[],
  timeSeconds: number,
): number {
  if (points.length === 0) {
    return 100;
  }

  const orderedPoints = [...points].sort(
    (left, right) => left.timeSeconds - right.timeSeconds,
  );
  const first = orderedPoints[0];

  if (timeSeconds <= first.timeSeconds) {
    return first.gainPercent;
  }

  const last = orderedPoints[orderedPoints.length - 1];

  if (timeSeconds >= last.timeSeconds) {
    return last.gainPercent;
  }

  for (let index = 1; index < orderedPoints.length; index += 1) {
    const right = orderedPoints[index];

    if (timeSeconds <= right.timeSeconds) {
      const left = orderedPoints[index - 1];
      const progress =
        (timeSeconds - left.timeSeconds) /
        (right.timeSeconds - left.timeSeconds);

      return (
        left.gainPercent +
        (right.gainPercent - left.gainPercent) * progress
      );
    }
  }

  throw new Error("Envelope interpolation did not resolve a time interval.");
}

function validateEnvelopePoints(
  points: readonly AudioEnvelopePoint[],
  minimumTimeSeconds: number,
  maximumTimeSeconds: number,
): BrowserRuntimeIssue | undefined {
  const pointIds = new Set<string>();
  const pointTimes = new Set<number>();

  for (const point of points) {
    if (
      point.pointId.length === 0 ||
      pointIds.has(point.pointId) ||
      !Number.isFinite(point.timeSeconds) ||
      point.timeSeconds < minimumTimeSeconds ||
      point.timeSeconds > maximumTimeSeconds ||
      pointTimes.has(point.timeSeconds) ||
      !Number.isFinite(point.gainPercent) ||
      point.gainPercent < 0 ||
      point.gainPercent > 100
    ) {
      return makeIssue(
        "audio_envelope_invalid",
        "Envelope points must have unique identities and times within the target’s time and gain range.",
      );
    }

    pointIds.add(point.pointId);
    pointTimes.add(point.timeSeconds);
  }

  return undefined;
}

function equalPoints(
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

function clipEndFrame(clip: TimelineClipEntity): number {
  return clip.interval.startFrame + clip.interval.durationFrames;
}

function timelineDurationSeconds(
  clip: TimelineClipEntity,
  frameRate: ProjectFrameRate,
): number {
  return clip.interval.durationFrames / Number(frameRate);
}

function sourceStartSeconds(clip: AudioClip | VideoClip): number {
  return clip.sourceStartSeconds;
}

function playbackSpeed(clip: AudioClip | VideoClip): number {
  return clip.playbackSpeed;
}

function envelopeValueAt(
  points: readonly AudioEnvelopePoint[],
  timeSeconds: number,
): number {
  return envelopeGainPercent(points, timeSeconds);
}

export class AudioMixController implements IAudioMixController {
  private readonly envelopeGesturesByProject = new Map<
    string,
    EnvelopeGesture
  >();
  private compositionPreviewController: ICompositionPreviewController | null =
    null;

  constructor(
    private readonly compositionAuthoringController: CompositionAuthoringController,
    private readonly compositionState: EditorCompositionState,
    private readonly uiState: EditorUiState,
  ) {}

  setCompositionPreviewController(
    controller: ICompositionPreviewController,
  ): void {
    this.compositionPreviewController = controller;
  }

  setGain(
    clipId: string,
    gainPercent: number,
  ): CompositionCommandResult {
    // 
    const projectId = this.compositionState.getActiveProjectId();

    if (projectId === null) {
      throw new Error("Clip gain editing requires an active project.");
    }

    const context = this.currentContext(projectId);

    if (context === null) {
      return this.rejected(
        projectId,
        "project_unavailable",
        "Open the project before changing clip gain.",
        [clipId],
      );
    }

    if (
      !Number.isFinite(gainPercent) ||
      gainPercent < 0 ||
      gainPercent > 100
    ) {
      return this.rejected(
        projectId,
        "audio_gain_invalid",
        "Clip gain must be between 0 and 100 percent.",
        [clipId],
      );
    }

    const clip = context.projection.workingComposition.clips.find(
      (candidate): candidate is AudioClip =>
        candidate.clipId === clipId && candidate.kind === "audio",
    );

    if (clip === undefined) {
      return this.rejected(
        projectId,
        "audio_clip_unavailable",
        "Choose an available audio clip before changing its gain.",
        [clipId],
      );
    }

    const track = context.projection.workingComposition.tracks.find(
      (candidate) => candidate.trackId === clip.trackId,
    );

    if (track === undefined || track.kind !== "audio" || track.locked) {
      return this.rejected(
        projectId,
        "audio_track_unavailable",
        "Unlock the audio track before changing clip gain.",
        [clipId],
      );
    }

    const clips = context.projection.workingComposition.clips.map(
      (candidate): TimelineClipEntity =>
        candidate.clipId === clipId && candidate.kind === "audio"
          ? { ...candidate, mix: { ...candidate.mix, gainPercent } }
          : candidate,
    );

    return this.commitAudioCandidate(
      projectId,
      context.cursor,
      {
        ...context.projection.workingComposition,
        clips,
      },
      [clipId],
    );
  }

  setTrackGain(
    projectId: string,
    trackId: string,
    gainPercent: number,
  ): { accepted: boolean; issue?: BrowserRuntimeIssue } {
    const context = this.currentContext(projectId);

    if (context === null) {
      return this.rejected(
        projectId,
        "project_unavailable",
        "Open the project before changing track gain.",
      );
    }

    if (
      trackId.length === 0 ||
      !Number.isFinite(gainPercent) ||
      gainPercent < 0 ||
      gainPercent > 100
    ) {
      return this.rejected(
        projectId,
        trackId.length === 0 ? "audio_track_unavailable" : "audio_gain_invalid",
        trackId.length === 0
          ? "Choose an audio track before changing its gain."
          : "Track gain must be between 0 and 100 percent.",
      );
    }

    const track = context.projection.workingComposition.tracks.find(
      (candidate): candidate is Extract<TimelineTrackEntity, { kind: "audio" }> =>
        candidate.trackId === trackId && candidate.kind === "audio",
    );

    if (track === undefined || track.locked) {
      return this.rejected(
        projectId,
        "audio_track_unavailable",
        "Choose an available, unlocked audio track before changing its gain.",
      );
    }

    const tracks = context.projection.workingComposition.tracks.map(
      (candidate): TimelineTrackEntity =>
        candidate.trackId === trackId && candidate.kind === "audio"
          ? { ...candidate, gainPercent }
          : candidate,
    );
    const affectedClipIds = context.projection.workingComposition.clips
      .filter((clip) => clip.kind === "audio" && clip.trackId === trackId)
      .map((clip) => clip.clipId);

    const result = this.commitAudioCandidate(
      projectId,
      context.cursor,
      { ...context.projection.workingComposition, tracks },
      affectedClipIds,
    );
    return {
      accepted: result.accepted,
      ...(result.issue === undefined ? {} : { issue: result.issue }),
    };
  }

  setMute(
    projectId: string,
    clipId: string,
    muted: boolean,
  ): { accepted: boolean; issue?: BrowserRuntimeIssue } {
    // 
    const context = this.currentContext(projectId);

    if (context === null) {
      return {
        accepted: false,
        issue: makeIssue(
          "project_unavailable",
          "Open the project before changing clip mute.",
        ),
      };
    }

    const clip = context.projection.workingComposition.clips.find(
      (candidate): candidate is AudioClip =>
        candidate.clipId === clipId && candidate.kind === "audio",
    );

    if (clip === undefined) {
      return {
        accepted: false,
        issue: makeIssue(
          "audio_clip_unavailable",
          "Choose an available audio clip before changing its mute state.",
        ),
      };
    }

    const track = context.projection.workingComposition.tracks.find(
      (candidate) => candidate.trackId === clip.trackId,
    );

    if (track === undefined || track.kind !== "audio" || track.locked) {
      return {
        accepted: false,
        issue: makeIssue(
          "audio_track_unavailable",
          "Unlock the audio track before changing clip mute.",
        ),
      };
    }

    const clips = context.projection.workingComposition.clips.map(
      (candidate): TimelineClipEntity =>
        candidate.clipId === clipId && candidate.kind === "audio"
          ? { ...candidate, mix: { ...candidate.mix, muted } }
          : candidate,
    );

    const result = this.commitAudioCandidate(
      projectId,
      context.cursor,
      {
        ...context.projection.workingComposition,
        clips,
      },
      [clipId],
    );

    return {
      accepted: result.accepted,
      ...(result.issue === undefined ? {} : { issue: result.issue }),
    };
  }

  setFade(
    projectId: string,
    clipId: string,
    fadeEdge: string,
    durationSeconds: number,
  ): { accepted: boolean; issue?: BrowserRuntimeIssue } {
    // 
    const context = this.currentContext(projectId);

    if (context === null) {
      return {
        accepted: false,
        issue: makeIssue(
          "project_unavailable",
          "Open the project before changing an audio fade.",
        ),
      };
    }

    if (fadeEdge !== "fadeIn" && fadeEdge !== "fadeOut") {
      return {
        accepted: false,
        issue: makeIssue(
          "audio_fade_edge_invalid",
          "Choose either the fade-in or fade-out edge.",
        ),
      };
    }

    const clip = context.projection.workingComposition.clips.find(
      (candidate): candidate is AudioClip =>
        candidate.clipId === clipId && candidate.kind === "audio",
    );

    if (clip === undefined) {
      return {
        accepted: false,
        issue: makeIssue(
          "audio_clip_unavailable",
          "Choose an available audio clip before changing its fade.",
        ),
      };
    }

    const track = context.projection.workingComposition.tracks.find(
      (candidate) => candidate.trackId === clip.trackId,
    );

    const clipDurationSeconds = timelineDurationSeconds(
      clip,
      context.projection.workingComposition.frameRate,
    );

    if (track === undefined || track.kind !== "audio" || track.locked) {
      return {
        accepted: false,
        issue: makeIssue(
          "audio_track_unavailable",
          "Unlock the audio track before changing its fade.",
        ),
      };
    }

    if (
      !Number.isFinite(durationSeconds) ||
      durationSeconds < 0 ||
      durationSeconds > 2 ||
      durationSeconds > clipDurationSeconds
    ) {
      return {
        accepted: false,
        issue: makeIssue(
          "audio_fade_invalid",
          "Audio fades must be between 0 and 2 seconds and fit within the clip.",
        ),
      };
    }

    const clips = context.projection.workingComposition.clips.map(
      (candidate): TimelineClipEntity => {
        if (candidate.clipId !== clipId || candidate.kind !== "audio") {
          return candidate;
        }

        return {
          ...candidate,
          mix:
            fadeEdge === "fadeIn"
              ? {
                  ...candidate.mix,
                  fadeInSeconds: durationSeconds,
                  fadeInStartGainPercent: 0,
                  fadeInEndGainPercent: 100,
                }
              : {
                  ...candidate.mix,
                  fadeOutSeconds: durationSeconds,
                  fadeOutStartGainPercent: 100,
                  fadeOutEndGainPercent: 0,
                },
        };
      },
    );

    const result = this.commitAudioCandidate(
      projectId,
      context.cursor,
      {
        ...context.projection.workingComposition,
        clips,
      },
      [clipId],
    );

    return {
      accepted: result.accepted,
      ...(result.issue === undefined ? {} : { issue: result.issue }),
    };
  }

  applyEnvelopeDraft(
    projectId: string,
    target: AudioEnvelopeTarget,
    points: AudioEnvelopePoint[],
  ): { accepted: boolean; issue?: BrowserRuntimeIssue } {
    const context = this.currentContext(projectId);

    if (context === null) {
      return this.rejected(
        projectId,
        "project_unavailable",
        "Open the project before applying an audio-envelope draft.",
      );
    }

    if (
      !isAudioEnvelopeTarget(target) ||
      !Array.isArray(points) ||
      !points.every(isAudioEnvelopePointValue)
    ) {
      return this.rejected(
        projectId,
        "audio_envelope_invalid",
        "The envelope draft must contain one target and valid point values.",
      );
    }

    const targetResult = this.resolveEnvelopeTarget(
      context.projection,
      target,
    );
    if (!targetResult.ok) {
      return this.rejected(
        projectId,
        targetResult.issue.code,
        targetResult.issue.message,
        this.targetId(target) === null ? [] : [this.targetId(target)!],
      );
    }

    const validation = validateEnvelopePoints(
      points,
      targetResult.target.minimumTimeSeconds,
      targetResult.target.maximumTimeSeconds,
    );
    if (validation !== undefined) {
      return this.rejected(
        projectId,
        validation.code,
        validation.message,
        [targetResult.target.id],
      );
    }

    return this.commitEnvelopePoints(
      projectId,
      context.cursor,
      context.projection,
      targetResult.target,
      points
        .map((point) => ({ ...point }))
        .sort((left, right) => left.timeSeconds - right.timeSeconds),
    );
  }

  addVolumePointFromPointer(
    projectId: string,
    target: { clipId?: string; trackId?: string },
    bounds: DOMRect,
    pointer: { clientX: number; clientY: number },
  ): { accepted: boolean; pointId?: string; issue?: BrowserRuntimeIssue } {
    // 
    const context = this.currentContext(projectId);

    if (context === null) {
      return {
        accepted: false,
        issue: makeIssue(
          "project_unavailable",
          "Open the project before adding an envelope point.",
        ),
      };
    }

    const resolvedTarget = this.resolveEnvelopeTarget(
      context.projection,
      target,
    );

    if (!resolvedTarget.ok) {
      return { accepted: false, issue: resolvedTarget.issue };
    }

    const position = this.pointerEnvelopePosition(
      resolvedTarget.target,
      bounds,
      pointer,
    );

    if (!position.ok) {
      return { accepted: false, issue: position.issue };
    }

    const pointId = globalThis.crypto.randomUUID();
    const points = [
      ...resolvedTarget.target.points,
      {
        pointId,
        timeSeconds: position.timeSeconds,
        gainPercent: position.gainPercent,
      },
    ].sort((left, right) => left.timeSeconds - right.timeSeconds);
    const validation = validateEnvelopePoints(
      points,
      resolvedTarget.target.minimumTimeSeconds,
      resolvedTarget.target.maximumTimeSeconds,
    );

    if (validation !== undefined) {
      return { accepted: false, issue: validation };
    }

    const result = this.commitEnvelopePoints(
      projectId,
      context.cursor,
      context.projection,
      resolvedTarget.target,
      points,
    );

    return result.accepted
      ? { accepted: true, pointId }
      : {
          accepted: false,
          ...(result.issue === undefined ? {} : { issue: result.issue }),
        };
  }

  canAddVolumePointAtPlayhead(
    projectId: string,
    target: { clipId?: string; trackId?: string },
    playheadFrame: number,
  ): boolean {
    const context = this.currentContext(projectId);
    if (context === null || !Number.isSafeInteger(playheadFrame) ||
      playheadFrame < 0 || context.cursor.playheadFrame !== playheadFrame) return false;
    const resolved = this.resolveEnvelopeTarget(context.projection, target);
    if (!resolved.ok) return false;
    const fps = Number(context.projection.workingComposition.frameRate);
    const time = resolved.target.kind === "clip"
      ? playheadFrame / fps - resolved.target.clip.interval.startFrame / fps
      : playheadFrame / fps;
    return time >= resolved.target.minimumTimeSeconds && time <= resolved.target.maximumTimeSeconds &&
      !resolved.target.points.some((point) => point.timeSeconds === time);
  }

  addVolumePointAtPlayhead(
    projectId: string,
    target: { clipId?: string; trackId?: string },
    playheadFrame: number,
  ): { accepted: boolean; pointId?: string; issue?: BrowserRuntimeIssue } {
    // 
    const context = this.currentContext(projectId);

    if (context === null) {
      return {
        accepted: false,
        issue: makeIssue(
          "project_unavailable",
          "Open the project before adding an envelope point.",
        ),
      };
    }

    if (
      !Number.isSafeInteger(playheadFrame) ||
      playheadFrame < 0 ||
      context.cursor.playheadFrame !== playheadFrame
    ) {
      return {
        accepted: false,
        issue: makeIssue(
          "audio_playhead_invalid",
          "Use the current project-frame playhead to add an envelope point.",
        ),
      };
    }

    const resolvedTarget = this.resolveEnvelopeTarget(
      context.projection,
      target,
    );

    if (!resolvedTarget.ok) {
      return { accepted: false, issue: resolvedTarget.issue };
    }

    const projectTimeSeconds =
      playheadFrame /
      Number(context.projection.workingComposition.frameRate);
    const timeSeconds =
      resolvedTarget.target.kind === "clip"
        ? projectTimeSeconds -
          resolvedTarget.target.clip.interval.startFrame /
            Number(context.projection.workingComposition.frameRate)
        : projectTimeSeconds;

    if (
      timeSeconds < resolvedTarget.target.minimumTimeSeconds ||
      timeSeconds > resolvedTarget.target.maximumTimeSeconds
    ) {
      return {
        accepted: false,
        issue: makeIssue(
          "audio_envelope_time_invalid",
          "The playhead is outside the selected envelope’s time range.",
        ),
      };
    }

    const pointId = globalThis.crypto.randomUUID();
    const points = [
      ...resolvedTarget.target.points,
      {
        pointId,
        timeSeconds,
        gainPercent:
          envelopeGainPercent(resolvedTarget.target.points, timeSeconds),
      },
    ].sort((left, right) => left.timeSeconds - right.timeSeconds);
    const validation = validateEnvelopePoints(
      points,
      resolvedTarget.target.minimumTimeSeconds,
      resolvedTarget.target.maximumTimeSeconds,
    );

    if (validation !== undefined) {
      return { accepted: false, issue: validation };
    }

    const result = this.commitEnvelopePoints(
      projectId,
      context.cursor,
      context.projection,
      resolvedTarget.target,
      points,
    );

    return result.accepted
      ? { accepted: true, pointId }
      : {
          accepted: false,
          ...(result.issue === undefined ? {} : { issue: result.issue }),
        };
  }

  handleVolumePointGesture(
    gesture: string,
    projectId: string,
    target: { clipId?: string; trackId?: string },
    pointId: string | undefined,
    pointer: { clientX: number; clientY: number },
    bounds: DOMRect,
  ): {
    accepted: boolean;
    candidatePoints?: AudioEnvelopePoint[];
    pointId?: string;
    issue?: BrowserRuntimeIssue;
  } {
    // 
    if (gesture !== "begin" && gesture !== "update" && gesture !== "commit" && gesture !== "cancel") {
      return {
        accepted: false,
        issue: makeIssue(
          "audio_gesture_invalid",
          "The envelope gesture phase is not supported.",
        ),
      };
    }

    if (gesture === "cancel") {
      const active = this.envelopeGesturesByProject.get(projectId);

      if (active === undefined) {
        return {
          accepted: false,
          issue: makeIssue(
            "audio_gesture_unavailable",
            "There is no active envelope gesture to cancel.",
          ),
        };
      }

      if (
        active.targetId !== this.targetId(target) ||
        (pointId !== undefined && active.pointId !== pointId)
      ) {
        return {
          accepted: false,
          issue: makeIssue(
            "audio_gesture_mismatch",
            "The active envelope gesture belongs to another target.",
          ),
        };
      }

      this.cancelVolumePointGesture(projectId);
      return { accepted: true };
    }

    if (gesture === "begin") {
      if (this.envelopeGesturesByProject.has(projectId)) {
        return {
          accepted: false,
          issue: makeIssue(
            "audio_gesture_active",
            "Finish or cancel the current envelope gesture before beginning another.",
          ),
        };
      }

      const context = this.currentContext(projectId);

      if (context === null) {
        return {
          accepted: false,
          issue: makeIssue(
            "project_unavailable",
            "Open the project before editing an envelope.",
          ),
        };
      }

      const resolvedTarget = this.resolveEnvelopeTarget(
        context.projection,
        target,
      );

      if (!resolvedTarget.ok) {
        return { accepted: false, issue: resolvedTarget.issue };
      }

      const position = this.pointerEnvelopePosition(
        resolvedTarget.target,
        bounds,
        pointer,
      );

      if (!position.ok) {
        return { accepted: false, issue: position.issue };
      }

      const movedPoint =
        pointId === undefined
          ? undefined
          : resolvedTarget.target.points.find(
              (point) => point.pointId === pointId,
            );

      if (pointId !== undefined && movedPoint === undefined) {
        return {
          accepted: false,
          issue: makeIssue(
            "audio_envelope_point_unavailable",
            "The selected envelope point is no longer available.",
          ),
        };
      }

      const effectivePointId =
        movedPoint?.pointId ?? globalThis.crypto.randomUUID();
      const candidatePoints = this.pointsAtPosition(
        resolvedTarget.target,
        effectivePointId,
        movedPoint?.pointId,
        position.timeSeconds,
        position.gainPercent,
      );

      if (!candidatePoints.ok) {
        return { accepted: false, issue: candidatePoints.issue };
      }

      this.envelopeGesturesByProject.set(projectId, {
        targetKind: resolvedTarget.target.kind,
        targetId: resolvedTarget.target.id,
        pointId: effectivePointId,
        ...(movedPoint === undefined
          ? {}
          : { movedPointId: movedPoint.pointId }),
        startingPoints: [...resolvedTarget.target.points],
        candidatePoints: candidatePoints.points,
      });

      return {
        accepted: true,
        candidatePoints: candidatePoints.points.map((point) => ({ ...point })),
        pointId: effectivePointId,
      };
    }

    const active = this.envelopeGesturesByProject.get(projectId);

    if (active === undefined) {
      return {
        accepted: false,
        issue: makeIssue(
          "audio_gesture_unavailable",
          "There is no active envelope gesture to update or commit.",
        ),
      };
    }

    const expectedTargetId = this.targetId(target);

    if (
      active.targetId !== expectedTargetId ||
      (pointId !== undefined && active.pointId !== pointId)
    ) {
      return {
        accepted: false,
        issue: makeIssue(
          "audio_gesture_mismatch",
          "The active envelope gesture belongs to another target.",
        ),
      };
    }

    if (gesture === "update") {
      const context = this.currentContext(projectId);

      if (context === null) {
        return {
          accepted: false,
          issue: makeIssue(
            "project_unavailable",
            "The project changed during the envelope gesture.",
          ),
        };
      }

      const resolvedTarget = this.resolveEnvelopeTarget(
        context.projection,
        target,
      );

      if (!resolvedTarget.ok) {
        return { accepted: false, issue: resolvedTarget.issue };
      }

      if (
        resolvedTarget.target.kind !== active.targetKind ||
        !equalPoints(resolvedTarget.target.points, active.startingPoints)
      ) {
        return {
          accepted: false,
          issue: makeIssue(
            "audio_gesture_stale",
            "The envelope changed during the gesture. Start a new edit.",
          ),
        };
      }

      const position = this.pointerEnvelopePosition(
        resolvedTarget.target,
        bounds,
        pointer,
      );

      if (!position.ok) {
        return { accepted: false, issue: position.issue };
      }

      const candidatePoints = this.pointsAtPosition(
        resolvedTarget.target,
        active.pointId,
        active.movedPointId,
        position.timeSeconds,
        position.gainPercent,
      );

      if (!candidatePoints.ok) {
        return { accepted: false, issue: candidatePoints.issue };
      }

      active.candidatePoints = candidatePoints.points;
      return {
        accepted: true,
        candidatePoints: candidatePoints.points.map((point) => ({ ...point })),
        pointId: active.pointId,
      };
    }

    // Consume the gesture before validating or committing its terminal pointer position.
    this.envelopeGesturesByProject.delete(projectId);
    const context = this.currentContext(projectId);

    if (context === null) {
      return {
        accepted: false,
        issue: makeIssue(
          "project_unavailable",
          "The project changed before the envelope gesture completed.",
        ),
      };
    }

    const resolvedTarget = this.resolveEnvelopeTarget(
      context.projection,
      target,
    );

    if (!resolvedTarget.ok) {
      return { accepted: false, issue: resolvedTarget.issue };
    }

    if (
      resolvedTarget.target.kind !== active.targetKind ||
      !equalPoints(resolvedTarget.target.points, active.startingPoints)
    ) {
      return {
        accepted: false,
        issue: makeIssue(
          "audio_gesture_stale",
          "The envelope changed during the gesture. Start a new edit.",
        ),
      };
    }

    const position = this.pointerEnvelopePosition(
      resolvedTarget.target,
      bounds,
      pointer,
    );

    if (!position.ok) {
      return { accepted: false, issue: position.issue };
    }

    const candidatePoints = this.pointsAtPosition(
      resolvedTarget.target,
      active.pointId,
      active.movedPointId,
      position.timeSeconds,
      position.gainPercent,
    );

    if (!candidatePoints.ok) {
      return { accepted: false, issue: candidatePoints.issue };
    }

    const result = this.commitEnvelopePoints(
      projectId,
      context.cursor,
      context.projection,
      resolvedTarget.target,
      candidatePoints.points,
    );

    return {
      accepted: result.accepted,
      ...(result.issue === undefined ? {} : { issue: result.issue }),
    };
  }

  cancelVolumePointGesture(projectId: string): void {
    // 
    const active = this.envelopeGesturesByProject.get(projectId);

    if (active === undefined) {
      return;
    }

    this.envelopeGesturesByProject.delete(projectId);
    this.compositionAuthoringController.cancelGesture(projectId);
  }

  deleteVolumePoint(
    projectId: string,
    target: { clipId?: string; trackId?: string },
    pointId: string,
  ): { accepted: boolean; issue?: BrowserRuntimeIssue } {
    // 
    const context = this.currentContext(projectId);

    if (context === null) {
      return {
        accepted: false,
        issue: makeIssue(
          "project_unavailable",
          "Open the project before deleting an envelope point.",
        ),
      };
    }

    const resolvedTarget = this.resolveEnvelopeTarget(
      context.projection,
      target,
    );

    if (!resolvedTarget.ok) {
      return { accepted: false, issue: resolvedTarget.issue };
    }

    if (
      pointId.length === 0 ||
      !resolvedTarget.target.points.some(
        (point) => point.pointId === pointId,
      )
    ) {
      return {
        accepted: false,
        issue: makeIssue(
          "audio_envelope_point_unavailable",
          "The selected envelope point is no longer available.",
        ),
      };
    }

    const points = resolvedTarget.target.points.filter(
      (point) => point.pointId !== pointId,
    );
    const result = this.commitEnvelopePoints(
      projectId,
      context.cursor,
      context.projection,
      resolvedTarget.target,
      points,
    );

    return {
      accepted: result.accepted,
      ...(result.issue === undefined ? {} : { issue: result.issue }),
    };
  }

  detachAudio(
    projectId: string,
    videoClipId: string,
    audioTrackId: string,
  ): { accepted: boolean; createdClipId?: string; issue?: BrowserRuntimeIssue } {
    // 
    const context = this.currentContext(projectId);

    if (context === null) {
      return {
        accepted: false,
        issue: makeIssue(
          "project_unavailable",
          "Open the project before detaching audio.",
        ),
      };
    }

    const composition = context.projection.workingComposition;
    const video = composition.clips.find(
      (candidate): candidate is VideoClip =>
        candidate.clipId === videoClipId && candidate.kind === "video",
    );
    const track = composition.tracks.find(
      (candidate) => candidate.trackId === audioTrackId,
    );

    if (
      video === undefined ||
      video.embeddedAudio === undefined ||
      video.embeddedAudio.enabled !== true
    ) {
      return {
        accepted: false,
        issue: makeIssue(
          "embedded_audio_unavailable",
          "Choose a video clip with enabled embedded audio.",
        ),
      };
    }

    if (track === undefined || track.kind !== "audio" || track.locked) {
      return {
        accepted: false,
        issue: makeIssue(
          "audio_track_unavailable",
          "Choose an unlocked audio track for the detached audio.",
        ),
      };
    }

    const createdClipId = globalThis.crypto.randomUUID();
    const detachedClip: AudioClip = {
      clipId: createdClipId,
      trackId: track.trackId,
      interval: { ...video.interval },
      kind: "audio",
      sourceId: video.sourceId,
      sourceStartSeconds: video.sourceStartSeconds,
      playbackSpeed: video.playbackSpeed,
      mix: structuredClone(video.embeddedAudio.mix),
    };

    const clips = composition.clips.map(
      (candidate): TimelineClipEntity =>
        candidate.clipId === videoClipId && candidate.kind === "video"
          ? {
              ...candidate,
              embeddedAudio: {
                ...candidate.embeddedAudio!,
                enabled: false,
              },
            }
          : candidate,
    );

    const result = this.commitAudioCandidate(
      projectId,
      context.cursor,
      {
        ...composition,
        clips: [...clips, detachedClip],
      },
      [videoClipId, createdClipId],
      [createdClipId],
    );

    return result.accepted
      ? { accepted: true, createdClipId }
      : {
          accepted: false,
          ...(result.issue === undefined ? {} : { issue: result.issue }),
        };
  }

  resolveMix(
    projectId: string,
    composition: ProjectCompositionConsistencyAggregate,
    playheadFrame: number,
    compositionVersion: number,
  ): AudioMixPlan {
    const context = this.currentContext(projectId);
    if (context === null || context.cursor.playheadFrame !== playheadFrame) {
      throw new Error("Audio mix resolution requires the current project playhead.");
    }
    return this.resolveBufferedMix(projectId, composition, playheadFrame, compositionVersion);
  }

  resolveBufferedMix(
    projectId: string,
    composition: ProjectCompositionConsistencyAggregate,
    playheadFrame: number,
    compositionVersion: number,
  ): AudioMixPlan {
    const context = this.currentContext(projectId);

    if (context === null) {
      throw new Error(`Project ${projectId} is not the active audio composition.`);
    }

    if (
      composition !== context.projection.workingComposition ||
      !Number.isSafeInteger(playheadFrame) ||
      playheadFrame < 0 ||
      !Number.isSafeInteger(compositionVersion) ||
      compositionVersion < 0
    ) {
      throw new Error(
        "Audio mix resolution requires the current project composition, playhead, and sample version.",
      );
    }

    const framesPerSecond = Number(composition.frameRate);
    const projectTimeSeconds = playheadFrame / framesPerSecond;
    const tracksById = new Map(
      composition.tracks.map((track) => [track.trackId, track] as const),
    );
    const contributions: AudioMixContribution[] = [];

    for (const clip of composition.clips) {
      if (
        (clip.kind !== "audio" && clip.kind !== "video") ||
        playheadFrame < clip.interval.startFrame ||
        playheadFrame >= clipEndFrame(clip)
      ) {
        continue;
      }

      const track = tracksById.get(clip.trackId);

      if (track === undefined) {
        throw new Error(`Audio clip ${clip.clipId} has no composition track.`);
      }

      const embedded = clip.kind === "video";

      if (
        (clip.kind === "audio" && track.kind !== "audio") ||
        (embedded && track.kind !== "visual")
      ) {
        throw new TypeError(
          `Audio contribution ${clip.clipId} is on an incompatible track.`,
        );
      }

      const mix = audioMixForClip(clip);

      if (mix === null || mix.muted) {
        continue;
      }

      if (track.muted) {
        continue;
      }

      const clipDurationSeconds = timelineDurationSeconds(
        clip,
        composition.frameRate,
      );
      const clipLocalTimeSeconds =
        (playheadFrame - clip.interval.startFrame) / framesPerSecond;
      const clipEnvelopeGain =
        envelopeGainPercent(mix.envelopePoints, clipLocalTimeSeconds) / 100;
      const fadeInGain =
        fadeInGainPercent(mix, clipLocalTimeSeconds) / 100;
      const fadeOutGain =
        fadeOutGainPercent(
          mix,
          clipLocalTimeSeconds,
          clipDurationSeconds,
        ) / 100;

      let trackGain = 1;

      if (track.kind === "audio") {
        trackGain =
          (track.gainPercent / 100) *
          (envelopeGainPercent(
            track.envelopePoints,
            projectTimeSeconds,
          ) /
            100);
      }

      const sourceTimeSeconds =
        sourceStartSeconds(clip) +
        clipLocalTimeSeconds * playbackSpeed(clip);
      const linearGain = Math.max(
        0,
        Math.min(
          1,
          (mix.gainPercent / 100) *
            clipEnvelopeGain *
            fadeInGain *
            fadeOutGain *
            trackGain,
        ),
      );

      contributions.push({
        clipId: clip.clipId,
        sourceId: clip.sourceId,
        sourceTimeSeconds,
        embedded,
        linearGain,
      });
    }

    return { contributions };
  }

  acceptAudioEdit(
    projectId: string,
    command: AudioMixEditCommand,
  ): { accepted: boolean; issue?: BrowserRuntimeIssue } {
    if (this.currentContext(projectId) === null) {
      return {
        accepted: false,
        issue: makeIssue(
          "project_unavailable",
          "Open the project before applying an audio edit.",
        ),
      };
    }

    if (!isAudioMixEditCommand(command)) {
      return {
        accepted: false,
        issue: makeIssue(
          "audio_command_invalid",
          "The audio edit command is missing a supported target or value.",
        ),
      };
    }

    let result: { accepted: boolean; issue?: BrowserRuntimeIssue };
    switch (command.kind) {
      case "clip_gain":
        result = this.setGain(command.clipId, command.gainPercent);
        break;
      case "clip_mute":
        result = this.setMute(projectId, command.clipId, command.muted);
        break;
      case "clip_fade":
        result = this.setFade(
          projectId,
          command.clipId,
          command.fadeEdge,
          command.durationSeconds,
        );
        break;
      case "track_gain":
        result = this.setTrackGain(
          projectId,
          command.trackId,
          command.gainPercent,
        );
        break;
      case "envelope_draft":
        result = this.applyEnvelopeDraft(
          projectId,
          command.target,
          command.points,
        );
        break;
      case "volume_point_delete":
        result = this.deleteVolumePoint(
          projectId,
          command.target,
          command.pointId,
        );
        break;
      case "audio_detach":
        result = this.detachAudio(
          projectId,
          command.videoClipId,
          command.audioTrackId,
        );
        break;
      default: {
        const exhaustive: never = command;
        return {
          accepted: false,
          issue: makeIssue(
            "audio_command_unsupported",
            `The audio edit command ${String(exhaustive)} is not supported.`,
          ),
        };
      }
    }

    return {
      accepted: result.accepted,
      ...(result.issue === undefined ? {} : { issue: result.issue }),
    };
  }

  preserveEnvelopeForAcceptedEdit(
    projectId: string,
    acceptedEdit: unknown,
  ): ProjectCompositionConsistencyAggregate {
    // 
    if (!isAcceptedAudioEdit(acceptedEdit)) {
      throw new TypeError(
        "Envelope preservation requires the declared project-scoped accepted-edit shape.",
      );
    }

    if (acceptedEdit.projectId !== projectId) {
      throw new TypeError(
        "The accepted audio edit belongs to another project.",
      );
    }

    const priorComposition = acceptedEdit.priorComposition;
    const candidateComposition = acceptedEdit.candidateComposition;
    const affectedClipIds = new Set(acceptedEdit.affectedClipIds);
    const updatedClips = candidateComposition.clips.map(
      (candidateClip): TimelineClipEntity => {
        if (
          !isAudioBearingClip(candidateClip) ||
          !affectedClipIds.has(candidateClip.clipId)
        ) {
          return candidateClip;
        }

        const candidateMix = audioMixForClip(candidateClip);

        if (candidateMix === null) {
          return candidateClip;
        }

        const sameId = priorComposition.clips.find(
          (priorClip): priorClip is AudioClip | VideoClip =>
            priorClip.clipId === candidateClip.clipId &&
            isAudioBearingClip(priorClip) &&
            priorClip.kind === candidateClip.kind &&
            priorClip.sourceId === candidateClip.sourceId &&
            priorClip.trackId === candidateClip.trackId,
        );

        const possibleParents = priorComposition.clips.filter(
          (priorClip): priorClip is AudioClip | VideoClip =>
            isAudioBearingClip(priorClip) &&
            priorClip.kind === candidateClip.kind &&
            priorClip.sourceId === candidateClip.sourceId &&
            priorClip.trackId === candidateClip.trackId &&
            priorClip.interval.startFrame <=
              candidateClip.interval.startFrame &&
            clipEndFrame(priorClip) >= clipEndFrame(candidateClip),
        );
        const priorClip =
          sameId ??
          (possibleParents.length === 1 ? possibleParents[0] : undefined);

        if (priorClip === undefined) {
          throw new TypeError(
            `The original audio interval for clip ${candidateClip.clipId} is ambiguous or unavailable.`,
          );
        }

        const priorMix = audioMixForClip(priorClip);

        if (priorMix === null) {
          throw new TypeError(
            `The original audio properties for clip ${priorClip.clipId} are unavailable.`,
          );
        }

        if (playbackSpeed(priorClip) !== playbackSpeed(candidateClip)) {
          throw new TypeError(
            `Audio preservation cannot rebase a changed playback speed for clip ${candidateClip.clipId}.`,
          );
        }

        const priorRate = Number(priorComposition.frameRate);
        const candidateRate = Number(candidateComposition.frameRate);
        const originalDurationSeconds =
          priorClip.interval.durationFrames / priorRate;
        const candidateDurationSeconds =
          candidateClip.interval.durationFrames / candidateRate;
        const rawSourceOffsetSeconds =
          (sourceStartSeconds(candidateClip) -
            sourceStartSeconds(priorClip)) /
          playbackSpeed(priorClip);
        const rawSourceEndSeconds = rawSourceOffsetSeconds + candidateDurationSeconds;

        if (
          rawSourceOffsetSeconds < -1e-9 ||
          rawSourceEndSeconds > originalDurationSeconds + 1e-9
        ) {
          throw new RangeError(
            `Audio preservation for clip ${candidateClip.clipId} exceeds its original interval.`,
          );
        }

        const sourceOffsetSeconds = Math.max(0, rawSourceOffsetSeconds);
        const sourceEndSeconds = Math.min(originalDurationSeconds, rawSourceEndSeconds);

        const envelopePoints = this.rebaseEnvelope(
          priorMix.envelopePoints,
          sourceOffsetSeconds,
          sourceEndSeconds,
        );
        const fadeIn = this.rebasedFadeIn(
          priorMix,
          sourceOffsetSeconds,
          sourceEndSeconds,
        );
        const fadeOut = this.rebasedFadeOut(
          priorMix,
          sourceOffsetSeconds,
          sourceEndSeconds,
          originalDurationSeconds,
        );

        return clipWithAudioMix(candidateClip, {
          ...candidateMix,
          envelopePoints,
          fadeInSeconds: fadeIn.durationSeconds,
          fadeInStartGainPercent: fadeIn.startGainPercent,
          fadeInEndGainPercent: fadeIn.endGainPercent,
          fadeOutSeconds: fadeOut.durationSeconds,
          fadeOutStartGainPercent: fadeOut.startGainPercent,
          fadeOutEndGainPercent: fadeOut.endGainPercent,
        });
      },
    );

    return {
      ...candidateComposition,
      clips: updatedClips,
    };
  }

  private currentContext(
    projectId: string,
  ): {
    projection: EditorWorkingProjectCompositionProjection;
    cursor: EditorInteractionCursor;
  } | null {
    if (this.compositionState.getActiveProjectId() !== projectId) {
      return null;
    }

    const projection =
      this.compositionState.getProjectProjection(projectId);
    const cursor = this.uiState.getCursor(projectId);

    if (
      projection === null ||
      projection.projectId !== projectId ||
      cursor === null ||
      cursor.projectId !== projectId
    ) {
      return null;
    }

    return { projection, cursor };
  }

  private rejected(
    projectId: string,
    code: string,
    message: string,
    affectedClipIds: string[] = [],
  ): CompositionCommandResult {
    return {
      accepted: false,
      projectId,
      affectedClipIds,
      issue: makeIssue(code, message),
    };
  }

  private requirePreviewController(): ICompositionPreviewController {
    if (this.compositionPreviewController === null) {
      throw new Error(
        "The audio mix controller has no bound composition preview controller.",
      );
    }

    return this.compositionPreviewController;
  }

  private commitAudioCandidate(
    projectId: string,
    cursor: EditorInteractionCursor,
    candidateComposition: ProjectCompositionConsistencyAggregate,
    affectedClipIds: string[],
    createdClipIds?: string[],
  ): CompositionCommandResult {
    this.requirePreviewController();

    const result =
      this.compositionAuthoringController.commitAcceptedEditWithAudioProperties(
        {
          projectId,
          candidateComposition,
          affectedClipIds: [...affectedClipIds],
        },
      );

    if (!result.accepted) {
      return result;
    }

    if (result.composition === undefined) {
      throw new Error(
        "An accepted audio edit must include its complete accepted composition.",
      );
    }

    if (result.projectId !== projectId) {
      throw new Error("The accepted audio edit belongs to another project.");
    }

    this.refreshAcceptedAudio(
      projectId,
      cursor.playheadFrame,
      result.composition,
    );

    return createdClipIds === undefined
      ? result
      : { ...result, createdClipIds: [...createdClipIds] };
  }

  private commitEnvelopePoints(
    projectId: string,
    cursor: EditorInteractionCursor,
    projection: EditorWorkingProjectCompositionProjection,
    target: EnvelopeTarget,
    points: AudioEnvelopePoint[],
  ): CompositionCommandResult {
    if (target.kind === "clip") {
      const clips = projection.workingComposition.clips.map(
        (candidate): TimelineClipEntity => {
          if (candidate.clipId !== target.id || !isAudioBearingClip(candidate)) {
            return candidate;
          }
          const mix = audioMixForClip(candidate);
          return mix === null ? candidate : clipWithAudioMix(candidate, {
            ...mix,
            envelopePoints: points.map((point) => ({ ...point })),
          });
        },
      );

      return this.commitAudioCandidate(
        projectId,
        cursor,
        { ...projection.workingComposition, clips },
        [target.id],
      );
    }

    const tracks = projection.workingComposition.tracks.map(
      (candidate): TimelineTrackEntity =>
        candidate.trackId === target.id && candidate.kind === "audio"
          ? {
              ...candidate,
              envelopePoints: points.map((point) => ({ ...point })),
            }
          : candidate,
    );
    const affectedClipIds = projection.workingComposition.clips
      .filter(
        (clip) => clip.kind === "audio" && clip.trackId === target.id,
      )
      .map((clip) => clip.clipId);

    return this.commitAudioCandidate(
      projectId,
      cursor,
      { ...projection.workingComposition, tracks },
      affectedClipIds,
    );
  }

  private refreshAcceptedAudio(
    projectId: string,
    playheadFrame: number,
    acceptedComposition: ProjectCompositionConsistencyAggregate,
  ): void {
    const context = this.currentContext(projectId);

    if (
      context === null ||
      context.projection.workingComposition !== acceptedComposition ||
      context.cursor.playheadFrame !== playheadFrame
    ) {
      throw new Error(
        "The accepted audio composition or playhead changed before preview refresh.",
      );
    }

    const preview = this.requirePreviewController();
    const compositionVersion = preview.getCompositionVersion(projectId);
    void preview
      .refreshAudioSample(projectId, playheadFrame, compositionVersion)
      .catch((error: unknown) => {
        preview.handlePresentationFailure(error);
      });
  }

  private resolveEnvelopeTarget(
    projection: EditorWorkingProjectCompositionProjection,
    target: { clipId?: string; trackId?: string },
  ): EnvelopeTargetResult {
    const hasClipId = target.clipId !== undefined;
    const hasTrackId = target.trackId !== undefined;

    if (hasClipId === hasTrackId) {
      return {
        ok: false,
        issue: makeIssue(
          "audio_envelope_target_invalid",
          "Choose exactly one audio clip or audio track.",
        ),
      };
    }

    if (hasClipId) {
      const clipId = target.clipId!;

      if (clipId.length === 0) {
        return {
          ok: false,
          issue: makeIssue(
            "audio_envelope_target_invalid",
            "Choose an audio clip with a valid identity.",
          ),
        };
      }

      const clip = projection.workingComposition.clips.find(
        (candidate): candidate is AudioClip | VideoClip =>
          candidate.clipId === clipId && isAudioBearingClip(candidate),
      );

      const mix = clip === undefined ? null : audioMixForClip(clip);
      if (clip === undefined || mix === null) {
        return {
          ok: false,
          issue: makeIssue(
            "audio_clip_unavailable",
            "Choose an audio clip or a video clip with audio enabled.",
          ),
        };
      }

      const track = projection.workingComposition.tracks.find(
        (candidate) => candidate.trackId === clip.trackId,
      );

      if (track === undefined || track.locked ||
        (clip.kind === "audio" ? track.kind !== "audio" : track.kind !== "visual")) {
        return {
          ok: false,
          issue: makeIssue(
            "audio_track_unavailable",
            "Unlock the clip's track before editing its audio envelope.",
          ),
        };
      }

      return {
        ok: true,
        target: {
          kind: "clip",
          id: clip.clipId,
          clip,
          points: mix.envelopePoints,
          minimumTimeSeconds: 0,
          maximumTimeSeconds: timelineDurationSeconds(
            clip,
            projection.workingComposition.frameRate,
          ),
        },
      };
    }

    const trackId = target.trackId!;

    if (trackId.length === 0) {
      return {
        ok: false,
        issue: makeIssue(
          "audio_envelope_target_invalid",
          "Choose an audio track with a valid identity.",
        ),
      };
    }

    const track = projection.workingComposition.tracks.find(
      (candidate): candidate is Extract<TimelineTrackEntity, { kind: "audio" }> =>
        candidate.trackId === trackId && candidate.kind === "audio",
    );

    if (track === undefined || track.locked) {
      return {
        ok: false,
        issue: makeIssue(
          "audio_track_unavailable",
          "Choose an available, unlocked audio track for the envelope edit.",
        ),
      };
    }

    return {
      ok: true,
      target: {
        kind: "track",
        id: track.trackId,
        track,
        points: track.envelopePoints,
        minimumTimeSeconds: 0,
        maximumTimeSeconds: Math.max(1, ...projection.workingComposition.clips.map((clip) =>
          (clip.interval.startFrame + clip.interval.durationFrames) / Number(projection.workingComposition.frameRate)),
          ...track.envelopePoints.map((point) => point.timeSeconds)),
      },
    };
  }

  private pointerEnvelopePosition(
    target: EnvelopeTarget,
    bounds: DOMRect,
    pointer: { clientX: number; clientY: number },
  ): PointerEnvelopePosition {
    if (
      !Number.isFinite(bounds.left) ||
      !Number.isFinite(bounds.top) ||
      !Number.isFinite(bounds.width) ||
      !Number.isFinite(bounds.height) ||
      bounds.width <= 0 ||
      bounds.height <= 0 ||
      !Number.isFinite(pointer.clientX) ||
      !Number.isFinite(pointer.clientY) ||
      pointer.clientX < bounds.left ||
      pointer.clientX > bounds.right ||
      pointer.clientY < bounds.top ||
      pointer.clientY > bounds.bottom
    ) {
      return {
        ok: false,
        issue: makeIssue(
          "audio_envelope_pointer_invalid",
          "Place the envelope point inside the visible envelope area.",
        ),
      };
    }

    const progressX = (pointer.clientX - bounds.left) / bounds.width;
    const progressY = (pointer.clientY - bounds.top) / bounds.height;

    return {
      ok: true,
      timeSeconds:
        target.minimumTimeSeconds +
        progressX *
          (target.maximumTimeSeconds - target.minimumTimeSeconds),
      gainPercent: (1 - progressY) * 100,
    };
  }

  private targetId(target: {
    clipId?: string;
    trackId?: string;
  }): string | null {
    const hasClipId = target.clipId !== undefined;
    const hasTrackId = target.trackId !== undefined;

    if (hasClipId === hasTrackId) {
      return null;
    }

    return hasClipId ? target.clipId! : target.trackId!;
  }

  private pointsAtPosition(
    target: EnvelopeTarget,
    pointId: string,
    movedPointId: string | undefined,
    timeSeconds: number,
    gainPercent: number,
  ):
    | { ok: true; points: AudioEnvelopePoint[] }
    | { ok: false; issue: BrowserRuntimeIssue } {
    const pointsWithoutMoved = target.points.filter(
      (point) => point.pointId !== movedPointId,
    );

    if (
      movedPointId !== undefined &&
      !target.points.some((point) => point.pointId === movedPointId)
    ) {
      return {
        ok: false,
        issue: makeIssue(
          "audio_envelope_point_unavailable",
          "The selected envelope point is no longer available.",
        ),
      };
    }

    const candidate: AudioEnvelopePoint[] = [
      ...pointsWithoutMoved.map((point) => ({ ...point })),
      { pointId, timeSeconds, gainPercent },
    ].sort((left, right) => left.timeSeconds - right.timeSeconds);
    const validation = validateEnvelopePoints(
      candidate,
      target.minimumTimeSeconds,
      target.maximumTimeSeconds,
    );

    if (validation !== undefined) {
      return { ok: false, issue: validation };
    }

    if (movedPointId !== undefined) {
      const originalPoints = [...target.points].sort(
        (left, right) => left.timeSeconds - right.timeSeconds,
      );
      const originalIndex = originalPoints.findIndex(
        (point) => point.pointId === movedPointId,
      );
      const previousPoint = originalPoints[originalIndex - 1];
      const nextPoint = originalPoints[originalIndex + 1];

      if (
        (previousPoint !== undefined &&
          timeSeconds <= previousPoint.timeSeconds) ||
        (nextPoint !== undefined && timeSeconds >= nextPoint.timeSeconds)
      ) {
        return {
          ok: false,
          issue: makeIssue(
            "audio_envelope_point_crossing",
            "Move the point without crossing its neighboring envelope points.",
          ),
        };
      }
    }

    return { ok: true, points: candidate };
  }

  private rebaseEnvelope(
    points: readonly AudioEnvelopePoint[],
    startSeconds: number,
    endSeconds: number,
  ): AudioEnvelopePoint[] {
    const durationSeconds = endSeconds - startSeconds;
    const rebased = points
      .filter(
        (point) =>
          point.timeSeconds >= startSeconds &&
          point.timeSeconds <= endSeconds,
      )
      .map((point) => ({
        ...point,
        timeSeconds: point.timeSeconds - startSeconds,
      }));
    const hasStartPoint = rebased.some((point) => point.timeSeconds === 0);
    const hasEndPoint = rebased.some(
      (point) => point.timeSeconds === durationSeconds,
    );

    if (!hasStartPoint) {
      rebased.push({
        pointId: globalThis.crypto.randomUUID(),
        timeSeconds: 0,
        gainPercent: envelopeValueAt(points, startSeconds),
      });
    }

    if (!hasEndPoint) {
      rebased.push({
        pointId: globalThis.crypto.randomUUID(),
        timeSeconds: durationSeconds,
        gainPercent: envelopeValueAt(points, endSeconds),
      });
    }

    return rebased.sort((left, right) => left.timeSeconds - right.timeSeconds);
  }

  private rebasedFadeIn(
    mix: AudioClipMixProperties,
    startSeconds: number,
    endSeconds: number,
  ): AudioFadeSegment {
    const fadeEndSeconds = Math.min(endSeconds, mix.fadeInSeconds);
    if (mix.fadeInSeconds <= 0 || fadeEndSeconds <= startSeconds) {
      return {
        durationSeconds: 0,
        startGainPercent: 0,
        endGainPercent: 100,
      };
    }

    const startGainPercent = fadeInGainPercent(mix, startSeconds);
    const endGainPercent = fadeInGainPercent(mix, fadeEndSeconds);
    return {
      durationSeconds: fadeEndSeconds - startSeconds,
      startGainPercent,
      endGainPercent,
    };
  }

  private rebasedFadeOut(
    mix: AudioClipMixProperties,
    startSeconds: number,
    endSeconds: number,
    originalDurationSeconds: number,
  ): AudioFadeSegment {
    const fadeStartSeconds =
      originalDurationSeconds - mix.fadeOutSeconds;
    const activeStartSeconds = Math.max(startSeconds, fadeStartSeconds);

    if (
      mix.fadeOutSeconds <= 0 ||
      endSeconds <= activeStartSeconds
    ) {
      return {
        durationSeconds: 0,
        startGainPercent: 100,
        endGainPercent: 0,
      };
    }

    return {
      durationSeconds: endSeconds - activeStartSeconds,
      startGainPercent: fadeOutGainPercent(
        mix,
        activeStartSeconds,
        originalDurationSeconds,
      ),
      endGainPercent: fadeOutGainPercent(
        mix,
        endSeconds,
        originalDurationSeconds,
      ),
    };
  }
}
