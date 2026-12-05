import type { CompositionAuthoringController } from "../../controllers/editor/composition-authoring-controller";
import type { TimelineClipEntity } from "../../types/domain";

export type FadeClip = Extract<TimelineClipEntity, { kind: "video" | "image" | "caption" }>;
export type FadeEdge = "fadeInFrames" | "fadeOutFrames";

export function setVisualFade(
  controller: CompositionAuthoringController,
  projectId: string,
  clip: FadeClip,
  edge: FadeEdge,
  frames: number,
) {
  const visual = { ...clip.visual, [edge]: frames };
  return clip.kind === "caption"
    ? controller.updateClip({ projectId, clipId: clip.clipId, properties: visual as typeof clip.visual })
    : controller.applyVisualProperties({ projectId, clipId: clip.clipId, draft: visual as typeof clip.visual });
}
