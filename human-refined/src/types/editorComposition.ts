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

export interface AudioClipMixProperties {
  gainPercent: number;
  muted: boolean;
  fadeInSeconds: number;
  fadeOutSeconds: number;
  envelopePoints: AudioEnvelopePoint[];
}

export enum ProjectFrameRate {
  F24 = 24,
  F25 = 25,
  F30 = 30,
}

export interface CanvasRgbColor {
  red: number;
  green: number;
  blue: number;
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

export interface AudioEnvelopePoint {
  pointId: string;
  timeSeconds: number;
  gainPercent: number;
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
