import { useEffect, useRef } from "react";
import {
  useQuery,
  type QueryObserverResult,
  type UseQueryResult,
} from "@tanstack/react-query";

import { SharedRestApiClient } from "../../api/shared-rest-api-client";
import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type {
  IBrowserRuntimeEditor,
  ICompositionPreviewController,
} from "../../contracts/editor";
import type {
  IProjectOpenQuery,
} from "../../contracts/library";
import type { ProjectOpenTransportResponse } from "../../contracts/transport/projects";
import {
  ProjectFrameRate,
  TimelineClipKind,
  TimelineTrackKind,
  VisualEffectKind,
  VisualTransitionKind,
} from "../../types/domain";
import type {
  AudioClipMixProperties,
  AudioEnvelopePoint,
  CanvasRelativeVisualGeometry,
  CanvasRgbColor,
  CaptionVisualProperties,
  ProjectCompositionConsistencyAggregate,
  ProjectFrameAlignedInterval,
  TimelineClipEntity,
  TimelineTrackEntity,
  TimelineTransitionEntity,
  VisualEffectParameters,
  VisualEffectStackEntryEntity,
} from "../../types/domain";

type ReadToken = {
  projectId: string;
  epoch: number;
  sequence: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isCanvasRgbColor(value: unknown): value is CanvasRgbColor {
  return (
    isRecord(value) &&
    isFiniteNumber(value.red) &&
    isFiniteNumber(value.green) &&
    isFiniteNumber(value.blue)
  );
}

function isProjectFrameRate(value: unknown): value is ProjectFrameRate {
  return (
    value === ProjectFrameRate.F24 ||
    value === ProjectFrameRate.F25 ||
    value === ProjectFrameRate.F30
  );
}

function isProjectFrameAlignedInterval(
  value: unknown,
): value is ProjectFrameAlignedInterval {
  return (
    isRecord(value) &&
    Number.isSafeInteger(value.startFrame) &&
    typeof value.startFrame === "number" &&
    value.startFrame >= 0 &&
    Number.isSafeInteger(value.durationFrames) &&
    typeof value.durationFrames === "number" &&
    value.durationFrames > 0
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

function isCanvasRelativeVisualGeometry(
  value: unknown,
): value is CanvasRelativeVisualGeometry {
  if (!isRecord(value) || !isRecord(value.crop)) {
    return false;
  }

  return (
    isFiniteNumber(value.xPercent) &&
    isFiniteNumber(value.yPercent) &&
    isFiniteNumber(value.widthPercent) &&
    isFiniteNumber(value.heightPercent) &&
    isFiniteNumber(value.rotationDegrees) &&
    typeof value.flipHorizontal === "boolean" &&
    typeof value.flipVertical === "boolean" &&
    isFiniteNumber(value.opacityPercent) &&
    (value.fit === "contain" || value.fit === "cover") &&
    isFiniteNumber(value.crop.x) &&
    isFiniteNumber(value.crop.y) &&
    isFiniteNumber(value.crop.width) &&
    isFiniteNumber(value.crop.height) &&
    isFiniteNumber(value.fadeInFrames) &&
    isFiniteNumber(value.fadeOutFrames)
  );
}

function isCaptionVisualProperties(
  value: unknown,
): value is CaptionVisualProperties {
  return (
    isRecord(value) &&
    isString(value.text) &&
    isString(value.fontFamilyId) &&
    typeof value.bold === "boolean" &&
    typeof value.italic === "boolean" &&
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

function isAudioClipMixProperties(
  value: unknown,
): value is AudioClipMixProperties {
  return (
    isRecord(value) &&
    isFiniteNumber(value.gainPercent) &&
    typeof value.muted === "boolean" &&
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
    Array.isArray(value.envelopePoints) &&
    value.envelopePoints.every(isAudioEnvelopePoint)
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

function isTimelineClipEntity(value: unknown): value is TimelineClipEntity {
  if (
    !isRecord(value) ||
    !isString(value.clipId) ||
    !isString(value.trackId) ||
    !isProjectFrameAlignedInterval(value.interval) ||
    ("groupId" in value &&
      value.groupId !== undefined &&
      !isString(value.groupId))
  ) {
    return false;
  }

  switch (value.kind) {
    case TimelineClipKind.Video:
      return (
        isString(value.sourceId) &&
        isFiniteNumber(value.sourceStartSeconds) &&
        isFiniteNumber(value.playbackSpeed) &&
        isCanvasRelativeVisualGeometry(value.visual) &&
        Array.isArray(value.effects) &&
        value.effects.every(isVisualEffectStackEntry) &&
        (!("embeddedAudio" in value) ||
          value.embeddedAudio === undefined ||
          (isRecord(value.embeddedAudio) &&
            typeof value.embeddedAudio.enabled === "boolean" &&
            isAudioClipMixProperties(value.embeddedAudio.mix)))
      );
    case TimelineClipKind.Image:
      return (
        isString(value.sourceId) &&
        isCanvasRelativeVisualGeometry(value.visual) &&
        Array.isArray(value.effects) &&
        value.effects.every(isVisualEffectStackEntry)
      );
    case TimelineClipKind.Audio:
      return (
        isString(value.sourceId) &&
        isFiniteNumber(value.sourceStartSeconds) &&
        isFiniteNumber(value.playbackSpeed) &&
        isAudioClipMixProperties(value.mix)
      );
    case TimelineClipKind.Caption:
      return (
        isCaptionVisualProperties(value.visual) &&
        Array.isArray(value.effects) &&
        value.effects.every(isVisualEffectStackEntry)
      );
    default:
      return false;
  }
}

function isTimelineTrackEntity(value: unknown): value is TimelineTrackEntity {
  if (
    !isRecord(value) ||
    !isString(value.trackId) ||
    !isString(value.name) ||
    typeof value.locked !== "boolean" ||
    typeof value.muted !== "boolean"
  ) {
    return false;
  }

  if (value.kind === TimelineTrackKind.Visual) {
    return typeof value.visible === "boolean";
  }

  return (
    value.kind === TimelineTrackKind.Audio &&
    isFiniteNumber(value.gainPercent) &&
    Array.isArray(value.envelopePoints) &&
    value.envelopePoints.every(isAudioEnvelopePoint)
  );
}

function isTimelineTransitionEntity(
  value: unknown,
): value is TimelineTransitionEntity {
  return (
    isRecord(value) &&
    isString(value.transitionId) &&
    isString(value.outgoingClipId) &&
    isString(value.incomingClipId) &&
    (value.kind === VisualTransitionKind.CrossDissolve ||
      value.kind === VisualTransitionKind.Pixelate ||
      value.kind === VisualTransitionKind.FadeThroughBlack ||
      value.kind === VisualTransitionKind.FadeThroughWhite ||
      value.kind === VisualTransitionKind.WipeLeft ||
      value.kind === VisualTransitionKind.WipeRight ||
      value.kind === VisualTransitionKind.SlideLeft ||
      value.kind === VisualTransitionKind.SlideRight ||
      value.kind === VisualTransitionKind.DipToSolidColor) &&
    isFiniteNumber(value.durationFrames) &&
    (!("dipColor" in value) ||
      value.dipColor === undefined ||
      isCanvasRgbColor(value.dipColor))
  );
}

function isProjectCompositionConsistencyAggregate(
  value: unknown,
): value is ProjectCompositionConsistencyAggregate {
  if (
    !isRecord(value) ||
    !isRecord(value.canvas) ||
    value.canvas.width !== 1280 ||
    value.canvas.height !== 720 ||
    !isCanvasRgbColor(value.canvas.backgroundColor) ||
    !isProjectFrameRate(value.frameRate) ||
    !Array.isArray(value.tracks) ||
    !value.tracks.every(isTimelineTrackEntity) ||
    !Array.isArray(value.clips) ||
    !value.clips.every(isTimelineClipEntity) ||
    !Array.isArray(value.transitions) ||
    !value.transitions.every(isTimelineTransitionEntity)
  ) {
    return false;
  }

  const trackById = new Map(
    value.tracks.map((track) => [track.trackId, track] as const),
  );
  const clipIds = new Set<string>();
  const trackIds = new Set<string>();

  for (const track of value.tracks) {
    if (trackIds.has(track.trackId)) {
      return false;
    }
    trackIds.add(track.trackId);
  }

  for (const clip of value.clips) {
    if (clipIds.has(clip.clipId)) {
      return false;
    }
    clipIds.add(clip.clipId);

    const track = trackById.get(clip.trackId);
    if (track === undefined) {
      return false;
    }

    if (
      (clip.kind === TimelineClipKind.Audio) !==
      (track.kind === TimelineTrackKind.Audio)
    ) {
      return false;
    }
  }

  const transitionIds = new Set<string>();
  for (const transition of value.transitions) {
    if (
      transitionIds.has(transition.transitionId) ||
      !clipIds.has(transition.outgoingClipId) ||
      !clipIds.has(transition.incomingClipId)
    ) {
      return false;
    }
    transitionIds.add(transition.transitionId);
  }

  return true;
}

function isProjectOpenTransportResponse(
  value: unknown,
): value is ProjectOpenTransportResponse {
  if (
    !isRecord(value) ||
    !isString(value.project_id) ||
    !isString(value.name) ||
    !isString(value.revision_id) ||
    !isProjectCompositionConsistencyAggregate(value.composition) ||
    !Array.isArray(value.source_ids) ||
    !value.source_ids.every(isString)
  ) {
    return false;
  }

  const sourceIds = new Set(value.source_ids);
  return value.composition.clips.every(
    (clip) =>
      clip.kind === TimelineClipKind.Caption || sourceIds.has(clip.sourceId),
  );
}

function toBrowserRuntimeIssue(error: unknown): BrowserRuntimeIssue {
  if (
    isRecord(error) &&
    isString(error.code) &&
    isString(error.message)
  ) {
    return {
      code: error.code,
      message: error.message,
      ...(isString(error.correlationId)
        ? { correlationId: error.correlationId }
        : {}),
      ...(isString(error.requestId) ? { requestId: error.requestId } : {}),
      ...(isFiniteNumber(error.httpStatus)
        ? { httpStatus: error.httpStatus }
        : {}),
    };
  }

  return {
    code: "project_open_transport_failure",
    message: "The project could not be opened. Try again.",
  };
}

function projectOpenIssue(
  code: string,
  message: string,
): BrowserRuntimeIssue {
  return { code, message };
}

/**
 * Runs the protected project-open query and accepts only a complete response
 * produced by the current project-scoped request.
 */
export class ProjectOpenQuery implements IProjectOpenQuery {
  private readonly refetchByProjectId = new Map<
    string,
    () => Promise<QueryObserverResult<ProjectOpenTransportResponse, BrowserRuntimeIssue>>
  >();

  private readonly successfulReadByResponse = new WeakMap<object, ReadToken>();
  private readonly acceptedReadByResponse = new WeakMap<object, ReadToken>();
  private readonly failureTokenByIssue = new WeakMap<object, ReadToken>();

  private activeProjectId: string | null = null;
  private activeSubscriptionToken: object | null = null;
  private activeEpoch = 0;
  private nextRequestSequence = 1;
  private latestRequest: ReadToken | null = null;

  constructor(
    private readonly apiClient: SharedRestApiClient,
    private readonly browserRuntimeEditor: IBrowserRuntimeEditor,
    private readonly compositionPreviewController: ICompositionPreviewController,
  ) {}

  subscribe(
    projectId: string,
  ): UseQueryResult<ProjectOpenTransportResponse, BrowserRuntimeIssue> {
    const subscriptionRef = useRef<object | null>(null);
    if (subscriptionRef.current === null) {
      subscriptionRef.current = {};
    }
    const subscriptionToken = subscriptionRef.current;

    if (
      this.activeSubscriptionToken !== subscriptionToken ||
      this.activeProjectId !== projectId
    ) {
      this.activeSubscriptionToken = subscriptionToken;
      this.activateProject(projectId);
    }

    useEffect(
      () => () => {
        if (
          this.activeSubscriptionToken === subscriptionToken &&
          this.activeProjectId === projectId
        ) {
          this.activeSubscriptionToken = null;
          this.activeProjectId = null;
          this.activeEpoch += 1;
          this.latestRequest = null;
        }
      },
      [projectId, subscriptionToken],
    );

    const query = useQuery<
      ProjectOpenTransportResponse,
      BrowserRuntimeIssue
    >({
      queryKey: ["project-open", projectId],
      queryFn: () => this.readProject(projectId),
      staleTime: 0,
      refetchOnMount: "always",
      retry: false,
      structuralSharing: false,
    });

    this.refetchByProjectId.set(projectId, query.refetch);
    return query;
  }

  // 
  async readProject(
    projectId: string,
  ): Promise<ProjectOpenTransportResponse> {
    if (this.activeProjectId !== projectId) {
      this.activateProject(projectId);
    }

    const token: ReadToken = {
      projectId,
      epoch: this.activeEpoch,
      sequence: this.nextRequestSequence,
    };
    this.nextRequestSequence += 1;
    this.latestRequest = token;

    let outcome: Awaited<
      ReturnType<SharedRestApiClient["send"]>
    >;

    try {
      outcome = await this.apiClient.send<void, unknown>({
        method: "GET",
        path: "/api/projects/{project_id}",
        pathParams: { project_id: projectId },
      });
    } catch (error: unknown) {
      const issue = toBrowserRuntimeIssue(error);
      this.failRead(token, issue);
      throw issue;
    }

    if (!outcome.ok) {
      if (outcome.issue === undefined) {
        throw new TypeError(
          "A failed project-open transport outcome must include its normalized issue.",
        );
      }

      this.failRead(token, outcome.issue);
      throw outcome.issue;
    }

    if (!isProjectOpenTransportResponse(outcome.body)) {
      const issue = projectOpenIssue(
        "project_open_incomplete",
        "The project response was incomplete or did not contain its required source associations.",
      );
      this.failRead(token, issue);
      throw issue;
    }

    const response = outcome.body;
    if (response.project_id !== projectId) {
      const issue = projectOpenIssue(
        "project_open_mismatch",
        "The project response did not match the requested project.",
      );
      this.failRead(token, issue);
      throw issue;
    }

    if (!this.isCurrentRequest(token)) {
      const issue = projectOpenIssue(
        "project_open_stale",
        "The project-open response is no longer current.",
      );
      this.failRead(token, issue);
      throw issue;
    }

    this.successfulReadByResponse.set(response, token);
    return response;
  }

  // 
  async acceptOpenResponse(
    requestedProjectId: string,
    response: ProjectOpenTransportResponse,
  ): Promise<boolean> {
    if (!isProjectOpenTransportResponse(response)) {
      this.handleOpenFailure(
        requestedProjectId,
        projectOpenIssue(
          "project_open_incomplete",
          "The project response was incomplete and could not be opened.",
        ),
      );
      return false;
    }

    const token = this.successfulReadByResponse.get(response);
    if (
      token === undefined ||
      response.project_id !== requestedProjectId ||
      !this.isCurrentRequest(token)
    ) {
      return false;
    }

    if (this.acceptedReadByResponse.get(response) === token) {
      return true;
    }

    try {
      const editorInitialized =
        await this.browserRuntimeEditor.initializeFromSavedRevision(
          requestedProjectId,
          response,
        );

      if (!editorInitialized) {
        this.failRead(
          token,
          projectOpenIssue(
            "project_open_initialization_failed",
            "The confirmed project could not be initialized.",
          ),
        );
        return false;
      }

      // 
      const previewResult =
        await this.compositionPreviewController.initialize(
          requestedProjectId,
          response,
        );

      if (!previewResult.initialized) {
        this.failRead(
          token,
          previewResult.issue ??
            projectOpenIssue(
              "project_preview_initialization_failed",
              "The project preview could not be initialized.",
            ),
        );
        return false;
      }

      if (!this.isCurrentRequest(token)) {
        return false;
      }

      this.acceptedReadByResponse.set(response, token);
      return true;
    } catch (error: unknown) {
      this.failRead(token, toBrowserRuntimeIssue(error));
      return false;
    }
  }

  handleOpenFailure(
    requestedProjectId: string,
    issue: BrowserRuntimeIssue,
  ): void {
    if (this.activeProjectId !== requestedProjectId) {
      return;
    }

    const associatedToken = this.failureTokenByIssue.get(issue);
    if (
      associatedToken !== undefined &&
      !this.isCurrentRequest(associatedToken)
    ) {
      return;
    }

    if (
      associatedToken === undefined &&
      this.latestRequest?.projectId !== requestedProjectId
    ) {
      return;
    }

    this.latestRequest = null;
  }

  async refetch(
    projectId: string,
  ): Promise<
    QueryObserverResult<ProjectOpenTransportResponse, BrowserRuntimeIssue>
  > {
    const refetchQuery = this.refetchByProjectId.get(projectId);
    if (refetchQuery === undefined) {
      throw new TypeError(
        "Project-open retry requires an active subscription for the requested project.",
      );
    }

    const result = await refetchQuery();

    if (result.isSuccess) {
      await this.acceptOpenResponse(projectId, result.data);
    } else if (result.isError) {
      this.handleOpenFailure(projectId, result.error);
    }

    return result;
  }

  private activateProject(projectId: string): void {
    this.activeProjectId = projectId;
    this.activeEpoch += 1;
    this.latestRequest = null;
  }

  private isCurrentRequest(token: ReadToken): boolean {
    return (
      this.activeProjectId === token.projectId &&
      this.activeEpoch === token.epoch &&
      this.latestRequest?.sequence === token.sequence &&
      this.latestRequest.projectId === token.projectId
    );
  }

  private failRead(token: ReadToken, issue: BrowserRuntimeIssue): void {
    this.failureTokenByIssue.set(issue, token);
    this.handleOpenFailure(token.projectId, issue);
  }
}

/*  */
