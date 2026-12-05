import type { PointerEvent as ReactPointerEvent } from "react";
import type { KonvaEventObject } from "konva/lib/Node";

import type {
  CanvasTransformMapping,
  ClipGestureOutcome,
  CompositionCommand,
  CompositionCommandOutcome,
  CompositionCommandResult,
  CopyOutcome,
  EditingSessionClipboard,
  IAudioMixController,
  ICompositionAuthoringController,
  ITransitionEditingController,
  SourceInsertionCandidateProjection,
  SpatialGestureCandidateProjection,
  TimelineKeyCommand,
  TrackReorderGestureOutcome,
  TrackReorderOutcome,
  UndoRedoOutcome,
} from "../../contracts/editor";
import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type {
  EditorSelection,
  EditorInteractionCursor,
  SourceMediaCollectionRuntimeProjection,
  EditorWorkingProjectCompositionProjection,
  SourceMediaLibraryItemProjection,
} from "../../state/browserState";
import { EditorCompositionState } from "../../state/editor/editor-composition-state";
import { EditorUiState } from "../../state/editor/editor-ui-state";
import type {
  AudioClipMixProperties,
  AudioEnvelopePoint,
  CanvasRelativeVisualGeometry,
  CanvasRgbColor,
  CaptionVisualProperties,
  ProjectCompositionConsistencyAggregate,
  ProjectFrameAlignedInterval,
  ProjectFrameRate,
  SourceMediaMetadata,
  TimelineClipEntity,
  TimelineTrackEntity,
  TimelineTrackKind,
  TimelineTransitionEntity,
  VisualEffectParameters,
} from "../../types/domain";
import {
  ProjectFrameRate as ProjectFrameRateValue,
  SourceMediaKind,
  TimelineClipKind as TimelineClipKindValue,
  TimelineTrackKind as TimelineTrackKindValue,
  VisualEffectKind as VisualEffectKindValue,
  VisualTransitionKind as VisualTransitionKindValue,
} from "../../types/domain";
type SpatialCandidateGeometry = SpatialGestureCandidateProjection;

export type TimelineConflictChoice = "move" | "split" | "replace";
export interface PendingTimelineConflict {
  projectId: string;
  trackId: string;
  startFrame: number;
  incomingCount: number;
  commandKind: string;
  canSplit: boolean;
}

type PendingTimelineConflictState = {
  display: PendingTimelineConflict;
  previous: ProjectCompositionConsistencyAggregate;
  candidate: ProjectCompositionConsistencyAggregate;
  commandKind: string;
  affectedClipIds: string[];
  createdClipIds?: string[];
  incomingClipIds: string[];
};

type SourceInsertionGesture = {
  projectId: string;
  sourceId: string;
  trackId: string;
  startFrame: number;
  durationFrames: number;
  candidate?: {
    trackId: string;
    startFrame: number;
    durationFrames: number;
    valid: boolean;
    reason?: string;
  };
};

type TrackReorderGesture = {
  projectId: string;
  trackId: string;
  candidateTrackIds: string[];
};

type ClipGesture = {
  projectId: string;
  clipId: string;
  startX: number;
  originalTrackId: string;
  edge: "start" | "end" | null;
  originalComposition: ProjectCompositionConsistencyAggregate;
  candidateComposition: ProjectCompositionConsistencyAggregate;
  clipIds: string[];
  valid: boolean;
  snapGuideFrame?: number;
  issue?: BrowserRuntimeIssue;
};

type SpatialGestureCandidate = {
  projectId: string;
  clipId: string;
  candidate: SpatialCandidateGeometry;
  valid: boolean;
  issue?: BrowserRuntimeIssue;
};

type CaptionPlacement = {
  trackId: string;
  interval: ProjectFrameAlignedInterval;
  properties: CaptionVisualProperties;
};

type CaptionBatchValidation = {
  valid: boolean;
  issue?: BrowserRuntimeIssue;
  invalidEntryIndex?: number;
};

const MAX_TRACKS = 5;
const MAX_CLIPS = 100;
const MAX_DISTINCT_SOURCES = 20;
const DEFAULT_CROP = { x: 0, y: 0, width: 1, height: 1 } as const;

function issue(code: string, message: string): BrowserRuntimeIssue {
  return { code, message };
}

function isValidFrameRate(value: number): value is ProjectFrameRate {
  return (
    value === ProjectFrameRateValue.F24 ||
    value === ProjectFrameRateValue.F25 ||
    value === ProjectFrameRateValue.F30
  );
}

