import { IconButton } from "../shared/icon-button";
import { CopyPlus, Ellipsis, FileInput, FolderOpen, FolderPlus, LayoutGrid, LayoutTemplate, List, Pencil, RefreshCw, Trash2, X } from "lucide-react";
import * as React from "react";
import { useForm } from "react-hook-form";
import type { QueryClient } from "@tanstack/react-query";

import type { IPersonalProjectLibrary } from "../../contracts/library";
import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type {
  BlankProjectCreationTransportRequest,
  PersonalProjectCollectionTransportResponse,
  ProjectLifecycleTransportResponse,
  ProjectRenameTransportRequest,
  ProjectRenameTransportResponse,
} from "../../contracts/transport/projects";
import type {
  AuthenticatedAccountIdentityProjection,
  PersonalProjectLibraryItemProjection,
} from "../../state/browserState";
import type {
  PortableProjectImportTransportResponse,
} from "../../contracts/transport/packages";
import type {
  TemplateChoicePageTransportResponse,
  TemplateDetailTransportResponse,
  TemplateLifecycleTransportResponse,
} from "../../contracts/transport/templates";
import {
  AccountIdentityProjectionState,
  type PersonalProjectCollectionRuntimeProjection,
  type PortablePackageTransferRuntimeProjection,
  type SelectedTemplateRuntimeProjection,
  type TemplateChoicePageRuntimeProjection,
} from "../../state/browserState";
import {
  ProjectFrameRate,
} from "../../types/domain";
import { ProjectLibraryInterface } from "../../api/projects/project-library-interface";
import { TemplateLifecycleInterface } from "../../api/templates/template-lifecycle-interface";
import { PortableProjectPackageInterface } from "../../api/projects/portable-project-package-interface";
import { ProjectCollectionQuery } from "../../queries/projects/project-collection-query";
import { ProjectOpenQuery } from "../../queries/projects/project-open-query";
import { TemplateChoicesQuery } from "../../queries/templates/template-choices-query";
import { SelectedTemplateQuery } from "../../queries/templates/selected-template-query";
import { ProjectBlankCreationMutation } from "../../mutations/projects/project-blank-creation-mutation";
import { ProjectFromTemplateCreationMutation } from "../../mutations/projects/project-from-template-creation-mutation";
import { ProjectRenameMutation } from "../../mutations/projects/project-rename-mutation";
import { ProjectDuplicationMutation } from "../../mutations/projects/project-duplication-mutation";
import { ProjectDeletionMutation } from "../../mutations/projects/project-deletion-mutation";
import { PortableProjectImportMutation } from "../../mutations/library/portable-project-import-mutation";
import {
  ProjectLibraryUiState,
  useProjectLibraryUiStateSnapshot,
} from "../../state/library/project-library-ui-state";
import { EditorTemplateSelection } from "./editor-template-selection";
import { PortableProjectDialogs } from "./portable-project-dialogs";
import { filterAndSortConfirmedProjects } from "./project-library-projection";

export interface PersonalProjectLibraryProps {
  /**
   * Used to scope the browser query. It is not authorization evidence.
   * The parent must render this component only for a confirmed signed-in account.
   */
  accountId: string;
  identityProjection: AuthenticatedAccountIdentityProjection;
  queryClient: QueryClient;
  projectLibraryInterface: ProjectLibraryInterface;
  templateLifecycleInterface: TemplateLifecycleInterface;
  portableProjectPackageInterface: PortableProjectPackageInterface;
  projectOpenQuery: ProjectOpenQuery;
  projectLibraryUiState: ProjectLibraryUiState;
  onProjectOpened(projectId: string): void;
}

interface BlankProjectFormValues {
  name: string;
  frameRate: ProjectFrameRate;
}

