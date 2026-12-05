import type { FastifyReply, FastifyRequest } from "fastify";

import {
  ProjectFrameRate,
  VisualEffectKind,
  VisualTransitionKind,
  type AudioClipMixProperties,
  type AudioEnvelopePoint,
  type CanvasRelativeVisualGeometry,
  type CanvasRgbColor,
  type CaptionVisualProperties,
  type ProjectCompositionConsistencyAggregate,
  type ProjectFrameAlignedInterval,
  type TimelineClipEntity,
  type TimelineTrackEntity,
  type TimelineTransitionEntity,
  type VisualEffectParameters,
  type VisualEffectStackEntryEntity,
  type VisualTransitionKind as VisualTransitionKindType,
} from "../../domain/composition";
import type { ImmutableProjectRevisionEntity } from "../../domain/projects";
import type {
  ProjectRevisionIdentityTransportResponse,
  ProjectRevisionSaveTransportRequest,
} from "../../contracts/transport/projects";
import type { HttpErrorTransportBody } from "../../contracts/transport/common";
import type { AuthenticatedRequestPrincipal } from "../../security/accessControl";
import type {
  ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager,
  ProjectRevisionAppendError,
} from "../../data-access/project-ownership-and-immutable-revision-history-data-access-manager";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isArrayOf<T>(
  value: unknown,
  isItem: (item: unknown) => item is T,
): value is T[] {
  return Array.isArray(value) && value.every(isItem);
}

function isProjectFrameRate(value: unknown): value is ProjectFrameRate {
  return (
    value === ProjectFrameRate.F24 ||
    value === ProjectFrameRate.F25 ||
    value === ProjectFrameRate.F30
  );
}

function isCanvasRgbColor(value: unknown): value is CanvasRgbColor {
  return (
    isRecord(value) &&
    isFiniteNumber(value.red) &&
    isFiniteNumber(value.green) &&
    isFiniteNumber(value.blue)
  );
}

function isProjectFrameAlignedInterval(
  value: unknown,
): value is ProjectFrameAlignedInterval {
  return (
    isRecord(value) &&
    isFiniteNumber(value.startFrame) &&
    isFiniteNumber(value.durationFrames)
  );
}

function isCanvasRelativeVisualGeometry(
  value: unknown,
): value is CanvasRelativeVisualGeometry {
  return (
    isRecord(value) &&
    isFiniteNumber(value.xPercent) &&
    isFiniteNumber(value.yPercent) &&
    isFiniteNumber(value.widthPercent) &&
    isFiniteNumber(value.heightPercent) &&
    isFiniteNumber(value.rotationDegrees) &&
    isBoolean(value.flipHorizontal) &&
    isBoolean(value.flipVertical) &&
    isFiniteNumber(value.opacityPercent) &&
    (value.fit === "contain" || value.fit === "cover") &&
    isRecord(value.crop) &&
    isFiniteNumber(value.crop.x) &&
    isFiniteNumber(value.crop.y) &&
    isFiniteNumber(value.crop.width) &&
    isFiniteNumber(value.crop.height) &&
    isFiniteNumber(value.fadeInFrames) &&
    isFiniteNumber(value.fadeOutFrames)
  );
}

function isAudioEnvelopePoint(value: unknown): value is AudioEnvelopePoint {
  return (
    isRecord(value) &&
    isString(value.pointId) &&
    isFiniteNumber(value.timeSeconds) &&
    isFiniteNumber(value.gainPercent)
  );
}

function isAudioClipMixProperties(
  value: unknown,
): value is AudioClipMixProperties {
  return (
    isRecord(value) &&
    isFiniteNumber(value.gainPercent) &&
    isBoolean(value.muted) &&
    isFiniteNumber(value.fadeInSeconds) &&
    isFiniteNumber(value.fadeOutSeconds) &&
    (value.fadeInStartGainPercent === undefined ||
      (isFiniteNumber(value.fadeInStartGainPercent) &&
        value.fadeInStartGainPercent >= 0 &&
        value.fadeInStartGainPercent <= 100)) &&
    (value.fadeInEndGainPercent === undefined ||
      (isFiniteNumber(value.fadeInEndGainPercent) &&
        value.fadeInEndGainPercent >= 0 &&
        value.fadeInEndGainPercent <= 100)) &&
    (value.fadeOutStartGainPercent === undefined ||
      (isFiniteNumber(value.fadeOutStartGainPercent) &&
        value.fadeOutStartGainPercent >= 0 &&
        value.fadeOutStartGainPercent <= 100)) &&
    (value.fadeOutEndGainPercent === undefined ||
      (isFiniteNumber(value.fadeOutEndGainPercent) &&
        value.fadeOutEndGainPercent >= 0 &&
        value.fadeOutEndGainPercent <= 100)) &&
    isArrayOf(value.envelopePoints, isAudioEnvelopePoint)
  );
}

