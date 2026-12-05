import assert from "node:assert/strict";
import test from "node:test";

import type { PersonalProjectLibraryItemProjection } from "../frontend/src/state/browserState.ts";
import { filterAndSortConfirmedProjects } from "../frontend/src/components/library/project-library-projection.ts";

// These rows are deterministic confirmed-query projections for the presentation test;
// only search and ordering are test inputs, while production collection authority stays server-side.
test("project search trims and folds case while sorting by persisted modification time", () => {
  const projects: PersonalProjectLibraryItemProjection[] = [
    {
      projectId: "b",
      name: "Ocean Montage",
      modifiedAtUtc: "2026-02-02T00:00:00.000Z",
      durationSeconds: 0,
      resolution: { width: 1280, height: 720 },
      frameRate: 30,
    },
    {
      projectId: "a",
      name: "ocean at dusk",
      modifiedAtUtc: "2026-02-01T00:00:00.000Z",
      durationSeconds: 12,
      resolution: { width: 1280, height: 720 },
      frameRate: 25,
    },
    {
      projectId: "c",
      name: "Mountain Reel",
      modifiedAtUtc: "2026-02-03T00:00:00.000Z",
      durationSeconds: 8,
      resolution: { width: 1280, height: 720 },
      frameRate: 24,
    },
  ];

  assert.deepEqual(
    filterAndSortConfirmedProjects(projects, "  OCEAN ", "desc").map(
      (project) => project.projectId,
    ),
    ["b", "a"],
  );
  assert.deepEqual(
    filterAndSortConfirmedProjects(projects, "", "asc").map(
      (project) => project.projectId,
    ),
    ["a", "b", "c"],
  );
});
