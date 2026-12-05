import { useSyncExternalStore } from "react";
import { create } from "zustand";

import type {
  ProjectCompositionConsistencyAggregate,
  SourceMediaMetadata,
} from "../../types/domain";
import type {
  EditorSelection,
  SourceMediaCollectionRuntimeProjection,
  EditorWorkingProjectCompositionProjection,
  ProjectSaveOperationState,
} from "../browserState";
import type {
  ProjectOpenTransportResponse,
  ProjectRevisionIdentityTransportResponse,
} from "../../contracts/transport/projects";
import {
  bindEditorUiStateCompositionReader,
  getEditorUiState,
} from "./editor-ui-state-root";

export type CompositionEditCommand = unknown;

interface EditorCompositionRuntimeState {
  activeProjectId: string | null;
  projection: EditorWorkingProjectCompositionProjection | null;
  projectSourceIds: ReadonlySet<string>;
  sourceMetadataById: ReadonlyMap<string, SourceMediaMetadata>;
  dirty: boolean;
  saveOperation: ProjectSaveOperationState;
  gestureCandidate: {
    projectId: string;
    candidate: unknown;
  } | null;
  undoCommands: CompositionEditCommand[];
  redoCommands: CompositionEditCommand[];
}

const MAX_HISTORY_ENTRIES = 20;

type InactiveSaveSnapshot = {
  projection: EditorWorkingProjectCompositionProjection;
  dirty: boolean;
  operation: Extract<ProjectSaveOperationState, { state: "pending" | "failed" }>;
};

function structurallyEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true;
  }

  if (typeof left !== typeof right || left === null || right === null) {
    return false;
  }

  if (typeof left !== "object" || typeof right !== "object") {
    return false;
  }

  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }

    return left.every((value, index) => structurallyEqual(value, right[index]));
  }

  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  if (leftKeys.length !== rightKeys.length) {
    return false;
  }

  return leftKeys.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(right, key) &&
      structurallyEqual(Reflect.get(left, key), Reflect.get(right, key)),
  );
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);

    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }

  return value;
}

function freezeComposition(
  composition: ProjectCompositionConsistencyAggregate,
): ProjectCompositionConsistencyAggregate {
  return deepFreeze(structuredClone(composition));
}

function freezeProjection(
  projection: EditorWorkingProjectCompositionProjection,
): EditorWorkingProjectCompositionProjection {
  return deepFreeze(projection);
}

export class EditorCompositionState {
  private readonly inactiveSaveSnapshots = new Map<string, InactiveSaveSnapshot>();

  private readonly store = create<EditorCompositionRuntimeState>(() => ({
    activeProjectId: null,
    projection: null,
    projectSourceIds: new Set(),
    sourceMetadataById: new Map(),
    dirty: false,
    saveOperation: { state: "idle" },
    gestureCandidate: null,
    undoCommands: [],
    redoCommands: [],
  }));

  private readonly editorUiState = getEditorUiState();

  constructor() {
    bindEditorUiStateCompositionReader((projectId) =>
      this.getProjectProjection(projectId)?.workingComposition ?? null,
    );
  }

  private archivePendingSaveForActiveProject(): void {
    const state = this.store.getState();
    const projection = state.projection;
    const operation = state.saveOperation;

    if (
      state.activeProjectId === null ||
      projection === null ||
      projection.projectId !== state.activeProjectId ||
      operation.state !== "pending" ||
      operation.projectId !== state.activeProjectId
    ) {
      return;
    }

    this.inactiveSaveSnapshots.set(state.activeProjectId, {
      projection,
      dirty: state.dirty,
      operation,
    });
  }

  getActiveProjectId(): string | null {
    return this.store.getState().activeProjectId;
  }

  getProjectProjection(
    projectId: string,
  ): EditorWorkingProjectCompositionProjection | null {
    const state = this.store.getState();

    return state.activeProjectId === projectId ? state.projection : null;
  }

  getProjectSourceMetadata(
    projectId: string,
    sourceId: string,
  ): SourceMediaMetadata | null {
    const state = this.store.getState();
    if (
      state.activeProjectId !== projectId ||
      !state.projectSourceIds.has(sourceId)
    ) {
      return null;
    }

    return state.sourceMetadataById.get(sourceId) ?? null;
  }

  setProjectSourceMetadata(
    projectId: string,
    collection: SourceMediaCollectionRuntimeProjection,
  ): boolean {
    const state = this.store.getState();
    if (
      state.activeProjectId !== projectId ||
      !["confirmed", "refreshing", "last_known"].includes(collection.state)
    ) {
      return false;
    }

    const sourceMetadataById = new Map(state.sourceMetadataById);
    let changed = false;
    for (const source of collection.sources) {
      if (!state.projectSourceIds.has(source.sourceId)) {
        continue;
      }

      const nextMetadata = deepFreeze(structuredClone(source.metadata));
      if (
        structurallyEqual(
          state.sourceMetadataById.get(source.sourceId),
          nextMetadata,
        )
      ) {
        continue;
      }

      sourceMetadataById.set(source.sourceId, nextMetadata);
      changed = true;
    }

    if (changed) {
      this.store.setState({ sourceMetadataById });
    }
    return true;
  }

