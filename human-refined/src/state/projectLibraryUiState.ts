export interface ProjectLibraryUiState {
  view_mode: "grid" | "list";
  search_text: string;
  sort_key: "modified_at_utc";
  sort_direction: "asc" | "desc";
  project_name: string;
  source_project_id: string | null;

  setSearchText(value: string): void;
  setViewMode(value: "grid" | "list"): void;
  setSortOrder(value: {
    sort_key: "modified_at_utc";
    sort_direction: "asc" | "desc";
  }): void;
}
