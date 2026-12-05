import type {
  QueryObserverResult,
  UseQueryResult,
} from "@tanstack/react-query";

import type {
  PortableProjectImportTransportResponse,
} from "./transport/packages";
import type {
  BlankProjectCreationTransportRequest,
  PersonalProjectCollectionTransportResponse,
  ProjectDeletionTransportResponse,
  ProjectDuplicationTransportRequest,
  ProjectFromTemplateTransportRequest,
  ProjectLifecycleTransportResponse,
  ProjectOpenTransportResponse,
  ProjectRenameTransportRequest,
  ProjectRenameTransportResponse,
} from "./transport/projects";
import type {
  TemplateChoicePageTransportResponse,
  TemplateDetailTransportResponse,
} from "./transport/templates";
import type { BrowserRuntimeIssue } from "./httpTransport";
import type {
  PersonalProjectCollectionRuntimeProjection,
  SelectedTemplateRuntimeProjection,
  TemplateChoicePageRuntimeProjection,
} from "../state/browserState";

export interface IProjectDeletionMutation {
  mutate(projectId: string): Promise<ProjectDeletionTransportResponse>;
}

export interface IProjectRenameMutation {
  mutate(
    projectId: string,
    request: ProjectRenameTransportRequest,
  ): Promise<ProjectRenameTransportResponse>;
}

export interface IProjectDuplicationMutation {
  mutate(
    projectId: string,
    request: ProjectDuplicationTransportRequest,
  ): Promise<ProjectLifecycleTransportResponse>;
}

export interface ITemplateChoicesQuery {
  subscribe(
    accountId: string,
    page: number,
    observer: (projection: TemplateChoicePageRuntimeProjection) => void,
  ): () => void;
  retry(
    accountId: string,
    page: number,
  ): Promise<TemplateChoicePageTransportResponse>;
}

export interface ISelectedTemplateQuery {
  subscribe(
    accountId: string,
    templateId: string,
    observer: (projection: SelectedTemplateRuntimeProjection) => void,
  ): () => void;
  retry(
    accountId: string,
    templateId: string,
  ): Promise<TemplateDetailTransportResponse>;
}

export interface IProjectCollectionQuery {
  subscribe(
    accountId: string,
    observer: (projection: PersonalProjectCollectionRuntimeProjection) => void,
  ): () => void;
  refetch(
    accountId: string,
  ): Promise<PersonalProjectCollectionTransportResponse>;
}

export interface IProjectOpenQuery {
  subscribe(
    projectId: string,
  ): UseQueryResult<ProjectOpenTransportResponse, BrowserRuntimeIssue>;
  readProject(projectId: string): Promise<ProjectOpenTransportResponse>;
  acceptOpenResponse(
    requestedProjectId: string,
    response: ProjectOpenTransportResponse,
  ): Promise<boolean>;
  handleOpenFailure(
    projectId: string,
    issue: BrowserRuntimeIssue,
  ): void;
  refetch(
    projectId: string,
  ): Promise<QueryObserverResult<ProjectOpenTransportResponse, BrowserRuntimeIssue>>;
}

export interface IProjectFromTemplateCreationMutation {
  mutate(
    request: ProjectFromTemplateTransportRequest,
  ): Promise<ProjectLifecycleTransportResponse>;
}

export interface IPersonalProjectLibrary {
  reconcileProjectCollection(
    accountId: string,
    response: PersonalProjectCollectionTransportResponse,
  ): void;
  handleProjectCollectionFailure(error: BrowserRuntimeIssue): void;
  onTemplateChoicesSuccess(
    accountId: string,
    page: number,
    response: TemplateChoicePageTransportResponse,
  ): void;
  onTemplateChoicesError(
    accountId: string,
    page: number,
    issue: BrowserRuntimeIssue,
  ): void;
  reconcileTemplatePage(
    accountId: string,
    requestedPage: number,
    response: TemplateChoicePageTransportResponse,
  ): void;
  onSelectedTemplateSuccess(
    accountId: string,
    templateId: string,
    response: TemplateDetailTransportResponse,
  ): void;
  onSelectedTemplateError(
    accountId: string,
    templateId: string,
    issue: BrowserRuntimeIssue,
  ): void;
  handleProjectOpenFailure(
    projectId: string,
    issue: BrowserRuntimeIssue,
  ): void;
  onBlankProjectCreationSuccess(
    result: ProjectLifecycleTransportResponse,
  ): void;
  onBlankProjectCreationError(issue: BrowserRuntimeIssue): void;
  handleTemplateProjectCreationSuccess(
    project: ProjectLifecycleTransportResponse,
  ): Promise<void>;
  handleTemplateProjectCreationFailure(error: BrowserRuntimeIssue): void;
  reconcileProjectRenameSuccess(
    result: ProjectRenameTransportResponse,
  ): void;
  handleProjectRenameFailure(issue: BrowserRuntimeIssue): void;
  handleDuplicationSuccess(
    duplicate: ProjectLifecycleTransportResponse,
  ): Promise<void>;
  handleDuplicationFailure(issue: BrowserRuntimeIssue): void;
  reconcileProjectDeletionSuccess(projectId: string): void;
  handleProjectDeletionFailure(
    projectId: string,
    issue: BrowserRuntimeIssue,
  ): void;
  handlePortableProjectImportFailure(error: BrowserRuntimeIssue): void;
  refreshProjectCollectionAfterImport(): Promise<void>;
}

export interface IPortableProjectImportMutation {
  mutate(formData: FormData): Promise<PortableProjectImportTransportResponse>;
}

export interface IProjectBlankCreationMutation {
  mutate(
    request: BlankProjectCreationTransportRequest,
  ): Promise<ProjectLifecycleTransportResponse>;
}
