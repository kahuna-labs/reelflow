import type { CanvasRgbColor, ProjectCompositionConsistencyAggregate, TimelineClipEntity, TimelineTrackEntity, TimelineTransitionEntity, VisualEffectParameters, VisualEffectStackEntryEntity } from "../../types/domain";
import { VisualEffectKind } from "../../types/domain";
import { resolveCaptionFontFamily } from "../../contracts/caption-font-catalog";
import { compositeImageDataLayer } from "./composition-preview-layer-compositor.mjs";

type VisualClip = Extract<TimelineClipEntity, { kind: "video" | "image" | "caption" }>;
type DecodedVisualSource = ImageBitmap | HTMLVideoElement;
export type TransitionRenderSample = { transitionId: string; outgoingClipId: string; incomingClipId: string; outgoingSourceTimeSeconds?: number; incomingSourceTimeSeconds?: number; outgoingUsesBoundaryFrame: boolean; incomingUsesBoundaryFrame: boolean };
export type FrameRenderSample = { composition: ProjectCompositionConsistencyAggregate; playheadFrame: number; activeTransitions: TimelineTransitionEntity[] };
type FrameCanvas = HTMLCanvasElement | OffscreenCanvas;
type FrameContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export type FrameRenderSurfaces = { canvas: FrameCanvas | null; canvasContext: FrameContext | null; layerCanvas: FrameCanvas | null; layerCanvasContext: FrameContext | null };
const CANVAS_WIDTH = 1280;
const CANVAS_HEIGHT = 720;
function isVisualClip(clip: TimelineClipEntity): clip is VisualClip {
  return (
    clip.kind === "video" ||
    clip.kind === "image" ||
    clip.kind === "caption"
  );
}

function clipEndFrame(clip: TimelineClipEntity): number {
  return clip.interval.startFrame + clip.interval.durationFrames;
}

function canvasColor(color: CanvasRgbColor): string {
  return `rgb(${color.red}, ${color.green}, ${color.blue})`;
}

