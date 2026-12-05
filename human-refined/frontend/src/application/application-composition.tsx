import { IconButton } from "../components/shared/icon-button";
import { RefreshCw } from "lucide-react";
import * as React from "react";
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom";

import { AccountAccessInterface } from "../api/account/account-access-interface";
import { MediaAssetInterface } from "../api/media/media-asset-interface";
import {
  ProductionCancellationInterface,
} from "../api/production/production-cancellation-interface";
import { ProductionSubmissionInterface } from "../api/production/production-submission-interface";
import { PortableProjectPackageInterface } from "../api/projects/portable-project-package-interface";
import { ProjectLibraryInterface } from "../api/projects/project-library-interface";
import { ProjectRevisionIdentityInterface } from "../api/projects/project-revision-identity-interface";
import { ProjectSaveInterface } from "../api/projects/project-save-interface";
import { SharedRestApiClient } from "../api/shared-rest-api-client";
import { TemplateLifecycleInterface } from "../api/templates/template-lifecycle-interface";
import { useApplicationRuntime } from "./application-root";
import type { ApplicationRuntimeProviderValue } from "./application-root";
import { AccountAccessFormState } from "../state/account/account-access-form-state";
import { AuthenticationIdentityProjectionBoundary } from "../state/authentication/authentication-identity-projection-boundary";
import {
  AccountIdentityProjectionState,
  type AuthenticatedAccountIdentityProjection,
} from "../state/browserState";
import type { IEditorCanvasPreview } from "../contracts/editor";
import type { BrowserRuntimeIssue } from "../contracts/httpTransport";
import type { PersonalProjectLibraryProps } from "../components/library/personal-project-library";
import { PersonalProjectLibrary } from "../components/library/personal-project-library";
import { PersonalAccountFormAccessEntry } from "../components/account/personal-account-form-access-entry";
import { PersonalAccountFormRootAction } from "../components/account/personal-account-form-root-action";
import { BrowserRuntimeEditor, createPreNavigationProjectOpenRuntime } from "../components/editor/browser-runtime-editor";
import { ProductionPanel } from "../components/editor/production/production-panel";
import { AudioMixController } from "../controllers/editor/audio-mix-controller";
import { CaptionEditingController } from "../controllers/editor/caption-editing-controller";
import { CompositionAuthoringController } from "../controllers/editor/composition-authoring-controller";
import { CompositionPreviewController } from "../controllers/editor/composition-preview-controller";
import { EffectStackController } from "../controllers/editor/effect-stack-controller";
import { TransitionEditingController } from "../controllers/editor/transition-editing-controller";
import { ProductionCancellationMutation } from "../mutations/production/production-cancellation-mutation";
import { ProductionJobSubmissionMutation } from "../mutations/production/production-job-submission-mutation";
import { ProductionHistoryQuery } from "../queries/production/production-history-query";
import { ProductionStatusQuery } from "../queries/production/production-status-query";
import { SourceMediaCollectionQuery } from "../queries/media/source-media-collection-query";
import { SourceWaveformQuery } from "../queries/media/source-waveform-query";
import { ProjectOpenQuery } from "../queries/projects/project-open-query";
import { ProductionArtifactDownloadService } from "../services/production/production-artifact-download-service";
import { buildApiUrl, getRuntimeConfig } from "../config/runtimeConfig";

/**
 * Canonical browser route graph. Project IDs are the only URL-backed scope;
 * all other project data is accepted from protected server reads.
 */
export const APPLICATION_ROUTE_REGISTRY = {
  accountEntry: {
    path: "/",
    parent: "ApplicationComposition",
    gate: "resolve-session",
    requiredInputs: [],
    fallback: "retry-identity-read",
  },
  projectLibrary: {
    path: "/projects",
    parent: "ApplicationComposition",
    gate: "confirmed-account-identity",
    requiredInputs: ["accountId"],
    fallback: "account-entry",
  },
  projectEditor: {
    path: "/projects/:projectId",
    parent: "ApplicationComposition",
    gate: "complete-matching-protected-project-open",
    requiredInputs: ["accountId", "projectId"],
    fallback: "retry-project-open-or-project-library",
  },
  notFound: {
    path: "*",
    parent: "ApplicationComposition",
    gate: "none",
    requiredInputs: [],
    fallback: "account-entry-link",
  },
} as const;

