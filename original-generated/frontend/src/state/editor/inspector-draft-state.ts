import { useSyncExternalStore } from "react";
import { create } from "zustand";
import type {
  EditorInspectorDraft,
  EditorInspectorDraftProjection,
  InspectorDraftState as InspectorDraftStateContract,
  SrtCaptionImportDraft,
} from "../browserState";

interface SrtImportDraftStore {
  byProjectId: ReadonlyMap<string, SrtCaptionImportDraft>;
}

function haveSameFieldErrors(
  left: Record<string, string>,
  right: Record<string, string>,
): boolean {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key) => left[key] === right[key])
  );
}

function targetsSameDraft(
  current: EditorInspectorDraft,
  target: EditorInspectorDraft,
): boolean {
  if (current.kind !== target.kind) {
    return false;
  }

  switch (current.kind) {
    case "project":
      return (
        target.kind === "project" && current.projectId === target.projectId
      );
    case "visual_clip":
    case "audio_clip":
    case "caption":
      return (
        target.kind === current.kind &&
        current.projectId === target.projectId &&
        current.clipId === target.clipId
      );
    case "effect":
      return (
        target.kind === "effect" &&
        current.projectId === target.projectId &&
        current.clipId === target.clipId &&
        current.effectEntryId === target.effectEntryId
      );
    case "transition":
      return (
        target.kind === "transition" &&
        current.projectId === target.projectId &&
        current.transitionId === target.transitionId
      );
  }
}

export class InspectorDraftState implements InspectorDraftStateContract {
  private readonly projectionStore = create<EditorInspectorDraftProjection>()(
    () => ({
      draft: null,
      fieldErrors: {},
    }),
  );

  private readonly srtImportDraftStore = create<SrtImportDraftStore>()(() => ({
    byProjectId: new Map<string, SrtCaptionImportDraft>(),
  }));

  readonly getProjection = (): EditorInspectorDraftProjection =>
    this.projectionStore.getState();

  readonly subscribeProjection = (listener: () => void): (() => void) =>
    this.projectionStore.subscribe((projection, previousProjection) => {
      if (projection !== previousProjection) {
        listener();
      }
    });

  readonly useProjection = (): EditorInspectorDraftProjection =>
    useSyncExternalStore(
      this.subscribeProjection,
      this.getProjection,
      this.getProjection,
    );

  readonly getSrtImportDraft = (
    projectId: string,
  ): SrtCaptionImportDraft | null =>
    this.srtImportDraftStore.getState().byProjectId.get(projectId) ?? null;

  readonly subscribeSrtImportDraft = (
    projectId: string,
    listener: () => void,
  ): (() => void) => {
    let previousDraft = this.getSrtImportDraft(projectId);

    return this.srtImportDraftStore.subscribe((state) => {
      const nextDraft = state.byProjectId.get(projectId) ?? null;
      if (nextDraft !== previousDraft) {
        previousDraft = nextDraft;
        listener();
      }
    });
  };

  readonly useSrtImportDraft = (
    projectId: string,
  ): SrtCaptionImportDraft | null =>
    useSyncExternalStore(
      (listener) => this.subscribeSrtImportDraft(projectId, listener),
      () => this.getSrtImportDraft(projectId),
      () => this.getSrtImportDraft(projectId),
    );

  // 
  setInspectorDraft(
    draft: EditorInspectorDraft,
    fieldErrors?: Record<string, string>,
  ): void {
    const current = this.projectionStore.getState();
    const nextFieldErrors =
      fieldErrors === undefined ? {} : { ...fieldErrors };

    if (
      current.draft === draft &&
      haveSameFieldErrors(current.fieldErrors, nextFieldErrors)
    ) {
      return;
    }

    this.projectionStore.setState({
      draft,
      fieldErrors: nextFieldErrors,
    });
  }

  // 
  clearInspectorDraft(target: EditorInspectorDraft): void {
    const current = this.projectionStore.getState().draft;

    if (current === null || !targetsSameDraft(current, target)) {
      return;
    }

    this.projectionStore.setState({
      draft: null,
      fieldErrors: {},
    });
  }

  // 
  setSrtFile(projectId: string, file: File | null): void {
    const currentState = this.srtImportDraftStore.getState();
    const currentDraft = currentState.byProjectId.get(projectId);

    if (
      (currentDraft === undefined && file === null) ||
      (currentDraft !== undefined && currentDraft.file === file)
    ) {
      return;
    }

    const nextDraft: SrtCaptionImportDraft =
      currentDraft === undefined
        ? { projectId, file, content: "" }
        : { ...currentDraft, file };

    const byProjectId = new Map(currentState.byProjectId);
    byProjectId.set(projectId, nextDraft);
    this.srtImportDraftStore.setState({ byProjectId });
  }

  // 
  setSrtContent(projectId: string, content: string): void {
    const currentState = this.srtImportDraftStore.getState();
    const currentDraft = currentState.byProjectId.get(projectId);

    if (
      (currentDraft === undefined && content === "") ||
      (currentDraft !== undefined && currentDraft.content === content)
    ) {
      return;
    }

    const nextDraft: SrtCaptionImportDraft =
      currentDraft === undefined
        ? { projectId, file: null, content }
        : { ...currentDraft, content };

    const byProjectId = new Map(currentState.byProjectId);
    byProjectId.set(projectId, nextDraft);
    this.srtImportDraftStore.setState({ byProjectId });
  }
}
