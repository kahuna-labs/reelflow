import { useSyncExternalStore } from "react";
import { create } from "zustand";
import type { ProjectLibraryUiState as ProjectLibraryUiStateContract } from "../browserState";

type ProjectLibraryUiStateSnapshot = Pick<
  ProjectLibraryUiStateContract,
  | "view_mode"
  | "search_text"
  | "sort_key"
  | "sort_direction"
  | "project_name"
  | "source_project_id"
>;

export class ProjectLibraryUiState implements ProjectLibraryUiStateContract {
  private readonly initialSnapshot: ProjectLibraryUiStateSnapshot = Object.freeze({
    view_mode: "grid",
    search_text: "",
    sort_key: "modified_at_utc",
    sort_direction: "desc",
    project_name: "",
    source_project_id: null,
  });

  private readonly store = create<ProjectLibraryUiStateSnapshot>(() =>
    this.initialSnapshot,
  );

  get view_mode(): ProjectLibraryUiStateContract["view_mode"] {
    return this.store.getState().view_mode;
  }

  set view_mode(value: ProjectLibraryUiStateContract["view_mode"]) {
    this.setViewMode(value);
  }

  get search_text(): string {
    return this.store.getState().search_text;
  }

  set search_text(value: string) {
    this.setSearchText(value);
  }

  get sort_key(): ProjectLibraryUiStateContract["sort_key"] {
    return this.store.getState().sort_key;
  }

  set sort_key(value: ProjectLibraryUiStateContract["sort_key"]) {
    const current = this.store.getState();
    if (current.sort_key === value) return;
    this.replace({ ...current, sort_key: value });
  }

  get sort_direction(): ProjectLibraryUiStateContract["sort_direction"] {
    return this.store.getState().sort_direction;
  }

  set sort_direction(value: ProjectLibraryUiStateContract["sort_direction"]) {
    const current = this.store.getState();
    if (current.sort_direction === value) return;
    this.replace({ ...current, sort_direction: value });
  }

  get project_name(): string {
    return this.store.getState().project_name;
  }

  set project_name(value: string) {
    const current = this.store.getState();
    if (current.project_name === value) return;
    this.replace({ ...current, project_name: value });
  }

  get source_project_id(): string | null {
    return this.store.getState().source_project_id;
  }

  set source_project_id(value: string | null) {
    const current = this.store.getState();
    if (current.source_project_id === value) return;
    this.replace({ ...current, source_project_id: value });
  }

  // 
  setSearchText(value: string): void {
    const current = this.store.getState();
    if (current.search_text === value) return;
    this.replace({ ...current, search_text: value });
  }

  // 
  setViewMode(value: ProjectLibraryUiStateContract["view_mode"]): void {
    const current = this.store.getState();
    if (current.view_mode === value) return;
    this.replace({ ...current, view_mode: value });
  }

  // 
  setSortOrder(value: {
    sort_key: "modified_at_utc";
    sort_direction: ProjectLibraryUiStateContract["sort_direction"];
  }): void {
    const current = this.store.getState();
    if (
      current.sort_key === value.sort_key &&
      current.sort_direction === value.sort_direction
    ) {
      return;
    }
    this.replace({
      ...current,
      sort_key: value.sort_key,
      sort_direction: value.sort_direction,
    });
  }

  reset(): void {
    this.replace({ ...this.initialSnapshot });
  }

  getSnapshot(): Readonly<ProjectLibraryUiStateSnapshot> {
    return this.store.getState();
  }

  subscribe(listener: () => void): () => void {
    return this.store.subscribe(() => listener());
  }

  private replace(next: ProjectLibraryUiStateSnapshot): void {
    this.store.setState(Object.freeze(next), true);
  }
}

export function useProjectLibraryUiStateSnapshot(
  state: ProjectLibraryUiState,
): Readonly<ProjectLibraryUiStateSnapshot> {
  return useSyncExternalStore(
    (onStoreChange) => state.subscribe(onStoreChange),
    () => state.getSnapshot(),
    () => state.getSnapshot(),
  );
}