export const APPLICATION_ROUTE_PATHS = {
  accountEntry: APPLICATION_ROUTE_REGISTRY.accountEntry.path,
  projectLibrary: APPLICATION_ROUTE_REGISTRY.projectLibrary.path,
  projectEditor: APPLICATION_ROUTE_REGISTRY.projectEditor.path,
  notFound: APPLICATION_ROUTE_REGISTRY.notFound.path,
} as const;

export function projectEditorPath(projectId: string): string {
  if (projectId.length === 0) {
    throw new TypeError("A project ID is required to open the editor route.");
  }

  return `${APPLICATION_ROUTE_PATHS.projectLibrary}/${encodeURIComponent(projectId)}`;
}

function canonicalProjectEditorPath(pathname: unknown): string | null {
  if (typeof pathname !== "string") {
    return null;
  }

  const segments = pathname.split("/");
  if (segments.length !== 3 || segments[0] !== "" || segments[1] !== "projects") {
    return null;
  }

  let projectId: string;
  try {
    projectId = decodeURIComponent(segments[2] ?? "");
  } catch {
    return null;
  }

  if (projectId.length === 0 || projectId.includes("/")) {
    return null;
  }

  return projectEditorPath(projectId);
}

function postLoginDestination(locationState: unknown): string {
  if (typeof locationState !== "object" || locationState === null) {
    return APPLICATION_ROUTE_PATHS.projectLibrary;
  }

  const returnTo = (locationState as { returnTo?: unknown }).returnTo;
  return (
    canonicalProjectEditorPath(returnTo) ??
    APPLICATION_ROUTE_PATHS.projectLibrary
  );
}

function protectedRouteReturnState(pathname: string): { returnTo?: string } {
  const returnTo = canonicalProjectEditorPath(pathname);
  return returnTo === null ? {} : { returnTo };
}

interface ApplicationServices {
  accountAccess: AccountAccessInterface;
  projectLibraryInterface: ProjectLibraryInterface;
  templateLifecycleInterface: TemplateLifecycleInterface;
  portableProjectPackageInterface: PortableProjectPackageInterface;
  projectOpenQuery: ProjectOpenQuery;
  presentationRef: React.MutableRefObject<IEditorCanvasPreview | null>;
  browserRuntimeEditor: ReturnType<typeof createPreNavigationProjectOpenRuntime>["browserRuntimeEditor"];
}

function issueFrom(error: unknown): BrowserRuntimeIssue {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return {
      code: error.code,
      message: error.message,
      ...("correlationId" in error && typeof error.correlationId === "string"
        ? { correlationId: error.correlationId }
        : {}),
      ...("requestId" in error && typeof error.requestId === "string"
        ? { requestId: error.requestId }
        : {}),
      ...("httpStatus" in error && typeof error.httpStatus === "number"
        ? { httpStatus: error.httpStatus }
        : {}),
    };
  }

  return {
    code: "identity_read_failed",
    message: "The account session could not be confirmed.",
  };
}

function useIdentityProjection(
  runtime: ApplicationRuntimeProviderValue,
): AuthenticatedAccountIdentityProjection {
  return React.useSyncExternalStore(
    (listener) => runtime.authSessionState.subscribe(listener),
    () => runtime.authSessionState.getState(),
    () => runtime.authSessionState.getState(),
  );
}

