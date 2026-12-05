import type { ProjectCompositionConsistencyAggregate } from "../types/projectComposition";

export interface EditorWorkingProjectCompositionProjection {
  projectId: string;
  savedRevisionId: string;
  savedComposition: ProjectCompositionConsistencyAggregate;
  workingComposition: ProjectCompositionConsistencyAggregate;
  undoStack: ProjectCompositionConsistencyAggregate[];
  redoStack: ProjectCompositionConsistencyAggregate[];
}
