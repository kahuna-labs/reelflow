export type EditorSelection =
  | { kind: "clip"; targetId: string }
  | { kind: "transition"; targetId: string }
  | { kind: "volume_point"; targetId: string; pointId: string }
  | { kind: "marker"; targetId: string };

export interface EditorInteractionCursor {
  projectId: string;
  playheadFrame: number;
  selection: EditorSelection | null;
}

export interface EditorViewRuntimeProjection {
  projectId: string;
  transport: "playing" | "paused";
  timelineZoom: number;
  trackHeights: Record<string, number>;
  markers: Array<{
    markerId: string;
    frame: number;
  }>;
  mediaPanelOpen: boolean;
  productionPanelOpen: boolean;
}

export class EditorUiState_RY {
  viewRuntimeProjection?: EditorViewRuntimeProjection;
  interactionCursor?: EditorInteractionCursor;
}