function createServices(
  runtime: ApplicationRuntimeProviderValue,
  apiClient: SharedRestApiClient,
  readIdentityProjection: () => AuthenticatedAccountIdentityProjection,
  presentationRef: React.MutableRefObject<IEditorCanvasPreview | null>,
): ApplicationServices {
  const accountAccess = new AccountAccessInterface(apiClient);
  const projectLibraryInterface = new ProjectLibraryInterface(apiClient);
  const templateLifecycleInterface = new TemplateLifecycleInterface(apiClient);
  const portableProjectPackageInterface = new PortableProjectPackageInterface(apiClient);
  const mediaAssetInterface = new MediaAssetInterface(apiClient);

  const compositionState = runtime.editorCompositionState;
  const editorUiState = runtime.editorUiState;
  const inspectorDraftState = runtime.inspectorDraftState;
  const compositionAuthoringController = new CompositionAuthoringController(
    compositionState,
    editorUiState,
  );
  const audioMixController = new AudioMixController(
    compositionAuthoringController,
    compositionState,
    editorUiState,
  );
  const previewPresenter: IEditorCanvasPreview = {
    presentCompositionPixels(pixels): void {
      presentationRef.current?.presentCompositionPixels(pixels);
    },
    reportPresentationIssue(issue): void {
      presentationRef.current?.reportPresentationIssue(issue);
    },
  };
  const compositionPreviewController = new CompositionPreviewController(
    audioMixController,
    compositionState,
    editorUiState,
    mediaAssetInterface,
    previewPresenter,
  );
  const captionEditingController = new CaptionEditingController(
    compositionAuthoringController,
    compositionState,
    editorUiState,
    inspectorDraftState,
    compositionPreviewController,
  );
  const effectStackController = new EffectStackController(
    compositionAuthoringController,
    compositionPreviewController,
    inspectorDraftState,
    compositionState,
    editorUiState,
  );
  const transitionEditingController = new TransitionEditingController(
    compositionState,
    compositionAuthoringController,
    compositionPreviewController,
    editorUiState,
    inspectorDraftState,
  );
  const sourceMediaCollectionQuery = new SourceMediaCollectionQuery(
    mediaAssetInterface,
    runtime.queryClient,
  );
  const sourceWaveformQuery = new SourceWaveformQuery(mediaAssetInterface);
  const productionPanel = new ProductionPanel();
  const productionHistoryQuery = new ProductionHistoryQuery(
    apiClient,
    runtime.queryClient,
    readIdentityProjection,
  );
  const productionStatusQuery = new ProductionStatusQuery(
    apiClient,
    runtime.queryClient,
    productionPanel,
  );
  const productionArtifactDownloadService = new ProductionArtifactDownloadService(
    productionStatusQuery,
    apiClient,
  );
  const productionSubmissionMutation = new ProductionJobSubmissionMutation(
    new ProductionSubmissionInterface(apiClient),
    productionPanel,
  );
  const productionCancellationMutation = new ProductionCancellationMutation(
    new ProductionCancellationInterface(apiClient),
    productionPanel,
    productionStatusQuery,
  );
  const browserRuntime = createPreNavigationProjectOpenRuntime({
    compositionState,
    editorUiState,
    inspectorDraftState,
    compositionAuthoringController,
    audioMixController,
    captionEditingController,
    effectStackController,
    transitionEditingController,
    compositionPreviewController,
    templateLifecycleInterface,
    queryClient: runtime.queryClient,
    projectSaveInterface: new ProjectSaveInterface(apiClient),
    projectRevisionIdentityInterface: new ProjectRevisionIdentityInterface(apiClient),
    mediaAssetInterface,
    sourceMediaCollectionQuery,
    sourceWaveformQuery,
    productionPanel,
    productionHistoryQuery,
    productionStatusQuery,
    productionArtifactDownloadService,
    productionSubmissionMutation,
    productionCancellationMutation,
    portableProjectPackageInterface,
  });
  const projectOpenQuery = new ProjectOpenQuery(
    apiClient,
    browserRuntime.browserRuntimeEditor,
    browserRuntime.compositionPreviewController,
  );

  return {
    accountAccess,
    projectLibraryInterface,
    templateLifecycleInterface,
    portableProjectPackageInterface,
    projectOpenQuery,
    presentationRef,
    browserRuntimeEditor: browserRuntime.browserRuntimeEditor,
  };
}

