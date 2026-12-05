import type {
  ICompositionPreviewController,
  IEditorCanvasPreview,
  SpatialGestureCandidateProjection,
} from "../../contracts/editor";
import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type { ProjectOpenTransportResponse } from "../../contracts/transport/projects";
import type {
  ProjectCompositionConsistencyAggregate,
  ProjectFrameRate,
  SourceMediaMetadata,
  TimelineClipEntity,
  TimelineTrackEntity,
  TimelineTransitionEntity,
  VisualEffectParameters,
  VisualEffectStackEntryEntity,
} from "../../types/domain";
import { resolveCaptionFontFamily } from "../../contracts/caption-font-catalog";
import type {
  EditorInteractionCursor,
  EditorViewRuntimeProjection,
  EditorWorkingProjectCompositionProjection,
} from "../../state/browserState";
import { AudioMixController } from "./audio-mix-controller";
import { EditorCompositionState } from "../../state/editor/editor-composition-state";
import { EditorUiState } from "../../state/editor/editor-ui-state";
import { MediaAssetInterface } from "../../api/media/media-asset-interface";
import { CompositionPreviewWorkerClient } from "./composition-preview-worker-client";
import { PreviewFrameDecodeError, PreviewVideoDecoderClient } from "./preview-video-decoder-client";
import { CompositionPreviewFrameRenderer, validateEffectParameters } from "./composition-preview-frame-renderer";

type VisualClip = Extract<
  TimelineClipEntity,
  { kind: "video" | "image" | "caption" }
>;

type TimeBasedClip = Extract<
  TimelineClipEntity,
  { kind: "video" | "audio" }
>;

type AudioMixPlan = ReturnType<AudioMixController["resolveMix"]>;

type CompositionPreviewSample = {
  projectId: string;
  playheadFrame: number;
  compositionVersion: number;
  composition: ProjectCompositionConsistencyAggregate;
  visualInputs: Array<{
    clip: TimelineClipEntity;
    sourceTimeSeconds?: number;
  }>;
  audioInputs: Array<{
    clipId: string;
    sourceId: string;
    sourceTimeSeconds: number;
    embedded: boolean;
  }>;
  activeTransitions: TimelineTransitionEntity[];
};

type ProcessedCompositionSample = {
  projectId: string;
  playheadFrame: number;
  compositionVersion: number;
  pixels: ImageData;
  audio: AudioBuffer | null;
};

type VisualSampleRequest = {
  projection: EditorWorkingProjectCompositionProjection;
  playheadFrame: number;
  compositionVersion: number;
  useWorker: boolean;
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
};

type VisualSampleQueue = {
  current: VisualSampleRequest | null;
  pending: VisualSampleRequest | null;
};

type PlaybackBuffer = {
  projection: EditorWorkingProjectCompositionProjection;
  frames: Map<number, ImageData>;
  audioSources: Set<AudioBufferSourceNode>;
  nextFrame: number;
  nextPreviewIndex: number;
  lastFrame: number;
  presentedFrame: number;
  anchorFrame: number;
  anchorTime: number | null;
  audioAnchorTime: number | null;
  nextAudioFrame: number;
  producing: boolean;
  buffering: boolean;
  diagnostics: PlaybackDiagnostics | null;
};

type PlaybackDiagnostics = {
  preparationStarted: number;
  startupMs: number;
  intervalStarted: number;
  decoded: number;
  decodeMs: number;
  rendered: number;
  renderMs: number;
  displayed: number;
  audioCalls: number;
  audioMs: number;
};

type DecodedVisualSource = ImageBitmap | HTMLVideoElement;

class SupersededPreviewSample extends Error {}
class PlaybackVideoDecodingError extends Error {}

type SourceRuntimeResource = {
  metadata: SourceMediaMetadata;
  previewObjectUrl?: string;
  previewBlob?: Blob;
  image?: ImageBitmap;
  video?: HTMLVideoElement;
  audio?: AudioBuffer;
};

type ProjectPreviewLifecycle = {
  projectId: string;
  generation: number;
  initialized: boolean;
  sourceIds: string[];
  metadataBySourceId: Map<string, SourceMediaMetadata>;
  sourcesById: Map<string, SourceRuntimeResource>;
  sourcePreparations: Map<string, Promise<void>>;
  canvas: HTMLCanvasElement | null;
  canvasContext: CanvasRenderingContext2D | null;
  layerCanvas: HTMLCanvasElement | null;
  layerCanvasContext: CanvasRenderingContext2D | null;
  renderWorker: CompositionPreviewWorkerClient | null;
  videoDecoder: PreviewVideoDecoderClient | null;
  audioContext: AudioContext | null;
  pendingAnimationFrame: number | null;
  continuousVideo: { clipId: string; sourceId: string; video: HTMLVideoElement } | null;
  continuousPlaybackUnavailable: Set<string>;
  playbackBuffer: PlaybackBuffer | null;
  latestVisualSerial: number;
  latestAudioSerial: number;
};

type SampleReference = {
  lifecycle: ProjectPreviewLifecycle;
  projection: EditorWorkingProjectCompositionProjection;
  generation: number;
  draft: boolean;
};

type ProcessedSampleReference = {
  lifecycle: ProjectPreviewLifecycle;
  projection: EditorWorkingProjectCompositionProjection;
  generation: number;
  visualSerial: number;
  audioSerial: number;
  compositionVersion: number;
  playheadFrame: number;
};

const CANVAS_WIDTH = 1280;
const CANVAS_HEIGHT = 720;
const PREVIEW_FRAME_RATE = 15;
const INITIAL_PREVIEW_FRAMES = 4;
const PREVIEW_LAG_SECONDS = 0.2;
const MAX_BUFFER_FRAMES = 10;
const AUDIO_LOOKAHEAD_SECONDS = 0.5;

function previewDiagnosticsEnabled(): boolean {
  try { return localStorage.getItem("reelflow.previewDiagnostics") === "1"; }
  catch { return false; }
}

function makeIssue(code: string, message: string): BrowserRuntimeIssue {
  return { code, message };
}

function isVisualClip(clip: TimelineClipEntity): clip is VisualClip {
  return (
    clip.kind === "video" ||
    clip.kind === "image" ||
    clip.kind === "caption"
  );
}

function isTimeBasedClip(clip: TimelineClipEntity): clip is TimeBasedClip {
  return clip.kind === "video" || clip.kind === "audio";
}

function clipEndFrame(clip: TimelineClipEntity): number {
  return clip.interval.startFrame + clip.interval.durationFrames;
}

function compositionExtent(
  composition: ProjectCompositionConsistencyAggregate,
): { startFrame: number; endFrame: number } {
  if (composition.clips.length === 0) {
    return { startFrame: 0, endFrame: 0 };
  }

  return composition.clips.reduce(
    (extent, clip) => ({
      startFrame: Math.min(extent.startFrame, clip.interval.startFrame),
      endFrame: Math.max(extent.endFrame, clipEndFrame(clip)),
    }),
    {
      startFrame: composition.clips[0].interval.startFrame,
      endFrame: clipEndFrame(composition.clips[0]),
    },
  );
}

function makeCanvas(
  width: number,
  height: number,
): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;

  const context = canvas.getContext("2d");
  if (context === null) {
    throw new Error("The browser could not create a 2D composition surface.");
  }

  return { canvas, context };
}

function closeTransientFrames(
  frames: ReadonlyMap<string, DecodedVisualSource>,
): void {
  for (const source of frames.values()) {
    if (source instanceof ImageBitmap) {
      source.close();
    }
  }
}

/**
 * Produces composition-only picture and corresponding audio samples from the
 * confirmed project projection. The editor component supplies a presenter
 * proxy so the controller does not own the React canvas lifecycle.
 */
