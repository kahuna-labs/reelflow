import type { CanvasRgbColor } from "./valueObjects";
import type { ProjectFrameRate } from "./enums";
import type {
  TimelineClipEntity,
  TimelineTrackEntity,
  TimelineTransitionEntity,
} from "./timeline";

/**
 * The atomic composition-edit and revision-snapshot boundary.
 *
 * A valid composition contains 1–5 tracks and at most 100 clips referencing
 * at most 20 distinct sources. Track and clip references must resolve;
 * visual clips must be on visual tracks, audio clips on audio tracks, and
 * visual clips cannot overlap on the same track. Clip intervals must be valid
 * on the project frame grid, and time-based clips must remain within decoded
 * source bounds at their playback speed. Composition duration is the latest
 * clip end.
 */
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
