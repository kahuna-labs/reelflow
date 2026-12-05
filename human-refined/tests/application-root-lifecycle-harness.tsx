import * as React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";

import {
  ApplicationRoot,
  useApplicationRuntime,
  type ApplicationRuntimeProviderValue,
} from "../frontend/src/application/application-root";
import { AccountIdentityProjectionState } from "../frontend/src/state/browserState";
import { EditorCompositionState_RS } from "../frontend/src/state/editor/editor-composition-state-root";
import { EditorUiState_RY } from "../frontend/src/state/editor/editor-ui-state-root";
import { ProjectFrameRate } from "../frontend/src/types/domain";

const cleanupCounts: Record<string, number> = { first: 0, second: 0 };
let runtime: ApplicationRuntimeProviderValue | null = null;

function FirstComposition(): React.ReactElement {
  runtime = useApplicationRuntime();
  React.useEffect(() => () => {
    cleanupCounts.first += 1;
  }, []);
  return <main data-composition="first">first composition</main>;
}

function SecondComposition(): React.ReactElement {
  runtime = useApplicationRuntime();
  React.useEffect(() => () => {
    cleanupCounts.second += 1;
  }, []);
  return <main data-composition="second">second composition</main>;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function composition(Application: React.ComponentType): {
  Application: React.ComponentType;
} {
  return { Application };
}

async function run(): Promise<void> {
  const rootElement = document.getElementById("root");
  const output = document.getElementById("result");
  assert(rootElement !== null && output !== null, "Harness DOM is incomplete.");

  const root = createRoot(rootElement);
  ApplicationRoot.initialize();
  flushSync(() => root.render(
    <ApplicationRoot composition={composition(FirstComposition)} />,
  ));
  assert(runtime !== null, "Configured composition did not receive the root runtime.");
  const originalRuntime = runtime;

  assert(
    runtime.authSessionState.getState().state === AccountIdentityProjectionState.Unresolved,
    "Root initialization fabricated an authenticated identity.",
  );
  assert(runtime.projectLibraryProjectionState.getState() === null, "Library projection was not initialized.");
  assert(runtime.projectLibraryUiState.getSnapshot().view_mode === "grid", "Library UI state was not initialized.");
  assert(runtime.editorCompositionState === EditorCompositionState_RS, "Root created a duplicate editor composition state.");
  assert(runtime.editorUiState === EditorUiState_RY, "Root created a duplicate editor UI state.");
  assert(runtime.editorCompositionState.getActiveProjectId() === null, "Editor project context was not initially empty.");
  assert(runtime.editorUiState.getView("absent-project") === null, "Editor UI state was not initially empty.");
  assert(runtime.inspectorDraftState.getProjection().draft === null, "Inspector draft state was not initialized.");
  assert(runtime.templateProjectionState.getState().selectedTemplate.state === "unresolved", "Template state was not initialized.");
  assert(runtime.packageTransferState.getState().state === "idle", "Package transfer state was not initialized.");

  const identity = {
    state: AccountIdentityProjectionState.Authenticated,
    identity: { accountId: "lifecycle-account", email: "lifecycle@example.test" },
  } as const;
  runtime.authSessionState.setState(identity, true);
  runtime.projectLibraryProjectionState.setState({
    accountId: "lifecycle-account",
    state: "confirmed",
    projects: [],
  }, true);
  runtime.projectLibraryUiState.setSearchText("temporary filter");
  runtime.templateProjectionState.setState({
    choices: {
      accountId: "lifecycle-account",
      page: 1,
      pageSize: 20,
      state: "confirmed",
      choices: [],
    },
    selectedTemplate: { requestedTemplateId: null, state: "unresolved" },
  }, true);
  runtime.packageTransferState.setState({ state: "ready", projectId: "project-a" }, true);
  runtime.queryClient.setQueryData(["root lifecycle"], "temporary query result");

  const projectComposition = {
    canvas: {
      width: 1280 as const,
      height: 720 as const,
      backgroundColor: { red: 0, green: 0, blue: 0 },
    },
    frameRate: ProjectFrameRate.F25,
    tracks: [],
    clips: [],
    transitions: [],
  };
  const openResponse = {
    project_id: "project-a",
    name: "Lifecycle project",
    revision_id: "revision-a",
    composition: projectComposition,
    source_ids: [],
  };
  assert(
    runtime.editorCompositionState.initializeFromProjectOpen("project-a", openResponse),
    "Complete project response was not accepted.",
  );
  runtime.editorUiState.initializeProjectView("project-a");

  history.pushState({}, "", "/projects/project-a");
  flushSync(() => root.render(
    <ApplicationRoot composition={composition(SecondComposition)} />,
  ));
  assert(document.querySelector('[data-composition="second"]') !== null, "Changed composition was not rendered.");
  assert(cleanupCounts.first === 1, "Changing composition did not clean up the previous descendant.");

  ApplicationRoot.reassessComposition();
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert(location.pathname === "/", "Root reassessment did not reset navigation.");
  assert(runtime.authSessionState.getState() === identity, "Root reassessment replaced the confirmed identity snapshot.");
  assert(runtime.projectLibraryProjectionState.getState() === null, "Root reassessment retained stale collection data.");
  assert(runtime.projectLibraryUiState.search_text === "", "Root reassessment retained local library filtering.");
  assert(runtime.templateProjectionState.getState().choices === null, "Root reassessment retained template projection data.");
  assert(runtime.packageTransferState.getState().state === "idle", "Root reassessment retained package transfer state.");
  assert(runtime.queryClient.getQueryCache().getAll().length === 0, "Root reassessment retained query cache data.");
  assert(runtime.editorCompositionState.getActiveProjectId() === "project-a", "Root reassessment cleared confirmed project context.");
  assert(runtime.editorUiState.getView("project-a") !== null, "Root reassessment cleared confirmed project view state.");

  const releasedQueryClient = runtime.queryClient;
  const descendantCleanupsBeforeUnmount = cleanupCounts.second;
  root.unmount();
  assert(cleanupCounts.second > descendantCleanupsBeforeUnmount, "Root unmount did not run descendant cleanup.");
  assert(releasedQueryClient.getQueryCache().getAll().length === 0, "Root unmount did not clear its query client.");

  ApplicationRoot.initialize();
  const secondRootElement = document.createElement("div");
  document.body.append(secondRootElement);
  const secondRoot = createRoot(secondRootElement);
  flushSync(() => secondRoot.render(
    <ApplicationRoot composition={composition(FirstComposition)} />,
  ));
  assert(runtime !== originalRuntime, "Unmount did not release the root runtime reference.");
  assert(runtime.queryClient !== releasedQueryClient, "Remount reused the released query client.");
  secondRoot.unmount();

  output.dataset.status = "passed";
  output.textContent = JSON.stringify({
    initialized: true,
    reassessed: true,
    identityPreserved: true,
    projectContextPreserved: true,
    descendantCleanup: true,
    runtimeReleased: true,
  });
}

void run().catch((error: unknown) => {
  const output = document.getElementById("result");
  if (output !== null) {
    output.dataset.status = "failed";
    output.textContent = error instanceof Error ? error.stack ?? error.message : String(error);
  }
});
