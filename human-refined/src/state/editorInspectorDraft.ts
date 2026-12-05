import type {
  AudioClipMixProperties,
  CanvasRelativeVisualGeometry,
  CanvasRgbColor,
  CaptionVisualProperties,
  ProjectFrameRate,
  VisualEffectParameters,
  VisualTransitionKind,
} from "../types/editorComposition";
import type { BrowserRuntimeIssue } from "../types/browserRuntimeIssue";

export type EditorInspectorDraft =
  | {
      kind: "project";
      projectId: string;
      backgroundColor?: CanvasRgbColor;
      frameRate?: ProjectFrameRate;
    }
  | {
      kind: "visual_clip";
      projectId: string;
      clipId: string;
      values: Partial<{
        visual: CanvasRelativeVisualGeometry;
        playbackSpeed: number;
      }>;
    }
  | {
      kind: "audio_clip";
      projectId: string;
      clipId: string;
      values: Partial<AudioClipMixProperties>;
    }
  | {
      kind: "caption";
      projectId: string;
      clipId: string;
      values: Partial<CaptionVisualProperties>;
    }
  | {
      kind: "effect";
      projectId: string;
      clipId: string;
      effectEntryId: string;
      parameters: Partial<VisualEffectParameters>;
    }
  | {
      kind: "transition";
      projectId: string;
      transitionId: string;
      values: Partial<{
        kind: VisualTransitionKind;
        durationFrames: number;
        dipColor: CanvasRgbColor;
      }>;
    };

export interface EditorInspectorDraftProjection {
  draft: EditorInspectorDraft | null;
  fieldErrors: Record<string, string>;
}

export class InspectorDraftState_RG implements EditorInspectorDraftProjection {
  draft: EditorInspectorDraft | null = null;
  fieldErrors: Record<string, string> = {};
}