  getDirtyState(projectId: string): boolean | null {
    const state = this.store.getState();

    return state.activeProjectId === projectId ? state.dirty : null;
  }

  getSaveOperationState(
    projectId: string,
  ): ProjectSaveOperationState | null {
    const state = this.store.getState();

    return state.activeProjectId === projectId ? state.saveOperation : null;
  }

  getSelectionContext(projectId: string): EditorSelection | null {
    const state = this.store.getState();

    return state.activeProjectId === projectId
      ? this.editorUiState.getCursor(projectId)?.selection ?? null
      : null;
  }

  getGestureCandidate(projectId: string): unknown | null {
    const state = this.store.getState();
    return state.activeProjectId === projectId &&
      state.gestureCandidate?.projectId === projectId
      ? state.gestureCandidate.candidate
      : null;
  }

  subscribeGestureCandidate(
    projectId: string,
    listener: (candidate: unknown | null) => void,
  ): () => void {
    let previousCandidate = this.getGestureCandidate(projectId);
    return this.store.subscribe(() => {
      const nextCandidate = this.getGestureCandidate(projectId);
      if (Object.is(previousCandidate, nextCandidate)) {
        return;
      }

      previousCandidate = nextCandidate;
      listener(nextCandidate);
    });
  }

  useProjectProjection(
    projectId: string,
  ): EditorWorkingProjectCompositionProjection | null {
    return useSyncExternalStore(
      (onStoreChange) =>
        this.subscribeProjectProjection(projectId, onStoreChange),
      () => this.getProjectProjection(projectId),
      () => this.getProjectProjection(projectId),
    );
  }

  subscribeProjectProjection(
    projectId: string,
    listener: () => void,
  ): () => void {
    let previousProjection = this.getProjectProjection(projectId);

    return this.store.subscribe(() => {
      const nextProjection = this.getProjectProjection(projectId);
      if (Object.is(previousProjection, nextProjection)) {
        return;
      }

      previousProjection = nextProjection;
      listener();
    });
  }

  useDirtyState(projectId: string): boolean | null {
    return useSyncExternalStore(
      (onStoreChange) => this.store.subscribe(onStoreChange),
      () => {
        const state = this.store.getState();
        return state.activeProjectId === projectId ? state.dirty : null;
      },
      () => {
        const state = this.store.getState();
        return state.activeProjectId === projectId ? state.dirty : null;
      },
    );
  }

  useSaveOperationState(projectId: string): ProjectSaveOperationState | null {
    return useSyncExternalStore(
      (onStoreChange) => this.store.subscribe(onStoreChange),
      () => this.getSaveOperationState(projectId),
      () => this.getSaveOperationState(projectId),
    );
  }

  useSelectionContext(projectId: string): EditorSelection | null {
    return this.editorUiState.useCursor(projectId)?.selection ?? null;
  }

  initializeFromProjectOpen(
    requestedProjectId: string,
    response: ProjectOpenTransportResponse,
  ): boolean {
    if (response.project_id !== requestedProjectId) {
      return false;
    }

    this.archivePendingSaveForActiveProject();

    const retainedSave = this.inactiveSaveSnapshots.get(response.project_id);
    const canRestoreRetainedSave =
      retainedSave?.projection.savedRevisionId === response.revision_id;
    const savedComposition = freezeComposition(response.composition);
    const projection = canRestoreRetainedSave
      ? retainedSave.projection
      : freezeProjection({
          projectId: response.project_id,
          savedRevisionId: response.revision_id,
          savedComposition,
          workingComposition: freezeComposition(response.composition),
          undoStack: [],
          redoStack: [],
        });

    this.store.setState({
      activeProjectId: response.project_id,
      projection,
      projectSourceIds: new Set(response.source_ids),
      sourceMetadataById: new Map(),
      dirty: canRestoreRetainedSave ? retainedSave.dirty : false,
      saveOperation: canRestoreRetainedSave
        ? retainedSave.operation
        : { state: "idle" },
      gestureCandidate: null,
      undoCommands: [],
      redoCommands: [],
    });

    this.inactiveSaveSnapshots.delete(response.project_id);

    return true;
  }

  clearProjectContext(projectId: string): boolean {
    const state = this.store.getState();
    if (
      state.activeProjectId !== projectId ||
      state.projection?.projectId !== projectId
    ) {
      return false;
    }

    this.store.setState({
      activeProjectId: null,
      projection: null,
      projectSourceIds: new Set(),
      sourceMetadataById: new Map(),
      dirty: false,
      saveOperation: { state: "idle" },
      gestureCandidate: null,
      undoCommands: [],
      redoCommands: [],
    });
    return true;
  }

