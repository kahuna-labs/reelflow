export interface ProjectFrameAlignedInterval {
  startFrame: number;
  durationFrames: number;
}

export interface CanvasRelativeVisualGeometry {
  xPercent: number;
  yPercent: number;
  widthPercent: number;
  heightPercent: number;
  rotationDegrees: number;
  flipHorizontal: boolean;
  flipVertical: boolean;
  opacityPercent: number;
  fit: "contain" | "cover";
  crop: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  fadeInFrames: number;
  fadeOutFrames: number;
}

export interface CanvasRgbColor {
  red: number;
  green: number;
  blue: number;
}

export interface AudioEnvelopePoint {
  pointId: string;
  timeSeconds: number;
  gainPercent: number;
}

export enum ProjectFrameRate {
  F24 = 24,
  F25 = 25,
  F30 = 30,
}

export enum TimelineTrackKind {
  Visual = "visual",
  Audio = "audio",
}

export enum TimelineClipKind {
  Video = "video",
  Image = "image",
  Audio = "audio",
  Caption = "caption",
}

export enum VisualEffectKind {
  Brightness = "brightness",
  Contrast = "contrast",
  Saturation = "saturation",
  HueShift = "hue_shift",
  Exposure = "exposure",
  Gamma = "gamma",
  Grayscale = "grayscale",
  Sepia = "sepia",
  GaussianBlur = "gaussian_blur",
  Sharpen = "sharpen",
  Vignette = "vignette",
  Pixelate = "pixelate",
  ChromaKey = "chroma_key",
}

export enum VisualTransitionKind {
  CrossDissolve = "cross_dissolve",
  Pixelate = "pixelate",
  FadeThroughBlack = "fade_through_black",
  FadeThroughWhite = "fade_through_white",
  WipeLeft = "wipe_left",
  WipeRight = "wipe_right",
  SlideLeft = "slide_left",
  SlideRight = "slide_right",
  DipToSolidColor = "dip_to_solid_color",
}

export interface AudioClipMixProperties {
  gainPercent: number;
  muted: boolean;
  fadeInSeconds: number;
  fadeOutSeconds: number;
  envelopePoints: AudioEnvelopePoint[];
}

export interface CaptionVisualProperties {
  text: string;
  fontFamilyId: string;
  bold: boolean;
  italic: boolean;
  fontSizePixels: number;
  xPercent: number;
  yPercent: number;
  textColor: CanvasRgbColor;
  backgroundColor: CanvasRgbColor;
  backgroundOpacityPercent: number;
  opacityPercent: number;
  fadeInFrames: number;
  fadeOutFrames: number;
}

export type VisualEffectParameters =
  | { kind: VisualEffectKind.Brightness; amountPercent: number }
  | { kind: VisualEffectKind.Contrast; amountPercent: number }
  | { kind: VisualEffectKind.Saturation; amountPercent: number }
  | { kind: VisualEffectKind.HueShift; degrees: number }
  | { kind: VisualEffectKind.Exposure; stops: number }
  | { kind: VisualEffectKind.Gamma; gamma: number }
  | { kind: VisualEffectKind.Grayscale; amountPercent: number }
  | { kind: VisualEffectKind.Sepia; amountPercent: number }
  | { kind: VisualEffectKind.GaussianBlur; radiusPixels: number }
  | { kind: VisualEffectKind.Sharpen; strengthPercent: number }
  | { kind: VisualEffectKind.Vignette; strengthPercent: number }
  | { kind: VisualEffectKind.Pixelate; blockSizePixels: number }
  | {
      kind: VisualEffectKind.ChromaKey;
      keyColor: CanvasRgbColor;
      tolerancePercent: number;
    };

export interface VisualEffectStackEntryEntity {
  effectEntryId: string;
  parameters: VisualEffectParameters;
}

export interface TimelineClipBase {
  clipId: string;
  trackId: string;
  interval: ProjectFrameAlignedInterval;
  groupId?: string;
}

export type TimelineClipEntity =
  | (TimelineClipBase & {
      kind: "video";
      sourceId: string;
      sourceStartSeconds: number;
      playbackSpeed: number;
      visual: CanvasRelativeVisualGeometry;
      effects: VisualEffectStackEntryEntity[];
      embeddedAudio?: {
        enabled: boolean;
        mix: AudioClipMixProperties;
      };
    })
  | (TimelineClipBase & {
      kind: "image";
      sourceId: string;
      visual: CanvasRelativeVisualGeometry;
      effects: VisualEffectStackEntryEntity[];
    })
  | (TimelineClipBase & {
      kind: "audio";
      sourceId: string;
      sourceStartSeconds: number;
      playbackSpeed: number;
      mix: AudioClipMixProperties;
    })
  | (TimelineClipBase & {
      kind: "caption";
      visual: CaptionVisualProperties;
      effects: VisualEffectStackEntryEntity[];
    });

export type TimelineTrackEntity =
  | {
      trackId: string;
      kind: "visual";
      name: string;
      locked: boolean;
      muted: boolean;
      visible: boolean;
    }
  | {
      trackId: string;
      kind: "audio";
      name: string;
      locked: boolean;
      muted: boolean;
      gainPercent: number;
      envelopePoints: AudioEnvelopePoint[];
    };

export interface TimelineTransitionEntity {
  transitionId: string;
  outgoingClipId: string;
  incomingClipId: string;
  kind: VisualTransitionKind;
  durationFrames: number;
  dipColor?: CanvasRgbColor;
}

export interface ProjectCompositionConsistencyAggregate {
  canvas: {
    width: 1280;
    height: 720;
    backgroundColor: CanvasRgbColor;
  };
  frameRate: ProjectFrameRate;
  tracks: TimelineTrackEntity[];
  clips: TimelineClipEntity[];
  transitions: TimelineTransitionEntity[];
}
