import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router-dom";
import { createStore, type StoreApi } from "zustand/vanilla";

import type {
  AuthenticatedAccountIdentityProjection,
  PortablePackageTransferRuntimeProjection,
  PersonalProjectCollectionRuntimeProjection,
  SelectedTemplateRuntimeProjection,
  TemplateChoicePageRuntimeProjection,
} from "../state/browserState";
import { AccountIdentityProjectionState } from "../state/browserState";
import type { EditorCompositionState } from "../state/editor/editor-composition-state";
import type { EditorUiState } from "../state/editor/editor-ui-state";
import { EditorCompositionState_RS } from "../state/editor/editor-composition-state-root";
import { getEditorUiState } from "../state/editor/editor-ui-state-root";
import { InspectorDraftState } from "../state/editor/inspector-draft-state";
import { ProjectLibraryUiState } from "../state/library/project-library-ui-state";

interface TemplateProjectionSnapshot {
  choices: TemplateChoicePageRuntimeProjection | null;
  selectedTemplate: SelectedTemplateRuntimeProjection;
}

export interface ApplicationRuntimeProviderValue {
  queryClient: QueryClient;
  authSessionState: StoreApi<AuthenticatedAccountIdentityProjection>;
  projectLibraryProjectionState: StoreApi<PersonalProjectCollectionRuntimeProjection | null>;
  projectLibraryUiState: ProjectLibraryUiState;
  editorCompositionState: EditorCompositionState;
  editorUiState: EditorUiState;
  inspectorDraftState: InspectorDraftState;
  templateProjectionState: StoreApi<TemplateProjectionSnapshot>;
  packageTransferState: StoreApi<PortablePackageTransferRuntimeProjection>;
}

/**
 * Supplies the configured account, library, and editor tree after the root has
 * established its shared stores and query client. Route and presentation
 * choices remain owned by the supplied application composition.
 */
export interface ConfiguredApplicationComposition {
  Application: React.ComponentType;
}

export interface ApplicationRootProps {
  composition?: ConfiguredApplicationComposition;
}

export const ApplicationRuntimeContext =
  React.createContext<ApplicationRuntimeProviderValue | null>(null);

export function useApplicationRuntime(): ApplicationRuntimeProviderValue {
  const runtime = React.useContext(ApplicationRuntimeContext);
  if (runtime === null) {
    throw new Error(
      "Application runtime is only available inside ApplicationRoot.",
    );
  }
  return runtime;
}

function createApplicationRootRuntime(): ApplicationRuntimeProviderValue {
  const queryClient = new QueryClient();

  return {
    queryClient,
    authSessionState: createStore<AuthenticatedAccountIdentityProjection>(
      () => ({
        state: AccountIdentityProjectionState.Unresolved,
      }),
    ),
    projectLibraryProjectionState: createStore<
      PersonalProjectCollectionRuntimeProjection | null
    >(() => null),
    projectLibraryUiState: new ProjectLibraryUiState(),
    editorCompositionState: EditorCompositionState_RS,
    editorUiState: getEditorUiState(),
    inspectorDraftState: new InspectorDraftState(),
    templateProjectionState: createStore<TemplateProjectionSnapshot>(
      () => ({
        choices: null,
        selectedTemplate: {
          requestedTemplateId: null,
          state: "unresolved",
        },
      }),
    ),
    packageTransferState: createStore<PortablePackageTransferRuntimeProjection>(
      () => ({
        state: "idle",
      }),
    ),
  };
}

let applicationRootRuntime: ApplicationRuntimeProviderValue | null = null;
const applicationRootReassessments = new Set<() => void>();

function getApplicationRootRuntime(): ApplicationRuntimeProviderValue {
  applicationRootRuntime ??= createApplicationRootRuntime();
  return applicationRootRuntime;
}

export function initializeApplicationRoot(): void {
  getApplicationRootRuntime();
}

function resetRootTransientState(
  runtime: ApplicationRuntimeProviderValue,
): void {
  runtime.queryClient.clear();
  runtime.projectLibraryProjectionState.setState(null, true);
  runtime.projectLibraryUiState.reset();
  runtime.templateProjectionState.setState(
    {
      choices: null,
      selectedTemplate: {
        requestedTemplateId: null,
        state: "unresolved",
      },
    },
    true,
  );
  runtime.packageTransferState.setState({ state: "idle" }, true);
}

export function reassessApplicationRootComposition(): void {
  resetRootTransientState(getApplicationRootRuntime());

  if (typeof window !== "undefined") {
    window.history.replaceState(window.history.state, "", "/");
    window.dispatchEvent(new PopStateEvent("popstate"));
  }

  for (const reassess of applicationRootReassessments) {
    reassess();
  }
}

function releaseApplicationRootRuntime(
  runtime: ApplicationRuntimeProviderValue,
): void {
  if (applicationRootRuntime !== runtime) {
    return;
  }

  runtime.queryClient.clear();
  applicationRootRuntime = null;
}

function renderApplicationTree(
  composition: ConfiguredApplicationComposition | undefined,
): React.ReactNode {
  if (composition === undefined) {
    return (
      <main role="alert" aria-labelledby="application-composition-error">
        <h1 id="application-composition-error">
          Application composition unavailable
        </h1>
        <p>
          The account, project library, and editor screens are not configured.
        </p>
      </main>
    );
  }

  return <ConfiguredApplicationTree composition={composition} />;
}

function ConfiguredApplicationTree({
  composition,
}: {
  composition: ConfiguredApplicationComposition;
}): React.ReactElement {
  const Application = composition.Application;
  return <Application />;
}

function renderComposition(
  composition: ConfiguredApplicationComposition | undefined,
): React.ReactNode {
  return renderApplicationTree(composition);
}

function ApplicationRootView({
  composition,
}: ApplicationRootProps): React.ReactElement {
  /*  Root-owned state slots are initialized once without fabricating confirmed server data. */
  const [runtime] = React.useState(getApplicationRootRuntime);
  const [routerGeneration, setRouterGeneration] = React.useState(0);

  React.useEffect(
    () => {
      const reassess = () => setRouterGeneration((generation) => generation + 1);
      applicationRootReassessments.add(reassess);
      return () => {
        applicationRootReassessments.delete(reassess);
        releaseApplicationRootRuntime(runtime);
      };
    },
    [runtime],
  );

  return (
    <QueryClientProvider client={runtime.queryClient}>
      <ApplicationRuntimeContext.Provider value={runtime}>
        <BrowserRouter key={routerGeneration} basename={import.meta.env?.BASE_URL}>
          {renderComposition(composition)}
        </BrowserRouter>
      </ApplicationRuntimeContext.Provider>
    </QueryClientProvider>
  );
}

export const ApplicationRoot: React.ComponentType<ApplicationRootProps> & {
  initialize(): void;
  reassessComposition(): void;
} =
  Object.assign(ApplicationRootView, {
    initialize: initializeApplicationRoot,
    reassessComposition: reassessApplicationRootComposition,
  });

/*  */