  // 
  acceptCompositionEdit(
    projectId: string,
    nextComposition: ProjectCompositionConsistencyAggregate,
    command: CompositionEditCommand,
  ): void {
    const state = this.store.getState();
    const projection = state.projection;

    if (
      state.activeProjectId !== projectId ||
      projection === null ||
      projection.projectId !== projectId ||
      structurallyEqual(projection.workingComposition, nextComposition)
    ) {
      return;
    }

    const previousComposition = freezeComposition(projection.workingComposition);
    const workingComposition = freezeComposition(nextComposition);
    const undoStack = [
      ...projection.undoStack,
      previousComposition,
    ].slice(-MAX_HISTORY_ENTRIES);
    const undoCommands = [
      ...state.undoCommands,
      command,
    ].slice(-MAX_HISTORY_ENTRIES);
    const nextProjection = freezeProjection({
      ...projection,
      workingComposition,
      undoStack,
      redoStack: [],
    });

    this.store.setState({
      projection: nextProjection,
      dirty: !structurallyEqual(
        nextProjection.workingComposition,
        nextProjection.savedComposition,
      ),
      undoCommands,
      redoCommands: [],
    });
  }

  setGestureCandidate(projectId: string, candidate: unknown): boolean {
    const state = this.store.getState();

    if (state.activeProjectId !== projectId) {
      return false;
    }

    if (
      state.gestureCandidate?.projectId === projectId &&
      Object.is(state.gestureCandidate.candidate, candidate)
    ) {
      return true;
    }

    this.store.setState({
      gestureCandidate: { projectId, candidate },
    });

    return true;
  }

  // 
  clearGestureCandidate(projectId: string): void {
    const state = this.store.getState();

    if (
      state.activeProjectId !== projectId ||
      state.gestureCandidate?.projectId !== projectId
    ) {
      return;
    }

    this.store.setState({ gestureCandidate: null });
  }

  // 
  restoreHistoryCommand(
    projectId: string,
    direction: "undo" | "redo",
  ): boolean {
    const state = this.store.getState();
    const projection = state.projection;

    if (
      state.activeProjectId !== projectId ||
      projection === null ||
      projection.projectId !== projectId
    ) {
      return false;
    }

    if (direction === "undo") {
      if (projection.undoStack.length === 0) {
        return false;
      }

      const restoredComposition =
        projection.undoStack[projection.undoStack.length - 1];
      const undoStack = projection.undoStack.slice(0, -1);
      const redoStack = [
        ...projection.redoStack,
        projection.workingComposition,
      ].slice(-MAX_HISTORY_ENTRIES);
      const command = state.undoCommands[state.undoCommands.length - 1];
      const undoCommands = state.undoCommands.slice(0, -1);
      const redoCommands = [
        ...state.redoCommands,
        command,
      ].slice(-MAX_HISTORY_ENTRIES);
      const nextProjection = freezeProjection({
        ...projection,
        workingComposition: restoredComposition,
        undoStack,
        redoStack,
      });

      this.store.setState({
        projection: nextProjection,
        dirty: !structurallyEqual(
          nextProjection.workingComposition,
          nextProjection.savedComposition,
        ),
        undoCommands,
        redoCommands,
      });

      return true;
    }

    if (projection.redoStack.length === 0) {
      return false;
    }

    const restoredComposition =
      projection.redoStack[projection.redoStack.length - 1];
    const redoStack = projection.redoStack.slice(0, -1);
    const undoStack = [
      ...projection.undoStack,
      projection.workingComposition,
    ].slice(-MAX_HISTORY_ENTRIES);
    const command = state.redoCommands[state.redoCommands.length - 1];
    const redoCommands = state.redoCommands.slice(0, -1);
    const undoCommands = [
      ...state.undoCommands,
      command,
    ].slice(-MAX_HISTORY_ENTRIES);
    const nextProjection = freezeProjection({
      ...projection,
      workingComposition: restoredComposition,
      undoStack,
      redoStack,
    });

    this.store.setState({
      projection: nextProjection,
      dirty: !structurallyEqual(
        nextProjection.workingComposition,
        nextProjection.savedComposition,
      ),
      undoCommands,
      redoCommands,
    });

    return true;
  }