export class CompositionPreviewController
  implements ICompositionPreviewController
{
  private readonly lifecycles = new Map<string, ProjectPreviewLifecycle>();
  private readonly visualSampleQueues = new WeakMap<ProjectPreviewLifecycle, VisualSampleQueue>();
  private readonly frameRenderer = new CompositionPreviewFrameRenderer();
  private readonly videoDecodingQueues = new WeakMap<
    HTMLVideoElement,
    Promise<void>
  >();
  private readonly sampleReferences = new WeakMap<object, SampleReference>();
  private readonly processedSampleReferences =
    new WeakMap<object, ProcessedSampleReference>();
  private readonly mixPlans = new WeakMap<object, AudioMixPlan>();
  private readonly compositionVersionsByProjection = new WeakMap<
    EditorWorkingProjectCompositionProjection,
    number
  >();
  private nextCompositionVersion = 1;
  private readonly presentationIssuesByProject = new Map<
    string,
    BrowserRuntimeIssue
  >();
  private nextLifecycleGeneration = 1;
  private readonly bufferingListeners = new Set<() => void>();
  readonly subscribeBuffering = (listener: () => void): (() => void) => {
    this.bufferingListeners.add(listener);
    return () => this.bufferingListeners.delete(listener);
  };
  isBuffering(projectId: string): boolean {
    return this.lifecycles.get(projectId)?.playbackBuffer?.buffering === true;
  }
  private notifyBuffering(): void {
    for (const listener of this.bufferingListeners) listener();
  }
  constructor(
    private readonly audioMixController: AudioMixController,
    private readonly compositionState: EditorCompositionState,
    private readonly uiState: EditorUiState,
    private readonly mediaAssetInterface: MediaAssetInterface,
    private readonly canvasPreview: IEditorCanvasPreview,
  ) {
    this.audioMixController.setCompositionPreviewController(this);
  }

  async initialize(
    projectId: string,
    openResponse: ProjectOpenTransportResponse,
  ): Promise<{ initialized: boolean; issue?: BrowserRuntimeIssue }> {
    const activeProjection =
      this.compositionState.getProjectProjection(projectId);

    if (
      openResponse.project_id !== projectId ||
      this.compositionState.getActiveProjectId() !== projectId ||
      activeProjection === null ||
      activeProjection.projectId !== projectId ||
      activeProjection.savedRevisionId !== openResponse.revision_id ||
      JSON.stringify(activeProjection.savedComposition) !==
        JSON.stringify(openResponse.composition)
    ) {
      return {
        initialized: false,
        issue: makeIssue(
          "preview_project_mismatch",
          "The preview can start only after the matching saved project is open.",
        ),
      };
    }

    for (const existing of this.lifecycles.values()) {
      if (existing.projectId !== projectId) {
        this.cleanup(existing.projectId);
      }
    }

    if (this.lifecycles.has(projectId)) {
      this.cleanup(projectId);
    }

    const compositionSourceIds = new Set(
      openResponse.composition.clips.flatMap((clip) =>
        "sourceId" in clip ? [clip.sourceId] : [],
      ),
    );
    const sourceIds = [...openResponse.source_ids];

    if (
      new Set(sourceIds).size !== sourceIds.length ||
      sourceIds.some((sourceId) => sourceId.length === 0) ||
      [...compositionSourceIds].some((sourceId) => !sourceIds.includes(sourceId))
    ) {
      return {
        initialized: false,
        issue: makeIssue(
          "preview_sources_incomplete",
          "The saved project does not include every source required by its composition.",
        ),
      };
    }

    const lifecycle: ProjectPreviewLifecycle = {
      projectId,
      generation: this.nextLifecycleGeneration,
      initialized: false,
      sourceIds,
      metadataBySourceId: new Map(),
      sourcesById: new Map(),
      sourcePreparations: new Map(),
      canvas: null,
      canvasContext: null,
      layerCanvas: null,
      layerCanvasContext: null,
      renderWorker: null,
      audioContext: null,
      pendingAnimationFrame: null,
      continuousVideo: null,
      continuousPlaybackUnavailable: new Set(),
      playbackBuffer: null,
      videoDecoder: typeof Worker !== "undefined" ? new PreviewVideoDecoderClient() : null,
      latestVisualSerial: 0,
      latestAudioSerial: 0,
    };
    this.nextLifecycleGeneration += 1;
    this.lifecycles.set(projectId, lifecycle);

    try {
      const canvas = document.createElement("canvas");
      await this.prepareCanvasContext(projectId, canvas);
      if (typeof Worker !== "undefined" && typeof OffscreenCanvas !== "undefined") {
        try { lifecycle.renderWorker = new CompositionPreviewWorkerClient(); }
        catch { lifecycle.renderWorker = null; }
      }
      await this.prepareAudioResources(projectId);
      await this.prepareMediaElements(projectId);

      if (
        this.lifecycles.get(projectId) !== lifecycle ||
        this.compositionState.getActiveProjectId() !== projectId
      ) {
        throw new Error("The project changed while its preview was initializing.");
      }

      lifecycle.initialized = true;
      this.presentationIssuesByProject.delete(projectId);
      return { initialized: true };
    } catch (error: unknown) {
      const issue = this.handlePresentationFailure(error);
      if (this.lifecycles.get(projectId) === lifecycle) {
        this.cleanup(projectId);
      }
      return { initialized: false, issue };
    }
  }

  async prepareMediaElements(
    projectId: string,
    sourceIds?: readonly string[],
  ): Promise<void> {
    const lifecycle = this.requireLifecycle(projectId);

    await Promise.all(
      (sourceIds ?? lifecycle.sourceIds).map((sourceId) =>
        this.prepareSource(projectId, lifecycle, sourceId),
      ),
    );
  }

  private async prepareSource(
    projectId: string,
    lifecycle: ProjectPreviewLifecycle,
    sourceId: string,
  ): Promise<void> {
    if (lifecycle.sourcesById.has(sourceId)) {
      return;
    }
    const pending = lifecycle.sourcePreparations.get(sourceId);
    if (pending !== undefined) {
      return pending;
    }

    const preparation = (async (): Promise<void> => {
      let resource: SourceRuntimeResource | undefined;
      try {
        const properties =
          await this.mediaAssetInterface.sourceProperties(sourceId);

        if (properties.source_id !== sourceId) {
          throw new TypeError(
            "A protected source-properties response did not match its request.",
          );
        }

        const metadata = properties.metadata;
        if (properties.media_type !== metadata.kind) {
          throw new TypeError(
            "Source media type does not match its decoded metadata.",
          );
        }

        resource = { metadata };

        if (metadata.kind === "image") {
          const preview = await this.mediaAssetInterface.sourcePreview(sourceId);
          resource.image = await createImageBitmap(preview);
        } else if (metadata.kind === "video") {
          const preview = await this.mediaAssetInterface.sourcePreview(sourceId, { playback: true });
          resource.previewBlob = preview;
          const objectUrl = URL.createObjectURL(preview);
          resource.previewObjectUrl = objectUrl;

          const video = document.createElement("video");
          video.muted = true;
          video.playsInline = true;
          video.preload = "auto";
          resource.video = video;

          await new Promise<void>((resolve, reject) => {
            const loaded = (): void => resolve();
            const failed = (): void =>
              reject(new Error("A protected video source could not be decoded."));
            video.addEventListener("loadedmetadata", loaded, { once: true });
            video.addEventListener("error", failed, { once: true });
            video.src = objectUrl;
            video.load();
            if (video.readyState >= 1) {
              resolve();
            }
          });

          if (metadata.hasAudio) {
            const audioResponse =
              await this.mediaAssetInterface.privateAudioSource(sourceId);
            if (audioResponse.sourceId !== sourceId) {
              throw new TypeError(
                "A protected audio response did not match its source request.",
              );
            }
            resource.audio = await this.decodeAudioBlob(
              lifecycle,
              audioResponse.content,
            );
          }
        } else {
          const audioResponse =
            await this.mediaAssetInterface.privateAudioSource(sourceId);
          if (audioResponse.sourceId !== sourceId) {
            throw new TypeError(
              "A protected audio response did not match its source request.",
            );
          }
          resource.audio = await this.decodeAudioBlob(
            lifecycle,
            audioResponse.content,
          );
        }

        if (this.lifecycles.get(projectId) === lifecycle) {
          lifecycle.metadataBySourceId.set(sourceId, metadata);
          lifecycle.sourcesById.set(sourceId, resource);
          resource = undefined;
        }
      } finally {
        if (resource !== undefined) {
          resource.image?.close();
          if (resource.video !== undefined) {
            resource.video.pause();
            resource.video.removeAttribute("src");
            resource.video.load();
          }
          if (resource.previewObjectUrl !== undefined) {
            URL.revokeObjectURL(resource.previewObjectUrl);
          }
        }
      }
    })();
    lifecycle.sourcePreparations.set(sourceId, preparation);
    try {
      await preparation;
    } finally {
      lifecycle.sourcePreparations.delete(sourceId);
    }
  }

  async prepareCanvasContext(
    projectId: string,
    canvas: HTMLCanvasElement,
  ): Promise<void> {
    const lifecycle = this.requireLifecycle(projectId);
    canvas.width = CANVAS_WIDTH;
    canvas.height = CANVAS_HEIGHT;

    const context = canvas.getContext("2d");
    if (context === null) {
      throw new Error("The browser could not prepare the composition canvas.");
    }

    const layerSurface = makeCanvas(CANVAS_WIDTH, CANVAS_HEIGHT);

    lifecycle.canvas = canvas;
    lifecycle.canvasContext = context;
    lifecycle.layerCanvas = layerSurface.canvas;
    lifecycle.layerCanvasContext = layerSurface.context;
  }

  async prepareAudioResources(projectId: string): Promise<void> {
    const lifecycle = this.requireLifecycle(projectId);
    lifecycle.audioContext = new AudioContext();
  }

  cleanup(projectId: string): void {
    const lifecycle = this.lifecycles.get(projectId);
    if (lifecycle === undefined) {
      return;
    }

    lifecycle.initialized = false;
    if (lifecycle.playbackBuffer !== null) {
      const buffer = lifecycle.playbackBuffer;
      lifecycle.playbackBuffer = null;
      this.stopBufferedAudio(buffer);
      buffer.frames.clear();
      this.notifyBuffering();
    }
    lifecycle.renderWorker?.close();
    lifecycle.renderWorker = null;
    lifecycle.videoDecoder?.close();
    lifecycle.videoDecoder = null;
    if (lifecycle.pendingAnimationFrame !== null) {
      cancelAnimationFrame(lifecycle.pendingAnimationFrame);
      lifecycle.pendingAnimationFrame = null;
    }

    this.stopAudio(lifecycle);
    this.uiState.setTransport(projectId, "paused");

    for (const resource of lifecycle.sourcesById.values()) {
      resource.image?.close();

      if (resource.video !== undefined) {
        resource.video.pause();
        resource.video.removeAttribute("src");
        resource.video.load();
      }

      if (resource.previewObjectUrl !== undefined) {
        URL.revokeObjectURL(resource.previewObjectUrl);
      }
    }

    const audioContext = lifecycle.audioContext;
    lifecycle.audioContext = null;
    if (audioContext !== null) {
      void audioContext.close().catch((error: unknown) => {
        this.handlePresentationFailure(error);
      });
    }

    if (lifecycle.canvas !== null) {
      lifecycle.canvas.width = 0;
      lifecycle.canvas.height = 0;
    }
    if (lifecycle.layerCanvas !== null) {
      lifecycle.layerCanvas.width = 0;
      lifecycle.layerCanvas.height = 0;
    }

    lifecycle.layerCanvas = null;
    lifecycle.layerCanvasContext = null;
    lifecycle.sourcesById.clear();
    lifecycle.metadataBySourceId.clear();
    this.lifecycles.delete(projectId);
  }

  onAnimationFrame(timestamp: DOMHighResTimeStamp): void {
    const projectId = this.compositionState.getActiveProjectId();
    if (projectId === null) {
      return;
    }

    const lifecycle = this.lifecycles.get(projectId);
    if (
      lifecycle === undefined ||
      !lifecycle.initialized ||
      lifecycle.pendingAnimationFrame !== null
    ) {
      return;
    }

    this.advancePlayback(projectId, timestamp);
    this.scheduleNextFrame(projectId);
  }

  getCompositionVersion(projectId: string): number {
    const projection = this.compositionState.getProjectProjection(projectId);
    const cursor = this.uiState.getCursor(projectId);
    const view = this.uiState.getView(projectId);
    if (
      this.compositionState.getActiveProjectId() !== projectId ||
      projection === null ||
      projection.projectId !== projectId ||
      cursor === null ||
      cursor.projectId !== projectId ||
      view === null ||
      view.projectId !== projectId
    ) {
      throw new TypeError(
        "A composition version requires the complete active project context.",
      );
    }

    return this.versionForProjection(projection);
  }

  resolveCaptionFontFamily(fontFamilyId: string): string | null {
    return resolveCaptionFontFamily(fontFamilyId);
  }

  async sampleCurrentComposition(
    projectId: string,
    playheadFrame: number,
  ): Promise<void> {
    try {
      const { cursor } = this.requireCurrentProjectContext(projectId);
      if (cursor.playheadFrame !== playheadFrame) {
        throw new RangeError(
          "A current-composition sample requires the shared project playhead.",
        );
      }

      await this.sampleAt(
        projectId,
        playheadFrame,
        this.getCompositionVersion(projectId),
        false,
        true,
      );
    } catch (error: unknown) {
      this.handlePresentationFailure(error);
    }
  }

  resolveSample(
    projectId: string,
    playheadFrame: number,
    compositionVersion: number,
  ): CompositionPreviewSample {
    return this.resolveSampleForFrame(projectId, playheadFrame, compositionVersion, false);
  }

  private resolveSampleForFrame(
    projectId: string,
    playheadFrame: number,
    compositionVersion: number,
    buffered: boolean,
  ): CompositionPreviewSample {
    const { lifecycle, projection, cursor } =
      this.requireCurrentProjectContext(projectId);

    if (
      !Number.isSafeInteger(playheadFrame) ||
      playheadFrame < 0 ||
      (!buffered && cursor.playheadFrame !== playheadFrame) ||
      !Number.isSafeInteger(compositionVersion) ||
      compositionVersion < 0 ||
      compositionVersion !== this.versionForProjection(projection)
    ) {
      throw new RangeError(
        "A preview sample requires the current project-frame playhead and composition version.",
      );
    }

    const composition = projection.workingComposition;
    const trackById = new Map(
      composition.tracks.map((track) => [track.trackId, track] as const),
    );
    const visibleVisualTrackIds = new Set(
      composition.tracks
        .filter((track) => track.kind === "visual" && track.visible)
        .map((track) => track.trackId),
    );

    const activeTransitions = composition.transitions.filter((transition) => {
      const window = this.transitionWindow(transition, composition);
      return (
        playheadFrame >= window.startFrame &&
        playheadFrame < window.endFrame
      );
    });

    const participatingClipIds = new Set<string>();
    for (const transition of activeTransitions) {
      participatingClipIds.add(transition.outgoingClipId);
      participatingClipIds.add(transition.incomingClipId);
    }

    const visualInputs: CompositionPreviewSample["visualInputs"] = [];
    for (const clip of composition.clips) {
      if (
        !isVisualClip(clip) ||
        !visibleVisualTrackIds.has(clip.trackId) ||
        (playheadFrame < clip.interval.startFrame ||
          playheadFrame >= clipEndFrame(clip)) ||
        participatingClipIds.has(clip.clipId)
      ) {
        continue;
      }

      const track = trackById.get(clip.trackId);
      if (track === undefined || track.kind !== "visual") {
        throw new TypeError(
          `Visual clip ${clip.clipId} is not associated with a visual track.`,
        );
      }

      visualInputs.push({
        clip,
        ...(clip.kind === "video"
          ? {
              sourceTimeSeconds: this.resolveSourceTime(
                clip,
                playheadFrame,
                composition.frameRate,
                this.requireSourceMetadata(lifecycle, clip.sourceId),
              ),
            }
          : {}),
      });
    }

    for (const transition of activeTransitions) {
      const resolved = this.resolveTransitionSample(
        transition,
        composition,
        playheadFrame,
        lifecycle.metadataBySourceId,
      );
      const outgoing = composition.clips.find(
        (clip) => clip.clipId === resolved.outgoingClipId,
      );
      const incoming = composition.clips.find(
        (clip) => clip.clipId === resolved.incomingClipId,
      );

      if (
        outgoing === undefined ||
        incoming === undefined ||
        !isVisualClip(outgoing) ||
        !isVisualClip(incoming)
      ) {
        throw new TypeError("A transition must reference visual clips.");
      }

      if (
        !visibleVisualTrackIds.has(outgoing.trackId) ||
        !visibleVisualTrackIds.has(incoming.trackId)
      ) {
        continue;
      }

      visualInputs.push({
        clip: outgoing,
        ...(resolved.outgoingSourceTimeSeconds === undefined
          ? {}
          : { sourceTimeSeconds: resolved.outgoingSourceTimeSeconds }),
      });
      visualInputs.push({
        clip: incoming,
        ...(resolved.incomingSourceTimeSeconds === undefined
          ? {}
          : { sourceTimeSeconds: resolved.incomingSourceTimeSeconds }),
      });
    }

    const audioPlan = buffered
      ? this.audioMixController.resolveBufferedMix(projectId, projection.workingComposition, playheadFrame, compositionVersion)
      : this.audioMixController.resolveMix(projectId, projection.workingComposition, playheadFrame, compositionVersion);

    const sample: CompositionPreviewSample = {
      projectId,
      playheadFrame,
      compositionVersion,
      composition,
      visualInputs,
      audioInputs: audioPlan.contributions.map((contribution) => ({
        clipId: contribution.clipId,
        sourceId: contribution.sourceId,
        sourceTimeSeconds: contribution.sourceTimeSeconds,
        embedded: contribution.embedded,
      })),
      activeTransitions,
    };

    this.sampleReferences.set(sample, {
      lifecycle,
      projection,
      generation: lifecycle.generation,
      draft: false,
    });
    this.mixPlans.set(sample, audioPlan);
    return sample;
  }

  resolveSourceTime(
    clip: TimelineClipEntity,
    playheadFrame: number,
    frameRate: ProjectFrameRate,
    metadata: SourceMediaMetadata,
  ): number {
    if (!isTimeBasedClip(clip)) {
      throw new TypeError(
        "Source-time resolution is supported only for video and audio clips.",
      );
    }

    if (
      !Number.isSafeInteger(playheadFrame) ||
      playheadFrame < 0 ||
      !Number.isFinite(clip.sourceStartSeconds) ||
      clip.sourceStartSeconds < 0 ||
      !Number.isFinite(clip.playbackSpeed) ||
      clip.playbackSpeed <= 0
    ) {
      throw new RangeError("The clip source-time mapping is invalid.");
    }

    if (
      (clip.kind === "video" && metadata.kind !== "video") ||
      (clip.kind === "audio" && metadata.kind !== "audio")
    ) {
      throw new TypeError(
        "The clip kind does not match its decoded source metadata.",
      );
    }

    const elapsedProjectSeconds =
      (playheadFrame - clip.interval.startFrame) / Number(frameRate);
    const sourceTimeSeconds =
      clip.sourceStartSeconds + elapsedProjectSeconds * clip.playbackSpeed;
    const sourceDurationSeconds =
      metadata.kind === "image" ? Number.NaN : metadata.durationSeconds;

    if (
      elapsedProjectSeconds < 0 ||
      sourceTimeSeconds < 0 ||
      sourceTimeSeconds >= sourceDurationSeconds
    ) {
      throw new RangeError(
        "The requested project frame is outside the decoded source duration.",
      );
    }

    return sourceTimeSeconds;
  }

  resolveTransitionSample(
    transition: TimelineTransitionEntity,
    composition: ProjectCompositionConsistencyAggregate,
    playheadFrame: number,
    metadataBySourceId: ReadonlyMap<string, SourceMediaMetadata>,
  ): {
    transitionId: string;
    outgoingClipId: string;
    incomingClipId: string;
    outgoingSourceTimeSeconds?: number;
    incomingSourceTimeSeconds?: number;
    outgoingUsesBoundaryFrame: boolean;
    incomingUsesBoundaryFrame: boolean;
  } {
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
      outgoing.trackId !== transitionTrackId(composition, transition) ||
      clipEndFrame(outgoing) !== incoming.interval.startFrame ||
      !Number.isSafeInteger(transition.durationFrames) ||
      transition.durationFrames < 1
    ) {
      throw new TypeError(
        `Transition ${transition.transitionId} does not join adjoining visual clips.`,
      );
    }

    const window = this.transitionWindow(transition, composition);
    if (
      window.startFrame < outgoing.interval.startFrame ||
      window.endFrame > clipEndFrame(incoming)
    ) {
      throw new RangeError(
        `Transition ${transition.transitionId} does not fit its adjoining clips.`,
      );
    }

    const outgoingBoundaryFrame =
      playheadFrame < outgoing.interval.startFrame
        ? outgoing.interval.startFrame
        : playheadFrame >= clipEndFrame(outgoing)
          ? clipEndFrame(outgoing) - 1
          : playheadFrame;
    const incomingBoundaryFrame =
      playheadFrame < incoming.interval.startFrame
        ? incoming.interval.startFrame
        : playheadFrame >= clipEndFrame(incoming)
          ? clipEndFrame(incoming) - 1
          : playheadFrame;
    const outgoingUsesBoundaryFrame =
      outgoingBoundaryFrame !== playheadFrame;
    const incomingUsesBoundaryFrame =
      incomingBoundaryFrame !== playheadFrame;

    return {
      transitionId: transition.transitionId,
      outgoingClipId: outgoing.clipId,
      incomingClipId: incoming.clipId,
      ...(outgoing.kind === "video"
        ? {
            outgoingSourceTimeSeconds: this.resolveSourceTime(
              outgoing,
              outgoingBoundaryFrame,
              composition.frameRate,
              this.requireMetadataFromMap(
                metadataBySourceId,
                outgoing.sourceId,
              ),
            ),
          }
        : {}),
      ...(incoming.kind === "video"
        ? {
            incomingSourceTimeSeconds: this.resolveSourceTime(
              incoming,
              incomingBoundaryFrame,
              composition.frameRate,
              this.requireMetadataFromMap(
                metadataBySourceId,
                incoming.sourceId,
              ),
            ),
          }
        : {}),
      outgoingUsesBoundaryFrame,
      incomingUsesBoundaryFrame,
    };
  }

  async processSample(
    sample: ReturnType<CompositionPreviewController["resolveSample"]>,
    useWorker = false,
  ): Promise<{
    projectId: string;
    playheadFrame: number;
    compositionVersion: number;
    pixels: ImageData;
    audio: AudioBuffer;
  }> {
    const reference = this.sampleReferences.get(sample);
    if (reference === undefined || reference.draft) {
      throw new TypeError(
        "Only a sample resolved by this controller can be processed.",
      );
    }

    const processed = await this.processResolvedSampleInternal(sample, reference, useWorker);
    return processed as ProcessedCompositionSample & { audio: AudioBuffer };
  }

  async decodeSourceFrame(
    source: CanvasImageSource,
    sourceTimeSeconds: number,
    isCurrent: () => boolean = () => true,
    continuous?: { lifecycle: ProjectPreviewLifecycle; clipId: string; sourceId: string; speed: number; waitForFrame: boolean; frameRate: number },
  ): Promise<ImageBitmap> {
    if (!Number.isFinite(sourceTimeSeconds) || sourceTimeSeconds < 0) {
      throw new RangeError("Source frame time must be non-negative.");
    }

    if (source instanceof HTMLVideoElement) {
      const previous = this.videoDecodingQueues.get(source) ?? Promise.resolve();
      const decoding = previous.then(async () => {
        if (!isCurrent()) {
          throw new SupersededPreviewSample();
        }
        if (continuous !== undefined && !continuous.lifecycle.continuousPlaybackUnavailable.has(continuous.sourceId)) {
          const lifecycle = continuous.lifecycle;
          let active = lifecycle.continuousVideo;
          if (active?.video !== source || active.clipId !== continuous.clipId) {
            this.stopContinuousVideo(lifecycle);
            active = { video: source, clipId: continuous.clipId, sourceId: continuous.sourceId };
            lifecycle.continuousVideo = active;
            await this.seekVideo(source, sourceTimeSeconds);
            if (!isCurrent() || lifecycle.continuousVideo !== active) throw new SupersededPreviewSample();
            try {
              source.playbackRate = continuous.speed;
              await source.play();
            } catch {
              lifecycle.continuousPlaybackUnavailable.add(continuous.sourceId);
              this.stopContinuousVideo(lifecycle);
            }
          } else if (source.paused || source.ended || Math.abs(source.currentTime - sourceTimeSeconds) > 0.15) {
            source.pause();
            await this.seekVideo(source, sourceTimeSeconds);
            if (!isCurrent() || lifecycle.continuousVideo !== active) throw new SupersededPreviewSample();
            try {
              source.playbackRate = continuous.speed;
              await source.play();
            } catch {
              lifecycle.continuousPlaybackUnavailable.add(continuous.sourceId);
              this.stopContinuousVideo(lifecycle);
            }
          } else if (source.playbackRate !== continuous.speed) {
            try { source.playbackRate = continuous.speed; }
            catch {
              lifecycle.continuousPlaybackUnavailable.add(continuous.sourceId);
              this.stopContinuousVideo(lifecycle);
              await this.seekVideo(source, sourceTimeSeconds);
            }
          }
          if (!isCurrent() || (lifecycle.continuousVideo !== active && !lifecycle.continuousPlaybackUnavailable.has(continuous.sourceId))) {
            if (lifecycle.continuousVideo === active) this.stopContinuousVideo(lifecycle);
            else if (lifecycle.continuousVideo === null) source.pause();
            throw new SupersededPreviewSample();
          }
          if (continuous.waitForFrame && lifecycle.continuousVideo === active && !source.paused) {
            const tolerance = continuous.speed / continuous.frameRate / 2;
            const deadline = performance.now() + 1500;
            while (source.currentTime + tolerance < sourceTimeSeconds && !source.paused && !source.ended &&
              isCurrent() && lifecycle.continuousVideo === active && performance.now() < deadline) {
              await new Promise<void>((resolve) => setTimeout(resolve, 8));
            }
            if (!isCurrent() || lifecycle.continuousVideo !== active) throw new SupersededPreviewSample();
            if (source.currentTime + tolerance < sourceTimeSeconds) {
              source.pause();
              await this.seekVideo(source, sourceTimeSeconds);
              if (!isCurrent() || lifecycle.continuousVideo !== active) throw new SupersededPreviewSample();
              try { await source.play(); }
              catch { lifecycle.continuousPlaybackUnavailable.add(continuous.sourceId); this.stopContinuousVideo(lifecycle); }
            }
          }
        } else {
          await this.seekVideo(source, sourceTimeSeconds);
        }
        if (!isCurrent()) {
          throw new SupersededPreviewSample();
        }
        return createImageBitmap(source);
      });
      this.videoDecodingQueues.set(
        source,
        decoding.then(() => {}, () => {}),
      );
      return decoding;
    }

    return createImageBitmap(source);
  }

  renderVisualLayers(
    sample: ReturnType<CompositionPreviewController["resolveSample"]>,
  ): ImageData {
    const reference = this.sampleReferences.get(sample);
    if (reference === undefined) {
      throw new TypeError(
        "Visual layers can be rendered only from a resolved preview sample.",
      );
    }

    const decodedFrames = new Map<string, DecodedVisualSource>();
    const transitionSamples = this.transitionSamplesFor(
      sample,
      reference.lifecycle,
    );

    for (const input of sample.visualInputs) {
      const clip = input.clip;
      if (clip.kind === "caption") {
        continue;
      }

      const resource = this.requireSourceResource(
        reference.lifecycle,
        clip.sourceId,
      );
      if (clip.kind === "image") {
        if (resource.image === undefined) {
          throw new Error("The authorized image source is not decoded.");
        }
        decodedFrames.set(clip.clipId, resource.image);
      } else {
        if (resource.video === undefined) {
          throw new Error("The authorized video source is not prepared.");
        }
        decodedFrames.set(clip.clipId, resource.video);
      }
    }

    for (const transitionSample of transitionSamples.values()) {
      for (const clipId of [
        transitionSample.outgoingClipId,
        transitionSample.incomingClipId,
      ]) {
        if (decodedFrames.has(clipId)) {
          continue;
        }

        const clip = sample.composition.clips.find(
          (candidate) => candidate.clipId === clipId,
        );
        if (clip === undefined || !isVisualClip(clip) || clip.kind === "caption") {
          continue;
        }

        const resource = this.requireSourceResource(
          reference.lifecycle,
          clip.sourceId,
        );
        const source =
          clip.kind === "image" ? resource.image : resource.video;

        if (source === undefined) {
          throw new Error("The authorized transition source is unavailable.");
        }
        decodedFrames.set(clipId, source);
      }
    }

    return this.renderVisualLayersWithFrames(
      sample,
      reference.lifecycle,
      decodedFrames,
      transitionSamples,
    );
  }

  applyEffectStack(clip: TimelineClipEntity, pixels: ImageData, effects: VisualEffectStackEntryEntity[]): ImageData {
    return this.frameRenderer.applyEffectStack(clip, pixels, effects);
  }

  renderTransition(transition: TimelineTransitionEntity, outgoing: ImageData, incoming: ImageData, progress: number): ImageData {
    return this.frameRenderer.renderTransition(transition, outgoing, incoming, progress);
  }

  presentSample(
    sample: ProcessedCompositionSample,
    presentAudio = true,
  ): void {
    const reference = this.processedSampleReferences.get(sample);
    if (reference === undefined) {
      throw new TypeError(
        "Only a processed preview sample can be presented.",
      );
    }

    if (
      !this.isCurrentSample(
        reference.lifecycle,
        reference.projection,
        sample.projectId,
        sample.playheadFrame,
        sample.compositionVersion,
      ) ||
      reference.lifecycle.latestVisualSerial !== reference.visualSerial
    ) {
      return;
    }

    try {
      this.canvasPreview.presentCompositionPixels(sample.pixels);
    } catch (error: unknown) {
      this.handlePresentationFailure(error);
      throw error;
    }

    if (
      presentAudio &&
      sample.audio !== null &&
      reference.lifecycle.latestAudioSerial === reference.audioSerial
    ) {
      this.presentAudioBuffer(reference.lifecycle, sample.audio);
    }
  }

  async refreshAudioSample(
    projectId: string,
    playheadFrame: number,
    compositionVersion: number,
  ): Promise<void> {
    // 
    // Accepted audio changes resolve through AudioMixController and are output for the same project, playhead, and working projection.
    const { lifecycle, projection, cursor } =
      this.requireCurrentProjectContext(projectId);

    if (
      cursor.playheadFrame !== playheadFrame ||
      !Number.isSafeInteger(compositionVersion) ||
      compositionVersion < 0 ||
      compositionVersion !== this.versionForProjection(projection)
    ) {
      throw new RangeError(
        "Audio preview refresh requires the current project playhead and composition version.",
      );
    }

    const audioSerial = lifecycle.latestAudioSerial + 1;
    lifecycle.latestAudioSerial = audioSerial;

    const plan = this.audioMixController.resolveMix(
      projectId,
      projection.workingComposition,
      playheadFrame,
      compositionVersion,
    );
    const audio = this.mixAudio(
      lifecycle,
      projection.workingComposition,
      plan,
    );

    if (
      lifecycle.latestAudioSerial !== audioSerial ||
      !this.isCurrentSample(
        lifecycle,
        projection,
        projectId,
        playheadFrame,
        compositionVersion,
      )
    ) {
      return;
    }

    this.presentAudioBuffer(lifecycle, audio);
  }

  async refreshSample(
    projectId: string,
    playheadFrame: number,
    compositionVersion: number,
  ): Promise<void> {
    // 
    await this.sampleAt(projectId, playheadFrame, compositionVersion);
  }

  startPlayback(projectId: string): void {
    // 
    const { lifecycle, projection, cursor, view } =
      this.requireCurrentProjectContext(projectId);

    if (view.transport === "playing") {
      return;
    }

    if (typeof Worker !== "undefined" && !lifecycle.videoDecoder?.available) {
      lifecycle.videoDecoder?.close();
      lifecycle.videoDecoder = new PreviewVideoDecoderClient();
    }
    lifecycle.videoDecoder?.beginPlayback();

    if (!this.uiState.setTransport(projectId, "playing")) {
      throw new Error("The active project transport could not be started.");
    }

    const audioContext = lifecycle.audioContext;
    if (audioContext !== null) {
      void audioContext.resume().catch((error: unknown) => {
        this.handlePresentationFailure(error);
        this.pause(projectId);
      });
    }

    this.resetPlaybackBuffer(lifecycle, projection, cursor.playheadFrame);
    this.scheduleNextFrame(projectId);
  }

  seekToFrame(projectId: string, playheadFrame: number): void {
    if (!Number.isSafeInteger(playheadFrame) || playheadFrame < 0) {
      throw new RangeError("Preview seek position must be a non-negative frame.");
    }

    const projection = this.compositionState.getProjectProjection(projectId);
    const cursor = this.uiState.getCursor(projectId);
    const view = this.uiState.getView(projectId);
    if (
      this.compositionState.getActiveProjectId() !== projectId ||
      projection === null ||
      projection.projectId !== projectId ||
      cursor === null ||
      cursor.projectId !== projectId ||
      view === null ||
      view.projectId !== projectId
    ) {
      return;
    }

    const extent = compositionExtent(projection.workingComposition);
    const minimumFrame = extent.startFrame;
    const maximumFrame = Math.max(minimumFrame, extent.endFrame - 1);
    const resolvedFrame = Math.min(
      maximumFrame,
      Math.max(minimumFrame, playheadFrame),
    );
    const lifecycle = this.lifecycles.get(projectId);
    const wasPlaying = view.transport === "playing";
    if (wasPlaying) this.pause(projectId);
    if (lifecycle !== undefined) this.stopContinuousVideo(lifecycle);

    if (!this.uiState.setPlayhead(projectId, resolvedFrame)) {
      return;
    }

    if (wasPlaying && lifecycle?.initialized === true && cursor.playheadFrame === resolvedFrame) {
      void this.sampleAt(projectId, resolvedFrame, this.versionForProjection(projection))
        .catch((error: unknown) => this.handlePresentationFailure(error));
    }
  }

  private stopBufferedAudio(buffer: PlaybackBuffer): void {
    for (const source of buffer.audioSources) {
      try { source.stop(); } catch { /* The source has already ended. */ }
      source.disconnect();
    }
    buffer.audioSources.clear();
  }

  private resetPlaybackBuffer(
    lifecycle: ProjectPreviewLifecycle,
    projection: EditorWorkingProjectCompositionProjection,
    startFrame: number,
  ): void {
    const old = lifecycle.playbackBuffer;
    lifecycle.playbackBuffer = null;
    if (old !== null) {
      this.stopBufferedAudio(old);
      old.frames.clear();
      lifecycle.videoDecoder?.cancelPending();
    }
    this.stopContinuousVideo(lifecycle);
    this.stopAudio(lifecycle);
    const extent = compositionExtent(projection.workingComposition);
    const lastFrame = Math.max(extent.startFrame, extent.endFrame - 1);
    const buffer: PlaybackBuffer = {
      projection, frames: new Map(), audioSources: new Set(), nextFrame: startFrame, nextPreviewIndex: 0,
      lastFrame, presentedFrame: startFrame - 1, anchorFrame: startFrame,
      anchorTime: null, audioAnchorTime: null, nextAudioFrame: startFrame,
      producing: false, buffering: true,
      diagnostics: previewDiagnosticsEnabled() ? {
        preparationStarted: performance.now(), startupMs: 0, intervalStarted: 0,
        decoded: 0, decodeMs: 0, rendered: 0, renderMs: 0, displayed: 0, audioCalls: 0, audioMs: 0,
      } : null,
    };
    lifecycle.playbackBuffer = buffer;
    this.notifyBuffering();
    this.producePlaybackFrames(lifecycle, buffer);
  }

  private isCurrentPlaybackBuffer(lifecycle: ProjectPreviewLifecycle, buffer: PlaybackBuffer): boolean {
    return this.lifecycles.get(lifecycle.projectId) === lifecycle && lifecycle.initialized &&
      lifecycle.playbackBuffer === buffer &&
      this.compositionState.getActiveProjectId() === lifecycle.projectId &&
      this.compositionState.getProjectProjection(lifecycle.projectId) === buffer.projection &&
      this.uiState.getView(lifecycle.projectId)?.transport === "playing";
  }

  private scheduleBufferedAudio(lifecycle: ProjectPreviewLifecycle, buffer: PlaybackBuffer): void {
    const audioContext = lifecycle.audioContext;
    if (audioContext === null || buffer.audioAnchorTime === null) return;
    const started = buffer.diagnostics === null ? 0 : performance.now();
    const composition = buffer.projection.workingComposition;
    const fps = Number(composition.frameRate);
    const version = this.versionForProjection(buffer.projection);
    const earliestFrame = buffer.anchorFrame + Math.max(0, Math.floor((audioContext.currentTime - buffer.audioAnchorTime) * fps));
    buffer.nextAudioFrame = Math.max(buffer.nextAudioFrame, earliestFrame);
    while (buffer.nextAudioFrame <= buffer.lastFrame) {
      const frameNumber = buffer.nextAudioFrame;
      const scheduledTime = buffer.audioAnchorTime + (frameNumber - buffer.anchorFrame) / fps;
      if (scheduledTime > audioContext.currentTime + AUDIO_LOOKAHEAD_SECONDS) break;
      buffer.nextAudioFrame += 1;
      const source = audioContext.createBufferSource();
      const plan = this.audioMixController.resolveBufferedMix(lifecycle.projectId, composition, frameNumber, version);
      source.buffer = this.mixAudio(lifecycle, composition, plan);
      source.connect(audioContext.destination);
      buffer.audioSources.add(source);
      source.onended = () => { buffer.audioSources.delete(source); source.disconnect(); };
      const offset = Math.max(0, audioContext.currentTime - scheduledTime);
      if (offset < 1 / fps) source.start(Math.max(audioContext.currentTime, scheduledTime), offset, 1 / fps - offset);
      else { buffer.audioSources.delete(source); source.disconnect(); }
    }
    if (buffer.diagnostics !== null) {
      buffer.diagnostics.audioCalls += 1;
      buffer.diagnostics.audioMs += performance.now() - started;
    }
  }

  private reportPlaybackDiagnostics(lifecycle: ProjectPreviewLifecycle, buffer: PlaybackBuffer, final = false): void {
    const stats = buffer.diagnostics;
    if (stats === null || stats.intervalStarted === 0) return;
    const now = performance.now();
    const elapsed = (now - stats.intervalStarted) / 1000;
    if (elapsed < (final ? 0.2 : 5)) return;
    console.info("[Preview diagnostics] " + JSON.stringify({
      seconds: Number(elapsed.toFixed(2)), startupMs: Math.round(stats.startupMs),
      displayedFps: Number((stats.displayed / elapsed).toFixed(2)),
      decodedFrames: stats.decoded,
      decodeAvgMs: stats.decoded === 0 ? null : Math.round(stats.decodeMs / stats.decoded),
      renderedFrames: stats.rendered,
      compositionAvgMs: stats.rendered === 0 ? null : Math.round(stats.renderMs / stats.rendered),
      audioSchedulingAvgMs: stats.audioCalls === 0 ? null : Number((stats.audioMs / stats.audioCalls).toFixed(2)),
      queuedFrames: buffer.frames.size,
      compositionWorker: lifecycle.renderWorker !== null,
      final,
    }));
    stats.intervalStarted = now;
    stats.decoded = 0; stats.decodeMs = 0; stats.rendered = 0; stats.renderMs = 0;
    stats.displayed = 0; stats.audioCalls = 0; stats.audioMs = 0;
  }

  private beginBufferedPlayback(lifecycle: ProjectPreviewLifecycle, buffer: PlaybackBuffer): void {
    if (buffer.diagnostics !== null) {
      buffer.diagnostics.startupMs = performance.now() - buffer.diagnostics.preparationStarted;
      buffer.diagnostics.intervalStarted = performance.now();
    }
    buffer.anchorTime = performance.now() + 40;
    buffer.audioAnchorTime = lifecycle.audioContext === null ? null : lifecycle.audioContext.currentTime + 0.04;
    buffer.nextAudioFrame = buffer.anchorFrame;
    buffer.buffering = false;
    this.notifyBuffering();
    this.scheduleBufferedAudio(lifecycle, buffer);
  }

  private producePlaybackFrames(lifecycle: ProjectPreviewLifecycle, buffer: PlaybackBuffer): void {
    if (buffer.producing || !this.isCurrentPlaybackBuffer(lifecycle, buffer) ||
      buffer.frames.size >= MAX_BUFFER_FRAMES || buffer.nextFrame > buffer.lastFrame) return;
    buffer.producing = true;
    void (async () => {
      const sourceIds = [...new Set(buffer.projection.workingComposition.clips.flatMap((clip) => "sourceId" in clip ? [clip.sourceId] : []))];
      await this.prepareMediaElements(lifecycle.projectId, sourceIds);
      if (!this.isCurrentPlaybackBuffer(lifecycle, buffer)) return;
      const fps = Number(buffer.projection.workingComposition.frameRate);
      const previewFps = Math.min(PREVIEW_FRAME_RATE, fps);
      const initialFrames = Math.min(
        INITIAL_PREVIEW_FRAMES,
        Math.ceil((buffer.lastFrame - buffer.anchorFrame + 1) * previewFps / fps),
      );
      let skippedFrames = 0;
      let timedOutFrames = 0;
      while (this.isCurrentPlaybackBuffer(lifecycle, buffer) && buffer.frames.size < MAX_BUFFER_FRAMES && buffer.nextFrame <= buffer.lastFrame) {
        if (buffer.anchorTime !== null) {
          const elapsed = Math.max(0, (performance.now() - buffer.anchorTime) / 1000 - PREVIEW_LAG_SECONDS);
          buffer.nextPreviewIndex = Math.max(buffer.nextPreviewIndex, Math.floor(elapsed * previewFps));
          buffer.nextFrame = buffer.anchorFrame + Math.floor(buffer.nextPreviewIndex * fps / previewFps);
          if (buffer.nextFrame > buffer.lastFrame) break;
        }
        const frame = buffer.nextFrame;
        const version = this.versionForProjection(buffer.projection);
        const sample = this.resolveSampleForFrame(lifecycle.projectId, frame, version, true);
        const isCurrent = () => this.isCurrentPlaybackBuffer(lifecycle, buffer);
        const decodeStarted = buffer.diagnostics === null ? 0 : performance.now();
        let decoded: Map<string, DecodedVisualSource>;
        try {
          decoded = await this.decodeSampleFrames(sample, lifecycle, isCurrent, true, true);
        } catch (error) {
          if (!isCurrent() || error instanceof SupersededPreviewSample) return;
          if (!(error instanceof PreviewFrameDecodeError)) throw error;
          skippedFrames += 1;
          if (error.timedOut) timedOutFrames += 1;
          if (skippedFrames > Math.ceil(previewFps * 2) || timedOutFrames > 2) {
            throw new PlaybackVideoDecodingError("Too many video frames could not be decoded.", { cause: error });
          }
          buffer.nextPreviewIndex += 1;
          buffer.nextFrame = buffer.anchorFrame + Math.floor(buffer.nextPreviewIndex * fps / previewFps);
          if (buffer.buffering && buffer.nextFrame > buffer.lastFrame) this.beginBufferedPlayback(lifecycle, buffer);
          continue;
        }
        skippedFrames = 0;
        timedOutFrames = 0;
        if (buffer.diagnostics !== null && !buffer.buffering) {
          buffer.diagnostics.decoded += 1;
          buffer.diagnostics.decodeMs += performance.now() - decodeStarted;
        }
        let pixels: ImageData;
        try {
          if (!isCurrent()) return;
          const renderStarted = buffer.diagnostics === null ? 0 : performance.now();
          pixels = await this.renderDecodedFrame(sample, lifecycle, decoded, isCurrent, true);
          if (buffer.diagnostics !== null && !buffer.buffering) {
            buffer.diagnostics.rendered += 1;
            buffer.diagnostics.renderMs += performance.now() - renderStarted;
          }
        } finally {
          closeTransientFrames(decoded);
        }
        if (!isCurrent()) return;
        buffer.frames.set(frame, pixels);
        buffer.nextPreviewIndex += 1;
        buffer.nextFrame = buffer.anchorFrame + Math.floor(buffer.nextPreviewIndex * fps / previewFps);
        if (buffer.buffering && (buffer.frames.size >= initialFrames || buffer.nextFrame > buffer.lastFrame)) {
          this.beginBufferedPlayback(lifecycle, buffer);
        }
      }
      if (this.isCurrentPlaybackBuffer(lifecycle, buffer) && buffer.frames.size >= MAX_BUFFER_FRAMES) {
        this.stopContinuousVideo(lifecycle);
      }
    })().catch((error: unknown) => {
      if (!this.isCurrentPlaybackBuffer(lifecycle, buffer) || error instanceof SupersededPreviewSample) return;
      this.handlePresentationFailure(error);
      this.pause(lifecycle.projectId);
    }).finally(() => {
      buffer.producing = false;
    });
  }

  advancePlayback(projectId: string, timestamp: DOMHighResTimeStamp): void {
    const { lifecycle, projection, cursor, view } = this.requireCurrentProjectContext(projectId);
    if (view.transport !== "playing") return;
    if (!Number.isFinite(timestamp)) throw new TypeError("Animation-frame timestamp must be finite.");
    let buffer = lifecycle.playbackBuffer;
    if (buffer === null || buffer.projection !== projection ||
      (buffer.presentedFrame >= buffer.anchorFrame && cursor.playheadFrame !== buffer.presentedFrame)) {
      this.resetPlaybackBuffer(lifecycle, projection, cursor.playheadFrame);
      buffer = lifecycle.playbackBuffer!;
    }
    if (buffer.buffering || buffer.anchorTime === null || timestamp < buffer.anchorTime) return;
    this.scheduleBufferedAudio(lifecycle, buffer);
    this.reportPlaybackDiagnostics(lifecycle, buffer);
    const fps = Number(projection.workingComposition.frameRate);
    const target = Math.min(buffer.lastFrame, buffer.anchorFrame + Math.floor((timestamp - buffer.anchorTime) * fps / 1000));
    if (target <= buffer.presentedFrame) {
      if (buffer.presentedFrame === buffer.lastFrame && timestamp >= buffer.anchorTime + (buffer.lastFrame - buffer.anchorFrame + 1) * 1000 / fps) this.pause(projectId);
      return;
    }
    let latestFrame = -1;
    let pixels: ImageData | undefined;
    const visualTarget = target === buffer.lastFrame
      ? target
      : Math.max(buffer.anchorFrame, target - Math.round(PREVIEW_LAG_SECONDS * fps));
    for (const [frame, candidate] of buffer.frames) {
      if (frame <= visualTarget) {
        if (frame > latestFrame) { latestFrame = frame; pixels = candidate; }
        buffer.frames.delete(frame);
      }
    }
    buffer.presentedFrame = target;
    this.uiState.setPlayhead(projectId, target);
    if (pixels !== undefined) {
      this.canvasPreview.presentCompositionPixels(pixels);
      if (buffer.diagnostics !== null) buffer.diagnostics.displayed += 1;
    }
    if (target < buffer.lastFrame) this.producePlaybackFrames(lifecycle, buffer);
  }

  scheduleNextFrame(projectId: string): void {
    // 
    const lifecycle = this.lifecycles.get(projectId);
    const view = this.uiState.getView(projectId);

    if (
      lifecycle === undefined ||
      !lifecycle.initialized ||
      view === null ||
      view.transport !== "playing" ||
      lifecycle.pendingAnimationFrame !== null
    ) {
      return;
    }

    lifecycle.pendingAnimationFrame = requestAnimationFrame((timestamp) => {
      lifecycle.pendingAnimationFrame = null;
      if (this.lifecycles.get(projectId) !== lifecycle) {
        return;
      }

      try {
        this.advancePlayback(projectId, timestamp);
        this.scheduleNextFrame(projectId);
      } catch (error: unknown) {
        this.handlePresentationFailure(error);
        this.pause(projectId);
      }
    });
  }

  scheduleNext(): void {
    const projectId = this.compositionState.getActiveProjectId();
    if (projectId !== null) {
      this.scheduleNextFrame(projectId);
    }
  }

  pause(projectId: string): void {
    // 
    const lifecycle = this.lifecycles.get(projectId);
    if (lifecycle !== undefined && lifecycle.pendingAnimationFrame !== null) {
      cancelAnimationFrame(lifecycle.pendingAnimationFrame);
      lifecycle.pendingAnimationFrame = null;
    }

    if (lifecycle !== undefined) {
      if (lifecycle.playbackBuffer !== null) {
        const buffer = lifecycle.playbackBuffer;
        this.reportPlaybackDiagnostics(lifecycle, buffer, true);
        lifecycle.playbackBuffer = null;
        this.stopBufferedAudio(buffer);
        buffer.frames.clear();
        lifecycle.videoDecoder?.cancelPending();
        this.notifyBuffering();
      }
      this.stopContinuousVideo(lifecycle);
      lifecycle.latestAudioSerial += 1;
      this.stopAudio(lifecycle);
    }

    this.uiState.setTransport(projectId, "paused");
  }

  async sampleAt(
    projectId: string,
    playheadFrame: number,
    compositionVersion: number,
    useWorker = false,
    visualOnly = false,
  ): Promise<void> {
    const { lifecycle, projection } =
      this.requireCurrentProjectContext(projectId);
    if (lifecycle.playbackBuffer !== null && this.uiState.getView(projectId)?.transport === "playing") return;
    if (visualOnly) {
      return this.queueVisualSample(lifecycle, projection, projectId, playheadFrame, compositionVersion, useWorker);
    }
    return this.sampleAtInternal(lifecycle, projection, projectId, playheadFrame, compositionVersion, useWorker, false);
  }

  private queueVisualSample(
    lifecycle: ProjectPreviewLifecycle,
    projection: EditorWorkingProjectCompositionProjection,
    projectId: string,
    playheadFrame: number,
    compositionVersion: number,
    useWorker: boolean,
  ): Promise<void> {
    let queue = this.visualSampleQueues.get(lifecycle);
    if (queue === undefined) {
      queue = { current: null, pending: null };
      this.visualSampleQueues.set(lifecycle, queue);
    }
    for (const request of [queue.current, queue.pending]) {
      if (request !== null && request.projection === projection &&
          request.playheadFrame === playheadFrame && request.compositionVersion === compositionVersion &&
          request.useWorker === useWorker) {
        if (request === queue.current) {
          queue.pending?.resolve();
          queue.pending = null;
        }
        return request.promise;
      }
    }

    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<void>((accept, fail) => { resolve = accept; reject = fail; });
    const request = { projection, playheadFrame, compositionVersion, useWorker, promise, resolve, reject };
    if (queue.current !== null) {
      queue.pending?.resolve();
      queue.pending = request;
      return promise;
    }

    const run = async (initial: VisualSampleRequest): Promise<void> => {
      let next: VisualSampleRequest | null = initial;
      while (next !== null) {
        const current: VisualSampleRequest = next;
        queue!.current = current;
        try {
          await this.sampleAtInternal(lifecycle, current.projection, projectId, current.playheadFrame,
            current.compositionVersion, current.useWorker, true);
          current.resolve();
        } catch (error) {
          current.reject(error);
        }
        next = queue!.pending;
        queue!.pending = null;
      }
      queue!.current = null;
    };
    void run(request);
    return promise;
  }

  private async sampleAtInternal(
    lifecycle: ProjectPreviewLifecycle,
    projection: EditorWorkingProjectCompositionProjection,
    projectId: string,
    playheadFrame: number,
    compositionVersion: number,
    useWorker: boolean,
    visualOnly: boolean,
  ): Promise<void> {
    if (visualOnly && lifecycle.playbackBuffer !== null &&
        this.uiState.getView(projectId)?.transport === "playing") return;
    const sourceIds = [
      ...new Set(
        projection.workingComposition.clips.flatMap((clip) =>
          "sourceId" in clip ? [clip.sourceId] : [],
        ),
      ),
    ];
    try {
      await this.prepareMediaElements(projectId, sourceIds);
      if (
        (visualOnly && lifecycle.playbackBuffer !== null &&
          this.uiState.getView(projectId)?.transport === "playing") ||
        !this.isCurrentSample(
          lifecycle, projection, projectId, playheadFrame, compositionVersion,
        )
      ) {
        return;
      }
      const sample = this.resolveSample(
        projectId,
        playheadFrame,
        compositionVersion,
      );
      const processed = await this.processResolvedSampleInternal(
        sample, this.sampleReferences.get(sample)!, useWorker, !visualOnly,
      );
      this.presentSample(processed, !visualOnly);
    } catch (error) {
      if (
        error instanceof SupersededPreviewSample ||
        !this.isCurrentSample(
          lifecycle, projection, projectId, playheadFrame, compositionVersion,
        )
      ) {
        return;
      }
      throw error;
    }
  }

  async requestSpatialDraftSample(
    projectId: string,
    clipId: string,
    candidate: SpatialGestureCandidateProjection,
    isCurrent: () => boolean,
  ): Promise<void> {
    const { lifecycle, projection, cursor } =
      this.requireCurrentProjectContext(projectId);
    const version = this.versionForProjection(projection);
    const committed = this.resolveSample(projectId, cursor.playheadFrame, version);
    const clips = committed.composition.clips.map((clip): TimelineClipEntity => {
      if (clip.clipId !== clipId) return clip;
      if (clip.kind === "caption" && candidate.kind === "caption") {
        return { ...clip, visual: candidate.properties };
      }
      if ((clip.kind === "video" || clip.kind === "image") && candidate.kind === "visual") {
        return { ...clip, visual: candidate.geometry };
      }
      return clip;
    });
    const composition = { ...committed.composition, clips };
    const draft: CompositionPreviewSample = {
      ...committed,
      composition,
      visualInputs: committed.visualInputs.map((input) => ({
        ...input,
        clip: clips.find((clip) => clip.clipId === input.clip.clipId) ?? input.clip,
      })),
    };
    this.sampleReferences.set(draft, {
      lifecycle,
      projection,
      generation: lifecycle.generation,
      draft: true,
    });
    this.mixPlans.set(draft, this.mixPlans.get(committed)!);
    try {
      const processed = await this.processResolvedSampleInternal(
        draft,
        this.sampleReferences.get(draft)!,
        false,
        false,
      );
      if (isCurrent()) this.presentSample(processed, false);
    } catch (error) {
      if (
        error instanceof SupersededPreviewSample ||
        !isCurrent() ||
        !this.isCurrentSample(lifecycle, projection, projectId, cursor.playheadFrame, version)
      ) return;
      throw error;
    }
  }

  async requestDraftSample(
    projectId: string,
    clipId: string,
    effectEntryId: string,
    draft: VisualEffectParameters,
  ): Promise<void> {
    // 
    validateEffectParameters(draft);
    const { lifecycle, projection, cursor } =
      this.requireCurrentProjectContext(projectId);
    const composition = projection.workingComposition;
    const target = composition.clips.find(
      (clip): clip is VisualClip =>
        clip.clipId === clipId && isVisualClip(clip),
    );

    if (target === undefined) {
      throw new TypeError("The selected visual effect target is unavailable.");
    }

    const effectIndex = target.effects.findIndex(
      (effect) => effect.effectEntryId === effectEntryId,
    );
    if (effectIndex < 0) {
      throw new TypeError("The selected effect entry is no longer available.");
    }

    if (target.effects[effectIndex].parameters.kind !== draft.kind) {
      throw new TypeError(
        "An effect draft must retain its committed effect discriminator.",
      );
    }

    const candidateComposition: ProjectCompositionConsistencyAggregate = {
      ...composition,
      clips: composition.clips.map((clip): TimelineClipEntity => {
        if (
          clip.clipId !== clipId ||
          (clip.kind !== "video" &&
            clip.kind !== "image" &&
            clip.kind !== "caption")
        ) {
          return clip;
        }

        const effects = clip.effects.map((effect, index) =>
          index === effectIndex
            ? { ...effect, parameters: structuredClone(draft) }
            : effect,
        );

        return { ...clip, effects };
      }),
    };

    const version = this.versionForProjection(projection);
    const committedSample = this.resolveSample(
      projectId,
      cursor.playheadFrame,
      version,
    );
    const draftSample: CompositionPreviewSample = {
      ...committedSample,
      composition: candidateComposition,
      visualInputs: committedSample.visualInputs.map((input) => {
        if (input.clip.clipId !== clipId) {
          return input;
        }
        const draftClip = candidateComposition.clips.find(
          (clip): clip is VisualClip =>
            clip.clipId === clipId && isVisualClip(clip),
        );
        if (draftClip === undefined) {
          throw new TypeError("The effect draft target disappeared.");
        }
        return { ...input, clip: draftClip };
      }),
    };

    this.sampleReferences.set(draftSample, {
      lifecycle,
      projection,
      generation: lifecycle.generation,
      draft: true,
    });
    this.mixPlans.set(
      draftSample,
      this.mixPlans.get(committedSample)!,
    );

    const processed = await this.processResolvedSampleInternal(
      draftSample,
      this.sampleReferences.get(draftSample)!,
    );
    this.presentSample(processed);
  }

  requestSample(
    projectId: string,
    playheadFrame: number,
    compositionVersion: number,
  ): void {
    // 
    void this.sampleAt(projectId, playheadFrame, compositionVersion).catch(
      (error: unknown) => {
        this.handlePresentationFailure(error);
      },
    );
  }

  async processResolvedSample(sample: {
    status: "ready";
    projectId: string;
    playheadFrame: number;
    compositionVersion: number;
    composition: ProjectCompositionConsistencyAggregate;
  }): Promise<void> {
    // 
    const { lifecycle, projection } =
      this.requireCurrentProjectContext(sample.projectId);

    if (
      projection.workingComposition !== sample.composition ||
      this.uiState.getCursor(sample.projectId)?.playheadFrame !==
        sample.playheadFrame
    ) {
      throw new TypeError("The resolved preview sample is stale.");
    }

    const resolved = this.resolveSample(
      sample.projectId,
      sample.playheadFrame,
      sample.compositionVersion,
    );
    if (resolved.composition !== sample.composition) {
      throw new TypeError("The resolved preview composition has changed.");
    }
    const processed = await this.processSample(resolved);
    if (this.lifecycles.get(sample.projectId) === lifecycle) {
      this.presentSample(processed);
    }
  }

  handlePresentationFailure(error: unknown): BrowserRuntimeIssue {
    const issue =
      error instanceof DOMException && error.name === "NotAllowedError"
        ? makeIssue(
            "preview_audio_permission",
            "Allow audio playback in the browser, then try previewing again.",
          )
        : error instanceof PlaybackVideoDecodingError
          ? makeIssue(
              "preview_video_decoding_unavailable",
              "This video cannot be decoded for playback with the current browser settings.",
            )
          : makeIssue(
            "preview_failure",
            "The composition preview could not be updated. Try again or continue editing.",
          );

    const projectId = this.compositionState.getActiveProjectId();
    if (projectId !== null) {
      this.presentationIssuesByProject.set(projectId, issue);
    }
    this.canvasPreview.reportPresentationIssue(issue);
    return issue;
  }

  getLastPresentationIssue(
    projectId: string,
  ): BrowserRuntimeIssue | null {
    return this.presentationIssuesByProject.get(projectId) ?? null;
  }

  private async processResolvedSampleInternal(
    sample: CompositionPreviewSample,
    reference: SampleReference,
    useWorker = false,
    includeAudio = true,
  ): Promise<ProcessedCompositionSample> {
    const { lifecycle, projection } = reference;
    if (
      reference.generation !== lifecycle.generation ||
      this.lifecycles.get(sample.projectId) !== lifecycle ||
      !this.isCurrentSample(
        lifecycle,
        projection,
        sample.projectId,
        sample.playheadFrame,
        sample.compositionVersion,
      )
    ) {
      throw new Error("The preview sample no longer matches the active project.");
    }

    const visualSerial = lifecycle.latestVisualSerial + 1;
    lifecycle.latestVisualSerial = visualSerial;
    const audioSerial = includeAudio ? ++lifecycle.latestAudioSerial : lifecycle.latestAudioSerial;

    const isCurrent = () =>
      lifecycle.latestVisualSerial === visualSerial &&
      this.isCurrentSample(lifecycle, projection, sample.projectId, sample.playheadFrame, sample.compositionVersion);
    const framesByClipId = await this.decodeSampleFrames(
      sample,
      lifecycle,
      isCurrent,
      useWorker,
    );
    let pixels: ImageData;
    let audio: AudioBuffer | null = null;
    try {
      pixels = await this.renderDecodedFrame(sample, lifecycle, framesByClipId, isCurrent, useWorker);

      if (includeAudio) {
        const plan =
          this.mixPlans.get(sample) ??
          this.audioMixController.resolveMix(
            sample.projectId,
            projection.workingComposition,
            sample.playheadFrame,
            sample.compositionVersion,
          );
        audio = this.mixAudio(lifecycle, projection.workingComposition, plan);
      }
    } finally {
      closeTransientFrames(framesByClipId);
    }

    if (
      lifecycle.latestVisualSerial !== visualSerial ||
      !this.isCurrentSample(
        lifecycle,
        projection,
        sample.projectId,
        sample.playheadFrame,
        sample.compositionVersion,
      )
    ) {
      throw new SupersededPreviewSample();
    }

    const processed: ProcessedCompositionSample = {
      projectId: sample.projectId,
      playheadFrame: sample.playheadFrame,
      compositionVersion: sample.compositionVersion,
      pixels,
      audio,
    };

    this.processedSampleReferences.set(processed, {
      lifecycle,
      projection,
      generation: lifecycle.generation,
      visualSerial,
      audioSerial,
      compositionVersion: sample.compositionVersion,
      playheadFrame: sample.playheadFrame,
    });
    return processed;
  }

  private async renderDecodedFrame(
    sample: CompositionPreviewSample,
    lifecycle: ProjectPreviewLifecycle,
    frames: Map<string, DecodedVisualSource>,
    isCurrent: () => boolean,
    useWorker: boolean,
  ): Promise<ImageData> {
    const transitions = this.transitionSamplesFor(sample, lifecycle);
    const worker = lifecycle.renderWorker;
    const canUseWorker = useWorker && worker?.available === true &&
      [...frames.values()].every((frame) => frame instanceof ImageBitmap);
    if (!canUseWorker || worker === null) return this.renderVisualLayersWithFrames(sample, lifecycle, frames, transitions);
    try {
      const pixels = await worker.render({
        composition: sample.composition,
        frame: sample.playheadFrame,
        activeTransitions: sample.activeTransitions,
        transitions: [...transitions],
        images: [...frames].map(([clipId, image]) => [clipId, image as ImageBitmap]),
      });
      frames.clear();
      return pixels;
    } catch {
      worker.close();
      if (lifecycle.renderWorker === worker) lifecycle.renderWorker = null;
      closeTransientFrames(frames);
      frames.clear();
      if (!isCurrent()) throw new SupersededPreviewSample();
      const fallbackFrames = await this.decodeSampleFrames(sample, lifecycle, isCurrent, useWorker);
      try { return this.renderVisualLayersWithFrames(sample, lifecycle, fallbackFrames, transitions); }
      finally { closeTransientFrames(fallbackFrames); }
    }
  }

  private async decodeSampleFrames(
    sample: CompositionPreviewSample,
    lifecycle: ProjectPreviewLifecycle,
    isCurrent: () => boolean,
    continuousPlayback = false,
    waitForFrame = false,
  ): Promise<Map<string, DecodedVisualSource>> {
    const frames = new Map<string, DecodedVisualSource>();
    const sourceTimesByClipId = new Map<string, number>();

    for (const input of sample.visualInputs) {
      if (input.sourceTimeSeconds !== undefined) {
        sourceTimesByClipId.set(input.clip.clipId, input.sourceTimeSeconds);
      }
    }

    const transitionSamples = this.transitionSamplesFor(sample, lifecycle);
    for (const transitionSample of transitionSamples.values()) {
      if (transitionSample.outgoingSourceTimeSeconds !== undefined) {
        sourceTimesByClipId.set(
          transitionSample.outgoingClipId,
          transitionSample.outgoingSourceTimeSeconds,
        );
      }
      if (transitionSample.incomingSourceTimeSeconds !== undefined) {
        sourceTimesByClipId.set(
          transitionSample.incomingClipId,
          transitionSample.incomingSourceTimeSeconds,
        );
      }
    }

    const clipsToRender = new Map<string, VisualClip>();
    for (const input of sample.visualInputs) {
      if (isVisualClip(input.clip)) {
        clipsToRender.set(input.clip.clipId, input.clip);
      }
    }
    for (const transition of sample.activeTransitions) {
      for (const clipId of [
        transition.outgoingClipId,
        transition.incomingClipId,
      ]) {
        const clip = sample.composition.clips.find(
          (candidate) => candidate.clipId === clipId,
        );
        if (clip !== undefined && isVisualClip(clip)) {
          clipsToRender.set(clipId, clip);
        }
      }
    }

    const videoClips = [...clipsToRender.values()].filter(
      (clip): clip is Extract<TimelineClipEntity, { kind: "video" }> => clip.kind === "video",
    );
    const continuousClip = continuousPlayback && sample.activeTransitions.length === 0 &&
      this.uiState.getView(sample.projectId)?.transport === "playing" && videoClips.length === 1
      ? videoClips[0] : undefined;
    if (continuousClip === undefined ||
      (lifecycle.continuousVideo !== null && lifecycle.continuousVideo.clipId !== continuousClip.clipId)) {
      this.stopContinuousVideo(lifecycle);
    }

    const results = await Promise.allSettled(
      [...clipsToRender.values()].map(async (clip) => {
        if (clip.kind === "caption") {
          return;
        }

        const resource = this.requireSourceResource(
          lifecycle,
          clip.sourceId,
        );
        if (clip.kind === "image") {
          if (resource.image === undefined) {
            throw new Error("The authorized image source is not decoded.");
          }
          frames.set(clip.clipId, await createImageBitmap(resource.image));
          return;
        }

        if (resource.video === undefined) {
          throw new Error("The authorized video source is not prepared.");
        }

        const sourceTimeSeconds = sourceTimesByClipId.get(clip.clipId);
        if (sourceTimeSeconds === undefined) {
          throw new TypeError(
            `Video clip ${clip.clipId} has no resolved source time.`,
          );
        }

        if (continuousPlayback) {
          if (lifecycle.videoDecoder === null || resource.previewBlob === undefined) {
            throw new PlaybackVideoDecodingError("Worker video decoding is unavailable.");
          }
          try {
            const decoded = await lifecycle.videoDecoder.decode(clip.clipId, clip.sourceId, resource.previewBlob, sourceTimeSeconds);
            if (!isCurrent()) { decoded.close(); throw new SupersededPreviewSample(); }
            frames.set(clip.clipId, decoded);
            return;
          } catch (error) {
            if (error instanceof SupersededPreviewSample) throw error;
            if (error instanceof PreviewFrameDecodeError) throw error;
            throw new PlaybackVideoDecodingError("Worker video decoding failed.", { cause: error });
          }
        }

        const decoded = await this.decodeSourceFrame(
          resource.video,
          sourceTimeSeconds,
          isCurrent,
          clip.clipId === continuousClip?.clipId
            ? { lifecycle, clipId: clip.clipId, sourceId: clip.sourceId, speed: clip.playbackSpeed, waitForFrame, frameRate: Number(sample.composition.frameRate) }
            : undefined,
        );
        frames.set(clip.clipId, decoded);
      }),
    );

    const failure = results.find(
      (result): result is PromiseRejectedResult => result.status === "rejected" && !(result.reason instanceof PreviewFrameDecodeError),
    ) ?? results.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (failure !== undefined) {
      closeTransientFrames(frames);
      throw failure.reason;
    }

    return frames;
  }

  private renderVisualLayersWithFrames(
    sample: CompositionPreviewSample,
    lifecycle: ProjectPreviewLifecycle,
    frames: ReadonlyMap<string, DecodedVisualSource>,
    transitions: ReadonlyMap<string, ReturnType<CompositionPreviewController["resolveTransitionSample"]>>,
  ): ImageData {
    return this.frameRenderer.renderVisualLayersWithFrames(sample, lifecycle, frames, transitions);
  }

  private transitionSamplesFor(
    sample: CompositionPreviewSample,
    lifecycle: ProjectPreviewLifecycle,
  ): Map<
    string,
    ReturnType<CompositionPreviewController["resolveTransitionSample"]>
  > {
    const samples = new Map<
      string,
      ReturnType<CompositionPreviewController["resolveTransitionSample"]>
    >();

    for (const transition of sample.activeTransitions) {
      samples.set(
        transition.transitionId,
        this.resolveTransitionSample(
          transition,
          sample.composition,
          sample.playheadFrame,
          lifecycle.metadataBySourceId,
        ),
      );
    }

    return samples;
  }

  private transitionWindow(
    transition: TimelineTransitionEntity,
    composition: ProjectCompositionConsistencyAggregate,
  ): {
    startFrame: number;
    endFrame: number;
    durationFrames: number;
  } {
    if (
      !Number.isSafeInteger(transition.durationFrames) ||
      transition.durationFrames < 1
    ) {
      throw new RangeError("Transition duration must be a positive frame count.");
    }

    const outgoing = composition.clips.find(
      (clip) => clip.clipId === transition.outgoingClipId,
    );
    if (outgoing === undefined) {
      throw new TypeError(
        `Transition ${transition.transitionId} has no outgoing clip.`,
      );
    }

    const cutFrame = clipEndFrame(outgoing);
    const startFrame = cutFrame - Math.floor(transition.durationFrames / 2);
    return {
      startFrame,
      endFrame: startFrame + transition.durationFrames,
      durationFrames: transition.durationFrames,
    };
  }

  private mixAudio(
    lifecycle: ProjectPreviewLifecycle,
    composition: ProjectCompositionConsistencyAggregate,
    plan: AudioMixPlan,
  ): AudioBuffer {
    const audioContext = lifecycle.audioContext;
    if (audioContext === null) {
      throw new Error("The project audio preview resources are unavailable.");
    }

    const sampleRate = audioContext.sampleRate;
    const frameRate = Number(composition.frameRate);
    const frameCount = Math.max(1, Math.ceil(sampleRate / frameRate));
    const output = audioContext.createBuffer(2, frameCount, sampleRate);
    const leftOutput = output.getChannelData(0);
    const rightOutput = output.getChannelData(1);

    for (const contribution of plan.contributions) {
      const resource = this.requireSourceResource(
        lifecycle,
        contribution.sourceId,
      );
      const sourceBuffer = resource.audio;
      if (sourceBuffer === undefined) {
        throw new Error(
          `The authorized audio source for clip ${contribution.clipId} is not decoded.`,
        );
      }

      const clip = composition.clips.find(
        (candidate) => candidate.clipId === contribution.clipId,
      );
      if (clip === undefined || !isTimeBasedClip(clip)) {
        throw new TypeError(
          `Audio contribution ${contribution.clipId} has no time-based clip.`,
        );
      }

      const speed = clip.playbackSpeed;
      const firstChannel = sourceBuffer.getChannelData(0);
      const secondChannel =
        sourceBuffer.numberOfChannels > 1
          ? sourceBuffer.getChannelData(1)
          : firstChannel;

      for (let frame = 0; frame < frameCount; frame += 1) {
        const sourcePosition =
          (contribution.sourceTimeSeconds +
            (frame / sampleRate) * speed) *
          sourceBuffer.sampleRate;
        const lowerIndex = Math.floor(sourcePosition);
        const upperIndex = Math.min(
          lowerIndex + 1,
          sourceBuffer.length - 1,
        );
        const interpolation = sourcePosition - lowerIndex;

        if (lowerIndex < 0 || lowerIndex >= sourceBuffer.length) {
          continue;
        }

        const leftValue =
          firstChannel[lowerIndex] * (1 - interpolation) +
          firstChannel[upperIndex] * interpolation;
        const rightValue =
          secondChannel[lowerIndex] * (1 - interpolation) +
          secondChannel[upperIndex] * interpolation;

        leftOutput[frame] += leftValue * contribution.linearGain;
        rightOutput[frame] += rightValue * contribution.linearGain;
      }
    }

    for (let frame = 0; frame < frameCount; frame += 1) {
      leftOutput[frame] = Math.tanh(leftOutput[frame]);
      rightOutput[frame] = Math.tanh(rightOutput[frame]);
    }

    return output;
  }

  private presentAudioBuffer(
    lifecycle: ProjectPreviewLifecycle,
    buffer: AudioBuffer,
  ): void {
    const audioContext = lifecycle.audioContext;
    if (audioContext === null) {
      throw new Error("The project audio preview resources are unavailable.");
    }

    this.stopAudio(lifecycle);
    const source = audioContext.createBufferSource();
    source.buffer = buffer;
    source.connect(audioContext.destination);
    source.onended = () => {
      source.disconnect();
    };
    source.start();
    this.activeAudioSources.set(lifecycle.projectId, source);
  }

  private readonly activeAudioSources = new Map<
    string,
    AudioBufferSourceNode
  >();

  private stopAudio(lifecycle: ProjectPreviewLifecycle): void {
    const source = this.activeAudioSources.get(lifecycle.projectId);
    if (source === undefined) {
      return;
    }

    this.activeAudioSources.delete(lifecycle.projectId);
    source.stop();
    source.disconnect();
  }

  private async decodeAudioBlob(
    lifecycle: ProjectPreviewLifecycle,
    blob: Blob,
  ): Promise<AudioBuffer> {
    const audioContext = lifecycle.audioContext;

    if (audioContext === null) {
      throw new Error("Audio resources must be prepared before decoding.");
    }

    return audioContext.decodeAudioData(await blob.arrayBuffer());
  }

  private stopContinuousVideo(lifecycle: ProjectPreviewLifecycle): void {
    const active = lifecycle.continuousVideo;
    lifecycle.continuousVideo = null;
    active?.video.pause();
  }

  private async seekVideo(
    video: HTMLVideoElement,
    sourceTimeSeconds: number,
  ): Promise<void> {
    if (video.readyState < 1) {
      await new Promise<void>((resolve, reject) => {
        video.addEventListener("loadedmetadata", () => resolve(), {
          once: true,
        });
        video.addEventListener(
          "error",
          () => reject(new Error("A protected video source could not be decoded.")),
          { once: true },
        );
      });
    }

    if (sourceTimeSeconds >= video.duration) {
      throw new RangeError("The requested video frame exceeds source duration.");
    }

    if (
      video.readyState >= 2 &&
      Math.abs(video.currentTime - sourceTimeSeconds) < 0.000001
    ) {
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const seeked = (): void => resolve();
      const failed = (): void =>
        reject(new Error("The requested video frame could not be decoded."));
      video.addEventListener("seeked", seeked, { once: true });
      video.addEventListener("error", failed, { once: true });
      video.currentTime = sourceTimeSeconds;
    });

    if (video.readyState < 2) {
      await new Promise<void>((resolve, reject) => {
        video.addEventListener("loadeddata", () => resolve(), {
          once: true,
        });
        video.addEventListener(
          "error",
          () => reject(new Error("The requested video frame could not be decoded.")),
          { once: true },
        );
      });
    }
  }

  private requireCurrentProjectContext(projectId: string): {
    lifecycle: ProjectPreviewLifecycle;
    projection: EditorWorkingProjectCompositionProjection;
    cursor: EditorInteractionCursor;
    view: EditorViewRuntimeProjection;
  } {
    const lifecycle = this.requireLifecycle(projectId);
    const projection = this.compositionState.getProjectProjection(projectId);
    const cursor = this.uiState.getCursor(projectId);
    const view = this.uiState.getView(projectId);

    if (
      !lifecycle.initialized ||
      this.compositionState.getActiveProjectId() !== projectId ||
      projection === null ||
      projection.projectId !== projectId ||
      cursor === null ||
      cursor.projectId !== projectId ||
      view === null ||
      view.projectId !== projectId
    ) {
      throw new Error("The complete active project preview context is unavailable.");
    }

    return { lifecycle, projection, cursor, view };
  }

  private requireLifecycle(projectId: string): ProjectPreviewLifecycle {
    const lifecycle = this.lifecycles.get(projectId);
    if (lifecycle === undefined) {
      throw new Error(`Project ${projectId} has no initialized preview lifecycle.`);
    }
    return lifecycle;
  }

  private isCurrentSample(
    lifecycle: ProjectPreviewLifecycle,
    projection: EditorWorkingProjectCompositionProjection,
    projectId: string,
    playheadFrame: number,
    compositionVersion: number,
  ): boolean {
    return (
      this.lifecycles.get(projectId) === lifecycle &&
      lifecycle.initialized &&
      lifecycle.generation > 0 &&
      this.compositionState.getActiveProjectId() === projectId &&
      this.compositionState.getProjectProjection(projectId) === projection &&
      this.uiState.getCursor(projectId)?.playheadFrame === playheadFrame &&
      this.versionForProjection(projection) === compositionVersion
    );
  }

  private versionForProjection(
    projection: EditorWorkingProjectCompositionProjection,
  ): number {
    const existingVersion =
      this.compositionVersionsByProjection.get(projection);
    if (existingVersion !== undefined) {
      return existingVersion;
    }

    const version = this.nextCompositionVersion;
    this.nextCompositionVersion += 1;
    this.compositionVersionsByProjection.set(projection, version);
    return version;
  }

  private requireSourceMetadata(
    lifecycle: ProjectPreviewLifecycle,
    sourceId: string,
  ): SourceMediaMetadata {
    const metadata = lifecycle.metadataBySourceId.get(sourceId);
    if (metadata === undefined) {
      throw new TypeError(`Source ${sourceId} has no confirmed decoded metadata.`);
    }
    return metadata;
  }

  private requireMetadataFromMap(
    metadataBySourceId: ReadonlyMap<string, SourceMediaMetadata>,
    sourceId: string,
  ): SourceMediaMetadata {
    const metadata = metadataBySourceId.get(sourceId);
    if (metadata === undefined) {
      throw new TypeError(`Source ${sourceId} has no confirmed decoded metadata.`);
    }
    return metadata;
  }

  private requireSourceResource(
    lifecycle: ProjectPreviewLifecycle,
    sourceId: string,
  ): SourceRuntimeResource {
    const resource = lifecycle.sourcesById.get(sourceId);
    if (resource === undefined) {
      throw new Error(`The authorized source ${sourceId} is not prepared.`);
    }
    return resource;
  }
}

function transitionTrackId(
  composition: ProjectCompositionConsistencyAggregate,
  transition: TimelineTransitionEntity,
): string {
  const outgoing = composition.clips.find(
    (clip) => clip.clipId === transition.outgoingClipId,
  );

  if (outgoing === undefined) {
    throw new TypeError(
      `Transition ${transition.transitionId} has no outgoing clip.`,
    );
  }

  return outgoing.trackId;
}

// 