function isCaptionVisualProperties(
  value: unknown,
): value is CaptionVisualProperties {
  return (
    isRecord(value) &&
    isString(value.text) &&
    isString(value.fontFamilyId) &&
    isBoolean(value.bold) &&
    isBoolean(value.italic) &&
    isFiniteNumber(value.fontSizePixels) &&
    isFiniteNumber(value.xPercent) &&
    isFiniteNumber(value.yPercent) &&
    isCanvasRgbColor(value.textColor) &&
    isCanvasRgbColor(value.backgroundColor) &&
    isFiniteNumber(value.backgroundOpacityPercent) &&
    isFiniteNumber(value.opacityPercent) &&
    isFiniteNumber(value.fadeInFrames) &&
    isFiniteNumber(value.fadeOutFrames)
  );
}

function isVisualEffectParameters(
  value: unknown,
): value is VisualEffectParameters {
  if (!isRecord(value)) {
    return false;
  }

  switch (value.kind) {
    case VisualEffectKind.Brightness:
    case VisualEffectKind.Contrast:
    case VisualEffectKind.Saturation:
    case VisualEffectKind.Grayscale:
    case VisualEffectKind.Sepia:
      return isFiniteNumber(value.amountPercent);
    case VisualEffectKind.HueShift:
      return isFiniteNumber(value.degrees);
    case VisualEffectKind.Exposure:
      return isFiniteNumber(value.stops);
    case VisualEffectKind.Gamma:
      return isFiniteNumber(value.gamma);
    case VisualEffectKind.GaussianBlur:
      return isFiniteNumber(value.radiusPixels);
    case VisualEffectKind.Sharpen:
    case VisualEffectKind.Vignette:
      return isFiniteNumber(value.strengthPercent);
    case VisualEffectKind.Pixelate:
      return isFiniteNumber(value.blockSizePixels);
    case VisualEffectKind.ChromaKey:
      return (
        isCanvasRgbColor(value.keyColor) &&
        isFiniteNumber(value.tolerancePercent)
      );
    default:
      return false;
  }
}

function isVisualEffectStackEntry(
  value: unknown,
): value is VisualEffectStackEntryEntity {
  return (
    isRecord(value) &&
    isString(value.effectEntryId) &&
    isVisualEffectParameters(value.parameters)
  );
}

function isTimelineTrack(value: unknown): value is TimelineTrackEntity {
  if (
    !isRecord(value) ||
    !isString(value.trackId) ||
    !isString(value.name) ||
    !isBoolean(value.locked) ||
    !isBoolean(value.muted)
  ) {
    return false;
  }

  if (value.kind === "visual") {
    return isBoolean(value.visible);
  }

  if (value.kind === "audio") {
    return (
      isFiniteNumber(value.gainPercent) &&
      isArrayOf(value.envelopePoints, isAudioEnvelopePoint)
    );
  }

  return false;
}

function isTimelineClip(value: unknown): value is TimelineClipEntity {
  if (
    !isRecord(value) ||
    !isString(value.clipId) ||
    !isString(value.trackId) ||
    !isProjectFrameAlignedInterval(value.interval) ||
    (value.groupId !== undefined && !isString(value.groupId))
  ) {
    return false;
  }

  switch (value.kind) {
    case "video":
      return (
        isString(value.sourceId) &&
        isFiniteNumber(value.sourceStartSeconds) &&
        isFiniteNumber(value.playbackSpeed) &&
        isCanvasRelativeVisualGeometry(value.visual) &&
        isArrayOf(value.effects, isVisualEffectStackEntry) &&
        (value.embeddedAudio === undefined ||
          (isRecord(value.embeddedAudio) &&
            isBoolean(value.embeddedAudio.enabled) &&
            isAudioClipMixProperties(value.embeddedAudio.mix)))
      );
    case "image":
      return (
        isString(value.sourceId) &&
        isCanvasRelativeVisualGeometry(value.visual) &&
        isArrayOf(value.effects, isVisualEffectStackEntry)
      );
    case "audio":
      return (
        isString(value.sourceId) &&
        isFiniteNumber(value.sourceStartSeconds) &&
        isFiniteNumber(value.playbackSpeed) &&
        isAudioClipMixProperties(value.mix)
      );
    case "caption":
      return (
        isCaptionVisualProperties(value.visual) &&
        isArrayOf(value.effects, isVisualEffectStackEntry)
      );
    default:
      return false;
  }
}