export function ApplicationComposition(): React.ReactElement {
  const runtime = useApplicationRuntime();
  const navigate = useNavigate();
  const identityProjection = useIdentityProjection(runtime);
  const [apiClient] = React.useState(() => new SharedRestApiClient(getRuntimeConfig()));
  const accountAccess = React.useMemo(
    () => new AccountAccessInterface(apiClient),
    [apiClient],
  );
  const identityBoundary = React.useMemo(
    () =>
      new AuthenticationIdentityProjectionBoundary(
        accountAccess,
        runtime.authSessionState,
      ),
    [accountAccess, runtime.authSessionState],
  );
  const identityProjectionRef = React.useRef(identityProjection);
  identityProjectionRef.current = identityProjection;
  const location = useLocation();
  const accountEntryDestination = postLoginDestination(location.state);
  const presentationRef = React.useRef<IEditorCanvasPreview | null>(null);
  const services = React.useMemo(
    () =>
      createServices(
        runtime,
        apiClient,
        () => identityProjectionRef.current,
        presentationRef,
      ),
    [apiClient, runtime],
  );
  const onAuthenticated = React.useCallback(
    () => navigate(accountEntryDestination, { replace: true }),
    [accountEntryDestination, navigate],
  );
  const [identityIssue, setIdentityIssue] = React.useState<BrowserRuntimeIssue | null>(null);
  const identityResolutionRef = React.useRef<Promise<void> | null>(null);

  const resolveIdentityForRoute = React.useCallback((): Promise<void> => {
    if (identityResolutionRef.current !== null) {
      return identityResolutionRef.current;
    }

    setIdentityIssue(null);
    const pending = identityBoundary
      .ResolveIdentityForAccountProjection()
      .then(() => setIdentityIssue(null))
      .catch((error: unknown) => setIdentityIssue(issueFrom(error)))
      .finally(() => {
        if (identityResolutionRef.current === pending) {
          identityResolutionRef.current = null;
        }
      });
    identityResolutionRef.current = pending;
    return pending;
  }, [identityBoundary]);

  React.useEffect(() => {
    apiClient.setAuthenticationRequiredHandler(() => {
      void resolveIdentityForRoute();
    });
    return () => apiClient.setAuthenticationRequiredHandler(null);
  }, [apiClient, resolveIdentityForRoute]);

  React.useEffect(() => {
    if (
      location.pathname === APPLICATION_ROUTE_PATHS.accountEntry ||
      identityProjection.state !== AccountIdentityProjectionState.Unresolved
    ) {
      return;
    }

    void resolveIdentityForRoute();
  }, [identityProjection.state, location.pathname, resolveIdentityForRoute]);

  const renderSignedInRoute = (content: React.ReactNode): React.ReactNode => {
    if (identityProjection.state === AccountIdentityProjectionState.Unresolved) {
      return (
        <main aria-labelledby="session-check-heading">
          <h1 id="session-check-heading">Checking account session</h1>
          {identityIssue === null ? (
            <p role="status">Your project library will open after the session is confirmed.</p>
          ) : (
            <div role="alert" className="action-error">
              <p>{identityIssue.message}</p>
              <IconButton icon={RefreshCw}
                type="button"
                onClick={() => void resolveIdentityForRoute()}
              >
                Try again
              </IconButton>
            </div>
          )}
        </main>
      );
    }

    if (
      identityProjection.state !== AccountIdentityProjectionState.Authenticated ||
      identityProjection.identity === undefined
    ) {
      return (
        <Navigate
          to={APPLICATION_ROUTE_PATHS.accountEntry}
          replace
          state={protectedRouteReturnState(location.pathname)}
        />
      );
    }

    return (
      <>
        <PersonalAccountFormRootAction
          accountAccess={services.accountAccess}
          identityBoundary={identityBoundary}
          onAuthenticated={onAuthenticated}
        />
        {content}
      </>
    );
  };

  return (
    <Routes>
      <Route
        path={APPLICATION_ROUTE_PATHS.accountEntry}
        element={
          identityProjection.state === AccountIdentityProjectionState.Authenticated ? (
            <Navigate to={accountEntryDestination} replace />
          ) : (
            <AccountEntryPage
              runtime={runtime}
              identityBoundary={identityBoundary}
              services={services}
              postLoginDestination={accountEntryDestination}
            />
          )
        }
      />
      <Route
        path={APPLICATION_ROUTE_PATHS.projectLibrary}
        element={renderSignedInRoute(
          <ProjectLibraryPage
            runtime={runtime}
            identityProjection={identityProjection}
            services={services}
          />,
        )}
      />
      <Route
        path={APPLICATION_ROUTE_PATHS.projectEditor}
        element={renderSignedInRoute(
          <EditorProjectPage
            identityProjection={identityProjection}
            services={services}
          />,
        )}
      />
      <Route
        path={APPLICATION_ROUTE_PATHS.notFound}
        element={<ApplicationNotFound />}
      />
    </Routes>
  );
}

