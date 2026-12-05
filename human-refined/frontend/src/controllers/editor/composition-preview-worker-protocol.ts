import type { ProjectCompositionConsistencyAggregate, TimelineClipEntity, TimelineTransitionEntity } from "../../types/domain";
import type { TransitionRenderSample } from "./composition-preview-frame-renderer";

export type WorkerVisualClip = Extract<TimelineClipEntity, { kind: "video" | "image" | "caption" }>;
export type PreviewWorkerRequest = {
  id: number;
  composition: ProjectCompositionConsistencyAggregate;
  frame: number;
  activeTransitions: TimelineTransitionEntity[];
  transitions: Array<[string, TransitionRenderSample]>;
  images: Array<[string, ImageBitmap]>;
};
export type PreviewWorkerResponse =
  | { id: number; pixels: ImageData }
  | { id: number; error: string };