function isVisualTransitionKind(
  value: unknown,
): value is VisualTransitionKindType {
  switch (value) {
    case VisualTransitionKind.CrossDissolve:
    case VisualTransitionKind.Pixelate:
    case VisualTransitionKind.FadeThroughBlack:
    case VisualTransitionKind.FadeThroughWhite:
    case VisualTransitionKind.WipeLeft:
    case VisualTransitionKind.WipeRight:
    case VisualTransitionKind.SlideLeft:
    case VisualTransitionKind.SlideRight:
    case VisualTransitionKind.DipToSolidColor:
      return true;
    default:
      return false;
  }
}

function isTimelineTransition(
  value: unknown,
): value is TimelineTransitionEntity {
  return (
    isRecord(value) &&
    isString(value.transitionId) &&
    isString(value.outgoingClipId) &&
    isString(value.incomingClipId) &&
    isVisualTransitionKind(value.kind) &&
    isFiniteNumber(value.durationFrames) &&
    (value.dipColor === undefined || isCanvasRgbColor(value.dipColor))
  );
}

function isProjectComposition(
  value: unknown,
): value is ProjectCompositionConsistencyAggregate {
  return (
    isRecord(value) &&
    isRecord(value.canvas) &&
    value.canvas.width === 1280 &&
    value.canvas.height === 720 &&
    isCanvasRgbColor(value.canvas.backgroundColor) &&
    isProjectFrameRate(value.frameRate) &&
    isArrayOf(value.tracks, isTimelineTrack) &&
    isArrayOf(value.clips, isTimelineClip) &&
    isArrayOf(value.transitions, isTimelineTransition)
  );
}

function isProjectRevisionSaveTransportRequest(
  value: unknown,
): value is ProjectRevisionSaveTransportRequest {
  return (
    isRecord(value) &&
    isString(value.revision_id) &&
    isProjectComposition(value.composition)
  );
}

function hasValidFrameInterval(
  interval: ProjectFrameAlignedInterval,
): boolean {
  const endFrame = interval.startFrame + interval.durationFrames;

  return (
    Number.isSafeInteger(interval.startFrame) &&
    interval.startFrame >= 0 &&
    Number.isSafeInteger(interval.durationFrames) &&
    interval.durationFrames > 0 &&
    Number.isSafeInteger(endFrame)
  );
}

function hasValidCompositionReferences(
  composition: ProjectCompositionConsistencyAggregate,
): boolean {
  const trackById = new Map<string, TimelineTrackEntity>();

  for (const track of composition.tracks) {
    if (trackById.has(track.trackId)) {
      return false;
    }

    trackById.set(track.trackId, track);
  }

  const clipById = new Map<string, TimelineClipEntity>();

  for (const clip of composition.clips) {
    if (
      clipById.has(clip.clipId) ||
      !hasValidFrameInterval(clip.interval)
    ) {
      return false;
    }

    const track = trackById.get(clip.trackId);

    if (
      track === undefined ||
      (clip.kind === "audio" ? track.kind !== "audio" : track.kind !== "visual")
    ) {
      return false;
    }

    clipById.set(clip.clipId, clip);
  }

  const transitionIds = new Set<string>();

  for (const transition of composition.transitions) {
    if (
      transitionIds.has(transition.transitionId) ||
      !Number.isSafeInteger(transition.durationFrames) ||
      transition.durationFrames <= 0
    ) {
      return false;
    }

    const outgoingClip = clipById.get(transition.outgoingClipId);
    const incomingClip = clipById.get(transition.incomingClipId);

    if (
      outgoingClip === undefined ||
      incomingClip === undefined ||
      outgoingClip.clipId === incomingClip.clipId ||
      outgoingClip.kind === "audio" ||
      incomingClip.kind === "audio" ||
      outgoingClip.trackId !== incomingClip.trackId ||
      outgoingClip.interval.startFrame + outgoingClip.interval.durationFrames !==
        incomingClip.interval.startFrame
    ) {
      return false;
    }

    transitionIds.add(transition.transitionId);
  }

  return true;
}

