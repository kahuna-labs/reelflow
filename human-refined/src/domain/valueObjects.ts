export interface ProjectFrameAlignedInterval {
  /** Nonnegative integer project-frame index; the interval includes this frame. */
  startFrame: number;
  /** Positive integer frame count; the interval end is exclusive. */
  durationFrames: number;
}

/** Visual geometry expressed relative to the canvas. */
export interface CanvasRelativeVisualGeometry {
  /** X coordinate of the unrotated rectangle's top-left corner, as a percentage. */
  xPercent: number;
  /** Y coordinate of the unrotated rectangle's top-left corner, as a percentage. */
  yPercent: number;
  widthPercent: number;
  heightPercent: number;
  /** Rotation around the rectangle's center, in degrees. */
  rotationDegrees: number;
  flipHorizontal: boolean;
  flipVertical: boolean;
  opacityPercent: number;
  fit: "contain" | "cover";
  /** Crop rectangle in normalized source coordinates. */
  crop: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  fadeInFrames: number;
  fadeOutFrames: number;
}

/** RGB channel values are integers from 0 through 255. */
export interface CanvasRgbColor {
  red: number;
  green: number;
  blue: number;
}

/**
 * An audio gain-envelope point. Its time is clip-relative for clip envelopes
 * and project-relative for track envelopes.
 */
export interface AudioEnvelopePoint {
  pointId: string;
  timeSeconds: number;
  /** Gain from 0 through 100 percent. */
  gainPercent: number;
}
