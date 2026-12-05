export enum TimelineTrackKind {
  Visual = "visual",
  Audio = "audio",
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

export enum ProjectFrameRate {
  F24 = 24,
  F25 = 25,
  F30 = 30,
}

export enum SourceMediaKind {
  Video = "video",
  Image = "image",
  Audio = "audio",
}

export enum TimelineClipKind {
  Video = "video",
  Image = "image",
  Audio = "audio",
  Caption = "caption",
}

export enum ProductionJobState {
  Queued = "queued",
  Processing = "processing",
  Succeeded = "succeeded",
  Failed = "failed",
  Canceled = "canceled",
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
