import { EditorCompositionState } from "./editor-composition-state";
import type { EditorWorkingProjectCompositionProjection } from "../browserState";

export const EditorCompositionState_RS = new EditorCompositionState();

export function getEditorWorkingProjectComposition(
  projectId: string,
): EditorWorkingProjectCompositionProjection | null {
  return EditorCompositionState_RS.getProjectProjection(projectId);
}