function isValidRgb(color: CanvasRgbColor): boolean {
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

function intervalEnd(interval: ProjectFrameAlignedInterval): number {
  return interval.startFrame + interval.durationFrames;
}

function clipEndFrame(clip: TimelineClipEntity): number {
  return intervalEnd(clip.interval);
}

function isVisualClip(
  clip: TimelineClipEntity,
): clip is Exclude<TimelineClipEntity, { kind: "audio" }> {
  return clip.kind !== TimelineClipKindValue.Audio;
}

function isMediaClip(
  clip: TimelineClipEntity,
): clip is Extract<TimelineClipEntity, { kind: "video" | "audio" }> {
  return clip.kind === TimelineClipKindValue.Video ||
    clip.kind === TimelineClipKindValue.Audio;
}

function copyClip(clip: TimelineClipEntity): TimelineClipEntity {
  return structuredClone(clip);
}

function sameComposition(
  left: ProjectCompositionConsistencyAggregate,
  right: ProjectCompositionConsistencyAggregate,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function sameSelection(
  left: EditorSelection | null,
  right: EditorSelection | null,
): boolean {
  if (left === null || right === null) {
    return left === right;
  }
  return left.kind === right.kind &&
    left.targetId === right.targetId &&
    (left.kind !== "volume_point" ||
      (right.kind === "volume_point" && left.pointId === right.pointId));
}

function validInterval(interval: ProjectFrameAlignedInterval): boolean {
  return (
    Number.isSafeInteger(interval.startFrame) &&
    interval.startFrame >= 0 &&
    Number.isSafeInteger(interval.durationFrames) &&
    interval.durationFrames > 0 &&
    Number.isSafeInteger(intervalEnd(interval))
  );
}

function durationSeconds(
  clip: TimelineClipEntity,
  frameRate: ProjectFrameRate,
): number {
  return clip.interval.durationFrames / Number(frameRate);
}

function sourceDuration(metadata: SourceMediaMetadata): number | null {
  return metadata.kind === SourceMediaKind.Image
    ? null
    : metadata.durationSeconds;
}

function isValidGeometry(geometry: CanvasRelativeVisualGeometry): boolean {
  return (
    Number.isFinite(geometry.xPercent) &&
    Number.isFinite(geometry.yPercent) &&
    Number.isFinite(geometry.widthPercent) &&
    geometry.widthPercent > 0 &&
    Number.isFinite(geometry.heightPercent) &&
    geometry.heightPercent > 0 &&
    Number.isFinite(geometry.rotationDegrees) &&
    Number.isFinite(geometry.opacityPercent) &&
    geometry.opacityPercent >= 0 &&
    geometry.opacityPercent <= 100 &&
    (geometry.fit === "contain" || geometry.fit === "cover") &&
    Number.isFinite(geometry.crop.x) &&
    Number.isFinite(geometry.crop.y) &&
    Number.isFinite(geometry.crop.width) &&
    geometry.crop.width > 0 &&
    Number.isFinite(geometry.crop.height) &&
    geometry.crop.height > 0 &&
    Number.isSafeInteger(geometry.fadeInFrames) &&
    geometry.fadeInFrames >= 0 &&
    Number.isSafeInteger(geometry.fadeOutFrames) &&
    geometry.fadeOutFrames >= 0
  );
}

function isValidMix(mix: AudioClipMixProperties): boolean {
  return (
    Number.isFinite(mix.gainPercent) &&
    mix.gainPercent >= 0 &&
    mix.gainPercent <= 100 &&
    typeof mix.muted === "boolean" &&
    Number.isFinite(mix.fadeInSeconds) &&
    mix.fadeInSeconds >= 0 &&
    mix.fadeInSeconds <= 2 &&
    (mix.fadeInStartGainPercent === undefined ||
      (Number.isFinite(mix.fadeInStartGainPercent) &&
        mix.fadeInStartGainPercent >= 0 &&
        mix.fadeInStartGainPercent <= 100)) &&
    (mix.fadeInEndGainPercent === undefined ||
      (Number.isFinite(mix.fadeInEndGainPercent) &&
        mix.fadeInEndGainPercent >= 0 &&
        mix.fadeInEndGainPercent <= 100)) &&
    Number.isFinite(mix.fadeOutSeconds) &&
    mix.fadeOutSeconds >= 0 &&
    mix.fadeOutSeconds <= 2 &&
    (mix.fadeOutStartGainPercent === undefined ||
      (Number.isFinite(mix.fadeOutStartGainPercent) &&
        mix.fadeOutStartGainPercent >= 0 &&
        mix.fadeOutStartGainPercent <= 100)) &&
    (mix.fadeOutEndGainPercent === undefined ||
      (Number.isFinite(mix.fadeOutEndGainPercent) &&
        mix.fadeOutEndGainPercent >= 0 &&
        mix.fadeOutEndGainPercent <= 100)) &&
    Array.isArray(mix.envelopePoints) &&
    mix.envelopePoints.every(
      (point) =>
        point.pointId.length > 0 &&
        Number.isFinite(point.timeSeconds) &&
        point.timeSeconds >= 0 &&
        Number.isFinite(point.gainPercent) &&
        point.gainPercent >= 0 &&
        point.gainPercent <= 100,
    )
  );
}

function validCaptionProperties(
  caption: CaptionVisualProperties,
  durationFrames: number,
  resolveFontFamily: ((fontFamilyId: string) => string | null) | null,
): boolean {
  return (
    typeof caption.text === "string" &&
    typeof caption.fontFamilyId === "string" &&
    caption.fontFamilyId.length > 0 &&
    resolveFontFamily !== null &&
    resolveFontFamily(caption.fontFamilyId) !== null &&
    typeof caption.bold === "boolean" &&
    typeof caption.italic === "boolean" &&
    Number.isFinite(caption.fontSizePixels) &&
    caption.fontSizePixels > 0 &&
    Number.isFinite(caption.xPercent) &&
    Number.isFinite(caption.yPercent) &&
    isValidRgb(caption.textColor) &&
    isValidRgb(caption.backgroundColor) &&
    Number.isFinite(caption.backgroundOpacityPercent) &&
    caption.backgroundOpacityPercent >= 0 &&
    caption.backgroundOpacityPercent <= 100 &&
    Number.isFinite(caption.opacityPercent) &&
    caption.opacityPercent >= 0 &&
    caption.opacityPercent <= 100 &&
    Number.isSafeInteger(caption.fadeInFrames) &&
    caption.fadeInFrames >= 0 &&
    caption.fadeInFrames <= durationFrames &&
    Number.isSafeInteger(caption.fadeOutFrames) &&
    caption.fadeOutFrames >= 0 &&
    caption.fadeOutFrames <= durationFrames
  );
}

function effectParametersValid(
  parameters: VisualEffectParameters,
): boolean {
  const between = (value: number, minimum: number, maximum: number): boolean =>
    Number.isFinite(value) && value >= minimum && value <= maximum;

  switch (parameters.kind) {
    case VisualEffectKindValue.Brightness:
      return between(parameters.amountPercent, -100, 100);
    case VisualEffectKindValue.Contrast:
    case VisualEffectKindValue.Saturation:
      return between(parameters.amountPercent, 0, 200);
    case VisualEffectKindValue.HueShift:
      return between(parameters.degrees, -180, 180);
    case VisualEffectKindValue.Exposure:
      return between(parameters.stops, -2, 2);
    case VisualEffectKindValue.Gamma:
      return between(parameters.gamma, 0.5, 2);
    case VisualEffectKindValue.Grayscale:
    case VisualEffectKindValue.Sepia:
      return between(parameters.amountPercent, 0, 100);
    case VisualEffectKindValue.GaussianBlur:
      return between(parameters.radiusPixels, 0, 20);
    case VisualEffectKindValue.Sharpen:
    case VisualEffectKindValue.Vignette:
      return between(parameters.strengthPercent, 0, 100);
    case VisualEffectKindValue.Pixelate:
      return between(parameters.blockSizePixels, 2, 32);
    case VisualEffectKindValue.ChromaKey:
      return (
        isValidRgb(parameters.keyColor) &&
        between(parameters.tolerancePercent, 0, 100)
      );
  }
}

function sourceKindMatches(
  clip: TimelineClipEntity,
  metadata: SourceMediaMetadata,
): boolean {
  if (clip.kind === TimelineClipKindValue.Video) {
    return metadata.kind === SourceMediaKind.Video;
  }
  if (clip.kind === TimelineClipKindValue.Image) {
    return metadata.kind === SourceMediaKind.Image;
  }
  if (clip.kind === TimelineClipKindValue.Audio) {
    return (
      metadata.kind === SourceMediaKind.Audio ||
      (metadata.kind === SourceMediaKind.Video && metadata.hasAudio)
    );
  }
  return true;
}

function transitionWindow(
  composition: ProjectCompositionConsistencyAggregate,
  transition: TimelineTransitionEntity,
): { trackId: string; startFrame: number; endFrame: number } | null {
  const outgoing = composition.clips.find(
    (clip) => clip.clipId === transition.outgoingClipId,
  );
  const incoming = composition.clips.find(
    (clip) => clip.clipId === transition.incomingClipId,
  );
  if (
    outgoing === undefined ||
    incoming === undefined ||
    !isVisualClip(outgoing) ||
    !isVisualClip(incoming) ||
    outgoing.trackId !== incoming.trackId ||
    clipEndFrame(outgoing) !== incoming.interval.startFrame
  ) {
    return null;
  }

  const startFrame =
    incoming.interval.startFrame - Math.floor(transition.durationFrames / 2);
  const endFrame =
    incoming.interval.startFrame + Math.ceil(transition.durationFrames / 2);
  return { trackId: outgoing.trackId, startFrame, endFrame };
}

function readTrackIdFromPointer(
  event: ReactPointerEvent<HTMLElement>,
): string | null {
  const hit = document.elementFromPoint(event.clientX, event.clientY);
  const row = hit?.closest<HTMLElement>("[data-track-id]");
  return row?.dataset.trackId ?? null;
}

function readTrimEdge(
  event: ReactPointerEvent<HTMLElement>,
): "start" | "end" | null {
  const target = event.target;
  if (!(target instanceof Element)) {
    return null;
  }
  const handle = target.closest<HTMLElement>("[data-trim-edge]");
  const value = handle?.dataset.trimEdge;
  return value === "start" || value === "end" ? value : null;
}

export class CompositionAuthoringController
  implements ICompositionAuthoringController
{
  private readonly sourceById = new Map<string, SourceMediaLibraryItemProjection>();
  private readonly insertionGestures = new Map<string, SourceInsertionGesture>();
  private readonly trackGestures = new Map<string, TrackReorderGesture>();
  private readonly clipGestures = new Map<string, ClipGesture>();
  private readonly spatialCandidates = new Map<string, SpatialGestureCandidate>();
  private readonly clipboardByProject = new Map<string, EditingSessionClipboard>();
  private readonly snapTargetsByProject = new Map<string, Map<string, number>>();
  private pendingTimelineConflict: PendingTimelineConflictState | null = null;
  private readonly conflictListeners = new Set<() => void>();
  private audioMixController: IAudioMixController | null = null;
  private transitionEditingController: ITransitionEditingController | null = null;
  private captionFontFamilyResolver:
    | ((fontFamilyId: string) => string | null)
    | null = null;

  constructor(
    private readonly compositionState: EditorCompositionState,
    private readonly editorUiState: EditorUiState,
  ) {}

  readonly subscribeTimelineConflict = (listener: () => void): (() => void) => {
    this.conflictListeners.add(listener);
    return () => this.conflictListeners.delete(listener);
  };

  readonly getTimelineConflict = (): PendingTimelineConflict | null =>
    this.pendingTimelineConflict?.display ?? null;

  cancelTimelineConflict(): void {
    if (this.pendingTimelineConflict === null) return;
    this.pendingTimelineConflict = null;
    this.conflictListeners.forEach((listener) => listener());
  }

  resolveTimelineConflict(choice: TimelineConflictChoice): CompositionCommandResult {
    const pending = this.pendingTimelineConflict;
    if (pending === null) return this.reject("", "timeline_conflict_unavailable", "There is no pending timeline conflict.");
    const projectId = pending.display.projectId;
    if (choice === "split" && !pending.display.canSplit) {
      return this.reject(projectId, "timeline_split_unavailable", "The insertion point does not split an existing clip.");
    }
    const context = this.currentContext(projectId);
    if (context === null || !sameComposition(context.projection.workingComposition, pending.previous)) {
      return this.reject(projectId, "timeline_conflict_stale", "The composition changed. Cancel and try the insertion again.");
    }
    const incomingIds = new Set(pending.incomingClipIds);
    const incoming = pending.candidate.clips.filter((clip) => incomingIds.has(clip.clipId));
    const previousClips = pending.candidate.clips.filter((clip) => !incomingIds.has(clip.clipId));
    if (choice !== "replace") {
      return this.resolveRippleInsertion(pending, incoming, previousClips, choice);
    }
    const resultClips: TimelineClipEntity[] = [...incoming];
    const affected = new Set(pending.affectedClipIds);
    try {
      for (const track of pending.candidate.tracks) {
        const insertions = incoming.filter((clip) => clip.trackId === track.trackId)
          .sort((a, b) => a.interval.startFrame - b.interval.startFrame);
        const originals = previousClips.filter((clip) => clip.trackId === track.trackId)
          .sort((a, b) => a.interval.startFrame - b.interval.startFrame);
        if (insertions.length === 0) {
          resultClips.push(...originals);
          continue;
        }
        const pieces: Array<{ clip: TimelineClipEntity; originalId: string }> = [];
        for (const original of originals) {
          const start = original.interval.startFrame;
          const end = clipEndFrame(original);
          let ranges: Array<{ start: number; end: number }> = [{ start, end }];
          if (choice === "replace") {
            for (const inserted of insertions) {
              const cutStart = inserted.interval.startFrame;
              const cutEnd = clipEndFrame(inserted);
              ranges = ranges.flatMap((range) => {
                if (cutStart >= range.end || cutEnd <= range.start) return [range];
                return [
                  ...(range.start < cutStart ? [{ start: range.start, end: cutStart }] : []),
                  ...(cutEnd < range.end ? [{ start: cutEnd, end: range.end }] : []),
                ];
              });
            }
          } else if (choice === "split") {
            for (const inserted of insertions) {
              const cut = inserted.interval.startFrame;
              ranges = ranges.flatMap((range) => cut > range.start && cut < range.end
                ? [{ start: range.start, end: cut }, { start: cut, end: range.end }]
                : [range]);
            }
          }
          if (ranges.length !== 1 || ranges[0]?.start !== start || ranges[0]?.end !== end) affected.add(original.clipId);
          ranges.forEach((range, index) => {
            const section = range.start === start && range.end === end
              ? original
              : this.retainedClipSection(projectId, pending.previous, original, range.start, range.end,
                  index === 0 ? original.clipId : globalThis.crypto.randomUUID());
            pieces.push({ clip: section, originalId: original.clipId });
          });
        }
        if (choice === "replace") {
          resultClips.push(...pieces.map((piece) => piece.clip));
          continue;
        }
        const placed: Array<{ clip: TimelineClipEntity; moved: boolean }> = [];
        const overlaps = (left: TimelineClipEntity, right: TimelineClipEntity): boolean =>
          left.interval.startFrame < clipEndFrame(right) && right.interval.startFrame < clipEndFrame(left);
        for (const piece of pieces.sort((a, b) => a.clip.interval.startFrame - b.clip.interval.startFrame)) {
          let clip = piece.clip;
          const mustMove = insertions.some((other) => overlaps(clip, other)) ||
            placed.some((other) => other.moved && overlaps(clip, other.clip));
          if (mustMove) {
            const blockers = [...insertions, ...placed.map((item) => item.clip)];
            for (;;) {
              const blocking = blockers.filter((other) => overlaps(clip, other));
              if (blocking.length === 0) break;
              const nextStart = Math.max(...blocking.map(clipEndFrame));
              clip = { ...clip, interval: { ...clip.interval, startFrame: nextStart } } as TimelineClipEntity;
            }
            affected.add(piece.originalId);
          }
          placed.push({ clip, moved: mustMove });
        }
        resultClips.push(...placed.map((item) => item.clip));
      }
      const result = this.commitCandidate(projectId, { ...pending.candidate, clips: resultClips }, pending.commandKind,
        [...affected], pending.createdClipIds, undefined, true);
      if (result.accepted) {
        this.cancelTimelineConflict();
        const retainedIds = new Set(resultClips.map((clip) => clip.clipId));
        this.clearSelectionIfRemoved(projectId, new Set(pending.previous.clips.filter((clip) => !retainedIds.has(clip.clipId)).map((clip) => clip.clipId)));
      }
      return result;
    } catch {
      return this.reject(projectId, "timeline_conflict_resolution_failed", "The clips could not be preserved for this choice. Choose another option or cancel.");
    }
  }

  private resolveRippleInsertion(
    pending: PendingTimelineConflictState,
    incoming: TimelineClipEntity[],
    previousClips: TimelineClipEntity[],
    choice: "move" | "split",
  ): CompositionCommandResult {
    const projectId = pending.display.projectId;
    const targetTrackId = pending.display.trackId;
    const trackInsertions = incoming.filter((clip) => clip.trackId === targetTrackId);
    if (trackInsertions.length === 0) return this.reject(projectId, "timeline_conflict_unavailable", "The inserted clips are unavailable.");
    const insertionStart = Math.min(...trackInsertions.map((clip) => clip.interval.startFrame));
    const insertionEnd = Math.max(...trackInsertions.map(clipEndFrame));
    const overlapsIncoming = (clip: TimelineClipEntity): boolean => trackInsertions.some((item) =>
      clip.interval.startFrame < clipEndFrame(item) && item.interval.startFrame < clipEndFrame(clip),
    );
    const moveWhole = new Set(choice === "move"
      ? previousClips.filter((clip) => clip.trackId === targetTrackId && clip.interval.startFrame < insertionStart && overlapsIncoming(clip)).map((clip) => clip.clipId)
      : []);
    const shiftFrames = Math.max(
      insertionEnd - insertionStart,
      ...previousClips.filter((clip) => moveWhole.has(clip.clipId)).map((clip) => insertionEnd - clip.interval.startFrame),
    );
    const affected = new Set(pending.affectedClipIds);
    const fps = Number(pending.candidate.frameRate);
    const cutSeconds = insertionStart / fps;
    const shiftSeconds = shiftFrames / fps;
    const targetTrack = pending.candidate.tracks.find((track) => track.trackId === targetTrackId);
    if (targetTrack === undefined || targetTrack.locked) {
      return this.reject(projectId, "timeline_ripple_locked", "Unlock the destination track, then try again.");
    }

    try {
      const splitRightIds = new Map<string, string>();
      const clips: TimelineClipEntity[] = [...incoming];
      for (const clip of previousClips) {
        if (clip.trackId !== targetTrackId) {
          clips.push(clip);
          continue;
        }
        const start = clip.interval.startFrame;
        const end = clipEndFrame(clip);
        if (end <= insertionStart) {
          clips.push(clip);
        } else if (start < insertionStart && !moveWhole.has(clip.clipId)) {
          const rightId = globalThis.crypto.randomUUID();
          const left = this.retainedClipSection(projectId, pending.previous, clip, start, insertionStart, clip.clipId);
          const right = this.retainedClipSection(projectId, pending.previous, clip, insertionStart, end, rightId);
          clips.push(left, { ...right, interval: { ...right.interval, startFrame: insertionStart + shiftFrames } } as TimelineClipEntity);
          splitRightIds.set(clip.clipId, rightId);
          affected.add(clip.clipId);
          affected.add(rightId);
        } else {
          clips.push({ ...clip, interval: { ...clip.interval, startFrame: start + shiftFrames } } as TimelineClipEntity);
          affected.add(clip.clipId);
        }
      }

      const tracks = pending.candidate.tracks.map((track): TimelineTrackEntity => {
        if (track.trackId !== targetTrackId || track.kind !== "audio" || !track.envelopePoints.some((point) => point.timeSeconds >= cutSeconds)) return track;
        const points = [...track.envelopePoints].sort((a, b) => a.timeSeconds - b.timeSeconds);
        const before = [...points].reverse().find((point) => point.timeSeconds <= cutSeconds);
        const after = points.find((point) => point.timeSeconds >= cutSeconds);
        const gain = before === undefined ? after!.gainPercent : after === undefined || before.timeSeconds === after.timeSeconds
          ? before.gainPercent
          : before.gainPercent + (after.gainPercent - before.gainPercent) * (cutSeconds - before.timeSeconds) / (after.timeSeconds - before.timeSeconds);
        const shifted = points.map((point) => point.timeSeconds >= cutSeconds
          ? { ...point, timeSeconds: point.timeSeconds + shiftSeconds }
          : point);
        if (!shifted.some((point) => point.timeSeconds === cutSeconds)) {
          shifted.push({ pointId: globalThis.crypto.randomUUID(), timeSeconds: cutSeconds, gainPercent: gain });
        }
        if (!shifted.some((point) => point.timeSeconds === cutSeconds + shiftSeconds)) {
          shifted.push({ pointId: globalThis.crypto.randomUUID(), timeSeconds: cutSeconds + shiftSeconds, gainPercent: gain });
        }
        if (shifted.some((point) => !Number.isFinite(point.timeSeconds))) {
          throw new RangeError("The shifted audio envelope exceeds the project duration.");
        }
        return { ...track, envelopePoints: shifted.sort((a, b) => a.timeSeconds - b.timeSeconds) };
      });
      const transitions = pending.candidate.transitions.map((transition) => ({
        ...transition,
        outgoingClipId: splitRightIds.get(transition.outgoingClipId) ?? transition.outgoingClipId,
      }));
      const result = this.commitCandidate(projectId, { ...pending.candidate, tracks, clips, transitions }, pending.commandKind,
        [...affected], pending.createdClipIds, undefined, true);
      if (result.accepted) this.cancelTimelineConflict();
      return result;
    } catch {
      return this.reject(projectId, "timeline_ripple_failed", "The track could not be shifted while preserving its clips and audio. Choose another option or cancel.");
    }
  }

  setAudioMixController(controller: IAudioMixController): void {
    this.audioMixController = controller;
  }

  setTransitionEditingController(controller: ITransitionEditingController): void {
    this.transitionEditingController = controller;
  }

  setCaptionFontFamilyResolver(
    resolve: (fontFamilyId: string) => string | null,
  ): void {
    this.captionFontFamilyResolver = resolve;
  }

  beginSourceInsertionGesture(
    sourceCollection: SourceMediaCollectionRuntimeProjection,
    sourceId: string,
    trackId: string,
    timelinePositionSeconds: number,
    imageDurationFrames?: number,
  ): string | null {
    const context = this.currentContext(this.compositionState.getActiveProjectId() ?? "");
    const source = this.readySource(sourceCollection, sourceId);
    if (
      context === null ||
      sourceId.length === 0 ||
      !Number.isFinite(timelinePositionSeconds) ||
      timelinePositionSeconds < 0 ||
      source === null
    ) {
      return null;
    }

    const track = context.projection.workingComposition.tracks.find(
      (candidate) => candidate.trackId === trackId,
    );
    if (track === undefined || track.locked) {
      return null;
    }

    const gestureId = globalThis.crypto.randomUUID();
    const startFrame = this.secondsToFrame(
      timelinePositionSeconds,
      context.projection.workingComposition.frameRate,
    );
    const durationFrames = this.sourceDurationFrames(
      source,
      context.projection.workingComposition.frameRate,
      imageDurationFrames ?? (source.metadata.kind === "image"
        ? 10 * Number(context.projection.workingComposition.frameRate)
        : undefined),
    );
    if (durationFrames === null) {
      return null;
    }
    this.insertionGestures.forEach((gesture, activeGestureId) => {
      if (gesture.projectId === context.projection.projectId) {
        this.insertionGestures.delete(activeGestureId);
      }
    });
    this.insertionGestures.set(gestureId, {
      projectId: context.projection.projectId,
      sourceId,
      trackId,
      startFrame,
      durationFrames,
    });
    return gestureId;
  }

  updateSourceInsertionCandidate(
    sourceCollection: SourceMediaCollectionRuntimeProjection,
    gestureId: string,
    trackId: string,
    timelinePositionSeconds: number,
  ): SourceInsertionCandidateProjection | null {
    const gesture = this.insertionGestures.get(gestureId);
    if (gesture === undefined) {
      return null;
    }

    const context = this.currentContext(gesture.projectId);
    const source = this.readySource(sourceCollection, gesture.sourceId);
    if (
      context === null ||
      source === null ||
      !Number.isFinite(timelinePositionSeconds) ||
      timelinePositionSeconds < 0
    ) {
      const candidate: SourceInsertionCandidateProjection = {
        sourceId: gesture.sourceId,
        trackId,
        startFrame: gesture.startFrame,
        durationFrames: gesture.durationFrames,
        valid: false,
        reason: source === null
          ? "Refresh the confirmed source collection before inserting media."
          : "The active project or insertion position is unavailable.",
      };
      gesture.candidate = candidate;
      return candidate;
    }

    const track = context.projection.workingComposition.tracks.find(
      (candidate) => candidate.trackId === trackId,
    );
    const startFrame = this.secondsToFrame(
      timelinePositionSeconds,
      context.projection.workingComposition.frameRate,
    );
    const placement = this.sourceInsertionCandidate(
      gesture.projectId,
      context.projection,
      source,
      track,
      startFrame,
      gesture.durationFrames,
    );
    const candidate: SourceInsertionCandidateProjection = {
      sourceId: gesture.sourceId,
      trackId,
      startFrame,
      durationFrames: gesture.durationFrames,
      valid: placement.issue === undefined,
      ...(placement.issue === undefined
        ? {}
        : { reason: placement.issue.message }),
    };
    gesture.candidate = candidate;
    return candidate;
  }

  commitSourceInsertionGesture(
    sourceCollection: SourceMediaCollectionRuntimeProjection,
    gestureId: string,
    sourceId: string,
    trackId: string,
    timelinePositionSeconds: number,
  ): { accepted: boolean; clipId?: string; reason?: string } {
    const gesture = this.insertionGestures.get(gestureId);
    this.insertionGestures.delete(gestureId);

    if (
      gesture === undefined ||
      gesture.sourceId !== sourceId
    ) {
      return {
        accepted: false,
        reason: "The source insertion gesture is no longer current.",
      };
    }

    if (!Number.isFinite(timelinePositionSeconds) || timelinePositionSeconds < 0) {
      return {
        accepted: false,
        reason: "Choose a valid nonnegative project position for the source.",
      };
    }

    const context = this.currentContext(gesture.projectId);
    const source = this.readySource(sourceCollection, sourceId);
    if (context === null || source === null) {
      return {
        accepted: false,
        reason: "Refresh the confirmed source collection before inserting media.",
      };
    }

    const startFrame = this.secondsToFrame(
      timelinePositionSeconds,
      context.projection.workingComposition.frameRate,
    );
    const result = this.insertReadySource({
      projectId: gesture.projectId,
      sourceId,
      sourceCollection,
      trackId,
      startFrame,
      durationFrames: gesture.durationFrames,
    });
    return result.accepted
      ? { accepted: true, clipId: result.createdClipIds?.[0] }
      : {
          accepted: false,
          reason: result.issue?.message ?? "The source could not be inserted.",
        };
  }

  cancelSourceInsertionGesture(gestureId: string): boolean {
    return this.insertionGestures.delete(gestureId);
  }

  commitCommand(
    projectId: string,
    command: CompositionCommand,
  ): CompositionCommandOutcome {
    if (this.currentContext(projectId) === null) {
      return this.reject(projectId, "project_unavailable", "Open the project before applying this composition command.");
    }

    switch (command.kind) {
      case "track_add":
        return this.addTrack({ projectId, type: command.type });
      case "track_remove":
        return this.removeTrack({
          projectId,
          trackId: command.trackId,
          ...(command.confirmed === undefined
            ? {}
            : { confirmed: command.confirmed }),
        });
      case "track_rename":
        return this.renameTrack({
          projectId,
          trackId: command.trackId,
          name: command.name,
        });
      case "track_lock":
        return this.setTrackLocked({
          projectId,
          trackId: command.trackId,
          locked: command.locked,
        });
      case "track_mute":
        return this.setTrackMuted({
          projectId,
          trackId: command.trackId,
          muted: command.muted,
        });
      case "track_visibility":
        return this.setTrackVisible({
          projectId,
          trackId: command.trackId,
          visible: command.visible,
        });
      case "track_reorder":
      {
        const outcome = this.reorderTrack({
          projectId,
          trackId: command.trackId,
          direction: command.direction,
        });
        return outcome.accepted
          ? this.acceptedCurrentComposition(projectId)
          : this.reject(
              projectId,
              outcome.issue?.code ?? "track_reorder_rejected",
              outcome.issue?.message ?? "The track could not be reordered.",
            );
      }
      case "clip_move":
        return this.moveSelectedClipsByFrames({
          projectId,
          clipIds: command.clipIds,
          deltaFrames: command.deltaFrames,
        });
      case "clip_trim":
        return this.trimSelectedClipByFrames({
          projectId,
          clipId: command.clipId,
          edge: command.edge,
          deltaFrames: command.deltaFrames,
        });
      case "clip_cut":
        return this.cutSelectedClipsAtPlayhead({
          projectId,
          clipIds: command.clipIds,
          playheadFrame: command.playheadFrame,
        });
      case "clip_delete":
        return this.deleteSelectedClips({
          projectId,
          clipIds: command.clipIds,
        });
      case "clip_ripple_delete":
        return this.rippleDelete({ projectId, clipId: command.clipId });
      case "clip_group":
        return this.group({
          projectId,
          selectedClipIds: command.selectedClipIds,
        });
      case "clip_ungroup":
        return this.ungroup({
          projectId,
          selectedClipIds: command.selectedClipIds,
        });
      case "clip_paste":
        return command.clipboard === undefined
          ? this.pasteAtPlayhead({ projectId, playheadFrame: command.playheadFrame })
          : this.pasteClipboardAtPlayhead({
              projectId,
              playheadFrame: command.playheadFrame,
              clipboard: command.clipboard,
            });
      case "project_settings":
        return this.applyProjectSettings({
          projectId,
          ...(command.backgroundColor === undefined
            ? {}
            : { backgroundColor: command.backgroundColor }),
          ...(command.frameRate === undefined
            ? {}
            : { frameRate: command.frameRate }),
        });
      default: {
        const exhaustive: never = command;
        return this.reject(
          projectId,
          "composition_command_unsupported",
          `The composition command ${String(exhaustive)} is not supported.`,
        );
      }
    }
  }

  acceptCommand(input: {
    projectId: string;
    command: CompositionCommand;
  }): CompositionCommandResult {
    return this.commitCommand(input.projectId, input.command);
  }

  cancelGesture(projectId: string): void {
    /*  */
    this.insertionGestures.forEach((gesture, gestureId) => {
      if (gesture.projectId === projectId) {
        this.insertionGestures.delete(gestureId);
      }
    });
    this.trackGestures.delete(projectId);
    this.clipGestures.delete(projectId);
    this.spatialCandidates.delete(projectId);
    this.compositionState.clearGestureCandidate(projectId);
    this.audioMixController?.cancelVolumePointGesture(projectId);
  }

  undo(projectId: string): UndoRedoOutcome {
    /*  */
    const projection = this.compositionState.getProjectProjection(projectId);
    if (projection === null || projection.projectId !== projectId) {
      return { available: false, accepted: false };
    }
    const available = projection.undoStack.length > 0;
    return {
      available,
      accepted: available &&
        this.compositionState.restoreHistoryCommand(projectId, "undo"),
    };
  }

  redo(projectId: string): UndoRedoOutcome {
    /*  */
    const projection = this.compositionState.getProjectProjection(projectId);
    if (projection === null || projection.projectId !== projectId) {
      return { available: false, accepted: false };
    }
    const available = projection.redoStack.length > 0;
    return {
      available,
      accepted: available &&
        this.compositionState.restoreHistoryCommand(projectId, "redo"),
    };
  }

  canUndo(projectId: string): boolean {
    const projection = this.compositionState.getProjectProjection(projectId);
    return projection !== null && projection.undoStack.length > 0;
  }

  canRedo(projectId: string): boolean {
    const projection = this.compositionState.getProjectProjection(projectId);
    return projection !== null && projection.redoStack.length > 0;
  }

  addTrack(input: {
    projectId: string;
    type: TimelineTrackKind;
  }): CompositionCommandOutcome {
    /*  */
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return this.reject(input.projectId, "project_unavailable", "Open the project before adding a track.");
    }

    const composition = context.projection.workingComposition;
    if (
      input.type !== TimelineTrackKindValue.Visual &&
      input.type !== TimelineTrackKindValue.Audio
    ) {
      return this.reject(input.projectId, "track_kind_invalid", "Choose a supported track type.");
    }
    if (composition.tracks.length >= MAX_TRACKS) {
      return this.reject(input.projectId, "track_limit_reached", "A project can contain no more than five tracks.");
    }

    const trackId = globalThis.crypto.randomUUID();
    let track: TimelineTrackEntity;
    if (input.type === TimelineTrackKindValue.Visual) {
      track = {
        trackId,
        kind: "visual",
        name: "Visual",
        locked: false,
        muted: false,
        visible: true,
      };
    } else {
      track = {
        trackId,
        kind: "audio",
        name: "Audio",
        locked: false,
        muted: false,
        gainPercent: 100,
        envelopePoints: [],
      };
    }

    const tracks = [...composition.tracks];
    const lastMatchingIndex = tracks.reduce(
      (last, candidate, index) =>
        candidate.kind === input.type ? index : last,
      -1,
    );
    tracks.splice(lastMatchingIndex < 0 ? tracks.length : lastMatchingIndex + 1, 0, track);

    return this.commitCandidate(
      input.projectId,
      { ...composition, tracks },
      "track_add",
      [],
    );
  }

  removeTrack(input: {
    projectId: string;
    trackId: string;
    confirmed?: boolean;
  }): CompositionCommandOutcome {
    /*  */
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return this.reject(input.projectId, "project_unavailable", "Open the project before removing a track.");
    }
    const composition = context.projection.workingComposition;
    const track = composition.tracks.find(
      (candidate) => candidate.trackId === input.trackId,
    );
    if (track === undefined) {
      return this.reject(input.projectId, "track_unavailable", "The selected track is no longer available.");
    }
    if (composition.tracks.length <= 1) {
      return this.reject(input.projectId, "minimum_track_count", "A project must retain at least one track.");
    }

    const clipsOnTrack = composition.clips.filter(
      (clip) => clip.trackId === input.trackId,
    );
    if (clipsOnTrack.length > 0 && input.confirmed !== true) {
      return this.reject(input.projectId, "track_confirmation_required", "Confirm removal of this nonempty track.");
    }

    const removedClipIds = new Set(clipsOnTrack.map((clip) => clip.clipId));
    const nextComposition: ProjectCompositionConsistencyAggregate = {
      ...composition,
      tracks: composition.tracks.filter(
        (candidate) => candidate.trackId !== input.trackId,
      ),
      clips: composition.clips.filter(
        (clip) => !removedClipIds.has(clip.clipId),
      ),
      transitions: composition.transitions.filter(
        (transition) =>
          !removedClipIds.has(transition.outgoingClipId) &&
          !removedClipIds.has(transition.incomingClipId),
      ),
    };
    const result = this.commitCandidate(
      input.projectId,
      nextComposition,
      "track_remove",
      [...removedClipIds],
    );
    if (result.accepted) {
      this.clearSelectionIfRemoved(input.projectId, removedClipIds);
    }
    return result;
  }

  renameTrack(input: {
    projectId: string;
    trackId: string;
    name: string;
  }): CompositionCommandOutcome {
    /*  */
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return this.reject(input.projectId, "project_unavailable", "Open the project before renaming a track.");
    }
    const composition = context.projection.workingComposition;
    if (!composition.tracks.some((track) => track.trackId === input.trackId)) {
      return this.reject(input.projectId, "track_unavailable", "The selected track is no longer available.");
    }
    return this.commitCandidate(
      input.projectId,
      {
        ...composition,
        tracks: composition.tracks.map((track) =>
          track.trackId === input.trackId ? { ...track, name: input.name } : track,
        ),
      },
      "track_rename",
      [],
    );
  }

  setTrackLocked(input: {
    projectId: string;
    trackId: string;
    locked: boolean;
  }): CompositionCommandOutcome {
    /*  */
    return this.updateTrackBoolean(input, "locked", "track_lock");
  }

  setTrackMuted(input: {
    projectId: string;
    trackId: string;
    muted: boolean;
  }): CompositionCommandOutcome {
    /*  */
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return this.reject(input.projectId, "project_unavailable", "Open the project before muting a track.");
    }
    const track = context.projection.workingComposition.tracks.find(
      (candidate) => candidate.trackId === input.trackId,
    );
    if (track === undefined) {
      return this.reject(input.projectId, "track_unavailable", "The selected track is no longer available.");
    }
    return this.commitCandidate(
      input.projectId,
      {
        ...context.projection.workingComposition,
        tracks: context.projection.workingComposition.tracks.map((candidate) =>
          candidate.trackId === input.trackId
            ? { ...candidate, muted: input.muted }
            : candidate,
        ),
      },
      "track_mute",
      [],
    );
  }

  setTrackVisible(input: {
    projectId: string;
    trackId: string;
    visible: boolean;
  }): CompositionCommandOutcome {
    /*  */
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return this.reject(input.projectId, "project_unavailable", "Open the project before changing track visibility.");
    }
    const track = context.projection.workingComposition.tracks.find(
      (candidate) => candidate.trackId === input.trackId,
    );
    if (track === undefined || track.kind !== "visual") {
      return this.reject(input.projectId, "visual_track_required", "Visibility applies only to a visual track.");
    }
    return this.commitCandidate(
      input.projectId,
      {
        ...context.projection.workingComposition,
        tracks: context.projection.workingComposition.tracks.map((candidate) =>
          candidate.trackId === input.trackId && candidate.kind === "visual"
            ? { ...candidate, visible: input.visible }
            : candidate,
        ),
      },
      "track_visibility",
      [],
    );
  }

  beginTrackReorder(input: {
    projectId: string;
    trackId: string;
    event: ReactPointerEvent<HTMLElement>;
  }): TrackReorderGestureOutcome {
    /*  */
    const context = this.currentContext(input.projectId);
    if (
      context === null ||
      !context.projection.workingComposition.tracks.some(
        (track) => track.trackId === input.trackId,
      )
    ) {
      return {
        active: false,
        valid: false,
        issue: issue("track_unavailable", "The track is not part of the active project."),
      };
    }
    const candidateTrackIds = context.projection.workingComposition.tracks.map(
      (track) => track.trackId,
    );
    this.trackGestures.set(input.projectId, {
      projectId: input.projectId,
      trackId: input.trackId,
      candidateTrackIds,
    });
    return { active: true, valid: true, candidateTrackIds };
  }

  updateTrackReorder(input: {
    projectId: string;
    event: ReactPointerEvent<HTMLElement>;
  }): TrackReorderGestureOutcome {
    /*  */
    const gesture = this.trackGestures.get(input.projectId);
    const context = this.currentContext(input.projectId);
    if (gesture === undefined || context === null) {
      return {
        active: false,
        valid: false,
        issue: issue("track_reorder_unavailable", "There is no current track reorder gesture."),
      };
    }
    const targetTrackId = readTrackIdFromPointer(input.event);
    if (targetTrackId === null) {
      return {
        active: true,
        valid: false,
        candidateTrackIds: gesture.candidateTrackIds,
        issue: issue("track_reorder_target_unavailable", "The pointer is not over a track row."),
      };
    }

    const trackIds = context.projection.workingComposition.tracks.map(
      (track) => track.trackId,
    );
    const sourceIndex = trackIds.indexOf(gesture.trackId);
    const targetIndex = trackIds.indexOf(targetTrackId);
    if (sourceIndex < 0 || targetIndex < 0) {
      return {
        active: true,
        valid: false,
        candidateTrackIds: gesture.candidateTrackIds,
        issue: issue("track_reorder_target_unavailable", "The track order changed during the gesture."),
      };
    }
    const candidate = [...trackIds];
    const [moved] = candidate.splice(sourceIndex, 1);
    candidate.splice(targetIndex, 0, moved);
    gesture.candidateTrackIds = candidate;
    return { active: true, valid: true, candidateTrackIds: candidate };
  }

  commitTrackReorder(input: {
    projectId: string;
    event: ReactPointerEvent<HTMLElement>;
  }): CompositionCommandOutcome {
    /*  */
    const gesture = this.trackGestures.get(input.projectId);
    this.trackGestures.delete(input.projectId);
    if (gesture === undefined) {
      return this.reject(input.projectId, "track_reorder_unavailable", "There is no current track reorder gesture.");
    }
    const updated = this.updateConsumedTrackGesture(gesture, input.event);
    if (updated === null) {
      return this.reject(input.projectId, "track_reorder_invalid", "The track order could not be resolved.");
    }
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return this.reject(input.projectId, "project_unavailable", "The project changed during the reorder.");
    }
    const byId = new Map(
      context.projection.workingComposition.tracks.map((track) => [track.trackId, track]),
    );
    const tracks = updated.map((trackId) => {
      const track = byId.get(trackId);
      if (track === undefined) {
        throw new Error("A track reorder candidate contains an unknown track identity.");
      }
      return track;
    });
    return this.commitCandidate(
      input.projectId,
      { ...context.projection.workingComposition, tracks },
      "track_reorder",
      [],
    );
  }

  cancelTrackReorder(projectId: string): void {
    /*  */
    this.trackGestures.delete(projectId);
  }

  reorderTrack(input: {
    projectId: string;
    trackId: string;
    direction: "up" | "down";
  }): TrackReorderOutcome {
    /*  */
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return {
        available: false,
        accepted: false,
        issue: issue("project_unavailable", "Open the project before reordering tracks."),
      };
    }
    const tracks = [...context.projection.workingComposition.tracks];
    const index = tracks.findIndex((track) => track.trackId === input.trackId);
    if (index < 0) {
      return {
        available: false,
        accepted: false,
        issue: issue("track_unavailable", "The selected track is no longer available."),
      };
    }
    const destination = input.direction === "up" ? index - 1 : index + 1;
    if (destination < 0 || destination >= tracks.length) {
      return {
        available: false,
        accepted: false,
        issue: issue("track_reorder_boundary", "The track cannot move farther in that direction."),
      };
    }
    const [track] = tracks.splice(index, 1);
    tracks.splice(destination, 0, track);
    const result = this.commitCandidate(
      input.projectId,
      { ...context.projection.workingComposition, tracks },
      "track_reorder",
      [],
    );
    return {
      available: true,
      accepted: result.accepted,
      ...(result.issue === undefined ? {} : { issue: result.issue }),
    };
  }

  beginClipGesture(input: {
    projectId: string;
    clipId: string;
    event: ReactPointerEvent<HTMLElement>;
  }): ClipGestureOutcome {
    const context = this.currentContext(input.projectId);
    const clip = context?.projection.workingComposition.clips.find(
      (candidate) => candidate.clipId === input.clipId,
    );
    if (context === null || clip === undefined) {
      return {
        active: false,
        valid: false,
        issue: issue("clip_unavailable", "The selected clip is not part of the active project."),
      };
    }

    const composition = context.projection.workingComposition;
    const edge = readTrimEdge(input.event);
    const selectedIds = edge === null &&
      context.cursor?.selectedClipIds.includes(input.clipId)
      ? context.cursor.selectedClipIds
      : [input.clipId];
    const affectedIds = new Set(selectedIds);
    if (edge === null) {
      for (const selectedId of selectedIds) {
        const selectedClip = composition.clips.find(
          (candidate) => candidate.clipId === selectedId,
        );
        if (selectedClip?.groupId !== undefined) {
          composition.clips
            .filter((candidate) => candidate.groupId === selectedClip.groupId)
            .forEach((candidate) => affectedIds.add(candidate.clipId));
        }
      }
    }
    const clipIds = composition.clips
      .filter((candidate) => affectedIds.has(candidate.clipId))
      .map((candidate) => candidate.clipId);
    const tracksById = new Map(
      composition.tracks.map((candidate) => [candidate.trackId, candidate]),
    );
    if (
      clipIds.length === 0 ||
      clipIds.some((clipId) => {
        const selectedClip = composition.clips.find(
          (candidate) => candidate.clipId === clipId,
        );
        const selectedTrack = selectedClip === undefined
          ? undefined
          : tracksById.get(selectedClip.trackId);
        return selectedTrack === undefined || selectedTrack.locked;
      })
    ) {
      return {
        active: false,
        valid: false,
        issue: issue("track_locked", "Unlock the clip's track before editing it."),
      };
    }

    this.clipGestures.set(input.projectId, {
      projectId: input.projectId,
      clipId: input.clipId,
      startX: input.event.clientX,
      originalTrackId: clip.trackId,
      edge,
      originalComposition: composition,
      candidateComposition: composition,
      clipIds,
      valid: true,
    });
    return { active: true, valid: true };
  }

  updateClipGesture(input: {
    projectId: string;
    event: ReactPointerEvent<HTMLElement>;
    altKey: boolean;
  }): ClipGestureOutcome {
    const gesture = this.clipGestures.get(input.projectId);
    const context = this.currentContext(input.projectId);
    if (gesture === undefined || context === null) {
      return {
        active: false,
        valid: false,
        issue: issue("clip_gesture_unavailable", "There is no current clip gesture."),
      };
    }

    const original = gesture.originalComposition.clips.find(
      (clip) => clip.clipId === gesture.clipId,
    );
    if (original === undefined) {
      gesture.valid = false;
      gesture.issue = issue("clip_unavailable", "The clip changed during the gesture.");
      return { active: true, valid: false, issue: gesture.issue };
    }

    const viewport = this.editorUiState.getTimelineViewport(input.projectId);
    const view = this.editorUiState.getView(input.projectId);
    const pixelsPerFrame =
      viewport?.scale ??
      (48 * (view?.timelineZoom ?? 1)) /
        Number(gesture.originalComposition.frameRate);
    if (!Number.isFinite(pixelsPerFrame) || pixelsPerFrame <= 0) {
      gesture.valid = false;
      gesture.snapGuideFrame = undefined;
      gesture.issue = issue("timeline_scale_invalid", "The timeline scale is unavailable for clip movement.");
      return { active: true, valid: false, issue: gesture.issue };
    }
    let deltaFrames = Math.round(
      (input.event.clientX - gesture.startX) / pixelsPerFrame,
    );
    const targetTrackId = gesture.edge === null
      ? readTrackIdFromPointer(input.event)
      : gesture.originalTrackId;
    if (targetTrackId === null) {
      gesture.valid = false;
      gesture.snapGuideFrame = undefined;
      gesture.issue = issue("clip_track_target_unavailable", "The pointer is not over a timeline track.");
      return { active: true, valid: false, issue: gesture.issue };
    }

    const tracks = gesture.originalComposition.tracks;
    const originalTrackIndex = tracks.findIndex(
      (track) => track.trackId === gesture.originalTrackId,
    );
    const targetTrackIndex = tracks.findIndex(
      (track) => track.trackId === targetTrackId,
    );
    const trackDelta = targetTrackIndex - originalTrackIndex;
    if (targetTrackIndex < 0 || originalTrackIndex < 0) {
      gesture.valid = false;
      gesture.snapGuideFrame = undefined;
      gesture.issue = issue("clip_track_target_unavailable", "The target track changed during the gesture.");
      return { active: true, valid: false, issue: gesture.issue };
    }

    const trackById = new Map(tracks.map((track) => [track.trackId, track]));
    for (const clipId of gesture.clipIds) {
      const sourceClip = gesture.originalComposition.clips.find(
        (candidate) => candidate.clipId === clipId,
      );
      if (sourceClip === undefined) {
        gesture.valid = false;
        gesture.snapGuideFrame = undefined;
        gesture.issue = issue("clip_unavailable", "A selected clip changed during the gesture.");
        return { active: true, valid: false, issue: gesture.issue };
      }
      const destinationTrackIndex = tracks.findIndex(
        (track) => track.trackId === sourceClip.trackId,
      ) + trackDelta;
      const destinationTrack = tracks[destinationTrackIndex];
      if (
        destinationTrack === undefined ||
        destinationTrack.locked ||
        trackById.get(sourceClip.trackId) === undefined
      ) {
        gesture.valid = false;
        gesture.snapGuideFrame = undefined;
        gesture.issue = issue("clip_track_target_invalid", "Every selected clip needs a compatible unlocked destination track.");
        return { active: true, valid: false, issue: gesture.issue };
      }
    }

    const snap = this.resolveClipGestureSnap(
      gesture,
      deltaFrames,
      pixelsPerFrame,
      input.altKey,
    );
    deltaFrames = snap.deltaFrames;
    gesture.snapGuideFrame = snap.guideFrame;
    const candidateClips = gesture.originalComposition.clips.map((clip) => {
      if (!gesture.clipIds.includes(clip.clipId)) {
        return clip;
      }
      if (clip.clipId !== original.clipId) {
        const sourceTrackIndex = tracks.findIndex(
          (track) => track.trackId === clip.trackId,
        );
        const destinationTrackId = tracks[sourceTrackIndex + trackDelta]?.trackId;
        return {
          ...clip,
          ...(destinationTrackId === undefined
            ? {}
            : { trackId: destinationTrackId }),
          interval: {
            ...clip.interval,
            startFrame: clip.interval.startFrame + deltaFrames,
          },
        };
      }
      return this.applyClipGestureDelta(
        clip,
        targetTrackId,
        deltaFrames,
        gesture.edge,
        gesture.originalComposition.frameRate,
      );
    });
    const candidate: ProjectCompositionConsistencyAggregate = {
      ...gesture.originalComposition,
      clips: candidateClips,
    };
    const reconciled = this.reconcileOrphanedTransitions(
      input.projectId,
      gesture.originalComposition,
      candidate,
      gesture.clipIds,
    );
    const previewCandidate = "composition" in reconciled ? reconciled.composition : candidate;
    const validation = "issue" in reconciled
      ? reconciled.issue
      : this.validateComposition(
          input.projectId,
          previewCandidate,
          gesture.originalComposition,
        );
    gesture.candidateComposition = previewCandidate;
    gesture.valid = validation === undefined;
    gesture.issue = validation;
    this.compositionState.setGestureCandidate(input.projectId, {
      kind: "clip",
      clipId: gesture.clipId,
      candidate: previewCandidate,
      valid: gesture.valid,
      altKey: input.altKey,
      ...(gesture.snapGuideFrame === undefined
        ? {}
        : { snapGuideFrame: gesture.snapGuideFrame }),
    });
    return {
      active: true,
      valid: gesture.valid,
      candidate: previewCandidate,
      ...(gesture.snapGuideFrame === undefined
        ? {}
        : { snapGuideFrame: gesture.snapGuideFrame }),
      ...(validation === undefined ? {} : { issue: validation }),
    };
  }

  commitClipGesture(input: {
    projectId: string;
    event: ReactPointerEvent<HTMLElement>;
  }): CompositionCommandResult {
    /*  */
    const gesture = this.clipGestures.get(input.projectId);
    if (gesture === undefined) {
      return this.reject(input.projectId, "clip_gesture_unavailable", "There is no current clip gesture.");
    }
    this.updateClipGesture({
      projectId: input.projectId,
      event: input.event,
      altKey: input.event.altKey,
    });
    this.clipGestures.delete(input.projectId);
    this.compositionState.clearGestureCandidate(input.projectId);
    if (!gesture.valid && !(gesture.edge === null && gesture.issue?.code === "visual_overlap_invalid")) {
      return this.reject(
        input.projectId,
        gesture.issue?.code ?? "clip_gesture_invalid",
        gesture.issue?.message ?? "The clip placement is invalid.",
      );
    }

    if (
      gesture.edge !== null &&
      gesture.candidateComposition.clips.some(
        (clip) =>
          clip.clipId === gesture.clipId &&
          (clip.kind === "audio" || clip.kind === "video"),
      )
    ) {
      return this.audioClipTrimOrCutAccepted({
        projectId: input.projectId,
        priorComposition: gesture.originalComposition,
        candidateComposition: gesture.candidateComposition,
        affectedClipIds: [gesture.clipId],
      });
    }

    return this.commitCandidate(
      input.projectId,
      gesture.candidateComposition,
      gesture.edge === null ? "clip_move" : "clip_trim",
      gesture.clipIds,
    );
  }

  cancelClipGesture(projectId: string): void {
    /*  */
    this.clipGestures.delete(projectId);
    this.compositionState.clearGestureCandidate(projectId);
  }

  cut(input: {
    projectId: string;
    clipIds: string[];
    playheadFrame: number;
  }): CompositionCommandOutcome {
    /*  */
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return this.reject(input.projectId, "project_unavailable", "Open the project before cutting clips.");
    }
    const composition = context.projection.workingComposition;
    if (
      !Number.isSafeInteger(input.playheadFrame) ||
      input.playheadFrame < 0 ||
      input.clipIds.length === 0
    ) {
      return this.reject(input.projectId, "cut_position_invalid", "Choose clips and a valid project-frame playhead.");
    }

    const selected = input.clipIds.map((clipId) =>
      composition.clips.find((clip) => clip.clipId === clipId),
    );
    if (selected.some((clip) => clip === undefined)) {
      return this.reject(input.projectId, "clip_unavailable", "One or more selected clips are no longer available.");
    }

    const createdClipIds: string[] = [];
    const affectedClipIds: string[] = [];
    const clips: TimelineClipEntity[] = [];
    for (const clip of composition.clips) {
      if (!input.clipIds.includes(clip.clipId)) {
        clips.push(clip);
        continue;
      }
      const track = composition.tracks.find(
        (candidate) => candidate.trackId === clip.trackId,
      );
      if (track === undefined || track.locked) {
        return this.reject(input.projectId, "track_locked", "Unlock every selected clip's track before cutting.");
      }
      if (
        input.playheadFrame <= clip.interval.startFrame ||
        input.playheadFrame >= clipEndFrame(clip)
      ) {
        return this.reject(input.projectId, "cut_position_invalid", "The playhead must be strictly inside every selected clip.");
      }

      const firstDuration = input.playheadFrame - clip.interval.startFrame;
      const secondDuration = clip.interval.durationFrames - firstDuration;
      const firstClip = {
        ...clip,
        interval: { ...clip.interval, durationFrames: firstDuration },
      } as TimelineClipEntity;
      const secondClipId = globalThis.crypto.randomUUID();
      let secondClip: TimelineClipEntity = {
        ...clip,
        clipId: secondClipId,
        interval: {
          startFrame: input.playheadFrame,
          durationFrames: secondDuration,
        },
      } as TimelineClipEntity;

      if (clip.kind === "video" || clip.kind === "audio") {
        secondClip = {
          ...secondClip,
          sourceStartSeconds:
            clip.sourceStartSeconds +
            (firstDuration / Number(composition.frameRate)) * clip.playbackSpeed,
        } as TimelineClipEntity;
      }
      clips.push(firstClip, secondClip);
      createdClipIds.push(secondClipId);
      affectedClipIds.push(clip.clipId, secondClipId);
    }

    const candidate: ProjectCompositionConsistencyAggregate = {
      ...composition,
      clips,
    };
    const result = this.audioClipTrimOrCutAccepted({
      projectId: input.projectId,
      priorComposition: composition,
      candidateComposition: candidate,
      affectedClipIds,
    });
    return result.accepted
      ? { ...result, createdClipIds }
      : result;
  }

  copy(input: {
    projectId: string;
    clipIds: string[];
  }): CopyOutcome {
    /*  */
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return {
        copied: false,
        issue: issue("project_unavailable", "Open the project before copying clips."),
      };
    }
    const composition = context.projection.workingComposition;
    const selected = input.clipIds.map((clipId) =>
      composition.clips.find((clip) => clip.clipId === clipId),
    );
    if (selected.length === 0 || selected.some((clip) => clip === undefined)) {
      return {
        copied: false,
        issue: issue("clip_unavailable", "Select available clips before copying."),
      };
    }

    const clips = selected.filter(
      (clip): clip is TimelineClipEntity => clip !== undefined,
    );
    const firstStart = Math.min(...clips.map((clip) => clip.interval.startFrame));
    this.clipboardByProject.set(input.projectId, {
      projectId: input.projectId,
      clips: clips.map((clip) => ({
        clip: copyClip(clip),
        relativeStartFrame: clip.interval.startFrame - firstStart,
      })),
    });
    return { copied: true, clipboardProjectId: input.projectId };
  }

  copySelectedClips(input: {
    projectId: string;
    clipIds: string[];
  }): CopyOutcome {
    return this.copy(input);
  }

  pasteAtPlayhead(input: {
    projectId: string;
    playheadFrame: number;
  }): CompositionCommandOutcome {
    /*  */
    const clipboard = this.clipboardByProject.get(input.projectId);
    if (clipboard === undefined) {
      return this.reject(input.projectId, "clipboard_unavailable", "Copy clips in this project before pasting.");
    }
    return this.pasteClipboard(input.projectId, input.playheadFrame, clipboard);
  }

  canPasteAtPlayhead(projectId: string, playheadFrame: number): boolean {
    const context = this.currentContext(projectId);
    const clipboard = this.clipboardByProject.get(projectId);
    if (context === null || clipboard === undefined || !Number.isSafeInteger(playheadFrame) || playheadFrame < 0) return false;
    const composition = context.projection.workingComposition;
    if (composition.clips.length + clipboard.clips.length > MAX_CLIPS) return false;
    const destinationTracks = this.pasteDestinationTracks(projectId, composition, clipboard);
    if (destinationTracks === null) return false;
    return clipboard.clips.every(({ clip, relativeStartFrame }) => {
      const track = destinationTracks.get(clip.trackId);
      const start = playheadFrame + relativeStartFrame;
      const end = start + clip.interval.durationFrames;
      if (track === undefined || track.locked || !Number.isSafeInteger(end)) return false;
      return start >= 0;
    });
  }

  canAddTrack(projectId: string): boolean {
    const context = this.currentContext(projectId);
    return context !== null && context.projection.workingComposition.tracks.length < MAX_TRACKS;
  }

  pasteClipboardAtPlayhead(input: {
    projectId: string;
    playheadFrame: number;
    clipboard: EditingSessionClipboard;
  }): CompositionCommandOutcome {
    return this.pasteClipboardInput(input);
  }

  private pasteClipboardInput(input: {
    projectId: string;
    playheadFrame: number;
    clipboard: unknown;
  }): CompositionCommandResult {
    const clipboard = this.readClipboard(input.clipboard);
    if (clipboard === null) {
      return this.reject(input.projectId, "clipboard_contract_unavailable", "The editing-session clipboard does not match the required project-scoped contract.");
    }
    return this.pasteClipboard(input.projectId, input.playheadFrame, clipboard);
  }

  paste(input: {
    projectId: string;
    playheadFrame: number;
    clipboard: unknown;
  }): CompositionCommandResult {
    return this.pasteClipboardInput(input);
  }

  delete(input: {
    projectId: string;
    clipIds: string[];
  }): CompositionCommandResult {
    /*  */
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return this.reject(input.projectId, "project_unavailable", "Open the project before deleting clips.");
    }
    const composition = context.projection.workingComposition;
    if (input.clipIds.length === 0) {
      return this.reject(input.projectId, "clip_selection_empty", "Select at least one clip to delete.");
    }
    const clipIds = new Set(input.clipIds);
    const selected = composition.clips.filter((clip) => clipIds.has(clip.clipId));
    if (selected.length !== clipIds.size) {
      return this.reject(input.projectId, "clip_unavailable", "One or more selected clips are no longer available.");
    }
    for (const clip of selected) {
      const track = composition.tracks.find(
        (candidate) => candidate.trackId === clip.trackId,
      );
      if (track === undefined || track.locked) {
        return this.reject(input.projectId, "track_locked", "Unlock every selected clip's track before deleting.");
      }
    }

    const candidate: ProjectCompositionConsistencyAggregate = {
      ...composition,
      clips: composition.clips.filter((clip) => !clipIds.has(clip.clipId)),
      transitions: composition.transitions.filter(
        (transition) =>
          !clipIds.has(transition.outgoingClipId) &&
          !clipIds.has(transition.incomingClipId),
      ),
    };
    const result = this.commitCandidate(
      input.projectId,
      candidate,
      "clip_delete",
      [...clipIds],
    );
    if (result.accepted) {
      this.clearSelectionIfRemoved(input.projectId, clipIds);
    }
    return result;
  }

  deleteSelectedClips(input: {
    projectId: string;
    clipIds: string[];
  }): CompositionCommandResult {
    return this.delete(input);
  }

  rippleDelete(input: {
    projectId: string;
    clipId: string;
  }): CompositionCommandResult {
    /*  */
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return this.reject(input.projectId, "project_unavailable", "Open the project before ripple-deleting a clip.");
    }
    const composition = context.projection.workingComposition;
    const target = composition.clips.find(
      (clip) => clip.clipId === input.clipId,
    );
    if (target === undefined) {
      return this.reject(input.projectId, "clip_unavailable", "The selected clip is no longer available.");
    }
    const track = composition.tracks.find(
      (candidate) => candidate.trackId === target.trackId,
    );
    if (track === undefined || track.locked) {
      return this.reject(input.projectId, "track_locked", "Unlock the target track before ripple delete.");
    }

    if (
      target.groupId !== undefined &&
      composition.clips.some(
        (clip) =>
          clip.groupId === target.groupId &&
          clip.clipId !== target.clipId &&
          clip.trackId === target.trackId,
      )
    ) {
      return this.reject(input.projectId, "ripple_group_unsupported", "Ripple delete cannot preserve this grouped clip arrangement.");
    }

    const removedDuration = target.interval.durationFrames;
    const affected = composition.clips.filter(
      (clip) =>
        clip.trackId === target.trackId &&
        clip.interval.startFrame >= clipEndFrame(target),
    );
    const candidate: ProjectCompositionConsistencyAggregate = {
      ...composition,
      clips: composition.clips
        .filter((clip) => clip.clipId !== target.clipId)
        .map((clip) =>
          affected.some((affectedClip) => affectedClip.clipId === clip.clipId)
            ? {
                ...clip,
                interval: {
                  ...clip.interval,
                  startFrame: clip.interval.startFrame - removedDuration,
                },
              }
            : clip,
        ),
      transitions: composition.transitions.filter(
        (transition) =>
          transition.outgoingClipId !== target.clipId &&
          transition.incomingClipId !== target.clipId,
      ),
    };
    return this.commitCandidate(
      input.projectId,
      candidate,
      "ripple_delete",
      [target.clipId, ...affected.map((clip) => clip.clipId)],
    );
  }

  group(input: {
    projectId: string;
    selectedClipIds: string[];
  }): CompositionCommandResult {
    /*  */
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return this.reject(input.projectId, "project_unavailable", "Open the project before grouping clips.");
    }
    const composition = context.projection.workingComposition;
    const ids = new Set(input.selectedClipIds);
    const selected = composition.clips.filter((clip) => ids.has(clip.clipId));
    if (selected.length < 2 || selected.length !== ids.size) {
      return this.reject(input.projectId, "group_selection_invalid", "Select at least two available clips to group.");
    }
    if (selected.some((clip) => clip.groupId !== undefined)) {
      return this.reject(input.projectId, "group_membership_invalid", "Ungroup selected clips before placing them in another group.");
    }
    const groupId = globalThis.crypto.randomUUID();
    return this.commitCandidate(
      input.projectId,
      {
        ...composition,
        clips: composition.clips.map((clip) =>
          ids.has(clip.clipId) ? { ...clip, groupId } : clip,
        ),
      },
      "clip_group",
      [...ids],
    );
  }

  ungroup(input: {
    projectId: string;
    selectedClipIds: string[];
  }): CompositionCommandResult {
    /*  */
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return this.reject(input.projectId, "project_unavailable", "Open the project before ungrouping clips.");
    }
    const composition = context.projection.workingComposition;
    const ids = new Set(input.selectedClipIds);
    const selected = composition.clips.filter((clip) => ids.has(clip.clipId));
    if (
      selected.length === 0 ||
      selected.length !== ids.size ||
      selected.some((clip) => clip.groupId === undefined)
    ) {
      return this.reject(input.projectId, "group_selection_invalid", "Select available grouped clips to ungroup.");
    }
    const groupIds = new Set(selected.map((clip) => clip.groupId));
    if (groupIds.size !== 1) {
      return this.reject(input.projectId, "group_selection_invalid", "Select members of one group to ungroup.");
    }
    return this.commitCandidate(
      input.projectId,
      {
        ...composition,
        clips: composition.clips.map((clip) => {
          if (!ids.has(clip.clipId)) {
            return clip;
          }
          const ungroupedClip = { ...clip };
          delete ungroupedClip.groupId;
          return ungroupedClip;
        }),
      },
      "clip_ungroup",
      [...ids],
    );
  }

  updateSnapTargets(input: {
    projectId: string;
    marker: { markerId: string; frame: number } | null;
  }): void {
    /*  */
    const view = this.editorUiState.getView(input.projectId);
    if (view === null) {
      return;
    }
    const confirmed = new Map(
      view.markers.map((marker) => [marker.markerId, marker.frame]),
    );
    if (input.marker !== null) {
      if (confirmed.get(input.marker.markerId) !== input.marker.frame) {
        return;
      }
      confirmed.set(input.marker.markerId, input.marker.frame);
    }
    this.snapTargetsByProject.set(input.projectId, confirmed);
  }

  resolveSnapCandidate(input: {
    projectId: string;
    candidateFrame: number;
    candidateScreenX: number;
    targets: Array<{ targetId: string; frame: number; screenX: number }>;
    altKey: boolean;
    proximityPixels: number;
  }): { frame: number; targetId?: string; guideScreenX?: number } {
    /*  */
    if (
      !Number.isSafeInteger(input.candidateFrame) ||
      !Number.isFinite(input.candidateScreenX) ||
      !Number.isFinite(input.proximityPixels) ||
      input.proximityPixels < 0
    ) {
      throw new RangeError("Snap candidates require a valid project-frame and screen-space position.");
    }
    if (input.altKey) {
      return { frame: input.candidateFrame };
    }
    const confirmedMarkers =
      this.snapTargetsByProject.get(input.projectId) ?? new Map<string, number>();
    const candidates = input.targets.filter((target) => {
      const isMarker = confirmedMarkers.has(target.targetId);
      return (
        !isMarker ||
        confirmedMarkers.get(target.targetId) === target.frame
      );
    });
    const nearest = candidates
      .map((target) => ({
        ...target,
        distance: Math.abs(target.screenX - input.candidateScreenX),
      }))
      .filter((target) => target.distance <= input.proximityPixels)
      .sort(
        (left, right) =>
          left.distance - right.distance ||
          left.targetId.localeCompare(right.targetId),
      )[0];
    return nearest === undefined
      ? { frame: input.candidateFrame }
      : {
          frame: nearest.frame,
          targetId: nearest.targetId,
          guideScreenX: nearest.screenX,
        };
  }

  getCompositionExtent(projectId: string): {
    startFrame: number;
    endFrame: number;
  } {
    /*  */
    const context = this.currentContext(projectId);
    if (context === null) {
      return { startFrame: 0, endFrame: 0 };
    }
    const clips = context.projection.workingComposition.clips;
    if (clips.length === 0) {
      return { startFrame: 0, endFrame: 0 };
    }
    return {
      startFrame: Math.min(...clips.map((clip) => clip.interval.startFrame)),
      endFrame: Math.max(...clips.map(clipEndFrame)),
    };
  }

  selectByKeyboard(input: {
    projectId: string;
    selection: import("../../state/browserState").EditorSelection | null;
  }): boolean {
    /*  */
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return false;
    }
    return this.editorUiState.setSelectionContext(
      input.projectId,
      input.selection,
    );
  }

  moveSelectedClipsByFrames(input: {
    projectId: string;
    clipIds: string[];
    deltaFrames: number;
  }): CompositionCommandResult {
    /*  */
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return this.reject(input.projectId, "project_unavailable", "Open the project before moving clips.");
    }
    if (!Number.isSafeInteger(input.deltaFrames)) {
      return this.reject(input.projectId, "frame_delta_invalid", "Clip movement must use a whole project-frame delta.");
    }
    const composition = context.projection.workingComposition;
    const ids = new Set(input.clipIds);
    const selected = composition.clips.filter((clip) => ids.has(clip.clipId));
    if (selected.length === 0 || selected.length !== ids.size) {
      return this.reject(input.projectId, "clip_unavailable", "One or more selected clips are no longer available.");
    }
    const expandedIds = new Set(ids);
    for (const clip of selected) {
      if (clip.groupId !== undefined) {
        composition.clips
          .filter((candidate) => candidate.groupId === clip.groupId)
          .forEach((candidate) => expandedIds.add(candidate.clipId));
      }
    }
    const trackById = new Map(
      composition.tracks.map((track) => [track.trackId, track]),
    );
    for (const clipId of expandedIds) {
      const clip = composition.clips.find(
        (candidate) => candidate.clipId === clipId,
      );
      const track = clip === undefined ? undefined : trackById.get(clip.trackId);
      if (track === undefined || track.locked) {
        return this.reject(input.projectId, "track_locked", "Unlock every selected clip track before moving clips.");
      }
    }
    const candidate: ProjectCompositionConsistencyAggregate = {
      ...composition,
      clips: composition.clips.map((clip) => {
        if (!expandedIds.has(clip.clipId)) {
          return clip;
        }
        return {
          ...clip,
          interval: {
            ...clip.interval,
            startFrame: clip.interval.startFrame + input.deltaFrames,
          },
        };
      }),
    };
    return this.commitCandidate(
      input.projectId,
      candidate,
      "clip_move",
      [...expandedIds],
    );
  }

  trimSelectedClipByFrames(input: {
    projectId: string;
    clipId: string;
    edge: "start" | "end";
    deltaFrames: number;
  }): CompositionCommandResult {
    /*  */
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return this.reject(input.projectId, "project_unavailable", "Open the project before trimming a clip.");
    }
    if (!Number.isSafeInteger(input.deltaFrames)) {
      return this.reject(input.projectId, "frame_delta_invalid", "Clip trimming must use a whole project-frame delta.");
    }
    const composition = context.projection.workingComposition;
    const clip = composition.clips.find(
      (candidate) => candidate.clipId === input.clipId,
    );
    if (clip === undefined) {
      return this.reject(input.projectId, "clip_unavailable", "The selected clip is no longer available.");
    }
    const track = composition.tracks.find(
      (candidate) => candidate.trackId === clip.trackId,
    );
    if (track === undefined || track.locked) {
      return this.reject(input.projectId, "track_locked", "Unlock the selected clip's track before trimming it.");
    }
    const candidateClips = composition.clips.map((candidate) => {
      if (candidate.clipId !== input.clipId) {
        return candidate;
      }
      if (input.edge === "start") {
        const nextDuration = candidate.interval.durationFrames - input.deltaFrames;
        if (candidate.kind === "video" || candidate.kind === "audio") {
          return {
            ...candidate,
            interval: {
              startFrame: candidate.interval.startFrame + input.deltaFrames,
              durationFrames: nextDuration,
            },
            sourceStartSeconds:
              candidate.sourceStartSeconds +
              (input.deltaFrames / Number(composition.frameRate)) *
                candidate.playbackSpeed,
          };
        }
        return {
          ...candidate,
          interval: {
            startFrame: candidate.interval.startFrame + input.deltaFrames,
            durationFrames: nextDuration,
          },
        };
      }
      const nextDuration = candidate.interval.durationFrames + input.deltaFrames;
      return {
        ...candidate,
        interval: { ...candidate.interval, durationFrames: nextDuration },
      };
    });
    return this.audioClipTrimOrCutAccepted({
      projectId: input.projectId,
      priorComposition: composition,
      candidateComposition: { ...composition, clips: candidateClips },
      affectedClipIds: [clip.clipId],
    });
  }

  cutSelectedClipsAtPlayhead(input: {
    projectId: string;
    clipIds: string[];
    playheadFrame: number;
  }): CompositionCommandResult {
    return this.cut({
      projectId: input.projectId,
      clipIds: input.clipIds,
      playheadFrame: input.playheadFrame,
    });
  }

  applyKeyboardCommand(input: {
    projectId: string;
    command: TimelineKeyCommand;
    selectedClipIds: string[];
    playheadFrame: number;
    selection: EditorSelection | null;
  }): CompositionCommandResult {
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return this.reject(input.projectId, "project_unavailable", "Open the project before using timeline commands.");
    }
    if (!Number.isSafeInteger(input.playheadFrame) || input.playheadFrame < 0) {
      return this.reject(input.projectId, "playhead_invalid", "The timeline playhead is not a valid project frame.");
    }

    const clipIds = [...new Set(input.selectedClipIds)];
    switch (input.command.kind) {
      case "select":
        return this.selectByKeyboard({
          projectId: input.projectId,
          selection: input.command.selection,
        })
          ? this.acceptedCurrentComposition(input.projectId)
          : this.reject(input.projectId, "selection_unavailable", "The requested timeline selection is no longer available.");
      case "select_relative": {
        const composition = context.projection.workingComposition;
        const trackIndex = new Map(
          composition.tracks.map((track, index) => [track.trackId, index]),
        );
        const orderedClips = [...composition.clips].sort((left, right) =>
          (trackIndex.get(left.trackId) ?? Number.MAX_SAFE_INTEGER) -
            (trackIndex.get(right.trackId) ?? Number.MAX_SAFE_INTEGER) ||
          left.interval.startFrame - right.interval.startFrame ||
          left.clipId.localeCompare(right.clipId),
        );
        if (orderedClips.length === 0) {
          return this.reject(input.projectId, "clip_unavailable", "There are no clips to select.");
        }
        const selectedId = input.selection?.kind === "clip"
          ? input.selection.targetId
          : undefined;
        const currentIndex = orderedClips.findIndex(
          (clip) => clip.clipId === selectedId,
        );
        const nextIndex = currentIndex < 0
          ? input.command.direction === "next"
            ? 0
            : orderedClips.length - 1
          : Math.max(
              0,
              Math.min(
                orderedClips.length - 1,
                currentIndex + (input.command.direction === "next" ? 1 : -1),
              ),
            );
        return this.selectByKeyboard({
          projectId: input.projectId,
          selection: { kind: "clip", targetId: orderedClips[nextIndex].clipId },
        })
          ? this.acceptedCurrentComposition(input.projectId)
          : this.reject(input.projectId, "selection_unavailable", "The next timeline clip is no longer available.");
      }
      case "move_selected":
        return this.moveSelectedClipsByFrames({
          projectId: input.projectId,
          clipIds,
          deltaFrames: input.command.deltaFrames,
        });
      case "trim_selected":
        if (clipIds.length !== 1) {
          return this.reject(input.projectId, "trim_selection_invalid", "Select one clip to trim by a frame.");
        }
        return this.trimSelectedClipByFrames({
          projectId: input.projectId,
          clipId: clipIds[0],
          edge: input.command.edge,
          deltaFrames: input.command.deltaFrames,
        });
      case "cut_selected": {
        const previousClipboard = this.clipboardByProject.get(input.projectId);
        const copied = this.copySelectedClips({ projectId: input.projectId, clipIds });
        if (!copied.copied) {
          return this.reject(
            input.projectId,
            copied.issue?.code ?? "clip_copy_rejected",
            copied.issue?.message ?? "The selected clips could not be cut.",
          );
        }
        const result = this.deleteSelectedClips({ projectId: input.projectId, clipIds });
        if (!result.accepted) {
          if (previousClipboard === undefined) {
            this.clipboardByProject.delete(input.projectId);
          } else {
            this.clipboardByProject.set(input.projectId, previousClipboard);
          }
        }
        return result;
      }
      case "copy_selected": {
        const outcome = this.copySelectedClips({
          projectId: input.projectId,
          clipIds,
        });
        return outcome.copied
          ? this.acceptedCurrentComposition(input.projectId)
          : this.reject(
              input.projectId,
              outcome.issue?.code ?? "clip_copy_rejected",
              outcome.issue?.message ?? "The selected clips could not be copied.",
            );
      }
      case "paste_at_playhead":
        return this.pasteAtPlayhead({
          projectId: input.projectId,
          playheadFrame: input.playheadFrame,
        });
      case "delete_selected":
        return this.deleteSelectedClips({
          projectId: input.projectId,
          clipIds,
        });
      default: {
        const exhaustive: never = input.command;
        return this.reject(
          input.projectId,
          "timeline_key_command_unsupported",
          `The timeline command ${String(exhaustive)} is not supported.`,
        );
      }
    }
  }

  handleTimelineKeyCommand(input: {
    projectId: string;
    command: TimelineKeyCommand;
    selection: EditorSelection | null;
    playheadFrame: number;
  }): CompositionCommandOutcome {
    const context = this.currentContext(input.projectId);
    if (
      context === null ||
      context.cursor === null ||
      !sameSelection(context.cursor.selection, input.selection) ||
      context.cursor.playheadFrame !== input.playheadFrame
    ) {
      return this.reject(input.projectId, "timeline_context_stale", "The timeline selection or playhead changed before the command was applied.");
    }
    return this.applyKeyboardCommand({
      projectId: input.projectId,
      command: input.command,
      selectedClipIds: [...context.cursor.selectedClipIds],
      playheadFrame: input.playheadFrame,
      selection: input.selection,
    });
  }

  commitEdit(
    input: {
      projectId: string;
      nextComposition: ProjectCompositionConsistencyAggregate;
      command: { kind: string; affectedClipIds: string[] };
    },
  ): CompositionCommandResult {
    /*  */
    return this.commitCandidate(
      input.projectId,
      input.nextComposition,
      input.command.kind,
      input.command.affectedClipIds,
    );
  }

  selectCanvasObject(input: {
    projectId: string;
    event: KonvaEventObject<PointerEvent>;
  }): boolean {
    /*  */
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return false;
    }
    const stage = input.event.target.getStage();
    const pointerPosition = stage?.getPointerPosition();
    if (
      stage === null ||
      pointerPosition === null ||
      pointerPosition === undefined ||
      stage.getIntersection(pointerPosition)?.id() !== input.event.target.id()
    ) {
      return false;
    }

    const clipId = input.event.target.id();
    const clip = context.projection.workingComposition.clips.find(
      (candidate) => candidate.clipId === clipId,
    );
    if (clip === undefined || !isVisualClip(clip)) {
      return false;
    }
    const track = context.projection.workingComposition.tracks.find(
      (candidate) => candidate.trackId === clip.trackId,
    );
    if (track?.kind !== "visual" || !track.visible) {
      return false;
    }
    const cursor = this.editorUiState.getCursor(input.projectId);
    if (
      cursor === null ||
      cursor.playheadFrame < clip.interval.startFrame ||
      cursor.playheadFrame >= clipEndFrame(clip)
    ) {
      return false;
    }
    return this.editorUiState.setSelectionContext(input.projectId, {
      kind: "clip",
      targetId: clip.clipId,
    });
  }

  updateSpatialGestureCandidate(input: {
    projectId: string;
    clipId: string;
    event: KonvaEventObject<Event>;
  }): {
    valid: boolean;
    candidate?: SpatialCandidateGeometry;
    issue?: BrowserRuntimeIssue;
  } {
    /*  */
    const context = this.currentContext(input.projectId);
    const clip = context?.projection.workingComposition.clips.find(
      (candidate) => candidate.clipId === input.clipId,
    );
    if (
      context === null ||
      context.cursor === null ||
      clip === undefined ||
      clip.kind === "audio" ||
      input.event.target.id() !== input.clipId ||
      context.cursor.selection?.kind !== "clip" ||
      context.cursor.selection.targetId !== input.clipId ||
      context.cursor.playheadFrame < clip.interval.startFrame ||
      context.cursor.playheadFrame >= clipEndFrame(clip)
    ) {
      return {
        valid: false,
        issue: issue("visual_clip_unavailable", "Choose an available visual clip before manipulating the canvas."),
      };
    }
    const track = context.projection.workingComposition.tracks.find(
      (candidate) => candidate.trackId === clip.trackId,
    );
    if (track?.kind !== "visual" || !track.visible || track.locked) {
      return {
        valid: false,
        issue: issue("visual_clip_unavailable", "The selected visual clip is hidden, locked, or unavailable."),
      };
    }
    const stage = input.event.target.getStage();
    if (stage === null || stage.width() <= 0 || stage.height() <= 0) {
      return {
        valid: false,
        issue: issue("canvas_geometry_unavailable", "The canvas dimensions are unavailable."),
      };
    }
    const node = input.event.target;
    const mapping = node.getAttr("canvasTransformMapping") as
      | CanvasTransformMapping
      | undefined;
    if (
      mapping === undefined ||
      mapping === null ||
      mapping.canvasWidth !== 1280 ||
      mapping.canvasHeight !== 720 ||
      stage.width() < mapping.canvasWidth ||
      stage.height() < mapping.canvasHeight ||
      mapping.xPercentOrigin !== "unrotated_top_left" ||
      mapping.yPercentOrigin !== "unrotated_top_left" ||
      mapping.rotationOrigin !== "visual_center"
    ) {
      return {
        valid: false,
        issue: issue(
          "canvas_transform_mapping_unavailable",
          "The canvas transform mapping is unavailable. Reopen the preview before manipulating this clip.",
        ),
      };
    }
    const width = node.width() * Math.abs(node.scaleX());
    const height = node.height() * Math.abs(node.scaleY());
    const nodeX = (clip.kind === "caption" ? node.x() : node.x() - width / 2) -
      (stage.width() - mapping.canvasWidth) / 2;
    const nodeY = (clip.kind === "caption" ? node.y() : node.y() - height / 2) -
      (stage.height() - mapping.canvasHeight) / 2;
    const candidate: SpatialCandidateGeometry = clip.kind === "caption"
      ? {
          kind: "caption",
          properties: {
          ...clip.visual,
          xPercent: (nodeX / mapping.canvasWidth) * 100,
          yPercent: (nodeY / mapping.canvasHeight) * 100,
          fontSizePixels:
            clip.visual.fontSizePixels * Math.abs(node.scaleY()),
          },
        }
      : {
          kind: "visual",
          geometry: {
            ...clip.visual,
            xPercent: (nodeX / mapping.canvasWidth) * 100,
            yPercent: (nodeY / mapping.canvasHeight) * 100,
            widthPercent: (width / mapping.canvasWidth) * 100,
            heightPercent: (height / mapping.canvasHeight) * 100,
            rotationDegrees: node.rotation(),
            flipHorizontal: node.scaleX() < 0,
            flipVertical: node.scaleY() < 0,
          },
        };
    const valid = candidate.kind === "caption"
      ? this.validCaption(candidate.properties, clip.interval.durationFrames)
      : isValidGeometry(candidate.geometry);
    const validationIssue = valid
      ? undefined
      : issue(
          "spatial_geometry_invalid",
          "The canvas placement is invalid. Adjust the selected object before releasing it.",
        );
    this.spatialCandidates.set(input.projectId, {
      projectId: input.projectId,
      clipId: input.clipId,
      candidate,
      valid,
      ...(validationIssue === undefined ? {} : { issue: validationIssue }),
    });
    this.compositionState.setGestureCandidate(input.projectId, {
      kind: "spatial",
      clipId: input.clipId,
      candidate,
      valid,
      ...(validationIssue === undefined ? {} : { issue: validationIssue }),
    });
    return {
      valid,
      candidate,
      ...(validationIssue === undefined ? {} : { issue: validationIssue }),
    };
  }

  commitSpatialGesture(input: {
    projectId: string;
    clipId: string;
    event: KonvaEventObject<Event>;
  }): CompositionCommandResult {
    /*  */
    const activeGesture = this.spatialCandidates.get(input.projectId);
    if (activeGesture === undefined || activeGesture.clipId !== input.clipId) {
      return this.reject(
        input.projectId,
        "spatial_gesture_unavailable",
        "There is no active canvas gesture to commit.",
      );
    }

    const candidate = this.updateSpatialGestureCandidate(input);
    this.spatialCandidates.delete(input.projectId);
    this.compositionState.clearGestureCandidate(input.projectId);
    if (!candidate.valid || candidate.candidate === undefined) {
      return this.reject(
        input.projectId,
        candidate.issue?.code ?? "spatial_geometry_invalid",
        candidate.issue?.message ?? "The canvas geometry is invalid.",
      );
    }
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return this.reject(input.projectId, "project_unavailable", "The project changed during the canvas gesture.");
    }
    const target = context.projection.workingComposition.clips.find(
      (clip) => clip.clipId === input.clipId,
    );
    if (
      target === undefined ||
      target.kind === "audio" ||
      (target.kind === "caption") !== (candidate.candidate.kind === "caption")
    ) {
      return this.reject(input.projectId, "visual_clip_unavailable", "The canvas target changed during the gesture.");
    }
    const visualCandidate = candidate.candidate;
    const clips = context.projection.workingComposition.clips.map((clip) => {
      if (clip.clipId !== input.clipId) {
        return clip;
      }
      if (visualCandidate.kind === "caption" && clip.kind === "caption") {
        return { ...clip, visual: visualCandidate.properties };
      }
      if (
        visualCandidate.kind === "visual" &&
        (clip.kind === "video" || clip.kind === "image")
      ) {
        return { ...clip, visual: visualCandidate.geometry };
      }
      return clip;
    });
    return this.commitEdit({
      projectId: input.projectId,
      nextComposition: { ...context.projection.workingComposition, clips },
      command: { kind: "spatial_transform", affectedClipIds: [input.clipId] },
    });
  }

  cancelSpatialGesture(projectId: string, clipId: string): void {
    const activeGesture = this.spatialCandidates.get(projectId);
    if (activeGesture?.clipId !== clipId) {
      return;
    }

    this.spatialCandidates.delete(projectId);
    this.compositionState.clearGestureCandidate(projectId);
  }

  applyVisualProperties(input: {
    projectId: string;
    clipId: string;
    draft: CanvasRelativeVisualGeometry & { playbackSpeed?: number };
  }): CompositionCommandResult {
    /*  */
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return this.reject(input.projectId, "project_unavailable", "Open the project before applying visual properties.");
    }
    const composition = context.projection.workingComposition;
    const target = composition.clips.find(
      (clip) => clip.clipId === input.clipId,
    );
    if (
      target === undefined ||
      (target.kind !== "video" && target.kind !== "image")
    ) {
      return this.reject(input.projectId, "visual_clip_unavailable", "Choose an available video or image clip.");
    }
    const track = composition.tracks.find(
      (candidate) => candidate.trackId === target.trackId,
    );
    if (track?.kind !== "visual" || track.locked) {
      return this.reject(input.projectId, "track_locked", "Unlock the visual track before applying properties.");
    }
    if (
      !isValidGeometry(input.draft) ||
      input.draft.fadeInFrames > target.interval.durationFrames ||
      input.draft.fadeOutFrames > target.interval.durationFrames
    ) {
      return this.reject(input.projectId, "visual_properties_invalid", "The visual property values are outside their supported range.");
    }
    if (
      target.kind === "video" &&
      input.draft.playbackSpeed !== undefined &&
      (!Number.isFinite(input.draft.playbackSpeed) ||
        input.draft.playbackSpeed < 0.5 ||
        input.draft.playbackSpeed > 2)
    ) {
      return this.reject(input.projectId, "playback_speed_invalid", "Video playback speed must be between 0.5× and 2×.");
    }

    const clips = composition.clips.map((clip): TimelineClipEntity => {
      if (clip.clipId !== input.clipId || clip.kind === "audio" || clip.kind === "caption") {
        return clip;
      }
      if (clip.kind === "image") {
        return { ...clip, visual: input.draft };
      }
      const nextSpeed = input.draft.playbackSpeed ?? clip.playbackSpeed;
      const sourceDurationSeconds =
        (clip.interval.durationFrames / Number(composition.frameRate)) *
        clip.playbackSpeed;
      const nextDurationFrames = Math.floor(
        (sourceDurationSeconds / nextSpeed) *
          Number(composition.frameRate) +
          0.5,
      );
      return {
        ...clip,
        interval: { ...clip.interval, durationFrames: nextDurationFrames },
        playbackSpeed: nextSpeed,
        visual: input.draft,
        ...(clip.embeddedAudio === undefined
          ? {}
          : {
              embeddedAudio: {
                ...clip.embeddedAudio,
                mix: clip.embeddedAudio.mix,
              },
            }),
      };
    });
    return this.commitCandidate(
      input.projectId,
      { ...composition, clips },
      "visual_properties",
      [input.clipId],
    );
  }

  addCaption(input: {
    projectId: string;
    trackId: string;
    interval: ProjectFrameAlignedInterval;
    properties: CaptionVisualProperties;
  }): CompositionCommandResult {
    /*  */
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return this.reject(input.projectId, "project_unavailable", "Open the project before adding a caption.");
    }
    const composition = context.projection.workingComposition;
    const cursor = this.editorUiState.getCursor(input.projectId);
    const track = composition.tracks.find(
      (candidate) => candidate.trackId === input.trackId,
    );
    if (
      cursor === null ||
      cursor.playheadFrame !== input.interval.startFrame ||
      track?.kind !== "visual" ||
      track.locked ||
      !validInterval(input.interval) ||
      !this.validCaption(input.properties, input.interval.durationFrames)
    ) {
      return this.reject(input.projectId, "caption_candidate_invalid", "The caption needs a valid playhead, unlocked visual track, interval, and style.");
    }
    const clipId = globalThis.crypto.randomUUID();
    const clip: TimelineClipEntity = {
      clipId,
      trackId: input.trackId,
      interval: { ...input.interval },
      kind: "caption",
      visual: structuredClone(input.properties),
      effects: [],
    };
    const result = this.commitCandidate(
      input.projectId,
      { ...composition, clips: [...composition.clips, clip] },
      "caption_add",
      [clipId],
      [clipId],
    );
    return result;
  }

  updateClip(input: {
    projectId: string;
    clipId: string;
    properties: CaptionVisualProperties;
  }): CompositionCommandResult {
    /*  */
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return this.reject(input.projectId, "project_unavailable", "Open the project before editing a caption.");
    }
    const composition = context.projection.workingComposition;
    const target = composition.clips.find(
      (clip) => clip.clipId === input.clipId,
    );
    if (target === undefined || target.kind !== "caption") {
      return this.reject(input.projectId, "caption_unavailable", "The selected caption is no longer available.");
    }
    const track = composition.tracks.find(
      (candidate) => candidate.trackId === target.trackId,
    );
    if (track?.kind !== "visual" || track.locked) {
      return this.reject(input.projectId, "track_locked", "Unlock the visual track before editing the caption.");
    }
    if (!this.validCaption(input.properties, target.interval.durationFrames)) {
      return this.reject(input.projectId, "caption_properties_invalid", "The caption values are invalid.");
    }
    return this.commitCandidate(
      input.projectId,
      {
        ...composition,
        clips: composition.clips.map((clip) =>
          clip.clipId === input.clipId && clip.kind === "caption"
            ? { ...clip, visual: structuredClone(input.properties) }
            : clip,
        ),
      },
      "caption_update",
      [input.clipId],
    );
  }

  allocateCaptionTracks(input: {
    projectId: string;
    entries: Array<{
      interval: ProjectFrameAlignedInterval;
      properties: CaptionVisualProperties;
    }>;
    selectedTrackId: string;
  }): {
    placements: CaptionPlacement[];
    unplaceableEntryIndex?: number;
  } {
    /*  */
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return { placements: [], unplaceableEntryIndex: 0 };
    }
    const composition = context.projection.workingComposition;
    const visualTracks = composition.tracks.filter(
      (track): track is Extract<TimelineTrackEntity, { kind: "visual" }> =>
        track.kind === "visual" && track.visible && !track.locked,
    );
    const orderedTracks = [
      ...visualTracks.filter((track) => track.trackId === input.selectedTrackId),
      ...visualTracks.filter((track) => track.trackId !== input.selectedTrackId),
    ];
    const placements: CaptionPlacement[] = [];

    for (let entryIndex = 0; entryIndex < input.entries.length; entryIndex += 1) {
      const entry = input.entries[entryIndex];
      const availableTracks = orderedTracks.filter((candidateTrack) => {
        const alreadyAllocated = placements.some(
          (placement) =>
            placement.trackId === candidateTrack.trackId &&
            placement.interval.startFrame < intervalEnd(entry.interval) &&
            intervalEnd(placement.interval) > entry.interval.startFrame,
        );
        return !alreadyAllocated;
      });
      const track = availableTracks.find((candidateTrack) => !composition.clips.some((clip) =>
        clip.trackId === candidateTrack.trackId && clip.interval.startFrame < intervalEnd(entry.interval) &&
        intervalEnd(clip.interval) > entry.interval.startFrame,
      )) ?? availableTracks[0];
      if (track === undefined) {
        return { placements, unplaceableEntryIndex: entryIndex };
      }
      placements.push({
        trackId: track.trackId,
        interval: { ...entry.interval },
        properties: structuredClone(entry.properties),
      });
    }
    return { placements };
  }

  validateCaptionBatch(input: {
    projectId: string;
    placements: CaptionPlacement[];
  }): CaptionBatchValidation {
    /*  */
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return {
        valid: false,
        issue: issue("project_unavailable", "Open the project before importing captions."),
      };
    }
    const composition = context.projection.workingComposition;
    if (
      composition.clips.length + input.placements.length > MAX_CLIPS ||
      composition.clips.length + input.placements.length === 0
    ) {
      return {
        valid: false,
        issue: issue("clip_limit_reached", "The caption batch exceeds the project clip limit."),
      };
    }
    for (let index = 0; index < input.placements.length; index += 1) {
      const placement = input.placements[index];
      const track = composition.tracks.find(
        (candidate) => candidate.trackId === placement.trackId,
      );
      const conflict =
        track?.kind !== "visual" ||
        track.locked ||
        !validInterval(placement.interval) ||
        !this.validCaption(placement.properties, placement.interval.durationFrames) ||
        input.placements.slice(0, index).some(
          (earlier) =>
            earlier.trackId === placement.trackId &&
            earlier.interval.startFrame < intervalEnd(placement.interval) &&
            intervalEnd(earlier.interval) > placement.interval.startFrame,
        );
      if (conflict) {
        return {
          valid: false,
          invalidEntryIndex: index,
          issue: issue("caption_batch_invalid", "A caption placement is invalid or overlaps existing content."),
        };
      }
    }
    return { valid: true };
  }

  commitCaptionBatch(input: {
    projectId: string;
    placements: CaptionPlacement[];
  }): CompositionCommandResult {
    /*  */
    const validation = this.validateCaptionBatch(input);
    if (!validation.valid) {
      return this.reject(
        input.projectId,
        validation.issue?.code ?? "caption_batch_invalid",
        validation.issue?.message ?? "The caption batch is invalid.",
      );
    }
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return this.reject(input.projectId, "project_unavailable", "Open the project before importing captions.");
    }
    const created: TimelineClipEntity[] = input.placements.map((placement) => ({
      clipId: globalThis.crypto.randomUUID(),
      trackId: placement.trackId,
      interval: structuredClone(placement.interval),
      kind: "caption",
      visual: structuredClone(placement.properties),
      effects: [],
    }));
    const createdClipIds = created.map((clip) => clip.clipId);
    return this.commitCandidate(
      input.projectId,
      {
        ...context.projection.workingComposition,
        clips: [...context.projection.workingComposition.clips, ...created],
      },
      "caption_batch",
      createdClipIds,
      createdClipIds,
    );
  }

  applyProjectSettings(input: {
    projectId: string;
    backgroundColor?: CanvasRgbColor;
    frameRate?: ProjectFrameRate;
  }): CompositionCommandResult {
    /*  */
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return this.reject(input.projectId, "project_unavailable", "Open the project before applying project settings.");
    }
    const composition = context.projection.workingComposition;
    if (
      input.backgroundColor !== undefined &&
      !isValidRgb(input.backgroundColor)
    ) {
      return this.reject(input.projectId, "background_color_invalid", "Background channels must be integers from 0 to 255.");
    }
    if (
      input.frameRate !== undefined &&
      !isValidFrameRate(Number(input.frameRate))
    ) {
      return this.reject(input.projectId, "frame_rate_invalid", "Choose 24, 25, or 30 fps.");
    }

    const frameRate = input.frameRate ?? composition.frameRate;
    const oldRate = Number(composition.frameRate);
    const newRate = Number(frameRate);
    const convertFrame = (frame: number): number =>
      Math.floor((frame / oldRate) * newRate + 0.5);
    const clips = composition.clips.map((clip): TimelineClipEntity => {
      const startFrame = convertFrame(clip.interval.startFrame);
      const endFrame = convertFrame(clipEndFrame(clip));
      return {
        ...clip,
        interval: {
          startFrame,
          durationFrames: endFrame - startFrame,
        },
      } as TimelineClipEntity;
    });
    const transitions = composition.transitions.map((transition) => ({
      ...transition,
      durationFrames: Math.floor(
        (transition.durationFrames / oldRate) * newRate + 0.5,
      ),
    }));
    const candidate: ProjectCompositionConsistencyAggregate = {
      ...composition,
      frameRate,
      canvas: {
        ...composition.canvas,
        backgroundColor: input.backgroundColor === undefined
          ? composition.canvas.backgroundColor
          : { ...input.backgroundColor },
      },
      clips,
      transitions,
    };
    return this.commitCandidate(
      input.projectId,
      candidate,
      "project_settings",
      composition.clips.map((clip) => clip.clipId),
    );
  }

  applyAcceptedUpdate(input: {
    projectId: string;
    update: CompositionCommandResult;
  }): void {
    /*  */
    if (!input.update.accepted) {
      return;
    }
    if (input.update.projectId !== input.projectId) {
      throw new TypeError("The accepted composition update belongs to another project.");
    }
    const composition = input.update.composition;
    if (composition === undefined) {
      throw new TypeError("An accepted composition update must include its complete composition.");
    }
    const context = this.currentContext(input.projectId);
    if (context === null) {
      throw new TypeError("The accepted composition update has no current project context.");
    }
    if (sameComposition(context.projection.workingComposition, composition)) {
      return;
    }
    this.commitCandidate(
      input.projectId,
      composition,
      "accepted_update",
      input.update.affectedClipIds,
      input.update.createdClipIds,
    );
  }

  publishAcceptedEdit(result: CompositionCommandResult): void {
    /*  */
    if (!result.accepted) {
      return;
    }
    if (result.composition === undefined) {
      throw new TypeError("An accepted edit must include its complete composition.");
    }
    const current = this.compositionState.getProjectProjection(result.projectId);
    if (
      current === null ||
      !sameComposition(current.workingComposition, result.composition)
    ) {
      throw new Error("The accepted edit is not observable in the shared composition projection.");
    }
  }

  audioClipTrimOrCutAccepted(input: {
    projectId: string;
    priorComposition: ProjectCompositionConsistencyAggregate;
    candidateComposition: ProjectCompositionConsistencyAggregate;
    affectedClipIds: string[];
  }): CompositionCommandResult {
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return this.reject(input.projectId, "project_unavailable", "The audio edit no longer belongs to the active project.");
    }
    if (!sameComposition(context.projection.workingComposition, input.priorComposition)) {
      return this.reject(input.projectId, "audio_edit_stale", "The composition changed before audio trim or cut could be applied.");
    }
    const initialValidation = this.validateComposition(
      input.projectId,
      input.candidateComposition,
      input.priorComposition,
    );
    if (initialValidation !== undefined) {
      return {
        accepted: false,
        projectId: input.projectId,
        affectedClipIds: [...input.affectedClipIds],
        issue: initialValidation,
      };
    }
    const hasAffectedAudio = input.affectedClipIds.some((clipId) => {
      const candidate = input.candidateComposition.clips.find(
        (clip) => clip.clipId === clipId,
      );
      const prior = input.priorComposition.clips.find(
        (clip) => clip.clipId === clipId,
      );
      return (
        candidate?.kind === "audio" ||
        candidate?.kind === "video" ||
        prior?.kind === "audio" ||
        prior?.kind === "video"
      );
    });
    let candidateComposition = input.candidateComposition;
    if (hasAffectedAudio) {
      if (this.audioMixController === null) {
        return this.reject(input.projectId, "audio_preservation_unavailable", "Audio preservation is not bound for this edit.");
      }
      try {
        candidateComposition = this.audioMixController.preserveEnvelopeForAcceptedEdit(
          input.projectId,
          {
            projectId: input.projectId,
            priorComposition: input.priorComposition,
            candidateComposition: input.candidateComposition,
            affectedClipIds: input.affectedClipIds,
          },
        );
      } catch {
        return this.reject(
          input.projectId,
          "audio_preservation_failed",
          "The audio envelope or fade could not be preserved, so the edit was not applied.",
          input.affectedClipIds,
        );
      }
    }
    const preservedValidation = this.validateComposition(
      input.projectId,
      candidateComposition,
      input.priorComposition,
    );
    if (preservedValidation !== undefined) {
      return {
        accepted: false,
        projectId: input.projectId,
        affectedClipIds: [...input.affectedClipIds],
        issue: preservedValidation,
      };
    }
    return this.commitCandidate(
      input.projectId,
      candidateComposition,
      "audio_clip_trim_or_cut",
      input.affectedClipIds,
    );
  }

  commitAcceptedEditWithAudioProperties(input: {
    projectId: string;
    candidateComposition: ProjectCompositionConsistencyAggregate;
    affectedClipIds: string[];
  }): CompositionCommandResult {
    /*  */
    return this.commitCandidate(
      input.projectId,
      input.candidateComposition,
      "audio_edit",
      input.affectedClipIds,
    );
  }

  insertReadySource(input: {
    projectId: string;
    sourceId: string;
    sourceCollection: SourceMediaCollectionRuntimeProjection;
    trackId: string;
    startFrame: number;
    durationFrames?: number;
  }): CompositionCommandResult {
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return this.reject(input.projectId, "project_unavailable", "Open the project before inserting media.");
    }
    const source = this.readySource(input.sourceCollection, input.sourceId);
    if (source === null) {
      return this.reject(
        input.projectId,
        "source_not_ready",
        "Refresh the confirmed source collection before inserting media.",
      );
    }
    this.sourceById.set(source.sourceId, source);

    const composition = context.projection.workingComposition;
    const track = composition.tracks.find(
      (candidate) => candidate.trackId === input.trackId,
    );
    if (
      !Number.isSafeInteger(input.startFrame) ||
      input.startFrame < 0 ||
      track === undefined ||
      track.locked
    ) {
      return this.reject(input.projectId, "source_insertion_invalid", "Choose a valid position and unlocked target track.");
    }

    const metadata = source.metadata;
    const durationFrames = this.sourceDurationFrames(
      source,
      composition.frameRate,
      input.durationFrames,
    );
    if (durationFrames === null) {
      return this.reject(
        input.projectId,
        metadata.kind === SourceMediaKind.Image
          ? "image_duration_invalid"
          : "source_duration_invalid",
        metadata.kind === SourceMediaKind.Image
          ? "Enter a positive whole-frame duration for the image."
          : "The source is shorter than one project frame.",
      );
    }

    const clipId = globalThis.crypto.randomUUID();
    let clip: TimelineClipEntity;
    if (
      metadata.kind === SourceMediaKind.Video ||
      metadata.kind === SourceMediaKind.Image
    ) {
      if (track.kind !== "visual") {
        return this.reject(input.projectId, "track_kind_mismatch", "Video and image sources require a visual track.");
      }
      const visual = this.defaultVisualGeometry();
      clip = metadata.kind === SourceMediaKind.Video
        ? {
            clipId,
            trackId: input.trackId,
            interval: { startFrame: input.startFrame, durationFrames },
            kind: "video",
            sourceId: source.sourceId,
            sourceStartSeconds: 0,
            playbackSpeed: 1,
            visual,
            effects: [],
            ...(metadata.hasAudio
              ? { embeddedAudio: { enabled: true, mix: this.defaultAudioMix() } }
              : {}),
          }
        : {
            clipId,
            trackId: input.trackId,
            interval: { startFrame: input.startFrame, durationFrames },
            kind: "image",
            sourceId: source.sourceId,
            visual,
            effects: [],
          };
    } else {
      if (track.kind !== "audio") {
        return this.reject(input.projectId, "track_kind_mismatch", "Audio sources require an audio track.");
      }
      clip = {
        clipId,
        trackId: input.trackId,
        interval: { startFrame: input.startFrame, durationFrames },
        kind: "audio",
        sourceId: source.sourceId,
        sourceStartSeconds: 0,
        playbackSpeed: 1,
        mix: this.defaultAudioMix(),
      };
    }

    const validation = this.validateComposition(
      input.projectId,
      { ...composition, clips: [...composition.clips, clip] },
      composition,
    );
    if (validation !== undefined && validation.code !== "visual_overlap_invalid") {
      return {
        accepted: false,
        projectId: input.projectId,
        affectedClipIds: [clipId],
        issue: validation,
      };
    }

    const result = this.commitCandidate(
      input.projectId,
      { ...composition, clips: [...composition.clips, clip] },
      "source_insert",
      [clipId],
      [clipId],
      source,
    );
    return result;
  }

  private currentContext(
    projectId: string,
  ): { projection: EditorWorkingProjectCompositionProjection; cursor: EditorInteractionCursor | null } | null {
    if (
      projectId.length === 0 ||
      this.compositionState.getActiveProjectId() !== projectId
    ) {
      return null;
    }
    const projection = this.compositionState.getProjectProjection(projectId);
    if (projection === null || projection.projectId !== projectId) {
      return null;
    }
    const cursor = this.editorUiState.getCursor(projectId);
    return { projection, cursor };
  }

  private validCaption(
    caption: CaptionVisualProperties,
    durationFrames: number,
  ): boolean {
    return validCaptionProperties(
      caption,
      durationFrames,
      this.captionFontFamilyResolver,
    );
  }

  private readySource(
    collection: SourceMediaCollectionRuntimeProjection,
    sourceId: string,
  ): SourceMediaLibraryItemProjection | null {
    if (collection.state !== "confirmed") {
      return null;
    }

    const source = collection.sources.find(
      (candidate) => candidate.sourceId === sourceId,
    );
    if (source === undefined || source.kind !== source.metadata.kind) {
      return null;
    }

    this.sourceById.set(source.sourceId, source);
    return source;
  }

  private sourceDurationFrames(
    source: SourceMediaLibraryItemProjection,
    frameRate: ProjectFrameRate,
    imageDurationFrames?: number,
  ): number | null {
    if (source.kind !== source.metadata.kind) {
      return null;
    }
    const durationFrames =
      source.metadata.kind === "image"
        ? imageDurationFrames
        : Math.floor(source.metadata.durationSeconds * Number(frameRate));
    return Number.isSafeInteger(durationFrames) &&
      durationFrames !== undefined &&
      durationFrames > 0
      ? durationFrames
      : null;
  }

  private reject(
    projectId: string,
    code: string,
    message: string,
    affectedClipIds: string[] = [],
  ): CompositionCommandResult {
    return {
      accepted: false,
      projectId,
      affectedClipIds,
      issue: issue(code, message),
    };
  }

  private acceptedCurrentComposition(
    projectId: string,
  ): CompositionCommandResult {
    const context = this.currentContext(projectId);
    return context === null
      ? this.reject(projectId, "project_unavailable", "The project changed during the edit.")
      : {
          accepted: true,
          projectId,
          composition: context.projection.workingComposition,
          affectedClipIds: [],
        };
  }

  private commitCandidate(
    projectId: string,
    candidate: ProjectCompositionConsistencyAggregate,
    commandKind: string,
    affectedClipIds: string[],
    createdClipIds?: string[],
    insertedSource?: SourceMediaLibraryItemProjection,
    resolveConflict = false,
  ): CompositionCommandResult {
    const context = this.currentContext(projectId);
    if (context === null) {
      return this.reject(projectId, "project_unavailable", "The edit does not belong to the active project.");
    }
    if (this.pendingTimelineConflict !== null && this.pendingTimelineConflict.display.projectId !== projectId) {
      this.cancelTimelineConflict();
    }
    if (!resolveConflict && this.pendingTimelineConflict !== null) {
      return this.reject(projectId, "timeline_conflict_pending", "Resolve or cancel the pending clip overlap first.");
    }
    if (insertedSource !== undefined) {
      this.sourceById.set(insertedSource.sourceId, insertedSource);
    }

    const current = context.projection.workingComposition;
    if (!resolveConflict && ["source_insert", "clip_paste", "caption_add", "caption_batch", "clip_move", "audio_edit"].includes(commandKind)) {
      const previousById = new Map(current.clips.map((clip) => [clip.clipId, clip]));
      const created = new Set(createdClipIds ?? []);
      const incoming = candidate.clips.filter((clip) => {
        if (created.has(clip.clipId)) return true;
        if (commandKind === "audio_edit" && !previousById.has(clip.clipId)) return true;
        if (commandKind !== "clip_move") return false;
        const prior = previousById.get(clip.clipId);
        return prior !== undefined && (prior.trackId !== clip.trackId || prior.interval.startFrame !== clip.interval.startFrame);
      });
      const incomingIds = new Set(incoming.map((clip) => clip.clipId));
      const conflicting = incoming.find((clip) => current.clips.some((existing) =>
        !incomingIds.has(existing.clipId) && existing.trackId === clip.trackId &&
        existing.interval.startFrame < clipEndFrame(clip) && clip.interval.startFrame < clipEndFrame(existing),
      ));
      if (conflicting !== undefined) {
        this.pendingTimelineConflict = {
          display: {
            projectId,
            trackId: conflicting.trackId,
            startFrame: conflicting.interval.startFrame,
            incomingCount: incoming.length,
            commandKind,
            canSplit: incoming.filter((clip) => clip.trackId === conflicting.trackId).some((clip) => current.clips.some((existing) =>
              !incomingIds.has(existing.clipId) && existing.trackId === clip.trackId &&
              existing.interval.startFrame < clip.interval.startFrame &&
              clip.interval.startFrame < clipEndFrame(existing),
            )),
          },
          previous: current,
          candidate,
          commandKind,
          affectedClipIds: [...affectedClipIds],
          ...(createdClipIds === undefined
            ? commandKind === "audio_edit" ? { createdClipIds: incoming.map((clip) => clip.clipId) } : {}
            : { createdClipIds: [...createdClipIds] }),
          incomingClipIds: [...incomingIds],
        };
        this.conflictListeners.forEach((listener) => listener());
        return this.reject(projectId, "timeline_conflict_pending", "Choose how to handle the overlapping clips.");
      }
    }
    const transitioned = this.reconcileOrphanedTransitions(
      projectId,
      current,
      candidate,
      affectedClipIds,
    );
    if ("issue" in transitioned) {
      return {
        accepted: false,
        projectId,
        affectedClipIds,
        issue: transitioned.issue,
      };
    }
    const validation = this.validateComposition(
      projectId,
      transitioned.composition,
      current,
    );
    if (validation !== undefined) {
      return {
        accepted: false,
        projectId,
        affectedClipIds,
        issue: validation,
      };
    }

    if (sameComposition(current, transitioned.composition)) {
      return {
        accepted: true,
        projectId,
        composition: current,
        affectedClipIds: [...affectedClipIds],
        ...(createdClipIds === undefined ? {} : { createdClipIds: [...createdClipIds] }),
      };
    }

    this.compositionState.acceptCompositionEdit(
      projectId,
      transitioned.composition,
      { kind: commandKind, affectedClipIds: [...affectedClipIds] },
    );
    const committed = this.compositionState.getProjectProjection(projectId);
    if (
      committed === null ||
      committed.projectId !== projectId ||
      sameComposition(committed.workingComposition, current)
    ) {
      throw new Error("The accepted composition edit did not update the shared working projection.");
    }

    return {
      accepted: true,
      projectId,
      composition: committed.workingComposition,
      affectedClipIds: [...affectedClipIds],
      ...(createdClipIds === undefined ? {} : { createdClipIds: [...createdClipIds] }),
    };
  }

  private validateComposition(
    projectId: string,
    candidate: ProjectCompositionConsistencyAggregate,
    prior: ProjectCompositionConsistencyAggregate,
  ): BrowserRuntimeIssue | undefined {
    if (this.compositionState.getActiveProjectId() !== projectId) {
      return issue("project_context_mismatch", "The composition edit belongs to a different active project.");
    }
    if (
      candidate.canvas.width !== 1280 ||
      candidate.canvas.height !== 720 ||
      !isValidRgb(candidate.canvas.backgroundColor) ||
      !isValidFrameRate(Number(candidate.frameRate))
    ) {
      return issue("composition_settings_invalid", "The project canvas, background, or frame rate is invalid.");
    }
    if (
      candidate.tracks.length < 1 ||
      candidate.tracks.length > MAX_TRACKS ||
      candidate.clips.length > MAX_CLIPS ||
      new Set(candidate.tracks.map((track) => track.trackId)).size !== candidate.tracks.length ||
      new Set(candidate.clips.map((clip) => clip.clipId)).size !== candidate.clips.length
    ) {
      return issue("composition_limit_invalid", "The composition exceeds a supported track or clip limit.");
    }
    const trackById = new Map(candidate.tracks.map((track) => [track.trackId, track]));
    const sourceIds = new Set<string>();
    for (const clip of candidate.clips) {
      const track = trackById.get(clip.trackId);
      if (track === undefined || !validInterval(clip.interval)) {
        return issue("clip_interval_invalid", "Every clip must reference a track and use a positive project-frame interval.");
      }
      if (
        (clip.kind === "audio" && track.kind !== "audio") ||
        (clip.kind !== "audio" && track.kind !== "visual")
      ) {
        return issue("track_kind_mismatch", "A clip must use a compatible track.");
      }
      if (clip.kind !== "caption") {
        sourceIds.add(clip.sourceId);
        const metadata =
          this.sourceById.get(clip.sourceId)?.metadata ??
          this.compositionState.getProjectSourceMetadata(
            projectId,
            clip.sourceId,
          );
        if (metadata != null) {
          if (!sourceKindMatches(clip, metadata)) {
            return issue("source_kind_mismatch", "A clip does not match its confirmed source media kind.");
          }
          if (isMediaClip(clip)) {
            const availableDuration = sourceDuration(metadata);
            if (
              availableDuration !== null &&
              (clip.sourceStartSeconds < 0 ||
                clip.sourceStartSeconds +
                  (durationSeconds(clip, candidate.frameRate) * clip.playbackSpeed) >
                  availableDuration)
            ) {
              return issue("source_bounds_invalid", "A clip exceeds the confirmed source duration.");
            }
          }
        } else {
          const priorClip = prior.clips.find(
            (previous) => previous.clipId === clip.clipId,
          );
          if (
            priorClip !== undefined &&
            isMediaClip(priorClip) &&
            isMediaClip(clip) &&
            (priorClip.sourceStartSeconds !== clip.sourceStartSeconds ||
              priorClip.interval.durationFrames !== clip.interval.durationFrames ||
              prior.frameRate !== candidate.frameRate)
          ) {
            return issue("source_metadata_unavailable", "Source bounds cannot be confirmed for this trim or timing change.");
          }
        }
      }

      if (clip.kind === "audio" && !isValidMix(clip.mix)) {
        return issue("audio_mix_invalid", "Audio gain, fades, or envelope values are invalid.");
      }
      if (clip.kind === "video" || clip.kind === "image") {
        if (
          !isValidGeometry(clip.visual) ||
          clip.visual.fadeInFrames > clip.interval.durationFrames ||
          clip.visual.fadeOutFrames > clip.interval.durationFrames
        ) {
          return issue("visual_geometry_invalid", "Visual geometry and fades are invalid.");
        }
        if (clip.kind === "video" && (
          !Number.isFinite(clip.playbackSpeed) ||
          clip.playbackSpeed < 0.5 ||
          clip.playbackSpeed > 2
        )) {
          return issue("playback_speed_invalid", "Video playback speed must be between 0.5× and 2×.");
        }
        if (
          clip.effects.some(
            (entry) =>
              entry.effectEntryId.length === 0 ||
              !effectParametersValid(entry.parameters),
          )
        ) {
          return issue("effect_parameters_invalid", "The visual effect stack contains invalid parameters.");
        }
      }
      if (
        clip.kind === "caption" &&
        !this.validCaption(clip.visual, clip.interval.durationFrames)
      ) {
        return issue("caption_properties_invalid", "Caption properties or fades are invalid.");
      }
    }

    if (sourceIds.size > MAX_DISTINCT_SOURCES) {
      return issue("source_limit_reached", "A project can reference no more than twenty distinct sources.");
    }
    for (let leftIndex = 0; leftIndex < candidate.clips.length; leftIndex += 1) {
      const left = candidate.clips[leftIndex];
      if (!isVisualClip(left)) {
        continue;
      }
      for (const right of candidate.clips.slice(leftIndex + 1)) {
        if (
          isVisualClip(right) &&
          left.trackId === right.trackId &&
          left.interval.startFrame < clipEndFrame(right) &&
          right.interval.startFrame < clipEndFrame(left)
        ) {
          return issue("visual_overlap_invalid", "Visual clips on one track cannot overlap.");
        }
      }
    }

    const transitionIds = new Set<string>();
    const windows: Array<{ trackId: string; startFrame: number; endFrame: number }> = [];
    for (const transition of candidate.transitions) {
      if (
        transition.transitionId.length === 0 ||
        transitionIds.has(transition.transitionId) ||
        !Number.isSafeInteger(transition.durationFrames) ||
        transition.durationFrames < 2 ||
        !Object.values(VisualTransitionKindValue).includes(transition.kind)
      ) {
        return issue("transition_invalid", "The composition contains an invalid transition.");
      }
      transitionIds.add(transition.transitionId);
      const window = transitionWindow(candidate, transition);
      const outgoing = candidate.clips.find(
        (clip) => clip.clipId === transition.outgoingClipId,
      );
      const incoming = candidate.clips.find(
        (clip) => clip.clipId === transition.incomingClipId,
      );
      if (
        window === null ||
        outgoing === undefined ||
        incoming === undefined ||
        transition.durationFrames >
          Math.min(
            Number(candidate.frameRate) * 2,
            outgoing.interval.durationFrames,
            incoming.interval.durationFrames,
          ) ||
        window.startFrame < outgoing.interval.startFrame ||
        window.endFrame > clipEndFrame(incoming) ||
        (transition.kind === VisualTransitionKindValue.DipToSolidColor &&
          (transition.dipColor === undefined || !isValidRgb(transition.dipColor)))
      ) {
        return issue("transition_placement_invalid", "A transition no longer fits its adjoining clips.");
      }
      if (
        windows.some(
          (existing) =>
            existing.trackId === window.trackId &&
            window.startFrame < existing.endFrame &&
            existing.startFrame < window.endFrame,
        )
      ) {
        return issue("transition_overlap_invalid", "Transition windows on one track cannot overlap.");
      }
      windows.push(window);
    }
    return undefined;
  }

  private reconcileOrphanedTransitions(
    projectId: string,
    prior: ProjectCompositionConsistencyAggregate,
    candidate: ProjectCompositionConsistencyAggregate,
    affectedClipIds: string[],
  ):
    | { composition: ProjectCompositionConsistencyAggregate }
    | { issue: BrowserRuntimeIssue } {
    if (
      affectedClipIds.length === 0 ||
      !prior.transitions.some(
        (transition) =>
          affectedClipIds.includes(transition.outgoingClipId) ||
          affectedClipIds.includes(transition.incomingClipId),
      )
    ) {
      return { composition: candidate };
    }
    if (this.transitionEditingController === null) {
      return {
        issue: issue(
          "transition_reconciliation_unavailable",
          "The affected transition state cannot be reconciled for this edit.",
        ),
      };
    }
    const adjoiningCuts = prior.transitions.map((transition) => {
      const outgoing = prior.clips.find(
        (clip) => clip.clipId === transition.outgoingClipId,
      );
      const incoming = prior.clips.find(
        (clip) => clip.clipId === transition.incomingClipId,
      );
      if (
        outgoing === undefined ||
        incoming === undefined ||
        clipEndFrame(outgoing) !== incoming.interval.startFrame
      ) {
        throw new Error("The prior composition contains a transition without an adjoining cut.");
      }
      return {
        outgoingClipId: outgoing.clipId,
        incomingClipId: incoming.clipId,
        cutFrame: incoming.interval.startFrame,
      };
    });
    for (const transition of candidate.transitions) {
      const previous = prior.transitions.find((item) => item.transitionId === transition.transitionId);
      if (previous === undefined ||
        (previous.outgoingClipId === transition.outgoingClipId && previous.incomingClipId === transition.incomingClipId)) continue;
      const previousCut = adjoiningCuts.find((cut) =>
        cut.outgoingClipId === previous.outgoingClipId && cut.incomingClipId === previous.incomingClipId,
      );
      if (previousCut !== undefined) {
        adjoiningCuts.push({ outgoingClipId: transition.outgoingClipId, incomingClipId: transition.incomingClipId, cutFrame: previousCut.cutFrame });
      }
    }
    const priorTransitionIds = new Set(prior.transitions.map((transition) => transition.transitionId));
    const result = this.transitionEditingController.removeOrphanedTransition({
      candidateComposition: {
        ...candidate,
        transitions: candidate.transitions.filter((transition) => priorTransitionIds.has(transition.transitionId)),
      },
      affectedClipIds,
      adjoiningCuts,
    });
    void projectId;
    const removedIds = new Set(result.removedTransitionIds);
    return {
      composition: {
        ...candidate,
        transitions: candidate.transitions.filter((transition) => !removedIds.has(transition.transitionId)),
      },
    };
  }

  private updateTrackBoolean(
    input: {
      projectId: string;
      trackId: string;
      locked: boolean;
    },
    property: "locked",
    commandKind: string,
  ): CompositionCommandOutcome {
    const context = this.currentContext(input.projectId);
    if (context === null) {
      return this.reject(input.projectId, "project_unavailable", "Open the project before changing a track.");
    }
    if (!context.projection.workingComposition.tracks.some(
      (track) => track.trackId === input.trackId,
    )) {
      return this.reject(input.projectId, "track_unavailable", "The selected track is no longer available.");
    }
    return this.commitCandidate(
      input.projectId,
      {
        ...context.projection.workingComposition,
        tracks: context.projection.workingComposition.tracks.map((track) =>
          track.trackId === input.trackId
            ? { ...track, [property]: input.locked }
            : track,
        ),
      },
      commandKind,
      [],
    );
  }

  private updateConsumedTrackGesture(
    gesture: TrackReorderGesture,
    event: ReactPointerEvent<HTMLElement>,
  ): string[] | null {
    const context = this.currentContext(gesture.projectId);
    if (context === null) {
      return null;
    }
    const targetTrackId = readTrackIdFromPointer(event);
    if (targetTrackId === null) {
      return null;
    }
    const ids = context.projection.workingComposition.tracks.map(
      (track) => track.trackId,
    );
    const from = ids.indexOf(gesture.trackId);
    const to = ids.indexOf(targetTrackId);
    if (from < 0 || to < 0) {
      return null;
    }
    const [moved] = ids.splice(from, 1);
    ids.splice(to, 0, moved);
    return ids;
  }

  private resolveClipGestureSnap(
    gesture: ClipGesture,
    deltaFrames: number,
    pixelsPerFrame: number,
    altKey: boolean,
  ): { deltaFrames: number; guideFrame?: number } {
    if (altKey) {
      return { deltaFrames };
    }

    const composition = gesture.originalComposition;
    const affectedIds = new Set(gesture.clipIds);
    const targets: Array<{ targetId: string; frame: number; screenX: number }> = [];
    for (const clip of composition.clips) {
      if (affectedIds.has(clip.clipId)) {
        continue;
      }
      for (const [edge, frame] of [
        ["start", clip.interval.startFrame],
        ["end", clipEndFrame(clip)],
      ] as const) {
        targets.push({
          targetId: `clip:${clip.clipId}:${edge}`,
          frame,
          screenX: frame * pixelsPerFrame,
        });
      }
    }
    const cursor = this.editorUiState.getCursor(gesture.projectId);
    if (cursor !== null) {
      targets.push({
        targetId: "playhead",
        frame: cursor.playheadFrame,
        screenX: cursor.playheadFrame * pixelsPerFrame,
      });
    }
    const view = this.editorUiState.getView(gesture.projectId);
    for (const marker of view?.markers ?? []) {
      targets.push({
        targetId: marker.markerId,
        frame: marker.frame,
        screenX: marker.frame * pixelsPerFrame,
      });
    }

    const primary = composition.clips.find(
      (clip) => clip.clipId === gesture.clipId,
    );
    if (primary === undefined || targets.length === 0) {
      return { deltaFrames };
    }
    const anchorFrames = gesture.edge === "start"
      ? [primary.interval.startFrame + deltaFrames]
      : gesture.edge === "end"
        ? [clipEndFrame(primary) + deltaFrames]
        : gesture.clipIds.flatMap((clipId) => {
            const clip = composition.clips.find(
              (candidate) => candidate.clipId === clipId,
            );
            return clip === undefined
              ? []
              : [
                  clip.interval.startFrame + deltaFrames,
                  clipEndFrame(clip) + deltaFrames,
                ];
          });

    let closest:
      | { frame: number; guideFrame: number; distancePixels: number; targetId: string }
      | undefined;
    for (const frame of anchorFrames) {
      const result = this.resolveSnapCandidate({
        projectId: gesture.projectId,
        candidateFrame: frame,
        candidateScreenX: frame * pixelsPerFrame,
        targets,
        altKey: false,
        proximityPixels: 8,
      });
      if (result.targetId === undefined) {
        continue;
      }
      const distancePixels = Math.abs(result.frame - frame) * pixelsPerFrame;
      if (
        closest === undefined ||
        distancePixels < closest.distancePixels ||
        (distancePixels === closest.distancePixels &&
          result.targetId.localeCompare(closest.targetId) < 0)
      ) {
        closest = {
          frame,
          guideFrame: result.frame,
          distancePixels,
          targetId: result.targetId,
        };
      }
    }

    return closest === undefined
      ? { deltaFrames }
      : {
          deltaFrames: deltaFrames + closest.guideFrame - closest.frame,
          guideFrame: closest.guideFrame,
        };
  }

  private applyClipGestureDelta(
    clip: TimelineClipEntity,
    targetTrackId: string,
    deltaFrames: number,
    edge: "start" | "end" | null,
    frameRate: ProjectFrameRate,
  ): TimelineClipEntity {
    if (edge === "start") {
      const durationFrames = clip.interval.durationFrames - deltaFrames;
      if (clip.kind === "video" || clip.kind === "audio") {
        return {
          ...clip,
          trackId: targetTrackId,
          interval: {
            startFrame: clip.interval.startFrame + deltaFrames,
            durationFrames,
          },
          sourceStartSeconds:
            clip.sourceStartSeconds +
            (deltaFrames / Number(frameRate)) * clip.playbackSpeed,
        };
      }
      return {
        ...clip,
        trackId: targetTrackId,
        interval: {
          startFrame: clip.interval.startFrame + deltaFrames,
          durationFrames,
        },
      };
    }
    if (edge === "end") {
      return {
        ...clip,
        trackId: targetTrackId,
        interval: {
          ...clip.interval,
          durationFrames: clip.interval.durationFrames + deltaFrames,
        },
      };
    }
    return {
      ...clip,
      trackId: targetTrackId,
      interval: {
        ...clip.interval,
        startFrame: clip.interval.startFrame + deltaFrames,
      },
    };
  }

  private clearSelectionIfRemoved(
    projectId: string,
    removedClipIds: Set<string>,
  ): void {
    const selection = this.compositionState.getSelectionContext(projectId);
    if (
      selection?.kind === "clip" &&
      removedClipIds.has(selection.targetId)
    ) {
      const projection = this.compositionState.getProjectProjection(projectId);
      if (projection !== null) {
        this.compositionState.applyAcceptedUpdate(
          projectId,
          projection.workingComposition,
          null,
        );
      }
    }
    const cursor = this.editorUiState.getCursor(projectId);
    if (cursor === null) return;
    const remaining = cursor.selectedClipIds.filter((clipId) => !removedClipIds.has(clipId));
    if (remaining.length !== cursor.selectedClipIds.length) {
      if (remaining.length === 0) {
        this.editorUiState.setSelectionContext(projectId, null);
      } else {
        const primary = cursor.selection?.kind === "clip" && remaining.includes(cursor.selection.targetId)
          ? cursor.selection.targetId
          : remaining[remaining.length - 1];
        this.editorUiState.setClipSelection(projectId, remaining, primary);
      }
    } else if (cursor.selection?.kind === "volume_point" && removedClipIds.has(cursor.selection.targetId)) {
      this.editorUiState.setSelectionContext(projectId, null);
    }
  }

  private retainedClipSection(
    projectId: string,
    composition: ProjectCompositionConsistencyAggregate,
    clip: TimelineClipEntity,
    startFrame: number,
    endFrame: number,
    clipId: string,
  ): TimelineClipEntity {
    const originalStart = clip.interval.startFrame;
    const durationFrames = endFrame - startFrame;
    let section: TimelineClipEntity = {
      ...structuredClone(clip),
      interval: { startFrame, durationFrames },
    };
    if (section.kind === "audio" || section.kind === "video") {
      section.sourceStartSeconds += (startFrame - originalStart) / Number(composition.frameRate) * section.playbackSpeed;
      if (section.kind === "audio" || section.embeddedAudio?.enabled === true) {
        if (this.audioMixController === null) throw new Error("Audio preservation is unavailable.");
        const prior = { ...composition, clips: [clip] };
        const candidate = { ...composition, clips: [section] };
        section = this.audioMixController.preserveEnvelopeForAcceptedEdit(projectId, {
          projectId,
          priorComposition: prior,
          candidateComposition: candidate,
          affectedClipIds: [clip.clipId],
        }).clips[0];
      }
    }
    if (section.kind !== "audio") {
      section = {
        ...section,
        visual: {
          ...section.visual,
          fadeInFrames: Math.min(section.visual.fadeInFrames, durationFrames),
          fadeOutFrames: Math.min(section.visual.fadeOutFrames, durationFrames),
        },
      } as TimelineClipEntity;
    }
    return { ...section, clipId } as TimelineClipEntity;
  }

  private pasteClipboard(
    projectId: string,
    playheadFrame: number,
    clipboard: EditingSessionClipboard,
  ): CompositionCommandResult {
    const context = this.currentContext(projectId);
    if (context === null || clipboard.projectId !== projectId) {
      return this.reject(projectId, "clipboard_project_mismatch", "The clipboard does not belong to the active project.");
    }
    if (!Number.isSafeInteger(playheadFrame) || playheadFrame < 0) {
      return this.reject(projectId, "paste_position_invalid", "Choose a valid project-frame playhead.");
    }
    const composition = context.projection.workingComposition;
    const destinationTracks = this.pasteDestinationTracks(projectId, composition, clipboard);
    if (destinationTracks === null) {
      return this.reject(projectId, "paste_track_invalid", "Choose unlocked compatible tracks for the copied clips.");
    }
    const groupIds = new Map<string, string>();
    const pasted = clipboard.clips.map(({ clip: storedClip, relativeStartFrame }) => {
      const clip = copyClip(storedClip);
      const clipId = globalThis.crypto.randomUUID();
      if (clip.groupId !== undefined) {
        let groupId = groupIds.get(clip.groupId);
        if (groupId === undefined) {
          groupId = globalThis.crypto.randomUUID();
          groupIds.set(clip.groupId, groupId);
        }
        clip.groupId = groupId;
      }
      return {
        ...clip,
        clipId,
        trackId: destinationTracks.get(storedClip.trackId)!.trackId,
        interval: {
          ...clip.interval,
          startFrame: playheadFrame + relativeStartFrame,
        },
      } as TimelineClipEntity;
    });
    const result = this.commitCandidate(
      projectId,
      { ...composition, clips: [...composition.clips, ...pasted] },
      "clip_paste",
      pasted.map((clip) => clip.clipId),
      pasted.map((clip) => clip.clipId),
    );
    return result;
  }

  private pasteDestinationTracks(
    projectId: string,
    composition: ProjectCompositionConsistencyAggregate,
    clipboard: EditingSessionClipboard,
  ): Map<string, TimelineTrackEntity> | null {
    const sourceIds = [...new Set(clipboard.clips.map(({ clip }) => clip.trackId))];
    if (sourceIds.length === 0) return null;
    const selectedTrackId = this.editorUiState.getView(projectId)?.selectedTrackId ?? null;
    const selectedIndex = selectedTrackId === null
      ? -1
      : composition.tracks.findIndex((track) => track.trackId === selectedTrackId);
    if (selectedTrackId !== null && selectedIndex < 0) return null;
    const anchorIndex = composition.tracks.findIndex((track) => track.trackId === sourceIds[0]);
    if (selectedTrackId !== null && sourceIds.length > 1 && anchorIndex < 0) return null;

    const destinations = new Map<string, TimelineTrackEntity>();
    for (const sourceId of sourceIds) {
      const sourceIndex = composition.tracks.findIndex((track) => track.trackId === sourceId);
      const destinationIndex = selectedTrackId === null
        ? sourceIndex
        : sourceIds.length === 1 ? selectedIndex : selectedIndex + sourceIndex - anchorIndex;
      const track = composition.tracks[destinationIndex];
      if (track === undefined || track.locked || (sourceIds.length > 1 && sourceIndex < 0)) return null;
      if (clipboard.clips.some(({ clip }) => clip.trackId === sourceId &&
        (clip.kind === TimelineClipKindValue.Audio ? track.kind !== TimelineTrackKindValue.Audio : track.kind !== TimelineTrackKindValue.Visual))) {
        return null;
      }
      destinations.set(sourceId, track);
    }
    return destinations;
  }

  private readClipboard(value: unknown): EditingSessionClipboard | null {
    if (typeof value !== "object" || value === null) {
      return null;
    }
    const candidate = value as Record<string, unknown>;
    if (
      typeof candidate.projectId !== "string" ||
      !Array.isArray(candidate.clips)
    ) {
      return null;
    }
    const clips: EditingSessionClipboard["clips"] = [];
    for (const entry of candidate.clips) {
      if (typeof entry !== "object" || entry === null) {
        return null;
      }
      const item = entry as Record<string, unknown>;
      if (
        typeof item.relativeStartFrame !== "number" ||
        !Number.isSafeInteger(item.relativeStartFrame) ||
        typeof item.clip !== "object" ||
        item.clip === null
      ) {
        return null;
      }
      const clip = item.clip as TimelineClipEntity;
      if (
        typeof clip.clipId !== "string" ||
        typeof clip.trackId !== "string" ||
        typeof clip.kind !== "string" ||
        !validInterval(clip.interval)
      ) {
        return null;
      }
      clips.push({
        clip: structuredClone(clip),
        relativeStartFrame: item.relativeStartFrame,
      });
    }
    return { projectId: candidate.projectId, clips };
  }

  private sourceInsertionCandidate(
    projectId: string,
    projection: EditorWorkingProjectCompositionProjection,
    source: SourceMediaLibraryItemProjection,
    track: TimelineTrackEntity | undefined,
    startFrame: number,
    durationFrames: number,
  ): { issue?: BrowserRuntimeIssue } {
    if (
      track === undefined ||
      track.locked ||
      !Number.isSafeInteger(startFrame) ||
      startFrame < 0 ||
      !Number.isSafeInteger(durationFrames) ||
      durationFrames <= 0
    ) {
      return {
        issue: issue("source_insertion_target_invalid", "Choose an unlocked compatible track and valid start frame."),
      };
    }
    const sourceKind = source.metadata.kind;
    if (
      (sourceKind === "audio" && track.kind !== "audio") ||
      (sourceKind !== "audio" && track.kind !== "visual")
    ) {
      return {
        issue: issue("track_kind_mismatch", "The source is not compatible with the target track."),
      };
    }

    const clipId = globalThis.crypto.randomUUID();
    let clip: TimelineClipEntity;
    if (source.metadata.kind === "video") {
      clip = {
        clipId,
        trackId: track.trackId,
        interval: { startFrame, durationFrames },
        kind: "video",
        sourceId: source.sourceId,
        sourceStartSeconds: 0,
        playbackSpeed: 1,
        visual: this.defaultVisualGeometry(),
        effects: [],
        ...(source.metadata.kind === "video" && source.metadata.hasAudio
          ? { embeddedAudio: { enabled: true, mix: this.defaultAudioMix() } }
          : {}),
      };
    } else if (source.metadata.kind === "image") {
      clip = {
        clipId,
        trackId: track.trackId,
        interval: { startFrame, durationFrames },
        kind: "image",
        sourceId: source.sourceId,
        visual: this.defaultVisualGeometry(),
        effects: [],
      };
    } else {
      clip = {
        clipId,
        trackId: track.trackId,
        interval: { startFrame, durationFrames },
        kind: "audio",
        sourceId: source.sourceId,
        sourceStartSeconds: 0,
        playbackSpeed: 1,
        mix: this.defaultAudioMix(),
      };
    }

    const validation = this.validateComposition(
      projectId,
      {
        ...projection.workingComposition,
        clips: [...projection.workingComposition.clips, clip],
      },
      projection.workingComposition,
    );
    return validation === undefined || validation.code === "visual_overlap_invalid" ? {} : { issue: validation };
  }

  private secondsToFrame(
    seconds: number,
    frameRate: ProjectFrameRate,
  ): number {
    const frame = Math.floor(seconds * Number(frameRate) + 0.5);
    if (!Number.isSafeInteger(frame)) {
      throw new RangeError("The timeline position does not map to a safe project frame.");
    }
    return frame;
  }

  private defaultVisualGeometry(): CanvasRelativeVisualGeometry {
    return {
      xPercent: 0,
      yPercent: 0,
      widthPercent: 100,
      heightPercent: 100,
      rotationDegrees: 0,
      flipHorizontal: false,
      flipVertical: false,
      opacityPercent: 100,
      fit: "contain",
      crop: { ...DEFAULT_CROP },
      fadeInFrames: 0,
      fadeOutFrames: 0,
    };
  }

  private defaultAudioMix(): AudioClipMixProperties {
    return {
      gainPercent: 100,
      muted: false,
      fadeInSeconds: 0,
      fadeOutSeconds: 0,
      envelopePoints: [] as AudioEnvelopePoint[],
    };
  }
}

/*  */
