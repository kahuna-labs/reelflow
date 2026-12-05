import type { ProjectCompositionConsistencyAggregate } from "../types/projectComposition_735d47";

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

export interface EditorWorkingProjectCompositionProjection {
  projectId: string;
  savedRevisionId: string;
  savedComposition: ProjectCompositionConsistencyAggregate;
  workingComposition: ProjectCompositionConsistencyAggregate;
  undoStack: ProjectCompositionConsistencyAggregate[];
  redoStack: ProjectCompositionConsistencyAggregate[];
}
