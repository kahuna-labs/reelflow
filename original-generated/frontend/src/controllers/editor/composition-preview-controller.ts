import type {
  ICompositionPreviewController,
  IEditorCanvasPreview,
} from "../../contracts/editor";
import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type { ProjectOpenTransportResponse } from "../../contracts/transport/projects";
import type {
  CanvasRgbColor,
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
import { VisualEffectKind } from "../../types/domain";
import type {
  EditorInteractionCursor,
  EditorViewRuntimeProjection,
  EditorWorkingProjectCompositionProjection,
} from "../../state/browserState";
import { AudioMixController } from "./audio-mix-controller";
import { EditorCompositionState } from "../../state/editor/editor-composition-state";
import { EditorUiState } from "../../state/editor/editor-ui-state";
import { MediaAssetInterface } from "../../api/media/media-asset-interface";
import { compositeImageDataLayer } from "./composition-preview-layer-compositor.mjs";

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
  audio: AudioBuffer;
};

type DecodedVisualSource = ImageBitmap | HTMLVideoElement;

type SourceRuntimeResource = {
  metadata: SourceMediaMetadata;
  previewObjectUrl?: string;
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
  canvas: HTMLCanvasElement | null;
  canvasContext: CanvasRenderingContext2D | null;
  layerCanvas: HTMLCanvasElement | null;
  layerCanvasContext: CanvasRenderingContext2D | null;
  audioContext: AudioContext | null;
  pendingAnimationFrame: number | null;
  playbackOriginTimestamp: number | null;
  playbackOriginFrame: number | null;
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

function canvasColor(color: CanvasRgbColor): string {
  return `rgb(${color.red}, ${color.green}, ${color.blue})`;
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

function imageDataCopy(image: ImageData): ImageData {
  return new ImageData(
    new Uint8ClampedArray(image.data),
    image.width,
    image.height,
  );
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

function imageDataCanvas(image: ImageData): HTMLCanvasElement {
  const { canvas, context } = makeCanvas(image.width, image.height);
  context.putImageData(image, 0, 0);
  return canvas;
}

function clampChannel(value: number): number {
  return Math.max(0, Math.min(255, value));
}

function validateEffectParameters(
  parameters: VisualEffectParameters,
): void {
  const inRange = (value: number, minimum: number, maximum: number): boolean =>
    Number.isFinite(value) && value >= minimum && value <= maximum;

  switch (parameters.kind) {
    case VisualEffectKind.Brightness:
      if (!inRange(parameters.amountPercent, -100, 100)) {
        throw new RangeError("Brightness must be between -100 and 100 percent.");
      }
      return;
    case VisualEffectKind.Contrast:
    case VisualEffectKind.Saturation:
      if (!inRange(parameters.amountPercent, 0, 200)) {
        throw new RangeError("The effect amount is outside its supported range.");
      }
      return;
    case VisualEffectKind.Sharpen:
    case VisualEffectKind.Vignette:
      if (!inRange(parameters.strengthPercent, 0, 100)) {
        throw new RangeError("Sharpen and vignette must be at most 100 percent.");
      }
      return;
    case VisualEffectKind.HueShift:
      if (!inRange(parameters.degrees, -180, 180)) {
        throw new RangeError("Hue shift must be between -180 and 180 degrees.");
      }
      return;
    case VisualEffectKind.Exposure:
      if (!inRange(parameters.stops, -2, 2)) {
        throw new RangeError("Exposure must be between -2 and 2 stops.");
      }
      return;
    case VisualEffectKind.Gamma:
      if (!inRange(parameters.gamma, 0.5, 2)) {
        throw new RangeError("Gamma must be between 0.5 and 2.");
      }
      return;
    case VisualEffectKind.Grayscale:
    case VisualEffectKind.Sepia:
      if (!inRange(parameters.amountPercent, 0, 100)) {
        throw new RangeError("The effect amount must be between 0 and 100 percent.");
      }
      return;
    case VisualEffectKind.GaussianBlur:
      if (!inRange(parameters.radiusPixels, 0, 20)) {
        throw new RangeError("Blur radius must be between 0 and 20 pixels.");
      }
      return;
    case VisualEffectKind.Pixelate:
      if (
        !Number.isInteger(parameters.blockSizePixels) ||
        !inRange(parameters.blockSizePixels, 2, 32)
      ) {
        throw new RangeError("Pixel blocks must be between 2 and 32 pixels.");
      }
      return;
    case VisualEffectKind.ChromaKey:
      if (
        !inRange(parameters.tolerancePercent, 0, 100) ||
        ![parameters.keyColor.red, parameters.keyColor.green, parameters.keyColor.blue]
          .every((channel) => Number.isInteger(channel) && channel >= 0 && channel <= 255)
      ) {
        throw new RangeError("Chroma-key color or tolerance is invalid.");
      }
      return;
  }
}

function rgbToHsl(
  red: number,
  green: number,
  blue: number,
): [number, number, number] {
  const r = red / 255;
  const g = green / 255;
  const b = blue / 255;
  const maximum = Math.max(r, g, b);
  const minimum = Math.min(r, g, b);
  const difference = maximum - minimum;
  const lightness = (maximum + minimum) / 2;

  if (difference === 0) {
    return [0, 0, lightness];
  }

  const saturation =
    difference / (1 - Math.abs(2 * lightness - 1));
  let hue: number;

  if (maximum === r) {
    hue = ((g - b) / difference) % 6;
  } else if (maximum === g) {
    hue = (b - r) / difference + 2;
  } else {
    hue = (r - g) / difference + 4;
  }

  return [((hue * 60 + 360) % 360) / 360, saturation, lightness];
}

function hslToRgb(
  hue: number,
  saturation: number,
  lightness: number,
): [number, number, number] {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const section = hue * 6;
  const second = chroma * (1 - Math.abs((section % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;

  if (section < 1) {
    [r, g, b] = [chroma, second, 0];
  } else if (section < 2) {
    [r, g, b] = [second, chroma, 0];
  } else if (section < 3) {
    [r, g, b] = [0, chroma, second];
  } else if (section < 4) {
    [r, g, b] = [0, second, chroma];
  } else if (section < 5) {
    [r, g, b] = [second, 0, chroma];
  } else {
    [r, g, b] = [chroma, 0, second];
  }

  const offset = lightness - chroma / 2;
  return [
    clampChannel((r + offset) * 255),
    clampChannel((g + offset) * 255),
    clampChannel((b + offset) * 255),
  ];
}

function pixelate(image: ImageData, blockSize: number): ImageData {
  const result = imageDataCopy(image);

  for (let top = 0; top < image.height; top += blockSize) {
    for (let left = 0; left < image.width; left += blockSize) {
      const bottom = Math.min(top + blockSize, image.height);
      const right = Math.min(left + blockSize, image.width);
      const totals = [0, 0, 0, 0];
      let count = 0;

      for (let y = top; y < bottom; y += 1) {
        for (let x = left; x < right; x += 1) {
          const offset = (y * image.width + x) * 4;
          for (let channel = 0; channel < 4; channel += 1) {
            totals[channel] += image.data[offset + channel];
          }
          count += 1;
        }
      }

      const average = totals.map((total) => total / count);
      for (let y = top; y < bottom; y += 1) {
        for (let x = left; x < right; x += 1) {
          const offset = (y * image.width + x) * 4;
          for (let channel = 0; channel < 4; channel += 1) {
            result.data[offset + channel] = average[channel];
          }
        }
      }
    }
  }

  return result;
}

function blendImages(
  outgoing: ImageData,
  incoming: ImageData,
  progress: number,
): ImageData {
  if (
    outgoing.width !== incoming.width ||
    outgoing.height !== incoming.height
  ) {
    throw new TypeError("Transition images must have matching dimensions.");
  }

  const result = new ImageData(outgoing.width, outgoing.height);
  for (let index = 0; index < result.data.length; index += 1) {
    result.data[index] =
      outgoing.data[index] * (1 - progress) +
      incoming.data[index] * progress;
  }
  return result;
}

function mixTowardColor(
  image: ImageData,
  color: CanvasRgbColor,
  amount: number,
): ImageData {
  const result = imageDataCopy(image);
  const target = [color.red, color.green, color.blue];

  for (let index = 0; index < result.data.length; index += 4) {
    for (let channel = 0; channel < 3; channel += 1) {
      result.data[index + channel] =
        image.data[index + channel] * (1 - amount) +
        target[channel] * amount;
    }
  }

  return result;
}

function applySlide(
  outgoing: ImageData,
  incoming: ImageData,
  progress: number,
  direction: "left" | "right",
): ImageData {
  const outgoingCanvas = imageDataCanvas(outgoing);
  const incomingCanvas = imageDataCanvas(incoming);
  const { canvas, context } = makeCanvas(outgoing.width, outgoing.height);
  const shift = progress * outgoing.width;

  if (direction === "left") {
    context.drawImage(outgoingCanvas, -shift, 0);
    context.drawImage(incomingCanvas, outgoing.width - shift, 0);
  } else {
    context.drawImage(outgoingCanvas, shift, 0);
    context.drawImage(incomingCanvas, -outgoing.width + shift, 0);
  }

  return context.getImageData(0, 0, canvas.width, canvas.height);
}

function applyWipe(
  outgoing: ImageData,
  incoming: ImageData,
  progress: number,
  direction: "left" | "right",
): ImageData {
  const outgoingCanvas = imageDataCanvas(outgoing);
  const incomingCanvas = imageDataCanvas(incoming);
  const { canvas, context } = makeCanvas(outgoing.width, outgoing.height);
  context.drawImage(outgoingCanvas, 0, 0);

  const revealedWidth = Math.round(progress * outgoing.width);
  if (direction === "left") {
    context.drawImage(
      incomingCanvas,
      outgoing.width - revealedWidth,
      0,
      revealedWidth,
      outgoing.height,
      outgoing.width - revealedWidth,
      0,
      revealedWidth,
      outgoing.height,
    );
  } else {
    context.drawImage(
      incomingCanvas,
      0,
      0,
      revealedWidth,
      outgoing.height,
      0,
      0,
      revealedWidth,
      outgoing.height,
    );
  }

  return context.getImageData(0, 0, canvas.width, canvas.height);
}

function colorDistance(
  red: number,
  green: number,
  blue: number,
  key: CanvasRgbColor,
): number {
  return Math.sqrt(
    (red - key.red) ** 2 +
      (green - key.green) ** 2 +
      (blue - key.blue) ** 2,
  );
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
      canvas: null,
      canvasContext: null,
      layerCanvas: null,
      layerCanvasContext: null,
      audioContext: null,
      pendingAnimationFrame: null,
      playbackOriginTimestamp: null,
      playbackOriginFrame: null,
      latestVisualSerial: 0,
      latestAudioSerial: 0,
    };
    this.nextLifecycleGeneration += 1;
    this.lifecycles.set(projectId, lifecycle);

    try {
      const canvas = document.createElement("canvas");
      await this.prepareCanvasContext(projectId, canvas);
      await this.prepareMediaElements(projectId);
      await this.prepareAudioResources(projectId);

      if (
        this.lifecycles.get(projectId) !== lifecycle ||
        this.compositionState.getActiveProjectId() !== projectId ||
        this.compositionState.getProjectProjection(projectId) !==
          activeProjection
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

  async prepareMediaElements(projectId: string): Promise<void> {
    const lifecycle = this.requireLifecycle(projectId);

    await Promise.all(
      lifecycle.sourceIds.map(async (sourceId) => {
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

        const resource: SourceRuntimeResource = { metadata };
        lifecycle.metadataBySourceId.set(sourceId, metadata);

        if (metadata.kind === "image") {
          const preview = await this.mediaAssetInterface.sourcePreview(sourceId);
          resource.image = await createImageBitmap(preview);
        } else if (metadata.kind === "video") {
          const preview = await this.mediaAssetInterface.sourcePreview(sourceId);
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
              projectId,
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
            projectId,
            audioResponse.content,
          );
        }

        if (this.lifecycles.get(projectId) !== lifecycle) {
          resource.image?.close();
          if (resource.video !== undefined) {
            resource.video.pause();
            resource.video.removeAttribute("src");
            resource.video.load();
          }
          if (resource.previewObjectUrl !== undefined) {
            URL.revokeObjectURL(resource.previewObjectUrl);
          }
          return;
        }

        lifecycle.sourcesById.set(sourceId, resource);
      }),
    );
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
    if (lifecycle.pendingAnimationFrame !== null) {
      cancelAnimationFrame(lifecycle.pendingAnimationFrame);
      lifecycle.pendingAnimationFrame = null;
    }

    this.stopAudio(lifecycle);
    lifecycle.playbackOriginTimestamp = null;
    lifecycle.playbackOriginFrame = null;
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
      );
    } catch (error: unknown) {
      this.handlePresentationFailure(error);
    }
  }

  resolveSample(
    projectId: string,
    playheadFrame: number,
    compositionVersion: number,
  ): {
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
  } {
    const { lifecycle, projection, cursor } =
      this.requireCurrentProjectContext(projectId);

    if (
      !Number.isSafeInteger(playheadFrame) ||
      playheadFrame < 0 ||
      cursor.playheadFrame !== playheadFrame ||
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

    const audioPlan = this.audioMixController.resolveMix(
      projectId,
      composition,
      playheadFrame,
      compositionVersion,
    );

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

    return this.processResolvedSampleInternal(sample, reference);
  }

  async decodeSourceFrame(
    source: CanvasImageSource,
    sourceTimeSeconds: number,
  ): Promise<ImageBitmap> {
    if (!Number.isFinite(sourceTimeSeconds) || sourceTimeSeconds < 0) {
      throw new RangeError("Source frame time must be non-negative.");
    }

    if (source instanceof HTMLVideoElement) {
      await this.seekVideo(source, sourceTimeSeconds);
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

  applyEffectStack(
    clip: TimelineClipEntity,
    pixels: ImageData,
    effects: VisualEffectStackEntryEntity[],
  ): ImageData {
    if (!isVisualClip(clip)) {
      throw new TypeError("Visual effects can be applied only to visual clips.");
    }

    let result = imageDataCopy(pixels);
    for (const effect of effects) {
      validateEffectParameters(effect.parameters);
      result = this.applyEffect(result, effect.parameters);
    }
    return result;
  }

  renderTransition(
    transition: TimelineTransitionEntity,
    outgoingPixels: ImageData,
    incomingPixels: ImageData,
    progress: number,
  ): ImageData {
    if (
      !Number.isFinite(progress) ||
      progress < 0 ||
      progress > 1 ||
      outgoingPixels.width !== incomingPixels.width ||
      outgoingPixels.height !== incomingPixels.height
    ) {
      throw new RangeError(
        "Transition progress and source images must be valid and aligned.",
      );
    }

    switch (transition.kind) {
      case "cross_dissolve":
        return blendImages(outgoingPixels, incomingPixels, progress);
      case "pixelate":
        if (progress < 0.5) {
          return pixelate(
            outgoingPixels,
            Math.max(2, Math.round(2 + progress * 60)),
          );
        }
        return pixelate(
          incomingPixels,
          Math.max(2, Math.round(2 + (1 - progress) * 60)),
        );
      case "fade_through_black": {
        const black: CanvasRgbColor = { red: 0, green: 0, blue: 0 };
        return progress < 0.5
          ? mixTowardColor(outgoingPixels, black, progress * 2)
          : mixTowardColor(incomingPixels, black, (1 - progress) * 2);
      }
      case "fade_through_white": {
        const white: CanvasRgbColor = { red: 255, green: 255, blue: 255 };
        return progress < 0.5
          ? mixTowardColor(outgoingPixels, white, progress * 2)
          : mixTowardColor(incomingPixels, white, (1 - progress) * 2);
      }
      case "dip_to_solid_color":
        if (transition.dipColor === undefined) {
          throw new TypeError(
            "A dip-to-solid-color transition requires its declared dip color.",
          );
        }
        return progress < 0.5
          ? mixTowardColor( outgoingPixels, transition.dipColor, progress * 2)
          : mixTowardColor(
              incomingPixels,
              transition.dipColor,
              (1 - progress) * 2,
            );
      case "wipe_left":
        return applyWipe(
          outgoingPixels,
          incomingPixels,
          progress,
          "left",
        );
      case "wipe_right":
        return applyWipe(
          outgoingPixels,
          incomingPixels,
          progress,
          "right",
        );
      case "slide_left":
        return applySlide(
          outgoingPixels,
          incomingPixels,
          progress,
          "left",
        );
      case "slide_right":
        return applySlide(
          outgoingPixels,
          incomingPixels,
          progress,
          "right",
        );
      default:
        throw new TypeError("The transition kind is not supported by preview rendering.");
    }
  }

  presentSample(
    sample: Awaited<
      ReturnType<CompositionPreviewController["processSample"]>
    >,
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

    if (!this.uiState.setTransport(projectId, "playing")) {
      throw new Error("The active project transport could not be started.");
    }

    lifecycle.playbackOriginTimestamp = performance.now();
    lifecycle.playbackOriginFrame = cursor.playheadFrame;

    const audioContext = lifecycle.audioContext;
    if (audioContext !== null) {
      void audioContext.resume().catch((error: unknown) => {
        this.handlePresentationFailure(error);
        this.pause(projectId);
      });
    }

    const version = this.versionForProjection(projection);
    void this.sampleAt(projectId, cursor.playheadFrame, version).catch(
      (error: unknown) => {
        this.handlePresentationFailure(error);
        this.pause(projectId);
      },
    );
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

    if (!this.uiState.setPlayhead(projectId, resolvedFrame)) {
      return;
    }

    if (lifecycle?.initialized !== true || view.transport !== "playing") {
      return;
    }

    lifecycle.playbackOriginTimestamp = performance.now();
    lifecycle.playbackOriginFrame = resolvedFrame;
    void this.sampleAt(
      projectId,
      resolvedFrame,
      this.versionForProjection(projection),
    ).catch((error: unknown) => {
      this.handlePresentationFailure(error);
      this.pause(projectId);
    });
    this.scheduleNextFrame(projectId);
  }

  advancePlayback(projectId: string, timestamp: DOMHighResTimeStamp): void {
    // 
    const { lifecycle, projection, cursor, view } =
      this.requireCurrentProjectContext(projectId);

    if (
      view.transport !== "playing" ||
      lifecycle.playbackOriginTimestamp === null ||
      lifecycle.playbackOriginFrame === null
    ) {
      return;
    }

    if (!Number.isFinite(timestamp)) {
      throw new TypeError("Animation-frame timestamp must be finite.");
    }

    const frameRate = Number(projection.workingComposition.frameRate);
    const elapsedSeconds =
      (timestamp - lifecycle.playbackOriginTimestamp) / 1000;
    const proposedFrame =
      lifecycle.playbackOriginFrame + Math.floor(elapsedSeconds * frameRate);
    const extent = compositionExtent(projection.workingComposition);
    const maximumFrame = Math.max(extent.startFrame, extent.endFrame - 1);
    const nextFrame = Math.min(
      Math.max(proposedFrame, extent.startFrame),
      maximumFrame,
    );

    if (
      nextFrame !== cursor.playheadFrame &&
      this.uiState.setPlayhead(projectId, nextFrame)
    ) {
      const version = this.versionForProjection(projection);
      void this.sampleAt(projectId, nextFrame, version).catch(
        (error: unknown) => {
          this.handlePresentationFailure(error);
          this.pause(projectId);
        },
      );
    }

    if (proposedFrame >= maximumFrame) {
      this.pause(projectId);
    }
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
      lifecycle.latestAudioSerial += 1;
      lifecycle.playbackOriginTimestamp = null;
      lifecycle.playbackOriginFrame = null;
      this.stopAudio(lifecycle);
    }

    this.uiState.setTransport(projectId, "paused");
  }

  async sampleAt(
    projectId: string,
    playheadFrame: number,
    compositionVersion: number,
  ): Promise<void> {
    // 
    const sample = this.resolveSample(
      projectId,
      playheadFrame,
      compositionVersion,
    );
    const processed = await this.processSample(sample);
    this.presentSample(processed);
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
    const audioSerial = lifecycle.latestAudioSerial + 1;
    lifecycle.latestAudioSerial = audioSerial;

    const framesByClipId = await this.decodeSampleFrames(sample, lifecycle);
    let pixels: ImageData;
    let audio: AudioBuffer;
    try {
      const transitionSamples = this.transitionSamplesFor(sample, lifecycle);
      pixels = this.renderVisualLayersWithFrames(
        sample,
        lifecycle,
        framesByClipId,
        transitionSamples,
      );

      const plan =
        this.mixPlans.get(sample) ??
        this.audioMixController.resolveMix(
          sample.projectId,
          projection.workingComposition,
          sample.playheadFrame,
          sample.compositionVersion,
        );
      audio = this.mixAudio(lifecycle, projection.workingComposition, plan);
    } finally {
      closeTransientFrames(framesByClipId);
    }

    if (
      lifecycle.latestVisualSerial !== visualSerial ||
      lifecycle.latestAudioSerial !== audioSerial ||
      !this.isCurrentSample(
        lifecycle,
        projection,
        sample.projectId,
        sample.playheadFrame,
        sample.compositionVersion,
      )
    ) {
      throw new Error("A newer preview sample replaced this result.");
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

  private async decodeSampleFrames(
    sample: CompositionPreviewSample,
    lifecycle: ProjectPreviewLifecycle,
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

        const decoded = await this.decodeSourceFrame(
          resource.video,
          sourceTimeSeconds,
        );
        frames.set(clip.clipId, decoded);
      }),
    );

    const failure = results.find(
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
    framesByClipId: ReadonlyMap<string, DecodedVisualSource>,
    transitionSamples: ReadonlyMap<
      string,
      ReturnType<CompositionPreviewController["resolveTransitionSample"]>
    >,
  ): ImageData {
    const canvas = lifecycle.canvas;
    const context = lifecycle.canvasContext;
    const layerCanvas = lifecycle.layerCanvas;
    const layerContext = lifecycle.layerCanvasContext;
    if (
      canvas === null ||
      context === null ||
      layerCanvas === null ||
      layerContext === null
    ) {
      throw new Error("The project preview canvas has not been prepared.");
    }

    const composition = sample.composition;
    context.save();
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.filter = "none";
    context.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
    context.fillStyle = canvasColor(composition.canvas.backgroundColor);
    context.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

    const clipIndexById = new Map(
      composition.clips.map((clip, index) => [clip.clipId, index] as const),
    );
    const visualTracks = composition.tracks.filter(
      (track): track is Extract<TimelineTrackEntity, { kind: "visual" }> =>
        track.kind === "visual" && track.visible,
    );

    for (const track of visualTracks) {
      const actions: Array<{
        startFrame: number;
        order: number;
        pixels: ImageData;
      }> = [];
      const transitioningClipIds = new Set<string>();

      for (const transition of sample.activeTransitions) {
        const resolved = transitionSamples.get(transition.transitionId);
        if (resolved === undefined) {
          continue;
        }

        const outgoing = composition.clips.find(
          (clip): clip is VisualClip =>
            clip.clipId === resolved.outgoingClipId && isVisualClip(clip),
        );
        const incoming = composition.clips.find(
          (clip): clip is VisualClip =>
            clip.clipId === resolved.incomingClipId && isVisualClip(clip),
        );

        if (
          outgoing === undefined ||
          incoming === undefined ||
          outgoing.trackId !== track.trackId ||
          incoming.trackId !== track.trackId
        ) {
          continue;
        }

        transitioningClipIds.add(outgoing.clipId);
        transitioningClipIds.add(incoming.clipId);

        const outgoingPixels = this.renderClipPixels(
          outgoing,
          framesByClipId.get(outgoing.clipId),
          sample.playheadFrame,
        );
        const incomingPixels = this.renderClipPixels(
          incoming,
          framesByClipId.get(incoming.clipId),
          sample.playheadFrame,
        );
        const window = this.transitionWindow(transition, composition);
        const progress =
          (sample.playheadFrame - window.startFrame) /
          Math.max(1, window.durationFrames - 1);
        const pixels = this.renderTransition(
          transition,
          outgoingPixels,
          incomingPixels,
          progress,
        );

        actions.push({
          startFrame: Math.min(
            outgoing.interval.startFrame,
            incoming.interval.startFrame,
          ),
          order: Math.min(
            clipIndexById.get(outgoing.clipId)!,
            clipIndexById.get(incoming.clipId)!,
          ),
          pixels,
        });
      }

      for (const clip of composition.clips) {
        if (
          !isVisualClip(clip) ||
          clip.trackId !== track.trackId ||
          transitioningClipIds.has(clip.clipId) ||
          sample.playheadFrame < clip.interval.startFrame ||
          sample.playheadFrame >= clipEndFrame(clip)
        ) {
          continue;
        }

        actions.push({
          startFrame: clip.interval.startFrame,
          order: clipIndexById.get(clip.clipId)!,
          pixels: this.renderClipPixels(
            clip,
            framesByClipId.get(clip.clipId),
            sample.playheadFrame,
          ),
        });
      }

      actions.sort(
        (left, right) =>
          left.startFrame - right.startFrame || left.order - right.order,
      );

      for (const action of actions) {
        compositeImageDataLayer(
          context,
          layerCanvas,
          layerContext,
          action.pixels,
        );
      }
    }

    context.restore();
    return context.getImageData(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
  }

  private renderClipPixels(
    clip: VisualClip,
    source: DecodedVisualSource | undefined,
    playheadFrame: number,
  ): ImageData {
    const { canvas, context } = makeCanvas(CANVAS_WIDTH, CANVAS_HEIGHT);
    const fade = this.visualFade(clip, playheadFrame);

    if (clip.kind === "caption") {
      this.drawCaption(context, clip, fade);
    } else {
      const geometry = clip.visual;
      if (source === undefined) {
        throw new Error(
          `The authorized visual source for clip ${clip.clipId} is unavailable.`,
        );
      }

      const width = (geometry.widthPercent / 100) * CANVAS_WIDTH;
      const height = (geometry.heightPercent / 100) * CANVAS_HEIGHT;
      const left = (geometry.xPercent / 100) * CANVAS_WIDTH;
      const top = (geometry.yPercent / 100) * CANVAS_HEIGHT;

      if (
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width <= 0 ||
        height <= 0
      ) {
        throw new RangeError(
          `Visual geometry for clip ${clip.clipId} is invalid.`,
        );
      }

      context.save();
      context.globalAlpha =
        (geometry.opacityPercent / 100) * fade;
      context.translate(left + width / 2, top + height / 2);
      context.rotate((geometry.rotationDegrees * Math.PI) / 180);
      context.scale(
        geometry.flipHorizontal ? -1 : 1,
        geometry.flipVertical ? -1 : 1,
      );
      this.drawFittedSource(
        context,
        source,
        geometry.crop,
        geometry.fit,
        -width / 2,
        -height / 2,
        width,
        height,
      );
      context.restore();
    }

    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    const effects = clip.effects;
    return this.applyEffectStack(clip, pixels, effects);
  }

  private drawCaption(
    context: CanvasRenderingContext2D,
    clip: Extract<VisualClip, { kind: "caption" }>,
    fade: number,
  ): void {
    const caption = clip.visual;
    const lines = caption.text.split(/\r?\n/);
    const lineHeight = caption.fontSizePixels * 1.2;
    const fontStyle =
      caption.bold && caption.italic
        ? "bold italic"
        : caption.bold
          ? "bold"
          : caption.italic
            ? "italic"
            : "normal";

    const fontFamily = this.resolveCaptionFontFamily(caption.fontFamilyId);
    if (fontFamily === null) {
      throw new TypeError(
        `Caption font ${caption.fontFamilyId} is not in the local font catalog.`,
      );
    }

    context.save();
    context.font = `${fontStyle} ${caption.fontSizePixels}px ${fontFamily}`;
    context.textBaseline = "top";
    const textWidth = Math.max(
      0,
      ...lines.map((line) => context.measureText(line).width),
    );
    const textHeight = Math.max(lineHeight, lines.length * lineHeight);
    const left = (caption.xPercent / 100) * CANVAS_WIDTH;
    const top = (caption.yPercent / 100) * CANVAS_HEIGHT;

    context.globalAlpha =
      (caption.opacityPercent / 100) * fade;
    if (caption.backgroundOpacityPercent > 0) {
      context.fillStyle = `rgba(${caption.backgroundColor.red}, ${caption.backgroundColor.green}, ${caption.backgroundColor.blue}, ${caption.backgroundOpacityPercent / 100})`;
      context.fillRect(left, top, textWidth, textHeight);
    }

    context.fillStyle = canvasColor(caption.textColor);
    lines.forEach((line, index) => {
      context.fillText(line, left, top + index * lineHeight);
    });
    context.restore();
  }

  private drawFittedSource(
    context: CanvasRenderingContext2D,
    source: DecodedVisualSource,
    crop: {
      x: number;
      y: number;
      width: number;
      height: number;
    },
    fit: "contain" | "cover",
    destinationX: number,
    destinationY: number,
    destinationWidth: number,
    destinationHeight: number,
  ): void {
    const sourceWidth =
      source instanceof HTMLVideoElement ? source.videoWidth : source.width;
    const sourceHeight =
      source instanceof HTMLVideoElement ? source.videoHeight : source.height;

    if (sourceWidth <= 0 || sourceHeight <= 0) {
      throw new Error("The decoded source has no drawable frame.");
    }

    if (
      ![crop.x, crop.y, crop.width, crop.height].every(Number.isFinite) ||
      crop.x < 0 ||
      crop.y < 0 ||
      crop.width <= 0 ||
      crop.height <= 0 ||
      crop.x + crop.width > 1 ||
      crop.y + crop.height > 1
    ) {
      throw new RangeError("The visual crop is outside normalized source bounds.");
    }

    let sourceX = crop.x * sourceWidth;
    let sourceY = crop.y * sourceHeight;
    let sourceCropWidth = crop.width * sourceWidth;
    let sourceCropHeight = crop.height * sourceHeight;
    const sourceAspect = sourceCropWidth / sourceCropHeight;
    const destinationAspect = destinationWidth / destinationHeight;

    if (fit === "cover") {
      if (sourceAspect > destinationAspect) {
        const fittedWidth = sourceCropHeight * destinationAspect;
        sourceX += (sourceCropWidth - fittedWidth) / 2;
        sourceCropWidth = fittedWidth;
      } else {
        const fittedHeight = sourceCropWidth / destinationAspect;
        sourceY += (sourceCropHeight - fittedHeight) / 2;
        sourceCropHeight = fittedHeight;
      }

      context.drawImage(
        source,
        sourceX,
        sourceY,
        sourceCropWidth,
        sourceCropHeight,
        destinationX,
        destinationY,
        destinationWidth,
        destinationHeight,
      );
      return;
    }

    const scale = Math.min(
      destinationWidth / sourceCropWidth,
      destinationHeight / sourceCropHeight,
    );
    const fittedWidth = sourceCropWidth * scale;
    const fittedHeight = sourceCropHeight * scale;
    context.drawImage(
      source,
      sourceX,
      sourceY,
      sourceCropWidth,
      sourceCropHeight,
      destinationX + (destinationWidth - fittedWidth) / 2,
      destinationY + (destinationHeight - fittedHeight) / 2,
      fittedWidth,
      fittedHeight,
    );
  }

  private visualFade(
    clip: VisualClip,
    playheadFrame: number,
  ): number {
    const fadeInFrames =
      clip.kind === "caption" ? clip.visual.fadeInFrames : clip.visual.fadeInFrames;
    const fadeOutFrames =
      clip.kind === "caption" ? clip.visual.fadeOutFrames : clip.visual.fadeOutFrames;
    const elapsed = playheadFrame - clip.interval.startFrame;
    const remaining = clipEndFrame(clip) - 1 - playheadFrame;
    const fadeIn =
      fadeInFrames === 0 ? 1 : Math.min(1, (elapsed + 1) / fadeInFrames);
    const fadeOut =
      fadeOutFrames === 0 ? 1 : Math.min(1, (remaining + 1) / fadeOutFrames);
    return Math.min(fadeIn, fadeOut);
  }

  private applyEffect(
    pixels: ImageData,
    parameters: VisualEffectParameters,
  ): ImageData {
    if (parameters.kind === VisualEffectKind.GaussianBlur) {
      if (parameters.radiusPixels === 0) {
        return pixels;
      }

      const sourceCanvas = imageDataCanvas(pixels);
      const { canvas, context } = makeCanvas(pixels.width, pixels.height);
      context.filter = `blur(${parameters.radiusPixels}px)`;
      context.drawImage(sourceCanvas, 0, 0);
      context.filter = "none";
      return context.getImageData(0, 0, canvas.width, canvas.height);
    }

    if (parameters.kind === VisualEffectKind.Pixelate) {
      return pixelate(pixels, parameters.blockSizePixels);
    }

    const result = imageDataCopy(pixels);
    const data = result.data;

    switch (parameters.kind) {
      case VisualEffectKind.Brightness: {
        const offset = (parameters.amountPercent / 100) * 255;
        for (let index = 0; index < data.length; index += 4) {
          for (let channel = 0; channel < 3; channel += 1) {
            data[index + channel] = clampChannel(data[index + channel] + offset);
          }
        }
        break;
      }
      case VisualEffectKind.Contrast: {
        const factor = parameters.amountPercent / 100;
        for (let index = 0; index < data.length; index += 4) {
          for (let channel = 0; channel < 3; channel += 1) {
            data[index + channel] = clampChannel(
              (data[index + channel] - 128) * factor + 128,
            );
          }
        }
        break;
      }
      case VisualEffectKind.Saturation: {
        const factor = parameters.amountPercent / 100;
        for (let index = 0; index < data.length; index += 4) {
          const red = data[index];
          const green = data[index + 1];
          const blue = data[index + 2];
          const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
          data[index] = clampChannel(luminance + (red - luminance) * factor);
          data[index + 1] = clampChannel(
            luminance + (green - luminance) * factor,
          );
          data[index + 2] = clampChannel(
            luminance + (blue - luminance) * factor,
          );
        }
        break;
      }
      case VisualEffectKind.HueShift: {
        const offset = parameters.degrees / 360;
        for (let index = 0; index < data.length; index += 4) {
          const [hue, saturation, lightness] = rgbToHsl(
            data[index],
            data[index + 1],
            data[index + 2],
          );
          const [red, green, blue] = hslToRgb(
            (hue + offset + 1) % 1,
            saturation,
            lightness,
          );
          data[index] = red;
          data[index + 1] = green;
          data[index + 2] = blue;
        }
        break;
      }
      case VisualEffectKind.Exposure: {
        const multiplier = 2 ** parameters.stops;
        const toLinear = (value: number): number => {
          const normalized = value / 255;
          return normalized <= 0.04045
            ? normalized / 12.92
            : ((normalized + 0.055) / 1.055) ** 2.4;
        };
        const toSrgb = (value: number): number => {
          const bounded = Math.max(0, Math.min(1, value));
          const encoded =
            bounded <= 0.0031308
              ? bounded * 12.92
              : 1.055 * bounded ** (1 / 2.4) - 0.055;
          return clampChannel(encoded * 255);
        };

        for (let index = 0; index < data.length; index += 4) {
          for (let channel = 0; channel < 3; channel += 1) {
            data[index + channel] = toSrgb(
              toLinear(data[index + channel]) * multiplier,
            );
          }
        }
        break;
      }
      case VisualEffectKind.Gamma: {
        const reciprocal = 1 / parameters.gamma;
        for (let index = 0; index < data.length; index += 4) {
          for (let channel = 0; channel < 3; channel += 1) {
            data[index + channel] = clampChannel(
              (data[index + channel] / 255) ** reciprocal * 255,
            );
          }
        }
        break;
      }
      case VisualEffectKind.Grayscale:
      case VisualEffectKind.Sepia: {
        const amount = parameters.amountPercent / 100;
        for (let index = 0; index < data.length; index += 4) {
          const red = data[index];
          const green = data[index + 1];
          const blue = data[index + 2];

          if (parameters.kind === VisualEffectKind.Grayscale) {
            const gray = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
            data[index] = clampChannel(red * (1 - amount) + gray * amount);
            data[index + 1] = clampChannel(
              green * (1 - amount) + gray * amount,
            );
            data[index + 2] = clampChannel(
              blue * (1 - amount) + gray * amount,
            );
          } else {
            const sepiaRed = 0.393 * red + 0.769 * green + 0.189 * blue;
            const sepiaGreen = 0.349 * red + 0.686 * green + 0.168 * blue;
            const sepiaBlue = 0.272 * red + 0.534 * green + 0.131 * blue;
            data[index] = clampChannel(red * (1 - amount) + sepiaRed * amount);
            data[index + 1] = clampChannel(
              green * (1 - amount) + sepiaGreen * amount,
            );
            data[index + 2] = clampChannel(
              blue * (1 - amount) + sepiaBlue * amount,
            );
          }
        }
        break;
      }
      case VisualEffectKind.Sharpen: {
        const original = new Uint8ClampedArray(data);
        const strength = parameters.strengthPercent / 100;
        for (let y = 0; y < pixels.height; y += 1) {
          for (let x = 0; x < pixels.width; x += 1) {
            const offset = (y * pixels.width + x) * 4;
            for (let channel = 0; channel < 3; channel += 1) {
              let total = 0;
              let count = 0;
              for (let dy = -1; dy <= 1; dy += 1) {
                for (let dx = -1; dx <= 1; dx += 1) {
                  const sampleX = Math.max(0, Math.min(pixels.width - 1, x + dx));
                  const sampleY = Math.max(0, Math.min(pixels.height - 1, y + dy));
                  total +=
                    original[(sampleY * pixels.width + sampleX) * 4 + channel];
                  count += 1;
                }
              }
              const blurred = total / count;
              data[offset + channel] = clampChannel(
                original[offset + channel] +
                  (original[offset + channel] - blurred) * strength * 4,
              );
            }
          }
        }
        break;
      }
      case VisualEffectKind.Vignette: {
        const strength = parameters.strengthPercent / 100;
        for (let y = 0; y < pixels.height; y += 1) {
          for (let x = 0; x < pixels.width; x += 1) {
            const normalizedX = (x / (pixels.width - 1)) * 2 - 1;
            const normalizedY = (y / (pixels.height - 1)) * 2 - 1;
            const distance = Math.min(
              1,
              (normalizedX ** 2 + normalizedY ** 2) / 2,
            );
            const factor = 1 - strength * distance;
            const offset = (y * pixels.width + x) * 4;
            for (let channel = 0; channel < 3; channel += 1) {
              data[offset + channel] = clampChannel(
                data[offset + channel] * factor,
              );
            }
          }
        }
        break;
      }
      case VisualEffectKind.ChromaKey: {
        const threshold =
          (parameters.tolerancePercent / 100) * Math.sqrt(3 * 255 ** 2);
        for (let index = 0; index < data.length; index += 4) {
          if (
            colorDistance(
              data[index],
              data[index + 1],
              data[index + 2],
              parameters.keyColor,
            ) <= threshold
          ) {
            data[index + 3] = 0;
          }
        }
        break;
      }
    }

    return result;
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
    projectId: string,
    blob: Blob,
  ): Promise<AudioBuffer> {
    const lifecycle = this.requireLifecycle(projectId);
    const audioContext = lifecycle.audioContext;

    if (audioContext === null) {
      throw new Error("Audio resources must be prepared before decoding.");
    }

    return audioContext.decodeAudioData(await blob.arrayBuffer());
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
