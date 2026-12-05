import type { PersonalProjectLibraryItemProjection } from "../../state/browserState";

function compareStableText(left: string, right: string): number {
  if (left < right) {
    return -1;
  }

  if (left > right) {
    return 1;
  }

  return 0;
}

function sortConfirmedProjects(
  projects: PersonalProjectLibraryItemProjection[],
  sortDirection: "asc" | "desc",
): PersonalProjectLibraryItemProjection[] {
  return projects.slice().sort((left, right) => {
    const leftTime = Date.parse(left.modifiedAtUtc);
    const rightTime = Date.parse(right.modifiedAtUtc);
    const timeOrder =
      sortDirection === "desc" ? rightTime - leftTime : leftTime - rightTime;

    return timeOrder || compareStableText(left.projectId, right.projectId);
  });
}

export function filterAndSortConfirmedProjects(
  projects: readonly PersonalProjectLibraryItemProjection[],
  searchText: string,
  sortDirection: "asc" | "desc",
): PersonalProjectLibraryItemProjection[] {
  const normalizedSearch = searchText.trim().toLowerCase();
  const matches = projects.filter(
    (project) =>
      normalizedSearch.length === 0 ||
      project.name.toLowerCase().includes(normalizedSearch),
  );
  return sortConfirmedProjects(matches, sortDirection);
}