function makeCanvas(
  width: number,
  height: number,
): { canvas: FrameCanvas; context: FrameContext } {
  const canvas = typeof document === "undefined" ? new OffscreenCanvas(width, height) : document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;

  const context = "transferToImageBitmap" in canvas ? canvas.getContext("2d") : canvas.getContext("2d");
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

function imageDataCanvas(image: ImageData): FrameCanvas {
  const { canvas, context } = makeCanvas(image.width, image.height);
  context.putImageData(image, 0, 0);
  return canvas;
}

function clampChannel(value: number): number {
  return Math.max(0, Math.min(255, value));
}

export function validateEffectParameters(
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
  if (blockSize <= 1) return image;
  const result = imageDataCopy(image);

  for (let top = 0; top < image.height; top += blockSize) {
    for (let left = 0; left < image.width; left += blockSize) {
      const bottom = Math.min(top + blockSize, image.height);
      const right = Math.min(left + blockSize, image.width);
      let red = 0;
      let green = 0;
      let blue = 0;
      let alpha = 0;
      let count = 0;

      for (let y = top; y < bottom; y += 1) {
        for (let x = left; x < right; x += 1) {
          const offset = (y * image.width + x) * 4;
          red += image.data[offset];
          green += image.data[offset + 1];
          blue += image.data[offset + 2];
          alpha += image.data[offset + 3];
          count += 1;
        }
      }

      red /= count;
      green /= count;
      blue /= count;
      alpha /= count;
      for (let y = top; y < bottom; y += 1) {
        for (let x = left; x < right; x += 1) {
          const offset = (y * image.width + x) * 4;
          result.data[offset] = red;
          result.data[offset + 1] = green;
          result.data[offset + 2] = blue;
          result.data[offset + 3] = alpha;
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


export class CompositionPreviewFrameRenderer {
  constructor(private readonly width = CANVAS_WIDTH, private readonly height = CANVAS_HEIGHT) {}

  resolveCaptionFontFamily(fontFamilyId: string): string | null { return resolveCaptionFontFamily(fontFamilyId); }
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
            Math.max(1, Math.round((2 + progress * 60) * this.width / CANVAS_WIDTH)),
          );
        }
        return pixelate(
          incomingPixels,
          Math.max(1, Math.round((2 + (1 - progress) * 60) * this.width / CANVAS_WIDTH)),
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

  renderVisualLayersWithFrames(
    sample: FrameRenderSample,
    lifecycle: FrameRenderSurfaces,
    framesByClipId: ReadonlyMap<string, DecodedVisualSource>,
    transitionSamples: ReadonlyMap<
      string,
      TransitionRenderSample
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
    context.clearRect(0, 0, this.width, this.height);
    context.fillStyle = canvasColor(composition.canvas.backgroundColor);
    context.fillRect(0, 0, this.width, this.height);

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
      } & ({ pixels: ImageData } | {
        clip: Extract<TimelineClipEntity, { kind: "video" | "image" }>;
        source: DecodedVisualSource | undefined;
      })> = [];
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

        const source = framesByClipId.get(clip.clipId);
        const action = { startFrame: clip.interval.startFrame, order: clipIndexById.get(clip.clipId)! };
        if (clip.kind !== "caption" && clip.effects.length === 0) {
          actions.push({ ...action, clip, source });
        } else {
          actions.push({ ...action, pixels: this.renderClipPixels(clip, source, sample.playheadFrame) });
        }
      }

      actions.sort(
        (left, right) =>
          left.startFrame - right.startFrame || left.order - right.order,
      );

      for (const action of actions) {
        if ("pixels" in action) {
          compositeImageDataLayer(context, layerCanvas, layerContext, action.pixels);
        } else {
          this.drawVisualClip(context, action.clip, action.source, sample.playheadFrame);
        }
      }
    }

    context.restore();
    return context.getImageData(0, 0, this.width, this.height);
  }

  private renderClipPixels(
    clip: VisualClip,
    source: DecodedVisualSource | undefined,
    playheadFrame: number,
  ): ImageData {
    const { canvas, context } = makeCanvas(this.width, this.height);
    const fade = this.visualFade(clip, playheadFrame);

    if (clip.kind === "caption") {
      this.drawCaption(context, clip, fade);
    } else {
      this.drawVisualClip(context, clip, source, playheadFrame);
    }

    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    const effects = clip.effects;
    return effects.length === 0 ? pixels : this.applyEffectStack(clip, pixels, effects);
  }

  private drawVisualClip(
    context: FrameContext,
    clip: Extract<TimelineClipEntity, { kind: "video" | "image" }>,
    source: DecodedVisualSource | undefined,
    playheadFrame: number,
  ): void {
    const geometry = clip.visual;
    if (source === undefined) {
      throw new Error(`The authorized visual source for clip ${clip.clipId} is unavailable.`);
    }

    const width = (geometry.widthPercent / 100) * this.width;
    const height = (geometry.heightPercent / 100) * this.height;
    const left = (geometry.xPercent / 100) * this.width;
    const top = (geometry.yPercent / 100) * this.height;

    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      throw new RangeError(`Visual geometry for clip ${clip.clipId} is invalid.`);
    }

    context.save();
    context.globalAlpha =
      (geometry.opacityPercent / 100) * this.visualFade(clip, playheadFrame);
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

  private drawCaption(
    context: FrameContext,
    clip: Extract<VisualClip, { kind: "caption" }>,
    fade: number,
  ): void {
    const caption = clip.visual;
    const lines = caption.text.split(/\r?\n/);
    const fontSize = caption.fontSizePixels * this.height / CANVAS_HEIGHT;
    const lineHeight = fontSize * 1.2;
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
    context.font = `${fontStyle} ${fontSize}px ${fontFamily}`;
    context.textBaseline = "top";
    const textWidth = Math.max(
      0,
      ...lines.map((line) => context.measureText(line).width),
    );
    const textHeight = Math.max(lineHeight, lines.length * lineHeight);
    const left = (caption.xPercent / 100) * this.width;
    const top = (caption.yPercent / 100) * this.height;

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
    context: FrameContext,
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
      typeof HTMLVideoElement !== "undefined" && source instanceof HTMLVideoElement ? source.videoWidth : source.width;
    const sourceHeight =
      typeof HTMLVideoElement !== "undefined" && source instanceof HTMLVideoElement ? source.videoHeight : source.height;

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
      context.filter = `blur(${parameters.radiusPixels * this.width / CANVAS_WIDTH}px)`;
      context.drawImage(sourceCanvas, 0, 0);
      context.filter = "none";
      return context.getImageData(0, 0, canvas.width, canvas.height);
    }

    if (parameters.kind === VisualEffectKind.Pixelate) {
      return pixelate(pixels, Math.max(1, Math.round(parameters.blockSizePixels * this.width / CANVAS_WIDTH)));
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
        if (strength === 0) break;
        const width = pixels.width;
        const height = pixels.height;
        const horizontal = new Uint16Array(width * height * 3);
        // The 3x3 box blur is separable: sum horizontal neighbors once, then
        // combine three rows. Repeating edge pixels preserves the original kernel.
        for (let y = 0; y < pixels.height; y += 1) {
          for (let x = 0; x < pixels.width; x += 1) {
            const offset = (y * width + x) * 4;
            const left = (y * width + Math.max(0, x - 1)) * 4;
            const right = (y * width + Math.min(width - 1, x + 1)) * 4;
            const sumOffset = (y * width + x) * 3;
            for (let channel = 0; channel < 3; channel += 1) {
              horizontal[sumOffset + channel] = original[left + channel] + original[offset + channel] + original[right + channel];
            }
          }
        }
        for (let y = 0; y < height; y += 1) {
          const above = Math.max(0, y - 1) * width * 3;
          const current = y * width * 3;
          const below = Math.min(height - 1, y + 1) * width * 3;
          for (let x = 0; x < width; x += 1) {
            const offset = (y * width + x) * 4;
            const position = x * 3;
            for (let channel = 0; channel < 3; channel += 1) {
              const blurred = (horizontal[above + position + channel] + horizontal[current + position + channel] + horizontal[below + position + channel]) / 9;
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

}