function AccountEntryPage({
  runtime,
  identityBoundary,
  services,
  postLoginDestination,
}: {
  runtime: ApplicationRuntimeProviderValue;
  identityBoundary: AuthenticationIdentityProjectionBoundary;
  services: ApplicationServices;
  postLoginDestination: string;
}): React.ReactElement {
  const navigate = useNavigate();
  const [formState] = React.useState(() => new AccountAccessFormState());
  const [resetPending, setResetPending] = React.useState(false);

  async function resetDemo(): Promise<void> {
    setResetPending(true);
    try {
      const url = buildApiUrl(getRuntimeConfig(), "/api/demo-reset");
      const response = await fetch(url, { method: "POST", credentials: "omit" });
      if (response.status !== 202) throw new Error("Could not queue the demo reset.");
    } catch (error) {
      console.error("Demo reset request failed", error);
    } finally {
      setResetPending(false);
    }
  }

  const onProjectOpened = React.useCallback(
    (projectId: string) => navigate(projectEditorPath(projectId)),
    [navigate],
  );
  const projectLibraryProps: Omit<
    PersonalProjectLibraryProps,
    "accountId" | "identityProjection"
  > = {
    queryClient: runtime.queryClient,
    projectLibraryInterface: services.projectLibraryInterface,
    templateLifecycleInterface: services.templateLifecycleInterface,
    portableProjectPackageInterface: services.portableProjectPackageInterface,
    projectOpenQuery: services.projectOpenQuery,
    projectLibraryUiState: runtime.projectLibraryUiState,
    onProjectOpened,
  };

  return (
    <>
      <PersonalAccountFormAccessEntry
        formState={formState}
        accountAccess={services.accountAccess}
        identityBoundary={identityBoundary}
        projectLibraryPath={postLoginDestination}
        projectLibraryProps={projectLibraryProps}
      />
      {import.meta.env.VITE_DEMO_RESET_ENABLED === "true" ? (
        <button type="button" className="demo-reset-corner" aria-label="Reset demo"
          disabled={resetPending} onClick={() => void resetDemo()} />
      ) : null}
    </>
  );
}

function ProjectLibraryPage({
  runtime,
  identityProjection,
  services,
}: {
  runtime: ApplicationRuntimeProviderValue;
  identityProjection: AuthenticatedAccountIdentityProjection;
  services: ApplicationServices;
}): React.ReactElement {
  const navigate = useNavigate();
  const identity = identityProjection.identity;
  if (identityProjection.state !== AccountIdentityProjectionState.Authenticated || identity === undefined) {
    throw new TypeError("The project library requires a confirmed account identity.");
  }

  const onProjectOpened = React.useCallback(
    (projectId: string) => navigate(projectEditorPath(projectId)),
    [navigate],
  );

  return (
    <PersonalProjectLibrary
      accountId={identity.accountId}
      identityProjection={identityProjection}
      queryClient={runtime.queryClient}
      projectLibraryInterface={services.projectLibraryInterface}
      templateLifecycleInterface={services.templateLifecycleInterface}
      portableProjectPackageInterface={services.portableProjectPackageInterface}
      projectOpenQuery={services.projectOpenQuery}
      projectLibraryUiState={runtime.projectLibraryUiState}
      onProjectOpened={onProjectOpened}
    />
  );
}

function EditorProjectPage({
  identityProjection,
  services,
}: {
  identityProjection: AuthenticatedAccountIdentityProjection;
  services: ApplicationServices;
}): React.ReactElement {
  const { projectId } = useParams<{ projectId: string }>();
  if (
    projectId === undefined ||
    projectId.length === 0 ||
    projectId.includes("/")
  ) {
    return <Navigate to={APPLICATION_ROUTE_PATHS.projectLibrary} replace />;
  }
  const identity = identityProjection.identity;
  if (identityProjection.state !== AccountIdentityProjectionState.Authenticated || identity === undefined) {
    throw new TypeError("The editor requires a confirmed account identity.");
  }

  return (
    <BrowserRuntimeEditor
      projectId={projectId}
      accountId={identity.accountId}
      identityProjection={identityProjection}
      libraryLocation={APPLICATION_ROUTE_PATHS.projectLibrary}
      runtime={services.browserRuntimeEditor}
      projectOpenQuery={services.projectOpenQuery}
      presentationRef={services.presentationRef}
    />
  );
}

function ApplicationNotFound(): React.ReactElement {
  return (
    <main aria-labelledby="application-not-found-heading">
      <h1 id="application-not-found-heading">Page not found</h1>
      <p>This page is not part of your ReelFlow workspace.</p>
      <Link to={APPLICATION_ROUTE_PATHS.accountEntry}>Return to ReelFlow</Link>
    </main>
  );
}