function isAuthenticatedRequestPrincipal(
  value: unknown,
): value is AuthenticatedRequestPrincipal {
  return (
    typeof value === "object" &&
    value !== null &&
    "accountId" in value &&
    typeof value.accountId === "string" &&
    value.accountId.trim().length > 0
  );
}

function projectRevisionAppendErrorCode(
  error: unknown,
): ProjectRevisionAppendError["code"] | undefined {
  if (!isRecord(error)) {
    return undefined;
  }

  switch (error.code) {
    case "revision_conflict":
    case "invalid_source_association":
    case "project_unavailable":
    case "persistence_failure":
      return error.code;
    default:
      return undefined;
  }
}

export class ProjectRevisionSaveController {
  constructor(
    private readonly projectOwnershipAndImmutableRevisionHistoryDataAccessManager: ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager,
  ) {}

  /**
   * Validates the complete submitted snapshot, then returns the identity only
   * after the revision data-access manager confirms its transaction committed.
   */
  async saveRevision(
    request: FastifyRequest<{
      Params: { project_id: string };
      Body: ProjectRevisionSaveTransportRequest;
    }>,
    reply: FastifyReply,
    principal: AuthenticatedRequestPrincipal,
  ): Promise<void> {
    if (!isAuthenticatedRequestPrincipal(principal)) {
      this.respondWithSaveResult(reply, {
        status: 401,
        body: {
          code: "unauthenticated",
          message: "Authentication required.",
          correlationId: request.id,
        },
      });
      return;
    }

    const params: unknown = request.params;
    const body: unknown = request.body;

    if (
      !isRecord(params) ||
      !isString(params.project_id) ||
      !isProjectRevisionSaveTransportRequest(body)
    ) {
      this.respondWithSaveResult(reply, {
        status: 400,
        body: {
          code: "invalid_request",
          message: "The project revision save request is malformed.",
          correlationId: request.id,
        },
      });
      return;
    }

    if (!hasValidCompositionReferences(body.composition)) {
      this.respondWithSaveResult(reply, {
        status: 422,
        body: {
          code: "invalid_composition",
          message: "The submitted project composition is invalid.",
          correlationId: request.id,
        },
      });
      return;
    }

    let revision: ImmutableProjectRevisionEntity;

    try {
      revision =
        await this.projectOwnershipAndImmutableRevisionHistoryDataAccessManager.appendRevision(
          principal.accountId,
          params.project_id,
          body.revision_id,
          body.composition,
        );
    } catch (error: unknown) {
      const appendErrorCode = projectRevisionAppendErrorCode(error);

      if (appendErrorCode === "revision_conflict") {
        this.respondWithSaveResult(reply, {
          status: 409,
          body: {
            code: "revision_conflict",
            message:
              "The project has changed since the submitted revision was current.",
            correlationId: request.id,
          },
        });
        return;
      }

      if (appendErrorCode === "invalid_source_association") {
        this.respondWithSaveResult(reply, {
          status: 422,
          body: {
            code: "invalid_source_association",
            message:
              "The project references media that is no longer available to this account.",
            correlationId: request.id,
          },
        });
        return;
      }

      if (appendErrorCode === "project_unavailable") {
        this.respondWithSaveResult(reply, {
          status: 404,
          body: {
            code: "resource_unavailable",
            message: "The requested project is unavailable.",
            correlationId: request.id,
          },
        });
        return;
      }

      this.respondWithSaveResult(reply, {
        status: 500,
        body: {
          code: "internal_error",
          message: "The project revision could not be saved.",
          correlationId: request.id,
        },
      });
      return;
    }

    this.respondWithSaveResult(reply, {
      status: 200,
      body: {
        project_id: revision.projectId,
        revision_id: revision.revisionId,
      },
    });
  }

  respondWithSaveResult(
    reply: FastifyReply,
    result: {
      status: number;
      body: ProjectRevisionIdentityTransportResponse | HttpErrorTransportBody;
    },
  ): void {
    reply.code(result.status).send(result.body);
  }
}

// 