interface TemplateProjectFormValues {
  name: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBrowserRuntimeIssue(value: unknown): value is BrowserRuntimeIssue {
  if (!isRecord(value)) {
    return false;
  }

  return (
    typeof value.code === "string" &&
    typeof value.message === "string" &&
    (value.correlationId === undefined ||
      typeof value.correlationId === "string") &&
    (value.requestId === undefined || typeof value.requestId === "string") &&
    (value.httpStatus === undefined || typeof value.httpStatus === "number")
  );
}

function feedbackFor(
  error: unknown,
  operation: "project" | "template" | "import" | "open",
): string {
  const issue = isBrowserRuntimeIssue(error) ? error : undefined;
  let message: string;

  if (issue?.httpStatus === 422) {
    message =
      operation === "template"
        ? "The template details were not accepted. Check the name and try again."
        : "The details were not accepted. Check the form and try again.";
  } else if (issue?.httpStatus === 409) {
    message = "The project changed elsewhere. Refresh and try again.";
  } else if (issue?.httpStatus === 413) {
    message = "The package contains an embedded source that is too large.";
  } else if (issue?.httpStatus === 429) {
    message = "The account's source-media quota would be exceeded.";
  } else if (operation === "import") {
    message = "The package could not be imported. The library was not changed.";
  } else if (operation === "open") {
    message = "The project could not be opened. The library remains available.";
  } else if (operation === "template") {
    message = "The template request could not be completed.";
  } else {
    message = "The project request could not be completed.";
  }

  if (operation === "import" && issue?.correlationId !== undefined) {
    return `${message} Reference: ${issue.correlationId}`;
  }

  return message;
}

function projectItemFromTransport(
  row: PersonalProjectCollectionTransportResponse["projects"][number],
): PersonalProjectLibraryItemProjection {
  return {
    projectId: row.project_id,
    name: row.name,
    modifiedAtUtc: row.modified_at_utc,
    durationSeconds: row.duration_seconds,
    resolution: row.resolution,
    frameRate: row.frame_rate,
    ...(row.preview_thumbnail_url === undefined
      ? {}
      : { previewThumbnailUrl: row.preview_thumbnail_url }),
  };
}

function templateChoicesResponseFromProjection(
  projection: TemplateChoicePageRuntimeProjection,
): TemplateChoicePageTransportResponse {
  if (projection.totalPages === undefined) {
    throw new TypeError(
      "A confirmed template-choice projection must include totalPages.",
    );
  }

  return {
    choices: projection.choices.map((choice) => ({
      template_id: choice.templateId,
      name: choice.name,
    })),
    page: projection.page,
    pageSize: 20,
    totalPages: projection.totalPages,
  };
}

function parseFrameRate(value: unknown): ProjectFrameRate {
  if (value === "24" || value === ProjectFrameRate.F24) {
    return ProjectFrameRate.F24;
  }

  if (value === "25" || value === ProjectFrameRate.F25) {
    return ProjectFrameRate.F25;
  }

  if (value === "30" || value === ProjectFrameRate.F30) {
    return ProjectFrameRate.F30;
  }

  throw new TypeError("Project frame rate must be 24, 25, or 30 fps.");
}

export function PersonalProjectLibrary({
  accountId,
  identityProjection,
  queryClient,
  projectLibraryInterface,
  templateLifecycleInterface,
  portableProjectPackageInterface,
  projectOpenQuery,
  projectLibraryUiState,
  onProjectOpened,
}: PersonalProjectLibraryProps): React.ReactElement {
  const uiSnapshot = useProjectLibraryUiStateSnapshot(projectLibraryUiState);

  const blankForm = useForm<BlankProjectFormValues>({
    defaultValues: {
      name: projectLibraryUiState.project_name,
      frameRate: ProjectFrameRate.F30,
    },
  });
  const {
    register: registerBlank,
    handleSubmit: handleBlankSubmit,
    reset: resetBlankForm,
    setError: setBlankError,
    formState: blankFormState,
    watch: watchBlankForm,
  } = blankForm;

  const templateProjectForm = useForm<TemplateProjectFormValues>({
    defaultValues: { name: "" },
  });
  const {
    register: registerTemplateProject,
    handleSubmit: handleTemplateProjectSubmit,
    reset: resetTemplateProjectForm,
    watch: watchTemplateProjectForm,
  } = templateProjectForm;

  const [projectProjection, setProjectProjection] =
    React.useState<PersonalProjectCollectionRuntimeProjection>({
      accountId,
      state: "unresolved",
      projects: [],
    });
  const [projectCollectionError, setProjectCollectionError] =
    React.useState<string | null>(null);
  const [refreshPending, setRefreshPending] = React.useState(false);
  const [blankCreationPending, setBlankCreationPending] =
    React.useState(false);
  const [blankCreationError, setBlankCreationError] =
    React.useState<string | null>(null);
  const [templateProjectPending, setTemplateProjectPending] =
    React.useState(false);
  const [templateProjectError, setTemplateProjectError] =
    React.useState<string | null>(null);
  const [openingProjectId, setOpeningProjectId] =
    React.useState<string | null>(null);
  const [projectOpenError, setProjectOpenError] =
    React.useState<string | null>(null);
  const [projectOpenFailureProjectId, setProjectOpenFailureProjectId] =
    React.useState<string | null>(null);
  const [templateSelectorOpen, setTemplateSelectorOpen] =
    React.useState(false);
  const [templatePage, setTemplatePage] = React.useState(1);
  const [templateChoiceProjection, setTemplateChoiceProjection] =
    React.useState<TemplateChoicePageRuntimeProjection>({
      accountId,
      page: 1,
      pageSize: 20,
      state: "unresolved",
      choices: [],
    });
  const [selectedTemplateId, setSelectedTemplateId] =
    React.useState<string | null>(null);
  const [selectedTemplateProjection, setSelectedTemplateProjection] =
    React.useState<SelectedTemplateRuntimeProjection>({
      requestedTemplateId: null,
      state: "unresolved",
    });
  const [selectedTemplateError, setSelectedTemplateError] =
    React.useState<string | null>(null);
  const [projectActionsMenuId, setProjectActionsMenuId] =
    React.useState<string | null>(null);
  const [renamingProjectId, setRenamingProjectId] =
    React.useState<string | null>(null);
  const [renameDraft, setRenameDraft] = React.useState("");
  const [renamePendingProjectId, setRenamePendingProjectId] =
    React.useState<string | null>(null);
  const [renameError, setRenameError] = React.useState<string | null>(null);
  const [duplicateProjectId, setDuplicateProjectId] =
    React.useState<string | null>(null);
  const [duplicateName, setDuplicateName] = React.useState("");
  const [duplicatePending, setDuplicatePending] = React.useState(false);
  const [duplicateError, setDuplicateError] = React.useState<string | null>(
    null,
  );
  const [deleteConfirmationProjectId, setDeleteConfirmationProjectId] =
    React.useState<string | null>(null);
  const [deletionPendingProjectId, setDeletionPendingProjectId] =
    React.useState<string | null>(null);
  const [deletionError, setDeletionError] = React.useState<string | null>(
    null,
  );
  const [importFile, setImportFile] = React.useState<File | null>(null);
  const [importTransfer, setImportTransfer] =
    React.useState<PortablePackageTransferRuntimeProjection>({ state: "idle" });
  const [importIssue, setImportIssue] =
    React.useState<BrowserRuntimeIssue | null>(null);
  const importPending = importTransfer.state === "importing";
  const [templateRenameDraft, setTemplateRenameDraft] = React.useState("");
  const [templateRenamePendingId, setTemplateRenamePendingId] =
    React.useState<string | null>(null);
  const [templateRenameError, setTemplateRenameError] =
    React.useState<string | null>(null);
  const [templateRemovalConfirmationId, setTemplateRemovalConfirmationId] =
    React.useState<string | null>(null);
  const [templateRemovalPendingId, setTemplateRemovalPendingId] =
    React.useState<string | null>(null);
  const [templateRemovalError, setTemplateRemovalError] =
    React.useState<string | null>(null);

  const renameInputRef = React.useRef<HTMLInputElement>(null);
  const templateRenameInputRef = React.useRef<HTMLInputElement>(null);

  const collectionQuery = React.useMemo(
    () => new ProjectCollectionQuery(queryClient, projectLibraryInterface),
    [queryClient, projectLibraryInterface],
  );
  const templateChoicesQuery = React.useMemo(
    () =>
      new TemplateChoicesQuery(queryClient, templateLifecycleInterface),
    [queryClient, templateLifecycleInterface],
  );
  const selectedTemplateQuery = React.useMemo(
    () =>
      new SelectedTemplateQuery(
        templateLifecycleInterface,
        queryClient,
        identityProjection,
      ),
    [templateLifecycleInterface, queryClient, identityProjection],
  );

  const reconcileProjectCollection = React.useCallback(
    (
      requestedAccountId: string,
      response: PersonalProjectCollectionTransportResponse,
    ): void => {
      if (requestedAccountId !== accountId) {
        return;
      }

      const projects = response.projects.map(projectItemFromTransport);

      setProjectProjection({
        accountId: requestedAccountId,
        state: "confirmed",
        projects,
      });
      setProjectCollectionError(null);
    },
    [accountId],
  );

  const handleProjectCollectionFailure = React.useCallback(
    (error: BrowserRuntimeIssue): void => {
      setProjectCollectionError(feedbackFor(error, "project"));
      setProjectProjection((current) => {
        if (current.accountId !== accountId) {
          return current;
        }

        return {
          ...current,
          state: current.projects.length === 0 ? "unavailable" : "last_known",
        };
      });
    },
    [accountId],
  );

  const refreshProjects = React.useCallback(async (): Promise<void> => {
    setRefreshPending(true);
    setProjectCollectionError(null);

    try {
      const response = await collectionQuery.refetch(accountId);
      reconcileProjectCollection(accountId, response);
    } catch (error: unknown) {
      setProjectCollectionError(feedbackFor(error, "project"));
      setProjectProjection((current) => {
        if (current.accountId !== accountId) {
          return current;
        }

        return {
          ...current,
          state: current.projects.length === 0 ? "unavailable" : "last_known",
        };
      });
    } finally {
      setRefreshPending(false);
    }
  }, [collectionQuery, accountId, reconcileProjectCollection]);

  const openProject = React.useCallback(
    async (projectId: string): Promise<boolean> => {
      setOpeningProjectId(projectId);
      setProjectOpenError(null);
      setProjectOpenFailureProjectId(null);
      let acceptedOpen = false;

      try {
        const response = await projectOpenQuery.readProject(projectId);

        if (response.project_id !== projectId) {
          const issue: BrowserRuntimeIssue = {
            code: "project_open_identity_mismatch",
            message: "The project response does not match the requested project.",
          };
          projectOpenQuery.handleOpenFailure(projectId, issue);
          setProjectOpenError(feedbackFor(issue, "open"));
          setProjectOpenFailureProjectId(projectId);
          return false;
        }

        const accepted = await projectOpenQuery.acceptOpenResponse(
          projectId,
          response,
        );

        if (!accepted) {
          setProjectOpenError(
            "The project could not be confirmed for opening. The library remains available.",
          );
          setProjectOpenFailureProjectId(projectId);
          return false;
        }

        setProjectOpenError(null);
        setProjectOpenFailureProjectId(null);
        acceptedOpen = true;
      } catch (error: unknown) {
        setProjectOpenError(feedbackFor(error, "open"));
        setProjectOpenFailureProjectId(projectId);
        return false;
      } finally {
        setOpeningProjectId((current) =>
          current === projectId ? null : current,
        );
      }

      if (acceptedOpen) {
        onProjectOpened(projectId);
      }
      return acceptedOpen;
    },
    [onProjectOpened, projectOpenQuery],
  );

  const retryProjectOpen = React.useCallback(
    async (projectId: string): Promise<void> => {
      setOpeningProjectId(projectId);
      setProjectOpenError(null);
      let acceptedOpen = false;

      try {
        const result = await projectOpenQuery.refetch(projectId);

        if (result.status !== "success") {
          setProjectOpenError(feedbackFor(result.error, "open"));
          setProjectOpenFailureProjectId(projectId);
          return;
        }

        const response = result.data;
        if (response.project_id !== projectId) {
          const issue: BrowserRuntimeIssue = {
            code: "project_open_identity_mismatch",
            message: "The project response does not match the requested project.",
          };
          projectOpenQuery.handleOpenFailure(projectId, issue);
          setProjectOpenError(feedbackFor(issue, "open"));
          setProjectOpenFailureProjectId(projectId);
          return;
        }

        const accepted = await projectOpenQuery.acceptOpenResponse(
          projectId,
          response,
        );

        if (!accepted) {
          setProjectOpenError(
            "The project could not be confirmed for opening. The library remains available.",
          );
          setProjectOpenFailureProjectId(projectId);
        } else {
          setProjectOpenFailureProjectId(null);
          acceptedOpen = true;
        }
      } catch (error: unknown) {
        setProjectOpenError(feedbackFor(error, "open"));
        setProjectOpenFailureProjectId(projectId);
      } finally {
        setOpeningProjectId((current) =>
          current === projectId ? null : current,
        );
      }

      if (acceptedOpen) {
        onProjectOpened(projectId);
      }
    },
    [onProjectOpened, projectOpenQuery],
  );

  const completeCreatedProject = React.useCallback(
    async (projectId: string): Promise<void> => {
      await refreshProjects();
      await openProject(projectId);
    },
    [refreshProjects, openProject],
  );

  const completeBlankProjectCreation = React.useCallback(
    async (result: ProjectLifecycleTransportResponse): Promise<void> => {
      setBlankCreationPending(false);
      setBlankCreationError(null);
      resetBlankForm({
        name: "",
        frameRate: ProjectFrameRate.F30,
      });
      projectLibraryUiState.project_name = "";
      await completeCreatedProject(result.project_id);
    },
    [completeCreatedProject, projectLibraryUiState, resetBlankForm],
  );

  const completeTemplateProjectCreation = React.useCallback(
    async (result: ProjectLifecycleTransportResponse): Promise<void> => {
      setTemplateProjectPending(false);
      setTemplateProjectError(null);
      resetTemplateProjectForm({ name: "" });
      projectLibraryUiState.project_name = "";
      await completeCreatedProject(result.project_id);
    },
    [
      completeCreatedProject,
      projectLibraryUiState,
      resetTemplateProjectForm,
    ],
  );

  const personalProjectLibraryCallbacks =
    React.useMemo<IPersonalProjectLibrary>(
      () => ({
        reconcileProjectCollection,
        handleProjectCollectionFailure,

        onTemplateChoicesSuccess: (
          requestedAccountId: string,
          requestedPage: number,
          response: TemplateChoicePageTransportResponse,
        ): void => {
          if (
            requestedAccountId !== accountId ||
            response.page !== requestedPage ||
            response.pageSize !== 20
          ) {
            return;
          }

          const choices = response.choices.map((choice) => ({
            templateId: choice.template_id,
            name: choice.name,
          }));

          setTemplateChoiceProjection({
            accountId: requestedAccountId,
            page: requestedPage,
            pageSize: 20,
            state: "confirmed",
            choices,
            totalPages: response.totalPages,
          });
        },

        onTemplateChoicesError: (
          requestedAccountId: string,
          requestedPage: number,
          issue: BrowserRuntimeIssue,
        ): void => {
          if (requestedAccountId !== accountId) {
            return;
          }

          setTemplateChoiceProjection((current) => {
            if (current.accountId !== requestedAccountId) {
              return current;
            }

            return {
              ...current,
              state:
                current.choices.length === 0 ? "unavailable" : "last_known",
            };
          });
          if (requestedPage === templatePage) {
            setSelectedTemplateError(feedbackFor(issue, "template"));
          }
        },

        reconcileTemplatePage: (
          requestedAccountId: string,
          requestedPage: number,
          response: TemplateChoicePageTransportResponse,
        ): void => {
          if (
            requestedAccountId !== accountId ||
            response.page !== requestedPage ||
            response.pageSize !== 20
          ) {
            return;
          }

          const choices = response.choices.map((choice) => ({
            templateId: choice.template_id,
            name: choice.name,
          }));

          setTemplateChoiceProjection({
            accountId: requestedAccountId,
            page: requestedPage,
            pageSize: 20,
            state: "confirmed",
            choices,
            totalPages: response.totalPages,
          });
        },

        onSelectedTemplateSuccess: (
          requestedAccountId: string,
          requestedTemplateId: string,
          response: TemplateDetailTransportResponse,
        ): void => {
          if (
            requestedAccountId !== accountId ||
            response.template_id !== requestedTemplateId
          ) {
            return;
          }

          const confirmedIdentity =
            identityProjection.state ===
              AccountIdentityProjectionState.Authenticated &&
            identityProjection.identity?.accountId === requestedAccountId
              ? identityProjection.identity
              : undefined;

          if (confirmedIdentity === undefined) {
            setSelectedTemplateProjection({
              requestedTemplateId,
              state: "failed",
            });
            setSelectedTemplateError(
              "Template details could not be confirmed for this account.",
            );
            return;
          }

          setSelectedTemplateProjection({
            requestedTemplateId,
            state: "confirmed",
            template: {
              templateId: response.template_id,
              ownerAccountId: confirmedIdentity.accountId,
              name: response.name,
              composition: response.composition,
              sourceIds: [...response.source_ids],
            },
          });
          setSelectedTemplateError(null);
        },

        onSelectedTemplateError: (
          requestedAccountId: string,
          requestedTemplateId: string,
          issue: BrowserRuntimeIssue,
        ): void => {
          if (requestedAccountId !== accountId) {
            return;
          }

          setSelectedTemplateProjection({
            requestedTemplateId,
            state: "failed",
          });
          setSelectedTemplateError(feedbackFor(issue, "template"));
        },

        handleProjectOpenFailure: (
          projectId: string,
          issue: BrowserRuntimeIssue,
        ): void => {
          setProjectOpenError(feedbackFor(issue, "open"));
          setOpeningProjectId((current) =>
            current === projectId ? null : current,
          );
        },

        onBlankProjectCreationSuccess: (
          result: ProjectLifecycleTransportResponse,
        ): void => {
          void completeBlankProjectCreation(result);
        },

        onBlankProjectCreationError: (issue: BrowserRuntimeIssue): void => {
          setBlankCreationPending(false);
          setBlankCreationError(feedbackFor(issue, "project"));
        },

        handleTemplateProjectCreationSuccess: (
          result: ProjectLifecycleTransportResponse,
        ): Promise<void> => completeTemplateProjectCreation(result),

        handleTemplateProjectCreationFailure: (
          issue: BrowserRuntimeIssue,
        ): void => {
          setTemplateProjectPending(false);
          setTemplateProjectError(feedbackFor(issue, "template"));
        },

        reconcileProjectRenameSuccess: (
          result: ProjectRenameTransportResponse,
        ): void => {
          setRenamingProjectId(null);
          setRenamePendingProjectId(null);
          setRenameDraft(result.name);
          setRenameError(null);
          void refreshProjects();
        },

        handleProjectRenameFailure: (issue: BrowserRuntimeIssue): void => {
          setRenamePendingProjectId(null);
          setRenameError(feedbackFor(issue, "project"));
        },

        handleDuplicationSuccess: (
          duplicate: ProjectLifecycleTransportResponse,
        ): Promise<void> => {
          setDuplicatePending(false);
          setDuplicateProjectId(null);
          setDuplicateError(null);
          return completeCreatedProject(duplicate.project_id);
        },

        handleDuplicationFailure: (issue: BrowserRuntimeIssue): void => {
          setDuplicatePending(false);
          setDuplicateError(feedbackFor(issue, "project"));
        },

        reconcileProjectDeletionSuccess: (
          projectId: string,
        ): void => {
          setDeletionPendingProjectId((current) =>
            current === projectId ? null : current,
          );
          setDeleteConfirmationProjectId((current) =>
            current === projectId ? null : current,
          );
          setDeletionError(null);
          void refreshProjects();
        },

        handleProjectDeletionFailure: (
          projectId: string,
          issue: BrowserRuntimeIssue,
        ): void => {
          setDeletionPendingProjectId((current) =>
            current === projectId ? null : current,
          );
          setDeletionError(feedbackFor(issue, "project"));
        },

        handlePortableProjectImportFailure: (
          issue: BrowserRuntimeIssue,
        ): void => {
          setImportTransfer({ state: "failed" });
          setImportIssue(issue);
        },

        refreshProjectCollectionAfterImport: (): Promise<void> =>
          refreshProjects(),
      }),
      [
        accountId,
        identityProjection,
        completeBlankProjectCreation,
        completeCreatedProject,
        completeTemplateProjectCreation,
        handleProjectCollectionFailure,
        reconcileProjectCollection,
        refreshProjects,
        templatePage,
      ],
    );

  const blankCreationMutation = React.useMemo(
    () =>
      new ProjectBlankCreationMutation(
        queryClient,
        projectLibraryInterface,
        personalProjectLibraryCallbacks,
      ),
    [
      queryClient,
      projectLibraryInterface,
      personalProjectLibraryCallbacks,
    ],
  );
  const templateProjectCreationMutation = React.useMemo(
    () =>
      new ProjectFromTemplateCreationMutation(
        queryClient,
        projectLibraryInterface,
        personalProjectLibraryCallbacks,
      ),
    [
      queryClient,
      projectLibraryInterface,
      personalProjectLibraryCallbacks,
    ],
  );
  const projectRenameMutation = React.useMemo(
    () =>
      new ProjectRenameMutation(
        projectLibraryInterface,
        personalProjectLibraryCallbacks,
      ),
    [projectLibraryInterface, personalProjectLibraryCallbacks],
  );
  const projectDuplicationMutation = React.useMemo(
    () =>
      new ProjectDuplicationMutation(
        queryClient,
        projectLibraryInterface,
        personalProjectLibraryCallbacks,
      ),
    [
      queryClient,
      projectLibraryInterface,
      personalProjectLibraryCallbacks,
    ],
  );
  const projectDeletionMutation = React.useMemo(
    () =>
      new ProjectDeletionMutation(
        projectLibraryInterface,
        personalProjectLibraryCallbacks,
      ),
    [projectLibraryInterface, personalProjectLibraryCallbacks],
  );
  const portableProjectImportMutation = React.useMemo(
    () =>
      new PortableProjectImportMutation(
        portableProjectPackageInterface,
        personalProjectLibraryCallbacks,
      ),
    [
      portableProjectPackageInterface,
      personalProjectLibraryCallbacks,
    ],
  );

  React.useEffect(
    () =>
      collectionQuery.subscribe(accountId, (projection) => {
        if (projection.accountId !== accountId) {
          return;
        }

        setProjectProjection(projection);
        if (projection.state === "confirmed") {
          setProjectCollectionError(null);
        } else if (
          projection.state === "last_known" ||
          projection.state === "unavailable"
        ) {
          setProjectCollectionError(
            "The project collection could not be refreshed. Retained projects, if shown, are last-known.",
          );
        }
      }),
    [collectionQuery, accountId],
  );

  React.useEffect(() => {
    const subscription = watchBlankForm(({ name }) => {
      if (name !== undefined) {
        projectLibraryUiState.project_name = name;
      }
    });

    return () => subscription.unsubscribe();
  }, [watchBlankForm, projectLibraryUiState]);

  React.useEffect(() => {
    const subscription = watchTemplateProjectForm(({ name }) => {
      if (name !== undefined) {
        projectLibraryUiState.project_name = name;
      }
    });

    return () => subscription.unsubscribe();
  }, [watchTemplateProjectForm, projectLibraryUiState]);

  React.useEffect(() => {
    if (!templateSelectorOpen) {
      return;
    }

    return templateChoicesQuery.subscribe(
      accountId,
      templatePage,
      (projection) => {
        if (projection.accountId !== accountId) {
          return;
        }

        setTemplateChoiceProjection(projection);

        if (
          projection.state === "confirmed" &&
          projection.page === templatePage
        ) {
          personalProjectLibraryCallbacks.onTemplateChoicesSuccess(
            accountId,
            templatePage,
            templateChoicesResponseFromProjection(projection),
          );
        } else if (
          projection.state === "last_known" ||
          projection.state === "unavailable"
        ) {
          setSelectedTemplateError(
            "Template choices could not be refreshed. Previously confirmed choices, if shown, are last-known.",
          );
        }
      },
    );
  }, [
    accountId,
    personalProjectLibraryCallbacks,
    templateChoicesQuery,
    templatePage,
    templateSelectorOpen,
  ]);

  React.useEffect(() => {
    if (selectedTemplateId === null) {
      setSelectedTemplateProjection({
        requestedTemplateId: null,
        state: "unresolved",
      });
      setSelectedTemplateError(null);
      return;
    }

    const requestedTemplateId = selectedTemplateId;

    return selectedTemplateQuery.subscribe(
      accountId,
      requestedTemplateId,
      (projection) => {
        if (projection.requestedTemplateId !== requestedTemplateId) {
          return;
        }

        setSelectedTemplateProjection(projection);
        if (projection.state === "failed") {
          setSelectedTemplateError(
            "Selected template details could not be confirmed. No unconfirmed template or source information is shown.",
          );
        } else if (projection.state === "confirmed") {
          setSelectedTemplateError(null);
        }
      },
    );
  }, [accountId, selectedTemplateId, selectedTemplateQuery]);

  React.useEffect(() => {
    if (renamingProjectId !== null) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [renamingProjectId]);

  React.useEffect(() => {
    if (templateRenamePendingId === null) {
      templateRenameInputRef.current?.focus();
      templateRenameInputRef.current?.select();
    }
  }, [templateRenamePendingId]);

  const onRefreshClick = (): void => {
    // 
    void refreshProjects();
  };

  const onSearchChange = (
    event: React.ChangeEvent<HTMLInputElement>,
  ): void => {
    // 
    projectLibraryUiState.setSearchText(event.currentTarget.value);
  };

  const onViewModeClick = (viewMode: "grid" | "list"): void => {
    // 
    projectLibraryUiState.setViewMode(viewMode);
  };

  const onSortChange = (
    event: React.ChangeEvent<HTMLSelectElement>,
  ): void => {
    // 
    const sortDirection = event.currentTarget.value;
    if (sortDirection !== "asc" && sortDirection !== "desc") {
      throw new TypeError("Unsupported project sort direction.");
    }

    projectLibraryUiState.setSortOrder({
      sort_key: "modified_at_utc",
      sort_direction: sortDirection,
    });
  };

  const visibleProjection =
    projectProjection.accountId === accountId
      ? projectProjection
      : {
          accountId,
          state: "unresolved" as const,
          projects: [],
        };

  const filteredProjects = filterAndSortConfirmedProjects(
    visibleProjection.projects,
    uiSnapshot.search_text,
    uiSnapshot.sort_direction,
  );

  const submitBlankProject = handleBlankSubmit(async (values) => {
    if (values.name.trim().length === 0) {
      setBlankError("name", {
        type: "required",
        message: "Enter a project name.",
      });
      return;
    }

    if (blankCreationPending) {
      return;
    }

    const details: BlankProjectCreationTransportRequest = {
      name: values.name,
      frameRate: parseFrameRate(values.frameRate),
    };

    setBlankCreationPending(true);
    setBlankCreationError(null);

    try {
      await blankCreationMutation.mutate(details);
    } catch (error: unknown) {
      setBlankCreationPending(false);
      setBlankCreationError(feedbackFor(error, "project"));
    }
  });

  const submitTemplateProject = handleTemplateProjectSubmit(
    async (values) => {
      const confirmedTemplate =
        selectedTemplateProjection.state === "confirmed"
          ? selectedTemplateProjection.template
          : undefined;

      if (
        selectedTemplateId === null ||
        selectedTemplateProjection.requestedTemplateId !==
          selectedTemplateId ||
        selectedTemplateProjection.state !== "confirmed" ||
        confirmedTemplate === undefined ||
        confirmedTemplate.templateId !== selectedTemplateId
      ) {
        setTemplateProjectError(
          "Select a template whose protected details have been confirmed before creating a project.",
        );
        return;
      }

      if (values.name.trim().length === 0) {
        setTemplateProjectError("Enter a project name.");
        return;
      }

      if (templateProjectPending) {
        return;
      }

      setTemplateProjectPending(true);
      setTemplateProjectError(null);

      try {
        await templateProjectCreationMutation.mutate({
          name: values.name,
          template_id: selectedTemplateId,
        });
      } catch (error: unknown) {
        setTemplateProjectPending(false);
        setTemplateProjectError(feedbackFor(error, "template"));
      }
    },
  );

  const openTemplateSelector = (): void => {
    setTemplateSelectorOpen(true);
    setTemplatePage(1);
    setTemplateChoiceProjection((current) => ({
      accountId,
      page: 1,
      pageSize: 20,
      state:
        current.accountId === accountId && current.choices.length > 0
          ? "last_known"
          : "unresolved",
      choices:
        current.accountId === accountId ? current.choices : [],
      ...(current.accountId === accountId &&
      current.totalPages !== undefined
        ? { totalPages: current.totalPages }
        : {}),
    }));
  };

  const beginRename = (projectId: string): void => {
    const project = visibleProjection.projects.find(
      (item) => item.projectId === projectId,
    );
    if (project === undefined) {
      setRenameError(
        "The project is not available in the last confirmed collection.",
      );
      return;
    }

    setProjectActionsMenuId(null);
    setRenamingProjectId(projectId);
    setRenameDraft(project.name);
    setRenameError(null);
  };

  const submitRename = async (
    projectId: string,
    proposedName: string,
  ): Promise<void> => {
    if (proposedName.trim().length === 0) {
      setRenameError("Enter a project name.");
      return;
    }

    if (renamePendingProjectId !== null) {
      return;
    }

    setRenamePendingProjectId(projectId);
    setRenameError(null);

    const request: ProjectRenameTransportRequest = {
      name: proposedName,
    };

    try {
      await projectRenameMutation.mutate(projectId, request);
    } catch (error: unknown) {
      setRenamePendingProjectId(null);
      setRenameError(feedbackFor(error, "project"));
    }
  };

  const cancelRenameDraft = (projectId: string): void => {
    if (renamePendingProjectId === projectId) {
      return;
    }

    const project = visibleProjection.projects.find(
      (item) => item.projectId === projectId,
    );
    setRenameDraft(project?.name ?? "");
    setRenamingProjectId(null);
    setRenameError(null);
  };

  const beginDuplication = (projectId: string): void => {
    setProjectActionsMenuId(null);
    setDuplicateProjectId(projectId);
    setDuplicateName("");
    setDuplicateError(null);
  };

  const duplicateProject = async (
    projectId: string,
    name: string,
  ): Promise<void> => {
    if (name.trim().length === 0) {
      setDuplicateError("Enter a name for the copy.");
      return;
    }

    if (duplicatePending) {
      return;
    }

    setDuplicatePending(true);
    setDuplicateError(null);

    try {
      await projectDuplicationMutation.mutate(projectId, { name });
    } catch (error: unknown) {
      setDuplicatePending(false);
      setDuplicateError(feedbackFor(error, "project"));
    }
  };

  const openDeleteConfirmation = (projectId: string): void => {
    const project = visibleProjection.projects.find(
      (item) => item.projectId === projectId,
    );
    if (project === undefined) {
      setDeletionError(
        "The project is not available in the last confirmed collection.",
      );
      return;
    }

    setProjectActionsMenuId(null);
    setDeleteConfirmationProjectId(projectId);
    setDeletionError(null);
  };

  const cancelProjectDeletion = (): void => {
    if (deletionPendingProjectId !== null) {
      return;
    }

    setDeleteConfirmationProjectId(null);
    setDeletionError(null);
  };

  const confirmProjectDeletion = async (
    projectId: string,
  ): Promise<void> => {
    if (deleteConfirmationProjectId !== projectId) {
      return;
    }

    if (deletionPendingProjectId !== null) {
      return;
    }

    setDeletionPendingProjectId(projectId);
    setDeletionError(null);

    try {
      await projectDeletionMutation.mutate(projectId);
    } catch (error: unknown) {
      setDeletionPendingProjectId(null);
      setDeletionError(feedbackFor(error, "project"));
    }
  };

  const importPortableProject = async (
    event: React.FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();

    if (importFile === null || importPending) {
      return;
    }

    setImportTransfer({ state: "importing" });
    setImportIssue(null);
    const formData = new FormData();
    formData.append("package", importFile);

    try {
      const result: PortableProjectImportTransportResponse =
        await portableProjectImportMutation.mutate(formData);

      setImportFile(null);
      setImportTransfer({ state: "idle" });
      setImportIssue(null);
      await openProject(result.project_id);
    } catch (error: unknown) {
      if (!isBrowserRuntimeIssue(error)) {
        setImportTransfer({ state: "failed" });
        setImportIssue(null);
      }
    }
  };

  const invalidateTemplateChoices = async (): Promise<void> => {
    await queryClient.invalidateQueries({
      queryKey: ["template-choices", accountId],
    });
  };

  const clearRemovedTemplateSelection = (
    removedTemplateId: string,
  ): void => {
    const selectedId =
      selectedTemplateProjection.template?.templateId ??
      selectedTemplateProjection.requestedTemplateId;

    if (selectedId !== removedTemplateId) {
      return;
    }

    setSelectedTemplateId(null);
    setSelectedTemplateProjection({
      requestedTemplateId: null,
      state: "unresolved",
    });
    setSelectedTemplateError(null);

    queryClient.removeQueries({
      queryKey: ["selected-template", accountId, removedTemplateId],
      exact: true,
    });
    void queryClient.invalidateQueries({
      queryKey: ["selected-template", accountId, removedTemplateId],
      exact: true,
    });
  };

  const reconcileRemovedTemplate = (
    removedTemplateId: string,
  ): void => {
    clearRemovedTemplateSelection(removedTemplateId);

    const current = templateChoiceProjection;
    if (
      current.accountId === accountId &&
      current.state === "confirmed" &&
      current.choices.some(
        (choice) => choice.templateId === removedTemplateId,
      )
    ) {
      const remainingChoices = current.choices.filter(
        (choice) => choice.templateId !== removedTemplateId,
      );

      if (remainingChoices.length === 0 && current.page > 1) {
        setTemplatePage(current.page - 1);
      } else {
        setTemplateChoiceProjection({
          ...current,
          choices: remainingChoices,
        });
      }
    }

    setTemplateRemovalConfirmationId(null);
    setTemplateRemovalPendingId(null);
    setTemplateRemovalError(null);
    void invalidateTemplateChoices();
  };

  const renameTemplate = async (
    templateId: string,
    name: string,
  ): Promise<void> => {
    if (name.trim().length === 0) {
      setTemplateRenameError("Enter a template name.");
      return;
    }

    if (templateRenamePendingId !== null) {
      return;
    }

    setTemplateRenamePendingId(templateId);
    setTemplateRenameError(null);

    try {
      const result: TemplateLifecycleTransportResponse =
        await templateLifecycleInterface.renameTemplate(templateId, name);

      if (result.template_id !== templateId) {
        throw new TypeError(
          "Template rename response does not match the requested template.",
        );
      }

      setTemplateRenameDraft(result.name);
      setTemplateRenamePendingId(null);
      setTemplateRenameError(null);
      await invalidateTemplateChoices();
    } catch (error: unknown) {
      setTemplateRenamePendingId(null);
      setTemplateRenameError(feedbackFor(error, "template"));
    }
  };

  const openTemplateRemovalConfirmation = (
    templateId: string,
  ): void => {
    setTemplateRemovalConfirmationId(templateId);
    setTemplateRemovalError(null);
  };

  const cancelTemplateRemoval = (): void => {
    if (templateRemovalPendingId !== null) {
      return;
    }

    setTemplateRemovalConfirmationId(null);
    setTemplateRemovalError(null);
  };

  const confirmTemplateRemoval = async (
    templateId: string,
  ): Promise<void> => {
    if (templateRemovalConfirmationId !== templateId) {
      return;
    }

    if (templateRemovalPendingId !== null) {
      return;
    }

    setTemplateRemovalPendingId(templateId);
    setTemplateRemovalError(null);

    try {
      const result =
        await templateLifecycleInterface.removeTemplate(templateId);

      if (result.template_id !== templateId) {
        throw new TypeError(
          "Template removal response does not match the requested template.",
        );
      }

      reconcileRemovedTemplate(result.template_id);
    } catch (error: unknown) {
      setTemplateRemovalPendingId(null);
      setTemplateRemovalError(feedbackFor(error, "template"));
    }
  };

  const currentSelectedTemplate =
    selectedTemplateProjection.state === "confirmed"
      ? selectedTemplateProjection.template
      : undefined;

  if (
    selectedTemplateProjection.state === "confirmed" &&
    currentSelectedTemplate === undefined
  ) {
    throw new TypeError(
      "A confirmed selected-template projection must include its template.",
    );
  }

  if (
    currentSelectedTemplate !== undefined &&
    selectedTemplateId !== currentSelectedTemplate.templateId
  ) {
    throw new TypeError(
      "The confirmed template does not match the requested selection.",
    );
  }

  const deletionTarget = visibleProjection.projects.find(
    (project) => project.projectId === deleteConfirmationProjectId,
  );

  const renderProjectItem = (
    project: PersonalProjectLibraryItemProjection,
  ): React.ReactElement => (
    <article
      className={uiSnapshot.view_mode === "grid" ? "project-card" : "project-row"}
      key={project.projectId}
    >
      {project.previewThumbnailUrl === undefined ? (
        <div
          className="project-thumbnail"
          role="img"
          aria-label={`No preview available for ${project.name}`}
        >
          <span>No preview available</span>
        </div>
      ) : (
        <img
          className="project-thumbnail"
          src={project.previewThumbnailUrl}
          alt={`Preview of ${project.name}`}
        />
      )}

      {renamingProjectId === project.projectId ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submitRename(project.projectId, renameDraft);
          }}
        >
          <label htmlFor={`rename-${project.projectId}`}>Project name</label>
          <input
            id={`rename-${project.projectId}`}
            ref={renameInputRef}
            value={renameDraft}
            disabled={renamePendingProjectId === project.projectId}
            onChange={(event) => setRenameDraft(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                cancelRenameDraft(project.projectId);
              }
            }}
          />
          <IconButton icon={Pencil}
            type="submit"
            disabled={renamePendingProjectId === project.projectId}
          >
            {renamePendingProjectId === project.projectId
              ? "Saving…"
              : "Save name"}
          </IconButton>
          <IconButton icon={X}
            type="button"
            disabled={renamePendingProjectId === project.projectId}
            onClick={() => cancelRenameDraft(project.projectId)}
          >
            Cancel
          </IconButton>
          {renameError !== null ? (
            <p className="action-error" role="alert">
              {renameError}
            </p>
          ) : null}
        </form>
      ) : (
        <h2>{project.name}</h2>
      )}

      <dl>
        <dt>Modified</dt>
        <dd>
          <time dateTime={project.modifiedAtUtc}>
            {project.modifiedAtUtc}
          </time>
        </dd>
        <dt>Duration</dt>
        <dd>{project.durationSeconds} seconds</dd>
        <dt>Resolution</dt>
        <dd>
          {project.resolution.width} × {project.resolution.height}
        </dd>
        <dt>Frame rate</dt>
        <dd>{project.frameRate} fps</dd>
      </dl>

      <div className="project-card-actions">
        <IconButton icon={FolderOpen}
          type="button"
          disabled={openingProjectId !== null}
          onClick={() => void openProject(project.projectId)}
        >
          {openingProjectId === project.projectId
            ? "Opening…"
            : "Open project"}
        </IconButton>
        <IconButton icon={Ellipsis}
          type="button"
          aria-haspopup="menu"
          aria-expanded={projectActionsMenuId === project.projectId}
          aria-label={`Actions for ${project.name}`}
          onClick={() =>
            setProjectActionsMenuId((current) =>
              current === project.projectId ? null : project.projectId,
            )
          }
          onKeyDown={(event) => {
            if (
              event.key === "ContextMenu" ||
              (event.key === "F10" && event.shiftKey)
            ) {
              event.preventDefault();
              setProjectActionsMenuId(project.projectId);
            }
          }}
        >
          Project actions
        </IconButton>
      </div>

      {projectActionsMenuId === project.projectId ? (
        <div className="context-menu" role="menu" aria-label="Project actions">
          <IconButton icon={Pencil}
            type="button"
            role="menuitem"
            onClick={() => beginRename(project.projectId)}
          >
            Rename
          </IconButton>
          <IconButton icon={CopyPlus}
            type="button"
            role="menuitem"
            onClick={() => beginDuplication(project.projectId)}
          >
            Duplicate
          </IconButton>
          <IconButton icon={Trash2}
            type="button"
            role="menuitem"
            onClick={() => openDeleteConfirmation(project.projectId)}
          >
            Delete
          </IconButton>
          <IconButton icon={X}
            type="button"
            role="menuitem"
            onClick={() => setProjectActionsMenuId(null)}
          >
            Close actions
          </IconButton>
        </div>
      ) : null}

      {duplicateProjectId === project.projectId ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void duplicateProject(project.projectId, duplicateName);
          }}
        >
          <label htmlFor={`duplicate-${project.projectId}`}>
            Name for the copy
          </label>
          <input
            id={`duplicate-${project.projectId}`}
            value={duplicateName}
            disabled={duplicatePending}
            onChange={(event) => setDuplicateName(event.currentTarget.value)}
          />
          <IconButton icon={CopyPlus} type="submit" disabled={duplicatePending}>
            {duplicatePending ? "Creating copy…" : "Create copy"}
          </IconButton>
          <IconButton icon={X}
            type="button"
            disabled={duplicatePending}
            onClick={() => {
              setDuplicateProjectId(null);
              setDuplicateError(null);
            }}
          >
            Cancel
          </IconButton>
          {duplicateError !== null ? (
            <p className="action-error" role="alert">
              {duplicateError}
            </p>
          ) : null}
        </form>
      ) : null}
    </article>
  );

  return (
    <main className="project-library" aria-labelledby="project-library-heading">
      <header>
        <h1 id="project-library-heading">Your projects</h1>
        <p>Pick up an edit, or start something new.</p>
      </header>

      <section className="library-toolbar" aria-label="Project collection controls">
        <label htmlFor="project-search">Search projects</label>
        <input
          id="project-search"
          type="search"
          value={uiSnapshot.search_text}
          onChange={onSearchChange}
        />

        <label htmlFor="project-sort">Sort by last modified</label>
        <select
          id="project-sort"
          value={uiSnapshot.sort_direction}
          onChange={onSortChange}
        >
          <option value="desc">Newest first</option>
          <option value="asc">Oldest first</option>
        </select>

        <IconButton icon={LayoutGrid}
          type="button"
          aria-pressed={uiSnapshot.view_mode === "grid"}
          onClick={() => onViewModeClick("grid")}
        >
          Grid view
        </IconButton>
        <IconButton icon={List}
          type="button"
          aria-pressed={uiSnapshot.view_mode === "list"}
          onClick={() => onViewModeClick("list")}
        >
          List view
        </IconButton>
        <IconButton icon={RefreshCw}
          type="button"
          disabled={refreshPending}
          onClick={onRefreshClick}
        >
          {refreshPending ? "Refreshing…" : "Refresh"}
        </IconButton>
      </section>

      <section
        className="library-create-project"
        aria-labelledby="create-project-heading"
      >
        <h2 id="create-project-heading">Create a project</h2>
        <form onSubmit={submitBlankProject}>
          <div className="form-field">
            <label htmlFor="blank-project-name">Project name</label>
            <input
              id="blank-project-name"
              {...registerBlank("name")}
              aria-invalid={blankFormState.errors.name !== undefined}
            />
          </div>
          <div className="form-field">
            <label htmlFor="blank-project-frame-rate">Frame rate</label>
            <select
              id="blank-project-frame-rate"
              {...registerBlank("frameRate", {
                setValueAs: parseFrameRate,
              })}
            >
              <option value={ProjectFrameRate.F24}>24 fps</option>
              <option value={ProjectFrameRate.F25}>25 fps</option>
              <option value={ProjectFrameRate.F30}>30 fps</option>
            </select>
          </div>
          <div className="library-create-project-actions">
            <IconButton icon={FolderPlus} type="submit" disabled={blankCreationPending}>
              {blankCreationPending ? "Creating project…" : "Create blank project"}
            </IconButton>
            <IconButton icon={LayoutTemplate}
              type="button"
              aria-expanded={templateSelectorOpen}
              onClick={openTemplateSelector}
            >
              {templateSelectorOpen ? "Template choices open" : "Choose a template"}
            </IconButton>
          </div>
          {blankFormState.errors.name?.message !== undefined ? (
            <p className="action-error" role="alert">
              {blankFormState.errors.name.message}
            </p>
          ) : null}
          {blankCreationError !== null ? (
            <p className="action-error" role="alert">
              {blankCreationError}
            </p>
          ) : null}
        </form>

        {templateSelectorOpen ? (
          <div className="template-selection">
            <EditorTemplateSelection
              accountId={accountId}
              requestedPage={templatePage}
              selectedTemplateId={selectedTemplateId}
              templateChoicesQuery={templateChoicesQuery}
              selectedTemplateQuery={selectedTemplateQuery}
              onPageChange={setTemplatePage}
              onTemplateSelectionChange={(templateId) => {
                setSelectedTemplateId(templateId);
                setSelectedTemplateProjection({
                  requestedTemplateId: templateId,
                  state: "unresolved",
                });
                setSelectedTemplateError(null);
                setTemplateProjectError(null);
              }}
            />

            {templateChoiceProjection.accountId === accountId &&
            (templateChoiceProjection.state === "last_known" ||
              templateChoiceProjection.state === "refreshing") ? (
              <p className="last-known-status" role="status">
                These choices are last-known while the requested page is
                unresolved.
              </p>
            ) : null}

            {selectedTemplateError !== null ? (
              <p className="action-error" role="alert">
                {selectedTemplateError}
              </p>
            ) : null}

            {currentSelectedTemplate !== undefined ? (
              <section aria-label="Selected template actions">
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void renameTemplate(
                      currentSelectedTemplate.templateId,
                      templateRenameDraft,
                    );
                  }}
                >
                  <label htmlFor="template-rename">Template name</label>
                  <input
                    id="template-rename"
                    ref={templateRenameInputRef}
                    value={templateRenameDraft}
                    disabled={
                      templateRenamePendingId ===
                      currentSelectedTemplate.templateId
                    }
                    onFocus={(event) => {
                      if (templateRenameDraft.length === 0) {
                        setTemplateRenameDraft(
                          currentSelectedTemplate.name,
                        );
                      }
                      event.currentTarget.select();
                    }}
                    onChange={(event) =>
                      setTemplateRenameDraft(event.currentTarget.value)
                    }
                  />
                  <IconButton icon={Pencil}
                    type="submit"
                    disabled={
                      templateRenamePendingId ===
                      currentSelectedTemplate.templateId
                    }
                  >
                    {templateRenamePendingId ===
                    currentSelectedTemplate.templateId
                      ? "Saving…"
                      : "Rename template"}
                  </IconButton>
                  {templateRenameError !== null ? (
                    <p className="action-error" role="alert">
                      {templateRenameError}
                    </p>
                  ) : null}
                </form>

                <IconButton icon={Trash2}
                  type="button"
                  onClick={() =>
                    openTemplateRemovalConfirmation(
                      currentSelectedTemplate.templateId,
                    )
                  }
                >
                  Remove template
                </IconButton>

                <form onSubmit={submitTemplateProject}>
                  <label htmlFor="template-project-name">
                    New project name
                  </label>
                  <input
                    id="template-project-name"
                    {...registerTemplateProject("name")}
                  />
                  <IconButton icon={FolderPlus}
                    type="submit"
                    disabled={
                      templateProjectPending ||
                      selectedTemplateProjection.state !== "confirmed"
                    }
                  >
                    {templateProjectPending
                      ? "Creating project…"
                      : "Create project from template"}
                  </IconButton>
                  {templateProjectError !== null ? (
                    <p className="action-error" role="alert">
                      {templateProjectError}
                    </p>
                  ) : null}
                </form>
              </section>
            ) : null}

            {templateRemovalConfirmationId !== null ? (
              <section
                className="context-dialog"
                role="dialog"
                aria-modal="true"
                aria-labelledby="template-removal-heading"
              >
                <h3 id="template-removal-heading">Remove this template?</h3>
                <p>
                  The template remains available until the removal request is
                  confirmed.
                </p>
                <IconButton icon={Trash2}
                  type="button"
                  disabled={templateRemovalPendingId !== null}
                  onClick={() =>
                    void confirmTemplateRemoval(
                      templateRemovalConfirmationId,
                    )
                  }
                >
                  {templateRemovalPendingId !== null
                    ? "Removing…"
                    : "Confirm removal"}
                </IconButton>
                <IconButton icon={X}
                  type="button"
                  disabled={templateRemovalPendingId !== null}
                  onClick={cancelTemplateRemoval}
                >
                  Cancel
                </IconButton>
                {templateRemovalError !== null ? (
                  <p className="action-error" role="alert">
                    {templateRemovalError}
                  </p>
                ) : null}
              </section>
            ) : null}
          </div>
        ) : null}
      </section>

      {projectCollectionError !== null ? (
        <p className="action-error" role="alert">
          {projectCollectionError}
        </p>
      ) : null}
      {projectOpenError !== null ? (
        <div className="action-error" role="alert">
          <p>{projectOpenError}</p>
          {projectOpenFailureProjectId !== null ? (
            <IconButton icon={RefreshCw}
              type="button"
              disabled={openingProjectId === projectOpenFailureProjectId}
              onClick={() => void retryProjectOpen(projectOpenFailureProjectId)}
            >
              {openingProjectId === projectOpenFailureProjectId
                ? "Retrying project open…"
                : "Retry project open"}
            </IconButton>
          ) : null}
        </div>
      ) : null}

      {visibleProjection.state === "loading" ||
      visibleProjection.state === "unresolved" ? (
        <p className="library-loading-state" role="status">
          Loading projects…
        </p>
      ) : null}

      {visibleProjection.state === "unavailable" ? (
        <section aria-label="Project collection unavailable">
          <p role="alert">
            The project collection could not be loaded. It is not an empty
            collection.
          </p>
          <IconButton icon={RefreshCw}
            type="button"
            disabled={refreshPending}
            onClick={onRefreshClick}
          >
            Retry project collection
          </IconButton>
        </section>
      ) : null}

      {visibleProjection.state === "last_known" ? (
        <p className="last-known-status" role="status">
          Showing last-known projects. Refresh to confirm the current collection.
        </p>
      ) : null}

      {visibleProjection.state === "refreshing" ? (
        <p className="action-pending" role="status">
          Refreshing your projects…
        </p>
      ) : null}

      {visibleProjection.state === "confirmed" &&
      visibleProjection.projects.length === 0 ? (
        <p className="library-empty-state" role="status">
          You have no projects yet.
        </p>
      ) : null}

      {(visibleProjection.state === "confirmed" ||
        visibleProjection.state === "refreshing" ||
        visibleProjection.state === "last_known") &&
      filteredProjects.length > 0 ? (
        <section
          className={
            uiSnapshot.view_mode === "grid" ? "project-grid" : "project-list"
          }
          aria-label="Projects"
        >
          {filteredProjects.map(renderProjectItem)}
        </section>
      ) : null}

      {(visibleProjection.state === "confirmed" ||
        visibleProjection.state === "refreshing" ||
        visibleProjection.state === "last_known") &&
      visibleProjection.projects.length > 0 &&
      filteredProjects.length === 0 ? (
        <p className="library-empty-state" role="status">
          No projects match this search.
        </p>
      ) : null}

      {deleteConfirmationProjectId !== null ? (
        <section
          className="context-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="project-deletion-heading"
        >
          <h2 id="project-deletion-heading">Delete project?</h2>
          <p>
            {deletionTarget === undefined
              ? `Project ${deleteConfirmationProjectId}`
              : deletionTarget.name}
            {" "}will remain in the collection until a successful refresh
            confirms its deletion.
          </p>
          <p>Its production history and rendered videos are deleted too. Media in your source library and reusable templates are kept.</p>
          <IconButton icon={Trash2}
            type="button"
            disabled={deletionPendingProjectId !== null}
            onClick={() =>
              void confirmProjectDeletion(deleteConfirmationProjectId)
            }
          >
            {deletionPendingProjectId === deleteConfirmationProjectId
              ? "Deleting…"
              : "Confirm deletion"}
          </IconButton>
          <IconButton icon={X}
            type="button"
            disabled={deletionPendingProjectId !== null}
            onClick={cancelProjectDeletion}
          >
            Cancel
          </IconButton>
          {deletionError !== null ? (
            <p className="action-error" role="alert">
              {deletionError}
            </p>
          ) : null}
        </section>
      ) : null}

      <section
        className="portable-project-dialog"
        aria-labelledby="portable-import-heading"
      >
        <h2 id="portable-import-heading">Import a portable project</h2>
        <form onSubmit={(event) => void importPortableProject(event)}>
          <label htmlFor="portable-project-file">Project package</label>
          <input
            id="portable-project-file"
            type="file"
            accept=".zip,application/zip"
            disabled={importPending}
            onChange={(event) => {
              setImportFile(event.currentTarget.files?.[0] ?? null);
              setImportTransfer((current) =>
                current.state === "failed" ? { state: "idle" } : current,
              );
              setImportIssue(null);
            }}
          />
          <IconButton icon={FileInput}
            type="submit"
            disabled={importPending || importFile === null}
          >
            {importPending ? "Importing…" : "Import package"}
          </IconButton>
        </form>
        <PortableProjectDialogs transfer={importTransfer} issue={importIssue} />
      </section>

    </main>
  );
}