  applyAcceptedUpdate(
    projectId: string,
    nextComposition: ProjectCompositionConsistencyAggregate,
    selection: EditorSelection | null,
  ): boolean {
    const state = this.store.getState();
    const projection = state.projection;

    if (
      state.activeProjectId !== projectId ||
      projection === null ||
      projection.projectId !== projectId
    ) {
      return false;
    }

    const compositionChanged = !structurallyEqual(
      projection.workingComposition,
      nextComposition,
    );
    const currentSelection =
      this.editorUiState.getCursor(projectId)?.selection ?? null;
    const selectionChanged = !structurallyEqual(currentSelection, selection);
    if (!compositionChanged && !selectionChanged) {
      return this.editorUiState.setSelectionContext(projectId, selection);
    }

    const nextProjection = compositionChanged
      ? freezeProjection({
          ...projection,
          workingComposition: freezeComposition(nextComposition),
        })
      : projection;
    if (compositionChanged) {
      this.store.setState({
        projection: nextProjection,
        dirty: !structurallyEqual(
          nextProjection.workingComposition,
          nextProjection.savedComposition,
        ),
      });
    }

    if (!this.editorUiState.setSelectionContext(projectId, selection)) {
      this.store.setState(state);
      return false;
    }

    return true;
  }

  // 
  applyAcceptedCompositionUpdate(
    projectId: string,
    nextComposition: ProjectCompositionConsistencyAggregate,
    selection: EditorSelection | null,
  ): boolean {
    return this.applyAcceptedUpdate(projectId, nextComposition, selection);
  }

  beginSave(
    operationId: string,
  ): Extract<ProjectSaveOperationState, { state: "pending" }> | null {
    const state = this.store.getState();
    const projection = state.projection;

    if (
      state.activeProjectId === null ||
      projection === null ||
      projection.projectId !== state.activeProjectId ||
      state.saveOperation.state === "pending"
    ) {
      return null;
    }

    const pendingSave: Extract<
      ProjectSaveOperationState,
      { state: "pending" }
    > = {
      state: "pending",
      operationId,
      projectId: projection.projectId,
      expectedRevisionId: projection.savedRevisionId,
      submittedComposition: freezeComposition(projection.workingComposition),
    };

    this.store.setState({ saveOperation: pendingSave });

    return pendingSave;
  }

  // 
  reconcileSavedRevision(
    savedRevision: ProjectRevisionIdentityTransportResponse,
    submittedSnapshot: ProjectCompositionConsistencyAggregate,
  ): boolean {
    const state = this.store.getState();
    const projection = state.projection;

    if (
      state.activeProjectId !== savedRevision.project_id ||
      projection === null ||
      projection.projectId !== savedRevision.project_id
    ) {
      return false;
    }

    const currentMatchesSubmitted = structurallyEqual(
      projection.workingComposition,
      submittedSnapshot,
    );
    const nextProjection = freezeProjection({
      ...projection,
      savedRevisionId: savedRevision.revision_id,
      savedComposition: freezeComposition(submittedSnapshot),
    });

    this.store.setState({
      projection: nextProjection,
      dirty: !currentMatchesSubmitted,
      saveOperation: { state: "idle" },
    });

    return currentMatchesSubmitted;
  }

  // 
  reconcileSaveFailure(
    submitted: {
      projectId: string;
      operationId: string;
      expectedRevisionId: string;
      submittedComposition: ProjectCompositionConsistencyAggregate;
    },
    issue: Extract<ProjectSaveOperationState, { state: "failed" }>['issue'],
  ): boolean {
    const state = this.store.getState();
    const currentOperation =
      state.activeProjectId === submitted.projectId
        ? state.saveOperation
        : this.inactiveSaveSnapshots.get(submitted.projectId)?.operation;

    if (
      currentOperation?.state !== "pending" ||
      currentOperation.projectId !== submitted.projectId ||
      currentOperation.operationId !== submitted.operationId ||
      currentOperation.expectedRevisionId !== submitted.expectedRevisionId ||
      !structurallyEqual(
        currentOperation.submittedComposition,
        submitted.submittedComposition,
      )
    ) {
      return false;
    }

    const failedState: Extract<ProjectSaveOperationState, { state: "failed" }> = {
      state: "failed",
      projectId: submitted.projectId,
      operationId: submitted.operationId,
      expectedRevisionId: submitted.expectedRevisionId,
      submittedComposition: freezeComposition(submitted.submittedComposition),
      issue,
    };

    if (state.activeProjectId === submitted.projectId) {
      this.store.setState({ saveOperation: failedState, dirty: true });
      return true;
    }

    const archived = this.inactiveSaveSnapshots.get(submitted.projectId);
    if (archived === undefined) {
      return false;
    }
    this.inactiveSaveSnapshots.set(submitted.projectId, {
      ...archived,
      dirty: true,
      operation: failedState,
    });
    return true;
  }

  settleInactiveSaveOperation(projectId: string, operationId: string): void {
    const archived = this.inactiveSaveSnapshots.get(projectId);
    if (
      archived?.operation.state === "pending" &&
      archived.operation.operationId === operationId
    ) {
      this.inactiveSaveSnapshots.delete(projectId);
    }
  }
}

// 
