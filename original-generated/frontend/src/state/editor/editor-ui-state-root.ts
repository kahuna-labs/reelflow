import { EditorUiState as EditorUiStateStore } from "./editor-ui-state";
import type { ProjectCompositionConsistencyAggregate } from "../../types/domain";

const editorUiStateStore = new EditorUiStateStore();

export const EditorUiState_RY: EditorUiStateStore = editorUiStateStore;

export function getEditorUiState(): EditorUiStateStore {
  return EditorUiState_RY;
}

export function bindEditorUiStateCompositionReader(
  reader: (
    projectId: string,
  ) => ProjectCompositionConsistencyAggregate | null,
): void {
  editorUiStateStore.setSelectionCompositionReader(reader);
}
